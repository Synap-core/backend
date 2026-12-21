/** The product sources a ratchet counts literals in (`app`, `lib`). */
import { readdirSync, readFileSync, existsSync } from "node:fs";
import { join, relative, sep } from "node:path";

/** Scan roots, relative to the app. Config files outside them are not product UI. */
const ROOTS = ["app", "lib"];

/** Whole directories never scanned, each with its reason. */
const EXCLUDED_DIRS = new Set([
  "node_modules", // third party
  ".next", // build output
  "__tripwires__", // tests name the literals on purpose
  "__fixtures__", // test data
]);
const TEST_FILE = /\.(test|spec)\.[cm]?[jt]sx?$/;
// Build output checked in as source: never hand-fixed.
const GENERATED = /\.generated\.[cm]?[jt]sx?$/;
const SCANNED = /\.(css|tsx?)$/;

function walk(appRoot: string, dir: string, out: string[]): void {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, e.name);
    if (e.isDirectory()) {
      if (!EXCLUDED_DIRS.has(e.name)) walk(appRoot, full, out);
    } else if (
      SCANNED.test(e.name) &&
      !e.name.endsWith(".d.ts") &&
      !TEST_FILE.test(e.name) &&
      !GENERATED.test(e.name)
    ) {
      out.push(relative(appRoot, full).split(sep).join("/"));
    }
  }
}

/** Drop comments so a note that names a literal never counts. */
function stripComments(src: string, isCss: boolean): string {
  const noBlock = src.replace(/\/\*[\s\S]*?\*\//g, " ");
  if (isCss) return noBlock;
  // `//` only when it starts a comment (not `https://`, not inside a quote right before it).
  return noBlock.replace(/(^|[\s;{}),])\/\/.*$/gm, "$1");
}

/** Every product file as `{ key: app-relative path, code: comments stripped }`, sorted. */
export function productSources(
  appRoot: string
): { key: string; code: string }[] {
  const files: string[] = [];
  for (const r of ROOTS)
    if (existsSync(join(appRoot, r))) walk(appRoot, join(appRoot, r), files);
  return files.sort().map((key) => ({
    key,
    code: stripComments(
      readFileSync(join(appRoot, key), "utf8"),
      key.endsWith(".css")
    ),
  }));
}
