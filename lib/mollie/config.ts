import { configuredOrigin } from "@/lib/site-origin";

/**
 * Mollie (online payments): on when MOLLIE_API_KEY is set. A test_ key makes test payments (no real money); live_ real
 * ones. A test key is refused on the live site unless MOLLIE_ALLOW_TEST=1, so no customer can "pay" there with test money.
 * MOLLIE_API_URL points the e2e tests at a stand-in (tests/e2e); never set in production.
 */

const LOOPBACK = /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/;

/** This machine, not a site a customer can open. */
export function isLoopbackOrigin(origin: string): boolean {
  try {
    const host = new URL(origin).hostname;
    return host === "localhost" || host === "127.0.0.1" || host.endsWith(".localhost");
  } catch {
    return false;
  }
}
// The live site: www.ecramexecs.com since 23 Nov 2026, and the .nl it moved from
const LIVE_SITE = /^https:\/\/(www\.)?ecramexecs\.(com|nl)\/?$/;

export type MollieMode = "test" | "live";
export type MollieConfig = { key: string; mode: MollieMode; api: string };

/** The site's own address, for the links Mollie sends the customer back to. Null when no absolute origin is configured. */
export function siteOrigin(): string | null {
  return configuredOrigin();
}

/** Mollie only calls back a public address: none for a site running on this machine. */
export function webhookOrigin(): string | null {
  const origin = siteOrigin();
  if (!origin) return null;
  const host = new URL(origin).hostname;
  return host === "localhost" || host === "127.0.0.1" || host.endsWith(".localhost") ? null : origin;
}

/** True on the public live sites, where a test Mollie key must not take customer payments. */
export function mollieLiveSite() {
  return LIVE_SITE.test(process.env.SITE_URL?.trim() ?? "");
}

export function mollieConfig(): MollieConfig | null {
  const key = process.env.MOLLIE_API_KEY?.trim();
  if (!key || !/^(test|live)_\w{20,}$/.test(key)) return null;
  const mode: MollieMode = key.startsWith("live_") ? "live" : "test";
  if (mode === "test" && LIVE_SITE.test(process.env.SITE_URL?.trim() ?? "") && process.env.MOLLIE_ALLOW_TEST !== "1") return null;
  if (!siteOrigin()) return null;
  const override = process.env.MOLLIE_API_URL;
  const api = override && LOOPBACK.test(override) ? override : "https://api.mollie.com/v2";
  return { key, mode, api };
}

export const mollieConfigured = () => mollieConfig() !== null;

/**
 * Where the customer may be sent to pay: Mollie's own checkout, or the e2e stand-in. Nothing else.
 * A localhost checkout is only usable while this request itself is on localhost. On the deployed site it is dropped,
 * so Pay now never navigates to a path that only exists on a developer machine.
 */
export function safeCheckoutUrl(raw: string | null | undefined, site?: string | null): string | null {
  if (!raw) return null;
  try {
    const url = new URL(raw);
    if (url.protocol === "https:" && (url.hostname === "mollie.com" || url.hostname.endsWith(".mollie.com"))) return url.toString();
    const override = process.env.MOLLIE_API_URL;
    if (override && LOOPBACK.test(override) && url.origin === new URL(override).origin) {
      if (site && !isLoopbackOrigin(site)) return null;
      return url.toString();
    }
    return null;
  } catch {
    return null;
  }
}
