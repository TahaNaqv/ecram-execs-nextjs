"use client";

import { useEffect, useId, useRef, useState } from "react";
import { pdfFileIssue } from "@/lib/validation/partner-fields";
import { btn } from "./ui";

function formatPdfSize(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) {
    const kb = bytes / 1024;
    return `${kb < 10 ? kb.toFixed(1) : Math.round(kb)} KB`;
  }
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function PdfFileInput({
  name,
  onIssue,
  error: externalError,
  hasExisting = false,
  disabled = false,
  buttonLabel,
  onFile,
}: {
  name: string;
  required?: boolean;
  className?: string;
  onIssue?: (message: string) => void;
  error?: string;
  /** An agreement is already stored, so the idle button offers to replace it. */
  hasExisting?: boolean;
  disabled?: boolean;
  buttonLabel?: string;
  /** Called with a validated PDF as soon as it is chosen. */
  onFile?: (file: File) => void;
}) {
  const inputId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<{ name: string; size: number } | null>(null);
  const [issue, setIssue] = useState("");
  const shownError = issue || externalError || "";

  useEffect(() => {
    const form = inputRef.current?.form;
    if (!form) return;
    const onReset = () => {
      setFile(null);
      setIssue("");
      onIssue?.("");
    };
    form.addEventListener("reset", onReset);
    return () => form.removeEventListener("reset", onReset);
  }, [onIssue]);

  const clear = () => {
    if (inputRef.current) inputRef.current.value = "";
    setFile(null);
    setIssue("");
    onIssue?.("");
  };

  return (
    <span className="flex min-w-0 flex-col gap-1.5">
      <span className="flex min-w-0 flex-wrap items-center gap-2">
        <input
          ref={inputRef}
          id={inputId}
          name={name}
          type="file"
          accept="application/pdf"
          className="hidden"
          tabIndex={-1}
          aria-hidden="true"
          onChange={async (event) => {
            const input = event.currentTarget;
            const next = input.files?.[0];
            if (!next) {
              setFile(null);
              setIssue("");
              onIssue?.("");
              return;
            }
            const problem = await pdfFileIssue(next);
            if (problem) {
              input.value = "";
              setFile(null);
              setIssue(problem);
              onIssue?.(problem);
              return;
            }
            setFile({ name: next.name, size: next.size });
            setIssue("");
            onIssue?.("");
            onFile?.(next);
          }}
        />
        <button
          type="button"
          disabled={disabled}
          onClick={() => inputRef.current?.click()}
          className={`${btn.base} ${btn.secondary} ${btn.md} disabled:opacity-50`}
          aria-invalid={Boolean(shownError) || undefined}
          aria-describedby={shownError ? `${inputId}-error` : undefined}
        >
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
            <path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z" />
            <path d="M14 3v5h5" />
            <path d="M12 17V11" />
            <path d="M9.5 13.5 12 11l2.5 2.5" />
          </svg>
          {buttonLabel ?? (file || hasExisting ? "Replace PDF" : "Upload PDF")}
        </button>
        {file ? (
          <span className="inline-flex max-w-full items-center gap-1.5 rounded-full border border-zinc-200 bg-zinc-50 px-2.5 py-1 text-[12px] text-zinc-800">
            <span className="min-w-0 truncate">{file.name} ({formatPdfSize(file.size)})</span>
            <button
              type="button"
              aria-label={`Remove ${file.name}`}
              onClick={clear}
              className="grid size-4 shrink-0 cursor-pointer place-items-center rounded-full border-0 bg-transparent p-0 text-zinc-500 hover:bg-zinc-200 hover:text-zinc-950"
            >
              ×
            </button>
          </span>
        ) : (
          <span className="text-[12px] text-zinc-500">No PDF selected (max 10 MB)</span>
        )}
      </span>
      {shownError ? (
        <span id={`${inputId}-error`} className="text-xs text-red-600">
          {shownError}
        </span>
      ) : null}
    </span>
  );
}
