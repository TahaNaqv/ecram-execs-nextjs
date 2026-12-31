import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { formatEuro, formatRelative, formatTimestamp, isPast, pickupInstant, pickupParts, STATUS_DOT } from "@/lib/admin/format";
import { unseenPartnerMessages } from "@/lib/admin/portal";
import { EXTRA_FILTERS, listRequests, PAGE_SIZE, requestStats, statusCounts } from "@/lib/admin/queries";
import { cleanExtras, TRAILER_KEY } from "@/lib/pricing/extras";
import { hasPendingOnRequestCloseProtection, requestHasCloseProtection } from "@/lib/pricing/close-protection";
import { LIST_FILTER_STATUSES } from "@/lib/quotes/constants";
import { bookingServiceName, isCorporateBooking } from "@/lib/quotes/audience";
import { adminDictionary } from "@/lib/i18n/get-dictionary";
import { interpolate } from "@/lib/i18n/interpolate";
import type { QuoteRequest } from "@/lib/db/schema";
import { bookingTotalEuros } from "@/lib/pricing/rates";
import {
  BellIcon,
  CalendarIcon,
  CheckCircleIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  EuroIcon,
  InboxIcon,
  SearchIcon,
  XIcon,
} from "../../_components/icons";
import { StatusBadge, UrgentBadge } from "../../_components/status-badge";
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { mollieConfig } from "@/lib/mollie/config";
import { getInvoiceUrl } from "@/lib/moneybird/config";
import { invoiceCents } from "@/lib/moneybird/invoice";
import { isLegacySplit, serviceFeeCents } from "@/lib/payments/schedule";
import { PaymentStatusBadge, paymentStanding, type PaymentStanding } from "../../_components/payment-status";
import { ClickableRow } from "./clickable-row";
import { LiveSearchInput } from "./live-search-input";
import { Avatar, btn, Card, EmptyState, field, PageBody, PageHeader, Skeleton, StatCard, StatCardSkeleton } from "../../_components/ui";

// Allow blocking dynamic rendering under cacheComponents for this route
export const instant = false;

export async function generateMetadata(): Promise<Metadata> {
  const { admin } = await adminDictionary();
  return { title: admin.requests.title };
}

type Search = { status?: string; q?: string; page?: string; queue?: string; extra?: string };

async function Heading() {
  const { admin } = await adminDictionary();
  return admin.requests.title;
}

async function NewBookingLink() {
  const { admin } = await adminDictionary();
  return (
    <>
      <Link href="/admin/requests/schedule" className={`${btn.base} ${btn.secondary} ${btn.md}`}>
        <CalendarIcon /> {admin.schedule.viewSchedule}
      </Link>
      <Link href="/admin/requests/new" className={`${btn.base} ${btn.primary} ${btn.md}`}>
        {admin.newBooking.cta}
      </Link>
    </>
  );
}

export default function RequestsPage({ searchParams }: PageProps<"/admin/requests">) {
  return (
    <PageBody>
      {/* The heading depends on the admin's language, which is a cookie read — so it streams
          rather than blocking the page's static shell under Cache Components. */}
      <PageHeader
        title={
          <Suspense fallback={<span className="inline-block h-[1em] w-40 animate-pulse rounded bg-zinc-100 align-middle" />}>
            <Heading />
          </Suspense>
        }
        actions={
          <Suspense fallback={null}>
            <NewBookingLink />
          </Suspense>
        }
      />
      <Suspense fallback={<StatsSkeleton />}>
        <Stats />
      </Suspense>
      <Suspense fallback={<TableSkeleton />}>
        <Requests searchParams={searchParams as Promise<Search>} />
      </Suspense>
    </PageBody>
  );
}

/**
 * What the booking needs besides the car, at a glance (the client, 28 Nov 2026: "I have to go into each booking and scroll
 * down"): close protection first and in red, then the trailer, then each in-car add-on. A muted None pill when there is nothing.
 */
function ExtrasChips({ request, labels }: { request: QuoteRequest; labels: { cp: string; trailer: string; none: string; short: Record<string, string> } }) {
  const picks = cleanExtras(request.extras);
  const trailer = picks.some((p) => p.key === TRAILER_KEY);
  const inCar = picks.filter((p) => p.key !== TRAILER_KEY);
  const hasCp = requestHasCloseProtection(request);
  const chip = "inline-flex items-center whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] font-medium ring-1 ring-inset";
  if (!hasCp && !trailer && inCar.length === 0) {
    return (
      <span className="mt-1.5 flex flex-wrap gap-1 xl:mt-0">
        <span className="inline-flex items-center whitespace-nowrap rounded-full border border-neutral-200 bg-neutral-100 px-2 py-0.5 text-[11px] font-medium text-neutral-500">
          {labels.none}
        </span>
      </span>
    );
  }
  return (
    <span className="mt-1.5 flex flex-wrap gap-1 xl:mt-0">
      {hasCp ? <span className={`${chip} bg-red-50 text-red-800 ring-red-200`}>{labels.cp}</span> : null}
      {hasPendingOnRequestCloseProtection(request) ? (
        <span className={`${chip} bg-amber-50 text-amber-900 ring-amber-300`}>Quote required</span>
      ) : null}
      {trailer ? <span className={`${chip} bg-sky-50 text-sky-900 ring-sky-200`}>{labels.trailer}</span> : null}
      {inCar.map((p, i) => (
        <span key={`${p.key}-${i}`} className={`${chip} bg-amber-50 text-amber-900 ring-amber-200`}>
          {p.count > 1 ? `${p.count}× ` : ""}
          {labels.short[p.key] ?? p.key}
        </span>
      ))}
    </span>
  );
}

function ServiceCell({ name, audience }: { name: string; audience: string }) {
  return (
    <span className="inline-flex flex-wrap items-center gap-1.5">
      <span>{name}</span>
      <span className="inline-flex items-center rounded-full bg-zinc-900 px-2.5 py-0.5 text-[11px] font-medium text-white">{audience}</span>
    </span>
  );
}

/** The amount shown in the list: the same final bookingTotalEuros the dashboard totals add up. */
function listedAmount(r: QuoteRequest): string | null {
  const euros = bookingTotalEuros(r);
  return euros == null ? null : formatEuro(euros);
}

function href(params: Search) {
  const sp = new URLSearchParams(Object.entries(params).filter(([, v]) => v) as [string, string][]);
  const s = sp.toString();
  return s ? `/admin/requests?${s}` : "/admin/requests";
}

async function Stats() {
  const { admin: t } = await adminDictionary();
  const [counts, stats] = await Promise.all([statusCounts(), requestStats()]);
  return (
    <div className="mt-6 grid grid-cols-2 items-stretch gap-3 sm:gap-4 xl:grid-cols-4">
      <StatCard
        tone="accent"
        label={t.requests.statAwaiting}
        value={counts.new}
        hint={stats.last24h ? `${stats.last24h} received in the last 24h` : t.requests.statAwaitingNone}
        icon={<InboxIcon />}
      />
      <StatCard
        label={t.requests.statInProgress}
        value={counts.confirmed}
        hint={t.requests.statInProgressNote}
        icon={<CheckCircleIcon />}
      />
      <StatCard
        label={t.requests.statOpenQuotes}
        value={formatEuro(stats.monthAmount)}
        hint={interpolate(t.requests.statOpenQuotesNote, { count: stats.monthCount })}
        icon={<EuroIcon />}
      />
      <StatCard
        label={t.requests.statUpcoming}
        value={stats.upcoming}
        hint={`${stats.next7} in the next 7 days · ${formatEuro(stats.confirmedValue)} booked`}
        icon={<CalendarIcon />}
      />
    </div>
  );
}

function StatsSkeleton() {
  return (
    <div className="mt-6 grid grid-cols-2 gap-3 sm:gap-4 xl:grid-cols-4">
      {Array.from({ length: 4 }, (_, i) => (
        <StatCardSkeleton key={i} />
      ))}
    </div>
  );
}

/** Invoice link for each booking on this page, so Moneybird stays on the row instead of only inside the booking. */
async function moneybirdLinks(ids: string[]): Promise<Map<string, string>> {
  const links = new Map<string, string>();
  if (ids.length === 0) return links;
  try {
    const mb = schema.moneybirdInvoices;
    const found = await db
      .select({
        requestId: mb.requestId,
        number: mb.number,
        moneybirdId: mb.moneybirdId,
        url: mb.url,
        paymentUrl: mb.paymentUrl,
        creditedAt: mb.creditedAt,
      })
      .from(mb)
      .where(and(inArray(mb.requestId, ids), eq(mb.kind, "invoice"), sql`(${mb.number} is not null or ${mb.moneybirdId} is not null)`))
      // The main invoice before the booking fee's own (a company on a payment window has both)
      .orderBy(sql`(${mb.part} = 'booking_fee')`, desc(mb.createdAt));
    for (const row of found) {
      if (!row.requestId || row.creditedAt || links.has(row.requestId)) continue;
      const href = getInvoiceUrl(row);
      if (href) links.set(row.requestId, href);
    }
  } catch (error) {
    console.error("[bookings] moneybird links failed", error);
  }
  return links;
}

/**
 * Actual receipts per booking on this page (Mollie and/or Moneybird), and which
 * payment-plan bookings are still waiting. Matches Financials / syncBookingPaymentStatus.
 */
async function paymentSets(rows: QuoteRequest[]) {
  const mode = mollieConfig()?.mode;
  const ids = rows.map((r) => r.id);
  const mollieCents = new Map<string, number>();
  const birdCents = new Map<string, number>();
  const withInvoice = new Set<string>();
  if (ids.length > 0) {
    if (mode) {
      const found = await db
        .select({
          id: schema.payments.requestId,
          cents: sql<number>`coalesce(sum(${schema.payments.amountCents} - ${schema.payments.refundedCents} - ${schema.payments.chargedBackCents}), 0)::int`,
        })
        .from(schema.payments)
        .where(and(inArray(schema.payments.requestId, ids), eq(schema.payments.mode, mode), eq(schema.payments.status, "paid")))
        .groupBy(schema.payments.requestId);
      for (const row of found) if (row.id) mollieCents.set(row.id, Number(row.cents));
    }
    const mb = schema.moneybirdInvoices;
    const bird = await db
      .select({
        id: mb.requestId,
        cents: sql<number>`greatest(coalesce(${mb.totalCents}, 0) - coalesce(${mb.unpaidCents}, coalesce(${mb.totalCents}, 0)), 0)::int`.mapWith(Number),
      })
      .from(mb)
      .where(and(inArray(mb.requestId, ids), eq(mb.kind, "invoice"), sql`${mb.creditedAt} is null`))
      .orderBy(desc(mb.createdAt));
    // Summed: a company on a payment window has two live invoices (the booking fee, and the rest of the fare)
    for (const row of bird) {
      if (!row.id) continue;
      withInvoice.add(row.id);
      birdCents.set(row.id, (birdCents.get(row.id) ?? 0) + Number(row.cents));
    }
  }
  // Same rule as bookingReceivedCents / the detail page: the larger of Moneybird settled and Mollie net.
  // Preferring an unpaid Moneybird invoice alone hid card payments and left the list on Confirmed + PENDING.
  const paidCents = new Map<string, number>();
  for (const id of ids) {
    const received = Math.max(birdCents.get(id) ?? 0, mollieCents.get(id) ?? 0);
    if (received > 0) paidCents.set(id, received);
  }
  const paid = new Set([...paidCents.entries()].filter(([, cents]) => cents > 0).map(([id]) => id));
  const waiting = new Set(
    rows.filter((r) => r.paymentPlan && (r.status === "new" || r.status === "contacted" || r.status === "confirmed") && !paid.has(r.id)).map((r) => r.id),
  );
  return { paidCents, waiting };
}

async function Requests({ searchParams }: { searchParams: Promise<Search> }) {
  const { status, q, page: pageParam, queue, extra: extraParam } = await searchParams;
  // What has to be arranged besides the car (the client, 28 Nov 2026): add-ons, close protection, the trailer
  const extra = (EXTRA_FILTERS as readonly string[]).includes(extraParam ?? "") ? extraParam : undefined;
  const page = Math.max(1, Number(pageParam) || 1);
  const [{ rows, total }, counts, dict] = await Promise.all([
    listRequests({ status, search: q?.trim(), page, queue, extra }),
    statusCounts(),
    adminDictionary(),
  ]);
  const serviceLabels = dict.services;
  const t = dict.admin;
  // Requests on this page where a partner/guest has written and nobody on the team has opened it yet
  const amounts = new Map(rows.map((r: QuoteRequest) => [r.id, listedAmount(r)] as const));
  // Paid at booking, but the payment never came in (the checkout was left, or the booking came by chat or phone)
  const [unseen, { paidCents, waiting }, invoices] = await Promise.all([
    unseenPartnerMessages(rows.map((r: QuoteRequest) => r.id)),
    paymentSets(rows as QuoteRequest[]),
    moneybirdLinks(rows.map((r: QuoteRequest) => r.id)),
  ]);
  const paymentStandingFor = (r: QuoteRequest): { status: PaymentStanding; title?: string; label?: string } => {
    const received = paidCents.get(r.id) ?? 0;
    const total = invoiceCents({ quotedAmount: r.quotedAmount, priceEstimate: r.priceEstimate }) ?? 0;
    if (received > 0 && total > received) {
      const rest = formatEuro(((total - received) / 100).toFixed(2));
      const paidLabel = formatEuro((received / 100).toFixed(2));
      // Only a booking on the earlier fee-first way paid the service fee alone; since 30 Dec 2026 a payment is the full amount
      const feeOnly = isLegacySplit(r) && received === serviceFeeCents(r.priceEstimate);
      const title = interpolate(feeOnly ? t.requests.feePaidNote : t.requests.partPaidNote, { paid: paidLabel, rest });
      return { status: "PARTIAL" as const, title, label: feeOnly ? interpolate(t.review.serviceFeeBadge, { amount: paidLabel }) : undefined };
    }
    // Full receipts or legacy booking status "paid" — same signals as the detail header (not a stale paymentStatus alone).
    if ((received > 0 && total > 0 && received >= total) || r.status === "paid") return { status: "PAID" };
    // No receipt yet: Pending/OPEN standing is computed for callers, but the list never paints a PENDING pill.
    const awaiting = waiting.has(r.id) || r.status === "new" || r.status === "contacted" || r.status === "quoted";
    const stored =
      received <= 0 &&
      (r.paymentStatus?.trim().toUpperCase() === "PAID" || r.paymentStatus?.trim().toUpperCase() === "PARTIAL")
        ? "OPEN"
        : r.paymentStatus;
    return { status: paymentStanding(stored, false, awaiting && received <= 0), title: waiting.has(r.id) ? t.requests.notPaidNote : undefined };
  };
  /** List cards: lifecycle badge carries Paid; only show a secondary pill for part-paid / fee — never PENDING. */
  const paymentStatusBadge = (r: QuoteRequest) => {
    const standing = paymentStandingFor(r);
    if (standing.status !== "PARTIAL") return null;
    return <PaymentStatusBadge status={standing.status} title={standing.title} label={standing.label} />;
  };
  const listFullyPaid = (r: QuoteRequest) =>
    paymentStandingFor(r).status === "PAID" || r.status === "paid";
  const messageBell = (id: string) => {
    const n = unseen.get(id) ?? 0;
    if (!n) return null;
    const label = n === 1 ? t.requests.partnerMessage : interpolate(t.requests.partnerMessages, { count: n });
    return (
      <Link
        href={`/admin/requests/${id}#messages`}
        className="relative inline-flex size-7 shrink-0 items-center justify-center rounded-full bg-amber-100 text-amber-950 ring-1 ring-inset ring-amber-300"
        title={label}
        aria-label={label}
      >
        <BellIcon size={14} />
        <span className="absolute -right-1 -top-1 inline-flex min-w-4 items-center justify-center rounded-full bg-zinc-950 px-1 text-[10px] font-semibold tabular-nums text-white">{n}</span>
      </Link>
    );
  };
  // Where a journey ends: its destination, or for an hourly booking without one, how long the chauffeur is booked
  const journeyEnd = (r: QuoteRequest) =>
    r.destination ?? (r.durationHours ? interpolate(t.requestDetail.durationValue, { hours: r.durationHours }) : null);

  const all = Object.values(counts).reduce((a, b) => a + b, 0);
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  // No "Awaiting payment" tab — legacy quoted rows count under In discussion.
  const tabCount = (s: (typeof LIST_FILTER_STATUSES)[number]) =>
    s === "contacted" ? counts.contacted + counts.quoted : counts[s];
  const tabs = [
    { key: "", label: t.requests.all, n: all, dot: "" },
    ...LIST_FILTER_STATUSES.map((s) => ({ key: s, label: t.statuses[s], n: tabCount(s), dot: STATUS_DOT[s] })),
  ];
  const filtered = Boolean(q || status || queue || extra);
  const extraTabs = [
    { key: undefined, label: t.requests.extrasAny },
    { key: "addons", label: t.requests.extrasAddons },
    { key: "cp", label: t.requests.extrasCp },
    { key: "trailer", label: t.requests.extrasTrailer },
  ];
  const chips = (r: QuoteRequest) => <ExtrasChips request={r} labels={{ cp: t.requests.chipCp, trailer: t.requests.chipTrailer, none: t.requests.chipNone, short: t.requests.extraShort }} />;
  const from = total === 0 ? 0 : (page - 1) * PAGE_SIZE + 1;
  const to = Math.min(total, page * PAGE_SIZE);

  return (
    <Card className="mt-6 overflow-hidden">
      {/* Booking Streams: Plan Your Journey (Standard) vs Corporate Bookings */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-zinc-100 bg-zinc-50/70 px-4 py-2.5 sm:px-5">
        <div className="flex items-center gap-2">
          <span className="text-xs font-medium text-zinc-500">{t.requests.streamLabel}</span>
          <div className="inline-flex rounded-lg border border-zinc-200 bg-white p-0.5 shadow-xs">
            <Link
              href={href({ status, q, queue: undefined, extra })}
              className={`rounded-md px-3 py-1 text-xs font-semibold transition ${
                !queue ? "bg-zinc-950 text-white shadow-xs" : "text-zinc-600 hover:text-zinc-950"
              }`}
            >
              {t.requests.streamAll}
            </Link>
            <Link
              href={href({ status, q, queue: "corporate", extra })}
              className={`rounded-md px-3 py-1 text-xs font-semibold transition ${
                queue === "corporate" ? "bg-zinc-950 text-white shadow-xs" : "text-zinc-600 hover:text-zinc-950"
              }`}
            >
              {t.requests.streamCorporate}
            </Link>
            <Link
              href={href({ status, q, queue: "standard", extra })}
              className={`rounded-md px-3 py-1 text-xs font-semibold transition ${
                queue === "standard" ? "bg-zinc-950 text-white shadow-xs" : "text-zinc-600 hover:text-zinc-950"
              }`}
            >
              {t.requests.streamStandard}
            </Link>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <span className="text-xs font-medium text-zinc-500">{t.requests.extrasFilter}</span>
          <div className="inline-flex flex-wrap rounded-lg border border-zinc-200 bg-white p-0.5 shadow-xs">
            {extraTabs.map((tab) => (
              <Link
                key={tab.key ?? "any"}
                href={href({ status, q, queue, extra: tab.key })}
                aria-current={extra === tab.key ? "page" : undefined}
                className={`rounded-md px-3 py-1 text-xs font-semibold transition ${
                  extra === tab.key ? (tab.key === "cp" ? "bg-red-700 text-white shadow-xs" : "bg-zinc-950 text-white shadow-xs") : "text-zinc-600 hover:text-zinc-950"
                }`}
              >
                {tab.label}
              </Link>
            ))}
          </div>
        </div>
      </div>

      {/* Toolbar */}
      <div className="flex flex-col gap-3 border-b border-zinc-100 p-3 sm:p-4 2xl:flex-row 2xl:items-center 2xl:justify-between">
        <nav className="-mx-3 overflow-x-auto px-3 sm:mx-0 sm:px-0" aria-label={t.common.filterByStatus}>
          <div className="inline-flex gap-1 rounded-lg bg-zinc-100/80 p-1">
            {tabs.map((t) => {
              const activeKey = status === "quoted" ? "contacted" : (status ?? "");
              const active = activeKey === t.key;
              return (
                <Link
                  key={t.key || "all"}
                  href={href({ status: t.key, q, queue, extra })}
                  aria-current={active ? "page" : undefined}
                  className={`flex h-8 shrink-0 items-center gap-2 whitespace-nowrap rounded-md px-3 text-[13px] font-medium transition ${
                    active ? "bg-white text-zinc-950 shadow-card ring-1 ring-zinc-200/80" : "text-zinc-500 hover:text-zinc-900"
                  }`}
                >
                  {t.dot && <span aria-hidden="true" className={`size-1.5 rounded-full ${t.key === "new" ? "bg-zinc-950" : t.dot}`} />}
                  {t.label}
                  <span className={`tabular-nums ${active ? "text-zinc-500" : "text-zinc-400"}`}>{t.n}</span>
                </Link>
              );
            })}
          </div>
        </nav>
        <form action="/admin/requests" role="search" className="flex w-full gap-2 sm:max-w-md 2xl:w-auto 2xl:max-w-none">
          {status && <input type="hidden" name="status" value={status} />}
          {queue && <input type="hidden" name="queue" value={queue} />}
          {extra && <input type="hidden" name="extra" value={extra} />}
          <div className="relative min-w-0 flex-1 2xl:w-72 2xl:flex-none">
            <SearchIcon className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-zinc-400" />
            <LiveSearchInput
              status={status}
              queue={queue}
              extra={extra}
              defaultValue={q}
              placeholder={t.requests.searchPlaceholder}
              aria-label={t.requests.searchLabel}
              className={`${field} h-9 pl-9 ${q ? "pr-9" : ""}`}
            />
            {q && (
              <Link
                href={href({ status, queue, extra })}
                aria-label={t.common.clear}
                title={t.common.clear}
                className="absolute right-2 top-1/2 grid size-6 -translate-y-1/2 place-items-center rounded-md text-zinc-950 hover:bg-zinc-100 hover:text-zinc-950"
              >
                <XIcon size={14} className="text-zinc-950" />
              </Link>
            )}
          </div>
          <button className={`${btn.base} ${btn.primary} ${btn.md}`}>{t.common.search}</button>
        </form>
      </div>

      {rows.length === 0 ? (
        <EmptyState
          icon={filtered ? <SearchIcon size={18} /> : <InboxIcon size={18} />}
          title={filtered ? t.requests.emptyFiltered : t.requests.emptyAll}
          description={
            filtered
              ? t.requests.emptyFilteredNote
              : t.requests.emptyAllNote
          }
          action={
            filtered && (
              <Link href="/admin/requests" className={`${btn.base} ${btn.secondary} ${btn.md}`}>
                {t.common.resetFilters}
              </Link>
            )
          }
        />
      ) : (
        <>
          {/* Phones, tablets and small laptops: stacked list */}
          <ul className="divide-y divide-zinc-100 xl:hidden">
            {rows.map((r: QuoteRequest) => {
              const pickup = r.pickupAt ? pickupParts(r.pickupAt) : null;
              const destinationsArray = [...(r.destinations ?? []), journeyEnd(r)].filter(Boolean);
              return (
                <li key={r.id} className="relative">
                  {messageBell(r.id) ? <div className="absolute top-4 right-4 z-10">{messageBell(r.id)}</div> : null}
                  {invoices.get(r.id) && (
                    <div className="flex justify-end px-4 pt-3">
                      <a href={invoices.get(r.id)} target="_blank" rel="noopener noreferrer" className={`${btn.base} ${btn.primary} ${btn.sm}`}>
                        {t.moneybird.openInMoneybird}
                      </a>
                    </div>
                  )}
                  <Link href={`/admin/requests/${r.id}`} className="flex w-full cursor-pointer gap-3 px-4 py-4 transition-colors hover:bg-zinc-50 active:bg-zinc-100">
                    <Avatar name={r.name} />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-start justify-between gap-3">
                        <div className="min-w-0">
                          <p className={`truncate text-sm ${r.status === "new" ? "font-semibold" : "font-medium"} text-zinc-950`}>{r.name}</p>
                          <p className="truncate text-xs text-zinc-500">{r.email}</p>
                        </div>
                        <span className="flex flex-col items-end gap-1">
                          <StatusBadge status={r.status} fullyPaid={listFullyPaid(r)} />
                          <UrgentBadge request={r} />
                          {paymentStatusBadge(r)}
                        </span>
                      </div>
                      <p className="mt-2 line-clamp-2 text-sm text-zinc-700">
                        {r.collection === null ? (
                          (r.entity ?? r.itinerary)
                        ) : (
                          <>
                            {r.collection} <span className="text-zinc-400">→</span> {destinationsArray.join(" → ")}
                          </>
                        )}
                      </p>
                      {chips(r)}
                      <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-zinc-500">
                        <span className="inline-flex items-center gap-1">
                          <CalendarIcon size={12} />
                          {pickup ? `${pickup.date} · ${pickup.time}` : "—"}
                        </span>
                        <ServiceCell
                          name={bookingServiceName(r, serviceLabels)}
                          audience={isCorporateBooking(r) ? t.requests.segmentBusiness : t.requests.segmentPublic}
                        />
                        <span className="ml-auto flex items-center gap-3">
                          {amounts.get(r.id) && <span className="font-medium tabular-nums text-zinc-900">{amounts.get(r.id)}</span>}
                          <span className="font-mono text-[11px] text-zinc-400">{r.reference}</span>
                        </span>
                      </div>
                    </div>
                  </Link>
                </li>
              );
            })}
          </ul>

          {/* Wide screens: table */}
          <div className="hidden max-h-[calc(100dvh-9rem)] overflow-auto xl:block">
            <table className="w-full text-left text-sm">
              <thead>
                <tr className="sticky top-0 z-10 border-b border-zinc-100 bg-zinc-50 text-xs font-medium text-zinc-500">
                  <th scope="col" className="py-2.5 pl-5 pr-3 font-medium">{t.requests.colClient}</th>
                  <th scope="col" className="px-3 py-2.5 font-medium">{t.requests.colJourney}</th>
                  <th scope="col" className="px-3 py-2.5 font-medium">{t.requests.colPickup}</th>
                  <th scope="col" className="px-3 py-2.5 font-medium">{t.requests.colService}</th>
                  <th scope="col" className="px-3 py-2.5 font-medium">{t.requests.colExtras}</th>
                  <th scope="col" className="px-3 py-2.5 text-right font-medium">{t.requests.colQuote}</th>
                  <th scope="col" className="px-3 py-2.5 font-medium">{t.requests.colStatus}</th>
                  <th scope="col" className="py-2.5 pl-3 pr-5 text-right font-medium">{t.requests.colReceived}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-100">
                {rows.map((r: QuoteRequest) => {
                  const pickup = r.pickupAt ? pickupParts(r.pickupAt) : null;
                  const pickupAt = r.pickupAt ? pickupInstant(r.pickupAt) : null;
                  const past = pickupAt ? isPast(pickupAt) : false;
                  
                  const isBespoke = r.collection === null;
                  const allStops = isBespoke
                    ? []
                    : [r.collection, ...(r.destinations ?? []), journeyEnd(r)].filter(Boolean);

                  return (
                    <ClickableRow key={r.id} href={`/admin/requests/${r.id}`} className="group relative transition-colors hover:bg-zinc-50/80">
                      <td className="py-3.5 pl-5 pr-3">
                        <div className="flex items-center gap-3">
                          {r.status === "new" && <span aria-label={t.requests.unread} className="absolute left-1.5 size-1.5 rounded-full bg-zinc-950" />}
                          <Avatar name={r.name} size="sm" />
                          <div className="min-w-0">
                            <Link
                              href={`/admin/requests/${r.id}`}
                              className={`block max-w-44 truncate text-zinc-950 ${
                                r.status === "new" ? "font-semibold" : "font-medium"
                              }`}
                            >
                              {r.name}
                            </Link>
                            <span className="block max-w-44 truncate text-xs text-zinc-500" title={r.email}>{r.email}</span>
                            {messageBell(r.id)}
                          </div>
                        </div>
                      </td>
                      <td className="max-w-56 px-3 py-3.5">
                        {isBespoke ? (
                          <div className="text-[13px] leading-5 text-zinc-700">
                            <p className="truncate" title={r.entity ?? ""}>{r.entity}</p>
                            <p className="truncate" title={r.itinerary ?? ""}>{r.itinerary}</p>
                          </div>
                        ) : (
                          <div className="relative flex flex-col gap-1.5 py-0.5 text-[13px] leading-4 text-zinc-700">
                            {allStops.map((stop, i) => {
                              const isFirst = i === 0;
                              const isLast = i === allStops.length - 1;
                              
                              return (
                                <div key={i} className="flex items-center gap-2.5">
                                  <span aria-hidden="true" className="relative flex size-2 shrink-0 items-center justify-center">
                                    {!isFirst && (
                                      <span className="absolute -top-3 left-[3px] h-3 w-px bg-zinc-300" />
                                    )}
                                    <span
                                      className={`size-1.5 rounded-full ${
                                        isFirst
                                          ? "border border-zinc-400 bg-white"
                                          : isLast
                                          ? "bg-zinc-950"
                                          : "bg-zinc-900 ring-2 ring-zinc-100"
                                      }`}
                                    />
                                  </span>
                                  <span className="truncate" title={stop as string}>{stop}</span>
                                </div>
                              );
                            })}
                          </div>
                        )}
                      </td>
                      <td className="whitespace-nowrap px-3 py-3.5">
                        {pickup && pickupAt ? (
                          <>
                            <p className={`font-medium ${past ? "text-zinc-500" : "text-zinc-900"}`}>{pickup.date}</p>
                            <p className="text-xs text-zinc-500">
                              {pickup.time} · {formatRelative(pickupAt)}
                            </p>
                          </>
                        ) : (
                          <span className="text-zinc-300">—</span>
                        )}
                      </td>
                      <td className="px-3 py-3.5 text-zinc-600">
                        <ServiceCell
                          name={bookingServiceName(r, serviceLabels)}
                          audience={isCorporateBooking(r) ? t.requests.segmentBusiness : t.requests.segmentPublic}
                        />
                      </td>
                      <td className="max-w-48 px-3 py-3.5">{chips(r)}</td>
                      <td className="whitespace-nowrap px-3 py-3.5 text-right tabular-nums text-zinc-900">
                        {amounts.get(r.id) ?? <span className="text-zinc-300">—</span>}
                      </td>
                      <td className="px-3 py-3.5">
                        <span className="flex flex-col items-start gap-1">
                          <StatusBadge status={r.status} fullyPaid={listFullyPaid(r)} />
                          <UrgentBadge request={r} />
                          {paymentStatusBadge(r)}
                          {invoices.get(r.id) && (
                            <a href={invoices.get(r.id)} target="_blank" rel="noopener noreferrer" className={`${btn.base} ${btn.primary} ${btn.sm}`}>
                              {t.moneybird.openInMoneybird}
                            </a>
                          )}
                        </span>
                      </td>
                      <td className="whitespace-nowrap py-3.5 pl-3 pr-5 text-right">
                        <p className="text-zinc-700" title={formatTimestamp(r.createdAt)}>
                          {formatRelative(r.createdAt)}
                        </p>
                        <p className="font-mono text-[11px] text-zinc-400">{r.reference}</p>
                      </td>
                    </ClickableRow>
                  );
                })}
              </tbody>
            </table>
          </div>
        </>
      )}

      {/* Footer / pagination */}
      {total > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-zinc-100 px-4 py-3 text-[13px] text-zinc-500 sm:px-5">
          <p>
            Showing <span className="font-medium tabular-nums text-zinc-900">{from}–{to}</span> of{" "}
            <span className="font-medium tabular-nums text-zinc-900">{total}</span> {total === 1 ? "request" : "requests"}
          </p>
          {pages > 1 && (
            <nav className="flex items-center gap-2" aria-label={t.common.pagination}>
              <PageLink disabled={page <= 1} href={href({ status, q, queue, extra, page: String(page - 1) })} label={t.common.previousPage}>
                <ChevronLeftIcon />
              </PageLink>
              {pageWindow(page, pages).map((n, i) =>
                n === null ? (
                  <span key={`gap-${i}`} aria-hidden="true" className="px-1">
                    …
                  </span>
                ) : (
                  <Link
                    key={n}
                    href={href({ status, q, queue, extra, page: n === 1 ? undefined : String(n) })}
                    aria-current={n === page ? "page" : undefined}
                    className={`${btn.base} size-8 px-0 tabular-nums ${n === page ? btn.primary : btn.secondary}`}
                  >
                    {n}
                  </Link>
                ),
              )}
              <PageLink disabled={page >= pages} href={href({ status, q, queue, extra, page: String(page + 1) })} label={t.common.nextPage}>
                <ChevronRightIcon />
              </PageLink>
            </nav>
          )}
        </div>
      )}
    </Card>
  );
}

function pageWindow(page: number, pages: number): (number | null)[] {
  const shown = [...new Set([1, page - 1, page, page + 1, pages].filter((n) => n >= 1 && n <= pages))].sort((a, b) => a - b);
  return shown.flatMap((n, i) => (i > 0 && n - shown[i - 1] > 1 ? [null, n] : [n]));
}

function PageLink({ disabled, href, label, children }: { disabled: boolean; href: string; label: string; children: React.ReactNode }) {
  const cls = `${btn.base} ${btn.secondary} size-8 px-0`;
  if (disabled) {
    return (
      <span aria-disabled="true" aria-label={label} className={`${cls} cursor-not-allowed opacity-40`}>
        {children}
      </span>
    );
  }
  return (
    <Link href={href} aria-label={label} className={cls}>
      {children}
    </Link>
  );
}

function TableSkeleton() {
  return (
    <Card className="mt-6 overflow-hidden">
      <div className="flex flex-col gap-3 border-b border-zinc-100 p-4 xl:flex-row xl:justify-between">
        <Skeleton className="h-10 w-full max-w-xl rounded-lg" />
        <Skeleton className="h-9 w-full rounded-lg xl:w-80" />
      </div>
      <div className="divide-y divide-zinc-100">
        {Array.from({ length: 6 }, (_, i) => (
          <div key={i} className="flex items-center gap-4 px-5 py-4">
            <Skeleton className="size-8 rounded-full" />
            <div className="flex-1 space-y-2">
              <Skeleton className="h-3.5 w-40" />
              <Skeleton className="h-3 w-56" />
            </div>
            <Skeleton className="hidden h-3.5 w-32 md:block" />
            <Skeleton className="h-5 w-20 rounded-full" />
          </div>
        ))}
      </div>
    </Card>
  );
}