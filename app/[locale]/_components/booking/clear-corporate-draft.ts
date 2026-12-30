"use client";

const DRAFT_PREFIX = "ee-booking-draft:";
const SESSION_KEY = "ee-portal-booking-session";
const EXTRA_KEYS = ["ee-portal-booking-opened", "ee-bookings-sent", SESSION_KEY];

let writesPaused = false;

function clearStore(store: Storage) {
  const keys: string[] = [];
  for (let i = 0; i < store.length; i++) {
    const key = store.key(i);
    if (key?.startsWith(DRAFT_PREFIX) || (key && EXTRA_KEYS.includes(key))) keys.push(key);
  }
  for (const key of keys) store.removeItem(key);
}

/** Drop every persisted corporate booking draft so the next sign-in starts at Journey. */
export function clearCorporateBookingState() {
  try {
    clearStore(sessionStorage);
  } catch {
    // storage blocked
  }
  try {
    clearStore(localStorage);
  } catch {
    // storage blocked
  }
}

/** Stop the open booking form from writing its draft back while sign-out is in progress. */
export function pauseCorporateBookingWrites() {
  writesPaused = true;
}

export function resumeCorporateBookingWrites() {
  writesPaused = false;
}

export function corporateBookingWritesPaused() {
  return writesPaused;
}

/**
 * Keep an unfinished booking only for the sign-in that started it.
 * A later login gets a new session key, so the previous draft is discarded.
 */
export function corporateDraftBelongsToSession(sessionKey: string) {
  if (!sessionKey) return false;
  try {
    const previous = sessionStorage.getItem(SESSION_KEY);
    return !previous || previous === sessionKey;
  } catch {
    return true;
  }
}

export function bindCorporateBookingSession(sessionKey: string) {
  if (!sessionKey) return;
  try {
    const previous = sessionStorage.getItem(SESSION_KEY);
    if (previous && previous !== sessionKey) clearCorporateBookingState();
    sessionStorage.setItem(SESSION_KEY, sessionKey);
  } catch {
    // storage blocked
  }
}
