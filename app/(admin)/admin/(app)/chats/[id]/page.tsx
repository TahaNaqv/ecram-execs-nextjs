import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { chatDetail } from "@/lib/admin/chats";
import { chatDraftEntries, formatChatAddOns, formatChatCars, formatChatDraftValue } from "@/lib/admin/chat-draft";
import { formatTimestamp } from "@/lib/admin/format";
import { requireAdmin } from "@/lib/auth/session";
import type { ConciergeMessageMeta } from "@/lib/db/schema";
import { adminDictionary } from "@/lib/i18n/get-dictionary";
import { interpolate } from "@/lib/i18n/interpolate";
import { ArrowLeftIcon } from "../../../_components/icons";
import { DeleteRecord } from "../../../_components/delete-record";
import { btn, Card, CardHeader, PageBody, Skeleton } from "../../../_components/ui";
import { deleteChat } from "../../../actions";
import { setChatFollowUp } from "../actions";

// Allow blocking dynamic rendering under cacheComponents for this route
export const instant = false;


export async function generateMetadata(): Promise<Metadata> {
  const { admin } = await adminDictionary();
  return { title: admin.chats.detailTitle };
}

async function BackLabel() {
  const { admin } = await adminDictionary();
  return admin.chats.backToChats;
}

export default function ChatPage({ params }: PageProps<"/admin/chats/[id]">) {
  return (
    <PageBody>
      <Link href="/admin/chats" className="inline-flex items-center gap-1.5 text-[13px] font-medium text-zinc-500 transition-colors hover:text-zinc-950">
        <ArrowLeftIcon size={14} />
        <Suspense fallback={<span className="inline-block h-[1em] w-28 animate-pulse rounded bg-zinc-100 align-middle" />}>
          <BackLabel />
        </Suspense>
      </Link>
      <Suspense fallback={<Skeleton className="mt-6 h-96 w-full" />}>
        <Detail params={params} />
      </Suspense>
    </PageBody>
  );
}

const pill = "rounded-full px-2 py-0.5 text-[11px] font-medium ring-1 ring-inset bg-zinc-50 text-zinc-600 ring-zinc-200";

async function Detail({ params }: Pick<PageProps<"/admin/chats/[id]">, "params">) {
  const { id } = await params;
  const [dict, admin, data] = await Promise.all([adminDictionary(), requireAdmin(), chatDetail((await params).id)]);
  if (!data) notFound();
  const { admin: t, addOns, quoteForm } = dict;
  const { chat, messages, days, live } = data;
  const c = t.chats;
  const draft = chatDraftEntries(chat.draft);
  const fieldLabels = c.draftFields as Record<string, string>;
  const draftCopy = { empty: c.draftEmpty, advise: quoteForm.vehicleAdvise, names: addOns };

  return (
    <div className="mt-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0">
          <h1 className="m-0 text-2xl font-semibold tracking-tight text-zinc-950">{c.detailTitle}</h1>
          <p className="mt-1 mb-0 flex flex-wrap gap-x-3 gap-y-1 text-sm text-zinc-500">
            <span>
              {c.started}: {formatTimestamp(chat.startedAt, admin.locale)}
            </span>
            <span aria-hidden="true">·</span>
            <span>
              {c.last}: {formatTimestamp(chat.lastMessageAt, admin.locale)}
            </span>
            <span aria-hidden="true">·</span>
            <span className="uppercase">{chat.locale}</span>
            <span>{c.visitorName}: {chat.visitorName ?? "—"}</span>
            <span className="break-all">{c.visitorEmail}: {chat.visitorEmail ?? "—"}</span>
          </p>
        </div>
        <form action={setChatFollowUp} className="shrink-0 sm:pt-1">
          <input type="hidden" name="id" value={chat.id} />
          <input type="hidden" name="followUp" value={chat.followUp ? "0" : "1"} />
          <button className={`rounded-full px-2.5 py-1 text-xs font-medium ring-1 ring-inset ${chat.followUp ? "bg-amber-50 text-amber-800 ring-amber-200" : "bg-zinc-50 text-zinc-600 ring-zinc-200"}`}>
            {chat.followUp ? c.followRequired : c.followResolved}
          </button>
        </form>
      </div>

      <div className="mt-6 grid grid-cols-1 items-stretch gap-6 lg:grid-cols-[1fr_360px]">
        <div className="relative min-h-[420px]">
          <Card className="flex h-[420px] flex-col overflow-hidden lg:absolute lg:inset-0 lg:h-auto">
            <ol
              className="m-0 flex min-h-0 flex-1 list-none flex-col space-y-4 overflow-y-auto overscroll-contain p-6 [scrollbar-width:thin] [scrollbar-color:#d4d4d8_transparent] [&::-webkit-scrollbar]:w-2 [&::-webkit-scrollbar-track]:bg-transparent [&::-webkit-scrollbar-thumb]:rounded-full [&::-webkit-scrollbar-thumb]:bg-zinc-300 hover:[&::-webkit-scrollbar-thumb]:bg-zinc-400"
              aria-label={c.detailTitle}
            >
              {messages.map((m) => {
                const mine = m.role === "visitor";
                const meta = (m.meta ?? {}) as ConciergeMessageMeta;
                return (
                  <li key={m.id} data-role={m.role} className={`flex max-w-[85%] flex-col gap-1.5 ${mine ? "self-end items-end" : "self-start items-start"}`}>
                    <span className="text-[11px] text-zinc-500">{mine ? c.visitor : c.concierge}</span>
                    <p className={`m-0 whitespace-pre-wrap break-words rounded-2xl px-4 py-2.5 text-sm leading-relaxed ${mine ? "bg-zinc-950 text-white" : "bg-zinc-100 text-zinc-900"}`}>{m.content}</p>
                    {!mine && (meta.handoff || meta.cars || meta.filtered || meta.fallback || meta.ready) && (
                      <span className="flex flex-wrap gap-1.5">
                        {meta.handoff && <span className={pill}>{c.handedOver}</span>}
                        {meta.cars && <span className={pill}>{c.carsShown}</span>}
                        {meta.filtered && <span className={pill}>{c.filtered}</span>}
                        {meta.fallback && <span className={pill}>{c.fallback}</span>}
                        {meta.ready && <span className={pill}>{c.readyNotSent}</span>}
                      </span>
                    )}
                  </li>
                );
              })}
            </ol>
          </Card>
        </div>

        <div className="flex flex-col gap-6">
          <Card>
            <CardHeader title={c.requestTitle} />
            <div className="p-5 pt-0 text-sm text-zinc-600">
              {chat.requestId ? (
                <>
                  <p className="m-0 mb-3">{c.requestNote}</p>
                  <Link href={`/admin/requests/${chat.requestId}`} className={`${btn.base} ${btn.secondary} ${btn.md}`}>
                    {c.viewRequest} · {chat.reference}
                  </Link>
                </>
              ) : (
                <p className="m-0">{c.noRequest}</p>
              )}
            </div>
          </Card>

          <Card>
            <CardHeader title={c.draftTitle} />
            <div className="p-5 pt-0">
              <p className="m-0 mb-3 text-xs text-zinc-500">{c.draftNote}</p>
              {draft.length === 0 ? (
                <p className="m-0 text-sm text-zinc-500">{c.noDraft}</p>
              ) : (
                <dl className="m-0 text-sm">
                  {draft.map(([key, value]) => (
                    <div key={key} className="grid grid-cols-[auto_1fr] gap-x-4 py-1.5">
                      <dt className="text-zinc-500">{fieldLabels[key] ?? key}</dt>
                      <dd className="m-0 min-w-0 whitespace-pre-line break-words text-zinc-900">{key === "extras" ? formatChatAddOns(value as Record<string, unknown>, draftCopy) : key === "vehicles" ? formatChatCars(value as Record<string, unknown>, draftCopy) : formatChatDraftValue(key, value, draftCopy)}</dd>
                    </div>
                  ))}
                </dl>
              )}
            </div>
          </Card>

          <DeleteRecord
            id={id}
            reference={formatTimestamp(chat.startedAt, admin.locale)}
            noun={c.deleteNoun}
            action={deleteChat}
            copy={{ title: t.common.dangerZone, note: interpolate(live ? c.keptNoteBooking : c.keptNote, { days }), confirm: t.common.deleteConfirm, deleting: t.common.deleting }}
          />
        </div>
      </div>
    </div>
  );
}
