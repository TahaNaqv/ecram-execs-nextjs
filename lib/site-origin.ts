/**
 * An absolute http(s) origin, or null. A host without a scheme is treated as https, so a staging
 * value such as `staging.37-148-203-189.sslip.io` never throws `Invalid URL`.
 */
export function parseOrigin(raw: string | undefined | null): string | null {
  const value = raw?.trim();
  if (!value) return null;
  const candidate = /^[a-z][a-z0-9+.-]*:\/\//i.test(value) ? value : `https://${value}`;
  try {
    const url = new URL(candidate);
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    if (!url.hostname || /[\s/]/.test(url.hostname)) return null;
    return url.origin;
  } catch {
    return null;
  }
}

/** Configured public origin. SITE_URL wins; NEXT_PUBLIC_APP_URL is the fallback some hosts set. */
export function configuredOrigin(): string | null {
  return parseOrigin(process.env.SITE_URL) ?? parseOrigin(process.env.NEXT_PUBLIC_APP_URL);
}
