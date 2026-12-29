"use client";

import { useEffect, useId, useState } from "react";
import { DateTimeField, type DateTimeCopy } from "@/components/date-time-field";
import { amsterdamWall, isBeforeLead, MIN_PICKUP_LEAD_MINUTES } from "@/lib/time/amsterdam";

/** The words the prompt needs (the chat's own, the picker's from the booking bar). */
export type DatePromptCopy = {
  /** "Pick-up date and time" */
  label: string;
  use: string;
  picker: DateTimeCopy;
};

/**
 * A question about a date and time, answered in the chat with the booking bar's own calendar and time picker (already open)
 * instead of typing. Pressing Done in the calendar, or the button under it, hands the choice back as "YYYY-MM-DDTHH:mm"
 * (Netherlands time).
 */
export function DatePrompt({
  locale,
  copy,
  onChoose,
  leadMinutes = MIN_PICKUP_LEAD_MINUTES,
  leadNotice,
  onOpen,
}: {
  locale: string;
  copy: DatePromptCopy;
  onChoose: (value: string) => void;
  /** Minutes of notice from booking rules. The calendar blocks anything sooner. */
  leadMinutes?: number;
  /** Footer sentence, already filled with that notice (Netherlands time). */
  leadNotice?: string;
  /** Called when the calendar card opens, so the chat can scroll the controls into view. */
  onOpen?: () => void;
}) {
  const id = useId();
  const [value, setValue] = useState("");
  useEffect(() => {
    onOpen?.();
  }, [onOpen]);
  const tooSoon = Boolean(value) && isBeforeLead(value, amsterdamWall(), leadMinutes);
  const confirm = (next: string) => {
    if (!next || isBeforeLead(next, amsterdamWall(), leadMinutes)) return;
    onChoose(next);
  };
  return (
    <section aria-labelledby={`${id}-label`} className="mt-3 box-border w-full rounded-2xl border border-ink-600 bg-ink-850 p-3.5">
      <label id={`${id}-label`} htmlFor={id} className="mb-2 block text-[12px] text-ink-300">
        {copy.label}
      </label>
      <div className="concierge-datetime rounded-xl border border-solid border-slate-300 bg-white px-3.5 py-2">
        <DateTimeField
          id={id}
          locale={locale}
          copy={copy.picker}
          tone="light"
          size="md"
          variant="chat"
          className="border-0 bg-transparent text-slate-900 shadow-none outline-none ring-0 placeholder:text-slate-400"
          defaultOpen
          leadMinutes={leadMinutes}
          leadError={leadNotice}
          footerNote={leadNotice}
          onValueChange={setValue}
          onDone={confirm}
        />
      </div>
      <button
        type="button"
        disabled={!value || tooSoon}
        onClick={() => confirm(value)}
        className="mt-3 cursor-pointer rounded-xl border-0 bg-white px-4 py-2 text-[13px] font-semibold text-ink-950 transition-opacity hover:opacity-90 disabled:cursor-default disabled:opacity-40"
      >
        {copy.use}
      </button>
    </section>
  );
}
