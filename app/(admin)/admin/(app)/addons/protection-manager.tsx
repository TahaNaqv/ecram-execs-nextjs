"use client";

import { useState } from "react";
import { ActionForm } from "../../_components/action-feedback";
import { AdminModal } from "../../_components/admin-modal";
import { MailIcon, NoteIcon, PhoneIcon, PlusIcon, TrashIcon, UsersIcon } from "../../_components/icons";
import { btn, Card, CardHeader, EmptyState, field, fieldLabel } from "../../_components/ui";
import { LIMITS, PHONE_HINT, PHONE_PATTERN } from "./addon-rules";
import { PendingSubmit } from "./pending-submit";
import { addProtectionCompany, deleteProtectionCompany, updateProtectionCompany } from "./protection-actions";

export type CompanyRow = { id: string; name: string; contactName: string | null; email: string | null; phone: string | null; notes: string | null; bookings: number };

const input = `${field} h-10 py-2 leading-5`;
const textarea = `${field} min-h-24 resize-y py-2.5 leading-6`;
const primary = `${btn.base} ${btn.primary} ${btn.lg} disabled:cursor-progress disabled:opacity-70`;
const secondary = `${btn.base} ${btn.secondary} ${btn.lg}`;
const chip = "inline-flex items-center rounded-full bg-zinc-100 px-2 py-0.5 text-[11px] font-medium text-zinc-700 ring-1 ring-inset ring-zinc-200";

function Field({ label, hint, htmlFor, children }: { label: string; hint?: string; htmlFor: string; children: React.ReactNode }) {
  return (
    <div className="grid gap-1.5">
      <label htmlFor={htmlFor} className={fieldLabel}>{label}</label>
      {children}
      {hint && <p className="m-0 text-xs text-zinc-500">{hint}</p>}
    </div>
  );
}

/**
 * The companies that provide close protection (the client, 28 Nov 2026). One is put on a booking from the booking page's
 * close protection section. Shown only to staff who can approve bookings.
 */
export function ProtectionCompaniesCard({ companies }: { companies: CompanyRow[] }) {
  const [modal, setModal] = useState<{ kind: "add" } | { kind: "edit" | "remove"; company: CompanyRow } | null>(null);
  const close = () => setModal(null);
  const addButton = (
    <button type="button" onClick={() => setModal({ kind: "add" })} className={`${btn.base} ${btn.primary} ${btn.md}`}>
      <PlusIcon size={15} /> Add company
    </button>
  );
  return (
    <Card className="mt-6 overflow-hidden">
      <CardHeader title="Close protection companies" description="Who protects the guests. Put one on a booking in its close protection section." actions={addButton} />
      {companies.length === 0 ? (
        <EmptyState icon={<UsersIcon size={18} />} title="No companies yet" description="Add the companies you book close protection from." />
      ) : (
        <ul className="m-0 list-none p-0">
          {companies.map((company) => (
            <li key={company.id} className="flex flex-col gap-3 border-b border-zinc-100 px-5 py-4 last:border-0 sm:flex-row sm:items-center sm:justify-between">
              <div className="min-w-0">
                <p className="m-0 flex flex-wrap items-center gap-2 text-sm font-medium text-zinc-950">
                  <span className="truncate">{company.name}</span>
                  {company.contactName ? <span className="text-[13px] font-normal text-zinc-500">{company.contactName}</span> : null}
                  <span className={chip}>{company.bookings === 1 ? "1 upcoming booking" : `${company.bookings} upcoming bookings`}</span>
                </p>
                <div className="mt-1 flex flex-wrap gap-x-4 gap-y-1 text-[13px] text-zinc-500">
                  {company.email && <span className="inline-flex min-w-0 items-center gap-1.5"><MailIcon size={13} /><span className="truncate">{company.email}</span></span>}
                  {company.phone && <span className="inline-flex items-center gap-1.5"><PhoneIcon size={13} />{company.phone}</span>}
                  {company.notes && <span className="inline-flex min-w-0 max-w-full items-center gap-1.5"><NoteIcon size={13} className="shrink-0" /><span className="truncate">{company.notes}</span></span>}
                  {!company.email && !company.phone && !company.notes && <span>No contact details</span>}
                </div>
              </div>
              <div className="flex shrink-0 gap-2">
                <button type="button" onClick={() => setModal({ kind: "edit", company })} className={`${btn.base} ${btn.secondary} ${btn.sm}`}>
                  Edit
                </button>
                <button type="button" onClick={() => setModal({ kind: "remove", company })} className={`${btn.base} ${btn.ghost} ${btn.sm} text-red-700 hover:bg-red-50 hover:text-red-800`}>
                  <TrashIcon size={14} /> Remove
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}

      <AdminModal isOpen={modal?.kind === "add"} onClose={close} title="Add close protection company">
        {modal?.kind === "add" && <CompanyForm onDone={close} />}
      </AdminModal>
      <AdminModal isOpen={modal?.kind === "edit"} onClose={close} title="Edit company" subtitle={modal?.kind === "edit" ? modal.company.name : undefined}>
        {modal?.kind === "edit" && <CompanyForm key={modal.company.id} company={modal.company} onDone={close} />}
      </AdminModal>
      <AdminModal isOpen={modal?.kind === "remove"} onClose={close} title="Remove company">
        {modal?.kind === "remove" && (
          <ActionForm action={deleteProtectionCompany} tone="delete" success="Company removed!" inline="" onDone={close} className="grid gap-4">
            <input type="hidden" name="id" value={modal.company.id} />
            <p className="m-0 text-sm text-zinc-700">
              Remove <span className="font-semibold text-zinc-950">{modal.company.name}</span>?
              {modal.company.bookings > 0 ? " The bookings it is on will show no company until you choose a new one." : " This cannot be undone."}
            </p>
            <div className="flex justify-end gap-2 border-t border-zinc-100 pt-4">
              <button type="button" onClick={close} className={secondary}>Cancel</button>
              <PendingSubmit label="Remove company" pendingLabel="Removing…" className={`${btn.base} ${btn.danger} ${btn.lg} disabled:cursor-progress disabled:opacity-70`} />
            </div>
          </ActionForm>
        )}
      </AdminModal>
    </Card>
  );
}

function CompanyForm({ company, onDone }: { company?: CompanyRow; onDone: () => void }) {
  // Controlled, so a refused save keeps what was typed (a form action resets uncontrolled fields)
  const [name, setName] = useState(company?.name ?? "");
  const [contactName, setContactName] = useState(company?.contactName ?? "");
  const [email, setEmail] = useState(company?.email ?? "");
  const [phone, setPhone] = useState(company?.phone ?? "");
  const [notes, setNotes] = useState(company?.notes ?? "");
  const id = company?.id ?? "new-company";
  return (
    <ActionForm action={company ? updateProtectionCompany : addProtectionCompany} success={company ? "Company updated!" : "Company added!"} inline="" onDone={onDone} className="grid gap-4">
      {company && <input type="hidden" name="id" value={company.id} />}
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Company name" htmlFor={`${id}-name`}>
          <input id={`${id}-name`} name="name" required minLength={LIMITS.nameMin} maxLength={LIMITS.nameMax} autoComplete="organization" value={name} onChange={(e) => setName(e.target.value)} className={input} />
        </Field>
        <Field label="Contact person (optional)" htmlFor={`${id}-contact`}>
          <input id={`${id}-contact`} name="contactName" maxLength={LIMITS.nameMax} value={contactName} onChange={(e) => setContactName(e.target.value)} className={input} />
        </Field>
        <Field label="Email (optional)" htmlFor={`${id}-email`}>
          <input id={`${id}-email`} name="email" type="email" maxLength={LIMITS.emailMax} autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} className={input} />
        </Field>
        <Field label="Phone (optional)" htmlFor={`${id}-phone`}>
          <input id={`${id}-phone`} name="phone" type="tel" inputMode="tel" pattern={PHONE_PATTERN} title={PHONE_HINT} maxLength={LIMITS.phoneMax} autoComplete="tel" value={phone} onChange={(e) => setPhone(e.target.value)} className={input} />
        </Field>
      </div>
      <Field label="Notes (optional)" htmlFor={`${id}-notes`} hint={`Up to ${LIMITS.notesMax} characters.`}>
        <textarea id={`${id}-notes`} name="notes" rows={3} maxLength={LIMITS.notesMax} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Licence number, rates, how much notice they need…" className={textarea} />
      </Field>
      <div className="flex justify-end gap-2 border-t border-zinc-100 pt-4">
        <button type="button" onClick={onDone} className={secondary}>Cancel</button>
        <PendingSubmit label={company ? "Save changes" : "Add company"} pendingLabel="Saving…" className={primary} />
      </div>
    </ActionForm>
  );
}
