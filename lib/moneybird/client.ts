import "server-only";
import { mockReceiptUrl, moneybirdConfig, moneybirdInvoiceLink, type MoneybirdConfig } from "./config";
import { pickWorkflow, type WorkflowKind } from "./terms";

/**
 * A thin client for the parts of Moneybird's API v2 the invoices use. Ids are kept as strings (they are larger than a
 * JavaScript number holds). Moneybird allows 150 requests per 5 minutes; a 429 is retried once after its Retry-After.
 * GET answers may be cached by Moneybird, so a write is always checked by its own response, never by reading back.
 */

export class MoneybirdError extends Error {
  constructor(
    readonly status: number,
    readonly body: unknown,
    message: string,
  ) {
    super(message);
    this.name = "MoneybirdError";
  }
}

export type MoneybirdContact = { id: string; customer_id?: string | null };

export type MoneybirdSalesInvoice = {
  id: string;
  contact_id?: string | null;
  invoice_id: string | null;
  reference: string | null;
  state: string;
  total_price_incl_tax: string;
  total_unpaid: string;
  url: string | null;
  /** Hosted invoice page when Moneybird sends it separately from `url`. */
  public_url?: string | null;
  payment_url?: string | null;
  /** False when line `price` values are excl. VAT and Moneybird adds the tax. */
  prices_are_incl_tax?: boolean;
  paid_at?: string | null;
  sent_at?: string | null;
  /** YYYY-MM-DD, from the invoice date and its payment term */
  due_date?: string | null;
  /** YYYY-MM-DD; a draft has none until it is sent */
  invoice_date?: string | null;
  first_due_interval?: number | string | null;
  details?: { id: string; total_price_excl_tax_with_discount?: string; tax_rate_id?: string }[];
};

type TaxRate = { id: string; percentage: string | null; tax_rate_type: string; active: boolean; country?: string | null };

function required(): MoneybirdConfig {
  const config = moneybirdConfig();
  if (!config) throw new MoneybirdError(0, null, "Moneybird is not connected");
  return config;
}

function describe(status: number, body: unknown): string {
  if (body && typeof body === "object") {
    const b = body as { error?: unknown; errors?: unknown };
    const detail = b.error ?? b.errors;
    if (detail) return `Moneybird ${status}: ${typeof detail === "string" ? detail : JSON.stringify(detail)}`.slice(0, 500);
  }
  return `Moneybird ${status}`;
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** A fresh id on every call. A counter that restarts at 2000 collides with the unique moneybird_id already stored. */
function mockId() {
  return `mock_${crypto.randomUUID()}`;
}

function mockNumber() {
  return `2026-${crypto.randomUUID().slice(0, 8).toUpperCase()}`;
}

/** In-memory mock invoices so send/GET keep the draft's full total (never a hardcoded demo amount). */
type MockInvoice = {
  id: string;
  invoice_id: string | null;
  reference: string;
  state: string;
  total_price_incl_tax: string;
  total_unpaid: string;
  url: string;
  payment_url: string;
  sent_at?: string;
  paid_at?: string | null;
};
const mockInvoices = new Map<string, MockInvoice>();

function mockInvoiceUrl(id: string) {
  return mockReceiptUrl(id) ?? moneybirdInvoiceLink(id);
}

function rememberMock(inv: MockInvoice): MockInvoice {
  mockInvoices.set(inv.id, inv);
  return inv;
}

function handleMockMoneybird<T>(method: string, path: string, body: unknown): T {
  const reqBody = body as Record<string, unknown> | null | undefined;
  if (method === "GET" && path.startsWith("workflows.json")) {
    return [
      { id: "mock_wf_en", name: "English", language: "en", type: "SalesInvoiceWorkflow", active: true },
      { id: "mock_wf_nl", name: "Nederlands", language: "nl", type: "SalesInvoiceWorkflow", active: true, default: true },
    ] as T;
  }
  if (method === "GET" && path.startsWith("tax_rates.json")) {
    return [
      { id: "mock_tax_9", percentage: "9.0", tax_rate_type: "sales_invoice", active: true, country: null },
      { id: "mock_tax_21", percentage: "21.0", tax_rate_type: "sales_invoice", active: true, country: null },
    ] as T;
  }
  if (method === "GET" && path.includes("contacts/customer_id/")) {
    return { id: "mock_contact_1", customer_id: "mock" } as T;
  }
  if (method === "POST" && path.startsWith("contacts.json")) {
    const contact = reqBody?.contact as Record<string, unknown> | undefined;
    return { id: "mock_contact_1", customer_id: (contact?.customer_id as string) ?? "mock" } as T;
  }
  if (method === "PATCH" && path.startsWith("contacts/")) {
    const contact = reqBody?.contact as Record<string, unknown> | undefined;
    return { id: path.replace(".json", "").split("/")[1], customer_id: "mock", ...contact } as T;
  }
  if (method === "GET" && path.includes("find_by_reference")) {
    throw new MoneybirdError(404, null, "not found");
  }
  if (method === "POST" && path.startsWith("sales_invoices.json")) {
    const s = reqBody?.sales_invoice as Record<string, unknown> | undefined;
    const details = (s?.details_attributes ?? []) as Array<{ price?: string | number; amount?: string | number; tax_rate_id?: string }>;
    const inclTax = s?.prices_are_incl_tax !== false;
    const total = details.reduce((sum: number, d) => {
      const lineCents = Math.round(Number(d.price ?? 0) * 100) * Number(d.amount ?? 1);
      if (inclTax) return sum + lineCents;
      const vatBp = d.tax_rate_id === "mock_tax_21" ? 2100 : d.tax_rate_id === "mock_tax_9" ? 900 : 0;
      return sum + lineCents + Math.round((lineCents * vatBp) / 10_000);
    }, 0);
    const moneyStr = (total / 100).toFixed(2);
    const newId = mockId();
    return rememberMock({
      id: newId,
      invoice_id: null,
      reference: (s?.reference as string) ?? "EE-MOCK",
      state: "draft",
      total_price_incl_tax: moneyStr,
      total_unpaid: moneyStr,
      url: mockInvoiceUrl(newId),
      payment_url: mockInvoiceUrl(newId),
    }) as T;
  }
  if (method === "PATCH" && path.includes("/send_invoice.json")) {
    const id = path.split("/")[1];
    const prev = mockInvoices.get(id);
    const total = prev?.total_price_incl_tax ?? "0.00";
    return rememberMock({
      id,
      invoice_id: prev?.invoice_id ?? mockNumber(),
      reference: prev?.reference ?? "EE-MOCK",
      state: "open",
      total_price_incl_tax: total,
      total_unpaid: prev?.total_unpaid ?? total,
      url: mockInvoiceUrl(id),
      payment_url: mockInvoiceUrl(id),
      sent_at: new Date().toISOString(),
    }) as T;
  }
  if (method === "GET" && path.startsWith("sales_invoices/")) {
    const id = path.replace(".json", "").split("/")[1];
    const prev = mockInvoices.get(id);
    if (prev) return prev as T;
    // Unknown id (e.g. process restarted): do not invent a demo total — leave zeros for the caller to reconcile
    return {
      id,
      invoice_id: mockNumber(),
      reference: "EE-MOCK",
      state: "open",
      total_price_incl_tax: "0.00",
      total_unpaid: "0.00",
      url: mockInvoiceUrl(id),
      payment_url: mockInvoiceUrl(id),
      sent_at: new Date().toISOString(),
    } as T;
  }
  if (method === "PATCH" && path.includes("/duplicate_creditinvoice.json")) {
    const sourceId = path.split("/")[1];
    const source = mockInvoices.get(sourceId);
    const total = source?.total_price_incl_tax ?? "0.00";
    const credit = `-${total.replace(/^-/, "")}`;
    const newId = mockId();
    return rememberMock({
      id: newId,
      invoice_id: mockNumber(),
      reference: source?.reference ? `${source.reference}-CR` : "EE-MOCK-CR",
      state: "draft",
      total_price_incl_tax: credit,
      total_unpaid: credit,
      url: mockInvoiceUrl(newId),
      payment_url: mockInvoiceUrl(newId),
    }) as T;
  }
  if (method === "PATCH" && path.includes("/register_payment_creditinvoice.json")) {
    return {
      id: mockId(),
      state: "paid",
    } as T;
  }
    if (method === "POST" && path.includes("/payments.json")) {
    const id = path.split("/")[1];
    const payment = reqBody?.payment as { price?: string } | undefined;
    const paidCents = Math.round(Number(payment?.price ?? "0") * 100);
    const prev = mockInvoices.get(id) ?? {
      id,
      invoice_id: mockNumber(),
      reference: "EE-MOCK",
      state: "open",
      total_price_incl_tax: ((Number.isFinite(paidCents) ? paidCents : 0) / 100).toFixed(2),
      total_unpaid: ((Number.isFinite(paidCents) ? paidCents : 0) / 100).toFixed(2),
      url: mockInvoiceUrl(id),
      payment_url: mockInvoiceUrl(id),
      sent_at: new Date().toISOString(),
    };
    const unpaidCents = Math.max(0, Math.round(Number(prev.total_unpaid) * 100) - (Number.isFinite(paidCents) ? paidCents : 0));
    const unpaid = (unpaidCents / 100).toFixed(2);
    rememberMock({
      ...prev,
      total_unpaid: unpaid,
      state: unpaidCents <= 0 ? "paid" : prev.state,
      paid_at: unpaidCents <= 0 ? new Date().toISOString() : prev.paid_at,
    });
    return { id: mockId() } as T;
  }
  if (method === "PATCH" && path.startsWith("sales_invoices/")) {
    const id = path.split("/")[1]?.replace(".json", "");
    const prev = id ? mockInvoices.get(id) : undefined;
    if (prev) return rememberMock({ ...prev, state: prev.state === "draft" ? "open" : prev.state }) as T;
    return { id: id ?? mockId(), state: "open" } as T;
  }
  if (method === "DELETE" && path.startsWith("sales_invoices/")) {
    const id = path.replace(".json", "").split("/")[1];
    if (id) mockInvoices.delete(id);
    return {} as T;
  }
  return {} as T;
}

export async function moneybird<T>(method: "GET" | "POST" | "PATCH" | "DELETE", path: string, body?: unknown, retried = false): Promise<T> {
  const config = required();
  if (config.token === "mock" || config.token.startsWith("mock")) {
    return handleMockMoneybird<T>(method, path, body);
  }
  const res = await fetch(`${config.api}/${config.administrationId}/${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${config.token}`,
      Accept: "application/json",
      ...(body === undefined ? {} : { "Content-Type": "application/json" }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(20_000),
    cache: "no-store",
  });
  if (res.status === 429 && !retried) {
    const after = Number(res.headers.get("retry-after"));
    await wait(Math.min(30, Number.isFinite(after) && after > 0 ? after : 5) * 1000);
    return moneybird<T>(method, path, body, true);
  }
  const text = await res.text();
  let parsed: unknown = null;
  let readable = true;
  if (text) {
    try {
      // Moneybird sends its (18-digit) ids as JSON strings, so a plain parse keeps them exact
      parsed = JSON.parse(text);
    } catch {
      parsed = text;
      readable = false;
    }
  }
  if (!res.ok) throw new MoneybirdError(res.status, parsed, describe(res.status, parsed));
  // A success we cannot read must not be taken for an empty answer (an id saved as "undefined")
  if (!readable) throw new MoneybirdError(res.status, null, `Moneybird ${res.status}: unreadable answer`);
  return parsed as T;
}

let taxRates: Promise<{ low: string; high: string }> | null = null;

/** The ids of the Dutch 9% and 21% sales tax rates, looked up once per process. */
export function salesTaxRates(): Promise<{ low: string; high: string }> {
  taxRates ??= moneybird<TaxRate[]>("GET", "tax_rates.json?filter=tax_rate_type:sales_invoice,active:true")
    .then((rates) => {
      const domestic = rates.filter((r) => r.active !== false && !r.country);
      const pick = (pct: number) => domestic.find((r) => Number(r.percentage) === pct)?.id;
      const low = pick(9);
      const high = pick(21);
      if (!low || !high) throw new MoneybirdError(0, null, "Moneybird has no active 9% and 21% sales tax rates");
      return { low: String(low), high: String(high) };
    })
    .catch((err) => {
      taxRates = null;
      throw err;
    });
  return taxRates;
}

export type MoneybirdWorkflow = {
  id: string;
  name: string;
  type?: string | null;
  language?: string | null;
  active?: boolean;
  default?: boolean;
};

let workflowsPromise: Promise<MoneybirdWorkflow[] | null> | null = null;
let workflowsAt = 0;
/** Re-read now and then, so a workflow added in Moneybird is used without a restart, and a failed read is retried later */
const WORKFLOWS_TTL_MS = 10 * 60_000;

/** Every workflow Moneybird has (invoice and estimate ones alike), or null when it could not be asked. */
export function workflowList(): Promise<MoneybirdWorkflow[] | null> {
  if (workflowsPromise && Date.now() - workflowsAt < WORKFLOWS_TTL_MS) return workflowsPromise;
  workflowsAt = Date.now();
  workflowsPromise = moneybird<MoneybirdWorkflow[]>("GET", "workflows.json")
    .then((list) => (Array.isArray(list) ? list : null))
    .catch(() => null);
  return workflowsPromise;
}

/**
 * The Moneybird workflow an invoice is sent with (lib/moneybird/terms.ts `pickWorkflow`): a company's 3-day or 7-day
 * invoice workflow, or the receipt workflow for a booking paid in full on confirmation. The server may name each by id
 * (MONEYBIRD_WORKFLOW_CORPORATE_3, MONEYBIRD_WORKFLOW_CORPORATE_7, MONEYBIRD_WORKFLOW_PUBLIC); otherwise it is found by
 * its name, and failing that the default invoice workflow is used. Undefined leaves the choice to Moneybird.
 */
export async function invoiceWorkflowFor(kind: WorkflowKind): Promise<string | undefined> {
  const env = {
    corporate3: process.env.MONEYBIRD_WORKFLOW_CORPORATE_3,
    corporate7: process.env.MONEYBIRD_WORKFLOW_CORPORATE_7,
    public: process.env.MONEYBIRD_WORKFLOW_PUBLIC,
  };
  const list = await workflowList();
  const id = pickWorkflow(list, kind, env);
  if (list && !id) console.warn(`[moneybird] no invoice workflow found for ${kind}: Moneybird's own default is used`);
  return id;
}

export const centsFromMoney = (value: string | number | null | undefined): number => Math.round(Number(value ?? 0) * 100);
export const moneyFromCents = (cents: number): string => (cents / 100).toFixed(2);
