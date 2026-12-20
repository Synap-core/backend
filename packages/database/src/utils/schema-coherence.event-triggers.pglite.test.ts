/**
 * REAL-POSTGRES (PGlite) test for the boot-time projection floor
 * (`findMissingEventTriggers`, finding 2c67d194): a pod whose `events` lacks a
 * projection trigger must refuse to boot, since the projection would stop
 * moving without any error.
 *
 * The required list is held equal to the projection triggers the migrations
 * CREATE (derived by scanning `migrations/`: a `CREATE TRIGGER … ON events …
 * EXECUTE FUNCTION synap_project_*`), so a new projection trigger that is not
 * added to the boot list is red here.
 */

import { readdirSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import type { PgTable } from "drizzle-orm/pg-core";
import {
  REQUIRED_EVENT_TRIGGERS,
  findMissingEventTriggers,
} from "./schema-coherence.js";
import { events, repoState } from "../schema/index.js";
import { ddlFor } from "../services/lifecycle/__tests__/lifecycle-pglite.js";

const MIGRATIONS = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../../migrations"
);
const migration = (f: string) =>
  readFileSync(resolve(MIGRATIONS, f), "utf8").replace(/--[^\n]*/g, "");

/** Every projection trigger a migration creates on `events`, by name. */
function projectionTriggersInMigrations(): Map<string, string> {
  const out = new Map<string, string>();
  const files = readdirSync(MIGRATIONS)
    .filter((n) => n.endsWith(".sql"))
    .sort();
  // The first file that creates a trigger is where it was added.
  for (const f of files) {
    for (const m of migration(f).matchAll(
      /CREATE\s+TRIGGER\s+(\w+)\s+AFTER\s[^;]*?\bON\s+(?:public\.)?events\s[^;]*?EXECUTE\s+FUNCTION\s+synap_project_\w+\s*\(/gi
    ))
      if (!out.has(m[1]!)) out.set(m[1]!, f);
  }
  return out;
}

let pg: PGlite;

/** postgres.js `sql\`…\`` shape: interpolations become $n params, rows returned. */
function queryOver(db: PGlite) {
  return async <T>(
    strings: TemplateStringsArray,
    ...values: unknown[]
  ): Promise<T> => {
    const text = strings.reduce(
      (acc, s, i) => acc + s + (i < values.length ? `$${i + 1}` : ""),
      ""
    );
    const res = await db.query(text, values);
    return res.rows as T;
  };
}

const names = (r: ReadonlyArray<{ name: string }>) => r.map((t) => t.name);

beforeEach(async () => {
  pg = new PGlite();
  await pg.exec(ddlFor(events as unknown as PgTable));
}, 120_000);

afterEach(async () => {
  await pg?.close();
});

describe("findMissingEventTriggers — the projection floor", () => {
  it("the boot list names every projection trigger the migrations create, where it was added", () => {
    const created = projectionTriggersInMigrations();
    // Non-vacuous: 0548 creates two, 0549 one, 0550 three, 0554 two.
    expect(created.size).toBeGreaterThanOrEqual(8);
    expect(
      REQUIRED_EVENT_TRIGGERS.map((t) => [t.name, t.addedBy]).sort()
    ).toEqual([...created.entries()].sort());
  });

  it("an `events` with no projection trigger reports all of them", async () => {
    expect(names(await findMissingEventTriggers(queryOver(pg)))).toEqual(
      names(REQUIRED_EVENT_TRIGGERS)
    );
  });

  it("a pod that ran 0548 but not 0549, 0550 or 0554 reports their triggers", async () => {
    await pg.exec(migration("0548_event_projections.sql"));
    expect(names(await findMissingEventTriggers(queryOver(pg)))).toEqual([
      "trg_events_project_session_activity_upd",
      "trg_events_project_session_agent_clock",
      "trg_events_session_agent_clock_update",
      "trg_events_session_agent_clock_delete",
      "trg_events_project_subject_entered_status",
      "trg_events_project_repo_state_restamp",
    ]);
  });

  it("after 0548, 0549, 0550 and 0554 nothing is missing", async () => {
    await pg.exec(migration("0548_event_projections.sql"));
    await pg.exec(migration("0549_session_activity_on_back_stamp.sql"));
    await pg.exec(migration("0550_session_agent_clock.sql"));
    await pg.exec(migration("0554_subject_entered_status.sql"));
    expect(await findMissingEventTriggers(queryOver(pg))).toEqual([]);
  });

  it("a trigger of the same name on another table does not count", async () => {
    await pg.exec(ddlFor(repoState as unknown as PgTable));
    await pg.exec(`
      CREATE FUNCTION noop() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RETURN NULL; END $$;
      CREATE TRIGGER trg_events_project_repo_state AFTER INSERT ON repo_state
        FOR EACH ROW EXECUTE FUNCTION noop();
    `);
    expect(names(await findMissingEventTriggers(queryOver(pg)))).toContain(
      "trg_events_project_repo_state"
    );
  });
});
