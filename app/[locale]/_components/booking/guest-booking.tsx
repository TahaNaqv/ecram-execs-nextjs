"use client";

import { useRouter } from "next/navigation";
import { useActionState, useEffect, useRef, useState } from "react";
import type { RouteMapLinks } from "@/lib/fleet/map";
import type { Locale } from "@/lib/i18n/config";
import type { Dictionary } from "@/lib/i18n/get-dictionary";
import { interpolate } from "@/lib/i18n/interpolate";
import { refreshOnce } from "@/lib/nav/refresh-once";
import { sendGuestMessage, type GuestMessageState } from "@/lib/quotes/guest-actions";
import { BookingStatusBadge, RouteMap } from "./booking-flow";
import type { BookingCopy } from "./copy";
import { PayButton } from "../pay-button";
import { AcceptCharge } from "./accept-charge";
import type { PaymentView } from "@/lib/mollie/pay";

type Copy = Dictionary["guestBooking"];
type Message = { id: string; by: "guest" | "team"; body: string; at: string };

function checkoutHref(value: string | null | undefined): string | null {
  if (!value) return null;
  try {
    const url = new URL(value);
    if (url.protocol === "https:" && (url.hostname === "mollie.com" || url.hostname.endsWith(".mollie.com"))) return url.toString();
    if ((url.protocol === "http:" || url.protocol === "https:") && (url.hostname === "127.0.0.1" || url.hostname === "localhost")) return url.toString();
    return null;
  } catch {
    return null;
  }
}

function paymentBadge(status: string | null, state: PaymentView["state"] | undefined, copy: BookingCopy, partial = false): string {
  if (partial) return copy.payLivePartial;
  if (status === "paid" || state === "paid") return copy.payLivePaid;
  if (status === "pending" || status === "authorized" || state === "progress") return copy.payLivePending;
  if (status === "failed" || status === "canceled" || status === "expired" || state === "failed") return copy.payLiveFailed;
  return copy.payLiveUnpaid;
}

/** How often the open page asks whether the booking manager has decided, in milliseconds. */
const POLL_MS = 3_000;

/** Statuses the page keeps asking about: the review, and the conversation (the team may reply, or approve). */
const WAITING = new Set(["new", "contacted", "quoted"]);

/**
 * The visitor's booking after it is sent. Every booking is reviewed by hand (the client, 8 Nov 2026): while it is, the
 * page says so and asks every few seconds whether anything changed, then shows the decision (approved, a conversation, or
 * not possible) without a reload.
 */
export function GuestBookingView({
  reference,
  linkKey,
  locale,
  status,
  name,
  facts,
  map,
  messages,
  lastMessageAt,
  open,
  copy: t,
  bookingCopy,
  invoice,
  awaitingInvoice,
  payment,
  checkoutUrl = null,
  paymentStatus = null,
  payBlocked = false,
  payFocus = false,
  chargesToAccept = [],
  newsletterPendingConfirmation = false,
}: {
  reference: string;
  linkKey: string;
  locale: Locale;
  status: string;
  name: string;
  facts: { label: string; value: string }[];
  map: RouteMapLinks | null;
  messages: Message[];
  lastMessageAt: string | null;
  open: boolean;
  copy: Copy;
  bookingCopy: BookingCopy;
  /** The booking's Moneybird invoice once it has been sent: its number, and its page (to pay it, while it is open). */
  invoice: { number: string; href: string | null; pay: boolean; emailed: boolean } | null;
  /** Approved, and Moneybird is making the invoice: the page keeps asking until it is there. */
  awaitingInvoice: boolean;
  /**
   * Paying online (Mollie), once approved; null when online payment is off. `due` is what is still to pay (formatted in
   * `dueLabel`); `state` is the latest payment's: in progress, paid (on `paidOn`), or ended without paying.
   */
  payment: PaymentView | null;
  /** Mollie's page for the payment still open, or nothing when there is no page to open. */
  checkoutUrl?: string | null;
  /** Latest Mollie status, so a change to paid refreshes this screen once. */
  paymentStatus?: string | null;
  /** The payment tab was blocked, so Pay now on this screen is the way through. */
  payBlocked?: boolean;
  /** Reminder links land on the remaining-balance payment control. */
  payFocus?: boolean;
  /** Close protection added to the booking that the saved card should also pay: the guest agrees here */
  chargesToAccept?: { id: string; text: string }[];
  /** The details-step newsletter box was ticked on the booking that was just sent */
  newsletterPendingConfirmation?: boolean;
}) {
  const router = useRouter();
  const [liveStatus, setLiveStatus] = useState<string | null>(null);
  const [livePaymentStatus, setLivePaymentStatus] = useState<string | null>(paymentStatus ?? null);
  const [seenPaymentStatus, setSeenPaymentStatus] = useState<string | null>(paymentStatus ?? null);
  const [checkoutLaunched, setCheckoutLaunched] = useState(false);
  const displayStatus = liveStatus ?? status;
  const heading = useRef<HTMLHeadingElement>(null);
  const safeCheckout = checkoutHref(checkoutUrl);

  if ((paymentStatus ?? null) !== seenPaymentStatus) {
    setSeenPaymentStatus(paymentStatus ?? null);
    setLivePaymentStatus(paymentStatus ?? null);
  }

  // Asks for the status and the conversation's last change; full RSC refresh only when booking/message/invoice moved.
  // Payment-only changes update local badge state so Check Payment does not force a full-page reload.
  useEffect(() => {
    const followPayment = payment != null && payment.state !== "paid" && livePaymentStatus !== "paid";
    if (!WAITING.has(displayStatus) && !awaitingInvoice && !followPayment) return;
    let stopped = false;
    // Waiting for the invoice or a payment is short: stop asking after a while (the page shows the answer on a reload)
    const until = WAITING.has(displayStatus) ? Infinity : Date.now() + (followPayment ? 15 : 5) * 60_000;
    const shouldSyncPayment =
      followPayment &&
      (payment?.state === "progress" ||
        checkoutLaunched ||
        Boolean(safeCheckout) ||
        (livePaymentStatus != null && ["creating", "open", "pending", "authorized"].includes(livePaymentStatus)));
    const ask = async () => {
      if (Date.now() > until) return;
      try {
        const sync = shouldSyncPayment ? "&sync=1" : "";
        const res = await fetch(`/api/booking/state?ref=${encodeURIComponent(reference)}&k=${encodeURIComponent(linkKey)}${sync}`, { cache: "no-store" });
        if (!res.ok || stopped) return;
        const now = (await res.json()) as { status: string; lastMessageAt: string | null; invoice: string | null; payment: string | null };
        const moved = now.status !== displayStatus || now.lastMessageAt !== lastMessageAt || (now.invoice ?? null) !== (invoice?.number ?? null);
        const nextPayment = now.payment ?? null;
        if (now.status !== displayStatus) setLiveStatus(now.status);
        const paymentBecamePaid = nextPayment === "paid" && livePaymentStatus !== "paid";
        if (nextPayment !== livePaymentStatus) setLivePaymentStatus(nextPayment);
        // Booking / conversation / invoice / newly paid: server re-render. Other payment polls stay local.
        if (moved || paymentBecamePaid) refreshOnce(router, true);
      } catch {}
    };
    void ask();
    const timer = window.setInterval(ask, POLL_MS);
    const onShow = () => {
      if (document.visibilityState === "hidden") return;
      void ask();
    };
    document.addEventListener("visibilitychange", onShow);
    window.addEventListener("focus", onShow);
    return () => {
      stopped = true;
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onShow);
      window.removeEventListener("focus", onShow);
    };
  }, [displayStatus, lastMessageAt, reference, linkKey, router, awaitingInvoice, invoice?.number, payment, livePaymentStatus, checkoutLaunched, safeCheckout]);

  // The Mollie tab reports the outcome here. This tab then updates status and refreshes immediately.
  useEffect(() => {
    const apply = (payload: { ref?: string; status?: string | null } | null) => {
      if (payload?.ref !== reference) return;
      if (payload.status) setLivePaymentStatus(payload.status);
      refreshOnce(router, true);
    };
    const onStorage = (event: StorageEvent) => {
      if (event.key !== "ee-payment" || !event.newValue) return;
      try {
        apply(JSON.parse(event.newValue) as { ref?: string; status?: string | null });
      } catch {
        /* ignore a value this page did not write */
      }
    };
    const onMessage = (event: MessageEvent) => {
      if (event.origin !== window.location.origin) return;
      const data = event.data as { type?: string; ref?: string; status?: string | null } | null;
      if (data?.type === "ee-payment") apply(data);
    };
    let channel: BroadcastChannel | null = null;
    try {
      channel = new BroadcastChannel("ee-payment");
      channel.onmessage = (event) => apply(event.data as { ref?: string; status?: string | null });
    } catch {
      channel = null;
    }
    window.addEventListener("storage", onStorage);
    window.addEventListener("message", onMessage);
    return () => {
      window.removeEventListener("storage", onStorage);
      window.removeEventListener("message", onMessage);
      channel?.close();
    };
  }, [reference, router]);

  // A new status moves the focus to the new heading, so a screen reader reads the decision out
  const seen = useRef(displayStatus);
  useEffect(() => {
    if (seen.current === displayStatus) return;
    seen.current = displayStatus;
    heading.current?.focus({ preventScroll: true });
  }, [displayStatus]);

  const approved = {
    eyebrow: t.approvedEyebrow,
    heading: t.approvedHeading,
    note: `${t.approvedNote} ${invoice ? interpolate(invoice.emailed ? t.invoiceSent : t.invoiceReady, { number: invoice.number }) : payment ? "" : t.paymentFollows}`.trim(),
  };
  const view = {
    new: { eyebrow: t.reviewEyebrow, heading: interpolate(t.reviewHeading, { name }), note: t.reviewNote },
    quoted: { eyebrow: t.reviewEyebrow, heading: interpolate(t.reviewHeading, { name }), note: t.reviewNote },
    contacted: { eyebrow: t.discussEyebrow, heading: t.discussHeading, note: t.discussNote },
    confirmed: approved,
    // A booking whose payment has come in is an approved one: the same page, not the "being reviewed" one
    paid: approved,
    completed: { eyebrow: t.completedEyebrow, heading: t.completedHeading, note: "" },
    cancelled: { eyebrow: t.cancelledEyebrow, heading: t.cancelledHeading, note: t.cancelledNote },
  }[displayStatus] ?? { eyebrow: t.reviewEyebrow, heading: interpolate(t.reviewHeading, { name }), note: t.reviewNote };
  const reviewing = displayStatus === "new" || displayStatus === "quoted";
  const confirmedLook = displayStatus === "confirmed" || displayStatus === "paid" || displayStatus === "completed";
  const settled = payment?.state === "paid" || livePaymentStatus === "paid";

  const paying = Boolean(
    payment && displayStatus !== "cancelled" && (settled || (!payment.awaitingConfirmation && (displayStatus === "confirmed" || displayStatus === "completed" || payment.first || payment.rest))),
  );
  const remainingBalance = Boolean(payment && !payment.first && payment.due > 0 && (payment.rest || payment.paidLabel));
  const payLabel = payment
    ? interpolate(payment.first ? t.paySecure : remainingBalance ? t.payRemainingBalance : t.payNow, { amount: payment.dueLabel })
    : "";
  const payAnchor = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!payFocus && window.location.hash !== "#pay") return;
    const land = () => {
      payAnchor.current?.scrollIntoView({ block: "center" });
      const payControl = payAnchor.current?.querySelector<HTMLElement>("button[type='submit'], a[href*='mollie.com/checkout']");
      payControl?.focus({ preventScroll: true });
    };
    land();
    const timer = window.setTimeout(land, 50);
    return () => window.clearTimeout(timer);
  }, [payFocus, payment?.due]);
  const mollieReceiptHref = payment?.latestPaymentId
    ? `/api/mollie/receipt?id=${encodeURIComponent(payment.latestPaymentId)}&ref=${encodeURIComponent(reference)}&k=${encodeURIComponent(linkKey)}`
    : `/api/mollie/receipt?ref=${encodeURIComponent(reference)}&k=${encodeURIComponent(linkKey)}`;
  const showMoneybirdPay = Boolean(invoice?.pay && !payment && invoice.href);
  const paidReceipt = Boolean(paying && payment && settled && (payment.state === "paid" || payment.paidLabel));
  // After a paid receipt, sit the booking card closer: the standalone invoice link is gone, so the old section gap is empty.
  const tightBelowReceipt =
    paidReceipt && !reviewing && chargesToAccept.length === 0 && !(status === "contacted" || messages.length > 0);

  return (
    <div className={`flex w-full flex-col ${tightBelowReceipt ? "gap-4" : "gap-8"}`}>
      <div role="status" aria-live="polite" className="flex flex-col gap-8">
        <div className="flex flex-col gap-5">
          <div className="flex flex-wrap items-center gap-3">
            <BookingStatusBadge label={view.eyebrow} tone={confirmedLook ? "confirmed" : "neutral"} />
            {payment && reference && (settled || payment.rest || !payment.awaitingConfirmation) ? <BookingStatusBadge label={paymentBadge(livePaymentStatus, payment.state, bookingCopy, Boolean(payment.rest))} /> : null}
            {reference ? <span className="text-[12px] font-semibold tracking-[0.16em] text-ink-600 uppercase">{reference}</span> : null}
          </div>
          <h2 ref={heading} tabIndex={-1} className="m-0 max-w-[640px] font-serif text-[clamp(32px,4.2vw,46px)] leading-[1.08] font-normal outline-none">
            {view.heading}
          </h2>
          {!paying && view.note ? <p className="m-0 max-w-[640px] text-[15px] text-ink-700">{view.note}</p> : null}
          {newsletterPendingConfirmation ? <p className="m-0 max-w-[640px] text-[15px] text-ink-700">{bookingCopy.newsletterPendingNote}</p> : null}
          {payment?.awaitingConfirmation && !settled && !confirmedLook ? <p className="m-0 max-w-[640px] text-[15px] text-ink-700">{bookingCopy.payAwaitConfirm}</p> : null}
          {/* The ride receipt (ritbewijs), drawn on the server for this booking's private link (app/api/booking/receipt) */}
          {confirmedLook && reference && linkKey ? (
            <a
              href={`/api/booking/receipt?ref=${encodeURIComponent(reference)}&k=${encodeURIComponent(linkKey)}`}
              download
              className="self-start text-[12px] font-semibold tracking-[0.2em] text-ink-950 uppercase underline underline-offset-4"
            >
              {t.downloadRideReceipt}
            </a>
          ) : null}
        </div>
        {paying && payment && (
          <div id="pay" ref={payAnchor} className="flex flex-col items-start gap-3">
            {(settled || Boolean(payment.paidLabel)) && (
              <div className="flex flex-wrap items-center gap-4">
                {(payment.state === "paid" || Boolean(payment.rest)) && (payment.due === 0 || Boolean(payment.rest)) && (
                  <p className="m-0 text-[15px] font-semibold text-ink-950">
                    {payment.rest
                      ? interpolate(payment.rest.on ? t.payRestOn : t.payRestOpen, { fee: payment.paidLabel ?? "", amount: payment.rest.label, date: payment.rest.on })
                      : payment.paidOn
                        ? interpolate(t.paidOn, { date: payment.paidOn })
                        : t.paidThanks}
                  </p>
                )}
                {payment.latestPaymentId ? (
                  <a
                    href={mollieReceiptHref}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-[12px] font-semibold tracking-[0.2em] text-ink-950 uppercase underline underline-offset-4"
                  >
                    {t.viewMollieReceipt}
                  </a>
                ) : null}
              </div>
            )}
            {payment.state === "progress" && <p className="m-0 text-[15px] text-ink-700">{t.payInProgress}</p>}
            {payment.state === "failed" && payment.due > 0 && <p className="m-0 text-[15px] text-ink-700">{t.payNotCompleted}</p>}
            {payment.due > 0 && payment.state !== "progress" && (
              <div className="flex flex-row flex-wrap items-center gap-3">
                {payBlocked && safeCheckout ? <p className="m-0 w-full text-[13px] text-ink-700">{bookingCopy.payLiveBlocked}</p> : null}
                {safeCheckout ? (
                  <a
                    href={safeCheckout}
                    target="_blank"
                    rel="noopener noreferrer"
                    onClick={() => setCheckoutLaunched(true)}
                    className="inline-flex cursor-pointer rounded-full bg-ink-950 px-6 py-3 text-[12px] font-semibold tracking-[0.2em] text-white uppercase no-underline hover:bg-ink-800"
                  >
                    {payLabel}
                  </a>
                ) : (
                  <PayButton
                    who="guest"
                    reference={reference}
                    linkKey={linkKey}
                    locale={locale}
                    label={payLabel}
                    pendingLabel={t.payOpening}
                    failedLabel={t.payFailed}
                    consentGranted={payment.first && !payment.agreed}
                    onCheckoutOpened={() => setCheckoutLaunched(true)}
                    className="cursor-pointer rounded-full border-none bg-ink-950 px-6 py-3 text-[12px] font-semibold tracking-[0.2em] text-white uppercase hover:bg-ink-800 disabled:cursor-progress disabled:opacity-70"
                  />
                )}
              </div>
            )}
          </div>
        )}
        {showMoneybirdPay && (displayStatus === "confirmed" || displayStatus === "completed") && (
          <a
            href={invoice!.href!}
            target="_blank"
            rel="noopener noreferrer"
            className="self-start rounded-full bg-ink-950 px-6 py-3 text-[12px] font-semibold tracking-[0.2em] text-white uppercase no-underline hover:bg-ink-800"
          >
            {t.invoicePay}
          </a>
        )}
      </div>

      {chargesToAccept.map((charge) => (
        <AcceptCharge
          key={charge.id}
          reference={reference}
          linkKey={linkKey}
          locale={locale}
          chargeId={charge.id}
          text={charge.text}
          button={t.cpAccept}
          done={t.cpAccepted}
        />
      ))}

      {reviewing && (
        <div className="flex items-center gap-3 rounded-[16px] border border-solid border-ink-150 bg-white px-4 py-3.5 text-ink-950">
          <span aria-hidden="true" className="size-5 shrink-0 animate-spin rounded-full border-[3px] border-solid border-ink-150 border-t-ink-950 motion-reduce:animate-none" />
          <p className="m-0 text-[15px] font-semibold">{t.reviewChecking}</p>
        </div>
      )}

      {(status === "contacted" || messages.length > 0) && (
        <section aria-labelledby="guest-messages" className="flex flex-col gap-4 rounded-[16px] border border-solid border-ink-150 bg-white p-5 text-ink-950">
          <h3 id="guest-messages" className="m-0 text-[11px] font-semibold tracking-[0.24em] uppercase">
            {t.conversationTitle}
          </h3>
          {messages.length > 0 && (
            <ol className="m-0 flex max-h-60 list-none flex-col gap-3 overflow-y-auto overscroll-contain p-0 pr-1">
              {messages.map((m) => (
                <li key={m.id} className={`flex max-w-[600px] flex-col gap-1 rounded-[12px] p-4 ${m.by === "guest" ? "self-end border border-solid border-ink-150 bg-white" : "bg-ink-50"}`}>
                  <span className="text-[11px] tracking-[0.16em] text-ink-600 uppercase">
                    <strong className="text-ink-950">{m.by === "guest" ? t.you : t.team}</strong> · {m.at}
                  </span>
                  {/* Plain text: whatever was written, with its line breaks, never as markup */}
                  <p className="m-0 text-left whitespace-pre-wrap wrap-break-word break-words text-[15px]">{m.body}</p>
                </li>
              ))}
            </ol>
          )}
          {open ? <GuestReply reference={reference} linkKey={linkKey} locale={locale} copy={t} /> : <p className="m-0 text-[14px] text-ink-700">{t.messagesClosed}</p>}
        </section>
      )}

      <section aria-labelledby="guest-summary" className="flex flex-col gap-4 rounded-[16px] border border-solid border-ink-150 bg-white p-5 text-ink-950">
        <h3 id="guest-summary" className="m-0 text-[11px] font-semibold tracking-[0.24em] uppercase">
          {t.summaryTitle}
        </h3>
        <dl className="m-0 grid grid-cols-1 gap-x-8 gap-y-3 sm:grid-cols-2">
          {facts.map((f) => (
            <div key={f.label} className="flex min-w-0 flex-col gap-0.5">
              <dt className="text-[10px] tracking-[0.22em] text-ink-600 uppercase">{f.label}</dt>
              <dd className="m-0 wrap-break-word whitespace-pre-line text-[15px]">{f.value}</dd>
            </div>
          ))}
        </dl>
      </section>

      {map && <RouteMap map={map} copy={bookingCopy} />}
    </div>
  );
}

function GuestReply({ reference, linkKey, locale, copy: t }: { reference: string; linkKey: string; locale: Locale; copy: Copy }) {
  // A new key after each sent message empties the box
  const [sent, setSent] = useState(0);
  const [state, action, pending] = useActionState<GuestMessageState, FormData>(async (prev, formData) => {
    const next = await sendGuestMessage(prev, formData);
    if (next.status === "ok") setSent((n) => n + 1);
    return next;
  }, { status: "idle" });
  return (
    <form key={sent} action={action} noValidate className="flex flex-col gap-3">
      <label className="flex flex-col gap-2 text-[11px] tracking-[0.2em] text-ink-600 uppercase">
        {t.replyLabel}
        <textarea
          name="body"
          rows={3}
          maxLength={2000}
          placeholder={t.replyPlaceholder}
          aria-invalid={state.status === "error" || undefined}
          className="w-full box-border resize-y rounded-[10px] border border-solid border-ink-225 bg-white p-3 text-[15px] tracking-normal text-ink-950 normal-case"
        />
      </label>
      <input type="hidden" name="reference" value={reference} />
      <input type="hidden" name="k" value={linkKey} />
      <input type="hidden" name="locale" value={locale} />
      <div className="flex flex-wrap items-center gap-4">
        <button type="submit" disabled={pending} aria-busy={pending} className="inline-flex h-11 cursor-pointer items-center gap-2 rounded-lg border-0 bg-ink-950 px-5 text-[13px] font-semibold tracking-wide text-white hover:bg-ink-800 disabled:opacity-60">
          {pending && <span aria-hidden="true" className="size-3.5 animate-spin rounded-full border-2 border-white/35 border-t-white motion-reduce:animate-none" />}
          {pending ? t.sending : t.send}
        </button>
        {state.status === "error" && (
          <span aria-live="polite" className="text-[13px] text-error">
            {state.message}
          </span>
        )}
      </div>
    </form>
  );
}
