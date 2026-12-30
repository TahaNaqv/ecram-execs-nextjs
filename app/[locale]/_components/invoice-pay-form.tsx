"use client";

import { useState, type FormEvent, type ReactNode } from "react";

/** POST-only Pay Now so checkout never starts from a GET. */
export function InvoicePayForm({
  action,
  label,
  className,
}: {
  action: string;
  label: string;
  className: string;
}) {
  const [submitting, setSubmitting] = useState(false);
  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    if (submitting) {
      event.preventDefault();
      return;
    }
    setSubmitting(true);
  };
  return (
    <form method="post" action={action} onSubmit={onSubmit} className="m-0 inline-flex">
      <button type="submit" className={className} disabled={submitting} aria-busy={submitting}>
        {label}
      </button>
    </form>
  );
}

export function FileDownloadButton({
  href,
  className,
  children,
  newTab = false,
}: {
  href: string;
  className: string;
  children: ReactNode;
  newTab?: boolean;
}) {
  return (
    <button
      type="button"
      className={className}
      onClick={() => {
        if (newTab) window.open(href, "_blank", "noopener,noreferrer");
        else window.location.assign(href);
      }}
    >
      {children}
    </button>
  );
}
