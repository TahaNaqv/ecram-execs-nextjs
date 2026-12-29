import { readFile } from "node:fs/promises";
import path from "node:path";
import type { RideReceiptAssets } from "./layout.ts";

/**
 * The receipt's brand fonts and logo, read once from the project folder (the app runs `next start` there, and the folder is
 * in the repository) and kept for the life of the process. A failed read is not kept, so the next receipt tries again.
 */
const FONT_FILES: Record<keyof RideReceiptAssets["fonts"], string> = {
  cinzel400: "Cinzel-400.ttf",
  cinzel500: "Cinzel-500.ttf",
  cinzel600: "Cinzel-600.ttf",
  // Cut down to Latin from CormorantGaramond-500.ttf (fontTools: U+0020-007E, U+00A0-00FF, dashes and quotes): the title is its only use
  cormorant500: "CormorantGaramond-500.latin.ttf",
  manrope400: "Manrope-400.ttf",
  manrope500: "Manrope-500.ttf",
  manrope600: "Manrope-600.ttf",
};

let cached: Promise<RideReceiptAssets> | null = null;

async function read(root: string): Promise<RideReceiptAssets> {
  const dir = path.join(root, "lib", "receipt", "assets");
  const names = Object.keys(FONT_FILES) as (keyof RideReceiptAssets["fonts"])[];
  const [logo, ...fonts] = await Promise.all([
    readFile(path.join(dir, "logo.png")),
    ...names.map((name) => readFile(path.join(dir, "fonts", FONT_FILES[name]))),
  ]);
  return {
    logo: new Uint8Array(logo),
    fonts: Object.fromEntries(names.map((name, i) => [name, new Uint8Array(fonts[i])])) as RideReceiptAssets["fonts"],
  };
}

export function rideReceiptAssets(root: string = process.cwd()): Promise<RideReceiptAssets> {
  if (!cached) {
    cached = read(root).catch((err) => {
      cached = null;
      throw err;
    });
  }
  return cached;
}
