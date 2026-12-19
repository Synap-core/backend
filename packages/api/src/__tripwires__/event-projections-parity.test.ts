/**
 * TRIPWIRE `event-projections-parity`: the triggers of 0548 project exactly
 * what their readers asked the log for.
 *
 * `session_activity` stands in for the liveness read's "newest activity
 * event of a session" (`session-liveness.ts`): its trigger and backfill copy
 * the activity rule (a `.completed` event, the session row's bookkeeping
 * excluded except LIVENESS_LIFECYCLE_ACTIONS) into SQL. `repo_state` stands
 * in for "the newest `dev.repo_snapshot`" (`work-release.ts`, `watcher.ts`).
 * SQL cannot import a TypeScript constant, so this test reads the migration
 * and holds both copies equal: a lifecycle action added in TypeScript alone
 * would make liveness miss that activity, silently.
 *
 * TO FIX A RED: change the rule in a NEW migration that replaces the trigger
 * function and its WHEN (never edit 0548 once it has run on a pod), and point
 * `MIGRATION` below at it.
 */
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { REPO_SNAPSHOT_EVENT_TYPE } from "@synap-core/types/work-release";
import { LIVENESS_LIFECYCLE_ACTIONS } from "../services/runs/session-liveness.js";

const MIGRATION = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../../../database/migrations/0548_event_projections.sql"
);
const SQL = readFileSync(MIGRATION, "utf8").replace(/--[^\n]*/g, "");

/** Every `split_part(<x>.type, '.', 2) NOT IN (…)` list of the migration. */
function lifecycleLists(sql: string): string[][] {
  return [
    ...sql.matchAll(
      /split_part\(\s*\w+\.type\s*,\s*'\.'\s*,\s*2\s*\)\s+NOT\s+IN\s*\(([^)]*)\)/gi
    ),
  ].map((m) => [...m[1]!.matchAll(/'([^']*)'/g)].map((x) => x[1]!).sort());
}

describe("event-projections-parity", () => {
  it("the activity rule's lifecycle actions equal LIVENESS_LIFECYCLE_ACTIONS (trigger and backfill)", () => {
    const lists = lifecycleLists(SQL);
    expect(lists).toHaveLength(2);
    for (const l of lists)
      expect(l).toEqual([...LIVENESS_LIFECYCLE_ACTIONS].sort());
  });

  it("the activity rule keeps `.completed` events of a session only", () => {
    expect(SQL.match(/type\s+LIKE\s+'%\.completed'/gi)).toHaveLength(2);
    expect(SQL.match(/session_id\s+IS\s+NOT\s+NULL/gi)).toHaveLength(2);
  });

  it("repo_state projects the snapshot type the readers read", () => {
    const types = [...SQL.matchAll(/\.type\s*=\s*'([^']+)'/g)].map((m) => m[1]);
    expect(types).toEqual([REPO_SNAPSHOT_EVENT_TYPE, REPO_SNAPSHOT_EVENT_TYPE]);
  });

  it("the parser sees a list (self-test)", () => {
    expect(
      lifecycleLists("AND split_part(NEW.type, '.', 2) NOT IN ('b', 'a')")
    ).toEqual([["a", "b"]]);
  });
});
