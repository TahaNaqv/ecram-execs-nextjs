import "server-only";
import { mkdir } from "node:fs/promises";
import path from "node:path";

/**
 * Private document root for introducer agreements, Schedule A PDFs, and corporate account agreements.
 * `DOCUMENTS_DIR` should point at a persistent folder outside the app checkout on staging and production.
 * When it is unset, files go under the project so local uploads still work.
 */
export function documentsRoot() {
  const configured = process.env.DOCUMENTS_DIR?.trim();
  return path.resolve(/*turbopackIgnore: true*/ configured || path.join(process.cwd(), "private-uploads", "documents"));
}

/** Creates the document root if it is missing. Safe to call before every write. */
export async function ensureDocumentsRoot() {
  const dir = documentsRoot();
  await mkdir(/*turbopackIgnore: true*/ dir, { recursive: true, mode: 0o700 });
  return dir;
}
