import "server-only";
import { randomUUID } from "node:crypto";
import { and, desc, eq, isNull, sql } from "drizzle-orm";
import nodemailer, { type Transporter } from "nodemailer";
import { db, schema } from "@/lib/db";
import type { DriverApplication, QuoteRequest } from "@/lib/db/schema";
import { colourLabel, makeLabel } from "@/lib/partners/criteria";
import { serviceLabel } from "@/lib/quotes/constants";
import { spokenLocale } from "@/lib/i18n/config";
import { getDictionary } from "@/lib/i18n/get-dictionary";
import { interpolate } from "@/lib/i18n/interpolate";
import { localizedPath } from "@/lib/i18n/pathnames";
import { convoyTitle, vehicleByKey } from "@/lib/fleet/vehicles";
import { isUrgent } from "@/lib/quotes/urgency";
import { guestPath, guestUrl } from "@/lib/quotes/guest-link";
import { publicEmailOrigin } from "@/lib/site-origin";
import { stopsWithWaits } from "@/lib/quotes/stops";
import { companyLegalLine, siteConfig } from "@/lib/site-config";
import { bookingTotalEuros, formatCents, formatCurrency, formatCurrencyEn, lineDay, priceNet, type Price } from "@/lib/pricing/rates";
import { extraName, extrasLine, type ExtraNames } from "@/lib/pricing/extras";
import { isCloseProtectionExtraLine } from "@/lib/pricing/close-protection";
import { formatReceiptLineLabel, receiptLineItems } from "@/lib/pricing/receipt-lines";
import { fillTemplate } from "@/lib/admin/template-tags";
import { templateOverride, type TemplateKey } from "@/lib/admin/templates";
import { mollieConfig, mollieConfigured } from "@/lib/mollie/config";
import { invoiceCents } from "@/lib/moneybird/invoice";
import { getInvoiceUrl } from "@/lib/moneybird/config";
import { receiptVerificationCode } from "@/lib/mollie/receipt";
import { vatSplit } from "@/lib/payments/charges";
import { balanceDueOn, leadNotice } from "@/lib/payments/schedule";

const esc = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

const present = (value: unknown): value is string => typeof value === "string" && value.trim().length > 0;

/**
 * Blocks incomplete customer emails before Resend/SMTP. Status and payment letters need a recipient, name,
 * booking reference, and enough trip context (route or duration) so the template is never empty.
 */
function incompleteCustomerPayload(
  kind: string,
  data: {
    email?: string | null;
    customerName?: string | null;
    bookingId?: string | null;
    pickupLocation?: string | null;
    dropoffLocation?: string | null;
    durationHours?: number | null;
    totalPrice?: string | null;
    paymentLink?: string | null;
    status?: string | null;
    /** Point-to-point / hourly trips must carry a route; bespoke enquiries may not. */
    requireRoute?: boolean;
    requirePrice?: boolean;
    requireLink?: boolean;
    requireStatus?: boolean;
  },
): string | null {
  // Only what makes a letter impossible or wrong stops it: no address, no reference, no link to the booking, no amount
  // where the letter is about one. A missing name, route or status is logged and the letter still goes, so a confirmed customer is never left without their email (review of
  // 2 Dec 2026: these guards dropped mail silently).
  if (!present(data.email)) return "email";
  if (!present(data.bookingId)) return "bookingId";
  if (data.requireLink && !present(data.paymentLink)) return "paymentLink";
  // A quote, a confirmation or a receipt with no amount ("The price for your booking is .") is worse than none
  if (data.requirePrice && !present(data.totalPrice)) return "totalPrice";
  const thin: string[] = [];
  if (!present(data.customerName)) thin.push("customerName");
  if (data.requireRoute && !(present(data.pickupLocation) || present(data.dropoffLocation) || (typeof data.durationHours === "number" && data.durationHours > 0))) thin.push("route");
  if (data.requireStatus && !present(data.status)) thin.push("status");
  if (thin.length > 0) console.warn(`[email] ${kind} for ${data.bookingId} sent without ${thin.join(", ")}`);
  return null;
}

function abortIncompleteEmail(kind: string, missing: string, data: Record<string, unknown>): false {
  console.error(`[Resend Email Error] Prevented dispatch of incomplete ${kind} email payload (missing ${missing}):`, data);
  return false;
}

/** Emails the team about a new quote request. Logged in full when no mail provider is configured. */
export async function notifyNewQuote(q: QuoteRequest) {
  const site = process.env.SITE_URL ?? "";
  // Internal alert — deliberately always English (D7); only the service key needs a label.
  const { services, bespokeSection: bespokeLabels, addOns } = await getDictionary("en");
  const bespoke = q.service === "bespoke";
  const urgent = isUrgent(q);
  const rows: [string, string | number | null][] = [
    ["Reference", q.reference],
    ["Pick-up within 24 hours", urgent ? "Yes — please act today" : null],
    ["Service", serviceLabel(q.service, services)],
    ["Collection", q.collection],
    ...teamStopRows(q),
    ["Destination", q.destination],
    ["Duration", q.durationHours && `${q.durationHours} hours, as directed`],
    ["Date & time (NL)", q.pickupAt && q.pickupAt.slice(0, 16).replace("T", " ")],
    ["Return journey (NL)", q.returnAt && q.returnAt.slice(0, 16).replace("T", " ")],
    ["Flight", q.flightNumber],
    ["Corporate entity / account", q.entity],
    [bespoke ? "Delegation size" : "Passengers", q.passengers],
    ["Suitcases", q.luggage],
    ["Vehicle class", q.vehicleClass && (bespokeLabels.vehicleClasses as Record<string, string>)[q.vehicleClass]],
    ["Vehicle", q.vehicle && (vehicleByKey(q.vehicle)?.name ?? (q.vehicle === "advise" ? "Advise me" : q.vehicle))],
    ["Add-ons (ready in the car)", extrasLine(addOns, q.extras)],
    ["Close protection", q.closeProtection ? (q.priceEstimate?.closeProtectionLabel || (q.priceEstimate?.closeProtectionTier ? extrasLine(addOns, null, q.priceEstimate.closeProtectionTier) : null) || "Requested — the team arranges it and follows up in private") : null],
    ["Itinerary & instructions", q.itinerary],
    ["Preferred contact", q.contactPreference && ({ whatsapp: "WhatsApp", email: "Email" }[q.contactPreference] ?? "Phone")],
    ["Name", q.name],
    ["Email", q.email],
    ["Phone", q.phone],
    ["Travelling (booked by the contact above)", [q.passengerName, q.passengerPhone].filter(Boolean).join(" · ") || null],
    ["Notes", q.notes],
    ["Rate-card price", q.priceEstimate && teamPrice(q.priceEstimate)],
    ["Source", q.corporateContactId ? "Verified Corporate Partner" : null],
    ["KvK / company number", q.entityKvk],
  ];
  const html = teamAlert(`New ${bespoke ? "bespoke inquiry" : "quote request"} <strong>${esc(q.reference)}</strong>`, rows, site && `${site}/admin/requests/${q.id}`);

  await send("quote", q.reference, "team alert", {
    from: mailFrom(),
    to: mailList(process.env.NOTIFY_EMAIL_TO, "(NOTIFY_EMAIL_TO not set)"),
    reply_to: q.email,
    subject: `${urgent ? "[URGENT] " : ""}New ${bespoke ? "bespoke inquiry" : "quote request"} ${q.reference} — ${serviceLabel(q.service, services)}${q.pickupAt ? `, ${q.pickupAt.slice(0, 10)}` : ""}`,
    html,
  });
}

/** "€ 228.90 incl. BTW / VAT (€ 210.00 excl.), public rates, 2 h, from": the rate card's price for the team, always in English. */
function teamPrice(p: Price) {
  // Per car the same, so the first car's lines give the leg's hours by day ("2 h weekday + 4 h saturday")
  const hours = p.legs
    .flatMap((leg) => leg.lines.filter((l) => l.key === leg.lines[0]?.key).map((l) => lineDay(leg, l)))
    .map((part) => `${part.hours} h ${part.day}`)
    .join(" + ");
  // Kilometres beyond the allowance, all cars and legs together ("+ 320 km beyond the allowance")
  const extraKm = p.legs.reduce((n, leg) => n + (leg.km?.lines ?? []).reduce((m, line) => m + line.extra * line.count, 0), 0);
  return `${formatCents(p.total, "en")} incl. BTW / VAT (${formatCents(priceNet(p), "en")} excl.), ${p.segment} rates, ${hours}${extraKm ? ` + ${extraKm} km beyond the allowance` : ""}${p.exact ? "" : ", a lower bound (drive not timed, or car not chosen)"}`;
}

/**
 * Where a customer follows their booking: a partner's portal page, or for a visitor with no account the private link
 * (lib/quotes/guest-link.ts), in the booking's language.
 */
function bookedOn(q: QuoteRequest): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Amsterdam", year: "numeric", month: "2-digit", day: "2-digit" }).format(q.createdAt);
}

/** Payment wording for a confirmation, from the lead time fixed when the booking was made. */
function confirmationPayment(q: QuoteRequest, t: EmailCopy): string {
  // Invoice-terms partners settle by invoice, and with card payments off nobody can pay online: no "pay now" wording
  if (!wantsPayNowCopy(q)) return t.statusPayShort;
  const notice = leadNotice(q.pickupAt, bookedOn(q));
  if (notice === "short") return t.statusPayShort;
  if (notice === "long") return t.statusPayLong;
  if (notice === "mid") return t.statusPayMid;
  return t.statusPayNear;
}

/** True when confirmation copy may nudge the customer to pay online now. */
function wantsPayNowCopy(q: QuoteRequest): boolean {
  return mollieConfigured() && !(typeof q.invoiceTermsDays === "number" && q.invoiceTermsDays > 0);
}

function statusFollowUp(q: QuoteRequest, t: EmailCopy, kind: PartnerEmailKind | EnquiryEmailKind): string {
  const href = customerLink(q);
  // "Under review" is already the first line of the contacted letter
  if (kind === "contacted") return "";
  if (kind === "confirmed") {
    return `<p>${esc(confirmationPayment(q, t))}</p>${href ? `<p><a href="${esc(href)}">${esc(t.statusInvoiceLink)}</a></p>` : ""}`;
  }
  // The booking page holds the invoice; there is no separate receipt download
  if (kind === "completed" && href) return `<p><a href="${esc(href)}">${esc(t.statusInvoiceLink)}</a></p>`;
  return "";
}

function customerLink(q: QuoteRequest): string {
  if (q.corporateContactId) return `${process.env.SITE_URL ?? ""}${localizedPath("/corporate-partner/account/booking", q.locale)}?ref=${encodeURIComponent(q.reference)}`;
  return guestUrl(q, q.locale);
}

function formatPassengers(pax: number | null | undefined, b: Awaited<ReturnType<typeof getDictionary>>["booking"]): string | null {
  if (!pax) return null;
  return pax === 1 ? b.guestOne : interpolate(b.passengerMany, { count: pax });
}

function formatLuggage(
  luggage: number | null | undefined,
  handLuggage: number | null | undefined,
  b: Awaited<ReturnType<typeof getDictionary>>["booking"],
): string | null {
  if (luggage == null && handLuggage == null) return null;
  const large = luggage ?? 0;
  const small = handLuggage ?? 0;
  const total = large + small;
  const countStr = total === 1 ? b.bagOne : interpolate(b.bagMany, { count: total });
  const splitStr = interpolate(b.bagSplit, { large, small });
  return `${countStr} ${splitStr}`;
}

/** Confirms receipt to the client. Logged in full when no mail provider is configured. */
export async function confirmToClient(q: QuoteRequest) {
  const first = q.name.split(" ")[0];
  const { phone, email } = siteConfig.contact;
  // The confirmation goes out in the language the visitor filled the form in (stored on the row).
  const { email: t, services, addOns, booking: b } = await getDictionary(spokenLocale(q.locale));
  const row = (label: string, value: string) =>
    `<tr><td style="color:#71717a">${esc(label)}</td><td>${esc(value)}</td></tr>`;
  const bespoke = q.service === "bespoke";
  const channel = q.contactPreference === "whatsapp" ? t.channelWhatsapp : q.contactPreference === "email" ? t.channelEmail : t.channelPhone;
  const paxText = formatPassengers(q.passengers, b);
  const luggageText = formatLuggage(q.luggage, q.handLuggage, b);
  const details = bespoke
    ? [
        row(t.fieldReference, q.reference),
        row(t.fieldService, serviceLabel(q.service, services)),
        q.entity ? row(t.fieldEntity, q.entity) : "",
        paxText ? row(t.fieldPassengers, paxText) : "",
        luggageText ? row(t.fieldLuggage, luggageText) : "",
      ]
    : [
        row(t.fieldReference, q.reference),
        row(t.fieldService, serviceLabel(q.service, services)),
        row(t.fieldCollection, q.collection ?? ""),
        ...stopRows(q, t, row),
        ...destinationRows(q, t, row),
        row(t.fieldDateTime, (q.pickupAt ?? "").slice(0, 16).replace("T", " ")),
        ...extraRows(q, t, row, addOns),
        paxText ? row(t.fieldPassengers, paxText) : "",
        luggageText ? row(t.fieldLuggage, luggageText) : "",
        q.priceEstimate
          ? row(t.fieldPrice, interpolate(q.priceEstimate.exact ? t.priceValue : t.priceValueFrom, { price: formatCents(q.priceEstimate.total, q.locale) }))
          : "",
      ];
  const html = `
    <div style="font-family:Georgia,serif;font-size:15px;line-height:1.6;color:#0a0a0b;max-width:560px">
      <p style="font-family:Arial,sans-serif;font-size:11px;letter-spacing:3px;color:#71717a">${esc(t.tagline)}</p>
      <p>${esc(interpolate(t.greeting, { name: first }))}</p>
      <p>${esc(bespoke ? interpolate(t.bespokeIntro, { channel }) : t.quoteIntro)}</p>
      <table cellpadding="4" style="font-family:Arial,sans-serif;font-size:13px;border-collapse:collapse;margin:16px 0">
        ${details.join("")}
      </table>
      ${bespoke ? "" : `<p><a href="${esc(customerLink(q))}">${esc(t.bookingOpenLink)}</a></p>`}
      <p>${esc(phone ? interpolate(t.quoteReplyPhone, { phone }) : t.quoteReply)}</p>
      <p>${esc(t.signoff)}<br>Ecram Execs<br>${esc(companyLegalLine(spokenLocale(q.locale)))}</p>
    </div>`;
  await send("quote", q.reference, "client confirmation", {
    from: mailFrom(),
    to: [q.email],
    ...(email || process.env.NOTIFY_EMAIL_TO ? { reply_to: email || process.env.NOTIFY_EMAIL_TO!.split(",")[0].trim() } : {}),
    subject: interpolate(bespoke ? t.bespokeSubject : t.quoteSubject, { reference: q.reference }),
    html,
  });
}

/** Emails the team about a new driver application. Logged in full when no mail provider is configured. */
export async function notifyNewApplication(a: DriverApplication) {
  const site = process.env.SITE_URL ?? "";
  // Internal alert — deliberately always English (D7).
  const { criteria } = await getDictionary("en");
  const vehicle = a.make ? `${makeLabel(a.make)} ${a.model ?? ""}`.trim() : null;
  const rows: [string, string | number | null][] = [
    ["Reference", a.reference],
    ["Name", a.name],
    ["Email", a.email],
    ["Phone", a.phone],
    ["KvK", a.kvk],
    ["Experience", `${a.experienceYears} years`],
    ["Licence plate", a.plate],
    ["Vehicle", vehicle ?? "Not verified — the RDW could not be reached, please check the plate by hand"],
    ["Colour", a.colour && colourLabel(a.colour, criteria.colours)],
    ["First registered", a.firstRegistered],
    ["Documents", a.documents ? `${a.documents.length} uploaded — open them from the application in the admin` : null],
    ["Notes", a.notes],
  ];
  const html = teamAlert(`New driver application <strong>${esc(a.reference)}</strong>`, rows, site && `${site}/admin/drivers/applications/${a.id}`);
  await send("application", a.reference, "team alert", {
    from: mailFrom(),
    to: mailList(process.env.NOTIFY_EMAIL_TO, "(NOTIFY_EMAIL_TO not set)"),
    reply_to: a.email,
    subject: `New driver application ${a.reference} — ${vehicle ?? a.plate}`,
    html,
  });
}

/** Confirms receipt to the applicant. Logged in full when no mail provider is configured. */
export async function confirmApplication(a: DriverApplication) {
  const first = a.name.split(" ")[0];
  const { email } = siteConfig.contact;
  const { email: t } = await getDictionary(a.locale);
  const row = (label: string, value: string) =>
    `<tr><td style="color:#71717a">${esc(label)}</td><td>${esc(value)}</td></tr>`;
  const html = `
    <div style="font-family:Georgia,serif;font-size:15px;line-height:1.6;color:#0a0a0b;max-width:560px">
      <p style="font-family:Arial,sans-serif;font-size:11px;letter-spacing:3px;color:#71717a">${esc(t.tagline)}</p>
      <p>${esc(interpolate(t.greeting, { name: first }))}</p>
      <p>${esc(t.applicationIntro)}</p>
      <table cellpadding="4" style="font-family:Arial,sans-serif;font-size:13px;border-collapse:collapse;margin:16px 0">
        ${row(t.fieldReference, a.reference)}
        ${row(t.fieldPlate, a.plate)}
        ${a.make ? row(t.fieldVehicle, `${makeLabel(a.make)} ${a.model ?? ""}`.trim()) : ""}
      </table>
      <p>${esc(t.applicationBring)}</p>
      <p>${esc(t.signoff)}<br>Ecram Execs<br>${esc(companyLegalLine(spokenLocale(a.locale)))}</p>
    </div>`;
  await send("application", a.reference, "applicant confirmation", {
    from: mailFrom(),
    to: [a.email],
    ...(email || process.env.NOTIFY_EMAIL_TO ? { reply_to: email || process.env.NOTIFY_EMAIL_TO!.split(",")[0].trim() } : {}),
    subject: interpolate(t.applicationSubject, { reference: a.reference }),
    html,
  });
}

/**
 * Sends the six-digit code for the Corporate Partner area, in the visitor's language. Unlike the
 * alerts above this reports whether it worked: someone is waiting on the other end for the code,
 * so a failed send has to be shown to them rather than swallowed.
 */
export async function sendVerificationCode({
  email,
  name,
  code,
  locale,
  minutes,
  purpose,
  activatePath,
}: {
  email: string;
  name: string;
  code: string;
  locale: QuoteRequest["locale"];
  minutes: number;
  /** "signup" creates an account (or sets a new password for an address that has one); "reset" is a forgotten password. */
  purpose: "signup" | "reset";
  /** Optional relative path for an admin-created partner activation link. */
  activatePath?: string;
}): Promise<boolean> {
  const isDev = process.env.NODE_ENV !== "production";
  if (isDev) {
    console.info(`\n==================================================\n[corporate] [DEV MODE] Verification Code for ${email}: ${code} (purpose: ${purpose})\n==================================================\n`);
  }

  const { email: t } = await getDictionary(locale);
  const { SITE_URL } = process.env;
  const activateHref =
    activatePath && SITE_URL
      ? `${SITE_URL.replace(/\/$/, "")}${locale === "nl" ? "/nl" : "/en"}${activatePath.startsWith("/") ? activatePath : `/${activatePath}`}`
      : "";
  const html = `
    <div style="font-family:Georgia,serif;font-size:15px;line-height:1.6;color:#0a0a0b;max-width:560px">
      <p style="font-family:Arial,sans-serif;font-size:11px;letter-spacing:3px;color:#71717a">${esc(t.tagline)}</p>
      <p>${esc(interpolate(t.greeting, { name: name.split(" ")[0] }))}</p>
      <p>${esc(purpose === "reset" ? t.resetIntro : t.codeIntro)}</p>
      <p style="font-family:Arial,sans-serif;font-size:32px;letter-spacing:10px;font-weight:bold;margin:20px 0">${esc(code)}</p>
      ${activateHref ? `<p><a href="${esc(activateHref)}">${esc(activateHref)}</a></p>` : ""}
      <p style="color:#52525b">${esc(interpolate(t.codeExpiry, { minutes: String(minutes) }))}</p>
      <p>${esc(t.signoff)}<br>Ecram Execs<br>${esc(companyLegalLine(spokenLocale(locale)))}</p>
    </div>`;
  const sent = await send("corporate", email, "verification code", {
    from: mailFrom(),
    to: [email],
    subject: purpose === "reset" ? t.resetSubject : t.codeSubject,
    html,
  });

  if (!sent && isDev) {
    console.warn(`[corporate] [DEV MODE] Email dispatch failed (e.g. Resend restrictions or timeout). Bypassing failure in local dev; use code: ${code}`);
    return true;
  }
  return sent;
}

/**
 * Tells the owner of an address that the password of their Corporate Partner account was just replaced, with the way
 * back in if it wasn't them. Best-effort: the change has already happened, so a failure is logged, not shown.
 */
export async function emailAdminReset(to: { email: string; name: string }, link: string) {
  return send("admin", to.email, "password reset", {
    from: mailFrom(),
    to: [to.email],
    subject: "Reset your Ecram Execs admin password",
    html: `<p>Hello ${esc(to.name.split(" ")[0] ?? "")},</p><p><a href="${esc(link)}">Choose a new password</a>. This link works for one hour.</p>`,
  });
}

/**
 * Tells a new team member that an admin account was made for them: where to sign in, who made it, and a link to choose their
 * own password (valid for `hours`). The temporary password is never emailed; the person who made the account passes it on.
 */
export async function emailAdminWelcome(to: { email: string; name: string }, opts: { by: string; role: string; loginUrl: string; setPasswordUrl: string; hours: number }) {
  return send("admin", to.email, "admin welcome", {
    from: mailFrom(),
    to: [to.email],
    subject: "Your Ecram Execs admin account is ready",
    html: `<div style="font-family:Arial,sans-serif;font-size:15px;line-height:1.6;color:#0a0a0b;max-width:560px">
      <p>Hello ${esc(to.name.split(" ")[0] ?? "")},</p>
      <p>${esc(opts.by)} has created an Ecram Execs admin account for you (${esc(opts.role)} access). You sign in with this email address.</p>
      <p><a href="${esc(opts.setPasswordUrl)}">Choose your password</a>. This link works for ${opts.hours} hours. After that, sign in with the temporary password ${esc(opts.by)} gives you, or use "Forgot password" on the sign-in page.</p>
      <p>Sign in at <a href="${esc(opts.loginUrl)}">${esc(opts.loginUrl)}</a>.</p>
      <p>Ecram Execs</p>
    </div>`,
  });
}

export async function sendPasswordChanged({ email, name, locale }: { email: string; name: string; locale: QuoteRequest["locale"] }) {
  const { SITE_URL } = process.env;
  const { email: t } = await getDictionary(locale);
  const link = `${SITE_URL ?? ""}${localizedPath("/corporate-partner/forgot-password", locale)}`;
  const html = `
    <div style="font-family:Georgia,serif;font-size:15px;line-height:1.6;color:#0a0a0b;max-width:560px">
      <p style="font-family:Arial,sans-serif;font-size:11px;letter-spacing:3px;color:#71717a">${esc(t.tagline)}</p>
      <p>${esc(interpolate(t.greeting, { name: name.split(" ")[0] }))}</p>
      <p>${esc(t.passwordChangedBody)}</p>
      <p><a href="${esc(link)}">${esc(t.passwordChangedLink)}</a></p>
      <p>${esc(t.signoff)}<br>Ecram Execs<br>${esc(companyLegalLine(spokenLocale(locale)))}</p>
    </div>`;
  return send("corporate", email, "password changed", { from: mailFrom(), to: [email], subject: t.passwordChangedSubject, html });
}

/** Tells the person their Corporate Partner account was deleted. Best-effort: the account is already gone. */
export async function sendAccountDeleted({
  email,
  name,
  locale,
  companyName,
}: {
  email: string;
  name: string;
  locale: QuoteRequest["locale"];
  companyName: string | null;
}) {
  const { email: t } = await getDictionary(locale);
  const company = companyName?.trim() || email;
  const html = `
    <div style="font-family:Georgia,serif;font-size:15px;line-height:1.6;color:#0a0a0b;max-width:560px">
      <p style="font-family:Arial,sans-serif;font-size:11px;letter-spacing:3px;color:#71717a">${esc(t.tagline)}</p>
      <p>${esc(interpolate(t.greeting, { name: name.split(" ")[0] || name }))}</p>
      <p>${esc(interpolate(t.accountDeletedBody, { company }))}</p>
      <p>${esc(t.signoff)}<br>Ecram Execs<br>${esc(companyLegalLine(spokenLocale(locale)))}</p>
    </div>`;
  return send("corporate", email, "account deleted", { from: mailFrom(), to: [email], subject: t.accountDeletedSubject, html });
}

export type PartnerActivity = "accepted" | "declined" | "message" | "change" | "cancel";

const PARTNER_ACTIVITY_LABEL: Record<PartnerActivity, string> = {
  accepted: "Quote accepted",
  declined: "Quote declined",
  message: "New message",
  change: "Change requested",
  cancel: "Cancellation requested",
};

/**
 * Tells the team what a partner did on one of their bookings. Internal, so always English like the other team
 * alerts; whatever the partner wrote is escaped by the table renderer. Anything about a trip that is less than a day
 * away (a message, a change, a cancellation, an answer to a quote) is flagged URGENT in the subject.
 */
export async function notifyTeamPartnerActivity({
  request: q,
  partner,
  kind,
  body,
}: {
  request: QuoteRequest;
  partner: { name: string; email: string };
  kind: PartnerActivity;
  /** The message, or the reason given when declining */
  body?: string | null;
}) {
  const site = process.env.SITE_URL ?? "";
  // Within the next day, or started in the last few hours: whatever the partner did, someone has to act on it today
  const soon = isUrgent(q);
  const label = PARTNER_ACTIVITY_LABEL[kind];
  const rows: [string, string | number | null][] = [
    ["Reference", q.reference],
    ["Partner", partner.name],
    ["Company", q.entity],
    ["Email", partner.email],
    ["Date & time (NL)", q.pickupAt && q.pickupAt.slice(0, 16).replace("T", " ")],
    ["Pick-up within 24 hours", soon ? "Yes — please act today" : null],
    ["Quoted amount", bookingTotalEuros(q) ? formatCurrency(Number(bookingTotalEuros(q))) : null],
    [kind === "declined" ? "Reason" : "Message", body ?? null],
  ];
  await send("portal", q.reference, `team alert (${kind})`, {
    from: mailFrom(),
    to: mailList(process.env.NOTIFY_EMAIL_TO, "(NOTIFY_EMAIL_TO not set)"),
    reply_to: partner.email,
    subject: `${soon ? "[URGENT] " : ""}[Partner] ${label} ${q.reference} — ${partner.name}`,
    html: teamAlert(`${esc(label)} on <strong>${esc(q.reference)}</strong>`, rows, site && `${site}/admin/requests/${q.id}`),
  });
}

/** Tells the team that a website visitor wrote about their booking, on its private page. Internal, so English. */
export async function notifyTeamGuestMessage({ request: q, body }: { request: QuoteRequest; body: string }) {
  const site = process.env.SITE_URL ?? "";
  const soon = isUrgent(q);
  const rows: [string, string | number | null][] = [
    ["Reference", q.reference],
    ["Customer", q.name],
    ["Email", q.email],
    ["Date & time (NL)", q.pickupAt && q.pickupAt.slice(0, 16).replace("T", " ")],
    ["Pick-up within 24 hours", soon ? "Yes — please act today" : null],
    ["Message", body],
  ];
  await send("quote", q.reference, "team alert (guest message)", {
    from: mailFrom(),
    to: mailList(process.env.NOTIFY_EMAIL_TO, "(NOTIFY_EMAIL_TO not set)"),
    reply_to: q.email,
    subject: `${soon ? "[URGENT] " : ""}[Customer] New message ${q.reference} — ${q.name}`,
    html: teamAlert(`New message on <strong>${esc(q.reference)}</strong>`, rows, site && `${site}/admin/requests/${q.id}`),
  });
}

/** Tells the team a booking was paid online (Mollie). */
export async function notifyTeamPaid(q: QuoteRequest, cents: number, method: string | null) {
  const site = process.env.SITE_URL ?? "";
  const rows: [string, string | number | null][] = [
    ["Reference", q.reference],
    ["Customer", q.name],
    ["Amount", formatCurrency(cents / 100)],
    ["Method", method],
    ["Date & time (NL)", q.pickupAt && q.pickupAt.slice(0, 16).replace("T", " ")],
  ];
  await send("quote", q.reference, "team alert (paid)", {
    from: mailFrom(),
    to: mailList(process.env.NOTIFY_EMAIL_TO, "(NOTIFY_EMAIL_TO not set)"),
    subject: `[Paid] ${q.reference} — ${formatCurrency(cents / 100)} — ${q.name}`,
    html: teamAlert(`Paid online: <strong>${esc(q.reference)}</strong>`, rows, site && `${site}/admin/requests/${q.id}`),
  });
}

/** A short email to the customer about their booking's payment, with a link to the booking's page. */
async function customerNote(
  q: QuoteRequest,
  kind: string,
  subjectKey: string,
  introKey: string,
  values: Record<string, string>,
  extraHtml = "",
  links?: { open?: string; payHtml?: string },
) {
  const link = links?.open ?? customerLink(q);
  const missing = incompleteCustomerPayload(kind, {
    email: q.email,
    customerName: q.name,
    bookingId: q.reference,
    pickupLocation: q.collection,
    dropoffLocation: q.destination,
    durationHours: q.durationHours,
    totalPrice: values.amount,
    paymentLink: link,
    requireRoute: q.service !== "bespoke",
    requireLink: true,
  });
  if (missing) return abortIncompleteEmail(kind, missing, { reference: q.reference, email: q.email, name: q.name, link, values });

  const { email: t } = await getDictionary(spokenLocale(q.locale));
  const copy = t as unknown as Record<string, string>;
  const all = { reference: q.reference, ...values };
  const templateKey: TemplateKey | null = kind === "declined" ? "booking_alternative" : kind === "balance notice" || kind === "balance failed" ? "payment_notice" : null;
  const saved = templateKey ? await templateOverride(templateKey) : null;
  const subject = fillTemplate(saved?.subject ?? copy[subjectKey], all);
  const intro = fillTemplate(saved?.body ?? copy[introKey], all);
  if (!subject.trim() || !intro.trim()) return abortIncompleteEmail(kind, "template", { subject, intro, reference: q.reference });
  const html = `
    <div style="font-family:Georgia,serif;font-size:15px;line-height:1.6;color:#0a0a0b;max-width:560px">
      <p style="font-family:Arial,sans-serif;font-size:11px;letter-spacing:3px;color:#71717a">${esc(t.tagline)}</p>
      <p>${esc(interpolate(t.greeting, { name: q.name.split(" ")[0] }))}</p>
      <p>${esc(intro)}</p>
      ${extraHtml}
      ${links?.payHtml ?? ""}
      <p><a href="${esc(link)}">${esc(t.bookingOpenLink)}</a></p>
      <p>${esc(t.signoff)}<br>Ecram Execs<br>${esc(companyLegalLine(spokenLocale(q.locale)))}</p>
    </div>`;
  return send("quote", q.reference, kind, { from: mailFrom(), to: [q.email!], subject, html });
}

const longDate = (iso: string, locale: QuoteRequest["locale"]) =>
  new Intl.DateTimeFormat(locale === "nl" ? "nl-NL" : "en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(`${iso}T12:00:00Z`));

type BalanceBreakdown = { totalCents: number; paidCents: number; remainingCents: number; dueOn: string | null };

/** Total fare, what is already paid, and what is still due. Paid is the greater of Mollie receipts and the live Moneybird invoice. */
async function bookingBalance(q: QuoteRequest): Promise<BalanceBreakdown> {
  const totalCents = invoiceCents({ quotedAmount: q.quotedAmount, priceEstimate: q.priceEstimate ?? null }) ?? 0;
  const mode = mollieConfig()?.mode ?? "live";
  const rows = await db
    .select({
      amount: schema.payments.amountCents,
      refunded: schema.payments.refundedCents,
      chargedBack: schema.payments.chargedBackCents,
    })
    .from(schema.payments)
    .where(and(eq(schema.payments.requestId, q.id), eq(schema.payments.mode, mode), eq(schema.payments.status, "paid")));
  const molliePaid = Math.max(0, rows.reduce((sum, row) => sum + row.amount - row.refunded - row.chargedBack, 0));
  const [invoice] = await db
    .select({
      cents: sql<number>`greatest(coalesce(${schema.moneybirdInvoices.totalCents}, 0) - coalesce(${schema.moneybirdInvoices.unpaidCents}, coalesce(${schema.moneybirdInvoices.totalCents}, 0)), 0)`.mapWith(Number),
    })
    .from(schema.moneybirdInvoices)
    .where(and(eq(schema.moneybirdInvoices.requestId, q.id), eq(schema.moneybirdInvoices.kind, "invoice"), isNull(schema.moneybirdInvoices.creditedAt)))
    .orderBy(desc(schema.moneybirdInvoices.createdAt))
    .limit(1);
  const moneybirdPaid = invoice?.cents ?? 0;
  const verifiedPaid = molliePaid > 0 && moneybirdPaid > 0 ? Math.min(molliePaid, moneybirdPaid) : Math.max(molliePaid, moneybirdPaid);
  const paidCents = verifiedPaid;
  return {
    totalCents,
    paidCents,
    remainingCents: Math.max(0, totalCents - paidCents),
    dueOn: balanceDueOn(q.paymentPlan, q.pickupAt),
  };
}

function balanceTable(q: QuoteRequest, figures: BalanceBreakdown, labels: { total: string; deposit: string; remaining: string; due: string }) {
  const due = figures.dueOn ? longDate(figures.dueOn, q.locale) : "";
  const row = (label: string, value: string) =>
    `<tr><td style="padding:2px 16px 2px 0;color:#71717a">${esc(label)}</td><td>${esc(value)}</td></tr>`;
  return `<table role="presentation" cellpadding="0" cellspacing="0" style="border-collapse:collapse;margin:0 0 16px;font-family:Arial,sans-serif;font-size:14px">${[
    row(labels.total, formatCurrency(figures.totalCents / 100)),
    row(labels.deposit, formatCurrency(figures.paidCents / 100)),
    row(labels.remaining, formatCurrency(figures.remainingCents / 100)),
    due ? row(labels.due, due) : "",
  ].join("")}</table>`;
}

async function balanceLabels(q: QuoteRequest) {
  const { email: t } = await getDictionary(spokenLocale(q.locale));
  return {
    total: t.balanceTotalFare,
    deposit: t.balanceDepositPaid,
    remaining: t.balanceRemainingDue,
    due: t.balanceRemainingDueDate,
  };
}

/** Five days before the balance is charged: how much, to which card, on which day (a charge that is expected is not disputed). */
export async function emailBalanceNotice(q: QuoteRequest, cents: number, dueOn: string, card: string | null) {
  const figures = await bookingBalance(q);
  const labels = await balanceLabels(q);
  return customerNote(
    q,
    "balance notice",
    "balanceNoticeSubject",
    "balanceNoticeIntro",
    {
      amount: formatCurrency(cents / 100),
      date: longDate(dueOn, q.locale),
      card: card ? ` (${card})` : "",
    },
    balanceTable(q, { ...figures, remainingCents: cents, dueOn }, labels),
  );
}

/** The balance could not be charged to the saved card: pay it on the booking's page. */
export const emailBalanceFailed = (q: QuoteRequest, cents: number) =>
  customerNote(q, "balance failed", "balanceFailedSubject", "balanceFailedIntro", { amount: formatCurrency(cents / 100) });

/** The saved card runs out before the balance date: the customer can pay the rest on the booking's page before then. */
export async function emailCardExpires(q: QuoteRequest, dueOn: string) {
  const figures = await bookingBalance(q);
  const labels = await balanceLabels(q);
  return customerNote(
    q,
    "card expires",
    "cardExpiresSubject",
    "cardExpiresIntro",
    {
      date: longDate(dueOn, q.locale),
      amount: formatCurrency(figures.remainingCents / 100),
    },
    balanceTable(q, { ...figures, dueOn }, labels),
  );
}

/** Public booking page for a reminder. Never a localhost address, and guests get the signed key. */
function reminderLinks(q: QuoteRequest, origin: string) {
  const open = q.corporateContactId
    ? `${origin}${localizedPath("/corporate-partner/account/booking", q.locale)}?ref=${encodeURIComponent(q.reference)}`
    : `${origin}${guestPath(q, q.locale)}`;
  const pay = `${open}${open.includes("?") ? "&" : "?"}pay=balance#pay`;
  return { open, pay };
}

/** Admin reminder: deposit paid, remaining balance, due date, and a direct link to pay that balance. */
export async function emailPaymentReminder(q: QuoteRequest) {
  if (!mollieConfigured()) return false;
  const figures = await bookingBalance(q);
  if (figures.remainingCents <= 0) return false;
  const origin = publicEmailOrigin();
  const labels = await balanceLabels(q);
  const dueOn = figures.dueOn ?? (q.pickupAt ? q.pickupAt.slice(0, 10) : null);
  const amount = formatCurrency(figures.remainingCents / 100);
  const { email: t } = await getDictionary(spokenLocale(q.locale));
  const links = reminderLinks(q, origin);
  const payLabel = interpolate(t.paymentReminderPay, { amount });
  const payHtml = `<p style="margin:0 0 16px"><a href="${esc(links.pay)}" style="display:inline-block;background:#0a0a0b;color:#ffffff;text-decoration:none;padding:12px 20px;font-family:Arial,sans-serif;font-size:14px;font-weight:700">${esc(payLabel)}</a></p>`;
  return customerNote(
    q,
    "payment reminder",
    "paymentReminderSubject",
    "paymentReminderIntro",
    {
      amount,
      date: dueOn ? longDate(dueOn, q.locale) : "",
    },
    balanceTable(q, figures, labels),
    { open: links.open, payHtml },
  );
}

/** The team could not take the booking: everything paid is refunded. */
export const emailDeclined = (q: QuoteRequest, refundedCents: number) =>
  customerNote(q, "declined", "declinedSubject", refundedCents > 0 ? "declinedIntroRefund" : "declinedIntro", { amount: formatCurrency(refundedCents / 100) });

async function teamNote(q: QuoteRequest, kind: string, subject: string, heading: string, rows: [string, string | number | null][]) {
  const site = process.env.SITE_URL ?? "";
  await send("quote", q.reference, kind, {
    from: mailFrom(),
    to: mailList(process.env.NOTIFY_EMAIL_TO, "(NOTIFY_EMAIL_TO not set)"),
    subject,
    html: teamAlert(heading, [["Reference", q.reference], ["Customer", q.name], ...rows], site && `${site}/admin/requests/${q.id}`),
  });
}

/** The balance charge failed: the team follows it up. */
export const notifyTeamBalanceFailed = (q: QuoteRequest, cents: number, reason: string | null) =>
  teamNote(q, "team alert (balance failed)", `[Balance failed] ${q.reference} — ${formatCurrency(cents / 100)} — ${q.name}`, `Balance charge failed: <strong>${esc(q.reference)}</strong>`, [
    ["Amount", formatCurrency(cents / 100)],
    ["Reason", reason],
    ["Date & time (NL)", q.pickupAt && q.pickupAt.slice(0, 16).replace("T", " ")],
  ]);

/** A booking made 6 months or more ahead could not be approved by itself (its car is booked then): the team decides. */
export const notifyTeamAutoApproveStopped = (q: QuoteRequest, clashWith: string) =>
  teamNote(q, "team alert (auto approval stopped)", `[Review] ${q.reference} — car already booked (${clashWith})`, `Automatic approval stopped: <strong>${esc(q.reference)}</strong>`, [
    ["Car already booked on", clashWith],
    ["Date & time (NL)", q.pickupAt && q.pickupAt.slice(0, 16).replace("T", " ")],
  ]);

/** The saved card expires before the balance date. */
export const notifyTeamCardExpires = (q: QuoteRequest, expiresOn: string, dueOn: string) =>
  teamNote(q, "team alert (card expires)", `[Card] ${q.reference} — card expires before the balance date`, `Card expires before the balance: <strong>${esc(q.reference)}</strong>`, [
    ["Card expires", expiresOn],
    ["Balance date", dueOn],
  ]);

/** A Mollie payment arrived for a checkout that is no longer the current consolidated invoice payment. */
export async function notifyTeamSupersededConsolidatedPayment(input: {
  accountId: string;
  period: string;
  paymentId: string;
  currentPaymentId: string | null;
  status: string;
}) {
  const site = process.env.SITE_URL ?? "";
  const rows: [string, string | number | null][] = [
    ["Company", input.accountId],
    ["Period", input.period],
    ["Payment", input.paymentId],
    ["Current payment", input.currentPaymentId],
    ["Status", input.status],
  ];
  await send("corporate", input.period, "team alert (superseded consolidated payment)", {
    from: mailFrom(),
    to: mailList(process.env.NOTIFY_EMAIL_TO, "(NOTIFY_EMAIL_TO not set)"),
    subject: `[Superseded payment] ${input.period} — ${input.paymentId}`,
    html: teamAlert(`Superseded consolidated payment: <strong>${esc(input.paymentId)}</strong>`, rows, site && `${site}/admin/corporate/${input.accountId}`),
  });
}

/** Tells the team the customer's bank took an online payment back (a chargeback): the booking is no longer paid. */
export async function notifyTeamChargeback(q: QuoteRequest, cents: number) {
  const site = process.env.SITE_URL ?? "";
  const rows: [string, string | number | null][] = [
    ["Reference", q.reference],
    ["Customer", q.name],
    ["Charged back", formatCurrency(cents / 100)],
    ["Date & time (NL)", q.pickupAt && q.pickupAt.slice(0, 16).replace("T", " ")],
  ];
  await send("quote", q.reference, "team alert (chargeback)", {
    from: mailFrom(),
    to: mailList(process.env.NOTIFY_EMAIL_TO, "(NOTIFY_EMAIL_TO not set)"),
    subject: `[Chargeback] ${q.reference} — ${formatCurrency(cents / 100)} — ${q.name}`,
    html: teamAlert(`Charged back: <strong>${esc(q.reference)}</strong>`, rows, site && `${site}/admin/requests/${q.id}`),
  });
}

/** Tells the customer a consolidated or card payment was charged back. */
export async function emailChargebackNotice(q: QuoteRequest, cents: number) {
  return customerNote(q, "chargeback", "chargebackSubject", "chargebackIntro", { amount: formatCurrency(cents / 100) });
}

/** Thanks the customer for their online payment, with the amount and a link to their booking. Mollie sends no receipt of its own. */
export async function emailPaymentReceived(q: QuoteRequest, cents: number, paymentId?: string) {
  const email = q.email?.trim();
  const name = q.name?.trim();
  const reference = q.reference?.trim();
  const amount = Number.isFinite(cents) && cents > 0 ? formatCurrency(cents / 100) : "";
  const pickup = q.pickupAt ? q.pickupAt.slice(0, 16).replace("T", " ") : "";
  const vehicle =
    q.vehicle && (vehicleByKey(q.vehicle)?.name ?? (q.vehicle === "advise" ? "Advise me" : q.vehicle));
  const link = customerLink(q);
  // Never fire an empty payment email: need recipient, name, reference, amount, route context, and a booking/receipt link.
  const missing = incompleteCustomerPayload("payment received", {
    email,
    customerName: name,
    bookingId: reference,
    pickupLocation: q.collection,
    dropoffLocation: q.destination,
    durationHours: q.durationHours,
    totalPrice: amount,
    paymentLink: link,
    requireRoute: q.service !== "bespoke",
    requirePrice: true,
    requireLink: true,
  });
  if (missing) return abortIncompleteEmail("payment received", missing, { email, name, reference, amount, link, collection: q.collection, destination: q.destination });

  const { email: t } = await getDictionary(spokenLocale(q.locale));
  const [invoice] = await db
    .select({
      url: schema.moneybirdInvoices.url,
      paymentUrl: schema.moneybirdInvoices.paymentUrl,
      moneybirdId: schema.moneybirdInvoices.moneybirdId,
    })
    .from(schema.moneybirdInvoices)
    .where(and(eq(schema.moneybirdInvoices.requestId, q.id), eq(schema.moneybirdInvoices.kind, "invoice"), isNull(schema.moneybirdInvoices.creditedAt)))
    // The main invoice before the booking fee's own (a company on a payment window has both)
    .orderBy(sql`(${schema.moneybirdInvoices.part} = 'booking_fee')`, desc(schema.moneybirdInvoices.createdAt))
    .limit(1)
    .catch(() => [] as { url: string | null; paymentUrl: string | null; moneybirdId: string | null }[]);
  const receipt = getInvoiceUrl(invoice) || link;
  const receiptCode = paymentId ? receiptVerificationCode(q.id, paymentId) : null;
  const mollieReceiptUrl = paymentId
    ? new URL(`/api/mollie/receipt?id=${encodeURIComponent(paymentId)}`, link!).toString()
    : null;
  const values = {
    reference: reference!,
    name: name!,
    amount,
    date: pickup,
    vehicle: vehicle || "",
    link: receipt!,
  };
  const saved = await templateOverride("payment_notice");
  const subject = fillTemplate(saved?.subject ?? t.paymentReceivedSubject, values);
  const intro = fillTemplate(saved?.body ?? t.paymentReceivedIntro, values);
  if (!subject.trim() || !intro.trim()) return abortIncompleteEmail("payment received", "template", { subject, intro, reference });
  const figures = await bookingBalance(q);
  const labels = await balanceLabels(q);
  const details = [
    pickup ? `<tr><td style="padding:2px 16px 2px 0;color:#71717a">Pick-up</td><td>${esc(pickup)}</td></tr>` : "",
    vehicle ? `<tr><td style="padding:2px 16px 2px 0;color:#71717a">Vehicle</td><td>${esc(vehicle)}</td></tr>` : "",
    `<tr><td style="padding:2px 16px 2px 0;color:#71717a">Reference</td><td>${esc(reference)}</td></tr>`,
    `<tr><td style="padding:2px 16px 2px 0;color:#71717a">Amount</td><td>${esc(amount)}</td></tr>`,
    receiptCode ? `<tr><td style="padding:2px 16px 2px 0;color:#71717a">Receipt verification code</td><td><strong style="letter-spacing:2px">${esc(receiptCode)}</strong></td></tr>` : "",
  ].join("");
  const remainingBlock = figures.remainingCents > 0 ? balanceTable(q, figures, labels) : "";
  const html = `
    <div style="font-family:Georgia,serif;font-size:15px;line-height:1.6;color:#0a0a0b;max-width:560px">
      <p style="font-family:Arial,sans-serif;font-size:11px;letter-spacing:3px;color:#71717a">${esc(t.tagline)}</p>
      <p>${esc(interpolate(t.greeting, { name: name.split(" ")[0] }))}</p>
      <p>${esc(intro)}</p>
      <table role="presentation" cellpadding="0" cellspacing="0" style="border-collapse:collapse;margin:0 0 16px;font-family:Arial,sans-serif;font-size:14px">${details}</table>
      ${remainingBlock}
      <p><a href="${esc(figures.remainingCents > 0 ? link! : receipt)}">${esc(t.bookingOpenLink)}</a></p>
      ${mollieReceiptUrl ? `<p><a href="${esc(mollieReceiptUrl)}">${esc(t.receiptOpenLink ?? "View payment receipt")}</a></p>` : ""}
      <p>${esc(t.signoff)}<br>Ecram Execs<br>${esc(companyLegalLine(spokenLocale(q.locale)))}</p>
    </div>`;
  return send("quote", reference!, "payment received", { from: mailFrom(), to: [email!], subject, html });
}

/**
 * Close protection was added to the booking after it was made (lib/admin/charges.ts): the amount, and how it is collected,
 * with a link to the booking's page (where a card payment's customer agrees to it being added to the card charge).
 */
type EmailAttachment = { filename: string; content: Buffer; contentType?: string };
type ReceiptChargeLine = { description: string; amountCents: number; vatBasisPoints: number; billing?: string };

/** Builds an HTML receipt breakdown table strictly from the booking's current single-pass priceEstimate + active charges. */
function receiptBreakdownTableHtml(
  q: QuoteRequest,
  d: Awaited<ReturnType<typeof getDictionary>>,
  charges: readonly ReceiptChargeLine[] = [],
): string {
  const cell = "padding:4px 0;font-family:Arial,sans-serif;font-size:13px";
  const rows: string[] = [];
  const price = q.priceEstimate;
  if (price) {
    const names = (price.extras ?? []).map((line) =>
      isCloseProtectionExtraLine(line) && price.closeProtectionLabel
        ? price.closeProtectionLabel
        : extraName(d.addOns, line),
    );
    const items = receiptLineItems(
      price,
      {
        receiptRides: d.booking.receiptRides,
        receiptKm: d.booking.receiptKm,
        priceServiceFee: d.booking.priceServiceFee,
        priceVat: d.booking.priceVat,
        priceVatHigh: d.booking.priceVatHigh,
        priceFeeVat: d.booking.priceFeeVat,
      },
      names,
    );
    if (items) {
      for (const item of items) {
        const border = item.divider ? ";border-top:1px solid #e4e4e7;padding-top:6px" : "";
        const displayLabel = formatReceiptLineLabel(item);
        rows.push(
          `<tr><td style="${cell};padding-right:24px;color:#52525b${border}">${esc(displayLabel)}</td><td style="${cell};text-align:right;white-space:nowrap${border}">${esc(formatCurrencyEn(item.cents / 100))}</td></tr>`,
        );
      }
    }
  }

  for (const charge of charges) {
    if (!(charge.amountCents > 0)) continue;
    const { netCents, vatCents } = vatSplit(charge.amountCents, charge.vatBasisPoints);
    const pct = Math.round(charge.vatBasisPoints / 100);
    rows.push(
      `<tr><td style="${cell};padding-right:24px;color:#52525b;border-top:1px solid #e4e4e7;padding-top:6px">${esc(charge.description)} (excl. VAT)</td><td style="${cell};text-align:right;white-space:nowrap;border-top:1px solid #e4e4e7;padding-top:6px">${esc(formatCurrencyEn(netCents / 100))}</td></tr>`,
      `<tr><td style="${cell};padding-right:24px;color:#52525b">${esc(charge.description)} (${pct}% VAT)</td><td style="${cell};text-align:right;white-space:nowrap">${esc(formatCurrencyEn(vatCents / 100))}</td></tr>`,
    );
  }

  const baseEuros = bookingTotalEuros(q);
  const separateCents = charges.filter((c) => c.billing === "separate" && c.amountCents > 0).reduce((s, c) => s + c.amountCents, 0);
  const totalAmount =
    baseEuros != null
      ? Number(baseEuros) + separateCents / 100
      : charges.reduce((s, c) => s + Math.max(0, c.amountCents), 0) / 100;

  if (rows.length === 0 && !(totalAmount > 0)) return "";
  if (totalAmount > 0) {
    rows.push(
      `<tr><td style="${cell};padding-right:24px;border-top:2px solid #18181b;padding-top:8px;font-weight:bold">${esc(d.admin.requestDetail.rateCardTotal)}</td><td style="${cell};text-align:right;white-space:nowrap;border-top:2px solid #18181b;padding-top:8px;font-weight:bold">${esc(formatCurrencyEn(totalAmount))}</td></tr>`,
    );
  }
  return `<table role="presentation" cellpadding="0" cellspacing="0" style="border-collapse:collapse;width:100%;max-width:520px;margin:12px 0 18px">${rows.join("")}</table>`;
}

export async function emailCloseProtection(
  q: QuoteRequest,
  charge: {
    description?: string;
    amountCents: number;
    vatBasisPoints: number;
    billing: "balance" | "separate";
    invoiceUrl?: string | null;
    clientNote?: string | null;
    priceDifference?: boolean;
  },
  balanceOn: string | null,
  attachments?: EmailAttachment[],
) {
  if (!q.email) return false;
  // English VAT labels and euro figures for the confirmation breakdown (QA: English-only money copy)
  const dict = await getDictionary("en");
  const { email: t } = dict;
  // The amount the team typed excl. VAT, with the VAT under it and the total (the client, 29 Nov 2026)
  const { netCents, vatCents } = vatSplit(charge.amountCents, charge.vatBasisPoints);
  const cell = "padding:2px 0;font-family:Arial,sans-serif;font-size:14px";
  const amounts = `
      <table role="presentation" cellpadding="0" cellspacing="0" style="border-collapse:collapse;margin:0 0 16px">
        <tr><td style="${cell};padding-right:24px">${esc(charge.description?.trim() || t.cpNet)}</td><td style="${cell};text-align:right">${esc(formatCurrencyEn(netCents / 100))}</td></tr>
        <tr><td style="${cell};padding-right:24px">${esc(interpolate(t.cpVat, { rate: String(charge.vatBasisPoints / 100) }))}</td><td style="${cell};text-align:right">${esc(formatCurrencyEn(vatCents / 100))}</td></tr>
        <tr><td style="${cell};padding-right:24px;border-top:1px solid #d4d4d8;font-weight:bold">${esc(t.cpTotal)}</td><td style="${cell};text-align:right;border-top:1px solid #d4d4d8;font-weight:bold">${esc(formatCurrencyEn(charge.amountCents / 100))}</td></tr>
      </table>`;
  const receiptTable = receiptBreakdownTableHtml(q, dict, [
    {
      description: charge.description?.trim() || "Close protection",
      amountCents: charge.amountCents,
      vatBasisPoints: charge.vatBasisPoints,
      billing: charge.billing,
    },
  ]);
  const date = balanceOn
    ? new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(`${balanceOn}T12:00:00Z`))
    : null;
  const how = charge.billing === "separate" ? t.cpSeparate : date ? interpolate(t.cpBalanceOn, { date }) : t.cpBalance;
  const link = customerLink(q);
  const invoiceLink = charge.invoiceUrl?.trim() || null;
  const html = `
    <div style="font-family:Georgia,serif;font-size:15px;line-height:1.6;color:#0a0a0b;max-width:560px">
      <p style="font-family:Arial,sans-serif;font-size:11px;letter-spacing:3px;color:#71717a">${esc(t.tagline)}</p>
      <p>${esc(interpolate(t.greeting, { name: q.name.split(" ")[0] }))}</p>
      <p>${esc(interpolate(t.cpIntro, { reference: q.reference }))}</p>
      ${charge.priceDifference ? `<p>This invoice covers the adjusted Close Protection price difference.</p>` : ""}
      ${charge.clientNote ? `<p>${esc(charge.clientNote)}</p>` : ""}
      ${amounts}
      ${receiptTable ? `<p style="font-family:Arial,sans-serif;font-size:12px;font-weight:bold;letter-spacing:1px;text-transform:uppercase;color:#52525b;margin:16px 0 4px">Updated booking summary</p>${receiptTable}` : ""}
      <p>${esc(how)}</p>
      ${invoiceLink ? `<p><a href="${esc(invoiceLink)}">${esc(t.statusInvoiceLink)}</a></p>` : ""}
      ${link ? `<p><a href="${esc(link)}">${esc(t.bookingOpenLink)}</a></p>` : ""}
      <p>${esc(t.signoff)}<br>Ecram Execs<br>${esc(companyLegalLine(spokenLocale(q.locale)))}</p>
    </div>`;
  return send("quote", q.reference, "close protection", {
    from: mailFrom(),
    to: [q.email],
    subject: interpolate(t.cpSubject, { reference: q.reference }),
    html,
    ...(attachments && attachments.length > 0 ? { attachments } : {}),
  });
}

/**
 * Emails the customer an updated booking receipt (with the overwritten Close Protection amount, recalculated
 * 9%/21% VAT, total, booking link, and invoice link when available) via the existing Resend/SMTP pipeline.
 */
export async function emailUpdatedReceipt(
  q: QuoteRequest,
  opts?: {
    invoiceUrl?: string | null;
    charges?: readonly ReceiptChargeLine[];
    attachments?: EmailAttachment[];
    clientNote?: string | null;
  },
): Promise<boolean> {
  if (!q.email) return false;
  const dict = await getDictionary(spokenLocale(q.locale));
  const { email: t, services, quoteForm } = dict;
  const { phone, email } = siteConfig.contact;
  const row: Row = (label, value) => `<tr><td style="color:#71717a;vertical-align:top;padding-right:16px">${esc(label)}</td><td>${esc(value)}</td></tr>`;
  const details = summaryRows(q, t, services, quoteForm, row, dict.addOns, dict.booking);
  const receiptTable = receiptBreakdownTableHtml(q, dict, opts?.charges ?? []);
  const link = customerLink(q);
  const invoiceLink = opts?.invoiceUrl?.trim() || null;
  const subject = `Updated booking receipt · ${q.reference}`;
  const html = `
    <div style="font-family:Georgia,serif;font-size:15px;line-height:1.6;color:#0a0a0b;max-width:560px">
      <p style="font-family:Arial,sans-serif;font-size:11px;letter-spacing:3px;color:#71717a">${esc(t.tagline)}</p>
      <p>${esc(interpolate(t.greeting, { name: q.name.split(" ")[0] }))}</p>
      <p>Your booking <strong>${esc(q.reference)}</strong> has been updated. Please find the updated receipt and price breakdown below.</p>
      ${opts?.clientNote ? `<p>${esc(opts.clientNote)}</p>` : ""}
      <table cellpadding="4" style="font-family:Arial,sans-serif;font-size:13px;border-collapse:collapse;margin:12px 0">
        ${details.join("")}
      </table>
      ${receiptTable}
      ${invoiceLink ? `<p><a href="${esc(invoiceLink)}">${esc(t.statusInvoiceLink)}</a></p>` : ""}
      ${link ? `<p><a href="${esc(link)}">${esc(t.bookingOpenLink)}</a></p>` : ""}
      <p>${esc(phone ? interpolate(t.quoteReplyPhone, { phone }) : t.quoteReply)}</p>
      <p>${esc(t.signoff)}<br>Ecram Execs<br>${esc(companyLegalLine(spokenLocale(q.locale)))}</p>
    </div>`;
  return send("quote", q.reference, "updated receipt", {
    from: mailFrom(),
    to: [q.email],
    ...(email || process.env.NOTIFY_EMAIL_TO ? { reply_to: email || process.env.NOTIFY_EMAIL_TO!.split(",")[0].trim() } : {}),
    subject,
    html,
    ...(opts?.attachments && opts.attachments.length > 0 ? { attachments: opts.attachments } : {}),
  });
}

export type PartnerEmailKind = "contacted" | "quoted" | "confirmed" | "completed" | "cancelled" | "reply" | "invoice";

const euro = (amount: string | null, locale: QuoteRequest["locale"]) => {
  void locale;
  if (amount === null || amount === "") return "";
  const value = Number(amount);
  return Number.isFinite(value) ? formatCurrency(value) : "";
};

/**
 * Emails the partner about one of their bookings, in their language, with a link straight to it. Best-effort: the
 * change has already happened, so a failed send is logged, not shown.
 */
export async function emailPartnerBooking({
  request: q,
  to,
  kind,
  message,
  subject: ownSubject,
}: {
  request: QuoteRequest;
  to: { email: string; name: string; locale: QuoteRequest["locale"] };
  kind: PartnerEmailKind;
  /** The team's reply, for `reply` */
  message?: string | null;
  /** For `reply`: the subject of the team's own template (28 Nov 2026), instead of the standard one */
  subject?: string | null;
}) {
  const { SITE_URL } = process.env;
  const amount = euro(bookingTotalEuros(q), to.locale);
  const link = `${SITE_URL ?? ""}${localizedPath("/corporate-partner/account/booking", to.locale)}?ref=${encodeURIComponent(q.reference)}`;
  const needsPrice = kind === "quoted" || kind === "confirmed" || kind === "invoice";
  const missing = incompleteCustomerPayload(`partner email (${kind})`, {
    email: to.email,
    customerName: to.name,
    bookingId: q.reference,
    pickupLocation: q.collection,
    dropoffLocation: q.destination,
    durationHours: q.durationHours,
    totalPrice: amount,
    paymentLink: link,
    status: kind,
    requireRoute: q.service !== "bespoke",
    requirePrice: needsPrice,
    requireLink: true,
    requireStatus: true,
  });
  if (missing) {
    return abortIncompleteEmail(`partner email (${kind})`, missing, {
      email: to.email,
      name: to.name,
      reference: q.reference,
      amount,
      link,
      collection: q.collection,
      destination: q.destination,
    });
  }

  const { email: t } = await getDictionary(spokenLocale(to.locale));
  const copy: Record<PartnerEmailKind, [string, string]> = {
    contacted: [t.bookingSubjectContacted, message ? t.bookingIntroContacted : t.bookingIntroContactedPlain],
    quoted: [t.bookingSubjectQuoted, t.bookingIntroQuoted],
    confirmed: [t.bookingSubjectConfirmed, wantsPayNowCopy(q) ? t.bookingIntroConfirmedPay : t.bookingIntroConfirmed],
    completed: [t.bookingSubjectCompleted, t.bookingIntroCompleted],
    cancelled: [t.bookingSubjectCancelled, t.bookingIntroCancelled],
    reply: [t.bookingSubjectReply, t.bookingIntroReply],
    invoice: [t.bookingSubjectInvoice, t.bookingIntroInvoice],
  };
  const values = { reference: q.reference, amount };
  const [subject, intro] = copy[kind];
  const filledSubject = kind === "reply" ? oneLineSubject(ownSubject) : null;
  const subjectLine = filledSubject ?? interpolate(subject, values);
  const introLine = interpolate(intro, values);
  if (!subjectLine.trim() || !introLine.trim()) {
    return abortIncompleteEmail(`partner email (${kind})`, "template", { subject: subjectLine, intro: introLine, reference: q.reference });
  }
  const html = `
    <div style="font-family:Georgia,serif;font-size:15px;line-height:1.6;color:#0a0a0b;max-width:560px">
      <p style="font-family:Arial,sans-serif;font-size:11px;letter-spacing:3px;color:#71717a">${esc(t.tagline)}</p>
      <p>${esc(interpolate(t.greeting, { name: to.name.split(" ")[0] }))}</p>
      <p>${esc(introLine)}</p>
      ${statusFollowUp(q, t, kind)}
      ${(kind === "reply" || kind === "contacted") && message ? `<blockquote style="margin:16px 0;padding:0 0 0 14px;border-left:3px solid #d4d4d8;color:#27272a">${esc(message).replace(/\n/g, "<br>")}</blockquote>` : ""}
      <p><a href="${esc(link)}">${esc(t.bookingOpenLink)}</a></p>
      <p>${esc(t.signoff)}<br>Ecram Execs<br>${esc(companyLegalLine(spokenLocale(q.locale)))}</p>
    </div>`;
  return send("portal", q.reference, `partner email (${kind})`, { from: mailFrom(), to: [to.email], subject: subjectLine, html });
}

export type EnquiryEmailKind = Exclude<PartnerEmailKind, "invoice">;

/**
 * Emails the person who asked for a ride on the website, and has no account, when the team changes the status of their
 * request: picked up, quoted, confirmed, completed or cancelled. In the language the request was made in, with the new status
 * and the details, and no link to a booking page (they have none): the answer is to reply to the mail or ring. Best-effort:
 * the change has already happened, so a failed send is logged, not shown. (Partners with an account get `emailPartnerBooking`.)
 */
export async function emailEnquiryStatus({
  request: q,
  kind,
  message,
  subject: ownSubject,
}: {
  request: QuoteRequest;
  kind: EnquiryEmailKind;
  message?: string | null;
  /** For `reply`: the subject of the team's own template (28 Nov 2026), instead of the standard one */
  subject?: string | null;
}) {
  const amount = euro(bookingTotalEuros(q), q.locale);
  // Every booking is reviewed by hand (the client, 8 Nov 2026): the visitor answers, and later pays, on their booking's page.
  // A row tied to a partner account (a corporate introduction) has no such page.
  const link = q.corporateContactId ? null : guestUrl(q, q.locale);
  const needsPrice = kind === "quoted" || kind === "confirmed";
  const needsLink = !q.corporateContactId && (kind === "confirmed" || kind === "quoted" || kind === "completed");
  const missing = incompleteCustomerPayload(`enquiry email (${kind})`, {
    email: q.email,
    customerName: q.name,
    bookingId: q.reference,
    pickupLocation: q.collection,
    dropoffLocation: q.destination,
    durationHours: q.durationHours,
    totalPrice: amount,
    paymentLink: link,
    status: kind,
    requireRoute: q.service !== "bespoke",
    requirePrice: needsPrice,
    requireLink: needsLink,
    requireStatus: true,
  });
  if (missing) {
    return abortIncompleteEmail(`enquiry email (${kind})`, missing, {
      email: q.email,
      name: q.name,
      reference: q.reference,
      amount,
      link,
      collection: q.collection,
      destination: q.destination,
    });
  }

  const { phone, email } = siteConfig.contact;
  const d = await getDictionary(spokenLocale(q.locale));
  const { email: t, services, quoteForm } = d;
  const copy: Record<EnquiryEmailKind, [string, string]> = {
    // Set from the status menu there is no message to quote: then the plain intro
    contacted: [t.bookingSubjectContacted, message ? t.enquiryIntroContacted : t.enquiryIntroContactedPlain],
    quoted: [t.bookingSubjectQuoted, t.enquiryIntroQuoted],
    // With online payment on (and no invoice terms), the approval says where to pay (the booking's page, linked below)
    confirmed: [t.bookingSubjectConfirmed, wantsPayNowCopy(q) ? t.enquiryIntroConfirmedPay : t.enquiryIntroConfirmed],
    completed: [t.bookingSubjectCompleted, t.enquiryIntroCompleted],
    cancelled: [t.bookingSubjectCancelled, t.enquiryIntroCancelled],
    reply: [t.bookingSubjectReply, t.enquiryIntroReply],
  };
  const templateKey: TemplateKey | null = kind === "confirmed" ? "booking_confirmed" : kind === "cancelled" ? "booking_cancelled" : kind === "contacted" ? "booking_received" : null;
  const saved = templateKey ? await templateOverride(templateKey) : null;
  const [subject, intro] = saved ? [saved.subject, saved.body] : copy[kind];
  const values = { reference: q.reference, name: q.name, amount };
  const subjectLine = (kind === "reply" ? oneLineSubject(ownSubject) : null) ?? fillTemplate(subject, values);
  const introLine = fillTemplate(intro, values);
  if (!subjectLine.trim() || !introLine.trim()) {
    return abortIncompleteEmail(`enquiry email (${kind})`, "template", { subject: subjectLine, intro: introLine, reference: q.reference });
  }
  const row: Row = (label, value) => `<tr><td style="color:#71717a;vertical-align:top">${esc(label)}</td><td>${esc(value)}</td></tr>`;
  const status = d.portal.statuses[kind === "reply" ? (q.status as keyof typeof d.portal.statuses) : kind] ?? q.status;
  const details = [row(t.fieldStatus, status), ...summaryRows(q, t, services, quoteForm, row, d.addOns, d.booking)];
  const html = `
    <div style="font-family:Georgia,serif;font-size:15px;line-height:1.6;color:#0a0a0b;max-width:560px">
      <p style="font-family:Arial,sans-serif;font-size:11px;letter-spacing:3px;color:#71717a">${esc(t.tagline)}</p>
      <p>${esc(interpolate(t.greeting, { name: q.name.split(" ")[0] }))}</p>
      <p>${esc(introLine)}</p>
      ${statusFollowUp(q, t, kind)}
      ${message ? `<blockquote style="margin:16px 0;padding:0 0 0 14px;border-left:3px solid #d4d4d8;color:#27272a">${esc(message).replace(/\n/g, "<br>")}</blockquote>` : ""}
      ${message ? `<p>${esc(t.enquiryReplyHere)}</p>` : ""}
      ${link ? `<p><a href="${esc(link)}">${esc(t.bookingOpenLink)}</a></p>` : ""}
      <table cellpadding="4" style="font-family:Arial,sans-serif;font-size:13px;border-collapse:collapse;margin:16px 0">
        ${details.join("")}
      </table>
      <p>${esc(phone ? interpolate(t.quoteReplyPhone, { phone }) : t.quoteReply)}</p>
      <p>${esc(t.signoff)}<br>Ecram Execs<br>${esc(companyLegalLine(spokenLocale(q.locale)))}</p>
    </div>`;
  return send("quote", q.reference, `enquiry email (${kind})`, {
    from: mailFrom(),
    to: [q.email!],
    ...(email || process.env.NOTIFY_EMAIL_TO ? { reply_to: email || process.env.NOTIFY_EMAIL_TO!.split(",")[0].trim() } : {}),
    subject: subjectLine,
    html,
  });
}

/**
 * Tells the person a booking is for that the team has recorded it: a booking keyed in from a phone call or an email, so
 * nothing the client submitted has confirmed it yet. In the language stored on the booking, with the details, and a link
 * to it when it sits in a partner's account. Best-effort: the booking exists already, so a failed send is logged, not shown.
 */
export async function emailBookingRecorded(q: QuoteRequest) {
  const { SITE_URL } = process.env;
  const link = q.corporateContactId ? `${SITE_URL ?? ""}${localizedPath("/corporate-partner/account/booking", q.locale)}?ref=${encodeURIComponent(q.reference)}` : null;
  const missing = incompleteCustomerPayload("booking recorded", {
    email: q.email,
    customerName: q.name,
    bookingId: q.reference,
    pickupLocation: q.collection,
    dropoffLocation: q.destination,
    durationHours: q.durationHours,
    paymentLink: link,
    requireRoute: q.service !== "bespoke",
    requireLink: Boolean(q.corporateContactId),
  });
  if (missing) {
    return abortIncompleteEmail("booking recorded", missing, {
      email: q.email,
      name: q.name,
      reference: q.reference,
      link,
      collection: q.collection,
      destination: q.destination,
    });
  }

  const { phone, email } = siteConfig.contact;
  const { email: t, services, quoteForm, addOns, booking: b } = await getDictionary(spokenLocale(q.locale));
  const saved = await templateOverride("booking_received");
  const values = { reference: q.reference, name: q.name, amount: "" };
  const subjectLine = fillTemplate(saved?.subject ?? t.bookingRecordedSubject, values);
  const introLine = fillTemplate(saved?.body ?? t.bookingRecordedIntro, values);
  if (!subjectLine.trim() || !introLine.trim()) {
    return abortIncompleteEmail("booking recorded", "template", { subject: subjectLine, intro: introLine, reference: q.reference });
  }
  const row: Row = (label, value) => `<tr><td style="color:#71717a;vertical-align:top">${esc(label)}</td><td>${esc(value)}</td></tr>`;
  const details = summaryRows(q, t, services, quoteForm, row, addOns, b);
  const html = `
    <div style="font-family:Georgia,serif;font-size:15px;line-height:1.6;color:#0a0a0b;max-width:560px">
      <p style="font-family:Arial,sans-serif;font-size:11px;letter-spacing:3px;color:#71717a">${esc(t.tagline)}</p>
      <p>${esc(interpolate(t.greeting, { name: q.name.split(" ")[0] }))}</p>
      <p>${esc(introLine)}</p>
      <table cellpadding="4" style="font-family:Arial,sans-serif;font-size:13px;border-collapse:collapse;margin:16px 0">
        ${details.join("")}
      </table>
      ${link ? `<p><a href="${esc(link)}">${esc(t.bookingOpenLink)}</a></p>` : ""}
      <p>${esc(phone ? interpolate(t.quoteReplyPhone, { phone }) : t.quoteReply)}</p>
      <p>${esc(t.signoff)}<br>Ecram Execs<br>${esc(companyLegalLine(spokenLocale(q.locale)))}</p>
    </div>`;
  return send("booking", q.reference, "booking recorded", {
    from: mailFrom(),
    to: [q.email!],
    ...(email || process.env.NOTIFY_EMAIL_TO ? { reply_to: email || process.env.NOTIFY_EMAIL_TO!.split(",")[0].trim() } : {}),
    subject: subjectLine,
    html,
  });
}

type EmailCopy = Awaited<ReturnType<typeof getDictionary>>["email"];
type Row = (label: string, value: string) => string;

/** The rows that describe a booking in the emails to the person it is for: what was asked, as the team has it. */
function summaryRows(
  q: QuoteRequest,
  t: EmailCopy,
  services: Awaited<ReturnType<typeof getDictionary>>["services"],
  quoteForm: Awaited<ReturnType<typeof getDictionary>>["quoteForm"],
  row: Row,
  addOns: ExtraNames,
  b: Awaited<ReturnType<typeof getDictionary>>["booking"],
) {
  const named = q.vehicle && (vehicleByKey(q.vehicle)?.name ?? (q.vehicle === "advise" ? quoteForm.vehicleAdvise : q.vehicle));
  const vehicle = convoyTitle(q) ?? named;
  const paxText = formatPassengers(q.passengers, b);
  const luggageText = formatLuggage(q.luggage, q.handLuggage, b);
  return [
    row(t.fieldReference, q.reference),
    row(t.fieldService, serviceLabel(q.service, services)),
    q.collection ? row(t.fieldCollection, q.collection) : "",
    ...stopRows(q, t, row),
    ...destinationRows(q, t, row),
    q.pickupAt ? row(t.fieldDateTime, q.pickupAt.slice(0, 16).replace("T", " ")) : "",
    ...extraRows(q, t, row, addOns),
    paxText ? row(t.fieldPassengers, paxText) : "",
    luggageText ? row(t.fieldLuggage, luggageText) : "",
    vehicle ? row(t.fieldVehicle, vehicle) : "",
  ];
}

/** Intermediate stops in travelling order, each with the minutes the chauffeur waits there. */
function listedStops(q: QuoteRequest) {
  return stopsWithWaits(q.destinations, q.destinationWaits).filter((stop) => stop.place.trim());
}

/** One English row per stop for the team alert, between Collection and Destination. */
function teamStopRows(q: QuoteRequest): [string, string][] {
  return listedStops(q).map((stop, index) => [
    `Stop ${index + 1}`,
    stop.wait > 0 ? `${stop.place} (${stop.wait} min)` : stop.place,
  ]);
}

/** One row per stop, labelled Stop 1, Stop 2, …, between Collection and Destination. A wait sits beside that stop's address. */
function stopRows(q: QuoteRequest, t: EmailCopy, row: Row) {
  return listedStops(q).map((stop, index) =>
    row(
      interpolate(t.stopLabel, { number: index + 1 }),
      stop.wait > 0 ? `${stop.place} (${interpolate(t.stopWait, { minutes: stop.wait })})` : stop.place,
    ),
  );
}

/** Where the journey ends: the destination, or for an hourly booking without one, how long the chauffeur is booked. */
function destinationRows(q: QuoteRequest, t: EmailCopy, row: Row) {
  if (q.destination) return [row(t.fieldDestination, q.destination)];
  return q.durationHours ? [row(t.fieldDuration, interpolate(t.durationValue, { hours: q.durationHours }))] : [];
}

/** The booking flow's optional details, each only when given. */
function extraRows(q: QuoteRequest, t: EmailCopy, row: Row, addOns: ExtraNames) {
  const extras = extrasLine(addOns, q.extras, q.priceEstimate?.closeProtectionTier);
  return [
    q.returnAt ? row(t.fieldReturn, q.returnAt.slice(0, 16).replace("T", " ")) : "",
    q.flightNumber ? row(t.fieldFlight, q.flightNumber) : "",
    q.passengerName ? row(t.fieldPassenger, q.passengerName) : "",
    extras ? row(t.fieldExtras, extras) : "",
  ];
}

function teamAlert(heading: string, rows: [string, string | number | null][], adminUrl: string) {
  return `
    <div style="font-family:Arial,sans-serif;font-size:14px;color:#0a0a0b">
      <p style="font-size:16px">${heading}</p>
      <table cellpadding="6" style="border-collapse:collapse">
        ${rows
          .filter(([, v]) => v !== null && v !== "")
          .map(
            ([k, v]) =>
              `<tr><td style="color:#52525b;vertical-align:top">${k}</td><td>${esc(String(v)).replace(/\n/g, "<br>")}</td></tr>`,
          )
          .join("")}
      </table>
      ${adminUrl ? `<p><a href="${esc(adminUrl)}">Open in admin</a></p>` : ""}
    </div>`;
}

/** Resend when RESEND_API_KEY is set (production, needs a verified domain); otherwise SMTP, e.g. Gmail or custom mail server. */
function provider(): "resend" | "smtp" | null {
  const { RESEND_API_KEY, SMTP_HOST, SMTP_USER, SMTP_PASS, EMAIL_PROVIDER } = process.env;
  if (EMAIL_PROVIDER === "smtp" && SMTP_HOST && SMTP_USER && SMTP_PASS) return "smtp";
  if (RESEND_API_KEY) return "resend";
  if (SMTP_HOST && SMTP_USER && SMTP_PASS) return "smtp";
  return null;
}

let smtp: Transporter | undefined;

type Payload = {
  from: string;
  to: string[];
  cc?: string[];
  reply_to?: string;
  subject: string;
  html: string;
  attachments?: EmailAttachment[];
};

async function sendSmtp(tag: string, reference: string, kind: string, payload: Payload): Promise<boolean> {
  try {
    const port = Number(process.env.SMTP_PORT ?? 465);
    smtp ??= nodemailer.createTransport({
      host: process.env.SMTP_HOST,
      port,
      secure: port === 465,
      auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS },
      connectionTimeout: 10_000,
    });
    const { reply_to, cc, attachments, ...rest } = payload;
    await smtp.sendMail({ ...rest, cc, replyTo: reply_to, ...(attachments?.length ? { attachments } : {}) });
    console.info(`[${tag}] ${reference} ${kind} sent via SMTP`);
    return true;
  } catch (err) {
    console.error(`[${tag}] ${reference} ${kind} via SMTP failed:`, err);
    return false;
  }
}

/** What a retry waits for before the second and third attempt, in ms (plus a little jitter). Short: this runs after the response is sent, and a restart ends it. */
const RETRY_DELAYS = [1_000, 3_000];
const ATTEMPTS = RETRY_DELAYS.length + 1;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * One message to Resend, retried when the failure is the kind that passes: the network or a timeout, "too many requests"
 * (429, Resend allows two a second) and a 5xx. A refusal that repeating cannot change (an unverified domain, a bad
 * address) is not retried. All attempts carry the same idempotency key, so when an attempt timed out after Resend had
 * already accepted the message, the retry gets that answer back instead of sending a second email.
 */
async function sendResend(tag: string, reference: string, kind: string, payload: Payload): Promise<"sent" | "refused" | "unknown"> {
  const idempotencyKey = randomUUID();
  // "unknown": the last attempt timed out, so Resend may well have accepted the message
  let outcome: "refused" | "unknown" = "refused";
  for (let attempt = 1; attempt <= ATTEMPTS; attempt++) {
    let wait = 0;
    outcome = "refused";
    try {
      const resendPayload = {
        ...payload,
        ...(payload.attachments?.length
          ? {
              attachments: payload.attachments.map((att) => ({
                filename: att.filename,
                content: att.content.toString("base64"),
              })),
            }
          : {}),
      };
      const res = await fetch(process.env.RESEND_API_URL ?? "https://api.resend.com/emails", {
        method: "POST",
        headers: { Authorization: `Bearer ${process.env.RESEND_API_KEY}`, "Content-Type": "application/json", "Idempotency-Key": idempotencyKey },
        body: JSON.stringify(resendPayload),
        signal: AbortSignal.timeout(7_000),
      });
      if (res.ok) {
        const sent = (await res.json().catch(() => null)) as { id?: string } | null;
        console.info(`[${tag}] ${reference} ${kind} sent via Resend${sent?.id ? ` (${sent.id})` : ""}${attempt > 1 ? ` on attempt ${attempt}` : ""}`);
        return "sent";
      }
      const errorText = await res.text();
      console.error(`[${tag}] ${reference} ${kind} failed (attempt ${attempt}/${ATTEMPTS}): ${res.status} ${errorText}`);
      if (errorText.includes("domain is not verified")) {
        console.warn(`[email] To send real emails from '${payload.from}', verify the domain at https://resend.com/domains by adding the required DNS records.`);
      }
      // 409: the first attempt is still being processed on their side; give it a moment and ask again
      if (res.status !== 429 && res.status !== 409 && res.status < 500) return "refused";
      wait = Number(res.headers.get("retry-after")) * 1_000 || 0;
    } catch (err) {
      console.error(`[${tag}] ${reference} ${kind} failed (attempt ${attempt}/${ATTEMPTS})`, err);
      if (err instanceof Error && err.name === "TimeoutError") outcome = "unknown";
    }
    if (attempt < ATTEMPTS) await sleep(Math.min(Math.max(wait, RETRY_DELAYS[attempt - 1]), 8_000) + Math.random() * 300);
  }
  return outcome;
}

const LOCAL_FROM = "local-dev@localhost";

/** From address for a real send, or a stand-in so a local log still shows who it would have come from. */
function mailFrom() {
  return process.env.EMAIL_FROM || LOCAL_FROM;
}

function mailList(value: string | undefined, fallback: string) {
  const list = (value ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  return list.length > 0 ? list : [fallback];
}

function htmlToText(html: string) {
  return html
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/p>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** Prints the message and how it was dispatched, so a booking can be checked in the server terminal. */
function logEmail(tag: string, reference: string, kind: string, payload: Payload, status: string) {
  console.info(
    [
      "",
      `========== EMAIL DISPATCH: ${status} ==========`,
      `tag: ${tag}`,
      `kind: ${kind}`,
      `reference: ${reference}`,
      `from: ${payload.from}`,
      `to: ${payload.to.join(", ")}`,
      payload.reply_to ? `reply-to: ${payload.reply_to}` : null,
      `subject: ${payload.subject}`,
      "body:",
      htmlToText(payload.html),
      "==============================================",
      "",
    ]
      .filter((line) => line !== null)
      .join("\n"),
  );
}

/** A subject the team typed, as one clean line (a line break could add headers), or null when there is none. */
function oneLineSubject(value: string | null | undefined): string | null {
  const line = (value ?? "").replace(/[\r\n\t\x00-\x1f]+/g, " ").trim().slice(0, 200);
  return line || null;
}

/** Resolves true only when the provider accepted the message, so a caller that must not leave someone waiting can tell. */
async function send(tag: string, reference: string, kind: string, payload: Payload): Promise<boolean> {
  const hasSmtp = Boolean(process.env.SMTP_HOST && process.env.SMTP_USER && process.env.SMTP_PASS);
  const activeProvider = provider();
  const bodyText = htmlToText(payload.html);
  // Last-line guard: never hand Resend/SMTP an empty subject, recipient list, or blank HTML body.
  if (!payload.to.some(present) || !present(payload.subject) || !bodyText) {
    console.error(`[Resend Email Error] Prevented dispatch of empty email (${kind}):`, {
      reference,
      to: payload.to,
      subject: payload.subject,
      htmlLength: payload.html?.length ?? 0,
      bodyTextLength: bodyText.length,
    });
    return false;
  }

  if (!activeProvider || payload.from === LOCAL_FROM || payload.to.some((to) => to.startsWith("("))) {
    logEmail(tag, reference, kind, payload, "logged locally (no SMTP / Resend)");
    // A missing mailbox on a real server is a failure. On localhost the log is the delivery, so the flow can continue.
    return !activeProvider && process.env.NODE_ENV !== "production";
  }

  if (activeProvider === "smtp") {
    const sent = await sendSmtp(tag, reference, kind, payload);
    logEmail(tag, reference, kind, payload, sent ? "sent via SMTP" : "SMTP dispatch failed");
    return sent;
  }

  if (activeProvider === "resend") {
    const sent = await sendResend(tag, reference, kind, payload);
    if (sent === "sent") {
      logEmail(tag, reference, kind, payload, "sent via Resend");
      return true;
    }
    // After a timeout the message may already be on its way: a second copy through SMTP would be worse than the doubt
    if (sent === "unknown") {
      logEmail(tag, reference, kind, payload, "no answer from Resend; not repeated through SMTP");
      return false;
    }
    if (hasSmtp) {
      console.info(`[${tag}] Falling back to SMTP dispatch...`);
      const viaSmtp = await sendSmtp(tag, reference, kind, payload);
      logEmail(tag, reference, kind, payload, viaSmtp ? "sent via SMTP fallback" : "SMTP fallback failed");
      return viaSmtp;
    }
    logEmail(tag, reference, kind, payload, "Resend refused the message");
    return false;
  }

  logEmail(tag, reference, kind, payload, "not sent");
  return false;
}

function introducerMail(to: string, subject: string, body: string, pdf?: { filename: string; bytes: Uint8Array }) {
  return send("introducer", to, subject, {
    from: mailFrom(),
    to: [to],
    subject,
    html: `<div style="font-family:Georgia,serif;font-size:15px;line-height:1.6;color:#0a0a0b;max-width:560px"><p style="font-family:Arial,sans-serif;font-size:11px;letter-spacing:3px;color:#71717a">ECRAM EXECS</p>${body}</div>`,
    ...(pdf
      ? { attachments: [{ filename: pdf.filename, content: Buffer.from(pdf.bytes), contentType: "application/pdf" }] }
      : {}),
  });
}

/** Account-setup link. The corporate user chooses the password; the team never sees it. */
export async function sendCorporateInvite(input: { to: string; name: string; companyName: string | null; link: string }) {
  const first = esc(input.name.trim().split(/\s+/)[0] || "there");
  const company = input.companyName ? ` for ${esc(input.companyName)}` : "";
  return introducerMail(
    input.to,
    "Set up your Ecram Execs corporate account",
    `<p>Dear ${first},</p><p>Your corporate partner account${company} is ready. Use the link below to choose your own password. The link expires in 48 hours.</p><p><a href="${esc(input.link)}">Set your password</a></p><p>If you did not expect this message, contact enquiries@ecramexecs.com.</p>`,
  );
}

/** Account-setup link. The introducer chooses the password; the team never sees it. The link expires in 48 hours. */
export async function sendIntroducerInvite(input: { to: string; name: string; link: string }) {
  const first = esc(input.name.trim().split(/\s+/)[0] || "there");
  return introducerMail(
    input.to,
    "Set up your Ecram Execs introducer account",
    `<p>Dear ${first},</p><p>Your introducer account is ready. Use the button below to choose your own password. The link expires in 48 hours.</p><p><a href="${esc(input.link)}" style="display:inline-block;background:#0a0a0b;color:#ffffff;padding:12px 18px;border-radius:8px;text-decoration:none;font-family:Arial,sans-serif;font-size:14px;font-weight:600">Set your password</a></p><p>Or copy this link into your browser:<br><a href="${esc(input.link)}">${esc(input.link)}</a></p><p>If you did not expect this message, contact enquiries@ecramexecs.com.</p>`,
  );
}

export async function sendIntroducerInvoiceReview(input: {
  to: string;
  name: string;
  invoiceNumber: string;
  deadline: string;
  portalUrl: string;
  pdf: Uint8Array;
}) {
  const first = esc(input.name.trim().split(/\s+/)[0] || "there");
  return introducerMail(
    input.to,
    `Self-billing invoice ${input.invoiceNumber} is ready for review`,
    `<p>Dear ${first},</p><p>Your self-billing invoice <strong>${esc(input.invoiceNumber)}</strong> is ready. Please review it within 48 hours, by ${esc(input.deadline)}. You can approve it now or report a discrepancy in the Introducer Portal.</p><p><a href="${esc(input.portalUrl)}">Open the Introducer Portal</a></p>`,
    { filename: `${input.invoiceNumber}-draft.pdf`, bytes: input.pdf },
  );
}

export async function sendIntroducerInvoiceApproved(input: { to: string; name: string; invoiceNumber: string; dueDate: string; pdf: Uint8Array }) {
  const first = esc(input.name.trim().split(/\s+/)[0] || "there");
  return introducerMail(
    input.to,
    `Self-billing invoice ${input.invoiceNumber} approved`,
    `<p>Dear ${first},</p><p>Invoice <strong>${esc(input.invoiceNumber)}</strong> has been accepted and sent for payment. The SEPA transfer is due by ${esc(input.dueDate)}.</p>`,
    { filename: `${input.invoiceNumber}.pdf`, bytes: input.pdf },
  );
}

/** One PDF, To the Moneybird incoming mailbox. The address stays on the server. */
export async function sendMoneybirdIncomingInvoice(input: { invoiceNumber: string; pdf: Uint8Array }) {
  const to = process.env.MONEYBIRD_INCOMING_EMAIL?.trim() || "";
  if (!to) return false;
  return introducerMail(
    to,
    input.invoiceNumber,
    `<p>Self-billing invoice ${esc(input.invoiceNumber)}.</p>`,
    { filename: `${input.invoiceNumber}.pdf`, bytes: input.pdf },
  );
}

export async function notifyTeamMoneybirdInvoiceFailed(invoiceNumber: string, reason: string) {
  const site = process.env.SITE_URL ?? "";
  return send("admin", invoiceNumber, "team alert (moneybird invoice)", {
    from: mailFrom(),
    to: mailList(process.env.NOTIFY_EMAIL_TO, "(NOTIFY_EMAIL_TO not set)"),
    subject: `[Moneybird] ${invoiceNumber} was not emailed`,
    html: teamAlert(`Moneybird invoice not sent: <strong>${esc(invoiceNumber)}</strong>`, [["Reason", reason]], site && `${site}/admin/introducers/invoices`),
  });
}

export async function notifyIntroducerDiscrepancy(input: { invoiceNumber: string; introducerName: string; note: string; adminUrl: string }) {
  const to = process.env.TEAM_EMAIL?.trim() || "enquiries@ecramexecs.com";
  return send("admin", input.invoiceNumber, "introducer discrepancy", {
    from: mailFrom(),
    to: [to],
    subject: `Discrepancy reported on ${input.invoiceNumber}`,
    html: teamAlert(`Introducer discrepancy on <strong>${esc(input.invoiceNumber)}</strong>`, [
      ["Introducer", input.introducerName],
      ["Note", input.note],
    ], input.adminUrl),
  });
}

/** Tells an introducer the month's commission and copies the bookkeeper. */
export async function sendIntroducerCommission(input: { to: string; subject: string; body: string; cc: string[]; fromName: string }) {
  return send("admin", input.to, "introducer commission", {
    from: mailFrom(),
    to: [input.to],
    cc: input.cc,
    subject: input.subject,
    html: `<p>${esc(input.body).replaceAll("\n", "<br>")}</p><p>${esc(input.fromName)}<br>Ecram Execs</p>`,
  });
}

/** Sends a 6-digit verification code so the customer can unlock their Mollie payment receipt or invoice. */
export async function emailAccessVerificationCode(input: {
  to: string;
  name: string;
  reference: string;
  code: string;
  kind: "receipt" | "invoice";
}) {
  const email = input.to.trim();
  if (!email) return false;
  const firstName = input.name.trim().split(" ")[0] || "Guest";
  const label = input.kind === "receipt" ? "payment receipt" : "invoice";
  const subject = `Verification code for ${input.reference} ${label}`;
  const html = `
    <div style="font-family:Georgia,serif;font-size:15px;line-height:1.6;color:#0a0a0b;max-width:560px">
      <p style="font-family:Arial,sans-serif;font-size:11px;letter-spacing:3px;color:#71717a">ECRAM EXECS</p>
      <p>Dear ${esc(firstName)},</p>
      <p>Use the 6-digit verification code below to view your ${esc(label)} for booking <strong>${esc(input.reference)}</strong>:</p>
      <p style="font-family:monospace;font-size:24px;font-weight:bold;letter-spacing:4px;margin:16px 0">${esc(input.code)}</p>
      <p style="color:#71717a;font-size:13px">If you did not request this code, you can ignore this email.</p>
      <p>Kind regards,<br>Ecram Execs</p>
    </div>`;
  return send("quote", input.reference, `${label} access code`, {
    from: mailFrom(),
    to: [email],
    subject,
    html,
  });
}
