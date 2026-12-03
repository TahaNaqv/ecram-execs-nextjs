/**
 * Moneybird (accounting): every confirmed booking becomes an invoice there (sync.ts). Off unless all four are set.
 * The two ledger accounts are required on purpose: booking revenue to the wrong account would have to be put right by hand.
 * MONEYBIRD_API_URL points the e2e tests at a stand-in (tests/e2e/global-setup.ts); never set in production.
 */
const LOOPBACK = /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/;

export type MoneybirdConfig = {
  token: string;
  administrationId: string;
  ledgerRides: string;
  ledgerExtras: string;
  api: string;
};

export function moneybirdConfig(): MoneybirdConfig | null {
  const token = process.env.MONEYBIRD_TOKEN?.trim();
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
  if (trimmed.startsWith("https://")) return true;
  const apiUrl = typeof process !== "undefined" ? process.env.MONEYBIRD_API_URL?.trim() : undefined;
  if (!apiUrl) return false;
  try {
    return new URL(trimmed).origin === new URL(apiUrl).origin;
  } catch {
    return false;
  }
}

export type InvoiceUrlInput = {
  url?: string | null;
  paymentUrl?: string | null;
  payment_url?: string | null;
  moneybirdId?: string | null;
  id?: string | null;
};

/** Official external Moneybird URL (`url` / `payment_url` or direct `moneybird.com` invoice URL); never returns local proxy URLs. */
export function getInvoiceUrl(inv: InvoiceUrlInput | null | undefined, options?: { preferPayment?: boolean }): string | null {
  if (!inv) return null;
  const payment = inv.paymentUrl ?? inv.payment_url ?? null;
  const view = inv.url ?? null;
  const ordered = options?.preferPayment ? [payment, view] : [view, payment];
  for (const candidate of ordered) {
    if (isExternalInvoiceUrl(candidate)) return candidate;
  }
  const mbId = inv.moneybirdId ?? (typeof inv.id === "string" && inv.id.length > 0 ? inv.id : null);
  return mbId ? moneybirdInvoiceLink(mbId) : null;
}
