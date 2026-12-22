"use client";

import { useState } from "react";
import { ActionForm } from "../../../_components/action-feedback";
import { AdminPhoneField } from "../../../_components/admin-phone-field";
import { E164, kvkLiveError, maskKvk } from "@/lib/validation/partner-fields";

export function CorporateEditForm({
  id,
  companyName,
  kvk,
  status,
  bookerName,
  bookerRole,
  phone,
  copy,
}: {
  id: string;
  companyName: string;
  kvk: string;
  status: string;
  bookerName: string;
  bookerRole: string;
  phone: string;
  copy: {
    companyLegalName: string;
    dutchKvk: string;
    kvkPlaceholder: string;
    accountStatus: string;
    statusActive: string;
    statusSuspended: string;
    bookerName: string;
    bookerRoleTitle: string;
    roleExample: string;
    phone: string;
    save: string;
  };
}) {
  const [kvkValue, setKvkValue] = useState(maskKvk(kvk === "—" ? "" : kvk, "NL"));
  const [error, setError] = useState("");
  const [phoneError, setPhoneError] = useState("");
  const kvkError = error || kvkLiveError(kvkValue, "NL");
  return (
    <ActionForm
      action={async (formData) => {
        const issue = kvkLiveError(String(formData.get("kvk") ?? ""), "NL");
        if (issue) {
          setError(issue);
          return { error: issue };
        }
        const nextPhone = String(formData.get("phone") ?? "");
        if (!E164.test(nextPhone)) {
          const phoneIssue = "Enter the phone in international format, starting with + and the country code.";
          setPhoneError(phoneIssue);
          return { error: phoneIssue };
        }
        const response = await fetch(`/api/admin/corporate/${id}`, { method: "PATCH", body: formData });
        const result = await response.json().catch(() => ({ error: "Changes were not saved." })) as { error?: string };
        if (!response.ok) return { error: result.error ?? "Changes were not saved." };
        setError("");
        setPhoneError("");
        return { ok: true };
      }}
      success="Changes saved!"
      className="space-y-5 text-xs"
    >
      <input type="hidden" name="id" value={id} />
      <div>
        <label className="block font-medium text-zinc-700 mb-1">{copy.companyLegalName}</label>
        <input type="text" name="companyName" defaultValue={companyName} required maxLength={200} className="w-full bg-white border border-zinc-200 rounded-xl px-3.5 py-2.5 text-zinc-900 focus:outline-none focus:ring-2 focus:ring-black/5" />
      </div>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        <div>
          <label className="block font-medium text-zinc-700 mb-1">{copy.dutchKvk}</label>
          <input
            type="text"
            name="kvk"
            value={kvkValue}
            maxLength={8}
            inputMode="numeric"
            placeholder={copy.kvkPlaceholder}
            aria-invalid={Boolean(kvkError)}
            onChange={(event) => {
              setKvkValue(maskKvk(event.target.value, "NL"));
              setError("");
            }}
            className={`w-full bg-white border rounded-xl px-3.5 py-2.5 font-mono text-zinc-900 focus:outline-none focus:ring-2 focus:ring-black/5 ${kvkError ? "border-red-500" : "border-zinc-200"}`}
          />
          {kvkError ? <p className="mt-1 text-xs text-red-600">{kvkError}</p> : null}
        </div>
        <div>
          <label className="block font-medium text-zinc-700 mb-1">{copy.accountStatus}</label>
          <select name="status" defaultValue={status} className="w-full bg-white border border-zinc-200 rounded-xl px-3.5 py-2.5 text-zinc-900 focus:outline-none cursor-pointer">
            <option value="Active">{copy.statusActive}</option>
            <option value="Suspended">{copy.statusSuspended}</option>
          </select>
        </div>
      </div>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        <div>
          <label className="block font-medium text-zinc-700 mb-1">{copy.bookerName}</label>
          <input type="text" name="bookerName" defaultValue={bookerName} required maxLength={120} className="w-full bg-white border border-zinc-200 rounded-xl px-3.5 py-2.5 text-zinc-900 focus:outline-none focus:ring-2 focus:ring-black/5" />
        </div>
        <div>
          <label className="block font-medium text-zinc-700 mb-1">{copy.bookerRoleTitle}</label>
          <input type="text" name="bookerRole" defaultValue={bookerRole} maxLength={80} placeholder={copy.roleExample} className="w-full bg-white border border-zinc-200 rounded-xl px-3.5 py-2.5 text-zinc-900 focus:outline-none focus:ring-2 focus:ring-black/5" />
        </div>
      </div>
      <div>
        <label className="block font-medium text-zinc-700 mb-1">{copy.phone}</label>
        <AdminPhoneField stored={phone} required rounded="xl" invalid={Boolean(phoneError)} onValueChange={() => setPhoneError("")} />
        {phoneError ? <p className="mt-1 text-xs text-red-600">{phoneError}</p> : null}
      </div>
      <div className="pt-4 border-t border-zinc-100 flex items-center gap-3">
        <button type="submit" disabled={Boolean(kvkError)} className="bg-zinc-950 hover:bg-zinc-800 text-white font-semibold px-5 py-2.5 rounded-xl transition cursor-pointer text-xs disabled:opacity-50">
          {copy.save}
        </button>
      </div>
    </ActionForm>
  );
}
