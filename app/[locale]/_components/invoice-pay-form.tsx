"use client";

import type { ReactNode } from "react";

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
  return (
    <form method="post" action={action}>
      <button type="submit" className={className}>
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
