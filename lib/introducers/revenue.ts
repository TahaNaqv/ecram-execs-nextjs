import "server-only";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { amsterdamToday } from "@/lib/drivers/time";
import { vatOf } from "@/lib/admin/financials-vat";
import { commissionBasisPoints, formatRate, nextStepDownDate, tierLabel } from "./tier";
import type { IntroducerInvoiceLine } from "@/lib/db/schema";

export type CompanyCommission = {
  linkId: string;
  corporateAccountId: string;
  companyName: string;
  dateOfIntroduction: string;
  firstCompletedBookingDate: string | null;
  scheduleAPdfUrl: string | null;
  accountYearLabel: string;
  rateBp: number;
  rate: string;
  nextStepDown: string | null;
  netPaidCents: number;
  commissionCents: number;
};

type PaidBooking = {
  id: string;
  corporateAccountId: string;
  day: string;
  netCents: number;
  completed: boolean;
  paidAt: Date | null;
};

const paidInFull = sql`upper(coalesce(${schema.quoteRequests.paymentStatus}, '')) = 'PAID'`;

/** A booking listed on a consolidated corporate invoice that has already been settled. */
const settledOnConsolidatedInvoice = sql`exists (
  select 1
  from ${schema.corporatePeriodInvoices} cpi
  cross join lateral jsonb_array_elements(coalesce(cpi.settlement->'bookings', '[]'::jsonb)) line
  where cpi.corporate_account_id = quote_requests.corporate_contact_id
    and (cpi.state = 'paid' or cpi.paid_at is not null)
    and line->>'requestId' = quote_requests.id::text
)`;

function dayOf(value: unknown, fallback: Date) {
  if (value instanceof Date && !Number.isNaN(value.getTime())) return amsterdamToday(value);
  if (typeof value === "string") {
    const iso = /^(\d{4}-\d{2}-\d{2})/.exec(value.trim());
    if (iso) return iso[1];
    const parsed = new Date(value);
    if (!Number.isNaN(parsed.getTime())) return amsterdamToday(parsed);
  }
  return amsterdamToday(fallback);
}

/** Referred companies are linked on corporate_contacts.introducerId and introducer_companies. Keep both in step. */
async function ensureReferralLinks(introducerId?: string) {
  const referred = await db
    .select({
      id: schema.corporateContacts.id,
      introducerId: schema.corporateContacts.introducerId,
      createdAt: schema.corporateContacts.createdAt,
    })
    .from(schema.corporateContacts)
    .where(
      and(
        isNull(schema.corporateContacts.archivedAt),
        sql`${schema.corporateContacts.introducerId} is not null`,
        introducerId ? eq(schema.corporateContacts.introducerId, introducerId) : undefined,
      ),
    );
  if (referred.length === 0) return;
  const existing = await db
    .select({ corporateAccountId: schema.introducerCompanies.corporateAccountId })
    .from(schema.introducerCompanies)
    .where(inArray(schema.introducerCompanies.corporateAccountId, referred.map((row) => row.id)));
  const linked = new Set(existing.map((row) => row.corporateAccountId));
  for (const row of referred) {
    if (!row.introducerId || linked.has(row.id)) continue;
    await db
      .insert(schema.introducerCompanies)
      .values({
        introducerId: row.introducerId,
        corporateAccountId: row.id,
        dateOfIntroduction: amsterdamToday(row.createdAt),
      })
      .onConflictDoNothing();
  }
}

/** Refresh each company's commission clock from its first completed or paid booking, then return the links. */
export async function syncCompanyBookings(introducerId?: string) {
  await ensureReferralLinks(introducerId);
  const links = await db
    .select()
    .from(schema.introducerCompanies)
    .where(introducerId ? eq(schema.introducerCompanies.introducerId, introducerId) : undefined);
  if (links.length === 0) return links;
  const accountIds = links.map((link) => link.corporateAccountId);
  const settled = await paidBookings(accountIds);
  const first = new Map<string, string>();
  for (const row of settled) {
    const prev = first.get(row.corporateAccountId);
    if (!prev || row.day < prev) first.set(row.corporateAccountId, row.day);
  }
  const completed = await db
    .select({
      corporateAccountId: schema.quoteRequests.corporateContactId,
      pickupAt: schema.quoteRequests.pickupAt,
      createdAt: schema.quoteRequests.createdAt,
    })
    .from(schema.quoteRequests)
    .where(
      and(
        inArray(schema.quoteRequests.corporateContactId, accountIds),
        eq(schema.quoteRequests.status, "completed"),
        isNull(schema.quoteRequests.declinedAt),
      ),
    );
  for (const row of completed) {
    if (!row.corporateAccountId) continue;
    const day = dayOf(row.pickupAt, row.createdAt);
    const prev = first.get(row.corporateAccountId);
    if (!prev || day < prev) first.set(row.corporateAccountId, day);
  }
  for (const link of links) {
    const raw = first.get(link.corporateAccountId) ?? null;
    const day = raw && raw < link.dateOfIntroduction ? link.dateOfIntroduction : raw;
    if (day && day !== link.firstCompletedBookingDate) {
      await db
        .update(schema.introducerCompanies)
        .set({ firstCompletedBookingDate: day })
        .where(eq(schema.introducerCompanies.id, link.id));
      link.firstCompletedBookingDate = day;
    }
  }
  return links;
}

async function paidBookings(accountIds: string[]): Promise<PaidBooking[]> {
  if (accountIds.length === 0) return [];
  const q = schema.quoteRequests;
  const pay = schema.payments;
  // Qualify both sides: an unqualified "id" inside these subqueries resolves to the inner table, so paid amounts came back as 0.
  const molliePaid = sql<number>`coalesce((
    select sum(payments.amount_cents - payments.refunded_cents - payments.charged_back_cents)
    from payments
    where payments.request_id = quote_requests.id and payments.status = 'paid'
  ), 0)`.mapWith(Number);
  const moneybirdPaid = sql<number>`coalesce((
    select case
      when moneybird_invoices.state = 'paid' or moneybird_invoices.paid_at is not null or coalesce(moneybird_invoices.unpaid_cents, 0) = 0 then coalesce(moneybird_invoices.total_cents, 0)
      else greatest(coalesce(moneybird_invoices.total_cents, 0) - coalesce(moneybird_invoices.unpaid_cents, 0), 0)
    end
    from moneybird_invoices
    where moneybird_invoices.request_id = quote_requests.id and moneybird_invoices.kind = 'invoice' and moneybird_invoices.credited_at is null
    order by moneybird_invoices.created_at desc
    limit 1
  ), 0)`.mapWith(Number);
  const consolidatedPaid = sql<number>`coalesce((
    select max((line->>'unpaidCents')::int)
    from corporate_period_invoices cpi
    cross join lateral jsonb_array_elements(coalesce(cpi.settlement->'bookings', '[]'::jsonb)) line
    where cpi.corporate_account_id = quote_requests.corporate_contact_id
      and (cpi.state = 'paid' or cpi.paid_at is not null)
      and line->>'requestId' = quote_requests.id::text
  ), 0)`.mapWith(Number);
  const paidOn = sql<string | null>`coalesce(
    (select max(payments.paid_at) from payments where payments.request_id = quote_requests.id and payments.status = 'paid'),
    (select moneybird_invoices.paid_at from moneybird_invoices where moneybird_invoices.request_id = quote_requests.id and moneybird_invoices.kind = 'invoice' and moneybird_invoices.credited_at is null order by moneybird_invoices.created_at desc limit 1),
    (select max(cpi.paid_at) from corporate_period_invoices cpi
      cross join lateral jsonb_array_elements(coalesce(cpi.settlement->'bookings', '[]'::jsonb)) line
      where cpi.corporate_account_id = quote_requests.corporate_contact_id
        and (cpi.state = 'paid' or cpi.paid_at is not null)
        and line->>'requestId' = quote_requests.id::text)
  )`;

  const rows = await db
    .select({
      id: q.id,
      corporateAccountId: q.corporateContactId,
      status: q.status,
      quotedAmount: q.quotedAmount,
      priceEstimate: q.priceEstimate,
      pickupAt: q.pickupAt,
      createdAt: q.createdAt,
      molliePaid,
      moneybirdPaid,
      consolidatedPaid,
      paidOn,
    })
    .from(q)
    .where(and(inArray(q.corporateContactId, accountIds), sql`(${paidInFull} or ${settledOnConsolidatedInvoice})`, isNull(q.declinedAt), sql`${q.status} <> 'cancelled'`));

  const paidRows = rows.length
    ? await db
        .select({ requestId: pay.requestId, paidAt: pay.paidAt })
        .from(pay)
        .where(and(inArray(pay.requestId, rows.map((row) => row.id)), eq(pay.status, "paid")))
    : [];
  const paidAtByRequest = new Map<string, Date>();
  for (const paid of paidRows) {
    if (!paid.requestId || !paid.paidAt) continue;
    const prev = paidAtByRequest.get(paid.requestId);
    if (!prev || paid.paidAt > prev) paidAtByRequest.set(paid.requestId, paid.paidAt);
  }

  const out: PaidBooking[] = [];
  for (const row of rows) {
    if (!row.corporateAccountId) continue;
    const paidAt = paidAtByRequest.get(row.id) ?? (row.paidOn ? new Date(row.paidOn) : null);
    const received = Math.max(row.molliePaid, row.moneybirdPaid, row.consolidatedPaid);
    if (received <= 0) continue;
    const grossCents = received;
    const gross = grossCents / 100;
    const vat = vatOf(gross, row.priceEstimate);
    const netCents = Math.max(0, Math.round((gross - vat.low - vat.high) * 100));
    if (netCents <= 0) continue;
    const paidDay = paidAt && !Number.isNaN(paidAt.getTime()) ? dayOf(paidAt, row.createdAt) : null;
    const pickupDay = dayOf(row.pickupAt, row.createdAt);
    // Commission follows the Amsterdam day the money arrived, even when the ride itself is in a later month.
    const day = paidDay ?? (received > 0 ? dayOf(row.createdAt, row.createdAt) : pickupDay);
    out.push({
      id: row.id,
      corporateAccountId: row.corporateAccountId,
      day,
      netCents,
      completed: row.status === "completed" || row.status === "paid",
      paidAt: paidAt && !Number.isNaN(paidAt.getTime()) ? paidAt : null,
    });
  }
  return out;
}

type RefundCredit = { requestId: string; corporateAccountId: string; paidMonth: string; refundMonth: string; refundAt: Date; netCents: number };

async function refundCredits(accountIds: string[]): Promise<RefundCredit[]> {
  if (accountIds.length === 0) return [];
  const rows = await db
    .select({
      requestId: schema.quoteRequests.id,
      corporateAccountId: schema.quoteRequests.corporateContactId,
      refunded: schema.payments.refundedCents,
      chargedBack: schema.payments.chargedBackCents,
      amount: schema.payments.amountCents,
      priceEstimate: schema.quoteRequests.priceEstimate,
      paidAt: schema.payments.paidAt,
      updatedAt: schema.payments.updatedAt,
    })
    .from(schema.payments)
    .innerJoin(schema.quoteRequests, eq(schema.quoteRequests.id, schema.payments.requestId))
    .where(
      and(
        inArray(schema.quoteRequests.corporateContactId, accountIds),
        eq(schema.payments.status, "paid"),
        sql`(${schema.payments.refundedCents} + ${schema.payments.chargedBackCents}) > 0`,
      ),
    );
  const credits: RefundCredit[] = [];
  for (const row of rows) {
    if (!row.requestId || !row.corporateAccountId || !row.paidAt) continue;
    const refundedGross = row.refunded + row.chargedBack;
    if (refundedGross <= 0) continue;
    const gross = row.amount / 100;
    const vat = vatOf(gross, row.priceEstimate);
    const vatShare = gross > 0 ? (vat.low + vat.high) / gross : 0;
    credits.push({
      requestId: row.requestId,
      corporateAccountId: row.corporateAccountId,
      paidMonth: amsterdamToday(row.paidAt).slice(0, 7),
      refundMonth: amsterdamToday(row.updatedAt).slice(0, 7),
      refundAt: row.updatedAt,
      netCents: Math.max(0, Math.round(refundedGross * (1 - vatShare))),
    });
  }
  const creditsFromMoneybird = await db
    .select({
      requestId: schema.quoteRequests.id,
      corporateAccountId: schema.quoteRequests.corporateContactId,
      totalCents: schema.moneybirdInvoices.totalCents,
      priceEstimate: schema.quoteRequests.priceEstimate,
      paidAt: schema.moneybirdInvoices.paidAt,
      createdAt: schema.moneybirdInvoices.createdAt,
      sentAt: schema.moneybirdInvoices.sentAt,
    })
    .from(schema.moneybirdInvoices)
    .innerJoin(schema.quoteRequests, eq(schema.quoteRequests.id, schema.moneybirdInvoices.requestId))
    .where(and(inArray(schema.quoteRequests.corporateContactId, accountIds), eq(schema.moneybirdInvoices.kind, "credit")));
  for (const row of creditsFromMoneybird) {
    if (!row.requestId || !row.corporateAccountId) continue;
    const refundedGross = Math.abs(row.totalCents ?? 0);
    if (refundedGross <= 0) continue;
    const at = row.paidAt ?? row.sentAt ?? row.createdAt;
    const originalPaid = row.paidAt ?? row.createdAt;
    const gross = refundedGross / 100;
    const vat = vatOf(gross, row.priceEstimate);
    const vatShare = gross > 0 ? (vat.low + vat.high) / gross : 0;
    credits.push({
      requestId: row.requestId,
      corporateAccountId: row.corporateAccountId,
      paidMonth: amsterdamToday(originalPaid).slice(0, 7),
      refundMonth: amsterdamToday(at).slice(0, 7),
      refundAt: at,
      netCents: Math.max(0, Math.round(refundedGross * (1 - vatShare))),
    });
  }
  return credits;
}

function refundsForMonth(credits: RefundCredit[], month: string, issued: Map<string, Date>, commissioned: Set<string>) {
  const byBooking = new Map<string, RefundCredit>();
  for (const credit of credits) {
    if (!commissioned.has(credit.requestId)) continue;
    if (credit.refundMonth > month || credit.netCents <= 0) continue;
    const alreadyIssued = [...issued.entries()].some(([issuedMonth, closedAt]) => {
      if (issuedMonth >= month) return false;
      return credit.refundMonth <= issuedMonth && credit.refundAt.getTime() <= closedAt.getTime();
    });
    if (alreadyIssued) continue;
    const prev = byBooking.get(credit.requestId);
    if (!prev || credit.netCents > prev.netCents) byBooking.set(credit.requestId, credit);
  }
  const map = new Map<string, number>();
  for (const credit of byBooking.values()) {
    map.set(credit.corporateAccountId, (map.get(credit.corporateAccountId) ?? 0) + credit.netCents);
  }
  return map;
}

export async function companyNames(accountIds: string[]) {
  if (accountIds.length === 0) return new Map<string, string>();
  const rows = await db
    .select({
      id: schema.corporateContacts.id,
      company: schema.corporateContacts.companyName,
      name: schema.corporateContacts.name,
    })
    .from(schema.corporateContacts)
    .where(inArray(schema.corporateContacts.id, accountIds));
  return new Map(rows.map((row) => [row.id, row.company?.trim() || row.name]));
}

function figuresForMonth(
  links: Awaited<ReturnType<typeof syncCompanyBookings>>,
  names: Map<string, string>,
  bookings: PaidBooking[],
  credits: RefundCredit[],
  month: string,
  onIso: string,
  issued: Map<string, Date> = new Map(),
  commissioned: Set<string> = new Set(),
) {
  const refunds = refundsForMonth(credits, month, issued, commissioned);
  const lines: IntroducerInvoiceLine[] = [];
  const companies: CompanyCommission[] = [];
  const bookingIds: string[] = [];
  const inCycle = (booking: PaidBooking) => {
    if (commissioned.has(booking.id)) return false;
    return booking.day.slice(0, 7) <= month;
  };
  for (const link of links) {
    const mine = bookings.filter((booking) => booking.corporateAccountId === link.corporateAccountId && inCycle(booking));
    bookingIds.push(...mine.map((booking) => booking.id));
    const netPaidCents = mine.reduce((sum, booking) => sum + booking.netCents, 0);
    const rateOn = `${month}-28` > onIso ? onIso : `${month}-28`;
    const rateBp = commissionBasisPoints(link.firstCompletedBookingDate, rateOn);
    const commissionCents = Math.round((netPaidCents * rateBp) / 10_000);
    const companyName = names.get(link.corporateAccountId) ?? "Corporate client";
    companies.push({
      linkId: link.id,
      corporateAccountId: link.corporateAccountId,
      companyName,
      dateOfIntroduction: link.dateOfIntroduction,
      firstCompletedBookingDate: link.firstCompletedBookingDate,
      scheduleAPdfUrl: link.scheduleAPdfUrl,
      accountYearLabel: tierLabel(link.firstCompletedBookingDate, onIso),
      rateBp,
      rate: formatRate(rateBp),
      nextStepDown: nextStepDownDate(link.firstCompletedBookingDate, onIso),
      netPaidCents,
      commissionCents,
    });
    if (netPaidCents !== 0 || commissionCents !== 0) {
      lines.push({
        kind: "commission",
        corporateAccountId: link.corporateAccountId,
        companyName,
        accountYear: link.firstCompletedBookingDate ? Number(tierLabel(link.firstCompletedBookingDate, rateOn).match(/Year (\d+)/)?.[1] ?? 1) : 1,
        rateBp,
        netPaidCents,
        commissionCents,
      });
    }
    const refundNet = refunds.get(link.corporateAccountId) ?? 0;
    if (refundNet > 0) {
      const credit = Math.round((refundNet * rateBp) / 10_000);
      lines.push({
        kind: "adjustment",
        corporateAccountId: link.corporateAccountId,
        companyName,
        accountYear: link.firstCompletedBookingDate ? accountYearFrom(link.firstCompletedBookingDate, rateOn) : 1,
        rateBp,
        netPaidCents: -refundNet,
        commissionCents: -credit,
        note: "Prior-period booking refund",
      });
    }
  }
  const subtotalExVat = lines.reduce((sum, line) => sum + line.commissionCents, 0);
  return { companies, lines, subtotalExVat, bookingIds };
}

function accountYearFrom(firstCompleted: string, onIso: string) {
  return Number(tierLabel(firstCompleted, onIso).match(/Year (\d+)/)?.[1] ?? 1);
}

/** `exceptInvoiceId`: leave that invoice out, so recalculating it (a reopened discrepancy) finds its own bookings again. */
async function loadCommissionInputs(introducerId: string, exceptInvoiceId?: string) {
  const links = await syncCompanyBookings(introducerId);
  const accountIds = links.map((link) => link.corporateAccountId);
  const [names, bookings, credits, invoices] = await Promise.all([
    companyNames(accountIds),
    paidBookings(accountIds),
    refundCredits(accountIds),
    db
      .select({
        id: schema.introducerInvoices.id,
        start: schema.introducerInvoices.billingPeriodStart,
        createdAt: schema.introducerInvoices.createdAt,
        commissionedBookingIds: schema.introducerInvoices.commissionedBookingIds,
      })
      .from(schema.introducerInvoices)
      .where(eq(schema.introducerInvoices.introducerId, introducerId)),
  ]);
  const others = invoices.filter((row) => row.id !== exceptInvoiceId);
  const issued = new Map(others.map((row) => [row.start.slice(0, 7), row.createdAt]));
  const commissioned = new Set<string>();
  for (const invoice of others) {
    const stored = invoice.commissionedBookingIds ?? [];
    const ids = stored.length > 0
      ? stored
      : bookings
          .filter((booking) => booking.day.slice(0, 7) === invoice.start.slice(0, 7) && booking.paidAt && booking.paidAt.getTime() <= invoice.createdAt.getTime())
          .map((booking) => booking.id);
    for (const id of ids) commissioned.add(id);
  }
  return { links, names, bookings, credits, issued, commissioned };
}

/** Paid-in-full revenue and commission for one introducer in one Amsterdam month, plus prior-period refund credits. */
export async function monthCommission(introducerId: string, month: string, onIso = amsterdamToday(), exceptInvoiceId?: string) {
  const input = await loadCommissionInputs(introducerId, exceptInvoiceId);
  const figures = figuresForMonth(input.links, input.names, input.bookings, input.credits, month, onIso, input.issued, input.commissioned);
  return { ...figures, bookings: input.bookings, byCompany: new Map(input.links.map((link) => [link.corporateAccountId, link])) };
}

/** The same live figures for several months, loading each introducer's paid bookings once. */
export async function commissionMonths(introducerId: string, months: string[], onIso = amsterdamToday()) {
  const input = await loadCommissionInputs(introducerId);
  const out = new Map<string, { netCents: number; commissionCents: number }>();
  const commissioned = new Set(input.commissioned);
  for (const month of [...months].sort()) {
    const figures = figuresForMonth(input.links, input.names, input.bookings, input.credits, month, onIso, input.issued, commissioned);
    for (const id of figures.bookingIds) commissioned.add(id);
    out.set(month, {
      netCents: figures.lines.filter((line) => line.kind === "commission").reduce((sum, line) => sum + line.netPaidCents, 0),
      commissionCents: figures.subtotalExVat,
    });
  }
  return out;
}

export async function introducerMonthTotals(introducerIds: string[], month: string) {
  const out = new Map<string, { netCents: number; commissionCents: number }>();
  for (const id of introducerIds) {
    const result = await monthCommission(id, month);
    out.set(id, {
      netCents: result.lines.filter((line) => line.kind === "commission").reduce((sum, line) => sum + line.netPaidCents, 0),
      commissionCents: result.subtotalExVat,
    });
  }
  return out;
}
