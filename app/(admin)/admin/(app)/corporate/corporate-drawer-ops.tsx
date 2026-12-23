"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import type { CorporatePartnerRow } from "@/lib/admin/live-queries";
import type { Dictionary } from "@/lib/i18n/get-dictionary";
import { interpolate } from "@/lib/i18n/interpolate";
import { corporateUserSchema, fieldIssues, phoneLiveError } from "@/lib/validation/partner-fields";
import { AdminPhoneField } from "../../_components/admin-phone-field";
import { PdfFileInput } from "../../_components/pdf-file-input";
import { pushToast } from "../../_components/action-feedback";
import { refreshOnce } from "@/lib/nav/refresh-once";

type HubCopy = Dictionary["admin"]["corporate"]["hub"];

const field = "h-10 w-full rounded-lg border border-zinc-200 bg-white px-3 text-sm text-zinc-900 focus:outline-none focus:ring-2 focus:ring-black/5";
const invalid = "border-red-500";

const statusLabel = (status: CorporatePartnerRow["users"][number]["status"], copy: HubCopy) =>
  status === "active" ? copy.statusActive : status === "suspended" ? copy.statusSuspended : copy.statusInvited;

export function AgreementAndSetup({ partner, agreementLabel, viewLabel, setupLabel }: {
  partner: CorporatePartnerRow;
  agreementLabel: string;
  viewLabel: string;
  setupLabel: string;
}) {
  const router = useRouter();
  const [pdfError, setPdfError] = useState("");
  const [setupError, setSetupError] = useState("");
  return (
    <div className="mt-4 space-y-4">
      <div className="rounded-2xl border border-zinc-200 bg-zinc-50 p-5 text-xs">
        <h4 className="mb-3 text-sm font-bold text-zinc-950">{agreementLabel}</h4>
        {partner.agreementPdfUrl ? (
          <p className="mb-3 flex flex-wrap gap-3">
            <a className="text-sm underline" href={`/api/admin/corporate/agreement?id=${partner.id}`} target="_blank" rel="noreferrer">
              {viewLabel}
            </a>
            <a className="text-sm underline" href={`/api/admin/corporate/agreement?id=${partner.id}&download=1`}>
              Download
            </a>
          </p>
        ) : (
          <p className="mb-3 text-zinc-500">No agreement uploaded yet.</p>
        )}
        <form
          className="flex flex-wrap items-end gap-3"
          onSubmit={async (event) => {
            event.preventDefault();
            if (pdfError) return;
            const formData = new FormData(event.currentTarget);
            const file = formData.get("agreementPdf");
            if (!(file instanceof File) || file.size === 0) {
              setPdfError("Choose a PDF file.");
              return;
            }
            const response = await fetch(`/api/admin/corporate/${partner.id}/agreement`, { method: "POST", body: formData });
            const result = await response.json().catch(() => ({ error: "The agreement could not be saved." })) as { error?: string };
            if (!response.ok) {
              setPdfError(result.error ?? "The agreement could not be saved.");
              pushToast(result.error ?? "The agreement could not be saved.", false);
              return;
            }
            setPdfError("");
            pushToast("Agreement saved!");
            refreshOnce(router);
          }}
        >
          <input type="hidden" name="id" value={partner.id} />
          <PdfFileInput name="agreementPdf" required onIssue={setPdfError} />
          <button disabled={Boolean(pdfError)} className="rounded-lg bg-white px-4 py-2 text-xs font-semibold text-zinc-900 ring-1 ring-zinc-200 hover:bg-zinc-50 disabled:opacity-50">
            Upload agreement PDF
          </button>
        </form>
        {pdfError ? <p className="mt-2 text-xs text-red-600">{pdfError}</p> : null}
      </div>
      <form
        className="rounded-2xl border border-zinc-200 bg-zinc-50 p-5"
        onSubmit={async (event) => {
          event.preventDefault();
          const { sendPartnerSetupLink } = await import("./ops-actions");
          const result = await sendPartnerSetupLink(new FormData(event.currentTarget));
          if (result && "error" in result && result.error) {
            setSetupError(result.error);
            pushToast(result.error, false);
            return;
          }
          setSetupError("");
          pushToast("Setup link sent!");
        }}
      >
        <input type="hidden" name="contactId" value={partner.id} />
        <button className="rounded-lg bg-zinc-950 px-4 py-2 text-xs font-semibold text-white hover:bg-zinc-800">{setupLabel}</button>
        {setupError ? <p className="mt-2 text-xs text-red-600">{setupError}</p> : null}
      </form>
    </div>
  );
}

export function AuthorisedUsersPanel({ partner, copy }: { partner: CorporatePartnerRow; copy: HubCopy }) {
  const router = useRouter();
  const bookers = partner.users.filter((user) => user.role === "authorised_booker");
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [phone, setPhone] = useState("");
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState("");
  const [formKey, setFormKey] = useState(0);
  const phoneError = errors.phone || phoneLiveError(phone);

  const closeAdd = () => {
    setAdding(false);
    setName("");
    setEmail("");
    setPhone("");
    setErrors({});
    setFormError("");
    setFormKey((current) => current + 1);
  };

  const run = async (action: (formData: FormData) => Promise<unknown>, formData: FormData, success: string) => {
    const result = await action(formData) as { error?: string; fields?: Record<string, string> } | undefined;
    if (result && result.error) {
      pushToast(result.error, false);
      return result;
    }
    pushToast(success);
    refreshOnce(router);
    return result;
  };

  return (
    <div className="space-y-4">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h4 className="m-0 text-sm font-bold text-zinc-950">{copy.authorisedUsers}</h4>
          <p className="m-0 mt-0.5 text-[11px] text-zinc-500">{bookers.length === 1 ? copy.authorisedUsersCountOne : interpolate(copy.authorisedUsersCount, { count: bookers.length })}</p>
        </div>
        <button
          type="button"
          onClick={() => setAdding(true)}
          className="shrink-0 rounded-lg bg-zinc-950 px-3 py-2 text-xs font-semibold text-white hover:bg-zinc-800"
        >
          {copy.addAuthorisedUser}
        </button>
      </div>

      {adding ? (
        <form
          className="grid gap-2 rounded-2xl border border-zinc-200 bg-zinc-50 p-5"
          onSubmit={async (event) => {
            event.preventDefault();
            const formData = new FormData(event.currentTarget);
            formData.set("role", "authorised_booker");
            const parsed = corporateUserSchema.safeParse({ fullName: name, email, phone, role: "authorised_booker" });
            if (!phone) {
              setErrors({ phone: "Enter the phone number." });
              setFormError("Enter the phone number.");
              return;
            }
            if (!parsed.success) {
              setErrors(fieldIssues(parsed.error));
              setFormError(parsed.error.issues[0]?.message ?? "Check the highlighted fields.");
              return;
            }
            setErrors({});
            setFormError("");
            const { addAuthorisedUser } = await import("./ops-actions");
            const result = await addAuthorisedUser(formData);
            if (result && "error" in result && result.error) {
              if ("fields" in result && result.fields) setErrors(result.fields);
              setFormError(result.error);
              pushToast(result.error, false);
              return;
            }
            pushToast("Authorised user added and setup link sent!");
            closeAdd();
            refreshOnce(router);
          }}
        >
          <h4 className="m-0 text-sm font-bold text-zinc-950">{copy.addAuthorisedUserTitle}</h4>
          <input type="hidden" name="contactId" value={partner.id} />
          <input type="hidden" name="role" value="authorised_booker" />
          <input name="name" value={name} onChange={(event) => setName(event.target.value)} placeholder={copy.authorisedUserName} maxLength={120} className={`${field} ${errors.fullName ? invalid : ""}`} />
          {errors.fullName ? <p className="m-0 text-xs text-red-600">{errors.fullName}</p> : null}
          <input name="email" type="email" value={email} onChange={(event) => setEmail(event.target.value.trim().toLowerCase())} placeholder={copy.email} maxLength={255} className={`${field} ${errors.email ? invalid : ""}`} />
          {errors.email ? <p className="m-0 text-xs text-red-600">{errors.email}</p> : null}
          <AdminPhoneField key={formKey} required invalid={Boolean(phoneError)} onValueChange={(next) => { setPhone(next); setErrors((current) => ({ ...current, phone: "" })); }} />
          {phoneError ? <p className="m-0 text-xs text-red-600">{phoneError}</p> : null}
          {formError ? <p className="m-0 text-xs text-red-600">{formError}</p> : null}
          <div className="flex justify-end gap-2 pt-1">
            <button type="button" onClick={closeAdd} className="rounded-lg bg-zinc-200 px-4 py-2 text-xs font-semibold text-zinc-700 hover:bg-zinc-300">
              {copy.cancel}
            </button>
            <button disabled={Boolean(phoneError)} className="rounded-lg bg-zinc-950 px-4 py-2 text-xs font-semibold text-white disabled:opacity-50">
              {copy.addUser}
            </button>
          </div>
        </form>
      ) : null}

      <ul className="m-0 flex list-none flex-col gap-3 p-0">
        {bookers.length === 0 ? <li className="text-xs text-zinc-500">{copy.noAuthorisedUsers}</li> : null}
        {bookers.map((user) => (
          <li key={user.id} className="rounded-xl border border-zinc-200 bg-zinc-50 p-4 text-xs">
            <p className="m-0 font-semibold text-zinc-950">{user.name}</p>
            <p className="m-0 mt-1 text-zinc-600">{user.email}{user.phone ? ` · ${user.phone}` : ""}</p>
            <p className="m-0 mt-1 text-zinc-700">{statusLabel(user.status, copy)}</p>
            <div className="mt-3 flex flex-wrap gap-2">
              <form
                onSubmit={async (event) => {
                  event.preventDefault();
                  const { sendAuthorisedUserSetup } = await import("./ops-actions");
                  await run(sendAuthorisedUserSetup, new FormData(event.currentTarget), "Setup link sent!");
                }}
              >
                <input type="hidden" name="id" value={user.id} />
                <button className="rounded-lg bg-white px-3 py-1.5 text-[11px] font-semibold ring-1 ring-zinc-200">{copy.sendUserSetupLink}</button>
              </form>
              <form
                onSubmit={async (event) => {
                  event.preventDefault();
                  const { setAuthorisedUserActive } = await import("./ops-actions");
                  await run(setAuthorisedUserActive, new FormData(event.currentTarget), user.status === "suspended" ? "User restored." : "User suspended.");
                }}
              >
                <input type="hidden" name="id" value={user.id} />
                <input type="hidden" name="active" value={user.status === "suspended" ? "1" : "0"} />
                <button className="rounded-lg bg-white px-3 py-1.5 text-[11px] font-semibold ring-1 ring-zinc-200">
                  {user.status === "suspended" ? copy.reactivateUser : copy.suspendUser}
                </button>
              </form>
              <form
                onSubmit={async (event) => {
                  event.preventDefault();
                  const { removeAuthorisedUser } = await import("./ops-actions");
                  await run(removeAuthorisedUser, new FormData(event.currentTarget), "User removed.");
                }}
              >
                <input type="hidden" name="id" value={user.id} />
                <button className="rounded-lg px-3 py-1.5 text-[11px] font-semibold text-rose-700">{copy.removeUser}</button>
              </form>
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}
