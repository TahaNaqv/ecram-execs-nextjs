"use client";

import { useState, type ReactNode } from "react";
import { MAX_BAGS, MAX_PASSENGERS, MAX_SMALL_BAGS } from "./booking/trip";
import type { BookingCopy } from "./booking/copy";

export type GuestsPickerValue = { passengers: number; bags: number; small: number };

const clamp = (n: number, min: number, max: number) =>
  Number.isInteger(n) ? Math.min(max, Math.max(min, n)) : min;

function Stepper({
  value,
  label,
  min,
  max,
  less,
  more,
  disabled,
  onChange,
}: {
  value: number;
  label: string;
  min: number;
  max: number;
  less: string;
  more: string;
  disabled: boolean;
  onChange: (n: number) => void;
}) {
  const button =
    "grid size-8 shrink-0 cursor-pointer place-items-center rounded-full border border-solid border-[#c5d0e6] bg-white text-[16px] leading-none text-[#10224f] hover:border-[#10224f] disabled:cursor-default disabled:border-[#e4e8f2] disabled:text-[#b7c0d4]";
  return (
    <span className="flex shrink-0 items-center gap-1.5">
      <button type="button" aria-label={less} disabled={disabled || value <= min} onClick={() => onChange(value - 1)} className={button}>
        −
      </button>
      <span className="box-border inline-flex h-8 w-9 max-w-9 shrink-0 items-center justify-center overflow-hidden rounded-lg border border-solid border-[#c5d0e6] bg-white [color-scheme:light]">
        <input
          type="number"
          inputMode="numeric"
          size={2}
          min={min}
          max={max}
          aria-label={label}
          disabled={disabled}
          value={value}
          onChange={(e) => {
            const raw = e.target.value;
            if (raw === "") return;
            const n = Number(raw);
            if (!Number.isInteger(n)) return;
            onChange(clamp(n, min, max));
          }}
          className="w-full min-w-0 max-w-full appearance-none border-0 bg-transparent p-0 text-center text-[15px] font-semibold leading-none text-[#10224f] tabular-nums outline-none [-moz-appearance:textfield] disabled:text-[#10224f] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
        />
      </span>
      <button type="button" aria-label={more} disabled={disabled || value >= max} onClick={() => onChange(value + 1)} className={button}>
        +
      </button>
    </span>
  );
}

function Row({ title, hint, children }: { title: string; hint: string; children: ReactNode }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1 py-2">
      <span className="flex min-w-0 flex-1 flex-col">
        <strong className="text-xs font-semibold sm:text-sm">{title}</strong>
        <small className="text-[11px] leading-tight text-ink-600">{hint}</small>
      </span>
      {children}
    </div>
  );
}

/** Inline guests and luggage card for the concierge, using the same counts as the booking-bar picker. */
export function ConciergeGuestsCard({
  value,
  copy,
  locked,
  disabled,
  onDone,
}: {
  value: GuestsPickerValue;
  copy: BookingCopy;
  locked: boolean;
  disabled: boolean;
  onDone: (next: GuestsPickerValue) => void;
}) {
  const [pax, setPax] = useState(() => clamp(value.passengers, 1, MAX_PASSENGERS));
  const [bags, setBags] = useState(() => clamp(value.bags, 0, MAX_BAGS));
  const [small, setSmall] = useState(() => clamp(value.small, 0, MAX_SMALL_BAGS));
  const frozen = locked || disabled;
  const shown = locked
    ? {
        passengers: clamp(value.passengers, 1, MAX_PASSENGERS),
        bags: clamp(value.bags, 0, MAX_BAGS),
        small: clamp(value.small, 0, MAX_SMALL_BAGS),
      }
    : { passengers: pax, bags, small };

  return (
    <div
      role="group"
      aria-label={copy.guestsDialog}
      data-guests-picker={locked ? "locked" : "open"}
      className="box-border w-full min-w-0 max-w-full rounded-xl border border-solid border-ink-300 bg-white px-3 py-3 font-sans text-ink-950 shadow-sm [color-scheme:light]"
    >
      <Row title={copy.passengers} hint={copy.passengersHint}>
        <Stepper
          value={shown.passengers}
          label={copy.passengers}
          min={1}
          max={MAX_PASSENGERS}
          less={copy.fewerPassengers}
          more={copy.morePassengers}
          disabled={frozen}
          onChange={setPax}
        />
      </Row>
      <Row title={copy.suitcases} hint={copy.suitcasesHint}>
        <Stepper
          value={shown.bags}
          label={copy.suitcases}
          min={0}
          max={MAX_BAGS}
          less={copy.fewerSuitcases}
          more={copy.moreSuitcases}
          disabled={frozen}
          onChange={setBags}
        />
      </Row>
      <Row title={copy.smallBags} hint={copy.smallBagsHint}>
        <Stepper
          value={shown.small}
          label={copy.smallBags}
          min={0}
          max={MAX_SMALL_BAGS}
          less={copy.fewerSmallBags}
          more={copy.moreSmallBags}
          disabled={frozen}
          onChange={setSmall}
        />
      </Row>
      <p className="m-0 mt-1 text-[11px] leading-snug text-ink-600">{copy.partyHint}</p>
      <button
        type="button"
        disabled={frozen}
        onClick={() => onDone(shown)}
        className="guests-done-btn mt-2 h-10 w-full cursor-pointer rounded-lg border-0 bg-ink-950 text-[13px] font-semibold text-white hover:bg-ink-800 disabled:cursor-default disabled:opacity-60"
      >
        {copy.done}
      </button>
    </div>
  );
}
