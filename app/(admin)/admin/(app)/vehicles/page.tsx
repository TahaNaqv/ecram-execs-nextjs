export const instant = false;
import { requireAdmin } from "@/lib/auth/session";
import type { Metadata } from "next";
import { Suspense } from "react";
import { adminDictionary } from "@/lib/i18n/get-dictionary";
import { getAllVehicles, getFleetUsage, getUpcomingServices } from "@/lib/admin/live-queries";
import { formatStamp } from "@/lib/corporate/format";
import { fleetBaseSetting } from "@/lib/fleet/base-store";
import { interpolate } from "@/lib/i18n/interpolate";
import { FleetBaseCard } from "./base-card";
import { VehiclesComingSoonSync } from "./vehicles-coming-soon-sync";
import { fleetSoonModels, liveRateOverrides, MAX_EXPECTED_LENGTH } from "@/lib/fleet/catalog";
import { readAddonOffers } from "@/lib/addons/offers";
import { displayVehicleName, isTrailerVehicle } from "@/lib/fleet/vehicles";
import { TRAILER_KEY, trailerHourlyRates } from "@/lib/pricing/extras";
import { TrailerCard, type TrailerCardData } from "./trailer-card";

export async function generateMetadata(): Promise<Metadata> {
  const { admin } = await adminDictionary();
  return { title: admin?.vehicles?.title ?? "Fleet & Compliance Management" };
}

function VehiclesSkeleton() {
  return (
    <div className="w-full space-y-8 p-8 animate-pulse">
      <div className="h-8 w-64 rounded bg-zinc-100" />
      <div className="h-96 rounded-xl border border-zinc-200 bg-white" />
    </div>
  );
}

async function VehiclesContent() {
  const me = await requireAdmin();
  const { admin } = await adminDictionary();
  const t = admin?.vehicles ?? {
    title: "Fleet & Compliance Sentinel",
    description:
      "Manage luxury electric vehicle inventory, ILT compliance telemetry, and automated driver credential blocks.",
  };
  const [vehicles, base, usage, services, addonOffers, overrides] = await Promise.all([
    getAllVehicles(),
    fleetBaseSetting(),
    getFleetUsage(),
    getUpcomingServices(),
    readAddonOffers(),
    liveRateOverrides(),
  ]);
  const trailerAddon = addonOffers.find((offer) => offer.key === TRAILER_KEY);
  const trailerRates = trailerHourlyRates(overrides);
  const trailer: TrailerCardData = {
    availability: trailerAddon?.availability ?? "unavailable",
    expected: trailerAddon?.expected ?? null,
    publicCents: trailerRates.public,
    corporateCents: trailerRates.corporate,
    cars: vehicles
      .filter((row) => !isTrailerVehicle(row))
      .map((row) => ({ id: row.id, name: displayVehicleName(row.name), canTow: row.canTowTrailer }))
      .sort((a, b) => a.name.localeCompare(b.name)),
  };
  const saved = base.updatedAt
    ? interpolate(base.updatedBy ? admin.vehicles.baseSavedBy : admin.vehicles.baseSavedAt, {
        name: base.updatedBy ?? "",
        when: formatStamp(base.updatedAt, me.locale),
      })
    : null;

  return (
    <div className="w-full space-y-8 p-6 md:p-8">
      <h1 className="text-2xl font-semibold tracking-tight text-zinc-950">{t.title}</h1>

      <FleetBaseCard
        key={`${base.base?.address ?? ""}|${base.base?.placeId ?? ""}`}
        base={base.base}
        saved={saved}
        locale={me.locale}
        copy={admin.vehicles}
      />

      <TrailerCard data={trailer} maxExpected={MAX_EXPECTED_LENGTH} />

      <VehiclesComingSoonSync
        initialModels={fleetSoonModels(vehicles)}
        maxExpectedLength={MAX_EXPECTED_LENGTH}
        vehicles={vehicles}
        services={services}
        usage={usage}
        copy={admin.vehicles}
        locale={me.locale}
        dateCopy={{
          chooseDate: admin.common.chooseDate,
          previousMonth: admin.common.previousMonth,
          nextMonth: admin.common.nextMonth,
        }}
      />
    </div>
  );
}

export default function AdminVehiclesPage() {
  return (
    <Suspense fallback={<VehiclesSkeleton />}>
      <VehiclesContent />
    </Suspense>
  );
}