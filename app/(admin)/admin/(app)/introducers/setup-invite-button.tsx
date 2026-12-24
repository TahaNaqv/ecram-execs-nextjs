"use client";

import { useState } from "react";
import { btn } from "../../_components/ui";

type InviteState =
  | { status: "idle" }
  | { status: "sending" }
  | { status: "sent"; email: string; sentAt: string }
  | { status: "error"; message: string; setupLink?: string };

function formatSentAt(value: string) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleString("en-GB", {
    timeZone: "Europe/Amsterdam",
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function SetupInviteButton({ id, email, passwordSet }: { id: string; email: string; passwordSet: boolean }) {
  const [state, setState] = useState<InviteState>({ status: "idle" });
  const [copied, setCopied] = useState(false);

  async function send() {
    setCopied(false);
    setState({ status: "sending" });
    try {
      const response = await fetch(`/api/admin/introducers/${id}/send-invite`, { method: "POST" });
      const body = (await response.json().catch(() => null)) as
        | { ok?: true; email?: string; sentAt?: string; error?: string; setupLink?: string }
        | null;
      if (!response.ok || !body?.ok || !body.email || !body.sentAt) {
        setState({
          status: "error",
          message: body?.error || "The setup email could not be sent.",
          setupLink: body?.setupLink,
        });
        return;
      }
      setState({ status: "sent", email: body.email, sentAt: body.sentAt });
    } catch {
      setState({ status: "error", message: "The setup email could not be sent." });
    }
  }

  async function copyLink(link: string) {
    try {
      await navigator.clipboard.writeText(link);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  }

  return (
    <div className="mt-4">
      <div className="flex flex-wrap items-center gap-3">
        <button type="button" onClick={send} disabled={state.status === "sending"} className={`${btn.base} ${btn.primary} ${btn.md}`}>
          {state.status === "sending" ? "Sending..." : "Send Account Setup Link"}
        </button>
        <span className="text-sm text-zinc-500">{passwordSet ? "Password already set. Sending a new link lets them choose another." : "No password yet."}</span>
      </div>
      {state.status === "sent" ? (
        <p role="status" className="mt-2 text-sm font-medium text-emerald-700">
          Setup link sent to {state.email}
          {formatSentAt(state.sentAt) ? ` · ${formatSentAt(state.sentAt)}` : ""}
        </p>
      ) : null}
      {state.status === "error" ? (
        <div className="mt-2 space-y-2">
          <p role="alert" className="m-0 text-sm font-medium text-red-600">{state.message}</p>
          {state.setupLink ? (
            <div className="rounded-lg border border-zinc-200 bg-zinc-50 p-3">
              <p className="m-0 text-xs text-zinc-500">Email was not delivered. Copy this setup link for {email}:</p>
              <p className="mt-1 break-all text-xs text-zinc-800">{state.setupLink}</p>
              <button type="button" onClick={() => copyLink(state.setupLink!)} className={`${btn.base} ${btn.secondary} ${btn.sm} mt-2`}>
                {copied ? "Copied" : "Copy setup link"}
              </button>
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
