const TONE = {
  PAID: "bg-emerald-50 text-emerald-700 ring-emerald-200",
  PARTIAL: "bg-amber-50 text-amber-900 ring-amber-200",
  UNPAID: "bg-amber-100 text-amber-900 ring-amber-200",
  OPEN: "bg-amber-100 text-amber-900 ring-amber-200",
} as const;

export type PaymentStanding = keyof typeof TONE;

const LABEL: Record<PaymentStanding, string> = {
  PAID: "PAID",
  PARTIAL: "PART PAID",
  UNPAID: "PENDING",
  OPEN: "PENDING",
};

/**
 * The badge the bookings list and the booking page share.
 * Confirmed standings (PAID / PARTIAL / UNPAID) win; an explicit unpaid/waiting flag
 * still overrides a stale OPEN so New bookings without receipts show Pending, not Paid.
 */
export function paymentStanding(stored: string | null | undefined, paid = false, unpaid = false): PaymentStanding {
  const status = stored?.trim().toUpperCase();
  if (status === "PAID" || status === "PARTIAL") return status;
  if (unpaid) return "UNPAID";
  if (status === "UNPAID") return "UNPAID";
  if (status) return "OPEN";
  if (paid) return "PAID";
  return "OPEN";
}

export function PaymentStatusBadge({ status, title, size = "sm", label }: { status: string; title?: string; size?: "sm" | "md"; label?: string }) {
  const key = paymentStanding(status);
  const cls = size === "md" ? "px-2.5 py-0.5 text-xs" : "px-2 py-0.5 text-[11px]";
  return (
    <span title={title} className={`inline-flex shrink-0 items-center whitespace-nowrap rounded-full font-semibold ring-1 ring-inset ${cls} ${TONE[key]}`}>
      {label ?? LABEL[key]}
    </span>
  );
}
