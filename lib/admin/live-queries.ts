import "server-only";
import { and, asc, count, desc, eq, isNotNull, isNull, lt, or, sql } from "drizzle-orm";
import { cache } from "react";
import { bookingEuros } from "@/lib/admin/queries";
import { bookingTotalEuros, defaultExtraKmRate, defaultKmPerHour, RATE_OVERRIDES_KEY, type RateOverrides } from "@/lib/pricing/rates";
import { requireAdmin } from "@/lib/auth/session";
import { comingSoonKeys, unitIsAvailable } from "@/lib/fleet/catalog";
import { displayVehicleName, FLEET, isTrailerKey, isTrailerVehicle, normalizeVehicleKey, vehicleByKey } from "@/lib/fleet/vehicles";
import { db, schema } from "@/lib/db";
import { isMissingColumnError } from "@/lib/db/vehicle-km-columns";

const { vehicles: v, quoteRequests: q, drivers: d, requestEvents: ev, adminUsers, corporateContacts: c } = schema;

// --- Dispatch ---
export type DispatchVehicleRow = {
  id: string;
  name: string;
  plate: string | null;
  color: string | null;
  batterySoC: number;
  rangeKm: number;
  status: string;
  iltPermitStatus: string;
};

export const getDispatchVehicles = cache(async (): Promise<DispatchVehicleRow[]> => {
  await requireAdmin();
  return db
    .select({
      id: v.id,
      name: v.name,
      plate: v.licensePlate,
      color: v.color,
      batterySoC: v.batterySoC,
      rangeKm: sql<number>`coalesce(${v.evRangeKm}, 0)`.mapWith(Number),
      status: v.status,
      iltPermitStatus: v.iltPermitStatus,
    })
    .from(v)
    .orderBy(asc(v.name));
});

export type DispatchTripRow = {
  id: string;
  reference: string;
  clientName: string;
  entity: string | null;
  vehicleId: string | null;
  service: string;
  pickupAt: string | null;
  durationHours: number | null;
  collection: string | null;
  destination: string | null;
  flightNumber: string | null;
  returnAt: string | null;
  status: string;
};

export const getDispatchTrips = cache(async (): Promise<DispatchTripRow[]> => {
  await requireAdmin();
  return db
    .select({
      id: q.id,
      reference: q.reference,
      clientName: q.name,
      entity: q.entity,
      vehicleId: q.vehicle,
      service: q.service,
      pickupAt: q.pickupAt,
      durationHours: q.durationHours,
      collection: q.collection,
      destination: q.destination,
      flightNumber: q.flightNumber,
      returnAt: q.returnAt,
      status: q.status,
    })
    .from(q)
    .where(
      and(
        eq(q.status, "confirmed"),
        isNotNull(q.pickupAt),
        sql`GREATEST(${q.pickupAt}::timestamp, COALESCE(${q.returnAt}::timestamp, ${q.pickupAt}::timestamp)) >= (NOW() AT TIME ZONE 'Europe/Amsterdam') - INTERVAL '1 day'`
      )
    )
    .orderBy(asc(q.pickupAt))
    .limit(50);
});

// --- Financials ---
export type FinancialSummary = {
  totalRevenue9pct: number;
  totalRevenue21pct: number;
  totalRevenue0pct: number;
  confirmedCount: number;
  completedCount: number;
};

export const getFinancialSummary = cache(async (): Promise<FinancialSummary> => {
  await requireAdmin();
  const [row] = await db
    .select({
      r9: sql<number>`coalesce(round(sum(${bookingEuros()}) filter (where ${q.status} in ('confirmed', 'completed') and ${q.pickupAt} is not null and date_trunc('month', ${q.pickupAt}) = date_trunc('month', (now() at time zone 'Europe/Amsterdam')) and ${q.service}::text <> 'bespoke'), 2), 0)`,
      r21: sql<number>`coalesce(round(sum(${bookingEuros()}) filter (where ${q.status} in ('confirmed', 'completed') and ${q.pickupAt} is not null and date_trunc('month', ${q.pickupAt}) = date_trunc('month', (now() at time zone 'Europe/Amsterdam')) and ${q.service}::text = 'bespoke'), 2), 0)`,
      r0: sql<number>`0`,
      confirmed: sql<number>`count(*) filter (where ${q.status} = 'confirmed')`.mapWith(Number),
      completed: sql<number>`count(*) filter (where ${q.status} = 'completed')`.mapWith(Number),
    })
    .from(q);

  return {
    totalRevenue9pct: Number(row?.r9 ?? 0),
    totalRevenue21pct: Number(row?.r21 ?? 0),
    totalRevenue0pct: Number(row?.r0 ?? 0),
    confirmedCount: Number(row?.confirmed ?? 0),
    completedCount: Number(row?.completed ?? 0),
  };
});

export type DriverPayoutRow = {
  id: string;
  name: string;
  phone: string | null;
  partner: boolean;
  vehicle: string | null;
  active: boolean;
  taxipasExpiry: string | null;
  vogExpiry: string | null;
};

export const getDriverPayoutRows = cache(async (): Promise<DriverPayoutRow[]> => {
  await requireAdmin();
  return db
    .select({
      id: d.id,
      name: d.name,
      phone: d.phone,
      partner: d.partner,
      vehicle: d.vehicle,
      active: d.active,
      taxipasExpiry: d.taxipasExpiry,
      vogExpiry: d.vogExpiry,
    })
    .from(d)
    .where(eq(d.active, true))
    .orderBy(asc(d.name));
});

// --- Audit ---
export type AuditEventRow = {
  id: string;
  requestId: string;
  event: string;
  params: Record<string, unknown> | null;
  createdAt: Date;
  adminName: string | null;
  requestRef: string | null;
};

export const getRecentAuditEvents = cache(async (limit = 50): Promise<AuditEventRow[]> => {
  await requireAdmin();
  return db
    .select({
      id: ev.id,
      requestId: ev.requestId,
      event: ev.event,
      params: ev.params,
      createdAt: ev.createdAt,
      adminName: adminUsers.name,
      requestRef: q.reference,
    })
    .from(ev)
    .leftJoin(adminUsers, eq(adminUsers.id, ev.adminId))
    .leftJoin(q, eq(q.id, ev.requestId))
    .orderBy(desc(ev.createdAt))
    .limit(limit) as unknown as Promise<AuditEventRow[]>;
});

// --- System counts ---
export type SystemCountsRow = {
  totalVehicles: number;
  availableVehicles: number;
  activeDrivers: number;
  totalRequests: number;
  openRequests: number;
};

export const getSystemCounts = cache(async (): Promise<SystemCountsRow> => {
  await requireAdmin();
  const [vehicleRows, [dRow], [qRow], soon] = await Promise.all([
    db.select({ id: v.id, modelKey: v.modelKey, status: v.status }).from(v),
    db.select({ active: count() }).from(d).where(eq(d.active, true)),
    db
      .select({
        total: count(),
        open: sql<number>`count(*) filter (where ${q.status} in ('new','contacted','quoted'))`.mapWith(Number),
      })
      .from(q),
    comingSoonKeys(),
  ]);

  return {
    totalVehicles: vehicleRows.length,
    availableVehicles: vehicleRows.filter((row) => unitIsAvailable(row, soon)).length,
    activeDrivers: dRow?.active ?? 0,
    totalRequests: qRow?.total ?? 0,
    openRequests: qRow?.open ?? 0,
  };
});

// --- Full vehicle list ---
export type VehicleRow = {
  id: string;
  name: string;
  vin: string | null;
  licensePlate: string | null;
  color: string | null;
  evRangeKm: number | null;
  electricRange: string | null;
  minBookingHours: number | null;
  maxBookingHours: number | null;
  luxuryFeatures: string | null;
  luggageDescription: string | null;
  amenities: string[];
  batterySoC: number;
  status: string;
  apkExpiry: string | null;
  insuranceExpiry: string | null;
  iltPermitStatus: string;
  images: string[];
  seats: number | null;
  luggage: number | null;
  rateWeekday: number | null;
  rateSaturday: number | null;
  rateSunday: number | null;
  corpRateWeekday?: number | null;
  corpRateSaturday?: number | null;
  corpRateSunday?: number | null;
  includedKmPerHour: number | null;
  corporateRatePerKm: number | null;
  publicRatePerKm: number | null;
  /** The printed model it was registered as (lib/fleet/vehicles.ts), or null for a car typed in by hand */
  modelKey: string | null;
  updatedAt: Date;
};

export type KmRateCardRow = {
  key: string;
  name: string;
  isTrailer: boolean;
  isCustom?: boolean;
  includedKmPerHour: number | null;
  corporateRatePerKm: number | null;
  publicRatePerKm: number | null;
  defaultIncludedKmPerHour: number | null;
  defaultCorporateRatePerKm: number | null;
  defaultPublicRatePerKm: number | null;
};

/** Drizzle `date` columns are calendar days (`YYYY-MM-DD`). Keep that shape for the fleet table. */
function asCalendarDate(value: string | Date | null): string | null {
  if (!value) return null;
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) return null;
    return value.toISOString().slice(0, 10);
  }
  const match = /^(\d{4}-\d{2}-\d{2})/.exec(value);
  return match ? match[1] : null;
}

export const getAllVehicles = cache(async (): Promise<VehicleRow[]> => {
  await requireAdmin();
  const readVehicles = async () => {
    try {
      return await db
        .select({
          id: v.id,
          name: v.name,
          vin: v.vin,
          licensePlate: v.licensePlate,
          color: v.color,
          evRangeKm: v.evRangeKm,
          batterySoC: v.batterySoC,
          status: v.status,
          apkExpiry: v.apkExpiry,
          insuranceExpiry: v.insuranceExpiry,
          iltPermitStatus: v.iltPermitStatus,
          images: v.images,
          seats: v.seats,
          luggage: v.luggage,
          rateWeekday: v.rateWeekday,
          rateSaturday: v.rateSaturday,
          rateSunday: v.rateSunday,
          includedKmPerHour: v.includedKmPerHour,
          corporateRatePerKm: v.corporateRatePerKm,
          publicRatePerKm: v.publicRatePerKm,
          electricRange: v.electricRange,
          minBookingHours: v.minBookingHours,
          maxBookingHours: v.maxBookingHours,
          luxuryFeatures: v.luxuryFeatures,
          luggageDescription: v.luggageDescription,
          amenities: v.amenities,
          modelKey: v.modelKey,
          updatedAt: v.updatedAt,
        })
        .from(v)
        .orderBy(asc(v.name));
    } catch (error) {
      if (!isMissingColumnError(error)) throw error;
      const legacy = {
        id: v.id,
        name: v.name,
        vin: v.vin,
        licensePlate: v.licensePlate,
        color: v.color,
        evRangeKm: v.evRangeKm,
        batterySoC: v.batterySoC,
        status: v.status,
        apkExpiry: v.apkExpiry,
        insuranceExpiry: v.insuranceExpiry,
        iltPermitStatus: v.iltPermitStatus,
        images: v.images,
        seats: v.seats,
        luggage: v.luggage,
        rateWeekday: v.rateWeekday,
        rateSaturday: v.rateSaturday,
        rateSunday: v.rateSunday,
        modelKey: v.modelKey,
        updatedAt: v.updatedAt,
      };
      const blankKm = { includedKmPerHour: null, corporateRatePerKm: null, publicRatePerKm: null };
      const blankModal = {
        electricRange: null as string | null,
        minBookingHours: null as number | null,
        maxBookingHours: null as number | null,
        luxuryFeatures: null as string | null,
        luggageDescription: null as string | null,
      };
      try {
        const base = await db
          .select({
            ...legacy,
            electricRange: v.electricRange,
            minBookingHours: v.minBookingHours,
            maxBookingHours: v.maxBookingHours,
            luxuryFeatures: v.luxuryFeatures,
            luggageDescription: v.luggageDescription,
            amenities: v.amenities,
          })
          .from(v)
          .orderBy(asc(v.name));
        return base.map((row) => ({ ...row, ...blankKm, amenities: row.amenities ?? [] }));
      } catch (inner) {
        if (!isMissingColumnError(inner)) throw inner;
        const base = await db.select(legacy).from(v).orderBy(asc(v.name));
        return base.map((row) => ({ ...row, ...blankKm, ...blankModal, amenities: [] as string[] }));
      }
    }
  };

  const [rows, settingRows] = await Promise.all([
    readVehicles(),
    db
      .select({ value: schema.appSettings.value })
      .from(schema.appSettings)
      .where(eq(schema.appSettings.key, RATE_OVERRIDES_KEY))
      .limit(1)
      .catch(() => [] as { value: unknown }[]),
  ]);

  const overrides =
    settingRows[0]?.value && typeof settingRows[0].value === "object"
      ? (settingRows[0].value as RateOverrides)
      : {};

  return rows.map((row) => {
    const ovKey = normalizeVehicleKey(row.modelKey ?? row.id) ?? row.id;
    const pubOv = overrides[ovKey]?.public;
    const corpOv = overrides[ovKey]?.corporate;
    const kmOv = overrides[ovKey];
    const trailer = isTrailerVehicle(row);
    return {
      ...row,
      name: displayVehicleName(row.name),
      images: row.images ?? [],
      amenities: row.amenities ?? [],
      apkExpiry: asCalendarDate(row.apkExpiry),
      insuranceExpiry: asCalendarDate(row.insuranceExpiry),
      rateWeekday: row.rateWeekday ?? pubOv?.weekday ?? null,
      rateSaturday: row.rateSaturday ?? pubOv?.saturday ?? null,
      rateSunday: row.rateSunday ?? pubOv?.sunday ?? null,
      corpRateWeekday: corpOv?.weekday ?? null,
      corpRateSaturday: corpOv?.saturday ?? null,
      corpRateSunday: corpOv?.sunday ?? null,
      includedKmPerHour: trailer ? null : (row.includedKmPerHour ?? kmOv?.includedKmPerHour ?? null),
      corporateRatePerKm: row.corporateRatePerKm ?? kmOv?.corporateRatePerKm ?? null,
      publicRatePerKm: row.publicRatePerKm ?? kmOv?.publicRatePerKm ?? null,
    };
  });
});

export async function getKmRateCardRows(): Promise<KmRateCardRow[]> {
  await requireAdmin();
  const [vehicleRows, settingRows] = await Promise.all([
    getAllVehicles(),
    db
      .select({ value: schema.appSettings.value })
      .from(schema.appSettings)
      .where(eq(schema.appSettings.key, RATE_OVERRIDES_KEY))
      .limit(1)
      .catch(() => [] as { value: unknown }[]),
  ]);
  const overrides =
    settingRows[0]?.value && typeof settingRows[0].value === "object"
      ? (settingRows[0].value as RateOverrides)
      : {};

  const firstUnitByKey = new Map<string, VehicleRow>();
  const sortedUnits = [...vehicleRows].sort((a, b) => Number(b.status === "available") - Number(a.status === "available") || b.updatedAt.getTime() - a.updatedAt.getTime());
  for (const unit of sortedUnits) {
    const key = isTrailerVehicle(unit) ? "trailer" : (normalizeVehicleKey(unit.modelKey ?? unit.id) ?? unit.id);
    if (!firstUnitByKey.has(key)) firstUnitByKey.set(key, unit);
  }

  const rows: KmRateCardRow[] = FLEET.map((car) => {
    const unit = firstUnitByKey.get(car.key);
    const ov = overrides[car.key];
    return {
      key: car.key,
      name: unit?.name || car.name,
      isTrailer: false,
      includedKmPerHour: unit?.includedKmPerHour ?? ov?.includedKmPerHour ?? null,
      corporateRatePerKm: unit?.corporateRatePerKm ?? ov?.corporateRatePerKm ?? null,
      publicRatePerKm: unit?.publicRatePerKm ?? ov?.publicRatePerKm ?? null,
      defaultIncludedKmPerHour: defaultKmPerHour(car.key),
      defaultCorporateRatePerKm: defaultExtraKmRate("corporate", car.key),
      defaultPublicRatePerKm: defaultExtraKmRate("public", car.key),
    };
  });

  for (const unit of vehicleRows) {
    if (normalizeVehicleKey(unit.modelKey ?? unit.id)) continue;
    if (isTrailerVehicle(unit)) continue;
    const ov = overrides[unit.id];
    rows.push({
      key: unit.id,
      name: unit.name,
      isTrailer: false,
      isCustom: true,
      includedKmPerHour: unit.includedKmPerHour ?? ov?.includedKmPerHour ?? null,
      corporateRatePerKm: unit.corporateRatePerKm ?? ov?.corporateRatePerKm ?? null,
      publicRatePerKm: unit.publicRatePerKm ?? ov?.publicRatePerKm ?? null,
      defaultIncludedKmPerHour: 40,
      defaultCorporateRatePerKm: defaultExtraKmRate("corporate"),
      defaultPublicRatePerKm: defaultExtraKmRate("public"),
    });
  }

  const trailerUnit = firstUnitByKey.get("trailer");
  const trailerOv = overrides.trailer ?? (isTrailerKey("luggage_trailer") ? overrides.luggage_trailer : undefined);
  rows.push({
    key: "trailer",
    name: trailerUnit?.name || "Luggage Trailer",
    isTrailer: true,
    includedKmPerHour: null,
    corporateRatePerKm: trailerUnit?.corporateRatePerKm ?? trailerOv?.corporateRatePerKm ?? null,
    publicRatePerKm: trailerUnit?.publicRatePerKm ?? trailerOv?.publicRatePerKm ?? null,
    defaultIncludedKmPerHour: null,
    defaultCorporateRatePerKm: null,
    defaultPublicRatePerKm: null,
  });

  return rows;
}

export type VehicleServiceRow = { id: string; vehicleId: string; vehicleName: string; serviceType: string; serviceDate: string; notes: string | null };

/** Service days still to come, soonest first. */
export const getUpcomingServices = cache(async (): Promise<VehicleServiceRow[]> => {
  await requireAdmin();
  const s = schema.vehicleServices;
  const rows = await db
    .select({ id: s.id, vehicleId: s.vehicleId, vehicleName: v.name, serviceType: s.serviceType, serviceDate: s.serviceDate, notes: s.notes })
    .from(s)
    .innerJoin(v, eq(v.id, s.vehicleId))
    .where(sql`${s.serviceDate} >= (now() at time zone 'Europe/Amsterdam')::date`)
    .orderBy(asc(s.serviceDate));
  return rows.map((row) => ({ ...row, serviceDate: asCalendarDate(row.serviceDate) ?? String(row.serviceDate) }));
});

export type FleetUsage = { completed: number; active: number; revenue: number };

/** Completed journeys, open bookings, and confirmed revenue for each assigned vehicle. */
export const getFleetUsage = cache(async (): Promise<Record<string, FleetUsage>> => {
  await requireAdmin();
  const rows = await db
    .select({
      vehicle: q.vehicle,
      completed: sql<number>`count(*) filter (where ${q.status} = 'completed')`.mapWith(Number),
      active: sql<number>`count(*) filter (where ${q.status} in ('new', 'contacted', 'quoted', 'confirmed', 'paid'))`.mapWith(Number),
      revenue: sql<string>`coalesce(round(sum(${bookingEuros()}) filter (where ${q.status} in ('confirmed', 'completed')), 2), 0)`,
    })
    .from(q)
    .where(isNotNull(q.vehicle))
    .groupBy(q.vehicle);

  const usage: Record<string, FleetUsage> = {};
  for (const row of rows) {
    if (!row.vehicle) continue;
    usage[row.vehicle] = {
      completed: Number(row.completed ?? 0),
      active: Number(row.active ?? 0),
      revenue: Number(row.revenue ?? 0),
    };
  }
  return usage;
});

// --- Corporate Partners ---
export type PartnerBookingSummary = {
  id: string;
  reference: string;
  status: string;
  collection: string | null;
  destination: string | null;
  pickupAt: string | null;
  amount: number;
  passengerName: string;
};

export type PartnerBilling = {
  street: string;
  postcode: string;
  city: string;
  country: string;
  vatNumber: string;
  invoiceEmail: string;
};

export type CorporatePartnerRow = {
  id: string;
  companyName: string;
  kvk: string;
  bookerName: string;
  bookerRole: string;
  email: string;
  phone: string;
  preferredVehicle: string;
  preferredVehicleKey: string | null;
  preferredContact: "email" | "phone" | "whatsapp" | null;
  paymentTermsDays: 7 | 14 | 30 | null;
  /** What the partner asked for at sign-up; the team decides paymentTermsDays */
  requestedPaymentTermsDays: number | null;
  introducerId: string | null;
  introducerName: string | null;
  status: "Active" | "Pending 2FA" | "Suspended";
  totalSpend: number;
  activeBookings: number;
  partnershipSince: string;
  bookings: PartnerBookingSummary[];
  billing: PartnerBilling;
};

function billingOf(contact: {
  billingStreet: string | null;
  billingPostcode: string | null;
  billingCity: string | null;
  billingCountry: string | null;
  vatNumber: string | null;
  invoiceEmail: string | null;
}): PartnerBilling {
  return {
    street: contact.billingStreet ?? "",
    postcode: contact.billingPostcode ?? "",
    city: contact.billingCity ?? "",
    country: contact.billingCountry || "",
    vatNumber: contact.vatNumber ?? "",
    invoiceEmail: contact.invoiceEmail ?? "",
  };
}

const OPEN_BOOKING = ["new", "contacted", "quoted", "confirmed", "paid"];

function bookingEurosOf(row: { quotedAmount: string | null; priceEstimate?: { total?: unknown } | null }): number {
  return Number(bookingTotalEuros(row) ?? 0);
}

function asBookingSummary(row: {
  id: string;
  reference: string;
  status: string;
  collection: string | null;
  destination: string | null;
  pickupAt: string | null;
  quotedAmount: string | null;
  priceEstimate?: { total?: unknown } | null;
  passengerName: string | null;
  name: string;
}): PartnerBookingSummary {
  return {
    id: row.id,
    reference: row.reference,
    status: row.status,
    collection: row.collection,
    destination: row.destination,
    pickupAt: row.pickupAt,
    amount: bookingEurosOf(row),
    passengerName: row.passengerName || row.name,
  };
}

/**
 * Partners the directory lists: a verified account that can sign in, not locked, and not archived.
 * The dashboard's corporate-partner figure uses the same predicate, so the two counts stay equal.
 */
export function listedCorporatePartners() {
  return and(isNotNull(c.verifiedAt), isNotNull(c.passwordHash), or(isNull(c.lockedUntil), lt(c.lockedUntil, new Date())), isNull(c.archivedAt));
}

export const getCorporatePartners = cache(async (): Promise<CorporatePartnerRow[]> => {
  await requireAdmin();
  // Reading the directory never changes an account: partners the team adds are verified when they are created
  // (lib/admin/corporate-actions.ts); nothing on the live site was made by the short-lived activation-email flow.

  const [contacts, introducerRows] = await Promise.all([
    db
      .select()
      .from(c)
      .where(listedCorporatePartners())
      .orderBy(asc(c.companyName)),
    db.select({ id: schema.introducers.id, name: schema.introducers.name }).from(schema.introducers),
  ]);
  const introducerNames = new Map(introducerRows.map((person) => [person.id, person.name]));

  if (contacts.length === 0) {
    return [];
  }

  const quotes = await db
    .select({
      id: q.id,
      contactId: q.corporateContactId,
      reference: q.reference,
      amount: q.quotedAmount,
      priceEstimate: q.priceEstimate,
      status: q.status,
      phone: q.phone,
      vehicle: q.vehicle,
      collection: q.collection,
      destination: q.destination,
      pickupAt: q.pickupAt,
      passengerName: q.passengerName,
      name: q.name,
      createdAt: q.createdAt,
    })
    .from(q)
    .where(isNotNull(q.corporateContactId));

  return contacts.map((contact) => {
    const contactQuotes = quotes.filter((quote) => quote.contactId === contact.id);
    const totalSpend = contactQuotes.reduce(
      (sum, item) => sum + (item.status === "cancelled" ? 0 : bookingEurosOf({ quotedAmount: item.amount, priceEstimate: item.priceEstimate })),
      0,
    );
    const activeBookings = contactQuotes.filter((item) => OPEN_BOOKING.includes(item.status)).length;
    const latestPhone = contact.phone?.trim() || contactQuotes.find((item) => item.phone?.trim())?.phone || "—";
    const preferredVehicleKey = contact.preferredVehicle && vehicleByKey(contact.preferredVehicle) ? contact.preferredVehicle : null;
    const preferredVehicle = preferredVehicleKey ? (vehicleByKey(preferredVehicleKey)?.name ?? preferredVehicleKey) : "—";
    const bookings = contactQuotes
      .slice()
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
      .map((item) =>
        asBookingSummary({
          id: item.id,
          reference: item.reference,
          status: item.status,
          collection: item.collection,
          destination: item.destination,
          pickupAt: item.pickupAt,
          quotedAmount: item.amount,
          priceEstimate: item.priceEstimate,
          passengerName: item.passengerName,
          name: item.name,
        }),
      );

    return {
      id: contact.id,
      companyName: contact.companyName || contact.emailDomain || "Enterprise Client",
      kvk: contact.kvkNumber || "—",
      bookerName: contact.name,
      bookerRole: contact.position,
      email: contact.email,
      phone: latestPhone,
      preferredVehicle,
      preferredVehicleKey,
      preferredContact: contact.preferredContact === "email" || contact.preferredContact === "phone" || contact.preferredContact === "whatsapp" ? contact.preferredContact : null,
      paymentTermsDays: contact.paymentTermsDays === 7 || contact.paymentTermsDays === 14 || contact.paymentTermsDays === 30 ? contact.paymentTermsDays : null,
      requestedPaymentTermsDays: contact.requestedPaymentTermsDays ?? null,
      introducerId: contact.introducerId,
      introducerName: contact.introducerId ? (introducerNames.get(contact.introducerId) ?? null) : null,
      status: (contact.lockedUntil && contact.lockedUntil > new Date()
        ? "Suspended"
        : contact.verifiedAt
        ? "Active"
        : "Pending 2FA") as "Active" | "Pending 2FA" | "Suspended",
      totalSpend,
      activeBookings,
      partnershipSince: contact.createdAt.getFullYear().toString(),
      bookings,
      billing: billingOf(contact),
    };
  });
});

export type CorporatePartnerDetail = {
  partner: CorporatePartnerRow;
  contact: typeof schema.corporateContacts.$inferSelect;
  bookings: (typeof schema.quoteRequests.$inferSelect)[];
  totalSpend: number;
  activeCount: number;
  completedCount: number;
};

export const getCorporatePartnerDetail = cache(async (id: string): Promise<CorporatePartnerDetail | null> => {
  await requireAdmin();
  const [contact] = await db.select().from(c).where(eq(c.id, id)).limit(1);
  if (!contact?.verifiedAt || !contact.passwordHash) return null;

  const bookings = await db.select().from(q).where(eq(q.corporateContactId, id)).orderBy(desc(q.createdAt));
  const totalSpend = bookings.reduce((sum, b) => sum + (b.status === "cancelled" ? 0 : bookingEurosOf(b)), 0);
  const activeCount = bookings.filter((b) => OPEN_BOOKING.includes(b.status)).length;
  const completedCount = bookings.filter((b) => b.status === "completed").length;

  const partner: CorporatePartnerRow = {
    id: contact.id,
    companyName: contact.companyName || contact.emailDomain || "Enterprise Client",
    kvk: contact.kvkNumber || "—",
    bookerName: contact.name,
    bookerRole: contact.position,
    email: contact.email,
    phone: bookings.find((b) => Boolean(b.phone))?.phone ?? "—",
    preferredVehicle: contact.preferredVehicle && vehicleByKey(contact.preferredVehicle) ? (vehicleByKey(contact.preferredVehicle)?.name ?? contact.preferredVehicle) : "—",
    preferredVehicleKey: contact.preferredVehicle && vehicleByKey(contact.preferredVehicle) ? contact.preferredVehicle : null,
    preferredContact: contact.preferredContact === "email" || contact.preferredContact === "phone" || contact.preferredContact === "whatsapp" ? contact.preferredContact : null,
    paymentTermsDays: contact.paymentTermsDays === 7 || contact.paymentTermsDays === 14 || contact.paymentTermsDays === 30 ? contact.paymentTermsDays : null,
    requestedPaymentTermsDays: contact.requestedPaymentTermsDays ?? null,
    introducerId: contact.introducerId,
    introducerName: contact.introducerId
      ? ((await db.select({ name: schema.introducers.name }).from(schema.introducers).where(eq(schema.introducers.id, contact.introducerId)).limit(1))[0]?.name ?? null)
      : null,
    status: (contact.lockedUntil && contact.lockedUntil > new Date()
      ? "Suspended"
      : contact.verifiedAt
      ? "Active"
      : "Pending 2FA") as "Active" | "Pending 2FA" | "Suspended",
    totalSpend,
    activeBookings: activeCount,
    partnershipSince: contact.createdAt.getFullYear().toString(),
    bookings: bookings.map((b) => asBookingSummary(b)),
    billing: billingOf(contact),
  };

  return { partner, contact, bookings, totalSpend, activeCount, completedCount };
});

export const listIntroducers = cache(async () => {
  await requireAdmin();
  return db
    .select({ id: schema.introducers.id, name: schema.introducers.name, active: schema.introducers.active })
    .from(schema.introducers)
    .orderBy(asc(schema.introducers.name));
});