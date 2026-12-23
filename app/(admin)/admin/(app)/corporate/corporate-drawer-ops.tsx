"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import type { CorporatePartnerRow } from "@/lib/admin/live-queries";
import { corporateUserSchema, fieldIssues, phoneLiveError } from "@/lib/validation/partner-fields";
import { AdminPhoneField } from "../../_components/admin-phone-field";
import { PdfFileInput } from "../../_components/pdf-file-input";
import { pushToast } from "../../_components/action-feedback";
import { refreshOnce } from "@/lib/nav/refresh-once";

const field = "h-10 w-full rounded-lg border border-zinc-200 bg-white px-3 text-sm text-zinc-900 focus:outline-none focus:ring-2 focus:ring-black/5";
const invalid = "border-red-500";

const roleLabel = (role: CorporatePartnerRow["users"][number]["role"]) =>
  role === "company_admin" ? "Main Account Manager" : "Authorised Booker";

const statusLabel = (status: CorporatePartnerRow["users"][number]["status"]) =>
  status === "active" ? "Active" : status === "suspended" ? "Suspended" : "Invited";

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

export function AuthorisedUsersPanel({ partner }: { partner: CorporatePartnerRow }) {
  const router = useRouter();
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [phone, setPhone] = useState("");
  const [role, setRole] = useState("authorised_booker");
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState("");
  const [formKey, setFormKey] = useState(0);
  const phoneError = errors.phone || phoneLiveError(phone);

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
      <ul className="m-0 flex list-none flex-col gap-3 p-0">
        {partner.users.length === 0 ? <li className="text-xs text-zinc-500">No authorised users yet.</li> : null}
        {partner.users.map((user) => (
          <li key={user.id} className="rounded-xl border border-zinc-200 bg-zinc-50 p-4 text-xs">
            <p className="m-0 font-semibold text-zinc-950">{user.name}</p>
            <p className="m-0 mt-1 text-zinc-600">{user.email}{user.phone ? ` · ${user.phone}` : ""}</p>
            <p className="m-0 mt-1 text-zinc-700">{roleLabel(user.role)} · {statusLabel(user.status)}</p>
            <div className="mt-3 flex flex-wrap gap-2">
              <form
                onSubmit={async (event) => {
                  event.preventDefault();
                  const { sendAuthorisedUserSetup } = await import("./ops-actions");
                  await run(sendAuthorisedUserSetup, new FormData(event.currentTarget), "Setup link sent!");
                }}
              >
                <input type="hidden" name="id" value={user.id} />
                <button className="rounded-lg bg-white px-3 py-1.5 text-[11px] font-semibold ring-1 ring-zinc-200">Send Setup Link</button>
              </form>
              <form
                onSubmit={async (event) => {
                  event.preventDefault();
                  const { setAuthorisedUserRole } = await import("./ops-actions");
                  await run(setAuthorisedUserRole, new FormData(event.currentTarget), "Role updated.");
                }}
                className="flex flex-wrap gap-2"
              >
                <input type="hidden" name="id" value={user.id} />
                <select name="role" defaultValue={user.role} className={`${field} h-8 min-w-0 flex-1`}>
                  <option value="company_admin">Main Account Manager</option>
                  <option value="authorised_booker">Authorised Booker</option>
                </select>
                <button className="whitespace-nowrap rounded-lg bg-white px-3 py-1.5 text-[11px] font-semibold ring-1 ring-zinc-200">Save role</button>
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
                  {user.status === "suspended" ? "Reactivate" : "Suspend"}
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
                <button className="rounded-lg px-3 py-1.5 text-[11px] font-semibold text-rose-700">Remove</button>
              </form>
            </div>
          </li>
        ))}
      </ul>

      <form
        className="grid gap-2 rounded-2xl border border-zinc-200 bg-zinc-50 p-5"
        onSubmit={async (event) => {
          event.preventDefault();
          const formData = new FormData(event.currentTarget);
          const parsed = corporateUserSchema.safeParse({ fullName: name, email, phone, role });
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
          setName("");
          setEmail("");
          setPhone("");
          setRole("authorised_booker");
          setFormKey((current) => current + 1);
          refreshOnce(router);
        }}
      >
        <h4 className="m-0 text-sm font-bold text-zinc-950">Add Authorised User</h4>
        <input type="hidden" name="contactId" value={partner.id} />
        <input name="name" value={name} onChange={(event) => setName(event.target.value)} placeholder="Full name" maxLength={120} className={`${field} ${errors.fullName ? invalid : ""}`} />
        {errors.fullName ? <p className="m-0 text-xs text-red-600">{errors.fullName}</p> : null}
        <input name="email" type="email" value={email} onChange={(event) => setEmail(event.target.value.trim().toLowerCase())} placeholder="Email" maxLength={255} className={`${field} ${errors.email ? invalid : ""}`} />
        {errors.email ? <p className="m-0 text-xs text-red-600">{errors.email}</p> : null}
        <AdminPhoneField key={formKey} required invalid={Boolean(phoneError)} onValueChange={(next) => { setPhone(next); setErrors((current) => ({ ...current, phone: "" })); }} />
        {phoneError ? <p className="m-0 text-xs text-red-600">{phoneError}</p> : null}
        <select name="role" value={role} onChange={(event) => setRole(event.target.value)} className={field}>
          <option value="authorised_booker">Authorised Booker</option>
          <option value="company_admin">Main Account Manager</option>
        </select>
        {formError ? <p className="m-0 text-xs text-red-600">{formError}</p> : null}
        <button disabled={Boolean(phoneError)} className="justify-self-start rounded-lg bg-zinc-950 px-4 py-2 text-xs font-semibold text-white disabled:opacity-50">
          Add Authorised User
        </button>
      </form>
    </div>
  );
}
