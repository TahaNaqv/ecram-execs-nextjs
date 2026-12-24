/**
 * Moneybird (accounting): every confirmed booking becomes an invoice there (sync.ts). Off unless all four are set.
 * The two ledger accounts are required on purpose: booking revenue to the wrong account would have to be put right by hand.
 * MONEYBIRD_API_URL points the e2e tests at a stand-in (tests/e2e/global-setup.ts); never set in production.
 */
import { configuredOrigin } from "@/lib/site-origin";

const LOOPBACK = /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/;

export type MoneybirdConfig = {
  token: string;
  administrationId: string;
  ledgerRides: string;
  ledgerExtras: string;
  api: string;
};

export function moneybirdConfig(): MoneybirdConfig | null {
  const token = process.env.MONEYBIRD_TOKEN?.trim() || process.env.MONEYBIRD_API_TOKEN?.trim();
  const administrationId = process.env.MONEYBIRD_ADMINISTRATION_ID?.trim();
  const ledgerRides = process.env.MONEYBIRD_LEDGER_RIDES?.trim();
  const ledgerExtras = process.env.MONEYBIRD_LEDGER_EXTRAS?.trim();
  if (!token || !administrationId || !ledgerRides || !ledgerExtras) return null;
  const override = process.env.MONEYBIRD_API_URL;
  const api = override && LOOPBACK.test(override) ? override : "https://moneybird.com/api/v2";
  return { token, administrationId, ledgerRides, ledgerExtras, api };
}

export const moneybirdConfigured = () => moneybirdConfig() !== null;

/** The invoice in Moneybird's own web app, for the team (always opens Moneybird actual website). */
export function moneybirdInvoiceLink(moneybirdId: string): string {
  const config = moneybirdConfig();
  const adminId =
    config?.administrationId && !config.administrationId.startsWith("mock")
      ? config.administrationId
      : "503600919228712305";
  const invoicePart = moneybirdId && !moneybirdId.startsWith("mock_") ? `/sales_invoices/${moneybirdId}` : "/sales_invoices";
  return `https://moneybird.com/${adminId}${invoicePart}`;
}

function isExternalInvoiceUrl(candidate: string | null | undefined): candidate is string {
  if (!candidate) return false;
  const trimmed = candidate.trim();
  if (!trimmed || trimmed.startsWith("/")) return false;
  if (isMockReceiptUrl(trimmed)) return true;
  if (trimmed.startsWith("https://")) return true;
  const apiUrl = typeof process !== "undefined" ? process.env.MONEYBIRD_API_URL?.trim() : undefined;
  if (!apiUrl) return false;
  try {
    return new URL(trimmed).origin === new URL(apiUrl).origin;
  } catch {
    return false;
  }
}

/** Local stand-in is on when the Moneybird token is the mock token. Used by invoice receipts. */
export function mockMoneybirdEnabled() {
  const token = process.env.MONEYBIRD_TOKEN?.trim() || process.env.MONEYBIRD_API_TOKEN?.trim() || "";
  return token === "mock" || token.startsWith("mock");
}

const MOCK_RECEIPT_PATH = /^\/api\/moneybird\/external\/[^/]+\/sales_invoice\/?$/;

/**
 * The hosted receipt for a mock invoice. Real Moneybird publishes `/external/…/sales_invoice`;
 * the local stand-in serves the same kind of page from this app so Pay now can open it.
 */
export function mockReceiptUrl(moneybirdId: string | null | undefined): string | null {
  if (!moneybirdId || !mockMoneybirdEnabled()) return null;
  const origin = configuredOrigin() ?? "http://localhost:3000";
  return `${origin}/api/moneybird/external/${encodeURIComponent(moneybirdId)}/sales_invoice`;
}

/** A mock receipt on this site. Other hosts and the Moneybird login page are not this. */
export function isMockReceiptUrl(candidate: string | null | undefined): boolean {
  if (!candidate || !mockMoneybirdEnabled()) return false;
  try {
    const url = new URL(candidate.trim());
    if (!MOCK_RECEIPT_PATH.test(url.pathname)) return false;
    if (url.protocol !== "http:" && url.protocol !== "https:") return false;
    const origin = configuredOrigin();
    if (origin && url.origin === origin) return true;
    return url.hostname === "localhost" || url.hostname === "127.0.0.1";
  } catch {
    return false;
  }
}

export type InvoiceUrlInput = {
  url?: string | null;
  /** Hosted invoice link from Moneybird (`public_url` or the `url` field when it is the external page). */
  public_url?: string | null;
  publicUrl?: string | null;
  paymentUrl?: string | null;
  payment_url?: string | null;
  moneybirdId?: string | null;
  id?: string | null;
};

/**
 * The Moneybird web app (`/{administration}/sales_invoices/{id}`). Opening it asks for a Moneybird login.
 * The public invoice lives under `/external/…` and does not.
 */
export function isMoneybirdLoginUrl(candidate: string | null | undefined): boolean {
  if (!candidate) return false;
  let url: URL;
  try {
    url = new URL(candidate.trim());
  } catch {
    return false;
  }
  const host = url.hostname.replace(/^www\./, "");
  if (host !== "moneybird.com" && host !== "moneybird.dev" && !host.endsWith(".moneybird.com") && !host.endsWith(".moneybird.dev")) return false;
  const path = url.pathname.replace(/\/+$/, "");
  if (path.includes("/external/")) return false;
  return /\/sales_invoices(\/|$)/.test(path);
}

/**
 * Moneybird's hosted invoice page: `/{administration}/external/{id}/{token}/sales_invoice`.
 * This is the link "View invoice" opens. The web-app `/sales_invoices/{id}` URL is not this.
 */
export function isMoneybirdExternalInvoiceUrl(candidate: string | null | undefined): boolean {
  if (!isExternalInvoiceUrl(candidate)) return false;
  try {
    const path = new URL(candidate.trim()).pathname.replace(/\/+$/, "");
    return /\/external\/.+\/sales_invoice$/.test(path) || MOCK_RECEIPT_PATH.test(path);
  } catch {
    return false;
  }
}

/** The hosted `/external/…/sales_invoice` link, ignoring login URLs and other pages. */
export function externalInvoiceUrl(inv: InvoiceUrlInput | null | undefined): string | null {
  if (!inv) return null;
  const candidates = [inv.public_url, inv.publicUrl, inv.url, inv.payment_url, inv.paymentUrl];
  for (const candidate of candidates) {
    if (candidate && isMoneybirdExternalInvoiceUrl(candidate)) return candidate.trim();
  }
  return null;
}

/**
 * Direct hosted invoice the customer can open without a Moneybird account.
 * Login-required app URLs are ignored. Null when Moneybird has not published one yet.
 */
export function publicInvoiceUrl(inv: InvoiceUrlInput | null | undefined): string | null {
  if (!inv) return null;
  const candidates = [inv.public_url, inv.publicUrl, inv.url, inv.paymentUrl, inv.payment_url];
  for (const candidate of candidates) {
    if (!isExternalInvoiceUrl(candidate) || isMoneybirdLoginUrl(candidate)) continue;
    return candidate.trim();
  }
  return null;
}

/** Official external Moneybird URL (`url` / `payment_url` or direct `moneybird.com` invoice URL); never returns local proxy URLs. */
export function getInvoiceUrl(inv: InvoiceUrlInput | null | undefined, options?: { preferPayment?: boolean }): string | null {
  if (!inv) return null;
  const payment = inv.paymentUrl ?? inv.payment_url ?? null;
  const view = inv.public_url ?? inv.publicUrl ?? inv.url ?? null;
  const ordered = options?.preferPayment ? [payment, view] : [view, payment];
  for (const candidate of ordered) {
    if (isExternalInvoiceUrl(candidate) && !isMoneybirdLoginUrl(candidate)) return candidate.trim();
  }
  const mbId = inv.moneybirdId ?? (typeof inv.id === "string" && inv.id.length > 0 ? inv.id : null);
  return mbId ? moneybirdInvoiceLink(mbId) : null;
}
