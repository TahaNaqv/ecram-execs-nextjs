import { NextResponse, type NextRequest } from "next/server";
import { isLocale, isPublicLocale, LANDING_LOCALE, type Locale } from "@/lib/i18n/config";
import { localizedPath, physicalSegment, PATHNAMES, routeFromPhysical, routeFromSlug } from "@/lib/i18n/pathnames";

const LOCALE_COOKIE = "NEXT_LOCALE";
const ADMIN_SESSION_COOKIE = "ee_admin_session";

/** Cookie first (an explicit choice, if that language is shown at the moment), then the landing language. */
function detectLocale(request: NextRequest): Locale {
  const fromCookie = request.cookies.get(LOCALE_COOKIE)?.value;
  if (isPublicLocale(fromCookie)) return fromCookie;

  // No browser language sniffing: everyone lands on the same language
  return LANDING_LOCALE;
}

/**
 * Remembers an explicit locale, but only when it actually changed. Writing Set-Cookie on every
 * response would attach it to the statically prerendered pages and undermine CDN caching.
 */
function rememberLocale(response: NextResponse, request: NextRequest, locale: Locale) {
  if (request.cookies.get(LOCALE_COOKIE)?.value === locale) return response;
  response.cookies.set(LOCALE_COOKIE, locale, {
    path: "/",
    maxAge: 60 * 60 * 24 * 365,
    sameSite: "lax",
  });
  return response;
}

export function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;

  // Generated file routes (/robots.txt, /sitemap.xml, /icon.png, /favicon.ico) are real routes
  // and would otherwise be redirected under a locale prefix.
  if (/\.[^/]+$/.test(pathname)) return;

  // Older unprefixed corporate portal URLs now live under the localized Corporate Partner routes.
  if (pathname === "/corporate" || pathname.startsWith("/corporate/")) {
    const locale = detectLocale(request);
    const booking = pathname.match(/^\/corporate\/bookings\/(EE-[A-Z0-9]{6})$/);
    const target =
      pathname === "/corporate/login" ? localizedPath("/corporate-partner/login", locale)
      : pathname === "/corporate/setup-password" ? localizedPath("/corporate-partner/setup-password", locale)
      : pathname === "/corporate/bookings/new" ? localizedPath("/corporate-partner/account/new-booking", locale)
      : pathname === "/corporate/billing" ? localizedPath("/corporate-partner/account/billing", locale)
      : booking ? `${localizedPath("/corporate-partner/account/booking", locale)}?ref=${booking[1]}`
      : localizedPath("/corporate-partner/account", locale);
    const url = new URL(target, request.url);
    if (!booking) url.search = request.nextUrl.search;
    return rememberLocale(NextResponse.redirect(url), request, locale);
  }

  // Introducer sign-in and setup live under the public locale prefix. Older unprefixed links redirect there.
  if (pathname === "/introducer/login" || pathname === "/introducer/setup-password") {
    const locale = detectLocale(request);
    const route = pathname === "/introducer/setup-password" ? "/introducer/setup-password" : "/introducer/login";
    const url = new URL(localizedPath(route, locale), request.url);
    url.search = request.nextUrl.search;
    return rememberLocale(NextResponse.redirect(url), request, locale);
  }

  // Introducer portal: never locale-prefixed. Every page re-checks the session.
  if (pathname === "/introducer" || pathname.startsWith("/introducer/")) {
    if (!request.cookies.has("ee_introducer_session")) {
      const locale = detectLocale(request);
      const url = new URL(localizedPath("/introducer/login", locale), request.url);
      url.searchParams.set("next", pathname);
      return rememberLocale(NextResponse.redirect(url), request, locale);
    }
    return NextResponse.next();
  }

  // ── Admin: never locale-prefixed; locale comes from admin_users.locale instead.
  if (pathname === "/admin" || pathname.startsWith("/admin/")) {
    // Signed out by nature: the login, and the password reset (request a link, then the link's page). Without these two
    // a new team account, created with a random password, could never set its own (25 Nov 2026)
    if (pathname === "/admin/login" || pathname === "/admin/forgot" || pathname === "/admin/reset") return;
    // Optimistic check only: every admin page, query and Server Action re-verifies the session.
    if (!request.cookies.has(ADMIN_SESSION_COOKIE)) {
      const url = new URL("/admin/login", request.url);
      url.searchParams.set("next", pathname);
      return NextResponse.redirect(url);
    }
    const requestHeaders = new Headers(request.headers);
    requestHeaders.set("x-pathname", pathname);
    return NextResponse.next({ request: { headers: requestHeaders } });
  }

  const segments = pathname.split("/").filter(Boolean);
  const [first, ...rest] = segments;

  // ── No locale prefix: send the visitor to the canonical URL for their locale.
  if (!isLocale(first)) {
    // Only the bare domain and paths we actually serve are redirected; redirecting an unknown
    // path to the homepage would be a soft 404.
    const route = segments.length === 0 ? "/" : routeFromPhysical(segments.join("/"));
    if (!route) {
      // `[locale]` matches ANY first segment, so passing this through would hand the locale
      // layout an invalid locale. The layout would then call notFound() — and a root layout that
      // throws leaves no shell to render the 404 into, producing Next's bare error page. Rewrite
      // to a path no route matches so `global-not-found` renders properly instead.
      return NextResponse.rewrite(new URL("/_not-found", request.url));
    }

    const locale = detectLocale(request);
    const url = new URL(localizedPath(route, locale), request.url);
    url.search = request.nextUrl.search;
    return rememberLocale(NextResponse.redirect(url), request, locale);
  }

  const tail = rest.join("/");

  // ── A language that is not public: the same page in English. Temporary (307).
  if (!isPublicLocale(first)) {
    const route = routeFromSlug(tail, first) ?? routeFromPhysical(tail);
    const url = new URL(route ? localizedPath(route, LANDING_LOCALE) : localizedPath("/", LANDING_LOCALE), request.url);
    url.search = request.nextUrl.search;
    return rememberLocale(NextResponse.redirect(url, 307), request, LANDING_LOCALE);
  }

  const locale = first;

  // ── Locale-prefixed. The slug in the URL is the localized one; the folder on disk is not.
  const bySlug = routeFromSlug(tail, locale);
  if (bySlug) {
    const physical = physicalSegment(bySlug);
    if (physical === tail) {
      // Slug and folder coincide (e.g. /nl/privacy) — serve directly.
      return rememberLocale(NextResponse.next(), request, locale);
    }
    const url = new URL(`/${locale}/${physical}`, request.url);
    url.search = request.nextUrl.search;
    return rememberLocale(NextResponse.rewrite(url), request, locale);
  }

  // ── A folder name used where this locale expects its own slug. Redirect to the
  //    single canonical URL so the two spellings never both get indexed.
  const byFolder = routeFromPhysical(tail);
  if (byFolder && PATHNAMES[byFolder][locale] !== tail) {
    const url = new URL(localizedPath(byFolder, locale), request.url);
    url.search = request.nextUrl.search;
    return rememberLocale(NextResponse.redirect(url, 308), request, locale);
  }

  // Unknown path under a valid locale — let Next.js render the 404.
  return rememberLocale(NextResponse.next(), request, locale);
}

export const config = {
  // Everything except Next.js internals, static assets and API routes (which have no locale and would
  // otherwise be rewritten to the 404). Anything with a file extension is skipped inside `proxy` itself,
  // which is easier to verify than a lookahead.
  matcher: ["/((?!_next/|assets/|api/).*)"],
};