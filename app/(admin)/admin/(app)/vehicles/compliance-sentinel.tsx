"use client";

import Link from "next/link";
import { useTransition, useState, useEffect, useRef } from "react";
import { useRouter } from "next/navigation";
import { AdminDateField, AdminSelect, type AdminDateCopy } from "../../_components/admin-fields";
import { ClockIcon, PlusIcon, XIcon, TrashIcon } from "../../_components/icons";
import type { FleetUsage, VehicleRow, VehicleServiceRow } from "@/lib/admin/live-queries";
import { addVehicle, cancelVehicleService, deleteVehicle, scheduleVehicleService, toggleVehicleStatus } from "@/lib/admin/vehicle-actions";
import { refreshOnce } from "@/lib/nav/refresh-once";
import type { Locale } from "@/lib/i18n/config";
import type { Dictionary } from "@/lib/i18n/get-dictionary";
import { interpolate } from "@/lib/i18n/interpolate";
import { amsterdamToday } from "@/lib/admin/financials-shared";
import { customerHourly, formatCents, formatCurrency, type DayKind } from "@/lib/pricing/rates";
import { MODEL_TEMPLATES, modelTemplate, type ModelTemplate } from "@/lib/fleet/templates";
import { FLEET, UPCOMING, vehicleModel } from "@/lib/fleet/vehicles";
import { catalogTallyModels, modelTally, tallyKey } from "@/lib/fleet/tally";
import { pushToast } from "../../_components/action-feedback";

type VehicleCopy = Dictionary["admin"]["vehicles"];

const CATALOG_PREFIX = "catalog:";
const isCatalogPlaceholder = (id: string) => id.startsWith(CATALOG_PREFIX);

/** Catalog models with no register unit yet — shown in the table so Coming soon / Bookable cards always have a matching row. */
function catalogPlaceholders(registered: readonly VehicleRow[]): VehicleRow[] {
  const present = new Set(
    registered.map((row) => tallyKey(row)).filter((key) => !key.startsWith("car:")),
  );
  const imagesOf = (key: string) =>
    FLEET.find((vehicle) => vehicle.key === key)?.images ?? UPCOMING.find((vehicle) => vehicle.key === key)?.images ?? [];
  const epoch = new Date(0);
  return catalogTallyModels()
    .filter((model) => !present.has(model.key))
    .map((model) => ({
      id: `${CATALOG_PREFIX}${model.key}`,
      name: model.name,
      vin: null,
      licensePlate: null,
      color: null,
      evRangeKm: 0,
      batterySoC: 0,
      status: "unavailable",
      apkExpiry: null,
      insuranceExpiry: null,
      iltPermitStatus: "Pending",
      images: [...imagesOf(model.key)],
      seats: null,
      luggage: null,
      rateWeekday: null,
      rateSaturday: null,
      rateSunday: null,
      modelKey: model.key,
      updatedAt: epoch,
    }));
}

const labelClass = "mb-1.5 block text-[13px] font-medium leading-5 text-zinc-700";
const fieldClass =
  "box-border h-10 w-full min-w-0 rounded-xl border border-zinc-200 bg-zinc-50 px-3 text-sm text-zinc-950 shadow-sm transition placeholder:text-zinc-400 focus:border-zinc-950 focus:bg-white focus:outline-none focus:ring-2 focus:ring-zinc-950/10 [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none";
const ghostButton =
  "inline-flex h-10 cursor-pointer items-center justify-center rounded-full border border-zinc-200 bg-white px-5 text-sm font-semibold text-zinc-800 transition hover:bg-zinc-50";
const solidButton =
  "inline-flex h-10 cursor-pointer items-center justify-center rounded-full bg-zinc-950 px-5 text-sm font-semibold text-white transition hover:bg-zinc-800 disabled:cursor-not-allowed disabled:opacity-50";

function PhotographField({
  label,
  hint,
  choose,
  drop,
  existing,
}: {
  label: string;
  hint: string;
  choose: string;
  drop: string;
  existing: string[];
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [names, setNames] = useState<string[]>([]);
  const [over, setOver] = useState(false);

  const take = (list: FileList | null) => {
    const files = Array.from(list ?? []).filter((file) => file.size > 0).slice(0, 8);
    const transfer = new DataTransfer();
    for (const file of files) transfer.items.add(file);
    if (inputRef.current) inputRef.current.files = transfer.files;
    setNames(files.map((file) => file.name));
  };

  return (
    <div className="min-w-0">
      <span className={labelClass}>{label}</span>
      <div
        onDragOver={(event) => {
          event.preventDefault();
          setOver(true);
        }}
        onDragLeave={() => setOver(false)}
        onDrop={(event) => {
          event.preventDefault();
          setOver(false);
          take(event.dataTransfer.files);
        }}
        className={`rounded-xl border border-dashed px-4 py-4 transition ${over ? "border-zinc-950 bg-zinc-100" : "border-zinc-300 bg-zinc-50"}`}
      >
        <input
          ref={inputRef}
          id="vehicle-images"
          name="images"
          type="file"
          accept="image/jpeg,image/png,image/webp"
          multiple
          className="sr-only"
          onChange={(event) => take(event.target.files)}
        />
        <button type="button" onClick={() => inputRef.current?.click()} className="flex w-full cursor-pointer items-center gap-3 text-left">
          <span className="grid size-10 shrink-0 place-items-center rounded-full bg-white text-zinc-700 shadow-sm ring-1 ring-zinc-200">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" aria-hidden="true">
              <path d="M14.5 4h-5L7 7H4a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-3z" />
              <circle cx="12" cy="13" r="3" />
            </svg>
          </span>
          <span className="min-w-0">
            <span className="block text-sm font-semibold text-zinc-950">{choose}</span>
            <span className="mt-0.5 block text-[12px] leading-5 text-zinc-500">{names.length > 0 ? names.join(", ") : drop}</span>
          </span>
        </button>
      </div>
      <p className="m-0 mt-2 text-[12px] leading-5 text-zinc-500">{hint}</p>
      {existing.length > 0 && (
        <div className="mt-3 flex gap-2 overflow-x-auto">
          {existing.map((src) => (
            // eslint-disable-next-line @next/next/no-img-element
            <img key={src} src={src} alt="" className="h-16 w-24 shrink-0 rounded-xl object-cover ring-1 ring-zinc-200" />
          ))}
        </div>
      )}
    </div>
  );
}

function initialsOf(name: string) {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  const letters = parts.length > 1 ? `${parts[0][0]}${parts[1][0]}` : (parts[0]?.slice(0, 2) ?? "?");
  return letters.toUpperCase();
}

function VehiclePhoto({ name, src, className, fit = "cover" }: { name: string; src?: string | null; className: string; fit?: "cover" | "contain" }) {
  const [broken, setBroken] = useState(false);
  if (!src || broken) {
    return (
      <span className={`grid place-items-center bg-zinc-100 font-semibold tracking-wide text-zinc-500 ${className}`} aria-hidden="true">
        {initialsOf(name)}
      </span>
    );
  }
  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img src={src} alt="" className={`bg-zinc-100 ${fit === "contain" ? "object-contain" : "object-cover"} ${className}`} onError={() => setBroken(true)} />
  );
}

function rateFigure(cents: number | null, weekday: number | null, weekend: boolean, copy: VehicleCopy) {
  if (!weekend) return weekday == null ? "—" : `${formatCents(weekday, "nl")}${copy.ratePerHour}`;
  if (weekday == null) return "—";
  if (cents == null || cents === 0 || cents === weekday) return copy.rateFallback;
  return `${formatCents(cents, "nl")}${copy.ratePerHour}`;
}

/** The key the rate card knows a car by: its registered model, else its own id. */
const rateKey = (car: { id: string; modelKey: string | null }) => car.modelKey ?? car.id;

/** Fills the register form from a model: name, specs and rates (VAT-inclusive euros), all still editable before saving. */
function fillFromModel(form: HTMLFormElement | null, template: ModelTemplate) {
  if (!form) return;
  const set = (name: string, value: number | string | null) => {
    const input = form.elements.namedItem(name);
    if (input instanceof HTMLInputElement) input.value = value == null ? "" : String(value);
  };
  const euros = (cents: number | null) => (cents == null ? "" : (cents / 100).toFixed(2));
  set("name", template.name);
  set("seats", template.seats);
  set("luggage", template.luggage);
  set("evRangeKm", template.rangeKm);
  set("rateWeekday", euros(template.rates.public.weekday));
  set("rateSaturday", euros(template.rates.public.saturday));
  set("rateSunday", euros(template.rates.public.sunday));
}

function ModelField({ initial, formRef, copy }: { initial: string; formRef: React.RefObject<HTMLFormElement | null>; copy: VehicleCopy }) {
  const [model, setModel] = useState(initial);
  useEffect(() => {
    setModel(initial);
    const template = modelTemplate(initial);
    if (template) fillFromModel(formRef.current, template);
  }, [initial, formRef]);
  const chosen = modelTemplate(model);
  return (
    <div className="min-w-0">
      <label className={labelClass} htmlFor="vehicle-model">{copy.labelModelPick}</label>
      <AdminSelect
        id="vehicle-model"
        name="modelKey"
        value={model}
        onChange={(value) => {
          setModel(value);
          const template = modelTemplate(value);
          if (template) fillFromModel(formRef.current, template);
        }}
        options={[{ value: "", label: copy.modelOther }, ...MODEL_TEMPLATES.map((template) => ({ value: template.key, label: template.name }))]}
      />
      <p className="m-0 mt-1.5 text-[12px] leading-4 text-zinc-600">{chosen ? interpolate(copy.modelPriced, { model: chosen.name }) : copy.modelPickHint}</p>
    </div>
  );
}

function shownRate(id: string, day: DayKind, stored: number | null): number | null {
  return customerHourly(id, "public", day) ?? stored;
}

function corporateRate(id: string, day: DayKind, copy: VehicleCopy) {
  const cents = customerHourly(id, "corporate", day);
  if (cents == null) return null;
  return interpolate(copy.rateCorporate, { price: formatCents(cents, "nl") });
}

function AvailabilitySwitch({ on, onClick, onLabel, offLabel }: { on: boolean; onClick: () => void; onLabel: string; offLabel: string }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-200 ease-in-out focus:outline-none ${on ? "bg-emerald-600" : "bg-zinc-300 hover:bg-zinc-400"}`}
      title={on ? onLabel : offLabel}
    >
      <span className={`pointer-events-none inline-block size-5 transform rounded-full bg-white shadow-md ring-0 transition-transform duration-200 ease-in-out ${on ? "translate-x-5" : "translate-x-0"}`} />
    </button>
  );
}

function ShowcaseStage({
  vehicle,
  copy,
  usage,
  comingSoon,
  onToggle,
}: {
  vehicle: VehicleRow;
  copy: VehicleCopy;
  usage: FleetUsage | undefined;
  comingSoon?: boolean;
  onToggle: () => void;
}) {
  const [index, setIndex] = useState(0);
  const photos = vehicle.images.length > 0 ? vehicle.images : [null];
  const current = photos[Math.min(index, photos.length - 1)];
  return (
    <div className="flex h-[36rem] min-w-0 flex-col overflow-hidden rounded-2xl border border-zinc-200 bg-white">
      <div className="flex h-64 shrink-0 items-center justify-center bg-zinc-100 px-4">
        <VehiclePhoto name={vehicle.name} src={current} fit="contain" className="max-h-full max-w-full rounded-xl text-4xl" />
      </div>
      <div className="flex min-w-0 gap-2 overflow-x-auto border-t border-zinc-100 px-3 py-2">
        {photos.map((src, photo) => (
          <button
            key={src ?? `${vehicle.id}-empty`}
            type="button"
            onClick={() => setIndex(photo)}
            className={`shrink-0 cursor-pointer overflow-hidden rounded-lg ring-2 ring-offset-2 ${photo === index ? "ring-zinc-950" : "ring-transparent"}`}
          >
            <VehiclePhoto name={vehicle.name} src={src} className="h-16 w-28" />
          </button>
        ))}
      </div>
      <div className="flex min-w-0 flex-wrap items-center gap-2 border-t border-zinc-100 px-4 py-3">
        <span className="rounded-full border border-zinc-200 bg-white px-3 py-1 text-xs font-semibold text-zinc-900">{copy.labelSeats} {vehicle.seats ?? "—"}</span>
        <span className="rounded-full border border-zinc-200 bg-white px-3 py-1 text-xs font-semibold text-zinc-900">{copy.labelLuggage} {vehicle.luggage ?? "—"}</span>
        <span className="rounded-full border border-zinc-200 bg-white px-3 py-1 text-xs font-semibold text-zinc-900">{rateFigure(shownRate(rateKey(vehicle), "weekday", vehicle.rateWeekday), shownRate(rateKey(vehicle), "weekday", vehicle.rateWeekday), false, copy)}</span>
        <Link href="/admin/requests/schedule" className="rounded-full bg-zinc-950 px-3 py-1 text-xs font-semibold text-white">{copy.calendarLink}</Link>
        <span className="inline-flex items-center rounded-full border border-zinc-200 bg-white px-2 py-1">
          {comingSoon ? (
            <span className="px-2 text-[11px] font-semibold text-amber-800">{copy.soonToggle}</span>
          ) : (
            <AvailabilitySwitch on={vehicle.status === "available"} onClick={onToggle} onLabel={copy.setUnavailable} offLabel={copy.setAvailable} />
          )}
        </span>
      </div>
      <div className="mt-auto grid grid-cols-1 gap-px border-t border-zinc-100 bg-zinc-100 sm:grid-cols-3">
        {[
          { label: copy.metricJourneys, value: String(usage?.completed ?? 0) },
          { label: copy.metricBookings, value: String(usage?.active ?? 0) },
          { label: copy.metricRevenue, value: formatCurrency(usage?.revenue ?? 0) },
        ].map((metric) => (
          <div key={metric.label} className="bg-white px-5 py-4">
            <p className="m-0 text-[11px] font-semibold uppercase tracking-wider text-zinc-500">{metric.label}</p>
            <p className="m-0 mt-1 text-xl font-semibold tabular-nums text-zinc-950">{metric.value}</p>
          </div>
        ))}
      </div>
    </div>
  );
}

const dateTag = (locale: Locale) => (locale === "nl" ? "nl-NL" : "en-GB");

function formatStoredDate(value: string | null | undefined, locale: Locale) {
  if (!value) return "—";
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(value);
  if (!match) return value;
  return new Intl.DateTimeFormat(dateTag(locale), { day: "numeric", month: "short", year: "numeric" }).format(
    new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3])),
  );
}

export function FleetComplianceSentinel({
  vehicles,
  services,
  usage,
  comingSoonKeys = [],
  copy,
  locale,
  dateCopy,
}: {
  vehicles: VehicleRow[];
  services: VehicleServiceRow[];
  usage: Record<string, FleetUsage>;
  /** Model keys marked coming soon in app_settings — never counted or labelled as Available. */
  comingSoonKeys?: string[];
  copy: VehicleCopy;
  locale: Locale;
  dateCopy: AdminDateCopy;
}) {
  const soon = new Set(comingSoonKeys);
  const modelComingSoon = (row: { id: string; modelKey?: string | null }) => {
    const key =
      vehicleModel(row) ??
      (row.modelKey && soon.has(row.modelKey) ? row.modelKey : null) ??
      (isCatalogPlaceholder(row.id) ? row.id.slice(CATALOG_PREFIX.length) : null);
    return Boolean(key && soon.has(key));
  };
  const router = useRouter();
  const [vehicleList, setVehicleList] = useState<VehicleRow[]>(vehicles);
  const [vehicleSource, setVehicleSource] = useState(vehicles);
  if (vehicleSource !== vehicles) {
    setVehicleSource(vehicles);
    setVehicleList(vehicles);
  }
  const displayList = [...vehicleList, ...catalogPlaceholders(vehicleList)];
  const [view, setView] = useState<"table" | "showcase" | "apk">("table");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [isAddModalOpen, setIsAddModalOpen] = useState(false);
  const [editor, setEditor] = useState<VehicleRow | null>(null);
  const [draftModelKey, setDraftModelKey] = useState("");
  const formRef = useRef<HTMLFormElement>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [pendingDelete, setPendingDelete] = useState<{ id: string; name: string } | null>(null);
  const [isServiceModalOpen, setIsServiceModalOpen] = useState(false);
  const [reportStatus, setReportStatus] = useState<string | null>(null);

  const [isPending, startTransition] = useTransition();
  const serviceOptions = [
    { value: "apk", label: copy.serviceApk },
    { value: "battery", label: copy.serviceBattery },
    { value: "tyres", label: copy.serviceTyres },
    { value: "detail", label: copy.serviceDetail },
  ];
  const serviceLabel = (type: string) => serviceOptions.find((option) => option.value === type)?.label ?? type;
  const [serviceType, setServiceType] = useState("apk");
  const [serviceVehicle, setServiceVehicle] = useState("");
  const [serviceNotes, setServiceNotes] = useState("");
  const [serviceError, setServiceError] = useState<string | null>(null);
  const today = amsterdamToday();
  const permitOptions = [
    { value: "Valid", label: copy.permitValid },
    { value: "Pending", label: copy.permitPending },
    { value: "Expired", label: copy.permitExpired },
  ];
  const permitLabel = (status: string) => permitOptions.find((option) => option.value === status)?.label ?? status;
  const [serviceDate, setServiceDate] = useState("");
  const tally = modelTally(vehicleList, soon);
  const [modelFilter, setModelFilter] = useState<string | null>(null);
  // A filter on a model whose last unit was removed falls back to the whole fleet
  const filter = modelFilter && tally.some((entry) => entry.key === modelFilter) ? modelFilter : null;
  const shown = filter ? displayList.filter((vehicle) => tallyKey(vehicle) === filter) : displayList;
  const selected = shown.find((vehicle) => vehicle.id === selectedId) ?? shown[0] ?? null;

  const handleToggle = (vehId: string, currentStatus: string) => {
    if (isCatalogPlaceholder(vehId)) return;
    const nextStatus = currentStatus === "available" ? "unavailable" : "available";
    setVehicleList((prev) =>
      prev.map((v) => (v.id === vehId ? { ...v, status: nextStatus } : v))
    );

    const formData = new FormData();
    formData.append("id", vehId);
    formData.append("status", nextStatus);

    startTransition(async () => {
      await toggleVehicleStatus(formData);
      pushToast("Availability toggled!");
      refreshOnce(router);
    });
  };

  const handleDelete = (vehId: string, name: string) => {
    if (isCatalogPlaceholder(vehId)) return;
    setPendingDelete({ id: vehId, name });
  };

  const confirmDelete = () => {
    if (!pendingDelete) return;
    const { id } = pendingDelete;
    setPendingDelete(null);
    setVehicleList((prev) => prev.filter((v) => v.id !== id));
    const formData = new FormData();
    formData.append("id", id);
    startTransition(async () => {
      await deleteVehicle(formData);
      pushToast("Vehicle removed!");
      refreshOnce(router);
    });
  };

  useEffect(() => {
    if (!pendingDelete) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setPendingDelete(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [pendingDelete]);

  const openEditor = (veh: VehicleRow | null, modelKey = "") => {
    const draft =
      veh && !isCatalogPlaceholder(veh.id)
        ? vehicleModel(veh) ?? veh.modelKey ?? ""
        : modelKey || (veh?.modelKey ?? "");
    setEditor(veh && !isCatalogPlaceholder(veh.id) ? veh : null);
    setDraftModelKey(draft);
    setFormError(null);
    setIsAddModalOpen(true);
  };

  const handleDownloadReport = () => {
    setReportStatus(copy.compilingReport);
    const headers =
      "Vehicle ID,Name,License Plate,Battery SoC,Range km,Status,ILT Permit,APK Expiry,Insurance Expiry\n";
    const rows = vehicleList
      .map(
        (v) =>
          `"${v.id}","${v.name}","${v.licensePlate ?? ""}","${v.batterySoC}%","${v.evRangeKm} km","${v.status}","${v.iltPermitStatus}","${v.apkExpiry ?? ""}","${v.insuranceExpiry ?? ""}"`,
      )
      .join("\n");
    const link = document.createElement("a");
    link.setAttribute("href", "data:text/csv;charset=utf-8," + encodeURI(headers + rows));
    link.setAttribute("download", `EcramExecs_Fleet_${new Date().toISOString().split("T")[0]}.csv`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    setReportStatus(copy.reportDownloaded);
    setTimeout(() => setReportStatus(null), 3000);
  };

  return (
    <div className="space-y-6 relative w-full">
      {reportStatus && (
        <div className="bg-zinc-900 text-white px-4 py-3 rounded-xl text-xs font-mono flex items-center gap-2 shadow-lg">
          <span className="size-2 rounded-full bg-emerald-400 animate-ping" />
          {reportStatus}
        </div>
      )}

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex gap-1 rounded-lg bg-zinc-200/60 p-1 text-xs">
          {([
            ["table", copy.viewTable],
            ["showcase", copy.viewShowcase],
            ["apk", copy.tabReminders],
          ] as const).map(([id, label]) => (
            <button
              key={id}
              type="button"
              onClick={() => setView(id)}
              className={`cursor-pointer rounded-md px-3 py-1.5 font-semibold transition ${view === id ? "bg-white text-zinc-950 shadow-xs" : "text-zinc-600"}`}
            >
              {label}
            </button>
          ))}
        </div>
        <div className="flex flex-wrap gap-2">
          <button type="button" onClick={() => openEditor(null)} className="inline-flex cursor-pointer items-center gap-2 rounded-full bg-zinc-950 px-4 py-2 text-xs font-semibold text-white hover:bg-zinc-800">
            <PlusIcon size={14} />
            {copy.addVehicleAction}
          </button>
          <button
            type="button"
            onClick={() => {
              setServiceDate(amsterdamToday());
              setServiceVehicle(selected?.id ?? "");
              setServiceType("apk");
              setServiceNotes("");
              setServiceError(null);
              setIsServiceModalOpen(true);
            }}
            className="inline-flex cursor-pointer items-center gap-2 rounded-full border border-zinc-200 bg-white px-4 py-2 text-xs font-semibold text-zinc-900 hover:bg-zinc-50"
          >
            <ClockIcon size={14} />
            {copy.scheduleService}
          </button>
          <button type="button" onClick={handleDownloadReport} className="inline-flex cursor-pointer items-center gap-2 rounded-full border border-zinc-200 bg-white px-4 py-2 text-xs font-semibold text-zinc-900 hover:bg-zinc-50">
            {copy.exportCsv}
          </button>
        </div>
      </div>

      {tally.length > 0 ? (
        <section aria-label={copy.tallyTitle}>
          <div className="mb-2 flex flex-wrap items-baseline justify-between gap-2">
            <h2 className="m-0 text-[13px] font-semibold text-zinc-950">{copy.tallyTitle}</h2>
            <span className="text-[11px] text-zinc-500">{copy.tallyHint}</span>
          </div>
          <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
            {tally.map((entry) => {
              const off = entry.units - entry.active;
              const chosen = filter === entry.key;
              return (
                <button
                  key={entry.key}
                  type="button"
                  aria-pressed={chosen}
                  onClick={() => setModelFilter(chosen ? null : entry.key)}
                  className={`flex cursor-pointer items-center gap-3 rounded-xl border bg-white px-3.5 py-2.5 text-left transition ${chosen ? "border-zinc-950 ring-1 ring-zinc-950" : "border-zinc-200 hover:border-zinc-300"}`}
                >
                  <span className={`text-2xl font-semibold tabular-nums ${entry.active > 0 ? "text-zinc-950" : "text-zinc-400"}`}>{entry.active}×</span>
                  <span className="min-w-0">
                    <span className="block truncate text-sm font-medium text-zinc-950">{entry.name}</span>
                    <span className={`block text-[11px] ${off > 0 ? "text-amber-700" : "text-zinc-500"}`}>
                      {interpolate(off > 0 ? copy.tallySomeOff : copy.tallyAllOn, { units: entry.units, off })}
                      {entry.key.startsWith("car:") ? ` · ${copy.tallyOwnCar}` : ""}
                    </span>
                  </span>
                </button>
              );
            })}
          </div>
          {filter ? (
            <button type="button" onClick={() => setModelFilter(null)} className="mt-2 cursor-pointer text-xs font-semibold text-zinc-600 underline hover:text-zinc-950">
              {copy.tallyShowAll}
            </button>
          ) : null}
        </section>
      ) : null}

      <div className="flex min-h-[32rem] w-full flex-col overflow-hidden rounded-2xl border border-zinc-200 bg-white shadow-sm">
          {displayList.length === 0 ? (
            <p className="p-8 text-center text-sm text-zinc-400">{copy.emptyFleet}</p>
          ) : view === "showcase" && selected ? (
            <div className="grid items-stretch gap-4 bg-zinc-50 p-4 lg:grid-cols-[20rem_minmax(0,1fr)]">
              <div className="flex h-[36rem] flex-col overflow-y-auto rounded-2xl border border-zinc-200 bg-white">
                {shown.map((veh) => {
                  const comingSoon = modelComingSoon(veh);
                  const on = veh.status === "available" && !comingSoon;
                  const active = veh.id === selected.id;
                  return (
                    <button
                      key={veh.id}
                      type="button"
                      onClick={() => setSelectedId(veh.id)}
                      className={`flex w-full cursor-pointer items-center gap-3 border-b border-zinc-100 px-3 py-3 text-left last:border-b-0 ${active ? "bg-zinc-50" : "hover:bg-zinc-50/80"}`}
                    >
                      <VehiclePhoto name={veh.name} src={veh.images[0]} className="size-16 shrink-0 rounded-xl" />
                      <span className="min-w-0 flex-1">
                        <span className="flex items-start justify-between gap-2">
                          <span className="min-w-0 text-sm font-semibold leading-5 text-zinc-950">{veh.name}</span>
                          <span className={`shrink-0 rounded-full px-2 py-0.5 text-[10px] font-semibold ${comingSoon ? "bg-amber-50 text-amber-800" : on ? "bg-emerald-50 text-emerald-700" : "bg-zinc-100 text-zinc-600"}`}>
                            {comingSoon ? copy.soonToggle : on ? copy.statusOn : copy.statusOff}
                          </span>
                        </span>
                        <span className="mt-1 block text-[11px] leading-4 text-zinc-500">
                          {veh.seats != null ? `${veh.seats} ${copy.labelSeats}` : "—"}
                          {" · "}
                          {veh.luggage != null ? `${veh.luggage} ${copy.labelLuggage}` : "—"}
                        </span>
                      </span>
                    </button>
                  );
                })}
              </div>
              <ShowcaseStage
                key={selected.id}
                vehicle={selected}
                copy={copy}
                usage={usage[selected.id]}
                comingSoon={modelComingSoon(selected)}
                onToggle={() => {
                  if (!isCatalogPlaceholder(selected.id)) handleToggle(selected.id, selected.status);
                }}
              />
            </div>
          ) : view === "table" ? (
            <div className="max-h-[70vh] w-full overflow-y-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-zinc-100 bg-zinc-50/80 text-[11px] font-semibold uppercase tracking-wider text-zinc-500">
                  <tr>
                    <th className="px-4 py-3">{copy.colVehicle}</th>
                    <th className="px-3 py-3">{copy.colBattery}</th>
                    <th className="px-3 py-3">{copy.colRange}</th>
                    <th className="px-3 py-3">{copy.colWeekday}</th>
                    <th className="px-3 py-3">{copy.colSaturday}</th>
                    <th className="px-3 py-3">{copy.colSunday}</th>
                    <th className="px-4 py-3 text-center">{copy.colAvailability}</th>
                    <th className="px-4 py-3 text-right">{copy.colAction}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-zinc-100">
                  {shown.map((veh) => {
                    const comingSoon = modelComingSoon(veh);
                    const isAvailable = veh.status === "available" && !comingSoon;
                    return (
                      <tr key={veh.id} className="transition-colors hover:bg-zinc-50/60">
                        <td className="px-4 py-3">
                          <div className="flex items-center gap-3">
                            <VehiclePhoto name={veh.name} src={veh.images[0]} className="size-12 shrink-0 rounded-lg" />
                            <div className="min-w-0">
                              <p className="m-0 truncate font-medium text-zinc-950">{veh.name}</p>
                              <p className="m-0 mt-0.5 font-mono text-[11px] text-zinc-500">{veh.licensePlate ?? "—"}</p>
                              {comingSoon ? <p className="m-0 mt-0.5 text-[11px] font-medium text-amber-700">{copy.soonToggle}</p> : null}
                            </div>
                          </div>
                        </td>
                        <td className="px-3 py-3.5 font-mono">
                          <span className={veh.batterySoC < 25 ? "font-bold text-rose-600" : "text-zinc-900"}>{veh.batterySoC}%</span>
                        </td>
                        <td className="px-3 py-3.5 font-mono text-zinc-700">{`${veh.evRangeKm} km`}</td>
                        <td className="px-3 py-3.5 whitespace-nowrap tabular-nums text-zinc-900">
                          <span className="block">{rateFigure(shownRate(rateKey(veh), "weekday", veh.rateWeekday), shownRate(rateKey(veh), "weekday", veh.rateWeekday), false, copy)}</span>
                          {corporateRate(rateKey(veh), "weekday", copy) ? <span className="mt-1 block text-[11px] font-normal text-zinc-500">{corporateRate(rateKey(veh), "weekday", copy)}</span> : null}
                        </td>
                        <td className="px-3 py-3.5 whitespace-nowrap tabular-nums text-zinc-700">
                          <span className="block">{rateFigure(shownRate(rateKey(veh), "saturday", veh.rateSaturday), shownRate(rateKey(veh), "weekday", veh.rateWeekday), true, copy)}</span>
                          {corporateRate(rateKey(veh), "saturday", copy) ? <span className="mt-1 block text-[11px] font-normal text-zinc-500">{corporateRate(rateKey(veh), "saturday", copy)}</span> : null}
                        </td>
                        <td className="px-3 py-3.5 whitespace-nowrap tabular-nums text-zinc-700">
                          <span className="block">{rateFigure(shownRate(rateKey(veh), "sunday", veh.rateSunday), shownRate(rateKey(veh), "weekday", veh.rateWeekday), true, copy)}</span>
                          {corporateRate(rateKey(veh), "sunday", copy) ? <span className="mt-1 block text-[11px] font-normal text-zinc-500">{corporateRate(rateKey(veh), "sunday", copy)}</span> : null}
                        </td>
                        <td className="px-4 py-3.5 text-center">
                          {isCatalogPlaceholder(veh.id) ? (
                            <span
                              className={`inline-flex rounded-full px-2.5 py-1 text-[11px] font-semibold ring-1 ring-inset ${
                                comingSoon ? "bg-amber-50 text-amber-800 ring-amber-200" : "bg-zinc-100 text-zinc-600 ring-zinc-200"
                              }`}
                            >
                              {comingSoon ? copy.soonToggle : copy.statusOff}
                            </span>
                          ) : comingSoon ? (
                            <span className="inline-flex rounded-full bg-amber-50 px-2.5 py-1 text-[11px] font-semibold text-amber-800 ring-1 ring-inset ring-amber-200">{copy.soonToggle}</span>
                          ) : (
                            <AvailabilitySwitch on={isAvailable} onClick={() => handleToggle(veh.id, veh.status)} onLabel={copy.setUnavailable} offLabel={copy.setAvailable} />
                          )}
                        </td>

                        <td className="px-4 py-3.5 text-right whitespace-nowrap">
                          <div className="inline-flex items-center gap-3">
                            {isCatalogPlaceholder(veh.id) ? (
                              <button
                                type="button"
                                onClick={() => openEditor(null, veh.modelKey ?? "")}
                                className="text-blue-600 font-medium hover:underline cursor-pointer"
                              >
                                {copy.addVehicleAction.trim()}
                              </button>
                            ) : (
                              <>
                                <button
                                  type="button"
                                  onClick={() => openEditor(veh)}
                                  className="text-blue-600 font-medium hover:underline cursor-pointer"
                                >
                                  {copy.editTitle}
                                </button>
                                <button
                                  type="button"
                                  onClick={() => handleDelete(veh.id, veh.name)}
                                  className="text-zinc-400 hover:text-rose-600 p-1 rounded transition cursor-pointer"
                                  title={copy.deleteVehicle}
                                >
                                  <TrashIcon size={15} />
                                </button>
                              </>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          ) : (
            <div className="max-h-[70vh] w-full overflow-y-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-zinc-100 bg-zinc-50/80 text-[11px] uppercase tracking-wider text-zinc-500 font-semibold">
                  <tr>
                    <th className="px-4 py-3">{copy.colVehicle}</th>
                    <th className="px-3 py-3">{copy.colApk}</th>
                    <th className="px-3 py-3">{copy.colInsurance}</th>
                    <th className="px-3 py-3">{copy.colIlt}</th>
                    <th className="px-4 py-3 text-right">{copy.colAction}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-zinc-100">
                  {shown.map((veh) => (
                    <tr key={veh.id} className="hover:bg-zinc-50/60 transition-colors">
                      <td className="px-4 py-3.5 font-medium text-zinc-950">{veh.name}</td>
                      <td className="px-3 py-3.5 font-mono text-zinc-700">{formatStoredDate(veh.apkExpiry, locale)}</td>
                      <td className="px-3 py-3.5 font-mono text-zinc-700">{formatStoredDate(veh.insuranceExpiry, locale)}</td>
                      <td className="px-3 py-3.5">
                        <span
                          className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold border ${veh.iltPermitStatus === "Valid" ? "bg-emerald-50 text-emerald-700 border-emerald-200" : "bg-rose-50 text-rose-700 border-rose-200"}`}
                        >
                          {permitLabel(veh.iltPermitStatus ?? "")}
                        </span>
                      </td>
                      <td className="px-4 py-3.5 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-3">
                          {isCatalogPlaceholder(veh.id) ? (
                            <button
                              type="button"
                              onClick={() => openEditor(null, veh.modelKey ?? "")}
                              className="text-blue-600 font-medium hover:underline cursor-pointer"
                            >
                              {copy.addVehicleAction.trim()}
                            </button>
                          ) : (
                            <>
                              <button
                                type="button"
                                onClick={() => openEditor(veh)}
                                className="text-blue-600 font-medium hover:underline cursor-pointer"
                              >
                                {copy.editTitle}
                              </button>
                              <button
                                type="button"
                                onClick={() => handleDelete(veh.id, veh.name)}
                                className="text-zinc-400 hover:text-rose-600 p-1 rounded transition cursor-pointer"
                                title={copy.deleteVehicle}
                              >
                                <TrashIcon size={15} />
                              </button>
                            </>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <div className="border-t border-zinc-100 px-4 py-4">
                <h4 className="m-0 text-[13px] font-semibold text-zinc-950">{copy.serviceUpcoming}</h4>
                <p className="m-0 mt-0.5 text-[12px] text-zinc-500">{copy.serviceBlocksNote}</p>
                {services.length === 0 ? (
                  <p className="m-0 mt-3 text-[13px] text-zinc-500">{copy.serviceNone}</p>
                ) : (
                  <ul className="m-0 mt-3 list-none divide-y divide-zinc-100 p-0">
                    {services.map((service) => (
                      <li key={service.id} className="flex flex-wrap items-center justify-between gap-3 py-2.5 text-[13px]">
                        <span className="min-w-0">
                          <span className="font-mono text-zinc-700">{formatStoredDate(service.serviceDate, locale)}</span>
                          <span className="mx-2 text-zinc-300">·</span>
                          <span className="font-medium text-zinc-950">{service.vehicleName}</span>
                          <span className="mx-2 text-zinc-300">·</span>
                          <span className="text-zinc-700">{serviceLabel(service.serviceType)}</span>
                          {service.notes ? <span className="block text-[12px] text-zinc-500">{service.notes}</span> : null}
                        </span>
                        <button
                          type="button"
                          className="cursor-pointer text-[12px] font-medium text-rose-600 hover:underline"
                          onClick={() => {
                            const data = new FormData();
                            data.append("id", service.id);
                            startTransition(async () => {
                              const done = await cancelVehicleService(data);
                              pushToast(done.ok ? copy.serviceCancelled : copy.formError, done.ok);
                              refreshOnce(router);
                            });
                          }}
                        >
                          {copy.serviceCancel}
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </div>
          )}
      </div>

      {/* Add Vehicle Modal */}
      {isAddModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-zinc-950/60 backdrop-blur-xs p-4">
          <div className="relative box-border max-h-[min(92svh,44rem)] w-full min-w-0 max-w-lg overflow-y-auto rounded-2xl border border-zinc-200 bg-white p-6 shadow-2xl">
            <button
              onClick={() => setIsAddModalOpen(false)}
              className="absolute top-4 right-4 text-zinc-400 hover:text-zinc-900 p-1 cursor-pointer"
            >
              <XIcon size={18} />
            </button>
            <h3 className="text-base font-semibold text-zinc-950 mb-4">{editor ? copy.editTitle : copy.registerTitle}</h3>
            <form
              ref={formRef}
              key={editor?.id ?? `new:${draftModelKey}`}
              onSubmit={(e) => {
                e.preventDefault();
                const data = new FormData(e.currentTarget);
                startTransition(async () => {
                  const result = await addVehicle(data);
                  if (result.ok) {
                    setFormError(null);
                    setIsAddModalOpen(false);
                    pushToast(editor ? "Changes saved!" : "Vehicle saved!");
                    refreshOnce(router);
                  } else {
                    const message = result.error === "type" ? copy.imageType
                      : result.error === "too-large" ? copy.imageSize
                      : result.error === "rate" ? copy.rateInvalid
                      : result.error === "seats" || result.error === "luggage" ? copy.seatsInvalid
                      : result.error === "range" ? copy.rangeInvalid
                      : result.error === "apk-past" ? copy.apkPast
                      : result.error === "insurance-past" ? copy.insurancePast
                      : copy.formError;
                    setFormError(message);
                    pushToast(message, false);
                  }
                });
              }}
              className="min-w-0 space-y-4"
            >
              {editor ? <input type="hidden" name="id" value={editor.id} /> : null}
              <ModelField initial={editor ? (vehicleModel(editor) ?? editor.modelKey ?? "") : draftModelKey} formRef={formRef} copy={copy} />
              <div>
                <label className={labelClass} htmlFor="vehicle-name">{copy.labelModel}</label>
                <input
                  id="vehicle-name"
                  type="text"
                  name="name"
                  required
                  placeholder={copy.modelPlaceholder}
                  defaultValue={editor?.name ?? ""}
                  className={fieldClass}
                />
              </div>
              <div className="min-w-0">
                <label className={labelClass} htmlFor="vehicle-plate">{copy.labelPlate}</label>
                <input
                  id="vehicle-plate"
                  type="text"
                  name="licensePlate"
                  required
                  placeholder={copy.platePlaceholder}
                  defaultValue={editor?.licensePlate ?? ""}
                  className={`${fieldClass} font-mono`}
                />
              </div>
              <div className="min-w-0">
                <label className={labelClass} htmlFor="vehicle-color">{copy.labelColor}</label>
                <input
                  id="vehicle-color"
                  type="text"
                  name="color"
                  placeholder={copy.colorPlaceholder}
                  defaultValue={editor?.color ?? ""}
                  className={fieldClass}
                />
              </div>
              <div className="grid min-w-0 grid-cols-1 gap-4 sm:grid-cols-2">
                <div className="min-w-0">
                  <label className={labelClass} htmlFor="vehicle-apk-expiry">
                    {copy.colApk}
                  </label>
                  <AdminDateField id="vehicle-apk-expiry" name="apkExpiry" min={today} placement="above" locale={locale} copy={dateCopy} defaultValue={editor?.apkExpiry ?? ""} />
                </div>
                <div className="min-w-0">
                  <label className={labelClass} htmlFor="vehicle-insurance-expiry">
                    {copy.colInsurance}
                  </label>
                  <AdminDateField id="vehicle-insurance-expiry" name="insuranceExpiry" min={today} placement="above" locale={locale} copy={dateCopy} defaultValue={editor?.insuranceExpiry ?? ""} />
                </div>
              </div>
              <div className="grid min-w-0 grid-cols-1 items-end gap-4 sm:grid-cols-3">
                <div className="min-w-0">
                  <label className={labelClass} htmlFor="vehicle-seats">{copy.labelSeats}</label>
                  <input id="vehicle-seats" name="seats" type="number" min={1} max={16} defaultValue={editor?.seats ?? ""} className={fieldClass} />
                </div>
                <div className="min-w-0">
                  <label className={labelClass} htmlFor="vehicle-luggage">{copy.labelLuggage}</label>
                  <input id="vehicle-luggage" name="luggage" type="number" min={0} max={30} defaultValue={editor?.luggage ?? ""} className={fieldClass} />
                </div>
                <div className="min-w-0">
                  <label className={labelClass} htmlFor="vehicle-range">{copy.labelRange}</label>
                  <input id="vehicle-range" name="evRangeKm" type="number" min={0} max={2000} defaultValue={editor?.evRangeKm ?? ""} className={fieldClass} />
                </div>
              </div>
              <div className="grid min-w-0 grid-cols-1 items-start gap-4 sm:grid-cols-3">
                <div className="min-w-0">
                  <label className={labelClass} htmlFor="vehicle-rate-weekday">{copy.labelRateWeekday}</label>
                  <input id="vehicle-rate-weekday" name="rateWeekday" inputMode="decimal" placeholder="165.00" defaultValue={editor && shownRate(rateKey(editor), "weekday", editor.rateWeekday) != null ? shownRate(rateKey(editor), "weekday", editor.rateWeekday)! / 100 : ""} className={fieldClass} />
                  {editor && corporateRate(rateKey(editor), "weekday", copy) ? <p className="m-0 mt-1.5 text-[12px] leading-4 text-zinc-600">{corporateRate(rateKey(editor), "weekday", copy)}</p> : null}
                </div>
                <div className="min-w-0">
                  <label className={labelClass} htmlFor="vehicle-rate-saturday">{copy.labelRateSaturday}</label>
                  <input id="vehicle-rate-saturday" name="rateSaturday" inputMode="decimal" placeholder="185.00" defaultValue={editor ? (shownRate(rateKey(editor), "saturday", editor.rateSaturday) == null ? "" : shownRate(rateKey(editor), "saturday", editor.rateSaturday)! / 100) : ""} className={fieldClass} />
                  {editor && corporateRate(rateKey(editor), "saturday", copy) ? <p className="m-0 mt-1.5 text-[12px] leading-4 text-zinc-600">{corporateRate(rateKey(editor), "saturday", copy)}</p> : null}
                  <p className="m-0 mt-1.5 text-[12px] leading-4 text-zinc-600">{copy.rateHint}</p>
                </div>
                <div className="min-w-0">
                  <label className={labelClass} htmlFor="vehicle-rate-sunday">{copy.labelRateSunday}</label>
                  <input id="vehicle-rate-sunday" name="rateSunday" inputMode="decimal" placeholder="195.00" defaultValue={editor ? (shownRate(rateKey(editor), "sunday", editor.rateSunday) == null ? "" : shownRate(rateKey(editor), "sunday", editor.rateSunday)! / 100) : ""} className={fieldClass} />
                  {editor && corporateRate(rateKey(editor), "sunday", copy) ? <p className="m-0 mt-1.5 text-[12px] leading-4 text-zinc-600">{corporateRate(rateKey(editor), "sunday", copy)}</p> : null}
                  <p className="m-0 mt-1.5 text-[12px] leading-4 text-zinc-600">{copy.rateHint}</p>
                </div>
              </div>
              <PhotographField
                label={copy.labelImages}
                hint={copy.imagesHint}
                choose={copy.photosChoose}
                drop={copy.photosDrop}
                existing={editor?.images ?? []}
              />
              {formError ? <p className="m-0 text-[12px] text-rose-700">{formError}</p> : null}
              <div className="flex items-center justify-end gap-2 border-t border-zinc-100 pt-4">
                <button
                  type="button"
                  onClick={() => setIsAddModalOpen(false)}
                  className={ghostButton}
                >
                  {copy.cancel}
                </button>
                <button
                  type="submit"
                  disabled={isPending}
                  className={solidButton}
                >
                  {isPending ? copy.saving : editor ? copy.saveChanges : copy.registerCta}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Schedule Service Modal */}
      {isServiceModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-zinc-950/60 backdrop-blur-xs p-4">
          <div className="relative box-border w-full min-w-0 max-w-md overflow-visible rounded-2xl border border-zinc-200 bg-white p-6 shadow-2xl">
            <button
              onClick={() => setIsServiceModalOpen(false)}
              className="absolute top-4 right-4 text-zinc-400 hover:text-zinc-900 p-1 cursor-pointer"
            >
              <XIcon size={18} />
            </button>
            <h3 className="mb-4 text-base font-semibold text-zinc-950">{copy.serviceTitle}</h3>
            <div className="space-y-3 text-xs">
              <div>
                <label className="block font-medium text-zinc-700 mb-1">{copy.serviceVehicle}</label>
                <AdminSelect
                  value={serviceVehicle}
                  onChange={setServiceVehicle}
                  options={[{ value: "", label: copy.serviceChooseVehicle }, ...vehicleList.map((vehicle) => ({ value: vehicle.id, label: vehicle.licensePlate ? `${vehicle.name} · ${vehicle.licensePlate}` : vehicle.name }))]}
                />
              </div>
              <div>
                <label className="block font-medium text-zinc-700 mb-1">{copy.serviceType}</label>
                <AdminSelect value={serviceType} onChange={setServiceType} options={serviceOptions} />
              </div>
              <div>
                <label className="block font-medium text-zinc-700 mb-1">{copy.scheduledDate}</label>
                <AdminDateField value={serviceDate} onChange={setServiceDate} min={today} placement="above" locale={locale} copy={dateCopy} />
              </div>
              <div>
                <label className="block font-medium text-zinc-700 mb-1" htmlFor="service-notes">{copy.serviceNotes}</label>
                <input id="service-notes" value={serviceNotes} maxLength={500} onChange={(event) => setServiceNotes(event.target.value)} className={fieldClass} />
              </div>
              <p className="m-0 text-[12px] text-zinc-500">{copy.serviceBlocksNote}</p>
              {serviceError ? <p className="m-0 text-[12px] text-rose-700">{serviceError}</p> : null}
              <div className="pt-4 border-t border-zinc-100 flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setIsServiceModalOpen(false)}
                  className="bg-zinc-100 hover:bg-zinc-200 text-zinc-800 font-semibold px-4 py-2 rounded-xl cursor-pointer"
                >
                  {copy.cancel}
                </button>
                <button
                  type="button"
                  disabled={isPending}
                  onClick={() => {
                    if (!serviceVehicle) return setServiceError(copy.serviceErrorVehicle);
                    if (!serviceDate || serviceDate < amsterdamToday()) return setServiceError(copy.serviceErrorPast);
                    const data = new FormData();
                    data.append("vehicleId", serviceVehicle);
                    data.append("serviceType", serviceType);
                    data.append("serviceDate", serviceDate);
                    data.append("notes", serviceNotes);
                    startTransition(async () => {
                      const result = await scheduleVehicleService(data);
                      if (!result.ok) {
                        const message = result.error === "vehicle" ? copy.serviceErrorVehicle
                          : result.error === "date-past" || result.error === "date" ? copy.serviceErrorPast
                          : result.error === "duplicate" ? copy.serviceErrorDuplicate
                          : copy.formError;
                        setServiceError(message);
                        pushToast(message, false);
                        return;
                      }
                      setIsServiceModalOpen(false);
                      pushToast(result.bookingsThatDay ? interpolate(copy.serviceBookingsThatDay, { count: result.bookingsThatDay }) : copy.serviceSaved, !result.bookingsThatDay);
                      setView("apk");
                      refreshOnce(router);
                    });
                  }}
                  className="bg-black hover:bg-zinc-800 text-white font-semibold px-5 py-2 rounded-xl cursor-pointer disabled:opacity-50"
                >
                  {copy.confirmBooking}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {pendingDelete && (
        <div className="fixed inset-0 z-[70] flex items-center justify-center p-4">
          <button
            type="button"
            aria-label={copy.cancel}
            className="absolute inset-0 bg-[#081b62]/55 backdrop-blur-sm"
            onClick={() => setPendingDelete(null)}
          />
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="delete-vehicle-title"
            className="relative w-full max-w-md rounded-2xl bg-[#081b62] p-6 text-white shadow-2xl"
          >
            <h3 id="delete-vehicle-title" className="font-display text-lg tracking-wide">
              {copy.deleteTitle}
            </h3>
            <p className="mt-3 text-sm leading-relaxed text-white/80">
              {interpolate(copy.deleteNote, { name: pendingDelete.name })}
            </p>
            <div className="mt-6 flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setPendingDelete(null)}
                className="inline-flex h-10 cursor-pointer items-center justify-center rounded-full border border-white/30 px-5 text-sm font-semibold text-white transition hover:bg-white/10"
              >
                {copy.cancel}
              </button>
              <button
                type="button"
                disabled={isPending}
                onClick={confirmDelete}
                className="inline-flex h-10 cursor-pointer items-center justify-center rounded-full bg-rose-500 px-5 text-sm font-semibold text-white transition hover:bg-rose-400 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {copy.deleteCta}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}