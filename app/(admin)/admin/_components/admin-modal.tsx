"use client";

import { useEffect } from "react";
import { lockScroll, unlockScroll } from "@/lib/ui/scroll-lock";
import { XIcon } from "./icons";

export function AdminModal({
  isOpen,
  onClose,
  title,
  subtitle,
  children,
  size = "md",
  scroll = false,
  footer,
}: {
  isOpen: boolean;
  onClose: () => void;
  title: string;
  subtitle?: string;
  children: React.ReactNode;
  /** `lg` fits a wide table. Existing dialogs stay `md`. */
  size?: "md" | "lg";
  /** Pin the header and close button, and scroll the body. */
  scroll?: boolean;
  footer?: React.ReactNode;
}) {
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    if (isOpen) {
      lockScroll();
      window.addEventListener("keydown", handleKeyDown);
    }
    return () => {
      if (isOpen) unlockScroll();
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  const width = size === "lg" ? "max-w-3xl" : "max-w-lg";

  if (scroll) {
    return (
      <div className="fixed inset-0 z-50 flex items-center justify-center p-4 sm:p-6">
        <div className="fixed inset-0 animate-fade-in bg-zinc-950/40 backdrop-blur-xs" onClick={onClose} />
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="admin-modal-title"
          className={`relative z-10 flex max-h-[calc(100dvh-2rem)] w-full ${width} flex-col overflow-hidden rounded-xl bg-white shadow-2xl`}
        >
          <div className="flex shrink-0 items-center justify-between gap-3 border-b border-zinc-200 bg-zinc-50/50 px-5 py-3.5 sm:px-6">
            <div className="min-w-0">
              <h2 id="admin-modal-title" className="truncate text-sm font-bold text-zinc-950">{title}</h2>
              {subtitle ? <p className="mt-0.5 truncate text-xs text-zinc-500">{subtitle}</p> : null}
            </div>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close"
              className="grid size-8 shrink-0 place-items-center rounded-lg text-xl leading-none text-zinc-500 transition-colors hover:bg-zinc-100 hover:text-zinc-950"
            >
              <span aria-hidden="true">×</span>
            </button>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-5 py-4 sm:px-6 sm:py-5">{children}</div>
          {footer ? <div className="shrink-0 border-t border-zinc-100 px-5 py-3 sm:px-6">{footer}</div> : null}
        </div>
      </div>
    );
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 overflow-y-auto">
      {/* Backdrop */}
      <div
        className="fixed inset-0 bg-zinc-950/40 backdrop-blur-xs transition-opacity animate-fade-in"
        onClick={onClose}
      />

      {/* Modal Dialog */}
      <div className={`relative z-10 w-full ${width} transform overflow-hidden rounded-xl bg-white shadow-2xl transition-all`}>
        <div className="flex items-center justify-between px-6 py-4 border-b border-zinc-200 bg-zinc-50/50">
          <div>
            <h2 className="text-sm font-bold text-zinc-950">{title}</h2>
            {subtitle && <p className="text-xs text-zinc-500 mt-0.5">{subtitle}</p>}
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="rounded-lg p-1.5 text-zinc-400 hover:text-zinc-950 hover:bg-zinc-100 transition-colors"
          >
            <XIcon size={18} />
          </button>
        </div>

        <div className="p-6 space-y-4">{children}</div>
      </div>
    </div>
  );
}