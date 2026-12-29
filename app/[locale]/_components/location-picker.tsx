"use client";

import { useEffect, useId, useRef, useState } from "react";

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
};

const QUICK_LOCATIONS: LocationSuggestion[] = [
  {
    id: "ams",
    label: "Amsterdam Airport Schiphol",
    subtitle: "Airport · Schiphol",
    kind: "airport",
  },
  {
    id: "rtm",
    label: "Rotterdam The Hague Airport",
    subtitle: "Airport · Rotterdam",
    kind: "airport",
  },
  {
    id: "asd-cs",
    label: "Amsterdam Centraal",
    subtitle: "Station · Amsterdam",
    kind: "station",
  },
  {
    id: "ein",
    label: "Eindhoven Airport",
    subtitle: "Airport · Eindhoven",
    kind: "airport",
  },
  {
    id: "utr-cs",
    label: "Utrecht Centraal",
    subtitle: "Station · Utrecht",
    kind: "station",
  },
];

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
};

export function ConciergeLocationPicker({ picker, locale = "en", onSelect, onExpand }: Props) {
  const inputId = useId();
  const [value, setValue] = useState(picker.query ?? "");
  const [results, setResults] = useState<LocationSuggestion[]>([]);
  const [loading, setLoading] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const pickerKey = `${picker.field}\u0000${picker.query ?? ""}`;
  const [seenPicker, setSeenPicker] = useState(pickerKey);
  if (pickerKey !== seenPicker) {
    setSeenPicker(pickerKey);
    setValue(picker.query ?? "");
  }
  if (value.trim().length < 2 && (results.length > 0 || loading)) {
    setResults([]);
    setLoading(false);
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
        const res = await fetch(
          `/api/places?q=${encodeURIComponent(q)}&locale=${encodeURIComponent(locale)}`,
          { signal: controller.signal },
        );
        if (res.ok) {
          const data = await res.json();
          if (Array.isArray(data?.suggestions) && data.suggestions.length > 0) {
            setResults(data.suggestions.slice(0, 5));
            return;
          }
        }
      } catch {
        // Fallback to local filtering on error/abort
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

      setResults(
        filtered.length > 0
          ? filtered
          : [
              {
                id: `custom-${lower}`,
                label: q,
                subtitle: locale === "nl" ? "Adres of locatie" : "Address or location",
                kind: "address",
              },
            ],
      );
    }, 150);

    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [value, locale]);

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

  const submitCustom = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = value.trim();
    if (trimmed) onSelect(trimmed);
  };

  return (
    <div className="my-2 space-y-2">
      <form onSubmit={submitCustom} className="rounded-2xl border border-slate-700/80 bg-[#06122e] px-4 py-3">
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
            className="w-full border-0 bg-transparent text-base font-normal text-white placeholder:text-slate-400 focus:outline-none"
          />
          {value.trim() && (
            <button type="submit" className="rounded-lg border border-slate-600 bg-slate-800 px-3 py-1 text-xs text-white hover:bg-slate-700">
              {locale === "nl" ? "Gebruik" : "Use"}
            </button>
          )}
        </div>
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
              onClick={() => onSelect(item.label, item)}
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
      </div>
      )}
    </div>
  );
}