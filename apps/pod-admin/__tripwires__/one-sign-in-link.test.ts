/**
 * One door to `/login`: every link to the sign-in page is built by
 * `signInHref` (`lib/sign-in-href.ts`).
 *
 * Hand-written `/login?…` links fixed their destination to the page they were
 * first written for. On the onboarding step `/start/access`, "Sign in again"
 * on the recovery codes and authenticator app cards came back to
 * `/settings/security`, not to the step (founder, lab pod on v1.2.12, 19 Dec
 * 2026); `backToSignIn` dropped `refresh=1`; the app page dropped the query.
 *
 * The scanned set is DERIVED: every non-test source file of the app, so a new
 * file joins the scan by existing. A line that is a comment (`*`, `//`, `/*`
 * first) is skipped, so prose may name `/login?return=`.
 *
 * What it does NOT see, stated: a link assembled from pieces (`"/login" +
 * "?return="`, `new URL("/login")` with `searchParams.set`), and `/login?`
 * inside a trailing comment after code (that one fails loudly instead). A
 * bare `/login` with no query (sign-out, setup) is not a sign-in link back
 * anywhere and is allowed.
 */
import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const APP_ROOT = join(fileURLToPath(new URL(".", import.meta.url)), "..");
const SKIP_DIRS = new Set(["node_modules", ".next", ".turbo", "coverage"]);
const THE_DOOR = "lib/sign-in-href.ts";
const LOGIN_LINK = /\/login\?/;
const COMMENT_LINE = /^\s*(\*|\/\/|\/\*)/;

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

/** The code lines of `source` that build a `/login?` link. */
function loginLinks(source: string): string[] {
  return source
    .split("\n")
    .filter((line) => !COMMENT_LINE.test(line) && LOGIN_LINK.test(line));
}

describe("one door to /login", () => {
  const files = sourceFiles().map((f) => relative(APP_ROOT, f));

  it("scans the whole app, not a handful of files (non-vacuity)", () => {
    expect(files.length).toBeGreaterThan(200);
    expect(files).toContain(THE_DOOR);
    expect(files).toContain("proxy.ts");
  });

  it("can still see a /login? link where one is built, and skips prose", () => {
    const door = readFileSync(join(APP_ROOT, THE_DOOR), "utf8");
    expect(loginLinks(door).length).toBeGreaterThan(0);
    expect(
      loginLinks(
        [
          "  window.location.assign(`/login?return=${encodeURIComponent(x)}`);",
          " * bounced to `/login?return=/x` and back.",
          "  // `/login?refresh=1` asks again",
        ].join("\n")
      )
    ).toHaveLength(1);
  });

  it("builds /login? links in the door and nowhere else", () => {
    const strays = files.flatMap((f) =>
      f === THE_DOOR
        ? []
        : loginLinks(readFileSync(join(APP_ROOT, f), "utf8")).map(
            (line) => `${f}: ${line.trim()}`
          )
    );
    expect(strays).toEqual([]);
  });
});
