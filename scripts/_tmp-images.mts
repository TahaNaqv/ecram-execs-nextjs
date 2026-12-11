import { readdir } from "node:fs/promises";
import path from "node:path";
import postgres from "postgres";

const url = process.env.DATABASE_URL;
if (!url) throw new Error("no url");
const sql = postgres(url, { max: 1 });
try {
  const rows = await sql<{ id: string; name: string; images: unknown }[]>`
    select id, name, images
    from vehicles
    where images::text ilike '%audi%'
       or name ilike '%audi%'
       or name ilike '%demo%'
       or images::text ilike '%blob:%'
       or images::text <> '[]'
    order by name
  `;
  for (const row of rows) {
    const images = Array.isArray(row.images) ? row.images : row.images;
    console.log("---");
    console.log(row.id, "|", row.name);
    console.log(JSON.stringify(images));
  }
  const root = path.join(process.cwd(), "data", "fleet-images");
  try {
    const dirs = await readdir(root, { withFileTypes: true });
    console.log("DIRS", dirs.filter((d) => d.isDirectory()).map((d) => d.name).join(", ") || "(none)");
    for (const dir of dirs.filter((d) => d.isDirectory())) {
      const files = await readdir(path.join(root, dir.name));
      console.log("FILES", dir.name, files.join(", "));
    }
  } catch (error) {
    console.log("NO DIR", error instanceof Error ? error.message : error);
  }
} finally {
  await sql.end();
}
