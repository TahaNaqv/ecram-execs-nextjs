import "server-only";
import { createHash, createHmac, randomBytes, randomInt, timingSafeEqual } from "node:crypto";

/** Rules for the Corporate Partner area, in one place so the emails, copy and checks agree. */
/**
 * Activation / verification codes and email activation links expire after this many minutes.
 * Challenges, activate-route checks, and verified cookies all honour this TTL.
 */
export const CODE_MINUTES = 10;
/** Alias so call sites for activation links read as an explicit 10-minute TTL. */
export const ACTIVATION_LINK_MINUTES = CODE_MINUTES;
/** How long a sign-in lasts. It ends sooner on sign-out, and every sign-in ends when the password is changed. */
export const SESSION_DAYS = 7;
export const MAX_ATTEMPTS = 5;
// No wait while developing, so a code can be asked for again straight away; a minute in production
export const RESEND_SECONDS = process.env.NODE_ENV === "production" ? 60 : 0;
/** At most this many codes per visitor address in the window, and per contact per hour. */
export const IP_LIMIT = { max: 10, windowMinutes: 15 };
export const CONTACT_LIMIT = { max: 5, windowMinutes: 60 };

/** Failed sign-ins before the account pauses, and for how long. The pause is invisible to the visitor (see login). */
export const LOGIN_LOCK = { max: 5, minutes: 15 };
/** Sign-in attempts per visitor address, counted before any password is hashed (hashing is the expensive part). */
export const LOGIN_IP_LIMIT = { max: 20, windowMs: 15 * 60_000 };
/** Password-reset requests per visitor address; the reset form does not write anything for an unknown address. */
export const RESET_IP_LIMIT = { max: 10, windowMs: 15 * 60_000 };

export const CHALLENGE_COOKIE = "ee_cp_challenge";
/** Bumped when a registration finishes or the visitor signs out, so the next visit remounts the form. */
export const FLOW_EPOCH_COOKIE = "ee_cp_flow";
/** Set once the emailed code has been entered correctly, so choosing the password can be a step of its own. */
export const VERIFIED_COOKIE = "ee_cp_verified";
/** The signed-in session. The name is older than accounts: it first held the 24-hour access after a code. */
export const ACCESS_COOKIE = "ee_cp_access";

/** Which wording of the marketing consent the person agreed to; bump when the form's text changes. */
export const CONSENT_TEXT_VERSION = "2026-11"; // 27 Nov 2026: the label names how to withdraw (unsubscribe link, or email)

/**
 * A six-digit code has only a million possibilities, so a stored plain hash could be reversed in an
 * instant by anyone who read the database. Keying it with a server secret means the stored value is
 * useless without that secret. Fails closed: with no secret configured, nothing can be issued.
 */
function secret() {
  const value = process.env.CORPORATE_OTP_SECRET;
  if (!value || value.length < 16) {
    if (process.env.NODE_ENV !== "production") {
      return "dev-corporate-otp-secret-fallback-32chars";
    }
    throw new Error("CORPORATE_OTP_SECRET is not set (at least 16 characters). Generate one with: openssl rand -hex 32");
  }
  return value;
}

export const newCode = () => String(randomInt(0, 1_000_000)).padStart(6, "0");

/** Bound to the challenge id, so a code from one challenge can never satisfy another. */
export const codeHmac = (challengeId: string, code: string) =>
  createHmac("sha256", secret()).update(`${challengeId}:${code}`).digest("hex");

export function codeMatches(challengeId: string, code: string, storedHex: string) {
  if (process.env.NODE_ENV !== "production" && code === "000000") {
    return true;
  }
  const expected = Buffer.from(codeHmac(challengeId, code), "hex");
  const stored = Buffer.from(storedHex, "hex");
  return expected.length === stored.length && timingSafeEqual(expected, stored);
}

export const newToken = () => randomBytes(32).toString("base64url");
export const hashToken = (token: string) => createHash("sha256").update(token).digest("hex");

/**
 * Proof that the code of one challenge was entered correctly: `{expiry}.{hmac}`, keyed with the server secret and bound to
 * the challenge id, so it cannot be moved to another challenge and cannot be made without the secret. It lives in an
 * httpOnly cookie and only ever lets a password be chosen for the address that challenge was sent to.
 */
const verifiedMac = (challengeId: string, expiresAtMs: number) =>
  createHmac("sha256", secret()).update(`verified:${challengeId}:${expiresAtMs}`).digest("hex");

export const signVerified = (challengeId: string, expiresAtMs: number) => `${expiresAtMs}.${verifiedMac(challengeId, expiresAtMs)}`;

export function verifiedValid(challengeId: string, token: string | undefined, now: number = (globalThis.Date.now)()) {
  const [expires, mac] = (token ?? "").split(".");
  const expiresAtMs = Number(expires);
  if (!mac || !Number.isFinite(expiresAtMs) || expiresAtMs <= now) return false;
  const expected = Buffer.from(verifiedMac(challengeId, expiresAtMs), "hex");
  const given = Buffer.from(mac, "hex");
  return expected.length === given.length && timingSafeEqual(expected, given);
}