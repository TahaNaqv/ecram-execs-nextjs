"use client";

import { useId } from "react";
import {
  CLOSE_PROTECTION_TIER_KEYS,
  CLOSE_PROTECTION_TIERS,
  closeProtectionRateCents,
  formatCloseProtectionBadgeEuro,
  normalizeCloseProtectionTier,
  priceCloseProtection,
  type CloseProtectionRateOverrides,
  type CloseProtectionTierKey,
} from "@/lib/pricing/close-protection";
import type { AddOnsCopy } from "./copy";

export function formatCloseProtectionOptionText(
  key: CloseProtectionTierKey,
  names: AddOnsCopy,
  closeProtectionRates?: CloseProtectionRateOverrides,
): string {
  const baseLabel = names[key];
  const def = CLOSE_PROTECTION_TIERS[key];
  if (def.onRequest) return `${baseLabel} — ${names.closeProtectionOnRequest}`;
  const cents = closeProtectionRateCents(key, closeProtectionRates) ?? 0;
  const priceLabel = formatCloseProtectionBadgeEuro(cents);
  return def.fromRate ? `${baseLabel} — ${names.closeProtectionFromPrefix} ${priceLabel}` : `${baseLabel} — ${priceLabel}`;
}

export function CloseProtectionPicker({
  value,
  names,
  manualNote,
  closeProtectionRates,
  onChange,
}: {
  value: CloseProtectionTierKey | null;
  names: AddOnsCopy;
  manualNote: string;
  closeProtectionRates?: CloseProtectionRateOverrides;
  onChange: (tier: CloseProtectionTierKey | null) => void;
}) {
  const selectId = `${useId()}-close-protection`;
  const selectedKey = normalizeCloseProtectionTier(value ?? "");
  const cpLine = priceCloseProtection(selectedKey, closeProtectionRates);
  const selectedLabel = selectedKey ? names[selectedKey] : null;
  const lineCents =
    cpLine && "amountCents" in cpLine && typeof cpLine.amountCents === "number"
      ? cpLine.amountCents
      : selectedKey
        ? (closeProtectionRateCents(selectedKey, closeProtectionRates) ?? 0)
        : 0;
  const selectedRateText = cpLine
    ? cpLine.onRequest
      ? names.closeProtectionOnRequest
      : cpLine.fromRate
        ? `${names.closeProtectionFromPrefix} ${formatCloseProtectionBadgeEuro(lineCents)} (+ 21% VAT)`
        : `${formatCloseProtectionBadgeEuro(lineCents)} (+ 21% VAT)`
    : null;

  const commitSelection = (rawValue: string) => {
    const next = normalizeCloseProtectionTier(rawValue);
    if (next !== selectedKey) {
      onChange(next);
    }
  };

  return (
    <div className="rounded-2xl border border-solid border-[#10224f] bg-[#081b62] p-5 text-[#ffffff] shadow-sm">
      <input type="hidden" name="closeProtection" value={selectedKey ? "1" : ""} />
      <input type="hidden" name="closeProtectionTier" value={selectedKey ?? ""} />

      <div>
        <h3 className="m-0 font-serif text-[19px] leading-[1.3] font-normal text-[#ffffff]">
          {names.closeProtectionTitle}
        </h3>
        <p className="m-0 mt-1 max-w-[60ch] text-[13px] text-zinc-200">{names.closeProtectionNote}</p>
      </div>

      <div className="mt-4 max-w-xl">
        <label
          htmlFor={selectId}
          className="block text-[11px] font-semibold tracking-[0.14em] text-zinc-300 uppercase"
        >
          {names.closeProtectionSelectLabel}
        </label>
        <select
          id={selectId}
          aria-label={names.closeProtectionSelectLabel}
          value={selectedKey ?? ""}
          onInput={(event) => commitSelection(event.currentTarget.value)}
          onChange={(event) => commitSelection(event.currentTarget.value)}
          className="mt-1.5 h-11 w-full cursor-pointer rounded-lg border border-solid border-white/25 bg-[#0a1942] px-3 text-[14px] font-medium text-[#ffffff] focus:border-white focus:outline-none"
        >
          <option value="" className="bg-[#0a1942] text-[#ffffff]">
            {names.closeProtectionNone}
          </option>
          {CLOSE_PROTECTION_TIER_KEYS.map((key) => (
            <option key={key} value={key} className="bg-[#0a1942] text-[#ffffff]">
              {formatCloseProtectionOptionText(key, names, closeProtectionRates)}
            </option>
          ))}
        </select>
      </div>

      {selectedLabel && selectedRateText ? (
        <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-white/15 bg-[#0a1942] px-3.5 py-2 text-[13px]">
          <span className="font-medium text-[#ffffff]">{selectedLabel}</span>
          <span className="font-semibold text-zinc-200 tabular-nums">{selectedRateText}</span>
        </div>
      ) : null}

      {cpLine?.onRequest ? (
        <p className="m-0 mt-3 rounded-lg border border-amber-300/60 bg-amber-50 px-3 py-2 text-[13px] font-medium text-amber-950">
          {manualNote}
        </p>
      ) : null}
    </div>
  );
}