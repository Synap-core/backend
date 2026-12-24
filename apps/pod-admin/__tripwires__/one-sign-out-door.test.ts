/**
 * One sign-out door.
 *
 * The console's sign-out was hand-written twice (top bar, `/forbidden`), each
 * with its own catch that fell back to a reload: when the Kratos call failed
 * (or the pod address was missing, 10 Dec 2026) the person stayed on the page
 * signed in with no word said. The logout calls live ONLY in
 * `lib/kratos-flow.ts` (`signOutInPlace`, `signOutOfConsole`).
 *
 * The scanned set is DERIVED: every non-test source file of the app, so a new
 * file joins the scan by existing. It reads source, so it sees a hand-written
 * logout URL, not one assembled from pieces at run time.
 */
import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const APP_ROOT = join(fileURLToPath(new URL(".", import.meta.url)), "..");
const SKIP_DIRS = new Set(["node_modules", ".next", ".turbo", "coverage"]);
const THE_DOOR = "lib/kratos-flow.ts";
const LOGOUT_CALL = /self-service\/logout/;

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

describe("one sign-out door", () => {
  const files = sourceFiles().map((f) => relative(APP_ROOT, f));

  it("scans the whole app, not a handful of files (non-vacuity)", () => {
    expect(files.length).toBeGreaterThan(200);
    expect(files).toContain(THE_DOOR);
  });

  it("can still see a logout call where one lives", () => {
    const door = readFileSync(join(APP_ROOT, THE_DOOR), "utf8");
    expect(LOGOUT_CALL.test(door)).toBe(true);
  });

  it("holds the logout call in the door and nowhere else", () => {
    const strays = files.filter(
      (f) =>
        f !== THE_DOOR &&
        LOGOUT_CALL.test(readFileSync(join(APP_ROOT, f), "utf8"))
    );
    expect(strays).toEqual([]);
  });
});
