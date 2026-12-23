import "server-only";
import { randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { documentsRoot, ensureDocumentsRoot } from "@/lib/documents-dir";
import { pdfBytesIssue } from "@/lib/validation/partner-fields";

const KEY = /^[0-9a-f-]{36}\/[a-z0-9-]{1,40}\.pdf$/i;

function root() {
  return path.resolve(/*turbopackIgnore: true*/ documentsRoot(), "introducers");
}


export function introducerFileKey(folderId: string, name: string) {
  return `${folderId}/${name}.pdf`;
}

function absolute(key: string) {
  if (!KEY.test(key)) return null;
  const base = root();
  const full = path.resolve(/*turbopackIgnore: true*/ base, key);
  return full.startsWith(base + path.sep) ? full : null;
}

export async function saveIntroducerPdf(folderId: string, name: string, bytes: Uint8Array) {
  const key = introducerFileKey(folderId, name);
  const full = absolute(key);
  if (!full) throw new Error("Invalid introducer file key");
  const issue = pdfBytesIssue(bytes);
  if (issue) throw new Error(issue);
  await ensureDocumentsRoot();
  await mkdir(/*turbopackIgnore: true*/ path.dirname(full), { recursive: true, mode: 0o700 });
  await writeFile(/*turbopackIgnore: true*/ full, bytes, { mode: 0o600 });
  return key;
}

export async function readIntroducerPdf(key: string) {
  const full = absolute(key);
  if (!full) return null;
  try {
    return await readFile(/*turbopackIgnore: true*/ full);
  } catch {
    return null;
  }
}

export function newFolderId() {
  return randomUUID();
}
