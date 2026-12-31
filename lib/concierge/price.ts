import "server-only";
import type { Draft } from "@/lib/concierge/booking";
import { capacityProblem } from "@/app/[locale]/_components/booking/trip";
import type { Locale } from "@/lib/i18n/config";
import type { Dictionary } from "@/lib/i18n/types";
import { extraName, type ExtraNames } from "@/lib/pricing/extras";
import { fleetCanTowTrailer } from "@/lib/fleet/catalog";
import { draftVehiclePicks } from "@/lib/fleet/bookable";
import { priceForRequest } from "@/lib/pricing/quote";
import { receiptLineItems } from "@/lib/pricing/receipt-lines";
import { amsterdamDay, planFor } from "@/lib/payments/schedule";
import { formatCents, type Price } from "@/lib/pricing/rates";

/** The fare the concierge card shows. Amounts are already formatted, so the chat does not calculate. */
export type ChatQuote = {
  heading: string;
  exact: boolean;
  /** `divider`: the first of the 21% lines, drawn with a line above it */
  lines: { label: string; amount: string; divider?: boolean }[];
  totalLabel: string;
  total: string;
  /** Lead-time line, the same rule as the website checkout. */
  notice?: string;
};

/**
 * The same rate card the booking form stores. Null until the journey can be priced, and null when the chosen car
 * cannot take the party: a price must not be shown for a car the visitor is not allowed to book.
 */
export async function quoteDraft(draft: Draft, booking: Dictionary["booking"], names: ExtraNames, locale: Locale): Promise<ChatQuote | null> {
  if (!draft.at || !draft.from) return null;
  const hourly = draft.mode === "hourly";
  if (hourly && !draft.hours) return null;
  if (!hourly && !draft.to) return null;
  if ((!draft.vehicles || draft.vehicles.length <= 1) && draft.vehicle && draft.vehicle !== "advise") {
    const fit = capacityProblem(draft.vehicle, draft.passengers ?? 1, draft.bags ?? null);
    if (fit.passengers || fit.luggage) return null;
  }
  try {
    const picks = draftVehiclePicks(draft);
    const chosen = picks.length > 0 ? picks.map((pick) => pick.key) : draft.vehicle && draft.vehicle !== "advise" ? [draft.vehicle] : [];
    const advise = draft.vehicle === "advise" && chosen.length === 0;
    const extras = (draft.extras ?? []).filter((extra) => extra.key !== "trailer");
    if ((draft.extras ?? []).some((extra) => extra.key === "trailer") && (await fleetCanTowTrailer(chosen, advise))) {
      extras.push(...(draft.extras ?? []).filter((extra) => extra.key === "trailer"));
    }
    const price = await priceForRequest(
      {
        service: hourly ? "hourly" : draft.fromKind === "airport" || draft.toKind === "airport" ? "airport_transfer" : "point_to_point",
        collection: draft.from,
        destination: hourly ? null : draft.to,
        destinations: (draft.stops ?? []).map((stop) => stop.place),
        destinationWaits: (draft.stops ?? []).map((stop) => stop.wait),
        pickupAt: draft.at,
        durationHours: hourly ? draft.hours : null,
        passengers: draft.passengers ?? 1,
        luggage: draft.bags ?? 0,
        vehicle: draft.vehicle && draft.vehicle !== "advise" ? draft.vehicle : "advise",
        vehicles: draft.vehicles,
        extras,
        closeProtectionTier: draft.closeProtection && draft.closeProtection !== "none" ? draft.closeProtection : null,
      },
      "public",
    );
    if (!price) return null;
    return present(price, booking, names, locale, draft.at);
  } catch (error) {
    console.error("[concierge] could not price the draft", error);
    return null;
  }
}

/**
 * One-way fares for the cars on offer, once the route and pick-up time are known.
 * Amounts are already formatted. A fare that is not exact is prefixed with "From".
 */
export async function oneWayCarFares(draft: Draft, keys: readonly string[], locale: Locale, fromWord: string): Promise<Record<string, string>> {
  if (draft.mode === "hourly" || !draft.from || !draft.to || !draft.at || keys.length === 0) return {};
  const fares = await Promise.all(
    keys.map(async (key) => {
      try {
        const price = await priceForRequest(
          {
            service: draft.fromKind === "airport" || draft.toKind === "airport" ? "airport_transfer" : "point_to_point",
            collection: draft.from,
            destination: draft.to,
            destinations: (draft.stops ?? []).map((stop) => stop.place),
            destinationWaits: (draft.stops ?? []).map((stop) => stop.wait),
            pickupAt: draft.at,
            durationHours: null,
            passengers: draft.passengers ?? 1,
            luggage: draft.bags ?? 0,
            vehicle: key,
            vehicles: [{ key, count: 1 }],
          },
          "public",
        );
        if (!price || !Number.isFinite(price.total) || price.total <= 0) return null;
        const amount = formatCents(price.total, locale);
        return [key, price.exact ? amount : `${fromWord} ${amount}`] as const;
      } catch (error) {
        console.error("[concierge] could not price a car", key, error);
        return null;
      }
    }),
  );
  return Object.fromEntries(fares.filter((item): item is readonly [string, string] => Boolean(item)));
}

function present(price: Price, booking: Dictionary["booking"], names: ExtraNames, locale: Locale, pickupAt?: string): ChatQuote {
  // The same lines, in the same order, as the receipt a booking made on the website can be downloaded as
  const items = receiptLineItems(price, booking, (price.extras ?? []).map((line) => extraName(names, line))) ?? [];
  return {
    heading: booking.reviewPrice,
    exact: price.exact,
    lines: items.map((line) => ({ label: line.label, amount: formatCents(line.cents, locale), ...(line.divider ? { divider: true } : {}) })),
    totalLabel: booking.priceTotal,
    total: `${price.exact ? "" : `${booking.priceFromWord} `}${formatCents(price.total, locale)}`,
    notice: (() => {
      const plan = planFor(pickupAt, amsterdamDay(new Date()));
      if (!plan) return undefined;
      // Every plan pays in full once the booking is confirmed (the client, 30 Dec 2026)
      return booking.payNoticeFull;
    })(),
  };
}
