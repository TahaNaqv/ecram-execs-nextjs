"use client";

import { useState } from "react";
import type { RequestStatus } from "@/lib/quotes/constants";
import { Card } from "../../_components/ui";
import { BookingsCard, type BookingRow } from "./bookings-card";

const TABS = [
  { id: "protection", label: "Close protection bookings" },
  { id: "addons", label: "Bookings with add-ons" },
] as const;

type TabId = (typeof TABS)[number]["id"];

export function BookingsTabs({
  protection,
  addons,
  statusLabels,
}: {
  protection: BookingRow[];
  addons: BookingRow[];
  statusLabels: Record<RequestStatus, string>;
}) {
  const [tab, setTab] = useState<TabId>("protection");
  return (
    <Card className="mt-6 overflow-hidden">
      <div className="flex flex-wrap gap-1 border-b border-zinc-200 bg-zinc-50 px-3 pt-3" role="tablist" aria-label="Add-on bookings">
        {TABS.map((item) => {
          const active = tab === item.id;
          return (
            <button
              key={item.id}
              type="button"
              role="tab"
              id={`addons-tab-${item.id}`}
              aria-selected={active}
              aria-controls={`addons-panel-${item.id}`}
              className={`rounded-t-md px-3 py-2 text-sm font-medium ${
                active ? "border border-b-white border-zinc-200 bg-white text-zinc-950" : "text-zinc-600 hover:bg-white hover:text-zinc-950"
              }`}
              onClick={() => setTab(item.id)}
            >
              {item.label}
            </button>
          );
        })}
      </div>
      <div role="tabpanel" id={`addons-panel-${tab}`} aria-labelledby={`addons-tab-${tab}`}>
        {tab === "protection" ? (
          <BookingsCard
            embedded
            title="Close protection bookings"
            description="Bookings that asked for close protection: the ones to come first, then the last 30 days."
            empty="No bookings with close protection in the last 30 days or to come."
            statusLabels={statusLabels}
            rows={protection}
          />
        ) : (
          <BookingsCard
            embedded
            title="Bookings with add-ons"
            description="Bookings with in-car add-ons or the trailer: the ones to come first, then the last 30 days."
            empty="No bookings with add-ons in the last 30 days or to come."
            statusLabels={statusLabels}
            rows={addons}
          />
        )}
      </div>
    </Card>
  );
}
