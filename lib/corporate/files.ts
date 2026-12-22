import "server-only";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { pdfBytesIssue } from "@/lib/validation/partner-fields";

const KEY = /^[0-9a-f-]{36}\/agreement\.pdf$/i;

function root() {
  const dir = process.env.DOCUMENTS_DIR;
  if (!dir) throw new Error("DOCUMENTS_DIR is not set, so corporate agreements cannot be stored.");
  return path.resolve(dir, "corporate");
}

export function corporateAgreementKey(accountId: string) {
  return `${accountId}/agreement.pdf`;
}

function absolute(key: string) {
  if (!KEY.test(key)) return null;
  const base = root();
  const full = path.resolve(/*turbopackIgnore: true*/ base, key);
  return full.startsWith(base + path.sep) ? full : null;
}

export async function saveCorporateAgreement(accountId: string, bytes: Uint8Array) {
  const key = corporateAgreementKey(accountId);
  const full = absolute(key);
  if (!full) throw new Error("Invalid corporate agreement key");
  const issue = pdfBytesIssue(bytes);
  if (issue) throw new Error(issue);
  await mkdir(/*turbopackIgnore: true*/ path.dirname(full), { recursive: true, mode: 0o700 });
  await writeFile(/*turbopackIgnore: true*/ full, bytes, { mode: 0o600 });
  return key;
}

export async function readCorporateAgreement(key: string) {
  const full = absolute(key);
  if (!full) return null;
  try {
    return await readFile(/*turbopackIgnore: true*/ full);
  } catch {
    return null;
  }
}
