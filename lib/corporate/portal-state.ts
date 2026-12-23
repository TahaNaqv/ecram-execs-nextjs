import type { QuoteField } from "@/lib/quotes/validation";

/** What the portal's forms get back from their Server Actions. */
export type PortalState =
  | { status: "idle" }
  | { status: "error"; message: string; fieldErrors: Partial<Record<QuoteField | "message" | "reason" | "poCostCentreRef", string>>; values: Record<string, string> }
  | { status: "ok"; notice: string }
  /** The booking was saved. The browser opens its page; the action itself does not redirect. */
  | { status: "sent"; href: string; payUrl?: string }
  // The sign-in ended while the form was open
  | { status: "locked"; message: string };
