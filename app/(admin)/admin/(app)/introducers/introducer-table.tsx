"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useMemo, useRef, useState, type ReactNode } from "react";
import { composeDialPhone, splitDialPhone } from "@/lib/phone";
import { phoneLiveError } from "@/lib/validation/partner-fields";
import { AdminPhoneField } from "../../_components/admin-phone-field";
import { useFormStatus } from "react-dom";
import { commissionBasisPoints, COMMISSION_SCHEDULE_BP, anniversary, formatRate } from "@/lib/admin/commission";
import { fillTemplate } from "@/lib/admin/template-tags";
import { AdminModal } from "../../_components/admin-modal";
import { ActionForm } from "../../_components/action-feedback";
import { MailIcon, PhoneIcon, PlusIcon, SearchIcon, UsersIcon } from "../../_components/icons";
import { LIST_PAGE_SIZE, PaginatedList } from "../../_components/list-pagination";
import { btn, Card, EmptyState, field, fieldLabel, PageHeader } from "../../_components/ui";
import { deleteIntroducer, emailIntroducer, saveIntroducer } from "./actions";

export type IntroducerView = {
  id: string;
  name: string;
  email: string | null;
  phone: string | null;
  company: string | null;
  notes: string | null;
  /** YYYY-MM-DD: the commission schedule counts tenure years from here */
  startDate: string;
  /** Today's rate, e.g. "2.5%", and the tenure year it belongs to */
  rate: string;
  tenureYear: number;
  /** "2% from 27 Nov 2027", or null once the rate is locked at 0.5% */
  nextChange: string | null;
  active: boolean;
  partners: { id: string; name: string }[];
  monthNet: string;
  monthCommission: string;
  monthCommissionCents: number;
  monthNetCents: number;
  /** "November 2026": this month */
  monthLabel: string;
  /** This calendar year so far */
  yearCommission: string;
  /** The last 12 months, newest first: the live figure, and what was sent in the invoice request if one was */
  history: HistoryMonth[];
  notified: string | null;
};

export type HistoryMonth = {
  month: string;
  label: string;
  net: string;
  commission: string;
  commissionCents: number;
  sent: { commission: string; at: string; differs: boolean } | null;
};

/** A non-archived corporate partner that can be linked to an introducer. */
export type PartnerOption = {
  id: string;
  company: string | null;
  name: string;
  email: string;
  introducerId: string | null;
};

const compact = "inline-flex items-center justify-center gap-1.5 whitespace-nowrap rounded-md px-2.5 h-8 text-xs font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-50";
const NOTES_MAX = 500;

export function IntroducerBoard({
  rows,
  partners,
  subjectTemplate,
  bodyTemplate,
}: {
  rows: IntroducerView[];
  partners: PartnerOption[];
  subjectTemplate: string;
  bodyTemplate: string;
}) {
  // `key` changes on every open, so the form always starts from the latest saved values.
  const router = useRouter();
  const [items, setItems] = useState(rows);
  const [editor, setEditor] = useState<{ key: number; row: IntroducerView | null } | null>(null);
  const [previewId, setPreviewId] = useState<string | null>(null);
  const [viewingId, setViewingId] = useState<string | null>(null);
  const editorSeq = useRef(1);
  const closeEditor = useCallback(() => setEditor(null), []);
  const open = (row: IntroducerView | null) => {
    if (row) router.push(`/admin/introducers/${row.id}`);
    else setEditor({ key: editorSeq.current++, row });
  };
  // Keep card positions fixed when a save refreshes the board: replace the edited row in place.
  const [rowSource, setRowSource] = useState(rows);
  if (rows !== rowSource) {
    setRowSource(rows);
    const incoming = new Map(rows.map((row) => [row.id, row]));
    const kept = items.flatMap((row) => {
      const next = incoming.get(row.id);
      return next ? [next] : [];
    });
    const seen = new Set(kept.map((row) => row.id));
    const added = rows.filter((row) => !seen.has(row.id));
    setItems(added.length === 0 && kept.length === items.length ? kept.map((row) => incoming.get(row.id)!) : [...kept, ...added]);
  }
  const names = useMemo(() => new Map(items.map((row) => [row.id, row.name])), [items]);
  const byId = useMemo(() => new Map(items.map((row) => [row.id, row])), [items]);
  // Look the open dialogs up on each render so a save or reload cannot leave them on the previous figures.
  const viewing = viewingId ? byId.get(viewingId) ?? null : null;
  const preview = previewId ? byId.get(previewId) ?? null : null;

  const addButton = (
    <Link href="/admin/introducers/new" className={`${btn.base} ${btn.primary} ${btn.lg}`}>
      <PlusIcon /> Add introducer
    </Link>
  );

  return (
    <>
      <PageHeader
        title="Introducers"
        description="People who introduce corporate partners. Commission follows each referred company's paid-in-full bookings and steps down on that company's anniversary."
        actions={
          <div className="flex flex-wrap gap-2">
            <Link href="/admin/introducers/invoices" className={`${btn.base} ${btn.secondary} ${btn.lg}`}>Invoices</Link>
            {addButton}
          </div>
        }
      />
      {items.length === 0 ? (
        <Card className="mt-6 overflow-hidden">
          <EmptyState
            icon={<UsersIcon />}
            title="No introducers yet"
            description="Add an introducer and link the corporate partners they brought in to start tracking their commission."
            action={addButton}
          />
        </Card>
      ) : (
        <div className="mt-6">
          <PaginatedList key={items.length} items={items} pageSize={LIST_PAGE_SIZE} always noun={items.length === 1 ? "introducer" : "introducers"}>
            {(slice) => (
              <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
                {slice.map((row) => (
                  <IntroducerRow key={row.id} row={row} onView={() => setViewingId(row.id)} onEdit={() => open(row)} onEmail={() => setPreviewId(row.id)} />
                ))}
              </div>
            )}
          </PaginatedList>
        </div>
      )}
      {editor ? <IntroducerDialog key={editor.key} row={editor.row} partners={partners} names={names} onClose={closeEditor} /> : null}
      {preview ? <InvoicePreview key={preview.id} row={preview} subjectTemplate={subjectTemplate} bodyTemplate={bodyTemplate} onClose={() => setPreviewId(null)} /> : null}
      {viewing ? (
        <IntroducerDetails
          key={viewing.id}
          row={viewing}
          onClose={() => setViewingId(null)}
          onEdit={() => {
            setViewingId(null);
            open(viewing);
          }}
          onEmail={() => {
            setViewingId(null);
            setPreviewId(viewing.id);
          }}
        />
      ) : null}
    </>
  );
}

const actionBtn = "inline-flex h-7 items-center justify-center gap-1 whitespace-nowrap rounded-md px-2 text-[11px] font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-50";

function IntroducerRow({ row, onView, onEdit, onEmail }: { row: IntroducerView; onView: () => void; onEdit: () => void; onEmail: () => void }) {
  const [confirming, setConfirming] = useState(false);
  return (
    <article className="flex flex-col gap-1.5 rounded-xl border border-zinc-200 bg-white px-3 py-2.5 shadow-sm">
        <header className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <h2 className="m-0 truncate text-sm font-semibold leading-5 text-zinc-950">{row.name}</h2>
          {row.company ? <p className="m-0 truncate text-[11px] leading-4 text-zinc-500">{row.company}</p> : null}
          <Link href={`/admin/introducers/${row.id}`} className="text-[11px] font-medium text-zinc-600 underline">Open record</Link>
        </div>
        {row.active ? (
          <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-emerald-50 px-2 py-0.5 text-[11px] font-medium leading-4 text-emerald-700 ring-1 ring-emerald-200 ring-inset">
            <span aria-hidden="true" className="size-1.5 rounded-full bg-emerald-500" />
            Active
          </span>
        ) : (
          <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-zinc-100 px-2 py-0.5 text-[11px] font-medium leading-4 text-zinc-600 ring-1 ring-zinc-200 ring-inset">
            <span aria-hidden="true" className="size-1.5 rounded-full bg-zinc-400" />
            Inactive
          </span>
        )}
      </header>
      <p className="m-0 flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-0.5 text-xs leading-4 text-zinc-700">
        {row.email ? (
          <a href={`mailto:${row.email}`} className="inline-flex min-w-0 items-center gap-1 truncate text-zinc-800 no-underline hover:text-zinc-950 hover:underline">
            <MailIcon size={12} className="shrink-0 text-zinc-400" />
            <span className="truncate">{row.email}</span>
          </a>
        ) : (
          <span className="text-zinc-400">No email</span>
        )}
        {row.phone ? (
          <a href={`tel:${row.phone.replace(/[^\d+]/g, "")}`} className="inline-flex items-center gap-1 text-zinc-600 no-underline hover:text-zinc-950 hover:underline">
            <PhoneIcon size={12} className="shrink-0 text-zinc-400" />
            {row.phone}
          </a>
        ) : null}
      </p>
      <div className="flex min-w-0 flex-wrap items-center gap-1 text-xs leading-4">
        <span className="text-zinc-500">Partners:</span>
        {row.partners.length === 0 ? (
          <span className="text-zinc-400">None</span>
        ) : (
          <ul className="m-0 flex list-none flex-wrap gap-1 p-0">
            {row.partners.map((partner) => (
              <li key={partner.id}>
                <Link href={`/admin/corporate?partner=${partner.id}`} className="inline-flex rounded-full bg-zinc-100 px-2 py-0.5 text-[11px] font-medium leading-4 text-zinc-900 no-underline hover:bg-zinc-200">
                  {partner.name}
                </Link>
              </li>
            ))}
          </ul>
        )}
      </div>
      <p className="m-0 text-xs leading-4 text-zinc-600">
        <span className="font-semibold tabular-nums text-zinc-950">{row.monthCommission}</span>
        <span> · {row.monthNet} net ex. VAT · {row.yearCommission} this year · {row.rate}</span>
      </p>
      {confirming ? (
        <ActionForm action={deleteIntroducer} tone="delete" success="Introducer removed!" className="flex flex-wrap items-center gap-1.5">
          <input type="hidden" name="id" value={row.id} />
          <span className="min-w-0 flex-1 truncate text-[11px] text-zinc-600">Remove {row.name}?</span>
          <button type="button" onClick={() => setConfirming(false)} className={`${actionBtn} border border-zinc-200 bg-white text-zinc-800 hover:bg-zinc-50`}>
            Cancel
          </button>
          <RemoveButton />
        </ActionForm>
      ) : (
        <div className="flex flex-wrap items-center gap-1">
          <button type="button" onClick={onView} className={`${actionBtn} border border-zinc-200 bg-white text-zinc-800 shadow-sm hover:border-zinc-300 hover:bg-zinc-50`}>
            View
          </button>
          <button type="button" onClick={onEdit} className={`${actionBtn} border border-zinc-200 bg-white text-zinc-800 shadow-sm hover:border-zinc-300 hover:bg-zinc-50`}>
            Edit
          </button>
          <button
            type="button"
            disabled={!row.email}
            title={row.email ? (row.notified ? `Invoice request sent ${row.notified}` : undefined) : "Add an email address first"}
            onClick={onEmail}
            className={`${actionBtn} border border-zinc-200 bg-white text-zinc-800 shadow-sm hover:border-zinc-300 hover:bg-zinc-50`}
          >
            Email Invoice
          </button>
          <button type="button" onClick={() => setConfirming(true)} aria-label={`Remove ${row.name}`} className={`${actionBtn} text-red-700 ring-1 ring-red-200 ring-inset hover:bg-red-50`}>
            Remove
          </button>
        </div>
      )}
    </article>
  );
}

function RemoveButton() {
  const { pending } = useFormStatus();
  return (
    <button disabled={pending} className={`${actionBtn} bg-red-600 text-white hover:bg-red-700`}>
      {pending ? "Removing…" : "Remove"}
    </button>
  );
}

function SaveButton({ label }: { label: string }) {
  const { pending } = useFormStatus();
  return (
    <button disabled={pending} className={`${btn.base} ${btn.primary} ${btn.lg}`}>
      {pending ? "Saving…" : label}
    </button>
  );
}

function partnerLabel(partner: PartnerOption) {
  return partner.company || partner.name;
}

/** Add or edit form. Every field is controlled, so a server error never wipes what was typed. */
function IntroducerDialog({
  row,
  partners,
  names,
  onClose,
}: {
  row: IntroducerView | null;
  partners: PartnerOption[];
  names: Map<string, string>;
  onClose: () => void;
}) {
  const editing = row !== null;
  const [name, setName] = useState(row?.name ?? "");
  const [company, setCompany] = useState(row?.company ?? "");
  const [email, setEmail] = useState(row?.email ?? "");
  const storedPhone = splitDialPhone(row?.phone ?? "");
  const [phone, setPhone] = useState(composeDialPhone(storedPhone.dialCode, storedPhone.local));
  const [startDate, setStartDate] = useState(row?.startDate ?? todayIso());
  const [notes, setNotes] = useState(row?.notes ?? "");
  const [active, setActive] = useState(row?.active ?? true);
  // Only partners that can be shown here: an archived partner stays linked and is left alone on save.
  const [selected, setSelected] = useState<Set<string>>(() => {
    const linkable = new Set(partners.map((partner) => partner.id));
    return new Set((row?.partners ?? []).map((partner) => partner.id).filter((id) => linkable.has(id)));
  });
  // What was ticked when the dialog opened: the save changes only what was ticked or unticked here, never a link made meanwhile
  const [initial] = useState(() => [...selected]);
  const [query, setQuery] = useState("");

  const visible = useMemo(() => {
    const needle = query.trim().toLowerCase();
    if (!needle) return partners;
    return partners.filter((partner) => [partner.company ?? "", partner.name, partner.email].some((value) => value.toLowerCase().includes(needle)));
  }, [partners, query]);

  const toggle = (id: string) =>
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  return (
    <AdminModal
      isOpen
      onClose={onClose}
      title={editing ? `Edit ${row.name}` : "Add introducer"}
      subtitle={editing ? "Update their details and the corporate partners they introduced." : "Their details, commission and the corporate partners they introduced."}
    >
      <ActionForm action={saveIntroducer} success={editing ? "Introducer saved!" : "Introducer added!"} onDone={onClose} className="grid gap-4">
        {editing ? <input type="hidden" name="id" value={row.id} /> : null}
        {/* The modal centres without scrolling, so the fields scroll inside it and it never outgrows the screen. */}
        <div className="-m-1 grid max-h-[calc(100dvh-13rem)] gap-4 overflow-y-auto p-1">
          <div className="grid gap-4 sm:grid-cols-2">
            <label className="flex min-w-0 flex-col gap-1.5">
              <span className={fieldLabel}>
                Full name <span className="text-red-600">*</span>
              </span>
              <input name="name" required minLength={2} maxLength={120} autoComplete="off" value={name} onChange={(event) => setName(event.target.value)} className={`${field} h-10`} />
            </label>
            <label className="flex min-w-0 flex-col gap-1.5">
              <span className={fieldLabel}>
                Company <span className="font-normal text-zinc-400">(optional)</span>
              </span>
              <input name="company" maxLength={120} autoComplete="off" value={company} onChange={(event) => setCompany(event.target.value)} className={`${field} h-10`} />
            </label>
            <label className="flex min-w-0 flex-col gap-1.5">
              <span className={fieldLabel}>
                Email <span className="text-red-600">*</span>
              </span>
              <input name="email" type="email" required maxLength={254} autoComplete="off" placeholder="name@company.com" value={email} onChange={(event) => setEmail(event.target.value)} className={`${field} h-10`} />
            </label>
            <label className="flex min-w-0 flex-col gap-1.5">
              <span className={fieldLabel}>
                Phone <span className="font-normal text-zinc-400">(optional)</span>
              </span>
              <AdminPhoneField stored={row?.phone ?? ""} invalid={Boolean(phoneLiveError(phone))} onValueChange={setPhone} />
              {phoneLiveError(phone) ? <span className="text-xs text-red-600">{phoneLiveError(phone)}</span> : null}
            </label>
            <label className="flex min-w-0 flex-col gap-1.5">
              <span className={fieldLabel}>
                Start date <span className="text-red-600">*</span>
              </span>
              <input name="startDate" type="date" required value={startDate} onChange={(event) => setStartDate(event.target.value)} className={`${field} h-10`} />
              <span className="text-xs text-zinc-500">Commission counts tenure years from this date.</span>
            </label>
            {editing ? (
              <label className="flex h-10 items-center gap-2.5 self-start rounded-lg border border-zinc-200 px-3 text-sm text-zinc-800 sm:mt-[1.6rem]">
                <input type="checkbox" name="active" checked={active} onChange={(event) => setActive(event.target.checked)} className="size-4 accent-zinc-900" />
                Active
              </label>
            ) : (
              <input type="hidden" name="active" value="on" />
            )}
          </div>

          <CommissionSchedule startDate={startDate} />

          <label className="flex flex-col gap-1.5">
            <span className="flex items-baseline justify-between">
              <span className={fieldLabel}>
                Notes <span className="font-normal text-zinc-400">(optional)</span>
              </span>
              <span className={`text-xs tabular-nums ${notes.length > NOTES_MAX ? "text-red-600" : "text-zinc-400"}`}>
                {notes.length}/{NOTES_MAX}
              </span>
            </span>
            <textarea name="notes" rows={2} maxLength={NOTES_MAX} value={notes} onChange={(event) => setNotes(event.target.value)} className={`${field} resize-y py-2 leading-5`} />
          </label>

          <fieldset className="m-0 flex min-w-0 flex-col gap-1.5 border-0 p-0">
            <legend className="mb-1.5 flex w-full items-baseline justify-between p-0">
              <span className={fieldLabel}>Corporate partners</span>
              <span className="text-xs text-zinc-500">{selected.size} selected</span>
            </legend>
            {[...selected].map((id) => (
              <input key={id} type="hidden" name="partner" value={id} />
            ))}
            {initial.map((id) => (
              <input key={`was-${id}`} type="hidden" name="partnerWas" value={id} />
            ))}
            {partners.length === 0 ? (
              <p className="m-0 rounded-lg border border-dashed border-zinc-200 px-3 py-4 text-center text-sm text-zinc-500">There are no corporate partners yet.</p>
            ) : (
              <div className="overflow-hidden rounded-lg border border-zinc-200">
                {partners.length > 5 ? (
                  <div className="relative border-b border-zinc-100">
                    <SearchIcon size={14} className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-zinc-400" />
                    <input
                      type="search"
                      value={query}
                      onChange={(event) => setQuery(event.target.value)}
                      onKeyDown={(event) => {
                        if (event.key === "Enter") event.preventDefault();
                      }}
                      placeholder="Search partners"
                      aria-label="Search corporate partners"
                      className="h-10 w-full border-0 bg-transparent pr-3 pl-8 text-sm text-zinc-900 outline-none placeholder:text-zinc-400"
                    />
                  </div>
                ) : null}
                <ul className="m-0 max-h-44 list-none overflow-y-auto p-0">
                  {visible.length === 0 ? <li className="px-3 py-3 text-sm text-zinc-500">No partners match.</li> : null}
                  {visible.map((partner) => {
                    const checked = selected.has(partner.id);
                    const otherOwner = partner.introducerId && partner.introducerId !== row?.id ? names.get(partner.introducerId) ?? "another introducer" : null;
                    return (
                      <li key={partner.id} className="border-b border-zinc-100 last:border-0">
                        <label className={`flex cursor-pointer items-start gap-3 px-3 py-2.5 hover:bg-zinc-50 ${checked ? "bg-zinc-50" : ""}`}>
                          <input type="checkbox" checked={checked} onChange={() => toggle(partner.id)} className="mt-0.5 size-4 shrink-0 accent-zinc-900" />
                          <span className="min-w-0 flex-1">
                            <span className="block truncate text-sm font-medium text-zinc-900">{partnerLabel(partner)}</span>
                            <span className="block truncate text-xs text-zinc-500">{partner.company ? partner.name : partner.email}</span>
                            {otherOwner ? (
                              <span className={`mt-1 block text-xs ${checked ? "text-amber-700" : "text-zinc-400"}`}>
                                {checked ? `Moves from ${otherOwner} on save` : `Linked to ${otherOwner}`}
                              </span>
                            ) : null}
                          </span>
                        </label>
                      </li>
                    );
                  })}
                </ul>
              </div>
            )}
          </fieldset>
        </div>

        <div className="flex justify-end gap-2 border-t border-zinc-100 pt-4">
          <button type="button" onClick={onClose} className={`${btn.base} ${btn.secondary} ${btn.lg}`}>
            Cancel
          </button>
          <SaveButton label={editing ? "Save changes" : "Add introducer"} />
        </div>
      </ActionForm>
    </AdminModal>
  );
}

/**
 * The invoice request for one month: last month by default, because commission is invoiced the month after (the client,
 * 28 Nov 2026). The text is filled from the server's figures for the chosen month; the server works them out again on send.
 */
function InvoicePreview({ row, subjectTemplate, bodyTemplate, onClose }: { row: IntroducerView; subjectTemplate: string; bodyTemplate: string; onClose: () => void }) {
  const [month, setMonth] = useState(row.history[1]?.month ?? row.history[0].month);
  const chosen = row.history.find((h) => h.month === month) ?? row.history[0];
  const fill = (template: string) =>
    fillTemplate(template, { amount: chosen.commission, name: row.name, introducerName: row.name, monthYear: chosen.label, commission: chosen.commission, netTotal: chosen.net });
  return (
    <div className="fixed inset-0 z-50 grid place-items-center bg-zinc-950/40 p-4" role="presentation" onClick={onClose}>
      <ActionForm
        // A new month refills the text
        key={month}
        action={emailIntroducer}
        tone="email"
        success="Invoice request email sent!"
        inline="Sent!"
        onDone={onClose}
        role="dialog"
        aria-modal="true"
        aria-labelledby="invoice-request-title"
        className="grid w-full max-w-lg gap-3 rounded-xl bg-white p-5 shadow-card"
        onClick={(event) => event.stopPropagation()}
      >
        <h2 id="invoice-request-title" className="m-0 text-base font-semibold text-zinc-950">Email invoice request</h2>
        <p className="m-0 text-sm text-zinc-600">To {row.email}. bookkeeper@ecramexecs.com is copied.</p>
        <input type="hidden" name="id" value={row.id} />
        <input type="hidden" name="expectedCents" value={chosen.commissionCents} />
        <label className="text-xs font-medium text-zinc-700">
          Month
          <select name="month" value={month} onChange={(event) => setMonth(event.target.value)} className={`${field} mt-1 h-10`}>
            {row.history.map((h) => (
              <option key={h.month} value={h.month}>
                {h.label}: {h.commission}
                {h.sent ? " (requested)" : ""}
              </option>
            ))}
          </select>
        </label>
        {chosen.sent ? <p className="m-0 text-xs text-amber-800">A request for {chosen.label} was already sent on {chosen.sent.at} ({chosen.sent.commission}).</p> : null}
        <label className="text-xs font-medium text-zinc-700">
          Subject
          <input name="subject" required maxLength={200} defaultValue={fill(subjectTemplate)} className={`${field} mt-1 h-10`} />
        </label>
        <label className="text-xs font-medium text-zinc-700">
          Message
          <textarea name="body" required rows={6} maxLength={4000} defaultValue={fill(bodyTemplate)} className={`${field} mt-1 py-2`} />
        </label>
        <div className="flex flex-wrap justify-end gap-2">
          <button type="button" onClick={onClose} className={`${compact} ${btn.ghost}`}>Cancel</button>
          <button className={`${compact} ${btn.primary}`}>Send invoice request</button>
        </div>
      </ActionForm>
    </div>
  );
}

/** Everything about an introducer, read-only, so nothing can be changed by mistake (the client, 28 Nov 2026). */
function IntroducerDetails({
  row,
  onClose,
  onEdit,
  onEmail,
}: {
  row: IntroducerView;
  onClose: () => void;
  onEdit: () => void;
  onEmail: () => void;
}) {
  const [confirming, setConfirming] = useState(false);
  const rateNow = "Set per referred company";
  const fact = (label: string, value: ReactNode) => (
    <div className="min-w-0">
      <dt className="text-[11px] font-medium tracking-wide text-zinc-400 uppercase">{label}</dt>
      <dd className="m-0 mt-1 text-sm leading-5 text-zinc-900">{value}</dd>
    </div>
  );
  return (
    <AdminModal
      isOpen
      onClose={onClose}
      title={row.name}
      subtitle={row.company ?? undefined}
      size="lg"
      scroll
      footer={
        confirming ? (
          <ActionForm action={deleteIntroducer} tone="delete" success="Introducer removed!" className="flex flex-wrap items-center justify-end gap-1.5">
            <input type="hidden" name="id" value={row.id} />
            <span className="min-w-0 flex-1 truncate text-xs text-zinc-600">Remove {row.name}?</span>
            <button type="button" onClick={() => setConfirming(false)} className={`${actionBtn} border border-zinc-200 bg-white text-zinc-800 hover:bg-zinc-50`}>
              Cancel
            </button>
            <RemoveButton />
          </ActionForm>
        ) : (
          <div className="flex flex-wrap items-center justify-end gap-1">
            <button type="button" onClick={onEdit} className={`${actionBtn} border border-zinc-200 bg-white text-zinc-800 shadow-sm hover:border-zinc-300 hover:bg-zinc-50`}>
              Edit
            </button>
            <button
              type="button"
              disabled={!row.email}
              title={row.email ? (row.notified ? `Invoice request sent ${row.notified}` : undefined) : "Add an email address first"}
              onClick={onEmail}
              className={`${actionBtn} border border-zinc-200 bg-white text-zinc-800 shadow-sm hover:border-zinc-300 hover:bg-zinc-50`}
            >
              Email Invoice
            </button>
            <button type="button" onClick={() => setConfirming(true)} aria-label={`Remove ${row.name}`} className={`${actionBtn} text-red-700 ring-1 ring-red-200 ring-inset hover:bg-red-50`}>
              Remove
            </button>
          </div>
        )
      }
    >
      <div className="grid gap-4">
        <dl className="m-0 grid grid-cols-1 gap-3 sm:grid-cols-3">
          {fact("Rate now", rateNow)}
          {fact("Next change", row.nextChange ?? "—")}
          {fact("This year", <span className="font-semibold tabular-nums">{row.yearCommission}</span>)}
        </dl>
        <div className="min-w-0">
          <p className="m-0 text-[11px] font-medium tracking-wide text-zinc-400 uppercase">Linked corporate partners</p>
          {row.partners.length === 0 ? (
            <p className="m-0 mt-1 text-sm text-zinc-500">None yet</p>
          ) : (
            <ul className="m-0 mt-1.5 flex list-none flex-wrap gap-1 p-0">
              {row.partners.map((partner) => (
                <li key={partner.id}>
                  <Link href={`/admin/corporate?partner=${partner.id}`} className="inline-flex rounded-full bg-zinc-100 px-2 py-0.5 text-[11px] font-medium leading-4 text-zinc-900 no-underline hover:bg-zinc-200">
                    {partner.name}
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </div>
        <dl className="m-0 grid grid-cols-2 gap-3 border-t border-zinc-100 pt-3 sm:grid-cols-4">
          {fact("Email", row.email ?? "—")}
          {fact("Phone", row.phone ?? "—")}
          {fact("Status", row.active ? "Active" : "Inactive")}
          {fact("Started", shortDate(row.startDate))}
        </dl>
        {row.notes ? <p className="m-0 whitespace-pre-wrap rounded-lg bg-zinc-50 px-3 py-2 text-sm leading-5 text-zinc-700">{row.notes}</p> : null}
        <CommissionSchedule startDate={row.startDate} />
        <div>
          <p className="m-0 text-[13px] font-semibold text-zinc-950">Commission by month</p>
          <p className="m-0 mt-0.5 text-xs leading-4 text-zinc-500">Net payments of their partners, ex. VAT. Paid to the introducer mid the following month.</p>
          <div className="mt-2 overflow-x-auto rounded-lg border border-zinc-200">
            <table className="w-full min-w-[32rem] border-collapse text-left text-[13px]">
              <thead className="bg-zinc-50 text-[11px] tracking-wide text-zinc-500 uppercase">
                <tr>
                  <th className="px-3 py-2 font-medium">Month</th>
                  <th className="px-3 py-2 text-right font-medium">Net</th>
                  <th className="px-3 py-2 text-right font-medium">Commission</th>
                  <th className="px-3 py-2 font-medium">Invoice request</th>
                </tr>
              </thead>
              <tbody>
                {row.history.map((h) => (
                  <tr key={h.month} className="border-t border-zinc-100">
                    <td className="whitespace-nowrap px-3 py-2 text-zinc-900">{h.label}</td>
                    <td className="whitespace-nowrap px-3 py-2 text-right tabular-nums text-zinc-600">{h.net}</td>
                    <td className="whitespace-nowrap px-3 py-2 text-right font-medium tabular-nums text-zinc-950">{h.commission}</td>
                    <td className="px-3 py-2 text-zinc-600">
                      {h.sent ? (
                        <>
                          Sent {h.sent.at}
                          {h.sent.differs ? <span className="mt-0.5 block text-xs text-amber-800">Sent for {h.sent.commission}; now {h.commission}</span> : null}
                        </>
                      ) : (
                        <span className="text-zinc-400">—</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </AdminModal>
  );
}

const SHORT_DATE = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
const shortDate = (iso: string) => SHORT_DATE.format(new Date(`${iso}T00:00:00Z`));

/** Today as YYYY-MM-DD in the Netherlands, for a new introducer's start date. */
function todayIso() {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Amsterdam" }).format(new Date());
}

/** The tenure schedule for the chosen start date, with the year that applies today marked. */
function CommissionSchedule({ startDate }: { startDate: string }) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(startDate)) return null;
  const today = todayIso();
  const nowBp = commissionBasisPoints(startDate, today);
  return (
    <div className="rounded-lg border border-zinc-200 bg-zinc-50/60 px-3 py-2.5">
      <p className="m-0 text-[13px] font-medium text-zinc-900">Commission on net payments, by tenure year</p>
      <ol className="m-0 mt-1.5 grid list-none gap-1 p-0 text-xs text-zinc-600 sm:grid-cols-2">
        {COMMISSION_SCHEDULE_BP.map((bp, i) => {
          const from = anniversary(startDate, i);
          const last = i === COMMISSION_SCHEDULE_BP.length - 1;
          const current = nowBp > 0 && (last ? today >= from : today >= from && today < anniversary(startDate, i + 1));
          return (
            <li key={bp} className={current ? "font-semibold text-zinc-950" : ""}>
              Year {i + 1}
              {last ? "+" : ""}: {formatRate(bp)} from {shortDate(from)}
              {current ? " (now)" : ""}
            </li>
          );
        })}
      </ol>
    </div>
  );
}
