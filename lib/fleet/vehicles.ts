/**
 * The fleet, as data. Brand names are shown as-is in every language, so they live here rather than in
 * the dictionaries; anything a visitor reads in a sentence (questions, amenity labels) is in the
 * dictionaries under `fleetSection`.
 *
 * `specs` is deliberately empty until a vehicle's model and configuration are confirmed against the
 * manufacturer's own figures. The site only shows answers it can back, so an unverified vehicle
 * renders without the specification Q&A rather than with a guess.
 */

export const VEHICLE_KEYS = ["mercedes_vle_300", "audi", "cadillac_escalade", "range_rover", "hongqi_e_hs9", "mercedes_esprinter"] as const;

/** "PREIMIUM" was typed into at least one vehicle name. The title shows the corrected spelling. */
export function displayVehicleName(name: string): string {
  return name.replace(/preimium/gi, (word) => {
    if (word === word.toUpperCase()) return "PREMIUM";
    if (word[0] === word[0]?.toUpperCase()) return "Premium";
    return "premium";
  });
}
export type VehicleKey = (typeof VEHICLE_KEYS)[number];

export type Amenity = "executive_seating" | "in_car_screens" | "entertainment" | "climate_control" | "refreshments";

/** Manufacturer-confirmed facts for one model and configuration. All of it must be sourced. */
export type VehicleSpecs = {
  passengers: number;
  /** Stated electric range on a full charge. */
  rangeKm: number;
  /** The test cycle the figure comes from. WLTP is the European standard; EPA is the US one and reads higher. */
  rangeStandard: "WLTP" | "EPA";
  /** Free-text per language: how much luggage fits. Left out when sources disagree: no answer beats a wrong one. */
  luggage?: Record<"en" | "nl", string>;
  /** Short facts shown with the car, in the visitor's language. */
  highlights?: Record<"en" | "nl", string[]>;
  /** Only amenities this exact vehicle has. */
  amenities: Amenity[];
  verified: {
    /** "draft": researched from published figures, not yet confirmed against the exact model the client runs. */
    status: "draft" | "verified";
    source: string;
    url: string;
    checkedOn: string;
    by: string;
    /** What to check before this can be marked verified. */
    caveat?: string;
  };
};

/** A car the booking form can show. Extra fields are filled for vehicles added in the admin. */
export type OfferedVehicle = {
  key: string;
  name: string;
  images?: string[];
  seats?: number | null;
  bags?: number | null;
  /** Public hourly rate in euro cents (excl. 9% VAT). */
  rates?: { weekday: number; saturday: number; sunday: number } | null;
  /** Corporate hourly rate in euro cents (excl. 9% VAT). */
  corporateRates?: { weekday: number; saturday: number; sunday: number } | null;
  /** Included kilometres per booked hour (whole km). Null when non-applicable (e.g. luggage trailer). */
  includedKmPerHour?: number | null;
  /** Manufacturer electric range in km, when the team saved one for a car that is not in the printed fleet. */
  rangeKm?: number | null;
  /** Sentence shown for electric range. Empty falls back to the kilometre figure. */
  electricRange?: string | null;
  minBookingHours?: number | null;
  maxBookingHours?: number | null;
  /** Luxury features sentence shown in the detail modal. */
  luxuryFeatures?: string | null;
  /** Luggage sentence shown in the detail modal. */
  luggageDescription?: string | null;
  /** Luxury features saved with the car, shown when the printed fleet has no amenity list for it. */
  amenities?: string[];
  /** Corporate extra-kilometre rate in euro cents per km. */
  corporateRatePerKm?: number | null;
  /** Public extra-kilometre rate in euro cents per km. */
  publicRatePerKm?: number | null;
  /** Shown but not bookable yet: when it is expected ("Q2 2027"), as the team set it (lib/fleet/catalog.ts comingSoon) */
  expected?: string | null;
  /** True when the team marked this model coming soon. The quarter may still be empty. */
  soon?: boolean;
  /** Tow-bar flag saved on the vehicle row. The luggage trailer needs at least one chosen car that can tow. */
  canTowTrailer?: boolean;
};

/** Coming soon when the team set the flag, even if the quarter has not been entered yet. */
export function offerIsSoon(offer: { soon?: boolean; expected?: string | null }): boolean {
  return Boolean(offer.soon) || offer.expected != null;
}

export type FleetVehicle = {
  key: string;
  name: string;
  /**
   * Up to eight photographs, first is the cover. Files live in /public. While only one exists the
   * gallery shows no arrows. Order is exterior (front, side, rear), then rear seating, then cockpit.
   * NOTE: the current photographs are AI-generated. Replace with real photographs as they arrive
   * (16:9, at least 1600px wide, same all-black styling), under a new filename: /assets is cached by
   * browsers for 7 days, so overwriting a file in place would keep showing the old photo. The `-gallery-N` files came from the client's
   * Drive folder on 14 Oct 2026 (PNG, 1672x941) and were resized to 1600px JPEG.
   */
  images: string[];
  /** What the client has told us the vehicle is. Decides whether an electric-range answer is offered (not for "ice"); no badge is shown. Confirm per model before launch. */
  drivetrain: "bev" | "phev" | "ice";
  specs?: VehicleSpecs;
  /** Answers saved on the vehicle record. A blank field falls back to the printed specs. */
  detail?: {
    electricRange?: string | null;
    minBookingHours?: number | null;
    maxBookingHours?: number | null;
    luxuryFeatures?: string | null;
    luggageDescription?: string | null;
  };
  /**
   * When a vehicle is not on the road yet: the expected launch, as the client words it (e.g. "Q2 2027"). The default only:
   * the team switches a model between "coming soon" and bookable on the admin vehicles page (lib/fleet/catalog.ts
   * comingSoon), and a coming-soon model is shown greyed out on the booking form and cannot be booked (27 Nov 2026).
   */
  expected?: string;
};

export const MAX_GALLERY_IMAGES = 8;

// Amenities below are limited to what every vehicle here has: black executive leather (the fleet standard), climate
// control, and the complimentary refreshments the service provides. In-car screens and entertainment differ by trim and
// are not listed until each vehicle's configuration is confirmed (the client asked that nothing unavailable is advertised).
const COMMON_AMENITIES: Amenity[] = ["executive_seating", "climate_control", "refreshments"];

// ALL SPECS BELOW ARE DRAFTS (status: "draft"). They come from published figures found on 14 Oct 2026, are not confirmed
// against the exact models the client operates, and some sources disagree. Confirm each with the client, then set
// status to "verified" and add the manufacturer's own page as the source.
export const FLEET: FleetVehicle[] = [
  {
    key: "mercedes_vle_300",
    name: "Mercedes-Benz VLE 300",
    images: [
      // 23 Nov 2026: the VLE 300 has a black interior. The cream seats that showed through the glass of the first five
      // pictures (new5 and gallery-new1 to 4) were recoloured to black leather; those files are no longer used. A new
      // cut needs new filenames: /assets is cached for 7 days.
      "/assets/fleet-mercedes-vle-300-black-1.jpg",
      "/assets/fleet-mercedes-vle-300-black-2.jpg",
      "/assets/fleet-mercedes-vle-300-black-3.jpg",
      "/assets/fleet-mercedes-vle-300-black-4.jpg",
      "/assets/fleet-mercedes-vle-300-black-5.jpg",
      "/assets/fleet-mercedes-vle-300-gallery-6.jpg",
      // The 7th picture shows the same rear seats as gallery-6 (a bench of three, seat-back screens in front of it) from the
      // opposite side of the cabin. The earlier gallery-7 had a different seat layout, and gallery-6 is the right one
      // (23 Nov 2026), so gallery-7 is no longer used. The new picture was generated with Gamma from a written description.
      // gallery-8 is the cockpit, kept unused.
      "/assets/fleet-mercedes-vle-300-rear-bench.jpg",
    ],
    drivetrain: "bev",
    // The client, 22 Nov 2026: every vehicle is available now except the VLE 300. The default only: once the team saves
    // the coming-soon switch on the admin vehicles page, that setting decides (lib/fleet/catalog.ts comingSoon).
    expected: "Q2 2027",
    specs: {
      // 23 Nov 2026: the VLE 300 carries 7 passengers
      passengers: 7,
      rangeKm: 700,
      rangeStandard: "WLTP",
      luggage: {
        en: "Up to 795 litres with all seats in place (4,078 litres with the rear seats folded).",
        nl: "Tot 795 liter met alle zetels op hun plaats (4.078 liter met de achterbank neergeklapt).",
      },
      amenities: COMMON_AMENITIES,
      verified: {
        status: "draft",
        source: "Mercedes-Benz factsheet and ADAC catalogue",
        url: "https://www.adac.de/rund-ums-fahrzeug/autokatalog/marken-modelle/mercedes-benz/vle/1generation/350749/",
        checkedOn: "2026-10-14",
        by: "Claude (research)",
        caveat: "Sold as 6- and 7-seat versions; the fleet vehicle seats 7 (confirmed 23 Nov 2026). Range is stated as 'above 700 km' WLTP.",
      },
    },
  },
  {
    // The key stays "audi" (stored on every booking made so far). The client, Dec 2026: the A6 Sportback e-tron S edition
    // replaces the e-tron GT (4 seats, 1-2 passengers recommended) and it has a tow bar, so the luggage trailer can go behind it.
    key: "audi",
    name: "Audi A6 Sportback e-tron S edition",
    images: [
      "/assets/fleet-audi-v2.jpg",
      "/assets/fleet-audi-gallery-2.jpg",
      "/assets/fleet-audi-gallery-3.jpg",
      "/assets/fleet-audi-gallery-4.jpg",
      "/assets/fleet-audi-gallery-5.jpg",
      "/assets/fleet-audi-gallery-6.jpg",
      "/assets/fleet-audi-gallery-7.jpg",
    ],
    drivetrain: "bev",
    specs: {
      passengers: 4,
      rangeKm: 750,
      rangeStandard: "WLTP",
      luggage: {
        en: "502 litres in the boot, plus a small front trunk for charging cables.",
        nl: "502 liter in de kofferbak, plus een kleine voorste kofferbak voor de laadkabels.",
      },
      amenities: COMMON_AMENITIES,
      verified: {
        status: "draft",
        source: "Published A6 Sportback e-tron figures (Motor1, launch coverage: up to 466 miles / 750 km WLTP, 502 L boot)",
        url: "https://www.motor1.com/news/728537/audi-a6-etron-sportback-estate-debut/",
        checkedOn: "2026-12-20",
        by: "Claude (research)",
        caveat:
          "750 km is the best range in the A6 Sportback e-tron line-up (100 kWh, rear-wheel drive); the S edition trim may be a little lower. Seats: 5 in the car, 4 used for a chauffeured trip (the client). The fallback photographs above are of an A8 saloon, not this car: the client is to supply real ones. Confirm the exact version, then mark verified.",
      },
    },
  },
  {
    key: "cadillac_escalade",
    name: "Cadillac Escalade IQ",
    images: [
      "/assets/fleet-cadillac-escalade-v2.jpg",
      "/assets/fleet-cadillac-escalade-gallery-2.jpg",
      "/assets/fleet-cadillac-escalade-gallery-3.jpg",
      "/assets/fleet-cadillac-escalade-gallery-4.jpg",
      "/assets/fleet-cadillac-escalade-gallery-5.jpg",
      "/assets/fleet-cadillac-escalade-gallery-6.jpg",
      "/assets/fleet-cadillac-escalade-gallery-7.jpg",
    ],
    drivetrain: "bev",
    specs: {
      passengers: 7,
      // 465 miles, Cadillac's US estimate for the Escalade IQ (1 mile = 1.609 km)
      rangeKm: 748,
      rangeStandard: "EPA",
      luggage: {
        en: "About 668 litres behind the third row, and about 345 litres more in the front trunk.",
        nl: "Ongeveer 668 liter achter de derde zetelrij en ongeveer 345 liter extra in de voorste kofferbak.",
      },
      amenities: COMMON_AMENITIES,
      verified: {
        status: "draft",
        source: "Escalade IQ key specifications supplied by the client (screenshot, 18 Oct 2026), cross-checked against press and dealer listings",
        url: "https://www.cadillac.com/electric/escalade-iq",
        checkedOn: "2026-10-18",
        by: "Claude (client-supplied figures)",
        caveat:
          "These are the standard-wheelbase Escalade IQ (224.3 in), not the longer IQL the earlier draft used (740 km, 686 L). The 465 mi range is the US estimate (EPA-style, reads higher than a European WLTP figure); Cadillac's own page quotes 460 mi, dealer listings 465. The luggage figures (23.6 cu ft behind the third row, 12.2 cu ft front trunk) come from press listings, not from the client's screenshot, which gives only the 131.3 cu ft maximum with the seats folded (119.1 + 12.2). Other figures supplied and not shown on the site: 205 kWh battery, up to 750 hp, 0–60 mph in about 4.7 s, up to 350 kW fast charging, dual-motor AWD. Dutch coverage notes the weight may need more than a standard B licence: check with RDW before it is offered. Confirm the exact variant the client runs, then mark verified.",
      },
    },
  },
  {
    key: "range_rover",
    name: "Range Rover EV450 HSE",
    images: [
      "/assets/fleet-range-rover-v2.jpg",
      "/assets/fleet-range-rover-gallery-2.jpg",
      "/assets/fleet-range-rover-gallery-3.jpg",
      "/assets/fleet-range-rover-gallery-4.jpg",
      "/assets/fleet-range-rover-gallery-5.jpg",
      "/assets/fleet-range-rover-v3.png",
      "/assets/fleet-range-rover-gallery-6.jpg",
    ],
    drivetrain: "bev",
    specs: {
      // 23 Nov 2026: the Range Rover EV carries 4 passengers
      passengers: 4,
      rangeKm: 611,
      rangeStandard: "WLTP",
      luggage: {
        en: "About 818 litres with the rear seats in place.",
        nl: "Ongeveer 818 liter met de achterzetels op hun plaats.",
      },
      amenities: COMMON_AMENITIES,
      verified: {
        status: "draft",
        source: "EVKX Range Rover Electric listing (work in progress)",
        url: "https://evkx.net/models/range_rover/range_rover_electric/range_rover_electric_ev550/specifications/",
        checkedOn: "2026-10-14",
        by: "Claude (research)",
        caveat:
          "Range Rover Electric's launch was delayed and figures were still provisional. If the fleet car is a plug-in hybrid (e.g. P460e) the range answer is wrong. The 818 L luggage figure comes from the QA report of 19 Oct 2026 (published sources disagreed earlier: 733 L and 1,050 L): confirm it against the exact car.",
      },
    },
  },
  {
    key: "hongqi_e_hs9",
    name: "Hongqi E-HS9",
    images: [
      // 23 Nov 2026: the fleet car is the Black Edition, with a black grille (the red stripe stays). 27 Nov 2026: the rims are
      // polished silver like the Range Rover's (the client). silver-1 is black-1 with the rims redrawn (vidIQ). black-2 to 4
      // still have black rims, so they are left out until they are redrawn the same way (the files stay, as the references);
      // gallery-5 (the rear) shows no rims. A new picture needs a new filename: /assets is cached for 7 days.
      "/assets/fleet-hongqi-e-hs9-silver-1.jpg",
      "/assets/fleet-hongqi-e-hs9-gallery-5.jpg",
      "/assets/fleet-hongqi-e-hs9-gallery-6.jpg",
      "/assets/fleet-hongqi-e-hs9-gallery-7.jpg",
    ],
    drivetrain: "bev",
    specs: {
      passengers: 6,
      rangeKm: 465,
      rangeStandard: "WLTP",
      luggage: {
        en: "About 440 litres with the rear seats in place.",
        nl: "Ongeveer 440 liter met de achterzetels op hun plaats.",
      },
      amenities: COMMON_AMENITIES,
      verified: {
        status: "draft",
        source: "EVKX and ArenaEV (99 kWh E-HS9)",
        url: "https://evkx.net/models/hongqi/e-hs9/e-hs9_exclusive/specifications/",
        checkedOn: "2026-10-14",
        by: "Claude (research)",
        caveat: "Several battery sizes (84/99/110 kWh, 396-515 km WLTP) and 5-, 6- and 7-seat layouts exist. Luggage comes from a single source.",
      },
    },
  },
  {
    key: "mercedes_esprinter",
    name: "Mercedes-Benz eSprinter 420 RWD PRO",
    images: [
      "/assets/Black_van_studio_render_1f48a4a8.jpg",
      "/assets/Sprinter_van_studio_render_5ce5b996.jpg",
      "/assets/Black_high-roof_Sprinter_van_022d1a11.jpg",
      "/assets/Studio_render_of_black_van_3e9c41b4.jpg",
      "/assets/esprinter-interior-16-seats-showroom.jpg",
      "/assets/Black_Sprinter_van_studio_render_00dc9925.jpg",
    ],
    drivetrain: "bev",
    specs: {
      passengers: 16,
      rangeKm: 440,
      rangeStandard: "WLTP",
      highlights: {
        en: [
          "16 passenger seats",
          "Fully electric",
          "Passenger windows",
          "Passenger air conditioning",
          "Electric passenger sliding door",
          "Optional 113 kWh battery",
        ],
        nl: [
          "16 passagierszitplaatsen",
          "Volledig elektrisch",
          "Ramen voor de passagiers",
          "Airconditioning voor de passagiers",
          "Elektrische schuifdeur voor de passagiers",
          "Optionele accu van 113 kWh",
        ],
      },
      amenities: COMMON_AMENITIES,
      verified: {
        status: "draft",
        source: "Mercedes-Benz eSprinter, 113 kWh battery, published WLTP range",
        url: "https://www.mercedes-benz-vans.com/en/vans/models/esprinter.html",
        checkedOn: "2026-11-25",
        by: "Fleet register",
        caveat: "420 RWD PRO, fully electric, optional 113 kWh battery. Range is the published figure for that battery, not a measured fleet car. Confirm the exact body and seat layout before marking verified.",
      },
    },
  },
];

/**
 * Vehicles announced on the fleet page before they can be booked. Not in FLEET, so the booking form, prices and the
 * concierge never offer them. No specs until the manufacturer publishes the final design and figures; the photo is a
 * covered car with the Ecram Execs logo (the client, 22 Nov 2026). Move a vehicle into FLEET when it can be booked.
 */
export type UpcomingVehicle = { key: string; name: string; images: string[]; expected: string };

export const UPCOMING: UpcomingVehicle[] = [
  {
    key: "mercedes_e_class_electric",
    name: "Mercedes-Benz E-Class Electric",
    // 27 Nov 2026: in the showroom of the other cars' pictures (the client), the cover and logo unchanged
    images: ["/assets/fleet-mercedes-e-class-electric-showroom.jpg"],
    expected: "Q4 2027",
  },
];

/**
 * Whether the luggage trailer can travel behind this car.
 * Pass the tow-bar flags from the live fleet. Without them, a printed no-tow model stays blocked and any other car can tow
 * until the server rechecks the vehicle row.
 */
function towFlag(key: string, canTowByKey: ReadonlyMap<string, boolean> | Record<string, boolean>): boolean | undefined {
  const normalized = normalizeVehicleKey(key) ?? key;
  if (typeof (canTowByKey as ReadonlyMap<string, boolean>).get === "function") {
    const map = canTowByKey as ReadonlyMap<string, boolean>;
    return map.get(key) ?? map.get(normalized);
  }
  const record = canTowByKey as Record<string, boolean>;
  return record[key] ?? record[normalized];
}

export const towsTrailer = (key: string, canTowByKey?: ReadonlyMap<string, boolean> | Record<string, boolean>): boolean => {
  if (!canTowByKey) return false;
  return towFlag(key, canTowByKey) === true;
};

/** The trailer needs one car in the booking that can tow it, or the team choosing the car ("advise"). */
export const carsTowTrailer = (
  keys: readonly string[],
  advise = false,
  canTowByKey?: ReadonlyMap<string, boolean> | Record<string, boolean>,
): boolean => {
  if (advise) {
    if (!canTowByKey) return true;
    const flags = typeof (canTowByKey as ReadonlyMap<string, boolean>).values === "function"
      ? [...(canTowByKey as ReadonlyMap<string, boolean>).values()]
      : Object.values(canTowByKey as Record<string, boolean>);
    return flags.some((flag) => flag === true);
  }
  if (!canTowByKey) return keys.length > 0;
  return keys.some((key) => towsTrailer(key, canTowByKey));
};

/** What the booking form's vehicle box accepts: a specific vehicle, or "advise me". */
export const VEHICLE_CHOICES = [...VEHICLE_KEYS, "advise"] as const;
export type VehicleChoice = (typeof VEHICLE_CHOICES)[number];


// The ids a vehicle added by name in the admin's Vehicles page gets (its name as a slug) also resolve to the fleet vehicle.
// Matched on the slug (letters and digits, one underscore between), so "audi-e-tron-gt" and "audi_e_tron_gt" are the same.
const slug = (key: string) => key.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");
const ID_ALIASES: Record<string, VehicleKey> = {
  mercedes_benz_vle_300: "mercedes_vle_300",
  audi_e_tron: "audi",
  audi_e_tron_gt: "audi",
  audi_etron_gt: "audi",
  audi_a6_sportback_e_tron: "audi",
  audi_a6_sportback_e_tron_s_edition: "audi",
  cadillac_escalade: "cadillac_escalade",
  cadillac_escalade_iq: "cadillac_escalade",
  range_rover: "range_rover",
  range_rover_ev: "range_rover",
  hongqi_ehs9: "hongqi_e_hs9",
  hongqi_e_hs9: "hongqi_e_hs9",
  mercedes_benz_esprinter_420_rwd_pro: "mercedes_esprinter",
  mercedes_benz_e_sprinter: "mercedes_esprinter",
  mercedes_e_sprinter: "mercedes_esprinter",
  mercedes_esprinter_420: "mercedes_esprinter",
  esprinter: "mercedes_esprinter",
};

export function isTrailerKey(key: string | null | undefined): boolean {
  if (!key) return false;
  const s = slug(key);
  return s === "trailer" || s === "luggage_trailer" || s.startsWith("luggage_trailer_") || s.endsWith("_luggage_trailer");
}

export function isTrailerVehicle(
  row: { id?: string | null; modelKey?: string | null; name?: string | null } | null | undefined,
): boolean {
  if (!row) return false;
  return isTrailerKey(row.modelKey) || isTrailerKey(row.id) || isTrailerKey(row.name);
}

export function normalizeVehicleKey(key: string | null | undefined): VehicleKey | undefined {
  if (!key) return undefined;
  if ((VEHICLE_KEYS as readonly string[]).includes(key)) {
    return key as VehicleKey;
  }
  const s = slug(key);
  return (VEHICLE_KEYS as readonly string[]).includes(s) ? (s as VehicleKey) : ID_ALIASES[s];
}

/**
 * The printed model a registered car (a vehicles row) belongs to: the model chosen when it was registered (model_key,
 * since 27 Nov 2026), else what its id says (cars added earlier got their name as id). Undefined for a car of its own.
 */
export function vehicleModel(row: { id: string; modelKey?: string | null }): VehicleKey | undefined {
  return normalizeVehicleKey(row.modelKey) ?? normalizeVehicleKey(row.id);
}

const UPCOMING_KEYS = new Set(UPCOMING.map((car) => car.key));

/** One tow-bar choice per model. Duplicate vehicle rows of the same model share the choice. */
export function groupTowModels(
  rows: readonly { id: string; modelKey?: string | null; name: string; canTowTrailer: boolean }[],
): { id: string; name: string; canTow: boolean }[] {
  const groups = new Map<string, { id: string; name: string; canTow: boolean; namedFromModel: boolean }>();
  for (const row of rows) {
    const key = fleetModelKey(row);
    const name = displayVehicleName(row.name);
    const current = groups.get(key);
    if (!current) {
      groups.set(key, { id: key, name, canTow: row.canTowTrailer, namedFromModel: row.id === key });
      continue;
    }
    if (row.canTowTrailer) current.canTow = true;
    if (row.id === key && !current.namedFromModel) {
      current.name = name;
      current.namedFromModel = true;
    }
  }
  return [...groups.values()]
    .map(({ id, name, canTow }) => ({ id, name, canTow }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * The model a registered car counts under everywhere (booking form, capacity, rates, tally): its printed model, else the
 * car it was duplicated from (Duplicate stores that car's id as model_key, the client 20 Dec 2026), else its own id. An
 * upcoming model's key on a car of its own (the E-Class EQ) is not a group: the car keeps its own id, as before.
 */
export function fleetModelKey(row: { id: string; modelKey?: string | null }): string {
  const printed = vehicleModel(row);
  if (printed) return printed;
  const own = row.modelKey?.trim();
  if (own && !UPCOMING_KEYS.has(own) && !isTrailerKey(own)) return own;
  return row.id;
}

/**
 * The keys the booking form must not offer, from the register: a car of its own when it is switched off, a model only when
 * none of its cars is available (several cars can share a model, 27 Nov 2026).
 */
export function switchedOffKeys(rows: { id: string; modelKey?: string | null; status: string }[]): string[] {
  const available = new Set<string>();
  const off = new Set<string>();
  for (const row of rows) {
    const key = fleetModelKey(row);
    if (row.status === "available") available.add(key);
    else off.add(key);
  }
  return [...off].filter((key) => !available.has(key));
}

export const vehicleByKey = (key: string | null | undefined) => {
  const normalized = normalizeVehicleKey(key) ?? key;
  return FLEET.find((v) => v.key === normalized);
};

/**
 * Large suitcases the car can take with the seats in place, about 180 litres each.
 * The boot and the front trunk both count. A figure in parentheses is the folded-seat volume, so it is left out.
 */
export function bagCapacity(vehicle: FleetVehicle): number {
  const text = (vehicle.specs?.luggage?.en ?? "").replace(/\([^)]*\)/g, " ");
  const litres = [...text.matchAll(/(\d[\d,]*)/g)].reduce((sum, match) => sum + Number(match[1].replace(/,/g, "")), 0);
  if (!litres) return vehicle.specs?.passengers ?? 1;
  return Math.max(1, Math.round(litres / 180));
}

/** The most suitcases any one car in the fleet can take. */
export const MAX_BAG_CAPACITY = Math.max(...FLEET.map(bagCapacity));

export const fleetSeats = (vehicle: FleetVehicle) => vehicle.specs?.passengers ?? 0;

/** The biggest car still on offer. Order in the fleet breaks a tie. */
export function largestOffered(offered: readonly { key: string }[]): FleetVehicle | undefined {
  const available = offered.map((v) => vehicleByKey(v.key)).filter((v): v is FleetVehicle => v != null && fleetSeats(v) > 0);
  return available.sort((a, b) => fleetSeats(b) - fleetSeats(a) || FLEET.indexOf(a) - FLEET.indexOf(b))[0];
}

export type ConvoyPlan = {
  /** How many of `vehicle` travel together. */
  count: number;
  vehicle: FleetVehicle;
};

/** How many of one model a visitor can pick (5, the client, 8 Nov 2026), and how many cars a suggested convoy uses. */
export const MAX_CARS = 5;

/**
 * The tightest set of cars for a party that does not fit in one.
 * Smaller cars win when they cover the party with fewer empty seats: eight guests use two 4-seaters, not two 7-seaters.
 * At most `MAX_CARS` are used. A party that fits in one car returns nothing.
 * A party that cannot be covered in `MAX_CARS` cars gets the set that seats the most, and the team arranges the rest.
 */
export function fitConvoy(offered: readonly { key: string }[], pax: number): FleetPick[] | undefined {
  const models: FleetVehicle[] = [];
  const seen = new Set<string>();
  for (const item of offered) {
    const vehicle = vehicleByKey(item.key);
    if (!vehicle || seen.has(vehicle.key) || fleetSeats(vehicle) <= 0) continue;
    seen.add(vehicle.key);
    models.push(vehicle);
  }
  if (models.length === 0 || pax <= Math.max(...models.map(fleetSeats))) return undefined;

  type Score = { covers: boolean; waste: number; seats: number; desc: number[]; count: number; order: number };
  let best: { picks: FleetPick[]; score: Score } | undefined;
  const counts = new Array<number>(models.length).fill(0);

  const better = (a: Score, b: Score) => {
    if (a.covers !== b.covers) return a.covers;
    if (!a.covers) return a.seats !== b.seats ? a.seats > b.seats : a.count < b.count;
    if (a.waste !== b.waste) return a.waste < b.waste;
    const length = Math.max(a.desc.length, b.desc.length);
    for (let i = 0; i < length; i++) {
      const left = a.desc[i] ?? 0;
      const right = b.desc[i] ?? 0;
      if (left !== right) return left < right;
    }
    return a.count !== b.count ? a.count < b.count : a.order < b.order;
  };

  const consider = () => {
    const picks: FleetPick[] = [];
    const desc: number[] = [];
    let seats = 0;
    let count = 0;
    let order = 0;
    counts.forEach((n, index) => {
      if (n <= 0) return;
      const model = models[index];
      picks.push({ key: model.key, count: n });
      seats += fleetSeats(model) * n;
      count += n;
      order += FLEET.indexOf(model) * n;
      for (let i = 0; i < n; i++) desc.push(fleetSeats(model));
    });
    if (count < 2) return;
    desc.sort((a, b) => b - a);
    const covers = seats >= pax;
    const score: Score = { covers, waste: covers ? seats - pax : Number.POSITIVE_INFINITY, seats, desc, count, order };
    if (!best || better(score, best.score)) best = { picks, score };
  };

  const walk = (index: number, left: number) => {
    if (index === models.length) {
      consider();
      return;
    }
    for (let n = 0; n <= left; n++) {
      counts[index] = n;
      walk(index + 1, left - n);
    }
  };
  walk(0, MAX_CARS);
  return best?.picks;
}

/**
 * When the party does not fit in the biggest car on offer, how many cars travel together.
 * The model is the first of the tight fit (`fitConvoy`). A party that fits in one car returns nothing.
 */
export function convoyFor(offered: readonly { key: string }[], pax: number): ConvoyPlan | undefined {
  const picks = fitConvoy(offered, pax);
  const lead = picks ? vehicleByKey(picks[0]?.key) : undefined;
  if (!picks || !lead) return undefined;
  return { count: picks.reduce((n, pick) => n + pick.count, 0), vehicle: lead };
}

/** Most seats any one car in the fleet has. A larger party needs more than one car. */
export const LARGEST_CAR_SEATS = Math.max(...FLEET.map((v) => v.specs?.passengers ?? 0));

export type FleetPick = { key: string; count: number };

/** Cars a form or a stored quote named, with a quantity of at least one. Each model is kept up to `MAX_CARS`; a mix of models is kept. */
export function fleetPicks(raw: unknown): FleetPick[] {
  if (!Array.isArray(raw)) return [];
  const picks: FleetPick[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const rawKey = "key" in item ? String((item as { key: unknown }).key) : "";
    const key = normalizeVehicleKey(rawKey) ?? rawKey.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");
    if (!/^[a-z0-9_]{1,64}$/.test(key)) continue;
    const count = Number("count" in item ? (item as { count: unknown }).count : 0);
    if (!key || !Number.isInteger(count) || count < 1) continue;
    const n = Math.min(MAX_CARS, count);
    const existing = picks.find((pick) => pick.key === key);
    if (existing) existing.count = Math.min(MAX_CARS, existing.count + n);
    else if (picks.length < 8) picks.push({ key, count: n });
  }
  return picks;
}

const pickLine = (picks: FleetPick[]) => picks.map((p) => `${p.count} × ${vehicleByKey(p.key)?.name ?? p.key}`).join(", ");

/** "2 × Audi E-Tron GT", a mix such as "1 × Audi E-Tron GT, 1 × Cadillac Escalade IQ", or nothing for a single car. */
export function convoyTitle(input: { passengers?: number | null; vehicle?: string | null; vehicles?: unknown }): string | null {
  const picks = fleetPicks(input.vehicles);
  if (picks.length > 1 || (picks[0] && picks[0].count > 1)) return pickLine(picks);
  if (picks.length === 1) return null;
  const plan = fitConvoy(FLEET, input.passengers ?? 0);
  return plan ? pickLine(plan) : null;
}

const seatsOf = (picks: FleetPick[]) => picks.reduce((n, pick) => n + (vehicleByKey(pick.key)?.specs?.passengers ?? 0) * pick.count, 0);

/** English note for the dispatch team, and how many cars the fare extras are multiplied by. */
export function convoyAllocation(input: { passengers?: number | null; vehicle?: string | null }): { vehicleCount: number; vehicles: FleetPick[] | null; internalNotes: string | null } {
  const passengers = input.passengers ?? 0;
  const plan = fitConvoy(FLEET, passengers);
  if (!plan) return { vehicleCount: 1, vehicles: null, internalNotes: null };
  const seats = seatsOf(plan);
  const covered = seats >= passengers ? "" : ` These cars seat ${seats}. The team will arrange the remaining seats.`;
  return {
    vehicleCount: plan.reduce((n, pick) => n + pick.count, 0),
    vehicles: plan,
    internalNotes: `Multi-vehicle convoy: ${pickLine(plan)} for ${passengers} passengers.${covered}`,
  };
}

/**
 * What to store for the cars on a quote. A list the visitor chose is kept, even when it does not seat everyone.
 * With no list, the tightest fit of up to `MAX_CARS` cars is planned. Any seats still missing are left for the team.
 */
export function allocationFor(input: { passengers?: number | null; vehicle?: string | null; vehicles?: unknown }): {
  vehicle?: string;
  vehicleCount: number;
  vehicles: FleetPick[] | null;
  internalNotes: string | null;
} {
  const picks = fleetPicks(input.vehicles);
  const passengers = input.passengers ?? 0;
  if (picks.length > 0) {
    const seats = seatsOf(picks);
    const vehicleCount = picks.reduce((n, p) => n + p.count, 0);
    const chosen = vehicleCount > 1 ? `Selected vehicles: ${pickLine(picks)} for ${passengers} passengers.` : null;
    const rest = seats < passengers ? `Chosen cars seat ${seats}. The team will arrange the remaining seats for ${passengers} passengers.` : null;
    return {
      vehicle: picks[0].key,
      vehicleCount,
      vehicles: picks,
      internalNotes: [chosen, rest].filter(Boolean).join(" ") || null,
    };
  }
  return convoyAllocation({ passengers, vehicle: input.vehicle });
}

/**
 * The car to book when the visitor asks us to choose. It has to be one of the cars still on offer (not switched off,
 * not already booked), it has to seat the party, and it has to take the suitcases. The smallest that still fits wins,
 * so two guests are not put in the largest car.
 */
export function suggestVehicle(offered: readonly { key: string }[], need: { pax: number; bags: number }): FleetVehicle | undefined {
  const available = offered.map((v) => vehicleByKey(v.key)).filter((v): v is FleetVehicle => Boolean(v));
  if (available.length === 0) return undefined;
  const seats = (v: FleetVehicle) => v.specs?.passengers ?? 0;
  const seating = available.filter((v) => seats(v) >= need.pax);
  if (seating.length === 0) return undefined;
  const roomy = seating.filter((v) => bagCapacity(v) >= need.bags);
  const candidates = roomy.length > 0 ? roomy : [...seating].sort((a, b) => bagCapacity(b) - bagCapacity(a)).slice(0, 1);
  return [...candidates].sort((a, b) => seats(a) - seats(b) || bagCapacity(b) - bagCapacity(a) || FLEET.indexOf(a) - FLEET.indexOf(b))[0];
}

/** Party and service details the booking form uses when it highlights a car. */
export type BookingVehicleNeed = {
  pax: number;
  /** Large suitcases, checked against the boot. */
  bags: number;
  /** Small bags and hand luggage. They ride in the cabin and do not change which car fits. */
  small?: number;
  mode?: "oneway" | "hourly";
  hours?: number;
};

/**
 * Legacy printed-fleet highlight. The booking form and the concierge use recommendBookableVehicles,
 * which reads live seats and bags and returns up to two cars.
 * Cars that seat the party are preferred. Among those, the smallest that takes the large suitcases wins.
 * When none seat the party, the same fit is tried on the full list (the form then suggests a mix of cars).
 */
export function recommendBookingVehicle(
  offered: readonly { key: string; seats?: number | null }[],
  need: BookingVehicleNeed,
): FleetVehicle | undefined {
  const known = offered.flatMap((offer) => {
    const vehicle = vehicleByKey(offer.key);
    if (!vehicle) return [];
    const seats = offer.seats ?? vehicle.specs?.passengers ?? 0;
    return [{ vehicle, seats }];
  });
  if (known.length === 0) return undefined;
  const fitting = known.filter((row) => row.seats >= need.pax);
  const pool = (fitting.length > 0 ? fitting : known).map((row) => row.vehicle);
  return suggestVehicle(pool, { pax: need.pax, bags: need.bags });
}
