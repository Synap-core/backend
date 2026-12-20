/**
 * TRIPWIRE — cell versions are only ever ADDED, by one writer (founder
 * decision, 6 Dec 2026; migration 0480).
 *
 *  1. `widget_definition_versions` is inserted into only by
 *     `services/cells/cell-versions.ts` (`recordCellVersion`, which
 *     `defineCell` calls in the transaction of the write it records).
 *  2. No code updates or deletes a kept version.
 *  3. `widget_definitions.live_version` is set only there; anywhere else it
 *     may only be cleared (`routers/sync.ts` clears it on a replicated write)
 *     or read.
 *
 * Derived, not hand-listed: every non-test `.ts` under packages/ and apps/ is
 * scanned, so a new writer anywhere is caught.
 *
 * What it does NOT see: a write built from a dynamic table name or a column
 * key computed at run time, and SQL assembled across template fragments that
 * split the table name. Granularity is the file: a second insert inside
 * cell-versions.ts would pass.
 */
import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join, relative, sep } from "node:path";
import { stripComments } from "../../../../scripts/strip-comments.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const REPO = join(here, "..", "..", "..", "..");
const THE_WRITER = "packages/api/src/services/cells/cell-versions.ts";
const SYNC = "packages/api/src/routers/sync.ts";

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === "dist" || name === "node_modules" || name.startsWith("."))
      continue;
    const full = join(dir, name);
    if (statSync(full).isDirectory()) walk(full, out);
    else if (
      name.endsWith(".ts") &&
      !name.endsWith(".d.ts") &&
      !/\.(test|spec)\./.test(name) &&
      !full.includes(`${sep}__tests__${sep}`)
    )
      out.push(full);
  }
  return out;
}

/** An INSERT into widget_definition_versions: drizzle call or raw SQL. */
export function insertsCellVersions(source: string): boolean {
  const code = stripComments(source, "ts");
  return (
    /\.insert\(\s*(?:\w+\.)*widgetDefinitionVersions\s*\)/.test(code) ||
    /insert\s+into\s+"?widget_definition_versions"?/i.test(code)
  );
}

/** An UPDATE or DELETE of widget_definition_versions: drizzle call or raw SQL. */
export function rewritesCellVersions(source: string): boolean {
  const code = stripComments(source, "ts");
  return (
    /\.(?:update|delete)\(\s*(?:\w+\.)*widgetDefinitionVersions\s*\)/.test(
      code
    ) ||
    /update\s+"?widget_definition_versions"?\s+set\b/i.test(code) ||
    /delete\s+from\s+"?widget_definition_versions"?/i.test(code) ||
    /truncate\s+(?:table\s+)?"?widget_definition_versions"?/i.test(code)
  );
}

/**
 * A write that SETS `live_version` to something other than NULL: a drizzle
 * object key `liveVersion: <value>` (a select projection
 * `liveVersion: widgetDefinitions.liveVersion` is a read, and the schema's
 * `liveVersion: integer("live_version")` a declaration) or raw SQL
 * `live_version = <value>`.
 */
export function setsLiveVersion(source: string): boolean {
  const code = stripComments(source, "ts");
  for (const m of code.matchAll(/\bliveVersion\s*:\s*([^,}\n]+)/g)) {
    const value = m[1]!.trim();
    if (value === "null") continue;
    if (/^(?:\w+\.)*widgetDefinitions\.liveVersion$/.test(value)) continue;
    // The column's own declaration (`liveVersion: integer("live_version")`).
    if (/^integer\("live_version"\)/.test(value)) continue;
    return true;
  }
  for (const m of code.matchAll(/\blive_version"?\s*=\s*([^\s,;)`]+)/gi)) {
    if (m[1]!.toLowerCase() !== "null") return true;
  }
  return false;
}

const scanned = [
  ...walk(join(REPO, "packages")),
  ...(statSync(join(REPO, "apps"), { throwIfNoEntry: false })
    ? walk(join(REPO, "apps"))
    : []),
];
const rel = (f: string) => relative(REPO, f).split(sep).join("/");
/** Each file read once for the whole suite, not once per check. */
const sources = new Map<string, string>();
const sourceOf = (f: string) => {
  let src = sources.get(f);
  if (src === undefined) sources.set(f, (src = readFileSync(f, "utf8")));
  return src;
};
/**
 * The files `pred` flags, among those whose raw source spells `spelled`.
 * Every detector matches the table or column by name (`widgetDefinitionVersions`
 * / `widget_definition_versions`, `liveVersion` / `live_version`), and
 * stripping comments only removes text, so a file that never spells it cannot
 * match: the comment stripper runs only on the few that do.
 */
const filesWhere = (spelled: RegExp, pred: (s: string) => boolean) =>
  scanned
    .filter((f) => {
      const src = sourceOf(f);
      return spelled.test(src) && pred(src);
    })
    .map(rel)
    .sort();
const VERSIONS_TABLE = /widgetDefinitionVersions|widget_definition_versions/i;
const LIVE_POINTER = /liveVersion|live_version/i;

describe("tripwire: cell versions are only ever added, by one writer", () => {
  it("only cell-versions.ts inserts a version", () => {
    expect(
      filesWhere(VERSIONS_TABLE, insertsCellVersions),
      "A second door keeps cell versions. Keep them through recordCellVersion " +
        "(services/cells/cell-versions.ts), called by defineCell in the " +
        "transaction of the write it records."
    ).toEqual([THE_WRITER]);
  });

  it("nothing updates or deletes a kept version", () => {
    expect(
      filesWhere(VERSIONS_TABLE, rewritesCellVersions),
      "A kept cell version is never changed or removed (founder decision, " +
        "6 Dec 2026): write a new version instead."
    ).toEqual([]);
  });

  it("only cell-versions.ts moves the live pointer (sync may only clear it)", () => {
    expect(
      filesWhere(LIVE_POINTER, setsLiveVersion),
      "widget_definitions.live_version is set only by recordCellVersion, in " +
        "the transaction of the write whose version it points at."
    ).toEqual([THE_WRITER]);
  });

  it("is not vacuous: the scan is wide and sees the writer and the sync clear", () => {
    expect(scanned.length).toBeGreaterThan(500);
    const writer = readFileSync(join(REPO, THE_WRITER), "utf8");
    expect(insertsCellVersions(writer)).toBe(true);
    expect(setsLiveVersion(writer)).toBe(true);
    const sync = stripComments(readFileSync(join(REPO, SYNC), "utf8"), "ts");
    expect(sync).toMatch(/\bliveVersion\s*:\s*null\b/);
  });

  it("the detectors fire on each shape and ignore comments and reads", () => {
    expect(
      insertsCellVersions("await tx.insert(widgetDefinitionVersions).values(v)")
    ).toBe(true);
    expect(
      insertsCellVersions("sql`INSERT INTO widget_definition_versions (x)`")
    ).toBe(true);
    expect(insertsCellVersions("// db.insert(widgetDefinitionVersions)")).toBe(
      false
    );
    expect(
      insertsCellVersions("db.select().from(widgetDefinitionVersions)")
    ).toBe(false);

    expect(
      rewritesCellVersions("db.update(widgetDefinitionVersions).set(x)")
    ).toBe(true);
    expect(
      rewritesCellVersions("db.delete(schema.widgetDefinitionVersions)")
    ).toBe(true);
    expect(
      rewritesCellVersions(
        "sql`delete from widget_definition_versions where x`"
      )
    ).toBe(true);
    expect(
      rewritesCellVersions(
        'sql`UPDATE "widget_definition_versions" SET definition = 1`'
      )
    ).toBe(true);
    expect(
      rewritesCellVersions("db.select().from(widgetDefinitionVersions)")
    ).toBe(false);

    expect(setsLiveVersion(".set({ liveVersion: version })")).toBe(true);
    expect(setsLiveVersion(".set({ liveVersion: 3 })")).toBe(true);
    expect(setsLiveVersion("sql`set live_version = 2`")).toBe(true);
    expect(setsLiveVersion("{ liveVersion: null, role }")).toBe(false);
    expect(
      setsLiveVersion(".select({ liveVersion: widgetDefinitions.liveVersion })")
    ).toBe(false);
    expect(setsLiveVersion("sql`set live_version = null`")).toBe(false);
    expect(setsLiveVersion("if (row.liveVersion != null) {}")).toBe(false);
    expect(setsLiveVersion('liveVersion: integer("live_version"),')).toBe(
      false
    );
  });
});
