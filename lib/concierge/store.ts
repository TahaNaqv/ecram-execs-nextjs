import "server-only";
import { eq, sql } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import type { ConciergeMessageMeta } from "@/lib/db/schema";
import type { Locale } from "@/lib/i18n/config";
import { RETENTION } from "@/lib/retention";
import { contactFromDraft, nextContactStamp, type ConciergeContact } from "./contact";
import { needsFollowUp } from "./details";
import { plain } from "./plain";

/**
 * Keeping the chats. Every exchange between a visitor and the concierge is saved for RETENTION.chatDays days, or
 * RETENTION.chatBookingDays when the chat led to a booking request (privacy policy: s2p4 and s5p1), under the anonymous session id the visitor's browser tab made for the chat. Saving never
 * slows a reply or breaks one: it runs after the reply has gone out, and a failure is only logged.
 */

/** The anonymous id a chat's browser tab makes: 128 random bits as 32 hex characters. */
export const SESSION_ID = /^[a-f0-9]{32}$/;

/** A chat is not kept past this many messages (abuse, not conversation: the rate limit alone allows more over time). */
const MAX_MESSAGES = 400;
const MAX_REPLY = 4000;
/**
 * The most chats one address can start in a day, and the most chats kept in all. Beyond these the chat still works: it is just
 * not saved. They stop the table being filled by someone who invents session ids, which the rate limit alone cannot.
 */
const MAX_NEW_PER_ADDRESS_PER_DAY = 100;
const MAX_CHATS = 20_000;
/** Expired chats removed (a few at a time) whenever a new chat starts, so the period holds between the runs of the weekly clean-up job. */
const PURGE_BATCH = 20;

const EMAIL = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i;

/** Name and email the visitor gave, from the booking draft or from an address written in the message. */
function visitorLead(draft: Record<string, unknown>, message: string): { visitorName?: string; visitorEmail?: string } {
  const named = typeof draft.name === "string" ? draft.name.trim().slice(0, 120) : "";
  const drafted = typeof draft.email === "string" ? draft.email.trim().toLowerCase() : "";
  const written = message.match(EMAIL)?.[0]?.toLowerCase() ?? "";
  const email = EMAIL.test(drafted) ? drafted.slice(0, 200) : written.slice(0, 200);
  return {
    ...(named.length > 1 ? { visitorName: named } : {}),
    ...(email ? { visitorEmail: email } : {}),
  };
}

export type Turn = {
  /** The chat's anonymous session id (32 hex characters, checked by the caller) */
  session: string;
  locale: Locale;
  ipHash: string;
  /** What the visitor wrote, and what the concierge answered */
  visitor: string;
  reply: string;
  meta: ConciergeMessageMeta;
  /** The booking draft after this turn; empty when the assistant has recorded nothing */
  draft: Record<string, unknown>;
};

function pgErrorBits(error: unknown): { code: string | null; message: string } {
  if (error && typeof error === "object") {
    const row = error as { code?: unknown; message?: unknown; cause?: unknown };
    const nested = row.cause && typeof row.cause === "object" ? (row.cause as { code?: unknown; message?: unknown }) : null;
    const code = typeof row.code === "string" ? row.code : typeof nested?.code === "string" ? nested.code : null;
    const message =
      typeof row.message === "string"
        ? row.message
        : typeof nested?.message === "string"
          ? nested.message
          : String(error);
    return { code, message };
  }
  return { code: null, message: String(error) };
}

export async function recordTurn(turn: Turn): Promise<void> {
  // The HTTP reply and draft are already built in memory. A failed write is logged with the
  // session id and Postgres code; it must never clear name/email from `turn.draft`.
  try {
    const c = schema.conciergeConversations;
    const draft = Object.keys(turn.draft).length > 0 ? turn.draft : null;

    const started = await db.transaction(async (tx) => {
      // A chat that is not saved yet is only started within the limits above
      const [known] = await tx.select({ id: c.id }).from(c).where(eq(c.sessionId, turn.session)).limit(1);
      if (!known) {
        const [counts] = await tx.execute<{ mine: number; all: number }>(sql`
          select (select count(*)::int from concierge_conversations where ip_hash = ${turn.ipHash} and started_at > now() - interval '1 day') as mine,
                 (select count(*)::int from concierge_conversations) as "all"`);
        if (!counts || counts.mine >= MAX_NEW_PER_ADDRESS_PER_DAY || counts.all >= MAX_CHATS) {
          console.warn("[concierge] a new chat was not saved: the limit on saved chats was reached", {
            sessionId: turn.session,
          });
          return null;
        }
      }

      // One row per chat; two requests at once for the same chat queue up on it, so each gets its own positions.
      // (`xmax = 0` is true only for a row this statement inserted, which is how a new chat is told from a new turn.)
      const lead = visitorLead(turn.draft, turn.visitor);
      const follow = needsFollowUp(turn.visitor, turn.draft, Boolean(turn.meta.handoff));
      const nextName = lead.visitorName ?? null;
      const nextEmail = lead.visitorEmail ?? null;
      const hasLead = Boolean(nextName || nextEmail);
      // Stamp only when a non-empty name or email differs from what is already stored.
      const contactStamp = sql`case
        when (${nextName}::text is not null and ${nextName} is distinct from ${c.visitorName})
          or (${nextEmail}::text is not null and ${nextEmail} is distinct from ${c.visitorEmail})
        then now()
        else ${c.contactUpdatedAt}
      end`;
      const [chat] = await tx
        .insert(c)
        .values({
          sessionId: turn.session,
          locale: turn.locale,
          ipHash: turn.ipHash,
          messageCount: 2,
          draft,
          followUp: follow,
          visitorName: nextName,
          visitorEmail: nextEmail,
          ...(hasLead ? { contactUpdatedAt: sql`now()` } : {}),
        })
        .onConflictDoUpdate({
          target: c.sessionId,
          set: {
            lastMessageAt: sql`now()`,
            messageCount: sql`least(${c.messageCount} + 2, ${MAX_MESSAGES + 2})`,
            // An empty turn must not wipe the last booking the chat recorded.
            draft: draft ?? sql`${c.draft}`,
            locale: turn.locale,
            ...(nextName ? { visitorName: nextName } : {}),
            ...(nextEmail ? { visitorEmail: nextEmail } : {}),
            ...(hasLead ? { contactUpdatedAt: contactStamp } : {}),
            ...(follow ? { followUp: true } : {}),
          },
        })
        .returning({ id: c.id, messageCount: c.messageCount, started: sql<boolean>`(xmax = 0)` });

      if (chat.messageCount <= MAX_MESSAGES) {
        const first = chat.messageCount - 2;
        await tx.insert(schema.conciergeMessages).values([
          { conversationId: chat.id, position: first, role: "visitor", content: plain(turn.visitor).slice(0, 500) },
          { conversationId: chat.id, position: first + 1, role: "concierge", content: plain(turn.reply).slice(0, MAX_REPLY), meta: turn.meta },
        ]);
      }
      return chat.started;
    });

    // Outside the visitor's own save, and skipping what another run is already deleting, so the two cannot wait on each other
    if (started) {
      await db.execute(sql`
        delete from concierge_conversations
        where id in (
          select c.id from concierge_conversations c
          where c.last_message_at < now() - make_interval(days => ${RETENTION.chatBookingDays})
             or (
               c.last_message_at < now() - make_interval(days => ${RETENTION.chatDays})
               and c.request_id is null
             )
          order by c.last_message_at limit ${PURGE_BATCH}
          for update of c skip locked
        )`);
    }
  } catch (error) {
    const { code, message } = pgErrorBits(error);
    console.error("[concierge] could not save the chat", {
      sessionId: turn.session,
      code,
      message,
    });
  }
}

/**
 * Joins a chat to the booking request the visitor sent from it. Only a chat that has none yet, so a made-up id cannot take
 * over another's. The recorded booking draft stays on the chat so the team can still read what was noted.
 */
export type SavedContact = ConciergeContact & { sessionId: string };

/** Create or update the name and email on a chat. The same values do not move `contactUpdatedAt`. */
export async function saveConciergeContact(input: {
  sessionId: string;
  locale: Locale;
  name?: string;
  email?: string;
}): Promise<SavedContact> {
  const c = schema.conciergeConversations;
  const [existing] = await db
    .select({
      visitorName: c.visitorName,
      visitorEmail: c.visitorEmail,
      contactUpdatedAt: c.contactUpdatedAt,
      locale: c.locale,
    })
    .from(c)
    .where(eq(c.sessionId, input.sessionId))
    .limit(1);

  const name = input.name === undefined ? (existing?.visitorName ?? null) : input.name;
  const email = input.email === undefined ? (existing?.visitorEmail ?? null) : input.email;
  const now = new Date();
  const stamp = nextContactStamp(
    {
      name: existing?.visitorName ?? null,
      email: existing?.visitorEmail ?? null,
      at: existing?.contactUpdatedAt ? existing.contactUpdatedAt.toISOString() : null,
    },
    { name, email },
    now.toISOString(),
  );
  const contactUpdatedAt = stamp ? new Date(stamp) : null;

  const draftPatch = { ...(name ? { name } : {}), ...(email ? { email } : {}) };
  await db
    .insert(c)
    .values({
      sessionId: input.sessionId,
      locale: input.locale,
      visitorName: name,
      visitorEmail: email,
      contactUpdatedAt,
      draft: Object.keys(draftPatch).length > 0 ? draftPatch : null,
    })
    .onConflictDoUpdate({
      target: c.sessionId,
      set: {
        locale: input.locale,
        visitorName: name,
        visitorEmail: email,
        contactUpdatedAt,
        lastMessageAt: sql`now()`,
        ...(Object.keys(draftPatch).length > 0
          ? { draft: sql`coalesce(${c.draft}, '{}'::jsonb) || ${JSON.stringify(draftPatch)}::jsonb` }
          : {}),
      },
    });

  return {
    sessionId: input.sessionId,
    ...contactFromDraft({ name: name ?? undefined, email: email ?? undefined }, stamp),
  };
}

export async function readConciergeDraft(sessionId: string): Promise<Record<string, unknown> | null> {
  if (!SESSION_ID.test(sessionId)) return null;
  const [row] = await db
    .select({ draft: schema.conciergeConversations.draft })
    .from(schema.conciergeConversations)
    .where(eq(schema.conciergeConversations.sessionId, sessionId))
    .limit(1);
  return row?.draft ?? null;
}

export async function readConciergeContact(sessionId: string): Promise<SavedContact | null> {
  const c = schema.conciergeConversations;
  const [row] = await db
    .select({
      visitorName: c.visitorName,
      visitorEmail: c.visitorEmail,
      contactUpdatedAt: c.contactUpdatedAt,
    })
    .from(c)
    .where(eq(c.sessionId, sessionId))
    .limit(1);
  if (!row) return null;
  return {
    sessionId,
    ...contactFromDraft(
      { name: row.visitorName ?? undefined, email: row.visitorEmail ?? undefined },
      row.contactUpdatedAt ? row.contactUpdatedAt.toISOString() : null,
    ),
  };
}

export async function linkChatToRequest(session: string, requestId: string): Promise<void> {
  try {
    const c = schema.conciergeConversations;
    await db.execute(sql`update ${c} set request_id = ${requestId} where session_id = ${session} and request_id is null`);
  } catch (error) {
    const { code, message } = pgErrorBits(error);
    console.error("[concierge] could not link the chat to its request", { sessionId: session, code, message });
  }
}
