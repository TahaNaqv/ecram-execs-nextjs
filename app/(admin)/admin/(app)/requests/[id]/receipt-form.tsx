"use client";

import { useActionState } from "react";
import type { Dictionary } from "@/lib/i18n/get-dictionary";
import { interpolate } from "@/lib/i18n/interpolate";
import { btn, field, fieldLabel } from "../../../_components/ui";
import { useActionNotice } from "../../../_components/action-feedback";
import { saveReceiptDetails, type ReceiptDetailsState } from "./receipt-actions";

type Copy = Dictionary["admin"]["rideReceipt"];

export type ReceiptFieldValues = { plate: string; startAt: string; endAt: string; km: string };

/**
 * The four details of the ride receipt the team can correct. An empty field prints its automatic value, shown under it
 * (and as the placeholder where the browser shows one). `shown` is the automatic value as the receipt prints it.
 */
export function ReceiptDetailsForm({ id, saved, shown, copy: t }: { id: string; saved: ReceiptFieldValues; shown: ReceiptFieldValues; copy: Copy }) {
  const [state, action, pending] = useActionState<ReceiptDetailsState, FormData>(saveReceiptDetails, {});
  useActionNotice(state, state.cleared ? t.cleared : t.saved);
  const corrected = Boolean(saved.plate || saved.startAt || saved.endAt || saved.km);
  const hint = (value: string) => <span className="text-xs text-zinc-500">{interpolate(t.automatic, { value })}</span>;
  return (
    // Keyed by what is saved, so the fields show the stored values again after a save or a clear
    <form key={`${saved.plate}|${saved.startAt}|${saved.endAt}|${saved.km}`} action={action} className="flex flex-col gap-3">
      <input type="hidden" name="id" value={id} />
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <label className="flex flex-col gap-1">
          <span className={fieldLabel}>{t.plate}</span>
          <input name="plate" defaultValue={saved.plate} placeholder={shown.plate} maxLength={40} pattern="[A-Za-z0-9 ,\-]*" autoComplete="off" className={`${field} h-9 uppercase placeholder:normal-case`} />
          {hint(shown.plate)}
        </label>
        <label className="flex flex-col gap-1">
          <span className={fieldLabel}>{t.distance}</span>
          <input name="km" defaultValue={saved.km} placeholder={shown.km} inputMode="decimal" pattern="\d{1,5}([.,]\d)?" autoComplete="off" className={`${field} h-9`} />
          {hint(shown.km)}
        </label>
        <label className="flex flex-col gap-1">
          <span className={fieldLabel}>{t.start}</span>
          <input type="datetime-local" name="startAt" defaultValue={saved.startAt} className={`${field} h-9`} />
          {hint(shown.startAt)}
        </label>
        <label className="flex flex-col gap-1">
          <span className={fieldLabel}>{t.end}</span>
          <input type="datetime-local" name="endAt" defaultValue={saved.endAt} className={`${field} h-9`} />
          {hint(shown.endAt)}
        </label>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <button name="intent" value="save" disabled={pending} className={`${btn.base} ${btn.primary} ${btn.sm}`}>
          {pending ? t.saving : t.save}
        </button>
        <button name="intent" value="clear" formNoValidate disabled={pending || !corrected} className={`${btn.base} ${btn.secondary} ${btn.sm}`}>
          {t.clear}
        </button>
      </div>
      {state.error && <p role="alert" className="m-0 text-xs text-red-700">{state.error}</p>}
    </form>
  );
}
