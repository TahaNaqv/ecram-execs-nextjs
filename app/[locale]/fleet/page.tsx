import type { Metadata } from "next";
import { Suspense } from "react";
import { PUBLIC_LOCALES } from "@/lib/i18n/config";
import { currentLocale, getDict, type Dictionary } from "@/lib/i18n/get-dictionary";
import { interpolate } from "@/lib/i18n/interpolate";
import { localizedPath, unprefixedPath } from "@/lib/i18n/pathnames";
import { bookableFleet, comingSoon } from "@/lib/fleet/catalog";
import { MAX_GALLERY_IMAGES, UPCOMING, vehicleByKey, type Amenity, type FleetVehicle, type OfferedVehicle } from "@/lib/fleet/vehicles";
import { TRAILER_GALLERY, TRAILER_KEY } from "@/lib/pricing/extras";
import { SiteFooter, SiteHeader } from "../_components/sections";
import { VehicleGallery } from "../_components/vehicle-gallery";

/**
 * The fleet on a page of its own (the client, 22 Nov 2026): a photo, the specs and the availability of every vehicle,
 * so visitors can see the cars without starting a booking. Deliberately no prices and no booking buttons.
 *
 * The cars are the booking form's own list (lib/fleet/catalog.ts): the printed fleet with any photos an admin has
 * uploaded, plus cars listed in the admin. Specs come only from lib/fleet/vehicles.ts, so a car without confirmed
 * figures shows just what the admin entered. The list read is the booking form's own cached one (tag "fleet"), so an
 * admin edit refreshes both. It is not wrapped in a second "use cache": that would await the shared read from inside
 * another cache, which Next refuses.
 */

const AMENITY_KEY = {
  executive_seating: "amenityExecutiveSeating",
  in_car_screens: "amenityInCarScreens",
  entertainment: "amenityEntertainment",
  climate_control: "amenityClimateControl",
  refreshments: "amenityRefreshments",
} as const satisfies Record<Amenity, keyof Dictionary["fleetSection"]>;

type Row = [label: string, value: string];

/**
 * The same rows for every car: passengers, range, luggage and the comfort features. No prices (see the note above), so
 * the eSprinter, the one car with hourly rates, reads like the rest (the client, 27 Nov 2026).
 */
function specRows(offer: OfferedVehicle, vehicle: FleetVehicle | undefined, d: Dictionary, locale: "en" | "nl"): Row[] {
  const t = d.fleetPage;
  const specs = vehicle?.specs;
  const rows: Row[] = [];
  const passengers = specs?.passengers ?? offer.seats;
  if (passengers) rows.push([t.passengers, interpolate(t.passengersValue, { count: passengers })]);
  if (specs && vehicle?.drivetrain !== "ice" && specs.rangeKm > 0) {
    rows.push([t.range, interpolate(t.rangeValue, { km: specs.rangeKm.toLocaleString(locale === "nl" ? "nl-NL" : "en-GB"), standard: specs.rangeStandard })]);
  }
  if (specs?.luggage) rows.push([t.luggage, specs.luggage[locale]]);
  else if (offer.bags) rows.push([t.luggage, offer.bags === 1 ? t.luggageBagsOne : interpolate(t.luggageBags, { count: offer.bags })]);
  if (specs && specs.amenities.length > 0) {
    rows.push([t.features, specs.amenities.map((a) => d.fleetSection[AMENITY_KEY[a]]).join(", ")]);
  }
  return rows;
}

function Availability({ expected, t }: { expected?: string; t: Dictionary["fleetPage"] }) {
  const soon = Boolean(expected);
  return (
    <span
      className={`inline-flex items-center gap-2 rounded-full border px-3.5 py-1.5 text-[12.5px] font-medium tracking-[0.04em] ${
        soon ? "border-red-500/45 bg-red-500/12 text-red-300" : "border-emerald-500/45 bg-emerald-500/12 text-emerald-300"
      }`}
    >
      <span aria-hidden="true" className={`size-2 rounded-full ${soon ? "bg-red-400" : "bg-emerald-400"}`} />
      {soon ? interpolate(t.expected, { when: expected! }) : t.availableNow}
    </span>
  );
}

type Card = { key: string; name: string; images: string[]; rows: Row[]; pending?: boolean; expected?: string; note?: string; alt?: string };

function VehicleCard({ card, index, d }: { card: Card; index: number; d: Dictionary }) {
  const t = d.fleetPage;
  const headingId = `vehicle-${index}`;
  return (
    <article
      aria-labelledby={headingId}
      className={`grid overflow-hidden border border-ink-800 bg-ink-900 [container-type:inline-size] ${card.images.length > 0 ? "md:grid-cols-[minmax(0,1.45fr)_minmax(0,1fr)]" : ""}`}
    >
      {/* A car an admin listed without photos gets no empty photo panel. On wide screens the panel grows with the text beside it,
          but never taller than 3:2 (39.5% of the card's width, the panel being 59.2% of it): a long text column (the eSprinter's
          rates) made it nearly square and cut off the front and back of the van */}
      {card.images.length > 0 && (
        <div className="relative aspect-[16/10] w-full bg-ink-850 md:aspect-auto md:min-h-[min(240px,30cqw)] md:max-h-[30cqw]">
          <VehicleGallery
            name={card.name}
            images={card.images}
            alt={card.alt ?? interpolate(d.fleetSection.imageAlt, { name: card.name })}
            sizes="(max-width: 768px) 100vw, 60vw"
            copy={{
              label: d.fleetSection.galleryLabel,
              prev: d.fleetSection.galleryPrev,
              next: d.fleetSection.galleryNext,
              enlarge: d.fleetSection.galleryEnlarge,
              close: d.fleetSection.galleryClose,
              counter: d.fleetSection.galleryCounter,
              lightbox: d.fleetSection.galleryLightbox,
            }}
          />
        </div>
      )}

      <div className="flex min-w-0 flex-col gap-4 p-5 md:p-6 lg:p-7">
        <h2 id={headingId} className="m-0 font-serif text-[24px] leading-[1.1] font-light text-white md:text-[28px]">
          {card.name}
        </h2>
        {card.note && <p className="m-0 -mt-2 text-[13px] font-light text-ink-400">{card.note}</p>}

        {(card.rows.length > 0 || card.pending) && (
          <div className="flex flex-col gap-2">
            <span className="font-display text-[11px] tracking-[0.3em] text-ink-450 uppercase">{t.specsLabel}</span>
            {card.rows.length > 0 ? (
              <dl className="m-0 flex flex-col">
                {card.rows.map(([label, value]) => (
                  <div key={label} className="grid grid-cols-[minmax(0,9.5rem)_minmax(0,1fr)] gap-3 border-t border-ink-800 py-2 text-[13px] last:border-b">
                    <dt className="text-ink-450">{label}</dt>
                    <dd className="m-0 text-ink-150">{value}</dd>
                  </div>
                ))}
              </dl>
            ) : (
              <p className="m-0 border-y border-ink-800 py-2 text-[13px] font-light text-ink-400">{t.specsPending}</p>
            )}
          </div>
        )}

        <div className="mt-auto flex flex-col gap-2 pt-1">
          <span className="font-display text-[11px] tracking-[0.3em] text-ink-450 uppercase">{t.availabilityLabel}</span>
          <div>
            <Availability expected={card.expected} t={t} />
          </div>
        </div>
      </div>
    </article>
  );
}

async function FleetList() {
  const d = await getDict();
  const locale = await currentLocale();
  const [offers, soon] = await Promise.all([bookableFleet(), comingSoon()]);

  // The cars that can be booked, in the booking form's order, then the ones announced for later (lib/fleet/vehicles.ts UPCOMING)
  const cards: Card[] = [
    ...offers.map((offer) => {
      const vehicle = vehicleByKey(offer.key);
      return {
        key: offer.key,
        name: offer.name,
        images: (offer.images ?? vehicle?.images ?? []).slice(0, MAX_GALLERY_IMAGES),
        rows: specRows(offer, vehicle, d, locale),
        // As the team set it on the vehicles page (lib/fleet/catalog.ts comingSoon), the same as the booking form
        expected: offer.expected ?? undefined,
      };
    }),
    // The luggage trailer (the client, 26 Nov 2026): booked with a car, shown beside them. No price here, as for the cars
    {
      key: TRAILER_KEY,
      name: d.addOns.trailer,
      images: TRAILER_GALLERY,
      note: d.fleetPage.trailerWith,
      rows: [
        [d.fleetPage.trailerCapacity, d.fleetPage.trailerCapacityValue],
        [d.fleetPage.trailerPayload, d.fleetPage.trailerPayloadValue],
        [d.fleetPage.trailerSecurity, d.fleetPage.trailerSecurityValue],
      ],
    },
    ...UPCOMING.map((car) => ({
      key: car.key,
      name: car.name,
      images: car.images,
      rows: [],
      pending: true,
      expected: soon[car.key] ?? car.expected,
    })),
  ];

  return (
    <ol role="list" className="m-0 flex list-none flex-col gap-8 p-0 md:gap-10">
      {cards.map((card, i) => (
        <li key={card.key}>
          <VehicleCard card={card} index={i} d={d} />
        </li>
      ))}
    </ol>
  );
}

export default async function FleetPage() {
  const dict = await getDict();
  const t = dict.fleetPage;
  return (
    <div className="min-h-svh bg-ink-950 font-sans leading-[1.6] text-ink-150">
      <a className="skip-link" href="#main">
        {dict.common.skipToContent}
      </a>
      <SiteHeader route="/fleet" />

      <main id="main">
        <section className="border-b border-ink-850">
  <div className="mx-auto flex max-w-[1280px] flex-col gap-3.5 px-4 pt-6 pb-9 sm:px-6 md:gap-4 md:px-8 md:pt-8 md:pb-11 2xl:max-w-[1440px]">
    <span className="font-display text-[11.5px] font-medium uppercase tracking-[0.28em] text-ink-300 md:text-[12px] md:tracking-[0.38em]">
      {t.eyebrow}
    </span>
    <h1 className="m-0 font-serif text-[clamp(36px,8.6vw,44px)] leading-[1.06] font-normal tracking-[-0.015em] text-white md:text-[clamp(42px,4.8vw,64px)]">
      {t.heading}
    </h1>
    <p className="m-0 max-w-2xl text-[15px] leading-[1.65] font-normal text-ink-200 sm:text-[16px]">
      {t.intro}
    </p>
    <p className="m-0 max-w-2xl border-l border-ink-700 pl-3 text-[13.5px] leading-[1.55] font-normal text-ink-300">
      {t.specNote}
    </p>
  </div>
</section>

        <section className="mx-auto max-w-[1280px] px-4 pt-0 pb-12 sm:px-6 md:px-8 md:pt-0 md:pb-16 2xl:max-w-[1440px]">
  <Suspense fallback={<div className="min-h-[60svh]" aria-busy="true" />}>
            <FleetList />
          </Suspense>
        </section>
      </main>
      <SiteFooter />
    </div>
  );
}

export async function generateMetadata(): Promise<Metadata> {
  const locale = await currentLocale();
  const d = await getDict();
  return {
    title: d.fleetPage.metaTitle,
    description: d.fleetPage.metaDescription,
    alternates: {
      canonical: localizedPath("/fleet", locale),
      languages: { ...Object.fromEntries(PUBLIC_LOCALES.map((l) => [l, localizedPath("/fleet", l)])), "x-default": unprefixedPath("/fleet") },
    },
  };
}
