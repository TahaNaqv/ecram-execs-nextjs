"use client";

import { useState } from "react";
import { reportDiscrepancy } from "../../actions";
import { portalMuted, portalOutlineButton, portalPrimaryButton, portalSection, portalTextarea } from "../../styles";

export function DiscrepancyModal({ invoiceId }: { invoiceId: string }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)} className={portalOutlineButton}>
        Report Discrepancy
      </button>
      {open ? (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#0A1638]/70 p-4" role="dialog" aria-modal="true" aria-labelledby="discrepancy-title">
          <form action={reportDiscrepancy} className="w-full max-w-md border border-solid border-white/15 bg-[#0A1638] p-5 font-sans shadow-xl">
            <h2 id="discrepancy-title" className={portalSection}>Report a discrepancy</h2>
            <p className={`mt-2 ${portalMuted}`}>Tell us what looks wrong. Auto-release pauses until an admin reviews the note.</p>
            <input type="hidden" name="id" value={invoiceId} />
            <textarea name="note" required minLength={10} maxLength={1000} rows={4} className={`mt-4 ${portalTextarea}`} />
            <div className="mt-4 flex justify-end gap-2">
              <button type="button" onClick={() => setOpen(false)} className="h-10 cursor-pointer border-none bg-transparent px-3 font-sans text-[12px] font-semibold tracking-[0.16em] text-slate-300 uppercase">
                Cancel
              </button>
              <button className={`${portalPrimaryButton} w-auto`}>Submit note</button>
            </div>
          </form>
        </div>
      ) : null}
    </>
  );
}
