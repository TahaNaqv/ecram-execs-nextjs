"use client";

import { useState } from "react";
import { composeDialPhone, localPhoneDigits, splitDialPhone } from "@/lib/phone";
import { COUNTRY_CODES } from "@/lib/quotes/constants";

const countryField =
  "w-[6.75rem] shrink-0 cursor-pointer border-0 border-r border-zinc-200 bg-transparent px-2 text-xs font-mono text-zinc-700 outline-none";
const phoneField =
  "box-border min-w-0 max-w-full flex-1 border-0 bg-transparent px-3 font-mono text-sm text-zinc-900 outline-none [text-overflow:clip]";

export function AdminPhoneField({
  name = "phone",
  stored = "",
  required = false,
  invalid = false,
  rounded = "lg",
  placeholder = "612345678",
  output = "e164",
  onValueChange,
}: {
  name?: string;
  stored?: string;
  required?: boolean;
  invalid?: boolean;
  rounded?: "lg" | "xl";
  placeholder?: string;
  output?: "e164" | "national";
  onValueChange?: (e164: string) => void;
}) {
  const initial = splitDialPhone(stored);
  const [dialCode, setDialCode] = useState(initial.dialCode);
  const [local, setLocal] = useState(initial.local);
  const e164 = composeDialPhone(dialCode, local);

  const publish = (nextDial: string, nextLocal: string) => {
    const next = composeDialPhone(nextDial, nextLocal);
    onValueChange?.(next);
  };

  return (
    <div className={`flex h-10 min-w-0 w-full overflow-hidden border bg-white focus-within:ring-2 focus-within:ring-black/5 ${rounded === "xl" ? "rounded-xl" : "rounded-lg"} ${invalid ? "border-red-500" : "border-zinc-200"}`}>
      <input type="hidden" name={name} value={output === "national" ? local : e164} />
      {output === "national" ? <input type="hidden" name="phoneCountry" value={dialCode.replace(/^\+/, "")} /> : null}
      <select
        name={`${name}Country`}
        aria-label="Country code"
        value={dialCode}
        onChange={(event) => {
          const nextDial = event.target.value;
          const nextLocal = localPhoneDigits(local, nextDial);
          setDialCode(nextDial);
          setLocal(nextLocal);
          publish(nextDial, nextLocal);
        }}
        className={countryField}
      >
        {COUNTRY_CODES.map(([code, iso]) => (
          <option key={code} value={`+${code}`}>{iso} +{code}</option>
        ))}
      </select>
      <input
        type="text"
        inputMode="numeric"
        pattern="[0-9]*"
        autoComplete="tel-national"
        spellCheck={false}
        required={required}
        maxLength={40}
        placeholder={placeholder}
        value={local}
        aria-invalid={invalid || undefined}
        onChange={(event) => {
          const nextLocal = localPhoneDigits(event.target.value, dialCode);
          setLocal(nextLocal);
          publish(dialCode, nextLocal);
        }}
        className={phoneField}
      />
    </div>
  );
}
