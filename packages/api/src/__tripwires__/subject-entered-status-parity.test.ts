/**
 * `subject_entered_status` (0556) is kept by a trigger whose rule names the
 * transition event types in SQL, twice: the trigger's `WHEN` and the
 * backfill. `lastTransitionAt` reads the projection instead of the log since
 * 0556, so a transition type added to TRANSITION_EVENT_TYPES (@synap/events)
 * and not to the SQL would never project: that subject's "since" would read
 * as unmeasured forever, and no error would say so.
 *
 * WHICH MIGRATION (derived, never named): the newest that attaches
 * `synap_project_subject_entered_status`. Every `type IN (...)` list in it is
 * held equal to TRANSITION_EVENT_TYPES' values.
 *
 * TO FIX A RED: add the type in a NEW migration that re-creates the trigger
 * and backfills that type (never edit a migration that has run on a pod).
 *
 * Cannot see: the rule's other terms (`role`, `from` = `to`); the PGlite test
 * `subject-entered-status.pglite.test.ts` holds those against the log read.
 */
import { readdirSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { TRANSITION_EVENT_TYPES } from "@synap/events";

const MIGRATIONS = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../../../database/migrations"
);
const sqlOf = (f: string) =>
  readFileSync(resolve(MIGRATIONS, f), "utf8").replace(/--[^\n]*/g, "");

const FN = "synap_project_subject_entered_status";

/** The newest migration attaching the projection's function to a trigger. */
function newestAttaching(): string | undefined {
  const attaches = new RegExp(
    String.raw`CREATE\s+TRIGGER\s+\w+\s[^;]*?EXECUTE\s+FUNCTION\s+${FN}\s*\(`,
    "i"
  );
  return readdirSync(MIGRATIONS)
    .filter((f) => f.endsWith(".sql"))
    .sort()
    .filter((f) => attaches.test(sqlOf(f)))
    .at(-1);
}

/** Every `<alias>.type IN ( 'a', 'b', … )` list of `sql`, sorted. */
function typeLists(sql: string): string[][] {
  return [...sql.matchAll(/\b\w+\.type\s+IN\s*\(([^)]*)\)/gi)].map((m) =>
    [...m[1]!.matchAll(/'([^']*)'/g)].map((x) => x[1]!).sort()
  );
}

describe("subject_entered_status: the SQL's transition types are TRANSITION_EVENT_TYPES", () => {
  const file = newestAttaching();

  it("finds the migration that attaches the projection", () => {
    expect(file).toBeDefined();
  });

  it("every type list in it equals TRANSITION_EVENT_TYPES", () => {
    const lists = typeLists(sqlOf(file!));
    // Non-vacuous: the trigger's WHEN and the backfill.
    expect(lists.length).toBeGreaterThanOrEqual(2);
    // Self-check: the scan still reads a literal list.
    expect(typeLists("WHERE e.type IN ('a.b', 'c.d')")).toEqual([
      ["a.b", "c.d"],
    ]);
    const declared = Object.values(TRANSITION_EVENT_TYPES).sort();
    expect(declared.length).toBeGreaterThanOrEqual(7);
    for (const list of lists) expect(list).toEqual(declared);
  });
});

/**
 * The second pointer (0558): the latest move by (recordedAt, timestamp, id),
 * which status-groups' `lastMove` reads (`move_occurred_at`). The trigger's
 * function must write all four `move_*` columns, and move them by that very
 * order: dropping one write leaves `lastMove` reading a stale or empty
 * pointer, with no error. The PGlite test `subject-entered-status-ext.pglite
 * .test.ts` holds the values against the log read.
 */
describe("subject_entered_status: the latest-move pointer is written by the trigger", () => {
  const MOVE_COLUMNS = [
    "move_event_id",
    "move_recorded_at",
    "move_event_at",
    "move_occurred_at",
  ];
  const sql = sqlOf(newestAttaching()!);
  const fn = sql.slice(
    sql.search(
      new RegExp(`CREATE\\s+OR\\s+REPLACE\\s+FUNCTION\\s+${FN}\\b`, "i")
    ),
    sql.search(
      /DROP\s+TRIGGER\s+IF\s+EXISTS\s+trg_events_project_subject_entered_status/i
    )
  );

  it("the function inserts every move column and updates every one", () => {
    expect(fn.length).toBeGreaterThan(0);
    const insertList =
      /INSERT\s+INTO\s+subject_entered_status\s+AS\s+s\s*\(([^)]*)\)/i.exec(
        fn
      )![1]!;
    for (const c of MOVE_COLUMNS) {
      expect(insertList).toContain(c);
      expect(fn).toMatch(new RegExp(String.raw`\b${c}\s*=\s*CASE`));
    }
  });

  it("it moves them by (recordedAt, timestamp, id), the order of lastMove", () => {
    expect(fn).toContain(
      "(s.move_recorded_at, s.move_event_at, s.move_event_id)"
    );
    // A malformed date can never fail an insert into `events`.
    expect(fn).toContain("synap_try_timestamptz(NEW.data->>'recordedAt')");
    expect(fn).toContain("synap_try_timestamptz(NEW.data->>'occurredAt')");
  });

  it("the backfill fills the same pointer", () => {
    const backfill = sql.slice(sql.search(/DO\s+\$backfill\$/i));
    for (const c of MOVE_COLUMNS) expect(backfill).toContain(c);
    expect(backfill).toMatch(/ORDER BY[^;]*rec DESC, ts DESC, id DESC/i);
  });
});
