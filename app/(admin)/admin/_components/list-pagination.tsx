"use client";

import { useEffect, useMemo, useState, type ReactNode } from "react";

export const LIST_PAGE_SIZE = 10;

function pageWindow(page: number, pages: number): (number | null)[] {
  const shown = [...new Set([1, page - 1, page, page + 1, pages].filter((n) => n >= 1 && n <= pages))].sort((a, b) => a - b);
  return shown.flatMap((n, i) => (i > 0 && n - shown[i - 1]! > 1 ? [null, n] : [n]));
}

/** Footer for any admin list: Showing X–Y of Z, Previous / Next, and page numbers. Hidden when total ≤ page size, unless `always` is set. */
export function ListPagination({
  page,
  pages,
  from,
  to,
  total,
  onPage,
  pageSize = LIST_PAGE_SIZE,
  noun = "records",
  always = false,
}: {
  page: number;
  pages: number;
  from: number;
  to: number;
  total: number;
  onPage: (page: number) => void;
  pageSize?: number;
  noun?: string;
  /** Show the footer even when everything fits on one page. */
  always?: boolean;
}) {
  if (total === 0 || (!always && total <= pageSize)) return null;
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 border-t border-zinc-100 px-4 py-3 text-xs text-zinc-600 sm:px-5">
      <p className="m-0">
        Showing <span className="font-medium tabular-nums text-zinc-900">{from}–{to}</span> of{" "}
        <span className="font-medium tabular-nums text-zinc-900">{total}</span> {noun}
      </p>
      <nav className="flex items-center gap-1" aria-label="Pagination">
        <button
          type="button"
          onClick={() => onPage(page - 1)}
          disabled={page <= 1}
          className="rounded-lg px-2.5 py-1.5 font-medium ring-1 ring-inset ring-zinc-200 text-zinc-800 hover:bg-zinc-50 disabled:cursor-not-allowed disabled:opacity-40"
        >
          Previous
        </button>
        {pageWindow(page, pages).map((n, i) =>
          n === null ? (
            <span key={`gap-${i}`} aria-hidden="true" className="px-1 text-zinc-400">
              …
            </span>
          ) : (
            <button
              key={n}
              type="button"
              onClick={() => onPage(n)}
              aria-current={n === page ? "page" : undefined}
              className={`min-w-8 rounded-lg px-2.5 py-1.5 text-center font-medium tabular-nums ring-1 ring-inset ${
                n === page ? "bg-zinc-950 text-white ring-zinc-950" : "text-zinc-800 ring-zinc-200 hover:bg-zinc-50"
              }`}
            >
              {n}
            </button>
          ),
        )}
        <button
          type="button"
          onClick={() => onPage(page + 1)}
          disabled={page >= pages}
          className="rounded-lg px-2.5 py-1.5 font-medium ring-1 ring-inset ring-zinc-200 text-zinc-800 hover:bg-zinc-50 disabled:cursor-not-allowed disabled:opacity-40"
        >
          Next
        </button>
      </nav>
    </div>
  );
}

/** Slice `items` into pages of 10 and expose the current page for a footer. */
export function useListPage<T>(items: readonly T[], pageSize = LIST_PAGE_SIZE) {
  const [page, setPage] = useState(1);
  const total = items.length;
  const pages = Math.max(1, Math.ceil(total / pageSize) || 1);
  useEffect(() => {
    setPage((current) => Math.min(Math.max(1, current), pages));
  }, [pages]);
  const safePage = Math.min(Math.max(1, page), pages);
  const slice = useMemo(() => items.slice((safePage - 1) * pageSize, safePage * pageSize), [items, safePage, pageSize]);
  const from = total === 0 ? 0 : (safePage - 1) * pageSize + 1;
  const to = Math.min(total, safePage * pageSize);
  return { page: safePage, pages, from, to, total, slice, setPage };
}

export function PaginatedList<T>({
  items,
  pageSize = LIST_PAGE_SIZE,
  noun,
  always = false,
  children,
}: {
  items: readonly T[];
  pageSize?: number;
  noun?: string;
  always?: boolean;
  children: (slice: T[]) => ReactNode;
}) {
  const { page, pages, from, to, total, slice, setPage } = useListPage(items, pageSize);
  return (
    <>
      {children(slice)}
      <ListPagination page={page} pages={pages} from={from} to={to} total={total} onPage={setPage} pageSize={pageSize} noun={noun} always={always} />
    </>
  );
}
