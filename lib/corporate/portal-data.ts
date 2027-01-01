import "server-only";
import { and, asc, desc, eq, inArray, or, sql, type SQL } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { parseInstant } from "@/lib/drivers/time";
import { carKey } from "@/lib/fleet/held";
import { vehicleByKey } from "@/lib/fleet/vehicles";
import { bookingTotalEuros } from "@/lib/pricing/rates";
import { mollieConfig } from "@/lib/mollie/config";
import { getCorporateContact } from "./access";
import { partnerOwns } from "./bookings";
import { corporateMonthlyTerms, corporatePortalAccount, getCorporatePortalUser } from "./portal-session";

const q = schema.quoteRequests;
const pay = schema.payments;
const mb = schema.moneybirdInvoices;

export const PORTAL_TABS = ["new", "confirmed", "paid", "upcoming", "past"] as const;
export type CorporatePortalTab = (typeof PORTAL_TABS)[number];
export const isCorporatePortalTab = (value: unknown): value is CorporatePortalTab => PORTAL_TABS.includes(value as CorporatePortalTab);

const amsterdamNow = sql`(now() at time zone 'Europe/Amsterdam')`;

/** Booking total in cents: the team's quoted amount, otherwise the rate-card total (already cents). */
function bookingCentsSql() {
  return sql`case
    when ${q.quotedAmount} is not null then round(${q.quotedAmount} * 100)::bigint
    else round(coalesce(nullif(${q.priceEstimate}->>'total', '')::numeric, 0))::bigint
  end`;
}

/** Received cents: the larger of the live Moneybird settlement and Mollie/manual paid net. */
function receivedCentsSql() {
  const mode = mollieConfig()?.mode ?? "live";
  return sql`greatest(
    coalesce((
      select greatest(coalesce(${mb.totalCents}, 0) - coalesce(${mb.unpaidCents}, coalesce(${mb.totalCents}, 0)), 0)
      from ${mb}
      where ${mb.requestId} = ${q.id} and ${mb.kind} = 'invoice' and ${mb.creditedAt} is null
      order by ${mb.createdAt} desc
      limit 1
    ), 0),
    coalesce((
      select sum(${pay.amountCents} - ${pay.refundedCents} - ${pay.chargedBackCents})
      from ${pay}
      where ${pay.requestId} = ${q.id} and ${pay.status} = 'paid' and ${pay.mode} = ${mode}
    ), 0)
  )`;
}

/** Paid in full, excluding cancelled rides: status Paid, payment status PAID, or nothing left to pay on a confirmed or completed ride. */
const paidInFull = sql`(
  ${q.status} <> 'cancelled'
  and (
    ${q.status} = 'paid'
    or upper(coalesce(${q.paymentStatus}, '')) = 'PAID'
    or (
      ${q.status} in ('confirmed', 'completed')
      and ${bookingCentsSql()} > 0
      and ${receivedCentsSql()} >= ${bookingCentsSql()}
    )
  )
)`;

const tabFilter: Record<CorporatePortalTab, SQL> = {
  new: inArray(q.status, ["new", "contacted", "quoted"]),
  confirmed: and(eq(q.status, "confirmed"), sql`not (${paidInFull})`)!,
  paid: paidInFull,
  upcoming: and(inArray(q.status, ["confirmed", "paid"]), sql`${q.pickupAt} >= ${amsterdamNow}`)!,
  past: or(inArray(q.status, ["completed", "cancelled"]), and(inArray(q.status, ["confirmed", "paid"]), sql`${q.pickupAt} < ${amsterdamNow}`))!,
};

/** Columns a corporate user may see. Internal notes, dispatch detail, and admin fields stay out. */
const bookingColumns = {
  id: q.id,
  reference: q.reference,
  status: q.status,
  service: q.service,
  collection: q.collection,
  destination: q.destination,
  pickupAt: q.pickupAt,
  flightNumber: q.flightNumber,
  passengerName: q.passengerName,
  passengerPhone: q.passengerPhone,
  passengers: q.passengers,
  luggage: q.luggage,
  vehicle: q.vehicle,
  extras: q.extras,
  poReference: q.poReference,
  quotedAmount: q.quotedAmount,
  priceEstimate: q.priceEstimate,
  invoiceTermsDays: q.invoiceTermsDays,
  name: q.name,
  createdAt: q.createdAt,
  paidInFull: sql<boolean>`${paidInFull}`.mapWith((value) => value === true || value === "t"),
};

export type CorporatePortalBooking = {
  id: string;
  reference: string;
  status: string;
  service: string;
  collection: string | null;
  destination: string | null;
  pickupAt: string | null;
  flightNumber: string | null;
  passengerName: string | null;
  passengerPhone: string | null;
  passengers: number | null;
  luggage: number | null;
  vehicle: string | null;
  vehicleName: string | null;
  extras: { key: string; count: number; option?: string }[] | null;
  poReference: string | null;
  total: string | null;
  invoiceTermsDays: number | null;
  name: string;
  paidInFull: boolean;
  chauffeur: { name: string; phone: string | null; vehicle: string; plate: string | null } | null;
};

/** Account id from the corporate user session, or the account-holder session when that is the only sign-in. */
async function portalAccountId() {
  const account = await corporatePortalAccount();
  if (!account) throw new Error("Not signed in");
  return account.accountId;
}

function owns(accountId: string) {
  return partnerOwns(accountId);
}

async function chauffeursFor(rows: { vehicle: string | null; pickupAt: string | null; status: string }[]) {
  const ready = rows.filter((row) => row.status === "confirmed" || row.status === "paid" || row.status === "completed");
  const times = ready.map((row) => parseInstant(row.pickupAt)).filter((value): value is Date => value != null);
  if (times.length === 0) return [];
  const from = new Date(Math.min(...times.map((time) => time.getTime())));
  const to = new Date(Math.max(...times.map((time) => time.getTime())));
  return db
    .select({
      vehicleId: schema.driverAssignments.vehicleId,
      start: schema.driverAssignments.startTime,
      end: schema.driverAssignments.endTime,
      driverName: schema.drivers.name,
      driverPhone: schema.drivers.phone,
      vehicleName: schema.vehicles.name,
      plate: schema.vehicles.licensePlate,
    })
    .from(schema.driverAssignments)
    .innerJoin(schema.drivers, eq(schema.drivers.id, schema.driverAssignments.driverId))
    .innerJoin(schema.vehicles, eq(schema.vehicles.id, schema.driverAssignments.vehicleId))
    .where(and(sql`${schema.driverAssignments.startTime} <= ${to.toISOString()}`, sql`${schema.driverAssignments.endTime} >= ${from.toISOString()}`));
}

function chauffeurOf(
  row: { vehicle: string | null; pickupAt: string | null; status: string },
  links: Awaited<ReturnType<typeof chauffeursFor>>,
) {
  if (row.status !== "confirmed" && row.status !== "paid" && row.status !== "completed") return null;
  const at = parseInstant(row.pickupAt);
  const key = carKey(row.vehicle);
  if (!at || !key) return null;
  const hit = links.find((link) => link.start <= at && link.end >= at && (link.vehicleId === key || carKey(link.vehicleId) === key));
  if (!hit) return null;
  return { name: hit.driverName, phone: hit.driverPhone, vehicle: hit.vehicleName, plate: hit.plate };
}

function present(row: {
  id: string;
  reference: string;
  status: string;
  service: string;
  collection: string | null;
  destination: string | null;
  pickupAt: string | null;
  flightNumber: string | null;
  passengerName: string | null;
  passengerPhone: string | null;
  passengers: number | null;
  luggage: number | null;
  vehicle: string | null;
  extras: { key: string; count: number; option?: string }[] | null;
  poReference: string | null;
  quotedAmount: string | null;
  priceEstimate: { total?: unknown } | null;
  invoiceTermsDays: number | null;
  name: string;
  paidInFull: boolean;
}, links: Awaited<ReturnType<typeof chauffeursFor>>): CorporatePortalBooking {
  const paid = row.paidInFull && (row.status === "confirmed" || row.status === "paid");
  return {
    id: row.id,
    reference: row.reference,
    status: paid ? "paid" : row.status,
    service: row.service,
    collection: row.collection,
    destination: row.destination,
    pickupAt: row.pickupAt,
    flightNumber: row.flightNumber,
    passengerName: row.passengerName,
    passengerPhone: row.passengerPhone,
    passengers: row.passengers,
    luggage: row.luggage,
    vehicle: row.vehicle,
    vehicleName: row.vehicle ? (vehicleByKey(row.vehicle)?.name ?? row.vehicle) : null,
    extras: row.extras,
    poReference: row.poReference,
    total: bookingTotalEuros(row),
    invoiceTermsDays: row.invoiceTermsDays,
    name: row.name,
    paidInFull: row.paidInFull,
    chauffeur: chauffeurOf(row, links),
  };
}

export async function listCorporatePortalBookings(tab: CorporatePortalTab) {
  const accountId = await portalAccountId();
  const rows = await db
    .select(bookingColumns)
    .from(q)
    .where(and(owns(accountId), tabFilter[tab]))
    .orderBy(tab === "past" ? desc(q.createdAt) : asc(q.pickupAt))
    .limit(80);
  const links = await chauffeursFor(rows);
  return rows.map((row) => present(row, links));
}

export async function corporatePortalTabCounts() {
  const accountId = await portalAccountId();
  const [row] = await db
    .select({
      new: sql<number>`count(*) filter (where ${tabFilter.new})`.mapWith(Number),
      confirmed: sql<number>`count(*) filter (where ${tabFilter.confirmed})`.mapWith(Number),
      paid: sql<number>`count(*) filter (where ${tabFilter.paid})`.mapWith(Number),
      upcoming: sql<number>`count(*) filter (where ${tabFilter.upcoming})`.mapWith(Number),
      past: sql<number>`count(*) filter (where ${tabFilter.past})`.mapWith(Number),
    })
    .from(q)
    .where(owns(accountId));
  return row ?? { new: 0, confirmed: 0, paid: 0, upcoming: 0, past: 0 };
}

export async function getCorporatePortalBooking(reference: string) {
  const accountId = await portalAccountId();
  if (!/^EE-[A-Z0-9]{6}$/.test(reference)) return null;
  const [row] = await db
    .select(bookingColumns)
    .from(q)
    .where(and(eq(q.reference, reference), owns(accountId)))
    .limit(1);
  if (!row) return null;
  const links = await chauffeursFor([row]);
  return present(row, links);
}

/** Company details and active users for the billing tab. Never includes introducer or agreement fields. */
export async function companyBillingProfile() {
  const account = await corporatePortalAccount();
  if (!account || account.role !== "company_admin") return null;
  const user = await getCorporatePortalUser();
  const contact = user ? null : await getCorporateContact();
  const accountId = account.accountId;
  const users = await db
    .select({
      id: schema.corporateUsers.id,
      name: schema.corporateUsers.name,
      email: schema.corporateUsers.email,
      role: schema.corporateUsers.role,
      status: schema.corporateUsers.status,
      position: schema.corporateUsers.position,
    })
    .from(schema.corporateUsers)
    .where(and(eq(schema.corporateUsers.corporateAccountId, accountId), sql`${schema.corporateUsers.status} <> 'removed'`))
    .orderBy(asc(schema.corporateUsers.name));
  // Null: the company's terms were withdrawn, it pays at booking
  const terms = user ? user.paymentTermsDays : corporateMonthlyTerms(contact?.paymentTermsDays);
  return {
    companyName: user?.companyName ?? contact?.companyName ?? null,
    kvkNumber: user?.kvkNumber ?? contact?.kvkNumber ?? null,
    vatNumber: user?.vatNumber ?? contact?.vatNumber ?? null,
    billingEmail: user?.billingEmail ?? contact?.billingEmail ?? contact?.invoiceEmail ?? null,
    paymentTermsDays: terms,
    billingStreet: user?.billingStreet ?? contact?.billingStreet ?? null,
    billingPostcode: user?.billingPostcode ?? contact?.billingPostcode ?? null,
    billingCity: user?.billingCity ?? contact?.billingCity ?? null,
    billingCountry: user?.billingCountry ?? contact?.billingCountry ?? "NL",
    users,
  };
}
