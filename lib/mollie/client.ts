import "server-only";
import { mollieConfig, type MollieConfig } from "./config";

/** A thin client for the parts of Mollie's API v2 the payments use. Amounts are strings with two decimals, in euros. */

export class MollieError extends Error {
  constructor(
    readonly status: number,
    readonly body: unknown,
    message: string,
  ) {
    super(message);
    this.name = "MollieError";
  }
}

type Amount = { currency: string; value: string };
export type MolliePayment = {
  id: string;
  mode: "test" | "live";
  status: string;
  amount: Amount;
  amountRefunded?: Amount;
  amountChargedBack?: Amount;
  method: string | null;
  isCancelable?: boolean;
  paidAt?: string | null;
  metadata?: {
    requestId?: string;
    type?: string;
    period?: string;
    invoiceNumber?: string;
    corporateAccountId?: string;
  } | null;
  sequenceType?: "oneoff" | "first" | "recurring";
  customerId?: string | null;
  /** Where Mollie sends the customer after they pay. */
  redirectUrl?: string | null;
  /** The card mandate a paid first payment made (or a recurring payment used). */
  mandateId?: string | null;
  details?: { failureReason?: string; failureMessage?: string } | null;
  _links?: { checkout?: { href: string } | null; dashboard?: { href: string } | null };
};
export type MollieCustomer = { id: string; mode: "test" | "live" };
export type MollieMandate = {
  id: string;
  status: "valid" | "pending" | "invalid";
  method: string;
  details?: { cardHolder?: string; cardNumber?: string; cardLabel?: string; cardExpiryDate?: string } | null;
};
export type MollieRefund = { id: string; status: string; amount: Amount; paymentId?: string };

function required(): MollieConfig {
  const config = mollieConfig();
  if (!config) throw new MollieError(0, null, "Mollie is not connected");
  return config;
}

export async function mollie<T>(method: "GET" | "POST" | "DELETE", path: string, body?: unknown, idempotencyKey?: string): Promise<T> {
  const config = required();
  const res = await fetch(`${config.api}/${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${config.key}`,
      Accept: "application/json",
      ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      ...(idempotencyKey ? { "Idempotency-Key": idempotencyKey } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(20_000),
    cache: "no-store",
  });
  const text = await res.text();
  let parsed: unknown = null;
  if (text) {
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = text;
    }
  }
  if (!res.ok) {
    const detail = parsed && typeof parsed === "object" ? (parsed as { detail?: string; title?: string }).detail ?? (parsed as { title?: string }).title : null;
    throw new MollieError(res.status, parsed, `Mollie ${res.status}${detail ? `: ${detail}` : ""}`.slice(0, 500));
  }
  if (text && typeof parsed === "string") throw new MollieError(res.status, null, `Mollie ${res.status}: unreadable answer`);
  return parsed as T;
}

export const centsOf = (amount: Amount | undefined | null): number => (amount ? Math.round(Number(amount.value) * 100) : 0);
/** Mollie accepts EUR only as a string with exactly two decimals. */
export const amountOf = (cents: number): Amount => {
  const whole = Math.round(Number(cents));
  if (!Number.isFinite(whole)) throw new Error("Invoice amount is not valid.");
  return { currency: "EUR", value: (whole / 100).toFixed(2) };
};
