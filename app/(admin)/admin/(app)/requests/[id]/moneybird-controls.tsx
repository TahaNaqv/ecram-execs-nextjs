"use client";

import { useActionState, useState } from "react";
import type { Dictionary } from "@/lib/i18n/get-dictionary";
import { interpolate } from "@/lib/i18n/interpolate";
import { btn, field, fieldLabel } from "../../../_components/ui";
import { useActionNotice } from "../../../_components/action-feedback";
import { creditFeeInvoice, creditInvoice, reissueInvoice, retryInvoice, setInvoiceDueDate, type MoneybirdState } from "./moneybird-actions";

type Copy = Dictionary["admin"]["moneybird"];

export function ReissueButton({ requestId, copy: t }: { requestId: string; copy: Copy }) {
  const [state, action, pending] = useActionState<MoneybirdState, FormData>(reissueInvoice, {});
  useActionNotice(state, "Invoice request synced!");
  return (
    <form action={action} className="inline-flex flex-col">
      <input type="hidden" name="requestId" value={requestId} />
      <button disabled={pending} className={`${btn.base} ${btn.primary} h-9 px-3`}>
        {pending ? t.syncing : t.syncInvoice}
      </button>
      {state.ok && <p className="m-0 mt-1 text-xs text-emerald-700">{t.synced}</p>}
      {state.error && <p className="m-0 mt-1 text-xs text-red-700">{state.error}</p>}
    </form>
  );
}

export function RetryButton({ requestId, copy: t, force = false }: { requestId: string; copy: Copy; force?: boolean }) {
  const [state, action, pending] = useActionState<MoneybirdState, FormData>(retryInvoice, {});
  useActionNotice(state, "Invoice request synced!");
  return (
    <form action={action} className="inline-flex flex-col">
      <input type="hidden" name="requestId" value={requestId} />
      {force && <input type="hidden" name="force" value="1" />}
      <button disabled={pending} className={`${btn.base} ${btn.secondary} h-9 px-3`}>
        {pending ? t.retrying : force ? t.makeInvoice : t.retry}
      </button>
      {state.error && <p className="m-0 mt-1 text-xs text-red-700">{state.error}</p>}
    </form>
  );
}

/** The cancelled booking's credit: in full, or keeping a cancellation fee. Nothing is credited until the team chooses. */
export function CreditForm({ requestId, copy: t, paid, total, serviceFee }: { requestId: string; copy: Copy; paid: boolean; total: string; serviceFee?: string }) {
  const [state, action, pending] = useActionState<MoneybirdState, FormData>(creditInvoice, {});
  useActionNotice(state, "Invoice updated!");
  // Paid at booking: the service fee is not refunded when the customer cancels, so that is the first choice
  const [mode, setMode] = useState<"full" | "fee" | "serviceFee">(serviceFee ? "serviceFee" : "full");
  return (
    <form action={action} className="flex flex-col gap-3 rounded-lg bg-zinc-50 p-3 ring-1 ring-inset ring-zinc-200">
      <input type="hidden" name="requestId" value={requestId} />
      <div>
        <p className="m-0 text-[13px] font-semibold text-zinc-950">{t.creditTitle}</p>
        <p className="m-0 mt-0.5 text-xs text-zinc-500">{paid ? interpolate(t.creditNotePaid, { total }) : t.creditNote}</p>
      </div>
      {serviceFee && (
        <label className="flex items-center gap-2 text-[13px] text-zinc-800">
          <input type="radio" name="mode" value="serviceFee" checked={mode === "serviceFee"} onChange={() => setMode("serviceFee")} />
          {interpolate(t.creditServiceFee, { fee: serviceFee })}
        </label>
      )}
      <label className="flex items-center gap-2 text-[13px] text-zinc-800">
        <input type="radio" name="mode" value="full" checked={mode === "full"} onChange={() => setMode("full")} />
        {interpolate(t.creditFull, { total })}
      </label>
      <label className="flex items-center gap-2 text-[13px] text-zinc-800">
        <input type="radio" name="mode" value="fee" checked={mode === "fee"} onChange={() => setMode("fee")} />
        {t.creditFee}
      </label>
      {mode === "fee" && (
        <label className="flex flex-col gap-1">
          <span className={fieldLabel}>{t.feeLabel}</span>
          <input name="fee" inputMode="decimal" required className={`${field} h-9`} placeholder="0,00" />
        </label>
      )}
      <button disabled={pending} className={`${btn.base} ${btn.primary} ${btn.md} self-start`}>
        {pending ? t.crediting : t.creditButton}
      </button>
      {state.error && <p className="m-0 text-xs text-red-700">{state.error}</p>}
    </form>
  );
}

/** One sent invoice's due date, changed for that invoice alone (in Moneybird too). */
export function DueDateForm({ invoiceId, due, copy: t }: { invoiceId: string; due: string | null; copy: Copy }) {
  const [state, action, pending] = useActionState<MoneybirdState, FormData>(setInvoiceDueDate, {});
  useActionNotice(state, "Due date changed!");
  return (
    <form action={action} className="flex flex-col gap-1.5">
      <input type="hidden" name="invoiceId" value={invoiceId} />
      {/* The button stays outside the label, so the field is named by its label alone */}
      <div className="flex flex-wrap items-end gap-2">
        <label className="flex flex-col gap-1">
          <span className={fieldLabel}>{t.dueLabel}</span>
          <input type="date" name="due" required defaultValue={due ?? undefined} className={`${field} h-9 w-auto`} />
        </label>
        <button disabled={pending} className={`${btn.base} ${btn.secondary} ${btn.sm}`}>
          {pending ? t.dueSaving : t.dueSave}
        </button>
      </div>
      <p className="m-0 text-xs text-zinc-500">{t.dueNote}</p>
      {state.ok && <p className="m-0 text-xs text-emerald-700">{t.dueSaved}</p>}
      {state.error && <p className="m-0 text-xs text-red-700">{state.error}</p>}
    </form>
  );
}

/** A cancelled booking's booking fee invoice stands (the fee is not refundable) unless the team credits it here. */
export function CreditFeeForm({ requestId, copy: t, total }: { requestId: string; copy: Copy; total: string }) {
  const [state, action, pending] = useActionState<MoneybirdState, FormData>(creditFeeInvoice, {});
  useActionNotice(state, "Invoice updated!");
  return (
    <form action={action} className="flex flex-col gap-2 rounded-lg bg-zinc-50 p-3 ring-1 ring-inset ring-zinc-200">
      <input type="hidden" name="requestId" value={requestId} />
      <div>
        <p className="m-0 text-[13px] font-semibold text-zinc-950">{t.creditFeeTitle}</p>
        <p className="m-0 mt-0.5 text-xs text-zinc-500">{interpolate(t.creditFeeNote, { total })}</p>
      </div>
      <button disabled={pending} className={`${btn.base} ${btn.secondary} ${btn.md} self-start`}>
        {pending ? t.crediting : t.creditFeeButton}
      </button>
      {state.error && <p className="m-0 text-xs text-red-700">{state.error}</p>}
    </form>
  );
}
