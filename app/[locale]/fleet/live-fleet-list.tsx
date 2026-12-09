"use client";

import { useEffect, useState } from "react";
import type { Dictionary } from "@/lib/i18n/get-dictionary";
import { interpolate } from "@/lib/i18n/interpolate";
import { MAX_GALLERY_IMAGES, normalizeVehicleKey, type OfferedVehicle } from "@/lib/fleet/vehicles";
import { TRAILER_KEY } from "@/lib/pricing/extras";
import { VehicleGallery } from "../_components/vehicle-gallery";

export type FleetRow = [label: string, value: string];

export type FleetCardData = {
  key: string;
  name: string;
  images: string[];
  rows: FleetRow[];
  pending?: boolean;
  expected?: string;
  note?: string;
  alt?: string;
};

type RatesPayload = {
  vehicles?: OfferedVehicle[];
  comingSoon?: Record<string, string>;
};

function Availability({
  expected,
  comingSoonLabel,
  t,
}: {
  expected?: string;
  comingSoonLabel: string;
  t: Dictionary["fleetPage"];
}) {
  const soon = Boolean(expected);
  return (
    <span
      className={`inline-flex items-center gap-2 rounded-full border px-3.5 py-1.5 text-[12.5px] font-medium tracking-[0.04em] ${
        soon ? "border-red-500/45 bg-red-500/12 text-red-300" : "border-emerald-500/45 bg-emerald-500/12 text-emerald-300"
      }`}
    >
      <span aria-hidden="true" className={`size-2 rounded-full ${soon ? "bg-red-400" : "bg-emerald-400"}`} />
      {soon ? `${comingSoonLabel} · ${interpolate(t.expected, { when: expected! })}` : t.availableNow}
    </span>
  );
}

function VehicleCard({
  card,
  index,
  fleetPage,
  fleetSection,
  comingSoonLabel,
}: {
  card: FleetCardData;
  index: number;
  fleetPage: Dictionary["fleetPage"];
  fleetSection: Dictionary["fleetSection"];
  comingSoonLabel: string;
}) {
  const headingId = `vehicle-${index}`;
  const isSoon = Boolean(card.expected);
  return (
    <article
      aria-labelledby={headingId}
      className={`grid overflow-hidden rounded-2xl border border-ink-800 bg-ink-900 shadow-sm ${
        card.images.length > 0 ? "md:grid-cols-[minmax(0,1.25fr)_minmax(0,1fr)] md:items-center" : ""
      }`}
    >
      {card.images.length > 0 && (
        <div className="p-3 sm:p-4 md:p-5">
          <div
            className={`relative aspect-[16/10] w-full overflow-hidden rounded-xl border border-ink-800/80 bg-ink-850 [&_img]:h-full [&_img]:w-full [&_img]:object-cover ${
              isSoon ? "[&_img]:opacity-75 [&_img]:grayscale-[25%]" : ""
            }`}
          >
            <VehicleGallery
              name={card.name}
              images={card.images}
              alt={card.alt ?? interpolate(fleetSection.imageAlt, { name: card.name })}
              sizes="(max-width: 768px) 100vw, 55vw"
              copy={{
                label: fleetSection.galleryLabel,
                prev: fleetSection.galleryPrev,
                next: fleetSection.galleryNext,
                enlarge: fleetSection.galleryEnlarge,
                close: fleetSection.galleryClose,
                counter: fleetSection.galleryCounter,
                lightbox: fleetSection.galleryLightbox,
              }}
            />
          </div>
        </div>
      )}

      <div className="flex min-w-0 flex-col gap-3.5 p-5 md:py-6 md:pr-7 md:pl-2">
        <h2 id={headingId} className="m-0 font-serif text-[24px] leading-[1.12] font-light text-white md:text-[26px]">
          {card.name}
        </h2>
        {card.note && <p className="m-0 -mt-1.5 text-[13px] font-light text-ink-400">{card.note}</p>}

        {(card.rows.length > 0 || card.pending) && (
          <div className="flex flex-col gap-1.5">
            <span className="font-display text-[11px] tracking-[0.28em] text-ink-450 uppercase">{fleetPage.specsLabel}</span>
            {card.rows.length > 0 ? (
              <dl className="m-0 flex flex-col">
                {card.rows.map(([label, value]) => (
                  <div
                    key={label}
                    className="grid grid-cols-[minmax(0,8.5rem)_minmax(0,1fr)] gap-3 border-t border-ink-800/80 py-1.5 text-[13px] last:border-b"
                  >
                    <dt className="text-ink-450">{label}</dt>
                    <dd className="m-0 text-ink-150">{value}</dd>
                  </div>
                ))}
              </dl>
            ) : (
              <p className="m-0 border-y border-ink-800/80 py-2 text-[13px] font-light text-ink-400">{fleetPage.specsPending}</p>
            )}
          </div>
        )}

        <div className="mt-1 flex flex-col gap-1.5 pt-1">
          <span className="font-display text-[11px] tracking-[0.28em] text-ink-450 uppercase">{fleetPage.availabilityLabel}</span>
          <div>
            <Availability expected={card.expected} comingSoonLabel={comingSoonLabel} t={fleetPage} />
          </div>
        </div>
      </div>
    </article>
  );
}

/**
 * Renders the SSR-fetched fleet cards and keeps Coming soon / expected availability synced with /api/vehicles/rates
 * on mount and tab focus so admin toggles take effect immediately even on already-open or router-cached tabs.
 */
export function LiveFleetList({
  initialCards,
  initialSoon,
  fleetPage,
  fleetSection,
  comingSoonLabel,
}: {
  initialCards: FleetCardData[];
  initialSoon: Record<string, string>;
  fleetPage: Dictionary["fleetPage"];
  fleetSection: Dictionary["fleetSection"];
  comingSoonLabel: string;
}) {
  const [live, setLive] = useState<{
    comingSoon?: Record<string, string>;
    vehicles?: OfferedVehicle[];
  } | null>(null);

  useEffect(() => {
    let active = true;
    let currentController: AbortController | null = null;

    const refresh = () => {
      currentController?.abort();
      const controller = new AbortController();
      currentController = controller;
      fetch("/api/vehicles/rates", { cache: "no-store", signal: controller.signal })
        .then((response) => (response.ok ? response.json() : null))
        .then((data: RatesPayload | null) => {
          if (!active || !data) return;
          setLive((prev) => ({
            comingSoon:
              data.comingSoon && typeof data.comingSoon === "object" && !Array.isArray(data.comingSoon)
                ? data.comingSoon
                : prev?.comingSoon,
            vehicles: Array.isArray(data.vehicles) ? data.vehicles : prev?.vehicles,
          }));
        })
        .catch(() => {});
    };

    refresh();

    const onFocus = () => refresh();
    const onVisibility = () => {
      if (document.visibilityState === "visible") refresh();
    };
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      active = false;
      currentController?.abort();
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, []);

  const soonMap = live?.comingSoon ?? initialSoon;
  const liveByKey = new Map<string, OfferedVehicle>();
  for (const offer of live?.vehicles ?? []) {
    liveByKey.set(offer.key, offer);
    const normalized = normalizeVehicleKey(offer.key);
    if (normalized) liveByKey.set(normalized, offer);
  }

  const cards = initialCards.map((card) => {
    if (card.key === TRAILER_KEY) return card;
    const normalized = normalizeVehicleKey(card.key);
    const liveOffer = liveByKey.get(card.key) ?? (normalized ? liveByKey.get(normalized) : undefined);
    const liveExpected =
      soonMap[card.key] ??
      (normalized ? soonMap[normalized] : undefined) ??
      (live ? (liveOffer?.expected ?? undefined) : card.expected);
    return {
      ...card,
      name: liveOffer?.name || card.name,
      images: liveOffer?.images && liveOffer.images.length > 0 ? liveOffer.images.slice(0, MAX_GALLERY_IMAGES) : card.images,
      expected: liveExpected || undefined,
    };
  });

  return (
    <ol role="list" className="m-0 flex list-none flex-col gap-8 p-0 md:gap-10">
      {cards.map((card, i) => (
        <li key={card.key}>
          <VehicleCard
            card={card}
            index={i}
            fleetPage={fleetPage}
            fleetSection={fleetSection}
            comingSoonLabel={comingSoonLabel}
          />
        </li>
      ))}
    </ol>
  );
}
