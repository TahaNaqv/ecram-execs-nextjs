"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import type { KmRateCardRow } from "@/lib/admin/live-queries";
import type { Dictionary } from "@/lib/i18n/get-dictionary";
import { pushToast } from "../../_components/action-feedback";
import { btn, field } from "../../_components/ui";

type Copy = Dictionary["admin"]["vehicles"];

function initialAllowance(row: KmRateCardRow): string {
  if (row.isTrailer) return "";
  const val = row.includedKmPerHour ?? row.defaultIncludedKmPerHour;
  return val != null ? String(val) : "";
}

function initialRate(cents: number | null, fallbackCents: number | null): string {
  const val = cents ?? fallbackCents;
  return val != null ? (val / 100).toFixed(2) : "";
}

function parsePositiveCents(raw: string): { ok: true; cents: number | null } | { ok: false } {
  const cleaned = raw.trim().replace(",", ".");
  if (!cleaned || cleaned === "—") return { ok: true, cents: null };
  const euros = Number(cleaned);
  if (!Number.isFinite(euros) || euros <= 0 || euros > 10000) return { ok: false };
  const cents = Math.round(euros * 100);
  if (cents <= 0) return { ok: false };
  return { ok: true, cents };
}

function parseAllowance(raw: string): { ok: true; km: number | null } | { ok: false } {
  const cleaned = raw.trim();
  if (!cleaned || cleaned === "—") return { ok: true, km: null };
  const km = Number(cleaned);
  if (!Number.isInteger(km) || km < 0 || km > 10000) return { ok: false };
  return { ok: true, km };
}

export function KmRateCard({ rows, copy }: { rows: KmRateCardRow[]; copy: Copy }) {
  const router = useRouter();
  const [allowance, setAllowance] = useState<Record<string, string>>(() =>
    Object.fromEntries(rows.map((row) => [row.key, initialAllowance(row)])),
  );
  const [corpRate, setCorpRate] = useState<Record<string, string>>(() =>
    Object.fromEntries(rows.map((row) => [row.key, initialRate(row.corporateRatePerKm, row.defaultCorporateRatePerKm)])),
  );
  const [pubRate, setPubRate] = useState<Record<string, string>>(() =>
    Object.fromEntries(rows.map((row) => [row.key, initialRate(row.publicRatePerKm, row.defaultPublicRatePerKm)])),
  );
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  const inputClass = `${field} w-28 tabular-nums text-zinc-950 bg-white border-zinc-300`;

  function handleSubmit(event: React.FormEvent) {
    event.preventDefault();
    setError(null);

    const items: Array<{
      key: string;
      includedKmPerHour: number | null;
      corporateRatePerKm: number | null;
      publicRatePerKm: number | null;
    }> = [];

    for (const row of rows) {
      let includedKmPerHour: number | null = null;
      if (!row.isTrailer) {
        const parsedKm = parseAllowance(allowance[row.key] ?? "");
        if (!parsedKm.ok) {
          setError(copy.kmAllowanceInvalid);
          pushToast(copy.kmAllowanceInvalid, false);
          return;
        }
        includedKmPerHour = parsedKm.km;
      }

      const parsedCorp = parsePositiveCents(corpRate[row.key] ?? "");
      if (!parsedCorp.ok) {
        setError("KM rates must be greater than €0.00 (negative or zero rates are not allowed).");
        pushToast("KM rates must be greater than €0.00.", false);
        return;
      }

      const parsedPub = parsePositiveCents(pubRate[row.key] ?? "");
      if (!parsedPub.ok) {
        setError("KM rates must be greater than €0.00 (negative or zero rates are not allowed).");
        pushToast("KM rates must be greater than €0.00.", false);
        return;
      }

      items.push({
        key: row.key,
        includedKmPerHour,
        corporateRatePerKm: parsedCorp.cents,
        publicRatePerKm: parsedPub.cents,
      });
    }

    startTransition(async () => {
      try {
        const res = await fetch("/api/admin/vehicles", {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ items }),
        });
        const data = (await res.json().catch(() => ({}))) as {
          ok?: boolean;
          error?: string;
          rateCard?: KmRateCardRow[];
        };
        if (!res.ok || !data.ok) {
          const msg = data.error || copy.formError;
          setError(msg);
          pushToast(msg, false);
          return;
        }
        if (Array.isArray(data.rateCard)) {
          setAllowance(Object.fromEntries(data.rateCard.map((row) => [row.key, initialAllowance(row)])));
          setCorpRate(
            Object.fromEntries(
              data.rateCard.map((row) => [row.key, initialRate(row.corporateRatePerKm, row.defaultCorporateRatePerKm)]),
            ),
          );
          setPubRate(
            Object.fromEntries(
              data.rateCard.map((row) => [row.key, initialRate(row.publicRatePerKm, row.defaultPublicRatePerKm)]),
            ),
          );
        }
        pushToast(copy.kmSaved);
        router.refresh();
      } catch {
        setError(copy.formError);
        pushToast(copy.formError, false);
      }
    });
  }

  return (
    <section className="rounded-2xl border border-zinc-200 bg-white p-5 shadow-sm">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h2 className="m-0 text-sm font-semibold text-zinc-950">{copy.kmCardTitle}</h2>
          <p className="m-0 mt-1 text-xs text-zinc-600">{copy.kmCardDescription}</p>
        </div>
      </div>

      <form onSubmit={handleSubmit} className="mt-4 space-y-4">
        <div className="overflow-x-auto rounded-xl border border-zinc-200">
          <table className="w-full min-w-[38rem] text-left text-xs">
            <thead className="border-b border-zinc-200 bg-zinc-50 text-[11px] font-semibold uppercase tracking-wider text-zinc-600">
              <tr>
                <th className="px-4 py-2.5">{copy.kmColVehicle}</th>
                <th className="px-3 py-2.5">{copy.kmColAllowance}</th>
                <th className="px-3 py-2.5">{copy.kmColCorporate}</th>
                <th className="px-3 py-2.5">{copy.kmColPublic}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-zinc-100 bg-white">
              {rows.map((row) => (
                <tr key={row.key} className="hover:bg-zinc-50/70">
                  <td className="px-4 py-2.5 align-middle font-medium text-zinc-950">
                    <input type="hidden" name="key" value={row.key} />
                    <span>{row.name}</span>
                  </td>
                  <td className="px-3 py-2 align-middle">
                    {row.isTrailer ? (
                      <span
                        aria-label={`${row.name}: ${copy.kmNotApplicable}`}
                        className="inline-flex h-10 w-28 items-center rounded-lg border border-zinc-200 bg-zinc-100 px-3 text-sm font-medium text-zinc-500"
                      >
                        —
                      </span>
                    ) : (
                      <div className="flex items-center gap-1.5">
                        <input
                          name={`includedKmPerHour:${row.key}`}
                          type="number"
                          min={0}
                          max={10000}
                          step={1}
                          inputMode="numeric"
                          aria-label={`${copy.kmAllowanceLabel}: ${row.name}`}
                          placeholder={row.defaultIncludedKmPerHour != null ? String(row.defaultIncludedKmPerHour) : "40"}
                          value={allowance[row.key] ?? ""}
                          onChange={(event) => setAllowance((prev) => ({ ...prev, [row.key]: event.target.value }))}
                          className={inputClass}
                        />
                        <span className="text-[11px] font-medium text-zinc-500">km</span>
                      </div>
                    )}
                  </td>
                  <td className="px-3 py-2 align-middle">
                    <div className="flex items-center gap-1.5">
                      <span className="text-xs font-medium text-zinc-500">€</span>
                      <input
                        name={`corporateRatePerKm:${row.key}`}
                        inputMode="decimal"
                        aria-label={`${copy.kmCorporateLabel}: ${row.name}`}
                        placeholder={row.defaultCorporateRatePerKm != null ? (row.defaultCorporateRatePerKm / 100).toFixed(2) : "—"}
                        value={corpRate[row.key] ?? ""}
                        onChange={(event) => setCorpRate((prev) => ({ ...prev, [row.key]: event.target.value }))}
                        className={inputClass}
                      />
                      <span className="text-[11px] font-medium text-zinc-500">/km</span>
                    </div>
                  </td>
                  <td className="px-3 py-2 align-middle">
                    <div className="flex items-center gap-1.5">
                      <span className="text-xs font-medium text-zinc-500">€</span>
                      <input
                        name={`publicRatePerKm:${row.key}`}
                        inputMode="decimal"
                        aria-label={`${copy.kmPublicLabel}: ${row.name}`}
                        placeholder={row.defaultPublicRatePerKm != null ? (row.defaultPublicRatePerKm / 100).toFixed(2) : "—"}
                        value={pubRate[row.key] ?? ""}
                        onChange={(event) => setPubRate((prev) => ({ ...prev, [row.key]: event.target.value }))}
                        className={inputClass}
                      />
                      <span className="text-[11px] font-medium text-zinc-500">/km</span>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        {error ? (
          <p role="alert" className="m-0 text-xs font-medium text-rose-700">
            {error}
          </p>
        ) : null}

        <div className="flex flex-wrap items-center gap-3">
          <button type="submit" disabled={pending} className={`${btn.base} ${btn.primary} ${btn.md}`}>
            {pending ? copy.saving : copy.kmSave}
          </button>
        </div>
      </form>
    </section>
  );
}
