"use client";

import React, { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useRouter } from "next/navigation";
import type { QuoteRequest } from "@/lib/db/schema";
import type { Dictionary } from "@/lib/i18n/get-dictionary";
import { interpolate } from "@/lib/i18n/interpolate";
import { formatEuro, formatTimestamp, pickupParts } from "@/lib/admin/format";
import { bookingTotalEuros, centsOf, hasHighRateExtras, VAT_RATE, vatByRate, type Price } from "@/lib/pricing/rates";
import { extraName, type ExtraNames } from "@/lib/pricing/extras";
import { convoyTitle, FLEET, fleetPicks, suggestVehicle, vehicleByKey } from "@/lib/fleet/vehicles";
import { refreshOnce } from "./refresh-once";
import { useBookingStatus } from "./booking-status";
import {
  ShieldIcon,
  CheckIcon,
  XIcon,
  CalendarIcon,
  ClockIcon,
  UsersIcon,
  BriefcaseIcon,
  MailIcon,
  ChatIcon,
} from "./icons";

type PricingCopy = Dictionary["admin"]["pricing"];
type StatusCopy = Dictionary["admin"]["statuses"];

/** Live badge statuses, including payment-flow ones the Status menu no longer offers. */
const STATUSES = ["new", "contacted", "confirmed", "quoted", "paid", "completed", "cancelled"] as const;
type StatusChoice = (typeof STATUSES)[number];
const MANUAL_PAYMENT_TOAST = "Payment status is set automatically when the customer pays";
const CLOSE_PROTECTION_VAT_RATE = 0.21;

export type CloseProtectionEntry = {
  id?: string;
  description: string;
  amountExclVat: number; // in euros, e.g. 450
  vatRate?: number; // defaults to 0.21 (21%)
  billing?: "balance" | "separate";
  emailCustomer?: boolean;
  invoiceSent?: boolean;
};

type FareRow = {
  label: string;
  amount: number;
  divider?: boolean;
  isCloseProtection?: boolean;
};

const asStatus = (value: string): StatusChoice =>
  (STATUSES as readonly string[]).includes(value) ? (value as StatusChoice) : "new";

const round2 = (num: number): number => Math.round((num + Number.EPSILON) * 100) / 100;

function esc(value: string) {
  return value.replace(/[&<>"']/g, (char) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char] ?? char,
  );
}

/** The car on the booking, or the car we would recommend when the visitor asked us to choose. */
function vehicleName(request: {
  passengers?: number | null;
  luggage?: number | null;
  vehicle?: string | null;
  vehicles?: unknown;
}): string {
  const titled = convoyTitle(request);
  if (titled) return titled;
  const picks = fleetPicks(request.vehicles);
  if (picks.length === 1) return vehicleByKey(picks[0].key)?.name ?? picks[0].key;
  if (request.vehicle && request.vehicle !== "advise") return vehicleByKey(request.vehicle)?.name ?? request.vehicle;
  const suggested = suggestVehicle(FLEET, { pax: Math.max(1, request.passengers ?? 1), bags: request.luggage ?? 0 });
  return suggested?.name ?? "—";
}

const euros = (cents: unknown) => {
  const amount = centsOf(cents);
  return amount == null ? 0 : amount / 100;
};

/**
 * Extract any close protection charges already stored inside priceEstimate or request metadata.
 */
function extractStoredCloseProtection(request: QuoteRequest): CloseProtectionEntry[] {
  const raw = request as unknown as Record<string, unknown>;
  const candidates = [
    raw.closeProtection,
    raw.close_protection,
    (request.priceEstimate as Record<string, unknown> | null | undefined)?.closeProtection,
    (request.priceEstimate as Record<string, unknown> | null | undefined)?.close_protection,
  ];

  for (const candidate of candidates) {
    if (!candidate) continue;
    if (Array.isArray(candidate)) {
      const parsed = candidate
        .map((item): CloseProtectionEntry | null => {
          if (!item || typeof item !== "object") return null;
          const obj = item as Record<string, unknown>;
          const amt = Number(obj.amountExclVat ?? obj.amount ?? 0);
          if (!Number.isFinite(amt) || amt <= 0) return null;
          return {
            id: typeof obj.id === "string" ? obj.id : undefined,
            description: typeof obj.description === "string" && obj.description.trim() ? obj.description.trim() : "Close protection",
            amountExclVat: round2(amt),
            vatRate: typeof obj.vatRate === "number" ? obj.vatRate : CLOSE_PROTECTION_VAT_RATE,
            billing: obj.billing === "balance" || obj.billing === "separate" ? obj.billing : undefined,
            emailCustomer: Boolean(obj.emailCustomer),
            invoiceSent: Boolean(obj.invoiceSent),
          };
        })
        .filter((x): x is CloseProtectionEntry => x !== null);
      if (parsed.length > 0) return parsed;
    } else if (typeof candidate === "object") {
      const obj = candidate as Record<string, unknown>;
      const amt = Number(obj.amountExclVat ?? obj.amount ?? 0);
      if (Number.isFinite(amt) && amt > 0) {
        return [
          {
            id: typeof obj.id === "string" ? obj.id : undefined,
            description: typeof obj.description === "string" && obj.description.trim() ? obj.description.trim() : "Close protection",
            amountExclVat: round2(amt),
            vatRate: typeof obj.vatRate === "number" ? obj.vatRate : CLOSE_PROTECTION_VAT_RATE,
            emailCustomer: Boolean(obj.emailCustomer),
            invoiceSent: Boolean(obj.invoiceSent),
          },
        ];
      }
    }
  }
  return [];
}

/**
 * The fare's lines grouped by VAT rate, plus any saved Close Protection items.
 */
function fareRows(
  price: Price | null,
  copy: PricingCopy,
  names?: ExtraNames,
  closeProtectionItems: CloseProtectionEntry[] = [],
): FareRow[] {
  const baseRows: FareRow[] = [];
  if (price && centsOf(price.total) != null) {
    const legs = Array.isArray(price.legs) ? price.legs : [];
    const extras = (Array.isArray(price.extras) ? price.extras : []).filter(
      (line) => line && typeof line === "object",
    );
    const rideCents = legs.reduce(
      (sum, leg) =>
        sum +
        (Array.isArray(leg?.lines) ? leg.lines : []).reduce((n, line) => n + (centsOf(line?.amount) ?? 0), 0) +
        (Array.isArray(leg?.km?.lines) ? leg.km.lines : []).reduce((n, line) => n + (centsOf(line?.amount) ?? 0), 0),
      0,
    );
    const vat = vatByRate({
      ...price,
      vat: centsOf(price.vat) ?? 0,
      feeVat: centsOf(price.feeVat) ?? 0,
      extrasVat: centsOf(price.extrasVat) ?? 0,
    });
    const extra = (line: (typeof extras)[number]) => ({
      label: `${line.count ?? 0} × ${names ? extraName(names, line) : line.key}`,
      amount: euros(line.amount),
    });
    const high = extras.filter((line) => line.vatRate !== VAT_RATE).map(extra);

    baseRows.push(
      { label: copy.baseFare, amount: rideCents > 0 ? rideCents / 100 : euros(price.rides) },
      ...extras.filter((line) => line.vatRate === VAT_RATE).map(extra),
      { label: copy.btw9, amount: vat.low / 100 },
      ...high.map((row, i) => (i === 0 ? { ...row, divider: true } : row)),
      { label: copy.serviceFee, amount: euros(price.fee), ...(high.length ? {} : { divider: true }) },
    );
    if (vat.high) {
      baseRows.push({
        label: hasHighRateExtras(price) ? copy.serviceFeeAddOnsVat : copy.serviceFeeVat,
        amount: vat.high / 100,
      });
    }
  }

  if (closeProtectionItems.length > 0) {
    closeProtectionItems.forEach((item, idx) => {
      const rate = item.vatRate ?? CLOSE_PROTECTION_VAT_RATE;
      const net = round2(item.amountExclVat);
      const vatAmt = round2(net * rate);
      const vatPct = Math.round(rate * 100);
      baseRows.push({
        label: `${item.description} (excl. VAT)`,
        amount: net,
        divider: idx === 0,
        isCloseProtection: true,
      });
      baseRows.push({
        label: `${item.description} — VAT (${vatPct}%)`,
        amount: vatAmt,
        isCloseProtection: true,
      });
    });
  }

  return baseRows;
}

/** The booking's final amount including any saved Close Protection items (net + VAT). */
function computeGrandTotal(request: QuoteRequest, closeProtectionItems: CloseProtectionEntry[]): number | null {
  const baseEuros = bookingTotalEuros(request);
  const baseAmount = baseEuros != null && Number.isFinite(Number(baseEuros)) ? Number(baseEuros) : null;
  const quotedAlreadyIncludesBalance = request.quotedAmount != null;

  // "balance" charges already update quote_requests.quoted_amount in DB; add only separate/unincluded CP charges.
  const additionalCp = closeProtectionItems
    .filter((item) => !quotedAlreadyIncludesBalance || item.billing !== "balance")
    .reduce((sum, item) => {
      const rate = item.vatRate ?? CLOSE_PROTECTION_VAT_RATE;
      const net = round2(item.amountExclVat);
      const vatAmt = round2(net * rate);
      return round2(sum + net + vatAmt);
    }, 0);

  if (baseAmount == null && additionalCp === 0) return null;
  return round2((baseAmount ?? 0) + additionalCp);
}

/** The booking's route as Google's map knows it (see lib/fleet/map.ts), with the words around it */
export type RouteMapProps = {
  embed: string | null;
  open: string;
  openLabel: string;
  noKey: string;
  frameTitle: string;
};

export function AutoPricingGateway({
  request,
  copy,
  statuses,
  routeMap,
  routeLabel,
  routeLine,
  addOns,
  addOnNames,
  activity = [],
  bookingLink,
  initialCloseProtection,
  onCloseProtectionSaved,
  children,
}: {
  request: QuoteRequest;
  copy: PricingCopy;
  statuses: StatusCopy;
  routeMap?: RouteMapProps | null;
  routeLabel?: string;
  routeLine?: string;
  addOns?: string | null;
  addOnNames?: ExtraNames;
  activity?: { id: string; text: string; at: string; by: string | null }[];
  bookingLink?: string;
  initialCloseProtection?: CloseProtectionEntry[];
  onCloseProtectionSaved?: (items: CloseProtectionEntry[]) => void;
  children?: React.ReactNode;
}) {
  const router = useRouter();
  const liveStatus = useBookingStatus(request.id, asStatus(request.status));
  const status = asStatus(liveStatus);
  const statusDirty = status !== asStatus(request.status);

  const [loading, setLoading] = useState(false);
  const [cpSaving, setCpSaving] = useState(false);
  const [toast, setToast] = useState<{ message: string; ok: boolean } | null>(null);
  const toastTimer = useRef<number | null>(null);

  // Close Protection form & persisted items state
  const [cpItems, setCpItems] = useState<CloseProtectionEntry[]>(() =>
    initialCloseProtection && initialCloseProtection.length > 0
      ? initialCloseProtection
      : extractStoredCloseProtection(request),
  );
  const [cpDescription, setCpDescription] = useState("Close protection");
  const [cpAmountInput, setCpAmountInput] = useState("");
  const [cpEmailCustomer, setCpEmailCustomer] = useState(true);

  useEffect(() => {
    const synced =
      initialCloseProtection && initialCloseProtection.length > 0
        ? initialCloseProtection
        : extractStoredCloseProtection(request);
    if (synced.length > 0) {
      setCpItems(synced);
    }
  }, [request, initialCloseProtection]);

  function showNotice(message: string, ok: boolean) {
    setToast({ message, ok });
    if (toastTimer.current) window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(null), 5000);
  }

  const [showAuditModal, setShowAuditModal] = useState(false);
  const [showPdfModal, setShowPdfModal] = useState(false);

  const fare = fareRows(request.priceEstimate, copy, addOnNames, cpItems);
  const grandTotal = computeGrandTotal(request, cpItems);

  const collection = request.collection ?? "—";
  const destination =
    request.destination ??
    (request.durationHours ? interpolate(copy.hoursAsDirected, { hours: request.durationHours }) : "—");
  const stopWaits = Array.isArray(request.destinationWaits) ? request.destinationWaits : [];
  const stopovers = (Array.isArray(request.destinations) ? request.destinations : [])
    .map((place, index) => ({ place: place.trim(), wait: stopWaits[index] ?? 0 }))
    .filter((stop) => stop.place);
  const pickup = typeof request.pickupAt === "string" && request.pickupAt ? pickupParts(request.pickupAt) : null;

  // Saves the Status menu choice via authorise, then emails when that status has a letter.
  async function handleSend() {
    if (status === "paid") {
      showNotice(MANUAL_PAYMENT_TOAST, false);
      return;
    }
    setLoading(true);
    try {
      window.scrollTo({ top: 0, behavior: "smooth" });
      const res = await fetch(`/api/admin/requests/${request.id}/authorise`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          status,
          sendMail: true,
          ...(status === "cancelled" ? { sendCancellationEmail: true } : {}),
        }),
      });
      let data: { error?: unknown; warning?: unknown; emailed?: boolean | null } = {};
      try {
        data = (await res.json()) as { error?: unknown; warning?: unknown; emailed?: boolean | null };
      } catch {
        data = {};
      }

      if (!res.ok) {
        showNotice(
          typeof data.error === "string" ? data.error : "Could not notify the client. The booking was not changed.",
          false,
        );
        return;
      }

      try {
        refreshOnce(router, true);
      } catch (refreshError) {
        console.error("[notify] page refresh failed", refreshError);
      }
      if (data.emailed === true) {
        showNotice(status === "cancelled" ? "Cancellation email dispatched." : "The client was notified.", true);
      } else if (data.emailed === false || data.warning) {
        showNotice(
          typeof data.warning === "string" ? data.warning : "Status saved, but the client email could not be sent.",
          false,
        );
      } else {
        showNotice("Status saved.", true);
      }
    } catch (err) {
      console.error("Resend Mail Dispatch Error:", err);
      showNotice("Could not notify the client. This booking stays open — try again.", false);
    } finally {
      setLoading(false);
    }
  }

  function printQuote() {
    const chosenVehicle = vehicleName(request);
    const when = [pickup?.date, pickup?.time].filter(Boolean).join(" · ") || "—";
    const issued = new Intl.DateTimeFormat("en-GB", {
      timeZone: "Europe/Amsterdam",
      day: "numeric",
      month: "short",
      year: "numeric",
    }).format(new Date());
    const html = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<title>Ecram Execs booking ${esc(request.reference)}</title>
<style>
  @page { size: A4 portrait; margin: 18mm; }
  * { box-sizing: border-box; }
  html, body { margin: 0; background: #fff; color: #111; font-family: "Segoe UI", Helvetica, Arial, sans-serif; }
  body { padding: 0; }
  .brand { margin: 0; font-size: 12px; font-weight: 700; letter-spacing: 0.34em; text-transform: uppercase; color: #065f46; }
  h1 { margin: 14px 0 0; font-size: 22px; line-height: 1.2; }
  .ref { margin: 8px 0 0; font-family: ui-monospace, Consolas, monospace; font-size: 12px; color: #3f3f46; }
  .meta { display: grid; grid-template-columns: 1fr 1fr; gap: 28px; margin-top: 28px; padding: 18px 0; border-top: 1px solid #d4d4d8; border-bottom: 1px solid #d4d4d8; }
  .k { margin: 0; font-size: 11px; font-weight: 700; letter-spacing: 0.08em; text-transform: uppercase; color: #71717a; }
  .v { margin: 6px 0 0; font-size: 14px; font-weight: 600; }
  p { margin: 2px 0 0; font-size: 13px; }
  table { width: 100%; margin-top: 22px; border-collapse: collapse; }
  td { padding: 10px 0; border-bottom: 1px solid #e4e4e7; font-size: 14px; vertical-align: top; }
  td.amt { text-align: right; font-family: ui-monospace, Consolas, monospace; font-weight: 600; white-space: nowrap; }
  tr.split td { border-top: 1px solid #a1a1aa; }
  tr.total td { border-bottom: 0; border-top: 2px solid #111; padding-top: 14px; font-size: 16px; font-weight: 700; }
  tr.total td.amt { color: #065f46; }
  footer { margin-top: 48px; padding-top: 14px; border-top: 1px solid #e4e4e7; text-align: center; font-size: 11px; color: #71717a; }
</style>
</head>
<body>
  <p class="brand">Ecram Execs</p>
  <h1>${esc(copy.quoteHeading)}</h1>
  <p class="ref">${esc(copy.reference)} ${esc(request.reference)} · ${esc(issued)}</p>
  <div class="meta">
    <div>
      <p class="k">Client</p>
      <p class="v">${esc(request.name)}</p>
      <p>${esc(request.email)}</p>
      <p>${esc(request.phone)}</p>
    </div>
    <div>
      <p class="k">${esc(copy.itinerary)}</p>
      <p class="v">${esc(collection)} → ${esc(destination)}</p>
      <p>${esc(when)}</p>
      <p>${esc(chosenVehicle)}${request.passengers != null ? ` · ${esc(String(request.passengers))}` : ""}${request.luggage != null ? ` · ${esc(String(request.luggage))} large` : ""}${request.handLuggage ? ` · ${esc(String(request.handLuggage))} small` : ""}</p>
    </div>
  </div>
  <table>
    ${fare.map((row) => `<tr${row.divider ? ' class="split"' : ""}><td>${esc(row.label)}</td><td class="amt">${esc(formatEuro(row.amount))}</td></tr>`).join("")}
    <tr class="total"><td>${esc(copy.finalAmount)}</td><td class="amt">${esc(formatEuro(grandTotal))}</td></tr>
  </table>
  <footer>Ecram Execs Chauffeur Services · Amsterdam, Netherlands</footer>
</body>
</html>`;

    const frame = document.createElement("iframe");
    frame.setAttribute("aria-hidden", "true");
    frame.style.cssText = "position:fixed;inset:0;width:100%;height:100%;border:0;z-index:2147483647;background:#fff;";
    document.body.appendChild(frame);
    const win = frame.contentWindow;
    const doc = frame.contentDocument;
    if (!win || !doc) {
      frame.remove();
      return;
    }
    const previousTitle = document.title;
    document.title = `Ecram Execs booking ${request.reference}`;
    doc.open();
    doc.write(html);
    doc.close();
    let closed = false;
    const finish = () => {
      if (closed) return;
      closed = true;
      document.title = previousTitle;
      frame.remove();
    };
    win.onafterprint = finish;
    setTimeout(() => {
      win.focus();
      win.print();
    }, 50);
  }

  function handleWhatsappLink() {
    const waNumber = request.phone.replace(/[^\d]/g, "");
    const text = encodeURIComponent(
      `Dear ${request.name}, your Ecram Execs booking (${request.reference}) of ${formatEuro(grandTotal)} is ready.${bookingLink ? ` Your booking: ${bookingLink}` : ""}`,
    );
    if (waNumber.length >= 8) {
      window.open(`https://wa.me/${waNumber}?text=${text}`, "_blank");
    } else {
      alert(interpolate(copy.whatsappCopied, { name: request.name, phone: request.phone }));
    }
  }

  return (
    <>
      {toast && (
        <div
          role={toast.ok ? "status" : "alert"}
          className={`fixed top-4 right-4 z-50 flex items-center gap-2 rounded-lg px-4 py-2 text-xs text-white shadow-lg ${
            toast.ok ? "bg-emerald-900" : "bg-red-800"
          }`}
        >
          {toast.ok ? <CheckIcon size={14} /> : <XIcon size={14} />} {toast.message}
        </div>
      )}

      {/* Audit Trail Modal */}
      {showAuditModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-zinc-950/60 backdrop-blur-xs p-4">
          <div className="bg-white border border-zinc-200 rounded-2xl max-w-lg w-full p-6 shadow-2xl relative">
            <h3 className="text-base font-semibold text-zinc-950 mb-1 flex items-center gap-2">
              <ShieldIcon size={18} className="text-emerald-600" />
              {copy.auditTitle}
            </h3>
            <p className="text-xs text-zinc-500 mb-4">
              {copy.reference} <span className="font-mono font-medium text-zinc-800">{request.reference}</span>
            </p>

            <div className="space-y-3 text-xs divide-y divide-zinc-100 max-h-[28rem] overflow-y-auto pr-1">
              <div className="pt-2 flex justify-between">
                <div>
                  <p className="font-semibold text-zinc-900">{copy.requestCreated}</p>
                  <p className="text-zinc-500">{copy.requestCreatedNote}</p>
                </div>
                <span className="font-mono text-zinc-400">{formatTimestamp(request.createdAt)}</span>
              </div>
              <div className="pt-3">
                <div className="flex justify-between gap-4">
                  <div>
                    <p className="font-semibold text-zinc-900">{copy.aiCalc}</p>
                    <p className="text-zinc-500">{copy.aiCalcNote}</p>
                  </div>
                </div>
                <div className="mt-3 space-y-1.5">
                  {fare.map((row, index) => (
                    <div
                      key={`${row.label}-${index}`}
                      className={`flex justify-between gap-4 text-zinc-600 ${row.divider ? "mt-2 border-t border-zinc-200 pt-2" : ""}`}
                    >
                      <span className="min-w-0">{row.label}</span>
                      <span className="shrink-0 font-mono">{formatEuro(row.amount)}</span>
                    </div>
                  ))}
                  <div className="flex justify-between gap-4 border-t border-zinc-200 pt-2 font-semibold text-emerald-800">
                    <span>{copy.finalAmount}</span>
                    <span className="shrink-0 font-mono">{formatEuro(grandTotal)}</span>
                  </div>
                </div>
              </div>
              {activity.length > 0 && (
                <div className="pt-3">
                  <p className="font-semibold text-zinc-900">{copy.auditLater}</p>
                  <div className="mt-2 space-y-2">
                    {activity.map((row) => (
                      <div key={row.id} className="flex justify-between gap-4">
                        <p className="min-w-0 text-zinc-700">
                          {row.text}
                          {row.by ? ` · ${row.by}` : ""}
                        </p>
                        <span className="shrink-0 font-mono text-zinc-400">{row.at}</span>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>

            <div className="mt-6 pt-4 border-t border-zinc-100 flex justify-end">
              <button
                onClick={() => setShowAuditModal(false)}
                className="bg-zinc-900 hover:bg-zinc-800 text-white px-4 py-2 rounded-lg text-xs font-semibold cursor-pointer"
              >
                {copy.closeAudit}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Branded quote modal */}
      {showPdfModal &&
        createPortal(
          <div id="official-quote">
            <button
              type="button"
              aria-label={copy.close}
              className="quote-chrome fixed inset-0 z-[80] cursor-pointer bg-zinc-950/70"
              onClick={() => setShowPdfModal(false)}
            />
            <div className="quote-sheet-frame pointer-events-none fixed inset-0 z-[81] overflow-y-auto p-4 sm:p-8">
              <article className="quote-sheet pointer-events-auto relative mx-auto my-4 w-full max-w-[720px] bg-white px-8 py-10 text-zinc-950 shadow-2xl sm:px-12">
                <button
                  type="button"
                  onClick={() => setShowPdfModal(false)}
                  className="quote-chrome absolute top-4 right-4 cursor-pointer p-1 text-zinc-400 hover:text-zinc-950"
                >
                  <XIcon size={18} />
                </button>

                <header className="border-b border-zinc-300 pb-6 text-center">
                  <p className="font-display text-xs font-bold tracking-[0.4em] text-emerald-800 uppercase">Ecram Execs</p>
                  <h2 className="mt-3 text-xl font-bold tracking-tight text-zinc-950">{copy.quoteHeading}</h2>
                  <p className="mt-2 font-mono text-xs text-zinc-600">
                    {copy.reference} {request.reference}
                  </p>
                </header>

                <div className="grid grid-cols-1 gap-6 border-b border-zinc-200 py-6 text-sm sm:grid-cols-2">
                  <div>
                    <p className="text-[11px] font-semibold tracking-wider text-zinc-500 uppercase">Client</p>
                    <p className="mt-1 font-semibold text-zinc-950">{request.name}</p>
                    <p className="text-zinc-700">{request.email}</p>
                    <p className="text-zinc-700">{request.phone}</p>
                  </div>
                  <div>
                    <p className="text-[11px] font-semibold tracking-wider text-zinc-500 uppercase">{copy.itinerary}</p>
                    <p className="mt-1 font-semibold text-zinc-950">
                      {collection} → {destination}
                    </p>
                    <p className="text-zinc-700">{[pickup?.date, pickup?.time].filter(Boolean).join(" · ") || "—"}</p>
                    <p className="text-zinc-700">
                      {convoyTitle(request) ?? (request.vehicle ? (vehicleByKey(request.vehicle)?.name ?? request.vehicle) : "—")}
                      {request.passengers != null ? ` · ${request.passengers}` : ""}
                      {request.luggage != null ? ` · ${request.luggage} large` : ""}
                      {request.handLuggage ? ` · ${request.handLuggage} small` : ""}
                    </p>
                  </div>
                </div>

                <div className="mt-6 text-sm">
                  {fare.map((row, index) => (
                    <div
                      key={`${row.label}-${index}`}
                      className={`flex justify-between gap-6 border-b border-zinc-200 py-2.5 ${row.divider ? "border-t border-t-zinc-400" : ""}`}
                    >
                      <span className="text-zinc-800">{row.label}</span>
                      <span className="font-mono font-semibold text-zinc-950">{formatEuro(row.amount)}</span>
                    </div>
                  ))}
                  <div className="mt-4 flex justify-between gap-6 border-t-2 border-zinc-950 pt-4 text-base font-bold">
                    <span>{copy.finalAmount}</span>
                    <span className="font-mono text-emerald-800">{formatEuro(grandTotal)}</span>
                  </div>
                </div>

                <p className="mt-12 border-t border-zinc-200 pt-4 text-center text-[11px] text-zinc-500">
                  Ecram Execs Chauffeur Services · Amsterdam, Netherlands
                </p>

                <div className="quote-chrome mt-6 flex justify-end gap-3 border-t border-zinc-200 pt-4">
                  <button
                    type="button"
                    onClick={printQuote}
                    className="cursor-pointer rounded-lg bg-zinc-950 px-4 py-2 text-xs font-semibold text-white hover:bg-zinc-800"
                  >
                    {copy.printPdf}
                  </button>
                  <button
                    type="button"
                    onClick={() => setShowPdfModal(false)}
                    className="cursor-pointer rounded-lg bg-emerald-700 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-800"
                  >
                    {copy.close}
                  </button>
                </div>
              </article>
            </div>
          </div>,
          document.body,
        )}

      <div className="grid w-full grid-cols-1 items-stretch gap-6 lg:grid-cols-2 lg:h-[560px]">
        <div className="box-border flex h-full max-h-[560px] w-full min-h-0 min-w-0 flex-col overflow-hidden rounded-xl border border-zinc-200/80 bg-white shadow-card lg:max-h-none">
          <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
            {children}
          </div>

          {/* Authorisation & Dispatch — same box as the rate card */}
          <div className={children ? "shrink-0 border-t border-zinc-100 px-5 py-5" : "shrink-0 px-5 py-5"}>
            <h3 className="text-sm font-semibold text-zinc-900 uppercase tracking-wider mb-2.5">{copy.authTitle}</h3>

            {toast && (
              <p
                role={toast.ok ? "status" : "alert"}
                className={`mb-3 rounded-lg px-3 py-2 text-xs ${toast.ok ? "bg-emerald-50 text-emerald-900" : "bg-red-50 text-red-800"}`}
              >
                {toast.message}
              </p>
            )}

            <div className="space-y-2">
              <button
                type="button"
                disabled={loading}
                onClick={handleSend}
                className="w-full bg-emerald-600 hover:bg-emerald-700 text-white font-semibold py-2.5 px-4 rounded-xl text-xs shadow-sm transition flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50"
              >
                {loading ? copy.saving : statusDirty ? `Save · ${statuses[status]}` : copy.notifyClient}
              </button>

              <button
                type="button"
                onClick={() => setShowAuditModal(true)}
                className="w-full bg-white hover:bg-zinc-50 text-zinc-800 font-semibold py-2 px-3 rounded-xl text-xs transition border border-zinc-200 shadow-2xs cursor-pointer"
              >
                {copy.viewAudit}
              </button>
            </div>

            {/* Client Notification Previews */}
            <div className="mt-3 pt-3 border-t border-zinc-200">
              <span className="text-xs font-semibold text-zinc-700 uppercase tracking-wider block mb-2">{copy.notifyPreview}</span>
              <div className="grid grid-cols-2 gap-2">
                <div
                  onClick={() => setShowPdfModal(true)}
                  className="bg-white hover:bg-zinc-50 border border-zinc-200 rounded-xl p-2.5 text-center shadow-2xs cursor-pointer transition group flex flex-col items-center justify-center gap-1.5"
                >
                  <div className="size-7 rounded-full bg-zinc-100 flex items-center justify-center text-zinc-700 group-hover:bg-zinc-900 group-hover:text-white transition-colors">
                    <MailIcon size={12} />
                  </div>
                  <span className="text-[11px] text-zinc-800 font-semibold">{copy.pdfQuote}</span>
                </div>

                <div
                  onClick={handleWhatsappLink}
                  className="bg-white hover:bg-zinc-50 border border-emerald-200 rounded-xl p-2.5 text-center shadow-2xs cursor-pointer transition group flex flex-col items-center justify-center gap-1.5"
                >
                  <div className="size-7 rounded-full bg-emerald-50 flex items-center justify-center text-emerald-600 group-hover:bg-emerald-600 group-hover:text-white transition-colors">
                    <ChatIcon size={12} />
                  </div>
                  <span className="text-[11px] text-zinc-800 font-semibold">{copy.whatsappPay}</span>
                </div>
              </div>
            </div>
          </div>
        </div>

        <div className="box-border flex h-full max-h-[560px] w-full min-h-0 min-w-0 flex-col overflow-hidden rounded-xl border border-zinc-200/80 bg-zinc-50/60 lg:max-h-none">
          <div className="flex min-h-0 flex-1 flex-col gap-6 overflow-y-auto overscroll-contain p-5">
            <div className="flex shrink-0 flex-wrap items-start justify-between gap-4">
              <div>
                <h2 className="flex items-center gap-2 text-base font-semibold tracking-tight text-zinc-950">
                  <span className="inline-block size-2 animate-pulse rounded-full bg-emerald-600" />
                  {copy.heading}
                </h2>
                <p className="mt-1 text-xs font-semibold tracking-wider text-zinc-500 uppercase">{copy.itinerary}</p>
              </div>
              <div className="flex flex-wrap items-center justify-end gap-2">
                <div className="rounded-lg border border-zinc-200 bg-white px-3 py-1.5 font-mono text-xs text-zinc-600 shadow-2xs">
                  {formatTimestamp(request.createdAt)}
                </div>
                {routeMap ? (
                  <a
                    href={routeMap.open}
                    target="_blank"
                    rel="noreferrer"
                    className="text-xs bg-white border border-zinc-200 text-zinc-700 px-2.5 py-1 rounded font-mono hover:bg-zinc-100"
                  >
                    {routeMap.openLabel}
                  </a>
                ) : (
                  <span className="text-xs bg-white border border-zinc-200 text-zinc-600 px-2.5 py-1 rounded font-mono">
                    {copy.googleMap}
                  </span>
                )}
              </div>
            </div>

            {routeMap &&
              (routeMap.embed ? (
                <iframe
                  title={routeMap.frameTitle}
                  src={routeMap.embed}
                  loading="lazy"
                  allowFullScreen
                  referrerPolicy="strict-origin-when-cross-origin"
                  className="block h-56 w-full shrink-0 rounded-lg border border-zinc-200 bg-zinc-100"
                />
              ) : (
                <p className="rounded-lg border border-dashed border-zinc-300 bg-white px-3 py-4 text-xs text-zinc-500">
                  {routeMap.noKey}
                </p>
              ))}

            <div className="shrink-0">
              <label className="mb-2 block text-xs font-medium text-zinc-500">{copy.waypoints}</label>
              <div className="space-y-2">
                <Waypoint place={collection} label={copy.collection} />
                {stopovers.map((stop, idx) => (
                  <Waypoint
                    key={`${stop.place}-${idx}`}
                    place={stop.place}
                    label={interpolate(copy.stop, { number: idx + 1 })}
                    wait={stop.wait > 0 ? interpolate(copy.waitTime, { minutes: stop.wait }) : null}
                  />
                ))}
                <Waypoint place={destination} label={copy.destination} />
              </div>
            </div>

            {routeLine ? (
              <div className="rounded-xl border border-zinc-200 bg-white px-4 py-3 text-xs shadow-2xs">
                <p className="text-[10px] font-semibold uppercase text-zinc-400">{routeLabel}</p>
                <p className="mt-0.5 font-semibold text-zinc-900">{routeLine}</p>
              </div>
            ) : null}

            <div className="grid shrink-0 grid-cols-2 gap-3 rounded-xl border border-zinc-200 bg-white p-4 text-xs shadow-2xs">
              <div>
                <p className="flex items-center gap-1 text-[10px] font-semibold uppercase text-zinc-400">
                  <CalendarIcon size={12} /> {copy.pickupDate}
                </p>
                <p className="mt-0.5 font-semibold text-zinc-900">{pickup?.date ?? "—"}</p>
              </div>
              <div>
                <p className="flex items-center gap-1 text-[10px] font-semibold uppercase text-zinc-400">
                  <ClockIcon size={12} /> {copy.pickupTime}
                </p>
                <p className="mt-0.5 font-semibold text-zinc-900">{pickup?.time ?? "—"}</p>
              </div>
              <div>
                <p className="flex items-center gap-1 text-[10px] font-semibold uppercase text-zinc-400">
                  <UsersIcon size={12} /> {copy.passengers}
                </p>
                <p className="mt-0.5 font-semibold text-zinc-900">{request.passengers ?? "—"}</p>
              </div>
              <div>
                <p className="flex items-center gap-1 text-[10px] font-semibold uppercase text-zinc-400">
                  🧳 Luggage
                </p>
                <p className="mt-0.5 font-semibold text-zinc-900">
                  {[
                    request.luggage != null ? `${request.luggage} large` : null,
                    request.handLuggage ? `${request.handLuggage} small` : null,
                  ]
                    .filter(Boolean)
                    .join(", ") || "—"}
                </p>
              </div>
              <div className="col-span-2 border-t border-zinc-100 pt-2">
                <p className="flex items-center gap-1 text-[10px] font-semibold uppercase text-zinc-400">
                  <BriefcaseIcon size={12} /> {copy.vehicle}
                </p>
                <p className="mt-0.5 font-semibold whitespace-normal text-zinc-900">{vehicleName(request)}</p>
                {(request.vehicleCount ?? 1) > 1 &&
                typeof request.internalNotes === "string" &&
                request.internalNotes.trim() ? (
                  <p className="mt-0.5 text-xs font-medium whitespace-pre-wrap text-zinc-700">
                    {request.internalNotes.trim()}
                  </p>
                ) : null}
              </div>
              {addOns ? (
                <div className="col-span-2 border-t border-zinc-100 pt-2">
                  <p className="text-[10px] font-semibold uppercase text-zinc-400">{copy.addOns}</p>
                  <p className="mt-0.5 font-medium whitespace-normal text-zinc-900">{addOns}</p>
                </div>
              ) : null}
              {typeof request.notes === "string" && request.notes.trim() ? (
                <div className="col-span-2 border-t border-zinc-100 pt-2">
                  <p className="text-[10px] font-semibold uppercase text-zinc-400">{copy.note}</p>
                  <p className="mt-0.5 max-h-28 overflow-y-auto text-left font-medium break-words whitespace-pre-wrap text-zinc-900 [overflow-wrap:anywhere]">
                    {request.notes.trim()}
                  </p>
                </div>
              ) : null}
            </div>
          </div>
        </div>
      </div>
    </>
  );
}

function Waypoint({ place, label, wait }: { place: string; label: string; wait?: string | null }) {
  return (
    <div className="flex items-start gap-3 rounded-lg border border-zinc-200 bg-white px-3.5 py-2.5 text-xs">
      <span className="min-w-0 flex-1 font-medium break-words whitespace-normal text-zinc-900" title={place}>
        📍 {place}
      </span>
      <span className="flex shrink-0 items-center gap-2 pt-0.5">
        {wait ? (
          <span className="rounded border border-[#24356f] bg-[#000f4d] px-2 py-0.5 font-mono text-[10px] tracking-wide text-[#d7def2]">
            {wait}
          </span>
        ) : null}
        <span className="text-[11px] text-zinc-400">{label}</span>
      </span>
    </div>
  );
}