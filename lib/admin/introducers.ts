import "server-only";
import { and, desc, eq, gte, inArray, isNotNull, lt, sql } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { amsterdamToday } from "@/lib/drivers/time";
import { commissionBasisPoints, nextRateChange } from "./commission";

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

/** The first instant of an Amsterdam month, as SQL. */
const monthStart = (month: string) => sql`(${`${month}-01`}::timestamp at time zone 'Europe/Amsterdam')`;

/** Net of the 9% VAT: gross received divided by 1.09. */
const netExcludingRideVat = (paidCents: number) => Math.round(paidCents / 1.09);

/**
 * Commission per introducer per Amsterdam month, from `from` (YYYY-MM) to now. A payment counts once it is paid on a
 * completed corporate booking of a partner the introducer brought in; it earns the rate of the day it was received, so a
 * month that spans an anniversary is split correctly, and it falls in the Amsterdam month it was received in.
 */
async function commissionByMonth(from: string, introducerIds?: string[]) {
  const people = await db
    .select({ id: schema.introducers.id, startDate: schema.introducers.startDate, createdAt: schema.introducers.createdAt })
    .from(schema.introducers)
    .where(introducerIds ? inArray(schema.introducers.id, introducerIds) : undefined);
  const startOf = new Map(people.map((p) => [p.id, p.startDate ?? amsterdamToday(p.createdAt)]));
  if (people.length === 0) return new Map<string, Map<string, { net: number; commission: number }>>();
  const paid = await db
    .select({
      introducerId: schema.corporateContacts.introducerId,
      amountCents: schema.payments.amountCents,
      paidAt: schema.payments.paidAt,
    })
    .from(schema.payments)
    .innerJoin(schema.quoteRequests, eq(schema.quoteRequests.id, schema.payments.requestId))
    .innerJoin(schema.corporateContacts, eq(schema.corporateContacts.id, schema.quoteRequests.corporateContactId))
    .where(
      and(
        eq(schema.payments.status, "paid"),
        eq(schema.quoteRequests.status, "completed"),
        isNotNull(schema.corporateContacts.introducerId),
        inArray(schema.corporateContacts.introducerId, [...startOf.keys()]),
        isNotNull(schema.payments.paidAt),
        gte(schema.payments.paidAt, monthStart(from)),
      ),
    );
  // introducer → month → net and commission × 10 000 (rounded once per month)
  const out = new Map<string, Map<string, { net: number; commission: number }>>();
  for (const row of paid) {
    if (!row.introducerId || !row.paidAt) continue;
    const day = amsterdamToday(row.paidAt);
    const month = day.slice(0, 7);
    const net = netExcludingRideVat(row.amountCents);
    const months = out.get(row.introducerId) ?? new Map();
    const cell = months.get(month) ?? { net: 0, commission: 0 };
    cell.net += net;
    cell.commission += net * commissionBasisPoints(startOf.get(row.introducerId)!, day);
    months.set(month, cell);
    out.set(row.introducerId, months);
  }
  return out;
}

/** The figures for one introducer and one month, worked out now on the server (never taken from the browser). */
export async function commissionFor(introducerId: string, month: string): Promise<{ netCents: number; commissionCents: number }> {
  const all = await commissionByMonth(month, [introducerId]);
  const cell = all.get(introducerId)?.get(month);
  return { netCents: cell?.net ?? 0, commissionCents: Math.round((cell?.commission ?? 0) / 10_000) };
}

/** Every introducer with this month, this year and the last 12 months, and the invoice requests sent for them. */
export async function introducerBoard(): Promise<IntroducerRow[]> {
  const people = await db.select().from(schema.introducers).orderBy(schema.introducers.name);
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
  const [byMonth, requests] = await Promise.all([
    commissionByMonth(from),
    db
      .select()
      .from(schema.introducerCommissionRequests)
      .where(and(gte(schema.introducerCommissionRequests.month, first), lt(schema.introducerCommissionRequests.month, shiftMonth(thisMonth, 1))))
      .orderBy(desc(schema.introducerCommissionRequests.sentAt)),
  ]);

  return people.map((person) => {
    const startDate = person.startDate ?? amsterdamToday(person.createdAt);
    const mine = partners.filter((partner) => partner.introducerId === person.id);
    const months = byMonth.get(person.id) ?? new Map<string, { net: number; commission: number }>();
    const cents = (month: string) => {
      const cell = months.get(month);
      return { netCents: cell?.net ?? 0, commissionCents: Math.round((cell?.commission ?? 0) / 10_000) };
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
      rateBp: commissionBasisPoints(startDate, today),
      nextChange: nextRateChange(startDate, today),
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
