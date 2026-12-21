"use client";

import Image from "next/image";
import { useEffect, useMemo, useRef, useState, useSyncExternalStore, type KeyboardEvent } from "react";
import { createPortal } from "react-dom";
import { galleryImages } from "@/lib/fleet/gallery-images";
import { preloadMedia, stableMediaUrl } from "@/lib/fleet/preload-images";
import { interpolate } from "@/lib/i18n/interpolate";

export type GalleryCopy = {
  label: string;
  prev: string;
  next: string;
  enlarge: string;
  close: string;
  /** "Photo {current} of {total}" */
  counter: string;
  lightbox: string;
};

const arrowButton =
  "absolute top-1/2 z-10 flex h-10 w-10 -translate-y-1/2 cursor-pointer items-center justify-center rounded-full border-0 bg-black/55 text-[#fff] shadow-md backdrop-blur-sm transition-transform duration-300 hover:scale-110 hover:bg-black/70 focus:outline-none focus-visible:ring-2 focus-visible:ring-white";

const Chevron = ({ direction }: { direction: "left" | "right" }) => (
  <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
    <path d={direction === "left" ? "M15 5l-7 7 7 7" : "M9 5l7 7-7 7"} />
  </svg>
);

export function VehicleGallery({ name, images, alt, copy, fit = "cover", sizes = "(max-width: 640px) 100vw, (max-width: 1024px) 50vw, 33vw", showIndex = false }: { name: string; images: string[]; alt: string; copy: GalleryCopy; fit?: "cover" | "contain"; /** How wide the photo shows, for the image optimiser. */ sizes?: string; /** Keep the "1 / N" pill visible even when there is only one photo. */ showIndex?: boolean }) {
  const photos = useMemo(() => galleryImages(images).map(stableMediaUrl), [images]);
  const photoKey = photos.join("|");
  const [index, setIndex] = useState(0);
  const [failed, setFailed] = useState<string[]>([]);
  const track = useRef<HTMLDivElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const faqHold = useRef(0);
  const [open, setOpen] = useState(false);
  const mounted = useSyncExternalStore(
    () => () => {},
    () => true,
    () => false,
  );
  const [seenPhotos, setSeenPhotos] = useState(photoKey);
  const shown = photos.filter((src) => !failed.includes(src));
  const many = shown.length > 1;
  const safeIndex = shown.length === 0 ? 0 : Math.min(index, shown.length - 1);

  if (photoKey !== seenPhotos) {
    setSeenPhotos(photoKey);
    setFailed([]);
    setIndex(0);
  }

  const drop = (src: string) => setFailed((prev) => (prev.includes(src) ? prev : [...prev, src]));

  // Which photo the strip is actually showing, worked out from how far it has scrolled
  const syncFromScroll = () => {
    const el = track.current;
    if (el && el.clientWidth) setIndex(Math.round(el.scrollLeft / el.clientWidth));
  };

  const gliding = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(gliding.current), []);
  useEffect(() => {
    preloadMedia(photoKey ? photoKey.split("|") : []);
  }, [photoKey]);

  const go = (to: number, event?: { preventDefault(): void; stopPropagation(): void }) => {
    event?.preventDefault();
    event?.stopPropagation();
    if (shown.length === 0) return;
    const next = (to + shown.length) % shown.length;
    setIndex(next);
    const el = track.current;
    const slide = el?.children.item(next) as HTMLElement | null;
    if (!el || !slide) return;
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    window.clearTimeout(gliding.current);
    gliding.current = window.setTimeout(() => {
      gliding.current = undefined;
      syncFromScroll();
    }, reduce ? 50 : 700);
    el.scrollTo({ left: slide.offsetLeft, behavior: reduce ? "auto" : "smooth" });
  };

  const onScroll = () => {
    if (gliding.current === undefined) syncFromScroll();
  };

  const onViewerKey = (e: KeyboardEvent<HTMLDialogElement>) => {
    // Let Escape close this photo viewer. Stopping it here would keep the key from reaching the dialog.
    if (e.key === "Escape") return;
    e.stopPropagation();
    if (!many) return;
    if (e.key === "ArrowLeft") go(safeIndex - 1);
    if (e.key === "ArrowRight") go(safeIndex + 1);
  };

  // The flag stays up briefly after the photo closes so the same tap cannot land on the FAQ close button.
  const holdFaq = () => {
    const token = ++faqHold.current;
    document.body.setAttribute("data-photo-viewer", "");
    window.setTimeout(() => {
      if (token !== faqHold.current || dialog.current?.open) return;
      document.body.removeAttribute("data-photo-viewer");
    }, 500);
  };

  // Closing this photo must not dismiss the FAQ underneath.
  const closeViewer = (e?: { preventDefault(): void; stopPropagation(): void }) => {
    e?.preventDefault();
    e?.stopPropagation();
    holdFaq();
    const block = (event: Event) => {
      event.preventDefault();
      event.stopPropagation();
    };
    for (const type of ["click", "pointerup", "pointerdown"] as const) {
      document.addEventListener(type, block, true);
    }
    dialog.current?.close();
    setOpen(false);
    window.setTimeout(() => {
      for (const type of ["click", "pointerup", "pointerdown"] as const) {
        document.removeEventListener(type, block, true);
      }
    }, 500);
  };

  useEffect(() => {
    const el = dialog.current;
    if (!el || !open || el.open) return;
    document.body.setAttribute("data-photo-viewer", "");
    el.showModal();
  }, [open, mounted]);

  const status = interpolate(copy.counter, { current: safeIndex + 1, total: shown.length });

  if (shown.length === 0) {
    return <div className="relative isolate h-full w-full rounded-[inherit] bg-ink-900" role="img" aria-label={interpolate(copy.label, { name })} />;
  }

  return (
    // Takes its corners from the box it sits in, and is its own stacking layer: the photos scroll sideways inside it, and without
    // that the browser can paint them over the rounded corners of the frame (QA round 3, bug 5)
    <div className="relative isolate overflow-hidden bg-ink-900 w-full h-full rounded-[inherit] shadow-sm" role="group" aria-roledescription="carousel" aria-label={interpolate(copy.label, { name })}>
      <div
        ref={track}
        onScroll={onScroll}
        className="flex h-full w-full min-w-0 snap-x snap-mandatory overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
      >
        {shown.map((src, i) => (
          <div key={src} className="relative h-full min-w-0 shrink-0 grow-0 basis-full snap-center" aria-hidden={i !== safeIndex}>
            <Image
              className={`block h-full w-full ${fit === "contain" ? "object-contain object-center" : "object-cover object-center"}`}
              src={src}
              alt={many ? `${alt} (${i + 1}/${shown.length})` : alt}
              fill
              sizes={sizes}
              loading="eager"
              fetchPriority={i === 0 ? "high" : "low"}
              unoptimized={src.startsWith("/api/fleet-images/")}
              onError={() => drop(src)}
            />
          </div>
        ))}
      </div>

      <button
        type="button"
        onClick={() => setOpen(true)}
        aria-label={copy.enlarge}
        title={copy.enlarge}
        className="absolute top-3 right-3 z-10 flex h-9 w-9 cursor-pointer items-center justify-center rounded-full border border-white/20 bg-black/55 text-[#fff] backdrop-blur-md transition-all duration-300 hover:bg-white hover:text-black hover:scale-105 shadow-md"
      >
        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
          <path d="M14 4h6v6M10 20H4v-6M20 4l-7 7M4 20l7-7" />
        </svg>
      </button>

      {many && (
        <>
          <button type="button" onClick={(event) => go(safeIndex - 1, event)} aria-label={copy.prev} className={`${arrowButton} left-3`}>
            <Chevron direction="left" />
          </button>
          <button type="button" onClick={(event) => go(safeIndex + 1, event)} aria-label={copy.next} className={`${arrowButton} right-3`}>
            <Chevron direction="right" />
          </button>
          <span className="absolute bottom-3 left-1/2 -translate-x-1/2 rounded-full bg-black/60 px-3 py-1 text-[10px] tracking-[0.2em] text-[#fff] backdrop-blur-md shadow-sm" aria-hidden="true">
            {safeIndex + 1} / {shown.length}
          </span>
        </>
      )}
      {showIndex && !many && (
        <span className="absolute bottom-3 left-1/2 -translate-x-1/2 rounded-full bg-black/60 px-3 py-1 text-[10px] tracking-[0.2em] text-[#fff] backdrop-blur-md shadow-sm" aria-hidden="true">
          1 / 1
        </span>
      )}
      <span className="sr-only" aria-live="polite">
        {status}
      </span>

      {mounted &&
        createPortal(
          <dialog
            ref={dialog}
            data-vehicle-lightbox=""
            onCancel={(e) => e.stopPropagation()}
            onClose={(e) => {
              e.stopPropagation();
              setOpen(false);
              holdFaq();
            }}
            onKeyDown={onViewerKey}
            onClick={(e) => {
              if (e.target === e.currentTarget) closeViewer(e);
            }}
            aria-label={interpolate(copy.lightbox, { name })}
            className="m-auto max-h-[92vh] w-[min(1400px,96vw)] border-none bg-transparent p-0 text-[#fff] backdrop:bg-black/85"
          >
            {open && (
              <div className="relative aspect-video w-full bg-black" onClick={(e) => e.stopPropagation()}>
                <Image
                  className="object-contain"
                  src={shown[safeIndex]}
                  alt={alt}
                  fill
                  sizes="96vw"
                  loading="eager"
                  unoptimized={shown[safeIndex].startsWith("/api/fleet-images/")}
                  onError={() => drop(shown[safeIndex])}
                />
                <button
                  type="button"
                  autoFocus
                  onClick={closeViewer}
                  aria-label={copy.close}
                  title={copy.close}
                  className="absolute top-4 right-4 z-10 flex h-11 w-11 cursor-pointer items-center justify-center rounded-full border border-white/20 bg-black/55 text-[#fff] backdrop-blur-md transition-all duration-300 hover:bg-white hover:text-black hover:scale-105 shadow-md"
                >
                  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
                    <path d="M6 6l12 12M18 6L6 18" />
                  </svg>
                </button>
                {many && (
                  <>
                    <button type="button" onClick={(event) => go(safeIndex - 1, event)} aria-label={copy.prev} className={`${arrowButton} left-4`}>
                      <Chevron direction="left" />
                    </button>
                    <button type="button" onClick={(event) => go(safeIndex + 1, event)} aria-label={copy.next} className={`${arrowButton} right-4`}>
                      <Chevron direction="right" />
                    </button>
                  </>
                )}
              </div>
            )}
          </dialog>,
          document.body,
        )}
    </div>
  );
}