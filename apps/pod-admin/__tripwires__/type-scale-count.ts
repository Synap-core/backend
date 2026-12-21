/** Counting half of `type-scale-ratchet.test.ts` (also writes its baseline). */
import { productSources } from "./product-sources";

/** The token mirror and the theme compiler define sizes; that is their job. */
const EXCLUDED_FILES = new Set(["app/synap-tokens.css", "lib/theme-file.ts"]);

/**
 * A size set by hand: `text-[12.5px]` (also rem/em, `text-[length:12px]`),
 * `fontSize: 12` / `fontSize: "12px"`, `font-size: 1.25rem`. A `var(--…)` size
 * is a token and does not count.
 */
const HAND_SET =
  /(?:\btext-\[(?:length:)?|\bfontSize\s*[:=]\s*[{"'`]*|\bfont-size\s*:\s*)(\d*\.?\d+)(px|rem|em)?/g;

export function handSetSizes(code: string): number[] {
  return [...code.matchAll(HAND_SET)].map((m) =>
    m[2] === "rem" || m[2] === "em" ? Number(m[1]) * 16 : Number(m[1])
  );
}

/**
 * The folder a file's count belongs to: a page (`app/(admin)/agents`), a shared
 * area (`app/_lib/object`), else the first folder (`app/login`, `lib`).
 */
export function folderOf(key: string): string {
  const dirs = key.split("/").slice(0, -1);
  const depth = dirs[1] === "(admin)" || dirs[1] === "_lib" ? 3 : 2;
  return dirs.slice(0, depth).join("/");
}

export type SizedFile = { key: string; folder: string; sizes: number[] };

export function filesWithHandSetSizes(appRoot: string): SizedFile[] {
  return productSources(appRoot)
    .filter((f) => !EXCLUDED_FILES.has(f.key))
    .map((f) => ({
      key: f.key,
      folder: folderOf(f.key),
      sizes: handSetSizes(f.code),
    }))
    .filter((f) => f.sizes.length > 0);
}

export function countByFolder(files: SizedFile[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const f of files)
    out[f.folder] = (out[f.folder] ?? 0) + f.sizes.length;
  return out;
}
