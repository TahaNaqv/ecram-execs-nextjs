import type { Metadata } from "next";
import { Suspense } from "react";
import { connection } from "next/server";
import { PUBLIC_LOCALES } from "@/lib/i18n/config";
import { currentLocale, getDict, type Dictionary } from "@/lib/i18n/get-dictionary";
import { localizedPath, unprefixedPath } from "@/lib/i18n/pathnames";
import { bookableFleet, comingSoon } from "@/lib/fleet/catalog";
import { publicFleetRows } from "@/lib/fleet/public-card";
import { displayVehicleName, MAX_GALLERY_IMAGES, UPCOMING, vehicleByKey, type Amenity } from "@/lib/fleet/vehicles";
import { TRAILER_GALLERY, TRAILER_KEY } from "@/lib/pricing/extras";
import { SiteFooter, SiteHeader } from "../_components/sections";
import { LiveFleetList, type FleetCardData, type FleetRow } from "./live-fleet-list";

/**
 * The fleet on a page of its own (the client, 22 Nov 2026): a photo, the specs and the availability of every vehicle,
 * so visitors can see the cars without starting a booking. Deliberately no prices and no booking buttons.
 *
 * The cars are the booking form's own list (lib/fleet/catalog.ts): saved names, photos, rates and specifications
 * from the vehicle register, with the printed catalogue only where a field is still empty. The list read is the
 * booking form's own cached one (tag "fleet"), so an admin edit refreshes both. It is not wrapped in a second
 * "use cache": that would await the shared read from inside another cache, which Next refuses.
 */

const AMENITY_KEY = {
  executive_seating: "amenityExecutiveSeating",
  in_car_screens: "amenityInCarScreens",
  entertainment: "amenityEntertainment",
  climate_control: "amenityClimateControl",
  refreshments: "amenityRefreshments",
} as const satisfies Record<Amenity, keyof Dictionary["fleetSection"]>;

/**
 * The same rows for every car: passengers, range, luggage and the comfort features. No prices (see the note above), so
 * the eSprinter, the one car with hourly rates, reads like the rest (the client, 27 Nov 2026).
 */
function specRows(offer: Parameters<typeof publicFleetRows>[0], vehicle: Parameters<typeof publicFleetRows>[1], d: Dictionary, locale: "en" | "nl"): FleetRow[] {
  return publicFleetRows(offer, vehicle, d.fleetPage, locale, (amenity) => d.fleetSection[AMENITY_KEY[amenity]]);
}

async function FleetList() {
  await connection();
  const d = await getDict();
  const locale = await currentLocale();
  const [offers, soon] = await Promise.all([bookableFleet(), comingSoon()]);
  const offerKeys = new Set(offers.map((offer) => offer.key));

  // The cars that can be booked, in the booking form's order, then the ones announced for later (lib/fleet/vehicles.ts UPCOMING)
  const cards: FleetCardData[] = [
    ...offers.map((offer) => {
      const vehicle = vehicleByKey(offer.key);
      return {
        key: offer.key,
        name: displayVehicleName(offer.name),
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
    ...UPCOMING.filter((car) => !offerKeys.has(car.key)).map((car) => ({
      key: car.key,
      name: car.name,
      images: car.images,
      rows: [],
      pending: true,
      expected: soon[car.key] ?? undefined,
    })),
  ];

  return (
    <LiveFleetList
      initialCards={cards}
      initialSoon={soon}
      locale={locale}
      fleetPage={d.fleetPage}
      fleetSection={d.fleetSection}
      comingSoonLabel={d.booking.carComingSoon}
    />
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
