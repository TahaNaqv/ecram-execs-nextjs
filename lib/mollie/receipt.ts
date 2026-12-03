import "server-only";
import { createHmac, timingSafeEqual } from "node:crypto";
import { isLoopbackOrigin } from "./config";

function receiptSecret(): string {
  const value = process.env.GUEST_LINK_SECRET || process.env.IP_HASH_SALT;
  if (value && value.length >= 16) return value;
  if (process.env.NODE_ENV !== "production") return "dev-guest-link-secret-fallback-32chars";
  throw new Error("GUEST_LINK_SECRET is not set (at least 16 characters).");
}

function deriveSixDigitCode(purpose: string, requestId: string, scopeId: string): string {
  const digest = createHmac("sha256", receiptSecret()).update(`${purpose}:code:${requestId}:${scopeId}`).digest();
  const num = digest.readUInt32BE(0) % 1_000_000;
  return String(num).padStart(6, "0");
}

function verifySixDigitCode(purpose: string, given: unknown, requestId: string, scopeId: string): boolean {
  if (typeof given !== "string") return false;
  const cleaned = given.replace(/\s+/g, "");
  if (!/^\d{6}$/.test(cleaned)) return false;
  const expected = Buffer.from(deriveSixDigitCode(purpose, requestId, scopeId));
  const actual = Buffer.from(cleaned);
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

function signAccessToken(purpose: string, requestId: string, scopeId: string, ttlMs = 24 * 60 * 60_000): string {
  const exp = Date.now() + ttlMs;
  const payload = `${exp}`;
  const sig = createHmac("sha256", receiptSecret()).update(`${purpose}:cookie:${requestId}:${scopeId}:${payload}`).digest("base64url");
  return `${payload}.${sig}`;
}

function verifyAccessToken(purpose: string, token: unknown, requestId: string, scopeId: string): boolean {
  if (typeof token !== "string") return false;
  const [expStr, sig] = token.split(".");
  if (!expStr || !sig || !/^\d+$/.test(expStr)) return false;
  const exp = Number(expStr);
  if (!Number.isFinite(exp) || Date.now() > exp) return false;
  const expectedSig = createHmac("sha256", receiptSecret()).update(`${purpose}:cookie:${requestId}:${scopeId}:${expStr}`).digest("base64url");
  const given = Buffer.from(sig);
  const expected = Buffer.from(expectedSig);
  return given.length === expected.length && timingSafeEqual(given, expected);
}

export const MOLLIE_RECEIPT_COOKIE = "ee_mollie_receipt";
export const MOCK_INVOICE_COOKIE = "ee_mock_mb_access";

export const receiptVerificationCode = (requestId: string, paymentId: string) =>
  deriveSixDigitCode("mollie-receipt", requestId, paymentId);

export const verifyReceiptCode = (given: unknown, requestId: string, paymentId: string) =>
  verifySixDigitCode("mollie-receipt", given, requestId, paymentId);

export const signReceiptAccess = (requestId: string, paymentId: string) =>
  signAccessToken("mollie-receipt", requestId, paymentId);

export const verifyReceiptAccess = (token: unknown, requestId: string, paymentId: string) =>
  verifyAccessToken("mollie-receipt", token, requestId, paymentId);

export const mockInvoiceVerificationCode = (requestId: string, invoiceKey: string) =>
  deriveSixDigitCode("mock-moneybird", requestId, invoiceKey);

export const verifyMockInvoiceCode = (given: unknown, requestId: string, invoiceKey: string) =>
  verifySixDigitCode("mock-moneybird", given, requestId, invoiceKey);

export const signMockInvoiceAccess = (requestId: string, invoiceKey: string) =>
  signAccessToken("mock-moneybird", requestId, invoiceKey);

export const verifyMockInvoiceAccess = (token: unknown, requestId: string, invoiceKey: string) =>
  verifyAccessToken("mock-moneybird", token, requestId, invoiceKey);

const LIVE_SITE = /^https:\/\/(www\.)?ecramexecs\.(com|nl)(\/|$)/i;

export function isMockMoneybirdBlocked(requestOrigin: string): boolean {
  const token = process.env.MONEYBIRD_TOKEN?.trim() ?? "";
  const isMockToken = token === "mock" || token.startsWith("mock");
  if (!isMockToken) return true;
  if (LIVE_SITE.test(process.env.SITE_URL?.trim() ?? "")) return true;
  if (process.env.NODE_ENV === "production" && !isLoopbackOrigin(requestOrigin) && process.env.ALLOW_MOCK_MONEYBIRD !== "1") {
    return true;
  }
  return false;
}
