"use client";

import { useState } from "react";
import { reportDiscrepancy } from "../../actions";

export function DiscrepancyModal({ invoiceId }: { invoiceId: string }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)} className="h-11 w-full rounded-lg border border-[#000f4d] text-sm font-medium text-[#000f4d]">
        Report Discrepancy
      </button>
      {open ? (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#000f4d]/40 p-4" role="dialog" aria-modal="true" aria-labelledby="discrepancy-title">
          <form action={reportDiscrepancy} className="w-full max-w-md rounded-2xl bg-white p-5 shadow-xl">
            <h2 id="discrepancy-title" className="font-display text-xl text-[#000f4d]">Report a discrepancy</h2>
            <p className="mt-2 text-sm text-[#556080]">Tell us what looks wrong. Auto-release pauses until an admin reviews the note.</p>
            <input type="hidden" name="id" value={invoiceId} />
            <textarea name="note" required minLength={10} maxLength={1000} rows={4} className="mt-4 w-full rounded-lg border border-[#d7dae2] p-2 text-sm" />
            <div className="mt-4 flex justify-end gap-2">
              <button type="button" onClick={() => setOpen(false)} className="h-10 rounded-lg px-3 text-sm">Cancel</button>
              <button className="h-10 rounded-lg bg-[#000f4d] px-3 text-sm font-medium text-white">Submit note</button>
            </div>
          </form>
        </div>
      ) : null}
    </>
  );
}
