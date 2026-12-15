import { adminDictionary } from "@/lib/i18n/get-dictionary";
import { getAllVehicles } from "@/lib/admin/live-queries";
import { loadMonthBoard } from "@/lib/financials/month-board";
import { listVehicleFinancials, viewFromRow } from "@/lib/financials/vehicle-financials";
import { MonthCostTable } from "./month-cost-table";

export async function MonthCostSection({ searchParams }: { searchParams: Promise<{ month?: string }> }) {
  const [{ admin }, params] = await Promise.all([adminDictionary(), searchParams]);
  const [board, financials] = await Promise.all([loadMonthBoard(params.month), loadRunningCosts()]);
  return (
    <MonthCostTable
      month={board.month}
      rows={board.rows}
      loadError={board.loadError}
      copy={admin.vehicles.month}
      records={financials.records}
      evCopy={admin.vehicles.ev}
      evLoadError={financials.loadError}
    />
  );
}

async function loadRunningCosts() {
  try {
    const [fleet, rows] = await Promise.all([getAllVehicles(), listVehicleFinancials()]);
    const byId = new Map(rows.map((row) => [row.vehicleId, row]));
    return {
      records: fleet.map((vehicle) => viewFromRow(byId.get(vehicle.id) ?? null, vehicle.id)),
      loadError: false,
    };
  } catch (error) {
    console.error("[ev-financials] could not load", error);
    return { records: [], loadError: true };
  }
}
