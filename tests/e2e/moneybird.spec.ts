import { expect, test, type Browser, type Page } from "@playwright/test";
import en from "../../lib/i18n/dictionaries/en.json";
import { guestKey } from "../../lib/quotes/guest-link";
import { newEmail, seedContact, sql } from "./corporate-helpers";
import { E2E_ADMIN, fillAdminLogin } from "./helpers";
import { calls, contacts, invoices, startFakeMoneybird, WORKFLOWS } from "./fake-moneybird";

/**
 * Approved bookings become Moneybird invoices (lib/moneybird), checked against a stand-in for Moneybird's API that this
 * file starts. The server under test must be pointed at it, so these only run when asked to:
 *
 *   MONEYBIRD_TOKEN=test MONEYBIRD_ADMINISTRATION_ID=123 MONEYBIRD_LEDGER_RIDES=L-RIDES MONEYBIRD_LEDGER_EXTRAS=L-EXTRAS \
 *   MONEYBIRD_API_URL=http://127.0.0.1:4597 CRON_SECRET=e2e-cron-secret-0123456789 E2E_FAKE_MONEYBIRD=4597 \
 *   npx playwright test moneybird
 *
 * Run it on its own: with Moneybird switched on, other specs' confirmed bookings would be invoiced too.
 */
try {
  process.loadEnvFile?.(".env.local");
} catch {
  // No .env.local (CI sets the variables directly)
}
const PORT = Number(process.env.E2E_FAKE_MONEYBIRD ?? 0);
test.skip(!PORT, "Set E2E_FAKE_MONEYBIRD (and the Moneybird variables, see the top of this file) to run the Moneybird tests");
test.describe.configure({ mode: "serial" });
// How long a step that goes through the server and Moneybird may take. Over a remote database (an SSH tunnel) a server
// action with its page drawn again takes far longer than 20 seconds: set E2E_WAIT (ms) for such a run.
const WAIT = Math.max(20_000, Number(process.env.E2E_WAIT ?? 0) || 0);
// Several pages, the admin's sign-in and Moneybird's round trips per test, over the e2e database's tunnel
test.slow();
const t = en.admin.moneybird;
const CRON = process.env.CRON_SECRET ?? "";

// ---------------------------------------------------------------------------------------------------------------------
// The stand-in for Moneybird (tests/e2e/fake-moneybird.ts)
let stopFake: (() => Promise<void>) | undefined;
test.beforeAll(async () => {
  stopFake = await startFakeMoneybird(PORT);
});

// ---------------------------------------------------------------------------------------------------------------------
// The bookings: the client's example (a 2-hour Audi with all four add-ons, €457.52).
const PRICE = {
  version: "2027-01",
  segment: "public",
  exact: true,
  legs: [{ leg: "outward", at: "2031-03-14T08:30", day: "weekday", hours: 2, lines: [{ key: "audi", count: 1, rate: 9500, amount: 19000 }] }],
  rides: 19000,
  vat: 1710,
  fee: 1250,
  feeVat: 263,
  extras: [
    { key: "champagne", count: 1, unit: 7800, amount: 7800, vatRate: 0.21, vat: 1638 },
    { key: "chocolates", option: "classic", count: 1, unit: 4200, amount: 4200, vatRate: 0.21, vat: 882 },
    { key: "flowers", count: 1, unit: 6600, amount: 6600, vatRate: 0.09, vat: 594 },
    { key: "newspapers", count: 1, unit: 1500, amount: 1500, vatRate: 0.21, vat: 315 },
  ],
  extrasVat: 3429,
  total: 45752,
};
const REF_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
const makeRef = () => `EE-${Array.from({ length: 6 }, () => REF_ALPHABET[Math.floor(Math.random() * REF_ALPHABET.length)]).join("")}`;

let seeded = 0;
const ymd = (date: Date) => date.toISOString().slice(0, 10);
const inDays = (days: number, from = new Date()) => ymd(new Date(Date.UTC(from.getUTCFullYear(), from.getUTCMonth(), from.getUTCDate() + days, 12)));
async function seed(opts: { contactId?: string | null; email?: string; terms?: 3 | 7; pickup?: string } = {}) {
  const db = sql();
  try {
    const reference = makeRef();
    // Each on its own day: the same car at the same time would be refused on approval (the fleet clash check)
    const pickup = opts.pickup ?? `2031-03-${String(1 + (seeded++ % 28)).padStart(2, "0")}T08:30`;
    const email = opts.email ?? newEmail("mb");
    const [row] = await db`
      insert into quote_requests (reference, status, service, collection, destination, duration_hours, pickup_at, name, email, phone, quoted_amount, price_estimate, vehicle, vehicles, corporate_contact_id, source, locale, invoice_terms_days)
      values (${reference}, 'new', 'hourly', 'Schiphol Airport', null, 2, ${pickup}::text::timestamp, 'Anouk Jansen', ${email}, '+31 6 1234 5678',
              '457.52', ${db.json(PRICE)}, 'audi', ${db.json([{ key: "audi", count: 1 }])}, ${opts.contactId ?? null}, ${opts.contactId ? "portal" : "website"}, 'en', ${opts.terms ?? null})
      returning id`;
    await db`insert into request_events (request_id, event) values (${row.id}, 'received')`;
    return { id: row.id as string, reference, email };
  } finally {
    await db.end();
  }
}

type Row = { id: string; kind: string; part: string; reference: string; term_days: number | null; due_on: string | null; number: string | null; state: string; last_error: string | null; total_cents: number | null; unpaid_cents: number | null; fee_cents: number | null; delivery: string | null; moneybird_id: string | null };
async function rows(requestId: string): Promise<Row[]> {
  const db = sql();
  try {
    return (await db`select id, kind, part, reference, term_days, due_on::text as due_on, number, state, last_error, total_cents, unpaid_cents, fee_cents, delivery, moneybird_id from moneybird_invoices where request_id = ${requestId} order by created_at`) as unknown as Row[];
  } finally {
    await db.end();
  }
}
// The booking's main invoice; a company on a payment window also has one for the booking fee alone
const invoiceRow = async (id: string) => (await rows(id)).find((r) => r.kind === "invoice" && r.part !== "booking_fee");
const feeRow = async (id: string) => (await rows(id)).find((r) => r.kind === "invoice" && r.part === "booking_fee");
/** A company with its billing address and a payment window of so many days. */
async function seedCompany(days: 3 | 7) {
  const email = `mb-partner-${Date.now()}-${days}@e2e.ecramexecs.test`;
  const contactId = await seedContact(email, undefined, "Anouk Jansen", "Orion Holdings B.V.");
  const db = sql();
  try {
    await db`update corporate_contacts set billing_street = 'Herengracht 1', billing_postcode = '1015 BA', billing_city = 'Amsterdam', payment_terms_days = ${days} where id = ${contactId}`;
  } finally {
    await db.end();
  }
  return { contactId, email: email.replace("mb-partner-", "mb-") };
}

async function asOwner() {
  const db = sql();
  try {
    await db`update admin_users set role = 'owner' where email = ${E2E_ADMIN.email}`;
  } finally {
    await db.end();
  }
}

async function clean() {
  const db = sql();
  try {
    await db`delete from moneybird_invoices where request_id in (select id from quote_requests where email like 'mb-%@e2e.ecramexecs.test') or request_id is null`;
    await db`delete from quote_requests where email like 'mb-%@e2e.ecramexecs.test'`;
    await db`delete from corporate_contacts where email like 'mb-partner-%@e2e.ecramexecs.test'`;
    await db`delete from app_settings where key = 'moneybird_since'`;
  } finally {
    await db.end();
  }
}
test.beforeAll(clean);
// A new admin is "staff" (25 Nov 2026: roles); the partner's billing page and the financials need more
test.beforeAll(asOwner);
test.afterAll(async () => {
  await clean();
  await stopFake?.();
});

let adminPage: Page;
async function signIn(browser: Browser) {
  if (adminPage) return adminPage;
  const context = await browser.newContext();
  adminPage = await context.newPage();
  await adminPage.goto("/admin/login");
  await fillAdminLogin(adminPage);
  await expect(adminPage).toHaveURL(/\/admin(?!\/login)/);
  return adminPage;
}
const setStatus = (page: Page, id: string, status: string, sendMail = true) =>
  page.request.post(`/api/admin/requests/${id}/authorise`, { data: { status, sendMail } });

// ---------------------------------------------------------------------------------------------------------------------
test("approving a website booking makes, checks and emails its Moneybird invoice", async ({ browser, page }) => {
  const admin = await signIn(browser);
  const booking = await seed();
  expect((await setStatus(admin, booking.id, "confirmed")).ok()).toBe(true);

  await expect.poll(async () => (await invoiceRow(booking.id))?.number ?? null, { timeout: WAIT }).toMatch(/^2026-\d{4}$/);
  const row = (await invoiceRow(booking.id))!;
  expect(row).toMatchObject({ state: "open", total_cents: 45752, unpaid_cents: 45752, delivery: "Email", last_error: null });

  const inv = invoices.get(row.moneybird_id!)!;
  expect(inv.reference).toBe(booking.reference);
  expect(inv.prices_are_incl_tax).toBe(false);
  expect(inv.delivery).toBe("Email");
  expect(inv.email_address).toBe(booking.email);
  // Each line is its excl-VAT amount. Moneybird adds 9% on the ride and flowers, and 21% on the other lines.
  expect(inv.details.map((d) => [d.price, d.tax_rate_id, d.ledger_account_id])).toEqual([
    ["190.00", "900000000000000009", "L-RIDES"],
    ["78.00", "900000000000000021", "L-EXTRAS"],
    ["42.00", "900000000000000021", "L-EXTRAS"],
    ["66.00", "900000000000000009", "L-EXTRAS"],
    ["15.00", "900000000000000021", "L-EXTRAS"],
    ["12.50", "900000000000000021", "L-EXTRAS"],
  ]);
  expect(inv.details[0].description).toContain(booking.reference);
  expect(inv.details[0].description).toContain("Audi A6 Sportback e-tron S edition");
  // The guest is a Moneybird contact with their own email
  const contact = contacts.get(inv.contact_id)!;
  expect(contact).toMatchObject({ lastname: "Jansen", firstname: "Anouk", send_invoices_to_email: booking.email });
  expect(String(contact.customer_id)).toMatch(/^G-[0-9a-f]{10}$/);

  // The admin sees it; the booking can no longer be deleted, nor go back to being an open request
  await admin.goto(`/admin/requests/${booking.id}`);
  await expect(admin.getByText(`Invoice ${row.number}`, { exact: true })).toBeVisible();
  await expect(admin.getByText(t.deleteBlocked)).toBeVisible();
  const back = await setStatus(admin, booking.id, "new");
  expect(back.status()).toBe(409);

  // The guest's own page offers it, to view and pay
  await page.goto(`/en/booking?ref=${booking.reference}&k=${guestKey(booking.id)}`);
  await expect(page.getByText(`Invoice ${row.number} has been emailed to you.`)).toBeVisible();
  await expect(page.getByRole("link", { name: en.guestBooking.invoicePay })).toHaveAttribute("href", inv.payment_url!);

  // A second approval (a resent email) does not make a second invoice
  expect((await setStatus(admin, booking.id, "confirmed")).ok()).toBe(true);
  await admin.waitForTimeout(1500);
  expect((await rows(booking.id)).length).toBe(1);
});

test("approving without telling the customer numbers the invoice without emailing it", async ({ browser }) => {
  const admin = await signIn(browser);
  const booking = await seed();
  expect((await setStatus(admin, booking.id, "confirmed", false)).ok()).toBe(true);
  await expect.poll(async () => (await invoiceRow(booking.id))?.number ?? null, { timeout: WAIT }).not.toBeNull();
  const row = (await invoiceRow(booking.id))!;
  expect(row.delivery).toBe("Manual");
  expect(invoices.get(row.moneybird_id!)!.delivery).toBe("Manual");
});

test("a partner booking waits for the billing address, then is invoiced to the company", async ({ browser }) => {
  const admin = await signIn(browser);
  const partnerEmail = `mb-partner-${Date.now()}@e2e.ecramexecs.test`;
  // A finished account (verified, with a password): the admin's partner pages do not exist for an unfinished one
  const contactId = await seedContact(partnerEmail, "e2e-partner-password-1", "Anouk Jansen", "Orion Holdings B.V.");
  const booking = await seed({ contactId, email: partnerEmail.replace("mb-partner-", "mb-") });
  expect((await setStatus(admin, booking.id, "confirmed")).ok()).toBe(true);
  await expect.poll(async () => (await invoiceRow(booking.id))?.last_error ?? null, { timeout: WAIT }).toBe("billing_missing");

  await admin.goto(`/admin/requests/${booking.id}`);
  await expect(admin.getByText(t.billingMissing)).toBeVisible();
  await admin.getByRole("link", { name: t.billingLink }).click();
  await admin.getByLabel(t.billingStreet).fill("Herengracht 1");
  await admin.getByLabel(t.billingPostcode).fill("1015 ba");
  await admin.getByLabel(t.billingCity).fill("Amsterdam");
  await admin.getByLabel(t.billingVat).fill("NL 0012.34567.B01");
  await admin.getByRole("button", { name: t.billingSave }).click();
  await expect(admin.getByText(t.billingSaved, { exact: true })).toBeVisible();

  await expect.poll(async () => (await invoiceRow(booking.id))?.number ?? null, { timeout: WAIT }).not.toBeNull();
  const inv = invoices.get((await invoiceRow(booking.id))!.moneybird_id!)!;
  const company = contacts.get(inv.contact_id)!;
  expect(company).toMatchObject({ company_name: "Orion Holdings B.V.", address1: "Herengracht 1", zipcode: "1015 BA", city: "Amsterdam", tax_number: "NL001234567B01", send_invoices_to_email: partnerEmail });
  expect(String(company.customer_id)).toMatch(/^P-/);
  // This company has no payment window, and the booking no plan to pay online: one invoice, by bank transfer by the ride
  expect(inv.first_due_interval).toBeGreaterThan(365);
  expect(await feeRow(booking.id)).toBeUndefined();
});

// The client, 30 Dec 2026: a company on 3 or 7 days gets the €12.50 booking fee and the rest of the fare on two invoices.
test("a company on 7 days gets a booking fee invoice due in 7 days and the rest due 7 days after the trip", async ({ browser }) => {
  const admin = await signIn(browser);
  const company = await seedCompany(7);
  const pickupDay = inDays(60);
  const booking = await seed({ ...company, terms: 7, pickup: `${pickupDay}T08:30` });
  expect((await setStatus(admin, booking.id, "confirmed")).ok()).toBe(true);

  await expect.poll(async () => (await feeRow(booking.id))?.number ?? null, { timeout: WAIT }).not.toBeNull();
  await expect.poll(async () => (await invoiceRow(booking.id))?.number ?? null, { timeout: WAIT }).not.toBeNull();
  const fee = (await feeRow(booking.id))!;
  const rest = (await invoiceRow(booking.id))!;
  expect(fee).toMatchObject({ reference: `${booking.reference}-BF`, total_cents: 1513, term_days: 7, state: "open" });
  expect(rest).toMatchObject({ part: "rest", reference: booking.reference, total_cents: 45752 - 1513, term_days: 7, state: "open" });

  const feeInv = invoices.get(fee.moneybird_id!)!;
  const restInv = invoices.get(rest.moneybird_id!)!;
  // The fee: one line of €12.50 excl. VAT at 21%, on the 7-day workflow, due 7 days after the invoice date
  expect(feeInv.prices_are_incl_tax).toBe(false);
  expect(feeInv.details.map((d) => [d.price, d.tax_rate_id])).toEqual([["12.50", "900000000000000021"]]);
  expect(feeInv.workflow_id).toBe(WORKFLOWS[1].id);
  expect(feeInv.first_due_interval).toBe(7);
  expect(fee.due_on).toBe(feeInv.due_date);
  // The rest: every line but the fee, due 7 days after the trip
  expect(restInv.details.some((d) => d.price === "12.50" && /fee/i.test(d.description))).toBe(false);
  expect(restInv.workflow_id).toBe(WORKFLOWS[1].id);
  expect(rest.due_on).toBe(inDays(7, new Date(`${pickupDay}T12:00:00Z`)));
  // A company's invoice carries the workflow's own payment conditions, not ours
  expect(restInv.payment_conditions ?? null).toBeNull();

  // The card shows both, each with its due date
  await admin.goto(`/admin/requests/${booking.id}`);
  await expect(admin.getByText(t.bookingFeeInvoice, { exact: true })).toBeVisible();
  await expect(admin.getByText(t.restInvoice, { exact: true })).toBeVisible();
});

test("more than six months ahead only the booking fee is invoiced; the sweep sends the rest once the trip is six months away", async ({ browser }) => {
  const admin = await signIn(browser);
  const company = await seedCompany(3);
  const booking = await seed({ ...company, terms: 3, pickup: `${inDays(250)}T08:30` });
  expect((await setStatus(admin, booking.id, "confirmed")).ok()).toBe(true);
  await expect.poll(async () => (await feeRow(booking.id))?.number ?? null, { timeout: WAIT }).not.toBeNull();
  const fee = (await feeRow(booking.id))!;
  expect(fee).toMatchObject({ total_cents: 1513, term_days: 3 });
  expect(invoices.get(fee.moneybird_id!)!.first_due_interval).toBe(3);
  expect(invoices.get(fee.moneybird_id!)!.workflow_id).toBe(WORKFLOWS[0].id);

  // The sweep leaves the rest alone while the trip is more than six months away
  await admin.request.post("/api/cron/moneybird", { headers: { Authorization: `Bearer ${CRON}` } });
  await admin.waitForTimeout(1500);
  expect(await invoiceRow(booking.id)).toBeUndefined();
  await admin.goto(`/admin/requests/${booking.id}`);
  await expect(admin.getByText(t.restLater)).toBeVisible();

  // The trip comes within six months: the next sweep invoices the rest
  const db = sql();
  try {
    await db`update quote_requests set pickup_at = ${`${inDays(150)}T08:30`}::text::timestamp where id = ${booking.id}`;
  } finally {
    await db.end();
  }
  await admin.request.post("/api/cron/moneybird", { headers: { Authorization: `Bearer ${CRON}` } });
  await expect.poll(async () => (await invoiceRow(booking.id))?.number ?? null, { timeout: WAIT }).not.toBeNull();
  expect(await invoiceRow(booking.id)).toMatchObject({ part: "rest", total_cents: 45752 - 1513, term_days: 3 });
});

test("the rest invoice's due date follows a changed ride date, unless the team set it", async ({ browser }) => {
  const admin = await signIn(browser);
  const company = await seedCompany(7);
  const booking = await seed({ ...company, terms: 7, pickup: `${inDays(60)}T08:30` });
  expect((await setStatus(admin, booking.id, "confirmed")).ok()).toBe(true);
  await expect.poll(async () => (await invoiceRow(booking.id))?.number ?? null, { timeout: WAIT }).not.toBeNull();
  const rest = (await invoiceRow(booking.id))!;
  const fee = (await feeRow(booking.id))!;
  const feeDue = invoices.get(fee.moneybird_id!)!.due_date;

  const moved = inDays(90);
  const db = sql();
  try {
    await db`update quote_requests set pickup_at = ${`${moved}T08:30`}::text::timestamp where id = ${booking.id}`;
  } finally {
    await db.end();
  }
  await admin.request.post("/api/cron/moneybird", { headers: { Authorization: `Bearer ${CRON}` } });
  const want = inDays(7, new Date(`${moved}T12:00:00Z`));
  await expect.poll(() => invoices.get(rest.moneybird_id!)!.due_date, { timeout: WAIT }).toBe(want);
  await expect.poll(async () => (await invoiceRow(booking.id))?.due_on, { timeout: WAIT }).toBe(want);
  // The booking fee's invoice is due the window after its own date: it stays
  expect(invoices.get(fee.moneybird_id!)!.due_date).toBe(feeDue);
});

test("the team changes one invoice's due date; the account's window stays", async ({ browser }) => {
  const admin = await signIn(browser);
  const company = await seedCompany(3);
  const booking = await seed({ ...company, terms: 3, pickup: `${inDays(250)}T08:30` });
  expect((await setStatus(admin, booking.id, "confirmed")).ok()).toBe(true);
  await expect.poll(async () => (await feeRow(booking.id))?.number ?? null, { timeout: WAIT }).not.toBeNull();
  const fee = (await feeRow(booking.id))!;

  await admin.goto(`/admin/requests/${booking.id}`);
  const due = inDays(10);
  await admin.getByLabel(t.dueLabel).fill(due);
  await admin.getByRole("button", { name: t.dueSave }).click();
  // Checked where it lands first (Moneybird), then on the page, which is drawn again after the change
  await expect.poll(() => invoices.get(fee.moneybird_id!)!.due_date, { timeout: WAIT }).toBe(due);
  await expect(admin.getByText(t.dueSaved)).toBeVisible({ timeout: WAIT });
  expect((await feeRow(booking.id))!).toMatchObject({ due_on: due, term_days: 3 });
  // More than a year after the invoice date is refused, and nothing changes
  await admin.getByLabel(t.dueLabel).fill(inDays(500));
  await admin.getByRole("button", { name: t.dueSave }).click();
  await expect(admin.getByText(t.dueTooLate)).toBeVisible({ timeout: WAIT });
  expect(invoices.get(fee.moneybird_id!)!.due_date).toBe(due);
  const db = sql();
  try {
    const [contact] = await db`select payment_terms_days from corporate_contacts where id = ${company.contactId}`;
    expect(contact.payment_terms_days).toBe(3);
  } finally {
    await db.end();
  }
});

// These bookings have no payment plan (and this spec runs without Mollie), so they are not paid online: the invoice keeps
// the bank-transfer conditions and is due by the ride. Paid online, it is due on its own date (pay-at-booking.spec.ts).
test("a website booking gets one invoice on the receipt workflow, due by the ride when it is not paid online", async ({ browser }) => {
  const admin = await signIn(browser);
  const booking = await seed();
  expect((await setStatus(admin, booking.id, "confirmed")).ok()).toBe(true);
  await expect.poll(async () => (await invoiceRow(booking.id))?.number ?? null, { timeout: WAIT }).not.toBeNull();
  const row = (await invoiceRow(booking.id))!;
  const inv = invoices.get(row.moneybird_id!)!;
  expect(row).toMatchObject({ part: "full", term_days: null, total_cents: 45752 });
  expect(inv.first_due_interval).toBeGreaterThan(365);
  expect(inv.payment_conditions ?? "").not.toMatch(/online/i);
  expect(inv.payment_conditions ?? "").not.toBe("");
  expect(inv.workflow_id).toBe(WORKFLOWS[2].id);
  expect(await feeRow(booking.id)).toBeUndefined();
});

test("cancelling waits for the team's choice, then credits all but the cancellation fee", async ({ browser }) => {
  const admin = await signIn(browser);
  const booking = await seed();
  await setStatus(admin, booking.id, "confirmed");
  await expect.poll(async () => (await invoiceRow(booking.id))?.number ?? null, { timeout: WAIT }).not.toBeNull();

  expect((await setStatus(admin, booking.id, "cancelled", false)).ok()).toBe(true);
  await admin.waitForTimeout(1500);
  // Nothing is credited until the team chooses
  expect((await rows(booking.id)).filter((r) => r.kind === "credit")).toHaveLength(0);

  await admin.goto(`/admin/requests/${booking.id}`);
  await admin.getByLabel(t.creditFee).check();
  await admin.getByLabel(t.feeLabel).fill("50,00");
  await admin.getByRole("button", { name: t.creditButton }).click();

  await expect.poll(async () => (await rows(booking.id)).find((r) => r.kind === "credit")?.number ?? null, { timeout: WAIT }).not.toBeNull();
  const all = await rows(booking.id);
  const credit = all.find((r) => r.kind === "credit")!;
  const original = all.find((r) => r.kind === "invoice")!;
  expect(credit).toMatchObject({ total_cents: -40752, fee_cents: 5000, last_error: null });
  // Settled against the invoice: what is left open is the fee
  expect(original.unpaid_cents).toBe(5000);
  expect(calls.some((c) => c.path === `sales_invoices/${credit.moneybird_id}/register_payment_creditinvoice.json`)).toBe(true);
  // The credit's VAT follows what is given back: each rate's share less its part of the fee
  const cr = invoices.get(credit.moneybird_id!)!;
  expect(Math.round(Number(cr.total_price_incl_tax) * 100)).toBe(-40752);
  expect(new Set(cr.details.map((d) => d.tax_rate_id))).toEqual(new Set(["900000000000000009", "900000000000000021"]));
  await admin.reload();
  await expect(admin.getByText(`Credit invoice ${credit.number}`, { exact: true })).toBeVisible();
});

test("a Moneybird outage is kept on the booking and the team can try again", async ({ browser }) => {
  const admin = await signIn(browser);
  const booking = await seed();
  await fetch(`http://127.0.0.1:${PORT}/__fail?n=6`, { method: "POST" });
  await setStatus(admin, booking.id, "confirmed");
  await expect.poll(async () => (await invoiceRow(booking.id))?.last_error ?? null, { timeout: WAIT }).toContain("Moneybird 503");
  await admin.goto(`/admin/requests/${booking.id}`);
  await expect(admin.getByText(/Moneybird: Moneybird 503/)).toBeVisible();
  await fetch(`http://127.0.0.1:${PORT}/__fail?n=0`, { method: "POST" });
  await admin.getByRole("button", { name: t.retry }).click();
  await expect.poll(async () => (await invoiceRow(booking.id))?.number ?? null, { timeout: WAIT }).not.toBeNull();
  // Only one invoice was made in Moneybird for it
  expect([...invoices.values()].filter((inv) => inv.reference === booking.reference)).toHaveLength(1);
});

test("the cron sweep reads a payment back, and refuses a call without the secret", async ({ browser, request }) => {
  const admin = await signIn(browser);
  const booking = await seed();
  await setStatus(admin, booking.id, "confirmed");
  await expect.poll(async () => (await invoiceRow(booking.id))?.number ?? null, { timeout: WAIT }).not.toBeNull();
  const row = (await invoiceRow(booking.id))!;
  await fetch(`http://127.0.0.1:${PORT}/__pay/${row.moneybird_id}`, { method: "POST" });

  expect((await request.post("/api/cron/moneybird")).status()).toBe(401);
  const swept = await request.post("/api/cron/moneybird", { headers: { Authorization: `Bearer ${CRON}` } });
  expect(swept.ok()).toBe(true);
  await expect.poll(async () => (await invoiceRow(booking.id))?.state, { timeout: WAIT }).toBe("paid");
  // A paid invoice no longer stops the booking being deleted
  await admin.goto(`/admin/requests/${booking.id}`);
  await expect(admin.getByText(t.deleteBlocked)).toHaveCount(0);
});

test("a booking approved before Moneybird went live is only invoiced when the team asks", async ({ browser }) => {
  const admin = await signIn(browser);
  const booking = await seed();
  const db = sql();
  try {
    // Made and confirmed two days ago, long before this file's first Moneybird call
    await db`update quote_requests set status = 'confirmed', created_at = now() - interval '2 days' where id = ${booking.id}`;
    await db`update request_events set created_at = now() - interval '2 days' where request_id = ${booking.id}`;
  } finally {
    await db.end();
  }
  // Saving it again (a resent email) does not invoice it
  expect((await setStatus(admin, booking.id, "confirmed")).ok()).toBe(true);
  await admin.waitForTimeout(1500);
  expect(await rows(booking.id)).toHaveLength(0);

  await admin.goto(`/admin/requests/${booking.id}`);
  await expect(admin.getByText(t.notAutomatic)).toBeVisible();
  await admin.getByRole("button", { name: t.makeInvoice }).click();
  await expect.poll(async () => (await invoiceRow(booking.id))?.number ?? null, { timeout: WAIT }).not.toBeNull();
});

test("a paid invoice credited in full says a refund is owed, and a new approval invoices again", async ({ browser }) => {
  const admin = await signIn(browser);
  const booking = await seed();
  await setStatus(admin, booking.id, "confirmed");
  await expect.poll(async () => (await invoiceRow(booking.id))?.number ?? null, { timeout: WAIT }).not.toBeNull();
  const first = (await invoiceRow(booking.id))!;
  await fetch(`http://127.0.0.1:${PORT}/__pay/${first.moneybird_id}`, { method: "POST" });
  await admin.request.post("/api/cron/moneybird", { headers: { Authorization: `Bearer ${CRON}` } });
  await expect.poll(async () => (await invoiceRow(booking.id))?.state, { timeout: WAIT }).toBe("paid");

  await setStatus(admin, booking.id, "cancelled", false);
  await admin.goto(`/admin/requests/${booking.id}`);
  await admin.getByRole("button", { name: t.creditButton }).click();
  await expect.poll(async () => (await rows(booking.id)).find((r) => r.kind === "credit")?.number ?? null, { timeout: WAIT }).not.toBeNull();
  const credit = (await rows(booking.id)).find((r) => r.kind === "credit")!;
  expect(credit.total_cents).toBe(-45752);
  // Paid: nothing to settle against, the money goes back by hand
  expect(calls.some((c) => c.path === `sales_invoices/${credit.moneybird_id}/register_payment_creditinvoice.json`)).toBe(false);
  await admin.reload();
  await expect(admin.getByText(/Refund €\s?457[.,]52 to the customer by hand/)).toBeVisible();

  // Approved again: a new invoice, with its own reference
  expect((await setStatus(admin, booking.id, "confirmed")).ok()).toBe(true);
  await expect.poll(async () => (await rows(booking.id)).filter((r) => r.kind === "invoice" && r.number).length, { timeout: WAIT }).toBe(2);
  const second = (await rows(booking.id)).filter((r) => r.kind === "invoice").at(-1)!;
  expect(invoices.get(second.moneybird_id!)!.reference).toBe(`${booking.reference}-R2`);
});
