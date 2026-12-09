

export const instant = false;
import Link from "next/link";
import { FLEET, fleetPicks, normalizeVehicleKey, vehicleByKey } from "@/lib/fleet/vehicles";
import { notFound, unstable_rethrow } from "next/navigation";
import { Suspense } from "react";
import { formatDate, formatEuro, formatRelative, formatTimestamp, pickupInstant, pickupParts } from "@/lib/admin/format";
import { chatForRequest } from "@/lib/admin/chats";
import { linkedDriversAt } from "@/lib/admin/driver-board";
import { trailerLicenceGaps } from "@/lib/drivers/dispatch";
import { parseInstant } from "@/lib/drivers/time";
import { getRequest } from "@/lib/admin/queries";
import { bookingServiceName, isCorporateBooking } from "@/lib/quotes/audience";
import { eventLabels, renderEvent } from "@/lib/admin/events";
import { adminDictionary } from "@/lib/i18n/get-dictionary";
import { interpolate } from "@/lib/i18n/interpolate";
import { stopsWithWaits } from "@/lib/quotes/stops";
import type { QuoteRequest } from "@/lib/db/schema";
import {
  ActivityIcon,
  BriefcaseIcon,
  ChatIcon,
  ClockIcon,
  MailIcon,
  NoteIcon,
  PhoneIcon,
  UsersIcon,
} from "../../../_components/icons";
import { LivePipeline, LiveStatusBadge } from "../../../_components/booking-status";
import { UrgentBadge } from "../../../_components/status-badge";
import { Avatar, btn, Card, CardHeader, PageBody, Skeleton, field } from "../../../_components/ui";
import { PaymentStatusBadge } from "../../../_components/payment-status";
import { saveSecurityNotes } from "./security-actions";
import { deleteRequest } from "../../../actions";
import { DeleteRecord } from "../../../_components/delete-record";
import { AdminReturnLink } from "../../../_components/return-link";
import { MessagesCard } from "./messages-card";
import { ReviewCard, type PayState } from "./review-card";
import { UpdateForm } from "./update-form";
import { CarsEditor } from "./cars-editor";
import { MoneybirdCard, MoneybirdHeaderActions } from "./moneybird-card";
import { invoiceBlocksDelete, isSent, liveInvoice } from "@/lib/moneybird/sync";
import { bookingReceivedCents, paymentBlocksDelete } from "@/lib/mollie/pay";
import { invoiceCents } from "@/lib/moneybird/invoice";
import { mollieConfig } from "@/lib/mollie/config";
import { can } from "@/lib/admin/access";
import { requireAdmin } from "@/lib/auth/session";
import { asc } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { holdConflict } from "@/lib/fleet/availability";
import { amsterdamDay, BALANCE_DAYS_BEFORE, balanceDueOn, daysBetween, leadNotice, rideDay } from "@/lib/payments/schedule";
import { vatSplit } from "@/lib/payments/charges";
import { chargesFor } from "@/lib/admin/charges";
import { getInvoiceUrl, moneybirdConfigured } from "@/lib/moneybird/config";
import { amsterdamToday } from "@/lib/admin/financials-shared";
import { CloseProtectionCharges } from "./close-protection-card";
import { OnRequestSecurityBanner } from "./on-request-cp-banner";
import { PaymentCard } from "./payment-card";
import { MAX_PER_CAR } from "@/app/[locale]/_components/booking/trip";
import { guestUrl } from "@/lib/quotes/guest-link";
import { localizedPath } from "@/lib/i18n/pathnames";
import { browserMapKey, routeMapLinks } from "@/lib/fleet/map";
import { AutoPricingGateway } from "../../../_components/auto-pricing-gateway";
import { closeProtectionRateOverrides } from "@/lib/admin/close-protection-rates";
import { hasPendingOnRequestCloseProtection, isCloseProtectionExtraLine } from "@/lib/pricing/close-protection";
import { bookingTotalEuros, formatCurrency, formatCurrencyEn, legSpansDays, lineDay, type Price, VAT_RATE, vatByRate, storedQuoteEuros } from "@/lib/pricing/rates";
import { savedRouteLine } from "@/lib/pricing/saved-route";
import { extraName, extrasLine, type ExtraNames } from "@/lib/pricing/extras";

async function BackLink({ fromEnquiries }: { fromEnquiries: boolean }) {
  const { admin } = await adminDictionary();
  return (
    <AdminReturnLink
      fromEnquiries={fromEnquiries}
      enquiriesLabel={admin.enquiries.back}
      requestsLabel={admin.common.backToRequests}
    />
  );
}

export default async function RequestPage({ params, searchParams }: PageProps<"/admin/requests/[id]">) {
  const raw = (await searchParams).from;
  const from = Array.isArray(raw) ? raw[0] : raw;
  const fromEnquiries = from === "enquiries";
  return (
    <PageBody>
      <Suspense fallback={<span className="inline-block h-[1em] w-28 animate-pulse rounded bg-zinc-100 align-middle" />}>
        <BackLink fromEnquiries={fromEnquiries} />
      </Suspense>
      <Suspense fallback={<DetailSkeleton />}>
        <RequestDetail params={params} fromEnquiries={fromEnquiries} />
      </Suspense>
    </PageBody>
  );
}

function ContactRow({ icon, label, children }: { icon: React.ReactNode; label: string; children: React.ReactNode }) {
  return (
    <div className="flex items-center gap-3 py-3 first:pt-0 last:pb-0">
      <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-zinc-100 text-zinc-500">{icon}</span>
      <div className="min-w-0 flex-1">
        <dt className="text-xs text-zinc-500">{label}</dt>
        <dd className="truncate text-sm text-zinc-900">{children}</dd>
      </div>
    </div>
  );
}

async function RequestDetail({ params, fromEnquiries }: Pick<PageProps<"/admin/requests/[id]">, "params"> & { fromEnquiries: boolean }) {
  try {
    return await RequestDetailBody({ params, fromEnquiries });
  } catch (error) {
    unstable_rethrow(error);
    console.error("[admin/requests]", error);
    let message = "This booking could not be loaded. Refresh the page to try again.";
    try {
      message = (await adminDictionary()).admin.requestDetail.loadError;
    } catch (dictionaryError) {
      unstable_rethrow(dictionaryError);
    }
    return <p className="mt-4 rounded-xl border border-zinc-200 bg-white p-6 text-sm text-zinc-600 shadow-card">{message}</p>;
  }
}

/**
 * What is in so far for the review card / header badge.
 * Uses actual receipts (Mollie and/or Moneybird), never booking Status alone.
 * Null only when there is no payment plan and nothing has been received (old quote flow).
 */
async function payState(r: QuoteRequest, totalCents: number): Promise<PayState> {
  const paid = await bookingReceivedCents(r.id, mollieConfig()?.mode);
  if (paid <= 0) {
    // No plan and no receipt: hide the fee/full review chrome; badge still uses OPEN/PENDING.
    if (!r.paymentPlan) return null;
    return { kind: "unpaid", paid: formatEuro("0") };
  }
  const rest = Math.max(0, totalCents - paid);
  if (rest > 0) {
    const restOn = r.paymentPlan ? balanceDueOn(r.paymentPlan, r.pickupAt) : null;
    return {
      kind: "fee",
      paid: formatEuro((paid / 100).toFixed(2)),
      rest: formatEuro((rest / 100).toFixed(2)),
      restOn: restOn ? formatDate(restOn) : "",
    };
  }
  return { kind: "full", paid: formatEuro((paid / 100).toFixed(2)) };
}

async function RequestDetailBody({ params, fromEnquiries }: Pick<PageProps<"/admin/requests/[id]">, "params"> & { fromEnquiries: boolean }) {
  const { id } = await params;
  const [data, d, admin] = await Promise.all([getRequest(id), adminDictionary(), requireAdmin()]);
  if (!data) notFound();
  const { request: r, events } = data as { 
    request: QuoteRequest; 
    events: Array<{ id: string; event: string; params: Record<string, string | number | null>; createdAt: Date; by: string | null }> 
  };
  const totalCents = invoiceCents({ quotedAmount: r.quotedAmount, priceEstimate: r.priceEstimate ?? null }) ?? 0;
  const [chatId, invoiceOpen, currentInvoice, paidOnline, linked, conflict, paidSoFar, trailerGaps, cpCharges, cpRates] = await Promise.all([
    chatForRequest(r.id),
    invoiceBlocksDelete(r.id),
    liveInvoice(r.id).catch(() => null),
    paymentBlocksDelete(r.id),
    linkedDriversAt(parseInstant(r.pickupAt)),
    holdConflict(r),
    payState(r, totalCents),
    // Trailer bookings: a linked driver without BE / Code 96 (the client, 28 Nov 2026)
    r.status === "cancelled" || r.status === "completed" ? Promise.resolve([] as string[]) : trailerLicenceGaps(r, parseInstant(r.pickupAt)),
    chargesFor(r.id),
    closeProtectionRateOverrides().catch(() => ({})),
  ]);
  const invoiceAlreadySent = Boolean(currentInvoice && isSent(currentInvoice));
  const paymentAlreadyReceived = Boolean(
    paidOnline ||
      paidSoFar?.kind === "fee" ||
      paidSoFar?.kind === "full" ||
      r.status === "paid" ||
      r.paymentStatus === "PAID" ||
      r.paymentStatus === "PARTIAL",
  );
  const activeCpCharges = cpCharges.filter((c) => c.status === "active");
  const initialCloseProtection = activeCpCharges.map((c) => {
    const { netCents } = vatSplit(c.amountCents, c.vatBasisPoints);
    return {
      id: c.id,
      description: c.description,
      amountExclVat: netCents / 100,
      vatRate: c.vatBasisPoints / 10_000,
      billing: c.billing,
      invoiceSent: Boolean(c.invoiceNumber),
    };
  });
  const separateCpCents = activeCpCharges.filter((c) => c.billing === "separate").reduce((s, c) => s + c.amountCents, 0);
  const baseTotalEuros = bookingTotalEuros(r);
  const combinedTotalEuros =
    baseTotalEuros != null
      ? (Number(baseTotalEuros) + separateCpCents / 100).toFixed(2)
      : activeCpCharges.length > 0
        ? (activeCpCharges.reduce((s, c) => s + c.amountCents, 0) / 100).toFixed(2)
        : null;
  const deleteBlocked = invoiceOpen || paidOnline;
  // Who protects the guests: restricted like the security notes (28 Nov 2026)
  const protectionCompanies = can(admin.role, admin.permissions, "approve")
    ? await db.select({ id: schema.protectionCompanies.id, name: schema.protectionCompanies.name }).from(schema.protectionCompanies).orderBy(asc(schema.protectionCompanies.name))
    : [];
  const phone = typeof r.phone === "string" ? r.phone : "";
  const email = typeof r.email === "string" ? r.email : "";
  const guestName = typeof r.name === "string" && r.name.trim() ? r.name : "—";
  const history = Array.isArray(events) ? events : [];
  const price = r.priceEstimate && typeof r.priceEstimate === "object" ? r.priceEstimate : null;
  const cpPendingQuote = hasPendingOnRequestCloseProtection(r, activeCpCharges.length);
  const feeOnly = paidSoFar?.kind === "fee";
  // Badge follows receipts only — Status "Paid" (quoted) must not look like PAID while money is still pending.
  const paymentBadgeStatus = feeOnly
    ? "PARTIAL"
    : paidSoFar?.kind === "full"
      ? "PAID"
      : paidSoFar?.kind === "unpaid" || !paidSoFar
        ? "OPEN"
        : r.paymentStatus === "PAID" || r.paymentStatus === "PARTIAL"
          ? "OPEN"
          : r.paymentStatus;
  const bookedOn = amsterdamDay(r.createdAt instanceof Date ? r.createdAt : new Date(r.createdAt));
  const notice = leadNotice(r.pickupAt, bookedOn);
  const leadCopy =
    notice === "short"
      ? d.admin.review.windowShort
      : notice === "month"
        ? d.admin.review.windowMonth
        : notice === "mid"
          ? d.admin.review.windowMid
          : notice === "long"
            ? d.admin.review.windowSix
            : null;
  const waNumber = phone.replace(/[^\d]/g, "");
  const waText = encodeURIComponent(`Dear ${guestName}, thank you for your request ${r.reference} with Ecram Execs.`);
  const mailto = `mailto:${email}?subject=${encodeURIComponent(`Your Ecram Execs booking ${r.reference}`)}`;
  const tel = `tel:${phone.replace(/\s/g, "")}`;
  const rd = d.admin.requestDetail;
  const statusLabels = feeOnly && r.status === "confirmed" ? { ...d.admin.statuses, confirmed: rd.pipelineConfirmedBalance } : d.admin.statuses;
  // The embedded map needs a browser key (restricted to this site and to the Maps Embed API); without one only the link is shown
  const links = routeMapLinks(r, browserMapKey());
  const routeMap = links ? { ...links, openLabel: rd.routeOpen, noKey: rd.routeNoKey, frameTitle: rd.routeFrameTitle } : null;
  const routeLine = await savedRouteLine(
    r,
    {
      reviewDistanceValue: d.booking.reviewDistanceValue,
      reviewHoursMinutes: d.booking.reviewHoursMinutes,
      reviewMinutes: d.booking.reviewMinutes,
      unavailable: d.booking.reviewDistanceUnavailable,
      hourly: d.booking.asDirected,
    },
    r.locale,
  );

  return (
    <div className="mt-4 animate-fade-in">
      {cpPendingQuote ? (
        <div className="mb-4">
          <OnRequestSecurityBanner requestId={r.id} canEdit={can(admin.role, admin.permissions, "approve")} cancelLabel={d.admin.review.cancel} />
        </div>
      ) : null}
      {/* Header */}
      <div className="flex flex-col gap-4 xl:flex-row xl:items-start xl:justify-between">
        <div className="flex min-w-0 items-start gap-4">
          <Avatar name={guestName} size="lg" />
          <div className="min-w-0 space-y-2">
            <h1 className="text-2xl font-semibold tracking-tight text-zinc-950">{guestName}</h1>
            <div className="flex flex-wrap items-center gap-2">
              {/* One badge: Paid when the balance is in, otherwise the lifecycle status (no second PAID pill). */}
              <LiveStatusBadge
                requestId={r.id}
                status={r.status}
                labels={statusLabels}
                fullyPaid={paymentBadgeStatus === "PAID" || r.status === "paid" || paidSoFar?.kind === "full"}
                size="md"
              />
              <UrgentBadge request={r} size="md" />
              {paymentBadgeStatus === "PARTIAL" ? (
                <PaymentStatusBadge
                  status={paymentBadgeStatus}
                  size="md"
                  label={feeOnly ? interpolate(d.admin.review.serviceFeeBadge, { amount: paidSoFar?.paid ?? "" }) : undefined}
                  title={feeOnly ? interpolate(d.admin.review.payFee, { amount: paidSoFar?.paid ?? "", rest: paidSoFar?.rest ?? "" }) : undefined}
                />
              ) : null}
            </div>
            <p className="flex flex-wrap items-center gap-2 text-sm text-zinc-700">
              <span>{bookingServiceName(r, d.services)}</span>
              <span className="inline-flex items-center rounded-full bg-zinc-900 px-2.5 py-0.5 text-[11px] font-medium text-white">
                {isCorporateBooking(r) ? d.admin.requests.segmentBusiness : d.admin.requests.segmentPublic}
              </span>
            </p>
            <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-zinc-500">
              <span className="whitespace-nowrap rounded-md bg-zinc-100 px-1.5 py-0.5 font-mono text-xs text-zinc-700">{r.reference}</span>
              <span aria-hidden="true">·</span>
              <span className="whitespace-nowrap" title={formatTimestamp(r.createdAt)}>
                {interpolate(rd.receivedRelative, { when: formatRelative(r.createdAt) })}
              </span>
              <span aria-hidden="true">·</span>
              <span className="whitespace-nowrap">{interpolate(rd.viaSource, { source: r.source })}</span>
            </p>
          </div>
        </div>
        <div className="flex flex-wrap items-center justify-end gap-2 xl:max-w-xl xl:shrink-0">
          <Suspense fallback={null}>
            <MoneybirdHeaderActions r={r} />
          </Suspense>
          <a href={mailto} className={`${btn.base} ${btn.secondary} h-9 px-3`}>
            <MailIcon /> {rd.emailAction}
          </a>
          <a href={tel} className={`${btn.base} ${btn.secondary} h-9 px-3`}>
            <PhoneIcon /> {rd.callAction}
          </a>
          {chatId && (
            <Link href={`/admin/chats/${chatId}`} className={`${btn.base} ${btn.secondary} h-9 px-3`}>
              <ChatIcon /> {d.admin.chats.chatLink}
            </Link>
          )}
          {waNumber.length >= 8 && (
            <a
              href={`https://wa.me/${waNumber}?text=${waText}`}
              target="_blank"
              rel="noreferrer"
              className={`${btn.base} h-9 bg-emerald-600 px-3 text-white shadow-sm hover:bg-emerald-700`}
            >
              <ChatIcon /> WhatsApp
            </a>
          )}
        </div>
      </div>
      {(feeOnly && r.status === "confirmed") || leadCopy ? (
        <div
          className={`mt-4 rounded-lg px-4 py-3 text-sm ring-1 ring-inset ${
            feeOnly && r.status === "confirmed" ? "bg-amber-50 text-amber-950 ring-amber-200" : "bg-zinc-50 text-zinc-800 ring-zinc-200"
          }`}
        >
          {feeOnly && r.status === "confirmed" ? (
            <p className="font-medium leading-5">{interpolate(d.admin.review.payFee, { amount: paidSoFar?.paid ?? "", rest: paidSoFar?.rest ?? "" })}</p>
          ) : null}
          {leadCopy ? <p className={feeOnly && r.status === "confirmed" ? "mt-1 leading-5 text-amber-900/80" : "leading-5"}>{leadCopy}</p> : null}
        </div>
      ) : null}
      {r.invoiceTermsDays ? (
        <p className={`${(feeOnly && r.status === "confirmed") || leadCopy ? "mt-2" : "mt-4"} rounded-lg bg-sky-50 px-4 py-3 text-sm text-sky-950 ring-1 ring-inset ring-sky-200`}>
          {interpolate(d.admin.review.invoiceOnConfirm, { days: r.invoiceTermsDays })}
        </p>
      ) : null}

      <div className="mt-6">
        <LivePipeline
          requestId={r.id}
          status={r.status}
          payment={paidSoFar?.kind === "full" || r.status === "paid" || paymentBadgeStatus === "PAID" ? "full" : feeOnly ? "fee" : "none"}
          steps={{
            pending: rd.pipelinePending,
            discussion: d.admin.statuses.contacted,
            confirmed: rd.pipelineConfirmed,
            paid: d.admin.statuses.paid,
            completed: rd.pipelineCompleted,
          }}
          progressLabel={d.admin.common.progress}
          cancelledNote={rd.cancelledNote}
        />
      </div>

      {/* Every booking is approved by hand, or discussed with the customer first (the client, 8 Nov 2026) */}
      {(r.status === "new" || r.status === "contacted" || r.status === "quoted") && r.source !== "website-corporate" && (
        <div className="mt-6">
          <ReviewCard
            requestId={r.id}
            status={r.status}
            copy={d.admin.review}
            pay={paidSoFar}
            fulfilment={conflict ? { ok: false, reference: conflict.reference, pending: conflict.pending, trailer: conflict.trailer } : { ok: true }}
            canApprove={can(admin.role, admin.permissions, "approve")}
            cpPendingQuote={cpPendingQuote}
          />
        </div>
      )}

      <div className="mt-6">
        <AutoPricingGateway
          // A client component: everything passed reaches the browser, so the restricted close protection details stay here
          request={{ ...r, securityNotes: null, protectionCompanyId: null }}
          copy={d.admin.pricing}
          statuses={d.admin.statuses}
          routeMap={routeMap}
          routeLabel={d.booking.reviewDistance}
          routeLine={routeLine}
          addOns={extrasLine(d.addOns, r.extras, r.priceEstimate?.closeProtectionTier) ?? r.priceEstimate?.closeProtectionLabel ?? null}
          addOnNames={d.addOns}
          initialCloseProtection={initialCloseProtection}
          closeProtectionRates={cpRates}
          invoiceSent={invoiceAlreadySent}
          paymentReceived={paymentAlreadyReceived}
          hasInvoicedCpCharge={activeCpCharges.some((c) => Boolean(c.invoiceNumber))}
          bookingLink={
            r.corporateContactId
              ? `${process.env.SITE_URL ?? ""}${localizedPath("/corporate-partner/account/booking", r.locale)}?ref=${encodeURIComponent(r.reference)}`
              : guestUrl(r, r.locale)
          }
        >
          {!isBespoke(r) && <RateCardPrice price={price} finalEuros={combinedTotalEuros} cpCharges={activeCpCharges} copy={rd} names={d.addOns} />}
          <div className="border-t border-zinc-100 px-5 py-4">
            <UpdateForm
              id={r.id}
              status={r.status}
              quotedAmount={r.quotedAmount}
              priced={ratePriced(r)}
              cpPendingQuote={cpPendingQuote}
              internalNotes={r.internalNotes}
              statusLabels={d.admin.statuses}
              copy={{
                save: d.admin.review.statusSave,
                saving: d.admin.review.statusSaving,
                status: rd.fieldStatus,
                quotedAmount: rd.fieldQuotedAmountEur,
                internalNotes: rd.fieldInternalNotes,
                amountPlaceholder: rd.amountPlaceholder,
                internalPlaceholder: rd.internalPlaceholder,
                cancelWarn: d.admin.review.cancelWarn,
                cancelGo: d.admin.review.cancelGo,
                cancelBack: d.admin.review.cancelBack,
              }}
            />
            {can(admin.role, admin.permissions, "approve") ? (
              <form action={saveSecurityNotes} className="mt-4 flex flex-col gap-2 border-t border-zinc-100 pt-4">
                <p className="m-0 text-sm font-medium text-zinc-950">Close protection</p>
                <label className="flex items-center gap-2 text-sm text-zinc-800">
                  <input type="checkbox" name="closeProtection" defaultChecked={r.closeProtection} />
                  This booking includes close protection
                </label>
                <p className="m-0 -mt-1 text-xs text-zinc-500">Stays on while a close protection charge is active.</p>
                <label className="flex flex-col gap-1.5 text-sm text-zinc-800">
                  Close protection company
                  <select name="protectionCompanyId" defaultValue={r.protectionCompanyId ?? ""} className={`${field} h-10`}>
                    <option value="">No company yet</option>
                    {protectionCompanies.map((company) => (
                      <option key={company.id} value={company.id}>{company.name}</option>
                    ))}
                  </select>
                  <span className="text-xs text-zinc-500">
                    {protectionCompanies.length === 0 ? "Add companies on the Add-ons page." : "Kept only while the booking has close protection."}
                  </span>
                </label>
                <textarea name="securityNotes" rows={3} defaultValue={r.securityNotes ?? ""} placeholder="Security notes. Visible only to staff who can approve bookings." className={`${field} py-2`} />
                <input type="hidden" name="id" value={r.id} />
                <button className={`${btn.base} ${btn.secondary} ${btn.sm} self-start`}>Save close protection</button>
              </form>
            ) : null}
            {can(admin.role, admin.permissions, "approve") ? (
              <div className="mt-4 flex flex-col gap-2 border-t border-zinc-100 pt-4">
                <p className="m-0 text-sm font-medium text-zinc-950">Close protection charge</p>
                <Suspense fallback={<Skeleton className="h-24" />}>
                  <CloseProtectionSection requestId={r.id} pickupAt={r.pickupAt} confirmed={r.status === "confirmed" || r.status === "completed"} initialCharges={cpCharges} />
                </Suspense>
              </div>
            ) : r.closeProtection ? (
              <p className="mt-4 border-t border-zinc-100 pt-4 text-sm text-zinc-600">Close protection is on this booking. The notes are limited to staff who can approve bookings.</p>
            ) : null}
          </div>
        </AutoPricingGateway>
      </div>

      {/* Two-column grid layout with balanced stack columns */}
      <div className="mt-6 grid grid-cols-1 items-start gap-4 lg:grid-cols-2">
        {/* Left Column Stack */}
        <div className="flex min-h-0 w-full flex-col gap-4">
          <Suspense fallback={<Skeleton className="h-40" />}>
            <MessagesCard requestId={r.id} guest={!r.corporateContactId} />
          </Suspense>

          <Card className="flex min-h-0 flex-col overflow-hidden">
            <CardHeader title={d.admin.requestDetail.activity} description={d.admin.requestDetail.activityNote} icon={<ActivityIcon />} />
            <ol className="max-h-[350px] overflow-y-auto overscroll-contain p-5">
              {history.map((e, i) => (
                <li key={e.id} className="relative flex gap-3 pb-5 last:pb-0">
                  {i < history.length - 1 && <span aria-hidden="true" className="absolute bottom-0 left-[11px] top-7 w-px bg-zinc-200" />}
                  <span aria-hidden="true" className="grid size-6 shrink-0 place-items-center rounded-full bg-zinc-100 ring-4 ring-white">
                    <span className={`size-2 rounded-full ${i === 0 ? "bg-zinc-950" : "bg-zinc-400"}`} />
                  </span>
                  <div className="min-w-0 pt-0.5">
                    <p className="wrap-break-word text-sm text-zinc-900">
                      {renderEvent(e.event, e.params, eventLabels(d.admin.events, d.admin.statuses), formatEuro)}
                    </p>
                    <p className="mt-0.5 text-xs text-zinc-500">
                      {formatTimestamp(e.createdAt)}
                      {e.by ? ` · ${e.by}` : ""}
                    </p>
                  </div>
                </li>
              ))}
            </ol>
          </Card>
        </div>

        {/* Right Column Stack */}
        <div className="flex min-h-0 w-full flex-col gap-4">
          {trailerGaps.length > 0 && (
            <p role="alert" className="m-0 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">
              {interpolate(d.admin.driverProfile.boardTrailerWarning, { reference: r.reference, driver: trailerGaps.join(", ") })}
            </p>
          )}
          {canEditCars(r) && (
            <CarsEditor
              key={r.status}
              requestId={r.id}
              status={r.status}
              cars={FLEET.map((v) => ({ key: v.key, name: v.name, seats: v.specs?.passengers ?? null, driver: linked[v.key] ?? null }))}
              initial={Object.fromEntries(
                (fleetPicks(r.vehicles).length > 0 ? fleetPicks(r.vehicles) : r.vehicle && normalizeVehicleKey(r.vehicle) ? [{ key: normalizeVehicleKey(r.vehicle)!, count: r.vehicleCount }] : []).map((p) => [p.key, p.count]),
              )}
              max={MAX_PER_CAR}
              copy={d.admin.review}
            />
          )}

          <Card className="flex flex-col overflow-hidden">
            <CardHeader title={d.admin.requestDetail.client} />
            <dl className="divide-y divide-zinc-100 p-5">
              <ContactRow icon={<UsersIcon />} label={d.booking.reviewName}>
                {guestName}
              </ContactRow>
              {r.passengerName?.trim() && r.passengerName.trim() !== guestName && (
                <ContactRow icon={<UsersIcon />} label={d.booking.reviewPassenger}>
                  {[r.passengerName.trim(), r.passengerPhone?.trim()].filter(Boolean).join(" · ")}
                </ContactRow>
              )}
              <ContactRow icon={<MailIcon />} label={d.admin.common.email}>
                <a className="hover:underline" href={mailto}>{email || "—"}</a>
              </ContactRow>
              <ContactRow icon={<PhoneIcon />} label={d.admin.common.phone}>
                <a className="hover:underline" href={tel}>{phone || "—"}</a>
              </ContactRow>
              {r.hearAbout ? (
                <ContactRow icon={<UsersIcon />} label={d.admin.requestDetail.heardAbout}>
                  {heardAboutLabel(r.hearAbout, d.booking)}
                </ContactRow>
              ) : null}
            </dl>
          </Card>

          <MoneybirdCard r={r} />

          <PaymentCard r={r} />

          {deleteBlocked ? (
            <p className="m-0 rounded-xl border border-zinc-200/80 bg-white p-5 text-xs text-zinc-500 shadow-card">{paidOnline && !invoiceOpen ? d.admin.payments.deleteBlocked : d.admin.moneybird.deleteBlocked}</p>
          ) : (
          <DeleteRecord
            id={r.id}
            reference={r.reference}
            noun={d.admin.requestDetail.deleteNoun}
            action={deleteRequest}
            returnTo={fromEnquiries ? "/admin/enquiries" : "/admin/requests"}
            copy={{ title: d.admin.common.dangerZone, note: d.admin.common.dangerZoneNote, confirm: d.admin.common.deleteConfirm, deleting: d.admin.common.deleting }}
          />
          )}
        </div>
      </div>
    </div>
  );
}

function heardAboutLabel(value: string, copy: { hearGoogle: string; hearRecommendation: string; hearSocial: string; hearCorporate: string; hearOther: string }) {
  if (value.startsWith("other:")) return `${copy.hearOther}: ${value.slice(6).trim()}`;
  const labels: Record<string, string> = {
    google: copy.hearGoogle,
    recommendation: copy.hearRecommendation,
    social: copy.hearSocial,
    corporate: copy.hearCorporate,
    other: copy.hearOther,
  };
  return labels[value] ?? value;
}

function DetailSkeleton() {
  return (
    <div className="mt-4">
      <div className="flex items-center gap-4">
        <Skeleton className="size-12 rounded-full" />
        <div className="space-y-2">
          <Skeleton className="h-6 w-56" />
          <Skeleton className="h-4 w-72" />
        </div>
      </div>
      <Skeleton className="mt-8 h-6 w-full" />
    </div>
  );
}
const isBespoke = (r: QuoteRequest) => r.service === "bespoke";
/** The rate card priced it: its amount follows the cars and the trip and is not typed in. A booking it could not price takes a typed amount. */
const ratePriced = (r: QuoteRequest) => !isBespoke(r) && storedQuoteEuros(r.priceEstimate) != null;
/** Cars can still be changed until the booking is confirmed. Quoted trips are included: approval has not happened yet. */
const canEditCars = (r: QuoteRequest) => !isBespoke(r) && (r.status === "new" || r.status === "contacted" || r.status === "quoted");

/** The rate card's price stored with the request (lib/pricing/rates.ts): each car's hours × rate, then VAT, the service fee and the total. */
/** A stored price's add-on lines (an older or odd record may hold something else) */
const extrasOf = (price: Price) => (Array.isArray(price.extras) ? price.extras : []).filter((e) => e && typeof e === "object");

function RateCardPrice({
  price,
  finalEuros,
  cpCharges = [],
  copy: rd,
  names,
}: {
  price: Price | null;
  finalEuros: string | null;
  cpCharges?: Awaited<ReturnType<typeof chargesFor>>;
  copy: Awaited<ReturnType<typeof adminDictionary>>["admin"]["requestDetail"];
  names: ExtraNames;
}) {
  const euro = (cents: number) => formatEuro(cents / 100);
  const days = { weekday: rd.rateCardWeekday, saturday: rd.rateCardSaturday, sunday: rd.rateCardSunday };
  const line = (label: React.ReactNode, value: string, strong = false) => (
    <div className={`flex justify-between gap-4 py-1.5 text-[13px] ${strong ? "mt-1 border-t border-zinc-100 pt-2.5 font-semibold text-zinc-950" : "text-zinc-600"}`}>
      <span className="min-w-0">{label}</span>
      <span className="shrink-0 font-mono tabular-nums">{value}</span>
    </div>
  );
  return (
    <Card className="rounded-none border-0 bg-transparent shadow-none">
      <CardHeader title={rd.rateCardTitle} description={price ? `${price.segment === "corporate" ? rd.rateCardCorporate : rd.rateCardPublic} · ${rd.rateCardNote}` : rd.rateCardNone} />
      {price && (
        <div className="px-5 py-4">
          {(Array.isArray(price.legs) ? price.legs : []).map((leg) => (
            <div key={leg?.leg} className="pb-2">
              <p className="text-[11px] font-semibold tracking-wide text-zinc-500 uppercase">{interpolate(leg?.leg === "return" ? rd.rateCardReturn : rd.rateCardOutward, { day: leg?.day ? days[leg.day] : "" })}</p>
              {(Array.isArray(leg?.lines) ? leg.lines : []).map((l) => {
                // A leg that runs into the weekend is billed at each day's rate
                const part = lineDay(leg, l);
                const text = interpolate(rd.rateCardLine, { count: l.count, car: vehicleByKey(l.key)?.name ?? l.key, hours: part.hours, rate: euro(l.rate) });
                return <div key={`${l.key}-${part.day}`}>{line(legSpansDays(leg) ? `${text} · ${days[part.day]}` : text, euro(l.amount))}</div>;
              })}
              {(Array.isArray(leg?.km?.lines) ? leg.km.lines : []).map((k) => (
                <div key={`${k.key}-km`}>
                  {line(interpolate(rd.rateCardKm, { count: k.count, car: vehicleByKey(k.key)?.name ?? k.key, extra: k.extra, rate: euro(k.rate), distance: leg?.km?.distance ?? 0, included: k.included }), euro(k.amount))}
                </div>
              ))}
            </div>
          ))}
          {/* Grouped by VAT rate, as the customer sees it: the 9% lines and their VAT, a line, then the 21% lines and theirs */}
          {extrasOf(price).filter((e) => e.vatRate === VAT_RATE).map((e) => (
            <div key={e.key}>{line(`${e.count} × ${extraName(names, e)} (${Math.round((e.vatRate ?? 0) * 100)}% BTW)`, euro(e.amount))}</div>
          ))}
          {line(rd.rateCardVat, euro(vatByRate(price).low))}
          <div className="mt-1 border-t border-zinc-100 pt-1">
            {extrasOf(price)
              .filter((e) => e.vatRate !== VAT_RATE && (cpCharges.length === 0 || !isCloseProtectionExtraLine(e)))
              .map((e) => {
                const labelText =
                  isCloseProtectionExtraLine(e) && price.closeProtectionLabel
                    ? `${price.closeProtectionLabel} (${Math.round((e.vatRate ?? 0) * 100)}% BTW)`
                    : `${e.count} × ${extraName(names, e)} (${Math.round((e.vatRate ?? 0) * 100)}% BTW)`;
                return <div key={e.key}>{line(labelText, euro(e.amount))}</div>;
              })}
            {line(rd.rateCardFee, euro(price.fee))}
            {(() => {
              const hiddenCpVat =
                cpCharges.length > 0
                  ? extrasOf(price)
                      .filter((e) => e.vatRate !== VAT_RATE && isCloseProtectionExtraLine(e))
                      .reduce((sum, e) => sum + (typeof e.vat === "number" ? e.vat : 0), 0)
                  : 0;
              const highVat = Math.max(0, vatByRate(price).high - hiddenCpVat);
              const hasNonCpHighExtras = extrasOf(price).some(
                (e) => e.vatRate !== VAT_RATE && (cpCharges.length === 0 || !isCloseProtectionExtraLine(e)) && (e.amount ?? 0) > 0,
              );
              return highVat ? line(hasNonCpHighExtras ? rd.rateCardVatHigh : rd.rateCardFeeVat, euro(highVat)) : null;
            })()}
          </div>
          {cpCharges.length > 0 && (
            <div className="mt-1 border-t border-zinc-100 pt-1">
              {cpCharges.map((charge) => {
                const { netCents, vatCents } = vatSplit(charge.amountCents, charge.vatBasisPoints);
                const ratePct = Math.round(charge.vatBasisPoints / 100);
                return (
                  <div key={charge.id}>
                    {line(`${charge.description} (excl. VAT)`, euro(netCents))}
                    {line(`${charge.description} (${ratePct}% VAT)`, euro(vatCents))}
                  </div>
                );
              })}
            </div>
          )}
          {line(rd.rateCardTotal, finalEuros != null ? formatEuro(finalEuros) : euro(price.total), true)}
        </div>
      )}
    </Card>
  );
}

/** The close-protection charges of one booking (lib/admin/charges.ts), for the team's panel. */
async function CloseProtectionSection({
  requestId,
  pickupAt,
  confirmed,
  initialCharges,
}: {
  requestId: string;
  pickupAt: string | null;
  confirmed: boolean;
  initialCharges?: Awaited<ReturnType<typeof chargesFor>>;
}) {
  const charges = initialCharges ?? (await chargesFor(requestId));
  const rideSoon = !pickupAt || daysBetween(amsterdamToday(), rideDay(pickupAt)) <= BALANCE_DAYS_BEFORE;
  return (
    <CloseProtectionCharges
      requestId={requestId}
      rideSoon={rideSoon}
      confirmed={confirmed}
      moneybird={moneybirdConfigured()}
      charges={charges.map((charge) => {
        const { netCents, vatCents } = vatSplit(charge.amountCents, charge.vatBasisPoints);
        return {
          id: charge.id,
          description: charge.description,
          net: formatCurrencyEn(netCents / 100),
          vat: formatCurrencyEn(vatCents / 100),
          vatRate: String(charge.vatBasisPoints / 100),
          amount: formatCurrencyEn(charge.amountCents / 100),
          billing: charge.billing,
          status: charge.status,
          accepted: Boolean(charge.acceptedAt),
          invoiceNumber: charge.invoiceNumber,
          invoiceState: charge.invoiceState,
          invoiceUrl: (() => {
            const direct = getInvoiceUrl({ url: charge.invoiceUrl });
            if (direct) return direct;
            if (charge.invoiceUrl?.startsWith("/api/mock/")) {
              const mockId = new URL(charge.invoiceUrl, "https://moneybird.com").searchParams.get("id");
              return getInvoiceUrl({ moneybirdId: mockId ?? "" });
            }
            return null;
          })(),
          paid: Boolean(charge.paidAt),
          lastError: charge.lastError,
        };
      })}
    />
  );
}
