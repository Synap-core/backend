/**
 * DID THE TURN DO ANYTHING? The pod's own judgment of a run turn the IS
 * reported `completed`, on the write-receipt rule (`write-receipt.ts`): the
 * turn is `applied` when what it did reached the pod, `no_effect` when
 * nothing did. The IS's word says only that the turn did not fail.
 *
 * What counts, since the turn started, attributed to the run's session:
 *   - a playbook that DECLARES outputs: its writes only
 *     (`sessionLastAgentWriteSql`: proposals, applied or pending, and events,
 *     declared outputs included). Its reply is narration;
 *   - a playbook that declares none: its writes or a message in its room
 *     (`sessionLastAgentMarkSql`). Its reply IS the product.
 * Attribution is the session: a dispatched turn carries it on every Hub call
 * (`X-Session-Id`, forwarded with the turn), so its writes are stamped. Writes
 * are never matched by the agent and a time window: Synap AI's agent works
 * every session of its person at once, so that would credit one run with
 * another's work.
 *
 * `pending`: the reply counts and is not saved yet (the IS reports the turn's
 * end before the A2AI worker saves its reply). The caller
 * judges again once it is (`settleRunTurnPersisted`).
 *
 * The turn started when its triggering message was posted (`turnKey`), else
 * at the end of the turn before it, else at the run's start. That instant is
 * read FIRST, at microsecond precision, and both bounds the session's events
 * and room posts (`{ since }`: a constant lower time bound on the `events`
 * hypertable, where each read planned every chunk) and is what they are
 * compared with, so the bound cuts no row the judgment could count. A failed
 * read answers `applied`: an unread turn is never taken for an empty one.
 */
import {
  chatTurns,
  db,
  drizzleSql,
  focusSessions,
  messages,
  sessionLastAgentMarkSql,
  sessionLastAgentWriteSql,
} from "@synap/database";
import { MessageAuthorType } from "@synap/database/schema";
import { createLogger } from "@synap-core/core";
import { isUuid } from "@synap-core/types/property-render";
import { rowsOf } from "../../utils/execute-rows.js";

const logger = createLogger({ module: "turn-effect" });

export type TurnEffect = "applied" | "no_effect" | "pending";

/** The run declares outputs: its frozen definition lists some. */
export function runDeclaresOutputs(definitionSnapshot: unknown): boolean {
  const outputs = (definitionSnapshot as { expectedOutputs?: unknown } | null)
    ?.expectedOutputs;
  return Array.isArray(outputs) && outputs.length > 0;
}

/**
 * When the message `id` was posted, as UTC ISO text at MICROSECOND precision
 * (a JS Date keeps milliseconds: a mark in the same millisecond, before the
 * message, would count), or null when there is no such message.
 */
async function postedAt(id: string): Promise<string | null> {
  const [row] = rowsOf<{ at: string | null }>(
    await db.execute(drizzleSql`
      SELECT to_char(${messages.timestamp} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS at
        FROM ${messages}
       WHERE ${messages.id} = ${id}::uuid`)
  );
  return row?.at ?? null;
}

export async function judgeTurnEffect(p: {
  runId: string;
  sessionId: string;
  definitionSnapshot: unknown;
  turnKey?: string | null;
  /** The end of the turn before this one, else the run's start. */
  since: Date | null;
}): Promise<TurnEffect> {
  const replyCounts = !runDeclaresOutputs(p.definitionSnapshot);
  const key = p.turnKey && isUuid(p.turnKey) ? p.turnKey : null;
  const replyUnsaved =
    replyCounts && key
      ? drizzleSql`EXISTS (SELECT 1 FROM ${chatTurns} WHERE ${chatTurns.userMessageId} = ${key}::uuid AND ${chatTurns.status} = 'running')`
      : drizzleSql`false`;
  try {
    // A run's start is NOT NULL: `-infinity` is the type's case, not a pod's.
    const since =
      (key ? await postedAt(key) : null) ??
      p.since?.toISOString() ??
      "-infinity";
    const marks = replyCounts
      ? sessionLastAgentMarkSql("fs", { since })
      : sessionLastAgentWriteSql("fs", { since });
    const [row] = rowsOf<{ effect: boolean; unsaved: boolean }>(
      await db.execute(drizzleSql`
        SELECT coalesce(${marks} >= ${since}::timestamptz, false) AS effect,
               ${replyUnsaved} AS unsaved
        FROM ${focusSessions} fs
        WHERE fs.id = ${p.sessionId}::uuid
      `)
    );
    if (row?.effect) return "applied";
    return row?.unsaved ? "pending" : "no_effect";
  } catch (err) {
    logger.warn(
      { err, runId: p.runId, sessionId: p.sessionId },
      "the turn's effect could not be read; its completion stands"
    );
    return "applied";
  }
}

/** A tool call a run's turn made that failed: the tool and what it said. */
export interface TurnToolError {
  tool: string;
  error: string;
}

/**
 * The newest failed tool step the agent's replies in the room `channelId`
 * carry since `since` (the replies' `metadata.aiSteps`, saved with each
 * reply: an `error` step names its tool and its error). `null` when none, no
 * room, or the read failed (logged): a stuck run's notice then names none.
 */
export async function lastToolErrorSince(
  channelId: string | null,
  since: string
): Promise<TurnToolError | null> {
  if (!channelId) return null;
  try {
    const [row] = rowsOf<{ tool: string | null; error: string | null }>(
      await db.execute(drizzleSql`
        SELECT s.step->>'toolName' AS tool,
               coalesce(nullif(s.step->>'error', ''), s.step->>'content') AS error
          FROM ${messages} m
         CROSS JOIN LATERAL jsonb_array_elements(
                 CASE WHEN jsonb_typeof(m.metadata->'aiSteps') = 'array'
                      THEN m.metadata->'aiSteps' ELSE '[]'::jsonb END
               ) WITH ORDINALITY AS s(step, n)
         WHERE m.channel_id = ${channelId}::uuid
           AND m."timestamp" >= ${since}::timestamptz
           AND m.author_type = ${MessageAuthorType.AI_AGENT}
           AND m.deleted_at IS NULL
           AND (s.step->>'status' = 'error' OR s.step->>'type' = 'error')
         ORDER BY m."timestamp" DESC, s.n DESC
         LIMIT 1`)
    );
    if (!row?.tool || !row.error?.trim()) return null;
    return { tool: row.tool, error: row.error.trim() };
  } catch (err) {
    logger.warn(
      { err, channelId },
      "the run's last tool error could not be read; its notice names none"
    );
    return null;
  }
}
