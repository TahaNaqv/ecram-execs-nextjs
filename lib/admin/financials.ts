import "server-only";
import { and, asc, desc, eq, ilike, inArray, or, sql, type SQL } from "drizzle-orm";
import { bookingEuros } from "@/lib/admin/queries";
import {
  addDays,
  FINANCIAL_PAGE_SIZE,
  monthWindow,
  resolveRange,
  yearWindow,
  type FinancialQuery,
  type FinancialSummary,
  type PaymentStatus,
  type PresentedFinancialRow,
} from "@/lib/admin/financials-shared";
import { grossEuros, vatOf } from "@/lib/admin/financials-vat";
import { formatPickup, formatTimestamp } from "@/lib/admin/format";
import { requireAdmin } from "@/lib/auth/session";
import { db, schema } from "@/lib/db";
import type { Locale } from "@/lib/i18n/config";
import { interpolate } from "@/lib/i18n/interpolate";
import { isCorporateBooking } from "@/lib/quotes/audience";
import { REQUEST_STATUSES, type RequestStatus } from "@/lib/quotes/constants";
import { getInvoiceUrl } from "@/lib/moneybird/config";

const q = schema.quoteRequests;
const contacts = schema.corporateContacts;
const invoices = schema.bookingInvoices;
const pay = schema.payments;
const mb = schema.moneybirdInvoices;

const PAYMENT_STATUSES: readonly PaymentStatus[] = ["paid", "pending", "overdue", "refunded", "failed"];

/**
 * How a booking is settled — from money actually received, not booking status alone.
 *
 * Received = the larger of Moneybird (total − unpaid) and Mollie/manual paid net
 * (amount − refunded − charged back). Paid when received covers the booking total;
 * any remainder is Pending. Refunded when refunds wiped the receipt (or a confirmed
 * booking was cancelled after payment). Overdue is no longer used.
 *
 * The date is the pick-up (Amsterdam wall time), or the moment the booking was created when it has none.
 */
function activityAt() {
  return sql`coalesce(${q.pickupAt}::timestamp, (${q.createdAt} at time zone 'Europe/Amsterdam'))`;
}

function isCorporateSql() {
  return sql`(
    ${q.corporateContactId} is not null
    or ${q.source} in ('portal', 'website-corporate')
    or coalesce(${q.priceEstimate}->>'segment', '') = 'corporate'
  )`;
}

function wasConfirmedThenCancelled() {
  return sql`exists (
    select 1
    from ${schema.requestEvents}
    where ${schema.requestEvents.requestId} = ${q.id}
      and ${schema.requestEvents.event} = 'changes'
      and exists (
        select 1
        from jsonb_array_elements(
          case
            when jsonb_typeof(${schema.requestEvents.params}->'changes') = 'array' then ${schema.requestEvents.params}->'changes'
            else '[]'::jsonb
          end
        ) ch
        where ch->>'kind' = 'status'
          and ch->>'to' = 'cancelled'
          and ch->>'from' in ('confirmed', 'completed')
      )
  )`;
}

/** Booking total in cents (same basis as Mollie / Moneybird). */
function bookingCentsSql() {
  return sql`round(${bookingEuros()} * 100)::bigint`;
}

/** Mollie paid net for this booking (all modes the admin ledger sees). */
function molliePaidNetSql() {
  return sql`coalesce((
    select sum(${pay.amountCents} - ${pay.refundedCents} - ${pay.chargedBackCents})
    from ${pay}
    where ${pay.requestId} = ${q.id} and ${pay.status} = 'paid'
  ), 0)`;
}

function mollieRefundedSql() {
  return sql`coalesce((
    select sum(${pay.refundedCents} + ${pay.chargedBackCents})
    from ${pay}
    where ${pay.requestId} = ${q.id} and ${pay.status} = 'paid'
  ), 0)`;
}

/** Moneybird settled amount on the live invoices, if any (a company on a payment window has two: the booking fee, and the rest). */
function moneybirdPaidSql() {
  return sql`coalesce((
    select sum(greatest(coalesce(${mb.totalCents}, 0) - coalesce(${mb.unpaidCents}, coalesce(${mb.totalCents}, 0)), 0))
    from ${mb}
    where ${mb.requestId} = ${q.id} and ${mb.kind} = 'invoice' and ${mb.creditedAt} is null
  ), 0)`;
}

/**
 * Actual euros received for the booking, in cents.
 * Moneybird settled balance (bank transfer) and Mollie/manual receipts — take the larger so an
 * admin mark-Paid receipt still counts if a Moneybird refresh reopens the invoice copy.
 */
function receivedCentsSql() {
  return sql`greatest(${moneybirdPaidSql()}, ${molliePaidNetSql()})`;
}

function outstandingCentsSql() {
  return sql`greatest(${bookingCentsSql()} - ${receivedCentsSql()}, 0)`;
}

function settlementSql() {
  // Paid only when actual receipts cover the booking total — never from booking status alone.
  return sql`case
    when ${mollieRefundedSql()} > 0 and ${receivedCentsSql()} <= 0 then 'refunded'
    when ${q.status} = 'cancelled' and (${wasConfirmedThenCancelled()} or ${mollieRefundedSql()} > 0) then 'refunded'
    when ${receivedCentsSql()} > 0 and ${receivedCentsSql()} >= ${bookingCentsSql()} and ${bookingCentsSql()} > 0 then 'paid'
    when ${outstandingCentsSql()} > 0 and (
      ${q.status} in ('confirmed', 'completed', 'quoted', 'paid')
      or ${receivedCentsSql()} > 0
    ) then 'pending'
    else 'excluded'
  end`;
}

function inLedger() {
  return sql`(
    ${bookingEuros()} > 0
    and (
      ${receivedCentsSql()} > 0
      or ${mollieRefundedSql()} > 0
      or (
        ${q.status} in ('confirmed', 'completed', 'quoted', 'paid')
        and ${outstandingCentsSql()} > 0
      )
      or (${q.status} = 'cancelled' and ${wasConfirmedThenCancelled()})
    )
  )`;
}

function inWindow(from: string, to: string) {
  return sql`${activityAt()} >= ${from}::timestamp and ${activityAt()} < ${to}::timestamp`;
}

function searchTerm(value: string) {
  return `%${value.replace(/[\\%_]/g, (ch) => `\\${ch}`)}%`;
}

function conditions(query: FinancialQuery, opts: { status: boolean; search: boolean }): SQL[] {
  const window = resolveRange(query);
  const where: SQL[] = [inLedger(), inWindow(window.from, window.to)];
  if (opts.status && query.status !== "all") where.push(sql`${settlementSql()} = ${query.status}`);
  if (opts.search && query.q) {
    const term = searchTerm(query.q);
    where.push(
      or(
        ilike(q.reference, term),
        ilike(q.name, term),
        ilike(q.email, term),
        ilike(q.entity, term),
        ilike(contacts.companyName, term),
        ilike(contacts.name, term),
        sql`exists (
          select 1 from ${invoices}
          where ${invoices.requestId} = ${q.id}
            and ${invoices.fileName} ilike ${term}
        )`,
      )!,
    );
  }
  return where;
}

function asStatus(value: string): PaymentStatus {
  return (PAYMENT_STATUSES as readonly string[]).includes(value) ? (value as PaymentStatus) : "pending";
}

function asBookingStatus(value: string): RequestStatus {
  return (REQUEST_STATUSES as readonly string[]).includes(value) ? (value as RequestStatus) : "confirmed";
}

function num(value: unknown): number {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
}

export async function getFinancialSummary(query: FinancialQuery): Promise<FinancialSummary> {
  await requireAdmin();
  const period = resolveRange(query);
  const month = monthWindow();
  const year = yearWindow();
  // Settlement and received cents are worked out once per booking, then every card reads that row.
  // inLedger keeps New/unpriced noise out of Pending while Paid still requires real receipts.
  const ledger = db
    .select({
      euros: bookingEuros().as("euros"),
      received: sql<string>`(${receivedCentsSql()}::numeric / 100)`.as("received"),
      outstanding: sql<string>`(${outstandingCentsSql()}::numeric / 100)`.as("outstanding"),
      refundedAmt: sql<string>`(${mollieRefundedSql()}::numeric / 100)`.as("refunded_amt"),
      status: sql<string>`${q.status}`.as("status"),
      activity: activityAt().as("activity"),
      corporate: isCorporateSql().as("corporate"),
      settlement: settlementSql().as("settlement"),
    })
    .from(q)
    .where(inLedger())
    .as("ledger");
  const during = (from: string, to: string) =>
    sql`${ledger.activity} >= ${from}::timestamp and ${ledger.activity} < ${to}::timestamp`;
  // Every card reads received euros (Mollie / Moneybird), never booking status alone.
  // Month and YTD use their own calendar windows so they cannot mirror a single period figure.
  const receivedIn = (from: string, to: string) =>
    sql`${ledger.received} > 0 and ${ledger.settlement} <> 'refunded' and ${during(from, to)}`;
  const outstandingIn = (from: string, to: string) =>
    sql`${ledger.outstanding} > 0 and ${ledger.settlement} <> 'refunded' and ${during(from, to)}`;
  const [row] = await db
    .select({
      periodRevenue: sql<string>`coalesce(round(sum(${ledger.received}) filter (where ${receivedIn(period.from, period.to)}), 2), 0)`,
      monthRevenue: sql<string>`coalesce(round(sum(${ledger.received}) filter (where ${receivedIn(month.from, month.to)}), 2), 0)`,
      ytdRevenue: sql<string>`coalesce(round(sum(${ledger.received}) filter (where ${receivedIn(year.from, year.to)}), 2), 0)`,
      // Paid = sum of actual receipts; Pending = unpaid remainder. Partial bookings contribute to both.
      paid: sql<string>`coalesce(round(sum(${ledger.received}) filter (where ${receivedIn(period.from, period.to)}), 2), 0)`,
      paidCount: sql<number>`count(*) filter (where ${receivedIn(period.from, period.to)})`.mapWith(Number),
      pending: sql<string>`coalesce(round(sum(${ledger.outstanding}) filter (where ${outstandingIn(period.from, period.to)}), 2), 0)`,
      pendingCount: sql<number>`count(*) filter (where ${outstandingIn(period.from, period.to)})`.mapWith(Number),
      refunded: sql<string>`coalesce(round(sum(greatest(${ledger.refundedAmt}, ${ledger.euros})) filter (where ${ledger.settlement} = 'refunded' and ${during(period.from, period.to)}), 2), 0)`,
      refundedCount: sql<number>`count(*) filter (where ${ledger.settlement} = 'refunded' and ${during(period.from, period.to)})`.mapWith(Number),
      // Average of actual paid amounts on bookings that received money in the period (not booking status).
      abv: sql<string | null>`round(avg(${ledger.received}) filter (where ${receivedIn(period.from, period.to)}), 2)`,
      completedCount: sql<number>`count(*) filter (where ${receivedIn(period.from, period.to)})`.mapWith(Number),
      corporateRevenue: sql<string>`coalesce(round(sum(${ledger.received}) filter (where ${receivedIn(period.from, period.to)} and ${ledger.corporate}), 2), 0)`,
      publicRevenue: sql<string>`coalesce(round(sum(${ledger.received}) filter (where ${receivedIn(period.from, period.to)} and not ${ledger.corporate}), 2), 0)`,
    })
    .from(ledger);

  return {
    periodRevenue: num(row?.periodRevenue),
    monthRevenue: num(row?.monthRevenue),
    ytdRevenue: num(row?.ytdRevenue),
    paid: num(row?.paid),
    paidCount: num(row?.paidCount),
    pending: num(row?.pending),
    pendingCount: num(row?.pendingCount),
    overdue: 0,
    overdueCount: 0,
    refunded: num(row?.refunded),
    refundedCount: num(row?.refundedCount),
    abv: row?.abv == null ? null : num(row.abv),
    completedCount: num(row?.completedCount),
    corporateRevenue: num(row?.corporateRevenue),
    publicRevenue: num(row?.publicRevenue),
  };
}

type LedgerRow = {
  id: string;
  reference: string;
  service: string;
  name: string;
  entity: string | null;
  itinerary: string | null;
  collection: string | null;
  destination: string | null;
  destinations: string[] | null;
  durationHours: number | null;
  pickupAt: string | null;
  createdAt: Date;
  quotedAmount: string | null;
  priceEstimate: unknown;
  corporateContactId: string | null;
  source: string;
  companyName: string | null;
  bookingStatus: string;
  settlement: string;
  activityAt: string;
  receivedCents: number;
  outstandingCents: number;
  refundedCents: number;
};

function sortExpr(query: FinancialQuery): SQL {
  if (query.sort === "amount") return bookingEuros();
  if (query.sort === "reference") return sql`${q.reference}`;
  if (query.sort === "client") {
    return sql`case when ${isCorporateSql()} then coalesce(${contacts.companyName}, ${q.entity}, ${q.name}) else ${q.name} end`;
  }
  if (query.sort === "status") return settlementSql();
  return activityAt();
}

async function selectLedger(query: FinancialQuery, limit: number, offset: number): Promise<{ rows: LedgerRow[]; total: number }> {
  const where = and(...conditions(query, { status: true, search: true }));
  const order = query.dir === "asc" ? asc(sortExpr(query)) : desc(sortExpr(query));
  const [rows, [counted]] = await Promise.all([
    db
      .select({
        id: q.id,
        reference: q.reference,
        service: q.service,
        name: q.name,
        entity: q.entity,
        itinerary: q.itinerary,
        collection: q.collection,
        destination: q.destination,
        destinations: q.destinations,
        durationHours: q.durationHours,
        pickupAt: q.pickupAt,
        createdAt: q.createdAt,
        quotedAmount: q.quotedAmount,
        priceEstimate: q.priceEstimate,
        corporateContactId: q.corporateContactId,
        source: q.source,
        companyName: contacts.companyName,
        bookingStatus: q.status,
        settlement: sql<string>`${settlementSql()}`,
        activityAt: sql<string>`to_char(${activityAt()}, 'YYYY-MM-DD"T"HH24:MI:SS')`,
        receivedCents: sql<number>`${receivedCentsSql()}`.mapWith(Number),
        outstandingCents: sql<number>`${outstandingCentsSql()}`.mapWith(Number),
        refundedCents: sql<number>`${mollieRefundedSql()}`.mapWith(Number),
      })
      .from(q)
      .leftJoin(contacts, eq(contacts.id, q.corporateContactId))
      .where(where)
      .orderBy(order, asc(q.reference))
      .limit(limit)
      .offset(offset),
    db
      .select({ total: sql<number>`count(*)::int`.mapWith(Number) })
      .from(q)
      .leftJoin(contacts, eq(contacts.id, q.corporateContactId))
      .where(where),
  ]);
  return { rows: rows as LedgerRow[], total: num(counted?.total) };
}

async function attachInvoices(rows: LedgerRow[]): Promise<Map<string, { id: string; fileName: string; count: number }>> {
  const map = new Map<string, { id: string; fileName: string; count: number }>();
  if (rows.length === 0) return map;
  const found = await db
    .select({ requestId: invoices.requestId, id: invoices.id, fileName: invoices.fileName })
    .from(invoices)
    .where(inArray(invoices.requestId, rows.map((row) => row.id)))
    .orderBy(desc(invoices.createdAt));
  for (const invoice of found) {
    const existing = map.get(invoice.requestId);
    if (!existing) map.set(invoice.requestId, { id: invoice.id, fileName: invoice.fileName, count: 1 });
    else existing.count += 1;
  }
  return map;
}

type MoneybirdRef = { number: string; state: string; moneybirdId: string | null; url: string | null; paymentUrl: string | null };

/** Each row's Moneybird invoice with a number (the live one, else the latest), shown beside the uploaded PDFs. */
async function attachMoneybird(rows: LedgerRow[]): Promise<Map<string, MoneybirdRef>> {
  const map = new Map<string, MoneybirdRef>();
  if (rows.length === 0) return map;
  const mb = schema.moneybirdInvoices;
  const found = await db
    .select({
      requestId: mb.requestId,
      number: mb.number,
      state: mb.state,
      moneybirdId: mb.moneybirdId,
      url: mb.url,
      paymentUrl: mb.paymentUrl,
      creditedAt: mb.creditedAt,
    })
    .from(mb)
    .where(and(inArray(mb.requestId, rows.map((row) => row.id)), eq(mb.kind, "invoice"), sql`(${mb.number} is not null or ${mb.moneybirdId} is not null)`))
    // The main invoice before the booking fee's own (a company on a payment window has both)
    .orderBy(sql`(${mb.part} = 'booking_fee')`, desc(mb.createdAt))
    .catch(() => []);
  for (const inv of found) {
    if (!inv.requestId || (!inv.number && !inv.moneybirdId)) continue;
    const existing = map.get(inv.requestId);
    if (!existing || (!inv.creditedAt && existing.state === "credited")) {
      map.set(inv.requestId, {
        number: inv.number ?? "",
        state: inv.creditedAt ? "credited" : inv.state,
        moneybirdId: inv.moneybirdId,
        url: inv.url,
        paymentUrl: inv.paymentUrl,
      });
    }
  }
  return map;
}

export type PresentLabels = {
  services: Record<string, string>;
  /** "{hours}" — how an hourly booking with no destination is described. */
  hourly: string;
};

function routeOf(row: LedgerRow, hourly: string): string {
  if (row.service === "bespoke") {
    const text = [row.entity, row.itinerary].map((part) => part?.trim()).filter(Boolean).join(" · ");
    return text || "—";
  }
  const stops = [row.collection, ...(Array.isArray(row.destinations) ? row.destinations : [])].filter((part): part is string => Boolean(part?.trim()));
  if (row.destination?.trim() && row.destination.trim() !== stops[stops.length - 1]) stops.push(row.destination.trim());
  if (stops.length > 0) return stops.join(" → ");
  if (row.durationHours) return interpolate(hourly, { hours: row.durationHours });
  return "—";
}

export function presentLedger(
  rows: LedgerRow[],
  invoicesByRequest: Map<string, { id: string; fileName: string; count: number }>,
  locale: Locale,
  labels: PresentLabels,
  moneybirdByRequest: Map<string, MoneybirdRef> = new Map(),
): PresentedFinancialRow[] {
  return rows.map((row) => {
    const corporate = isCorporateBooking({
      corporateContactId: row.corporateContactId,
      source: row.source,
      priceEstimate: asSegment(row.priceEstimate),
    });
    const company = (row.companyName || row.entity || "").trim();
    const person = row.name.trim();
    const gross = grossEuros({ quotedAmount: row.quotedAmount, priceEstimate: asTotal(row.priceEstimate) });
    const vat = vatOf(gross, row.priceEstimate);
    const sign = row.settlement === "refunded" ? -1 : 1;
    const invoice = invoicesByRequest.get(row.id);
    const mbInvoice = moneybirdByRequest.get(row.id);
    const received = Math.max(0, num(row.receivedCents) / 100);
    const outstanding = Math.max(0, num(row.outstandingCents) / 100);
    const refunded = Math.max(0, num(row.refundedCents) / 100);
    return {
      id: row.id,
      reference: row.reference,
      when: row.pickupAt ? formatPickup(row.pickupAt, locale) : formatTimestamp(row.createdAt, locale),
      client: corporate ? company || person : person,
      clientSub: corporate
        ? company && person && company.toLowerCase() !== person.toLowerCase()
          ? person
          : null
        : company || null,
      corporate,
      service: labels.services[row.service] ?? row.service,
      route: routeOf(row, labels.hourly),
      gross: sign * gross,
      vatLow: sign * vat.low,
      vatHigh: sign * vat.high,
      vatEstimated: vat.estimated,
      status: asStatus(row.settlement),
      bookingStatus: asBookingStatus(row.bookingStatus),
      received,
      outstanding,
      refunded,
      invoiceId: invoice?.id ?? null,
      invoiceCount: invoice?.count ?? 0,
      invoiceFile: invoice?.fileName ?? null,
      moneybirdNumber: mbInvoice?.number || null,
      moneybirdState: mbInvoice?.state ?? null,
      moneybirdHref: mbInvoice ? getInvoiceUrl(mbInvoice) : null,
      activityAt: row.activityAt,
    };
  });
}

function asSegment(value: unknown): { segment: "corporate" | "public" } | null {
  if (!value || typeof value !== "object" || !("segment" in value)) return null;
  const segment = (value as { segment?: unknown }).segment;
  return segment === "corporate" || segment === "public" ? { segment } : null;
}

function asTotal(value: unknown): { total?: unknown } | null {
  if (!value || typeof value !== "object" || !("total" in value)) return null;
  return { total: (value as { total?: unknown }).total };
}

export async function getFinancialPage(query: FinancialQuery, locale: Locale, labels: PresentLabels) {
  await requireAdmin();
  const [summary, ledger] = await Promise.all([
    getFinancialSummary(query),
    selectLedger(query, FINANCIAL_PAGE_SIZE, (query.page - 1) * FINANCIAL_PAGE_SIZE),
  ]);
  const [invoicesByRequest, moneybirdByRequest] = await Promise.all([attachInvoices(ledger.rows), attachMoneybird(ledger.rows)]);
  return {
    summary,
    rows: presentLedger(ledger.rows, invoicesByRequest, locale, labels, moneybirdByRequest),
    total: ledger.total,
  };
}

const SPAN_ROW_LIMIT = 5_000;

export type FinancialBundle = {
  rows: PresentedFinancialRow[];
  summaries: Record<"today" | "week" | "month", FinancialSummary>;
  /** Inclusive start and exclusive end covering today, this week, and this month. */
  bounds: { from: string; to: string };
};

/** One ledger read for the preset windows, plus each window's summary. Tab switches then filter this set. */
export async function getFinancialBundle(
  filter: Pick<FinancialQuery, "status" | "q">,
  locale: Locale,
  labels: PresentLabels,
): Promise<FinancialBundle> {
  await requireAdmin();
  const base: FinancialQuery = { range: "month", status: filter.status, q: filter.q, sort: "date", dir: "desc", page: 1 };
  const windows = {
    today: resolveRange({ ...base, range: "today" }),
    week: resolveRange({ ...base, range: "week" }),
    month: resolveRange({ ...base, range: "month" }),
  };
  const from = [windows.today.from, windows.week.from, windows.month.from].sort()[0];
  const to = [windows.today.to, windows.week.to, windows.month.to].sort().at(-1)!;
  const span: FinancialQuery = { ...base, range: "custom", from, to: addDays(to, -1) };
  const [today, week, month, ledger] = await Promise.all([
    getFinancialSummary({ ...base, range: "today" }),
    getFinancialSummary({ ...base, range: "week" }),
    getFinancialSummary({ ...base, range: "month" }),
    selectLedger(span, SPAN_ROW_LIMIT, 0),
  ]);
  const [invoicesByRequest, moneybirdByRequest] = await Promise.all([attachInvoices(ledger.rows), attachMoneybird(ledger.rows)]);
  return {
    rows: presentLedger(ledger.rows, invoicesByRequest, locale, labels, moneybirdByRequest),
    summaries: { today, week, month },
    bounds: { from, to },
  };
}

/** Custom range rows and summary. Callers skip this when the dates already sit inside a loaded bundle. */
export async function getCustomFinancials(query: FinancialQuery, locale: Locale, labels: PresentLabels) {
  await requireAdmin();
  const [summary, ledger] = await Promise.all([
    getFinancialSummary(query),
    selectLedger({ ...query, page: 1 }, SPAN_ROW_LIMIT, 0),
  ]);
  const [invoicesByRequest, moneybirdByRequest] = await Promise.all([attachInvoices(ledger.rows), attachMoneybird(ledger.rows)]);
  return {
    summary,
    rows: presentLedger(ledger.rows, invoicesByRequest, locale, labels, moneybirdByRequest),
  };
}

const CSV_EXPORT_LIMIT = 10_000;

/**
 * One spreadsheet cell. Quotes only when the value contains a comma, a quote, or a line break, and doubles
 * any quote inside. A leading = + - or @ is prefixed so a spreadsheet does not treat the cell as a formula.
 */
function csvCell(value: string): string {
  const flat = value.replace(/[\r\n]+/g, " ").replace(/[ \t\u00a0\u202f]+/g, " ").trim();
  const safe = /^[=+\-@]/.test(flat) ? `'${flat}` : flat;
  if (/[",\r\n]/.test(safe)) return `"${safe.replaceAll('"', '""')}"`;
  return safe;
}

/** Plain decimal euros, so "1.234,56" cannot become two columns. */
function csvMoney(value: number): string {
  const amount = Number.isFinite(value) ? value : 0;
  return amount.toFixed(2);
}

export type CsvLabels = {
  headers: [string, string, string, string, string, string, string, string, string, string, string, string];
  status: Record<PaymentStatus, string>;
  business: string;
  public: string;
};

/** Comma-separated, UTF-8 with BOM. Amounts are plain decimals; text that contains a comma is quoted. */
export function toFinancialCsv(rows: PresentedFinancialRow[], labels: CsvLabels): string {
  const lines = [
    labels.headers.map((header) => csvCell(header)).join(","),
    ...rows.map((row) =>
      [
        csvCell(row.reference),
        csvCell(row.when),
        csvCell(row.clientSub ? `${row.client} — ${row.clientSub}` : row.client),
        csvCell(row.corporate ? labels.business : labels.public),
        csvCell(row.service),
        csvCell(row.route),
        csvMoney(row.gross),
        csvMoney(row.vatLow),
        csvMoney(row.vatHigh),
        csvMoney(row.vatLow + row.vatHigh),
        csvCell(labels.status[row.status]),
        csvCell([row.moneybirdNumber, row.invoiceFile].filter(Boolean).join(" · ")),
      ].join(","),
    ),
  ];
  return `\uFEFF${lines.join("\r\n")}\r\n`;
}

export async function exportFinancialCsv(query: FinancialQuery, locale: Locale, present: PresentLabels, labels: CsvLabels): Promise<string> {
  await requireAdmin();
  const ledger = await selectLedger({ ...query, page: 1 }, CSV_EXPORT_LIMIT, 0);
  const [invoicesByRequest, moneybirdByRequest] = await Promise.all([attachInvoices(ledger.rows), attachMoneybird(ledger.rows)]);
  return toFinancialCsv(presentLedger(ledger.rows, invoicesByRequest, locale, present, moneybirdByRequest), labels);
}
