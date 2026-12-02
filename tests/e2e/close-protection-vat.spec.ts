import { createServer, type IncomingMessage, type Server } from "node:http";
import { expect, test } from "@playwright/test";
import postgres from "postgres";
import { guestKey } from "../../lib/quotes/guest-link";
import { seedBooking } from "./corporate-helpers";
import { E2E_ADMIN, fillAdminLogin } from "./helpers";

/**
 * The client, 29 Nov 2026: close protection is typed excl. VAT; the platform adds the 21% and shows the customer the
 * amount excl. VAT with the VAT under it. The email check needs the Resend stand-in (E2E_FAKE_RESEND, as emails.spec.ts).
 */
const PORT = Number(process.env.E2E_FAKE_RESEND ?? 0);
const received: { to: string[]; subject: string; html: string }[] = [];
let server: Server | undefined;

const bodyOf = (req: IncomingMessage) =>
  new Promise<string>((resolve) => {
    let data = "";
    req.on("data", (chunk) => (data += chunk));
    req.on("end", () => resolve(data));
  });

test.beforeAll(async () => {
  if (!PORT) return;
  server = createServer(async (req, res) => {
    const mail = JSON.parse(await bodyOf(req));
    received.push({ to: mail.to, subject: mail.subject, html: mail.html });
    res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ id: `fake-${received.length}` }));
  });
  await new Promise<void>((resolve) => server!.listen(PORT, "127.0.0.1", resolve));
});
test.afterAll(() => new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve())));

const sql = () => postgres(process.env.DATABASE_URL!, { prepare: false, max: 1 });

test("close protection typed excl. VAT gets 21% added, and the customer sees both", async ({ page }) => {
  test.slow();
  const email = `cp-vat-${Date.now()}@e2e.ecramexecs.test`;
  // Months away and nothing paid: the charge joins the booking's total
  const booking = await seedBooking({ contactId: null, email, status: "new", quotedAmount: "1000.00", pickupAt: "2031-05-14T08:30" });
  const db = sql();
  // Close protection is for staff who can approve bookings
  await db`update admin_users set role = 'owner' where email = ${E2E_ADMIN.email}`;

  await page.goto("/admin/login");
  await fillAdminLogin(page);
  await page.waitForURL((url) => !url.pathname.endsWith("/login"));
  await page.goto(`/admin/requests/${booking.id}`);

  await page.getByLabel("Amount (€, excl. VAT)").fill("500");
  // Before adding: what the customer will see (English euro formatting)
  await expect(page.getByText("+ 21% VAT €500.00 = €605.00 incl. VAT, as the customer sees it")).toBeVisible();
  if (!PORT) await page.getByLabel("Email the customer about it").uncheck();
  await page.getByRole("button", { name: "Add close protection" }).click();

  await expect
    .poll(async () => {
      const [charge] = await db`select amount_cents, vat_basis_points, billing from booking_charges where request_id = ${booking.id}`;
      const [row] = await db`select quoted_amount from quote_requests where id = ${booking.id}`;
      return { ...charge, total: row.quoted_amount };
    })
    .toEqual({ amount_cents: 60500, vat_basis_points: 2100, billing: "balance", total: "1605.00" });

  await expect(page.getByText("Close protection · €500.00 excl. VAT")).toBeVisible();
  await expect(page.getByText("+ 21% VAT €105.00 = €605.00 incl. VAT", { exact: true })).toBeVisible();

  // The customer's booking page: English excl. / VAT / total, then included-in-price
  await page.goto(`/en/booking?ref=${booking.reference}&k=${guestKey(booking.id)}`);
  const fact = page.locator("dd").filter({ hasText: "excl. VAT" });
  await expect(fact).toHaveText("€500.00 excl. VAT / 21% VAT: €105.00 / Total: €605.00\nIncluded in the price above", { useInnerText: true });

  if (PORT) {
    await expect.poll(() => received.filter((m) => m.to.includes(email)).length, { timeout: 20_000 }).toBe(1);
    const [mail] = received.filter((m) => m.to.includes(email));
    expect(mail.subject).toContain(booking.reference);
    const text = mail.html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
    expect(text).toContain("Close protection, excl. VAT €500.00");
    expect(text).toContain("VAT 21% €105.00");
    expect(text).toContain("Total incl. VAT €605.00");
  }
  await db.end();
});

test("an amount that is not a number is refused, nothing is added", async ({ page }) => {
  test.slow();
  const booking = await seedBooking({ contactId: null, email: `cp-vat-bad-${Date.now()}@e2e.ecramexecs.test`, status: "new", quotedAmount: "1000.00", pickupAt: "2031-05-15T08:30" });
  const owner = sql();
  await owner`update admin_users set role = 'owner' where email = ${E2E_ADMIN.email}`;
  await owner.end();
  await page.goto("/admin/login");
  await fillAdminLogin(page);
  await page.waitForURL((url) => !url.pathname.endsWith("/login"));
  await page.goto(`/admin/requests/${booking.id}`);
  await page.getByLabel("Amount (€, excl. VAT)").fill("five hundred");
  await expect(page.getByText(/as the customer sees it/)).toHaveCount(0);
  await page.getByLabel("Email the customer about it").uncheck();
  await page.getByRole("button", { name: "Add close protection" }).click();
  await expect(page.getByText("Enter the amount in euros, excluding VAT (for example 450 or 450.00).")).toBeVisible();
  const db = sql();
  const rows = await db`select 1 from booking_charges where request_id = ${booking.id}`;
  await db.end();
  expect(rows.length).toBe(0);
});
