/**
 * For tests whose tables are drawn from the drizzle schema (no triggers, no
 * composite keys): put the event projections in place as a pod has them
 * (`repo_state`, `session_activity`, `session_agent_clock`,
 * `subject_entered_status`, their triggers on `events`: 0548, then 0549's
 * back-stamp trigger, then 0550, then 0556, then 0558, then 0559, then 0566), from the
 * migration files themselves, so a test never runs a hand-copied twin of
 * them. REBUILD of `subject_entered_status` (0556's SQL alone no longer works
 * on a populated table: its ON CONFLICT key changed to four columns), in ONE
 * transaction: `BEGIN; LOCK TABLE events IN SHARE ROW EXCLUSIVE MODE;
 * TRUNCATE subject_entered_status;` then 0558's SQL again, then `COMMIT;`. The
 * lock is the point: the trigger's guard skips the backfill when a live row
 * lands first, and the lock fixes the order (events, then the projection).
 * Call it once `events` exists; rows already in `events` are backfilled.
 */
import { readFileSync } from "node:fs";

/** The migrations that build the projections, in the order a pod runs them. */
const PROJECTION_MIGRATIONS = [
  "0548_event_projections.sql",
  "0549_session_activity_on_back_stamp.sql",
] as const;

/** Their text (src/testing and dist/testing both sit two levels down). */
export const EVENT_PROJECTIONS_SQL = PROJECTION_MIGRATIONS.map((f) =>
  readFileSync(new URL(`../../migrations/${f}`, import.meta.url), "utf8")
).join("\n");

/** The text of 0550: the needs-you agent clock per session. */
export const SESSION_AGENT_CLOCK_SQL = readFileSync(
  new URL("../../migrations/0550_session_agent_clock.sql", import.meta.url),
  "utf8"
);

/** The text of 0556: when each subject last entered its status, and repo_state's back-stamp. */
export const SUBJECT_ENTERED_STATUS_SQL = readFileSync(
  new URL("../../migrations/0556_subject_entered_status.sql", import.meta.url),
  "utf8"
);

/** The text of 0558: the entered-status projection keyed by role and status, with the second pointer. */
export const SUBJECT_ENTERED_STATUS_EXT_SQL = readFileSync(
  new URL(
    "../../migrations/0558_subject_entered_status_ext.sql",
    import.meta.url
  ),
  "utf8"
);

/** The text of 0559: repo_state follows only snapshots a hold acts on (after 0556's back-stamp trigger). */
export const REPO_STATE_ACTING_TRUST_SQL = readFileSync(
  new URL(
    "../../migrations/0559_repo_state_acting_trust_only.sql",
    import.meta.url
  ),
  "utf8"
);

/** The text of 0566: the back-stamp function of repo_state, without the uuid-to-text cast. */
export const REPO_STATE_RESTAMP_NO_CAST_SQL = readFileSync(
  new URL(
    "../../migrations/0566_repo_state_restamp_no_cast.sql",
    import.meta.url
  ),
  "utf8"
);

export async function installEventProjections(
  exec: (sql: string) => Promise<unknown>
): Promise<void> {
  await exec(
    "DROP TABLE IF EXISTS repo_state; DROP TABLE IF EXISTS session_activity; DROP TABLE IF EXISTS session_agent_clock; DROP TABLE IF EXISTS subject_entered_status;"
  );
  await exec(EVENT_PROJECTIONS_SQL);
  await exec(SESSION_AGENT_CLOCK_SQL);
  await exec(SUBJECT_ENTERED_STATUS_SQL);
  await exec(SUBJECT_ENTERED_STATUS_EXT_SQL);
  await exec(REPO_STATE_ACTING_TRUST_SQL);
  await exec(REPO_STATE_RESTAMP_NO_CAST_SQL);
}

/**
 * The live test's probe of a TimescaleDB fact 0548 relies on: a row trigger
 * fires for an insert into a COMPRESSED chunk. A scratch hypertable `ev` in
 * its own schema (not a copy of `events`: four columns, one compressed
 * chunk), then a row trigger on it writing to `seen`. Kept here, outside the
 * test files, as the pglite-ddl-ratchet's path rule allows: it is a probe
 * rig, not the pod's schema.
 */
export const compressedProbeTableSql = (schema: string): string => `
      CREATE SCHEMA ${schema};
      CREATE TABLE ${schema}.ev (
        "timestamp" timestamptz NOT NULL,
        user_id text NOT NULL,
        subject_type text NOT NULL,
        type text NOT NULL
      );
      SELECT create_hypertable('${schema}.ev', 'timestamp', chunk_time_interval => INTERVAL '7 days');
      ALTER TABLE ${schema}.ev SET (
        timescaledb.compress,
        timescaledb.compress_segmentby = 'user_id, subject_type',
        timescaledb.compress_orderby = 'timestamp DESC'
      );
      INSERT INTO ${schema}.ev VALUES
        ('2026-01-05', 'u1', 'entity', 'entity.create.completed');
    `;

export const compressedProbeTriggerSql = (schema: string): string => `
      CREATE TABLE ${schema}.seen (id text PRIMARY KEY);
      CREATE FUNCTION ${schema}.note() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        INSERT INTO ${schema}.seen VALUES (NEW.type || '@' || NEW."timestamp"::text);
        RETURN NULL;
      END $$;
      CREATE TRIGGER seen AFTER INSERT ON ${schema}.ev
        FOR EACH ROW WHEN (NEW.subject_type = 'ci_run')
        EXECUTE FUNCTION ${schema}.note();
    `;
