import "server-only";
import { copyFile, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { MAX_VEHICLE_PHOTO_BYTES, MAX_VEHICLE_PHOTOS, vehiclePhotoAspectOk } from "@/lib/fleet/photo-rules";

const MAX_FILES = MAX_VEHICLE_PHOTOS;
const MAX_BYTES = MAX_VEHICLE_PHOTO_BYTES;
const ID_RE = /^[a-z0-9_]{1,64}$/;
const FILE_RE = /^[1-8]\.(jpg|png|webp)$/;

export function fleetImagesRoot() {
  return process.env.FLEET_IMAGES_DIR ? path.resolve(process.env.FLEET_IMAGES_DIR) : path.join(process.cwd(), "data", "fleet-images");
}

export function fleetImageUrl(id: string, file: string) {
  return `/api/fleet-images/${id}/${file}`;
}

function sniff(bytes: Uint8Array): "jpg" | "png" | "webp" | null {
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "jpg";
  if (bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return "png";
  if (
    bytes.length >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return "webp";
  }
  return null;
}

function u16(bytes: Uint8Array, offset: number, little: boolean) {
  const lo = bytes[offset] ?? 0;
  const hi = bytes[offset + 1] ?? 0;
  return little ? lo | (hi << 8) : (lo << 8) | hi;
}

function u32(bytes: Uint8Array, offset: number, little: boolean) {
  const a = u16(bytes, offset, little);
  const b = u16(bytes, offset + 2, little);
  return little ? a | (b << 16) : (a << 16) | b;
}

/** JPEG APP1 Exif orientation. 5–8 mean the stored pixels are turned, so width and height swap. */
function jpegOrientation(bytes: Uint8Array): number {
  let i = 2;
  while (i + 4 < bytes.length) {
    if (bytes[i] !== 0xff) break;
    const marker = bytes[i + 1] ?? 0;
    if (marker === 0xd8) {
      i += 2;
      continue;
    }
    if (marker === 0xd9 || marker === 0xda) break;
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      i += 2;
      continue;
    }
    const length = u16(bytes, i + 2, false);
    if (length < 2 || i + 2 + length > bytes.length) break;
    if (marker === 0xe1) {
      const start = i + 4;
      const exif =
        bytes[start] === 0x45 &&
        bytes[start + 1] === 0x78 &&
        bytes[start + 2] === 0x69 &&
        bytes[start + 3] === 0x66 &&
        bytes[start + 4] === 0 &&
        bytes[start + 5] === 0;
      if (exif) {
        const tiff = start + 6;
        const end = i + 2 + length;
        const little = bytes[tiff] === 0x49 && bytes[tiff + 1] === 0x49;
        const big = bytes[tiff] === 0x4d && bytes[tiff + 1] === 0x4d;
        if (little || big) {
          const ifd = tiff + u32(bytes, tiff + 4, little);
          if (ifd + 2 <= end) {
            const count = u16(bytes, ifd, little);
            for (let n = 0; n < count; n++) {
              const entry = ifd + 2 + n * 12;
              if (entry + 12 > end) break;
              if (u16(bytes, entry, little) === 0x0112) return u16(bytes, entry + 8, little) || 1;
            }
          }
        }
      }
    }
    i += 2 + length;
  }
  return 1;
}

function jpegSize(bytes: Uint8Array): { width: number; height: number } | null {
  let i = 2;
  while (i + 9 < bytes.length) {
    if (bytes[i] !== 0xff) return null;
    const marker = bytes[i + 1] ?? 0;
    if (marker === 0xd8) {
      i += 2;
      continue;
    }
    if (marker === 0xd9) return null;
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      i += 2;
      continue;
    }
    const length = u16(bytes, i + 2, false);
    if (length < 2) return null;
    const sof = marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
    if (sof) {
      let height = u16(bytes, i + 5, false);
      let width = u16(bytes, i + 7, false);
      const orientation = jpegOrientation(bytes);
      if (orientation >= 5 && orientation <= 8) [width, height] = [height, width];
      return { width, height };
    }
    i += 2 + length;
  }
  return null;
}

function webpSize(bytes: Uint8Array): { width: number; height: number } | null {
  if (bytes.length < 30) return null;
  const tag = String.fromCharCode(bytes[12] ?? 0, bytes[13] ?? 0, bytes[14] ?? 0, bytes[15] ?? 0);
  if (tag === "VP8 ") {
    if (bytes[23] !== 0x9d || bytes[24] !== 0x01 || bytes[25] !== 0x2a) return null;
    return { width: u16(bytes, 26, true) & 0x3fff, height: u16(bytes, 28, true) & 0x3fff };
  }
  if (tag === "VP8L") {
    if (bytes[20] !== 0x2f) return null;
    const bits = (bytes[21] ?? 0) | ((bytes[22] ?? 0) << 8) | ((bytes[23] ?? 0) << 16) | ((bytes[24] ?? 0) << 24);
    return { width: (bits & 0x3fff) + 1, height: ((bits >> 14) & 0x3fff) + 1 };
  }
  if (tag === "VP8X") {
    const width = (bytes[24] ?? 0) | ((bytes[25] ?? 0) << 8) | ((bytes[26] ?? 0) << 16);
    const height = (bytes[27] ?? 0) | ((bytes[28] ?? 0) << 8) | ((bytes[29] ?? 0) << 16);
    return { width: width + 1, height: height + 1 };
  }
  return null;
}

function imageDimensions(bytes: Uint8Array, kind: "jpg" | "png" | "webp"): { width: number; height: number } | null {
  if (kind === "png") {
    if (bytes.length < 24) return null;
    return { width: u32(bytes, 16, false), height: u32(bytes, 20, false) };
  }
  if (kind === "webp") return webpSize(bytes);
  return jpegSize(bytes);
}

function contentType(file: string) {
  if (file.endsWith(".png")) return "image/png";
  if (file.endsWith(".webp")) return "image/webp";
  return "image/jpeg";
}

/**
 * Writes uploaded photographs and returns their public paths.
 * `replace` clears the folder first (a full new set). Otherwise new files fill numbered slots that are still free,
 * so photos the visitor is keeping stay on disk at the same URL.
 */
export async function saveFleetImages(
  id: string,
  files: File[],
  opts: { replace?: boolean; reserved?: number[] } = {},
): Promise<{ ok: true; urls: string[] } | { ok: false; error: string }> {
  if (!ID_RE.test(id)) return { ok: false, error: "invalid" };
  const chosen = files.filter((file) => file.size > 0);
  if (chosen.length === 0) return { ok: true, urls: [] };
  const keptSlots = opts.replace === false ? (opts.reserved?.length ?? 0) : 0;
  if (chosen.length > MAX_FILES || keptSlots + chosen.length > MAX_FILES) return { ok: false, error: "count" };
  if (chosen.some((file) => file.size > MAX_BYTES)) return { ok: false, error: "too-large" };

  const prepared: { kind: "jpg" | "png" | "webp"; bytes: Uint8Array }[] = [];
  for (const file of chosen) {
    const bytes = new Uint8Array(await file.arrayBuffer());
    const kind = sniff(bytes);
    if (!kind) return { ok: false, error: "type" };
    const size = imageDimensions(bytes, kind);
    if (!size || !vehiclePhotoAspectOk(size.width, size.height)) return { ok: false, error: "dimensions" };
    prepared.push({ kind, bytes });
  }

  const dir = path.join(fleetImagesRoot(), id);
  const reserved = new Set(opts.reserved ?? []);
  if (opts.replace !== false) {
    await rm(dir, { recursive: true, force: true });
    reserved.clear();
  }
  await mkdir(dir, { recursive: true });

  const urls: string[] = [];
  for (const image of prepared) {
    let slot = 0;
    for (let n = 1; n <= MAX_FILES; n++) {
      if (!reserved.has(n)) {
        slot = n;
        break;
      }
    }
    if (!slot) return { ok: false, error: "invalid" };
    const name = `${slot}.${image.kind}`;
    const dest = path.join(dir, name);
    if (!dest.startsWith(dir + path.sep)) return { ok: false, error: "invalid" };
    await writeFile(dest, image.bytes);
    reserved.add(slot);
    urls.push(fleetImageUrl(id, name));
  }
  return { ok: true, urls };
}

/** Removes numbered files that are no longer part of the saved gallery. */
/**
 * Gives a car its own copy of photos uploaded for another car (the Duplicate button on the admin Fleet page, Dec 2026), so
 * deleting or re-photographing the original never takes them away. Its own uploads and other photos (/assets) stay as they
 * are; the order is kept.
 */
export async function adoptFleetImages(
  id: string,
  urls: readonly string[],
): Promise<{ ok: true; urls: string[]; fromOriginal: Record<string, string> } | { ok: false; error: string }> {
  if (!ID_RE.test(id)) return { ok: false, error: "invalid" };
  const foreign = (url: string) => {
    const match = /^\/api\/fleet-images\/([a-z0-9_]{1,64})\/([1-8]\.(?:jpg|png|webp))(?:\?.*)?$/.exec(url);
    return match && match[1] !== id ? { from: match[1], file: match[2] } : null;
  };
  if (!urls.some((url) => foreign(url))) {
    return { ok: true, urls: [...urls], fromOriginal: Object.fromEntries(urls.map((url) => [url, url])) };
  }
  const own = (url: string) => new RegExp(`^/api/fleet-images/${id}/([1-8])\\.`).exec(url)?.[1];
  const used = new Set(urls.map(own).filter(Boolean).map(Number));
  const dir = path.join(fleetImagesRoot(), id);
  await mkdir(dir, { recursive: true });
  const out: string[] = [];
  const fromOriginal: Record<string, string> = {};
  for (const url of urls) {
    const source = foreign(url);
    if (!source) {
      out.push(url);
      fromOriginal[url] = url;
      continue;
    }
    let slot = 0;
    for (let n = 1; n <= MAX_FILES; n++) {
      if (!used.has(n)) {
        slot = n;
        break;
      }
    }
    if (!slot) return { ok: false, error: "count" };
    const name = `${slot}.${source.file.split(".")[1]}`;
    try {
      await copyFile(path.join(fleetImagesRoot(), source.from, source.file), path.join(dir, name));
    } catch {
      // The original's file is gone: leave the photo out rather than refuse the save
      continue;
    }
    used.add(slot);
    const copied = fleetImageUrl(id, name);
    out.push(copied);
    fromOriginal[url] = copied;
  }
  return { ok: true, urls: out, fromOriginal };
}

export async function pruneFleetImages(id: string, keepSlots: ReadonlySet<number>) {
  if (!ID_RE.test(id)) return;
  const dir = path.join(fleetImagesRoot(), id);
  let names: string[] = [];
  try {
    names = await readdir(dir);
  } catch {
    return;
  }
  for (const name of names) {
    const match = FILE_RE.exec(name);
    if (!match || keepSlots.has(Number(name[0]))) continue;
    const dest = path.join(dir, name);
    if (dest.startsWith(dir + path.sep)) await rm(dest, { force: true });
  }
}

export async function readFleetImage(id: string, file: string): Promise<{ bytes: Uint8Array; type: string } | null> {
  if (!ID_RE.test(id) || !FILE_RE.test(file)) return null;
  const root = fleetImagesRoot();
  const absolute = path.join(root, id, file);
  if (!absolute.startsWith(root + path.sep)) return null;
  try {
    const bytes = new Uint8Array(await readFile(absolute));
    return { bytes, type: contentType(file) };
  } catch {
    return null;
  }
}

export async function removeFleetImages(id: string) {
  if (!ID_RE.test(id)) return;
  await rm(path.join(fleetImagesRoot(), id), { recursive: true, force: true });
}
