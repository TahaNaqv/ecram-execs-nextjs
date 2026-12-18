/**
 * Name and email for a concierge chat: captured before booking, then overwritten only when the visitor asks.
 * Pure functions so the chat route, the contact endpoint, and the tests share one set of rules.
 */

export type ContactLocale = "en" | "nl";

export type ContactDraft = {
  name?: string;
  email?: string;
  [key: string]: unknown;
};

/** Latest contact, with the names the chat, the admin transcript, and the API all use. */
export type ConciergeContact = {
  visitorName: string | null;
  contactName: string | null;
  visitorEmail: string | null;
  contactEmail: string | null;
  contactUpdatedAt: string | null;
};

export type ContactTurn = {
  draft: ContactDraft;
  /** Name and a valid email are both stored. */
  complete: boolean;
  /** The caller should send `reply` and not start a booking, fleet, or add-on step. */
  stop: boolean;
  reply: string | null;
  invalidEmail: boolean;
  /** True only when a name or email that was already stored was replaced with a different value. */
  updated: boolean;
  /** An earlier request to continue once name and email are first saved. */
  resume: string | null;
  contact: ConciergeContact;
};

const EMAIL = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i;
const HAS_AT = /@/;

const NON_NAME = new Set([
  "yes", "yeah", "no", "ok", "okay", "hi", "hello", "hey", "hallo", "hoi",
  "thanks", "thank", "please", "the", "a", "an", "my", "name", "email", "mail",
  "change", "update", "edit", "actually", "new", "to", "is", "and",
  "ja", "nee", "dank", "mijn", "naam", "eigenlijk", "wijzig", "verander",
  "book", "booking", "car", "cars", "ride", "quote", "price",
]);

const UPDATE_VERB =
  /\b(change|update|edit|correct|replace|actually|wijzig(?:en)?|verander(?:en)?|aanpassen|corrigeer(?:en)?|eigenlijk|pas\s+aan)\b/i;

const CONTACT_INFO =
  /\b(contact(?:\s+(?:info|information|details|gegevens))?|contactgegevens)\b/i;

const ASKED_NEW_EMAIL = /\b(new e-?mail|nieuwe e-?mail|het nieuwe e-?mailadres)\b/i;
const ASKED_NEW_NAME = /\b(new full name|nieuwe volledige naam)\b/i;
const ASKED_EMAIL = /\b(e-?mail address|e-?mailadres|your e-?mail|uw e-?mail)\b/i;
const ASKED_NAME = /\b(full name|volledige naam|your name|uw naam)\b/i;

export function normalizeEmail(value: string): string {
  return value.trim().toLowerCase();
}

/** A single address with a domain and a top-level label. Empty and "a@b" are not accepted. */
export function isValidEmail(value: string | null | undefined): boolean {
  if (!value) return false;
  const email = normalizeEmail(value);
  if (email.length > 200 || email.includes("..") || /\s/.test(email)) return false;
  return /^[a-z0-9._%+-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+$/i.test(email) && EMAIL.test(email);
}

export function contactFromDraft(draft: ContactDraft, contactUpdatedAt: string | null = null): ConciergeContact {
  const name = typeof draft.name === "string" && draft.name.trim() ? draft.name.trim() : null;
  const raw = typeof draft.email === "string" ? draft.email : "";
  const email = isValidEmail(raw) ? normalizeEmail(raw) : null;
  return {
    visitorName: name,
    contactName: name,
    visitorEmail: email,
    contactEmail: email,
    contactUpdatedAt,
  };
}

export function hasLeadContact(draft: ContactDraft): boolean {
  return Boolean(contactFromDraft(draft).visitorName && contactFromDraft(draft).visitorEmail);
}

/**
 * Keep the previous timestamp when the stored name and email are unchanged, so a repeated PATCH is idempotent.
 * A new or different value gets `now`.
 */
export function nextContactStamp(
  existing: { name: string | null; email: string | null; at: string | null },
  next: { name: string | null; email: string | null },
  now: string,
): string | null {
  if (next.name === existing.name && next.email === existing.email) return existing.at;
  if (!next.name && !next.email) return existing.at;
  return now;
}

export type ContactPatch = { name?: string; email?: string };

/** Normalize a POST/PATCH body. Omitted fields are left unchanged. Aliases must agree when both are sent. */
export function normalizeContactPatch(body: Record<string, unknown>): { ok: true; patch: ContactPatch } | { ok: false; error: string } {
  const nameFields = [body.visitorName, body.contactName].filter((value) => typeof value === "string") as string[];
  const emailFields = [body.visitorEmail, body.contactEmail].filter((value) => typeof value === "string") as string[];
  if (nameFields.length === 2 && nameFields[0].trim() !== nameFields[1].trim()) {
    return { ok: false, error: "visitorName and contactName do not match." };
  }
  if (emailFields.length === 2 && normalizeEmail(emailFields[0]) !== normalizeEmail(emailFields[1])) {
    return { ok: false, error: "visitorEmail and contactEmail do not match." };
  }
  const patch: ContactPatch = {};
  if (nameFields.length > 0) {
    const name = cleanName(nameFields[0]);
    if (!name) return { ok: false, error: "Enter a full name (first and last name)." };
    patch.name = name;
  }
  if (emailFields.length > 0) {
    const email = normalizeEmail(emailFields[0]);
    if (!isValidEmail(email)) return { ok: false, error: "Enter a valid email address." };
    patch.email = email;
  }
  return { ok: true, patch };
}

function cleanName(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  const candidate = raw.replace(/[.,!?]+$/g, "").replace(/\s+/g, " ").trim();
  const words = candidate.split(" ").filter(Boolean);
  if (words.length < 2 || words.length > 4) return undefined;
  if (!words.every((word) => /^[A-Za-zÀ-ÖØ-öø-ÿ][A-Za-zÀ-ÖØ-öø-ÿ'.-]*$/.test(word))) return undefined;
  if (words.some((word) => NON_NAME.has(word.toLowerCase()))) return undefined;
  return candidate;
}

function emailIn(message: string): { email?: string; invalid: boolean } {
  const match = message.match(EMAIL);
  if (match) {
    const email = normalizeEmail(match[0]);
    return isValidEmail(email) ? { email, invalid: false } : { invalid: true };
  }
  if (HAS_AT.test(message)) return { invalid: true };
  return { invalid: false };
}

function explicitName(message: string): string | undefined {
  const patterns = [
    /\b(?:change|update|edit|correct|wijzig|verander|aanpassen)\b[\s\S]{0,48}\b(?:my\s+)?(?:full\s+)?(?:name|naam)\b[\s\S]{0,24}(?:to|naar|in|:)\s+([A-Za-zÀ-ÖØ-öø-ÿ][A-Za-zÀ-ÖØ-öø-ÿ'. -]{1,80})/i,
    /\b(?:my\s+(?:full\s+)?name\s+is|i\s+am|i'm|ik\s+heet|ik\s+ben|mijn\s+(?:volledige\s+)?naam\s+is|naam\s+is)\s+([A-Za-zÀ-ÖØ-öø-ÿ][A-Za-zÀ-ÖØ-öø-ÿ'. -]{1,80})/i,
  ];
  for (const pattern of patterns) {
    const found = cleanName(message.match(pattern)?.[1]);
    if (found) return found;
  }
  return undefined;
}

function peelEdges(value: string): string {
  return value.replace(/^[\s,;\-]+|[\s,;\-]+$/g, "").replace(/\s+/g, " ").trim();
}

/**
 * A message that contains an email keeps the other text as the name.
 * "aish murtaza ,aish@x.com" and "aish murtaza,aish@x.com" both yield "aish murtaza".
 */
export function nameBesideEmail(message: string): string | undefined {
  const match = message.match(EMAIL);
  if (!match || match.index == null) return cleanName(peelEdges(message));

  const left = peelEdges(message.slice(0, match.index));
  const direct = cleanName(left);
  if (direct) return direct;
  const words = left.split(" ").filter(Boolean);
  for (let size = Math.min(4, words.length); size >= 2; size -= 1) {
    const found = cleanName(words.slice(words.length - size).join(" "));
    if (found) return found;
  }

  const right = peelEdges(message.slice(match.index + match[0].length));
  const rightDirect = cleanName(right);
  if (rightDirect) return rightDirect;
  const rightWords = right.split(" ").filter(Boolean);
  for (let size = Math.min(4, rightWords.length); size >= 2; size -= 1) {
    const found = cleanName(rightWords.slice(0, size).join(" "));
    if (found) return found;
  }
  return undefined;
}

function bareName(message: string): string | undefined {
  return nameBesideEmail(message);
}

function mentionsName(message: string): boolean {
  return /\b(names?|naam)\b/i.test(message.replace(EMAIL, " "));
}

function mentionsEmail(message: string): boolean {
  return /\b(e-?mails?|mailadres(?:sen)?)\b/i.test(message) || HAS_AT.test(message);
}

function isContactUpdate(message: string, lastAssistant: string): boolean {
  if (ASKED_NEW_EMAIL.test(lastAssistant) || ASKED_NEW_NAME.test(lastAssistant)) return true;
  if (!UPDATE_VERB.test(message)) return false;
  return mentionsName(message) || mentionsEmail(message) || CONTACT_INFO.test(message);
}

function prompt(locale: ContactLocale, kind: "both" | "name" | "email" | "invalid" | "new-name" | "new-email" | "both-new"): string {
  const nl = locale === "nl";
  switch (kind) {
    case "both":
      return nl
        ? "Mag ik eerst uw volledige naam en e-mailadres, zodat ik u verder kan helpen?"
        : "May I have your full name and email address first, so I can assist you?";
    case "name":
      return nl ? "Mag ik uw volledige voor- en achternaam?" : "May I have your full name (first and last name)?";
    case "email":
      return nl ? "Mag ik uw e-mailadres?" : "May I have your email address?";
    case "invalid":
      return nl
        ? "Dat lijkt geen geldig e-mailadres. Deel een volledig adres, bijvoorbeeld naam@bedrijf.nl."
        : "That does not look like a valid email address. Please share one like name@company.com.";
    case "new-name":
      return nl ? "Wat is de nieuwe volledige naam?" : "What is the new full name?";
    case "new-email":
      return nl ? "Wat is het nieuwe e-mailadres?" : "What is the new email address?";
    case "both-new":
      return nl
        ? "Welke naam en welk e-mailadres moet ik gebruiken?"
        : "What name and email address should I use?";
  }
}

function presentName(name: string): string {
  return name
    .split(" ")
    .map((word) => (word === word.toLowerCase() ? word.charAt(0).toUpperCase() + word.slice(1) : word))
    .join(" ");
}

function saved(locale: ContactLocale, name: string): string {
  const shown = presentName(name);
  return locale === "nl"
    ? `Dank u, ${shown}. Hoe kan ik u helpen met uw rit?`
    : `Thank you, ${shown}. How can I assist with your ride booking?`;
}

const PENDING_REQUEST =
  /\b(book|booking|boek|boeking|boeken|reserve|reservation|reserveer|reservering|ride|rit|transfer|quote|offerte|price|prijs|fleet|vloot|cars?|auto'?s?)\b/i;

function pendingRequest(current: string, prior: string[]): string | null {
  if (PENDING_REQUEST.test(current) && !nameBesideEmail(current) && !emailIn(current).email) return current;
  const withoutContact = current.replace(EMAIL, " ").replace(/[,;\-]+/g, " ");
  if (PENDING_REQUEST.test(withoutContact) && withoutContact.trim().length > 12) return current;
  for (const earlier of [...prior].reverse()) {
    if (PENDING_REQUEST.test(earlier)) return earlier;
  }
  return null;
}

function confirmed(locale: ContactLocale, field: "name" | "email" | "both", draft: ContactDraft): string {
  const name = String(draft.name ?? "");
  const email = String(draft.email ?? "");
  if (locale === "nl") {
    if (field === "name") return `Ik heb uw naam bijgewerkt naar ${name}.`;
    if (field === "email") return `Ik heb uw e-mailadres bijgewerkt naar ${email}.`;
    return `Ik heb uw contactgegevens bijgewerkt: ${name}, ${email}.`;
  }
  if (field === "name") return `I have updated your name to ${name}.`;
  if (field === "email") return `I have updated your email to ${email}.`;
  return `I have updated your contact details: ${name}, ${email}.`;
}

function done(draft: ContactDraft, extra: Partial<ContactTurn> = {}): ContactTurn {
  return {
    draft,
    complete: hasLeadContact(draft),
    stop: false,
    reply: null,
    invalidEmail: false,
    updated: false,
    resume: null,
    ...extra,
    contact: extra.contact ?? contactFromDraft(draft),
  };
}

/**
 * Apply one visitor message to the stored name and email.
 * Other draft fields are left as they are. A contact-only turn sets `stop` so the caller does not open cars or add-ons.
 */
export function applyContactTurn(input: {
  draft: ContactDraft;
  message: string;
  lastAssistant?: string;
  locale?: ContactLocale;
  /** Earlier visitor messages, oldest first, so the first request can continue after onboarding. */
  priorMessages?: string[];
}): ContactTurn {
  const locale = input.locale === "nl" ? "nl" : "en";
  const lastAssistant = input.lastAssistant ?? "";
  const message = input.message.trim();
  const draft: ContactDraft = { ...input.draft };
  const previousName = typeof draft.name === "string" ? draft.name.trim() : "";
  const previousEmail = isValidEmail(typeof draft.email === "string" ? draft.email : "") ? normalizeEmail(String(draft.email)) : "";
  const hadName = previousName.length > 0;
  const hadEmail = previousEmail.length > 0;
  const foundEmail = emailIn(message);
  const named = explicitName(message) ?? ((ASKED_NAME.test(lastAssistant) || ASKED_NEW_NAME.test(lastAssistant) || !hadName) ? bareName(message) : undefined);
  const updating = hadName || hadEmail ? isContactUpdate(message, lastAssistant) : false;

  if (foundEmail.invalid && (updating || !hadEmail || mentionsEmail(message) || ASKED_EMAIL.test(lastAssistant))) {
    return done(draft, { stop: true, invalidEmail: true, reply: prompt(locale, "invalid") });
  }

  if (updating && (ASKED_NEW_EMAIL.test(lastAssistant) || ASKED_NEW_NAME.test(lastAssistant) || UPDATE_VERB.test(message))) {
    const wantName = mentionsName(message) || ASKED_NEW_NAME.test(lastAssistant);
    const wantEmail = mentionsEmail(message) || ASKED_NEW_EMAIL.test(lastAssistant) || CONTACT_INFO.test(message);
    if (named && (wantName || ASKED_NEW_NAME.test(lastAssistant))) draft.name = presentName(named);
    if (foundEmail.email && (wantEmail || ASKED_NEW_EMAIL.test(lastAssistant) || !wantName)) draft.email = foundEmail.email;

    const nameChanged = hadName && typeof draft.name === "string" && draft.name.trim() !== previousName;
    const emailChanged = hadEmail && isValidEmail(typeof draft.email === "string" ? draft.email : "") && normalizeEmail(String(draft.email)) !== previousEmail;
    if (nameChanged || emailChanged) {
      const field = nameChanged && emailChanged ? "both" : nameChanged ? "name" : "email";
      return done(draft, { stop: true, updated: true, reply: confirmed(locale, field, draft) });
    }
    if ((wantName && wantEmail && hadName && hadEmail) || (CONTACT_INFO.test(message) && hadName && hadEmail)) {
      return done(draft, { stop: true, reply: prompt(locale, "both-new") });
    }
    if (wantEmail && !foundEmail.email && hadEmail) return done(draft, { stop: true, reply: prompt(locale, "new-email") });
    if (wantName && !named && hadName) return done(draft, { stop: true, reply: prompt(locale, "new-name") });
  }

  if (!hadName && named) draft.name = presentName(named);
  if (!hadEmail && foundEmail.email) draft.email = foundEmail.email;

  if (!hasLeadContact(draft)) {
    const needName = !(typeof draft.name === "string" && draft.name.trim());
    const needEmail = !isValidEmail(typeof draft.email === "string" ? draft.email : "");
    const kind = needName && needEmail ? "both" : needName ? "name" : "email";
    return done(draft, { stop: true, reply: prompt(locale, kind) });
  }

  if (!hadName || !hadEmail) {
    const resume = pendingRequest(message, input.priorMessages ?? []);
    const thanks = saved(locale, String(draft.name));
    if (resume) return done(draft, { stop: false, resume, reply: thanks });
    return done(draft, { stop: true, reply: thanks });
  }

  return done(draft, { stop: false });
}
