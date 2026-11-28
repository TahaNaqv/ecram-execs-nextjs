"use client";

import { useRef, useState, useTransition, type FormEvent } from "react";
import { toFriendly } from "@/lib/admin/template-tags";
import { interpolate } from "@/lib/i18n/interpolate";
import { pushToast } from "../../_components/action-feedback";
import { btn, field, fieldLabel } from "../../_components/ui";
import { deleteOwnTemplate, saveOwnTemplate } from "./actions";
import type { TemplateCopy } from "./template-form";

export type OwnTemplate = { id: string; name: string; subject: string; body: string };
type Copy = TemplateCopy & {
  ownTitle: string;
  ownNote: string;
  ownEmpty: string;
  newTemplate: string;
  name: string;
  message: string;
  create: string;
  cancel: string;
  delete: string;
  deleteConfirm: string;
};

/** The labels a template for a booking can use: the booking's own details. */
const TOKENS = ["reference", "name", "amount", "date"] as const;

function labelsOf(copy: Copy) {
  return {
    reference: copy.tagReference,
    name: copy.tagName,
    amount: copy.tagAmount,
    date: copy.tagDate,
    introducerName: copy.tagIntroducer,
    monthYear: copy.tagMonth,
    commission: copy.tagCommission,
    netTotal: copy.tagNet,
  };
}

/**
 * The team's own templates (the client, 28 Nov 2026): a name, a subject and a message with labels for the booking's
 * details. They are picked in a booking's reply box, where the labels are filled in.
 */
export function OwnTemplates({ templates, copy }: { templates: OwnTemplate[]; copy: Copy }) {
  const [editing, setEditing] = useState<string | null>(null);
  return (
    <div>
      <div className="flex items-start justify-between gap-4 border-b border-zinc-100 px-5 py-4">
        <div>
          <h2 className="m-0 text-sm font-semibold text-zinc-950">{copy.ownTitle}</h2>
          <p className="m-0 mt-0.5 text-xs text-zinc-500">{copy.ownNote}</p>
        </div>
        {editing !== "new" ? (
          <button type="button" onClick={() => setEditing("new")} className={`${btn.base} ${btn.primary} ${btn.md} shrink-0`}>
            {copy.newTemplate}
          </button>
        ) : null}
      </div>
      {editing === "new" ? (
        <div className="border-b border-zinc-100 bg-zinc-50/50 px-5 py-4">
          <OwnTemplateForm copy={copy} onDone={() => setEditing(null)} />
        </div>
      ) : null}
      {templates.length === 0 && editing !== "new" ? <p className="m-0 px-5 py-6 text-sm text-zinc-500">{copy.ownEmpty}</p> : null}
      <ul className="m-0 list-none divide-y divide-zinc-100 p-0">
        {templates.map((template) => (
          <li key={template.id}>
            {editing === template.id ? (
              <div className="bg-zinc-50/50 px-5 py-4">
                <OwnTemplateForm key={`${template.id}:${template.subject}:${template.body}`} template={template} copy={copy} onDone={() => setEditing(null)} />
              </div>
            ) : (
              <button type="button" onClick={() => setEditing(template.id)} className="flex w-full cursor-pointer flex-col items-start px-5 py-3.5 text-left hover:bg-zinc-50">
                <span className="text-sm font-semibold text-zinc-950">{template.name}</span>
                <span className="mt-0.5 block max-w-full truncate text-[13px] text-zinc-500">{toFriendly(template.subject, labelsOf(copy))}</span>
              </button>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}

function OwnTemplateForm({ template, copy, onDone }: { template?: OwnTemplate; copy: Copy; onDone: () => void }) {
  const labels = labelsOf(copy);
  // Controlled, so a refused save keeps what was typed
  const [name, setName] = useState(template?.name ?? "");
  const [subject, setSubject] = useState(() => toFriendly(template?.subject ?? "", labels));
  const [body, setBody] = useState(() => toFriendly(template?.body ?? "", labels));
  const [focus, setFocus] = useState<"subject" | "body">("body");
  const subjectRef = useRef<HTMLInputElement>(null);
  const bodyRef = useRef<HTMLTextAreaElement>(null);
  const [pending, start] = useTransition();

  function insert(label: string) {
    const token = `[${label}]`;
    const el = focus === "body" ? bodyRef.current : subjectRef.current;
    const current = focus === "body" ? body : subject;
    const from = el?.selectionStart ?? current.length;
    const to = el?.selectionEnd ?? from;
    const next = `${current.slice(0, from)}${token}${current.slice(to)}`;
    if (focus === "body") setBody(next);
    else setSubject(next);
    requestAnimationFrame(() => {
      el?.focus();
      el?.setSelectionRange(from + token.length, from + token.length);
    });
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    start(async () => {
      const result = await saveOwnTemplate(data);
      if (!result.ok) return pushToast(result.error, false);
      pushToast(copy.saved);
      onDone();
    });
  }

  function remove() {
    if (!template || !window.confirm(interpolate(copy.deleteConfirm, { name: template.name }))) return;
    const data = new FormData();
    data.set("id", template.id);
    start(async () => {
      const result = await deleteOwnTemplate(data);
      if (!result.ok) return pushToast(result.error, false);
      onDone();
    });
  }

  return (
    <form method="post" onSubmit={submit} className="flex flex-col gap-3">
      {template ? <input type="hidden" name="id" value={template.id} /> : null}
      <label className="flex flex-col gap-1.5">
        <span className={fieldLabel}>{copy.name}</span>
        <input name="name" required maxLength={80} value={name} onChange={(e) => setName(e.target.value)} className={`${field} h-10`} />
      </label>
      <div className="flex flex-col gap-2">
        <p className="m-0 text-[13px] text-zinc-500">{copy.tagsHint}</p>
        <div className="flex flex-wrap gap-2">
          {TOKENS.map((token) => (
            <button
              key={token}
              type="button"
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => insert(labels[token])}
              className="cursor-pointer rounded-full border border-zinc-200 bg-white px-3 py-1 text-[13px] font-medium text-zinc-800 hover:border-zinc-300"
            >
              [{labels[token]}]
            </button>
          ))}
        </div>
      </div>
      <label className="flex flex-col gap-1.5">
        <span className={fieldLabel}>{copy.subject}</span>
        <input ref={subjectRef} name="subject" required maxLength={200} value={subject} onChange={(e) => setSubject(e.target.value)} onFocus={() => setFocus("subject")} className={`${field} h-10`} />
      </label>
      <label className="flex flex-col gap-1.5">
        <span className={fieldLabel}>{copy.message}</span>
        <textarea ref={bodyRef} name="body" required rows={6} maxLength={2000} value={body} onChange={(e) => setBody(e.target.value)} onFocus={() => setFocus("body")} className={`${field} resize-y py-2.5 leading-relaxed`} />
      </label>
      <div className="flex flex-wrap items-center gap-2">
        <button disabled={pending} className={`${btn.base} ${btn.primary} ${btn.md}`}>{template ? copy.save : copy.create}</button>
        <button type="button" disabled={pending} onClick={onDone} className={`${btn.base} ${btn.secondary} ${btn.md}`}>{copy.cancel}</button>
        {template ? (
          <button type="button" disabled={pending} onClick={remove} className={`${btn.base} ${btn.ghost} ${btn.md} ml-auto text-red-700`}>
            {copy.delete}
          </button>
        ) : null}
      </div>
    </form>
  );
}
