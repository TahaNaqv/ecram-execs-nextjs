import "server-only";
import { and, count, desc, eq, ilike, inArray, isNotNull, or, sql, type SQL } from "drizzle-orm";
import { cache } from "react";
import { requireAdmin } from "@/lib/auth/session";
import { db, schema } from "@/lib/db";
import { LIST_FILTER_STATUSES, REQUEST_STATUSES, type RequestStatus } from "@/lib/quotes/constants";

const { quoteRequests: q, requestEvents: ev, adminUsers, corporateContacts: contacts } = schema;
export const PAGE_SIZE = 10;

/** A stored contact string that should not be shown as the customer. A bare country code is not a phone number. */
function blankContact(value: string | null | undefined) {
  const text = (value ?? "").replace(/\s+/g, " ").trim();
  if (!text || text === "—" || text === "-") return true;
  return /^\+\d{1,4}$/.test(text.replace(/\s/g, ""));
}

/**
 * Name, email and phone from the booking, then the lead passenger, then the linked corporate account.
 * A partner booking sometimes only has those details on the account, which left the request looking empty.
 */
function withCustomer<T extends { name: string; email: string; phone: string; passengerName?: string | null; passengerPhone?: string | null }>(
  row: T,
  contact: { name: string | null; email: string | null; phone: string | null } | null,
): T {
  const first = (...values: (string | null | undefined)[]) => {
    for (const value of values) {
      const text = (value ?? "").replace(/\s+/g, " ").trim();
      if (!blankContact(text)) return text;
    }
    return "";
  };
  return {
    ...row,
    name: first(row.name, row.passengerName, contact?.name) || row.name,
    email: first(row.email, contact?.email) || row.email,
    phone: first(row.phone, row.passengerPhone, contact?.phone) || row.phone,
  };
}

export type ListFilters = { status?: string; search?: string; page?: number; queue?: string; extra?: string };

/** The bookings list's quick filters (the client, 28 Nov 2026): what has to be arranged besides the car. */
export const EXTRA_FILTERS = ["addons", "cp", "trailer"] as const;
export type ExtraFilter = (typeof EXTRA_FILTERS)[number];

/** Bookings with any add-on (the trailer counts), with close protection, or with the trailer. */
export function extraCondition(extra: string | undefined): SQL | undefined {
  // Empty add-ons are stored as null, sometimes as []; never call jsonb_array_length on a non-array
  if (extra === "addons") return sql`(jsonb_typeof(${q.extras}) = 'array' and ${q.extras} <> '[]'::jsonb)`;
  if (extra === "cp") {
    return sql`(${q.closeProtection} = true or (${q.priceEstimate}->>'closeProtectionTier') is not null or (${q.priceEstimate}->>'closeProtectionSelected') = 'true')`;
  }
  if (extra === "trailer") return sql`${q.extras} @> ${JSON.stringify([{ key: "trailer" }])}::jsonb`;
  return undefined;
}

/**
 * List tabs treat money separately from lifecycle status: a confirmed booking with paymentStatus PAID
 * shows under Paid (badge "Paid"), not under Confirmed. Legacy rows may still use status = 'paid'.
 */
const paymentIsPaid = sql`upper(coalesce(${q.paymentStatus}, '')) = 'PAID'`;
const confirmedUnpaid = and(eq(q.status, "confirmed"), sql`upper(coalesce(${q.paymentStatus}, 'OPEN')) <> 'PAID'`)!;
const paidForList = or(eq(q.status, "paid"), and(eq(q.status, "confirmed"), paymentIsPaid))!;

export async function listRequests({ status, search, page = 1, queue, extra }: ListFilters) {
  await requireAdmin();
  const where: SQL[] = [];
  const extraFilter = extraCondition(extra);
  if (extraFilter) where.push(extraFilter);
  // Map legacy "quoted" (Awaiting payment) into In discussion; list tabs no longer offer quoted.
  const filterStatus = status === "quoted" ? "contacted" : status;
  if (filterStatus && (LIST_FILTER_STATUSES as readonly string[]).includes(filterStatus)) {
    if (filterStatus === "contacted") {
      where.push(inArray(q.status, ["contacted", "quoted"]));
    } else if (filterStatus === "confirmed") {
      where.push(confirmedUnpaid);
    } else if (filterStatus === "paid") {
      where.push(paidForList);
    } else {
      where.push(eq(q.status, filterStatus as RequestStatus));
    }
  }
  // Same rule as isCorporateBooking (lib/quotes/audience.ts): a partner account, the partner portal or site, or the corporate rate card.
  // A company name on a public booking, and a private occasion, stay in the standard stream.
  const corporate = or(
    isNotNull(q.corporateContactId),
    inArray(q.source, ["portal", "website-corporate"]),
    sql`${q.priceEstimate}->>'segment' = 'corporate'`,
  )!;
  if (queue === "corporate") {
    where.push(corporate);
  } else if (queue === "standard") {
    where.push(sql`not (${corporate})`);
  }
  if (search) {
    const term = `%${search.replace(/[%_\\]/g, "\\$&")}%`;
    where.push(
      or(
        ilike(q.reference, term),
        ilike(q.name, term),
        ilike(q.email, term),
        ilike(q.phone, term),
        ilike(q.collection, term),
        ilike(q.destination, term),
      )!,
    );
  }
  const filter = where.length ? and(...where) : undefined;
  const [found, [counted]] = await Promise.all([
    db
      .select({
        request: q,
        contactName: contacts.name,
        contactEmail: contacts.email,
        contactPhone: contacts.phone,
      })
      .from(q)
      .leftJoin(contacts, eq(contacts.id, q.corporateContactId))
      .where(filter)
      // Newest request first, so the most recent booking is at the top of the list.
      .orderBy(desc(q.createdAt))
      .limit(PAGE_SIZE)
      .offset((page - 1) * PAGE_SIZE),
    db.select({ total: count() }).from(q).where(filter),
  ]);
  const rows = found.map((row) =>
    withCustomer(row.request, { name: row.contactName, email: row.contactEmail, phone: row.contactPhone }),
  );
  return { rows, total: counted?.total ?? 0 };
}

export const statusCounts = cache(async () => {
  await requireAdmin();
  const [rows, [paidConfirmed]] = await Promise.all([
    db.select({ status: q.status, n: count() }).from(q).groupBy(q.status),
    db
      .select({ n: count() })
      .from(q)
      .where(and(eq(q.status, "confirmed"), paymentIsPaid)),
  ]);
  const counts = Object.fromEntries(REQUEST_STATUSES.map((s) => [s, 0])) as Record<RequestStatus, number>;
  for (const r of rows) counts[r.status] = r.n;
  // Move confirmed + paymentStatus PAID out of Confirmed into Paid so tab totals do not overlap.
  const shifted = paidConfirmed?.n ?? 0;
  counts.confirmed = Math.max(0, counts.confirmed - shifted);
  counts.paid += shifted;
  return counts;
});

/**
 * The same euros as bookingTotalEuros (lib/pricing/rates.ts). The amount stored on the row wins
 * (the VAT-inclusive total, or a final the team later overrode). The rate-card snapshot is used only
 * when that amount is missing. Aggregates add this figure; they do not add the rate-card lines again.
 */
export const bookingEuros = () => sql`coalesce(
  case when ${q.quotedAmount} is not null then round(${q.quotedAmount}, 2) end,
  case
    when ${q.priceEstimate} is not null and (${q.priceEstimate}->>'total') ~ '^[0-9]+(\\.[0-9]+)?$'
    then round((${q.priceEstimate}->>'total')::numeric / 100, 2)
  end,
  0
)`;

/** Headline figures for the requests dashboard. */
export async function requestStats() {
  await requireAdmin();
  const [row] = await db
    .select({
      // Confirmed and completed bookings whose pick-up is in the current Amsterdam month
      monthAmount: sql<string>`coalesce(round(sum(${bookingEuros()}) filter (where ${q.status} in ('confirmed', 'completed') and ${q.pickupAt} is not null and date_trunc('month', ${q.pickupAt}) = date_trunc('month', (now() at time zone 'Europe/Amsterdam'))), 2), 0)`,
      monthCount: sql<number>`count(*) filter (where ${q.status} in ('confirmed', 'completed') and ${q.pickupAt} is not null and date_trunc('month', ${q.pickupAt}) = date_trunc('month', (now() at time zone 'Europe/Amsterdam')))`.mapWith(Number),
      // The same bookings the upcoming count includes, at the same final amount each row shows. Past and cancelled trips are not in this sum.
      confirmedValue: sql<string>`coalesce(round(sum(${bookingEuros()}) filter (where ${q.status} = 'confirmed' and greatest(${q.pickupAt}, ${q.returnAt}) >= (now() at time zone 'Europe/Amsterdam')), 2), 0)`,
      // A booking with a return journey is still upcoming until its return (greatest() skips a null return_at)
      upcoming: sql<number>`count(*) filter (where ${q.status} = 'confirmed' and greatest(${q.pickupAt}, ${q.returnAt}) >= (now() at time zone 'Europe/Amsterdam'))`.mapWith(Number),
      next7: sql<number>`count(*) filter (where ${q.status} = 'confirmed' and (
        (${q.pickupAt} >= (now() at time zone 'Europe/Amsterdam') and ${q.pickupAt} < (now() at time zone 'Europe/Amsterdam') + interval '7 days')
        or (${q.returnAt} >= (now() at time zone 'Europe/Amsterdam') and ${q.returnAt} < (now() at time zone 'Europe/Amsterdam') + interval '7 days')))`.mapWith(Number),
      last24h: sql<number>`count(*) filter (where ${q.status} <> 'cancelled' and ${q.createdAt} > now() - interval '24 hours')`.mapWith(Number),
    })
    .from(q);
  return row;
}

export async function getRequest(id: string) {
  await requireAdmin();
  if (!/^[0-9a-f-]{36}$/i.test(id)) return null;
  const [found] = await db
    .select({
      request: q,
      contactName: contacts.name,
      contactEmail: contacts.email,
      contactPhone: contacts.phone,
    })
    .from(q)
    .leftJoin(contacts, eq(contacts.id, q.corporateContactId))
    .where(eq(q.id, id))
    .limit(1);
  if (!found) return null;
  const request = withCustomer(found.request, { name: found.contactName, email: found.contactEmail, phone: found.contactPhone });
  const events = await db
    .select({ id: ev.id, event: ev.event, params: ev.params, createdAt: ev.createdAt, by: adminUsers.name })
    .from(ev)
    .leftJoin(adminUsers, eq(adminUsers.id, ev.adminId))
    .where(eq(ev.requestId, id))
    .orderBy(desc(ev.createdAt));
  return { request, events };
}
