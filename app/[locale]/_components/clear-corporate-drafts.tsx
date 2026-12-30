"use client";

import { useEffect } from "react";
import { clearCorporateBookingState, resumeCorporateBookingWrites } from "./booking/clear-corporate-draft";

/** A new or returning sign-in must not restore the previous tab's unfinished booking. */
export function ClearCorporateDrafts() {
  useEffect(() => {
    clearCorporateBookingState();
    resumeCorporateBookingWrites();
  }, []);
  return null;
}
