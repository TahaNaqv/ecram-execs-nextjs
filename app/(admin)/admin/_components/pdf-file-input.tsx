"use client";

import { useState } from "react";
import { pdfFileIssue } from "@/lib/validation/partner-fields";

export function PdfFileInput({
  name,
  required,
  className,
  onIssue,
}: {
  name: string;
  required?: boolean;
  className?: string;
  onIssue?: (message: string) => void;
}) {
  const [error, setError] = useState("");
  return (
    <span className="flex min-w-0 flex-col gap-1">
      <input
        name={name}
        type="file"
        accept="application/pdf"
        required={required}
        className={className}
        aria-invalid={Boolean(error)}
        onChange={async (event) => {
          const input = event.currentTarget;
          const file = input.files?.[0];
          if (!file) {
            setError("");
            onIssue?.("");
            return;
          }
          const issue = await pdfFileIssue(file);
          if (issue) {
            input.value = "";
            setError(issue);
            onIssue?.(issue);
            return;
          }
          setError("");
          onIssue?.("");
        }}
      />
      {error ? <span className="text-xs text-red-600">{error}</span> : null}
    </span>
  );
}
