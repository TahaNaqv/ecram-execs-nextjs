"use client";

import React, { useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useRouter } from "next/navigation";
import type { QuoteRequest } from "@/lib/db/schema";
import type { Dictionary } from "@/lib/i18n/get-dictionary";
import { interpolate } from "@/lib/i18n/interpolate";
import { formatEuro, formatTimestamp, pickupParts } from "@/lib/admin/format";
import { bookingTotalEuros, centsOf, VAT_RATE, vatByRate, type Price } from "@/lib/pricing/rates";
import {
  CLOSE_PROTECTION_PACKAGES,
  CLOSE_PROTECTION_VAT_RATE,
  CUSTOM_CLOSE_PROTECTION_ALERT,
  hasPendingOnRequestCloseProtection,
  closeProtectionPackageTitle,
  closeProtectionNetCentsFromPrice,
  closeProtectionRateCents,
  formatCloseProtectionBadgeEuro,
  isCloseProtectionExtraLine,
  matchCloseProtectionPackage,
  normalizeCloseProtectionTier,
  type CloseProtectionRateOverrides,
  type CloseProtectionTierKey,
} from "@/lib/pricing/close-protection";
import { extraLineDisplayLabel, type ExtraNames } from "@/lib/pricing/extras";
import { convoyTitle, fleetPicks } from "@/lib/fleet/vehicles";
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

const STATUSES = ["new", "contacted", "confirmed", "quoted", "paid", "completed", "cancelled"] as const;
type StatusChoice = (typeof STATUSES)[number];
const MANUAL_PAYMENT_TOAST = "Payment status is set automatically when the customer pays";

const MANUAL_PACKAGE = "manual";

function displayedCpExclVat(items: CloseProtectionEntry[], price: Price | null | undefined): number {
  const separate = items.filter((item) => item.billing !== "balance").reduce((sum, item) => sum + item.amountExclVat, 0);
  const balance = items.filter((item) => item.billing === "balance").reduce((sum, item) => sum + item.amountExclVat, 0);
  const priceNet = closeProtectionNetCentsFromPrice(price) / 100;
  const round = (value: number) => Math.round(value * 100) / 100;
  if (balance > 0) return round(balance + separate);
  if (priceNet > 0 && separate > 0) {
    if (items.length === 1 && separate + 0.009 >= priceNet) return round(separate);
    if (separate > priceNet + 0.009) return round(separate);
    return round(priceNet + separate);
  }
  return round(separate || priceNet);
}

export type CloseProtectionEntry = {
  id?: string;
  tier?: CloseProtectionTierKey | null;
  packageKey?: string | null;
  rateLabel?: string;
  isOnRequest?: boolean;
  description: string;
  amountExclVat: number;
  vatRate?: number;
  billing?: "balance" | "separate";
  emailCustomer?: boolean;
  invoiceSent?: boolean;
  invoiceUrl?: string | null;
  receiptId?: string | null;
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

function vehicleName(
  request: {
    passengers?: number | null;
    luggage?: number | null;
    vehicle?: string | null;
    vehicles?: unknown;
  },
  fleet: { key: string; name: string }[] = [],
): string {
  const titled = convoyTitle(request);
  if (titled) return titled;
  const nameOf = (key: string) => fleet.find((car) => car.key === key)?.name ?? key;
  const picks = fleetPicks(request.vehicles);
  if (picks.length === 1) return nameOf(picks[0].key);
  if (request.vehicle && request.vehicle !== "advise") return nameOf(request.vehicle);
  return "—";
}

const euros = (cents: unknown) => {
  const amount = centsOf(cents);
  return amount == null ? 0 : amount / 100;
};

function tierLabel(tier: CloseProtectionTierKey): string {
  return closeProtectionPackageTitle(tier);
}

function extractStoredCloseProtection(
  request: QuoteRequest,
  closeProtectionRates?: CloseProtectionRateOverrides,
): { selected: boolean; items: CloseProtectionEntry[] } {
  const raw = request as unknown as Record<string, unknown>;
  const estimateObj =
    request.priceEstimate && typeof request.priceEstimate === "object"
      ? (request.priceEstimate as Record<string, unknown>)
      : undefined;

  const candidates = [
    raw.closeProtection,
    raw.close_protection,
    estimateObj?.closeProtection,
    estimateObj?.close_protection,
  ];

  for (const candidate of candidates) {
    if (!candidate) continue;
    const list = Array.isArray(candidate) ? candidate : typeof candidate === "object" ? [candidate] : [];
    const parsed = list
      .map((item): CloseProtectionEntry | null => {
        if (!item || typeof item !== "object") return null;
        const obj = item as Record<string, unknown>;
        const rawKey = String(obj.tier ?? obj.closeProtectionTier ?? obj.packageKey ?? obj.key ?? "");
        const pkg =
          matchCloseProtectionPackage(rawKey) ??
          matchCloseProtectionPackage(String(obj.description ?? ""));
        const normalizedTier = normalizeCloseProtectionTier(rawKey) ?? pkg?.key ?? null;
        const overrideCents = normalizedTier
          ? closeProtectionRateCents(normalizedTier, closeProtectionRates)
          : null;
        const rawAmt =
          obj.amountExclVat ??
          obj.amount ??
          (overrideCents != null && overrideCents > 0
            ? overrideCents / 100
            : pkg?.defaultExclVat ?? 0);
        const amt = Number(rawAmt);
        const description =
          typeof obj.description === "string" && obj.description.trim()
            ? obj.description.trim()
            : pkg?.title ?? (normalizedTier ? tierLabel(normalizedTier) : "Close protection");
        const onRequest = Boolean(obj.isOnRequest ?? pkg?.onRequest ?? false);

        return {
          id: typeof obj.id === "string" ? obj.id : undefined,
          tier: normalizedTier,
          packageKey: pkg?.key ?? (rawKey || null),
          rateLabel: typeof obj.rateLabel === "string" ? obj.rateLabel : pkg?.rateLabel,
          isOnRequest: onRequest,
          description,
          amountExclVat: Number.isFinite(amt) && amt > 0 ? round2(amt) : 0,
          vatRate: typeof obj.vatRate === "number" ? obj.vatRate : CLOSE_PROTECTION_VAT_RATE,
          billing: obj.billing === "balance" || obj.billing === "separate" ? obj.billing : undefined,
          emailCustomer: Boolean(obj.emailCustomer),
          invoiceSent: Boolean(obj.invoiceSent),
          invoiceUrl: typeof obj.invoiceUrl === "string" ? obj.invoiceUrl : null,
          receiptId: typeof obj.receiptId === "string" ? obj.receiptId : null,
        };
      })
      .filter((x): x is CloseProtectionEntry => x !== null);
    if (parsed.length > 0) return { selected: true, items: parsed };
  }

  const tierRaw = String(raw.closeProtectionTier ?? estimateObj?.closeProtectionTier ?? "").trim();
  const labelRaw = String(raw.closeProtectionLabel ?? estimateObj?.closeProtectionLabel ?? "").trim();
  const tierFromReq = normalizeCloseProtectionTier(tierRaw) ?? matchCloseProtectionPackage(labelRaw)?.key ?? null;
  const estimateExtras = Array.isArray(estimateObj?.extras) ? estimateObj.extras : [];
  const cpExtra = estimateExtras.find((line) => isCloseProtectionExtraLine(line)) as Record<string, unknown> | undefined;

  const detectedTier =
    tierFromReq ??
    normalizeCloseProtectionTier(String(cpExtra?.option ?? cpExtra?.tier ?? cpExtra?.key ?? ""));

  const pkg =
    matchCloseProtectionPackage(tierRaw) ??
    matchCloseProtectionPackage(detectedTier) ??
    matchCloseProtectionPackage(labelRaw) ??
    matchCloseProtectionPackage(String(cpExtra?.option ?? cpExtra?.key ?? cpExtra?.label ?? ""));

  const explicitlySelected =
    raw.closeProtection === true ||
    raw.close_protection === true ||
    Boolean(pkg) ||
    Boolean(detectedTier) ||
    Boolean(tierRaw) ||
    Boolean(labelRaw) ||
    Boolean(cpExtra) ||
    Boolean(raw.closeProtectionSelected) ||
    Boolean(raw.close_protection_selected) ||
    Boolean(estimateObj?.closeProtectionSelected);

  if (explicitlySelected) {
    const customCents = centsOf(estimateObj?.customSecurityCents);
    const estimateRateCents = centsOf(estimateObj?.closeProtectionRateCents);
    const centsVal = centsOf(cpExtra?.amount);
    const rateCents = detectedTier ? closeProtectionRateCents(detectedTier, closeProtectionRates) : null;
    const netEuros =
      customCents != null && customCents > 0
        ? customCents / 100
        : centsVal != null && centsVal > 0
          ? centsVal / 100
          : estimateRateCents != null && estimateRateCents > 0
            ? estimateRateCents / 100
            : rateCents != null && rateCents > 0
              ? rateCents / 100
              : (pkg?.defaultExclVat ?? 0);

    return {
      selected: true,
      items: [
        {
          tier: detectedTier ?? pkg?.key ?? null,
          packageKey: pkg?.key ?? (tierRaw || null),
          rateLabel: pkg?.rateLabel,
          isOnRequest: Boolean(pkg?.onRequest),
          description: pkg?.title ?? (labelRaw || (detectedTier ? tierLabel(detectedTier) : "Close protection")),
          amountExclVat: round2(netEuros),
          vatRate: typeof cpExtra?.vatRate === "number" ? Number(cpExtra.vatRate) : CLOSE_PROTECTION_VAT_RATE,
          emailCustomer: true,
          invoiceSent: false,
        },
      ],
    };
  }

  return { selected: false, items: [] };
}

function storedCpInPrice(price: Price | null | undefined): { netCents: number; vatCents: number; grossCents: number } {
  if (!price || !Array.isArray(price.extras)) return { netCents: 0, vatCents: 0, grossCents: 0 };
  let netCents = 0;
  let vatCents = 0;
  for (const line of price.extras) {
    if (!isCloseProtectionExtraLine(line)) continue;
    const net = centsOf(line.amount) ?? 0;
    const vat = centsOf(line.vat) ?? Math.round(net * CLOSE_PROTECTION_VAT_RATE);
    netCents += net;
    vatCents += vat;
  }
  return { netCents, vatCents, grossCents: netCents + vatCents };
}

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
      (line) => line && typeof line === "object" && !isCloseProtectionExtraLine(line),
    );
    const rideCents = legs.reduce(
      (sum, leg) =>
        sum +
        (Array.isArray(leg?.lines) ? leg.lines : []).reduce((n, line) => n + (centsOf(line?.amount) ?? 0), 0) +
        (Array.isArray(leg?.km?.lines) ? leg.km.lines : []).reduce((n, line) => n + (centsOf(line?.amount) ?? 0), 0),
      0,
    );
    const storedCp = storedCpInPrice(price);
    const previewCpVatCents = closeProtectionItems.reduce((sum, item) => {
      const net = round2(item.amountExclVat);
      if (net <= 0) return sum;
      return sum + Math.round(net * (item.vatRate ?? CLOSE_PROTECTION_VAT_RATE) * 100);
    }, 0);
    const vat = vatByRate({
      ...price,
      vat: centsOf(price.vat) ?? 0,
      feeVat: centsOf(price.feeVat) ?? 0,
      extrasVat: Math.max(0, (centsOf(price.extrasVat) ?? 0) - storedCp.vatCents),
    });
    const extra = (line: (typeof extras)[number]) => ({
      label: names
        ? extraLineDisplayLabel(names, {
            key: line.key,
            option: line.option,
            count: line.count ?? 1,
          })
        : line.key,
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
    const highCents = vat.high + previewCpVatCents;
    if (highCents) {
      baseRows.push({
        label: copy.serviceFeeAddOnsVat,
        amount: highCents / 100,
      });
    }
  }

  if (closeProtectionItems.length > 0) {
    closeProtectionItems.forEach((item, idx) => {
      const net = round2(item.amountExclVat);
      if (net <= 0) return;
      baseRows.push({
        label: `${item.description} (excl. VAT)`,
        amount: net,
        divider: idx === 0,
        isCloseProtection: true,
      });
    });
  }

  return baseRows;
}

function computeGrandTotal(
  request: QuoteRequest,
  closeProtectionItems: CloseProtectionEntry[],
  fromCharges: boolean,
  initialBalanceChargesGross = 0,
): number | null {
  const baseEuros = bookingTotalEuros(request);
  const baseAmount = baseEuros != null && Number.isFinite(Number(baseEuros)) ? Number(baseEuros) : null;

  const grossOf = (items: CloseProtectionEntry[]) =>
    items.reduce((sum, item) => {
      const rate = item.vatRate ?? CLOSE_PROTECTION_VAT_RATE;
      const net = round2(item.amountExclVat);
      if (net <= 0) return sum;
      const vatAmt = round2(net * rate);
      return round2(sum + net + vatAmt);
    }, 0);

  const storedCp = storedCpInPrice(request.priceEstimate);
  const previewCp = grossOf(closeProtectionItems);
  if (baseAmount == null && previewCp === 0) return null;

  const alreadyIncludedCp = fromCharges
    ? round2((request.quotedAmount != null ? initialBalanceChargesGross : 0) + storedCp.grossCents / 100)
    : round2(storedCp.grossCents / 100);
  const baseWithoutCp = baseAmount != null ? round2(Math.max(0, baseAmount - alreadyIncludedCp)) : 0;
  return round2(baseWithoutCp + previewCp);
}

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
  closeProtectionRates,
  fleet = [],
  invoiceSent = false,
  paymentReceived = false,
  hasInvoicedCpCharge = false,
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
  closeProtectionRates?: CloseProtectionRateOverrides;
  fleet?: { key: string; name: string }[];
  invoiceSent?: boolean;
  paymentReceived?: boolean;
  hasInvoicedCpCharge?: boolean;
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

  const hasActiveCharges = Boolean(initialCloseProtection && initialCloseProtection.length > 0);
  const initialExtracted = extractStoredCloseProtection(request, closeProtectionRates);
  const initialList = hasActiveCharges ? initialCloseProtection! : initialExtracted.items;
  const initialPkg =
    matchCloseProtectionPackage(initialList[0]?.tier) ??
    matchCloseProtectionPackage(initialList[0]?.packageKey) ??
    matchCloseProtectionPackage(initialList[0]?.description);
  const initialDisplayed = displayedCpExclVat(initialList, request.priceEstimate);
  const initialPresetCents = initialPkg && !initialPkg.onRequest ? closeProtectionRateCents(initialPkg.key, closeProtectionRates) : null;
  const initialPreset = initialPresetCents != null ? initialPresetCents / 100 : initialPkg && !initialPkg.onRequest ? initialPkg.defaultExclVat : null;
  const initialManual =
    !initialPkg ||
    (initialPreset != null && initialDisplayed > 0 && Math.abs(initialDisplayed - initialPreset) > 0.009);

  const [cpChecked, setCpChecked] = useState<boolean>(Boolean(hasActiveCharges || initialExtracted.selected));
  const [cpItems, setCpItems] = useState<CloseProtectionEntry[]>(initialList);
  const [cpTierState, setCpTierState] = useState<CloseProtectionTierKey | null>(
    initialManual ? null : (initialList[0]?.tier ?? initialPkg?.key ?? null),
  );
  const [cpPackageKey, setCpPackageKey] = useState<string>(initialManual ? MANUAL_PACKAGE : (initialPkg?.key ?? MANUAL_PACKAGE));
  const [cpDescription, setCpDescription] = useState<string>(
    initialList[0]?.description ?? "One Close Protection Officer 8 Hours",
  );
  const [cpAmountInput, setCpAmountInput] = useState<string>(
    initialDisplayed > 0 ? initialDisplayed.toFixed(2) : "",
  );
  const [cpAmountManual, setCpAmountManual] = useState<boolean>(initialManual);
  const [cpClientNote, setCpClientNote] = useState("");
  const [cpDirty, setCpDirty] = useState<boolean>(false);
  const [cpPriceError, setCpPriceError] = useState<string | null>(null);
  const [cpChargeSaved, setCpChargeSaved] = useState(false);
  const [cpEmailCustomer, setCpEmailCustomer] = useState(true);
  const [receiptVersion, setReceiptVersion] = useState(1);
  const [latestInvoiceUrl, setLatestInvoiceUrl] = useState<string | null>(
    initialList.find((item) => item.invoiceUrl)?.invoiceUrl ?? null,
  );

  const syncSignature = JSON.stringify({
    id: request.id,
    updatedAt: request.updatedAt,
    closeProtection: request.closeProtection,
    priceEstimate: request.priceEstimate,
    initialCloseProtection,
  });
  const [lastSyncSignature, setLastSyncSignature] = useState(syncSignature);
  if (lastSyncSignature !== syncSignature) {
    setLastSyncSignature(syncSignature);
    setCpDirty(false);
    setCpAmountManual(initialManual);
    setCpClientNote("");
    if (initialExtracted.selected || initialList.length > 0) {
      const first = initialList[0];
      const pkg =
        matchCloseProtectionPackage(first?.tier) ??
        matchCloseProtectionPackage(first?.packageKey) ??
        matchCloseProtectionPackage(first?.description);
      setCpChecked(true);
      setCpItems(initialList);
      setCpPackageKey(initialManual ? MANUAL_PACKAGE : (pkg?.key ?? MANUAL_PACKAGE));
      setCpTierState(initialManual ? null : (first?.tier ?? pkg?.key ?? null));
      if (first?.description) setCpDescription(first.description);
      setCpAmountInput(initialDisplayed > 0 ? initialDisplayed.toFixed(2) : "");
      const foundUrl = initialList.find((item) => item.invoiceUrl)?.invoiceUrl;
      if (foundUrl) setLatestInvoiceUrl(foundUrl);
    } else {
      setCpChecked(false);
      setCpItems([]);
    }
  }

  function showNotice(message: string, ok: boolean) {
    setToast({ message, ok });
    if (toastTimer.current) window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(null), 5000);
  }

  const [showAuditModal, setShowAuditModal] = useState(false);
  const [showPdfModal, setShowPdfModal] = useState(false);

  const matchedPkg = cpPackageKey === MANUAL_PACKAGE ? null : matchCloseProtectionPackage(cpPackageKey);

  const isOnRequest =
    cpChecked &&
    Boolean(
      matchedPkg?.onRequest ||
        cpTierState === "cp_24h_2officers" ||
        cpItems[0]?.isOnRequest ||
        String(cpItems[0]?.tier ?? "").toLowerCase().includes("24h") ||
        String(cpItems[0]?.tier ?? "").toLowerCase().includes("request") ||
        cpDescription.toLowerCase().includes("24 hour"),
    );

  const parsedInputAmount = Number(cpAmountInput.trim().replace(",", "."));
  const hasValidEnteredAmount = Number.isFinite(parsedInputAmount) && parsedInputAmount > 0;
  const activeTier = cpTierState ?? matchedPkg?.key ?? cpItems[0]?.tier ?? null;
  const activeNetAmount = hasValidEnteredAmount
    ? round2(parsedInputAmount)
    : round2(cpItems[0]?.amountExclVat ?? matchedPkg?.defaultExclVat ?? 0);

  // Booking-level fare stays fixed once the booking is closed. After an invoice or payment, a new
  // amount is saved as its own charge and invoiced separately (lib/admin/charges.ts).
  const cpHardLock =
    request.status === "cancelled" || request.declinedAt
      ? "Close protection cannot be added or modified on a cancelled booking."
      : request.status === "completed"
        ? "Close protection cannot be added or modified on a completed booking."
        : null;
  const needsSeparateCharge = !cpHardLock && (invoiceSent || paymentReceived || hasInvoicedCpCharge || request.status === "paid");

  const initialBalanceChargesGross = (initialCloseProtection ?? [])
    .filter((item) => item.billing === "balance")
    .reduce((sum, item) => {
      const rate = item.vatRate ?? CLOSE_PROTECTION_VAT_RATE;
      const net = round2(item.amountExclVat);
      return net > 0 ? round2(sum + net + round2(net * rate)) : sum;
    }, 0);

  // On Request has no package price until this charge is saved (description + amount > 0).
  const cpQuotePending =
    isOnRequest &&
    !cpChargeSaved &&
    hasPendingOnRequestCloseProtection(request, initialCloseProtection?.length ?? 0);
  const cpPriceRequiredAndMissing = cpQuotePending || (isOnRequest && !hasValidEnteredAmount);

  const effectivePreviewItems: CloseProtectionEntry[] = cpChecked
    ? [
        {
          id: cpItems[0]?.id,
          tier: activeTier,
          packageKey: matchedPkg?.key ?? cpItems[0]?.packageKey ?? null,
          rateLabel: matchedPkg?.rateLabel ?? cpItems[0]?.rateLabel,
          isOnRequest,
          description: cpDescription.trim() || "Close protection",
          amountExclVat: activeNetAmount,
          vatRate: cpItems[0]?.vatRate ?? CLOSE_PROTECTION_VAT_RATE,
          billing: cpItems[0]?.billing ?? (hasActiveCharges ? "separate" : "balance"),
          emailCustomer: cpEmailCustomer,
          invoiceSent: cpItems[0]?.invoiceSent,
          invoiceUrl: cpItems[0]?.invoiceUrl ?? latestInvoiceUrl,
          receiptId: cpItems[0]?.receiptId,
        },
        ...cpItems.slice(1),
      ]
    : [];

  const fare = fareRows(request.priceEstimate, copy, addOnNames, effectivePreviewItems);
  const grandTotal = computeGrandTotal(request, effectivePreviewItems, hasActiveCharges, initialBalanceChargesGross);

  const collection = request.collection ?? "—";
  const destination =
    request.destination ??
    (request.durationHours ? interpolate(copy.hoursAsDirected, { hours: request.durationHours }) : "—");
  const stopWaits = Array.isArray(request.destinationWaits) ? request.destinationWaits : [];
  const stopovers = (Array.isArray(request.destinations) ? request.destinations : [])
    .map((place, index) => ({ place: place.trim(), wait: stopWaits[index] ?? 0 }))
    .filter((stop) => stop.place);
  const pickup = typeof request.pickupAt === "string" && request.pickupAt ? pickupParts(request.pickupAt) : null;

  async function handleSaveCloseProtectionAndSync(e: React.FormEvent) {
    e.preventDefault();
    if (cpHardLock) {
      setCpPriceError(cpHardLock);
      showNotice(cpHardLock, false);
      return;
    }
    if (!cpChecked && !needsSeparateCharge) {
      setCpPriceError(null);
      return;
    }
    const description = cpDescription.trim();
    if (!description) {
      const msg = "Enter a Close Protection description.";
      setCpPriceError(msg);
      showNotice(msg, false);
      return;
    }
    const cleaned = cpAmountInput.trim().replace(",", ".");
    const parsedAmt = Number(cleaned);
    if (!Number.isFinite(parsedAmt) || parsedAmt <= 0) {
      const msg = isOnRequest
        ? "Mandatory: Close Protection is On Request — enter and save a description and an amount greater than €0 excl. VAT before approving."
        : "Enter a valid Close Protection amount in EUR greater than 0.";
      setCpPriceError(msg);
      showNotice(msg, false);
      return;
    }

    setCpPriceError(null);

    if (needsSeparateCharge) {
      setCpSaving(true);
      try {
        const res = await fetch(`/api/admin/requests/${request.id}/close-protection`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            amountExclVat: round2(parsedAmt),
            description,
            clientNote: cpPackageKey === MANUAL_PACKAGE ? cpClientNote.trim() : "",
            sendInvoiceEmail: cpEmailCustomer,
          }),
        });
        let data: {
          error?: unknown;
          billing?: unknown;
          invoiceError?: unknown;
          invoiceUrl?: unknown;
          item?: CloseProtectionEntry;
          closeProtection?: CloseProtectionEntry[];
        } = {};
        try {
          data = (await res.json()) as typeof data;
        } catch {
          data = {};
        }
        if (!res.ok) {
          const msg = typeof data.error === "string" ? data.error : "Could not save the Close Protection charge.";
          setCpPriceError(msg);
          showNotice(msg, false);
          return;
        }
        const savedItems = Array.isArray(data.closeProtection) && data.closeProtection.length > 0
          ? data.closeProtection
          : data.item
            ? [data.item]
            : [
                {
                  description,
                  amountExclVat: round2(parsedAmt),
                  vatRate: CLOSE_PROTECTION_VAT_RATE,
                  billing: "separate" as const,
                },
              ];
        setCpItems(savedItems);
        setCpChecked(true);
        setCpDirty(false);
        setCpAmountManual(true);
        setCpChargeSaved(true);
        if (typeof data.invoiceUrl === "string" && data.invoiceUrl.trim()) setLatestInvoiceUrl(data.invoiceUrl.trim());
        onCloseProtectionSaved?.(savedItems);
        try {
          refreshOnce(router, true);
        } catch (refreshError) {
          console.error("[close-protection] refresh failed", refreshError);
        }
        if (typeof data.invoiceError === "string" && data.invoiceError) {
          showNotice(`Close protection saved, but invoicing failed: ${data.invoiceError}`, false);
        } else if (data.billing === "balance") {
          showNotice("Close protection saved and added to the booking total.", true);
        } else {
          showNotice("Close protection saved. It is invoiced separately.", true);
        }
      } catch (err) {
        console.error("[close-protection] separate charge error:", err);
        showNotice("Failed to save the Close Protection charge.", false);
      } finally {
        setCpSaving(false);
      }
      return;
    }

    const nextEntry: CloseProtectionEntry = {
      id: cpItems[0]?.id ?? `cp-${request.id}-v${receiptVersion}`,
      tier: activeTier,
      packageKey: matchedPkg?.key ?? cpItems[0]?.packageKey ?? null,
      rateLabel: matchedPkg?.rateLabel ?? cpItems[0]?.rateLabel,
      isOnRequest,
      description,
      amountExclVat: round2(parsedAmt),
      vatRate: CLOSE_PROTECTION_VAT_RATE,
      billing: "separate",
      emailCustomer: cpEmailCustomer,
      invoiceSent: false,
    };

    const nextItems = [nextEntry, ...cpItems.slice(1)];
    setCpSaving(true);
    try {
      const res = await fetch(`/api/admin/requests/${request.id}/authorise`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          status: status === "paid" ? undefined : status,
          closeProtectionSelected: true,
          closeProtection: nextItems,
          clientNote: cpPackageKey === MANUAL_PACKAGE ? cpClientNote.trim() : "",
          regenerateReceipt: true,
          sendMail: cpEmailCustomer,
          sendInvoiceLink: cpEmailCustomer,
        }),
      });

      let data: {
        error?: unknown;
        warning?: unknown;
        emailed?: boolean | null;
        invoiceUrl?: unknown;
        receiptId?: unknown;
      } = {};
      try {
        data = (await res.json()) as typeof data;
      } catch {
        data = {};
      }

      if (!res.ok) {
        showNotice(
          typeof data.error === "string" ? data.error : "Could not save Close Protection update.",
          false,
        );
        return;
      }

      const returnedInvoiceUrl =
        typeof data.invoiceUrl === "string" && data.invoiceUrl.trim()
          ? data.invoiceUrl.trim()
          : `${bookingLink ?? `/en/booking?ref=${encodeURIComponent(request.reference)}`}&receipt=v${receiptVersion + 1}`;
      const returnedReceiptId =
        typeof data.receiptId === "string" && data.receiptId.trim()
          ? data.receiptId.trim()
          : `${request.reference}-RCP-${receiptVersion + 1}`;

      const updatedItems = nextItems.map((item, idx) =>
        idx === 0
          ? {
              ...item,
              invoiceSent: Boolean(data.emailed) || cpEmailCustomer,
              invoiceUrl: returnedInvoiceUrl,
              receiptId: returnedReceiptId,
            }
          : item,
      );

      setCpItems(updatedItems);
      setCpChecked(true);
      setCpDirty(false);
      setCpChargeSaved(true);
      setLatestInvoiceUrl(returnedInvoiceUrl);
      setReceiptVersion((v) => v + 1);
      onCloseProtectionSaved?.(updatedItems);

      try {
        refreshOnce(router, true);
      } catch (refreshError) {
        console.error("[close-protection] refresh failed", refreshError);
      }

      if (cpEmailCustomer) {
        showNotice(
          `Receipt v${receiptVersion + 1} generated with Close Protection and emailed with invoice link (${returnedInvoiceUrl}).`,
          true,
        );
      } else {
        showNotice(`Receipt v${receiptVersion + 1} generated with updated Close Protection.`, true);
      }
    } catch (err) {
      console.error("[close-protection] save error:", err);
      showNotice("Failed to save Close Protection and regenerate receipt.", false);
    } finally {
      setCpSaving(false);
    }
  }

  async function handleSend() {
    if (status === "paid") {
      showNotice(MANUAL_PAYMENT_TOAST, false);
      return;
    }
    if (cpQuotePending && (status === "confirmed" || status === "quoted")) {
      const msg = "Save the Close Protection charge (description and an amount greater than €0 excl. VAT) before approving this booking.";
      setCpPriceError(msg);
      showNotice(msg || CUSTOM_CLOSE_PROTECTION_ALERT, false);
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
          ...(cpDirty && !hasActiveCharges
            ? {
                closeProtectionSelected: cpChecked,
                closeProtection: effectivePreviewItems,
              }
            : {}),
          ...(latestInvoiceUrl ? { invoiceUrl: latestInvoiceUrl } : {}),
          ...(status === "cancelled" ? { sendCancellationEmail: true } : {}),
        }),
      });
      let data: { error?: unknown; warning?: unknown; emailed?: boolean | null; invoiceUrl?: unknown } = {};
      try {
        data = (await res.json()) as { error?: unknown; warning?: unknown; emailed?: boolean | null; invoiceUrl?: unknown };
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

      if (typeof data.invoiceUrl === "string" && data.invoiceUrl.trim()) {
        setLatestInvoiceUrl(data.invoiceUrl.trim());
      }

      try {
        refreshOnce(router, true);
      } catch (refreshError) {
        console.error("[notify] page refresh failed", refreshError);
      }
      if (data.emailed === true) {
        showNotice(
          status === "cancelled"
            ? "Cancellation email dispatched."
            : latestInvoiceUrl
              ? `Client notified with invoice link: ${latestInvoiceUrl}`
              : "The client was notified.",
          true,
        );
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
    const chosenVehicle = vehicleName(request, fleet);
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
<title>Ecram Execs booking ${esc(request.reference)} (Receipt v${receiptVersion})</title>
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
  <p class="ref">${esc(copy.reference)} ${esc(request.reference)} · Receipt v${receiptVersion} · ${esc(issued)}</p>
  ${latestInvoiceUrl ? `<p class="ref">Invoice Link: ${esc(latestInvoiceUrl)}</p>` : ""}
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
    const titleNode = document.querySelector("title");
    const previousTitle = titleNode?.textContent ?? document.title;
    if (titleNode) titleNode.textContent = `Ecram Execs booking ${request.reference}`;
    doc.open();
    doc.write(html);
    doc.close();
    let closed = false;
    const finish = () => {
      if (closed) return;
      closed = true;
      const currentTitle = document.querySelector("title");
      if (currentTitle) currentTitle.textContent = previousTitle;
      frame.remove();
    };
    win.onafterprint = finish;
    setTimeout(() => {
      win.focus();
      win.print();
    }, 50);
  }

  function handleWhatsappLink() {
    if (cpQuotePending) {
      showNotice("Save the Close Protection charge (description and an amount greater than €0 excl. VAT) before sharing payment or approval links.", false);
      return;
    }
    const waNumber = request.phone.replace(/[^\d]/g, "");
    const text = encodeURIComponent(
      `Dear ${request.name}, your Ecram Execs booking (${request.reference}) of ${formatEuro(grandTotal)} is ready.${bookingLink ? ` Your booking: ${bookingLink}` : ""}${latestInvoiceUrl ? ` Invoice: ${latestInvoiceUrl}` : ""}`,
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

      {/* Branded quote / receipt modal */}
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
                    {copy.reference} {request.reference} · Receipt v{receiptVersion}
                  </p>
                  {latestInvoiceUrl ? (
                    <p className="mt-1 font-mono text-xs text-emerald-800">
                      Invoice Link:{" "}
                      <a href={latestInvoiceUrl} target="_blank" rel="noreferrer" className="underline">
                        {latestInvoiceUrl}
                      </a>
                    </p>
                  ) : null}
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
                      {convoyTitle(request) ?? (request.vehicle ? (fleet.find((car) => car.key === request.vehicle)?.name ?? request.vehicle) : "—")}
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

            {/* Close Protection Selection Indicator, Mandatory On-Request Price & Receipt/Invoice Sync */}
            <div className="border-t border-zinc-100 px-5 py-4">
              {cpChecked && (
                <div className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-red-200 bg-red-50/80 px-3 py-2 text-xs">
                  <div className="flex items-center gap-2 font-semibold text-red-900">
                    <ShieldIcon size={14} className="shrink-0 text-red-600" />
                    <span>Close protection: {cpDescription}</span>
                  </div>
                  <span className="rounded-full bg-white px-2.5 py-0.5 font-mono text-[11px] font-semibold text-red-900 border border-red-200">
                    {matchedPkg?.rateLabel ?? (activeNetAmount > 0 ? formatEuro(activeNetAmount) : "On Request")}
                  </span>
                </div>
              )}

              <div className="flex flex-wrap items-center justify-between gap-2">
                <label className={`flex items-center gap-2 text-xs font-semibold text-zinc-900 ${cpHardLock ? "cursor-not-allowed opacity-60" : "cursor-pointer"}`}>
                  <input
                    id="admin-close-protection-checkbox"
                    type="checkbox"
                    checked={cpChecked || needsSeparateCharge}
                    disabled={Boolean(cpHardLock)}
                    onChange={(e) => {
                      if (cpHardLock || needsSeparateCharge) return;
                      const nextChecked = e.target.checked;
                      setCpChecked(nextChecked);
                      setCpDirty(true);
                      if (!nextChecked) setCpPriceError(null);
                    }}
                    className="h-4 w-4 rounded border-zinc-300 text-emerald-600 focus:ring-emerald-600 disabled:cursor-not-allowed"
                  />
                  <span>Close Protection</span>
                </label>

                <div className="flex items-center gap-1.5">
                  {cpChecked && (
                    <span className="rounded-full bg-emerald-50 px-2.5 py-0.5 text-[10px] font-semibold text-emerald-800">
                      {isOnRequest ? "Selected · On Request" : "Selected on Booking"}
                    </span>
                  )}
                  <span className="rounded-full bg-zinc-100 px-2 py-0.5 font-mono text-[10px] font-semibold text-zinc-700">
                    Receipt v{receiptVersion}
                  </span>
                </div>
              </div>

              {cpHardLock ? (
                <p className="mt-2 mb-0 rounded-lg border border-zinc-200 bg-zinc-50 px-3 py-2 text-[11px] text-zinc-600">
                  {cpHardLock}
                </p>
              ) : null}

              {(cpChecked || needsSeparateCharge) && !cpHardLock && (
                <form onSubmit={handleSaveCloseProtectionAndSync} className="mt-3 space-y-2.5 text-xs">
                  {needsSeparateCharge ? (
                    <p className="m-0 rounded-lg border border-zinc-200 bg-zinc-50 px-3 py-2 text-[11px] text-zinc-600">
                      The booking invoice was already sent or payment has been received. Saving here adds a separate Close Protection charge on its own Moneybird invoice.
                    </p>
                  ) : null}
                  {isOnRequest && cpQuotePending && (
                    <div
                      role="alert"
                      className="rounded-lg border border-amber-400 bg-amber-50 px-3 py-2 text-[11px] text-amber-950"
                    >
                      <span className="font-bold uppercase">Mandatory Close Protection charge:</span>{" "}
                      This booking is On Request and has no package price yet. Enter a description and an amount greater than €0 excl. VAT, then save, before the booking can be approved.
                    </div>
                  )}

                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                    <div className="sm:col-span-2">
                      <label className="mb-1 block text-[11px] font-medium text-zinc-600" htmlFor="cp-package">
                        Private Security Package
                      </label>
                      <select
                        id="cp-package"
                        value={cpPackageKey}
                        onChange={(e) => {
                          const key = e.target.value;
                          setCpDirty(true);
                          setCpPackageKey(key);
                          if (key === MANUAL_PACKAGE) {
                            setCpTierState(null);
                            setCpAmountManual(true);
                            return;
                          }
                          const selectedPkg = matchCloseProtectionPackage(key);
                          if (!selectedPkg) return;
                          setCpTierState(selectedPkg.key);
                          setCpDescription(selectedPkg.title);
                          setCpAmountManual(false);
                          setCpClientNote("");
                          setCpPriceError(null);
                          if (selectedPkg.onRequest) {
                            setCpAmountInput("");
                          } else {
                            const override = closeProtectionRateCents(selectedPkg.key, closeProtectionRates);
                            const net = override != null ? override / 100 : selectedPkg.defaultExclVat;
                            if (net != null) setCpAmountInput(net.toFixed(2));
                          }
                        }}
                        className="h-8 w-full cursor-pointer rounded-lg border border-zinc-200 bg-zinc-50 px-2.5 text-xs text-zinc-950 focus:border-zinc-950 focus:bg-white focus:outline-none"
                      >
                        {CLOSE_PROTECTION_PACKAGES.map((pkg) => (
                          <option key={pkg.key} value={pkg.key}>
                            {pkg.title} — {pkg.rateLabel}
                          </option>
                        ))}
                        <option value={MANUAL_PACKAGE}>Manual (custom amount)</option>
                      </select>
                    </div>
                    <div>
                      <label className="mb-1 block text-[11px] font-medium text-zinc-600" htmlFor="cp-desc">
                        Description
                      </label>
                      <input
                        id="cp-desc"
                        type="text"
                        value={cpDescription}
                        onChange={(e) => {
                          const val = e.target.value;
                          setCpDescription(val);
                          setCpDirty(true);
                          if (cpPackageKey === MANUAL_PACKAGE) return;
                          const hit = matchCloseProtectionPackage(val);
                          if (hit) {
                            setCpTierState(hit.key);
                            setCpPackageKey(hit.key);
                            if (hit.defaultExclVat != null && !cpAmountManual && !cpAmountInput.trim()) {
                              setCpAmountInput(hit.defaultExclVat.toFixed(2));
                            }
                          }
                        }}
                        className="h-8 w-full rounded-lg border border-zinc-200 bg-zinc-50 px-2.5 text-xs text-zinc-950 focus:border-zinc-950 focus:bg-white focus:outline-none"
                      />
                    </div>
                    <div>
                      <div className="mb-1 flex items-center justify-between gap-2">
                        <label className="block text-[11px] font-medium text-zinc-600" htmlFor="cp-amount">
                          Amount (€, excl. VAT){isOnRequest ? " *" : ""}
                        </label>
                        {cpAmountManual && matchedPkg && !matchedPkg.onRequest ? (
                          <button
                            type="button"
                            onClick={() => {
                              const override = closeProtectionRateCents(matchedPkg.key, closeProtectionRates);
                              const net = override != null ? override / 100 : matchedPkg.defaultExclVat;
                              setCpAmountManual(false);
                              setCpDirty(true);
                              setCpPriceError(null);
                              setCpAmountInput(net != null ? net.toFixed(2) : "");
                            }}
                            className="cursor-pointer text-[10px] font-medium text-emerald-700 hover:underline"
                          >
                            Reset rate
                          </button>
                        ) : null}
                      </div>
                      <input
                        id="cp-amount"
                        type="text"
                        inputMode="decimal"
                        required={isOnRequest}
                        placeholder={
                          matchedPkg?.rateLabel ??
                          (activeTier
                            ? formatCloseProtectionBadgeEuro(
                                closeProtectionRateCents(activeTier, closeProtectionRates) ?? 0,
                              )
                            : "e.g. 600.00")
                        }
                        value={cpAmountInput}
                        onChange={(e) => {
                          const val = e.target.value;
                          setCpAmountInput(val);
                          setCpDirty(true);
                          if (cpPriceError) setCpPriceError(null);
                          const parsed = Number(val.trim().replace(",", "."));
                          const pkg = cpPackageKey === MANUAL_PACKAGE ? null : matchCloseProtectionPackage(cpPackageKey);
                          const presetCents = pkg && !pkg.onRequest ? closeProtectionRateCents(pkg.key, closeProtectionRates) : null;
                          const preset = presetCents != null ? presetCents / 100 : pkg && !pkg.onRequest ? pkg.defaultExclVat : null;
                          if (pkg && preset != null && Number.isFinite(parsed) && Math.abs(parsed - preset) > 0.009) {
                            setCpPackageKey(MANUAL_PACKAGE);
                            setCpTierState(null);
                            setCpAmountManual(true);
                          } else if (pkg && preset != null && Number.isFinite(parsed) && Math.abs(parsed - preset) <= 0.009) {
                            setCpAmountManual(false);
                          } else if (cpPackageKey === MANUAL_PACKAGE) {
                            setCpAmountManual(val.trim() !== "");
                          }
                        }}
                        className={`h-8 w-full rounded-lg border px-2.5 font-mono text-xs text-zinc-950 focus:bg-white focus:outline-none ${
                          cpPriceError || cpPriceRequiredAndMissing
                            ? "border-red-500 bg-red-50/40 focus:border-red-600"
                            : "border-zinc-200 bg-zinc-50 focus:border-zinc-950"
                        }`}
                      />
                      {cpPackageKey === MANUAL_PACKAGE ? (
                        <p className="m-0 mt-1 text-[10px] font-medium text-amber-800">Edited manually</p>
                      ) : null}
                    </div>
                  </div>

                  {cpPackageKey === MANUAL_PACKAGE ? (
                    <div>
                      <label className="mb-1 block text-[11px] font-medium text-zinc-600" htmlFor="cp-client-note">
                        Note for client (optional)
                      </label>
                      <textarea
                        id="cp-client-note"
                        rows={2}
                        maxLength={500}
                        value={cpClientNote}
                        onChange={(e) => {
                          setCpClientNote(e.target.value);
                          setCpDirty(true);
                        }}
                        placeholder="Shown in the Close Protection email when you save"
                        className="min-h-16 w-full resize-y rounded-lg border border-zinc-200 bg-zinc-50 px-2.5 py-1.5 text-xs text-zinc-950 focus:border-zinc-950 focus:bg-white focus:outline-none"
                      />
                    </div>
                  ) : null}

                  {(cpPriceError || cpQuotePending) && (
                    <p role="alert" className="m-0 text-[11px] font-semibold text-red-700">
                      {cpPriceError ?? "Save a Close Protection description and an amount greater than €0 excl. VAT."}
                    </p>
                  )}

                  <label className="flex cursor-pointer items-center gap-2 text-[11px] text-zinc-700">
                    <input
                      type="checkbox"
                      checked={cpEmailCustomer}
                      onChange={(e) => setCpEmailCustomer(e.target.checked)}
                      className="h-3.5 w-3.5 rounded border-zinc-300 text-emerald-600 focus:ring-emerald-600"
                    />
                    <span>Send email with new receipt &amp; invoice link</span>
                  </label>

                  {latestInvoiceUrl ? (
                    <p className="m-0 truncate font-mono text-[11px] text-emerald-800">
                      Invoice link:{" "}
                      <a href={latestInvoiceUrl} target="_blank" rel="noreferrer" className="underline">
                        {latestInvoiceUrl}
                      </a>
                    </p>
                  ) : null}

                  <button
                    type="submit"
                    disabled={cpSaving || !cpDescription.trim() || !hasValidEnteredAmount}
                    className="w-full cursor-pointer rounded-lg bg-zinc-900 px-3 py-2 text-xs font-semibold text-white transition hover:bg-zinc-800 disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    {cpSaving
                      ? "Saving…"
                      : needsSeparateCharge
                        ? (cpItems[0]?.amountExclVat ?? 0) > 0 || cpChargeSaved
                          ? "Update Close Protection charge"
                          : "Save Close Protection charge"
                        : (cpItems[0]?.amountExclVat ?? 0) > 0 || cpChargeSaved
                          ? "Update Close Protection"
                          : "Save Close Protection"}
                  </button>
                </form>
              )}
            </div>
          </div>

          {/* Authorisation & Dispatch */}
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

            {cpQuotePending && (
              <div role="alert" className="mb-3 rounded-lg border border-amber-400 bg-amber-50 px-3 py-2.5 text-xs text-amber-950">
                <p className="m-0 font-bold tracking-wide text-amber-900 uppercase">
                  ACTION REQUIRED: MANDATORY CLOSE PROTECTION CHARGE
                </p>
                <p className="m-0 mt-0.5 leading-4">
                  Close Protection is On Request and has no package price yet. Save the description and an amount greater than €0 excl. VAT before approving.
                </p>
              </div>
            )}

            <div className="space-y-2">
              <button
                type="button"
                disabled={loading || (cpQuotePending && (status === "confirmed" || status === "quoted"))}
                title={cpQuotePending ? "Save the Close Protection charge before approving." : undefined}
                onClick={handleSend}
                className="w-full bg-emerald-600 hover:bg-emerald-700 text-white font-semibold py-2.5 px-4 rounded-xl text-xs shadow-sm transition flex items-center justify-center gap-2 cursor-pointer disabled:cursor-not-allowed disabled:opacity-50"
              >
                {loading ? copy.saving : statusDirty ? `Save · ${statuses[status]}` : copy.notifyClient}
              </button>
              {cpQuotePending && (
                <p className="m-0 text-[11px] font-medium text-amber-800">
                  Save the Close Protection charge before approving this booking.
                </p>
              )}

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

                <button
                  type="button"
                  disabled={cpQuotePending}
                  onClick={handleWhatsappLink}
                  title={cpQuotePending ? "Save the Close Protection charge before sharing a payment link." : undefined}
                  className="bg-white hover:bg-zinc-50 border border-emerald-200 rounded-xl p-2.5 text-center shadow-2xs cursor-pointer transition group flex flex-col items-center justify-center gap-1.5 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  <div className="size-7 rounded-full bg-emerald-50 flex items-center justify-center text-emerald-600 group-hover:bg-emerald-600 group-hover:text-white transition-colors">
                    <ChatIcon size={12} />
                  </div>
                  <span className="text-[11px] text-zinc-800 font-semibold">{copy.whatsappPay}</span>
                </button>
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
                <p className="mt-0.5 font-semibold whitespace-normal text-zinc-900">{vehicleName(request, fleet)}</p>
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