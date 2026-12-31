// Guards the dictionaries. Run in CI alongside lint and typecheck:
//   node scripts/check-translations.mts
//
// Key parity is already enforced by the compiler (every locale is loaded through the
// `Dictionary` type), so this catches what types cannot:
//   1. empty values
//   2. values identical across locales, which usually means a string was never translated
//      — except where being identical is correct, which ALLOW_IDENTICAL records explicitly.
import en from "../lib/i18n/dictionaries/en.json" with { type: "json" };
import nl from "../lib/i18n/dictionaries/nl.json" with { type: "json" };

/**
 * Paths whose English and Dutch values are deliberately the same: brand names, place names,
 * model names, and words Dutch has borrowed unchanged. Anything not listed here that matches
 * is reported, so a genuinely untranslated string cannot slip through unnoticed.
 */
const ALLOW_IDENTICAL = new Set([
  "admin.vehicles.labelModelPick", // "Model" is Dutch too
  // Driver profile: IBAN, APK and "Model" are the same in Dutch
  "admin.driverProfile.iban",
  "admin.requests.extraShort.champagne", // the same word in Dutch
  "admin.driverProfile.model",
  "admin.driverProfile.labels.apk",
  "admin.driverProfile.labels.iban",
  // Moneybird invoices: "Open" and "Postcode" are Dutch too, and the error carries Moneybird's own (English) message
  "admin.financials.moneybirdStates.open",
  "admin.moneybird.error",
  "admin.moneybird.billingPostcode",
  "admin.moneybird.states.open",
  "portal.invoiceStates.open",
  "portal.invoiceStatusOpen",
  "portal.notAvailable",
  "portal.invoiceColStatus",
  "portal.openInvoicesValue",
  "portal.billing.postcode",
  // Mollie: "Open" is Dutch too, and "test" is Mollie's own word for its test mode
  "admin.payments.states.open",
  "admin.payments.testMode",
  // Google's own attribution wording, required as they word it
  "booking.poweredByGoogle",
  // The booking's own page: "Route" is the Dutch word too, and the team signs as the brand
  "guestBooking.labelRoute",
  "corporatePartner.invoiceColRoute",
  "corporatePartner.invoiceColRideStatus", // "Status" is Dutch too
  "guestBooking.team",
  // The terms are in English only (lib/legal/terms.ts), so their article headings stay English on the Dutch page too
  "terms.article",
  // Units and placeholders only: "121,5 km · 1 u 25 min" in Dutch comes from the values put into them
  "booking.reviewDistanceValue",
  "booking.reviewMinutes",
  // "BTW / VAT" names the tax in both languages on purpose, so the label reads the same in each
  "booking.priceVat",
  "booking.priceEstimateValue",
  "booking.extrasPrice",
  "booking.extrasCount",
  "addOns.champagne",
  "email.priceValue",
  "admin.requestDetail.rateCardVat",
  // "Concierge" is the same word in Dutch
  "nav.concierge",
  "conciergeSection.launcherShort",
  "booking.summaryRoute",
  "booking.phonePlaceholder",
  "cookieConsent.marketingTitle",
  "cookieConsent.colName",
  "admin.nav.brand",
  "admin.requestDetail.fieldStatus",
  "email.fieldStatus",
  "admin.nav.dashboard",
  "admin.dashboard.title",
  "admin.dashboard.svcDatabase",
  "admin.dashboard.svcCdt",
  "admin.dashboard.svcWhatsappBusiness",
  "admin.enquiries.answeredIn",
  "admin.chats.concierge",
  "admin.chats.draftEmpty", // "NA" is the empty-value marker in both admin languages
  "admin.applicationDetail.fieldStatus",
  "admin.drivers.partner",
  "admin.drivers.partners",
  "admin.requests.colStatus",
  "admin.drivers.statTeam",
  "admin.drivers.phonePlaceholder",
  "admin.applicationDetail.contact",
  "admin.events.statusChanged",
  "admin.events.none",
  "admin.newBooking.status",
  "quoteForm.waitMinutes",
  "quoteForm.addStopShort",
  "corporatePartner.charCount",
  "admin.messages.fromPartner",
  "admin.messages.fromTeam",
  "portal.stopLabel",
  "portal.labelStatus",
  "portal.events.statusChanged",
  "portal.events.none",
  "criteria.colours.BEIGE",
  "criteria.fuels.Diesel",
  "documents.vog.label",
  "documents.chauffeurCard.hint",
  "driveWithUs.phExperience",
  "driveWithUs.phKvk",
  "driveWithUs.phPhone",
  "driveWithUs.phPlate",
  "bespokeSection.contactOptions.whatsapp",
  "bespokeSection.phPhone",
  "bespokeSection.vehicleClasses.executive_sedan",
  "bespokeSection.vehicleClasses.executive_suv",
  "conciergeSection.eyebrow",
  "email.channelWhatsapp",
  "conciergeSection.panelTitle",
  "footer.contactLabel",
  "footer.linkContact",
  "footer.privacy",
  "footer.kvk", // "KvK" is the Dutch abbreviation too
  "hero.scroll",
  "nav.menu",
  "privacy.eyebrow",
  "privacy.s6Link",
  "notFound.eyebrow",
  "privacy.s1End",
  "privacy.s1Kvk",
  "privacy.s3Title",
  "privacy.s6p3",
  "quoteForm.phPhone",
  "fleetSection.qaFeaturesA",
  "corporatePartner.phCode",
  "corporatePartner.phBookerPhone",
  // Example billing address: a real Amsterdam street, postcode and VAT shape, the same in both languages
  "corporatePartner.phBillingStreet",
  "corporatePartner.phBillingPostcode",
  "corporatePartner.phBillingCity",
  "corporatePartner.phBillingCountry",
  "corporatePartner.phBillingVat",
  "admin.corporate.hub.billingPostcode",
  "corporatePartner.contact_whatsapp",
  "whoWeServe.valueDetail",
]);

type Json = string | { [k: string]: Json };

function flatten(value: Json, prefix = "", out: Record<string, string> = {}) {
  if (typeof value === "string") {
    out[prefix] = value;
    return out;
  }
  for (const [k, v] of Object.entries(value)) flatten(v, prefix ? `${prefix}.${k}` : k, out);
  return out;
}

const a = flatten(en as Json);
const b = flatten(nl as Json);
const problems: string[] = [];

for (const [path, value] of Object.entries(a)) {
  if (value.trim() === "") problems.push(`empty in en: ${path}`);
  const other = b[path];
  if (other === undefined) {
    problems.push(`missing in nl: ${path}`);
    continue;
  }
  if (other.trim() === "") problems.push(`empty in nl: ${path}`);
  if (other === value && !ALLOW_IDENTICAL.has(path)) {
    problems.push(`identical (untranslated?): ${path} = ${JSON.stringify(value.slice(0, 60))}`);
  }
}
for (const path of Object.keys(b)) {
  if (!(path in a)) problems.push(`missing in en: ${path}`);
}
// A stale allowlist entry hides a real problem later, so flag it.
for (const path of ALLOW_IDENTICAL) {
  if (!(path in a)) problems.push(`stale ALLOW_IDENTICAL entry (no such key): ${path}`);
  else if (a[path] !== b[path]) problems.push(`ALLOW_IDENTICAL entry is now translated, remove it: ${path}`);
}

const total = Object.keys(a).length;
if (problems.length) {
  console.error(`✗ ${problems.length} dictionary problem(s) across ${total} keys:\n`);
  for (const p of problems) console.error("  " + p);
  process.exit(1);
}
console.log(`✓ dictionaries clean — ${total} keys, en/nl in parity`);
