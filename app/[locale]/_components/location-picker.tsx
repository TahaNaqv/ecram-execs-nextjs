"use client";

import { useEffect, useId, useRef, useState } from "react";
import type { PlaceHit } from "@/lib/places/types";

export type ConciergeLocationPickerState = {
  field: "from" | "to" | "stop";
  query?: string;
  kind?: string | null;
};

export type LocationSuggestion = {
  id: string;
  label: string;
  subtitle: string;
  kind: "airport" | "station" | "hotel" | "address";
  placeKind?: PlaceHit["kind"];
  source?: PlaceHit["source"];
  lat?: number;
  lng?: number;
};

const QUICK_LOCATIONS: LocationSuggestion[] = [
  {
    id: "curated-schiphol",
    label: "Amsterdam Airport Schiphol",
    subtitle: "Airport · Schiphol",
    kind: "airport",
    placeKind: "airport",
    source: "list",
  },
  {
    id: "curated-rotterdam",
    label: "Rotterdam The Hague Airport",
    subtitle: "Airport · Rotterdam",
    kind: "airport",
    placeKind: "airport",
    source: "list",
  },
  {
    id: "curated-amsterdam-centraal",
    label: "Amsterdam Centraal",
    subtitle: "Station · Amsterdam",
    kind: "station",
    placeKind: "station",
    source: "list",
  },
  {
    id: "curated-eindhoven",
    label: "Eindhoven Airport",
    subtitle: "Airport · Eindhoven",
    kind: "airport",
    placeKind: "airport",
    source: "list",
  },
  {
    id: "curated-utrecht-centraal",
    label: "Utrecht Centraal",
    subtitle: "Station · Utrecht",
    kind: "station",
    placeKind: "station",
    source: "list",
  },
];

function suggestionOf(hit: PlaceHit): LocationSuggestion | null {
  const id = hit.id?.trim();
  const label = hit.source === "google" && hit.detail ? `${hit.name}, ${hit.detail}` : hit.name;
  if (!id || !label.trim()) return null;
  const kind =
    hit.kind === "airport" || hit.kind === "aviation"
      ? "airport"
      : hit.kind === "station"
        ? "station"
        : hit.kind === "hotel"
          ? "hotel"
          : "address";
  return {
    id,
    label,
    subtitle: hit.detail || hit.kind,
    kind,
    placeKind: hit.kind,
    source: hit.source,
  };
}

function KindIcon({ kind }: { kind: LocationSuggestion["kind"] }) {
  if (kind === "airport") {
    return (
      <svg className="h-4 w-4 shrink-0 text-slate-200" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" aria-hidden="true">
        <path d="M17.8 19.2 16 11l3.5-3.5C21 6 21.5 4 21 3c-1-.5-3 0-4.5 1.5L13 8 4.8 6.2c-.5-.1-.9.1-1.1.5l-.3.5c-.2.5-.1 1 .3 1.3L9 12l-2 3H4l-1 1 3 2 2 3 1-1v-3l3-2 3.5 5.3c.3.4.8.5 1.3.3l.5-.2c.4-.3.6-.7.5-1.2Z" />
      </svg>
    );
  }
  if (kind === "station") {
    return (
      <svg className="h-4 w-4 shrink-0 text-slate-200" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" aria-hidden="true">
        <rect x="4" y="3" width="16" height="14" rx="3" />
        <path d="M4 11h16M8 17l-2 4M16 17l2 4M8.5 14h.01M15.5 14h.01" />
      </svg>
    );
  }
  return (
    <svg className="h-4 w-4 shrink-0 text-slate-200" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" aria-hidden="true">
      <path d="M12 21s7-6.2 7-11.5a7 7 0 1 0-14 0C5 14.8 12 21 12 21Z" />
      <circle cx="12" cy="9.5" r="2.2" />
    </svg>
  );
}

type Props = {
  picker: ConciergeLocationPickerState;
  locale?: string;
  onSelect: (value: string, suggestion?: LocationSuggestion) => void;
  /** Called when the suggestion list appears or grows, so the chat can scroll it into view. */
  onExpand?: () => void;
  /** Shown when the last choice was rejected, so the visitor picks again from the list. */
  error?: string;
  chooseFromList?: string;
  poweredByGoogle?: string;
};

export function ConciergeLocationPicker({
  picker,
  locale = "en",
  onSelect,
  onExpand,
  error,
  chooseFromList,
  poweredByGoogle,
}: Props) {
  const inputId = useId();
  const [value, setValue] = useState(picker.query ?? "");
  const [results, setResults] = useState<LocationSuggestion[]>([]);
  const [loading, setLoading] = useState(false);
  const [google, setGoogle] = useState(false);
  const [hint, setHint] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);
  const session = useRef<string | null>(null);
  const pickerKey = `${picker.field}\u0000${picker.query ?? ""}`;
  const [seenPicker, setSeenPicker] = useState(pickerKey);
  if (pickerKey !== seenPicker) {
    setSeenPicker(pickerKey);
    setValue(picker.query ?? "");
    setHint("");
  }
  if (value.trim().length < 2 && (results.length > 0 || loading)) {
    setResults([]);
    setLoading(false);
    setGoogle(false);
  }

  useEffect(() => {
    inputRef.current?.focus();
  }, [picker.field, picker.query]);

  useEffect(() => {
    const q = value.trim();
    if (q.length < 2) return;

    const controller = new AbortController();
    const timer = setTimeout(async () => {
      setLoading(true);
      try {
        session.current ??= crypto.randomUUID();
        const qs = new URLSearchParams({ q, session: session.current, lang: locale });
        const res = await fetch(`/api/places?${qs}`, { signal: controller.signal });
        if (res.ok) {
          const data = (await res.json()) as { items?: PlaceHit[]; google?: boolean };
          const items = (data.items ?? []).flatMap((hit) => {
            const suggestion = suggestionOf(hit);
            return suggestion ? [suggestion] : [];
          });
          if (items.length > 0) {
            setResults(items.slice(0, 6));
            setGoogle(Boolean(data.google));
            setHint("");
            return;
          }
        }
      } catch {
        // Stay on our own list when the search is cancelled or the service is down.
      } finally {
        setLoading(false);
      }

      const lower = q.toLowerCase();
      const filtered = QUICK_LOCATIONS.filter(
        (item) =>
          item.label.toLowerCase().includes(lower) ||
          item.subtitle.toLowerCase().includes(lower) ||
          item.kind.toLowerCase().includes(lower),
      );
      setResults(filtered);
      setGoogle(false);
      setHint(filtered.length === 0 ? (chooseFromList ?? (locale === "nl" ? "Kies een locatie uit de lijst." : "Please choose a location from the list.")) : "");
    }, 150);

    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [value, locale, chooseFromList]);

  useEffect(() => {
    if (loading || results.length > 0) onExpand?.();
  }, [loading, results, onExpand]);

  const fieldLabel =
    locale === "nl"
      ? picker.field === "to"
        ? "NAAR"
        : picker.field === "stop"
          ? "TUSSENSTOP"
          : "VAN"
      : picker.field === "to"
        ? "TO"
        : picker.field === "stop"
          ? "STOP"
          : "FROM";

  const choose = (item: LocationSuggestion) => {
    if (item.source === "google" && item.id && session.current) {
      void fetch("/api/places/details", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: item.id, session: session.current }),
      }).catch(() => {});
    }
    session.current = null;
    onSelect(item.label, item);
  };

  const submitListed = (e: React.FormEvent) => {
    e.preventDefault();
    const typed = value.trim().toLowerCase();
    const exact = results.find((item) => item.label.toLowerCase() === typed);
    if (exact) {
      choose(exact);
      return;
    }
    setHint(chooseFromList ?? (locale === "nl" ? "Kies een locatie uit de lijst." : "Please choose a location from the list."));
  };

  return (
    <div className="my-2 space-y-2">
      <form onSubmit={submitListed} className="rounded-2xl border border-slate-700/80 bg-[#06122e] px-4 py-3">
        <label htmlFor={inputId} className="block text-[11px] font-semibold tracking-wider text-slate-300 uppercase">
          {fieldLabel}
        </label>
        <div className="mt-1 flex items-center gap-2">
          <input
            ref={inputRef}
            id={inputId}
            type="text"
            value={value}
            onChange={(e) => setValue(e.target.value)}
            placeholder="Address, airport, hotel"
            autoComplete="off"
            className="w-full border-0 bg-transparent text-base font-normal text-white placeholder:text-slate-400 focus:outline-none"
          />
        </div>
        {(error || hint) && (
          <p className="mt-2 mb-0 text-xs text-amber-200" role="alert">
            {error || hint}
          </p>
        )}
      </form>

      {(loading || results.length > 0) && (
      <div className="divide-y divide-slate-800/80 overflow-hidden rounded-2xl border border-slate-700/80 bg-[#051029] p-1.5 shadow-2xl">
        {loading ? (
          <div className="px-4 py-3 text-xs text-slate-400">
            {locale === "nl" ? "Locaties zoeken..." : "Searching locations..."}
          </div>
        ) : (
          results.map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => choose(item)}
              className="flex w-full items-center gap-3.5 rounded-xl border-0 bg-transparent px-3.5 py-3 text-left transition hover:bg-[#0f1e42] focus:bg-[#0f1e42] focus:outline-none"
            >
              <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-slate-700/60 bg-[#101e3d] text-slate-200">
                <KindIcon kind={item.kind} />
              </span>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm font-semibold text-white">{item.label}</span>
                <span className="block truncate text-xs text-slate-300">{item.subtitle}</span>
              </span>
            </button>
          ))
        )}
        {google && poweredByGoogle ? (
          <div className="px-3.5 py-2 text-[11px] text-slate-400">{poweredByGoogle}</div>
        ) : null}
      </div>
      )}
    </div>
  );
}
