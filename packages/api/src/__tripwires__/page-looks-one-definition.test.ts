/**
 * TRIPWIRE: the looks "Make a page" offers are declared ONCE, in
 * `packages/types/src/documents/page-looks.ts`. Until Dec 2026 the pod's door
 * and pod admin's sheet each held their own list, so a look added to one was
 * refused, or never offered, by the other.
 *
 * Scans every non-test `.ts`/`.tsx` under `apps/` and `packages/` for a
 * declaration of `PAGE_LOOKS` or `PageLook`. It cannot see a list written
 * under another name.
 */
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { PAGE_LOOKS } from "@synap-core/types/documents";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "../../../..");
const HOME = "packages/types/src/documents/page-looks.ts";
const SKIP = new Set(["node_modules", "dist", ".next", ".turbo"]);
const DECLARES = /\b(?:const\s+PAGE_LOOKS|type\s+PageLook)\b\s*[:=]/;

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

describe("the page looks have one definition", () => {
  const files = ["apps", "packages"].flatMap((d) => sources(join(REPO, d)));
  const rel = files.map((f) => relative(REPO, f).split("\\").join("/"));

  it("the scan reaches both sides that used to hold a copy", () => {
    expect(rel).toContain(
      "packages/api/src/services/make-page/markdown-to-page.ts"
    );
    expect(rel).toContain("apps/pod-admin/app/_lib/make-page/use-make-page.ts");
    expect(DECLARES.test('export const PAGE_LOOKS = ["page"]')).toBe(true);
    expect(DECLARES.test('export type PageLook = "page" | "slides"')).toBe(
      true
    );
  });

  it("only the shared list declares them", () => {
    const declaring = rel.filter((_, i) =>
      DECLARES.test(readFileSync(files[i]!, "utf8"))
    );
    expect(declaring).toEqual([HOME]);
  });

  it("holds the three looks, in the order the sheet offers them", () => {
    expect(PAGE_LOOKS).toEqual(["page", "slides", "report"]);
  });
});
