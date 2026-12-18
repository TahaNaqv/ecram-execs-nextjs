export const instant = false;
import { requireAdmin } from "@/lib/auth/session";
import type { Metadata } from "next";
import { Suspense } from "react";
import { adminDictionary } from "@/lib/i18n/get-dictionary";
import { getAllVehicles, getFleetUsage, getKmRateCardRows, getUpcomingServices } from "@/lib/admin/live-queries";
import { formatStamp } from "@/lib/corporate/format";
import { fleetBaseSetting } from "@/lib/fleet/base-store";
import { interpolate } from "@/lib/i18n/interpolate";
import { FleetBaseCard } from "./base-card";
import { VehiclesComingSoonSync } from "./vehicles-coming-soon-sync";
import { KmRateCard } from "./km-rate-card";
import { catalogSoonModels, comingSoon, ensureTrailerVehicle, MAX_EXPECTED_LENGTH } from "@/lib/fleet/catalog";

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
  await ensureTrailerVehicle();
  const [vehicles, base, usage, services, soon, kmRows] = await Promise.all([
    getAllVehicles(),
    fleetBaseSetting(),
    getFleetUsage(),
    getUpcomingServices(),
    comingSoon(),
    getKmRateCardRows(),
  ]);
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

      <VehiclesComingSoonSync
        initialSoon={soon}
        initialModels={catalogSoonModels(soon, vehicles)}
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