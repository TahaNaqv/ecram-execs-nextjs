"use client";

import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { pushToast } from "../../_components/action-feedback";
import { AdminPhoneField } from "../../_components/admin-phone-field";
import { PdfFileInput } from "../../_components/pdf-file-input";
import { composeDialPhone, splitDialPhone } from "@/lib/phone";
import { btn, field, fieldLabel } from "../../_components/ui";
import {
  bicLiveError,
  fieldIssues,
  ibanLiveError,
  introducerProfileSchema,
  isSepaCountry,
  kvkLiveError,
  maskBic,
  maskCountry,
  maskIban,
  maskKvk,
  maskPaymentReference,
  maskVat,
  phoneLiveError,
  vatLiveError,
} from "@/lib/validation/partner-fields";

export type RecordPartner = { id: string; label: string; linked: boolean };

const invalid = "border-red-500";

const FIELD_ORDER = [
  "introducerType",
  "legalName",
  "titlePosition",
  "companyName",
  "registrationNumber",
  "vatStatus",
  "vatNumber",
  "email",
  "phone",
  "country",
  "agreementEffectiveDate",
  "legalBillingAddress",
  "status",
  "accountHolderName",
  "bankName",
  "bankCountry",
  "iban",
  "bicSwift",
  "paymentReference",
  "bankAddress",
  "agreementPdf",
  "notes",
] as const;

function firstInvalid(fields: Record<string, string>) {
  return FIELD_ORDER.find((name) => fields[name]) ?? Object.keys(fields)[0] ?? "";
}

function scrollToField(form: HTMLFormElement, name: string) {
  const node =
    form.querySelector<HTMLElement>(`[data-field="${name}"]`) ??
    form.querySelector<HTMLElement>(`[name="${CSS.escape(name)}"]`);
  if (!node) return;
  node.scrollIntoView({ behavior: "smooth", block: "center" });
  const focusable = node.matches("input:not([type=hidden]), select, textarea")
    ? node
    : node.querySelector<HTMLElement>("input:not([type=hidden]), select, textarea");
  focusable?.focus({ preventScroll: true });
}

export function IntroducerRecordForm({
  id,
  values,
  partners,
  secrets,
  today,
  hasAgreement,
}: {
  id?: string;
  values: Record<string, string>;
  partners: RecordPartner[];
  secrets: boolean;
  today: string;
  hasAgreement?: boolean;
}) {
  const router = useRouter();
  const formRef = useRef<HTMLFormElement>(null);
  const [type, setType] = useState(values.introducerType || "individual");
  const [legalName, setLegalName] = useState(values.legalName ?? "");
  const [titlePosition, setTitlePosition] = useState(values.titlePosition ?? "");
  const [email, setEmail] = useState(values.email ?? "");
  const [agreementEffectiveDate, setAgreementEffectiveDate] = useState(values.agreementEffectiveDate ?? today);
  const [legalBillingAddress, setLegalBillingAddress] = useState(values.legalBillingAddress ?? "");
  const [status, setStatus] = useState(values.status || "active");
  const [accountHolderName, setAccountHolderName] = useState(values.accountHolderName ?? "");
  const [bankName, setBankName] = useState(values.bankName ?? "");
  const [bankAddress, setBankAddress] = useState(values.bankAddress ?? "");
  const [notes, setNotes] = useState(values.notes ?? "");
  const [vatStatus, setVatStatus] = useState(values.vatStatus || "");
  const [country, setCountry] = useState(maskCountry(values.country || "NL") || "NL");
  const [bankCountry, setBankCountry] = useState(maskCountry(values.bankCountry || "NL") || "NL");
  const [registration, setRegistration] = useState(maskKvk(values.registrationNumber ?? "", values.country || "NL"));
  const [vatNumber, setVatNumber] = useState(maskVat(values.vatNumber ?? "", values.vatStatus || ""));
  const storedPhone = splitDialPhone(values.phone ?? "");
  const [phone, setPhone] = useState(composeDialPhone(storedPhone.dialCode, storedPhone.local));
  const [companyName, setCompanyName] = useState(values.companyName ?? values.company ?? "");
  const [iban, setIban] = useState(maskIban(values.iban ?? ""));
  const [bic, setBic] = useState(maskBic(values.bicSwift ?? ""));
  const [paymentReference, setPaymentReference] = useState(maskPaymentReference(values.paymentReference ?? ""));
  const [pdfError, setPdfError] = useState("");
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [scrollField, setScrollField] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const company = type === "company";
  const vatLocked = vatStatus === "non_vat";
  const dutchKvk = country === "NL" || country === "";
  const bicRequired = bankCountry.length === 2 && !isSepaCountry(bankCountry);

  const live = useMemo(() => ({
    registrationNumber: kvkLiveError(registration, dutchKvk ? "NL" : country || "NL"),
    vatNumber: vatLiveError(vatNumber, vatStatus),
    phone: phoneLiveError(phone),
    iban: secrets ? ibanLiveError(iban) : "",
    bicSwift: secrets ? bicLiveError(bic, bicRequired) : "",
    agreementPdf: pdfError,
  }), [bic, bicRequired, country, dutchKvk, iban, pdfError, phone, registration, secrets, vatNumber, vatStatus]);

  const message = (name: string) => errors[name] || live[name as keyof typeof live] || "";
  const blocked = Object.values(live).some(Boolean);
  const box = (name: string) => `${field} h-10 ${message(name) ? invalid : ""}`;
  const show = (name: string) => (message(name) ? <span className="text-xs text-red-600">{message(name)}</span> : null);

  useEffect(() => {
    if (!scrollField || !formRef.current) return;
    scrollToField(formRef.current, scrollField);
    setScrollField("");
  }, [scrollField, errors]);

  const fail = (fields: Record<string, string>, text: string) => {
    setErrors(fields);
    const first = firstInvalid(fields);
    if (first) setScrollField(first);
    pushToast(text, false);
  };

  const onSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (submitting) return;
    const form = event.currentTarget;
    const formData = new FormData(form);
    formData.set("currency", "EUR");
    formData.set("vatNumber", vatLocked ? "" : vatNumber);
    if (!company) formData.set("companyName", "");
    const currency = "EUR";
    const parsed = introducerProfileSchema(today).safeParse({
      introducerType: type,
      legalName,
      titlePosition,
      companyName: company ? companyName : "",
      registrationNumber: registration,
      vatStatus,
      vatNumber: vatLocked ? "" : vatNumber,
      legalBillingAddress,
      country,
      email,
      phone,
      accountHolderName: secrets ? accountHolderName : "Kept",
      bankName: secrets ? bankName : "Kept",
      bankAddress: secrets ? bankAddress : "Kept address",
      bankCountry: secrets ? bankCountry : "NL",
      iban: secrets ? iban : "NL91ABNA0417164300",
      bicSwift: secrets ? bic : "",
      currency,
      paymentReference: secrets ? paymentReference : "",
      agreementEffectiveDate,
      status,
    });
    if (notes.trim().length > 500) {
      fail({ notes: "Notes can be at most 500 characters." }, "Notes can be at most 500 characters.");
      return;
    }
    if (!parsed.success) {
      fail(fieldIssues(parsed.error), parsed.error.issues[0]?.message ?? "Check the highlighted fields.");
      return;
    }
    const file = formData.get("agreementPdf");
    if (status === "active" && !hasAgreement && (!(file instanceof File) || file.size === 0)) {
      const text = id ? "Upload the signed agreement PDF before the introducer can be active." : "A new introducer needs the signed agreement PDF.";
      fail({ agreementPdf: text }, text);
      return;
    }
    if (pdfError) {
      fail({ agreementPdf: pdfError }, pdfError);
      return;
    }
    setErrors({});
    setSubmitting(true);
    try {
      const response = await fetch(id ? `/api/admin/introducers/${id}` : "/api/admin/introducers", {
        method: id ? "PATCH" : "POST",
        body: formData,
      });
      const result = await response.json().catch(() => ({ error: "The introducer could not be saved." })) as { error?: string; fields?: Record<string, string>; id?: string };
      if (!response.ok) {
        fail(result.fields ?? {}, result.error ?? "The introducer could not be saved.");
        return;
      }
      if (response.status !== 200 && response.status !== 201) {
        fail({}, result.error ?? "The introducer could not be saved.");
        return;
      }
      pushToast(id ? "Introducer saved." : "Introducer created.");
      if (!id && result.id) router.push(`/admin/introducers/${result.id}`);
    } catch {
      fail({}, "The introducer could not be saved.");
    } finally {
      setSubmitting(false);
    }
  };

  const plain = (
    name: string,
    label: string,
    value: string,
    setValue: (next: string) => void,
    typeName = "text",
    extra?: { maxLength?: number },
  ) => (
    <label className="flex min-w-0 flex-col gap-1.5" data-field={name}>
      <span className={fieldLabel}>{label}</span>
      <input
        name={name}
        type={typeName}
        value={value}
        maxLength={extra?.maxLength}
        aria-invalid={Boolean(message(name))}
        onChange={(event) => {
          setValue(event.target.value);
          setErrors((current) => ({ ...current, [name]: "" }));
        }}
        className={box(name)}
      />
      {show(name)}
    </label>
  );

  return (
    <form ref={formRef} noValidate onSubmit={onSubmit} className="grid gap-5">
      {id ? <input type="hidden" name="id" value={id} /> : null}
      <div className="grid gap-4 sm:grid-cols-2">
        <label className="flex flex-col gap-1.5" data-field="introducerType">
          <span className={fieldLabel}>Introducer type</span>
          <select
            name="introducerType"
            value={type}
            onChange={(event) => {
              const next = event.target.value;
              setType(next);
              if (next === "individual") setCompanyName("");
              setErrors((current) => ({ ...current, introducerType: "" }));
            }}
            className={`${field} h-10`}
          >
            <option value="individual">Individual</option>
            <option value="company">Company</option>
          </select>
          {show("introducerType")}
        </label>
        {plain("legalName", "Legal name", legalName, setLegalName, "text", { maxLength: 120 })}
        {plain("titlePosition", company ? "Title / position" : "Title / position (optional)", titlePosition, setTitlePosition, "text", { maxLength: 80 })}
        {company ? (
          <label className="flex min-w-0 flex-col gap-1.5" data-field="companyName">
            <span className={fieldLabel}>Company name</span>
            <input
              name="companyName"
              value={companyName}
              maxLength={150}
              aria-invalid={Boolean(message("companyName"))}
              onChange={(event) => {
                setCompanyName(event.target.value);
                setErrors((current) => ({ ...current, companyName: "" }));
              }}
              className={box("companyName")}
            />
            {show("companyName")}
          </label>
        ) : (
          <input type="hidden" name="companyName" value="" />
        )}
        <label className="flex min-w-0 flex-col gap-1.5" data-field="registrationNumber">
          <span className={fieldLabel}>{dutchKvk ? "KvK number" : "Registration number"}</span>
          <input
            name="registrationNumber"
            value={registration}
            maxLength={dutchKvk ? 8 : 20}
            inputMode={dutchKvk ? "numeric" : "text"}
            aria-invalid={Boolean(message("registrationNumber"))}
            onChange={(event) => {
              setRegistration(maskKvk(event.target.value, dutchKvk ? "NL" : country));
              setErrors((current) => ({ ...current, registrationNumber: "" }));
            }}
            className={box("registrationNumber")}
          />
          {show("registrationNumber")}
        </label>
        <label className="flex flex-col gap-1.5" data-field="vatStatus">
          <span className={fieldLabel}>VAT status</span>
          <select
            name="vatStatus"
            value={vatStatus}
            onChange={(event) => {
              const next = event.target.value;
              setVatStatus(next);
              setVatNumber(maskVat(vatNumber, next));
              setErrors((current) => ({ ...current, vatNumber: "", vatStatus: "" }));
            }}
            className={`${field} h-10 ${message("vatStatus") ? invalid : ""}`}
          >
            <option value="">Choose</option>
            <option value="nl_21">Dutch VAT 21%</option>
            <option value="eu_reverse_charge">EU reverse charge</option>
            <option value="non_vat">Not VAT registered</option>
          </select>
          {show("vatStatus")}
        </label>
        <label className="flex min-w-0 flex-col gap-1.5" data-field="vatNumber">
          <span className={fieldLabel}>VAT number</span>
          <input
            name="vatNumber"
            value={vatLocked ? "" : vatNumber}
            disabled={vatLocked}
            maxLength={vatStatus === "nl_21" ? 14 : 16}
            placeholder={vatStatus === "nl_21" ? "NL123456789B01" : vatStatus === "eu_reverse_charge" ? "DE123456789" : ""}
            aria-invalid={Boolean(message("vatNumber"))}
            onChange={(event) => {
              setVatNumber(maskVat(event.target.value, vatStatus));
              setErrors((current) => ({ ...current, vatNumber: "" }));
            }}
            className={`${box("vatNumber")} ${vatLocked ? "bg-zinc-100 text-zinc-400" : ""}`}
          />
          {show("vatNumber")}
        </label>
        {plain("email", "Email", email, setEmail, "email", { maxLength: 255 })}
        <label className="flex min-w-0 flex-col gap-1.5" data-field="phone">
          <span className={fieldLabel}>Phone</span>
          <AdminPhoneField
            stored={values.phone ?? ""}
            invalid={Boolean(message("phone"))}
            onValueChange={(next) => {
              setPhone(next);
              setErrors((current) => ({ ...current, phone: "" }));
            }}
          />
          {show("phone")}
        </label>
        <label className="flex min-w-0 flex-col gap-1.5" data-field="country">
          <span className={fieldLabel}>Country</span>
          <input
            name="country"
            value={country}
            maxLength={2}
            aria-invalid={Boolean(message("country"))}
            onChange={(event) => {
              const next = maskCountry(event.target.value);
              setCountry(next);
              setRegistration((current) => maskKvk(current, next || "NL"));
              setErrors((current) => ({ ...current, country: "" }));
            }}
            className={box("country")}
          />
          {show("country")}
        </label>
        {plain("agreementEffectiveDate", "Agreement effective date", agreementEffectiveDate, setAgreementEffectiveDate, "date")}
        <label className="flex flex-col gap-1.5 sm:col-span-2" data-field="legalBillingAddress">
          <span className={fieldLabel}>Legal billing address</span>
          <textarea
            name="legalBillingAddress"
            value={legalBillingAddress}
            rows={2}
            maxLength={300}
            aria-invalid={Boolean(message("legalBillingAddress"))}
            onChange={(event) => {
              setLegalBillingAddress(event.target.value);
              setErrors((current) => ({ ...current, legalBillingAddress: "" }));
            }}
            className={`${field} py-2 ${message("legalBillingAddress") ? invalid : ""}`}
          />
          {show("legalBillingAddress")}
        </label>
        <label className="flex flex-col gap-1.5" data-field="status">
          <span className={fieldLabel}>Status</span>
          <select
            name="status"
            value={status}
            onChange={(event) => {
              setStatus(event.target.value);
              setErrors((current) => ({ ...current, status: "" }));
            }}
            className={`${field} h-10`}
          >
            <option value="active">Active</option>
            <option value="terminated">Terminated</option>
          </select>
          {show("status")}
        </label>
      </div>
      {secrets ? (
        <div className="grid gap-4 sm:grid-cols-2">
          {plain("accountHolderName", "Account holder", accountHolderName, setAccountHolderName, "text", { maxLength: 120 })}
          {plain("bankName", "Bank name", bankName, setBankName, "text", { maxLength: 100 })}
          <label className="flex min-w-0 flex-col gap-1.5" data-field="bankCountry">
            <span className={fieldLabel}>Bank country</span>
            <input
              name="bankCountry"
              value={bankCountry}
              maxLength={2}
              aria-invalid={Boolean(message("bankCountry"))}
              onChange={(event) => {
                setBankCountry(maskCountry(event.target.value));
                setErrors((current) => ({ ...current, bankCountry: "" }));
              }}
              className={box("bankCountry")}
            />
            {show("bankCountry")}
          </label>
          <label className="flex min-w-0 flex-col gap-1.5" data-field="iban">
            <span className={fieldLabel}>IBAN</span>
            <input
              name="iban"
              value={iban}
              maxLength={34}
              aria-invalid={Boolean(message("iban"))}
              onChange={(event) => {
                setIban(maskIban(event.target.value));
                setErrors((current) => ({ ...current, iban: "" }));
              }}
              className={box("iban")}
            />
            {show("iban")}
          </label>
          <label className="flex min-w-0 flex-col gap-1.5" data-field="bicSwift">
            <span className={fieldLabel}>{bicRequired ? "BIC / SWIFT" : "BIC / SWIFT (optional for SEPA)"}</span>
            <input
              name="bicSwift"
              value={bic}
              maxLength={11}
              aria-invalid={Boolean(message("bicSwift"))}
              onChange={(event) => {
                setBic(maskBic(event.target.value));
                setErrors((current) => ({ ...current, bicSwift: "" }));
              }}
              className={box("bicSwift")}
            />
            {show("bicSwift")}
          </label>
          <label className="flex min-w-0 flex-col gap-1.5" data-field="paymentReference">
            <span className={fieldLabel}>Payment reference (optional)</span>
            <input
              name="paymentReference"
              value={paymentReference}
              maxLength={35}
              aria-invalid={Boolean(message("paymentReference"))}
              onChange={(event) => {
                setPaymentReference(maskPaymentReference(event.target.value));
                setErrors((current) => ({ ...current, paymentReference: "" }));
              }}
              className={box("paymentReference")}
            />
            {show("paymentReference")}
          </label>
          <label className="flex min-w-0 flex-col gap-1.5">
            <span className={fieldLabel}>Currency</span>
            <input name="currencyDisplay" value="EUR" disabled readOnly className={`${field} h-10 bg-zinc-100 text-zinc-500`} />
            <input type="hidden" name="currency" value="EUR" />
          </label>
          <label className="flex flex-col gap-1.5 sm:col-span-2" data-field="bankAddress">
            <span className={fieldLabel}>Bank address</span>
            <textarea
              name="bankAddress"
              value={bankAddress}
              rows={2}
              maxLength={250}
              aria-invalid={Boolean(message("bankAddress"))}
              onChange={(event) => {
                setBankAddress(event.target.value);
                setErrors((current) => ({ ...current, bankAddress: "" }));
              }}
              className={`${field} py-2 ${message("bankAddress") ? invalid : ""}`}
            />
            {show("bankAddress")}
          </label>
          <label className="flex flex-col gap-1.5 sm:col-span-2" data-field="agreementPdf">
            <span className={fieldLabel}>Signed introducer agreement PDF</span>
            <PdfFileInput name="agreementPdf" className="text-sm" onIssue={(issue) => setPdfError(issue)} />
            {show("agreementPdf")}
          </label>
          <label className="flex flex-col gap-1.5 sm:col-span-2" data-field="notes">
            <span className={fieldLabel}>Internal notes</span>
            <textarea
              name="notes"
              value={notes}
              rows={3}
              maxLength={500}
              onChange={(event) => {
                setNotes(event.target.value);
                setErrors((current) => ({ ...current, notes: "" }));
              }}
              className={`${field} py-2`}
            />
            {show("notes")}
          </label>
        </div>
      ) : (
        <p className="text-sm text-zinc-500">Bank details, the signed agreement, and internal notes are visible to an admin.</p>
      )}
      <fieldset className="grid gap-2">
        <legend className={fieldLabel}>Referred companies</legend>
        {partners.map((partner) => (
          <label key={partner.id} className="flex items-center gap-2 text-sm">
            <input type="checkbox" name="partner" value={partner.id} defaultChecked={partner.linked} />
            {partner.label}
          </label>
        ))}
        {partners.filter((partner) => partner.linked).map((partner) => (
          <input key={`was-${partner.id}`} type="hidden" name="partnerWas" value={partner.id} />
        ))}
      </fieldset>
      <button type="submit" disabled={blocked || submitting} className={`${btn.base} ${btn.primary} ${btn.lg} w-fit`}>{id ? "Save introducer" : "Create introducer"}</button>
    </form>
  );
}
