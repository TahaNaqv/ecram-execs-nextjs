"use client";

import { logout } from "@/lib/corporate/account-actions";
import { ghostClass } from "./corporate-styles";
import { clearCorporateBookingState } from "./booking/clear-corporate-draft";

export function PortalSignOut({ locale, label }: { locale: string; label: string }) {
  return (
    <form
      action={logout}
      className="pb-3"
      onSubmit={() => {
        clearCorporateBookingState();
      }}
    >
      <input type="hidden" name="locale" value={locale} />
      <button type="submit" className={ghostClass}>
        {label}
      </button>
    </form>
  );
}
