"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { ActionForm } from "../../_components/action-feedback";
import { PdfFileInput } from "../../_components/pdf-file-input";
import { btn } from "../../_components/ui";

export function ScheduleAUpload({ linkId }: { linkId: string }) {
  const router = useRouter();
  const [pdfError, setPdfError] = useState("");
  return (
    <ActionForm
      action={async (formData) => {
        if (pdfError) return { error: pdfError };
        const response = await fetch("/api/admin/introducers/schedule-a", { method: "POST", body: formData });
        const result = await response.json().catch(() => ({ error: "Schedule A could not be saved." })) as { error?: string };
        if (!response.ok) return { error: result.error ?? "Schedule A could not be saved." };
        router.refresh();
        return { ok: true };
      }}
      success="Schedule A saved."
      className="mt-2 flex flex-wrap items-center gap-2"
    >
      <input type="hidden" name="linkId" value={linkId} />
      <PdfFileInput name="scheduleA" className="text-xs" onIssue={setPdfError} />
      <button disabled={Boolean(pdfError)} className={`${btn.base} ${btn.secondary} ${btn.sm}`}>Upload</button>
    </ActionForm>
  );
}
