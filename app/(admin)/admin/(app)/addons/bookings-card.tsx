"use client";

import Link from "next/link";
import { pickupParts } from "@/lib/admin/format";
import type { RequestStatus } from "@/lib/quotes/constants";
import { LIST_PAGE_SIZE, PaginatedList } from "../../_components/list-pagination";
import { StatusChip } from "../../_components/status-chip";
import { Card } from "../../_components/ui";

export type BookingRow = {
  id: string;
  reference: string;
  name: string;
  entity: string | null;
  email: string;
  passengerName: string | null;
  pickupAt: string | null;
  status: RequestStatus;
  detail: string | null;
  missing: boolean;
  past: boolean;
  extraKeys: string[];
};

/** Close protection / add-on booking lists: 10 rows per page with footer controls. */
export function BookingsCard({
  title,
  description,
  empty,
  rows,
  statusLabels,
  embedded = false,
}: {
  title: string;
  description: string;
  empty: string;
  rows: BookingRow[];
  /** Resolved on the server so this client card never imports the dictionary / next/headers. */
  statusLabels: Record<RequestStatus, string>;
  /** Inside the add-ons tab card: no outer box of its own. */
  embedded?: boolean;
}) {
  const body = (
    <>
      <header className="flex items-start justify-between gap-4 border-b border-zinc-100 px-5 py-4">
        <div>
          <h2 className="text-sm font-semibold text-zinc-950">{title}</h2>
          <p className="mt-0.5 text-xs text-zinc-500">{description}</p>
        </div>
        <span className="rounded-full bg-zinc-100 px-2 py-0.5 text-xs font-medium tabular-nums text-zinc-700">
          {rows.length}
        </span>
      </header>
      {rows.length === 0 ? (
        <p className="m-0 px-5 py-6 text-sm text-zinc-500">{empty}</p>
      ) : (
        <PaginatedList items={rows} pageSize={LIST_PAGE_SIZE} noun={rows.length === 1 ? "booking" : "bookings"}>
          {(slice) => (
            <ul className="m-0 list-none divide-y divide-zinc-100 p-0">
              {slice.map((b) => {
                const pickup = b.pickupAt ? pickupParts(b.pickupAt) : null;
                return (
                  <li key={b.id}>
                    <Link href={`/admin/requests/${b.id}`} title="Open the booking" className="group flex flex-wrap items-center gap-x-4 gap-y-1 px-5 py-3 text-sm hover:bg-zinc-50">
                      <span className={`w-48 shrink-0 whitespace-nowrap tabular-nums ${b.past ? "text-zinc-400" : "text-zinc-900"}`}>
                        {pickup ? `${pickup.date} · ${pickup.time}` : "No date"}
                        {b.past ? <span className="ml-2 rounded-full bg-zinc-100 px-1.5 py-px text-[10px] font-medium text-zinc-500">Past</span> : null}
                      </span>
                      <span className="min-w-0 flex-1 truncate">
                        <span className="font-medium text-zinc-950">{b.entity || b.name}</span>
                        <span className="ml-2 font-mono text-[11px] text-zinc-400">{b.reference}</span>
                      </span>
                      {b.detail !== null ? <span className={`text-[13px] ${b.missing ? "font-medium text-red-700" : "text-zinc-600"}`}>{b.detail}</span> : null}
                      <StatusChip status={b.status} label={statusLabels[b.status]} />
                      <span aria-hidden="true" className="text-zinc-300 group-hover:text-zinc-900">
                        →
                      </span>
                    </Link>
                  </li>
                );
              })}
            </ul>
          )}
        </PaginatedList>
      )}
    </>
  );
  if (embedded) return body;
  return <Card className="mt-6 overflow-hidden">{body}</Card>;
}
