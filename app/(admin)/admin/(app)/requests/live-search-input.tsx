"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, type ComponentProps } from "react";

/**
 * The requests search box. Typing shows matching requests after a short pause, without pressing Enter (Enter and the
 * Search button still work, and are the way it works without JavaScript). The status tab, the stream and the extras
 * filter in use are kept.
 */
export function LiveSearchInput({ status, queue, extra, ...props }: ComponentProps<"input"> & { status?: string; queue?: string; extra?: string }) {
  const router = useRouter();
  const timer = useRef<number | undefined>(undefined);
  // The pause is longer than a click on a status tab takes, so the timer must read the tab in use when it fires
  const current = useRef({ status, queue, extra });
  useEffect(() => {
    current.current = { status, queue, extra };
  }, [status, queue, extra]);
  useEffect(() => () => window.clearTimeout(timer.current), []);

  return (
    <input
      {...props}
      name="q"
      type="search"
      onChange={(e) => {
        const value = e.target.value.trim();
        window.clearTimeout(timer.current);
        timer.current = window.setTimeout(() => {
          const sp = new URLSearchParams();
          const { status: tab, queue: stream, extra: extras } = current.current;
          if (tab) sp.set("status", tab);
          if (stream) sp.set("queue", stream);
          if (extras) sp.set("extra", extras);
          if (value) sp.set("q", value);
          router.replace(sp.size ? `/admin/requests?${sp}` : "/admin/requests", { scroll: false });
        }, 300);
      }}
    />
  );
}
