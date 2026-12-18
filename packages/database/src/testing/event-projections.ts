/**
 * For tests whose tables are drawn from the drizzle schema (no triggers, no
 * composite keys): put the event projections of 0548 in place as a pod has
 * them (`repo_state`, `session_activity`, their triggers on `events`), from
 * the migration file itself, so a test never runs a hand-copied twin of it.
 * Call it once `events` exists; rows already in `events` are backfilled.
 */
import { readFileSync } from "node:fs";

/** The text of 0548 (src/testing and dist/testing both sit two levels down). */
export const EVENT_PROJECTIONS_SQL = readFileSync(
  new URL("../../migrations/0548_event_projections.sql", import.meta.url),
  "utf8"
);

export async function installEventProjections(
  exec: (sql: string) => Promise<unknown>
): Promise<void> {
  await exec(
    "DROP TABLE IF EXISTS repo_state; DROP TABLE IF EXISTS session_activity;"
  );
  await exec(EVENT_PROJECTIONS_SQL);
}
