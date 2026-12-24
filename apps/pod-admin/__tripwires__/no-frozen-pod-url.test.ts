/**
 * No module freezes the pod address at import.
 *
 * Incident 10 Dec 2026: the address travelled in an inline script and about
 * ten modules copied it into a module-level constant (`export const POD_URL =
 * publicPodUrl()`, `const POD_URL = publicPodUrl()`). When the server render
 * failed, the script never ran, every constant froze as "" and every call went
 * to the console's own origin. The address now comes from ONE accessor
 * (`lib/pod-address.ts`), set by `Providers` before any child mounts, and every
 * use reads it at call time, inside a function, handler or queryFn.
 *
 * The scanned set is DERIVED: every non-test .ts/.tsx under the app, so a new
 * file joins the scan by existing. It reads source (comments stripped), so it
 * sees a hand-written freeze, not one assembled at run time.
 */
import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const APP_ROOT = join(fileURLToPath(new URL(".", import.meta.url)), "..");
const SKIP_DIRS = new Set(["node_modules", ".next", ".turbo", "coverage"]);
/** The accessor itself: the one module that may hold the address. */
const ACCESSOR = "lib/pod-address.ts";

const READERS = "(?:podUrl|podUrlOrNull|serverPodUrl|publicPodUrl)";
/** A top-level (column 0) binding whose value is the address read now. */
const FROZEN = new RegExp(
  `^(?:export\\s+)?(?:const|let|var)\\s+[^=;]+?=\\s*${READERS}\\s*\\(`,
  "m"
);
/** An import of the removed module-level constant. */
const REMOVED_CONSTANT = /import\s[^;]*?\bPOD_URL\b[^;]*?from\s/;
/** The removed inline-script global. */
const REMOVED_GLOBAL = /__SYNAP_POD_ADMIN_RUNTIME__/;

const stripComments = (src: string) =>
  src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/[^\n]*/g, "$1");

function problems(src: string): string[] {
  const code = stripComments(src);
  const out: string[] = [];
  if (FROZEN.test(code)) out.push("freezes the pod address at import");
  if (REMOVED_CONSTANT.test(code)) out.push("imports the removed POD_URL");
  if (REMOVED_GLOBAL.test(code)) out.push("reads the removed inline global");
  return out;
}

function sourceFiles(dir: string = APP_ROOT): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (!SKIP_DIRS.has(entry.name))
        out.push(...sourceFiles(join(dir, entry.name)));
    } else if (
      /\.(ts|tsx)$/.test(entry.name) &&
      !/\.test\.tsx?$/.test(entry.name)
    ) {
      out.push(join(dir, entry.name));
    }
  }
  return out;
}

describe("no frozen pod address", () => {
  const files = sourceFiles().map((f) => relative(APP_ROOT, f));

  it("scans the whole app, not a handful of files (non-vacuity)", () => {
    expect(files.length).toBeGreaterThan(200);
    expect(files).toContain("app/providers.tsx");
    expect(files).toContain("lib/trpc.ts");
    expect(files).toContain(ACCESSOR);
  });

  it("sees each freeze it hunts (self-check on samples)", () => {
    for (const sample of [
      "const POD_URL = publicPodUrl();\n",
      "export const POD_URL = podUrl();\n",
      "const base: string =\n  podUrlOrNull() ?? '';\n",
      "let x = serverPodUrl();\n",
      'import { trpc, POD_URL } from "../lib/trpc";\n',
      "window.__SYNAP_POD_ADMIN_RUNTIME__ = {};\n",
    ])
      expect(problems(sample), sample).not.toEqual([]);
    for (const fine of [
      "function f() {\n  const pod = podUrl();\n  return pod;\n}\n",
      "export function g() {\n  return fetch(`${podUrl()}/x`);\n}\n",
      "// const POD_URL = publicPodUrl();\n",
      "const INTERNAL_POD_URL = process.env.POD_URL ?? 'x';\n",
    ])
      expect(problems(fine), fine).toEqual([]);
  });

  it("no module reads the pod address at import, or still uses the removed constant or global", () => {
    const bad = files
      .filter((f) => f !== ACCESSOR)
      .map((f) => ({
        f,
        why: problems(readFileSync(join(APP_ROOT, f), "utf8")),
      }))
      .filter((x) => x.why.length > 0)
      .map((x) => `${x.f}: ${x.why.join(", ")}`);
    expect(bad).toEqual([]);
  });

  it("the console's tRPC module no longer exports a pod address constant", () => {
    expect(readFileSync(join(APP_ROOT, "lib/trpc.ts"), "utf8")).not.toMatch(
      /export const POD_URL/
    );
  });
});
