import { isTrailerKey, normalizeVehicleKey, VEHICLE_KEYS, type VehicleKey } from "../fleet/vehicles.ts";
import {
  CLOSE_PROTECTION_VAT_RATE,
  closeProtectionPackageTitle,
  closeProtectionVatCents,
  isCloseProtectionExtraLine,
  normalizeCloseProtectionTier,
  priceCloseProtection,
  type CloseProtectionRateOverrides,
  type CloseProtectionTierKey,
} from "./close-protection.ts";
import { priceExtras, trailerHourlyRates, type ExtraLine, type ExtraPick } from "./extras.ts";

export const RATE_CARD_VERSION = "2027-02";
export const RATE_OVERRIDES_KEY = "rate_card_overrides_v1";

export type Segment = "corporate" | "public";
export type DayKind = "weekday" | "saturday" | "sunday";

export type VehicleRateOverride = Partial<Record<Segment, Partial<Record<DayKind, number>>>> & {
  includedKmPerHour?: number | null;
  corporateRatePerKm?: number | null;
  publicRatePerKm?: number | null;
};

export type RateOverrides = Partial<Record<string, VehicleRateOverride>>;

export type CustomKmRates = Record<
  string,
  {
    includedKmPerHour?: number | null;
    corporateRatePerKm?: number | null;
    publicRatePerKm?: number | null;
  }
>;

/**
 * Euro cents per hour, per car, BEFORE 9% VAT (the 2027 rate card).
 * Source: Ecram_Execs_Rate_Card.pdf, 2027 Rate Card, pages 1 and 2.
 */
const RATES: Record<VehicleKey, Record<Segment, Record<DayKind, number>>> = {
  hongqi_e_hs9: {
    corporate: { weekday: 7500, saturday: 9500, sunday: 12000 },
    public: { weekday: 9000, saturday: 11500, sunday: 14500 },
  },
  audi: {
    corporate: { weekday: 8000, saturday: 10000, sunday: 12500 },
    public: { weekday: 9500, saturday: 12000, sunday: 15000 },
  },
  mercedes_vle_300: {
    corporate: { weekday: 9000, saturday: 11000, sunday: 14000 },
    public: { weekday: 11000, saturday: 12500, sunday: 15500 },
  },
  range_rover: {
    corporate: { weekday: 10500, saturday: 13000, sunday: 16000 },
    public: { weekday: 12000, saturday: 15000, sunday: 19000 },
  },
  cadillac_escalade: {
    corporate: { weekday: 11000, saturday: 13500, sunday: 16500 },
    public: { weekday: 12500, saturday: 15500, sunday: 19500 },
  },
  mercedes_esprinter: {
    corporate: { weekday: 13500, saturday: 17500, sunday: 22500 },
    public: { weekday: 18000, saturday: 23000, sunday: 28000 },
  },
};

const CUSTOMER_HOURLY: Partial<Record<VehicleKey, Record<Segment, Record<DayKind, number>>>> = {};

let activeOverrides: RateOverrides = {};

export function setRateOverrides(overrides: RateOverrides | null | undefined): void {
  activeOverrides = overrides && typeof overrides === "object" ? overrides : {};
}

export function getRateOverrides(): RateOverrides {
  return activeOverrides;
}

const KM_PER_HOUR: Record<VehicleKey, number> = {
  hongqi_e_hs9: 45,
  audi: 45,
  mercedes_vle_300: 40,
  range_rover: 35,
  cadillac_escalade: 35,
  mercedes_esprinter: 35,
};

const EXTRA_KM_RATE: Record<Segment, number> = { corporate: 150, public: 175 };

export const MIN_HOURS = 4;
export const VAT_RATE = 0.09;
export const SERVICE_FEE_CENTS = 1250;
export const SERVICE_FEE_VAT_RATE = 0.21;

const WALL_DATE = /^(\d{4})-(\d{2})-(\d{2})/;

export function dayKind(wall: string): DayKind | null {
  const m = WALL_DATE.exec(wall);
  if (!m) return null;
  const day = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3])).getUTCDay();
  return day === 0 ? "sunday" : day === 6 ? "saturday" : "weekday";
}

const WALL_TIME = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})/;
const KINDS: DayKind[] = ["sunday", "weekday", "weekday", "weekday", "weekday", "weekday", "saturday"];

export function hoursByDay(at: string, hours: number): { day: DayKind; hours: number }[] {
  const m = WALL_TIME.exec(at);
  const first = dayKind(at);
  if (!first) return [];
  if (!m) return [{ day: first, hours }];
  const start = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]);
  const parts: { day: DayKind; hours: number }[] = [];
  for (let i = 0; i < hours; i++) {
    const day = KINDS[new Date(start + i * 3_600_000).getUTCDay()];
    const last = parts[parts.length - 1];
    if (last && last.day === day) last.hours += 1;
    else parts.push({ day, hours: 1 });
  }
  return parts;
}

export function hourlyRate(key: string, segment: Segment, day: DayKind, overrides: RateOverrides = activeOverrides): number | null {
  const vehicle = normalizeVehicleKey(key);
  const direct = overrides[key]?.[segment]?.[day];
  const mapped = vehicle ? overrides[vehicle]?.[segment]?.[day] : undefined;
  const overridden = mapped ?? direct;
  if (typeof overridden === "number" && Number.isFinite(overridden) && overridden > 0) {
    return Math.round(overridden);
  }
  if (day !== "weekday" && (overridden == null || overridden === 0 || !Number.isFinite(overridden))) {
    const weekday = hourlyRate(key, segment, "weekday", overrides);
    if (weekday != null && weekday > 0) return weekday;
  }
  return vehicle ? RATES[vehicle][segment][day] : null;
}

export function defaultRateCard(key: string, segment: Segment, day: DayKind): number | null {
  const vehicle = normalizeVehicleKey(key);
  return vehicle ? RATES[vehicle][segment][day] : null;
}

export function defaultKmPerHour(key: string): number | null {
  if (isTrailerKey(key)) return null;
  const vehicle = normalizeVehicleKey(key);
  return vehicle ? KM_PER_HOUR[vehicle] : null;
}

export function kmPerHour(key: string, overrides: RateOverrides = activeOverrides): number | null {
  if (isTrailerKey(key)) return null;
  const vehicle = normalizeVehicleKey(key);
  const direct = overrides[key]?.includedKmPerHour;
  const mapped = vehicle ? overrides[vehicle]?.includedKmPerHour : undefined;
  const overridden = mapped ?? direct;
  if (typeof overridden === "number" && Number.isFinite(overridden) && overridden >= 0) {
    return Math.round(overridden);
  }
  return vehicle ? KM_PER_HOUR[vehicle] : null;
}

export function defaultExtraKmRate(segment: Segment, key?: string): number | null {
  if (key && isTrailerKey(key)) return null;
  return EXTRA_KM_RATE[segment];
}

export function extraKmRate(segment: Segment, key?: string, overrides: RateOverrides = activeOverrides): number {
  if (key) {
    const field = segment === "corporate" ? "corporateRatePerKm" : "publicRatePerKm";
    const vehicle = normalizeVehicleKey(key);
    const direct = overrides[key]?.[field];
    const mapped = vehicle ? overrides[vehicle]?.[field] : undefined;
    const overridden = mapped ?? direct;
    if (typeof overridden === "number" && Number.isFinite(overridden) && overridden > 0) {
      return Math.round(overridden);
    }
  }
  return EXTRA_KM_RATE[segment];
}

export function resolvedExtraKmRate(segment: Segment, key: string, overrides: RateOverrides = activeOverrides): number | null {
  const field = segment === "corporate" ? "corporateRatePerKm" : "publicRatePerKm";
  const vehicle = normalizeVehicleKey(key);
  const direct = overrides[key]?.[field];
  const mapped = vehicle ? overrides[vehicle]?.[field] : undefined;
  const overridden = mapped ?? direct;
  if (typeof overridden === "number" && Number.isFinite(overridden) && overridden > 0) {
    return Math.round(overridden);
  }
  return isTrailerKey(key) ? null : EXTRA_KM_RATE[segment];
}

export function customerHourly(key: string, segment: Segment, day: DayKind): number | null {
  const vehicle = normalizeVehicleKey(key);
  return vehicle ? CUSTOMER_HOURLY[vehicle]?.[segment]?.[day] ?? null : null;
}

export function displayHourly(key: string, segment: Segment, day: DayKind, overrides: RateOverrides = activeOverrides): number | null {
  return customerHourly(key, segment, day) ?? hourlyRate(key, segment, day, overrides);
}

export function applyOverallRateAdjustment(
  current: RateOverrides,
  opts: {
    segment: Segment | "all";
    mode: "percent" | "euro";
    delta: number;
    days?: DayKind[];
  },
): RateOverrides {
  const segments: Segment[] = opts.segment === "all" ? ["public", "corporate"] : [opts.segment];
  const days: DayKind[] = opts.days && opts.days.length > 0 ? opts.days : ["weekday", "saturday", "sunday"];
  const next: RateOverrides = structuredClone(current ?? {});

  for (const key of VEHICLE_KEYS) {
    for (const seg of segments) {
      for (const day of days) {
        const base = hourlyRate(key, seg, day, next) ?? RATES[key][seg][day];
        const adjusted =
          opts.mode === "percent"
            ? Math.round(base * (1 + opts.delta / 100))
            : Math.round(base + opts.delta * 100);
        if (!Number.isFinite(adjusted) || adjusted <= 0) {
          throw new RangeError("Overall pricing adjustment would produce a zero or negative rate.");
        }
        next[key] = {
          ...(next[key] ?? {}),
          [seg]: {
            ...(next[key]?.[seg] ?? {}),
            [day]: adjusted,
          },
        };
      }
    }
  }
  return next;
}

export function billedHours(
  leg: { hours?: number | null; driveSeconds?: number | null; waitMinutes?: number },
  minHours = MIN_HOURS,
): number | null {
  const floor = Number.isFinite(minHours) && minHours >= 1 ? Math.ceil(minHours) : MIN_HOURS;
  const billFromMinutes = (minutes: number) => {
    const minMinutes = floor * 60;
    if (!(minutes >= minMinutes)) return floor;
    return Math.ceil(minutes / 60);
  };
  if (leg.hours && leg.hours > 0) return billFromMinutes(Number(leg.hours) * 60);
  if (!leg.driveSeconds || !Number.isFinite(leg.driveSeconds) || leg.driveSeconds <= 0) return null;
  return billFromMinutes(leg.driveSeconds / 60 + (leg.waitMinutes ?? 0));
}

export type PriceLine = { key: string; count: number; rate: number; amount: number; day?: DayKind; hours?: number };
export type KmLine = { key: string; count: number; included: number; extra: number; rate: number; amount: number };
export type PriceLeg = { leg: "outward" | "return"; at: string; day: DayKind; hours: number; lines: PriceLine[]; km?: { distance: number; lines: KmLine[] } };
export type Price = {
  version: string;
  segment: Segment;
  legs: PriceLeg[];
  rides: number;
  vat: number;
  fee: number;
  feeVat?: number;
  extras?: ExtraLine[];
  extrasVat?: number;
  closeProtectionTier?: CloseProtectionTierKey;
  closeProtectionSelected?: boolean;
  closeProtectionLabel?: string;
  closeProtectionRateCents?: number;
  closeProtection?: unknown;
  onRequest?: boolean;
  pricePending?: boolean;
  requiresManualQuote?: boolean;
  customSecurityCents?: number;
  total: number;
  purpose?: "business" | "private";
  exact: boolean;
  distanceMeters?: number;
  driveSeconds?: number;
};

export type PriceInput = {
  segment: Segment;
  pickupAt: string;
  returnAt?: string | null;
  hours?: number | null;
  driveSeconds?: number | null;
  waitMinutes?: number;
  distanceMeters?: number | null;
  cars: { key: string; count: number }[];
  customRates?: Record<string, Partial<Record<DayKind, number>>>;
  customKm?: CustomKmRates;
  rateOverrides?: RateOverrides;
  suggested?: boolean;
  extras?: ExtraPick[];
  closeProtection?: CloseProtectionTierKey | string | null;
  closeProtectionRates?: CloseProtectionRateOverrides | null;
  minHours?: number;
};

export function priceBooking(input: PriceInput): Price | null {
  const overrides = input.rateOverrides ?? activeOverrides;
  const floor = Number.isFinite(input.minHours) && (input.minHours as number) >= 1 ? Math.ceil(input.minHours as number) : MIN_HOURS;
  const timed = billedHours({ hours: input.hours, driveSeconds: input.driveSeconds, waitMinutes: input.waitMinutes }, floor);
  const hours = timed ?? Math.max(floor, Math.ceil((input.waitMinutes ?? 0) / 60));
  const hourly = Boolean(input.hours && input.hours > 0);
  const distance = !hourly && input.distanceMeters && Number.isFinite(input.distanceMeters) && input.distanceMeters > 0 ? Math.round(input.distanceMeters / 1000) : null;
  const km = distance === null ? null : { distance, lines: kmLines(input.cars, hours, distance, input.segment, overrides, input.customRates, input.customKm) };
  const legs: PriceLeg[] = [];
  for (const [leg, at] of [["outward", input.pickupAt], ["return", input.returnAt]] as const) {
    if (!at) continue;
    const day = dayKind(at);
    if (!day) return null;
    const parts = hoursByDay(at, hours);
    const lines: PriceLine[] = [];
    for (const car of input.cars) {
      const known = normalizeVehicleKey(car.key);
      const custom = input.customRates?.[car.key];
      const key = known ?? (custom ? car.key : null);
      if (!key || !Number.isInteger(car.count) || car.count < 1) continue;
      for (const part of parts) {
        const customDay = overrides[car.key]?.[input.segment]?.[part.day] ?? custom?.[part.day] ?? null;
        const customWeekday = overrides[car.key]?.[input.segment]?.weekday ?? custom?.weekday ?? null;
        const rate = known
          ? hourlyRate(known, input.segment, part.day, overrides)
          : typeof customDay === "number" && customDay > 0
            ? customDay
            : part.day !== "weekday" && typeof customWeekday === "number" && customWeekday > 0
              ? customWeekday
              : null;
        if (rate == null) continue;
        lines.push({ key, count: car.count, rate, amount: rate * part.hours * car.count, day: part.day, hours: part.hours });
      }
    }
    if (lines.length === 0) return null;
    legs.push({ leg, at, day, hours, lines, ...(km ? { km } : {}) });
  }
  if (legs.length === 0) return null;
  const rides = legs.reduce((sum, leg) => sum + leg.lines.reduce((n, line) => n + line.amount, 0) + (leg.km?.lines ?? []).reduce((n, line) => n + line.amount, 0), 0);
  const vat = vatOnRides(input.segment, rides, legs);
  const fee = SERVICE_FEE_CENTS;
  const feeVat = Math.round(fee * SERVICE_FEE_VAT_RATE);
  const cpTier = normalizeCloseProtectionTier(input.closeProtection);
  const cpLine = priceCloseProtection(cpTier, input.closeProtectionRates);
  const baseExtras = priceExtras(input.extras ?? [], {
    segment: input.segment,
    legHours: legs.map((leg) => leg.hours),
    trailerRates: trailerHourlyRates(overrides),
  });
  const extras: ExtraLine[] = cpLine
    ? [
        ...baseExtras,
        {
          key: cpLine.key,
          count: 1,
          unit: cpLine.amount,
          amount: cpLine.amount,
          vatRate: cpLine.vatRate,
          vat: cpLine.vat,
          ...(cpLine.fromRate ? { fromRate: true } : {}),
          ...(cpLine.onRequest ? { onRequest: true } : {}),
        },
      ]
    : baseExtras;
  const extrasNet = extras.reduce((sum, line) => sum + line.amount, 0);
  const extrasVat = extras.reduce((sum, line) => sum + line.vat, 0);
  return {
    version: RATE_CARD_VERSION,
    segment: input.segment,
    legs,
    rides,
    vat,
    fee,
    feeVat,
    ...(extras.length > 0 ? { extras, extrasVat } : {}),
    ...(cpTier
      ? {
          closeProtectionTier: cpTier,
          closeProtectionSelected: true,
          closeProtectionLabel: closeProtectionPackageTitle(cpTier),
          closeProtectionRateCents: cpLine?.amount ?? 0,
        }
      : {}),
    ...(cpLine?.onRequest ? { onRequest: true, pricePending: true, requiresManualQuote: true } : {}),
    total: rides + vat + fee + feeVat + extrasNet + extrasVat,
    exact: timed !== null && !input.suggested && (hourly || distance !== null) && !cpLine?.fromRate && !cpLine?.onRequest,
    ...(!hourly && input.distanceMeters && Number.isFinite(input.distanceMeters) && input.distanceMeters > 0 ? { distanceMeters: input.distanceMeters } : {}),
    ...(!hourly && input.driveSeconds && Number.isFinite(input.driveSeconds) && input.driveSeconds > 0 ? { driveSeconds: input.driveSeconds } : {}),
  };
}

function vatOnRides(segment: Segment, rides: number, legs: PriceLeg[]): number {
  let residual = 0;
  let covered = 0;
  for (const leg of legs) {
    for (const line of leg.lines) {
      const gross = customerHourly(line.key, segment, line.day ?? leg.day);
      if (gross == null) continue;
      const hours = line.hours ?? leg.hours;
      residual += gross * hours * line.count - line.amount;
      covered += line.amount;
    }
  }
  return residual + Math.round((rides - covered) * VAT_RATE);
}

function kmLines(
  cars: PriceInput["cars"],
  hours: number,
  distance: number,
  segment: Segment,
  overrides: RateOverrides,
  customRates?: PriceInput["customRates"],
  customKm?: CustomKmRates,
): KmLine[] {
  const lines: KmLine[] = [];
  for (const car of cars) {
    if (isTrailerKey(car.key)) continue;
    const known = normalizeVehicleKey(car.key);
    const key = known ?? (customRates?.[car.key] || customKm?.[car.key] || overrides[car.key] ? car.key : null);
    if (!key || !Number.isInteger(car.count) || car.count < 1) continue;
    const overriddenKm = kmPerHour(car.key, overrides);
    const customPerHour = customKm?.[car.key]?.includedKmPerHour;
    const perHour =
      overriddenKm ??
      (typeof customPerHour === "number" && Number.isFinite(customPerHour) && customPerHour >= 0 ? Math.round(customPerHour) : null) ??
      (known ? KM_PER_HOUR[known] : 40);
    if (perHour == null) continue;
    const included = hours * perHour;
    const extra = Math.max(0, distance - included);
    if (extra === 0) continue;
    const rateField = segment === "corporate" ? "corporateRatePerKm" : "publicRatePerKm";
    const ovRate = (known ? overrides[known]?.[rateField] : undefined) ?? overrides[car.key]?.[rateField];
    const customRate = customKm?.[car.key]?.[rateField];
    const rate =
      typeof ovRate === "number" && Number.isFinite(ovRate) && ovRate > 0
        ? Math.round(ovRate)
        : typeof customRate === "number" && Number.isFinite(customRate) && customRate > 0
          ? Math.round(customRate)
          : extraKmRate(segment, car.key, overrides);
    lines.push({ key, count: car.count, included, extra, rate, amount: extra * rate * car.count });
  }
  return lines;
}

export function priceNet(p: Price): number {
  return p.total - p.vat - (p.feeVat ?? 0) - (p.extrasVat ?? 0);
}

const extraLines = (p: { extras?: unknown } | null | undefined): { vatRate?: number; vat?: unknown; amount?: unknown }[] =>
  (Array.isArray(p?.extras) ? p.extras : []).filter((line): line is { vatRate?: number; vat?: unknown; amount?: unknown } => !!line && typeof line === "object");

export function vatByRate(p: Price): { low: number; high: number } {
  const low = extraLines(p).filter((line) => line.vatRate === VAT_RATE).reduce((sum, line) => sum + (centsOf(line.vat) ?? 0), 0);
  return { low: (centsOf(p?.vat) ?? 0) + low, high: (centsOf(p?.feeVat) ?? 0) + (centsOf(p?.extrasVat) ?? 0) - low };
}

export const hasHighRateExtras = (p: Price) =>
  extraLines(p).some((line) => line.vatRate === SERVICE_FEE_VAT_RATE && (centsOf(line.amount) ?? 0) > 0);

/** True when a booking's stored priceEstimate already contains a pre-generated/selected Close Protection item. */
export function hasPreGeneratedCloseProtection(price: Price | null | undefined): boolean {
  if (!price) return false;
  if (Array.isArray(price.extras) && price.extras.some((line) => isCloseProtectionExtraLine(line) || line.onRequest)) {
    return true;
  }
  return Boolean(
    price.closeProtectionSelected ||
      price.closeProtectionTier ||
      (typeof price.customSecurityCents === "number" && price.customSecurityCents > 0) ||
      (typeof price.closeProtectionRateCents === "number" && price.closeProtectionRateCents > 0),
  );
}

/**
 * Applies an Admin-entered custom Close Protection net amount (cents excl. 21% VAT) onto a booking's
 * price breakdown, replacing any pre-generated/existing Close Protection item in a single pass so
 * extras VAT and grand total never sum old and manual Close Protection amounts.
 */
export function applyCustomCloseProtectionRate(
  price: Price,
  customNetCents: number,
  options?: { tier?: CloseProtectionTierKey | null; label?: string; closeProtection?: unknown },
): Price {
  const net = Math.max(0, Math.round(customNetCents));
  const vatAmount = closeProtectionVatCents(net);
  const tier: CloseProtectionTierKey = options?.tier ?? price.closeProtectionTier ?? "cp_24h_2officers";
  const label = options?.label?.trim() || price.closeProtectionLabel || closeProtectionPackageTitle(tier);
  // Strip ALL existing Close Protection / on-request lines first so only one CP line exists.
  const nonCpExtras: ExtraLine[] = (Array.isArray(price.extras) ? price.extras : []).filter(
    (line) => !isCloseProtectionExtraLine(line) && !line.onRequest,
  );
  const updatedExtras: ExtraLine[] = [
    ...nonCpExtras,
    {
      key: tier,
      count: 1,
      unit: net,
      amount: net,
      vatRate: CLOSE_PROTECTION_VAT_RATE,
      vat: vatAmount,
    },
  ];
  const extrasNet = updatedExtras.reduce((sum, line) => sum + (centsOf(line.amount) ?? 0), 0);
  const extrasVat = updatedExtras.reduce((sum, line) => sum + (centsOf(line.vat) ?? 0), 0);
  const rides = centsOf(price.rides) ?? 0;
  const ridesVat = centsOf(price.vat) ?? 0;
  const fee = centsOf(price.fee) ?? SERVICE_FEE_CENTS;
  const feeVat = centsOf(price.feeVat) ?? Math.round(fee * SERVICE_FEE_VAT_RATE);
  const singleEntry = {
    tier,
    packageKey: tier,
    description: label,
    amountExclVat: Math.round(net) / 100,
    vatRate: CLOSE_PROTECTION_VAT_RATE,
  };
  const normalizedCpList =
    Array.isArray(options?.closeProtection) && options.closeProtection.length > 0 && typeof options.closeProtection[0] === "object" && options.closeProtection[0] !== null
      ? [{ ...(options.closeProtection[0] as Record<string, unknown>), ...singleEntry }]
      : [singleEntry];
  return {
    ...price,
    extras: updatedExtras,
    extrasVat,
    closeProtectionTier: tier,
    closeProtectionSelected: true,
    closeProtectionLabel: label,
    closeProtectionRateCents: net,
    closeProtection: normalizedCpList,
    customSecurityCents: net,
    onRequest: false,
    pricePending: false,
    requiresManualQuote: false,
    exact: true,
    total: rides + ridesVat + fee + feeVat + extrasNet + extrasVat,
  };
}

/** Removes booking-level Close Protection line items and recalculates totals. */
export function removeCloseProtectionFromPrice(price: Price): Price {
  const remainingExtras = (Array.isArray(price.extras) ? price.extras : []).filter(
    (line) => !isCloseProtectionExtraLine(line) && !line.onRequest,
  );
  const extrasNet = remainingExtras.reduce((sum, line) => sum + (centsOf(line.amount) ?? 0), 0);
  const extrasVat = remainingExtras.reduce((sum, line) => sum + (centsOf(line.vat) ?? 0), 0);
  const rides = centsOf(price.rides) ?? 0;
  const ridesVat = centsOf(price.vat) ?? 0;
  const fee = centsOf(price.fee) ?? SERVICE_FEE_CENTS;
  const feeVat = centsOf(price.feeVat) ?? Math.round(fee * SERVICE_FEE_VAT_RATE);
  const next: Price = {
    ...price,
    total: rides + ridesVat + fee + feeVat + extrasNet + extrasVat,
  };
  if (remainingExtras.length > 0) {
    next.extras = remainingExtras;
    next.extrasVat = extrasVat;
  } else {
    delete next.extras;
    delete next.extrasVat;
  }
  delete next.closeProtectionTier;
  delete next.closeProtectionSelected;
  delete next.closeProtectionLabel;
  delete next.closeProtectionRateCents;
  delete next.closeProtection;
  delete next.customSecurityCents;
  delete next.onRequest;
  delete next.pricePending;
  delete next.requiresManualQuote;
  return next;
}

export function centsOf(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() !== "") {
    const amount = Number(value);
    if (Number.isFinite(amount)) return amount;
  }
  return null;
}

export function storedQuoteEuros(price: { total?: unknown } | null | undefined): string | null {
  const cents = centsOf(price?.total);
  if (cents == null) return null;
  return (cents / 100).toFixed(2);
}

export function bookingTotalEuros(request: {
  priceEstimate?: { total?: unknown } | null;
  quotedAmount?: string | number | null;
}): string | null {
  if (request.quotedAmount != null && request.quotedAmount !== "") {
    const amount = Number(request.quotedAmount);
    if (Number.isFinite(amount)) return amount.toFixed(2);
  }
  return storedQuoteEuros(request.priceEstimate);
}

export const lineDay = (leg: PriceLeg, line: PriceLine): { day: DayKind; hours: number } => ({
  day: line?.day ?? leg?.day ?? "weekday",
  hours: line?.hours ?? leg?.hours ?? 0,
});

export const legSpansDays = (leg: PriceLeg) => new Set((Array.isArray(leg?.lines) ? leg.lines : []).map((l) => lineDay(leg, l).day)).size > 1;

export function formatCurrency(amount: number): string {
  const value = Number(amount);
  const rounded = Number.isFinite(value) ? Number(value.toFixed(2)) : 0;
  return new Intl.NumberFormat("nl-NL", {
    style: "currency",
    currency: "EUR",
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(rounded);
}

export function formatCurrencyEn(amount: number): string {
  const value = Number(amount);
  const rounded = Number.isFinite(value) ? Number(value.toFixed(2)) : 0;
  return new Intl.NumberFormat("en-IE", {
    style: "currency",
    currency: "EUR",
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(rounded);
}

export function formatCents(cents: number, locale: string): string {
  void locale;
  return formatCurrency(cents / 100);
}

export function formatCentsEn(cents: number): string {
  return formatCurrencyEn(cents / 100);
}