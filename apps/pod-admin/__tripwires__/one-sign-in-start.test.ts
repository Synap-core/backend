/**
 * One web start of a provider sign-in (P2 slice 4).
 *
 * Review's provide-a-connection ask hand-rolled its own twin of the web
 * connect: its own `connectors.session` call and its own `window.open` of a
 * blank tab (`ask-answer.tsx`), beside the shared door the capability page,
 * an install's setup and the Accounts landing use. Every web sign-in now
 * starts in `useStartSignIn` (`app/_lib/connect/provider-connect.tsx`, over
 * the pure `app/_lib/connect/sign-in.ts`); nothing else calls
 * `connectors.session`.
 *
 * The scanned set is DERIVED: every non-test source file of the app.
 */
import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const APP_ROOT = join(fileURLToPath(new URL(".", import.meta.url)), "..");
const SKIP_DIRS = new Set(["node_modules", ".next", ".turbo", "coverage"]);
const THE_DOOR = "app/_lib/connect/provider-connect.tsx";
const SESSION_CALL = /connectors\.session\.use(Mutation|Query)\b/;
/** A blank tab opened to be pointed later: the sign-in pattern. */
const BLANK_TAB = /window\.open\(\s*["'`]{2}\s*,/;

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

describe("one web start of a sign-in", () => {
  const files = sourceFiles().map((f) => relative(APP_ROOT, f));
  const read = (f: string) => readFileSync(join(APP_ROOT, f), "utf8");

  it("scans the whole app (non-vacuity)", () => {
    expect(files.length).toBeGreaterThan(200);
    expect(files).toContain(THE_DOOR);
    expect(SESSION_CALL.test(read(THE_DOOR))).toBe(true);
  });

  it("calls connectors.session in the door and nowhere else", () => {
    const strays = files.filter(
      (f) => f !== THE_DOOR && SESSION_CALL.test(read(f))
    );
    expect(strays).toEqual([]);
  });

  it("opens no blank sign-in tab of its own anywhere", () => {
    const strays = files.filter((f) => BLANK_TAB.test(read(f)));
    expect(strays).toEqual([]);
  });

  it("Review's provide-a-connection ask starts through the shared door", () => {
    const ask = read("app/(admin)/review/_lib/ask-answer.tsx");
    expect(ask).toMatch(/useStartSignIn\(\)/);
    expect(ask).not.toMatch(/window\.open\(/);
  });
});
