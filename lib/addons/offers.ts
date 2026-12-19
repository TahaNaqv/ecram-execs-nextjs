import "server-only";
import { asc } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { EXTRA_KEYS, TRAILER_KEY, type ExtraKey } from "@/lib/pricing/extras";

export type AddonAvailability = "available" | "unavailable" | "coming_soon";

export type AddonOffer = {
  key: string;
  name: string;
  availability: AddonAvailability;
  expected: string | null;
  bookable: boolean;
};

function asAvailability(value: string | null | undefined): AddonAvailability {
  if (value === "unavailable" || value === "coming_soon") return value;
  return "available";
}

/** Every add-on row, including the luggage trailer. */
export async function readAddonOffers(): Promise<AddonOffer[]> {
  try {
    const rows = await db
      .select({
        key: schema.addons.key,
        name: schema.addons.name,
        availability: schema.addons.availability,
        expected: schema.addons.comingSoonExpected,
      })
      .from(schema.addons)
      .orderBy(asc(schema.addons.name));
    return rows.map((row) => {
      const availability = asAvailability(row.availability);
      return {
        key: row.key,
        name: row.name,
        availability,
        expected: availability === "coming_soon" ? row.expected : null,
        bookable: availability === "available",
      };
    });
  } catch (error) {
    console.error("[addons] add-on availability could not be read", error);
    return [];
  }
}

export async function addonOffer(key: string): Promise<AddonOffer | null> {
  const offers = await readAddonOffers();
  return offers.find((offer) => offer.key === key) ?? null;
}

/** Keys a booking or the concierge may still add. Missing rows are treated as unavailable. */
export async function bookableAddonKeys(): Promise<Set<string>> {
  const offers = await readAddonOffers();
  return new Set(offers.filter((offer) => offer.bookable && (EXTRA_KEYS as readonly string[]).includes(offer.key)).map((offer) => offer.key));
}

export function addonIsBookable(offers: readonly AddonOffer[], key: string): boolean {
  return offers.some((offer) => offer.key === key && offer.bookable);
}

export function trailerFromOffers(offers: readonly AddonOffer[]): {
  name: string;
  soon: boolean;
  expected: string | null;
  available: boolean;
} {
  const trailer = offers.find((offer) => offer.key === TRAILER_KEY);
  if (!trailer) return { name: "Luggage trailer", soon: false, expected: null, available: false };
  return {
    name: trailer.name,
    soon: trailer.availability === "coming_soon",
    expected: trailer.expected,
    available: trailer.bookable,
  };
}

export function isKnownExtraKey(key: string): key is ExtraKey {
  return (EXTRA_KEYS as readonly string[]).includes(key);
}

/** Add-on keys on a booking that are missing, unavailable, or coming soon. */
export async function unavailableExtraKeys(extras: readonly { key: string }[] | null | undefined): Promise<string[]> {
  if (!extras?.length) return [];
  const open = await bookableAddonKeys();
  return [...new Set(extras.map((extra) => extra.key).filter((key) => !open.has(key)))];
}
