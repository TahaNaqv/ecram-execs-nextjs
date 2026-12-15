"use client";

import { useCallback, useEffect, useRef, useState, useTransition, type KeyboardEvent } from "react";
import { useRouter } from "next/navigation";
import { formatEur } from "@/lib/financials/ev-tax";
import { monthlyBalance, parseEuroInput, shiftMonth, type MonthBalanceStatus } from "@/lib/financials/month-balance";
import type { MonthCostRow } from "@/lib/financials/month-board";
import { saveVehicleMonthCost } from "./financials/month-actions";
import { EvFinancialsPanel, type EvFinancialCopy, type EvFinancialSeed } from "./ev-financials-panel";
import { btn, Card, field } from "../../_components/ui";

export type MonthCostCopy = {
  title: string;
  note: string;
  month: string;
  previous: string;
  next: string;
  vehicle: string;
  starting: string;
  startingHint: string;
  drivers: string;
  noDriver: string;
  driverCost: string;
  paid: string;
  nonePaid: string;
  paidCount: string;
  balance: string;
  toCover: string;
  breakEven: string;
  profit: string;
  save: string;
  saving: string;
  saved: string;
  saveFailed: string;
  invalidAmount: string;
  loadFailed: string;
  empty: string;
  opening: string;
  runningCosts: string;
  hideRunningCosts: string;
  edit: string;
  cancel: string;
  unsavedMonth: string;
  actions: string;
};

const statusClass: Record<MonthBalanceStatus, string> = {
  cost: "bg-red-50 text-red-700 ring-red-200",
  even: "bg-zinc-100 text-zinc-800 ring-zinc-200",
  profit: "bg-emerald-50 text-emerald-700 ring-emerald-200",
};

const statusLabel = (status: MonthBalanceStatus, copy: MonthCostCopy) =>
  status === "profit" ? copy.profit : status === "even" ? copy.breakEven : copy.toCover;

const inputEur = new Intl.NumberFormat("nl-NL", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

function amountText(value: number | null) {
  return value == null ? "" : inputEur.format(value);
}

function sameAmount(left: number | null, right: number | null) {
  if (left == null || right == null) return left == null && right == null;
  return Math.abs(left - right) < 0.001;
}

/** Negative amounts read as `-€ 5.000,00`. Zero stays `€ 0,00`. */
function signedEur(value: number) {
  if (value < 0) return `-${formatEur(Math.abs(value))}`;
  return formatEur(value);
}

function MonthRow({
  row,
  month,
  copy,
  evCopy,
  record,
  evLoadError,
  onEditingChange,
}: {
  row: MonthCostRow;
  month: string;
  copy: MonthCostCopy;
  evCopy: EvFinancialCopy;
  record: EvFinancialSeed | null;
  evLoadError: boolean;
  onEditingChange: (vehicleId: string, editing: boolean) => void;
}) {
  const router = useRouter();
  const savedStarting = amountText(row.startingOverride);
  const savedDriver = amountText(row.driverCost);
  const [editing, setEditing] = useState(false);
  const [starting, setStarting] = useState(savedStarting);
  const [driver, setDriver] = useState(savedDriver);
  const [draftStarting, setDraftStarting] = useState(row.startingOverride ?? row.fallbackStarting);
  const [draftDriver, setDraftDriver] = useState(row.driverCost ?? 0);
  const [startingError, setStartingError] = useState<string | null>(null);
  const [driverError, setDriverError] = useState<string | null>(null);
  const [statusNote, setStatusNote] = useState<string | null>(null);
  const [statusFailed, setStatusFailed] = useState(false);
  const [open, setOpen] = useState(false);
  const [pending, start] = useTransition();
  const inflight = useRef(false);
  const startingInput = useRef<HTMLInputElement>(null);

  useEffect(() => {
    onEditingChange(row.vehicleId, editing);
    return () => onEditingChange(row.vehicleId, false);
  }, [editing, onEditingChange, row.vehicleId]);

  useEffect(() => {
    if (editing) startingInput.current?.focus();
  }, [editing]);

  useEffect(() => {
    if (!editing) return;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [editing]);

  const live = monthlyBalance({
    startingCostEur: draftStarting,
    driverCostEur: draftDriver,
    paidRevenueEur: row.paidEur,
  });
  const shown = editing ? live : { balanceEur: row.balanceEur, status: row.status };

  const readAmount = (raw: string, empty: number) => {
    if (!raw.trim()) return empty;
    return parseEuroInput(raw);
  };

  const onStartingChange = (value: string) => {
    setStarting(value);
    setStartingError(null);
    const parsed = readAmount(value, row.fallbackStarting);
    if (parsed != null) setDraftStarting(parsed);
  };

  const onDriverChange = (value: string) => {
    setDriver(value);
    setDriverError(null);
    const parsed = readAmount(value, 0);
    if (parsed != null) setDraftDriver(parsed);
  };

  const blurStarting = () => {
    if (!starting.trim()) {
      setDraftStarting(row.fallbackStarting);
      setStartingError(null);
      return;
    }
    const parsed = parseEuroInput(starting);
    if (parsed == null) {
      setStartingError(copy.invalidAmount);
      return;
    }
    setStarting(amountText(parsed));
    setDraftStarting(parsed);
    setStartingError(null);
  };

  const blurDriver = () => {
    if (!driver.trim()) {
      setDraftDriver(0);
      setDriverError(null);
      return;
    }
    const parsed = parseEuroInput(driver);
    if (parsed == null) {
      setDriverError(copy.invalidAmount);
      return;
    }
    setDriver(amountText(parsed));
    setDraftDriver(parsed);
    setDriverError(null);
  };

  const cancel = () => {
    setStarting(savedStarting);
    setDriver(savedDriver);
    setDraftStarting(row.startingOverride ?? row.fallbackStarting);
    setDraftDriver(row.driverCost ?? 0);
    setStartingError(null);
    setDriverError(null);
    setStatusNote(null);
    setStatusFailed(false);
    setEditing(false);
  };

  const save = () => {
    if (inflight.current) return;
    const nextStarting = starting.trim() ? parseEuroInput(starting) : null;
    const nextDriver = driver.trim() ? parseEuroInput(driver) : null;
    const startingInvalid = Boolean(starting.trim()) && nextStarting == null;
    const driverInvalid = Boolean(driver.trim()) && nextDriver == null;
    if (startingInvalid || driverInvalid) {
      setStartingError(startingInvalid ? copy.invalidAmount : null);
      setDriverError(driverInvalid ? copy.invalidAmount : null);
      return;
    }
    if (sameAmount(nextStarting, row.startingOverride) && sameAmount(nextDriver, row.driverCost)) {
      setStartingError(null);
      setDriverError(null);
      setStatusNote(null);
      setEditing(false);
      return;
    }
    const startingToSave = nextStarting == null ? "" : amountText(nextStarting);
    const driverToSave = nextDriver == null ? "" : amountText(nextDriver);
    setStarting(startingToSave);
    setDriver(driverToSave);
    setDraftStarting(nextStarting ?? row.fallbackStarting);
    setDraftDriver(nextDriver ?? 0);
    setStartingError(null);
    setDriverError(null);
    setStatusNote(null);
    setStatusFailed(false);
    inflight.current = true;
    start(async () => {
      try {
        const result = await saveVehicleMonthCost({ vehicleId: row.vehicleId, month, startingCost: startingToSave, driverCost: driverToSave });
        if ("error" in result) {
          setStatusFailed(true);
          setStatusNote(result.error);
          return;
        }
        setStatusNote(copy.saved);
        setEditing(false);
        router.refresh();
      } finally {
        inflight.current = false;
      }
    });
  };

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Enter") {
      event.preventDefault();
      save();
    } else if (event.key === "Escape") {
      event.preventDefault();
      cancel();
    }
  };

  return (
    <>
      <tr className="border-t border-zinc-100 align-top">
        <td className="px-4 py-3">
          <span className="block font-medium text-zinc-950">{row.name}</span>
          {row.plate ? <span className="mt-0.5 block text-xs text-zinc-500">{row.plate}</span> : null}
          <button
            type="button"
            aria-expanded={open}
            onClick={() => setOpen((current) => !current)}
            className="mt-1 text-[11px] font-medium text-zinc-600 underline-offset-2 hover:text-zinc-950 hover:underline"
          >
            {open ? copy.hideRunningCosts : copy.runningCosts}
          </button>
        </td>
        <td className="px-4 py-3">
          {editing ? (
            <label className="block">
              <span className="sr-only">{copy.starting}</span>
              <input
                ref={startingInput}
                inputMode="decimal"
                value={starting}
                placeholder={amountText(row.fallbackStarting)}
                aria-invalid={startingError ? true : undefined}
                onChange={(event) => onStartingChange(event.target.value)}
                onBlur={blurStarting}
                onKeyDown={onKeyDown}
                className={`${field} h-8 w-32 tabular-nums`}
              />
              {startingError ? <span className="mt-1 block text-xs text-red-700" role="alert">{startingError}</span> : null}
            </label>
          ) : (
            <span className="block font-medium tabular-nums text-zinc-950">{formatEur(row.startingOverride ?? row.fallbackStarting)}</span>
          )}
        </td>
        <td className="px-4 py-3">
          <p className="m-0 text-xs text-zinc-600">
            {row.drivers.length > 0 ? row.drivers.join(", ") : <span className="text-zinc-400">{copy.noDriver}</span>}
          </p>
          {editing ? (
            <label className="mt-1 block">
              <span className="sr-only">{copy.driverCost}</span>
              <input
                inputMode="decimal"
                value={driver}
                placeholder="0,00"
                aria-invalid={driverError ? true : undefined}
                onChange={(event) => onDriverChange(event.target.value)}
                onBlur={blurDriver}
                onKeyDown={onKeyDown}
                className={`${field} h-8 w-32 tabular-nums`}
              />
              {driverError ? <span className="mt-1 block text-xs text-red-700" role="alert">{driverError}</span> : null}
            </label>
          ) : (
            <span className="mt-0.5 block font-medium tabular-nums text-zinc-950">{formatEur(row.driverCost ?? 0)}</span>
          )}
        </td>
        <td className="px-4 py-3 text-sm tabular-nums text-zinc-800">
          {row.paidCount === 0 ? (
            <span className="text-zinc-400">{formatEur(0)}</span>
          ) : (
            <span className="font-medium">{formatEur(row.paidEur)}</span>
          )}
          <span className="mt-0.5 block text-xs font-normal text-zinc-500">
            {row.paidCount === 0 ? copy.nonePaid : copy.paidCount.replace("{count}", String(row.paidCount))}
          </span>
        </td>
        <td className="px-4 py-3">
          <span className={`inline-flex flex-col rounded-lg px-2.5 py-1.5 text-sm font-semibold tabular-nums ring-1 ring-inset ${statusClass[shown.status]}`}>
            {signedEur(shown.balanceEur)}
            <span className="text-[11px] font-medium tracking-wide uppercase">{statusLabel(shown.status, copy)}</span>
          </span>
        </td>
        <td className="px-4 py-3 text-right">
          <div className="flex items-center justify-end gap-1">
            {editing ? (
              <>
                <button type="button" onClick={save} disabled={pending} className={`${btn.base} ${btn.primary} ${btn.sm}`}>
                  {pending ? copy.saving : copy.save}
                </button>
                <button type="button" onClick={cancel} disabled={pending} className={`${btn.base} ${btn.secondary} ${btn.sm}`}>
                  {copy.cancel}
                </button>
              </>
            ) : (
              <button
                type="button"
                onClick={() => {
                  setStarting(savedStarting);
                  setDriver(savedDriver);
                  setDraftStarting(row.startingOverride ?? row.fallbackStarting);
                  setDraftDriver(row.driverCost ?? 0);
                  setStartingError(null);
                  setDriverError(null);
                  setStatusNote(null);
                  setStatusFailed(false);
                  setEditing(true);
                }}
                className={`${btn.base} ${btn.secondary} ${btn.sm}`}
              >
                {copy.edit}
              </button>
            )}
          </div>
          {statusNote ? (
            <span className={`mt-1 block text-xs ${statusFailed ? "text-red-700" : "text-emerald-700"}`} role={statusFailed ? "alert" : "status"}>
              {pending ? copy.saving : statusNote}
            </span>
          ) : pending ? (
            <span className="mt-1 block text-xs text-zinc-500">{copy.saving}</span>
          ) : null}
        </td>
      </tr>
      {open ? (
        <tr className="border-t border-zinc-100 bg-zinc-50">
          <td colSpan={6} className="px-4 py-4">
            <EvFinancialsPanel
              embedded
              focusId={row.vehicleId}
              vehicles={[{ id: row.vehicleId, name: row.name, licensePlate: row.plate }]}
              records={record ? [record] : []}
              copy={evCopy}
              loadError={evLoadError}
            />
          </td>
        </tr>
      ) : null}
    </>
  );
}

export function MonthCostTable({
  month,
  rows,
  loadError,
  copy,
  records,
  evCopy,
  evLoadError,
}: {
  month: string;
  rows: MonthCostRow[];
  loadError: boolean;
  copy: MonthCostCopy;
  records: EvFinancialSeed[];
  evCopy: EvFinancialCopy;
  evLoadError: boolean;
}) {
  const router = useRouter();
  const editingIds = useRef(new Set<string>());
  const onEditingChange = useCallback((vehicleId: string, editing: boolean) => {
    if (editing) editingIds.current.add(vehicleId);
    else editingIds.current.delete(vehicleId);
  }, []);
  const go = (next: string) => {
    if (next === month) return;
    if (editingIds.current.size > 0 && !window.confirm(copy.unsavedMonth)) return;
    editingIds.current.clear();
    router.push(`/admin/vehicles/financials?month=${next}`);
  };

  return (
    <Card className="mt-6">
      <header className="flex flex-wrap items-end justify-between gap-4 border-b border-zinc-100 px-5 py-4">
        <div className="min-w-0">
          <h2 className="text-sm font-semibold text-zinc-950">{copy.title}</h2>
          <p className="mt-1 max-w-2xl text-xs leading-5 text-zinc-500">{copy.note}</p>
        </div>
        <div className="flex items-center gap-2">
          <button type="button" onClick={() => go(shiftMonth(month, -1))} className={`${btn.base} ${btn.ghost} ${btn.sm}`} aria-label={copy.previous}>
            ←
          </button>
          <label className="flex items-center gap-2 text-xs font-medium text-zinc-600">
            <span>{copy.month}</span>
            <input type="month" value={month} onChange={(event) => event.target.value && go(event.target.value)} className={`${field} h-9 w-40`} />
          </label>
          <button type="button" onClick={() => go(shiftMonth(month, 1))} className={`${btn.base} ${btn.ghost} ${btn.sm}`} aria-label={copy.next}>
            →
          </button>
        </div>
      </header>
      {loadError ? (
        <p className="m-0 px-5 py-4 text-sm text-red-700" role="alert">{copy.loadFailed}</p>
      ) : rows.length === 0 ? (
        <p className="m-0 px-5 py-4 text-sm text-zinc-600">{copy.empty}</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[880px] border-collapse text-left text-sm">
            <thead>
              <tr className="text-[11px] font-semibold tracking-wide text-zinc-500 uppercase">
                <th className="px-4 py-3 font-semibold">{copy.vehicle}</th>
                <th className="px-4 py-3 font-semibold">{copy.starting}</th>
                <th className="px-4 py-3 font-semibold">{copy.driverCost}</th>
                <th className="px-4 py-3 font-semibold">{copy.paid}</th>
                <th className="px-4 py-3 font-semibold">{copy.balance}</th>
                <th className="px-4 py-3 text-right font-semibold">{copy.actions}</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <MonthRow
                  key={`${month}:${row.vehicleId}`}
                  row={row}
                  month={month}
                  copy={copy}
                  evCopy={evCopy}
                  record={records.find((item) => item.vehicleId === row.vehicleId) ?? null}
                  evLoadError={evLoadError}
                  onEditingChange={onEditingChange}
                />
              ))}
            </tbody>
          </table>
          <p className="m-0 border-t border-zinc-100 px-5 py-3 text-xs text-zinc-500">{copy.startingHint}</p>
        </div>
      )}
    </Card>
  );
}
