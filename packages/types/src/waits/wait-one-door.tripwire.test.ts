/**
 * TRIPWIRE — ONE WRITE DOOR for `waits` (Waits plan W1): only
 * `waits-service.ts` (@synap/database) inserts, updates or deletes a Wait,
 * so every change is a compare-and-set from `waiting` with its durable
 * `wait.*` event in the same transaction. A second writer would end a Wait
 * twice, or end it with no history.
 *
 * Scans every non-test source file of every package and app folder (DERIVED
 * from the folders that exist, never hand-listed), comments stripped, for a
 * write to the table: drizzle `.insert(waits)` / `.update(waits)` /
 * `.delete(waits)` (also `schema.waits`), and raw SQL `INSERT INTO waits`,
 * `UPDATE waits`, `DELETE FROM waits` (quoted or not, any case).
 *
 * WHAT IT DOES NOT SEE (stated): the table under another name (an alias
 * `const w = waits; db.insert(w)`), a write built from string pieces, a
 * `.sql` file (migrations are hand-written and reviewed), or a test (tests
 * stand tables up on purpose).
 */
import { describe, expect, it } from "vitest";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join, relative } from "node:path";
import { stripComments } from "../../../../scripts/strip-comments.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../../../..");
const DOOR = "packages/database/src/services/waits/waits-service.ts";

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) {
      return [
        "node_modules",
        "dist",
        ".next",
        "__tests__",
        "__tripwires__",
        "__fixtures__",
      ].includes(name)
        ? []
        : sources(path);
    }
    return /\.tsx?$/.test(name) &&
      !/\.d\.ts$/.test(name) &&
      !/\.(test|spec)\.tsx?$/.test(name) &&
      !/\.fixtures?\.ts$/.test(name)
      ? [path]
      : [];
  });
}

/** Every package and app folder, derived from the folders that exist. */
function sourceRoots(): string[] {
  return ["packages", "apps"].flatMap((top) =>
    readdirSync(join(ROOT, top))
      .map((name) => join(ROOT, top, name))
      .filter((dir) => statSync(dir).isDirectory())
  );
}

/** A drizzle write to the table (`waits` or `<schema>.waits`). */
const DRIZZLE_WRITE = /\.(insert|update|delete)\(\s*(?:\w+\.)?waits\s*\)/g;
/** A raw SQL write to the table, quoted or not, any case. */
const SQL_WRITE =
  /\b(?:(?:insert\s+into|delete\s+from)\s+(?:"?public"?\.)?"?waits"?(?=[\s(;"`]|$)|update\s+(?:"?public"?\.)?"?waits"?(?:\s+(?:as\s+)?"?\w+"?)?\s+set\b)/gi;

function writesIn(src: string): string[] {
  return [
    ...[...src.matchAll(DRIZZLE_WRITE)].map((m) => m[0]),
    ...[...src.matchAll(SQL_WRITE)].map((m) => m[0]),
  ];
}

describe("waits: one write door (Waits plan W1)", () => {
  it("SELF-CHECK: the patterns see every write form, and no other table", () => {
    for (const write of [
      "await tx.insert(waits).values({})",
      "db.update(waits).set({ state: 'fired' })",
      "db.delete( schema.waits )",
      'sql`INSERT INTO "waits" (id) VALUES (1)`',
      "sql`update waits set state = 'fired'`",
      // An aliased UPDATE is a write too.
      "sql`UPDATE waits w SET state = 'fired' WHERE w.id = 1`",
      'sql`UPDATE public."waits" AS w SET state = 1`',
      "`DELETE FROM public.waits WHERE id = $1`",
    ]) {
      expect(writesIn(write), write).toHaveLength(1);
    }
    for (const other of [
      "db.insert(waitsLog).values({})",
      "db.select().from(waits)",
      "sql`UPDATE waits_archive SET x = 1`",
      "sql`INSERT INTO status_waits (id) VALUES (1)`",
      // Prose ("no update waits for it") is not a write: UPDATE needs SET.
      "`No update waits for ${slug}.`",
      "db.update(statusWaitEpisode)",
    ]) {
      expect(writesIn(other), other).toEqual([]);
    }
  });

  const roots = sourceRoots();
  const files = roots.flatMap(sources);

  it("NON-VACUITY: the scan reads every package and app, the door included, and sees the door write", () => {
    const rel = roots.map((r) => relative(ROOT, r));
    for (const pkg of [
      "packages/types",
      "packages/database",
      "packages/jobs",
      "packages/api",
      "apps/api",
    ]) {
      expect(rel).toContain(pkg);
    }
    expect(files.length).toBeGreaterThan(1000);
    expect(existsSync(join(ROOT, DOOR))).toBe(true);
    const door = writesIn(
      stripComments(readFileSync(join(ROOT, DOOR), "utf8"), "ts")
    );
    // The door's own insert and compare-and-set are seen.
    expect(door.some((w) => w.startsWith(".insert"))).toBe(true);
    expect(door.some((w) => w.startsWith(".update"))).toBe(true);
  });

  it("only waits-service writes the waits table", () => {
    const writers = files
      .map((f) => ({ file: relative(ROOT, f), src: readFileSync(f, "utf8") }))
      // Every write form names the table: only those files are worth stripping.
      .filter(({ src }) => /waits/i.test(src))
      .map(({ file, src }) => ({
        file,
        writes: writesIn(stripComments(src, "ts")),
      }))
      .filter((w) => w.writes.length > 0)
      .map((w) => `${w.file}: ${w.writes.join(" | ")}`);
    expect(
      writers.filter((w) => !w.startsWith(`${DOOR}:`)),
      "A Wait changes only through its one door (createWait, fireWait, lapseWait, cancelWait, supersedeWait in @synap/database): each is a compare-and-set from `waiting` with its wait.* event in the same transaction."
    ).toEqual([]);
  });
});
