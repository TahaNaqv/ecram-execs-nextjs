// Wipe operational / test data while keeping admin sign-in and fleet baseline.
//
//   npm run db:clear-test
//   ALLOW_DEV_RESET=1 npm run db:clear-test -- --apply --confirm=CLEAR-TEST-DATA
//   npx tsx --env-file=.env.local scripts/clear-test-data.ts --apply --confirm=CLEAR-TEST-DATA
//     (set ALLOW_DEV_RESET=1 in the environment for the apply path)
//
// Truncates bookings, payments, invoices, partners, introducers, drivers, applications,
// concierge chats, marketing contacts, add-on stock/suppliers, protection companies, and
// vehicle service days. Preserves admin_users (+ sessions / password resets), app_settings,
// email templates, terms versions, and vehicles (+ vehicle_financials).
//
// Nothing is written unless --apply and --confirm=CLEAR-TEST-DATA are both present and
// ALLOW_DEV_RESET=1 is set. NODE_ENV=production and a host or database name that looks like
// production are refused. Uses DATABASE_URL only (not DATABASE_URL_DIRECT).
import { existsSync } from "node:fs";
import postgres from "postgres";

const CONFIRM = "--confirm=CLEAR-TEST-DATA";
const PRODUCTION_WORD = /(^|[^a-z])(prod|production|live)([^a-z]|$)/;

/** Must stay in sync with lib/admin/clear-operational-data.ts CLEARABLE_TABLES. */
const CLEARABLE = [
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

const PRESERVED = [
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

const apply = process.argv.includes("--apply");
const confirmed = process.argv.includes(CONFIRM);

const rawUrl = process.env.DATABASE_URL;
if (!rawUrl) {
  console.error("DATABASE_URL is not set. Run via npm run db:clear-test so .env.local is loaded.");
  process.exit(1);
}

let target: URL;
try {
  target = new URL(rawUrl);
} catch {
  console.error("DATABASE_URL is not a valid database URL. The value was not printed.");
  process.exit(1);
}

const host = target.hostname.toLowerCase();
const database = target.pathname.replace(/^\//, "").toLowerCase();
const isLocal = host === "localhost" || host === "127.0.0.1" || host === "::1";

if (process.env.NODE_ENV === "production") {
  console.error("Refusing to run: NODE_ENV is production.");
  process.exit(1);
}
if (PRODUCTION_WORD.test(host) || PRODUCTION_WORD.test(database)) {
  console.error("Refusing to run: the database host or name looks like production.");
  process.exit(1);
}
// The live database is "localhost" on the server and through an SSH tunnel, so a local host proves nothing: only a
// database whose name says it is for testing may be wiped, and never on the server itself (review of 2 Dec 2026)
if (!/(^|[_-])(dev|test|tests|testing|scratch|e2e|local)([_-]|$)/.test(database)) {
  console.error(`Refusing to run: the database name "${database}" does not say dev, test, scratch, e2e or local.`);
  process.exit(1);
}
if (existsSync("/srv/ecram-execs")) {
  console.error("Refusing to run: this is the live server (/srv/ecram-execs exists).");
  process.exit(1);
}
// Hard stop: never wipe a remote database, even with ALLOW_DEV_RESET set.
if (!isLocal) {
  console.error("Refusing to run: DATABASE_URL host is not localhost / 127.0.0.1 / ::1.");
  console.error("Clear-test-data only runs against a local database.");
  process.exit(1);
}
if (apply && (!confirmed || process.env.ALLOW_DEV_RESET !== "1")) {
  console.error("Refusing to write. A wipe needs all of:");
  console.error("  ALLOW_DEV_RESET=1");
  console.error("  --apply");
  console.error(`  ${CONFIRM}`);
  process.exit(1);
}

console.log(`Target: ${host}/${database || "(default)"}  ${isLocal ? "(local)" : "*** NOT LOCAL ***"}`);
console.log("Scope:  all operational tables (admins, fleet, settings, templates, terms kept)");
console.log(apply ? "Mode:   apply\n" : "Mode:   dry run (no rows changed)\n");

const client = postgres(rawUrl, { prepare: false, max: 1, onnotice: () => {} });

async function counts(tables: readonly string[]): Promise<Record<string, number>> {
  const out: Record<string, number> = {};
  for (const table of tables) {
    const [row] = await client.unsafe(`select count(*)::int as n from "${table}"`);
    out[table] = Number(row?.n ?? 0);
  }
  return out;
}

try {
  const before = await counts(CLEARABLE);
  const kept = await counts(PRESERVED);
  let total = 0;
  console.log("Operational rows:");
  for (const [name, n] of Object.entries(before)) {
    total += n;
    if (n > 0) console.log(`  ${name.padEnd(32)} ${n}`);
  }
  if (total === 0) console.log("  (none)");
  console.log(`\nPreserved (not cleared):`);
  for (const [name, n] of Object.entries(kept)) console.log(`  ${name.padEnd(32)} ${n}`);

  if (!apply) {
    console.log("\nDry run only. Re-run with ALLOW_DEV_RESET=1, --apply, and --confirm=CLEAR-TEST-DATA to wipe.");
  } else {
    const list = CLEARABLE.map((t) => `"${t}"`).join(", ");
    await client.unsafe(`TRUNCATE TABLE ${list} RESTART IDENTITY CASCADE`);
    const after = await counts(CLEARABLE);
    const leftover = Object.entries(after).filter(([, n]) => n > 0);
    console.log("\nAfter wipe:");
    if (leftover.length === 0) {
      console.log("  all clearable tables are at 0");
    } else {
      for (const [name, n] of leftover) console.log(`  ${name.padEnd(32)} ${n}  ← unexpected`);
      process.exitCode = 1;
    }
    const admins = kept.admin_users ?? (await counts(["admin_users"])).admin_users;
    if (admins < 1) {
      console.error("\nWarning: no admin_users rows remain. Create one with: npm run admin:create");
      process.exitCode = 1;
    } else {
      console.log(`\nAdmin accounts still present: ${admins}`);
    }
  }
} catch (err) {
  console.error(err instanceof Error ? err.message : "Cleanup failed.");
  process.exitCode = 1;
} finally {
  await client.end({ timeout: 5 });
}
