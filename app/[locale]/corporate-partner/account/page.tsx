import Link from "next/link";
import { Suspense } from "react";
import { billingDetails } from "@/lib/corporate/billing";
import { requirePartner } from "@/lib/corporate/portal";
import { corporatePortalTabCounts, isCorporatePortalTab, listCorporatePortalBookings, PORTAL_TABS, type CorporatePortalTab } from "@/lib/corporate/portal-data";
import { refreshCorporateAccountInvoices } from "@/lib/corporate/mollie-invoice";
import { corporatePortalRole } from "@/lib/corporate/portal-session";
import { formatPickup } from "@/lib/corporate/format";
import { getDict } from "@/lib/i18n/get-dictionary";
import { localizedPath } from "@/lib/i18n/pathnames";
import { serviceLabel, type RequestStatus } from "@/lib/quotes/constants";
import { corporateMetadata, PanelSkeleton } from "../../_components/corporate-shell";
import { linkButton } from "../../_components/corporate-styles";
import { PortalPage } from "../../_components/portal-shell";
import { PortalStatus } from "../../_components/portal-status";

/**
 * The partner's bookings, split into new, confirmed, paid, upcoming, and past. The list only ever holds this company's bookings.
 */
async function Bookings({ searchParams }: Pick<PageProps<"/[locale]/corporate-partner/account">, "searchParams">) {
  const { tab: rawTab } = await searchParams;
  const { locale, contact } = await requirePartner("/corporate-partner/account");
  await refreshCorporateAccountInvoices(contact.id).catch((err) => console.error("[corporate] monthly invoice refresh failed", err));
  const [d, billing, role, counts] = await Promise.all([getDict(), billingDetails(contact.id), corporatePortalRole(), corporatePortalTabCounts()]);
  const p = d.portal;

  const tab: CorporatePortalTab = isCorporatePortalTab(rawTab) ? rawTab : "new";
  const rows = await listCorporatePortalBookings(tab);
  const base = localizedPath("/corporate-partner/account", locale);
  const detail = (reference: string) => `${localizedPath("/corporate-partner/account/booking", locale)}?ref=${reference}`;
  const tabLabel: Record<CorporatePortalTab, string> = { new: p.tabNew, confirmed: p.tabConfirmed, paid: p.tabPaid, upcoming: p.tabUpcoming, past: p.tabPast };
  const empty: Record<CorporatePortalTab, string> = { new: p.emptyNew, confirmed: p.emptyConfirmed, paid: p.emptyPaid, upcoming: p.emptyUpcoming, past: p.emptyPast };

  return (
    <div className="flex flex-col gap-6">
      {role !== "authorised_booker" && billing && !billing.complete && (
        <p className="m-0 border border-solid border-ink-225 bg-white p-4 text-[14px] text-ink-800">
          {p.billing.missingNotice}{" "}
          <Link href={localizedPath("/corporate-partner/account/profile", locale)} className="text-ink-950 underline underline-offset-4">
            {p.billing.missingLink}
          </Link>
        </p>
      )}
      <ul className="m-0 flex list-none flex-wrap gap-x-6 gap-y-1 border-b border-white/20 p-0" aria-label={p.headingBookings}>
        {PORTAL_TABS.map((key) => {
          const current = key === tab;
          return (
            <li key={key}>
              <Link
                href={`${base}?tab=${key}`}
                aria-current={current ? "page" : undefined}
                className={`inline-block border-b-2 px-0.5 pb-3 text-[12px] tracking-[0.16em] uppercase no-underline sm:tracking-[0.18em] ${current ? "ee-mark -mb-px border-ink-950 font-bold text-ink-950" : "ee-mark-hover border-transparent font-semibold text-zinc-400 hover:border-ink-950 hover:text-ink-950"}`}
              >
                {tabLabel[key]} <span className={current ? "text-[#ffffff]/70" : "text-zinc-500"}>({counts[key]})</span>
              </Link>
            </li>
          );
        })}
      </ul>

      {rows.length === 0 ? (
        <div className="flex flex-col items-start gap-4">
          <p className="m-0 text-[15px] text-ink-700">{empty[tab]}</p>
          <Link href={localizedPath("/corporate-partner/account/new-booking", locale)} className={linkButton}>
            {p.emptyAction}
          </Link>
        </div>
      ) : (
        <ul className="m-0 flex list-none flex-col gap-px border border-ink-225 bg-ink-225 p-0">
          {rows.map((r) => {
            const trip =
              r.collection && r.destination
                ? `${r.collection} → ${r.destination}`
                : serviceLabel(r.service, d.services);
            return (
              <li key={r.reference} className="bg-white">
                <Link href={detail(r.reference)} className="grid gap-x-6 gap-y-2 px-5 py-4 text-ink-950 no-underline hover:bg-ink-50 md:grid-cols-[minmax(0,1fr)_auto] md:items-center">
                  <span className="flex min-w-0 flex-col gap-1">
                    <span className="flex flex-wrap items-center gap-3">
                      <strong className="text-[14px] font-semibold tracking-[0.08em]">{r.reference}</strong>
                      <PortalStatus status={r.status as RequestStatus} labels={p.statuses} />
                    </span>
                    <span className="wrap-break-word text-[15px]">{trip}</span>
                    <span className="text-[13px] text-ink-600">{r.pickupAt ? formatPickup(r.pickupAt, locale) : p.dateToBeAgreed}</span>
                    {(r.passengerName || r.passengerPhone) && (
                      <span className="text-[13px] text-ink-700">{[r.passengerName, r.passengerPhone].filter(Boolean).join(" · ")}</span>
                    )}
                    {r.poReference ? <span className="text-[13px] text-ink-700">{p.poReference}: {r.poReference}</span> : null}
                    {r.chauffeur ? (
                      <span className="text-[13px] text-ink-700">
                        {p.chauffeur}: {r.chauffeur.name}
                        {r.chauffeur.phone ? ` · ${r.chauffeur.phone}` : ""}
                        {` · ${r.chauffeur.vehicle}`}
                        {r.chauffeur.plate ? ` · ${r.chauffeur.plate}` : ""}
                      </span>
                    ) : null}
                  </span>
                  <span className="text-[12px] tracking-[0.2em] text-ink-600 uppercase underline underline-offset-4">{p.viewBooking}</span>
                </Link>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

export default async function AccountPage({ searchParams }: PageProps<"/[locale]/corporate-partner/account">) {
  const p = (await getDict()).portal;
  return (
    <PortalPage route="/corporate-partner/account" current="bookings" heading={p.headingBookings}>
      <Suspense fallback={<PanelSkeleton />}>
        <Bookings searchParams={searchParams} />
      </Suspense>
    </PortalPage>
  );
}

export async function generateMetadata() {
  const p = (await getDict()).portal;
  return corporateMetadata("/corporate-partner/account", p.metaTitleBookings, (await getDict()).corporatePartner.metaDescription, false);
}
