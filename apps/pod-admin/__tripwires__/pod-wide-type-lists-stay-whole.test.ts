/**
 * A list of types that is pod-wide by nature stays whole (founder, 22 Dec
 * 2026): folding a permission picker would hide something a person grants.
 * Only a list opened inside ONE space folds, through `app/_lib/space-types`.
 *
 * Two derived sets: every file that lists the pod's types (`profiles.list`)
 * or sits on a page that grants access, and every file that uses the fold.
 * They may meet only in FOLDS_IN_A_SPACE.
 *
 * Not covered: a fold written by hand without the shared piece (review), and
 * types a renderer bundle lists in its frame.
 */
import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const APP_ROOT = join(fileURLToPath(new URL(".", import.meta.url)), "..");
const HOME = "app/_lib/space-types/";
/** The lists that fold, each only while it is inside a space. */
const FOLDS_IN_A_SPACE = ["app/(admin)/kinds/_lib/kinds-page.tsx"];
/** Where access is granted, asked for or read. */
const GRANTS =
  /^app\/(\(admin\)\/(access|keys|permissions)|keys|oauth|_lib\/access)\//;

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory()
      ? sources(join(dir, e.name))
      : /\.tsx?$/.test(e.name) && !/\.test\.tsx?$/.test(e.name)
        ? [relative(APP_ROOT, join(dir, e.name))]
        : []
  );
}
const files = sources(join(APP_ROOT, "app"));
const read = (f: string) => readFileSync(join(APP_ROOT, f), "utf8");
const usesFold = (f: string) =>
  /space-types\/|\brelevance: true\b/.test(read(f)) && !f.startsWith(HOME);

describe("pod-wide type lists stay whole", () => {
  it("sees the lists it guards", () => {
    const lists = files.filter((f) =>
      /\bprofiles\.list\.useQuery\(/.test(read(f))
    );
    expect(lists.length).toBeGreaterThanOrEqual(6);
    expect(lists.filter((f) => GRANTS.test(f)).length).toBeGreaterThanOrEqual(
      4
    );
  });

  it("only a list inside a space uses the fold", () => {
    expect(files.filter(usesFold)).toEqual(FOLDS_IN_A_SPACE);
  });

  it("no page that grants access does", () => {
    expect(FOLDS_IN_A_SPACE.filter((f) => GRANTS.test(f))).toEqual([]);
  });
});
