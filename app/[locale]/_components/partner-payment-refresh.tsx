"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { refreshOnce } from "@/lib/nav/refresh-once";

const POLL_MS = 3_000;

/**
 * Keeps a partner's open booking page synchronized while a Mollie checkout runs in another tab:
 * listens to `ee-payment` messages from `/api/mollie/return` and polls `/api/portal/booking/state`.
 */
export function PartnerPaymentRefresh({
  reference,
  status,
  paymentState,
  active,
}: {
  reference: string;
  status: string;
  paymentState: string | null;
  active: boolean;
}) {
  const router = useRouter();
  const [livePayment, setLivePayment] = useState<string | null>(paymentState);
  const [seenPayment, setSeenPayment] = useState<string | null>(paymentState);
  if (paymentState !== seenPayment) {
    setSeenPayment(paymentState);
    setLivePayment(paymentState);
  }

  useEffect(() => {
    if (!active) return;
    let stopped = false;
    const until = Date.now() + 15 * 60_000;
    const ask = async () => {
      if (Date.now() > until) return;
      try {
        const res = await fetch(`/api/portal/booking/state?ref=${encodeURIComponent(reference)}&sync=1`, { cache: "no-store" });
        if (!res.ok || stopped) return;
        const data = (await res.json()) as { status?: string; payment?: string | null };
        const nextPayment = data.payment ?? null;
        const moved = (data.status && data.status !== status) || (nextPayment === "paid" && livePayment !== "paid") || (nextPayment !== null && nextPayment !== livePayment && nextPayment !== "open");
        if (nextPayment !== livePayment) setLivePayment(nextPayment);
        if (moved) refreshOnce(router, true);
      } catch {
        // ignore transient polling failure
      }
    };
    const timer = window.setInterval(ask, POLL_MS);
    const onShow = () => {
      if (document.visibilityState === "hidden") return;
      void ask();
    };
    document.addEventListener("visibilitychange", onShow);
    window.addEventListener("focus", onShow);
    return () => {
      stopped = true;
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onShow);
      window.removeEventListener("focus", onShow);
    };
  }, [active, reference, status, livePayment, router]);

  useEffect(() => {
    const apply = (payload: { ref?: string; status?: string | null } | null) => {
      if (payload?.ref !== reference) return;
      if (payload.status) setLivePayment(payload.status);
      refreshOnce(router, true);
    };
    const onStorage = (event: StorageEvent) => {
      if (event.key !== "ee-payment" || !event.newValue) return;
      try {
        apply(JSON.parse(event.newValue) as { ref?: string; status?: string | null });
      } catch {
        // ignore invalid storage payload
      }
    };
    const onMessage = (event: MessageEvent) => {
      if (event.origin !== window.location.origin) return;
      const data = event.data as { type?: string; ref?: string; status?: string | null } | null;
      if (data?.type === "ee-payment") apply(data);
    };
    let channel: BroadcastChannel | null = null;
    try {
      channel = new BroadcastChannel("ee-payment");
      channel.onmessage = (event) => apply(event.data as { ref?: string; status?: string | null });
    } catch {
      channel = null;
    }
    window.addEventListener("storage", onStorage);
    window.addEventListener("message", onMessage);
    return () => {
      window.removeEventListener("storage", onStorage);
      window.removeEventListener("message", onMessage);
      channel?.close();
    };
  }, [reference, router]);

  return null;
}
