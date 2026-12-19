import "server-only";
import { and, asc, count, desc, eq, ilike, or, sql } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import type { MarketingContact } from "@/lib/db/schema";
import { brevoConnected, brevoContact, brevoDelete, brevoListId, brevoUnblock, brevoUnsubscribe, requestDoubleOptIn, personName } from "./brevo";
import { deleteMember, mailchimpConnected, pushMember } from "./mailchimp";

/** Where the list is sent: Brevo since Dec 2026 (it takes over when its key is set), else Mailchimp, else nowhere. */
export function newsletterService(): "brevo" | "mailchimp" | null {
  if (brevoConnected()) return "brevo";
  return mailchimpConnected() ? "mailchimp" : null;
}

/**
 * Brevo adds an address to the list only after the person confirms its email (double opt-in). A tick on a booking or a
 * corporate sign-up already sent that email (lib/marketing/brevo.ts sendNewsletterConfirmation), so that sync sends nothing;
 * any other change (the team adds or re-subscribes someone, "Sync to Brevo") sends it to a subscribed contact who is not on
 * the list yet. Unsubscribing takes them off the list; "Removed" also blocks the address in Brevo.
 */
async function pushToBrevo(row: MarketingContact, opts: { confirmationSent?: boolean }): Promise<void> {
  if (row.status !== "subscribed") {
    await brevoUnsubscribe(row.email, row.status === "suppressed");
    return;
  }
  const contact = await brevoContact(row.email);
  if (contact?.listIds.includes(brevoListId())) return;
  if (opts.confirmationSent) return;
  // The team subscribes again someone who was removed: lift the block this list set, then ask them to confirm
  if (contact?.blacklisted) await brevoUnblock(row.email);
  const sent = await requestDoubleOptIn({ email: row.email, ...personName(row.name), locale: "en" });
  if (!sent.ok) throw new Error(`Brevo did not send the confirmation email (${sent.status})`);
}

/**
 * The newsletter list (schema.marketingContacts). Consent is recorded where it is given — the booking form's tick
 * (lib/quotes/create.ts) and a corporate partner's verified sign-up (lib/corporate/account-actions.ts) — or by the team for
 * someone who asked them. Withdrawal: Mailchimp's own unsubscribe link (its webhook), or an email to the team, who mark the
 * contact unsubscribed or, when they ask to be removed, suppressed (kept only so they are never added again).
 */

const m = schema.marketingContacts;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export const cleanEmail = (raw: string) => {
  const email = raw.trim().toLowerCase();
  return email.length <= 254 && EMAIL.test(email) ? email : null;
};

/** Records consent: a new contact, or one that had unsubscribed and agreed again. A suppressed contact stays suppressed. */
export async function recordOptIn(input: { email: string; name?: string | null; source: MarketingContact["source"]; sourceRef?: string | null; at?: Date }): Promise<void> {
  const email = cleanEmail(input.email);
  if (!email) return;
  const at = input.at ?? new Date();
  const name = input.name?.trim() || null;
  const [row] = await db
    .insert(m)
    .values({ email, name, source: input.source, sourceRef: input.sourceRef ?? null, status: "subscribed", consentedAt: at, syncPending: true })
    .onConflictDoUpdate({
      target: m.email,
      set: {
        status: sql`case when ${m.status} = 'suppressed' then ${m.status} else 'subscribed' end`,
        // A Date inside raw SQL is not something the driver can send: as text, cast (it made every opt-in fail)
        consentedAt: sql`case when ${m.status} = 'suppressed' then ${m.consentedAt} else ${at.toISOString()}::timestamptz end`,
        unsubscribedAt: sql`case when ${m.status} = 'suppressed' then ${m.unsubscribedAt} else null end`,
        name: sql`coalesce(${m.name}, ${name})`,
        syncPending: sql`case when ${m.status} = 'suppressed' then ${m.syncPending} else true end`,
        updatedAt: new Date(),
      },
    })
    .returning();
  // A booking or corporate tick sends Brevo's confirmation email itself; a contact the team adds gets it from the sync
  if (row) await syncContact(row, { confirmationSent: input.source !== "manual" });
}

/** The team (or Mailchimp's webhook) changes a contact's state. */
export async function setContactStatus(
  id: string,
  status: "subscribed" | "unsubscribed" | "suppressed",
  opts: { fromMailchimp?: boolean } = {},
): Promise<MarketingContact | null> {
  const [row] = await db
    .update(m)
    .set({
      status,
      unsubscribedAt: status === "subscribed" ? null : new Date(),
      ...(status === "subscribed" ? { consentedAt: new Date() } : {}),
      syncPending: !opts.fromMailchimp,
      ...(opts.fromMailchimp ? { syncedAt: new Date(), syncError: null } : {}),
      updatedAt: new Date(),
    })
    .where(eq(m.id, id))
    .returning();
  if (row && !opts.fromMailchimp) await syncContact(row);
  return row ?? null;
}

/** Erases a contact from the list and from Mailchimp: someone who asked for their data to be deleted entirely. */
export async function deleteContact(id: string): Promise<{ ok: true } | { error: string }> {
  const [row] = await db.select().from(m).where(eq(m.id, id)).limit(1);
  if (!row) return { ok: true };
  const service = newsletterService();
  if (service) {
    try {
      if (service === "brevo") await brevoDelete(row.email);
      else await deleteMember(row.email);
    } catch (err) {
      const name = service === "brevo" ? "Brevo" : "Mailchimp";
      return { error: `${name} did not delete it (${err instanceof Error ? err.message : "error"}). Nothing was deleted; try again.` };
    }
  }
  await db.delete(m).where(eq(m.id, id));
  return { ok: true };
}

/** Sends one contact to Mailchimp when it is connected. A failure is kept on the row and tried again by "Sync now". */
export async function syncContact(row: MarketingContact, opts: { confirmationSent?: boolean } = {}): Promise<boolean> {
  const service = newsletterService();
  if (!service) return false;
  try {
    if (service === "brevo") await pushToBrevo(row, opts);
    else await pushMember(row);
    // Only when nothing changed meanwhile; a later change stays pending
    await db.update(m).set({ syncPending: false, syncedAt: new Date(), syncError: null }).where(and(eq(m.id, row.id), eq(m.updatedAt, row.updatedAt)));
    return true;
  } catch (err) {
    const message = err instanceof Error ? err.message : "error";
    console.error(`[${service}] ${row.id} not synced:`, message);
    await db.update(m).set({ syncError: message.slice(0, 300) }).where(eq(m.id, row.id));
    return false;
  }
}

/** Every change Mailchimp has not had yet, oldest first. */
export async function syncPending(limit = 200): Promise<{ synced: number; failed: number }> {
  if (!newsletterService()) return { synced: 0, failed: 0 };
  const rows = await db.select().from(m).where(eq(m.syncPending, true)).orderBy(asc(m.updatedAt)).limit(limit);
  let synced = 0;
  for (const row of rows) if (await syncContact(row)) synced += 1;
  return { synced, failed: rows.length - synced };
}

export const NEWSLETTER_PAGE_SIZE = 10;

export async function listContacts(
  filter: { status?: MarketingContact["status"]; q?: string; page?: number },
  limit = NEWSLETTER_PAGE_SIZE,
): Promise<{ rows: MarketingContact[]; total: number }> {
  const needle = filter.q?.trim().replace(/[%_\\]/g, "");
  const where = and(
    filter.status ? eq(m.status, filter.status) : undefined,
    needle ? or(ilike(m.email, `%${needle}%`), ilike(m.name, `%${needle}%`)) : undefined,
  );
  const page = Math.max(1, filter.page ?? 1);
  const [{ total }] = await db.select({ total: count() }).from(m).where(where);
  const rows = await db
    .select()
    .from(m)
    .where(where)
    .orderBy(desc(m.updatedAt))
    .limit(limit)
    .offset((page - 1) * limit);
  return { rows, total };
}

export async function contactCounts(): Promise<Record<MarketingContact["status"], number> & { pending: number }> {
  const rows = await db.select({ status: m.status, n: count() }).from(m).groupBy(m.status);
  const [{ pending }] = await db.select({ pending: count() }).from(m).where(eq(m.syncPending, true));
  const by = Object.fromEntries(rows.map((row) => [row.status, row.n])) as Partial<Record<MarketingContact["status"], number>>;
  return { subscribed: by.subscribed ?? 0, unsubscribed: by.unsubscribed ?? 0, suppressed: by.suppressed ?? 0, pending };
}

/** A spreadsheet cell that cannot run as a formula (the values come from public forms). */
function cell(value: string | null | undefined) {
  let s = value ?? "";
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** The subscribed contacts as CSV, for a manual import into another tool. */
export async function subscribedCsv(): Promise<string> {
  const rows = await db.select().from(m).where(eq(m.status, "subscribed")).orderBy(asc(m.email));
  const lines = [["email", "name", "source", "source_ref", "consented_at"].join(",")];
  for (const row of rows) lines.push([row.email, row.name, row.source, row.sourceRef, row.consentedAt?.toISOString() ?? ""].map(cell).join(","));
  return `﻿${lines.join("\r\n")}\r\n`;
}
