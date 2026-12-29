"use client";

import { useActionState, useEffect, useState } from "react";
import { savePartnerBilling, type BillingState } from "@/lib/corporate/billing-actions";
import type { BillingDetails } from "@/lib/corporate/billing";
import type { Dictionary } from "@/lib/i18n/get-dictionary";
import type { Locale } from "@/lib/i18n/config";
import { Status } from "./corporate-ui";
import { PhoneDialField, splitStoredPhone } from "./phone-dial-field";

type Copy = Dictionary["portal"]["billing"];
type CompanyField = "companyName" | "kvkNumber" | "vatNumber" | "billingEmail";
type BillingField = "street" | "postcode" | "city";

const labelClass = "flex w-full box-border flex-col gap-2 text-[11px] tracking-[0.2em] text-ink-600 uppercase";
const inputClass =
  "w-full box-border border border-solid border-ink-225 bg-white p-3 text-[15px] tracking-normal text-ink-950 placeholder:text-[#7d93c4] normal-case aria-invalid:border-error";
const headerButton =
  "inline-flex min-h-10 cursor-pointer items-center justify-center border border-solid border-ink-950 bg-transparent px-4 font-sans text-[11px] font-semibold tracking-[0.16em] text-ink-950 uppercase hover:bg-ink-950 hover:text-white disabled:cursor-progress disabled:opacity-60";
const actionButton =
  "box-border inline-flex h-11 w-[160px] min-w-[140px] shrink-0 cursor-pointer items-center justify-center px-8 font-sans text-xs font-semibold tracking-widest uppercase disabled:cursor-progress disabled:opacity-60";

function Fact({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <dt className="text-[11px] tracking-[0.16em] text-ink-600 uppercase">{label}</dt>
      <dd className="m-0 mt-1 text-[15px] text-ink-950">{value}</dd>
    </div>
  );
}

/** Company details and billing stay read-only until the main account manager chooses Edit. Payment terms never become editable. */
export function CompanyDetailsCard({
  locale,
  canEdit,
  heading,
  billingHeading,
  billingIntro,
  na,
  paymentTerms,
  initial,
  billing,
  phone,
  labels,
  copy: t,
}: {
  locale: Locale;
  canEdit: boolean;
  heading: string;
  billingHeading: string;
  billingIntro: string;
  na: string;
  paymentTerms: string;
  initial: { companyName: string; kvkNumber: string; vatNumber: string; billingEmail: string };
  billing: BillingDetails;
  phone: string | null;
  labels: {
    companyName: string;
    kvkNumber: string;
    vat: string;
    billingEmail: string;
    paymentTerms: string;
    street: string;
    postcode: string;
    city: string;
    phone: string;
    edit: string;
    save: string;
    cancel: string;
  };
  copy: Copy;
}) {
  const [editing, setEditing] = useState(false);
  const [draftKey, setDraftKey] = useState(0);
  const [showErrors, setShowErrors] = useState(false);
  const [state, action, pending] = useActionState<BillingState, FormData>(savePartnerBilling, { status: "idle" });
  const err = showErrors && state.status === "error" ? state.fieldErrors : {};
  const stored = splitStoredPhone(phone);
  const phoneCountry = showErrors && state.status === "error" && state.values.phoneCountry ? state.values.phoneCountry : stored.country;
  const phoneNumber = showErrors && state.status === "error" && "phone" in state.values ? state.values.phone : stored.number;
  const shownPhone = phone?.trim() || na;
  const shown = {
    companyName: initial.companyName || na,
    kvkNumber: initial.kvkNumber || na,
    vatNumber: initial.vatNumber || na,
    billingEmail: initial.billingEmail || na,
    street: billing.street || na,
    postcode: billing.postcode || na,
    city: billing.city || na,
  };
  const value = (key: CompanyField | BillingField) => {
    if (showErrors && state.status === "error" && key in state.values) return state.values[key];
    if (key === "street" || key === "postcode" || key === "city") return billing[key];
    return initial[key];
  };

  useEffect(() => {
    if (state.status === "ok") setEditing(false);
  }, [state]);

  const cancel = () => {
    setEditing(false);
    setShowErrors(false);
    setDraftKey((key) => key + 1);
  };

  const input = (key: CompanyField | BillingField, label: string, props: React.InputHTMLAttributes<HTMLInputElement> = {}) => (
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
      </div>

      {editing ? (
        <form
          key={draftKey}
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
          <div className="my-2 border-t border-ink-225" />
          <h3 className="m-0 font-serif text-[22px] font-normal text-ink-950">{billingHeading}</h3>
          <p className="m-0 text-[14px] text-ink-700">{billingIntro}</p>
          {input("street", labels.street, { autoComplete: "street-address", required: true, maxLength: 200 })}
          <div className="grid gap-4 sm:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]">
            {input("postcode", labels.postcode, { autoComplete: "postal-code", required: true, maxLength: 20 })}
            {input("city", labels.city, { autoComplete: "address-level2", required: true, maxLength: 100 })}
          </div>
          <input type="hidden" name="country" value={billing.country || "NL"} />
          <label className={labelClass}>
            {labels.phone}
            <div className={`${inputClass} flex items-center`}>
              <PhoneDialField
                key={`${phoneCountry}:${phoneNumber}`}
                id="c-phone"
                countryName="phoneCountry"
                countryLabel={t.phoneCountry}
                placeholder="6 1234 5678"
                defaultCountry={phoneCountry}
                defaultNumber={phoneNumber}
                required
                invalid={!!err.phone}
                describedBy={err.phone ? "c-phone-error" : undefined}
              />
            </div>
            {err.phone && (
              <span id="c-phone-error" className="text-[12px] tracking-normal text-error normal-case">
                {err.phone}
              </span>
            )}
          </label>
          <input type="hidden" name="invoiceEmail" value={value("billingEmail")} />
          <input type="hidden" name="locale" value={locale} />
          <div className="flex items-center gap-3 pt-4">
            <button
              type="submit"
              disabled={pending}
              className={`${actionButton} border border-solid border-[#ffffff] bg-[#ffffff] text-[#0A1638] hover:border-[#08184A] hover:bg-[#08184A] hover:text-[#ffffff]`}
            >
              {pending ? t.saving : labels.save}
            </button>
            <button
              type="button"
              className={`${actionButton} border border-solid border-[#ffffff] bg-transparent text-[#ffffff] hover:bg-[#ffffff] hover:text-[#0A1638]`}
              onClick={cancel}
              disabled={pending}
            >
              {labels.cancel}
            </button>
          </div>
          <Status error={state.status === "error" || state.status === "locked"}>
            {showErrors && (state.status === "error" || state.status === "locked") ? state.message : undefined}
          </Status>
        </form>
      ) : (
        <>
          <dl className="mt-5 mb-0 grid grid-cols-1 gap-4 sm:grid-cols-2">
            <Fact label={labels.companyName} value={shown.companyName} />
            <Fact label={labels.kvkNumber} value={shown.kvkNumber} />
            <Fact label={labels.vat} value={shown.vatNumber} />
            <Fact label={labels.billingEmail} value={shown.billingEmail} />
            <Fact label={labels.paymentTerms} value={paymentTerms} />
          </dl>
          <div className="my-6 border-t border-ink-225" />
          <h3 className="m-0 font-serif text-[22px] font-normal text-ink-950">{billingHeading}</h3>
          <p className="mt-2 mb-4 text-[14px] text-ink-700">{billingIntro}</p>
          <dl className="mt-0 mb-0 grid grid-cols-1 gap-4 sm:grid-cols-2">
            <Fact label={labels.street} value={shown.street} />
            <Fact label={labels.postcode} value={shown.postcode} />
            <Fact label={labels.city} value={shown.city} />
            <Fact label={labels.phone} value={shownPhone} />
          </dl>
        </>
      )}
      {!editing && state.status === "ok" ? <Status>{state.notice}</Status> : null}
    </div>
  );
}
