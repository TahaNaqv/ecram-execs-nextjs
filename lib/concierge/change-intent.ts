/**
 * Detect whether a visitor message is an explicit contact/trip edit, versus a normal booking answer.
 * Pure helpers shared by the concierge route and unit tests (no path aliases).
 */

export type ChangeField = "email" | "name" | "phone" | "from" | "to" | "at" | "passengers" | "bags";

/** Explicit edit/correction wording — not ordinary booking answers that happen to include a phone or email. */
const DETAIL_CHANGE =
  /\b(change|chang(?:ing|ed)|update|updating|edit|editing|correct|replace|replacing|actually|wrong|incorrect|wijzig(?:en|ing)?|verander(?:en|ing)?|aanpassen|corrigeer(?:en)?|eigenlijk)\b/i;

const EXPLICIT_CONTACT_EDIT =
  /\b(?:(?:change|update|edit|correct|replace)\s+(?:my\s+)?(?:e-?mail|name|phone|mobile|number|naam|telefoon)|(?:wrong|incorrect)\s+(?:e-?mail|name|phone|number|naam)|actually\s+(?:my\s+)?(?:e-?mail|name|phone|naam|telefoon)|(?:wijzig|verander|corrigeer)\s+mijn|(?:mijn\s+nieuwe)\s+(?:e-?mail|naam|nummer|telefoon))\b/i;

/** Assistant just asked which field to edit, or prompted for a replacement value of one field. */
const ASKED_WHAT_TO_CHANGE =
  /\b(what would you like to change|what should i change|wat wilt u (graag )?wijzigen|wat moet ik (nog )?wijzigen|tell me (here )?if you would like to change)\b/i;

const BARE_FIELD =
  /^(?:(?:my|the|het|mijn|de)\s+)?(?:e-?mail(?:\s+address)?|mailadres|(?:full\s+)?name|naam|phone|mobile(?:\s+number)?|telefoon(?:nummer)?|mobiel(?:e)?(?:\s+nummer)?|pick[\s-]?up|drop[\s-]?off|destination|bestemming|date|time|datum|tijd|passengers?|guests?|passagiers?|bags?|luggage|suitcases?|koffers?|bagage)\s*[.?!]?\s*$/i;

/**
 * Which field the previous assistant turn is waiting for a *replacement* value for.
 * First-time booking prompts ("share your mobile number…") must not match — only "new …" / edit prompts.
 */
export function pendingChangeField(lastAssistant: string): ChangeField | "any" | null {
  const text = lastAssistant.trim();
  if (!text) return null;
  if (/\b(?:what is the new e-?mail|new e-?mail|nieuwe e-?mail|het nieuwe e-?mailadres)\b/i.test(text)) return "email";
  if (/\b(?:what is the new (?:full )?name|new (?:full )?name|nieuwe (?:volledige )?naam)\b/i.test(text)) return "name";
  if (/\b(?:what is the new mobile|new mobile|nieuw(?:e)? (?:mobiele )?nummer|het nieuwe mobiele nummer)\b/i.test(text)) return "phone";
  if (/\b(?:how many passengers should i set|hoeveel passagiers moet ik instellen)\b/i.test(text)) return "passengers";
  if (/\b(?:how many (?:large )?bags should i set|bags should i set|hoeveel (?:grote )?koffers|kleine tassen moet ik)\b/i.test(text)) return "bags";
  if (/\b(?:please choose the new pick-?up|kies hieronder het nieuwe ophaalpunt)\b/i.test(text)) return "from";
  if (/\b(?:please choose the new drop-?off|kies hieronder het nieuwe afzetpunt)\b/i.test(text)) return "to";
  if (/\b(?:please choose the new pick-?up date|kies hieronder de nieuwe ophaaldatum)\b/i.test(text)) return "at";
  if (ASKED_WHAT_TO_CHANGE.test(text)) return "any";
  return null;
}

/** True when the visitor is clearly asking to correct a stored contact or trip field. */
export function hasExplicitEditCue(message: string): boolean {
  return DETAIL_CHANGE.test(message) || EXPLICIT_CONTACT_EDIT.test(message);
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
  const wantsChange = hasExplicitEditCue(text);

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

const LOCATION_ASK =
  /would you like to change the pick-?up location \(from\) or the drop-?off location \(to\)|wilt u het ophaalpunt \(from\) of het afzetpunt \(to\) wijzigen/i

const SELECTOR_OR_LOCATION =
  /\b(?:(?:give|show|open|send)\s+(?:me\s+)?(?:the\s+)?(?:location\s+)?selector|location\s+selector|change\s+(?:the\s+)?(?:location|place|address)|(?:another|different|other)\s+(?:location|place|address)|wijzig\s+(?:de\s+)?(?:locatie|plaats)|andere\s+(?:locatie|plaats)|selector)\b/i;

const PICKUP_CHOICE =
  /^(?:pick-?up(?:\s*\(from\))?|from|ophalen(?:\s*\(from\))?|ophaalpunt)\s*[.?!]?\s*$/i;

const DROPOFF_CHOICE =
  /^(?:drop-?off(?:\s*\(to\))?|to|destination|afzetten(?:\s*\(to\))?|afzetpunt|bestemming)\s*[.?!]?\s*$/i;

/**
 * A request to change a location through the verified selector.
 * "ask" means the visitor did not say whether they mean pick-up or drop-off.
 */
export function readLocationEdit(message: string, lastAssistant = ""): "from" | "to" | "ask" | null {
  const text = message.trim();
  if (!text) return null;

  if (LOCATION_ASK.test(lastAssistant)) {
    if (PICKUP_CHOICE.test(text)) return "from";
    if (DROPOFF_CHOICE.test(text)) return "to";
  }

  const namedPickup = /\b(?:pick[\s-]?ups?|collections?|ophalen|ophalpunt|pick[\s-]?up point)\b/i.test(text);
  const namedDropoff = /\b(?:drop[\s-]?offs?|destinations?|afzetten|afzetpunt|bestemming)\b/i.test(text);
  const wantsSelector = SELECTOR_OR_LOCATION.test(text) || (hasExplicitEditCue(text) && /\b(?:location|place|address|locatie|plaats|adres)\b/i.test(text));

  if (namedPickup && (wantsSelector || hasExplicitEditCue(text) || LOCATION_ASK.test(lastAssistant))) return "from";
  if (namedDropoff && (wantsSelector || hasExplicitEditCue(text) || LOCATION_ASK.test(lastAssistant))) return "to";
  if (wantsSelector) return "ask";
  return null;
}
