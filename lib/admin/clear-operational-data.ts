import "server-only";
import { sql } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { db } from "@/lib/db";

/**
 * Operational / test tables wiped by clear-test-data and the admin clearance action.
 * Admin accounts, sessions, app settings, email templates, terms, and the vehicle fleet stay.
 *
 * Order is irrelevant under TRUNCATE … CASCADE; the list is the full wipe set so FK children
 * (refunds → payments, messages → conversations, …) go with their parents.
 */
export const CLEARABLE_TABLES = [
  "refunds",
  "payments",
  "moneybird_invoices",
  "booking_charges",
  "booking_invoices",
  "booking_messages",
  "request_events",
  "driver_assignments",
  "driver_break_blocks",
  "driver_shifts",
  "driver_documents",
  "driver_vehicles",
  "driver_applications",
  "drivers",
  "concierge_messages",
  "concierge_conversations",
  "quote_requests",
  "corporate_challenges",
  "corporate_access",
  "corporate_bookers",
  "corporate_audit",
  "corporate_contacts",
  "introducer_commission_requests",
  "introducers",
  "marketing_contacts",
  "addon_stock",
  "addon_suppliers",
  "protection_companies",
  "vehicle_services",
] as const;

/** Tables that must remain so staff can sign back in and the panel keeps its baseline config. */
export const PRESERVED_TABLES = [
  "admin_users",
  "admin_sessions",
  "admin_password_resets",
  "app_settings",
  "email_templates",
  "custom_email_templates",
  "terms_versions",
  "vehicles",
  "vehicle_financials",
] as const;

export type TableCounts = Record<string, number>;

function assertKnownTable(table: string, allowed: readonly string[]): void {
  if (!(allowed as readonly string[]).includes(table)) {
    throw new Error(`Refusing to touch unknown table: ${table}`);
  }
}

export async function countTables(tables: readonly string[]): Promise<TableCounts> {
  const counts: TableCounts = {};
  for (const table of tables) {
    assertKnownTable(table, tables);
    const rows = await db.execute<{ n: number }>(sql.raw(`select count(*)::int as n from "${table}"`));
    counts[table] = Number(rows[0]?.n ?? 0);
  }
  return counts;
}

/**
 * Truncates every operational table (CASCADE) and returns before/after counts.
 * Callers must enforce production / confirmation guards before invoking this.
 */
export async function clearOperationalData(): Promise<{ before: TableCounts; after: TableCounts }> {
  const before = await countTables(CLEARABLE_TABLES);
  const list = CLEARABLE_TABLES.map((t) => `"${t}"`).join(", ");
  await db.execute(sql.raw(`TRUNCATE TABLE ${list} RESTART IDENTITY CASCADE`));
  const after = await countTables(CLEARABLE_TABLES);
  return { before, after };
}

/** Bust admin list/count caches after a wipe so dashboards show zeros immediately. */
export function revalidateAfterClear(): void {
  revalidatePath("/admin", "layout");
  revalidatePath("/admin/requests");
  revalidatePath("/admin/enquiries");
  revalidatePath("/admin/financials");
  revalidatePath("/admin/corporate");
  revalidatePath("/admin/introducers");
  revalidatePath("/admin/drivers");
  revalidatePath("/admin/drivers/applications");
  revalidatePath("/admin/chats");
  revalidatePath("/admin/newsletter");
  revalidatePath("/admin/addons");
}
