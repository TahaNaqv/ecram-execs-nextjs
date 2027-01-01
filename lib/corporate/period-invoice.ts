import "server-only";
import { and, eq } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { spokenLocale } from "@/lib/i18n/config";
import { centsFromMoney, moneyFromCents, MoneybirdError, type MoneybirdContact, type MoneybirdSalesInvoice } from "@/lib/moneybird/client";
import { invoiceGrossCents, netFromInclusive, partnerCustomerId, type InvoiceLine } from "@/lib/moneybird/invoice";
import {
  isMockMoneybirdId,
  liveFindContact,
  liveGetInvoice,
  liveMoneybird,
  liveMoneybirdConfig,
  liveSalesLedger,
  liveSalesTax21,
  realInvoiceUrl,
  realMoneybirdInvoiceUrl,
} from "@/lib/moneybird/live";
import { billingComplete, describeError } from "@/lib/moneybird/sync";
import { INVOICE_WORDS } from "@/lib/moneybird/words";
import { consolidatedInvoiceFor } from "./portal-invoices";
import type { CorporatePaymentTerms } from "./portal-session";

const SENT = ["open", "scheduled", "pending_payment", "reminded", "late", "paid", "uncollectible"];

function companyCode(accountId: string, kvk?: string | null) {
  const clean = (kvk ?? "").replace(/[^a-zA-Z0-9]/g, "").toUpperCase();
  if (clean.length >= 4) return clean.slice(0, 12);
  return accountId.replace(/-/g, "").slice(0, 8).toUpperCase();
}

/** YYYY-MM. Older supplement periods such as YYYY-MM-2 still resolve to that month. */
export function isBillingPeriod(period: string) {
  return /^\d{4}-(0[1-9]|1[0-2])(?:-[1-9]\d*)?$/.test(period);
}

export function billingMonth(period: string) {
  return period.slice(0, 7);
}

/** The single monthly invoice period for a billing month or an older supplement link. */
export function canonicalPeriod(period: string) {
  return isBillingPeriod(period) ? billingMonth(period) : period;
}

function periodStamp(period: string) {
  return billingMonth(period).replace("-", "");
}

/**
 * The monthly statement's number, unique per company, for example S-202612-12345678. A statement number, not an invoice
 * number: the tax invoices are each booking's own Moneybird invoices.
 */
export function periodInvoiceReference(accountId: string, period: string, kvk?: string | null) {
  return `S-${periodStamp(period)}-${companyCode(accountId, kvk)}`;
}

function savedHostedUrl(row: { url?: string | null; paymentUrl?: string | null; moneybirdId?: string | null } | null | undefined) {
  if (!row || isMockMoneybirdId(row.moneybirdId)) return null;
  return realMoneybirdInvoiceUrl(row.paymentUrl) ?? realMoneybirdInvoiceUrl(row.url);
}

function fitPeriodLines(lines: InvoiceLine[], totalCents: number): InvoiceLine[] {
  const live = lines.filter((line) => line.cents > 0);
  if (live.length === 0 || invoiceGrossCents(live) === totalCents) return live;
  const last = live[live.length - 1];
  for (let delta = -12; delta <= 12; delta++) {
    const cents = last.cents + delta;
    if (cents <= 0) continue;
    const trial = live.slice(0, -1).concat({ ...last, cents });
    if (invoiceGrossCents(trial) === totalCents) return trial;
  }
  return live;
}

async function findByReference(reference: string, contactId: string): Promise<MoneybirdSalesInvoice | null> {
  try {
    const inv = await liveMoneybird<MoneybirdSalesInvoice & { original_sales_invoice_id?: string | null }>(
      "GET",
      `sales_invoices/find_by_reference/${encodeURIComponent(reference)}.json`,
    );
    if (!inv || inv.original_sales_invoice_id || centsFromMoney(inv.total_price_incl_tax) < 0) return null;
    if (inv.contact_id && String(inv.contact_id) !== contactId) return null;
    if (isMockMoneybirdId(String(inv.id))) return null;
    return inv;
  } catch (err) {
    if (err instanceof MoneybirdError && err.status === 404) return null;
    throw err;
  }
}

async function ensureCorporateContact(partner: typeof schema.corporateContacts.$inferSelect): Promise<string> {
  const email = partner.billingEmail?.trim() || partner.invoiceEmail?.trim() || partner.email;
  const fields = {
    company_name: partner.companyName?.trim() || partner.name,
    address1: partner.billingStreet,
    zipcode: partner.billingPostcode,
    city: partner.billingCity,
    country: partner.billingCountry || "NL",
    phone: partner.phone ?? undefined,
    chamber_of_commerce: partner.kvkNumber ?? undefined,
    tax_number: partner.vatNumber ?? undefined,
    send_invoices_to_email: email,
    send_invoices_to_attention: partner.name,
    delivery_method: "Email",
  };
  const customerId = partnerCustomerId(partner.id);
  let id = isMockMoneybirdId(partner.moneybirdContactId) ? null : partner.moneybirdContactId;
  if (id) {
    try {
      await liveMoneybird("PATCH", `contacts/${encodeURIComponent(id)}.json`, { contact: fields });
    } catch (err) {
      if (!(err instanceof MoneybirdError && err.status === 404)) throw err;
      id = null;
    }
  }
  if (!id) {
    const found = await liveFindContact(customerId);
    if (found && !isMockMoneybirdId(String(found.id))) {
      await liveMoneybird("PATCH", `contacts/${encodeURIComponent(String(found.id))}.json`, { contact: fields });
      id = String(found.id);
    } else {
      try {
        const created = await liveMoneybird<MoneybirdContact>("POST", "contacts.json", { contact: { ...fields, customer_id: customerId } });
        id = String(created.id);
      } catch (err) {
        if (!(err instanceof MoneybirdError && err.status >= 400 && err.status < 500)) throw err;
        const again = await liveFindContact(customerId);
        if (!again || isMockMoneybirdId(String(again.id))) throw err;
        id = String(again.id);
      }
    }
    await db.update(schema.corporateContacts).set({ moneybirdContactId: id }).where(eq(schema.corporateContacts.id, partner.id));
  }
  return id;
}

async function sendManual(inv: MoneybirdSalesInvoice): Promise<MoneybirdSalesInvoice> {
  if (SENT.includes(String(inv.state))) return inv;
  return liveMoneybird<MoneybirdSalesInvoice>("PATCH", `sales_invoices/${encodeURIComponent(String(inv.id))}/send_invoice.json`, {
    sales_invoice_sending: { delivery_method: "Manual" },
  });
}

async function savePeriod(accountId: string, period: string, reference: string, inv: MoneybirdSalesInvoice, totalCents: number) {
  const url = realInvoiceUrl(inv);
  const [existing] = await db
    .select({
      state: schema.corporatePeriodInvoices.state,
      paidAt: schema.corporatePeriodInvoices.paidAt,
      totalCents: schema.corporatePeriodInvoices.totalCents,
      molliePaymentId: schema.corporatePeriodInvoices.molliePaymentId,
      settlement: schema.corporatePeriodInvoices.settlement,
    })
    .from(schema.corporatePeriodInvoices)
    .where(and(eq(schema.corporatePeriodInvoices.corporateAccountId, accountId), eq(schema.corporatePeriodInvoices.period, period)))
    .limit(1);
  const locked = Boolean(existing && (existing.state === "paid" || existing.paidAt) && existing.state !== "open");
  const reopened = Boolean(existing && existing.state === "open" && existing.paidAt);
  const checkoutLocked = Boolean(existing && (locked || reopened || existing.molliePaymentId || existing.settlement));
  const patch = {
    reference,
    moneybirdId: String(inv.id),
    number: inv.invoice_id,
    state: locked ? "paid" : reopened || existing?.molliePaymentId ? existing.state : String(inv.state),
    totalCents: checkoutLocked ? (existing?.totalCents ?? totalCents) : centsFromMoney(inv.total_price_incl_tax) || totalCents,
    url,
    paymentUrl: url,
    lastError: null as string | null,
    sentAt: inv.sent_at ? new Date(inv.sent_at) : SENT.includes(String(inv.state)) ? new Date() : null,
    paidAt: locked || reopened ? (existing?.paidAt ?? null) : existing?.molliePaymentId ? null : String(inv.state) === "paid" ? (inv.paid_at ? new Date(inv.paid_at) : new Date()) : null,
    updatedAt: new Date(),
  };
  await db
    .insert(schema.corporatePeriodInvoices)
    .values({ corporateAccountId: accountId, period, ...patch })
    .onConflictDoUpdate({
      target: [schema.corporatePeriodInvoices.corporateAccountId, schema.corporatePeriodInvoices.period],
      set: patch,
    });
  return url;
}

async function rememberError(accountId: string, period: string, reference: string, error: string) {
  await db
    .insert(schema.corporatePeriodInvoices)
    .values({ corporateAccountId: accountId, period, reference, state: "failed", lastError: error })
    .onConflictDoUpdate({
      target: [schema.corporatePeriodInvoices.corporateAccountId, schema.corporatePeriodInvoices.period],
      set: { lastError: error, updatedAt: new Date() },
    });
}

/** Hosted Moneybird page for this consolidated period, creating and sending the sales invoice when it is missing. */
export async function ensureConsolidatedPaymentUrl(
  accountId: string,
  paymentTermsDays: CorporatePaymentTerms | null,
  period: string,
): Promise<{ url: string } | { error: string; status: number }> {
  const invoice = await consolidatedInvoiceFor(accountId, paymentTermsDays, canonicalPeriod(period));
  if (!invoice) return { error: "Invoice not found", status: 404 };
  period = invoice.period;

  const [partnerRow] = await db
    .select({ kvkNumber: schema.corporateContacts.kvkNumber })
    .from(schema.corporateContacts)
    .where(eq(schema.corporateContacts.id, accountId))
    .limit(1);
  const reference = periodInvoiceReference(accountId, period, partnerRow?.kvkNumber);
  const [saved] = await db
    .select()
    .from(schema.corporatePeriodInvoices)
    .where(and(eq(schema.corporatePeriodInvoices.corporateAccountId, accountId), eq(schema.corporatePeriodInvoices.period, period)))
    .limit(1);
  const storedUrl = savedHostedUrl(saved);
  // A real hosted Moneybird URL already on the row can be opened at once.
  if (storedUrl && (invoice.status === "Open" || invoice.status === "Paid" || saved?.state === "paid")) return { url: storedUrl };

  try {
    liveMoneybirdConfig();
  } catch (err) {
    const error = describeError(err);
    console.error("[corporate] consolidated invoice pay failed", period, error);
    return { error, status: 503 };
  }

  try {
    const savedId = saved?.moneybirdId && !isMockMoneybirdId(saved.moneybirdId) ? saved.moneybirdId : null;
    if (savedId) {
      let remote = await liveGetInvoice(savedId);
      if (remote && !isMockMoneybirdId(String(remote.id))) {
        if (!SENT.includes(String(remote.state))) remote = await sendManual(remote);
        if (!realInvoiceUrl(remote)) {
          const fresh = await liveGetInvoice(String(remote.id));
          if (fresh) remote = fresh;
        }
        const url = await savePeriod(accountId, period, reference, remote, saved.totalCents ?? invoice.totalCents);
        if (url) return { url };
        const error = "Moneybird sent the invoice but did not return a public payment page.";
        console.error("[corporate] consolidated invoice has no hosted URL", period, { moneybirdId: remote.id, state: remote.state });
        await rememberError(accountId, period, reference, error);
        return { error, status: 502 };
      }
    }

    if (invoice.status !== "Open") return { error: "This invoice is already paid.", status: 409 };

    const unpaid = invoice.lines.filter((line) => !line.paid && line.unpaidCents > 0);
    const totalCents = unpaid.reduce((sum, line) => sum + line.unpaidCents, 0);
    if (totalCents <= 0) return { error: "Nothing is left to pay on this invoice.", status: 409 };

    const [partner] = await db.select().from(schema.corporateContacts).where(eq(schema.corporateContacts.id, accountId)).limit(1);
    if (!partner) return { error: "Invoice not found", status: 404 };
    if (!billingComplete(partner)) {
      const error = "Add the billing street, postcode and city before this invoice can be paid.";
      await rememberError(accountId, period, reference, error);
      return { error, status: 409 };
    }

    const contactId = await ensureCorporateContact(partner);
    let remote = await findByReference(reference, contactId);
    if (!remote) {
      const locale = spokenLocale(partner.locale);
      const [taxRateId, ledgerId] = await Promise.all([liveSalesTax21(), liveSalesLedger()]);
      const lines = fitPeriodLines(
        unpaid.map((line) => ({
          description: `${line.reference} · ${line.route}`,
          cents: netFromInclusive(line.unpaidCents, "high"),
          rate: "high" as const,
          ledger: "extras" as const,
        })),
        totalCents,
      );
      if (lines.length === 0) return { error: "This invoice has no lines to send to Moneybird.", status: 409 };
      const gross = invoiceGrossCents(lines);
      if (gross !== totalCents) {
        const error = `The Moneybird lines add up to ${moneyFromCents(gross)}, but this invoice is ${moneyFromCents(totalCents)}.`;
        console.error("[corporate] consolidated invoice total mismatch", period, error);
        await rememberError(accountId, period, reference, error);
        return { error, status: 409 };
      }
      remote = await liveMoneybird<MoneybirdSalesInvoice>("POST", "sales_invoices.json", {
        sales_invoice: {
          contact_id: contactId,
          reference,
          invoice_date: invoice.invoiceDate,
          due_date: invoice.dueDate ?? invoice.invoiceDate,
          currency: "EUR",
          prices_are_incl_tax: false,
          language: locale,
          payment_conditions: INVOICE_WORDS[locale].paymentConditions,
          details_attributes: lines.map((line) => ({
            description: line.description,
            price: moneyFromCents(line.cents),
            amount: "1",
            tax_rate_id: taxRateId,
            ledger_account_id: ledgerId,
          })),
        },
      });
    }

    remote = await sendManual(remote);
    if (!realInvoiceUrl(remote)) {
      const fresh = await liveGetInvoice(String(remote.id));
      if (fresh) remote = fresh;
    }

    const moneybirdTotal = centsFromMoney(remote.total_price_incl_tax);
    if (moneybirdTotal !== totalCents) {
      const error = `Moneybird returned ${moneyFromCents(moneybirdTotal)}, but this invoice is ${moneyFromCents(totalCents)}.`;
      console.error("[corporate] consolidated invoice total mismatch", period, error, { moneybirdId: remote.id });
      await rememberError(accountId, period, reference, error);
      return { error, status: 409 };
    }

    const url = await savePeriod(accountId, period, reference, remote, totalCents);
    if (!url) {
      const error = "Moneybird sent the invoice but did not return a public payment page.";
      console.error("[corporate] consolidated invoice has no hosted URL", period, { moneybirdId: remote.id, state: remote.state });
      await rememberError(accountId, period, reference, error);
      return { error, status: 502 };
    }
    return { url };
  } catch (err) {
    const error = describeError(err);
    console.error("[corporate] consolidated invoice pay failed", period, error, err instanceof MoneybirdError ? err.body : err);
    await rememberError(accountId, period, reference, error).catch(() => undefined);
    return { error, status: err instanceof MoneybirdError && err.status >= 400 && err.status < 500 ? 409 : 502 };
  }
}

/** Reads Moneybird for this account's consolidated invoices and stores paid state, paidAt, and the hosted URL. */
export async function syncPeriodInvoices(accountId?: string) {
  try {
    liveMoneybirdConfig();
  } catch {
    return;
  }
  const rows = accountId
    ? await db.select().from(schema.corporatePeriodInvoices).where(eq(schema.corporatePeriodInvoices.corporateAccountId, accountId))
    : await db.select().from(schema.corporatePeriodInvoices);
  for (const row of rows) {
    if (row.state === "paid" || row.paidAt || row.molliePaymentId) continue;
    if (!row.moneybirdId || isMockMoneybirdId(row.moneybirdId)) continue;
    try {
      const remote = await liveGetInvoice(row.moneybirdId);
      if (!remote) continue;
      await savePeriod(row.corporateAccountId, row.period, row.reference, remote, row.totalCents ?? 0);
    } catch (err) {
      console.error("[corporate] consolidated invoice sync failed", row.period, describeError(err), err instanceof MoneybirdError ? err.body : err);
    }
  }
}

/** Official Moneybird PDF for a consolidated invoice, or null when Moneybird has not issued one. */
export async function periodInvoicePdf(accountId: string, period: string): Promise<ArrayBuffer | null> {
  const [row] = await db
    .select({ moneybirdId: schema.corporatePeriodInvoices.moneybirdId })
    .from(schema.corporatePeriodInvoices)
    .where(and(eq(schema.corporatePeriodInvoices.corporateAccountId, accountId), eq(schema.corporatePeriodInvoices.period, period)))
    .limit(1);
  const moneybirdId = row?.moneybirdId;
  if (!moneybirdId || isMockMoneybirdId(moneybirdId)) return null;
  let config;
  try {
    config = liveMoneybirdConfig();
  } catch {
    return null;
  }
  try {
    const first = await fetch(`${config.api}/${config.administrationId}/sales_invoices/${encodeURIComponent(moneybirdId)}/download_pdf`, {
      headers: { Authorization: `Bearer ${config.token}`, Accept: "application/pdf" },
      redirect: "manual",
      signal: AbortSignal.timeout(15_000),
      cache: "no-store",
    });
    let pdfRes: Response | null = null;
    if (first.status >= 300 && first.status < 400) {
      const loc = first.headers.get("location");
      if (loc && (/^https:\/\//i.test(loc) || loc.startsWith(config.api))) {
        pdfRes = await fetch(loc, { signal: AbortSignal.timeout(15_000), cache: "no-store" });
      }
    } else if (first.ok) {
      pdfRes = first;
    }
    if (!pdfRes?.ok) return null;
    return await pdfRes.arrayBuffer();
  } catch (err) {
    console.error("[corporate] Moneybird invoice PDF failed", period, err);
    return null;
  }
}
