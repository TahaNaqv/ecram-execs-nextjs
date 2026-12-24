import "server-only";
import { MoneybirdError, type MoneybirdContact, type MoneybirdSalesInvoice } from "./client";

/**
 * Corporate Pay Now talks to Moneybird itself. The shared client may answer from the local mock,
 * and that stand-in must never create a corporate invoice or a localhost receipt URL.
 */

const LOOPBACK = /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/;

export type LiveMoneybirdConfig = {
  token: string;
  administrationId: string;
  api: string;
};

function realToken(value: string | undefined) {
  const token = value?.trim() ?? "";
  if (!token || token === "mock" || token.startsWith("mock")) return "";
  return token;
}

/** Real Moneybird credentials. A mock token is treated as missing. */
export function liveMoneybirdConfig(): LiveMoneybirdConfig {
  const token = realToken(process.env.MONEYBIRD_API_TOKEN) || realToken(process.env.MONEYBIRD_TOKEN);
  const administrationId = process.env.MONEYBIRD_ADMINISTRATION_ID?.trim() ?? "";
  if (!token) throw new MoneybirdError(0, null, "MONEYBIRD_API_TOKEN is missing");
  if (!administrationId || administrationId.startsWith("mock")) {
    throw new MoneybirdError(0, null, "MONEYBIRD_ADMINISTRATION_ID is missing");
  }
  const override = process.env.MONEYBIRD_API_URL?.trim();
  const api = override && LOOPBACK.test(override) ? override : "https://moneybird.com/api/v2";
  return { token, administrationId, api };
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

export async function liveMoneybird<T>(method: "GET" | "POST" | "PATCH" | "DELETE", path: string, body?: unknown, retried = false): Promise<T> {
  const config = liveMoneybirdConfig();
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
    return liveMoneybird<T>(method, path, body, true);
  }
  const text = await res.text();
  let parsed: unknown = null;
  let readable = true;
  if (text) {
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = text;
      readable = false;
    }
  }
  if (!res.ok) throw new MoneybirdError(res.status, parsed, describe(res.status, parsed));
  if (!readable) throw new MoneybirdError(res.status, null, `Moneybird ${res.status}: unreadable answer`);
  return parsed as T;
}

function loginUrl(url: URL) {
  const path = url.pathname.replace(/\/+$/, "");
  if (path.includes("/external/")) return false;
  return /\/sales_invoices(\/|$)/.test(path);
}

/** A hosted Moneybird invoice the partner can open and pay. Mock and login URLs are rejected. */
export function realMoneybirdInvoiceUrl(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.includes("/api/moneybird/external/") || trimmed.includes("mock_")) return null;
  try {
    const url = new URL(trimmed);
    if (loginUrl(url)) return null;
    const host = url.hostname.replace(/^www\./, "");
    const moneybird = host === "moneybird.com" || host.endsWith(".moneybird.com");
    if (url.protocol === "https:" && moneybird) return url.toString();
    const override = process.env.MONEYBIRD_API_URL?.trim();
    if (override && LOOPBACK.test(override) && url.origin === new URL(override).origin && (url.protocol === "http:" || url.protocol === "https:")) {
      return url.toString();
    }
    return null;
  } catch {
    return null;
  }
}

export function realInvoiceUrl(inv: Pick<MoneybirdSalesInvoice, "url" | "public_url" | "payment_url"> | null | undefined): string | null {
  if (!inv) return null;
  return realMoneybirdInvoiceUrl(inv.url) ?? realMoneybirdInvoiceUrl(inv.public_url) ?? realMoneybirdInvoiceUrl(inv.payment_url);
}

export function isMockMoneybirdId(id: string | null | undefined) {
  return Boolean(id && (id.startsWith("mock_") || id === "mock"));
}

type TaxRate = { id: string; percentage: string | null; tax_rate_type: string; active: boolean; country?: string | null };
type Ledger = { id: string; name?: string | null; account_type?: string | null };

let tax21: Promise<string> | null = null;

export function liveSalesTax21(): Promise<string> {
  tax21 ??= liveMoneybird<TaxRate[]>("GET", "tax_rates.json?filter=tax_rate_type:sales_invoice,active:true")
    .then((rates) => {
      const rate = rates.find((row) => row.active !== false && !row.country && Number(row.percentage) === 21);
      if (!rate) throw new MoneybirdError(0, null, "Moneybird has no active 21% sales tax rate");
      return String(rate.id);
    })
    .catch((err) => {
      tax21 = null;
      throw err;
    });
  return tax21;
}

export async function liveSalesLedger(): Promise<string> {
  const configured = process.env.MONEYBIRD_LEDGER_EXTRAS?.trim() || process.env.MONEYBIRD_LEDGER_RIDES?.trim();
  if (configured && !configured.startsWith("mock")) return configured;
  const accounts = await liveMoneybird<Ledger[]>("GET", "ledger_accounts.json");
  const revenue = accounts.find((row) => row.account_type === "revenue") ?? accounts[0];
  if (!revenue) throw new MoneybirdError(0, null, "Moneybird has no ledger account for this invoice");
  return String(revenue.id);
}

export async function liveGetInvoice(id: string): Promise<MoneybirdSalesInvoice | null> {
  try {
    return await liveMoneybird<MoneybirdSalesInvoice>("GET", `sales_invoices/${encodeURIComponent(id)}.json`);
  } catch (err) {
    if (err instanceof MoneybirdError && err.status === 404) return null;
    throw err;
  }
}

export async function liveFindContact(customerId: string): Promise<MoneybirdContact | null> {
  try {
    return await liveMoneybird<MoneybirdContact>("GET", `contacts/customer_id/${encodeURIComponent(customerId)}.json`);
  } catch (err) {
    if (err instanceof MoneybirdError && err.status === 404) return null;
    throw err;
  }
}
