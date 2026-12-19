import "server-only";
import { localizedPath } from "@/lib/i18n/pathnames";
import type { Locale } from "@/lib/i18n/config";

const DOI_URL = "https://api.brevo.com/v3/contacts/doubleOptinConfirmation";

export type BrevoOptInInput = {
  email: string;
  firstName?: string;
  lastName?: string;
  locale: Locale;
};

export type BrevoOptInResult = { ok: true } | { ok: false; status: number };

/** "Anna Jansen" → FIRSTNAME / LASTNAME. A single word is a first name only. */
export function personName(name: string | null | undefined): { firstName?: string; lastName?: string } {
  const cleaned = (name ?? "").replace(/\s+/g, " ").trim();
  if (!cleaned) return {};
  const [firstName, ...rest] = cleaned.split(" ");
  const lastName = rest.join(" ");
  return { firstName, ...(lastName ? { lastName } : {}) };
}

function positiveInt(raw: string | undefined, fallback: number): number {
  const value = Number(raw ?? fallback);
  return Number.isInteger(value) && value > 0 ? value : fallback;
}

/** Absolute page Brevo opens after the visitor confirms. List 3 and template 1 match the Brevo account setup. */
export function newsletterConfirmedUrl(locale: Locale): string {
  const site = (process.env.SITE_URL?.trim() || "https://www.ecramexecs.com").replace(/\/$/, "");
  return `${site}${localizedPath("/newsletter-confirmed", locale)}`;
}

/**
 * Starts Brevo's double opt-in. The address is added to the list only after the visitor confirms the email.
 * The API key stays on the server.
 */
export async function requestDoubleOptIn(input: BrevoOptInInput): Promise<BrevoOptInResult> {
  const apiKey = process.env.BREVO_API_KEY?.trim();
  if (!apiKey) {
    console.error("[brevo] BREVO_API_KEY is not set");
    return { ok: false, status: 503 };
  }

  const attributes: Record<string, string> = {};
  if (input.firstName) attributes.FIRSTNAME = input.firstName;
  if (input.lastName) attributes.LASTNAME = input.lastName;

  const body = {
    email: input.email,
    ...(Object.keys(attributes).length > 0 ? { attributes } : {}),
    includeListIds: [positiveInt(process.env.BREVO_LIST_ID, 3)],
    templateId: positiveInt(process.env.BREVO_DOI_TEMPLATE_ID, 1),
    redirectionUrl: newsletterConfirmedUrl(input.locale),
  };

  let response: Response;
  try {
    response = await fetch(DOI_URL, {
      method: "POST",
      headers: {
        "api-key": apiKey,
        "content-type": "application/json",
        accept: "application/json",
      },
      body: JSON.stringify(body),
      cache: "no-store",
    });
  } catch (error) {
    console.error("[brevo] double opt-in request failed", error);
    return { ok: false, status: 502 };
  }

  if (response.status === 201 || response.status === 204) return { ok: true };
  const detail = await response.text().catch(() => "");
  console.error(`[brevo] double opt-in rejected ${response.status}`, detail.slice(0, 300));
  return { ok: false, status: response.status };
}

/** Sends the confirmation email. Never throws: a Brevo problem must not fail the booking or sign-up that triggered it. */
export async function sendNewsletterConfirmation(input: { email: string; name?: string | null; locale?: string | null }): Promise<void> {
  const locale: Locale = input.locale === "nl" ? "nl" : "en";
  try {
    const result = await requestDoubleOptIn({ email: input.email.trim().toLowerCase(), ...personName(input.name), locale });
    if (!result.ok) console.error(`[brevo] confirmation email not sent (${result.status})`);
  } catch (error) {
    console.error("[brevo] confirmation email not sent", error);
  }
}

const CONTACTS_URL = "https://api.brevo.com/v3/contacts";

/** True when the server has a Brevo key: the newsletter list is kept in Brevo (list BREVO_LIST_ID, 3 by default). */
export function brevoConnected(): boolean {
  return Boolean(process.env.BREVO_API_KEY?.trim());
}

export function brevoListId(): number {
  return positiveInt(process.env.BREVO_LIST_ID, 3);
}

async function brevoCall(method: "GET" | "PUT" | "DELETE" | "POST", email: string | null, body?: unknown): Promise<Response> {
  const apiKey = process.env.BREVO_API_KEY?.trim();
  if (!apiKey) throw new Error("Brevo is not connected");
  return fetch(email == null ? CONTACTS_URL : `${CONTACTS_URL}/${encodeURIComponent(email)}`, {
    method,
    headers: { "api-key": apiKey, accept: "application/json", ...(body ? { "content-type": "application/json" } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
    cache: "no-store",
    // Short: a booking made in the chat waits for its newsletter sync
    signal: AbortSignal.timeout(5_000),
  });
}

async function failure(response: Response, what: string): Promise<Error> {
  const detail = await response.text().catch(() => "");
  let message = "";
  try {
    message = (JSON.parse(detail) as { message?: string }).message ?? "";
  } catch {}
  return new Error(`Brevo ${what} failed (${response.status}${message ? `: ${message}` : ""})`);
}

/** The contact as Brevo has it, or null when Brevo does not know the address. */
export async function brevoContact(email: string): Promise<{ listIds: number[]; blacklisted: boolean } | null> {
  const response = await brevoCall("GET", email);
  if (response.status === 404) return null;
  if (!response.ok) throw await failure(response, "lookup");
  const data = (await response.json()) as { listIds?: number[]; emailBlacklisted?: boolean };
  return { listIds: Array.isArray(data.listIds) ? data.listIds : [], blacklisted: Boolean(data.emailBlacklisted) };
}

/** Takes the address off the newsletter list; `block` also stops every Brevo email to it (someone who asked to be removed). */
export async function brevoUnsubscribe(email: string, block = false): Promise<void> {
  const contact = await brevoContact(email);
  if (!contact) {
    if (!block) return;
    // Not in Brevo yet (perhaps a confirmation email is still open): create it blocked, so a later confirmation or footer
    // sign-up cannot add them
    const created = await brevoCall("POST", null, { email, emailBlacklisted: true, updateEnabled: true });
    if (!created.ok) throw await failure(created, "block");
    return;
  }
  const list = brevoListId();
  const onList = contact.listIds.includes(list);
  if (!onList && (!block || contact.blacklisted)) return;
  const response = await brevoCall("PUT", email, { ...(onList ? { unlinkListIds: [list] } : {}), ...(block ? { emailBlacklisted: true } : {}) });
  if (!response.ok && response.status !== 404) throw await failure(response, "unsubscribe");
}

/** Lifts the block "Removed" set, when the team subscribes someone again. */
export async function brevoUnblock(email: string): Promise<void> {
  const response = await brevoCall("PUT", email, { emailBlacklisted: false });
  if (!response.ok && response.status !== 404) throw await failure(response, "unblock");
}

/** Erases the contact from Brevo altogether. An address Brevo does not know is already gone. */
export async function brevoDelete(email: string): Promise<void> {
  const response = await brevoCall("DELETE", email);
  if (!response.ok && response.status !== 404) throw await failure(response, "delete");
}
