/**
 * A STEP'S CHILD RUN SETTLES ON A WAIT (Waits plan W5a, founder decision F4).
 *
 * A stage that `uses` a playbook (or a `forEach` step) is worked by child
 * runs (api `services/playbooks/stage-child.ts`, `stage-for-each.ts`). When a
 * child ENDS (closed, cancelled or failed), its parent's step is settled:
 * the child's outputs handed back, the run advanced, its `onFail` taken, or
 * its agent told (`settleStageChild`). That settle was a reactor on the
 * close event; it is now ONE Wait per child, bound when the child starts:
 *
 *   subject  the PARENT session, part `stage_run:<stageRunId>`;
 *   until    `{ moves: "focus_session:<child>", to: "ended" }` (any end:
 *            `UNTIL_TO_ENDED`; a pause of the child is not an end);
 *   then     `settle_stage_child` (target: the child), registered by the api
 *            (`settleStageChildWaitEffect`): claimed, so two deliveries of
 *            the close settle once;
 *   origin   `stage_child`.
 *
 * No lapse: a child run that never ends is the parent's own hold to review
 * (its pause carries a review date). Writes go through the one door
 * (`waits-service.ts`, tripwire `wait-one-door`).
 */
import { and, eq, inArray, notInArray, sql } from "drizzle-orm";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import { createLogger } from "@synap-core/core";
import { isUuid } from "@synap-core/types/property-render";
import { TERMINAL_SESSION_STATUSES } from "@synap-core/types/focus-sessions";
import { UNTIL_TO_ENDED } from "@synap-core/types/waits";
import type * as schema from "../../schema/index.js";
import { focusSessions } from "../../schema/focus-sessions.js";
import { uuidFromTextSql } from "../../utils/uuid-from-text.js";
import { sessionStageRuns } from "../../schema/session-stage-runs.js";
import {
  createWait,
  type CreateWaitInput,
  type CreateWaitResult,
} from "./waits-service.js";

const logger = createLogger({ module: "stage-child-waits" });

type Db = PostgresJsDatabase<typeof schema>;
type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

/** The `origin` of a step child's Wait. */
export const STAGE_CHILD_WAIT_ORIGIN = "stage_child";

/** One child run of a parent's step, as its Wait names it. */
export interface StageChildWaitSubject {
  /** The parent run's session (the Wait's subject). */
  parentSessionId: string;
  /** The parent's `session_stage_runs` row the child works. */
  stageRunId: string;
  childSessionId: string;
  /** The owner: the person whose run it is. */
  userId: string;
  workspaceId: string | null;
}

/** The Wait a step's child makes. Pure. */
export function stageChildWaitInput(
  p: StageChildWaitSubject,
  since?: Date
): CreateWaitInput {
  return {
    userId: p.userId,
    // A session's space column is text: only a uuid is a Wait's space.
    workspaceId: p.workspaceId && isUuid(p.workspaceId) ? p.workspaceId : null,
    subjectType: "focus_session",
    subjectId: p.parentSessionId,
    subjectPart: `stage_run:${p.stageRunId}`,
    until: {
      moves: `focus_session:${p.childSessionId}`,
      to: UNTIL_TO_ENDED,
    },
    then: {
      kind: "settle_stage_child",
      target: { subjectType: "focus_session", subjectId: p.childSessionId },
      params: { childSessionId: p.childSessionId },
    },
    origin: STAGE_CHILD_WAIT_ORIGIN,
    ...(since ? { since } : {}),
  };
}

/**
 * Bind a step child's Wait (idempotent: the one already waiting is
 * returned, `exists`). A refused bind is logged; the caller's start stands.
 */
export async function bindStageChildWait(
  db: Db | Tx,
  p: StageChildWaitSubject,
  now: Date = new Date()
): Promise<CreateWaitResult> {
  const r = await createWait(db, stageChildWaitInput(p, now), now);
  if (r.status === "invalid") {
    logger.error(
      { ...p, message: r.message, event: "stage_child_wait_invalid" },
      "stage child: its Wait could not be stored — the step will not settle by itself"
    );
  }
  return r;
}

/** The child-run stamp a live child carries (`metadata.stageOf`). */
interface StampedChild {
  id: string;
  userId: string;
  workspaceId: string | null;
  stageOf: { sessionId?: unknown; stageRunId?: unknown } | null;
}

export interface StageChildWaitBackfillCounts {
  /** Live child runs (stamped `stageOf`, not ended). */
  liveChildren: number;
  /**
   * Child runs that ENDED while their step still waits on them (ended
   * between the deploy and this backfill, with no Wait to settle them).
   */
  endedChildren: number;
  created: number;
  existed: number;
  invalid: number;
  /** The Waits of ended children (made or found): met, judged at once. */
  endedWaitIds: string[];
}

/**
 * THE BACKFILL (W5a): every live child run started before its step bound a
 * Wait gets one, `since` now (its end is still to come). So does every
 * child that already ENDED while its step still waits on it (the uses
 * step's row names it, or its `forEach` batch still runs): it ended between
 * the deploy (the close reactor gone) and this backfill, and nothing else
 * would ever settle its step. Its Wait is met at birth (an end that stands
 * meets `to: "ended"`): the caller judges those at once (`endedWaitIds`).
 * Idempotent: a second run creates nothing. Run by the Waits backfill job
 * at boot.
 */
export async function backfillStageChildWaits(
  db: Db,
  now: Date = new Date()
): Promise<StageChildWaitBackfillCounts> {
  const rows = (await db
    .select({
      id: focusSessions.id,
      userId: focusSessions.userId,
      workspaceId: focusSessions.workspaceId,
      stageOf: sql<
        StampedChild["stageOf"]
      >`${focusSessions.metadata} -> 'stageOf'`,
    })
    .from(focusSessions)
    .where(
      and(
        sql`${focusSessions.metadata} ? 'stageOf'`,
        notInArray(focusSessions.status, [...TERMINAL_SESSION_STATUSES])
      )
    )) as StampedChild[];
  const stageOfIndex = sql`${focusSessions.metadata} -> 'stageOf' ->> 'forEachIndex'`;
  const ended = (await db
    .select({
      id: focusSessions.id,
      userId: focusSessions.userId,
      workspaceId: focusSessions.workspaceId,
      stageOf: sql<
        StampedChild["stageOf"]
      >`${focusSessions.metadata} -> 'stageOf'`,
    })
    .from(focusSessions)
    .innerJoin(
      sessionStageRuns,
      eq(
        sessionStageRuns.id,
        uuidFromTextSql(
          sql`${focusSessions.metadata} -> 'stageOf' ->> 'stageRunId'`
        )
      )
    )
    .where(
      and(
        sql`${focusSessions.metadata} ? 'stageOf'`,
        inArray(focusSessions.status, [...TERMINAL_SESSION_STATUSES]),
        eq(sessionStageRuns.status, "waiting_child"),
        // Still waited on: the uses step's row names this child, or this
        // child's forEach batch still runs.
        sql`((${stageOfIndex} IS NULL AND ${sessionStageRuns.childSessionId} = ${focusSessions.id})
          OR (${stageOfIndex} IS NOT NULL AND ${sessionStageRuns.fanOut} -> 'children' -> ((${stageOfIndex})::int) ->> 'status' = 'running'))`
      )
    )) as StampedChild[];
  const counts: StageChildWaitBackfillCounts = {
    liveChildren: rows.length,
    endedChildren: ended.length,
    created: 0,
    existed: 0,
    invalid: 0,
    endedWaitIds: [],
  };
  const bind = async (row: StampedChild, isEnded: boolean) => {
    const parentSessionId = row.stageOf?.sessionId;
    const stageRunId = row.stageOf?.stageRunId;
    if (typeof parentSessionId !== "string" || typeof stageRunId !== "string")
      return;
    const r = await bindStageChildWait(
      db,
      {
        parentSessionId,
        stageRunId,
        childSessionId: row.id,
        userId: row.userId,
        workspaceId: row.workspaceId,
      },
      now
    );
    if (r.status === "invalid") {
      counts.invalid++;
      return;
    }
    if (r.status === "created") counts.created++;
    else counts.existed++;
    // Its end already stands: judged now, not at the safety net.
    if (isEnded) counts.endedWaitIds.push(r.wait.id);
  };
  for (const row of rows) await bind(row, false);
  for (const row of ended) await bind(row, true);
  logger.info(
    counts,
    "stage child backfill: live and ended-unsettled child runs bound to Waits"
  );
  return counts;
}
