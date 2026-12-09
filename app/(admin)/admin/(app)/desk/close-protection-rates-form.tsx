"use client";

import { useState } from "react";
import {
  closeProtectionPricedDefaults,
  type CloseProtectionPricedKey,
  type CloseProtectionRateOverrides,
} from "@/lib/pricing/close-protection";
import { ActionForm } from "../../_components/action-feedback";
import { btn, field, fieldLabel } from "../../_components/ui";
import type { SettingsResult } from "./actions";

const FIELDS: { key: CloseProtectionPricedKey; label: string; hint: string }[] = [
  {
    key: "cp_8h_1officer",
    label: "One Close Protection Officer (8 Hours) (€ excl. VAT)",
    hint: "Fixed rate package (8 hours, 1 officer). Default: €600.00.",
  },
  {
    key: "cp_12h_1officer",
    label: "One Close Protection Officer (12 Hours) (€ excl. VAT)",
    hint: "Starting base rate (“From”) for 12 hours, 1 officer. Default: €900.00.",
  },
  {
    key: "cp_advance_risk",
    label: "Two Close Protection Officers (8 Hours) (€ excl. VAT)",
    hint: "Two Close Protection officers for 8 hours. Default: €1,200.00.",
  },
  {
    key: "cp_risk_assessment_addon",
    label: "Security Advance Planning & Risk Assessment (€ excl. VAT)",
    hint: "Fixed planning and risk-assessment fee. Default: €360.00.",
  },
];

function initialEuroText(key: CloseProtectionPricedKey, overrides: CloseProtectionRateOverrides): string {
  const defaults = closeProtectionPricedDefaults();
  const cents = overrides[key] ?? defaults[key];
  return (cents / 100).toFixed(2);
}

export function CloseProtectionRatesForm({
  overrides,
  action,
}: {
  overrides: CloseProtectionRateOverrides;
  action: (formData: FormData) => Promise<SettingsResult>;
}) {
  const [values, setValues] = useState<Record<CloseProtectionPricedKey, string>>(() => ({
    cp_8h_1officer: initialEuroText("cp_8h_1officer", overrides),
    cp_12h_1officer: initialEuroText("cp_12h_1officer", overrides),
    cp_advance_risk: initialEuroText("cp_advance_risk", overrides),
    cp_risk_assessment_addon: initialEuroText("cp_risk_assessment_addon", overrides),
  }));

  return (
    <ActionForm action={action} success="Close Protection rates saved!" className="flex flex-col gap-4 px-5 py-4">
      {FIELDS.map((item) => (
        <label key={item.key} className="flex flex-col gap-1.5">
          <span className={fieldLabel}>{item.label}</span>
          <input
            name={item.key}
            type="number"
            inputMode="decimal"
            min={0.01}
            max={100000}
            step="0.01"
            required
            value={values[item.key]}
            onChange={(event) => setValues((prev) => ({ ...prev, [item.key]: event.target.value }))}
            className={`${field} h-10`}
          />
          <span className="text-xs text-zinc-500">{item.hint}</span>
        </label>
      ))}
      <div className="rounded-lg border border-zinc-200 bg-zinc-50 px-3.5 py-2.5 text-xs text-zinc-600">
        <span className="font-medium text-zinc-900">Close Protection Officer (24 Hour Coverage): </span>
        Always quoted <span className="font-medium text-zinc-800">On Request</span> (triggers manual quote & approval lockout until custom security fare is set).
      </div>
      <button className={`${btn.base} ${btn.primary} ${btn.md} self-start`}>Save security rates</button>
    </ActionForm>
  );
}
