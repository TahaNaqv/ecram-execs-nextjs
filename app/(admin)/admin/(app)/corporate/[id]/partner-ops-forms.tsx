"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { ActionForm } from "../../../_components/action-feedback";
import { PdfFileInput } from "../../../_components/pdf-file-input";
import { AdminPhoneField } from "../../../_components/admin-phone-field";
import { btn, field } from "../../../_components/ui";
import {
  corporateUserSchema,
  corporateVatLiveError,
  fieldIssues,
  kvkLiveError,
  maskCorporateVat,
  maskKvk,
  phoneLiveError,
} from "@/lib/validation/partner-fields";

const invalid = "border-red-500";

async function send(url: string, method: string, formData: FormData) {
  const response = await fetch(url, { method, body: formData });
  const result = await response.json().catch(() => ({ error: "That action did not complete." })) as { error?: string; fields?: Record<string, string> };
  if (!response.ok) return { error: result.error ?? "That action did not complete.", fields: result.fields };
  return { ok: true };
}

export function PartnerRecordForm({
  id,
  kvkNumber,
  billingStreet,
  billingPostcode,
  billingCity,
  vatNumber,
  billingEmail,
  preferences,
  accountManagerId,
  introducerId,
  managers,
  introducers,
}: {
  id: string;
  kvkNumber: string;
  billingStreet: string;
  billingPostcode: string;
  billingCity: string;
  vatNumber: string;
  billingEmail: string;
  preferences: string;
  accountManagerId: string;
  introducerId: string;
  managers: { id: string; name: string }[];
  introducers: { id: string; name: string; active: boolean }[];
}) {
  const [kvk, setKvk] = useState(maskKvk(kvkNumber, "NL"));
  const [vat, setVat] = useState(maskCorporateVat(vatNumber));
  const [errors, setErrors] = useState<Record<string, string>>({});
  const kvkError = errors.kvkNumber || kvkLiveError(kvk, "NL");
  const vatError = errors.vatNumber || corporateVatLiveError(vat);
  const blocked = Boolean(kvkError || vatError);

  return (
    <ActionForm
      action={async (formData) => {
        const nextKvk = kvkLiveError(String(formData.get("kvkNumber") ?? ""), "NL");
        const nextVat = corporateVatLiveError(maskCorporateVat(String(formData.get("vatNumber") ?? "")));
        if (nextKvk || nextVat) {
          setErrors({ kvkNumber: nextKvk, vatNumber: nextVat });
          return { error: nextKvk || nextVat };
        }
        const result = await send(`/api/admin/corporate/${id}`, "PATCH", formData);
        if ("error" in result && result.error) {
          if (result.fields) setErrors(result.fields);
          return result;
        }
        setErrors({});
        return result;
      }}
      success="Changes saved!"
      className="grid gap-3 px-5 py-4 md:grid-cols-2"
    >
      <input type="hidden" name="id" value={id} />
      <label className="text-[13px] text-zinc-700">Account manager
        <select name="accountManagerId" defaultValue={accountManagerId} className={`${field} mt-1 h-10`}>
          <option value="">Unassigned</option>
          {managers.map((person) => <option key={person.id} value={person.id}>{person.name}</option>)}
        </select>
      </label>
      <label className="text-[13px] text-zinc-700">Introducer
        <select name="introducerId" defaultValue={introducerId} className={`${field} mt-1 h-10`}>
          <option value="">None</option>
          {introducers.filter((person) => person.active || person.id === introducerId).map((person) => <option key={person.id} value={person.id}>{person.name}</option>)}
        </select>
      </label>
      <label className="text-[13px] text-zinc-700">KVK number
        <input
          name="kvkNumber"
          value={kvk}
          maxLength={8}
          inputMode="numeric"
          aria-invalid={Boolean(kvkError)}
          onChange={(event) => {
            setKvk(maskKvk(event.target.value, "NL"));
            setErrors((current) => ({ ...current, kvkNumber: "" }));
          }}
          className={`${field} mt-1 h-10 ${kvkError ? invalid : ""}`}
        />
        {kvkError ? <span className="mt-1 block text-xs text-red-600">{kvkError}</span> : null}
      </label>
      <label className="text-[13px] text-zinc-700">Billing street<input name="billingStreet" defaultValue={billingStreet} maxLength={200} className={`${field} mt-1 h-10`} /></label>
      <label className="text-[13px] text-zinc-700">Postcode<input name="billingPostcode" defaultValue={billingPostcode} maxLength={20} className={`${field} mt-1 h-10`} /></label>
      <label className="text-[13px] text-zinc-700">City<input name="billingCity" defaultValue={billingCity} maxLength={100} className={`${field} mt-1 h-10`} /></label>
      <label className="text-[13px] text-zinc-700">VAT number
        <input
          name="vatNumber"
          value={vat}
          maxLength={16}
          placeholder="NL123456789B01"
          aria-invalid={Boolean(vatError)}
          onChange={(event) => {
            setVat(maskCorporateVat(event.target.value));
            setErrors((current) => ({ ...current, vatNumber: "" }));
          }}
          className={`${field} mt-1 h-10 ${vatError ? invalid : ""}`}
        />
        {vatError ? <span className="mt-1 block text-xs text-red-600">{vatError}</span> : null}
      </label>
      <label className="text-[13px] text-zinc-700">Billing email<input name="billingEmail" type="email" required maxLength={255} defaultValue={billingEmail} className={`${field} mt-1 h-10`} /></label>
      <label className="text-[13px] text-zinc-700 md:col-span-2">Client preferences<textarea name="preferences" rows={3} defaultValue={preferences} className={`${field} mt-1`} /></label>
      <button disabled={blocked} className={`${btn.base} ${btn.primary} ${btn.md} self-start`}>Save partner</button>
    </ActionForm>
  );
}

export function AgreementUploadForm({ id }: { id: string }) {
  const router = useRouter();
  const [pdfError, setPdfError] = useState("");
  return (
    <ActionForm
      action={async (formData) => {
        if (pdfError) return { error: pdfError };
        const file = formData.get("agreementPdf");
        if (!(file instanceof File) || file.size === 0) return { error: "Choose a PDF file." };
        const result = await send(`/api/admin/corporate/${id}/agreement`, "POST", formData);
        if (!("error" in result)) router.refresh();
        return result;
      }}
      success="Agreement saved!"
      className="flex flex-wrap items-end gap-3"
    >
      <input type="hidden" name="id" value={id} />
      <PdfFileInput name="agreementPdf" required onIssue={setPdfError} />
      <button disabled={Boolean(pdfError)} className={`${btn.base} ${btn.secondary} ${btn.md}`}>Upload agreement PDF</button>
    </ActionForm>
  );
}

export function AuthorisedUserForm({ contactId }: { contactId: string }) {
  const [phone, setPhone] = useState("");
  const [errors, setErrors] = useState<Record<string, string>>({});
  const phoneError = errors.phone || phoneLiveError(phone);
  return (
    <ActionForm
      action={async (formData) => {
        const parsed = corporateUserSchema.safeParse({
          fullName: String(formData.get("name") ?? ""),
          email: String(formData.get("email") ?? ""),
          phone: String(formData.get("phone") ?? ""),
          role: String(formData.get("role") ?? "authorised_booker"),
        });
        if (!parsed.success) {
          const fields = fieldIssues(parsed.error);
          setErrors(fields);
          return { error: parsed.error.issues[0]?.message ?? "Check the highlighted fields." };
        }
        setErrors({});
        const { addAuthorisedUser } = await import("./ops-actions");
        return addAuthorisedUser(formData);
      }}
      success="Authorised user added and setup link sent!"
      className="grid gap-2 border-t border-zinc-100 px-5 py-4 md:grid-cols-4"
    >
      <input type="hidden" name="contactId" value={contactId} />
      <input name="name" required minLength={2} maxLength={120} placeholder="Name" aria-invalid={Boolean(errors.fullName)} className={`${field} h-10 ${errors.fullName ? invalid : ""}`} />
      <input name="email" type="email" required maxLength={255} placeholder="Email" aria-invalid={Boolean(errors.email)} className={`${field} h-10 ${errors.email ? invalid : ""}`} />
      <span className="flex min-w-0 flex-col gap-1 md:col-span-2">
        <AdminPhoneField
          invalid={Boolean(phoneError)}
          onValueChange={(next) => {
            setPhone(next);
            setErrors((current) => ({ ...current, phone: "" }));
          }}
        />
        {phoneError ? <span className="text-xs text-red-600">{phoneError}</span> : null}
      </span>
      <input name="position" maxLength={80} placeholder="Role" className={`${field} h-10`} />
      <select name="role" defaultValue="authorised_booker" className={`${field} h-10`}>
        <option value="authorised_booker">Authorised booker</option>
        <option value="company_admin">Company admin</option>
      </select>
      <button disabled={Boolean(phoneError)} className={`${btn.base} ${btn.secondary} ${btn.md} md:col-span-4 self-start`}>Send Account Setup Link</button>
    </ActionForm>
  );
}
