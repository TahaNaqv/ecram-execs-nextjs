"use client";

import { useState, type FormEvent } from "react";
import type { Locale } from "@/lib/i18n/config";

type Copy = {
  label: string;
  note: string;
  email: string;
  emailPlaceholder: string;
  name: string;
  namePlaceholder: string;
  consent: string;
  submit: string;
  sending: string;
  success: string;
  error: string;
  unavailable: string;
};

export function NewsletterForm({ locale, copy }: { locale: Locale; copy: Copy }) {
  const [status, setStatus] = useState<"idle" | "pending" | "done" | "error" | "unavailable">("idle");

  const onSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (status === "pending") return;
    // Keep the form now: React clears event.currentTarget once the handler has yielded at the first await.
    const form = event.currentTarget;
    const data = new FormData(form);
    setStatus("pending");
    try {
      const response = await fetch("/api/newsletter/subscribe", {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json" },
        body: JSON.stringify({
          email: data.get("email"),
          name: data.get("name"),
          company: data.get("company"),
          consent: data.get("consent") === "on",
          locale,
        }),
      });
      const payload = (await response.json().catch(() => null)) as { ok?: boolean; error?: string } | null;
      if (response.ok && payload?.ok) {
        setStatus("done");
        form.reset();
        return;
      }
      setStatus(payload?.error === "unavailable" || response.status === 503 ? "unavailable" : "error");
    } catch {
      setStatus("unavailable");
    }
  };

  return (
    <form onSubmit={onSubmit} className="flex w-full max-w-[28rem] flex-col gap-3" noValidate={false}>
      <div className="flex flex-col gap-1">
        <span className="text-[11px] tracking-[0.24em] text-ink-450">{copy.label}</span>
        <p className="m-0 text-[13px] leading-5 font-light text-ink-450">{copy.note}</p>
      </div>
      <label className="sr-only" htmlFor="newsletter-email">
        {copy.email}
      </label>
      <input
        id="newsletter-email"
        name="email"
        type="email"
        required
        autoComplete="email"
        maxLength={200}
        placeholder={copy.emailPlaceholder}
        className="h-11 w-full rounded-none border border-ink-850 bg-transparent px-3 text-[14px] text-ink-150 outline-none placeholder:text-ink-650 focus:border-ink-450"
      />
      <label className="sr-only" htmlFor="newsletter-name">
        {copy.name}
      </label>
      <input
        id="newsletter-name"
        name="name"
        type="text"
        autoComplete="name"
        maxLength={120}
        placeholder={copy.namePlaceholder}
        className="h-11 w-full rounded-none border border-ink-850 bg-transparent px-3 text-[14px] text-ink-150 outline-none placeholder:text-ink-650 focus:border-ink-450"
      />
      <label className="flex items-start gap-2 text-[13px] leading-5 text-ink-250">
        <input name="consent" type="checkbox" required className="mt-1" />
        <span>{copy.consent}</span>
      </label>
      <input name="company" type="text" tabIndex={-1} autoComplete="off" className="absolute -left-[10000px] h-px w-px overflow-hidden" aria-hidden="true" />
      <button
        type="submit"
        disabled={status === "pending"}
        className="h-11 cursor-pointer self-start border border-ink-450 bg-transparent px-5 text-[11px] tracking-[0.22em] text-ink-150 uppercase disabled:cursor-wait disabled:opacity-60"
      >
        {status === "pending" ? copy.sending : copy.submit}
      </button>
      <p role="status" className="m-0 min-h-5 text-[13px] leading-5 text-ink-250">
        {status === "done" ? copy.success : status === "unavailable" ? copy.unavailable : status === "error" ? copy.error : ""}
      </p>
    </form>
  );
}
