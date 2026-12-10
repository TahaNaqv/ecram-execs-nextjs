"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { CLOSE_PROTECTION_VAT_BP, withVat } from "@/lib/payments/charges";
import { formatCurrencyEn } from "@/lib/pricing/rates";
import { pushToast } from "../../../_components/action-feedback";
import { refreshOnce } from "../../../_components/refresh-once";
import { AlertIcon } from "../../../_components/icons";
import { btn, field, fieldLabel } from "../../../_components/ui";
import { setCustomCloseProtectionQuoteAction } from "./charge-actions";

export const UNLOCK_APPROVAL_SUBTEXT =
  "Save the Close Protection charge (description and an amount greater than €0 excl. VAT) before approving this booking.";

export function OnRequestSecurityBanner({
  requestId,
  canEdit,
  cancelLabel = "Cancel",
}: {
  requestId: string;
  canEdit: boolean;
  cancelLabel?: string;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [amountInput, setAmountInput] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [saving, startSaving] = useTransition();

  const normalized = amountInput.trim().replace(/\s/g, "").replace(",", ".");
  const netCents = /^\d{1,6}(\.\d{1,2})?$/.test(normalized) ? Math.round(Number(normalized) * 100) : null;
  const preview =
    netCents && netCents >= 100 && netCents <= 10_000_000
      ? {
          vatCents: withVat(netCents, CLOSE_PROTECTION_VAT_BP) - netCents,
          grossCents: withVat(netCents, CLOSE_PROTECTION_VAT_BP),
        }
      : null;

  function submitRate(event: React.FormEvent) {
    event.preventDefault();
    setError(null);
    const data = new FormData();
    data.set("requestId", requestId);
    data.set("amount", amountInput);
    startSaving(async () => {
      const result = await setCustomCloseProtectionQuoteAction(data);
      if ("error" in result) {
        setError(result.error);
        pushToast(result.error, false);
        return;
      }
      setOpen(false);
      setAmountInput("");
      pushToast(`Custom security rate saved. New total: €${result.totalEuros}`);
      refreshOnce(router, true);
    });
  }

  return (
    <div
      role="alert"
      className="flex flex-col gap-3 rounded-xl border border-amber-400 bg-amber-50 px-4 py-3.5 text-sm text-amber-950 shadow-2xs"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 items-start gap-2.5">
          <AlertIcon className="mt-0.5 shrink-0 text-amber-700" />
          <div className="space-y-0.5">
            <p className="m-0 text-xs font-bold tracking-wider text-amber-900 uppercase">
              ACTION REQUIRED: CUSTOM SECURITY RATE NEEDED
            </p>
            <p className="m-0 leading-5 text-amber-950">
              This booking includes <em>Close Protection Officer (24 Hour Coverage - On Request)</em>. You must set the
              custom fare before this booking can be approved or a payment link sent.
            </p>
          </div>
        </div>
        {canEdit && !open ? (
          <button
            type="button"
            onClick={() => setOpen(true)}
            className={`${btn.base} ${btn.primary} h-9 shrink-0 px-3.5`}
          >
            Set Security Rate
          </button>
        ) : null}
      </div>

      {open && canEdit ? (
        <form
          onSubmit={submitRate}
          className="flex flex-col gap-3 rounded-lg border border-amber-300/80 bg-white p-4"
        >
          <div className="flex flex-wrap items-end gap-3">
            <div className="flex min-w-[220px] flex-1 flex-col gap-1">
              <label htmlFor={`cp-rate-${requestId}`} className={fieldLabel}>
                Custom net security fare (€ excl. 21% VAT)
              </label>
              <input
                id={`cp-rate-${requestId}`}
                type="number"
                inputMode="decimal"
                min={1}
                max={100000}
                step="0.01"
                required
                value={amountInput}
                onChange={(event) => setAmountInput(event.target.value)}
                placeholder="1500"
                className={`${field} h-10`}
              />
            </div>
            <div className="flex items-center gap-2">
              <button
                type="submit"
                disabled={saving || !preview}
                className={`${btn.base} ${btn.primary} ${btn.md} disabled:opacity-50`}
              >
                {saving ? "Saving…" : "Save Security Rate"}
              </button>
              <button
                type="button"
                onClick={() => {
                  setOpen(false);
                  setError(null);
                }}
                className={`${btn.base} ${btn.ghost} ${btn.md}`}
              >
                {cancelLabel}
              </button>
            </div>
          </div>
          {preview ? (
            <p className="m-0 text-xs text-zinc-700 tabular-nums">
              + 21% VAT ({formatCurrencyEn(preview.vatCents / 100)}) ={" "}
              <strong className="text-zinc-950">{formatCurrencyEn(preview.grossCents / 100)}</strong> incl. VAT added to booking total.
            </p>
          ) : null}
          {error ? (
            <p role="alert" className="m-0 text-xs font-medium text-red-700">
              {error}
            </p>
          ) : null}
        </form>
      ) : null}
    </div>
  );
}
