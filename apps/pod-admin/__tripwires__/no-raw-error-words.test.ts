/**
 * No raw server error as a person's words, on any screen (P2 slice 7, then
 * founder 16 Dec: every error is readable words).
 *
 * tRPC hands a page zod issue arrays, SQL fragments, HTTP statuses and stack
 * lines as `error.message`. The words a person reads come from
 * `readableError` (one short plain sentence, else nothing) or `personError`
 * (that, else a sentence of ours). The raw text may still sit in an
 * `ErrorNote` `detail` disclosure (`detail={…}`), or feed a classifier
 * (`classify(err.message)`), which this does not match. A line whose raw
 * text is never drawn (a log, a diagnostic behind Details) says so with a
 * `raw-detail: why` comment on it or on the line above.
 *
 * Matched (on one line): a toast `description:`/`title:`, a `message:`
 * field, a `set…(...)` state, a `{...}` JSX child or prop, a template
 * splice, or an `err instanceof Error ? err.message` fallback.
 *
 * Every non-test source file under `app/` is scanned, so a new screen is
 * held from its first commit. `NOT_YET` lists folders another lane owns; it
 * may only shrink.
 */
import { describe, expect, it } from "vitest";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const APP_ROOT = join(fileURLToPath(new URL(".", import.meta.url)), "..");

/** Folders another lane is rewriting, with the reason. */
const NOT_YET: Readonly<Record<string, string>> = {
  "app/(admin)/knowhow/": "the Know-how lane owns these pages (UX round 2)",
};

const RAW = [
  // a toast's description / title, or a `message:` field
  /\b(description|title|message|error):\s*[\w.?]*\b(err|error|e)\??\.message\b/,
  // a JSX child or prop, alone or with a fallback
  /\{\s*[\w.?]*\b(err|error)\??\.message\s*(\}|\|\||\?\?)/,
  // `err instanceof Error ? err.message : …` handed on as words
  /\b(err|e|error)\s+instanceof\s+Error\s*\?\s*(err|e|error)\.message\b/,
  // setError(err.message), setNote(x.error.message): a state shown as words
  /\bset[A-Z]\w*\(\s*[\w.?]*\b(err|error)\??\.message\b/,
  // a template literal splicing it into a sentence
  /\$\{\s*[\w.?]*\b(err|error)\??\.message\b/,
];

function sourceFiles(path: string): string[] {
  const abs = join(APP_ROOT, path);
  if (!existsSync(abs)) return [];
  if (statSync(abs).isFile()) return [abs];
  const out: string[] = [];
  for (const entry of readdirSync(abs, { withFileTypes: true })) {
    const p = join(abs, entry.name);
    if (entry.isDirectory()) out.push(...sourceFiles(relative(APP_ROOT, p)));
    else if (
      /\.(ts|tsx)$/.test(entry.name) &&
      !/\.test\.tsx?$/.test(entry.name)
    )
      out.push(p);
  }
  return out;
}

function rawSites(source: string, file: string): string[] {
  const lines = source.split("\n");
  return lines.flatMap((line, i) =>
    RAW.some((re) => re.test(line)) &&
    // The pod's sentence through the door, or the raw text kept as an
    // ErrorNote's `detail` disclosure (never the headline).
    !/readableError\(|personError\(|\bdetail=\{/.test(line) &&
    !/raw-detail:/.test(`${lines[i - 1] ?? ""}\n${line}`)
      ? [`${file}:${i + 1}: ${line.trim()}`]
      : []
  );
}

const fileSites = (file: string) =>
  rawSites(readFileSync(join(APP_ROOT, file), "utf8"), file);

describe("no raw error words on any screen", () => {
  const files = sourceFiles("app").map((f) => relative(APP_ROOT, f));
  const held = (f: string) =>
    !Object.keys(NOT_YET).some((dir) => f.startsWith(dir));

  it("scans the screens (non-vacuity)", () => {
    expect(files.length).toBeGreaterThan(300);
    expect(files).toContain("app/accounts/connect/_lib/accounts-connect.tsx");
  });

  it.each([
    "description: err.message,",
    "<p>{list.error.message || fallback}</p>",
    "setError(err instanceof Error ? err.message : fallback);",
    "message={`Couldn't read. ${list.error?.message ?? \"\"}`}",
  ])("can see a raw error: %s", (line) => {
    expect(rawSites(line, "x")).toHaveLength(1);
  });

  it("says no raw error.message to a person", () => {
    expect(files.filter(held).flatMap(fileSites)).toEqual([]);
  });

  it("the ledger only shrinks: each entry still has a raw site", () => {
    const fixed = Object.keys(NOT_YET).filter(
      (dir) =>
        !files.filter((f) => f.startsWith(dir)).some((f) => fileSites(f).length)
    );
    expect(fixed).toEqual([]);
  });
});
