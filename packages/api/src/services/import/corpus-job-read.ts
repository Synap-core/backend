/**
 * The poll read of one corpus-import job (`GET /import/corpus-job/:jobId`).
 *
 * pg-boss 10.4.2's `getJobById` selects every job column, `data` included, and
 * the corpus job's `data` carries the whole corpus (up to 48 MB of text). The
 * CLI polls every few seconds, so each poll shipped the corpus back to the API.
 * pg-boss has no narrower read, so this selects only what the response needs
 * from its own tables (`pgboss.job`, then `pgboss.archive`, as `getJobById`
 * with `includeArchive` does): the state, the submitter's id (the ownership
 * floor), the output and the timestamps. Postgres still reads the `data` value
 * to extract `userId`; only the corpus no longer travels.
 *
 * `name` comes first in both predicates: `pgboss.job` is partitioned by it.
 */

import { db, drizzleSql, focusSessions, and, eq } from "@synap/database";
import { IMPORT_CORPUS_QUEUE } from "@synap/jobs/workers/import-corpus-worker.js";
import { rowsOf } from "../../utils/execute-rows.js";
import {
  readSessionRunManifest,
  type RunProgress,
} from "../intake/record-session-run-manifest.js";

export interface CorpusJobRow {
  state: string;
  /** The submitter (`data.userId`), for the ownership floor. */
  userId: string | null;
  /** The run session the job was queued for (`data.sessionId`), if any. */
  sessionId: string | null;
  /** The key that queued it (`data.apiKeyId`), when a scoped key did. */
  apiKeyId: string | null;
  output: unknown;
  createdOn: Date | string | null;
  startedOn: Date | string | null;
  completedOn: Date | string | null;
}

interface RawRow {
  state: string;
  user_id: string | null;
  session_id: string | null;
  api_key_id: string | null;
  output: unknown;
  created_on: Date | string | null;
  started_on: Date | string | null;
  completed_on: Date | string | null;
}

/** `null` when no job of this queue has that id (live or archived). */
export async function readCorpusJob(
  jobId: string,
  database: typeof db = db
): Promise<CorpusJobRow | null> {
  for (const table of ["job", "archive"] as const) {
    const rows = rowsOf<RawRow>(
      await database.execute(drizzleSql`
        SELECT state::text AS state,
               data->>'userId' AS user_id,
               data->>'sessionId' AS session_id,
               data->>'apiKeyId' AS api_key_id,
               output,
               created_on,
               started_on,
               completed_on
        FROM ${drizzleSql.raw(`pgboss.${table}`)}
        WHERE name = ${IMPORT_CORPUS_QUEUE}
          AND id = ${jobId}::uuid
        LIMIT 1
      `)
    );
    const row = rows[0];
    if (row) {
      return {
        state: row.state,
        userId: row.user_id,
        sessionId: row.session_id ?? null,
        apiKeyId: row.api_key_id ?? null,
        output: row.output,
        createdOn: row.created_on,
        startedOn: row.started_on,
        completedOn: row.completed_on,
      };
    }
  }
  return null;
}

/**
 * The run's progress as its session records it (`metadata.run.progress`,
 * written by the corpus job), owner-floored: `null` when the session is not
 * the caller's or holds no progress (a job queued before the field existed).
 * A failed read throws: the caller reports it, never as "no progress".
 */
export async function readCorpusRunProgress(
  sessionId: string,
  userId: string,
  database: typeof db = db
): Promise<RunProgress | null> {
  const [row] = await database
    .select({ metadata: focusSessions.metadata })
    .from(focusSessions)
    .where(
      and(eq(focusSessions.id, sessionId), eq(focusSessions.userId, userId))
    )
    .limit(1);
  if (!row) return null;
  return readSessionRunManifest(row.metadata)?.progress ?? null;
}
