import { isLoopbackOrigin } from "@/lib/mollie/config";

function headerValue(request: Request, name: string) {
  return request.headers.get(name)?.split(",")[0]?.trim() ?? "";
}

function originFromHost(host: string, protoHeader: string) {
  if (!host || /[\s/]/.test(host)) return null;
  const proto = protoHeader === "http" || protoHeader === "https" ? protoHeader : isLoopbackOrigin(`http://${host}`) ? "http" : "https";
  try {
    return new URL(`${proto}://${host}`).origin;
  } catch {
    return null;
  }
}

/**
 * Public origin for redirects and Mollie return links.
 * Forwarded host and protocol win, so a reverse proxy never sends the customer to localhost:3001.
 */
export function requestOrigin(request: Request): string {
  const forwardedHost = headerValue(request, "x-forwarded-host");
  const forwardedProto = headerValue(request, "x-forwarded-proto");
  const forwarded = originFromHost(forwardedHost, forwardedProto);
  if (forwarded) return forwarded;

  const host = headerValue(request, "host");
  const fromHost = originFromHost(host, forwardedProto);
  if (fromHost && !isLoopbackOrigin(fromHost)) return fromHost;

  const nextOrigin = "nextUrl" in request && request.nextUrl && typeof request.nextUrl === "object" && "origin" in request.nextUrl
    ? String((request.nextUrl as { origin: string }).origin)
    : "";
  if (nextOrigin) return nextOrigin;
  if (fromHost) return fromHost;
  return new URL(request.url).origin;
}
