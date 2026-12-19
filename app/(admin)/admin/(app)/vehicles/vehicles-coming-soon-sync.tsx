"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import type { FleetUsage, VehicleRow, VehicleServiceRow } from "@/lib/admin/live-queries";
import { fleetSoonModels } from "@/lib/fleet/coming-soon";
import type { Locale } from "@/lib/i18n/config";
import type { Dictionary } from "@/lib/i18n/get-dictionary";
import type { AdminDateCopy } from "../../_components/admin-fields";
import { ComingSoonCard, type ComingSoonModel } from "./coming-soon-card";
import { FleetComplianceSentinel } from "./compliance-sentinel";

type VehicleCopy = Dictionary["admin"]["vehicles"];

/**
 * The booking-form card and the fleet table share one vehicle list. Add, edit, delete, and coming-soon saves
 * update both from that list, then the server refresh confirms the database row.
 */
export function VehiclesComingSoonSync({
  initialModels,
  maxExpectedLength,
  vehicles,
  services,
  usage,
  copy,
  locale,
  dateCopy,
}: {
  initialModels: ComingSoonModel[];
  maxExpectedLength: number;
  vehicles: VehicleRow[];
  services: VehicleServiceRow[];
  usage: Record<string, FleetUsage>;
  copy: VehicleCopy;
  locale: Locale;
  dateCopy: AdminDateCopy;
}) {
  const router = useRouter();
  const serverKey = JSON.stringify(vehicles.map((row) => [row.id, row.name, row.comingSoon, row.comingSoonExpected, row.seats, row.canTowTrailer]));
  const [syncedServerKey, setSyncedServerKey] = useState(serverKey);
  const [fleet, setFleet] = useState<VehicleRow[]>(vehicles);

  if (syncedServerKey !== serverKey) {
    setSyncedServerKey(serverKey);
    setFleet(vehicles);
  }

  const models: ComingSoonModel[] = fleetSoonModels(fleet.length > 0 || vehicles.length === 0 ? fleet : vehicles);
  void initialModels;

  return (
    <>
      <ComingSoonCard
        models={models}
        max={maxExpectedLength}
        copy={copy}
        onSaved={(nextSoon) => {
          setFleet((current) =>
            current.map((row) => ({
              ...row,
              comingSoon: row.id in nextSoon,
              comingSoonExpected: row.id in nextSoon ? nextSoon[row.id] || null : null,
            })),
          );
          router.refresh();
        }}
      />

      <FleetComplianceSentinel
        vehicles={fleet}
        services={services}
        usage={usage}
        onVehiclesChange={setFleet}
        copy={copy}
        locale={locale}
        dateCopy={dateCopy}
      />
    </>
  );
}
