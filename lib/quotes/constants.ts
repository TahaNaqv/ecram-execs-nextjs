// Shared by the database schema, server code and client components (no server-only imports here).
export const REQUEST_STATUSES = ["new", "contacted", "quoted", "confirmed", "paid", "completed", "cancelled"] as const;
export type RequestStatus = (typeof REQUEST_STATUSES)[number];

/**
 * Lifecycle the Status menu and progress bar use: New → In discussion → Confirmed → Completed.
 * `quoted` / `paid` remain on the database enum for older rows, but are not offered as manual picks —
 * money shows through paymentStatus / the PAID badge (2 Dec 2026).
 */
export const LIFECYCLE_STATUSES = ["new", "contacted", "confirmed", "completed"] as const;
export type LifecycleStatus = (typeof LIFECYCLE_STATUSES)[number];

/** Dashboard order including legacy and cancelled (for filters / type coverage). Prefer {@link LIFECYCLE_STATUSES} for menus. */
export const ACTIVE_STATUSES = ["new", "contacted", "confirmed", "quoted", "paid", "completed", "cancelled"] as const;
export type ActiveStatus = (typeof ACTIVE_STATUSES)[number];

/**
 * Status filter tabs on the bookings list. No "Awaiting payment" (`quoted`) — those rows sit under In discussion.
 * Paid is automatic from paymentStatus (confirmed + PAID counts as Paid, not Confirmed). Cancelled is the exit state.
 */
export const LIST_FILTER_STATUSES = ["new", "contacted", "confirmed", "paid", "completed", "cancelled"] as const;

/**
 * Badge label for the header / list: reflects money when fully paid, otherwise the lifecycle status.
 * `quoted` → In discussion (Awaiting payment removed from the menu). Completed / cancelled stay as-is.
 */
export function lifecycleBadgeStatus(status: RequestStatus, fullyPaid = false): RequestStatus {
  if (status === "completed" || status === "cancelled") return status;
  if (fullyPaid || status === "paid") return "paid";
  if (status === "quoted") return "contacted";
  return status;
}

/** Statuses in which a website visitor can still write about their booking on its private page. */
export const GUEST_MESSAGEABLE: readonly RequestStatus[] = ["new", "contacted", "quoted", "confirmed", "paid"];

/**
 * Stable keys, never labels. The visitor picks a service in their own language, so the label
 * lives in the dictionaries (`services.*`) and only the key is written to the database.
 * Renaming a key is a data migration; renaming a label is a translation change.
 */
export const SERVICES = ["airport_transfer", "business_travel", "hourly", "private_occasion", "bespoke"] as const;
export type Service = (typeof SERVICES)[number];

/** Longest hourly ("as directed") booking offered in the UI, in hours. */
export const MAX_HOURLY_DURATION = 12;

/**
 * Hourly duration choices from the Settings minimum billed hours up to {@link MAX_HOURLY_DURATION}.
 * Example: minHours = 2 → [2, 3, 4, …, 12]; minHours = 4 → [4, 5, …, 12].
 */
export function hourlyDurations(minHours = 4): number[] {
  // Ceil — never round down, or a fractional minimum (e.g. 3.1) would offer 3 h and allow
  // up to ~59 minutes short of the configured floor.
  const min = Math.max(1, Math.min(MAX_HOURLY_DURATION, Math.ceil(Number(minHours)) || 4));
  return Array.from({ length: MAX_HOURLY_DURATION - min + 1 }, (_, i) => min + i);
}

/**
 * Default list when Settings are not available yet (matches {@link DEFAULT_BOOKING_RULES.minHours}).
 * Prefer {@link hourlyDurations} with the live `minHours` from Booking rules.
 */
export const HOURLY_DURATIONS: readonly number[] = hourlyDurations(4);

/** The English labels this column held before the keys existed, for the one-off migration. */
export const LEGACY_SERVICE_LABELS: Record<string, Service> = {
  "Airport transfer": "airport_transfer",
  "Business travel": "business_travel",
  "Hourly / as directed": "hourly",
  "Private occasion": "private_occasion",
  "Bespoke programme": "bespoke",
};

/**
 * Turns a stored key into a label. Falls back to the raw value so an unrecognised key still
 * shows something in the admin rather than rendering blank.
 */
export const serviceLabel = (service: string, labels: Record<string, string>) => labels[service] ?? service;

/** Stable keys for the bespoke inquiry form; labels live in the dictionaries (`bespokeSection.*`). */
export const VEHICLE_CLASSES = ["executive_sedan", "executive_suv", "mixed_fleet", "advise"] as const;
export type VehicleClass = (typeof VEHICLE_CLASSES)[number];

/**
 * Calling codes offered in the quote form's phone field, the Netherlands first (it is the default). One entry per
 * code, so the select always shows the right one; where several countries share a code the best-known is listed.
 * The format is [digits without "+", ISO country code].
 */
export const COUNTRY_CODES = [
  ["31", "NL"], ["32", "BE"], ["49", "DE"], ["33", "FR"], ["44", "GB"], ["41", "CH"], ["43", "AT"], ["34", "ES"],
  ["39", "IT"], ["352", "LU"], ["351", "PT"], ["353", "IE"], ["45", "DK"], ["46", "SE"], ["47", "NO"], ["358", "FI"],
  ["354", "IS"], ["48", "PL"], ["420", "CZ"], ["421", "SK"], ["36", "HU"], ["40", "RO"], ["359", "BG"], ["30", "GR"],
  ["385", "HR"], ["386", "SI"], ["381", "RS"], ["372", "EE"], ["371", "LV"], ["370", "LT"], ["380", "UA"], ["7", "RU"],
  ["90", "TR"], ["357", "CY"], ["356", "MT"], ["971", "AE"], ["966", "SA"], ["974", "QA"], ["965", "KW"], ["973", "BH"],
  ["968", "OM"], ["972", "IL"], ["962", "JO"], ["961", "LB"], ["20", "EG"], ["212", "MA"], ["27", "ZA"], ["234", "NG"],
  ["254", "KE"], ["1", "US"], ["52", "MX"], ["55", "BR"], ["54", "AR"], ["57", "CO"], ["56", "CL"], ["91", "IN"],
  ["92", "PK"], ["86", "CN"], ["852", "HK"], ["81", "JP"], ["82", "KR"], ["65", "SG"], ["60", "MY"], ["66", "TH"],
  ["62", "ID"], ["63", "PH"], ["84", "VN"], ["61", "AU"], ["64", "NZ"],
] as const;

export const CONTACT_PREFERENCES = ["phone", "whatsapp"] as const;
export type ContactPreference = (typeof CONTACT_PREFERENCES)[number];
