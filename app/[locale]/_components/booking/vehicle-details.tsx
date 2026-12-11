"use client";

import { useEffect, useRef } from "react";
import { displayVehicleName, MAX_GALLERY_IMAGES, type Amenity, type FleetVehicle } from "@/lib/fleet/vehicles";
import { interpolate } from "@/lib/i18n/interpolate";
import type { Locale } from "@/lib/i18n/config";
import { VehicleGallery } from "../vehicle-gallery";

export type FleetDictionary = Record<string, string>;

const AMENITY_KEY = {
  executive_seating: "amenityExecutiveSeating",
  in_car_screens: "amenityInCarScreens",
  entertainment: "amenityEntertainment",
  climate_control: "amenityClimateControl",
  refreshments: "amenityRefreshments",
} as const satisfies Record<Amenity, string>;

function featureLines(vehicle: FleetVehicle, t: FleetDictionary, locale: Locale): string[] {
  const specs = vehicle.specs;
  const highlights = specs?.highlights?.[locale]?.map((item) => item.trim()).filter(Boolean) ?? [];
  if (highlights.length > 0) return highlights;
  return (specs?.amenities ?? []).map((amenity) => t[AMENITY_KEY[amenity]]).filter(Boolean);
}

function savedSentence(value: string | null | undefined): string {
  return value?.trim() ?? "";
}

function durationAnswer(vehicle: FleetVehicle, t: FleetDictionary): string {
  const min = vehicle.detail?.minBookingHours;
  const max = vehicle.detail?.maxBookingHours;
  if (min != null && max != null) return interpolate(t.qaDurationCustom, { min, max });
  if (min != null) return interpolate(t.qaDurationMin, { min });
  if (max != null) return interpolate(t.qaDurationMax, { max });
  return t.qaDurationA;
}

/** The five questions every car answers. A missing figure uses the empty-state line instead of hiding the row. */
export function questionsFor(vehicle: FleetVehicle, t: FleetDictionary, locale: Locale): [question: string, answer: string][] {
  const specs = vehicle.specs;
  const passengers = specs?.passengers ?? 0;
  const features = featureLines(vehicle, t, locale);
  const rangeText = savedSentence(vehicle.detail?.electricRange);
  const luxuryText = savedSentence(vehicle.detail?.luxuryFeatures);
  const luggageText = savedSentence(vehicle.detail?.luggageDescription) || specs?.luggage?.[locale]?.trim() || "";
  const rangeAnswer = rangeText
    ? rangeText
    : specs && vehicle.drivetrain !== "ice" && specs.rangeKm > 0
      ? interpolate(t.qaRangeA, { km: specs.rangeKm, standard: specs.rangeStandard })
      : t.qaRangeEmpty;
  const featureAnswer = luxuryText
    ? luxuryText.endsWith(".")
      ? luxuryText
      : interpolate(t.qaFeaturesA, { list: luxuryText })
    : features.length > 0
      ? interpolate(t.qaFeaturesA, { list: features.join(", ") })
      : t.qaFeaturesEmpty;
  return [
    [t.qaPassengersQ, passengers > 0 ? interpolate(t.qaPassengersA, { count: passengers }) : t.qaPassengersEmpty],
    [t.qaRangeQ, rangeAnswer],
    [t.qaDurationQ, durationAnswer(vehicle, t)],
    [t.qaFeaturesQ, featureAnswer],
    [t.qaLuggageQ, luggageText || t.qaLuggageEmpty],
  ];
}

/**
 * Photos and answers for one car, in a modal dialog (focus stays inside it; Escape and the backdrop close it).
 * Opened from the car step's cards; `vehicle` null means closed.
 */
export function VehicleDetails({ vehicle, onClose, fleetDict: t, locale, closeLabel }: {
  vehicle: FleetVehicle | null;
  onClose: () => void;
  fleetDict: FleetDictionary;
  locale: Locale;
  closeLabel: string;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = dialog.current;
    if (!d) return;
    if (vehicle && !d.open) d.showModal();
    if (!vehicle && d.open) d.close();
  }, [vehicle]);

  return (
    <dialog
      ref={dialog}
      onCancel={(event) => {
        if (document.body.hasAttribute("data-photo-viewer")) event.preventDefault();
      }}
      onClose={(event) => {
        if (event.target !== event.currentTarget) return;
        // Closing the enlarged photo must leave this FAQ open. If the browser closed it anyway, open it again.
        if (document.body.hasAttribute("data-photo-viewer")) {
          const node = event.currentTarget;
          const restore = () => {
            const photo = document.querySelector("[data-vehicle-lightbox]");
            if (photo instanceof HTMLDialogElement && photo.open) {
              photo.addEventListener("close", restore, { once: true });
              return;
            }
            if (node instanceof HTMLDialogElement && !node.open) node.showModal();
          };
          queueMicrotask(restore);
          return;
        }
        onClose();
      }}
      onClick={(event) => {
        if (document.body.hasAttribute("data-photo-viewer")) return;
        if (event.target === dialog.current) dialog.current?.close();
      }}
      aria-label={vehicle?.name}
      className="m-auto max-h-[calc(100dvh-24px)] w-[min(960px,calc(100vw-24px))] max-w-none overflow-y-auto overscroll-contain rounded-3xl border-0 bg-white p-0 text-ink-950 shadow-2xl backdrop:bg-black/60 backdrop:backdrop-blur-sm"
    >
      {vehicle && (
        <div className="relative flex flex-col gap-8 p-6 md:flex-row md:p-10">
          {/* Close sits in the card padding, clear of the photo and the card's rounded corner. */}
          <button
            type="button"
            onClick={(event) => {
              event.stopPropagation();
              if (document.body.hasAttribute("data-photo-viewer")) return;
              dialog.current?.close();
            }}
            aria-label={closeLabel}
            className="absolute top-3 right-3 z-30 grid size-8 cursor-pointer place-items-center rounded-full border border-solid border-[#d5dbe8] bg-[#ffffff] text-[#10224f] shadow-md transition-colors hover:bg-[#e8eeff]"
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
              <path d="M6 6l12 12M18 6L6 18" />
            </svg>
          </button>

          {/* Left Column: Image Gallery & Title. The extra top space keeps the photo below the close button on a phone. */}
          <div className="w-full shrink-0 pt-8 md:w-[380px] md:pt-0">
            <div className="relative aspect-[16/10] w-full overflow-hidden rounded-2xl shadow-md">
              <VehicleGallery
                name={displayVehicleName(vehicle.name)}
                images={vehicle.images.slice(0, MAX_GALLERY_IMAGES)}
                alt={interpolate(t.imageAlt ?? "{name}", { name: displayVehicleName(vehicle.name) })}
                copy={{
                  label: t.galleryLabel,
                  prev: t.galleryPrev,
                  next: t.galleryNext,
                  enlarge: t.galleryEnlarge,
                  close: t.galleryClose,
                  counter: t.galleryCounter,
                  lightbox: t.galleryLightbox,
                }}
              />
            </div>
            <h3 className="m-0 mt-4 font-serif text-[26px] font-normal tracking-tight text-ink-950">{displayVehicleName(vehicle.name)}</h3>
          </div>

          {/* Right Column: Individual padded and rounded card borders with smaller fonts */}
          <div className="flex min-w-0 flex-1 flex-col justify-center gap-3 md:pt-2">
            {questionsFor(vehicle, t, locale).map(([question, answer]) => (
              <details key={question} name="vehicle-questions" className="group rounded-xl border border-solid border-ink-225 bg-white p-3.5 transition-all hover:border-ink-400">
                <summary className="flex cursor-pointer list-none items-center justify-between gap-4 text-[13.5px] font-medium text-ink-900 transition-colors hover:text-ink-950 [&::-webkit-details-marker]:hidden">
                  <span className="pr-2">{question}</span>
                  <svg className="shrink-0 text-ink-500 transition-transform duration-300 group-open:rotate-45" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
                    <path d="M12 5v14M5 12h14" />
                  </svg>
                </summary>
                <p className="m-0 pt-2.5 pr-4 text-[12.5px] leading-relaxed text-ink-600 border-t border-ink-100 mt-2.5">{answer}</p>
              </details>
            ))}
          </div>
        </div>
      )}
    </dialog>
  );
}