import { interpolate } from "@/lib/i18n/interpolate";
import { bagCapacity, type Amenity, type FleetVehicle, type OfferedVehicle } from "./vehicles";

export type PublicFleetLabels = {
  passengers: string;
  passengersValue: string;
  range: string;
  rangeValue: string;
  luggage: string;
  luggageBagsOne: string;
  luggageBags: string;
  features: string;
  duration: string;
  durationRange: string;
  durationMin: string;
  durationMax: string;
};

/** Specification rows for a public fleet card. Saved vehicle fields win over the printed catalogue. */
export function publicFleetRows(
  offer: OfferedVehicle,
  vehicle: FleetVehicle | undefined,
  labels: PublicFleetLabels,
  locale: "en" | "nl",
  amenityLabel: (amenity: Amenity) => string,
): [string, string][] {
  const specs = vehicle?.specs;
  const rows: [string, string][] = [];
  const passengers = offer.seats ?? specs?.passengers ?? null;
  if (passengers) rows.push([labels.passengers, interpolate(labels.passengersValue, { count: passengers })]);

  const rangeText = offer.electricRange?.trim() || "";
  const rangeKm = offer.rangeKm && offer.rangeKm > 0 ? offer.rangeKm : specs && specs.rangeKm > 0 ? specs.rangeKm : 0;
  const rangeStandard = specs?.rangeStandard ?? "WLTP";
  if (rangeText) rows.push([labels.range, rangeText]);
  else if (rangeKm > 0 && (vehicle?.drivetrain ?? "bev") !== "ice") {
    rows.push([
      labels.range,
      interpolate(labels.rangeValue, {
        km: rangeKm.toLocaleString(locale === "nl" ? "nl-NL" : "en-GB"),
        standard: rangeStandard,
      }),
    ]);
  }

  if (offer.minBookingHours != null && offer.maxBookingHours != null) {
    rows.push([labels.duration, interpolate(labels.durationRange, { min: offer.minBookingHours, max: offer.maxBookingHours })]);
  } else if (offer.minBookingHours != null) {
    rows.push([labels.duration, interpolate(labels.durationMin, { min: offer.minBookingHours })]);
  } else if (offer.maxBookingHours != null) {
    rows.push([labels.duration, interpolate(labels.durationMax, { max: offer.maxBookingHours })]);
  }

  const luggageText = offer.luggageDescription?.trim() || "";
  const printedBags = vehicle ? bagCapacity(vehicle) : null;
  const bagsOverridden = offer.bags != null && printedBags != null && offer.bags !== printedBags;
  if (luggageText) rows.push([labels.luggage, luggageText]);
  else if (bagsOverridden && offer.bags != null) {
    rows.push([labels.luggage, offer.bags === 1 ? labels.luggageBagsOne : interpolate(labels.luggageBags, { count: offer.bags })]);
  } else if (specs?.luggage) rows.push([labels.luggage, specs.luggage[locale]]);
  else if (offer.bags) rows.push([labels.luggage, offer.bags === 1 ? labels.luggageBagsOne : interpolate(labels.luggageBags, { count: offer.bags })]);

  const luxury = offer.luxuryFeatures?.trim() || offer.amenities?.filter(Boolean).join(", ") || "";
  if (luxury) rows.push([labels.features, luxury]);
  else if (specs && specs.amenities.length > 0) rows.push([labels.features, specs.amenities.map(amenityLabel).join(", ")]);
  else if (specs?.highlights?.[locale]?.length) rows.push([labels.features, specs.highlights[locale].join(", ")]);

  return rows;
}
