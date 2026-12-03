"use client";

import { useActionState, useEffect, useRef, useState } from "react";
import { payBooking, payPartnerBooking, type PayState } from "@/lib/mollie/actions";

function checkoutHref(value: string | null | undefined): string | null {
  if (!value) return null;
  try {
    const next = new URL(value);
    const here = typeof window !== "undefined" ? window.location.hostname : "";
    const local = (host: string) => host === "localhost" || host === "127.0.0.1";
    const mollie = next.protocol === "https:" && (next.hostname === "mollie.com" || next.hostname.endsWith(".mollie.com"));
    const sameSite = typeof window !== "undefined" && next.origin === window.location.origin;
    const localCheckout = (next.protocol === "http:" || next.protocol === "https:") && local(next.hostname) && local(here);
    if (mollie || sameSite || localCheckout) return next.toString();
    return null;
  } catch {
    return null;
  }
}

/**
 * "Pay €X now": asks the server for Mollie's checkout URL first, then navigates there. A blank tab is never opened
 * during the click — that left customers on about:blank with "Could not open the payment page" when creation was slow
 * or failed.
 */
export function PayButton({
  who,
  reference,
  linkKey,
  locale,
  label,
  pendingLabel,
  failedLabel,
  className,
  consent,
  consentGranted = false,
  onCheckoutOpened,
}: {
  who: "guest" | "partner";
  reference: string;
  linkKey?: string;
  locale: string;
  label: string;
  pendingLabel: string;
  /** Shown when a checkout URL comes back but cannot be opened. */
  failedLabel?: string;
  className: string;
  /** The payment at booking saves the card: the customer ticks this first (the terms, the fee, the later charge) */
  consent?: React.ReactNode;
  /** Already agreed on the booking form: record that on pay without asking again. */
  consentGranted?: boolean;
  /** Notifies the booking confirmation page when a checkout tab is opened so polling can sync immediately. */
  onCheckoutOpened?: () => void;
}) {
  const [state, action, pending] = useActionState<PayState, FormData>(who === "guest" ? payBooking : payPartnerBooking, {});
  const lastState = useRef<PayState | null>(null);
  const [manualHref, setManualHref] = useState<string | null>(null);
  const [openError, setOpenError] = useState<string | null>(null);

  useEffect(() => {
    if (!state.checkout || lastState.current === state) return;
    lastState.current = state;
    const href = checkoutHref(state.checkout);
    if (!href) {
      setManualHref(null);
      setOpenError(failedLabel ?? null);
      return;
    }
    setOpenError(null);
    // Open Mollie checkout strictly in a new tab; never replace the current website confirmation tab.
    try {
      const opened = window.open(href, "_blank");
      if (opened) {
        setManualHref(null);
        onCheckoutOpened?.();
        return;
      }
    } catch {
      // fall through to manual new-tab link
    }
    setManualHref(href);
  }, [state, failedLabel, onCheckoutOpened]);

  useEffect(() => {
    if (pending) return;
    if (state.error || state.notice) {
      setManualHref(null);
      setOpenError(null);
    }
  }, [pending, state.error, state.notice]);

  const message = state.error ?? state.notice ?? openError;

  return (
    <form action={action} className="flex flex-col gap-2">
      <input type="hidden" name={who === "guest" ? "ref" : "reference"} value={reference} />
      {linkKey && <input type="hidden" name="k" value={linkKey} />}
      <input type="hidden" name="locale" value={locale} />
      {consent ? (
        <label className="flex max-w-[520px] items-start gap-2.5 text-[14px] leading-snug text-ink-800">
          <input type="checkbox" name="consent" value="1" required className="mt-0.5 size-4 shrink-0 accent-ink-950" />
          <span>{consent}</span>
        </label>
      ) : consentGranted ? (
        <input type="hidden" name="consent" value="1" />
      ) : null}
      {manualHref ? (
        <a
          href={manualHref}
          target="_blank"
          rel="noopener noreferrer"
          onClick={() => onCheckoutOpened?.()}
          className={`${className} no-underline`}
        >
          {label}
        </a>
      ) : (
        <button type="submit" disabled={pending} className={className}>
          {pending ? pendingLabel : label}
        </button>
      )}
      {message && (
        <p aria-live="polite" className={`m-0 text-[13px] ${state.error || openError ? "text-error" : "text-ink-700"}`}>
          {message}
        </p>
      )}
    </form>
  );
}
