"use client";

import { useActionState } from "react";
import { savePartnerBilling, type BillingState } from "@/lib/corporate/billing-actions";
import type { BillingDetails } from "@/lib/corporate/billing";
import type { Dictionary } from "@/lib/i18n/get-dictionary";
import type { Locale } from "@/lib/i18n/config";
import { interpolate } from "@/lib/i18n/interpolate";
import { submitClass } from "./corporate-styles";
import { Status } from "./corporate-ui";
import { PhoneDialField, splitStoredPhone } from "./phone-dial-field";

type Copy = Dictionary["portal"]["billing"];
type Field = "street" | "postcode" | "city" | "country" | "vatNumber" | "invoiceEmail" | "companyName" | "kvkNumber" | "billingEmail";

const labelClass = "flex w-full box-border flex-col gap-2 text-[11px] tracking-[0.2em] text-ink-600 uppercase";
const inputClass =
  "w-full box-border border border-solid border-ink-225 bg-white p-3 text-[15px] tracking-normal text-ink-950 placeholder:text-[#7d93c4] normal-case aria-invalid:border-error";

/** The partner's billing details. Saving them lets the bookings that were waiting on them be invoiced. */
export function BillingForm({
  locale,
  initial,
  phone,
  loginEmail,
  copy: t,
  addressOnly = false,
  companyProfile = false,
  company,
  saveLabel,
}: {
  locale: Locale;
  initial: BillingDetails;
  phone: string | null;
  loginEmail: string;
  copy: Copy;
  /** Company profile keeps VAT and the invoice email read-only, and still posts them so a save does not clear them. */
  addressOnly?: boolean;
  /** Main account manager edits the company record. Payment terms stay on the page as read-only text. */
  companyProfile?: boolean;
  company?: { companyName: string; kvkNumber: string; vatNumber: string; billingEmail: string };
  saveLabel?: string;
}) {
  const [state, action, pending] = useActionState<BillingState, FormData>(savePartnerBilling, { status: "idle" });
  const err = state.status === "error" ? state.fieldErrors : {};
  const value = (key: Field) => {
    if (state.status === "error" && key in state.values) return state.values[key];
    if (key === "companyName") return company?.companyName ?? "";
    if (key === "kvkNumber") return company?.kvkNumber ?? "";
    if (key === "billingEmail") return company?.billingEmail ?? initial.invoiceEmail;
    if (key === "vatNumber") return companyProfile ? (company?.vatNumber ?? initial.vatNumber) : initial.vatNumber;
    return initial[key as keyof BillingDetails] as string;
  };
  const stored = splitStoredPhone(phone);
  const phoneCountry = state.status === "error" && state.values.phoneCountry ? state.values.phoneCountry : stored.country;
  const phoneNumber = state.status === "error" && "phone" in state.values ? state.values.phone : stored.number;

  const input = (key: Field, label: string, props: React.InputHTMLAttributes<HTMLInputElement> = {}) => (
    <label className={labelClass}>
      {label}
      <input
        name={key}
        defaultValue={value(key)}
        aria-invalid={!!err[key]}
        aria-describedby={err[key] ? `b-${key}-error` : undefined}
        className={inputClass}
        {...props}
      />
      {err[key] && (
        <span id={`b-${key}-error`} className="text-[12px] tracking-normal text-error normal-case">
          {err[key]}
        </span>
      )}
    </label>
  );

  return (
    <form action={action} noValidate className="mx-auto flex w-full box-border flex-col gap-4 text-left">
      {companyProfile ? (
        <>
          {input("companyName", t.companyName, { autoComplete: "organization", required: true, maxLength: 200 })}
          {input("kvkNumber", t.kvkNumber, { maxLength: 24, autoComplete: "off" })}
          {input("vatNumber", t.vatNumber, { maxLength: 30, placeholder: "NL123456789B01" })}
          {input("billingEmail", t.billingEmail, { type: "email", autoComplete: "email", maxLength: 254, placeholder: loginEmail })}
        </>
      ) : null}
      {input("street", t.street, { autoComplete: "street-address", required: true, maxLength: 200 })}
      <div className="grid gap-4 sm:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]">
        {input("postcode", t.postcode, { autoComplete: "postal-code", required: true, maxLength: 20 })}
        {input("city", t.city, { autoComplete: "address-level2", required: true, maxLength: 100 })}
      </div>
      <input type="hidden" name="country" value={value("country") || "NL"} />
      <label className={labelClass}>
        {t.phone}
        <div className={`${inputClass} flex items-center`}>
          <PhoneDialField
            key={`${phoneCountry}:${phoneNumber}`}
            id="b-phone"
            countryName="phoneCountry"
            countryLabel={t.phoneCountry}
            placeholder="6 1234 5678"
            defaultCountry={phoneCountry}
            defaultNumber={phoneNumber}
            required
            invalid={!!err.phone}
            describedBy={err.phone ? "b-phone-error" : undefined}
          />
        </div>
        {err.phone && (
          <span id="b-phone-error" className="text-[12px] tracking-normal text-error normal-case">
            {err.phone}
          </span>
        )}
      </label>
      {companyProfile ? (
        <input type="hidden" name="invoiceEmail" value={value("billingEmail")} />
      ) : addressOnly ? (
        <>
          <input type="hidden" name="vatNumber" value={initial.vatNumber} />
          <input type="hidden" name="invoiceEmail" value={initial.invoiceEmail} />
        </>
      ) : (
        <>
          {input("vatNumber", t.vatNumber, { maxLength: 30, placeholder: "NL123456789B01" })}
          {input("invoiceEmail", t.invoiceEmail, { type: "email", autoComplete: "email", maxLength: 254, placeholder: loginEmail })}
          <p className="m-0 text-[13px] text-ink-600">{interpolate(t.invoiceEmailNote, { email: loginEmail })}</p>
        </>
      )}
      <input type="hidden" name="locale" value={locale} />
      <div className="mt-2 flex w-full justify-start">
        <button type="submit" disabled={pending} className={`${submitClass} block`}>
          {pending ? t.saving : (saveLabel ?? t.save)}
        </button>
      </div>
      <Status error={state.status === "error" || state.status === "locked"}>
        {state.status === "ok" ? state.notice : state.status === "error" || state.status === "locked" ? state.message : undefined}
      </Status>
    </form>
  );
}
