import { splitPhone, type Draft } from "@/lib/concierge/booking";
import { phoneLengthOk } from "@/lib/phone";
import { MAX_BAGS, MAX_PASSENGERS, MAX_SMALL_BAGS } from "@/app/[locale]/_components/booking/trip";
import { matchCloseProtectionPackage, normalizeCloseProtectionTier, type CloseProtectionTierKey } from "@/lib/pricing/close-protection";

export type PartyBits = {
  passengers?: number;
  bags?: number;
  small?: number;
  phone?: string;
  name?: string;
  email?: string;
};

const EMAIL = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i;
const ALONE =
  /\b(?:i am|i'm|im)?\s*(?:travell?ing|traling|traveling)\s+alone\b|\b(?:just me|only me|by myself|on my own|solo)\b|\balone\b/i;
const PAX =
  /\b(\d{1,2})\s*(?:passengers?|passagiers?|passngers?|passangers?|persons?|percons?|people|pax|gasten)\b/i;
const LARGE =
  /\b(\d{1,2})\s*(?:large|grote)\s+(?:bags?|suitcases?|luggage|koffers?|bagage)\b|\b(\d{1,2})\s*(?:suitcases?|koffers?)\b|\b(\d{1,2})\s+(?:bags?|luggage|bagage)\b/i;
const SMALL =
  /\b(\d{1,2})\s*(?:small|kleine|hand)\s+(?:bags?|suitcases?|tassen?|luggage|bagage|koffers?)\b|\b(\d{1,2})\s*(?:backpacks?|rugzakken|hand\s*luggage|handbagage)\b/i;
const NO_BAGS = /\b(?:no|zero|none|geen)\s+(?:large\s+|grote\s+)?(?:bags?|suitcases?|luggage|koffers?|bagage)\b/i;
const NO_SMALL = /\b(?:no|zero|none|geen)\s+(?:small|kleine|hand)\s+(?:bags?|tassen|luggage|bagage)\b/i;
const NAME = /\b(?:my name is|i am called|name is|this is)\s+([A-Za-z][A-Za-z'’. -]{1,80})/i;
const PHONE = /(?:\+|00)\d[\d\s().-]{6,}\d|\b0\d[\d\s().-]{7,}\d\b/;
const LABELLED_PHONE = /(?:phone|mobile|mobiel|telefoon|nummer|tel)\s*(?:number|nummer)?\s*(?:is|:)?\s*(\+?\d[\d\s().-]{6,}\d)/i;
const BARE_PHONE = /^\+?\d[\d\s().-]{7,16}\d$/;

function readPhone(text: string): string | undefined {
  const labelled = text.match(LABELLED_PHONE)?.[1]?.trim();
  const loose = text.match(PHONE)?.[0]?.trim();
  const bare = BARE_PHONE.test(text.trim()) ? text.trim() : undefined;
  const phone = labelled || loose || bare;
  if (!phone) return undefined;
  return phone.replace(/\D/g, "").length >= 8 ? phone : undefined;
}

const clamp = (n: number, min: number, max: number) =>
  Number.isInteger(n) ? Math.min(max, Math.max(min, n)) : undefined;

export function readPartyDetails(message: string): PartyBits {
  const text = message.trim();
  const out: PartyBits = {};

  const emailAt = text.match(EMAIL);
  if (emailAt && emailAt.index != null) {
    const before = text.slice(0, emailAt.index).replace(/[,;:\s]+$/g, "").trim();
    if (
      before.length > 1 &&
      before.length <= 80 &&
      /^[A-Za-z][A-Za-z'’. -]*[A-Za-z.]$/i.test(before) &&
      !/\b(?:travell?ing|traling|traveling|alone|passengers?|bags?|luggage)\b/i.test(before)
    ) {
      out.name = before.replace(/\s+/g, " ");
      out.email = emailAt[0].toLowerCase();
      return out;
    }
  }

  const email = emailAt?.[0];
  if (email) out.email = email.toLowerCase();

  const named = text.match(NAME)?.[1]?.replace(/[.,!?]+$/, "").trim();
  if (named && named.length > 1 && !/\b(?:travell?ing|traling|traveling|alone)\b/i.test(named)) {
    out.name = named.replace(/\s+/g, " ");
  }

  const csv = text.match(/^\s*(\d{1,2})\s*,\s*(\d{1,2})\s*,\s*([+\d][\d\s().-]{6,}\d)\s*$/);
  if (csv) {
    const passengers = clamp(Number(csv[1]), 1, MAX_PASSENGERS);
    const bags = clamp(Number(csv[2]), 0, MAX_BAGS);
    if (passengers !== undefined) out.passengers = passengers;
    if (bags !== undefined) out.bags = bags;
    out.phone = csv[3].trim();
    return out;
  }

  const pair = text.match(/^\s*(\d{1,2})\s*,\s*(\d{1,2})\s*$/);
  if (pair) {
    const passengers = clamp(Number(pair[1]), 1, MAX_PASSENGERS);
    const bags = clamp(Number(pair[2]), 0, MAX_BAGS);
    if (passengers !== undefined) out.passengers = passengers;
    if (bags !== undefined) out.bags = bags;
    return out;
  }

  const together = text.match(
    /\b(\d{1,2})\s*(?:passengers?|passngers?|passangers?|persons?|percons?|people|pax)\s*,?\s*(?:and\s+|with\s+)?(\d{1,2})\s*(?:large\s+)?(?:bags?|suitcases?|luggage)\b/i,
  );
  if (together) {
    const passengers = clamp(Number(together[1]), 1, MAX_PASSENGERS);
    const bags = clamp(Number(together[2]), 0, MAX_BAGS);
    if (passengers !== undefined) out.passengers = passengers;
    if (bags !== undefined) out.bags = bags;
  }

  const passengers = out.passengers ?? clamp(Number(text.match(PAX)?.[1]), 1, MAX_PASSENGERS);
  if (passengers !== undefined) out.passengers = passengers;
  else if (ALONE.test(text) || /\b1\s+(?:percon|person)\s+only\b/i.test(text)) out.passengers = 1;

  if (!out.phone) {
    // Exactly 8 digits is a KVK / CoC number, not a phone.
    const bare = text.match(/\b(\d{9,15})\b/);
    if (bare) out.phone = bare[1];
  }

  const largeMatch = text.match(LARGE);
  const largeRaw = largeMatch?.slice(1).find((part) => part != null);
  const smallMatch = text.match(SMALL);
  if (NO_SMALL.test(text)) out.small = 0;
  else if (smallMatch?.[1] != null) {
    const small = clamp(Number(smallMatch[1]), 0, MAX_SMALL_BAGS);
    if (small !== undefined) out.small = small;
  }
  if (NO_BAGS.test(text) && largeRaw == null && out.small === undefined) {
    out.bags = 0;
    out.small = 0;
  } else if (largeRaw != null) {
    const bags = out.bags ?? clamp(Number(largeRaw), 0, MAX_BAGS);
    if (bags !== undefined) out.bags = bags;
  }

  const phone = readPhone(text);
  if (phone) out.phone = phone;
  return out;
}

const MONTHS: Record<string, number> = {
  january: 1, february: 2, march: 3, april: 4, may: 5, june: 6,
  july: 7, august: 8, september: 9, october: 10, november: 11, december: 12,
  jan: 1, feb: 2, mar: 3, apr: 4, jun: 6, jul: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12,
  januari: 1, februari: 2, maart: 3, mei: 5, juni: 6, juli: 7, augustus: 8, oktober: 10,
};

/** "Friday, 4 December 2026 at 10:36" or "2026-12-04T10:36" as Dutch wall-clock "YYYY-MM-DDTHH:mm". */
export function readWallClock(message: string): string | undefined {
  const iso = message.match(/\b(\d{4}-\d{2}-\d{2})[T ](\d{2}):(\d{2})\b/);
  if (iso) return `${iso[1]}T${iso[2]}:${iso[3]}`;
  const named = message.match(
    /\b(\d{1,2})(?:st|nd|rd|th)?\s+([A-Za-zÀ-ÿ]+)\s+(\d{4})(?:[,\s]+(?:at|om))?\s+(\d{1,2})[:.](\d{2})\b/i,
  );
  if (!named) return undefined;
  const month = MONTHS[named[2].toLowerCase()];
  const day = Number(named[1]);
  const year = Number(named[3]);
  const hour = Number(named[4]);
  const minute = Number(named[5]);
  if (!month || day < 1 || day > 31 || hour > 23 || minute > 59) return undefined;
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${year}-${pad(month)}-${pad(day)}T${pad(hour)}:${pad(minute)}`;
}

const BUSINESS_WORD = /^(?:business|corporate|company|work|zakelijk|bedrijf|biz)$/;
const PRIVATE_WORD = /^(?:private|personal|leisure|holiday|vacation|prive|persoonlijk)$/;

function occasionDistance(a: string, b: string): number {
  const dp: number[][] = Array.from({ length: a.length + 1 }, () => Array(b.length + 1).fill(0));
  for (let i = 0; i <= a.length; i++) dp[i][0] = i;
  for (let j = 0; j <= b.length; j++) dp[0][j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        dp[i][j] = Math.min(dp[i][j], dp[i - 2][j - 2] + 1);
      }
    }
  }
  return dp[a.length][b.length];
}

function businessToken(word: string): boolean {
  if (BUSINESS_WORD.test(word)) return true;
  if (word.length < 6 || word.length > 12) return false;
  return occasionDistance(word, "business") === 1 || occasionDistance(word, "zakelijk") === 1;
}

/** "business", including misspellings such as "bussiness" and "busines", plus "biz" and "corporate". */
export function readOccasion(message: string): "business" | "private" | undefined {
  const words = message
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .split(/[^a-z]+/)
    .filter(Boolean);
  let business = false;
  let privateTrip = false;
  for (const word of words) {
    if (businessToken(word)) business = true;
    else if (PRIVATE_WORD.test(word)) privateTrip = true;
  }
  if (business) return "business";
  if (privateTrip) return "private";
  return undefined;
}

/** An 8-digit KVK / CoC number, alone or labelled ("kvk number: 87826491"). */
export function readKvk(message: string): string | undefined {
  const labelled = message.match(
    /\b(?:kvk|coc|k\.?v\.?k\.?|chamber of commerce|kamer van koophandel)(?:\s*(?:number|nummer|nr|no\.?|#))?\s*[:\-]?\s*(\d{8})\b/i,
  );
  if (labelled) return labelled[1];
  const only = message.trim().match(/^(?:kvk|coc)?\s*[:\-]?\s*(\d{8})$/i);
  if (only) return only[1];
  return undefined;
}

/** Company name left after a KVK number is removed. Empty when the message was only the number. */
export function readCompanyName(message: string): string | undefined {
  const text = message
    .replace(/\b(?:kvk|coc|k\.?v\.?k\.?|chamber of commerce|kamer van koophandel)(?:\s*(?:number|nummer|nr|no\.?|#))?\s*[:\-]?\s*\d{8}\b/gi, " ")
    .replace(/\b\d{8}\b/g, " ")
    .replace(/^(?:(?:my|our|the|het|ons)\s+)?(?:company(?:\s+name)?|bedrijf(?:snaam)?|organisatie|organization)\s*(?:is\s+|[:\-]\s*)?/i, "")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/[,;:]+$/g, "");
  if (text.length < 2 || text.length > 160) return undefined;
  if (/^(?:none|no|nee|geen|yes|ja|private|business|zakelijk|ok|okay)$/i.test(text)) return undefined;
  if (/\b(?:passenger|suitcase|koffer|bagage|pick-?up|ophalen|phone|telefoon)\b/i.test(text)) return undefined;
  if (!/[A-Za-zÀ-ÿ]/.test(text)) return undefined;
  const withoutNumbers = text.replace(/\b\d{6,15}\b/g, " ");
  if (readOccasion(withoutNumbers)) {
    const rest = withoutNumbers
      .split(/[^A-Za-zÀ-ÿ]+/)
      .filter((word) => word && !businessToken(word.toLowerCase()) && !PRIVATE_WORD.test(word.toLowerCase()));
    if (rest.length === 0) return undefined;
  }
  return text;
}

const ONE_WAY_RE =
  /\b(?:one[\s-]*ways?|oneway|enkele\s+r(?:eis|it)|point[\s-]to[\s-]point|transfers?)\b/i;
const HOURLY_SERVICE_RE =
  /\b(?:by\s+the\s+hours?|op\s+uurbasis|as\s+directed|chauffeur\s+(?:per\s+uur|by\s+the\s+hour))\b/i;
const HOURLY_WORD_RE = /\b(?:hourly|per\s+uur)\b/i;
const HOURLY_RATE_RE =
  /\b(?:hourly|per\s+uur|per\s+hour)\s+(?:rates?|prices?|tariffs?|fares?|kosten|prijzen|tarieven)\b|\b(?:rates?|prices?|tariffs?|fares?|prijs|tarief|kosten)\s+(?:hourly|per\s+uur|per\s+hour)\b/i;
const WHOLE_ONE_WAY =
  /^(?:(?:a\s+)?one[\s-]*way(?:\s+(?:ride|transfer|trip|journey|service))?|oneway|enkele\s+r(?:eis|it)|transfers?)$/i;
const WHOLE_HOURLY =
  /^(?:(?:by|per)\s+(?:the\s+)?(?:hours?|uur)|hourly|chauffeur\s+by\s+the\s+hour|op\s+uurbasis)$/i;
const MODE_CHANGE = /\b(?:change|switch|instead|rather|make\s+it|wijzig|verander|liever)\b/i;

/** "one way", "one-way", "one way ride", and "transfer" are oneway. Hourly / by-the-hour phrases are hourly. A rate question ("hourly rates") is not a service choice. */
export function readServiceMode(message: string): "oneway" | "hourly" | undefined {
  const text = message.trim();
  if (!text) return undefined;
  if (WHOLE_ONE_WAY.test(text)) return "oneway";
  if (WHOLE_HOURLY.test(text)) return "hourly";
  const hourlyWord = HOURLY_WORD_RE.test(text) && !HOURLY_RATE_RE.test(text);
  const hourly = HOURLY_SERVICE_RE.test(text) || hourlyWord;
  const oneWay = ONE_WAY_RE.test(text);
  if (hourly && oneWay) {
    const notHourly = /\b(?:not|no|nee|geen|instead of|rather than)\s+(?:a\s+)?(?:hourly|by\s+the\s+hours?|per\s+uur)\b/i.test(text);
    const notOneWay = /\b(?:not|no|nee|geen|instead of|rather than)\s+(?:a\s+)?(?:one[\s-]*ways?|transfers?|enkele\s+r(?:eis|it))\b/i.test(text);
    if (notHourly && !notOneWay) return "oneway";
    if (notOneWay && !notHourly) return "hourly";
    const onlyTransfer = /\btransfers?\b/i.test(text) && !/\b(?:one[\s-]*ways?|oneway|enkele\s+r(?:eis|it)|point[\s-]to[\s-]point)\b/i.test(text);
    if (onlyTransfer) return "hourly";
    const hourlyAt = Math.max(text.search(HOURLY_SERVICE_RE), hourlyWord ? text.search(HOURLY_WORD_RE) : -1);
    const oneAt = text.search(ONE_WAY_RE);
    return hourlyAt > oneAt ? "hourly" : "oneway";
  }
  if (hourly) return "hourly";
  if (oneWay) return "oneway";
  return undefined;
}

/**
 * Fill service type when this message names one. Keep a type already stored unless this message is the whole answer
 * ("one way" / "hourly") or the visitor asks to change it.
 */
export function mergeServiceMode(draft: Draft, message: string): Draft["mode"] | undefined {
  const mentioned = readServiceMode(message);
  if (!mentioned) return draft.mode;
  const whole = WHOLE_ONE_WAY.test(message.trim()) || WHOLE_HOURLY.test(message.trim());
  if (!draft.mode || whole || MODE_CHANGE.test(message)) return mentioned;
  return draft.mode;
}

const DETAIL_CHANGE =
  /\b(change|chang(?:ing|ed)|update|updating|edit|editing|correct|replace|replacing|new|another|instead|different|wijzig(?:en|ing)?|verander(?:en|ing)?|aanpassen|corrigeer(?:en)?|nieuw|andere)\b/i;

const WANT_CHANGE = /\b(i want to|i('d| would) like to|can i|could i|please|ik wil|mag ik)\b/i;

/** Assistant just asked which field to edit, or prompted for a new value of one field. */
const ASKED_WHAT_TO_CHANGE =
  /\b(what would you like to change|what should i change|wat wilt u (graag )?wijzigen|wat moet ik (nog )?wijzigen|tell me (here )?if you would like to change)\b/i;

export type ChangeField = "email" | "name" | "phone" | "from" | "to" | "at" | "passengers" | "bags";

/** Which field the previous assistant turn is waiting for a replacement value for. */
export function pendingChangeField(lastAssistant: string): ChangeField | "any" | null {
  const text = lastAssistant.trim();
  if (!text) return null;
  if (/\b(new e-?mail|e-?mail address|e-mailadres|nieuw(?:e)? e-?mail)\b/i.test(text)) return "email";
  if (/\b(new (?:full )?name|nieuwe (?:volledige )?naam)\b/i.test(text)) return "name";
  if (/\b(new mobile|mobile number|mobiele nummer|nieuw(?:e)? (?:mobiele )?nummer)\b/i.test(text)) return "phone";
  if (/\b(how many passengers|hoeveel passagiers)\b/i.test(text)) return "passengers";
  if (/\b(how many (?:large )?bags|bags should i set|hoeveel (?:grote )?koffers|kleine tassen moet ik)\b/i.test(text)) return "bags";
  if (ASKED_WHAT_TO_CHANGE.test(text)) return "any";
  return null;
}

/** Map a message to a concrete draft field, without matching bare "to"/"from" inside "want to" / "from me". */
function fieldFromMessage(text: string): ChangeField | null {
  const plain = text.replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, " ");
  if (/\b(e-?mails?|mailadres(?:sen)?)\b/i.test(plain)) return "email";
  if (/\b(phones?|mobiles?|mobiel(?:e)?|telefoon(?:nummer)?)\b/i.test(plain) && !/\b(flight|vlucht)\b/i.test(plain)) return "phone";
  if (/\b(names?|naam)\b/i.test(plain) && !/\b(company|bedrijf|passenger|passagier)\b/i.test(plain)) return "name";
  if (/\b(pick[\s-]?ups?|collections?|ophalen|ophalpunt|pick[\s-]?up point)\b/i.test(plain)) return "from";
  if (/\b(drop[\s-]?offs?|destinations?|afzetten|afzetpunt|bestemming)\b/i.test(plain)) return "to";
  if (/\b(dates?|times?|when|datum|tijd|wanneer|pick[\s-]?up (?:date|time)|ophalingstijd)\b/i.test(plain)) return "at";
  if (/\b(passengers?|guests?|passagiers?|gasten)\b/i.test(plain)) return "passengers";
  if (/\b(bags?|luggage|suitcases?|koffers?|bagage)\b/i.test(plain)) return "bags";
  return null;
}

const BARE_FIELD =
  /^(?:(?:my|the|het|mijn|de)\s+)?(?:e-?mail(?:\s+address)?|mailadres|(?:full\s+)?name|naam|phone|mobile(?:\s+number)?|telefoon(?:nummer)?|mobiel(?:e)?(?:\s+nummer)?|pick[\s-]?up|drop[\s-]?off|destination|bestemming|date|time|datum|tijd|passengers?|guests?|passagiers?|bags?|luggage|suitcases?|koffers?|bagage)\s*[.?!]?\s*$/i;

export type ChangeIntentOptions = {
  /** Previous assistant message — used for follow-ups after "What is the new email?" / "Change something". */
  lastAssistant?: string;
  /** When true, a bare field name like "email" counts as a change request (e.g. after the summary card). */
  allowBareField?: boolean;
};

/** Which contact or trip field the visitor asked to change, or null when this is not a change request. */
export function readChangeIntent(message: string, options: ChangeIntentOptions | string = {}): ChangeField | null {
  const opts: ChangeIntentOptions = typeof options === "string" ? { lastAssistant: options } : options;
  const text = message.trim();
  if (!text) return null;

  const lastAssistant = opts.lastAssistant ?? "";
  const pending = pendingChangeField(lastAssistant);
  const named = fieldFromMessage(text);
  const wantsChange = DETAIL_CHANGE.test(text) || WANT_CHANGE.test(text);

  // After "What is the new email?" a value-only reply continues that edit.
  if (pending && pending !== "any") {
    if (named && named !== pending) return named;
    return pending;
  }

  // After "What would you like to change?" accept "email" / "my name" without a change verb.
  if (pending === "any" && named) return named;

  if (named && (wantsChange || (opts.allowBareField && BARE_FIELD.test(text)))) return named;

  if (!wantsChange) return null;
  return named;
}

export function absorbParty(draft: Draft, message: string, lastAssistant = ""): Draft {
  const bits = readPartyDetails(message);
  const next: Draft = { ...draft };
  const pendingUpdate = pendingChangeField(lastAssistant);
  const askedToUpdate = pendingUpdate != null && pendingUpdate !== "any";
  const rewriting =
    DETAIL_CHANGE.test(message) || Boolean(readChangeIntent(message, { lastAssistant, allowBareField: true })) || askedToUpdate;
  if (bits.passengers !== undefined) next.passengers = bits.passengers;
  if (bits.bags !== undefined) next.bags = bits.bags;
  if (bits.small !== undefined) next.small = bits.small;
  if (bits.phone) {
    if (!next.phone || rewriting) next.phone = bits.phone;
    else {
      const stored = splitPhone(next.phone);
      if (!phoneLengthOk(stored.country || "31", stored.number)) next.phone = bits.phone;
    }
  }
  if (bits.name && (!next.name || rewriting)) next.name = bits.name;
  if (bits.email && (!next.email || rewriting)) next.email = bits.email;

  const askedLuggage = /suitcases?|small bags|koffers|kleine tassen|luggage|bagage/i.test(lastAssistant);
  if (askedLuggage && next.passengers != null) {
    const pair = message.trim().match(/^(\d{1,2})\s*(?:,|and|en)\s*(\d{1,2})\s*$/i);
    const one = message.trim().match(/^(\d{1,2})\s*$/);
    if (pair) {
      if (next.bags == null) {
        const bags = clamp(Number(pair[1]), 0, MAX_BAGS);
        if (bags !== undefined) next.bags = bags;
      }
      if (next.small == null) {
        const small = clamp(Number(pair[2]), 0, MAX_SMALL_BAGS);
        if (small !== undefined) next.small = small;
      }
    } else if (one) {
      const n = Number(one[1]);
      if (next.bags == null) {
        const bags = clamp(n, 0, MAX_BAGS);
        if (bags !== undefined) next.bags = bags;
      } else if (next.small == null) {
        const small = clamp(n, 0, MAX_SMALL_BAGS);
        if (small !== undefined) next.small = small;
      }
    }
  }
  return next;
}

const BUSINESS_ASK = /company|bedrijf|kvk|coc|chamber of commerce|kamer van koophandel/i;

/** Stores a KVK number and, when the question asked for it, a company name that was not already given. */
export function absorbBusinessDetails(draft: Draft, message: string, lastAssistant: string): Draft {
  const next: Draft = { ...draft };
  const asked = BUSINESS_ASK.test(lastAssistant);
  if (next.purpose === "business" || asked || /\b(?:kvk|coc)\b/i.test(message)) {
    const kvk = readKvk(message);
    if (kvk) next.kvk = kvk;
  }
  if (asked && !next.company) {
    const company = readCompanyName(message);
    if (company) next.company = company;
  }
  const mentionsProtection = /close protection|beveiliging|privébeveiliging/i.test(message) || askedProtection(lastAssistant);
  if (next.closeProtection === undefined && mentionsProtection) {
    const none =
      /^(?:close protection|beveiliging)\s*:\s*(?:none|geen|no|nee)\b/i.test(message) ||
      (askedProtection(lastAssistant) && /^(?:none|no|nee|geen|skip|overslaan)[.!]?\s*$/i.test(message));
    if (none) next.closeProtection = "none";
    else {
      const tier = normalizeCloseProtectionTier(message) ?? matchCloseProtectionPackage(message)?.key;
      if (tier) next.closeProtection = tier;
    }
  }
  return next;
}

function askedProtection(lastAssistant: string) {
  return /close protection|beveiliging/i.test(lastAssistant);
}

export type ConciergeProtection = CloseProtectionTierKey | "none";

const FOLLOW =
  /\b(call\s*me(?:\s*back)?|callback|ring me|quote|custom(?:\s+arrangement)?|bespoke|whatsapp|speak to (?:a |the )?(?:person|human|someone|team)|reservations team)\b/i;

export function needsFollowUp(message: string, draft: Record<string, unknown>, handoff = false): boolean {
  if (handoff || FOLLOW.test(message)) return true;
  const bits = readPartyDetails(message);
  const name = typeof draft.name === "string" && draft.name.trim();
  const email = typeof draft.email === "string" && draft.email.includes("@");
  const phone = typeof draft.phone === "string" && draft.phone.replace(/\D/g, "").length >= 8;
  const started = Boolean(name || email || phone || bits.passengers != null || bits.bags != null || bits.phone);
  if (!started) return false;
  return !name || !email || !phone;
}