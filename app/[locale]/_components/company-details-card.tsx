"use client";

import { useActionState, useEffect, useState } from "react";
import { savePartnerCompanyProfile, type BillingState } from "@/lib/corporate/billing-actions";
import type { Dictionary } from "@/lib/i18n/get-dictionary";
import type { Locale } from "@/lib/i18n/config";
import { outlineButton, submitClass } from "./corporate-styles";
import { Status } from "./corporate-ui";

type Copy = Dictionary["portal"]["billing"];
type Field = "companyName" | "kvkNumber" | "vatNumber" | "billingEmail";

const labelClass = "flex w-full box-border flex-col gap-2 text-[11px] tracking-[0.2em] text-ink-600 uppercase";
const inputClass =
  "w-full box-border border border-solid border-ink-225 bg-white p-3 text-[15px] tracking-normal text-ink-950 placeholder:text-[#7d93c4] normal-case aria-invalid:border-error";
const headerButton =
  "inline-flex min-h-10 cursor-pointer items-center justify-center border border-solid border-ink-950 bg-transparent px-4 font-sans text-[11px] font-semibold tracking-[0.16em] text-ink-950 uppercase hover:bg-ink-950 hover:text-white disabled:cursor-progress disabled:opacity-60";

function Fact({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <dt className="text-[11px] tracking-[0.16em] text-ink-600 uppercase">{label}</dt>
      <dd className="m-0 mt-1 text-[15px] text-ink-950">{value}</dd>
    </div>
  );
}

/** Company details stay read-only until the main account manager chooses Edit. Payment terms never become editable. */
export function CompanyDetailsCard({
  locale,
  canEdit,
  heading,
  na,
  paymentTerms,
  initial,
  labels,
  copy: t,
}: {
  locale: Locale;
  canEdit: boolean;
  heading: string;
  na: string;
  paymentTerms: string;
  initial: { companyName: string; kvkNumber: string; vatNumber: string; billingEmail: string };
  labels: { companyName: string; kvkNumber: string; vat: string; billingEmail: string; paymentTerms: string; edit: string; save: string; cancel: string };
  copy: Copy;
}) {
  const [editing, setEditing] = useState(false);
  const [draftKey, setDraftKey] = useState(0);
  const [showErrors, setShowErrors] = useState(false);
  const [state, action, pending] = useActionState<BillingState, FormData>(savePartnerCompanyProfile, { status: "idle" });
  const err = showErrors && state.status === "error" ? state.fieldErrors : {};
  const shown = {
    companyName: initial.companyName || na,
    kvkNumber: initial.kvkNumber || na,
    vatNumber: initial.vatNumber || na,
    billingEmail: initial.billingEmail || na,
  };
  const value = (key: Field) => (showErrors && state.status === "error" && key in state.values ? state.values[key] : initial[key]);

  useEffect(() => {
    if (state.status === "ok") setEditing(false);
  }, [state]);

  const cancel = () => {
    setEditing(false);
    setShowErrors(false);
    setDraftKey((key) => key + 1);
  };

  const input = (key: Field, label: string, props: React.InputHTMLAttributes<HTMLInputElement> = {}) => (
    <label className={labelClass}>
      {label}
      <input
        name={key}
        defaultValue={value(key)}
        aria-invalid={!!err[key]}
        aria-describedby={err[key] ? `c-${key}-error` : undefined}
        className={inputClass}
        {...props}
      />
      {err[key] && (
        <span id={`c-${key}-error`} className="text-[12px] tracking-normal text-error normal-case">
          {err[key]}
        </span>
      )}
    </label>
  );

  return (
    <div>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <h2 className="m-0 font-serif text-[28px] font-normal text-ink-950">{heading}</h2>
        {canEdit && !editing ? (
          <button type="button" className={headerButton} onClick={() => setEditing(true)}>
            {labels.edit}
          </button>
        ) : null}
        {canEdit && editing ? (
          <div className="flex flex-wrap gap-2">
            <button type="submit" form="company-details-form" disabled={pending} className={`${submitClass} min-h-10 w-auto max-w-none px-4`}>
              {pending ? t.saving : labels.save}
            </button>
            <button type="button" className={outlineButton} onClick={cancel} disabled={pending}>
              {labels.cancel}
            </button>
          </div>
        ) : null}
      </div>

      {editing ? (
        <form
          key={draftKey}
          id="company-details-form"
          action={action}
          noValidate
          className="mt-5 flex w-full flex-col gap-4"
          onSubmit={() => setShowErrors(true)}
        >
          {input("companyName", labels.companyName, { autoComplete: "organization", required: true, maxLength: 200 })}
          {input("kvkNumber", labels.kvkNumber, { maxLength: 24, autoComplete: "off" })}
          {input("vatNumber", labels.vat, { maxLength: 30, placeholder: "NL123456789B01" })}
          {input("billingEmail", labels.billingEmail, { type: "email", autoComplete: "email", maxLength: 254 })}
          <Fact label={labels.paymentTerms} value={paymentTerms} />
          <input type="hidden" name="locale" value={locale} />
          <Status error={state.status === "error" || state.status === "locked"}>
            {showErrors && (state.status === "error" || state.status === "locked") ? state.message : undefined}
          </Status>
        </form>
      ) : (
        <dl className="mt-5 mb-0 grid grid-cols-1 gap-4 sm:grid-cols-2">
          <Fact label={labels.companyName} value={shown.companyName} />
          <Fact label={labels.kvkNumber} value={shown.kvkNumber} />
          <Fact label={labels.vat} value={shown.vatNumber} />
          <Fact label={labels.billingEmail} value={shown.billingEmail} />
          <Fact label={labels.paymentTerms} value={paymentTerms} />
        </dl>
      )}
      {!editing && state.status === "ok" ? <Status>{state.notice}</Status> : null}
    </div>
  );
}
