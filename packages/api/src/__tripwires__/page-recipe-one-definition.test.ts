/**
 * TRIPWIRE: what a made page can be (its types, templates and settings) is
 * declared ONCE, in `packages/markdown-core/src/made-page/recipe.ts`. Until
 * Dec 2026 the pod's door and pod admin each held their own list, so a look
 * added to one was refused, or never offered, by the other.
 *
 * Scans every non-test `.ts`/`.tsx` under `apps/` and `packages/` for a
 * declaration of the lists. It cannot see one written under another name.
 */
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "../../../..");
const HOME = "packages/markdown-core/src/made-page/recipe.ts";
const SKIP = new Set(["node_modules", "dist", ".next", ".turbo"]);
const DECLARES =
  /\b(?:const\s+PAGE_(?:LOOKS|TYPES|TEMPLATES|SETTINGS)|type\s+Page(?:Look|Type|Template))\b\s*[:=]/;

function sources(dir: string, out: string[] = []): string[] {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, e.name);
    if (e.isDirectory()) {
      if (!SKIP.has(e.name)) sources(full, out);
    } else if (
      /\.tsx?$/.test(e.name) &&
      !/\.(?:test|spec|d)\.tsx?$/.test(e.name)
    ) {
      out.push(full);
    }
  }
  return out;
}

describe("the page recipe has one definition", () => {
  const files = ["apps", "packages"].flatMap((d) => sources(join(REPO, d)));
  const rel = files.map((f) => relative(REPO, f).split("\\").join("/"));

  it("the scan reaches both sides that used to hold a copy", () => {
    expect(rel).toContain("packages/api/src/services/make-page/make-page.ts");
    expect(rel).toContain("apps/pod-admin/app/_lib/personalize/page-panel.tsx");
    expect(DECLARES.test('export const PAGE_TYPES = ["page"]')).toBe(true);
    expect(DECLARES.test('export type PageTemplate = "a" | "b"')).toBe(true);
  });

  it("only the shared list declares it", () => {
    const declaring = rel.filter((_, i) =>
      DECLARES.test(readFileSync(files[i]!, "utf8"))
    );
    expect(declaring).toEqual([HOME]);
  });
});
