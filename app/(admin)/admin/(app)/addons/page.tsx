import type { Metadata } from "next";
import { Suspense } from "react";
import Link from "next/link";
import { and, asc, count, inArray, sql, type SQL } from "drizzle-orm";
import { can } from "@/lib/admin/access";
import { pickupParts } from "@/lib/admin/format";
import { extraCondition } from "@/lib/admin/queries";
import { requireArea } from "@/lib/auth/session";
import { db, schema } from "@/lib/db";
import { DEFAULT_LOCALE } from "@/lib/i18n/config";
import { getDictionary } from "@/lib/i18n/get-dictionary";
import { cleanExtras, STOCKED_EXTRA_KEYS, TRAILER_KEY } from "@/lib/pricing/extras";
import type { RequestStatus } from "@/lib/quotes/constants";
import { StatusBadge } from "../../_components/status-badge";
import { Card, PageBody, PageHeader, Skeleton } from "../../_components/ui";
import { addonLabel, LOW_STOCK } from "./addon-rules";
import { StockCard, SuppliersCard, type StockRow, type SupplierRow } from "./addons-manager";
import { ProtectionCompaniesCard } from "./protection-manager";

const { quoteRequests: q, protectionCompanies: pc } = schema;

/** Bookings still to be arranged: being discussed or confirmed. */
const OPEN_STATUSES: RequestStatus[] = ["new", "contacted", "quoted", "confirmed"];

/**
 * Not yet over: the pick-up (or the return journey) is today or later in Amsterdam. pickup_at is an Amsterdam wall-clock
 * time without a zone, so "today" is worked out in the database in Amsterdam, never from the server's clock.
 */
const upcoming = sql`(${q.pickupAt} is null or greatest(${q.pickupAt}, ${q.returnAt}) >= (now() at time zone 'Europe/Amsterdam')::date)`;

/** Up to 50 open, upcoming bookings matching `extra`, soonest first. Explicit columns: security notes never leave the server. */
function openBookings(extra: SQL | undefined) {
  return db
    .select({ id: q.id, reference: q.reference, name: q.name, entity: q.entity, pickupAt: q.pickupAt, status: q.status, extras: q.extras, closeProtection: q.closeProtection, companyId: q.protectionCompanyId })
    .from(q)
    .where(and(inArray(q.status, OPEN_STATUSES), upcoming, extra))
    .orderBy(sql`${q.pickupAt} asc nulls last`)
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
  const [stock, suppliers, cpBookings, addonBookings, companies, companyLoad] = await Promise.all([
    db.select().from(schema.addonStock),
    db.select().from(schema.addonSuppliers).orderBy(asc(schema.addonSuppliers.name)),
    openBookings(extraCondition("cp")),
    openBookings(extraCondition("addons")),
    approver ? db.select().from(pc).orderBy(asc(pc.name)) : Promise.resolve([]),
    approver
      ? db.select({ id: q.protectionCompanyId, n: count() }).from(q).where(and(inArray(q.status, OPEN_STATUSES), upcoming, sql`${q.protectionCompanyId} is not null`)).groupBy(q.protectionCompanyId)
      : Promise.resolve([]),
  ]);
  const companyName = new Map(companies.map((c) => [c.id, c.name]));
  const loads = new Map(companyLoad.map((row) => [row.id, row.n]));
  const byKey = new Map(stock.map((row) => [row.key, row]));
  const rows: StockRow[] = STOCKED_EXTRA_KEYS.map((key) => {
    const row = byKey.get(key);
    return { key, label: addonLabel(key), onHand: row?.onHand ?? 0, supplierId: row?.supplierId ?? null };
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
      <BookingsCard
        title="Close protection bookings"
        description="Upcoming bookings that asked for close protection, soonest first."
        empty="No upcoming bookings with close protection."
        rows={cpBookings.map((b) => ({
          ...b,
          detail: approver ? (b.companyId ? (companyName.get(b.companyId) ?? "—") : "No company yet") : null,
          missing: approver && !b.companyId,
        }))}
      />
      <BookingsCard
        title="Bookings with add-ons"
        description="Upcoming bookings with in-car add-ons or the trailer, soonest first."
        empty="No upcoming bookings with add-ons."
        rows={addonBookings.map((b) => ({ ...b, detail: addonsLine(b.extras), missing: false }))}
      />
      {approver ? (
        <ProtectionCompaniesCard
          companies={companies.map((c) => ({ id: c.id, name: c.name, contactName: c.contactName, email: c.email, phone: c.phone, notes: c.notes, bookings: loads.get(c.id) ?? 0 }))}
        />
      ) : null}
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

type BookingRow = { id: string; reference: string; name: string; entity: string | null; pickupAt: string | null; status: RequestStatus; detail: string | null; missing: boolean };

function BookingsCard({ title, description, empty, rows }: { title: string; description: string; empty: string; rows: BookingRow[] }) {
  return (
    <Card className="mt-6 overflow-hidden">
      <header className="flex items-start justify-between gap-4 border-b border-zinc-100 px-5 py-4">
        <div>
          <h2 className="text-sm font-semibold text-zinc-950">{title}</h2>
          <p className="mt-0.5 text-xs text-zinc-500">{description}</p>
        </div>
        <span className="rounded-full bg-zinc-100 px-2 py-0.5 text-xs font-medium tabular-nums text-zinc-700">{rows.length === 50 ? "50+" : rows.length}</span>
      </header>
      {rows.length === 0 ? (
        <p className="m-0 px-5 py-6 text-sm text-zinc-500">{empty}</p>
      ) : (
        <ul className="m-0 list-none divide-y divide-zinc-100 p-0">
          {rows.map((b) => {
            const pickup = b.pickupAt ? pickupParts(b.pickupAt) : null;
            return (
              <li key={b.id}>
                <Link href={`/admin/requests/${b.id}`} className="flex flex-wrap items-center gap-x-4 gap-y-1 px-5 py-3 text-sm hover:bg-zinc-50">
                  <span className="w-48 shrink-0 whitespace-nowrap tabular-nums text-zinc-900">{pickup ? `${pickup.date} · ${pickup.time}` : "No date"}</span>
                  <span className="min-w-0 flex-1 truncate">
                    <span className="font-medium text-zinc-950">{b.entity || b.name}</span>
                    <span className="ml-2 font-mono text-[11px] text-zinc-400">{b.reference}</span>
                  </span>
                  {b.detail !== null ? <span className={`text-[13px] ${b.missing ? "font-medium text-red-700" : "text-zinc-600"}`}>{b.detail}</span> : null}
                  <StatusBadge status={b.status} />
                </Link>
              </li>
            );
          })}
        </ul>
      )}
    </Card>
  );
}
