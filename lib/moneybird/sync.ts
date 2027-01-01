import "server-only";
import { and, asc, desc, eq, inArray, isNotNull, isNull, sql } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { amsterdamToday } from "@/lib/admin/financials-shared";
import { getDictionary } from "@/lib/i18n/get-dictionary";
import { spokenLocale, type Locale } from "@/lib/i18n/config";
import { localizedPath } from "@/lib/i18n/pathnames";
import { mollieConfigured } from "@/lib/mollie/config";
import { guestUrl } from "@/lib/quotes/guest-link";
import { centsOf, formatCurrency } from "@/lib/pricing/rates";
import { centsFromMoney, invoiceWorkflowFor, moneybird, moneyFromCents, MoneybirdError, salesTaxRates, type MoneybirdContact, type MoneybirdSalesInvoice } from "./client";
import { externalInvoiceUrl, getInvoiceUrl, moneybirdConfig, publicInvoiceUrl } from "./config";
export { getInvoiceUrl };
import {
  creditSplit,
  guestCustomerId,
  invoiceCents,
  invoiceLines,
  invoiceReference,
  type InvoiceLine,
  lineGrossCents,
  netFromInclusive,
  partnerCustomerId,
  splitName,
  type Rate,
} from "./invoice";
import { INVOICE_MAIL, INVOICE_WORDS } from "./words";
import { amsterdamDay, bookingBalanceDueOn, daysBetween, serviceFeeCents } from "@/lib/payments/schedule";
import { hasOnlinePayment, hasUnrecordedPayment, recordingOn } from "./recording";
import { corporateTerm, dueInterval, paymentWindow, restInvoiceDue, restLines, tripEndDay, workflowKind, type InvoicePart, type PaymentWindow } from "./terms";

/**
 * Keeps a booking's Moneybird invoice in step with the booking (the client's choice, 13 Nov 2026):
 * - confirmed (or completed) and no invoice yet: make one, check its total, and send it;
 * - out of confirmed before it was sent: the unsent draft is removed;
 * - cancelled after it was sent: nothing until the team chooses a full credit or a cancellation fee (creditBooking).
 *
 * Only bookings made or confirmed from the moment Moneybird was connected are invoiced by themselves (see `eligibleSql`);
 * an older one is invoiced only when the team asks for it on the booking's page.
 *
 * Every step can be run again. Each row is worked on under a lease (`claimed_at`, 5 minutes), so a status change and the
 * sweeper never work on the same invoice at once, and a crash only delays the work until the lease runs out. Each
 * Moneybird id is saved the moment Moneybird returns it, so a rerun picks up where the last one stopped instead of making
 * a second invoice. A failure never undoes the booking's own change: it is kept on the row (`last_error`) for the admin.
 */

const t = schema.moneybirdInvoices;
const LEASE_MINUTES = 5;
/** A booking confirmed this long before the first Moneybird call still counts as confirmed after it went live. */
const GRACE_MINUTES = 15;
/** Moneybird's states for an invoice that has been sent. */
const SENT_STATES = ["open", "scheduled", "pending_payment", "reminded", "late", "paid", "uncollectible"] as const;
/** Sent but not settled: the sweeper asks Moneybird about these. */
const OPEN_STATES = ["open", "scheduled", "pending_payment", "reminded", "late"] as const;
/** Errors that a retry cannot fix until something changes; the sweeper leaves them to the team. */
export const LASTING_ERRORS = ["billing_missing", "no_amount", "total_mismatch", "rejected", "fee_too_high", "fee_not_separable"] as const;
const SINCE_KEY = "moneybird_since";
/** Every invoice the portal makes is in English (the client, 30 Dec 2026: the Moneybird workflows are English too). */
export const INVOICE_LOCALE: Locale = "en";

export type Delivery = "Email" | "Manual";
type Row = typeof t.$inferSelect;
type Booking = typeof schema.quoteRequests.$inferSelect;
type Partner = typeof schema.corporateContacts.$inferSelect;
export type SyncResult = { status: "off" | "busy" | "missing" | "skipped" | "done" | "waiting" | "failed"; error?: string };

export const isSent = (row: Pick<Row, "number" | "sentAt" | "state">) =>
  Boolean(row.number || row.sentAt || (SENT_STATES as readonly string[]).includes(row.state));
const invoiceSent = (inv: MoneybirdSalesInvoice) => isSent({ number: inv.invoice_id, sentAt: null, state: inv.state });

export const describeError = (err: unknown): string => {
  if (err instanceof MoneybirdError) {
    // A 4xx other than a rate limit or a missing record will not pass on a second try: it needs a person
    const lasting = err.status >= 400 && err.status < 500 && err.status !== 429 && err.status !== 404;
    return `${lasting ? "rejected: " : ""}${err.message}`.slice(0, 500);
  }
  const cause = err instanceof Error && err.cause instanceof Error ? err.cause.message : "";
  const message = err instanceof Error ? err.message : String(err);
  const detail = message.startsWith("Failed query:") && cause ? cause : message;
  return detail.replace(/\s+/g, " ").slice(0, 500);
};

const lastingSql = () =>
  sql.join(
    LASTING_ERRORS.map((code) => sql`${t.lastError} like ${`${code}%`}`),
    sql` or `,
  );
const leaseFreeSql = () => sql`(${t.claimedAt} is null or ${t.claimedAt} < now() - make_interval(mins => ${LEASE_MINUTES}))`;

/** A kept service fee's invoice (the customer cancelled a booking paid at booking): reference EE-XXXXXX-FEE. */
const FEE_SUFFIX = "-FEE";
const isFeeRow = (row: Pick<Row, "reference">) => row.reference.endsWith(FEE_SUFFIX);

/**
 * A company on a payment window gets two invoices per booking (the client, 30 Dec 2026; lib/moneybird/terms.ts): the
 * booking fee (part "booking_fee", reference EE-XXXXXX-BF) and the rest of the fare (part "rest", the booking's own
 * reference). "The main invoice" below is the one that is not the booking fee's: "rest", or "full" for everyone else.
 */
const BOOKING_FEE_SUFFIX = "-BF";
const isBookingFee = (row: Pick<Row, "part">) => row.part === "booking_fee";
const partReference = (reference: string, part: InvoicePart, attempt: number) =>
  part === "booking_fee" ? `${reference}${BOOKING_FEE_SUFFIX}${attempt > 1 ? `-R${attempt}` : ""}` : invoiceReference(reference, attempt);
const mainPartSql = () => sql`${t.part} <> 'booking_fee'`;

/** Cancelled before approval (not declined by the team), paid at booking, and never invoiced: the kept fee is invoiced. */
async function feeInvoiceDue(requestId: string): Promise<boolean> {
  const [r] = await db.select().from(schema.quoteRequests).where(eq(schema.quoteRequests.id, requestId)).limit(1);
  if (!r || r.status !== "cancelled" || !r.paymentPlan || r.declinedAt) return false;
  if (!(await hasOnlinePayment(requestId))) return false;
  const [invoiced] = await db.select({ id: t.id }).from(t).where(and(eq(t.requestId, requestId), isNotNull(t.number))).limit(1);
  return !invoiced;
}

const longDay = (iso: string, locale: Locale) =>
  new Intl.DateTimeFormat(locale === "nl" ? "nl-NL" : "en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(`${iso}T12:00:00Z`));

/**
 * When Moneybird went live: MONEYBIRD_SINCE when the server sets it, else the moment this code first ran with Moneybird
 * connected (kept in app_settings). Delete that setting (or set MONEYBIRD_SINCE) when Moneybird is connected again after
 * a pause, or the bookings confirmed during the pause are invoiced too.
 */
async function goLive(): Promise<string> {
  const fixed = process.env.MONEYBIRD_SINCE?.trim();
  if (fixed && Number.isFinite(Date.parse(fixed))) return new Date(fixed).toISOString();
  await db
    .insert(schema.appSettings)
    .values({ key: SINCE_KEY, value: { at: new Date().toISOString() } })
    .onConflictDoNothing();
  const [row] = await db.select({ value: schema.appSettings.value }).from(schema.appSettings).where(eq(schema.appSettings.key, SINCE_KEY)).limit(1);
  const at = (row?.value as { at?: string } | undefined)?.at;
  return at && Number.isFinite(Date.parse(at)) ? at : new Date().toISOString();
}

/**
 * SQL for a quote_requests row aliased `q`: it is Moneybird's to invoice by itself. It was invoiced before, or it was made
 * or confirmed (by the team, or by a partner accepting a quote) after Moneybird went live. A booking confirmed earlier and
 * only completed now is not: it was not invoiced through Moneybird, and is left to the team.
 */
function eligibleSql(since: string) {
  const from = sql`(${since}::timestamptz - make_interval(mins => ${GRACE_MINUTES}))`;
  return sql`(
    exists (select 1 from ${t} m where m.request_id = q.id)
    or q.created_at >= ${from}
    or exists (
      select 1 from ${schema.requestEvents} e
      where e.request_id = q.id
        and e.created_at >= ${from}
        and (
          e.event = 'partner_accepted'
          or (e.event = 'changes' and e.params->'changes' @> '[{"kind":"status","to":"confirmed"}]'::jsonb)
        )
    )
  )`;
}

/** Whether the booking is invoiced by itself (otherwise only when the team asks for it on its page). */
export async function invoiceEligible(requestId: string): Promise<boolean> {
  if (!moneybirdConfig()) return false;
  const since = await goLive();
  const [row] = await db.execute<{ ok: boolean }>(sql`select ${eligibleSql(since)} as ok from ${schema.quoteRequests} q where q.id = ${requestId}`);
  return Boolean(row?.ok);
}

/** Takes the row's lease (free, or left by a run that stopped): the row as it now is, or null when someone holds it. */
export async function lease(id: string): Promise<Row | null> {
  const [row] = await db
    .update(t)
    .set({ claimedAt: new Date() })
    .where(and(eq(t.id, id), leaseFreeSql()))
    .returning();
  return row ?? null;
}

const save = (id: string, patch: Partial<Row>) => db.update(t).set({ ...patch, updatedAt: new Date() }).where(eq(t.id, id));
export const release = (id: string, patch: Partial<Row> = {}) => save(id, { ...patch, claimedAt: null });

export function fromInvoice(inv: MoneybirdSalesInvoice): Partial<Row> {
  const state = String(inv.state);
  const hosted = externalInvoiceUrl({ url: inv.url, public_url: inv.public_url, payment_url: inv.payment_url });
  const payment = publicInvoiceUrl({ url: inv.payment_url, paymentUrl: inv.payment_url });
  return {
    moneybirdId: String(inv.id),
    number: inv.invoice_id ?? null,
    state,
    totalCents: centsFromMoney(inv.total_price_incl_tax),
    unpaidCents: centsFromMoney(inv.total_unpaid),
    // Only the hosted /external/…/sales_invoice link is stored. A missing url on a later
    // read must not wipe one already saved (Moneybird omits it until the invoice is sent).
    ...(hosted ? { url: hosted } : {}),
    ...(payment ? { paymentUrl: payment } : {}),
    sentAt: inv.sent_at ? new Date(inv.sent_at) : (SENT_STATES as readonly string[]).includes(state) ? new Date() : null,
    paidAt: state === "paid" ? (inv.paid_at ? new Date(inv.paid_at) : new Date()) : null,
    // The due date as Moneybird has it (also after someone changed it there); a draft has none yet
    ...(/^\d{4}-\d{2}-\d{2}$/.test(inv.due_date ?? "") ? { dueOn: inv.due_date! } : {}),
  };
}

async function logEvent(requestId: string | null, event: "mb_invoice" | "mb_credit", number: string | null, adminId: string | null = null) {
  if (!requestId) return;
  await db.insert(schema.requestEvents).values({ requestId, adminId, event, params: { number: number ?? undefined } });
}

async function loadBooking(requestId: string): Promise<{ r: Booking; partner: Partner | null } | null> {
  const [r] = await db.select().from(schema.quoteRequests).where(eq(schema.quoteRequests.id, requestId)).limit(1);
  if (!r) return null;
  const [partner] = r.corporateContactId
    ? await db.select().from(schema.corporateContacts).where(eq(schema.corporateContacts.id, r.corporateContactId)).limit(1)
    : [];
  return { r, partner: partner ?? null };
}

async function bookingStatus(requestId: string): Promise<string | null> {
  const [row] = await db.select({ status: schema.quoteRequests.status }).from(schema.quoteRequests).where(eq(schema.quoteRequests.id, requestId)).limit(1);
  return row?.status ?? null;
}

const invoiceable = (status: string | null) => status === "confirmed" || status === "paid" || status === "completed";

/** The booking's main invoice (the whole booking, or the rest of the fare): never the booking fee's own invoice. */
export async function liveInvoice(requestId: string): Promise<Row | null> {
  const [row] = await db
    .select()
    .from(t)
    .where(and(eq(t.requestId, requestId), eq(t.kind, "invoice"), isNull(t.creditedAt), mainPartSql()))
    .limit(1);
  return row ?? null;
}

/** The booking fee's own invoice, for a company on a payment window. */
export async function liveFeeInvoice(requestId: string): Promise<Row | null> {
  const [row] = await db
    .select()
    .from(t)
    .where(and(eq(t.requestId, requestId), eq(t.kind, "invoice"), isNull(t.creditedAt), eq(t.part, "booking_fee")))
    .limit(1);
  return row ?? null;
}

/** Every live invoice of the booking, the booking fee's first. */
export async function liveInvoices(requestId: string): Promise<Row[]> {
  const rows = await db.select().from(t).where(and(eq(t.requestId, requestId), eq(t.kind, "invoice"), isNull(t.creditedAt)));
  return rows.sort((a, b) => Number(isBookingFee(b)) - Number(isBookingFee(a)));
}

const livePart = (requestId: string, part: InvoicePart) => (part === "booking_fee" ? liveFeeInvoice(requestId) : liveInvoice(requestId));

/** What a partner's invoice needs before it may be sent: a Dutch invoice to a company carries its address. */
export const billingComplete = (p: Pick<Partner, "billingStreet" | "billingPostcode" | "billingCity">) =>
  Boolean(p.billingStreet?.trim() && p.billingPostcode?.trim() && p.billingCity?.trim());

async function findContact(customerId: string): Promise<MoneybirdContact | null> {
  try {
    return await moneybird<MoneybirdContact>("GET", `contacts/customer_id/${encodeURIComponent(customerId)}.json`);
  } catch (err) {
    if (err instanceof MoneybirdError && err.status === 404) return null;
    throw err;
  }
}

/** Makes the contact, or adopts the one another run made at the same moment (the customer number is then taken). */
async function createContact(customerId: string, fields: Record<string, unknown>): Promise<MoneybirdContact> {
  try {
    return await moneybird<MoneybirdContact>("POST", "contacts.json", { contact: { ...fields, customer_id: customerId } });
  } catch (err) {
    if (err instanceof MoneybirdError && err.status >= 400 && err.status < 500) {
      const found = await findContact(customerId);
      if (found) return found;
    }
    throw err;
  }
}

/** The Moneybird contact the invoice is addressed to: the partner's company, or the guest (and their company, if given). */
export async function ensureContact(r: Booking, partner: Partner | null, workflowId?: string): Promise<string> {
  if (partner) {
    const fields = {
      company_name: partner.companyName?.trim() || partner.name,
      ...(partner.companyName?.trim() ? {} : splitName(partner.name)),
      address1: partner.billingStreet,
      zipcode: partner.billingPostcode,
      city: partner.billingCity,
      country: partner.billingCountry || "NL",
      phone: partner.phone ?? undefined,
      chamber_of_commerce: partner.kvkNumber ?? undefined,
      tax_number: partner.vatNumber ?? undefined,
      send_invoices_to_email: partner.invoiceEmail || partner.email,
      send_invoices_to_attention: partner.name,
      delivery_method: "Email",
      ...(workflowId ? { invoice_workflow_id: workflowId } : {}),
    };
    let id = partner.moneybirdContactId;
    if (id) {
      try {
        await moneybird("PATCH", `contacts/${id}.json`, { contact: fields });
      } catch (err) {
        // Removed in Moneybird meanwhile: make it again below
        if (!(err instanceof MoneybirdError && err.status === 404)) throw err;
        id = null;
      }
    }
    if (!id) {
      const customerId = partnerCustomerId(partner.id);
      const found = await findContact(customerId);
      if (found) await moneybird("PATCH", `contacts/${found.id}.json`, { contact: fields });
      const contact = found ?? (await createContact(customerId, fields));
      id = String(contact.id);
      await db.update(schema.corporateContacts).set({ moneybirdContactId: id }).where(eq(schema.corporateContacts.id, partner.id));
    }
    return id;
  }
  const customerId = guestCustomerId(r.email, r.entity);
  const found = await findContact(customerId);
  const name = splitName(r.name);
  const fields = {
    ...(r.entity?.trim() ? { company_name: r.entity.trim(), send_invoices_to_attention: r.name } : {}),
    firstname: name.firstname || undefined,
    lastname: name.lastname || r.name,
    chamber_of_commerce: r.entityKvk ?? undefined,
    phone: r.phone || undefined,
    send_invoices_to_email: r.email,
    delivery_method: "Email",
    ...(workflowId ? { invoice_workflow_id: workflowId } : {}),
  };
  if (found) {
    try {
      await moneybird("PATCH", `contacts/${found.id}.json`, { contact: fields });
    } catch (err) {
      if (!(err instanceof MoneybirdError && err.status === 404)) {
        console.warn(`[moneybird] updating contact ${found.id} failed:`, err instanceof Error ? err.message : err);
      }
    }
    return String(found.id);
  }
  const created = await createContact(customerId, fields);
  return String(created.id);
}

async function findByReference(reference: string): Promise<MoneybirdSalesInvoice | null> {
  try {
    const inv = await moneybird<MoneybirdSalesInvoice & { original_sales_invoice_id?: string | null }>(
      "GET",
      `sales_invoices/find_by_reference/${encodeURIComponent(reference)}.json`,
    );
    // A credit invoice copies the reference of the invoice it credits: never adopt one as the booking's invoice
    if (!inv || inv.original_sales_invoice_id || centsFromMoney(inv.total_price_incl_tax) < 0) return null;
    return inv;
  } catch (err) {
    if (err instanceof MoneybirdError && err.status === 404) return null;
    throw err;
  }
}

export async function getInvoice(id: string): Promise<MoneybirdSalesInvoice | null> {
  try {
    return await moneybird<MoneybirdSalesInvoice>("GET", `sales_invoices/${id}.json`);
  } catch (err) {
    if (err instanceof MoneybirdError && err.status === 404) return null;
    throw err;
  }
}

export async function deleteDraft(id: string): Promise<void> {
  try {
    await moneybird("DELETE", `sales_invoices/${id}.json`);
  } catch (err) {
    if (!(err instanceof MoneybirdError && err.status === 404)) throw err;
  }
}

/**
 * The payment window the booking's invoice is made with, or null when it is paid in full on confirmation. Only a company
 * account's booking made on a window has one; the account's window on the day the invoice is made counts, so a change of
 * window reaches the invoices made after it and no others.
 */
export function invoiceTerm(
  r: Pick<Booking, "invoiceTermsDays"> & Partial<Pick<Booking, "paymentPlan">>,
  partner: Pick<Partner, "paymentTermsDays"> | null,
): PaymentWindow | null {
  if (!partner) return null;
  // A booking made without a window is paid at booking in full when its company has no window (the team withdrew its
  // terms, the client 30 Dec 2026), or when it was made to be paid at booking (it has a payment plan)
  if (!paymentWindow(r.invoiceTermsDays) && (r.paymentPlan || !paymentWindow(partner.paymentTermsDays))) return null;
  return corporateTerm(partner.paymentTermsDays, r.invoiceTermsDays);
}

/**
 * The same for one invoice row. A booking that already has its booking fee invoiced on a window keeps a window for the
 * rest of the fare, also when the booking's own window was taken away afterwards: the row carries the fee invoice's
 * (`termDays`, set when the row is made), and the account's window on the day counts when it still has one.
 */
function rowTerm(r: Pick<Booking, "invoiceTermsDays"> & Partial<Pick<Booking, "paymentPlan">>, partner: Pick<Partner, "paymentTermsDays"> | null, row: Pick<Row, "part" | "termDays">): PaymentWindow | null {
  const term = invoiceTerm(r, partner);
  if (term != null || row.part === "full" || !partner) return term;
  return corporateTerm(partner.paymentTermsDays, row.termDays ?? r.invoiceTermsDays);
}

/**
 * Whether the invoice is paid online on the booking's page once it is confirmed: Mollie is on, and the booking was made
 * under the pay-at-booking rules. Otherwise (Mollie off, a booking quoted by hand) it is paid by bank transfer before
 * the ride, as it always was.
 */
const paidOnline = (r: Pick<Booking, "paymentPlan">) => mollieConfigured() && Boolean(r.paymentPlan);

/**
 * Days from today until the invoice is due (lib/moneybird/terms.ts). A company on a payment window: the window after the
 * invoice date for the booking fee, the window after the trip for the rest. Everyone else pays in full on confirmation, so
 * the invoice is due on its own date. A kept fee's invoice is paid already: due at once.
 */
function firstDueDays(r: Booking, partner: Partner | null, row: Row): number {
  if (isFeeRow(row)) return 0;
  const today = amsterdamToday();
  const term = rowTerm(r, partner, row);
  if (term == null) {
    // Only a booking on the earlier fee-first way has a later card charge; its invoice is due that day
    const balanceOn = bookingBalanceDueOn(r);
    if (balanceOn) return Math.max(0, daysBetween(today, balanceOn));
    if (paidOnline(r)) return 0;
    // Not paid online: by bank transfer, by the day of the ride
    return /^\d{4}-\d{2}-\d{2}/.test(r.pickupAt ?? "") ? Math.max(0, daysBetween(today, r.pickupAt!.slice(0, 10))) : 0;
  }
  return dueInterval({ part: row.part, term, today, tripEnd: tripEndDay(r.pickupAt, r.returnAt) });
}

/** YYYY-MM-DD, `days` after today in Amsterdam */
function daysFromToday(days: number): string {
  const at = new Date(`${amsterdamToday()}T12:00:00Z`);
  at.setUTCDate(at.getUTCDate() + days);
  return at.toISOString().slice(0, 10);
}

/** The booking fee excl. VAT (€12.50), as the booking's own price has it; 0 when the price has none. */
const bookingFeeNet = (r: Pick<Booking, "priceEstimate">) => centsOf(r.priceEstimate?.fee) ?? 0;

/** The booking's invoice lines for `cents`, the whole booking: its rides, add-ons and fee, and charges that joined its total. */
async function fullLines(r: Booking, reference: string, cents: number): Promise<InvoiceLine[]> {
  const locale = INVOICE_LOCALE;
  const dict = await getDictionary(locale);
  // Close protection added after booking that joined the total: its own line at its own VAT
  const charges = await db
    .select({ description: schema.bookingCharges.description, cents: schema.bookingCharges.amountCents, vatBasisPoints: schema.bookingCharges.vatBasisPoints })
    .from(schema.bookingCharges)
    .where(and(eq(schema.bookingCharges.requestId, r.id), eq(schema.bookingCharges.billing, "balance"), eq(schema.bookingCharges.status, "active")));
  return invoiceLines(
    {
      reference,
      service: r.service,
      collection: r.collection,
      destination: r.destination,
      durationHours: r.durationHours,
      pickupAt: r.pickupAt,
      returnAt: r.returnAt,
      passengers: r.passengers,
      vehicle: r.vehicle,
      vehicles: r.vehicles,
      locale,
      quotedAmount: r.quotedAmount,
      priceEstimate: r.priceEstimate ?? null,
      charges,
    },
    { services: dict.services, addOns: dict.addOns },
    cents,
  );
}

/**
 * Whether the booking gets two invoices (the booking fee, and the rest of the fare): a company on a payment window, whose
 * price has the fee and whose lines let it be taken out at its own 21%. Otherwise it gets one invoice for everything.
 */
async function splitsInTwo(r: Booking, partner: Partner | null): Promise<boolean> {
  if (invoiceTerm(r, partner) == null) return false;
  const total = invoiceCents({ quotedAmount: r.quotedAmount, priceEstimate: r.priceEstimate ?? null });
  const fee = bookingFeeNet(r);
  if (total == null || fee <= 0) return false;
  const feeGross = lineGrossCents(fee, "high");
  if (total <= feeGross) return false;
  return restLines(await fullLines(r, r.reference, total), fee, INVOICE_WORDS[INVOICE_LOCALE].fee, total - feeGross) != null;
}

/** What the row's invoice is for, in cents incl. VAT: the kept fee, the booking fee, the rest of the fare, or everything. */
function partCents(row: Row, r: Booking): number | null {
  if (isFeeRow(row)) return serviceFeeCents(r.priceEstimate);
  const total = invoiceCents({ quotedAmount: r.quotedAmount, priceEstimate: r.priceEstimate ?? null });
  if (row.part === "full") return total;
  const fee = bookingFeeNet(r);
  if (fee <= 0) return null;
  const feeGross = lineGrossCents(fee, "high");
  if (isBookingFee(row)) return feeGross;
  return total != null && total > feeGross ? total - feeGross : null;
}

async function createDraft(r: Booking, partner: Partner | null, row: Row, cents: number): Promise<MoneybirdSalesInvoice> {
  const config = moneybirdConfig()!;
  const locale = INVOICE_LOCALE;
  const term = rowTerm(r, partner, row);
  const [rates, workflowId] = await Promise.all([salesTaxRates(), invoiceWorkflowFor(workflowKind(term)).catch(() => undefined)]);
  // Only a company's contact keeps the workflow as its own default; a guest's contact is left as Moneybird has it
  const contactId = await ensureContact(r, partner, partner ? workflowId : undefined);
  const words = INVOICE_WORDS[locale];
  let lines: InvoiceLine[];
  if (isFeeRow(row)) {
    // The customer cancelled a booking paid at booking: the service fee is not refunded, so it is invoiced on its own
    lines = [{ description: `${r.reference} · ${words.feeKept}`, cents, rate: "high", ledger: "extras" }];
  } else if (isBookingFee(row)) {
    // A company on a payment window: the booking fee on an invoice of its own, excl. VAT (Moneybird adds the 21%)
    lines = [{ description: `${r.reference} · ${words.fee}`, cents: bookingFeeNet(r), rate: "high", ledger: "extras" }];
  } else if (row.part === "rest") {
    // … and the rest of the fare: the booking's lines without the fee
    const fee = bookingFeeNet(r);
    const rest = restLines(await fullLines(r, row.reference, cents + lineGrossCents(fee, "high")), fee, words.fee, cents);
    if (!rest) throw new Error("fee_not_separable: the booking fee is not a 21% line of its own on this booking");
    lines = rest;
  } else lines = await fullLines(r, row.reference, cents);
  const balanceOn = isFeeRow(row) || term != null ? null : bookingBalanceDueOn(r);
  const firstDue = firstDueDays(r, partner, row);
  // A company's invoice carries the workflow's own payment conditions (the client's words: bank details and the invoice
  // number as the reference). An invoice paid online on confirmation says so; any other is paid by bank transfer.
  const conditions =
    term != null ? null : balanceOn ? words.balanceByCard(longDay(balanceOn, locale)) : !isFeeRow(row) && paidOnline(r) ? words.payOnConfirmation : words.paymentConditions;
  if (term !== row.termDays) await save(row.id, { termDays: term });
  return moneybird<MoneybirdSalesInvoice>("POST", "sales_invoices.json", {
    sales_invoice: {
      contact_id: contactId,
      reference: row.reference,
      currency: "EUR",
      // Fee-only invoices bill the €12.50 already taken, tax-inclusive. Every other line is excl. VAT so Moneybird
      // adds 9% or 21% once, matching the admin receipt.
      prices_are_incl_tax: isFeeRow(row),
      first_due_interval: firstDue,
      language: locale,
      ...(workflowId ? { workflow_id: workflowId } : {}),
      ...(conditions ? { payment_conditions: conditions } : {}),
      details_attributes: lines.map((line) => ({
        description: line.description,
        price: moneyFromCents(line.cents),
        amount: "1",
        tax_rate_id: line.rate === "low" ? rates.low : rates.high,
        ledger_account_id: line.ledger === "rides" ? config.ledgerRides : config.ledgerExtras,
      })),
    },
  });
}

/**
 * Our words above Moneybird's own block (which repeats the number, dates and amount, and has the "view invoice" button):
 * a greeting, the booking, and the due date Moneybird itself shows, so the two never disagree.
 */
function invoiceEmail(r: Booking, partner: Partner | null, row: Row, inv: MoneybirdSalesInvoice, cents: number): string {
  const locale = INVOICE_LOCALE;
  const mail = INVOICE_MAIL[locale];
  const term = rowTerm(r, partner, row);
  const link = mollieConfigured() && !isFeeRow(row) ? payLink(r) : null;
  // A draft may not carry its due date yet: the same term the draft was made with gives the same day
  const due = /^\d{4}-\d{2}-\d{2}$/.test(inv.due_date ?? "") ? inv.due_date! : daysFromToday(firstDueDays(r, partner, row));
  const who = partner?.name || r.name;
  return [
    mail.greeting(who),
    "",
    mail.intro,
    "",
    ...(inv.invoice_id ? [`${mail.invoice}: ${inv.invoice_id}`] : []),
    `${mail.reference}: ${r.reference}`,
    `${mail.outstanding}: ${formatCurrency(cents / 100)}`,
    `${mail.dueDate}: ${longDay(due, locale)}`,
    ...(link ? ["", `${mail.payOnline}: ${link}`] : []),
    // The email is written before the invoice has its number, so the sentence does not need one
    ...(term != null ? [mail.payByBank(inv.invoice_id || null)] : []),
  ].join("\n");
}

/** The customer's own page for the booking, where it is paid online: the partner's portal, or the guest's link. */
function payLink(r: Booking): string | null {
  try {
    const href = r.corporateContactId
      ? `${process.env.SITE_URL ?? ""}${localizedPath("/corporate-partner/account/booking", spokenLocale(r.locale))}?ref=${encodeURIComponent(r.reference)}`
      : guestUrl(r, spokenLocale(r.locale));
    return /^https?:\/\//.test(href) ? href : null;
  } catch {
    return null;
  }
}

/**
 * A draft that waited (Moneybird was down, billing details were missing) is dated the day it is sent, so the days to its
 * due date are worked out again for that day: the rest of the fare stays due the window after the trip.
 */
async function freshDue(inv: MoneybirdSalesInvoice, r: Booking, partner: Partner | null, row: Row): Promise<MoneybirdSalesInvoice> {
  const have = Number(inv.first_due_interval);
  const want = firstDueDays(r, partner, row);
  if (inv.first_due_interval == null || !Number.isFinite(have) || have === want) return inv;
  return moneybird<MoneybirdSalesInvoice>("PATCH", `sales_invoices/${inv.id}.json`, { sales_invoice: { first_due_interval: want } });
}

export async function send(inv: MoneybirdSalesInvoice, delivery: Delivery, email: string, message?: string): Promise<MoneybirdSalesInvoice> {
  return moneybird<MoneybirdSalesInvoice>("PATCH", `sales_invoices/${inv.id}/send_invoice.json`, {
    sales_invoice_sending:
      delivery === "Email"
        ? { delivery_method: "Email", email_address: email, ...(message ? { email_message: message } : {}) }
        : { delivery_method: "Manual" },
  });
}

const recipient = (r: Booking, partner: Partner | null) => (partner ? partner.invoiceEmail || partner.email : r.email);

async function rowHasId(id: string): Promise<boolean> {
  const [row] = await db.select({ id: t.moneybirdId }).from(t).where(eq(t.id, id)).limit(1);
  return Boolean(row?.id);
}

/** Makes (or finishes) the booking's invoice on a leased row. */
async function issue(row: Row, r: Booking, partner: Partner | null): Promise<SyncResult> {
  const cents = partCents(row, r);
  if (cents == null) {
    await release(row.id, { state: row.moneybirdId ? row.state : "failed", lastError: "no_amount" });
    return { status: "failed", error: "no_amount" };
  }
  if (partner && !billingComplete(partner)) {
    await release(row.id, { state: row.moneybirdId ? row.state : "failed", lastError: "billing_missing" });
    return { status: "failed", error: "billing_missing" };
  }
  try {
    let inv: MoneybirdSalesInvoice | null = row.moneybirdId ? await getInvoice(row.moneybirdId) : await findByReference(row.reference);
    if (inv && invoiceSent(inv)) {
      await release(row.id, { ...fromInvoice(inv), lastError: null });
      await logEvent(row.requestId, "mb_invoice", inv.invoice_id);
      return { status: "done" };
    }
    // A draft that no longer adds up, or that still prices lines inclusive of VAT, is made again.
    // Inclusive unit prices (523.20, 1,210.00, 15.13) with prices_are_incl_tax true match the booking
    // total and would otherwise be sent on, so Moneybird would not show the excl-VAT lines.
    const staleInclusiveDraft = Boolean(inv && !isFeeRow(row) && inv.prices_are_incl_tax !== false);
    if (inv && (staleInclusiveDraft || centsFromMoney(inv.total_price_incl_tax) !== cents)) {
      await deleteDraft(String(inv.id));
      await save(row.id, { moneybirdId: null, state: "claimed" });
      inv = null;
    }
    if (!inv) {
      inv = await createDraft(r, partner, row, cents);
      await save(row.id, { moneybirdId: String(inv.id), state: "draft", totalCents: centsFromMoney(inv.total_price_incl_tax) });
    }
    const total = centsFromMoney(inv.total_price_incl_tax);
    if (total !== cents) {
      const error = `total_mismatch: Moneybird ${moneyFromCents(total)}, booking ${moneyFromCents(cents)}`;
      await release(row.id, { state: "failed", lastError: error });
      return { status: "failed", error };
    }
    // The booking may have been cancelled while the invoice was being made: then it is not sent (a kept fee's invoice is
    // for a cancelled booking, so it is)
    if (!isFeeRow(row) && !invoiceable(await bookingStatus(r.id))) {
      await deleteDraft(String(inv.id));
      await release(row.id, { state: "void", creditedAt: new Date(), lastError: null });
      return { status: "done" };
    }
    inv = await freshDue(inv, r, partner, row);
    let sent = await send(inv, (row.delivery as Delivery) ?? "Email", recipient(r, partner), invoiceEmail(r, partner, row, inv, cents));
    if (!externalInvoiceUrl(sent)) {
      const fresh = await getInvoice(String(sent.id)).catch(() => null);
      if (fresh) sent = fresh;
    }
    await release(row.id, { ...fromInvoice(sent), lastError: null });
    await logEvent(row.requestId, "mb_invoice", sent.invoice_id);
    return { status: "done" };
  } catch (err) {
    const error = describeError(err);
    console.error(`[moneybird] invoice for ${row.reference} failed:`, error);
    // Keep any existing Moneybird id / totals / state on the local row; only record the error.
    const hasId = await rowHasId(row.id);
    await release(row.id, hasId ? { lastError: error } : { state: "failed", lastError: error });
    return { status: "failed", error };
  }
}

/** An invoice that was never sent, for a booking that is no longer confirmed: nothing was invoiced, so it simply goes. */
async function voidUnsent(row: Row): Promise<SyncResult> {
  try {
    const inv = row.moneybirdId ? await getInvoice(row.moneybirdId) : await findByReference(row.reference);
    if (inv && invoiceSent(inv)) {
      // It was sent after all (a run that stopped before it could save that): keep it, and let the team credit it
      await release(row.id, { ...fromInvoice(inv), lastError: null });
      return { status: "waiting" };
    }
    if (inv) await deleteDraft(String(inv.id));
    await release(row.id, { state: "void", creditedAt: new Date(), lastError: null });
    return { status: "done" };
  } catch (err) {
    const error = describeError(err);
    await release(row.id, { lastError: error });
    return { status: "failed", error };
  }
}

/**
 * Brings the booking's invoice in step with its status. Safe to call any number of times, from any path that changes a
 * booking (always after the change is saved). `deliver` says how a new invoice reaches the customer: by Moneybird's email,
 * or "Manual" (numbered and booked, but not emailed) when the team chose not to notify them. `force` invoices a booking
 * confirmed before Moneybird went live, when the team asks for it.
 */
export async function syncBooking(requestId: string, opts: { deliver?: Delivery; force?: boolean; locale?: Locale } = {}): Promise<SyncResult> {
  if (!moneybirdConfig()) return { status: "off" };
  const status = await bookingStatus(requestId);
  if (status == null) return { status: "missing" };
  const lives = await liveInvoices(requestId);
  const main = lives.find((row) => !isBookingFee(row)) ?? null;
  const fee = lives.find(isBookingFee) ?? null;

  // Which invoices the booking has. What is there already decides it (a booking never changes between one invoice and
  // two); otherwise a company on a payment window gets the booking fee's invoice now, and the rest of the fare once the
  // trip is six months away or nearer.
  let parts: InvoicePart[];
  if (!invoiceable(status)) parts = lives.length > 0 ? lives.map((row) => row.part) : ["full"];
  else if (main?.part === "full") parts = ["full"];
  else {
    const loaded = await loadBooking(requestId);
    if (!loaded) return { status: "missing" };
    // Invoiced again after a credit (a reissue, a new approval): the same shape as before, one invoice stays one
    const before = fee || main ? null : await lastMainPart(requestId);
    const two = Boolean(fee || main) || before === "rest" || (before !== "full" && (await splitsInTwo(loaded.r, loaded.partner)));
    parts = !two ? ["full"] : main || restInvoiceDue(loaded.r.pickupAt, amsterdamToday()) ? ["booking_fee", "rest"] : ["booking_fee"];
  }

  // One after the other (one contact in Moneybird, never made twice at once); the result that most needs attention is told
  const ORDER: SyncResult["status"][] = ["failed", "busy", "missing", "waiting", "skipped", "done", "off"];
  let worst: SyncResult = { status: "done" };
  for (const part of parts) {
    const result = await syncPart(requestId, part, opts);
    if (ORDER.indexOf(result.status) < ORDER.indexOf(worst.status)) worst = result;
  }
  return worst;
}

/** The part of the booking's last main invoice that was credited ("full" or "rest"); null when it never had one. */
async function lastMainPart(requestId: string): Promise<InvoicePart | null> {
  const [row] = await db
    .select({ part: t.part })
    .from(t)
    // A kept service fee's own invoice (-FEE) says nothing about how the booking itself is invoiced
    .where(and(eq(t.requestId, requestId), eq(t.kind, "invoice"), isNotNull(t.creditedAt), isNotNull(t.number), mainPartSql(), sql`${t.reference} not like ${`%${FEE_SUFFIX}`}`))
    .orderBy(desc(t.createdAt))
    .limit(1);
  return row?.part ?? null;
}

/** One of the booking's invoices (see `syncBooking`): made, finished, or taken away while it was never sent. */
async function syncPart(requestId: string, part: InvoicePart, opts: { deliver?: Delivery; force?: boolean; locale?: Locale }): Promise<SyncResult> {
  const status = await bookingStatus(requestId);
  if (status == null) return { status: "missing" };
  const live = await livePart(requestId, part);

  let row: Row | null = null;
  if (invoiceable(status)) {
    if (live && isSent(live)) {
      // The ride's date may have moved: an invoice due the window after the trip follows it
      await followTrip(live).catch((err) => console.error(`[moneybird] due date of ${live.reference}:`, describeError(err)));
      return { status: "done" };
    }
    if (live) {
      row = await lease(live.id);
      if (!row) return { status: "busy" };
      if (opts.deliver && !row.moneybirdId && opts.deliver !== row.delivery) {
        await save(row.id, { delivery: opts.deliver });
        row = { ...row, delivery: opts.deliver };
      }
    } else {
      if (!opts.force && !(await invoiceEligible(requestId))) return { status: "skipped" };
      // Never one invoice for everything beside a booking fee invoice, nor the other way round
      const others = await liveInvoices(requestId);
      if (part === "full" ? others.some((o) => o.part !== "full") : others.some((o) => o.part === "full")) return { status: "failed", error: "part_conflict" };
      const feeTerm = part === "rest" ? (others.find(isBookingFee)?.termDays ?? null) : null;
      const [last] = await db
        .select({ attempt: t.attempt })
        .from(t)
        // The booking fee's invoice counts its own attempts
        .where(and(eq(t.requestId, requestId), eq(t.kind, "invoice"), part === "booking_fee" ? eq(t.part, "booking_fee") : mainPartSql()))
        .orderBy(desc(t.attempt))
        .limit(1);
      const attempt = (last?.attempt ?? 0) + 1;
      const [booking] = await db.select({ reference: schema.quoteRequests.reference }).from(schema.quoteRequests).where(eq(schema.quoteRequests.id, requestId)).limit(1);
      if (!booking) return { status: "missing" };
      [row] = await db
        .insert(t)
        .values({
          requestId,
          reference: partReference(booking.reference, part, attempt),
          attempt,
          kind: "invoice",
          part,
          termDays: feeTerm,
          state: "claimed",
          delivery: opts.deliver ?? "Email",
          claimedAt: new Date(),
        })
        .onConflictDoNothing()
        .returning();
      if (!row) return { status: "busy" };
    }
  } else if (!live) {
    // Cancelled by the customer before it was approved, with the service fee paid at booking: the fee is kept, and invoiced
    if (part !== "full" || !(await feeInvoiceDue(requestId))) return { status: "done" };
    const [booking] = await db.select({ reference: schema.quoteRequests.reference }).from(schema.quoteRequests).where(eq(schema.quoteRequests.id, requestId)).limit(1);
    if (!booking) return { status: "missing" };
    [row] = await db
      .insert(t)
      .values({ requestId, reference: `${booking.reference}${FEE_SUFFIX}`, attempt: 1, kind: "invoice", state: "claimed", delivery: opts.deliver ?? "Email", claimedAt: new Date() })
      .onConflictDoNothing()
      .returning();
    if (!row) return { status: "busy" };
  } else {
    if (isSent(live)) return { status: "waiting" };
    row = await lease(live.id);
    if (!row) return { status: "busy" };
  }

  // Read the booking again under the lease: it may have changed while the lease was being taken
  const leased = row;
  let loaded: Awaited<ReturnType<typeof loadBooking>>;
  try {
    loaded = await loadBooking(requestId);
  } catch (err) {
    await release(leased.id);
    throw err;
  }
  if (!loaded) {
    await release(leased.id);
    return { status: "missing" };
  }
  if (!invoiceable(loaded.r.status)) {
    if (isFeeRow(leased)) return issue(leased, loaded.r, loaded.partner);
    if (!isSent(leased)) return voidUnsent(leased);
    await release(leased.id);
    return { status: "waiting" };
  }
  return issue(leased, opts.locale ? { ...loaded.r, locale: opts.locale } : loaded.r, loaded.partner);
}

/** One sync after the other, for several bookings at once (a partner's billing details arriving). */
export async function syncBookings(requestIds: string[]): Promise<void> {
  for (const id of requestIds) {
    const result = await syncBooking(id).catch((err) => ({ status: "failed" as const, error: describeError(err) }));
    if (result.status === "failed") console.error(`[moneybird] ${id}: ${result.error}`);
  }
}

type CreditDetail = { id: string; description?: string; price?: string; amount?: string; tax_rate_id?: string; ledger_account_id?: string };
const FEE_WORDS = new Set([INVOICE_WORDS.en.fee, INVOICE_WORDS.nl.fee]);

/**
 * Credits the sent invoice of a cancelled booking: all of it (`feeCents` 0), or all but the cancellation fee the team keeps.
 * The credit is sent the way the invoice was. When the invoice was not paid, the two are settled against each other so
 * Moneybird stops sending reminders (only the fee, if any, stays open). When it was paid, the money is refunded by hand.
 * Until the credit has gone out, the team may change their mind about the fee: the unsent credit is made again.
 */
export async function creditBooking(requestId: string, feeCents: number, adminId: string | null, opts: { keepFeeLine?: boolean; reissue?: boolean; part?: "booking_fee" } = {}): Promise<SyncResult> {
  if (!moneybirdConfig()) return { status: "off" };
  const status = await bookingStatus(requestId);
  // The booking fee's own invoice (a company on a payment window) is only ever credited for a cancelled booking, in full
  const feePart = opts.part === "booking_fee";
  if (feePart && (opts.reissue || opts.keepFeeLine || feeCents > 0)) return { status: "failed", error: "not_cancelled" };
  if (status !== "cancelled" && !opts.reissue) return { status: "failed", error: "not_cancelled" };
  if (opts.reissue && status !== "confirmed" && status !== "completed") return { status: "failed", error: "not_cancelled" };
  const live = feePart ? await liveFeeInvoice(requestId) : await liveInvoice(requestId);
  if (!live || !isSent(live) || !live.moneybirdId) return { status: "failed", error: "nothing_to_credit" };
  // A payment taken online but not yet recorded on the invoice: record it first (lib/mollie), or the credit would
  // settle an invoice the customer had already paid
  if (recordingOn() && (await hasUnrecordedPayment(requestId))) return { status: "failed", error: "payment_not_recorded" };
  // Not recorded by this site at all (Moneybird matches Mollie itself): never settle against an invoice paid online
  const paidOnlineElsewhere = !recordingOn() && (await hasOnlinePayment(requestId));
  const total = live.totalCents ?? 0;
  const fee = Math.max(0, Math.round(feeCents));
  if (opts.keepFeeLine) {
    // Only with the service fee on a line of its own (an agreed price folds it into another line): never a guessed split
    const original = await getInvoice(live.moneybirdId);
    const feeLines = ((original?.details ?? []) as CreditDetail[]).filter((d) => d.description && FEE_WORDS.has(d.description.trim()));
    if (feeLines.length !== 1) return { status: "failed", error: "no_fee_line" };
  }
  if (!(await lease(live.id))) return { status: "busy" };
  const originalId = live.moneybirdId;

  let credit: Row | undefined;
  try {
    [credit] = await db.select().from(t).where(and(eq(t.kind, "credit"), eq(t.creditOf, live.id))).limit(1);
    if (!credit || !isSent(credit)) {
      if (fee >= total) {
        await release(live.id);
        return { status: "failed", error: "fee_too_high" };
      }
      if (!credit) {
        [credit] = await db
          .insert(t)
          .values({ requestId, reference: live.reference, attempt: live.attempt, kind: "credit", part: live.part, creditOf: live.id, state: "claimed", delivery: live.delivery, feeCents: fee, keepFeeLine: Boolean(opts.keepFeeLine), claimedAt: new Date() })
          .onConflictDoNothing()
          .returning();
        if (!credit) {
          await release(live.id);
          return { status: "busy" };
        }
      } else if ((credit.feeCents ?? 0) !== fee || credit.keepFeeLine !== Boolean(opts.keepFeeLine)) {
        // Another choice before it went out: the unsent credit is made again with the new fee
        if (credit.moneybirdId) await deleteDraft(credit.moneybirdId);
        const keepFeeLine = Boolean(opts.keepFeeLine);
        await save(credit.id, { moneybirdId: null, state: "claimed", feeCents: fee, keepFeeLine, lastError: null });
        credit = { ...credit, moneybirdId: null, state: "claimed", feeCents: fee, keepFeeLine };
      }
    }
  } catch (err) {
    await release(live.id);
    throw err;
  }

  const creditRow = credit;
  const keep = creditRow.feeCents ?? 0;
  const expected = -(total - keep);
  try {
    let cr: MoneybirdSalesInvoice | null = creditRow.moneybirdId ? await getInvoice(creditRow.moneybirdId) : null;
    let sentNow = false;
    if (!isSent(creditRow)) {
      if (!cr) {
        cr = await moneybird<MoneybirdSalesInvoice>("PATCH", `sales_invoices/${originalId}/duplicate_creditinvoice.json`, {});
        await save(creditRow.id, { moneybirdId: String(cr.id), state: "draft" });
      }
      const feeLines = creditRow.keepFeeLine ? ((cr.details ?? []) as CreditDetail[]).filter((d) => d.description && FEE_WORDS.has(d.description.trim())) : [];
      if (!invoiceSent(cr) && feeLines.length === 1 && centsFromMoney(cr.total_price_incl_tax) !== expected) {
        // Keep the service fee (non-refundable, the client's rules of 15 Nov 2026): the credit is everything but the fee's
        // own line, so the VAT given back is exactly that of the rest
        cr = await moneybird<MoneybirdSalesInvoice>("PATCH", `sales_invoices/${cr.id}.json`, {
          sales_invoice: { details_attributes: [{ id: feeLines[0].id, _destroy: true }] },
        });
      }
      if (!invoiceSent(cr) && keep > 0 && centsFromMoney(cr.total_price_incl_tax) !== expected) {
        // Keep the fee: the credit's lines become what is given back per VAT rate and ledger account, the fee taken
        // from each in proportion. A credit line has a positive price and a negative amount ("-1 x"), or the reverse.
        // Excl-VAT invoices store the net price; the split is done on the gross so the credit total stays exact.
        const rates = await salesTaxRates();
        const pricesIncludeTax = (cr as { prices_are_incl_tax?: boolean }).prices_are_incl_tax !== false;
        const groups = new Map<string, { taxRateId: string; ledgerId: string; cents: number; rate: Rate }>();
        for (const d of (cr.details ?? []) as CreditDetail[]) {
          const net = -Math.round(Number(d.price ?? 0) * Number.parseFloat(d.amount ?? "1") * 100);
          if (!net) continue;
          const rate: Rate = d.tax_rate_id && d.tax_rate_id === rates.low ? "low" : "high";
          const gross = pricesIncludeTax ? net : lineGrossCents(net, rate);
          const key = `${d.tax_rate_id}|${d.ledger_account_id}`;
          const group = groups.get(key) ?? { taxRateId: String(d.tax_rate_id), ledgerId: String(d.ledger_account_id), cents: 0, rate };
          group.cents += gross;
          groups.set(key, group);
        }
        const creditLocale = INVOICE_LOCALE;
        const words = INVOICE_WORDS[creditLocale];
        const label = `${words.credit(live.number ?? live.reference)} (${words.cancellationFee}: ${formatCurrency(keep / 100)})`;
        cr = await moneybird<MoneybirdSalesInvoice>("PATCH", `sales_invoices/${cr.id}.json`, {
          sales_invoice: {
            language: creditLocale,
            details_attributes: [
              ...((cr.details ?? []) as CreditDetail[]).map((d) => ({ id: d.id, _destroy: true })),
              ...creditSplit([...groups.values()], keep).map((g) => ({
                description: label,
                price: moneyFromCents(pricesIncludeTax ? -g.cents : -netFromInclusive(g.cents, g.rate)),
                amount: "1",
                tax_rate_id: g.taxRateId,
                ledger_account_id: g.ledgerId,
              })),
            ],
          },
        });
      } else if (!invoiceSent(cr)) {
        const creditLocale = INVOICE_LOCALE;
        cr = await moneybird<MoneybirdSalesInvoice>("PATCH", `sales_invoices/${cr.id}.json`, {
          sales_invoice: { language: creditLocale },
        });
      }
      if (!invoiceSent(cr)) {
        const got = centsFromMoney(cr.total_price_incl_tax);
        if (got !== expected) {
          const error = `total_mismatch: credit ${moneyFromCents(got)}, expected ${moneyFromCents(expected)}`;
          await release(creditRow.id, { state: "failed", lastError: error });
          await release(live.id);
          return { status: "failed", error };
        }
        const loaded = await loadBooking(requestId);
        cr = await send(cr, (creditRow.delivery as Delivery) ?? "Email", loaded ? recipient(loaded.r, loaded.partner) : "");
        sentNow = true;
      }
      await save(creditRow.id, { ...fromInvoice(cr), feeCents: keep, lastError: null });
    }
    // Settle an unpaid invoice with its credit so the reminders stop (what stays open is the fee). Safe to repeat:
    // once settled, the credit has nothing left open.
    let original = await getInvoice(originalId);
    if (cr && original && !paidOnlineElsewhere && original.state !== "paid" && centsFromMoney(original.total_unpaid) > 0 && centsFromMoney(cr.total_unpaid) !== 0) {
      cr = await moneybird<MoneybirdSalesInvoice>("PATCH", `sales_invoices/${cr.id}/register_payment_creditinvoice.json`, {});
      original = (await getInvoice(originalId)) ?? original;
    }
    await release(creditRow.id, { ...(cr ? fromInvoice(cr) : {}), feeCents: keep, lastError: null });
    await release(live.id, { ...(original ? fromInvoice(original) : {}), creditedAt: new Date(), lastError: null });
    if (sentNow) await logEvent(requestId, "mb_credit", cr?.invoice_id ?? null, adminId);
    return { status: "done" };
  } catch (err) {
    const error = describeError(err);
    console.error(`[moneybird] credit for ${live.reference} failed:`, error);
    const [now] = await db.select().from(t).where(eq(t.id, creditRow.id)).limit(1);
    // A credit that went out keeps its state; only the error is noted, and the sweeper finishes the settling
    await release(creditRow.id, now && isSent(now) ? { lastError: error } : { state: now?.moneybirdId ? "draft" : "failed", lastError: error });
    await release(live.id);
    return { status: "failed", error };
  }
}

/** Reads a sent invoice's state from Moneybird again (paid, late, reminded …). */
async function refresh(row: Row): Promise<void> {
  if (!row.moneybirdId || !(await lease(row.id))) return;
  try {
    const inv = await getInvoice(row.moneybirdId);
    // Removed in Moneybird by the accountant: keep our record, say so
    // A due date that could not follow the ride stays noted while the invoice is open (the team's to-do)
    const keep = row.lastError?.startsWith(DUE_NOT_FOLLOWED) && inv && (OPEN_STATES as readonly string[]).includes(String(inv.state)) ? row.lastError : null;
    await release(row.id, inv ? { ...fromInvoice(inv), lastError: keep } : { lastError: "rejected: removed in Moneybird" });
    // Settled balance feeds paymentStatus / Financials Paid (not booking Status alone).
    if (row.requestId) {
      const { syncBookingPaymentStatus } = await import("@/lib/mollie/pay");
      await syncBookingPaymentStatus(row.requestId).catch((err) => console.error(`[moneybird] payment status for ${row.reference}:`, err));
    }
  } catch (err) {
    await release(row.id, { lastError: describeError(err) });
  }
}

/**
 * Run by cron every ten minutes (app/api/cron/moneybird): finishes work a status change could not (Moneybird down, the
 * server restarted mid-way), settles credits that went out but were not settled, invoices a booking confirmed since
 * Moneybird went live that was never picked up, and reads paid / late states back.
 */
export async function sweepMoneybird(limit = 40): Promise<{ retried: number; picked: number; refreshed: number }> {
  if (!moneybirdConfig()) return { retried: 0, picked: 0, refreshed: 0 };
  const since = await goLive();
  let retried = 0;
  let picked = 0;
  let refreshed = 0;

  // Unfinished rows, leaving out those only the team can fix
  const stuck = await db
    .select()
    .from(t)
    .where(and(isNotNull(t.requestId), inArray(t.state, ["claimed", "draft", "failed"]), leaseFreeSql(), sql`(${t.lastError} is null or not (${lastingSql()}))`))
    .orderBy(asc(t.updatedAt))
    .limit(limit);
  for (const row of stuck) {
    retried++;
    if (row.kind === "credit" && row.requestId) {
      const open = await bookingStatus(row.requestId);
      if (isBookingFee(row)) await creditBooking(row.requestId, 0, null, { part: "booking_fee" });
      else await creditBooking(row.requestId, row.feeCents ?? 0, null, { reissue: open !== "cancelled" });
    } else await syncBooking(row.requestId!);
  }

  // Credits that went out while the invoice they credit was not yet marked: settle it and mark it
  const unsettled = await db.execute<{ request_id: string; fee_cents: number | null; part: string }>(sql`
    select c.request_id, c.fee_cents, c.part
    from ${t} c join ${t} i on i.id = c.credit_of
    where c.kind = 'credit' and c.number is not null and i.credited_at is null and c.request_id is not null
    limit ${limit}
  `);
  for (const row of unsettled) {
    retried++;
    if (row.part === "booking_fee") await creditBooking(row.request_id, 0, null, { part: "booking_fee" });
    else await creditBooking(row.request_id, row.fee_cents ?? 0, null);
  }

  const missing = await db.execute<{ id: string }>(sql`
    select q.id
    from ${schema.quoteRequests} q
    where q.status in ('confirmed', 'paid', 'completed')
      and (
        (q.status <> 'paid' and not exists (select 1 from ${t} m where m.request_id = q.id and m.kind = 'invoice' and m.credited_at is null))
        -- A company on a payment window: the booking fee's invoice is out, and the trip is now six months away or nearer,
        -- so the rest of the fare is invoiced (the client, 30 Dec 2026). This is the job that sends that second invoice, also once
        -- the team has marked the booking Paid (a Paid booking with no invoice at all is left as before).
        or (
          exists (select 1 from ${t} m where m.request_id = q.id and m.kind = 'invoice' and m.credited_at is null and m.part = 'booking_fee')
          and not exists (select 1 from ${t} m where m.request_id = q.id and m.kind = 'invoice' and m.credited_at is null and m.part <> 'booking_fee')
          and (q.pickup_at is null or q.pickup_at::date <= (${amsterdamToday()}::date + interval '6 months'))
        )
      )
      and ${eligibleSql(since)}
    order by q.updated_at asc
    limit ${limit}
  `);
  for (const { id } of missing) {
    picked++;
    await syncBooking(id);
  }

  // Open invoices due the window after the trip whose ride has moved since: the due date follows (not one the team set)
  for (const row of await tripMoved(Math.min(limit, 10))) {
    retried++;
    await followTrip(row).catch((err) => console.error(`[moneybird] due date of ${row.reference}:`, describeError(err)));
  }

  const open = await db
    .select()
    .from(t)
    .where(and(isNotNull(t.moneybirdId), inArray(t.state, [...OPEN_STATES]), leaseFreeSql()))
    .orderBy(asc(t.updatedAt))
    .limit(limit);
  for (const row of open) {
    refreshed++;
    await refresh(row);
  }
  return { retried, picked, refreshed };
}

/**
 * The sent invoice no longer matches the booking. Credit it in full, then make and email a new invoice in English.
 */
export async function reissueBooking(requestId: string, adminId: string | null): Promise<SyncResult> {
  const credited = await creditBooking(requestId, 0, adminId, { reissue: true });
  if (credited.status !== "done") return credited;
  return syncBooking(requestId, { deliver: "Email", locale: "en" });
}

const DUE_NOT_FOLLOWED = "due_not_followed";
/** A due date is never set further than this after the invoice date (a slip of the hand in the year) */
const MAX_DUE_DAYS = 366;

/** A real calendar day, written YYYY-MM-DD (2027-02-30 is not one). */
function isCalendarDay(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const at = new Date(`${value}T12:00:00Z`);
  return Number.isFinite(at.getTime()) && at.toISOString().slice(0, 10) === value;
}

/**
 * Sets a sent, open invoice's due date in Moneybird, under the row's lease (released here). Moneybird works a due date
 * out from the invoice date and the days after it (`first_due_interval`), so those days are set, and the date Moneybird
 * then shows is checked and kept. `want` gives the day once the invoice (and so its invoice date) has been read; null:
 * leave it.
 */
async function setDue(row: Row, want: (invoiceDate: string, inv: MoneybirdSalesInvoice) => string | null, extra: Partial<Row> = {}): Promise<SyncResult & { dueOn?: string }> {
  try {
    const inv = await getInvoice(row.moneybirdId!);
    if (!inv) {
      await release(row.id, { lastError: "rejected: removed in Moneybird" });
      return { status: "failed", error: "not_open" };
    }
    if (!(OPEN_STATES as readonly string[]).includes(String(inv.state))) {
      await release(row.id, { ...fromInvoice(inv) });
      return { status: "failed", error: "not_open" };
    }
    const invoiceDate = isCalendarDay(inv.invoice_date ?? "") ? inv.invoice_date! : row.sentAt ? amsterdamDay(row.sentAt) : null;
    if (!invoiceDate) {
      await release(row.id);
      return { status: "failed", error: "no_invoice_date" };
    }
    const dueOn = want(invoiceDate, inv);
    if (dueOn == null || dueOn === inv.due_date) {
      await release(row.id, { ...fromInvoice(inv), ...(dueOn != null ? extra : {}), ...(dueOn != null ? { lastError: null } : {}) });
      return { status: "done", dueOn: dueOn ?? undefined };
    }
    const days = daysBetween(invoiceDate, dueOn);
    if (days < 0) {
      await release(row.id);
      return { status: "failed", error: "before_invoice_date" };
    }
    if (days > MAX_DUE_DAYS) {
      await release(row.id);
      return { status: "failed", error: "too_late" };
    }
    let changed = await moneybird<MoneybirdSalesInvoice>("PATCH", `sales_invoices/${inv.id}.json`, { sales_invoice: { first_due_interval: days } });
    // A write is checked by its own answer; only when that carries no due date is the invoice read again
    if (!changed?.due_date) changed = (await getInvoice(String(inv.id))) ?? changed;
    if (changed?.due_date !== dueOn) {
      const error = `rejected: Moneybird kept the due date ${changed?.due_date ?? "unknown"}`;
      await release(row.id, { ...(changed ? fromInvoice(changed) : {}) });
      return { status: "failed", error };
    }
    await release(row.id, { ...fromInvoice(changed), dueOn, ...extra, lastError: null });
    return { status: "done", dueOn };
  } catch (err) {
    const error = describeError(err);
    console.error(`[moneybird] due date of ${row.reference} could not be changed:`, error);
    // The invoice itself is fine: the error is told to whoever asked, not kept on the row here
    await release(row.id);
    return { status: "failed", error };
  }
}

const dueOpen = (row: Row) => row.kind === "invoice" && Boolean(row.moneybirdId) && isSent(row) && !row.creditedAt && (OPEN_STATES as readonly string[]).includes(row.state);

/**
 * Changes the due date of one sent invoice (the client, 30 Dec 2026): for this invoice only, the account's payment window
 * stays as it is. Only an invoice that is still open, to a real day from its invoice date to a year after it. From then
 * on the date is the team's: it no longer follows the ride's date.
 */
export async function changeDueDate(rowId: string, dueOn: string, adminId: string | null): Promise<SyncResult> {
  if (!moneybirdConfig()) return { status: "off" };
  if (!isCalendarDay(dueOn)) return { status: "failed", error: "invalid_date" };
  const [found] = await db.select().from(t).where(eq(t.id, rowId)).limit(1);
  if (!found) return { status: "missing" };
  if (!dueOpen(found)) return { status: "failed", error: "not_open" };
  const row = await lease(found.id);
  if (!row) return { status: "busy" };
  const result = await setDue(row, () => dueOn, { dueEditedAt: new Date(), dueEditedBy: adminId });
  if (result.status === "done" && row.requestId) {
    await db.insert(schema.requestEvents).values({ requestId: row.requestId, adminId, event: "mb_due", params: { number: row.number ?? row.reference, date: dueOn } });
  }
  return { status: result.status, ...(result.status === "failed" ? { error: result.error } : {}) } as SyncResult;
}

/**
 * The day an invoice due the window after the trip should be due, for the ride as it is now. Null when that day is not
 * after `from` (the invoice's own date): such an invoice is due on its date, and is left as it is.
 */
function dueAfterTrip(r: Pick<Booking, "pickupAt" | "returnAt">, term: number, from: string): string | null {
  const end = tripEndDay(r.pickupAt, r.returnAt);
  if (!end) return null;
  const at = new Date(`${end}T12:00:00Z`);
  at.setUTCDate(at.getUTCDate() + term);
  const day = at.toISOString().slice(0, 10);
  return day > from ? day : null;
}

/**
 * The ride's date changed after the invoice went out: an open invoice due the window after the trip (the rest of the
 * fare, or a company's single invoice) gets its due date moved with it. Not the booking fee's (due the window after its
 * own date), not one whose date the team set by hand. When Moneybird will not take it, that is kept on the row and
 * becomes a to-do for the team (lib/admin/todos.ts); it is tried again only when the ride moves again.
 */
async function followTrip(found: Row): Promise<void> {
  if (!found.requestId || !dueOpen(found) || isBookingFee(found) || isFeeRow(found) || found.dueEditedAt || !found.dueOn) return;
  const term = paymentWindow(found.termDays);
  if (!term) return;
  const [r] = await db
    .select({ pickupAt: schema.quoteRequests.pickupAt, returnAt: schema.quoteRequests.returnAt })
    .from(schema.quoteRequests)
    .where(eq(schema.quoteRequests.id, found.requestId))
    .limit(1);
  if (!r) return;
  // Without Moneybird: the day it should be, as near as our own record tells (the sent day stands in for the invoice date)
  const guess = dueAfterTrip(r, term, found.sentAt ? amsterdamDay(found.sentAt) : found.dueOn);
  if (!guess || guess === found.dueOn || found.lastError?.startsWith(`${DUE_NOT_FOLLOWED}: ${guess}`)) return;
  const row = await lease(found.id);
  if (!row) return;
  const result = await setDue(row, (invoiceDate) => dueAfterTrip(r, term, invoiceDate));
  if (result.status === "failed") {
    await save(found.id, { lastError: `${DUE_NOT_FOLLOWED}: ${guess} (${result.error})`.slice(0, 500) });
  }
}

/** Open invoices due the window after the trip whose stored due date no longer matches the ride (see `followTrip`). */
async function tripMoved(limit: number): Promise<Row[]> {
  const ids = await db.execute<{ id: string }>(sql`
    select m.id
    from ${t} m join ${schema.quoteRequests} q on q.id = m.request_id
    cross join lateral (select (greatest(q.pickup_at::date, q.return_at::date) + m.term_days) as want) w
    where m.kind = 'invoice' and m.credited_at is null and m.number is not null and m.part <> 'booking_fee'
      and m.term_days in (3, 7) and m.due_edited_at is null and m.due_on is not null and m.sent_at is not null
      and m.state in (${sql.join(OPEN_STATES.map((state) => sql`${state}`), sql`, `)})
      and q.pickup_at is not null
      and w.want <> m.due_on and w.want > (m.sent_at at time zone 'Europe/Amsterdam')::date
      and (m.last_error is null or m.last_error not like ${`${DUE_NOT_FOLLOWED}: `} || w.want::text || '%')
      and (m.claimed_at is null or m.claimed_at < now() - make_interval(mins => ${LEASE_MINUTES}))
    order by m.updated_at asc
    limit ${limit}
  `);
  if (ids.length === 0) return [];
  return db.select().from(t).where(inArray(t.id, ids.map((row) => row.id)));
}

/**
 * The invoice a message about the booking links to: its main invoice, or (a company on a payment window whose trip is
 * more than six months away) the booking fee's, the only one it has so far.
 */
export async function linkedInvoice(requestId: string): Promise<Row | null> {
  const lives = await liveInvoices(requestId);
  return lives.find((row) => !isBookingFee(row)) ?? lives[0] ?? null;
}

/** The booking's invoices for the admin, newest first. */
export async function invoicesFor(requestId: string): Promise<Row[]> {
  return db.select().from(t).where(eq(t.requestId, requestId)).orderBy(desc(t.createdAt));
}

/**
 * Whether the booking's sent invoice stands in the way of this status: once Moneybird has sent an invoice, the booking can
 * stay confirmed, be completed, or be cancelled (and then credited), but not go back to being an open request.
 */
export async function invoiceBlocksStatus(requestId: string, to: string): Promise<boolean> {
  const [live, fee] = await Promise.all([liveInvoice(requestId), liveFeeInvoice(requestId)]);
  // A kept service fee's own invoice (cancelled before approval) stands for the booking: it cannot come back to life
  // with only the fee invoiced. It is credited first (in Moneybird), or the booking is made again.
  if (live && isFeeRow(live) && isSent(live)) return to !== "cancelled";
  if (to === "confirmed" || to === "paid" || to === "completed" || to === "cancelled") return false;
  // A company's booking fee invoice counts as much as the main one
  return Boolean((live && isSent(live)) || (fee && isSent(fee)));
}

/** A booking whose invoice is out and not paid cannot be deleted: credit it first (cancel the booking), so the books stay right. */
export async function invoiceBlocksDelete(requestId: string): Promise<boolean> {
  const lives = await liveInvoices(requestId);
  return lives.some((row) => isSent(row) && row.state !== "paid");
}
