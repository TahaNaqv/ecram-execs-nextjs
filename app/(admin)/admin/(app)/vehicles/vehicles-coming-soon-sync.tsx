"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import type { FleetUsage, VehicleRow, VehicleServiceRow } from "@/lib/admin/live-queries";
import type { Locale } from "@/lib/i18n/config";
import type { Dictionary } from "@/lib/i18n/get-dictionary";
import type { AdminDateCopy } from "../../_components/admin-fields";
import { ComingSoonCard, type ComingSoonModel } from "./coming-soon-card";
import { FleetComplianceSentinel } from "./compliance-sentinel";

type VehicleCopy = Dictionary["admin"]["vehicles"];

/**
 * Coordinates the "Booking form: bookable or coming soon" card and the fleet table below it so saving updates the
 * table's status/availability badges and model tallies in the same tick without waiting for a full reload.
 */
export function VehiclesComingSoonSync({
  initialSoon,
  initialModels,
  maxExpectedLength,
  vehicles,
  services,
  usage,
  copy,
  locale,
  dateCopy,
}: {
  initialSoon: Record<string, string>;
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
  const serverKey = JSON.stringify(initialSoon);
  const [syncedServerKey, setSyncedServerKey] = useState(serverKey);
  const [soon, setSoon] = useState<Record<string, string>>(initialSoon);

  if (syncedServerKey !== serverKey) {
    setSyncedServerKey(serverKey);
    setSoon(initialSoon);
  }

  const models: ComingSoonModel[] = initialModels.map((model) => ({
    ...model,
    expected: model.key in soon ? soon[model.key] : null,
    bookable: !(model.key in soon),
  }));

  return (
    <>
      <ComingSoonCard
        models={models}
        max={maxExpectedLength}
        copy={copy}
        onSaved={(nextSoon) => {
          setSoon(nextSoon);
          router.refresh();
        }}
      />

      <FleetComplianceSentinel
        vehicles={vehicles}
        services={services}
        usage={usage}
        comingSoonKeys={Object.keys(soon)}
        comingSoonExpected={soon}
        copy={copy}
        locale={locale}
        dateCopy={dateCopy}
      />
    </>
  );
}
