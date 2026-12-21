/** Reads the luggage trailer form on the admin Fleet page. Pure, so it can be tested. */

export type TrailerForm = {
  availability: "available" | "unavailable" | "coming_soon";
  expected: string;
  /** Hourly, before VAT, euro cents */
  publicCents: number;
  corporateCents: number;
  /** Model keys (fleetModelKey) of the cars that have a tow bar */
  tow: string[];
};

const STATUSES = new Set(["available", "unavailable", "coming_soon"]);

/** "9", "9.00" or "9,00" euro as cents; null for anything else, nothing, or more than €1,000 an hour. */
export function euroCents(raw: string): number | null {
  const text = raw.trim().replace(/^€\s*/, "").replace(",", ".");
  if (!/^\d{1,4}(\.\d{1,2})?$/.test(text)) return null;
  const cents = Math.round(Number(text) * 100);
  return cents > 0 && cents <= 100_000 ? cents : null;
}

export function parseTrailerForm(form: { get(name: string): unknown; getAll(name: string): unknown[] }, maxExpected: number): TrailerForm | { error: string } {
  const availability = String(form.get("availability") ?? "");
  if (!STATUSES.has(availability)) return { error: "Choose available, unavailable, or coming soon." };
  const rawExpected = String(form.get("expected") ?? "").trim().replace(/\s+/g, " ");
  if (rawExpected.length > maxExpected) return { error: `Keep the expected date short (${maxExpected} characters at most).` };
  const publicCents = euroCents(String(form.get("ratePublic") ?? ""));
  const corporateCents = euroCents(String(form.get("rateCorporate") ?? ""));
  if (publicCents == null || corporateCents == null) return { error: "Enter both hourly rates in euros, for example 9.00." };
  const tow = [...new Set(form.getAll("tow").map(String).filter((id) => /^[a-z0-9_]{1,80}$/i.test(id)))];
  return { availability: availability as TrailerForm["availability"], expected: rawExpected, publicCents, corporateCents, tow };
}
