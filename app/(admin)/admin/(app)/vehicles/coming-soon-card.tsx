"use client";

import { useState } from "react";
import type { Dictionary } from "@/lib/i18n/get-dictionary";
import { ActionForm } from "../../_components/action-feedback";
import { btn, field } from "../../_components/ui";
import { saveComingSoon } from "./coming-soon-actions";

type Copy = Dictionary["admin"]["vehicles"];
export type ComingSoonModel = { key: string; name: string; expected: string | null; bookable?: boolean };

const soonBadge =
  "inline-flex cursor-pointer items-center rounded-full border border-amber-300 bg-amber-100 px-2.5 py-0.5 text-[11px] font-semibold text-amber-800 transition-colors hover:bg-amber-200/80 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-amber-500";
const bookableBadge =
  "inline-flex cursor-pointer items-center rounded-full border border-emerald-300 bg-emerald-100 px-2.5 py-0.5 text-[11px] font-semibold text-emerald-800 transition-colors hover:bg-emerald-200/80 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-500";

function soonMapFromModels(models: ComingSoonModel[]) {
  return Object.fromEntries(models.map((model) => [model.key, model.bookable === false || model.expected != null]));
}

function expectedMapFromModels(models: ComingSoonModel[]) {
  return Object.fromEntries(models.map((model) => [model.key, model.expected ?? ""]));
}

/**
 * The booking form's models, each bookable or "coming soon" with when it is expected (the client, 27 Nov 2026). A model
 * coming soon is shown greyed out on the booking form and the fleet page, and cannot be booked there or in the chat.
 * Every card uses the same interactive status badge and expected-date field.
 */
export function ComingSoonCard({
  models,
  max,
  copy,
  onSaved,
}: {
  models: ComingSoonModel[];
  max: number;
  copy: Copy;
  onSaved?: (next: Record<string, string>) => void;
}) {
  const modelsKey = JSON.stringify(models.map((m) => [m.key, m.name, m.bookable !== false, m.expected]));
  const [syncedKey, setSyncedKey] = useState(modelsKey);
  const [soon, setSoon] = useState<Record<string, boolean>>(() => soonMapFromModels(models));
  const [expected, setExpected] = useState<Record<string, string>>(() => expectedMapFromModels(models));

  if (syncedKey !== modelsKey) {
    setSyncedKey(modelsKey);
    setSoon(soonMapFromModels(models));
    setExpected(expectedMapFromModels(models));
  }

  return (
    <section className="rounded-2xl border border-zinc-200 bg-white p-5 shadow-sm">
      <h2 className="m-0 text-sm font-semibold text-zinc-950">{copy.soonTitle}</h2>
      <p className="m-0 mt-1 text-xs text-zinc-500">{copy.soonDescription}</p>
      <ActionForm
        action={async (formData) => {
          const result = await saveComingSoon(formData);
          if ("ok" in result && result.ok) {
            const nextSoon = Object.fromEntries(models.map((model) => [model.key, model.key in result.soon]));
            const nextExpected = Object.fromEntries(
              models.map((model) => [model.key, result.soon[model.key] ?? expected[model.key] ?? ""]),
            );
            setSoon(nextSoon);
            setExpected(nextExpected);
            onSaved?.(result.soon);
          }
          return result;
        }}
        success={copy.soonSaved}
        className="mt-4 flex flex-col gap-3"
      >
        <ul className="m-0 grid list-none gap-2 p-0 md:grid-cols-2">
          {models.map((model) => {
            const on = soon[model.key] ?? false;
            return (
              <li key={model.key} className="flex flex-col gap-2 rounded-xl border border-zinc-200 px-3.5 py-2.5">
                <div className="flex min-h-7 items-center gap-x-3">
                  <span className="min-w-0 flex-1 text-sm font-medium text-zinc-950">{model.name}</span>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={on}
                    aria-label={`${model.name}: ${on ? copy.soonToggle : copy.soonBookable}`}
                    className={on ? soonBadge : bookableBadge}
                    onClick={() => setSoon({ ...soon, [model.key]: !on })}
                  >
                    {on ? copy.soonToggle : copy.soonBookable}
                  </button>
                  {on ? <input type="hidden" name={`soon:${model.key}`} value="on" /> : null}
                </div>
                {on ? (
                  <input
                    name={`expected:${model.key}`}
                    value={expected[model.key] ?? ""}
                    onChange={(event) => setExpected({ ...expected, [model.key]: event.target.value })}
                    maxLength={max}
                    placeholder={copy.soonPlaceholder}
                    aria-label={`${copy.soonExpected}: ${model.name}`}
                    className={`${field} h-9 w-full max-w-40`}
                  />
                ) : null}
              </li>
            );
          })}
        </ul>
        <button className={`${btn.base} ${btn.primary} ${btn.md} w-fit`}>{copy.soonSave}</button>
      </ActionForm>
    </section>
  );
}
