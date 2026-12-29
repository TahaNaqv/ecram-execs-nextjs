import "server-only";
import { eq, sql } from "drizzle-orm";
import { cache } from "react";
import { requireAdmin } from "@/lib/auth/session";
import { db, schema } from "@/lib/db";
import type { ConciergeMessage } from "@/lib/db/schema";
import { notedChatDraft, type ChatBookingSnapshot } from "@/lib/admin/chat-draft";
import { RETENTION } from "@/lib/retention";

/** Chats with the website's concierge, for the team to read. They are kept for RETENTION.chatDays days (lib/concierge/store.ts). */
export const CHAT_PAGE_SIZE = 10;

export type ChatRow = {
  id: string;
  locale: "en" | "nl";
  startedMs: number;
  lastMs: number;
  messages: number;
  /** What the visitor opened with */
  preview: string | null;
  /** The visitor was offered the hand-over to WhatsApp */
  handedOver: boolean;
  visitorName: string | null;
  visitorEmail: string | null;
  followUp: boolean;
  /** The booking the chat recorded was complete at the last reply */
  ready: boolean;
  /** The booking request sent from this chat */
  request: { id: string; reference: string } | null;
};

type Raw = Omit<ChatRow, "request"> & { request_id: string | null; request_reference: string | null };

export const chatList = cache(async (page = 1, query = "", follow = ""): Promise<{ nowMs: number; rows: ChatRow[]; total: number; booked: number; days: number; page: number; pages: number }> => {
  await requireAdmin();
  const needle = query.trim().slice(0, 120).replace(/[%_\\]/g, "");
  const like = needle ? `%${needle}%` : "";
  const followSql = follow === "needed" ? sql`and c.follow_up = true` : follow === "resolved" ? sql`and c.follow_up = false` : sql``;
  const searchSql = like ? sql`and (c.visitor_name ilike ${like} or c.visitor_email ilike ${like})` : sql``;
  const [totals] = Array.from(
    await db.execute<{ total: number; booked: number }>(sql`
      select count(*)::int as total, count(request_id)::int as booked
      from concierge_conversations c
      where true ${searchSql} ${followSql}`),
  );
  const total = totals?.total ?? 0;
  const pages = Math.max(1, Math.ceil(total / CHAT_PAGE_SIZE));
  const current = Math.min(Math.max(1, Math.floor(page) || 1), pages);
  const rows = Array.from(
    await db.execute<Raw>(sql`
      select c.id, c.locale::text as locale, c.message_count as messages,
             c.visitor_name as "visitorName", c.visitor_email as "visitorEmail", c.follow_up as "followUp",
             (extract(epoch from c.started_at) * 1000)::float8 as "startedMs",
             (extract(epoch from c.last_message_at) * 1000)::float8 as "lastMs",
             (select m.content from concierge_messages m where m.conversation_id = c.id and m.role = 'visitor' order by m.position limit 1) as preview,
             exists (select 1 from concierge_messages m where m.conversation_id = c.id and m.meta->>'handoff' = 'true') as "handedOver",
             coalesce((select m.meta->>'ready' = 'true' from concierge_messages m where m.conversation_id = c.id and m.role = 'concierge' order by m.position desc limit 1), false) as ready,
             q.id as request_id, q.reference as request_reference
      from concierge_conversations c
      left join quote_requests q on q.id = c.request_id
      where true ${searchSql} ${followSql}
      order by c.last_message_at desc
      limit ${CHAT_PAGE_SIZE}
      offset ${(current - 1) * CHAT_PAGE_SIZE}`),
  );
  return {
    nowMs: Date.now(),
    days: RETENTION.chatDays,
    total,
    booked: totals?.booked ?? 0,
    page: current,
    pages,
    rows: rows.map(({ request_id, request_reference, ...chat }) => ({ ...chat, request: request_id && request_reference ? { id: request_id, reference: request_reference } : null })),
  };
});

export const chatDetail = cache(async (id: string) => {
  await requireAdmin();
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(id)) return null;
  const [chat] = await db
    .select({
      id: schema.conciergeConversations.id,
      locale: schema.conciergeConversations.locale,
      startedAt: schema.conciergeConversations.startedAt,
      lastMessageAt: schema.conciergeConversations.lastMessageAt,
      messageCount: schema.conciergeConversations.messageCount,
      draft: schema.conciergeConversations.draft,
      visitorName: schema.conciergeConversations.visitorName,
      visitorEmail: schema.conciergeConversations.visitorEmail,
      followUp: schema.conciergeConversations.followUp,
      requestId: schema.quoteRequests.id,
      reference: schema.quoteRequests.reference,
      requestStatus: schema.quoteRequests.status,
      service: schema.quoteRequests.service,
      collection: schema.quoteRequests.collection,
      destination: schema.quoteRequests.destination,
      destinations: schema.quoteRequests.destinations,
      pickupAt: schema.quoteRequests.pickupAt,
      durationHours: schema.quoteRequests.durationHours,
      passengers: schema.quoteRequests.passengers,
      luggage: schema.quoteRequests.luggage,
      handLuggage: schema.quoteRequests.handLuggage,
      flightNumber: schema.quoteRequests.flightNumber,
      vehicle: schema.quoteRequests.vehicle,
      vehicleCount: schema.quoteRequests.vehicleCount,
      vehicles: schema.quoteRequests.vehicles,
      extras: schema.quoteRequests.extras,
      requestName: schema.quoteRequests.name,
      requestEmail: schema.quoteRequests.email,
      requestPhone: schema.quoteRequests.phone,
      notes: schema.quoteRequests.notes,
      passengerName: schema.quoteRequests.passengerName,
      passengerPhone: schema.quoteRequests.passengerPhone,
      entity: schema.quoteRequests.entity,
      entityKvk: schema.quoteRequests.entityKvk,
    })
    .from(schema.conciergeConversations)
    .leftJoin(schema.quoteRequests, eq(schema.quoteRequests.id, schema.conciergeConversations.requestId))
    .where(eq(schema.conciergeConversations.id, id))
    .limit(1);
  if (!chat) return null;
  const messages: ConciergeMessage[] = await db.select().from(schema.conciergeMessages).where(eq(schema.conciergeMessages.conversationId, id)).orderBy(schema.conciergeMessages.position);
  const request: ChatBookingSnapshot | null =
    chat.requestId && chat.requestName && chat.requestEmail && chat.requestPhone
      ? {
          service: chat.service ?? "airport_transfer",
          collection: chat.collection,
          destination: chat.destination,
          destinations: chat.destinations,
          pickupAt: chat.pickupAt,
          durationHours: chat.durationHours,
          passengers: chat.passengers,
          luggage: chat.luggage,
          handLuggage: chat.handLuggage,
          flightNumber: chat.flightNumber,
          vehicle: chat.vehicle,
          vehicleCount: chat.vehicleCount ?? 1,
          vehicles: chat.vehicles,
          extras: chat.extras,
          name: chat.requestName,
          email: chat.requestEmail,
          phone: chat.requestPhone,
          notes: chat.notes,
          passengerName: chat.passengerName,
          passengerPhone: chat.passengerPhone,
          entity: chat.entity,
          entityKvk: chat.entityKvk,
        }
      : null;
  // A sent booking request keeps the chat for a year (RETENTION.chatBookingDays).
  const live = chat.requestId !== null;
  return {
    chat: { ...chat, draft: notedChatDraft(chat.draft, request) },
    messages,
    days: live ? RETENTION.chatBookingDays : RETENTION.chatDays,
    live,
  };
});

/** The chat a booking request was sent from, if it was sent from one. */
export const chatForRequest = cache(async (requestId: string) => {
  await requireAdmin();
  const [row] = await db.select({ id: schema.conciergeConversations.id }).from(schema.conciergeConversations).where(eq(schema.conciergeConversations.requestId, requestId)).limit(1);
  return row?.id ?? null;
});
