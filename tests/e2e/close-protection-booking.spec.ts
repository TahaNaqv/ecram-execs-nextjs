import { expect, test, type Page } from "@playwright/test";
import postgres from "postgres";
import { chooseCar, confirmedReference, fillJourney, forgetRecentRequests, nextYear } from "./booking-helpers";
import en from "../../lib/i18n/dictionaries/en.json";

const t = en.booking;

/** The details step, filled in; the tick boxes are left to each test. */
async function details(page: Page, email: string) {
  await expect(page.getByRole("heading", { name: t.detailsTitle })).toBeVisible();
  await page.getByLabel(t.yourName, { exact: true }).fill("Carla Protect");
  await page.getByLabel(t.email, { exact: true }).fill(email);
  await page.getByLabel(t.mobile, { exact: true }).fill("6 1234 5678");
  await page.getByRole("button", { name: t.purposePrivate }).click();
}

const closeProtection = (page: Page) => page.getByLabel(t.closeProtection);
const newsletter = (page: Page) => page.getByLabel(t.marketingConsent);

async function toReview(page: Page) {
  await forgetRecentRequests();
  await page.getByRole("button", { name: t.reviewButton }).click();
  await expect(page.getByRole("heading", { name: t.reviewTitle })).toBeVisible();
}

async function send(page: Page) {
  await page.getByLabel(new RegExp(`^${t.reviewAgree}`)).check();
  await page.getByRole("button", { name: t.submit }).click();
  return confirmedReference(page, "Thank you, Carla");
}

async function stored(reference: string) {
  const db = postgres(process.env.DATABASE_URL!, { prepare: false, max: 1 });
  const [row] = await db`select close_protection, marketing_consent from quote_requests where reference = ${reference}`;
  // The newsletter tick also puts the booker on the newsletter list (lib/marketing/contacts.ts recordOptIn)
  const [contact] = await db`select status from marketing_contacts where source_ref = ${reference}`;
  await db.end();
  return { ...row, newsletter: contact?.status ?? null };
}

async function heardAbout(reference: string) {
  const db = postgres(process.env.DATABASE_URL!, { prepare: false, max: 1 });
  const [row] = await db`select hear_about from quote_requests where reference = ${reference}`;
  await db.end();
  return row?.hear_about ?? null;
}

// The client, 29 Nov 2026: close protection ticked when booking never reached the admin (nor did the newsletter tick)
test("close protection and the newsletter tick reach the booking, and survive going back to the details", async ({ page }) => {
  test.slow();
  await page.goto("/en");
  await fillJourney(page, { from: "Schiphol Airport", to: "Hotel Des Indes, The Hague", at: nextYear("14-03", "09:00") });
  await chooseCar(page, null);
  await details(page, `cp-${Date.now()}@e2e.ecramexecs.test`);
  await closeProtection(page).check();
  await newsletter(page).check();
  await toReview(page);
  // Back to the details: both boxes are still ticked
  await page.getByRole("button", { name: t.back, exact: true }).click();
  await expect(closeProtection(page)).toBeChecked();
  await expect(newsletter(page)).toBeChecked();
  await toReview(page);
  const reference = await send(page);
  await expect.poll(() => stored(reference), { timeout: 15_000 }).toEqual({ close_protection: true, marketing_consent: true, newsletter: "subscribed" });
});

test("close protection unticked after going back is not booked", async ({ page }) => {
  test.slow();
  await page.goto("/en");
  await fillJourney(page, { from: "Schiphol Airport", to: "Hotel Des Indes, The Hague", at: nextYear("15-03", "09:00") });
  await chooseCar(page, null);
  await details(page, `cp-off-${Date.now()}@e2e.ecramexecs.test`);
  await closeProtection(page).check();
  await toReview(page);
  await page.getByRole("button", { name: t.back, exact: true }).click();
  await closeProtection(page).uncheck();
  await toReview(page);
  const reference = await send(page);
  await expect.poll(() => stored(reference), { timeout: 15_000 }).toEqual({ close_protection: false, marketing_consent: false, newsletter: null });
});

// The client, 29 Nov 2026: a choice in "How did you hear about us?" jumped back to "Choose one" (the form's draft save
// re-rendered the select before its change event). selectOption fires input then change, as a person's pick does.
test("how did you hear about us keeps the choice, and reaches the booking", async ({ page }) => {
  test.slow();
  await page.goto("/en");
  await fillJourney(page, { from: "Schiphol Airport", to: "Hotel Des Indes, The Hague", at: nextYear("16-03", "09:00") });
  await chooseCar(page, null);
  await details(page, `hear-${Date.now()}@e2e.ecramexecs.test`);
  const hear = page.getByLabel(t.hearAbout);
  await hear.selectOption("google");
  await expect(hear).toHaveValue("google");
  await hear.selectOption("other");
  await expect(hear).toHaveValue("other");
  await page.getByPlaceholder(t.hearOtherDetail).fill("A friend at the golf club");
  await toReview(page);
  // Back to the details: still chosen
  await page.getByRole("button", { name: t.back, exact: true }).click();
  await expect(page.getByLabel(t.hearAbout)).toHaveValue("other");
  await expect(page.getByPlaceholder(t.hearOtherDetail)).toHaveValue("A friend at the golf club");
  await toReview(page);
  const reference = await send(page);
  await expect.poll(() => heardAbout(reference), { timeout: 15_000 }).toBe("other: A friend at the golf club");
});
