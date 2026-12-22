/**
 * One "waiting" band (review fix 17): a page's link to what waits on the person
 * is `(admin)/components/waiting-band.tsx`, which has the focus ring the
 * hand-made copies lacked.
 */
import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const APP_ROOT = join(fileURLToPath(new URL(".", import.meta.url)), "..");
const THE_BAND = "app/(admin)/components/waiting-band.tsx";
const HAND_MADE = /<Link\b[^>]*?bg-status-stale\/10/;

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = join(dir, e.name);
    if (e.isDirectory()) return sources(p);
    return /\.tsx$/.test(e.name) && !/\.test\.tsx$/.test(e.name) ? [p] : [];
  });
}

describe("one waiting band", () => {
  it("has no hand-made copy", () => {
    const found = sources(join(APP_ROOT, "app"))
      .map((p) => relative(APP_ROOT, p))
      .filter(
        (file) =>
          file !== THE_BAND &&
          HAND_MADE.test(readFileSync(join(APP_ROOT, file), "utf8"))
      );
    expect(found).toEqual([]);
  });

  it("would catch the copy it replaced", () => {
    expect(
      HAND_MADE.test(
        '<Link\n href={x()}\n className="rounded-lg bg-status-stale/10"'
      )
    ).toBe(true);
  });
});
