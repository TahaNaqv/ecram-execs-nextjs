"use client";

import { useEffect, useRef, useState } from "react";
import { XIcon } from "../../_components/icons";
import { galleryOrderValue } from "@/lib/fleet/gallery-order";
import { preloadMedia, stableMediaUrl } from "@/lib/fleet/preload-images";
import {
  MAX_VEHICLE_PHOTO_BYTES,
  MAX_VEHICLE_PHOTOS,
  VEHICLE_PHOTO_RULE,
  VEHICLE_PHOTO_TYPES,
  vehiclePhotoAspectOk,
} from "@/lib/fleet/photo-rules";

type ExistingPhoto = {
  id: string;
  kind: "existing";
  url: string;
  replacementFile?: File;
  replacementPreview?: string;
};

type NewPhoto = {
  id: string;
  kind: "new";
  file: File;
  previewUrl: string;
};

type PhotoItem = ExistingPhoto | NewPhoto;

const MAX_PHOTOS = MAX_VEHICLE_PHOTOS;
const MAX_PHOTO_BYTES = MAX_VEHICLE_PHOTO_BYTES;
const ALLOWED_PHOTO_TYPES = new Set<string>(VEHICLE_PHOTO_TYPES);
const DRAG_TYPE = "application/x-vehicle-photo";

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

function photosFromExisting(existing: string[]): PhotoItem[] {
  return existing.slice(0, MAX_PHOTOS).map((url) => ({ id: `existing:${url}`, kind: "existing" as const, url }));
}

function revokePhoto(item: PhotoItem) {
  if (item.kind === "new") URL.revokeObjectURL(item.previewUrl);
  else if (item.replacementPreview) URL.revokeObjectURL(item.replacementPreview);
}

function moveItem(items: PhotoItem[], from: number, to: number) {
  if (from === to || from < 0 || to < 0 || from >= items.length || to >= items.length) return items;
  const next = items.slice();
  const [picked] = next.splice(from, 1);
  next.splice(to, 0, picked);
  return next;
}

export function PhotographField({
  label,
  hint,
  spec,
  choose,
  drop,
  existing,
  error,
  onCountChange,
}: {
  label: string;
  hint: string;
  spec: string;
  choose: string;
  drop: string;
  existing: string[];
  error?: string | null;
  onCountChange?: (count: number) => void;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const replacementInputRef = useRef<HTMLInputElement>(null);
  const replaceInputRef = useRef<HTMLInputElement>(null);
  const [replacingId, setReplacingId] = useState<string | null>(null);
  const [photos, setPhotos] = useState<PhotoItem[]>(() => photosFromExisting(existing));
  const [brokenUrls, setBrokenUrls] = useState<Set<string>>(() => new Set());
  const [photoNotice, setPhotoNotice] = useState<string | null>(null);
  const [over, setOver] = useState(false);
  const [dragId, setDragId] = useState<string | null>(null);
  const existingKey = existing.join("\u0000");
  const savedKey = useRef<string | null>(null);
  const photosRef = useRef<PhotoItem[]>([]);

  useEffect(() => {
    const urls = existingKey === "" ? [] : existingKey.split("\u0000");
    const first = savedKey.current === null;
    if (savedKey.current === existingKey) return;
    savedKey.current = existingKey;
    setPhotos((prev) => {
      if (!first) prev.forEach(revokePhoto);
      return photosFromExisting(urls);
    });
    if (!first) {
      setBrokenUrls(new Set());
      setPhotoNotice(null);
    }
  }, [existingKey]);

  useEffect(() => {
    photosRef.current = photos;
    onCountChange?.(photos.length);
    preloadMedia(photos.map((item) => (item.kind === "existing" ? stableMediaUrl(item.replacementPreview ?? item.url) : item.previewUrl)));
  }, [photos, onCountChange]);

  useEffect(() => {
    return () => {
      photosRef.current.forEach(revokePhoto);
    };
  }, []);

  const ignoreInputChange = useRef(false);

  useEffect(() => {
    const input = inputRef.current;
    const replacements = replacementInputRef.current;
    if (!input || !replacements) return;
    const fresh = new DataTransfer();
    const replaced = new DataTransfer();
    let newIndex = 0;
    for (const item of photos) {
      if (item.kind === "new") {
        fresh.items.add(item.file);
        newIndex += 1;
      } else if (item.replacementFile) {
        replaced.items.add(item.replacementFile);
      }
    }
    void newIndex;
    ignoreInputChange.current = true;
    input.files = fresh.files;
    replacements.files = replaced.files;
    queueMicrotask(() => {
      ignoreInputChange.current = false;
    });
  }, [photos]);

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

  const addMultipleFiles = async (list: FileList | File[] | null) => {
    const slotsLeft = MAX_PHOTOS - photos.length;
    if (slotsLeft <= 0) {
      setPhotoNotice(`Maximum of ${MAX_PHOTOS} photographs allowed. Remove one first to add another.`);
      return;
    }
    const accepted = await validateAndFilterFiles(list, slotsLeft);
    if (accepted.length === 0) return;
    setPhotos((prev) => [
      ...prev,
      ...accepted.map((file, idx) => ({
        id: `new:${Date.now()}-${idx}-${file.name}`,
        kind: "new" as const,
        file,
        previewUrl: URL.createObjectURL(file),
      })),
    ]);
  };

  const handleReplaceFile = async (fileList: FileList | File[] | null) => {
    const id = replacingId;
    setReplacingId(null);
    if (!id) return;
    const [replacement] = await validateAndFilterFiles(fileList, 1);
    if (!replacement) return;
    setPhotos((prev) =>
      prev.map((item) => {
        if (item.id !== id || item.kind !== "existing") return item;
        if (item.replacementPreview) URL.revokeObjectURL(item.replacementPreview);
        return { ...item, replacementFile: replacement, replacementPreview: URL.createObjectURL(replacement) };
      }),
    );
  };

  const removeAt = (id: string) => {
    setPhotos((prev) => {
      const target = prev.find((item) => item.id === id);
      if (target) revokePhoto(target);
      return prev.filter((item) => item.id !== id);
    });
    setPhotoNotice(null);
  };

  const shift = (index: number, delta: number) => {
    setPhotos((prev) => moveItem(prev, index, index + delta));
  };

  let newIndex = 0;

  return (
    <div className="min-w-0">
      <div className="mb-1.5 flex items-center justify-between gap-2">
        <span className="text-[13px] font-medium leading-5 text-zinc-700">{label}</span>
        <span className="text-[11px] font-medium tabular-nums text-zinc-500">
          {photos.length}/{MAX_PHOTOS}
        </span>
      </div>

      {photos.map((item) => {
        if (item.kind === "existing" && !item.replacementFile) {
          return <input key={`keep-${item.id}`} type="hidden" name="existingImages" value={item.url} />;
        }
        if (item.kind === "existing" && item.replacementFile) {
          return (
            <span key={`replace-${item.id}`}>
              <input type="hidden" name="existingImages" value={item.url} />
              <input type="hidden" name="replacedImageUrls" value={item.url} />
            </span>
          );
        }
        return null;
      })}
      {photos.map((item) => {
        const token =
          item.kind === "new"
            ? galleryOrderValue({ kind: "new", index: newIndex++ })
            : galleryOrderValue({ kind: item.replacementFile ? "replace" : "keep", url: item.url });
        return <input key={`order-${item.id}`} type="hidden" name="galleryOrder" value={token} />;
      })}

      <div
        onDragOver={(event) => {
          event.preventDefault();
          setOver(true);
        }}
        onDragLeave={() => setOver(false)}
        onDrop={(event) => {
          event.preventDefault();
          setOver(false);
          const fromId = event.dataTransfer.getData(DRAG_TYPE);
          if (fromId) return;
          void addMultipleFiles(event.dataTransfer.files);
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
            const picked = Array.from(event.target.files ?? []);
            event.currentTarget.value = "";
            if (ignoreInputChange.current) return;
            void addMultipleFiles(picked);
          }}
        />
        <input ref={replacementInputRef} name="replacements" type="file" multiple className="sr-only" tabIndex={-1} aria-hidden="true" />
        <input
          ref={replaceInputRef}
          type="file"
          accept="image/jpeg,image/png,image/webp"
          className="sr-only"
          onChange={(event) => {
            const picked = Array.from(event.target.files ?? []);
            event.currentTarget.value = "";
            void handleReplaceFile(picked);
          }}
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
            <span className="mt-0.5 block truncate text-[12px] leading-5 text-zinc-500">
              {photos.some((item) => item.kind === "new")
                ? `${photos.filter((item) => item.kind === "new").length} new file${photos.filter((item) => item.kind === "new").length > 1 ? "s" : ""} ready`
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
      {error ? (
        <p role="alert" className="m-0 mt-1 text-[12px] font-medium text-rose-700">
          {error}
        </p>
      ) : null}

      {photos.length > 0 && (
        <div className="mt-3 flex gap-2.5 overflow-x-auto pb-1">
          {photos.map((item, index) => {
            const activeSrc = item.kind === "new" ? item.previewUrl : (item.replacementPreview ?? stableMediaUrl(item.url));
            const isBroken = item.kind === "existing" && !item.replacementPreview && brokenUrls.has(item.url);
            return (
              <div
                key={item.id}
                draggable
                onDragStart={(event) => {
                  event.dataTransfer.setData(DRAG_TYPE, item.id);
                  event.dataTransfer.effectAllowed = "move";
                  setDragId(item.id);
                }}
                onDragEnd={() => setDragId(null)}
                onDragOver={(event) => {
                  event.preventDefault();
                  event.dataTransfer.dropEffect = "move";
                }}
                onDrop={(event) => {
                  event.preventDefault();
                  event.stopPropagation();
                  const fromId = event.dataTransfer.getData(DRAG_TYPE) || dragId;
                  if (!fromId || fromId === item.id) return;
                  setPhotos((prev) => {
                    const from = prev.findIndex((photo) => photo.id === fromId);
                    return moveItem(prev, from, index);
                  });
                  setDragId(null);
                }}
                className={`group relative h-20 w-28 shrink-0 overflow-hidden rounded-xl border bg-zinc-100 ${
                  item.kind === "new" ? "border-emerald-300" : "border-zinc-200"
                }`}
              >
                {isBroken ? (
                  <div className="flex h-full w-full flex-col items-center justify-center gap-1 px-1.5 text-center text-[10px] font-medium text-zinc-500">
                    <span>Missing photo</span>
                    <button
                      type="button"
                      onClick={() => {
                        setReplacingId(item.id);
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
                    loading="eager"
                    decoding="async"
                    className="h-full w-full object-cover"
                    onError={() => {
                      if (item.kind === "existing") setBrokenUrls((prev) => new Set(prev).add(item.url));
                    }}
                  />
                )}

                {index === 0 ? (
                  <span className="absolute top-1 left-1 rounded bg-zinc-950/80 px-1.5 py-0.5 text-[9px] font-semibold text-white">Cover</span>
                ) : item.kind === "new" ? (
                  <span className="absolute top-1 left-1 rounded bg-emerald-700/90 px-1.5 py-0.5 text-[9px] font-semibold text-white">New</span>
                ) : null}

                <div className="absolute inset-x-1 top-6 flex items-center justify-between gap-1">
                  <button
                    type="button"
                    aria-label="Move photograph left"
                    disabled={index === 0}
                    onClick={() => shift(index, -1)}
                    className="grid size-5 cursor-pointer place-items-center rounded bg-zinc-950/80 text-[11px] font-semibold text-white disabled:cursor-default disabled:opacity-40"
                  >
                    ←
                  </button>
                  <button
                    type="button"
                    aria-label="Move photograph right"
                    disabled={index === photos.length - 1}
                    onClick={() => shift(index, 1)}
                    className="grid size-5 cursor-pointer place-items-center rounded bg-zinc-950/80 text-[11px] font-semibold text-white disabled:cursor-default disabled:opacity-40"
                  >
                    →
                  </button>
                </div>

                <div className="absolute inset-x-1 bottom-1 flex items-center justify-between gap-1">
                  {item.kind === "existing" ? (
                    <button
                      type="button"
                      onClick={() => {
                        setReplacingId(item.id);
                        replaceInputRef.current?.click();
                      }}
                      className="cursor-pointer rounded-md bg-zinc-950/80 px-1.5 py-0.5 text-[10px] font-semibold text-white backdrop-blur-2xs hover:bg-zinc-950"
                    >
                      Replace
                    </button>
                  ) : (
                    <span />
                  )}
                  <button
                    type="button"
                    aria-label="Remove photograph"
                    onClick={() => removeAt(item.id)}
                    className="grid size-5 cursor-pointer place-items-center rounded-full bg-rose-600 text-white shadow-xs hover:bg-rose-500"
                  >
                    <XIcon size={12} />
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
