import type { Metadata } from "next";
import { Suspense } from "react";
import { and, asc, count, inArray, sql, type SQL } from "drizzle-orm";
import { can } from "@/lib/admin/access";
import { extraCondition } from "@/lib/admin/queries";
import { requireArea } from "@/lib/auth/session";
import { db, schema } from "@/lib/db";
import { DEFAULT_LOCALE } from "@/lib/i18n/config";
import { getDictionary } from "@/lib/i18n/get-dictionary";
import { readAddonOffers } from "@/lib/addons/offers";
import { cleanExtras, TRAILER_KEY } from "@/lib/pricing/extras";
import { lifecycleBadgeStatus, type RequestStatus } from "@/lib/quotes/constants";
import { Card, PageBody, PageHeader, Skeleton } from "../../_components/ui";
import { addonLabel, LOW_STOCK } from "./addon-rules";
import { AvailabilityCard, StockCard, SuppliersCard, type AvailabilityRow, type StockRow, type SupplierRow } from "./addons-manager";
import { BookingsTabs } from "./bookings-tabs";
import { ProtectionCompaniesCard } from "./protection-manager";

const { quoteRequests: q, protectionCompanies: pc } = schema;

/** Bookings still to be arranged: being discussed or confirmed. */
const OPEN_STATUSES: RequestStatus[] = ["new", "contacted", "quoted", "confirmed", "paid"];

/**
 * Not yet over: the pick-up (or the return journey) is today or later in Amsterdam. pickup_at is an Amsterdam wall-clock
 * time without a zone, so "today" is worked out in the database in Amsterdam, never from the server's clock.
 */
const upcoming = sql`(${q.pickupAt} is null or greatest(${q.pickupAt}, ${q.returnAt}) >= (now() at time zone 'Europe/Amsterdam')::date)`;

/** Over: the pick-up (and the return journey) was before today in Amsterdam. */
const past = sql<boolean>`(${q.pickupAt} is not null and greatest(${q.pickupAt}, ${q.returnAt}) < (now() at time zone 'Europe/Amsterdam')::date)`;

/** The bookings the lists show. Cancelled ones are left out; filters on the page narrow the rest. */
const LISTED_STATUSES: RequestStatus[] = [...OPEN_STATUSES, "completed"];

/**
 * Bookings matching `extra`: the ones to come first, soonest first, then past ones, latest first (marked past).
 * Explicit columns: security notes never leave the server.
 */
function listedBookings(extra: SQL | undefined) {
  return db
    .select({
      id: q.id,
      reference: q.reference,
      name: q.name,
      entity: q.entity,
      email: q.email,
      passengerName: q.passengerName,
      pickupAt: q.pickupAt,
      status: q.status,
      paymentStatus: q.paymentStatus,
      extras: q.extras,
      closeProtection: q.closeProtection,
      companyId: q.protectionCompanyId,
      past,
    })
    .from(q)
    .where(and(inArray(q.status, LISTED_STATUSES), extra, sql`(${q.pickupAt} is null or greatest(${q.pickupAt}, ${q.returnAt}) >= ((now() at time zone 'Europe/Amsterdam')::date - 30))`))
    .orderBy(sql`${past} asc`, sql`case when ${past} then null else ${q.pickupAt} end asc nulls last`, sql`${q.pickupAt} desc`)
    .limit(50);
}

export const instant = false;

export async function generateMetadata(): Promise<Metadata> {
  const { admin } = await getDictionary(DEFAULT_LOCALE);
  return { title: `${admin.nav.addons ?? "Add-ons"} — Ecram Execs` };
}

export default function AddonsPage() {
  return (
    <Suspense
      fallback={
        <PageBody>
          <div className="mt-6 grid grid-cols-1 gap-4 lg:grid-cols-2" aria-busy="true">
            <Card><div className="flex flex-col gap-3 p-5"><Skeleton className="h-5 w-40" /><Skeleton className="h-24 w-full" /><Skeleton className="h-24 w-full" /></div></Card>
            <Card><div className="flex flex-col gap-3 p-5"><Skeleton className="h-5 w-32" /><Skeleton className="h-16 w-full" /></div></Card>
          </div>
        </PageBody>
      }
    >
      <Addons />
    </Suspense>
  );
}

async function Addons() {
  const admin = await requireArea("/admin/addons");
  // Who protects a guest is security detail, like the security notes: only staff who can approve bookings see it
  const approver = can(admin.role, admin.permissions, "approve");
  const [stock, addonOffers, suppliers, cpBookings, addonBookings, companies, companyLoad, dict] = await Promise.all([
    db.select().from(schema.addonStock),
    readAddonOffers(),
    db.select().from(schema.addonSuppliers).orderBy(asc(schema.addonSuppliers.name)),
    listedBookings(extraCondition("cp")),
    listedBookings(extraCondition("addons")),
    approver ? db.select().from(pc).orderBy(asc(pc.name)) : Promise.resolve([]),
    approver
      ? db.select({ id: q.protectionCompanyId, n: count() }).from(q).where(and(inArray(q.status, OPEN_STATUSES), upcoming, sql`${q.protectionCompanyId} is not null`)).groupBy(q.protectionCompanyId)
      : Promise.resolve([]),
    getDictionary(admin.locale),
  ]);
  const statusLabels = dict.admin.statuses;
  const companyName = new Map(companies.map((c) => [c.id, c.name]));
  const loads = new Map(companyLoad.map((row) => [row.id, row.n]));
  const byKey = new Map(stock.map((row) => [row.key, row]));
  const availabilityRows: AvailabilityRow[] = addonOffers.map((offer) => ({
    key: offer.key,
    label: offer.name,
    availability: offer.availability,
    expected: offer.expected,
  }));
  const rows: StockRow[] = addonOffers
    .filter((offer) => offer.key !== TRAILER_KEY)
    .map((offer) => {
      const row = byKey.get(offer.key);
      return { key: offer.key, label: offer.name || addonLabel(offer.key), onHand: row?.onHand ?? 0, supplierId: row?.supplierId ?? null };
    });
  const supplierRows: SupplierRow[] = suppliers.map((supplier) => ({
    id: supplier.id,
    name: supplier.name,
    email: supplier.email,
    phone: supplier.phone,
    notes: supplier.notes,
    linked: rows.filter((row) => row.supplierId === supplier.id).map((row) => row.label),
  }));
  const low = rows.filter((row) => row.onHand < LOW_STOCK).length;
  return (
    <PageBody>
      <PageHeader
        title="Add-ons"
        description={low > 0 ? `${low} of ${rows.length} add-ons are running low.` : "Bookings with add-ons or close protection, and the stock and suppliers behind them."}
      />
      <BookingsTabs
        copy={dict.admin.addonsPage}
        statusLabels={statusLabels}
        protection={cpBookings.map((b) => ({
          id: b.id,
          reference: b.reference,
          name: b.name,
          entity: b.entity,
          email: b.email,
          passengerName: b.passengerName,
          pickupAt: b.pickupAt,
          status: lifecycleBadgeStatus(b.status, (b.paymentStatus ?? "").toUpperCase() === "PAID"),
          detail: approver ? (b.companyId ? (companyName.get(b.companyId) ?? "—") : "No company yet") : null,
          // A past booking without a company is history, not something to arrange
          missing: approver && !b.companyId && !b.past,
          past: b.past,
          extraKeys: [],
        }))}
        addons={addonBookings.map((b) => ({
          id: b.id,
          reference: b.reference,
          name: b.name,
          entity: b.entity,
          email: b.email,
          passengerName: b.passengerName,
          pickupAt: b.pickupAt,
          status: lifecycleBadgeStatus(b.status, (b.paymentStatus ?? "").toUpperCase() === "PAID"),
          detail: addonsLine(b.extras),
          missing: false,
          past: b.past,
          extraKeys: cleanExtras(b.extras).map((pick) => pick.key),
        }))}
        addonTypes={[
          { key: "champagne", label: "Champagne" },
          { key: "chocolates", label: "Chocolate" },
          { key: "flowers", label: "Flowers" },
          { key: "newspapers", label: "Newspaper" },
          { key: "trailer", label: "Trailer" },
        ]}
      />
      {approver ? (
        <ProtectionCompaniesCard
          companies={companies.map((c) => ({ id: c.id, name: c.name, contactName: c.contactName, email: c.email, phone: c.phone, notes: c.notes, bookings: loads.get(c.id) ?? 0 }))}
        />
      ) : null}
      <AvailabilityCard rows={availabilityRows} />
      <StockCard rows={rows} suppliers={supplierRows} />
      <SuppliersCard suppliers={supplierRows} addons={rows.map(({ key, label }) => ({ key, label }))} />
    </PageBody>
  );
}

/** "2× Champagne · Flowers · Trailer" */
function addonsLine(raw: unknown): string {
  return cleanExtras(raw)
    .map((p) => (p.key === TRAILER_KEY ? "Trailer" : `${p.count > 1 ? `${p.count}× ` : ""}${addonLabel(p.key)}`))
    .join(" · ");
}
