import "server-only";
import { and, asc, desc, eq, gte, inArray, isNull, lt, ne, or, sql } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { amsterdamToday } from "@/lib/drivers/time";
import { grossEuros, vatOf } from "./financials-vat";
import { aggregateIntroducerCommissions, commissionBasisPoints, nextRateChange, type CommissionBookingItem } from "./commission";

/** One Amsterdam calendar month of an introducer's commission. */
export type CommissionMonth = {
  /** YYYY-MM */
  month: string;
  /** Net of the 9% ride VAT, euro cents, as the payments stand now */
  netCents: number;
  commissionCents: number;
  /** The last invoice request emailed for this month: the figure as it was sent */
  sent: { netCents: number; commissionCents: number; at: Date } | null;
};

export type IntroducerRow = {
  id: string;
  name: string;
  email: string | null;
  /** YYYY-MM-DD; the tenure schedule counts from here */
  startDate: string;
  /** Today's rate under the schedule, in basis points (250 = 2.5%) */
  rateBp: number;
  /** When the rate next steps down, or null once it is locked at 0.5% */
  nextChange: { on: string; basisPoints: number } | null;
  active: boolean;
  lastInvoiceRequestedAt: Date | null;
  partners: { id: string; name: string }[];
  /** This calendar month, euro cents, excluding the 9% ride VAT. */
  monthNetCents: number;
  monthCommissionCents: number;
  /** This calendar year so far */
  yearCommissionCents: number;
  /** The last 12 months, newest first, this month included */
  history: CommissionMonth[];
};

/** "2026-11" moved by `by` months, on the strings (no time zones involved). */
export function shiftMonth(month: string, by: number): string {
  const [y, m] = month.split("-").map(Number);
  const index = y * 12 + (m - 1) + by;
  return `${Math.floor(index / 12)}-${String((index % 12) + 1).padStart(2, "0")}`;
}

/** "November 2026": English, capitalised (the client, 28 Nov 2026), whatever the server's own language. */
export function monthLabel(month: string): string {
  const [y, m] = month.split("-").map(Number);
  return new Intl.DateTimeFormat("en-GB", { month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(Date.UTC(y, m - 1, 15)));
}

export const isMonth = (value: string) => /^\d{4}-(0[1-9]|1[0-2])$/.test(value);

/**
 * Commission per introducer per Amsterdam month, from `from` (YYYY-MM) to now.
 * Joins introducers -> corporate_contacts -> quote_requests and includes qualifying partner bookings
 * with status `paid`, `completed`, or `paymentStatus = 'PAID'` (excluding cancelled/declined).
 * Net amount (ex. VAT) is calculated from the booking's VAT breakdown (9% / 21%) and multiplied by
 * the introducer's active tenure year rate.
 */
async function commissionByMonth(from: string, introducerIds?: string[]) {
  const people = await db
    .select({ id: schema.introducers.id, startDate: schema.introducers.startDate, createdAt: schema.introducers.createdAt })
    .from(schema.introducers)
    .where(introducerIds ? inArray(schema.introducers.id, introducerIds) : undefined);
  const today = amsterdamToday();
  const startOf = new Map(people.map((p) => [p.id, p.startDate ?? amsterdamToday(p.createdAt)]));
  if (people.length === 0) return new Map<string, Map<string, { net: number; commission: number }>>();

  const q = schema.quoteRequests;
  const contacts = schema.corporateContacts;
  const pay = schema.payments;
  const mb = schema.moneybirdInvoices;

  const molliePaidNetSql = sql<number>`coalesce((
    select sum(${pay.amountCents} - ${pay.refundedCents} - ${pay.chargedBackCents})
    from ${pay}
    where ${pay.requestId} = ${q.id} and ${pay.status} = 'paid'
  ), 0)`.mapWith(Number);

  const mollieRefundedSql = sql<number>`coalesce((
    select sum(${pay.refundedCents} + ${pay.chargedBackCents})
    from ${pay}
    where ${pay.requestId} = ${q.id} and ${pay.status} = 'paid'
  ), 0)`.mapWith(Number);

  const moneybirdPaidSql = sql<number>`coalesce((
    select greatest(coalesce(${mb.totalCents}, 0) - coalesce(${mb.unpaidCents}, coalesce(${mb.totalCents}, 0)), 0)
    from ${mb}
    where ${mb.requestId} = ${q.id} and ${mb.kind} = 'invoice' and ${mb.creditedAt} is null
    order by ${mb.createdAt} desc
    limit 1
  ), 0)`.mapWith(Number);

  const rows = await db
    .select({
      introducerId: contacts.introducerId,
      status: q.status,
      paymentStatus: q.paymentStatus,
      quotedAmount: q.quotedAmount,
      priceEstimate: q.priceEstimate,
      pickupAt: q.pickupAt,
      createdAt: q.createdAt,
      molliePaidNetCents: molliePaidNetSql,
      mollieRefundedCents: mollieRefundedSql,
      moneybirdPaidCents: moneybirdPaidSql,
    })
    .from(schema.introducers)
    .innerJoin(contacts, eq(contacts.introducerId, schema.introducers.id))
    .innerJoin(q, eq(q.corporateContactId, contacts.id))
    .where(
      and(
        inArray(schema.introducers.id, [...startOf.keys()]),
        ne(q.status, "cancelled"),
        isNull(q.declinedAt),
        or(
          inArray(q.status, ["paid", "completed"]),
          sql`upper(coalesce(${q.paymentStatus}, '')) = 'PAID'`,
        ),
        sql`coalesce(${q.pickupAt}::timestamp, (${q.createdAt} at time zone 'Europe/Amsterdam')) >= ${`${from}-01`}::timestamp`,
      ),
    );

  const items: CommissionBookingItem[] = [];
  for (const row of rows) {
    if (!row.introducerId) continue;
    const rawPickupDay = typeof row.pickupAt === "string" ? row.pickupAt.slice(0, 10) : "";
    const day = /^\d{4}-\d{2}-\d{2}$/.test(rawPickupDay) ? rawPickupDay : amsterdamToday(row.createdAt);
    const receivedCents = Math.max(row.moneybirdPaidCents, row.molliePaidNetCents);
    const grossBookingCents = Math.round(grossEuros(row) * 100);
    const effectiveGrossCents =
      row.mollieRefundedCents > 0
        ? Math.max(0, receivedCents)
        : grossBookingCents > 0
          ? grossBookingCents
          : receivedCents;
    if (effectiveGrossCents <= 0) continue;

    const gross = effectiveGrossCents / 100;
    const vat = vatOf(gross, row.priceEstimate);
    const netCents = Math.max(0, Math.round((gross - vat.low - vat.high) * 100));
    if (netCents <= 0) continue;

    items.push({
      introducerId: row.introducerId,
      day,
      netCents,
    });
  }

  return aggregateIntroducerCommissions(items, startOf, today);
}

/** The figures for one introducer and one month, worked out now on the server (never taken from the browser). */
export async function commissionFor(introducerId: string, month: string): Promise<{ netCents: number; commissionCents: number }> {
  const { monthCommission } = await import("@/lib/introducers/revenue");
  const figures = await monthCommission(introducerId, month);
  return {
    netCents: figures.lines.filter((line) => line.kind === "commission").reduce((sum, line) => sum + line.netPaidCents, 0),
    commissionCents: figures.subtotalExVat,
  };
}

/** Every introducer with this month, this year and the last 12 months, and the invoice requests sent for them. */
export async function introducerBoard(): Promise<IntroducerRow[]> {
  const people = await db.select().from(schema.introducers).orderBy(asc(schema.introducers.createdAt), asc(schema.introducers.id));
  const partners = await db
    .select({
      id: schema.corporateContacts.id,
      company: schema.corporateContacts.companyName,
      name: schema.corporateContacts.name,
      introducerId: schema.corporateContacts.introducerId,
    })
    .from(schema.corporateContacts)
    .where(sql`${schema.corporateContacts.introducerId} is not null`);

  const today = amsterdamToday();
  const thisMonth = today.slice(0, 7);
  const first = shiftMonth(thisMonth, -11);
  const yearStart = `${today.slice(0, 4)}-01`;
  const from = yearStart < first ? yearStart : first;
  const monthsNeeded = new Set<string>();
  for (let month = from; month <= thisMonth; month = shiftMonth(month, 1)) monthsNeeded.add(month);
  const { commissionMonths } = await import("@/lib/introducers/revenue");
  const monthList = [...monthsNeeded];
  const [requests, figures] = await Promise.all([
    db
      .select()
      .from(schema.introducerCommissionRequests)
      .where(and(gte(schema.introducerCommissionRequests.month, first), lt(schema.introducerCommissionRequests.month, shiftMonth(thisMonth, 1))))
      .orderBy(desc(schema.introducerCommissionRequests.sentAt)),
    Promise.all(
      people.map(async (person) => {
        const months = await commissionMonths(person.id, monthList);
        return [...months.entries()].map(([month, cell]) => ({ introducerId: person.id, month, ...cell }));
      }),
    ).then((groups) => groups.flat()),
  ]);
  const byMonth = new Map<string, Map<string, { net: number; commission: number }>>();
  for (const row of figures) {
    const months = byMonth.get(row.introducerId) ?? new Map();
    months.set(row.month, { net: row.netCents, commission: row.commissionCents });
    byMonth.set(row.introducerId, months);
  }

  return people.map((person) => {
    const startDate = person.startDate ?? amsterdamToday(person.createdAt);
    const mine = partners.filter((partner) => partner.introducerId === person.id);
    const months = byMonth.get(person.id) ?? new Map<string, { net: number; commission: number }>();
    const cents = (month: string) => {
      const cell = months.get(month);
      return { netCents: cell?.net ?? 0, commissionCents: cell?.commission ?? 0 };
    };
    const history: CommissionMonth[] = Array.from({ length: 12 }, (_, i) => {
      const month = shiftMonth(thisMonth, -i);
      // The newest request for the month is the one that counts (requests are sorted newest first)
      const sent = requests.find((r) => r.introducerId === person.id && r.month === month);
      return { month, ...cents(month), sent: sent ? { netCents: sent.netCents, commissionCents: sent.commissionCents, at: sent.sentAt } : null };
    });
    let yearCommissionCents = 0;
    for (let month = yearStart; month <= thisMonth; month = shiftMonth(month, 1)) yearCommissionCents += cents(month).commissionCents;
    const now = cents(thisMonth);
    return {
      id: person.id,
      name: person.name,
      email: person.email,
      startDate,
      rateBp: 250,
      nextChange: null,
      active: person.active,
      lastInvoiceRequestedAt: person.lastInvoiceRequestedAt,
      partners: mine.map((partner) => ({ id: partner.id, name: partner.company || partner.name })),
      monthNetCents: now.netCents,
      monthCommissionCents: now.commissionCents,
      yearCommissionCents,
      history,
    };
  });
}
