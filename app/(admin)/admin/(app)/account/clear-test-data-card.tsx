"use client";

import { useActionState } from "react";
import { btn, field } from "../../_components/ui";
import { clearTestDataAction, type ClearTestDataState } from "./actions";

/** Owner-only, env-gated wipe UI. Hidden unless the server opts in with ALLOW_DEV_RESET. */
export function ClearTestDataCard() {
  const [state, action, pending] = useActionState<ClearTestDataState, FormData>(clearTestDataAction, {});
  return (
    <div className="flex flex-col gap-3 p-5 text-sm text-zinc-700">
      <p className="m-0 text-zinc-600">
        Removes bookings, payments, invoices, partners, introducers, drivers, applications, concierge chats, newsletter
        contacts, and add-on stock. Keeps admin sign-ins, vehicles, settings, email templates, and terms.
      </p>
      <form action={action} className="flex flex-col gap-3">
        <label className="text-[13px] text-zinc-700">
          Type <span className="font-mono font-semibold">CLEAR-TEST-DATA</span> to confirm
          <input name="confirm" type="text" required autoComplete="off" className={`${field} mt-1 h-10 w-full max-w-sm`} />
        </label>
        <button type="submit" disabled={pending} className={`${btn.base} ${btn.danger} ${btn.md} disabled:opacity-60`}>
          {pending ? "Clearing…" : "Clear operational data"}
        </button>
      </form>
      {state.ok ? (
        <p role="status" className="m-0 text-emerald-800">
          Cleared {state.cleared ?? 0} rows. Admin lists should show zero operational records.
        </p>
      ) : null}
      {state.error ? (
        <p role="alert" className="m-0 text-red-800">
          {state.error}
        </p>
      ) : null}
    </div>
  );
}
