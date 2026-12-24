"use client";

import { useEffect, useState } from "react";

export function ReviewCountdown({ deadline }: { deadline: string }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);
  const left = Math.max(0, new Date(deadline).getTime() - now);
  const hours = Math.floor(left / 3_600_000);
  const minutes = Math.floor((left % 3_600_000) / 60_000);
  const seconds = Math.floor((left % 60_000) / 1000);
  return (
    <p className="m-0 font-sans text-[13px] tracking-[0.08em] text-[#d4bc7d] uppercase">
      Review window: {hours}h {minutes}m {seconds}s remaining
    </p>
  );
}
