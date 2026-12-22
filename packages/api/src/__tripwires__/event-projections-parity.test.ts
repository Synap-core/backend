/**
 * TRIPWIRE `event-projections-parity`: the projection triggers on `events`
 * project exactly what their readers asked the log for.
 *
 * `session_activity` stands in for the liveness read's "newest activity
 * event of a session" (`session-liveness.ts`): its triggers and backfill copy
 * the activity rule (a `.completed` event recorded in a session; an event
 * whose subject is the session row itself counts only for a lifecycle verb)
 * into SQL. `repo_state` stands in for "the newest `dev.repo_snapshot`"
 * (`work-release.ts`, `watcher.ts`). SQL cannot import a TypeScript
 * constant, so this test reads the migrations and holds every SQL copy equal
 * to SESSION_ACTIVITY_RULE: a lifecycle verb or a session subject added in
 * TypeScript alone would make liveness disagree with the activity feed,
 * silently.
 *
 * WHICH MIGRATION (derived, never named): the NEWEST migration that attaches
 * a trigger to the projection's function (`CREATE TRIGGER … EXECUTE FUNCTION
 * synap_project_session_activity()`) is the current rule. It must re-create
 * every trigger an older migration attached to that function, so the rule
 * is whole in one file; older files are history and are not read.
 *
 * WHAT A COPY IS: each `CREATE TRIGGER` on that function (its WHEN) and each
 * backfill (`INSERT INTO session_activity … FROM events …`) of that file.
 * Each must carry `session_id IS NOT NULL`, `type LIKE '%.completed'`, the
 * subject list `subject_type IN (…)` and the lifecycle list
 * `split_part(type, '.', 2) NOT IN (…)`, equal to the constant.
 *
 * TO FIX A RED: change the rule in a NEW migration that re-creates every
 * trigger of the function with the new WHEN (and backfills); never edit a
 * migration that has run on a pod.
 */
import { readdirSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { REPO_SNAPSHOT_EVENT_TYPE } from "@synap-core/types/work-release";
import { SESSION_ACTIVITY_RULE } from "../services/runs/session-liveness.js";

const MIGRATIONS = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../../../database/migrations"
);
const FILES = readdirSync(MIGRATIONS)
  .filter((f) => f.endsWith(".sql"))
  .sort();
const sqlOf = (f: string) =>
  readFileSync(resolve(MIGRATIONS, f), "utf8").replace(/--[^\n]*/g, "");

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Each `CREATE TRIGGER <name> … EXECUTE FUNCTION <fn>(` statement, by name. */
function triggersOf(sql: string, fn: string): Map<string, string> {
  const re = new RegExp(
    String.raw`CREATE\s+TRIGGER\s+(\w+)\s[^;]*?EXECUTE\s+FUNCTION\s+${esc(fn)}\s*\(`,
    "gi"
  );
  return new Map([...sql.matchAll(re)].map((m) => [m[1]!, m[0]]));
}

/** The newest migration attaching `fn`, and every trigger ever attached to it. */
function currentRule(fn: string) {
  const carrying = FILES.filter((f) => triggersOf(sqlOf(f), fn).size > 0);
  const file = carrying.at(-1);
  const ever = new Set(
    carrying.flatMap((f) => [...triggersOf(sqlOf(f), fn).keys()])
  );
  return { file, sql: file ? sqlOf(file) : "", ever };
}

const quoted = (list: string) =>
  [...list.matchAll(/'([^']*)'/g)].map((x) => x[1]!).sort();

/** Every `split_part(<x>.type, '.', 2) NOT IN (…)` list of a text. */
function lifecycleLists(sql: string): string[][] {
  return [
    ...sql.matchAll(
      /split_part\(\s*\w+\.type\s*,\s*'\.'\s*,\s*2\s*\)\s+NOT\s+IN\s*\(([^)]*)\)/gi
    ),
  ].map((m) => quoted(m[1]!));
}

/** Every `<x>.subject_type IN (…)` list of a text (a `NOT IN` is not one). */
function subjectLists(sql: string): string[][] {
  return [...sql.matchAll(/\w+\.subject_type\s+IN\s*\(([^)]*)\)/gi)].map((m) =>
    quoted(m[1]!)
  );
}

/** The backfills of `table` in a text: `INSERT INTO <table> … FROM events …;`. */
function backfillsOf(sql: string, table: string): string[] {
  return [
    ...sql.matchAll(
      new RegExp(
        String.raw`INSERT\s+INTO\s+${esc(table)}\b[^;]*?\bFROM\s+events\b[^;]*;`,
        "gi"
      )
    ),
  ].map((m) => m[0]);
}

describe("event-projections-parity: session_activity", () => {
  const rule = currentRule("synap_project_session_activity");
  const triggers = triggersOf(rule.sql, "synap_project_session_activity");
  const copies = [
    ...[...triggers].map(([name, text]) => ({ name, text })),
    ...backfillsOf(rule.sql, "session_activity").map((text, i) => ({
      name: `backfill #${i + 1}`,
      text,
    })),
  ];

  it("finds the migration that holds the rule (not an empty set)", () => {
    expect(rule.file).toBeDefined();
    expect(triggers.size).toBeGreaterThan(0);
    expect(copies.length).toBeGreaterThan(triggers.size); // and a backfill
  });

  it("the newest migration re-creates every trigger ever attached to the function", () => {
    expect([...rule.ever].filter((t) => !triggers.has(t))).toEqual([]);
  });

  it("every copy keeps `.completed` events of a session only", () => {
    for (const c of copies) {
      expect(c.text, c.name).toMatch(/session_id\s+IS\s+NOT\s+NULL/i);
      expect(c.text, c.name).toMatch(/type\s+LIKE\s+'%\.completed'/i);
    }
  });

  it("every copy's lifecycle list equals SESSION_ACTIVITY_RULE.lifecycleActions", () => {
    for (const c of copies)
      expect(lifecycleLists(c.text), c.name).toEqual([
        [...SESSION_ACTIVITY_RULE.lifecycleActions].sort(),
      ]);
  });

  it("every copy's subject list equals SESSION_ACTIVITY_RULE.sessionSubjects", () => {
    for (const c of copies)
      expect(subjectLists(c.text), c.name).toEqual([
        [...SESSION_ACTIVITY_RULE.sessionSubjects].sort(),
      ]);
  });
});

describe("event-projections-parity: repo_state", () => {
  const rule = currentRule("synap_project_repo_state");

  it("projects the snapshot type the readers read", () => {
    expect(rule.file).toBeDefined();
    const types = [...rule.sql.matchAll(/\.type\s*=\s*'([^']+)'/g)].map(
      (m) => m[1]
    );
    expect(types.length).toBeGreaterThan(0);
    expect(new Set(types)).toEqual(new Set([REPO_SNAPSHOT_EVENT_TYPE]));
  });
});

describe("event-projections-parity: the parsers (self-test)", () => {
  it("see a list, a trigger and a backfill", () => {
    expect(
      lifecycleLists("AND split_part(NEW.type, '.', 2) NOT IN ('b', 'a')")
    ).toEqual([["a", "b"]]);
    expect(
      subjectLists(
        "NEW.subject_type IN ('s', 'f') AND e.subject_type NOT IN ('x')"
      )
    ).toEqual([["f", "s"]]);
    expect([
      ...triggersOf(
        "CREATE TRIGGER t1 AFTER UPDATE OF session_id ON events FOR EACH ROW WHEN (a) EXECUTE FUNCTION f();",
        "f"
      ).keys(),
    ]).toEqual(["t1"]);
    expect(
      backfillsOf(
        "INSERT INTO t AS x (a) VALUES (NEW.a); INSERT INTO t (a) SELECT a FROM events e;",
        "t"
      )
    ).toHaveLength(1);
  });
});
