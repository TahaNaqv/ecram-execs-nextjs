"use client";

const DRAFT_PREFIX = "ee-booking-draft:portal:";
const EXTRA_KEYS = ["ee-portal-booking-opened"];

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
