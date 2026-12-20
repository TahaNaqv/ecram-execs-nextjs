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
import { formatCents, formatCurrency, type DayKind } from "@/lib/pricing/rates";
import { MODEL_TEMPLATES, modelTemplate, type ModelTemplate } from "@/lib/fleet/templates";
import { displayVehicleName, fleetModelKey, isTrailerVehicle, vehicleModel } from "@/lib/fleet/vehicles";
import { modelTally, tallyKey } from "@/lib/fleet/tally";
import {
  MAX_VEHICLE_PHOTO_BYTES,
  MAX_VEHICLE_PHOTOS,
  VEHICLE_PHOTO_RULE,
  VEHICLE_PHOTO_TYPES,
  vehiclePhotoAspectOk,
} from "@/lib/fleet/photo-rules";
import { pushToast } from "../../_components/action-feedback";

type VehicleCopy = Dictionary["admin"]["vehicles"];
type PricingTier = "all" | "public" | "corporate";

type EditableVehicleRow = VehicleRow;

type ExistingPhotoSlot = {
  url: string;
  replacementFile?: File;
  replacementPreview?: string;
};

type NewPhotoItem = {
  id: string;
  file: File;
  previewUrl: string;
};

const MAX_PHOTOS = MAX_VEHICLE_PHOTOS;
const MAX_PHOTO_BYTES = MAX_VEHICLE_PHOTO_BYTES;
const ALLOWED_PHOTO_TYPES = new Set<string>(VEHICLE_PHOTO_TYPES);
const EMPTY_IMAGES: string[] = [];

function photoFileAllowed(file: File) {
  if (ALLOWED_PHOTO_TYPES.has(file.type)) return true;
  const ext = file.name.split(".").pop()?.toLowerCase() ?? "";
  return file.type === "" && (ext === "jpg" || ext === "jpeg" || ext === "png" || ext === "webp");
}

function readPhotoSize(file: File): Promise<{ width: number; height: number } | null> {
  if (typeof createImageBitmap === "function") {
    return createImageBitmap(file)
      .then((bitmap) => {
        const size = { width: bitmap.width, height: bitmap.height };
        bitmap.close();
        return size;
      })
      .catch(() => null);
  }
  return new Promise((resolve) => {
    const url = URL.createObjectURL(file);
    const image = new Image();
    image.onload = () => {
      const size = { width: image.naturalWidth, height: image.naturalHeight };
      URL.revokeObjectURL(url);
      resolve(size.width > 0 && size.height > 0 ? size : null);
    };
    image.onerror = () => {
      URL.revokeObjectURL(url);
      resolve(null);
    };
    image.src = url;
  });
}

function pdfRatePlaceholders(template: ModelTemplate | null | undefined) {
  const fmt = (cents: number | null | undefined) => (cents == null ? "" : (cents / 100).toFixed(2));
  return {
    public: {
      weekday: fmt(template?.rates.public.weekday),
      saturday: fmt(template?.rates.public.saturday),
      sunday: fmt(template?.rates.public.sunday),
    },
    corporate: {
      weekday: fmt(template?.rates.corporate.weekday),
      saturday: fmt(template?.rates.corporate.saturday),
      sunday: fmt(template?.rates.corporate.sunday),
    },
  };
}

const CATALOG_PREFIX = "catalog:";
const isCatalogPlaceholder = (id: string) => id.startsWith(CATALOG_PREFIX);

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
  spec,
  choose,
  drop,
  existing,
}: {
  label: string;
  hint: string;
  spec: string;
  choose: string;
  drop: string;
  existing: string[];
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const replaceInputRef = useRef<HTMLInputElement>(null);
  const [replacingIndex, setReplacingIndex] = useState<number | null>(null);
  const [keptExisting, setKeptExisting] = useState<ExistingPhotoSlot[]>(() =>
    existing.slice(0, MAX_PHOTOS).map((url) => ({ url })),
  );
  const [newItems, setNewItems] = useState<NewPhotoItem[]>([]);
  const [brokenUrls, setBrokenUrls] = useState<Set<string>>(() => new Set());
  const [photoNotice, setPhotoNotice] = useState<string | null>(null);
  const [over, setOver] = useState(false);
  const existingKey = existing.join("\u0000");
  const savedKey = useRef<string | null>(null);

  // Reset only when the vehicle's saved photos actually change. A new [] on each parent render must not drop the selection.
  useEffect(() => {
    const urls = existingKey === "" ? [] : existingKey.split("\u0000");
    const first = savedKey.current === null;
    if (savedKey.current === existingKey) return;
    savedKey.current = existingKey;
    setKeptExisting(urls.slice(0, MAX_PHOTOS).map((url) => ({ url })));
    if (first) return;
    setNewItems((prev) => {
      prev.forEach((item) => URL.revokeObjectURL(item.previewUrl));
      return [];
    });
    setBrokenUrls(new Set());
    setPhotoNotice(null);
  }, [existingKey]);

  const newItemsRef = useRef<NewPhotoItem[]>([]);
  const keptExistingRef = useRef<ExistingPhotoSlot[]>([]);
  useEffect(() => {
    newItemsRef.current = newItems;
  }, [newItems]);
  useEffect(() => {
    keptExistingRef.current = keptExisting;
  }, [keptExisting]);

  useEffect(() => {
    return () => {
      newItemsRef.current.forEach((item) => URL.revokeObjectURL(item.previewUrl));
      keptExistingRef.current.forEach((slot) => {
        if (slot.replacementPreview) URL.revokeObjectURL(slot.replacementPreview);
      });
    };
  }, []);

  const ignoreInputChange = useRef(false);

  useEffect(() => {
    const input = inputRef.current;
    if (!input) return;
    const transfer = new DataTransfer();
    for (const slot of keptExisting) {
      if (slot.replacementFile) transfer.items.add(slot.replacementFile);
    }
    for (const item of newItems) {
      transfer.items.add(item.file);
    }
    ignoreInputChange.current = true;
    input.files = transfer.files;
    queueMicrotask(() => {
      ignoreInputChange.current = false;
    });
  }, [keptExisting, newItems]);

  const validateAndFilterFiles = async (list: FileList | File[] | null, slotsAvailable: number) => {
    const incoming = Array.from(list ?? []);
    const rawFiles = incoming.filter((file) => file.size > 0);
    const valid: File[] = [];
    const notices: string[] = [];
    if (incoming.length > 0 && rawFiles.length === 0) notices.push(VEHICLE_PHOTO_RULE);

    for (const file of rawFiles) {
      if (!photoFileAllowed(file) || file.size > MAX_PHOTO_BYTES) {
        notices.push(`${file.name}: ${VEHICLE_PHOTO_RULE}`);
        continue;
      }
      const size = await readPhotoSize(file);
      if (!size || !vehiclePhotoAspectOk(size.width, size.height)) {
        const measured = size ? `${file.name} is ${size.width} × ${size.height} px. ` : `${file.name}: `;
        notices.push(`${measured}${VEHICLE_PHOTO_RULE}`);
        continue;
      }
      valid.push(file);
    }

    const capped = valid.slice(0, Math.max(0, slotsAvailable));
    if (valid.length > capped.length) notices.push(`Maximum of ${MAX_PHOTOS} photographs allowed per vehicle.`);
    setPhotoNotice(notices.length > 0 ? notices.join(" ") : null);

    return capped;
  };

  const readPickedFiles = (list: FileList | null) => {
    const picked = Array.from(list ?? []);
    return picked;
  };

  const addMultipleFiles = async (list: FileList | File[] | null) => {
    const currentTotal = keptExisting.length + newItems.length;
    const slotsLeft = MAX_PHOTOS - currentTotal;
    if (slotsLeft <= 0) {
      setPhotoNotice(`Maximum of ${MAX_PHOTOS} photographs allowed. Remove one first to add another.`);
      return;
    }

    const accepted = await validateAndFilterFiles(list, slotsLeft);
    if (accepted.length === 0) return;

    const additions: NewPhotoItem[] = accepted.map((file, idx) => ({
      id: `${Date.now()}-${idx}-${file.name}-${Math.random().toString(36).slice(2, 7)}`,
      file,
      previewUrl: URL.createObjectURL(file),
    }));

    setNewItems((prev) => [...prev, ...additions]);
  };

  const handleReplaceFile = async (fileList: FileList | File[] | null) => {
    const idx = replacingIndex;
    setReplacingIndex(null);
    if (idx == null || idx < 0 || idx >= keptExisting.length) return;

    const [replacement] = await validateAndFilterFiles(fileList, 1);
    if (!replacement) return;

    setKeptExisting((prev) =>
      prev.map((slot, i) => {
        if (i !== idx) return slot;
        if (slot.replacementPreview) URL.revokeObjectURL(slot.replacementPreview);
        return {
          ...slot,
          replacementFile: replacement,
          replacementPreview: URL.createObjectURL(replacement),
        };
      }),
    );
  };

  const removeExistingAt = (index: number) => {
    setKeptExisting((prev) => {
      const target = prev[index];
      if (target?.replacementPreview) URL.revokeObjectURL(target.replacementPreview);
      return prev.filter((_, i) => i !== index);
    });
    setPhotoNotice(null);
  };

  const removeNewAt = (id: string) => {
    setNewItems((prev) => {
      const target = prev.find((item) => item.id === id);
      if (target) URL.revokeObjectURL(target.previewUrl);
      return prev.filter((item) => item.id !== id);
    });
    setPhotoNotice(null);
  };

  const totalCount = keptExisting.length + newItems.length;

  return (
    <div className="min-w-0">
      <div className="mb-1.5 flex items-center justify-between gap-2">
        <span className="text-[13px] font-medium leading-5 text-zinc-700">{label}</span>
        <span className="text-[11px] font-medium tabular-nums text-zinc-500">
          {totalCount}/{MAX_PHOTOS}
        </span>
      </div>

      {keptExisting.map((slot, index) => (
        <div key={`${slot.url}-${index}`}>
          <input type="hidden" name="existingImages" value={slot.url} />
          {slot.replacementFile ? (
            <input type="hidden" name="replacedImageUrls" value={slot.url} />
          ) : null}
        </div>
      ))}

      <div
        onDragOver={(event) => {
          event.preventDefault();
          setOver(true);
        }}
        onDragLeave={() => setOver(false)}
        onDrop={(event) => {
          event.preventDefault();
          setOver(false);
          addMultipleFiles(event.dataTransfer.files);
        }}
        className={`rounded-xl border border-dashed px-4 py-4 transition ${
          over ? "border-zinc-950 bg-zinc-100" : "border-zinc-300 bg-zinc-50"
        }`}
      >
        <input
          ref={inputRef}
          id="vehicle-images"
          name="images"
          type="file"
          accept="image/jpeg,image/png,image/webp"
          multiple
          className="sr-only"
          onChange={(event) => {
            const picked = readPickedFiles(event.target.files);
            event.currentTarget.value = "";
            if (ignoreInputChange.current) return;
            addMultipleFiles(picked);
          }}
        />
        <input
          ref={replaceInputRef}
          type="file"
          accept="image/jpeg,image/png,image/webp"
          className="sr-only"
          onChange={(event) => {
            const picked = readPickedFiles(event.target.files);
            event.currentTarget.value = "";
            handleReplaceFile(picked);
          }}
        />

        <button
          type="button"
          onClick={() => inputRef.current?.click()}
          className="flex w-full cursor-pointer items-center gap-3 text-left"
        >
          <span className="grid size-10 shrink-0 place-items-center rounded-full bg-white text-zinc-700 shadow-sm ring-1 ring-zinc-200">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" aria-hidden="true">
              <path d="M14.5 4h-5L7 7H4a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-3z" />
              <circle cx="12" cy="13" r="3" />
            </svg>
          </span>
          <span className="min-w-0">
            <span className="block text-sm font-semibold text-zinc-950">{choose}</span>
            <span className="mt-0.5 block truncate text-[12px] leading-5 text-zinc-500">
              {newItems.length > 0
                ? `${newItems.length} new file${newItems.length > 1 ? "s" : ""} ready: ${newItems.map((n) => n.file.name).join(", ")}`
                : drop}
            </span>
          </span>
        </button>
      </div>

      <p className="m-0 mt-2 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs leading-5 text-emerald-800">
        {spec.includes(":") ? (
          <>
            <span className="font-semibold">{spec.slice(0, spec.indexOf(":") + 1)}</span>
            {spec.slice(spec.indexOf(":") + 1)}
          </>
        ) : (
          spec
        )}
        {hint ? ` ${hint}` : ""}
      </p>
      {photoNotice ? (
        <p role="alert" className="m-0 mt-1 text-[12px] font-medium text-amber-700">
          {photoNotice}
        </p>
      ) : null}

      {(keptExisting.length > 0 || newItems.length > 0) && (
        <div className="mt-3 flex gap-2.5 overflow-x-auto pb-1">
          {keptExisting.map((slot, index) => {
            const activeSrc = slot.replacementPreview ?? slot.url;
            const isBroken = !slot.replacementPreview && brokenUrls.has(slot.url);
            return (
              <div
                key={`${slot.url}-${index}`}
                className="group relative h-20 w-28 shrink-0 overflow-hidden rounded-xl border border-zinc-200 bg-zinc-100"
              >
                {isBroken ? (
                  <div className="flex h-full w-full flex-col items-center justify-center gap-1 px-1.5 text-center text-[10px] font-medium text-zinc-500">
                    <span>Missing photo</span>
                    <button
                      type="button"
                      onClick={() => {
                        setReplacingIndex(index);
                        replaceInputRef.current?.click();
                      }}
                      className="cursor-pointer rounded bg-zinc-900 px-1.5 py-0.5 text-[10px] font-semibold text-white hover:bg-zinc-700"
                    >
                      Replace
                    </button>
                  </div>
                ) : (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    src={activeSrc}
                    alt=""
                    className="h-full w-full object-cover"
                    onError={() => {
                      setBrokenUrls((prev) => new Set(prev).add(slot.url));
                    }}
                  />
                )}

                <div className="absolute inset-x-1 bottom-1 flex items-center justify-between gap-1">
                  <button
                    type="button"
                    onClick={() => {
                      setReplacingIndex(index);
                      replaceInputRef.current?.click();
                    }}
                    className="cursor-pointer rounded-md bg-zinc-950/80 px-1.5 py-0.5 text-[10px] font-semibold text-white backdrop-blur-2xs hover:bg-zinc-950"
                  >
                    Replace
                  </button>
                  <button
                    type="button"
                    aria-label="Remove photograph"
                    onClick={() => removeExistingAt(index)}
                    className="grid size-5 cursor-pointer place-items-center rounded-full bg-rose-600 text-white shadow-xs hover:bg-rose-500"
                  >
                    <XIcon size={12} />
                  </button>
                </div>
              </div>
            );
          })}

          {newItems.map((item) => (
            <div
              key={item.id}
              className="group relative h-20 w-28 shrink-0 overflow-hidden rounded-xl border border-emerald-300 bg-zinc-100"
            >
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={item.previewUrl} alt={item.file.name} className="h-full w-full object-cover" />
              <span className="absolute top-1 left-1 rounded bg-emerald-700/90 px-1.5 py-0.5 text-[9px] font-semibold text-white">
                New
              </span>
              <button
                type="button"
                aria-label={`Remove ${item.file.name}`}
                onClick={() => removeNewAt(item.id)}
                className="absolute top-1 right-1 grid size-5 cursor-pointer place-items-center rounded-full bg-rose-600 text-white shadow-xs hover:bg-rose-500"
              >
                <XIcon size={12} />
              </button>
            </div>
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
  const resolved = cents ?? (weekend ? weekday : null);
  return resolved == null ? "" : `${formatCents(resolved, "nl")}${copy.ratePerHour}`;
}

const rateKey = (car: { id: string; modelKey: string | null }) => fleetModelKey(car);

function fillFromModel(form: HTMLFormElement | null, template: ModelTemplate) {
  if (!form) return;
  const pdf = pdfRatePlaceholders(template);
  const setValueAndPlaceholder = (name: string, val: number | string | null, placeholder?: string) => {
    const input = form.elements.namedItem(name);
    if (input instanceof HTMLInputElement || input instanceof HTMLTextAreaElement) {
      input.value = val == null ? "" : String(val);
      if (placeholder) input.placeholder = placeholder;
    }
  };
  const euros = (cents: number | null) => (cents == null ? "" : (cents / 100).toFixed(2));
  setValueAndPlaceholder("name", template.name, template.name);
  setValueAndPlaceholder("seats", template.seats, String(template.seats));
  setValueAndPlaceholder("luggage", template.luggage, String(template.luggage));
  setValueAndPlaceholder("evRangeKm", template.rangeKm, String(template.rangeKm));
  setValueAndPlaceholder("electricRange", template.electricRange, template.electricRange ?? "");
  setValueAndPlaceholder("minBookingHours", template.minBookingHours, template.minBookingHours != null ? String(template.minBookingHours) : "4");
  setValueAndPlaceholder("maxBookingHours", template.maxBookingHours, template.maxBookingHours != null ? String(template.maxBookingHours) : "24");
  setValueAndPlaceholder("luxuryFeatures", template.luxuryFeatures);
  setValueAndPlaceholder("luggageDescription", template.luggageDescription, template.luggageDescription ?? "");
  setValueAndPlaceholder("rateWeekday", euros(template.rates.public.weekday), pdf.public.weekday);
  setValueAndPlaceholder("rateSaturday", euros(template.rates.public.saturday), pdf.public.saturday);
  setValueAndPlaceholder("rateSunday", euros(template.rates.public.sunday), pdf.public.sunday);
  setValueAndPlaceholder("corpRateWeekday", euros(template.rates.corporate.weekday), pdf.corporate.weekday);
  setValueAndPlaceholder("corpRateSaturday", euros(template.rates.corporate.saturday), pdf.corporate.saturday);
  setValueAndPlaceholder("corpRateSunday", euros(template.rates.corporate.sunday), pdf.corporate.sunday);
  setValueAndPlaceholder(
    "includedKmPerHour",
    template.includedKmPerHour,
    template.includedKmPerHour != null ? String(template.includedKmPerHour) : "—",
  );
  setValueAndPlaceholder(
    "corporateRatePerKm",
    euros(template.corporateRatePerKm),
    template.corporateRatePerKm != null ? euros(template.corporateRatePerKm) : "—",
  );
  setValueAndPlaceholder(
    "publicRatePerKm",
    euros(template.publicRatePerKm),
    template.publicRatePerKm != null ? euros(template.publicRatePerKm) : "—",
  );
}

function ModelField({
  initial,
  isNew,
  formRef,
  onModelChange,
  copy,
  sameAs,
}: {
  initial: string;
  isNew: boolean;
  formRef: React.RefObject<HTMLFormElement | null>;
  onModelChange: (nextModel: string) => void;
  copy: VehicleCopy;
  /** A car of its own this car is a further unit of (Duplicate): its id and name, offered as the model */
  sameAs?: { key: string; name: string } | null;
}) {
  const [model, setModel] = useState(initial);
  const [seenInitial, setSeenInitial] = useState(initial);
  if (initial !== seenInitial) {
    setSeenInitial(initial);
    setModel(initial);
  }
  useEffect(() => {
    onModelChange(initial);
    if (isNew) {
      const template = modelTemplate(initial);
      if (template) fillFromModel(formRef.current, template);
    }
  }, [initial, isNew, formRef, onModelChange]);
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
          onModelChange(value);
          const template = modelTemplate(value);
          if (template) fillFromModel(formRef.current, template);
        }}
        options={[
          { value: "", label: copy.modelOther },
          ...(sameAs ? [{ value: sameAs.key, label: `Same model as ${sameAs.name}` }] : []),
          ...MODEL_TEMPLATES.map((template) => ({ value: template.key, label: template.name })),
        ]}
      />
      <p className="m-0 mt-1.5 text-[12px] leading-4 text-zinc-600">{chosen ? interpolate(copy.modelPriced, { model: chosen.name }) : copy.modelPickHint}</p>
    </div>
  );
}

function publicRateCents(_id: string, _day: DayKind, stored: number | null): number | null {
  return stored;
}

function corporateRateCents(_id: string, _day: DayKind, stored?: number | null): number | null {
  return stored ?? null;
}

function corporateRateLabel(id: string, day: DayKind, copy: VehicleCopy, stored?: number | null) {
  const cents = corporateRateCents(id, day, stored);
  if (cents == null) return null;
  return interpolate(copy.rateCorporate, { price: formatCents(cents, "nl") });
}

function parseEuroToCents(raw: FormDataEntryValue | null): number | null {
  if (typeof raw !== "string") return null;
  const cleaned = raw.trim().replace(",", ".");
  if (!cleaned) return null;
  const parsed = Number(cleaned);
  if (!Number.isFinite(parsed) || parsed <= 0) return null;
  const cents = Math.round(parsed * 100);
  return cents > 0 ? cents : null;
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
  pricingTier,
  copy,
  usage,
  comingSoon,
  comingSoonExpected,
  onToggle,
}: {
  vehicle: EditableVehicleRow;
  pricingTier: PricingTier;
  copy: VehicleCopy;
  usage: FleetUsage | undefined;
  comingSoon?: boolean;
  comingSoonExpected?: string;
  onToggle: () => void;
}) {
  const [index, setIndex] = useState(0);
  const photos = vehicle.images.length > 0 ? vehicle.images : [null];
  const current = photos[Math.min(index, photos.length - 1)];
  const key = rateKey(vehicle);
  const activeRate =
    pricingTier === "corporate"
      ? (corporateRateCents(key, "weekday", vehicle.corpRateWeekday) ?? publicRateCents(key, "weekday", vehicle.rateWeekday))
      : publicRateCents(key, "weekday", vehicle.rateWeekday);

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
        <span className="rounded-full border border-zinc-200 bg-white px-3 py-1 text-xs font-semibold text-zinc-900">{rateFigure(activeRate, activeRate, false, copy)}</span>
        <Link href="/admin/requests/schedule" className="rounded-full bg-zinc-950 px-3 py-1 text-xs font-semibold text-white">{copy.calendarLink}</Link>
        <span className="inline-flex items-center rounded-full border border-zinc-200 bg-white px-2 py-1">
          {comingSoon ? (
            <span className="px-2 text-[11px] font-semibold text-amber-800">
              {comingSoonExpected ? `${copy.soonToggle} · ${comingSoonExpected}` : copy.soonToggle}
            </span>
          ) : (
            <>
              <span className="px-2 text-[11px] font-semibold text-emerald-800">{copy.soonBookable}</span>
              <AvailabilitySwitch on={vehicle.status === "available"} onClick={onToggle} onLabel={copy.setUnavailable} offLabel={copy.setAvailable} />
            </>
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
  onVehiclesChange,
  copy,
  locale,
  dateCopy,
}: {
  vehicles: EditableVehicleRow[];
  services: VehicleServiceRow[];
  usage: Record<string, FleetUsage>;
  onVehiclesChange?: (rows: EditableVehicleRow[]) => void;
  copy: VehicleCopy;
  locale: Locale;
  dateCopy: AdminDateCopy;
}) {
  const modelComingSoon = (row: { comingSoon?: boolean | null }) => Boolean(row.comingSoon);
  const modelExpected = (row: { comingSoon?: boolean | null; comingSoonExpected?: string | null }) =>
    row.comingSoon ? row.comingSoonExpected || undefined : undefined;
  const router = useRouter();
  const [vehicleList, setVehicleListState] = useState<EditableVehicleRow[]>(vehicles);
  const [vehicleSource, setVehicleSource] = useState(vehicles);
  if (vehicleSource !== vehicles) {
    setVehicleSource(vehicles);
    setVehicleListState(vehicles);
  }
  const setVehicleList = (next: EditableVehicleRow[] | ((current: EditableVehicleRow[]) => EditableVehicleRow[])) => {
    setVehicleListState(next);
  };
  useEffect(() => {
    onVehiclesChange?.(vehicleList);
  }, [vehicleList, onVehiclesChange]);
  const displayList = vehicleList;
  const [view, setView] = useState<"table" | "showcase" | "apk">("table");
  const [pricingTier, setPricingTier] = useState<PricingTier>("all");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [isAddModalOpen, setIsAddModalOpen] = useState(false);
  const [editor, setEditor] = useState<EditableVehicleRow | null>(null);
  // Duplicate (the client, Dec 2026): a second car of a model starts with the first one's photos, specs and rates; its
  // plate, colour, APK and insurance dates are left to fill in
  const [copyFrom, setCopyFrom] = useState<EditableVehicleRow | null>(null);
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
  const soon = new Set(
    vehicleList
      .filter((row) => row.comingSoon)
      .flatMap((row) => [row.id, row.modelKey, fleetModelKey(row)].filter((key): key is string => Boolean(key))),
  );
  const tally = modelTally(vehicleList, soon);
  const [modelFilter, setModelFilter] = useState<string | null>(null);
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
      router.refresh();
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
      router.refresh();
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

  const openEditor = (veh: EditableVehicleRow | null, modelKey = "") => {
    const draft =
      veh && !isCatalogPlaceholder(veh.id)
        ? vehicleModel(veh) ?? veh.modelKey ?? ""
        : modelKey || (veh?.modelKey ?? "");
    setEditor(veh && !isCatalogPlaceholder(veh.id) ? veh : null);
    setCopyFrom(null);
    setDraftModelKey(draft);
    setFormError(null);
    setIsAddModalOpen(true);
  };

  // Any passenger car: a copy of a printed model counts as one more of that model, and a copy of a car of its own (the Lyriq,
  // Hongqi President, E-Class EQ) as one more of that car, its id saved as the copy's model (the client, 20 Dec 2026)
  const canDuplicate = (veh: EditableVehicleRow) => !isTrailerVehicle(veh);
  const openDuplicate = (veh: EditableVehicleRow) => {
    setEditor(null);
    setCopyFrom(veh);
    setDraftModelKey(fleetModelKey(veh));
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
          `"${v.id}","${v.name}","${v.licensePlate ?? ""}","${v.batterySoC}%","${v.evRangeKm ?? ""} km","${v.status}","${v.iltPermitStatus}","${v.apkExpiry ?? ""}","${v.insuranceExpiry ?? ""}"`,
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

  const renderDayRates = (veh: EditableVehicleRow, day: DayKind, stored: number | null, className: string) => {
    const key = rateKey(veh);
    const storedCorp =
      day === "weekday" ? veh.corpRateWeekday : day === "saturday" ? veh.corpRateSaturday : veh.corpRateSunday;
    const pubCents = publicRateCents(key, day, stored);
    const corpCents = corporateRateCents(key, day, storedCorp);
    const pubWeekdayCents = publicRateCents(key, "weekday", veh.rateWeekday);
    const corpWeekdayCents = corporateRateCents(key, "weekday", veh.corpRateWeekday);

    if (pricingTier === "corporate") {
      return (
        <td className={className}>
          <span className="block">
            {corpCents != null
              ? rateFigure(corpCents, corpWeekdayCents, day !== "weekday", copy)
              : rateFigure(pubCents, pubWeekdayCents, day !== "weekday", copy)}
          </span>
          <span className="mt-0.5 block text-[10px] font-medium text-zinc-500">
            {corpCents != null ? "Corporate" : "Public fallback"}
          </span>
        </td>
      );
    }

    if (pricingTier === "public") {
      return (
        <td className={className}>
          <span className="block">{rateFigure(pubCents, pubWeekdayCents, day !== "weekday", copy)}</span>
        </td>
      );
    }

    return (
      <td className={className}>
        <span className="block">{rateFigure(pubCents, pubWeekdayCents, day !== "weekday", copy)}</span>
        {corporateRateLabel(key, day, copy, storedCorp) ? (
          <span className="mt-1 block text-[11px] font-normal text-zinc-500">{corporateRateLabel(key, day, copy, storedCorp)}</span>
        ) : null}
      </td>
    );
  };

  const renderKmRates = (veh: EditableVehicleRow) => {
    const trailer = isTrailerVehicle(veh);
    const allowance = trailer ? null : veh.includedKmPerHour;
    const corpKm = trailer ? null : veh.corporateRatePerKm;
    const pubKm = trailer ? null : veh.publicRatePerKm;
    const fmtKm = (cents: number | null) => (cents == null ? "" : `${formatCents(cents, "nl")}/km`);

    return (
      <td className="px-3 py-3.5 whitespace-nowrap tabular-nums text-zinc-700">
        <span className="block font-medium text-zinc-900">{allowance == null ? "" : `${allowance} km/hr`}</span>
        {pricingTier === "corporate" ? (
          <span className="mt-0.5 block text-[11px] text-zinc-500">{`Corp ${fmtKm(corpKm)}`}</span>
        ) : pricingTier === "public" ? (
          <span className="mt-0.5 block text-[11px] text-zinc-500">{`Pub ${fmtKm(pubKm)}`}</span>
        ) : (
          <span className="mt-0.5 block text-[11px] text-zinc-500">{`Corp ${fmtKm(corpKm)} · Pub ${fmtKm(pubKm)}`}</span>
        )}
      </td>
    );
  };

  const activeTemplate = editor
    ? modelTemplate(vehicleModel(editor) ?? editor.modelKey ?? "")
    : modelTemplate(draftModelKey);
  const pdfRates = pdfRatePlaceholders(activeTemplate);
  /** What the form starts from: the car being edited, or the car being duplicated */
  const source = editor ?? copyFrom;
  /** A model key that is a car of its own's id (a duplicate's model): that car, to offer as "Same model as …" */
  const sameAsModel = (key: string) => {
    if (!key || MODEL_TEMPLATES.some((template) => template.key === key)) return null;
    const first = vehicleList.find((row) => row.id === key);
    return { key, name: displayVehicleName(first?.name ?? key) };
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
        <div className="flex flex-wrap items-center gap-2">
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

          <div role="group" aria-label="Pricing filter" className="flex gap-1 rounded-lg bg-zinc-200/60 p-1 text-xs">
            {([
              ["all", "All rates"],
              ["public", "Standard pricing"],
              ["corporate", "Corporate pricing"],
            ] as const).map(([tier, label]) => (
              <button
                key={tier}
                type="button"
                aria-pressed={pricingTier === tier}
                onClick={() => setPricingTier(tier)}
                className={`cursor-pointer rounded-md px-3 py-1.5 font-semibold transition ${pricingTier === tier ? "bg-white text-zinc-950 shadow-xs" : "text-zinc-600"}`}
              >
                {label}
              </button>
            ))}
          </div>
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
                  const on = veh.status === "available";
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
                          <span className={`shrink-0 rounded-full px-2 py-0.5 text-[10px] font-semibold ${on ? "bg-emerald-50 text-emerald-700" : "bg-zinc-100 text-zinc-600"}`}>
                            {on ? copy.statusOn : copy.statusOff}
                          </span>
                        </span>
                        <span className="mt-1 block text-[11px] leading-4 text-zinc-500">
                          {[veh.seats != null ? `${veh.seats} ${copy.labelSeats}` : "", veh.luggage != null ? `${veh.luggage} ${copy.labelLuggage}` : ""].filter(Boolean).join(" · ")}
                        </span>
                      </span>
                    </button>
                  );
                })}
              </div>
              <ShowcaseStage
                key={selected.id}
                vehicle={selected}
                pricingTier={pricingTier}
                copy={copy}
                usage={usage[selected.id]}
                comingSoon={modelComingSoon(selected)}
                comingSoonExpected={modelExpected(selected)}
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
                    <th className="px-3 py-3">{copy.colRange}</th>
                    <th className="px-3 py-3">{copy.colWeekday}</th>
                    <th className="px-3 py-3">{copy.colSaturday}</th>
                    <th className="px-3 py-3">{copy.colSunday}</th>
                    <th className="px-3 py-3">{copy.colKmAllowance}</th>
                    <th className="px-4 py-3 text-center">{copy.colAvailability}</th>
                    <th className="px-4 py-3 text-right">{copy.colAction}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-zinc-100">
                  {shown.map((veh) => {
                    const comingSoon = modelComingSoon(veh);
                    const expectedWhen = modelExpected(veh);
                    const isAvailable = veh.status === "available";
                    return (
                      <tr key={veh.id} className="transition-colors hover:bg-zinc-50/60">
                        <td className="px-4 py-3">
                          <div className="flex items-center gap-3">
                            <VehiclePhoto name={veh.name} src={veh.images[0]} className="size-12 shrink-0 rounded-lg" />
                            <div className="min-w-0">
                              <p className="m-0 truncate font-medium text-zinc-950">{veh.name}</p>
                              {veh.licensePlate ? <p className="m-0 mt-0.5 font-mono text-[11px] text-zinc-500">{veh.licensePlate}</p> : null}
                              <p className={`m-0 mt-0.5 text-[11px] font-medium ${comingSoon ? "text-amber-700" : "text-emerald-700"}`}>
                                {comingSoon
                                  ? expectedWhen
                                    ? `${copy.soonToggle} · ${expectedWhen}`
                                    : copy.soonToggle
                                  : copy.soonBookable}
                              </p>
                            </div>
                          </div>
                        </td>
                        <td className="px-3 py-3.5 font-mono text-zinc-700">{veh.evRangeKm == null || veh.evRangeKm <= 0 ? "" : `${veh.evRangeKm} km`}</td>
                        {renderDayRates(veh, "weekday", veh.rateWeekday, "px-3 py-3.5 whitespace-nowrap tabular-nums text-zinc-900")}
                        {renderDayRates(veh, "saturday", veh.rateSaturday, "px-3 py-3.5 whitespace-nowrap tabular-nums text-zinc-700")}
                        {renderDayRates(veh, "sunday", veh.rateSunday, "px-3 py-3.5 whitespace-nowrap tabular-nums text-zinc-700")}
                        {renderKmRates(veh)}
                        <td className="px-4 py-3.5 text-center">
                          <AvailabilitySwitch on={isAvailable} onClick={() => handleToggle(veh.id, veh.status)} onLabel={copy.setUnavailable} offLabel={copy.setAvailable} />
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
                                {isTrailerVehicle(veh) || !canDuplicate(veh) ? null : (
                                  <button
                                    type="button"
                                    onClick={() => openDuplicate(veh)}
                                    className="text-blue-600 font-medium hover:underline cursor-pointer"
                                    title="Add another car of this model with the same photos, specs and rates"
                                  >
                                    Duplicate
                                  </button>
                                )}
                                {isTrailerVehicle(veh) ? null : (
                                  <button
                                    type="button"
                                    onClick={() => handleDelete(veh.id, veh.name)}
                                    className="text-zinc-400 hover:text-rose-600 p-1 rounded transition cursor-pointer"
                                    title={copy.deleteVehicle}
                                  >
                                    <TrashIcon size={15} />
                                  </button>
                                )}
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
                              {isTrailerVehicle(veh) || !canDuplicate(veh) ? null : (
                                <button
                                  type="button"
                                  onClick={() => openDuplicate(veh)}
                                  className="text-blue-600 font-medium hover:underline cursor-pointer"
                                  title="Add another car of this model with the same photos, specs and rates"
                                >
                                  Duplicate
                                </button>
                              )}
                              {isTrailerVehicle(veh) ? null : (
                                <button
                                  type="button"
                                  onClick={() => handleDelete(veh.id, veh.name)}
                                  className="text-zinc-400 hover:text-rose-600 p-1 rounded transition cursor-pointer"
                                  title={copy.deleteVehicle}
                                >
                                  <TrashIcon size={15} />
                                </button>
                              )}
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
                              router.refresh();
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

      {/* Add / Edit Vehicle Modal */}
      {isAddModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-zinc-950/60 backdrop-blur-xs p-4">
          <div className="relative box-border max-h-[min(92svh,44rem)] w-full min-w-0 max-w-lg overflow-y-auto rounded-2xl border border-zinc-200 bg-white p-6 shadow-2xl">
            <button
              onClick={() => setIsAddModalOpen(false)}
              className="absolute top-4 right-4 text-zinc-400 hover:text-zinc-900 p-1 cursor-pointer"
            >
              <XIcon size={18} />
            </button>
            <h3 className="text-base font-semibold text-zinc-950 mb-4">{editor ? copy.editTitle : copyFrom ? `Duplicate ${displayVehicleName(copyFrom.name)}` : copy.registerTitle}</h3>
            {copyFrom ? (
              <p className="m-0 -mt-2 mb-4 text-xs text-zinc-500">Photos, specs and rates are copied. Enter this car’s plate, colour, APK and insurance dates. It starts switched off: switch it on when it is ready to be booked.</p>
            ) : null}
            <form
              ref={formRef}
              key={editor?.id ?? (copyFrom ? `copy-${copyFrom.id}` : "new")}
              onSubmit={(e) => {
                e.preventDefault();
                const data = new FormData(e.currentTarget);
                const submittedId = editor?.id;
                startTransition(async () => {
                  const result = await addVehicle(data);
                  if (result.ok) {
                    const nextName = displayVehicleName(String(data.get("name") ?? editor?.name ?? ""));
                    const nextPlate = String(data.get("licensePlate") ?? "").trim() || null;
                    const nextColor = String(data.get("color") ?? "").trim() || null;
                    const nextApk = String(data.get("apkExpiry") ?? "").trim() || null;
                    const nextIns = String(data.get("insuranceExpiry") ?? "").trim() || null;
                    const nextSeats = String(data.get("seats") ?? "").trim() ? Number(data.get("seats")) : null;
                    const nextLuggage = String(data.get("luggage") ?? "").trim() ? Number(data.get("luggage")) : null;
                    const rangeRaw = String(data.get("evRangeKm") ?? "").trim();
                    const nextRange = rangeRaw ? Number(data.get("evRangeKm")) : null;
                    const nextLuxury = String(data.get("luxuryFeatures") ?? "").trim() || null;
                    const nextElectricRange = String(data.get("electricRange") ?? "").trim() || null;
                    const nextLuggageDetails = String(data.get("luggageDescription") ?? "").trim() || null;
                    const nextMinHours = String(data.get("minBookingHours") ?? "").trim() ? Number(data.get("minBookingHours")) : null;
                    const nextMaxHours = String(data.get("maxBookingHours") ?? "").trim() ? Number(data.get("maxBookingHours")) : null;
                    const nextAmenities = (nextLuxury ?? "")
                      .split(/[\r\n,]+/)
                      .map((line) => line.trim())
                      .filter(Boolean);
                    const nextWeekday = parseEuroToCents(data.get("rateWeekday"));
                    const nextSaturday = parseEuroToCents(data.get("rateSaturday"));
                    const nextSunday = parseEuroToCents(data.get("rateSunday"));
                    const nextCorpWeekday = parseEuroToCents(data.get("corpRateWeekday"));
                    const nextCorpSaturday = parseEuroToCents(data.get("corpRateSaturday"));
                    const nextCorpSunday = parseEuroToCents(data.get("corpRateSunday"));
                    const editorIsTrailer = isTrailerVehicle({
                      id: submittedId ?? null,
                      modelKey: String(data.get("modelKey") ?? "") || null,
                      name: nextName,
                    });
                    const rawKmAllowance = String(data.get("includedKmPerHour") ?? "").trim();
                    const hasKmAllowance = !editorIsTrailer && rawKmAllowance !== "" && rawKmAllowance !== "—";
                    const nextIncludedKm = hasKmAllowance ? Number(rawKmAllowance) : null;
                    const rawCorpKm = String(data.get("corporateRatePerKm") ?? "").trim();
                    const rawPubKm = String(data.get("publicRatePerKm") ?? "").trim();
                    const nextCorpKm = rawCorpKm && rawCorpKm !== "—" ? parseEuroToCents(rawCorpKm) : null;
                    const nextPubKm = rawPubKm && rawPubKm !== "—" ? parseEuroToCents(rawPubKm) : null;
                    const replacedUrls = new Set(data.getAll("replacedImageUrls").map((v) => String(v)));
                    const keptUrls = data
                      .getAll("existingImages")
                      .map((v) => String(v))
                      .filter((url) => url.startsWith("/") && !url.startsWith("//") && !replacedUrls.has(url));

                    if (submittedId) {
                      setVehicleList((prev) =>
                        prev.map((row) =>
                          row.id === submittedId
                            ? {
                                ...row,
                                name: nextName,
                                licensePlate: nextPlate,
                                color: nextColor,
                                apkExpiry: nextApk,
                                insuranceExpiry: nextIns,
                                seats: nextSeats,
                                luggage: nextLuggage,
                                evRangeKm: nextRange,
                                electricRange: nextElectricRange,
                                minBookingHours: nextMinHours,
                                maxBookingHours: nextMaxHours,
                                luxuryFeatures: nextLuxury,
                                luggageDescription: nextLuggageDetails,
                                amenities: nextAmenities,
                                rateWeekday: nextWeekday,
                                rateSaturday: nextSaturday,
                                rateSunday: nextSunday,
                                corpRateWeekday: nextCorpWeekday,
                                corpRateSaturday: nextCorpSaturday,
                                corpRateSunday: nextCorpSunday,
                                includedKmPerHour: editorIsTrailer
                                  ? null
                                  : hasKmAllowance && Number.isFinite(nextIncludedKm)
                                    ? nextIncludedKm
                                    : row.includedKmPerHour,
                                corporateRatePerKm: nextCorpKm ?? row.corporateRatePerKm,
                                publicRatePerKm: nextPubKm ?? row.publicRatePerKm,
                                images: keptUrls,
                                modelKey: String(data.get("modelKey") ?? row.modelKey ?? "") || row.modelKey,
                                canTowTrailer: data.get("canTowTrailer") === "on",
                              }
                            : row,
                        ),
                      );
                    }

                    setFormError(null);
                    setIsAddModalOpen(false);
                    pushToast(editor ? "Changes saved!" : "Vehicle saved!");
                    refreshOnce(router);
                    router.refresh();
                  } else {
                    const message = result.error === "type" || result.error === "dimensions" ? copy.imageDimensions
                      : result.error === "too-large" ? copy.imageSize
                      : result.error === "count" ? copy.imageCount
                      : result.error === "rate" ? copy.rateInvalid
                      : result.error === "kmAllowance" ? copy.kmAllowanceInvalid
                      : result.error === "kmRate" ? copy.kmRateInvalid
                      : result.error === "seats" || result.error === "luggage" ? copy.seatsInvalid
                      : result.error === "range" ? copy.rangeInvalid
                      : result.error === "hours" ? copy.bookingHoursInvalid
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
              {copyFrom ? <input type="hidden" name="copyFrom" value={copyFrom.id} /> : null}
              <ModelField
                initial={copyFrom ? fleetModelKey(copyFrom) : source ? (vehicleModel(source) ?? source.modelKey ?? "") : draftModelKey}
                sameAs={sameAsModel(copyFrom ? fleetModelKey(copyFrom) : (source?.modelKey ?? ""))}
                isNew={!source}
                formRef={formRef}
                onModelChange={setDraftModelKey}
                copy={copy}
              />
              <div>
                <label className={labelClass} htmlFor="vehicle-name">{copy.labelModel}</label>
                <input
                  id="vehicle-name"
                  type="text"
                  name="name"
                  required
                  placeholder={activeTemplate?.name ?? copy.modelPlaceholder}
                  defaultValue={source?.name ?? ""}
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
                  <input
                    id="vehicle-seats"
                    name="seats"
                    type="number"
                    min={1}
                    max={16}
                    placeholder={activeTemplate ? String(activeTemplate.seats) : "7"}
                    defaultValue={source?.seats ?? ""}
                    className={fieldClass}
                  />
                </div>
                <div className="min-w-0">
                  <label className={labelClass} htmlFor="vehicle-luggage">{copy.labelLuggage}</label>
                  <input
                    id="vehicle-luggage"
                    name="luggage"
                    type="number"
                    min={0}
                    max={30}
                    placeholder={activeTemplate ? String(activeTemplate.luggage) : "6"}
                    defaultValue={source?.luggage ?? ""}
                    className={fieldClass}
                  />
                </div>
                <div className="min-w-0">
                  <label className={labelClass} htmlFor="vehicle-range">{copy.labelRange}</label>
                  <input
                    id="vehicle-range"
                    name="evRangeKm"
                    type="number"
                    min={0}
                    max={2000}
                    placeholder={activeTemplate ? String(activeTemplate.rangeKm) : "450"}
                    defaultValue={source?.evRangeKm ?? ""}
                    className={fieldClass}
                  />
                </div>
              </div>

              <label className="flex items-center gap-2 text-sm text-zinc-800">
                <input
                  type="checkbox"
                  name="canTowTrailer"
                  defaultChecked={source?.canTowTrailer !== false}
                  className="size-4 rounded border-zinc-300"
                />
                {copy.labelTowBar}
              </label>

              <div className="space-y-3 rounded-xl border border-zinc-200 bg-white p-3.5">
                <div>
                  <p className="m-0 text-xs font-semibold text-zinc-900">{copy.specSection}</p>
                  <p className="m-0 mt-1 text-xs text-neutral-500">{copy.specSectionHint}</p>
                </div>
                <div className="min-w-0">
                  <label className={labelClass} htmlFor="vehicle-electric-range">{copy.labelElectricRange}</label>
                  <input
                    id="vehicle-electric-range"
                    name="electricRange"
                    type="text"
                    maxLength={400}
                    placeholder={copy.electricRangePlaceholder}
                    defaultValue={source?.electricRange ?? ""}
                    className={fieldClass}
                  />
                </div>
                <div className="grid min-w-0 grid-cols-1 items-start gap-4 sm:grid-cols-2">
                  <div className="min-w-0">
                    <label className={labelClass} htmlFor="vehicle-min-hours">{copy.labelMinBooking}</label>
                    <input
                      id="vehicle-min-hours"
                      name="minBookingHours"
                      type="number"
                      min={1}
                      max={72}
                      placeholder="4"
                      defaultValue={source?.minBookingHours ?? ""}
                      className={fieldClass}
                    />
                  </div>
                  <div className="min-w-0">
                    <label className={labelClass} htmlFor="vehicle-max-hours">{copy.labelMaxBooking}</label>
                    <input
                      id="vehicle-max-hours"
                      name="maxBookingHours"
                      type="number"
                      min={1}
                      max={72}
                      placeholder="24"
                      defaultValue={source?.maxBookingHours ?? ""}
                      className={fieldClass}
                    />
                  </div>
                </div>
                <div className="min-w-0">
                  <label className={labelClass} htmlFor="vehicle-luxury">{copy.labelLuxuryFeatures}</label>
                  <textarea
                    id="vehicle-luxury"
                    name="luxuryFeatures"
                    rows={3}
                    maxLength={800}
                    placeholder={copy.luxuryFeaturesPlaceholder}
                    defaultValue={source ? (source.luxuryFeatures ?? (source.amenities.length ? source.amenities.join(", ") : "")) : copy.luxuryFeaturesPlaceholder}
                    className={`${fieldClass} min-h-20 resize-y`}
                  />
                </div>
                <div className="min-w-0">
                  <label className={labelClass} htmlFor="vehicle-luggage-details">{copy.labelLuggageDetails}</label>
                  <input
                    id="vehicle-luggage-details"
                    name="luggageDescription"
                    type="text"
                    maxLength={400}
                    placeholder={copy.luggageDetailsPlaceholder}
                    defaultValue={source?.luggageDescription ?? ""}
                    className={fieldClass}
                  />
                </div>
              </div>

              <div className="space-y-2 rounded-xl border border-zinc-200 bg-zinc-50/60 p-3.5">
                <p className="m-0 text-xs font-semibold text-zinc-900">Standard rates (€/hr)</p>
                <div className="grid min-w-0 grid-cols-1 items-start gap-4 sm:grid-cols-3">
                  <div className="min-w-0">
                    <label className={labelClass} htmlFor="vehicle-rate-weekday">{copy.labelRateWeekday}</label>
                    <input
                      id="vehicle-rate-weekday"
                      name="rateWeekday"
                      inputMode="decimal"
                      placeholder={pdfRates.public.weekday}
                      defaultValue={source?.rateWeekday != null ? (source.rateWeekday / 100).toFixed(2) : ""}
                      className={fieldClass}
                    />
                  </div>
                  <div className="min-w-0">
                    <label className={labelClass} htmlFor="vehicle-rate-saturday">{copy.labelRateSaturday}</label>
                    <input
                      id="vehicle-rate-saturday"
                      name="rateSaturday"
                      inputMode="decimal"
                      placeholder={pdfRates.public.saturday}
                      defaultValue={source?.rateSaturday != null ? (source.rateSaturday / 100).toFixed(2) : ""}
                      className={fieldClass}
                    />
                    <p className="m-0 mt-1.5 text-[12px] leading-4 text-zinc-600">{copy.rateHint}</p>
                  </div>
                  <div className="min-w-0">
                    <label className={labelClass} htmlFor="vehicle-rate-sunday">{copy.labelRateSunday}</label>
                    <input
                      id="vehicle-rate-sunday"
                      name="rateSunday"
                      inputMode="decimal"
                      placeholder={pdfRates.public.sunday}
                      defaultValue={source?.rateSunday != null ? (source.rateSunday / 100).toFixed(2) : ""}
                      className={fieldClass}
                    />
                    <p className="m-0 mt-1.5 text-[12px] leading-4 text-zinc-600">{copy.rateHint}</p>
                  </div>
                </div>
              </div>

              <div className="space-y-2 rounded-xl border border-zinc-200 bg-zinc-50/60 p-3.5">
                <p className="m-0 text-xs font-semibold text-zinc-900">Corporate rates (€/hr)</p>
                <div className="grid min-w-0 grid-cols-1 items-start gap-4 sm:grid-cols-3">
                  <div className="min-w-0">
                    <label className={labelClass} htmlFor="vehicle-corp-rate-weekday">{copy.labelRateWeekday}</label>
                    <input
                      id="vehicle-corp-rate-weekday"
                      name="corpRateWeekday"
                      inputMode="decimal"
                      placeholder={pdfRates.corporate.weekday}
                      defaultValue={source?.corpRateWeekday != null ? (source.corpRateWeekday / 100).toFixed(2) : ""}
                      className={fieldClass}
                    />
                  </div>
                  <div className="min-w-0">
                    <label className={labelClass} htmlFor="vehicle-corp-rate-saturday">{copy.labelRateSaturday}</label>
                    <input
                      id="vehicle-corp-rate-saturday"
                      name="corpRateSaturday"
                      inputMode="decimal"
                      placeholder={pdfRates.corporate.saturday}
                      defaultValue={source?.corpRateSaturday != null ? (source.corpRateSaturday / 100).toFixed(2) : ""}
                      className={fieldClass}
                    />
                  </div>
                  <div className="min-w-0">
                    <label className={labelClass} htmlFor="vehicle-corp-rate-sunday">{copy.labelRateSunday}</label>
                    <input
                      id="vehicle-corp-rate-sunday"
                      name="corpRateSunday"
                      inputMode="decimal"
                      placeholder={pdfRates.corporate.sunday}
                      defaultValue={source?.corpRateSunday != null ? (source.corpRateSunday / 100).toFixed(2) : ""}
                      className={fieldClass}
                    />
                  </div>
                </div>
              </div>

              <div className="space-y-2 rounded-xl border border-zinc-200 bg-zinc-50/60 p-3.5">
                <p className="m-0 text-xs font-semibold text-zinc-900">{copy.kmModalSection}</p>
                <div className="grid min-w-0 grid-cols-1 items-end gap-4 sm:grid-cols-3">
                  <div className="flex min-w-0 flex-col justify-end">
                    <label className={labelClass} htmlFor="vehicle-included-km">{copy.kmAllowanceLabel}</label>
                    {editor && isTrailerVehicle(editor) ? (
                      <input
                        id="vehicle-included-km"
                        name="includedKmPerHour"
                        type="text"
                        readOnly
                        value="—"
                        aria-label={copy.kmNotApplicable}
                        className={`${fieldClass} cursor-not-allowed bg-zinc-100 text-zinc-500`}
                      />
                    ) : (
                      <input
                        id="vehicle-included-km"
                        name="includedKmPerHour"
                        type="number"
                        min={0}
                        max={10000}
                        step={1}
                        inputMode="numeric"
                        placeholder={activeTemplate?.includedKmPerHour != null ? String(activeTemplate.includedKmPerHour) : ""}
                        defaultValue={source?.includedKmPerHour != null ? String(source.includedKmPerHour) : ""}
                        className={fieldClass}
                      />
                    )}
                  </div>
                  <div className="flex min-w-0 flex-col justify-end">
                    <label className={labelClass} htmlFor="vehicle-corp-rate-km">{copy.kmCorporateLabel}</label>
                    <input
                      id="vehicle-corp-rate-km"
                      name="corporateRatePerKm"
                      inputMode="decimal"
                      placeholder={
                        editor && isTrailerVehicle(editor)
                          ? "—"
                          : activeTemplate?.corporateRatePerKm != null
                            ? (activeTemplate.corporateRatePerKm / 100).toFixed(2)
                            : ""
                      }
                      defaultValue={source?.corporateRatePerKm != null ? (source.corporateRatePerKm / 100).toFixed(2) : ""}
                      className={fieldClass}
                    />
                  </div>
                  <div className="flex min-w-0 flex-col justify-end">
                    <label className={labelClass} htmlFor="vehicle-pub-rate-km">{copy.kmPublicLabel}</label>
                    <input
                      id="vehicle-pub-rate-km"
                      name="publicRatePerKm"
                      inputMode="decimal"
                      placeholder={
                        editor && isTrailerVehicle(editor)
                          ? "—"
                          : activeTemplate?.publicRatePerKm != null
                            ? (activeTemplate.publicRatePerKm / 100).toFixed(2)
                            : ""
                      }
                      defaultValue={source?.publicRatePerKm != null ? (source.publicRatePerKm / 100).toFixed(2) : ""}
                      className={fieldClass}
                    />
                  </div>
                </div>
                <p className="m-0 text-[12px] leading-4 text-zinc-600">{copy.kmAllowanceHint}</p>
              </div>

              <PhotographField
                label={copy.labelImages}
                hint={copy.imagesHint}
                spec={copy.imageSpec}
                choose={copy.photosChoose}
                drop={copy.photosDrop}
                existing={source?.images ?? EMPTY_IMAGES}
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
                      router.refresh();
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