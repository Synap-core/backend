/**
 * THE SESSION STATUS WRITE (status-flow plan W2) — the one writer of
 * `focus_sessions.status` once a session exists. Every door that moves a
 * session (the reapers, revive, the stage gates, the check gate, process-sync,
 * the update doors, the close door) calls this; a session is BORN with its
 * first status (create, spawn, schedule), which is not a move.
 *
 * One transaction:
 *   1. lock the rows that match (`sessionId` and/or `where`) AND stand in
 *      `from` — the compare-and-set: a row that moved meanwhile is not
 *      matched, so it is left as it is;
 *   2. ONE UPDATE writes `status = to` and the caller's other columns (`set`)
 *      on exactly those rows;
 *   3. each row whose status actually changed owes its transition
 *      (`focus_session.transition.completed`, the one transition shape,
 *      categories from `SESSION_STATUS_DECLARATION`) through the outbox.
 *
 * Nothing else is decided here: who may move a session, and which statuses a
 * door accepts, stay with the door (the close door stays the only one that
 * writes a terminal status). `updatedAt` is the caller's column like any
 * other: the reapers leave it alone (it is the last-real-activity signal),
 * the doors that ARE activity pass it in `set`.
 *
 * The transitions are not dispatched inline (a caller's own transaction may
 * still be open): the sweeper delivers them within a minute or two.
 */
import { and, asc, eq, inArray, isNull, sql, type SQL } from "drizzle-orm";
import type { PgUpdateSetSource } from "drizzle-orm/pg-core";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import {
  PLANNED_SESSION_STATUS,
  SESSION_STATUSES,
  SESSION_STATUS_DECLARATION,
  type SessionStatus,
} from "@synap-core/types/focus-sessions";
import {
  HOLD_NOT_A_PAUSE_MESSAGE,
  decideMoveHold,
  type Hold,
  type RecordedHold,
  type TransitionCause,
  type WorkUnitTransitionPayload,
} from "@synap-core/types/lifecycle";
import type * as schema from "../../schema/index.js";
import {
  focusSessions,
  type FocusSession,
} from "../../schema/focus-sessions.js";
import { insertTransitionOutbox } from "./transition-outbox.js";
import { bindHoldWaits } from "../waits/hold-waits.js";
import { RUN_HOLDER_CLAIMED_SQL, setRunStatus } from "./run-status.js";
import { playbookRuns } from "../../schema/playbook-runs.js";
import { expirePendingStageGatesOfEndedSessions } from "../../utils/stage-gate-wait.js";
import { fenceSessionRuns } from "../../utils/run-fence.js";
import { markHandedAtSql } from "../../utils/session-started-by.js";
import type { ProposalStatusWriter } from "../../utils/proposal-transition.js";
import {
  HoldRefusedError,
  assertHoldWaitRefOwned,
  listHolds,
} from "./holds.js";
import { LifecycleConflictError } from "./apply-status-move.js";
import {
  buildWorkUnitTransition,
  type WorkUnitActor,
} from "./work-unit-transition.js";

type Db = PostgresJsDatabase<typeof schema>;
type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];
/** A session row's other columns, as an UPDATE sets them (values or SQL). */
type SessionColumnsPatch = Omit<
  PgUpdateSetSource<typeof focusSessions>,
  "status"
>;

export interface SetSessionStatusInput {
  /** The session to move. */
  sessionId?: string;
  /**
   * A set-based predicate (the reapers' sweeps), ANDed with `sessionId` when
   * both are given. One of the two is required.
   */
  where?: SQL;
  /** The compare-and-set: only rows standing in one of these move. */
  from: SessionStatus | readonly SessionStatus[];
  to: SessionStatus;
  /** `userId` defaults to each session's owner (a reaper's bulk move). */
  actor: WorkUnitActor;
  reason?: string | null;
  proposalId?: string | null;
  /** The other columns written in the SAME statement (never the status). */
  set?: SessionColumnsPatch;
  /**
   * What a move into a paused status (`paused`, `stale`) waits on, given by
   * the mover. Absent: refused for an agent (`HoldRefusedError`), else
   * `defaultHold` (`unspecified` when none). A session already paused keeps
   * the hold it had (the reaper's `paused → stale`).
   */
  hold?: Hold | null;
  /** A person's or the system's hold when none is given (the reaper: nobody). */
  defaultHold?: Hold;
  /**
   * RE-HOLD: a row already standing at `to` (a paused status) records ONE
   * move to that same status carrying `hold`, its `since` and `resumeTo`
   * kept: the wait goes on, re-dated (a check gate whose AI judge still
   * cannot run, `regradeAiHeldGate`). Without it a row already at `to` is
   * written and owes nothing. Needs `hold` and a paused `to`.
   */
  rehold?: boolean;
  /** When it really happened (already bounded by the door); default now. */
  occurredAt?: Date | null;
  /** A replay: the app its proposal was filed by (`proposals.app_id`). */
  appId?: string | null;
  /** The move that caused this one (a reaction). */
  cause?: TransitionCause | null;
}

export interface SetSessionStatusResult {
  /** Every row written (a row already at `to` is written, owes nothing). */
  rows: FocusSession[];
  /** One per row whose status changed, owed in the same transaction. */
  transitions: WorkUnitTransitionPayload[];
}

export async function setSessionStatus(
  db: Db | Tx,
  input: SetSessionStatusInput
): Promise<SetSessionStatusResult> {
  if (!input.sessionId && !input.where) {
    throw new Error("setSessionStatus needs a sessionId or a where");
  }
  const from: SessionStatus[] =
    typeof input.from === "string" ? [input.from] : [...input.from];
  // `db.transaction` opens one; a caller's `tx.transaction` a savepoint — the
  // same call at runtime. Narrowed to one member because TS cannot call a
  // union of two generic signatures.
  return (db as Db).transaction(async (tx) => {
    const locked = await tx
      .select({
        id: focusSessions.id,
        status: focusSessions.status,
        userId: focusSessions.userId,
      })
      .from(focusSessions)
      .where(
        and(
          input.sessionId ? eq(focusSessions.id, input.sessionId) : undefined,
          input.where,
          inArray(focusSessions.status, from)
        )
      )
      // One lock order for every writer, so two bulk moves cannot deadlock.
      .orderBy(asc(focusSessions.id))
      .for("update", { of: focusSessions });
    if (locked.length === 0) return { rows: [], transitions: [] };

    // The hold each row's move records — decided BEFORE the write, so a
    // refused pause writes nothing. Rows already paused carry their own.
    const toCategory = SESSION_STATUS_DECLARATION[input.to].category;
    const since = input.occurredAt ?? new Date();
    const carried = new Map<string, RecordedHold>();
    if (toCategory === "paused") {
      const paused = locked.filter(
        (r) => SESSION_STATUS_DECLARATION[r.status].category === "paused"
      );
      for (const h of await listHolds(tx, {
        subjects: paused.map((r) => ({
          subjectType: "focus_session" as const,
          subjectId: r.id,
        })),
      })) {
        carried.set(h.subjectId, h.hold);
      }
    }
    const reholding = input.rehold === true;
    if (reholding && (toCategory !== "paused" || !input.hold)) {
      throw new Error("setSessionStatus: a rehold needs a hold and a pause");
    }
    const holds = new Map<string, RecordedHold | null>();
    for (const r of locked) {
      if (r.status === input.to && !reholding) continue;
      const current = carried.get(r.id) ?? null;
      const decided = decideMoveHold({
        from: r.status,
        fromCategory: SESSION_STATUS_DECLARATION[r.status].category,
        toCategory,
        actorKind: input.actor.kind,
        approved: Boolean(input.proposalId),
        given: input.hold,
        current,
        fallback: input.defaultHold,
        // A re-hold continues the wait: it has stood since the pause began.
        since:
          reholding && r.status === input.to && current
            ? new Date(current.since)
            : since,
        // A session has a holder a resume can wake (`hold.wake`).
        wakeable: true,
      });
      if (!decided.ok) throw new HoldRefusedError(decided);
      // A wait on an answer or a proposal names the session owner's own work.
      if (input.hold) await assertHoldWaitRefOwned(tx, input.hold, r.userId);
      holds.set(r.id, decided.hold);
    }

    // A PLANNED step STARTS when it leaves `forming` for a started status
    // (P1/P3: the wake, or a person or agent starting it): its `startedAt`
    // is that moment, not its birth months before — every clock that reads
    // the start (needs-you's Stopped, recall) then measures the real work.
    // SET expressions read the OLD row, so `status` is the one it left.
    const starts =
      (toCategory === "active" || toCategory === "paused") &&
      input.set?.startedAt === undefined;
    const rows = await tx
      .update(focusSessions)
      .set({
        ...input.set,
        ...(starts
          ? {
              startedAt: sql`CASE WHEN ${focusSessions.status} = ${PLANNED_SESSION_STATUS} THEN now() ELSE ${focusSessions.startedAt} END`,
            }
          : {}),
        status: input.to,
      })
      .where(
        inArray(
          focusSessions.id,
          locked.map((r) => r.id)
        )
      )
      .returning();

    const prior = new Map(locked.map((r) => [r.id, r.status]));
    const transitions = rows
      .filter((row) => prior.get(row.id) !== input.to || holds.has(row.id))
      .map((row) => {
        const was = prior.get(row.id)!;
        return buildWorkUnitTransition({
          subjectType: "focus_session",
          subjectId: row.id,
          from: was,
          to: input.to,
          fromCategory: SESSION_STATUS_DECLARATION[was].category,
          category: SESSION_STATUS_DECLARATION[input.to].category,
          actor: input.actor,
          ownerUserId: row.userId,
          // The session is its own context: the event lands in its history.
          sessionId: row.id,
          reason: input.reason,
          proposalId: input.proposalId,
          workspaceId: row.workspaceId ?? null,
          projectId: row.projectId ?? null,
          trackId: row.trackId ?? null,
          occurredAt: input.occurredAt,
          hold: holds.get(row.id) ?? null,
          appId: input.appId,
          cause: input.cause,
        });
      });
    // A pause's `until`, resume and review are its Wait, in this transaction.
    await bindHoldWaits(tx, transitions);
    await insertTransitionOutbox(tx, transitions);
    // A PLANNED step's own run starts WITH it (P4): the run born `queued`
    // beside it (`runBirthStatus`) and held by its starter moves to
    // `running` in this transaction. A run handed to another agent keeps
    // waiting for that agent's claim.
    const startedPlanned = starts
      ? transitions
          .filter((t) => t.from === PLANNED_SESSION_STATUS)
          .map((t) => t.subjectId)
      : [];
    if (startedPlanned.length > 0) {
      await setRunStatus(tx, {
        where: and(
          inArray(playbookRuns.sessionId, startedPlanned),
          RUN_HOLDER_CLAIMED_SQL
        ),
        from: "queued",
        to: "running",
        actor: input.actor,
        reason: "Its step started.",
      });
    }
    // A session that ENDS takes its pending stage gates with it: an approval
    // of a gate on a closed, failed or cancelled run could only lead nowhere
    // (`stage-gate-wait.ts`). Same transaction, so the end and the expiry
    // land together.
    const ended = transitions
      .filter((t) => t.category === "done" || t.category === "lost")
      .map((t) => t.subjectId);
    if (ended.length > 0) {
      await expirePendingStageGatesOfEndedSessions(
        tx as unknown as ProposalStatusWriter,
        { sessionIds: ended, endedAs: input.to }
      );
      // ...and every worker run still on it is replaced (0510): a laptop that
      // wakes later cannot write to a session that ended.
      await fenceSessionRuns(tx, {
        sessionIds: ended,
        by: "closed",
        actor: input.actor,
      });
    }
    return { rows, transitions };
  });
}

/**
 * A stage move whose caller read another stage: the session's step moved
 * meanwhile (an agent's manual advance racing a step that advanced by
 * itself, W6). Nothing was written. `code` is what the doors duck-type on,
 * like {@link LifecycleConflictError}'s.
 */
export class SessionStageConflictError extends Error {
  readonly code = "STAGE_STALE" as const;
  constructor(
    readonly expectedStage: string | null,
    readonly actualStage: string | null
  ) {
    super(
      `The step moved meanwhile: expected "${expectedStage ?? "none"}", it is now "${actualStage ?? "none"}".`
    );
    this.name = "SessionStageConflictError";
  }
}

/** `current_stage` is the stage the mover read (null: none). */
export function sessionStageIs(stage: string | null): SQL {
  return stage === null
    ? isNull(focusSessions.currentStage)
    : eq(focusSessions.currentStage, stage);
}

/**
 * A session row PATCH that may carry a status — the update doors (tRPC and
 * Hub REST PATCH, the MCP `update_session`, the `focus_session/update`
 * approval replay). With a status it is a move through
 * {@link setSessionStatus} from whatever the session stands at: the doors run
 * their own checks on the row they read first (a closed run stays closed; a
 * terminal status goes to the close door). Without one it is a plain write.
 * Returns the written rows (empty when the session is gone).
 */
export async function writeSessionPatch(
  db: Db | Tx,
  input: {
    sessionId: string;
    /** The row patch; a status in it is a value, never an expression. */
    set: SessionColumnsPatch & { status?: SessionStatus };
    actor: WorkUnitActor;
    proposalId?: string | null;
    /** With a pause: what it waits on (`setSessionStatus`). */
    hold?: Hold | null;
    occurredAt?: Date | null;
    appId?: string | null;
    /**
     * With a status: the status the mover SAW. The move is then a
     * compare-and-set from that status only, and a session that moved
     * meanwhile throws `LifecycleConflictError` (nothing is written), like an
     * entity's `moveStatus`. Absent: from whatever it stands at.
     */
    expectedStatus?: SessionStatus | null;
    /**
     * With a stage in `set`: the stage the mover READ (null: none). The write
     * is then a compare-and-set on `current_stage`, and a session whose step
     * moved meanwhile throws {@link SessionStageConflictError} (nothing is
     * written). Absent: no stage check.
     */
    expectedStage?: string | null;
    /**
     * Told, after the write, what a wholesale roster replace changed when it
     * took an agent OFF: who came off and on, the fence's cause and how many
     * worker runs it fenced. The caller in `@synap/api` says it in the
     * session's room, as every other door that takes an agent off does
     * (`tellRoomOfRosterReplace`); this package cannot reach the room.
     */
    onRosterReplaced?: (change: RosterReplaced) => void;
  }
): Promise<FocusSession[]> {
  // A wholesale roster replace (`agentIds`), in ONE transaction over the row
  // locked first: the agents it BRINGS are marked handed in the same UPDATE
  // (`handedAt`; one it already held keeps its time; a replace names no
  // role, so they wear none: `handedRole`), and the agents it DROPS are
  // handed off, their role cleared in that UPDATE and their worker runs
  // fenced (0510).
  const next = input.set.agentIds;
  // No roster in the patch (or an expression: never read as a list).
  if (next === undefined || (next !== null && !Array.isArray(next)))
    return writeSessionPatchRow(db, input);
  // Set inside the transaction; told to the caller once it committed.
  const out: { replaced?: RosterReplaced } = {};
  const written = await db.transaction(async (tx) => {
    const [locked] = await tx
      .select({ agentIds: focusSessions.agentIds })
      .from(focusSessions)
      .where(eq(focusSessions.id, input.sessionId))
      .for("update");
    const before = Array.isArray(locked?.agentIds) ? locked.agentIds : [];
    const after = Array.isArray(next) ? (next as string[]) : [];
    const added = after.filter((id) => !before.includes(id));
    const dropped = before.filter((id) => !after.includes(id));
    const rows = await writeSessionPatchRow(tx, {
      ...input,
      set:
        added.length > 0 || dropped.length > 0
          ? {
              ...input.set,
              metadata: markHandedAtSql(added, input.set.metadata, {
                unhanded: dropped,
              }),
            }
          : input.set,
    });
    if (rows.length > 0 && dropped.length > 0) {
      // A replace that also BRINGS an agent hands the work on (`reassign`).
      const cause = added.length > 0 ? "reassign" : "handoff";
      const fenced = await fenceSessionRuns(tx, {
        sessionIds: [input.sessionId],
        agentUserIds: dropped,
        by: cause,
        actor: input.actor,
      });
      out.replaced = { cause, added, dropped, fenced };
    }
    return rows;
  });
  if (out.replaced) input.onRosterReplaced?.(out.replaced);
  return written;
}

/** What a wholesale roster replace changed when it took an agent off ({@link writeSessionPatch}). */
export interface RosterReplaced {
  /** `reassign` when the same replace brought an agent, else `handoff`. */
  cause: "reassign" | "handoff";
  /** The agents it put on. */
  added: string[];
  /** The agents it took off (their worker runs fenced). */
  dropped: string[];
  /** Worker runs it fenced (0: none was live). */
  fenced: number;
}

/** {@link writeSessionPatch}'s one row write (its roster bookkeeping is the caller's). */
async function writeSessionPatchRow(
  db: Db | Tx,
  input: Parameters<typeof writeSessionPatch>[1]
): Promise<FocusSession[]> {
  const { status, ...rest } = input.set;
  const stageWhere =
    input.expectedStage === undefined
      ? undefined
      : sessionStageIs(input.expectedStage);
  let rows: FocusSession[];
  if (status === undefined) {
    if (input.hold) {
      throw new HoldRefusedError({
        ok: false,
        code: "HOLD_NOT_A_PAUSE",
        message: HOLD_NOT_A_PAUSE_MESSAGE,
      });
    }
    rows = await db
      .update(focusSessions)
      .set(rest)
      .where(and(eq(focusSessions.id, input.sessionId), stageWhere))
      .returning();
  } else {
    const expected = input.expectedStatus ?? null;
    ({ rows } = await setSessionStatus(db, {
      sessionId: input.sessionId,
      where: stageWhere,
      from: expected ? [expected] : SESSION_STATUSES,
      to: status,
      actor: input.actor,
      proposalId: input.proposalId,
      set: rest,
      hold: input.hold,
      occurredAt: input.occurredAt,
      appId: input.appId,
    }));
  }
  if (rows.length === 0 && (stageWhere || input.expectedStatus)) {
    // Nothing written: gone (empty, as before) or stale (a conflict).
    const [now] = await db
      .select({
        status: focusSessions.status,
        currentStage: focusSessions.currentStage,
      })
      .from(focusSessions)
      .where(eq(focusSessions.id, input.sessionId));
    if (
      now &&
      input.expectedStage !== undefined &&
      (now.currentStage ?? null) !== input.expectedStage
    ) {
      throw new SessionStageConflictError(
        input.expectedStage,
        now.currentStage ?? null
      );
    }
    if (now && input.expectedStatus) {
      throw new LifecycleConflictError(input.expectedStatus, now.status);
    }
  }
  return rows;
}
