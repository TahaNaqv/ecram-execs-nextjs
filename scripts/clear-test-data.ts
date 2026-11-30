/**
 * Standalone entry for:
 *   ALLOW_DEV_RESET=1 npx tsx --env-file=.env.local scripts/clear-test-data.ts --apply --confirm=CLEAR-TEST-DATA
 *
 * Prefer the npm script (loads .env.local the same way as other db tools):
 *   ALLOW_DEV_RESET=1 npm run db:clear-test -- --apply --confirm=CLEAR-TEST-DATA
 *
 * Implementation lives in clear-test-data.mts so `node` can run it without tsx.
 */
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import path from "node:path";

const dir = path.dirname(fileURLToPath(import.meta.url));
const script = path.join(dir, "clear-test-data.mts");
const result = spawnSync(process.execPath, ["--disable-warning=MODULE_TYPELESS_PACKAGE_JSON", script, ...process.argv.slice(2)], {
  stdio: "inherit",
  env: process.env,
  shell: false,
});
process.exit(result.status ?? 1);
