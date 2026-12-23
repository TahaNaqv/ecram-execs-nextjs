import "server-only";
import { and, asc, desc, eq, inArray, or, sql, type SQL } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { parseInstant } from "@/lib/drivers/time";
import { carKey } from "@/lib/fleet/held";
import { vehicleByKey } from "@/lib/fleet/vehicles";
import { bookingTotalEuros } from "@/lib/pricing/rates";
import { getCorporateContact } from "./access";
import { partnerOwns } from "./bookings";
import { corporatePortalRole, getCorporatePortalUser } from "./portal-session";

const q = schema.quoteRequests;

export const PORTAL_TABS = ["new", "confirmed", "upcoming", "past"] as const;
export type CorporatePortalTab = (typeof PORTAL_TABS)[number];
export const isCorporatePortalTab = (value: unknown): value is CorporatePortalTab => PORTAL_TABS.includes(value as CorporatePortalTab);

const amsterdamNow = sql`(now() at time zone 'Europe/Amsterdam')`;

const tabFilter: Record<CorporatePortalTab, SQL> = {
  new: inArray(q.status, ["new", "contacted", "quoted"]),
  confirmed: inArray(q.status, ["confirmed", "paid"]),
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
  chauffeur: { name: string; phone: string | null; vehicle: string; plate: string | null } | null;
};

/** Account id from the corporate user session, or the account-holder session when that is the only sign-in. */
async function portalAccountId() {
  const user = await getCorporatePortalUser();
  if (user) return user.corporateAccountId;
  const contact = await getCorporateContact();
  if (!contact) throw new Error("Not signed in");
  return contact.id;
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
    .where(and(sql`${schema.driverAssignments.startTime} <= ${to}`, sql`${schema.driverAssignments.endTime} >= ${from}`));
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
}, links: Awaited<ReturnType<typeof chauffeursFor>>): CorporatePortalBooking {
  return {
    id: row.id,
    reference: row.reference,
    status: row.status,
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
      upcoming: sql<number>`count(*) filter (where ${tabFilter.upcoming})`.mapWith(Number),
      past: sql<number>`count(*) filter (where ${tabFilter.past})`.mapWith(Number),
    })
    .from(q)
    .where(owns(accountId));
  return row ?? { new: 0, confirmed: 0, upcoming: 0, past: 0 };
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
  if ((await corporatePortalRole()) !== "company_admin") return null;
  const user = await getCorporatePortalUser();
  const contact = user ? null : await getCorporateContact();
  const accountId = user?.corporateAccountId ?? contact?.id;
  if (!accountId) return null;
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
    .where(eq(schema.corporateUsers.corporateAccountId, accountId))
    .orderBy(asc(schema.corporateUsers.name));
  const terms = user?.paymentTermsDays ?? (contact?.paymentTermsDays === 3 || contact?.paymentTermsDays === 7 ? contact.paymentTermsDays : null);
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
