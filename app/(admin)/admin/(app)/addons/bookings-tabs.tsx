"use client";

import { useMemo, useState } from "react";
import type { RequestStatus } from "@/lib/quotes/constants";
import { btn, field } from "../../_components/ui";
import { BookingsCard, type BookingRow } from "./bookings-card";

const TABS = [
  { id: "protection", labelKey: "protectionTab" },
  { id: "addons", labelKey: "addonsTab" },
] as const;

type TabId = (typeof TABS)[number]["id"];
type WhenFilter = "all" | "upcoming" | "past";
type StatusFilter = "all" | "new" | "contacted" | "confirmed" | "paid" | "completed";

const STATUS_OPTIONS: { id: StatusFilter; label: string }[] = [
  { id: "all", label: "All" },
  { id: "new", label: "New" },
  { id: "contacted", label: "In discussion" },
  { id: "confirmed", label: "Confirmed" },
  { id: "paid", label: "Paid" },
  { id: "completed", label: "Completed" },
];

const pickupDay = (value: string | null) => (value ? value.slice(0, 10) : "");

export function BookingsTabs({
  protection,
  addons,
  statusLabels,
  addonTypes,
  copy,
}: {
  protection: BookingRow[];
  addons: BookingRow[];
  statusLabels: Record<RequestStatus, string>;
  addonTypes: { key: string; label: string }[];
  copy: { protectionTab: string; addonsTab: string };
}) {
  const [tab, setTab] = useState<TabId>("protection");
  const [search, setSearch] = useState("");
  const [status, setStatus] = useState<StatusFilter>("all");
  const [addon, setAddon] = useState("all");
  const [when, setWhen] = useState<WhenFilter>("all");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");

  const source = tab === "protection" ? protection : addons;
  const filtered = useMemo(() => {
    const needle = search.trim().toLowerCase();
    return source.filter((row) => {
      if (status !== "all" && row.status !== status) return false;
      if (tab === "addons" && addon !== "all" && !row.extraKeys.includes(addon)) return false;
      if (when === "upcoming" && row.past) return false;
      if (when === "past" && !row.past) return false;
      const day = pickupDay(row.pickupAt);
      if (from && (!day || day < from)) return false;
      if (to && (!day || day > to)) return false;
      if (!needle) return true;
      return [row.reference, row.name, row.entity, row.passengerName, row.email].some((value) => (value ?? "").toLowerCase().includes(needle));
    });
  }, [addon, from, search, source, status, tab, to, when]);

  const reset = () => {
    setSearch("");
    setStatus("all");
    setAddon("all");
    setWhen("all");
    setFrom("");
    setTo("");
  };

  return (
    <section className="mt-6 rounded-xl border border-zinc-200 bg-white p-6 shadow-sm">
      <div className="flex flex-wrap gap-1 border-b border-zinc-200" role="tablist" aria-label="Add-on bookings">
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
              className={`${btn.base} ${btn.md} rounded-b-none ${
                active ? "border border-b-white border-zinc-200 bg-white text-zinc-950" : "text-zinc-600 hover:bg-zinc-50 hover:text-zinc-950"
              }`}
              onClick={() => setTab(item.id)}
            >
              {copy[item.labelKey]}
            </button>
          );
        })}
      </div>

      <div className="mt-4 grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-6">
        <label className="xl:col-span-2">
          <span className="sr-only">Search bookings</span>
          <input
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder="Search ref, name, or email"
            className={`${field} h-9`}
          />
        </label>
        <label>
          <span className="sr-only">Booking status</span>
          <select value={status} onChange={(event) => setStatus(event.target.value as StatusFilter)} className={`${field} h-9`}>
            {STATUS_OPTIONS.map((option) => (
              <option key={option.id} value={option.id}>
                {option.label}
              </option>
            ))}
          </select>
        </label>
        {tab === "addons" ? (
          <label>
            <span className="sr-only">Add-on type</span>
            <select value={addon} onChange={(event) => setAddon(event.target.value)} className={`${field} h-9`}>
              <option value="all">All Add-ons</option>
              {addonTypes.map((option) => (
                <option key={option.key} value={option.key}>
                  {option.label}
                </option>
              ))}
            </select>
          </label>
        ) : null}
        <label>
          <span className="sr-only">Upcoming or past</span>
          <select value={when} onChange={(event) => setWhen(event.target.value as WhenFilter)} className={`${field} h-9`}>
            <option value="all">Upcoming and past</option>
            <option value="upcoming">Upcoming</option>
            <option value="past">Past</option>
          </select>
        </label>
        <label>
          <span className="sr-only">From date</span>
          <input type="date" value={from} onChange={(event) => setFrom(event.target.value)} className={`${field} h-9`} />
        </label>
        <label>
          <span className="sr-only">To date</span>
          <input type="date" value={to} onChange={(event) => setTo(event.target.value)} className={`${field} h-9`} />
        </label>
        <button type="button" onClick={reset} className={`${btn.base} ${btn.secondary} ${btn.md}`}>
          Reset filters
        </button>
      </div>

      <div className="mt-4 overflow-hidden rounded-lg border border-zinc-200" role="tabpanel" id={`addons-panel-${tab}`} aria-labelledby={`addons-tab-${tab}`}>
        {tab === "protection" ? (
          <BookingsCard
            embedded
            title="Close protection bookings"
            description="Bookings that asked for close protection."
            empty={protection.length === 0 ? "No bookings with close protection." : "No close protection bookings match these filters."}
            statusLabels={statusLabels}
            rows={filtered}
          />
        ) : (
          <BookingsCard
            embedded
            title="Bookings with add-ons"
            description="Bookings with in-car add-ons or the trailer."
            empty={addons.length === 0 ? "No bookings with add-ons." : "No add-on bookings match these filters."}
            statusLabels={statusLabels}
            rows={filtered}
          />
        )}
      </div>
    </section>
  );
}
