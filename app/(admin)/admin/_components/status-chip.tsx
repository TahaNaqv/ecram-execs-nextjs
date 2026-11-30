import { STATUS_DOT, STATUS_STYLE } from "@/lib/admin/format";
import type { RequestStatus } from "@/lib/quotes/constants";

/**
 * Presentational status pill. Safe for Client Components: takes a resolved label, never loads the dictionary.
 */
export function StatusChip({
  status,
  label,
  size = "sm",
}: {
  status: RequestStatus;
  label: string;
  size?: "sm" | "md";
}) {
  return (
    <span
      className={`inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full font-medium ring-1 ring-inset ${
        size === "md" ? "px-2.5 py-1 text-xs" : "px-2 py-0.5 text-xs"
      } ${STATUS_STYLE[status]}`}
    >
      <span aria-hidden="true" className={`size-1.5 rounded-full ${STATUS_DOT[status]}`} />
      {label}
    </span>
  );
}
