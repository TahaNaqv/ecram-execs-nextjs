"use client";

import { useState, type FocusEvent, type PointerEvent } from "react";

/** Keeps Chrome and Edge from writing saved credentials into a login field before the visitor interacts with it. */
export function useLoginAutofillLock() {
  const [locked, setLocked] = useState(true);
  const unlock = () => setLocked(false);
  return {
    readOnly: locked,
    onFocus: (_event: FocusEvent<HTMLInputElement>) => unlock(),
    onPointerDown: (_event: PointerEvent<HTMLInputElement>) => unlock(),
  };
}
