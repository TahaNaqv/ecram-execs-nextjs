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
