/**
 * WHAT A GOAL HOLDS — the pod half (work model W2, 2026-10-23).
 *
 * A goal (a track) holds an end state, 0 or 2–5 criteria, drop conditions, a
 * kind of work and an uncertainty level (0345); per criterion, the judge's
 * acceptance. This file owns:
 *
 *   · the INPUT of those fields, shared by every door (`trackGoalInputSchema`,
 *     `parseTrackGoalInput`) and the patch they resolve to
 *     (`resolveTrackGoalPatch`) — the write itself is the tracks service's
 *     (`startTrack`, `setTrackDirection` / `applyTrackDirection`);
 *   · the READ of a goal's criteria (`readGoalCriteria` — the session reader
 *     `readCriteria`, plus each entry's stored `acceptance`);
 *   · the DERIVED facts every track read returns (`loadTrackGoalFacts`):
 *     each criterion's mark, `inReview` (the pure rules in
 *     `@synap-core/types/units`, `deriveGoalCriteria`, `goalInReview`) and
 *     `waitingOn` (THE collector, `readWaitingOnFor`), never stored;
 *   · WHO JUDGES a goal (`isGoalJudge`) — the participants' answer
 *     (`loadGoalJudge`: the judge seat, else the owner), never re-derived.
 */

import { TRPCError } from "@trpc/server";
import { z } from "zod";
import {
  and,
  drizzleSql,
  eq,
  inArray,
  notInArray,
  or,
  focusSessions,
  getDb,
  links,
  sessionEvaluations,
  type TrackGoalPatch,
  uuidFromTextSql,
} from "@synap/database";
import {
  PROJECT_TRACK_UNCERTAINTY_LEVELS,
  PROJECT_TRACK_WORK_KINDS,
  type ProjectTrack,
  type ProjectTrackUncertainty,
  type ProjectTrackWorkKind,
} from "@synap/database/schema";
import { readCriteria, type SessionCriterion } from "@synap/playbooks";
import {
  GOAL_END_STATE_MAX,
  checkGoalCriteriaCount,
  deriveGoalCriteria,
  sameCriterionCheck,
  goalInReview,
  operationPeriodReading,
  operationWeekStart,
  isTrackUncertainty,
  isTrackWorkKind,
  readGoalCriterionAcceptance,
  type CriterionCheckContract,
  type GoalCriterionAcceptance,
  type GoalCriterionClaim,
  type GoalCriterionServer,
  type GoalCriterionView,
  type GoalRunFacts,
  type OperationPeriodReading,
  type TrackUncertainty,
  type TrackWorkKind,
  type WaitingOnMark,
} from "@synap-core/types/units";
import {
  OPEN_SESSION_STATUSES,
  TERMINAL_SESSION_STATUSES,
  isTerminalSessionStatus,
  resolveSessionTitle,
} from "@synap-core/types/focus-sessions";
import {
  GOAL_LOOP_DEFAULT_ON,
  GOAL_LOOP_MAX_PER_WEEK,
  readGoalLoop,
} from "@synap-core/types/units";
import { sessionCriteriaSchema } from "../../schemas/session-criteria.js";
import { grantReadPredicate } from "../../access/grant-read.js";
import { sessionReadableWhere } from "../../access/session-visibility.js";
import { COUNT_WITHHELD, countReader } from "./goal-count-reader.js";
import {
  loadGoalJudge,
  loadGoalSeats,
  loadGoalOwner,
  participantDisplayNames,
} from "./track-participant-store.js";

// ── input ───────────────────────────────────────────────────────────────────

/** An end state is a short paragraph, not a document. */
export const TRACK_END_STATE_MAX = GOAL_END_STATE_MAX;
/** A drop condition is one line; a goal names at most a handful. */
export const TRACK_DROP_CONDITION_MAX = 280;
export const TRACK_DROP_CONDITIONS_MAX = 5;

/**
 * What a goal holds, as a caller may write it. Each field WHOLE: absent
 * leaves it, `null` clears it. `confirmKind: true` is a PERSON confirming
 * the kind of work and uncertainty already stored (the AI proposed them). A
 * criterion's `acceptance` is never accepted here: the strict criterion
 * schema refuses it — the acceptance door is its only writer.
 */
export const trackGoalInputSchema = z
  .object({
    endState: z.string().trim().max(TRACK_END_STATE_MAX).nullable().optional(),
    criteria: sessionCriteriaSchema.nullable().optional(),
    dropConditions: z
      .array(z.string().trim().min(1).max(TRACK_DROP_CONDITION_MAX))
      .max(TRACK_DROP_CONDITIONS_MAX)
      .nullable()
      .optional(),
    workKind: z.enum(PROJECT_TRACK_WORK_KINDS).nullable().optional(),
    uncertainty: z.enum(PROJECT_TRACK_UNCERTAINTY_LEVELS).nullable().optional(),
    confirmKind: z.boolean().optional(),
    /**
     * The goal's loop (W4): `on` — it proposes its next run while a required
     * criterion is unmet; `perWeek` — its budget (absent keeps the stored one,
     * else the default). Switching it on again is "try again" after a stop.
     * `null` clears it (off). An agent's switch-on is always a proposal.
     */
    loop: z
      .object({
        on: z.boolean(),
        perWeek: z.number().int().min(1).max(GOAL_LOOP_MAX_PER_WEEK).optional(),
      })
      .strict()
      .nullable()
      .optional(),
  })
  .strict();
export type TrackGoalInput = z.infer<typeof trackGoalInputSchema>;

/** The goal fields, by name — what a door or a proposal payload may carry. */
export const TRACK_GOAL_INPUT_KEYS = [
  "endState",
  "criteria",
  "dropConditions",
  "workKind",
  "uncertainty",
  "confirmKind",
  "loop",
] as const satisfies ReadonlyArray<keyof TrackGoalInput>;
// Every input field is listed: a field added to the schema and not here
// would never ride a proposal — stop the build instead.
type _AllGoalKeys = [
  Exclude<keyof TrackGoalInput, (typeof TRACK_GOAL_INPUT_KEYS)[number]>,
] extends [never]
  ? true
  : never;
const _allGoalKeys: _AllGoalKeys = true;
void _allGoalKeys;

/** The goal fields present on `bag` (a door's args, a proposal's payload). */
export function pickTrackGoalInput(
  bag: Record<string, unknown> | null | undefined
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (!bag) return out;
  for (const k of TRACK_GOAL_INPUT_KEYS) {
    if (k in bag && bag[k] !== undefined) out[k] = bag[k];
  }
  return out;
}

export function hasTrackGoalInput(bag: Record<string, unknown>): boolean {
  return Object.keys(pickTrackGoalInput(bag)).length > 0;
}

/**
 * Parse a goal patch, refusing it in words an agent can act on: the schema,
 * then the 2–5 rule (decision 1) — a goal has no criteria, or 2 to 5.
 */
export function parseTrackGoalInput(raw: unknown): TrackGoalInput {
  const parsed = trackGoalInputSchema.safeParse(raw ?? {});
  if (!parsed.success) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: `Invalid goal: ${parsed.error.issues
        .map((i) => `${i.path.join(".") || "goal"} ${i.message}`)
        .join("; ")}.`,
    });
  }
  const criteria = parsed.data.criteria;
  if (criteria) {
    const refusal = checkGoalCriteriaCount(criteria.length);
    if (refusal) throw new TRPCError({ code: "BAD_REQUEST", message: refusal });
  }
  return parsed.data;
}

/**
 * A NEW goal's loop when its start names none: {@link GOAL_LOOP_DEFAULT_ON}
 * for a goal with criteria (OFF until the founder confirms), else untouched.
 * Applied at birth only — a stored goal with no loop always reads OFF.
 */
export function withBirthLoopDefault(input: TrackGoalInput): TrackGoalInput {
  if (input.loop !== undefined || !input.criteria?.length) return input;
  return GOAL_LOOP_DEFAULT_ON ? { ...input, loop: { on: true } } : input;
}

/**
 * An agent switching a goal's loop on is ALWAYS a proposal a person approves
 * (the loop then files work in the owner's name every week) — the gate's
 * `forcePropose`, whatever a governance rule would auto-approve.
 */
export function agentSwitchesLoopOn(
  input: TrackGoalInput,
  agentUserId: string | null | undefined
): boolean {
  return Boolean(agentUserId) && input.loop?.on === true;
}

// ── stored reads ────────────────────────────────────────────────────────────

/** A goal criterion as stored: the session criterion + the judge's decision. */
export type GoalCriterion = SessionCriterion & {
  acceptance: GoalCriterionAcceptance | null;
};

/**
 * A goal's criteria — the SAME tolerant reader as a session's
 * (`readCriteria`), plus each entry's stored `acceptance` (which
 * `readCriteria` does not know and would drop).
 */
export function readGoalCriteria(raw: unknown): GoalCriterion[] {
  const entries = Array.isArray(raw) ? raw : [];
  const acceptanceOf = new Map<string, unknown>();
  for (const e of entries) {
    if (
      e &&
      typeof e === "object" &&
      typeof (e as { key?: unknown }).key === "string"
    ) {
      const key = (e as { key: string }).key;
      if (!acceptanceOf.has(key)) {
        acceptanceOf.set(key, (e as { acceptance?: unknown }).acceptance);
      }
    }
  }
  return readCriteria(entries).map((c) => ({
    ...c,
    acceptance: readGoalCriterionAcceptance(acceptanceOf.get(c.key)),
  }));
}

/**
 * The goal's criteria as its grades are read against them: each with when it
 * was last changed (`askedSince`, stamped by {@link resolveTrackGoalPatch}).
 * Only for the derivations: a view never carries it, so a client that sends
 * the criteria back is not refused for a key it cannot write.
 */
export function readAskedCriteria(
  raw: unknown
): Array<GoalCriterion & { askedSince?: string }> {
  const since = new Map<string, string>();
  for (const e of Array.isArray(raw) ? raw : []) {
    const { key, askedSince } = (e ?? {}) as Record<string, unknown>;
    if (typeof key === "string" && !since.has(key)) {
      since.set(
        key,
        typeof askedSince === "string" && !Number.isNaN(Date.parse(askedSince))
          ? askedSince
          : ""
      );
    }
  }
  return readGoalCriteria(raw).map((c) => {
    const askedSince = since.get(c.key);
    return askedSince ? { ...c, askedSince } : c;
  });
}

/** A goal's drop conditions — a list of non-blank lines; anything else reads as none. */
export function readDropConditions(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((v): v is string => typeof v === "string" && v.trim() !== "")
    .map((v) => v.trim());
}

/** The end state, trimmed; blank reads as unsaid. */
export function readEndState(raw: unknown): string | null {
  return typeof raw === "string" && raw.trim() ? raw.trim() : null;
}

/** Same statement and same check: a decision about it still describes it. */
function sameCriterionContract(a: SessionCriterion, b: SessionCriterion) {
  return (
    sameCriterionCheck(a.key, a, b) &&
    (a.required !== false) === (b.required !== false)
  );
}

// ── the patch a goal write resolves to ───────────────────────────────────────

type StoredGoal = Pick<
  ProjectTrack,
  | "loop"
  | "endState"
  | "criteria"
  | "dropConditions"
  | "workKind"
  | "uncertainty"
  | "kindConfirmedBy"
>;

/**
 * Resolve a parsed goal input against what is stored into the patch to write
 * — or `null` when nothing would change. `confirmedBy` is the PERSON whose
 * write this is (`null` for an agent's write applied without review):
 *   · a person writing the kind of work or uncertainty confirms them;
 *   · an agent changing either un-confirms them (it is a proposal of the
 *     AI's again until a person confirms);
 *   · `confirmKind` is a person's alone, and needs a kind or uncertainty.
 * Criteria are written whole; a criterion whose statement and check did not
 * change keeps the judge's decision on it, a changed one loses it (the
 * decision was about a different contract) and is stamped `askedSince`, as is
 * one added to a goal that already runs: a grade that did not keep what it
 * graded is then of the former one.
 */
export function resolveTrackGoalPatch(
  stored: StoredGoal | null,
  input: TrackGoalInput,
  confirmedBy: string | null,
  now: Date = new Date()
): TrackGoalPatch | null {
  const patch: TrackGoalPatch = {};
  let changed = false;

  if (input.endState !== undefined) {
    const next = readEndState(input.endState);
    if (next !== readEndState(stored?.endState)) {
      patch.endState = next;
      changed = true;
    }
  }

  if (input.dropConditions !== undefined) {
    const next = readDropConditions(input.dropConditions ?? []);
    const before = readDropConditions(stored?.dropConditions);
    if (JSON.stringify(next) !== JSON.stringify(before)) {
      patch.dropConditions = next.length > 0 ? next : null;
      changed = true;
    }
  }

  if (input.criteria !== undefined) {
    const before = readAskedCriteria(stored?.criteria);
    const beforeByKey = new Map(before.map((c) => [c.key, c]));
    const next = readCriteria(input.criteria ?? []).map((c) => {
      const prior = beforeByKey.get(c.key);
      // New on a goal that already runs: it asks since now, so a key taken off
      // and added back harder does not find its old, unrecorded grades met.
      if (!prior) return stored ? { ...c, askedSince: now.toISOString() } : c;
      const askedSince = sameCriterionCheck(c.key, prior, c)
        ? prior.askedSince
        : now.toISOString();
      return {
        ...c,
        ...(prior.acceptance && sameCriterionContract(prior, c)
          ? { acceptance: prior.acceptance }
          : {}),
        ...(askedSince ? { askedSince } : {}),
      };
    });
    if (
      JSON.stringify(next) !== JSON.stringify(before.map(stripNullAcceptance))
    ) {
      patch.criteria = next.length > 0 ? next : null;
      changed = true;
    }
  }

  const kindIn =
    input.workKind !== undefined &&
    (input.workKind ?? null) !== (stored?.workKind ?? null);
  const uncertaintyIn =
    input.uncertainty !== undefined &&
    (input.uncertainty ?? null) !== (stored?.uncertainty ?? null);
  if (kindIn)
    patch.workKind = (input.workKind ?? null) as ProjectTrackWorkKind | null;
  if (uncertaintyIn) {
    patch.uncertainty = (input.uncertainty ??
      null) as ProjectTrackUncertainty | null;
  }
  const workKind = kindIn ? patch.workKind : (stored?.workKind ?? null);
  const uncertainty = uncertaintyIn
    ? patch.uncertainty
    : (stored?.uncertainty ?? null);

  if (input.confirmKind && !confirmedBy) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message:
        "Only a person confirms a goal's kind of work and uncertainty — propose them, and the person confirms.",
    });
  }
  if (input.confirmKind && !workKind && !uncertainty) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message:
        "Nothing to confirm — the goal has no kind of work or uncertainty yet.",
    });
  }
  if (kindIn || uncertaintyIn || input.confirmKind) {
    const confirm =
      confirmedBy && (workKind || uncertainty) ? confirmedBy : null;
    if (
      kindIn ||
      uncertaintyIn ||
      (confirm && confirm !== (stored?.kindConfirmedBy ?? null))
    ) {
      patch.kindConfirmedBy = confirm;
      patch.kindConfirmedAt = confirm ? now : null;
      changed = true;
    }
  }

  if (input.loop !== undefined) {
    const before = readGoalLoop(stored?.loop);
    if (input.loop === null) {
      if (stored?.loop != null) {
        patch.loop = null;
        changed = true;
      }
    } else {
      // Switching it on is always a write (it restamps `onAt`: "try again").
      // Who set it is the PERSON — the approver of an agent's proposal.
      const next = {
        on: input.loop.on,
        perWeek: input.loop.perWeek ?? before.perWeek,
        onAt: input.loop.on ? now.toISOString() : before.onAt,
        by: confirmedBy,
      };
      if (
        input.loop.on ||
        next.on !== before.on ||
        next.perWeek !== before.perWeek ||
        stored?.loop == null
      ) {
        patch.loop = next;
        changed = true;
      }
    }
  }

  return changed ? patch : null;
}

function stripNullAcceptance(
  c: GoalCriterion
): SessionCriterion | GoalCriterion {
  if (c.acceptance) return c;
  const { acceptance: _a, ...rest } = c;
  return rest;
}

// ── who judges ──────────────────────────────────────────────────────────────

/**
 * WHO JUDGES the goal — accepts its criteria (R2): the goal's judge seat,
 * else its owner (`loadGoalJudge`, the SAME answer the close reads — only the
 * judge closes, `assertGoalEnder`). A key acting as an agent is refused
 * before this is asked (`mayAcceptGoalCriterion`).
 */
export async function isGoalJudge(
  track: Pick<ProjectTrack, "id" | "userId">,
  userId: string
): Promise<boolean> {
  return (await loadGoalJudge(track)) === userId;
}

/**
 * THE PERSON TO ASK about a goal — its OWNER (never its judge): who the
 * goal's own news goes to (a blocker of it ended, its loop stopped and asks)
 * and whose name its next run is proposed under. The owner seat
 * (`loadGoalOwner` — the owner row, else the starter), the SAME answer W3's
 * R10 escalation reads (`goalOwner`).
 */
export async function goalOwnerToAsk(
  track: Pick<ProjectTrack, "id" | "userId">
): Promise<string> {
  return loadGoalOwner(track);
}

// ── derived facts every track read returns ──────────────────────────────────

/** What every track read adds about the goal's content — DERIVED, never stored. */
export interface TrackGoalFacts {
  /** R6: an operation's reading for this week; `null` for any other kind. */
  periodReading: OperationPeriodReading | null;
  criteria: GoalCriterionView[];
  inReview: boolean;
  waitingOn: WaitingOnMark[];
  /** Its open runs (sessions filed into it, every member's): a count only. */
  openRuns: number;
  /**
   * Who judges it (`goalJudge`: the judge seat, else the owner), from the
   * seats this read already loads; a goal's next move names them
   * (`deriveGoalNextMove`, through statusOf's own name read).
   */
  judgeId: string | null;
}

/**
 * THE read of a goal's RUNS — every session filed into each goal, with its
 * criterion keys, who worked it and (for a goal with criteria) its evaluation
 * rows: what `deriveGoalCriteria` and the loop (`goalCriteriaFailedTwice`)
 * read. Two queries for any number of goals. Every member's runs: the goal is
 * the project's; marks and counts only, never a session's content. A failed
 * read THROWS.
 */
export async function loadGoalRuns(
  tracks: ReadonlyArray<Pick<ProjectTrack, "id" | "criteria">>
): Promise<{
  sessions: Awaited<ReturnType<typeof selectGoalSessions>>;
  runsOf: Map<string, GoalRunFacts[]>;
}> {
  const runsOf = new Map<string, GoalRunFacts[]>();
  if (tracks.length === 0) return { sessions: [], runsOf };
  const db = await getDb();
  const sessions = await selectGoalSessions(tracks.map((t) => t.id));
  const withCriteria = new Set(
    tracks.filter((t) => readCriteria(t.criteria).length > 0).map((t) => t.id)
  );
  const gradedSessionIds = sessions
    .filter((s) => s.trackId && withCriteria.has(s.trackId))
    .map((s) => s.id);
  const evaluations =
    gradedSessionIds.length > 0
      ? await db
          .select({
            id: sessionEvaluations.id,
            sessionId: sessionEvaluations.sessionId,
            criterionKey: sessionEvaluations.criterionKey,
            criterion: sessionEvaluations.criterion,
            verdict: sessionEvaluations.verdict,
            evaluatorKind: sessionEvaluations.evaluatorKind,
            evaluatorId: sessionEvaluations.evaluatorId,
            rationale: sessionEvaluations.rationale,
            attempt: sessionEvaluations.attempt,
            createdAt: sessionEvaluations.createdAt,
          })
          .from(sessionEvaluations)
          .where(inArray(sessionEvaluations.sessionId, gradedSessionIds))
      : [];
  const rowsBySession = new Map<string, typeof evaluations>();
  for (const e of evaluations) {
    const list = rowsBySession.get(e.sessionId) ?? [];
    list.push(e);
    rowsBySession.set(e.sessionId, list);
  }
  for (const track of tracks) {
    runsOf.set(
      track.id,
      sessions
        .filter((s) => s.trackId === track.id)
        .map((s) => ({
          sessionId: s.id,
          ownerId: s.userId,
          open: !isTerminalSessionStatus(s.status),
          criterionKeys: criteriaForGoal(s.criteria, track.id).map(
            (c) => c.key
          ),
          authors: runAuthors(s),
          evaluations: (rowsBySession.get(s.id) ?? []).map((e) => ({
            ...e,
            checkedAs: checkedAsOf(e.criterion),
          })),
        }))
    );
  }
  return { sessions, runsOf };
}

/**
 * The criteria a session carries that count for THIS goal: its own (any key it
 * shares with the goal) and the copies of this goal's, never a copy of another
 * goal's it was in before.
 */
function criteriaForGoal(raw: unknown, trackId: string): SessionCriterion[] {
  return readCriteria(raw).filter((c) => !c.fromGoal || c.fromGoal === trackId);
}

/**
 * What a grade was made against: `"unrecorded"` for one older than the column
 * (0571), `null` for one whose record cannot be read.
 */
function checkedAsOf(
  raw: unknown
): CriterionCheckContract | "unrecorded" | null {
  if (raw === null || raw === undefined) return "unrecorded";
  const c = raw as Partial<CriterionCheckContract> | null | undefined;
  return typeof c?.statement === "string" &&
    typeof c.check === "object" &&
    c.check !== null &&
    typeof c.check.kind === "string"
    ? { statement: c.statement, check: c.check }
    : null;
}

/** Who did a run's work: its owner, its agents, the model that ran it. */
function runAuthors(s: {
  userId: string;
  agentIds: string[] | null;
  modelId: string | null;
}): string[] {
  return [s.userId, ...(s.agentIds ?? []), ...(s.modelId ? [s.modelId] : [])];
}

/** The runs filed into `trackIds` — every one, or only the open ones. */
async function selectGoalSessions(
  trackIds: string[],
  opts: { openOnly?: boolean } = {}
) {
  const db = await getDb();
  return db
    .select({
      id: focusSessions.id,
      trackId: focusSessions.trackId,
      title: focusSessions.title,
      status: focusSessions.status,
      userId: focusSessions.userId,
      criteria: focusSessions.criteria,
      agentIds: focusSessions.agentIds,
      // Only the model id is read off `metadata` (F4), never the whole bag.
      modelId: drizzleSql<
        string | null
      >`nullif(${focusSessions.metadata}->>'modelId', '')`,
      expectedOutputs: focusSessions.expectedOutputs,
    })
    .from(focusSessions)
    .where(
      and(
        inArray(focusSessions.trackId, trackIds),
        opts.openOnly
          ? notInArray(focusSessions.status, [...TERMINAL_SESSION_STATUSES])
          : undefined
      )
    );
}

/** `execute` resolves to the rows (postgres-js) or to `{ rows }` (pglite). */
function executedRows<T>(result: unknown): T[] {
  return (
    Array.isArray(result)
      ? result
      : ((result as { rows?: unknown[] } | null)?.rows ?? [])
  ) as T[];
}

const sqlList = (values: readonly string[]) =>
  drizzleSql.join(
    values.map((v) => drizzleSql`${v}`),
    drizzleSql`, `
  );

/**
 * THE LIST READ of goal runs (code-core F4) — what `deriveGoalCriteria` can
 * pick, never every run a goal ever had. Three queries for any number of
 * goals:
 *   · the OPEN runs, whole (under way, what they owe, their proposals);
 *   · per goal, criterion, kind of row and CHECK graded, the LATEST
 *     evaluation on a run that carries that criterion — human, measured
 *     (evidence, capability), a count that could not be made, other — with
 *     its run's owner, agents and title
 *     (per check, because a pass of another check than the goal's never hides
 *     one of its own: `currentGrade`; and up to the judge's decision apart
 *     from after it, because an operation reads which pass a yes was about:
 *     `passAccepted`; and one that could not tell apart from one that did,
 *     because it takes no yes back): the derivation's
 *     current row is the latest human row else the latest row
 *     (`latestEvaluationPerCriterion`), its value the latest measured row,
 *     so no older row can change a mark;
 *   · the criterion keys CLOSED runs carried — "not met" (tried, none open)
 *     versus "not started" — aggregated in SQL, standing in as one run with
 *     no rows of its own.
 * The loop and anything that needs a goal's whole history read
 * {@link loadGoalRuns}; `goal-reads-w5.pglite.test.ts` (F4) holds the two
 * derivations equal. A failed read THROWS.
 */
export async function loadGoalRunsForRead(
  tracks: ReadonlyArray<Pick<ProjectTrack, "id" | "criteria">>
): Promise<{
  openSessions: Awaited<ReturnType<typeof selectGoalSessions>>;
  titleOf: Map<string, string | null>;
  runsOf: Map<string, GoalRunFacts[]>;
}> {
  const runsOf = new Map<string, GoalRunFacts[]>();
  const titleOf = new Map<string, string | null>();
  if (tracks.length === 0) return { openSessions: [], titleOf, runsOf };
  const db = await getDb();
  const graded = tracks
    .filter((t) => readCriteria(t.criteria).length > 0)
    .map((t) => t.id);
  const terminal = sqlList(TERMINAL_SESSION_STATUSES);
  // The kind of row the derivation tells apart: a person's grade (it wins
  // over any other), a measured one (it gives the value), any other. A count
  // that could not be made is apart: after a person's yes it counts for
  // nothing, so it must not hide the count before it.
  const rank = drizzleSql`(CASE WHEN e.evaluator_kind = 'human' THEN 0
      WHEN e.evaluator_kind = 'capability' AND e.verdict = 'unmeasured' THEN 3
      WHEN e.evaluator_kind IN ('evidence', 'capability') THEN 1
      ELSE 2 END)`;
  // What the row graded (NULL = an older row): one group per check.
  const checkGraded = drizzleSql`e.criterion`;
  // Given before the judge's decision on that criterion, or since.
  const decisions = tracks.flatMap((t) =>
    readGoalCriteria(t.criteria).flatMap((c) =>
      c.acceptance
        ? [
            drizzleSql`(${t.id}::uuid, ${c.key}::text, ${new Date(c.acceptance.at).toISOString()}::timestamptz)`,
          ]
        : []
    )
  );
  const decided =
    decisions.length > 0
      ? drizzleSql`(VALUES ${drizzleSql.join(decisions, drizzleSql`, `)})`
      : drizzleSql`(SELECT NULL::uuid, NULL::text, NULL::timestamptz)`;
  const beforeDecision = drizzleSql`(d.at IS NOT NULL AND e.created_at <= d.at)`;
  // A later grade that could not tell never hides the one that did.
  const couldTell = drizzleSql`(e.verdict <> 'unmeasured')`;
  const [openSessions, carriedRaw, latestRaw] = await Promise.all([
    selectGoalSessions(
      tracks.map((t) => t.id),
      { openOnly: true }
    ),
    graded.length > 0
      ? db.execute(drizzleSql`
          SELECT DISTINCT s.track_id AS "trackId", c->>'key' AS "key"
          FROM ${focusSessions} s,
               LATERAL jsonb_array_elements(
                 CASE WHEN jsonb_typeof(s.criteria) = 'array'
                      THEN s.criteria ELSE '[]'::jsonb END
               ) c
          WHERE s.track_id IN (${sqlList(graded)})
            AND s.status IN (${terminal})
            AND c->>'key' IS NOT NULL
            AND coalesce(c->>'fromGoal', s.track_id::text) = s.track_id::text
        `)
      : Promise.resolve([]),
    graded.length > 0
      ? db.execute(drizzleSql`
          SELECT DISTINCT ON (s.track_id, e.criterion_key, ${rank}, ${checkGraded}, ${beforeDecision}, ${couldTell})
                 s.track_id AS "trackId",
                 e.id AS "id",
                 e.session_id AS "sessionId",
                 e.criterion_key AS "criterionKey",
                 ${checkGraded} AS "criterion",
                 e.verdict AS "verdict",
                 e.evaluator_kind AS "evaluatorKind",
                 e.evaluator_id AS "evaluatorId",
                 e.rationale AS "rationale",
                 e.attempt AS "attempt",
                 e.created_at AS "createdAt",
                 s.status AS "status",
                 s.title AS "title",
                 s.user_id AS "userId",
                 s.agent_ids AS "agentIds",
                 nullif(s.metadata->>'modelId', '') AS "modelId"
          FROM ${sessionEvaluations} e
          JOIN ${focusSessions} s ON s.id = e.session_id
          JOIN LATERAL (
            SELECT t.c FROM jsonb_array_elements(
              CASE WHEN jsonb_typeof(s.criteria) = 'array'
                   THEN s.criteria ELSE '[]'::jsonb END
            ) WITH ORDINALITY AS t(c, ord)
            WHERE t.c->>'key' = e.criterion_key
            ORDER BY t.ord LIMIT 1
          ) carried ON
            coalesce(carried.c->>'fromGoal', s.track_id::text) = s.track_id::text
          LEFT JOIN ${decided} AS d(track_id, key, at)
            ON d.track_id = s.track_id AND d.key = e.criterion_key
          WHERE s.track_id IN (${sqlList(graded)})
          ORDER BY s.track_id, e.criterion_key, ${rank}, ${checkGraded}, ${beforeDecision}, ${couldTell},
                   e.created_at DESC, e.attempt DESC NULLS LAST
        `)
      : Promise.resolve([]),
  ]);
  const carried = executedRows<{ trackId: string; key: string }>(carriedRaw);
  const latest = executedRows<{
    trackId: string;
    id: string;
    sessionId: string;
    criterionKey: string;
    criterion: unknown;
    verdict: GoalRunFacts["evaluations"][number]["verdict"];
    evaluatorKind: GoalRunFacts["evaluations"][number]["evaluatorKind"];
    evaluatorId: string | null;
    rationale: string | null;
    attempt: number | null;
    createdAt: Date | string;
    status: string;
    title: string | null;
    userId: string;
    agentIds: string[] | null;
    modelId: string | null;
  }>(latestRaw);

  // Every run the read touched, by id: the open ones whole, the closed ones
  // the latest rows came from (carrying at least those rows' keys).
  const runs = new Map<string, GoalRunFacts & { trackId: string }>();
  for (const s of openSessions) {
    if (!s.trackId) continue;
    titleOf.set(s.id, s.title);
    runs.set(s.id, {
      trackId: s.trackId,
      sessionId: s.id,
      ownerId: s.userId,
      open: true,
      criterionKeys: criteriaForGoal(s.criteria, s.trackId).map((c) => c.key),
      authors: runAuthors(s),
      evaluations: [],
    });
  }
  for (const r of latest) {
    titleOf.set(r.sessionId, r.title);
    let run = runs.get(r.sessionId);
    if (!run) {
      run = {
        trackId: r.trackId,
        sessionId: r.sessionId,
        ownerId: r.userId,
        open: !isTerminalSessionStatus(r.status),
        criterionKeys: [],
        authors: runAuthors(r),
        evaluations: [],
      };
      runs.set(r.sessionId, run);
    }
    if (!run.criterionKeys.includes(r.criterionKey)) {
      (run.criterionKeys as string[]).push(r.criterionKey);
    }
    (run.evaluations as GoalRunFacts["evaluations"][number][]).push({
      id: r.id,
      criterionKey: r.criterionKey,
      verdict: r.verdict,
      evaluatorKind: r.evaluatorKind,
      evaluatorId: r.evaluatorId,
      rationale: r.rationale,
      attempt: r.attempt ?? undefined,
      createdAt: r.createdAt,
      checkedAs: checkedAsOf(r.criterion),
    });
  }
  for (const track of tracks) runsOf.set(track.id, []);
  for (const { trackId, ...run } of runs.values()) {
    runsOf.get(trackId)?.push(run);
  }
  // What closed runs carried, as one run with no rows of its own.
  const carriedOf = new Map<string, string[]>();
  for (const c of carried) {
    carriedOf.set(c.trackId, [...(carriedOf.get(c.trackId) ?? []), c.key]);
  }
  for (const [trackId, keys] of carriedOf) {
    runsOf.get(trackId)?.push({
      sessionId: `carried:${trackId}`,
      ownerId: null,
      open: false,
      criterionKeys: keys,
      authors: [],
      evaluations: [],
    });
  }
  return { openSessions, titleOf, runsOf };
}

/**
 * The goal facts for MANY tracks in a bounded number of queries: the sessions
 * filed into them (every member's — the goal is the project's, like its check
 * gate; marks and counts only), their evaluation rows, and what the goal
 * waits on (THE collector, `readWaitingOnFor`, a container question: the
 * owed slots, holds and open pull requests of the goal and every member's
 * open runs, each named only when the reader may read that run; proposals
 * about it or them the reader can see; `blocked_by` edges). What BACKS a criterion (its claim's run
 * title, evidence and note, its measured value) is a run's content: shown
 * only to the goal's owner, its judge and whoever may read that run (D-6,
 * `evidenceWithheld`); a goal's counted number, only to a reader of every
 * record it counts, whoever they are (`goal-count-reader.ts`). `reader.roster` is the door's session read rule
 * (`rosterReadFor`; default owner-only, like `sessionReadableWhere`). A
 * failed read THROWS — never folded into "nothing claimed, waiting on
 * nothing".
 */
export async function loadTrackGoalFacts(
  tracks: ReadonlyArray<
    Pick<ProjectTrack, "id" | "userId" | "criteria" | "workKind">
  >,
  userId: string,
  reader: { roster?: boolean } = {}
): Promise<Map<string, TrackGoalFacts>> {
  const out = new Map<string, TrackGoalFacts>();
  if (tracks.length === 0) return out;
  const db = await getDb();

  // Who works each criterion needs only the track ids: it reads beside
  // everything below and is awaited where it is used (a failure still throws
  // there; this only keeps an early rejection from reading as unhandled).
  const servedRead = readCriterionServers(
    db,
    tracks.map((t) => t.id),
    userId,
    reader
  );
  servedRead.catch(() => undefined);

  const [{ openSessions, titleOf, runsOf: allRunsOf }, seats] =
    await Promise.all([loadGoalRunsForRead(tracks), loadGoalSeats(tracks)]);
  const { runsOf, withheld } = await withoutUnreadableCounts(
    tracks,
    allRunsOf,
    userId
  );

  // THE waiting-on collector, one question per goal, a CONTAINER question:
  // the goal's open runs (every member's) are its floor. Their owed slots
  // (the needs-you lens), proposals about the goal or its open runs,
  // `blocked_by` on the goal and its open runs, their holds and their open
  // pull requests. Loaded on first use, never at module init: the collector
  // reaches the router layer and, through it, `permission-check`, which sits
  // on an import cycle with the session services; imported eagerly here, it
  // changed the order every importer of the tracks service initialises in.
  const { readWaitingOnFor } = await import("../status/status-facts.js");
  const waiting = readWaitingOnFor(
    { userId, roster: reader.roster },
    new Map(
      tracks.map((track) => {
        const runIds = openSessions
          .filter((s) => s.trackId === track.id)
          .map((s) => s.id);
        return [
          track.id,
          {
            // Every member's runs count, as the criterion marks do; a ref
            // names a run only when this reader may read it.
            container: true,
            owed: { sessionIds: runIds },
            proposals: { sessionIds: runIds, targetIds: [track.id] },
            blockedNodes: [
              { kind: "track" as const, id: track.id },
              ...runIds.map((id) => ({ kind: "session" as const, id })),
            ],
            holds: [
              { subjectType: "track" as const, subjectId: track.id },
              ...runIds.map((id) => ({
                subjectType: "focus_session" as const,
                subjectId: id,
              })),
            ],
            workUnitsOf: runIds,
          },
        ];
      })
    )
  );
  waiting.catch(() => undefined);

  // R6: the period an operation is read over — this week.
  const weekFrom = operationWeekStart(new Date());
  const week = {
    from: weekFrom,
    to: new Date(weekFrom.getTime() + 7 * 24 * 60 * 60 * 1000),
  };
  const statesOf = new Map(
    tracks.map((track) => [
      track.id,
      deriveGoalCriteria(
        readAskedCriteria(track.criteria),
        runsOf.get(track.id) ?? [],
        {
          judgeId: seats.get(track.id)?.judge ?? null,
          operation: track.workKind === "operation",
        }
      ),
    ])
  );
  // D-6 (founder, 2026-10-26): what backs a criterion is its RUN's content.
  // The goal's owner and judge see it (theirs is the call), as does whoever
  // may read the run under THE session read rule; anyone else who sees the
  // goal reads the mark alone, told it is withheld. The marks above counted
  // every run either way. A key reads as its person within its grant — on
  // the seat branch too, so a key granted only `track` reads no run.
  const allStates = [...statesOf.values()].flat();
  const backingRunIds = [
    ...new Set(
      allStates.flatMap((st) => [
        ...(st.claim ? [st.claim.sessionId] : []),
        ...(st.currentValueSessionId ? [st.currentValueSessionId] : []),
        ...(st.uncounted ? [st.uncounted.sessionId] : []),
      ])
    ),
  ];
  const seatedTrackIds = tracks
    .filter((t) => {
      const seat = seats.get(t.id);
      return seat?.owner === userId || seat?.judge === userId;
    })
    .map((t) => t.id);
  const shownRuns = new Set(
    backingRunIds.length > 0
      ? (
          await db
            .select({ id: focusSessions.id })
            .from(focusSessions)
            .where(
              and(
                inArray(focusSessions.id, backingRunIds),
                or(
                  sessionReadableWhere({ userId, roster: reader.roster }),
                  seatedTrackIds.length > 0
                    ? and(
                        inArray(focusSessions.trackId, seatedTrackIds),
                        grantReadPredicate(focusSessions)
                      )
                    : undefined
                )
              )
            )
        ).map((r) => r.id)
      : []
  );

  // What backs each claim (its evidence) and who made it, by name — read
  // once for the whole list, only for the rows that claim something; the
  // evidence only of the claims this reader is shown.
  const claims = allStates.flatMap((st) => (st.claim ? [st.claim] : []));
  const claimEvaluationIds = claims.flatMap((c) =>
    c.evaluationId && shownRuns.has(c.sessionId) ? [c.evaluationId] : []
  );
  const [evidenceRows, claimNames] = await Promise.all([
    claimEvaluationIds.length > 0
      ? db
          .select({
            id: sessionEvaluations.id,
            evidence: sessionEvaluations.evidence,
          })
          .from(sessionEvaluations)
          .where(inArray(sessionEvaluations.id, claimEvaluationIds))
      : Promise.resolve([]),
    participantDisplayNames(claims.flatMap((c) => (c.by ? [c.by] : []))),
  ]);
  const evidenceOf = new Map(
    evidenceRows
      .filter((r) => !withheld.has(r.id))
      .map((r) => [r.id, readClaimEvidence(r.evidence)])
  );
  const claimView = (
    c: NonNullable<ReturnType<typeof deriveGoalCriteria>[number]["claim"]>
  ): GoalCriterionClaim => {
    const shown = shownRuns.has(c.sessionId);
    return {
      by: c.by,
      byName: c.by ? (claimNames.get(c.by) ?? null) : null,
      sessionId: c.sessionId,
      sessionTitle: shown ? titleOf.get(c.sessionId)?.trim() || null : null,
      evidence:
        shown && c.evaluationId
          ? (evidenceOf.get(c.evaluationId) ?? null)
          : null,
      note: shown ? c.note : null,
      sameCheck: c.sameCheck,
      checkedAs: shown ? c.checkedAs : null,
      askedAs: shown ? c.askedAs : null,
      at: c.at,
    };
  };

  const waitingOf = await waiting;
  const servedOf = await servedRead;
  for (const track of tracks) {
    const criteria = readGoalCriteria(track.criteria);
    const states = statesOf.get(track.id)!;
    const stateOf = new Map(states.map((s) => [s.key, s]));

    out.set(track.id, {
      criteria: criteria.map((c) => {
        const s = stateOf.get(c.key)!;
        const valueShown =
          s.currentValueSessionId === null ||
          shownRuns.has(s.currentValueSessionId);
        // Why a count could not be made is the run's content too.
        const whyShown =
          !s.uncounted?.note || shownRuns.has(s.uncounted.sessionId);
        return {
          ...c,
          mark: s.mark,
          acceptanceState: s.acceptanceState,
          meaning: s.meaning,
          currentValue: valueShown ? s.currentValue : null,
          uncounted: s.uncounted && {
            at: s.uncounted.at,
            reason: whyShown ? s.uncounted.note : null,
          },
          claim: s.claim ? claimView(s.claim) : null,
          evidenceWithheld:
            !valueShown ||
            !whyShown ||
            (s.claim !== null && !shownRuns.has(s.claim.sessionId)),
          servedBy: servedOf.get(`${track.id}:${c.key}`) ?? [],
        };
      }),
      inReview: goalInReview(criteria, states),
      // R6: the bounded runs carry the latest row of each kind, so the latest
      // one inside the week is among them — the same answer as every row.
      periodReading:
        track.workKind === "operation"
          ? operationPeriodReading(
              readAskedCriteria(track.criteria),
              runsOf.get(track.id) ?? [],
              week,
              { judgeId: seats.get(track.id)?.judge ?? null }
            )
          : null,
      waitingOn: waitingOf.get(track.id) ?? [],
      openRuns: openSessions.filter((s) => s.trackId === track.id).length,
      judgeId: seats.get(track.id)?.judge ?? null,
    });
  }
  return out;
}

/**
 * The goals' runs as this reader may read their COUNTS: a grade that counted
 * records they cannot all read keeps its verdict and says so in place of its
 * number, so everything derived from it (the value, the claim's note) does.
 * `withheld`: those grades, whose evidence holds the number too.
 */
async function withoutUnreadableCounts(
  tracks: ReadonlyArray<Pick<ProjectTrack, "id" | "criteria">>,
  runsOf: ReadonlyMap<string, GoalRunFacts[]>,
  userId: string
): Promise<{ runsOf: Map<string, GoalRunFacts[]>; withheld: Set<string> }> {
  const withheld = new Set<string>();
  const asked = new Map(
    tracks.map((t) => [
      t.id,
      new Map(readCriteria(t.criteria).map((c) => [c.key, c.check])),
    ])
  );
  type Row = GoalRunFacts["evaluations"][number];
  const gradeOf = (trackId: string, run: GoalRunFacts, e: Row) => ({
    check:
      e.checkedAs && e.checkedAs !== "unrecorded"
        ? e.checkedAs.check
        : asked.get(trackId)?.get(e.criterionKey),
    recorded: Boolean(e.checkedAs && e.checkedAs !== "unrecorded"),
    evaluatorId: e.evaluatorId,
    countedBy: run.ownerId,
  });
  const isCounted = (e: Row) => e.evaluatorKind === "capability";
  const reads = await countReader(
    [...runsOf].flatMap(([id, runs]) =>
      runs.flatMap((r) =>
        r.evaluations.filter(isCounted).map((e) => gradeOf(id, r, e))
      )
    ),
    userId
  );
  const shown = (id: string, run: GoalRunFacts, e: Row): Row => {
    if (!isCounted(e) || reads(gradeOf(id, run, e))) return e;
    if (e.id) withheld.add(e.id);
    return { ...e, rationale: COUNT_WITHHELD };
  };
  return {
    runsOf: new Map(
      [...runsOf].map(([id, runs]) => [
        id,
        runs.map((r) => ({
          ...r,
          evaluations: r.evaluations.map((e) => shown(id, r, e)),
        })),
      ])
    ),
    withheld,
  };
}

/**
 * WHO WORKS EACH CRITERION: the OPEN sessions filed in the goal that carry its
 * key in their OWN criteria, the ONE record of which criterion a session works
 * on (`goal-run-criteria.ts`) and the same one a mark is derived from. Under
 * THE session read rule (`sessionReadableWhere`): a session the reader may not
 * read is left out, never named. Keyed `<trackId>:<criterionKey>`, oldest
 * first. Two queries for any number of goals.
 *
 * READ ONLY, for sessions from before: a `serves` edge that names a criterion
 * (`links.metadata.criterionKey`) still counts while its session is open. No
 * door writes one any more (`validateServesEdge`).
 */
async function readCriterionServers(
  db: Awaited<ReturnType<typeof getDb>>,
  trackIds: readonly string[],
  userId: string,
  reader: { roster?: boolean }
): Promise<Map<string, GoalCriterionServer[]>> {
  const out = new Map<string, GoalCriterionServer[]>();
  if (trackIds.length === 0) return out;
  const named = {
    sessionId: focusSessions.id,
    title: focusSessions.title,
    goal: focusSessions.goal,
    status: focusSessions.status,
    createdAt: focusSessions.createdAt,
  };
  const readable = and(
    inArray(focusSessions.status, [...OPEN_SESSION_STATUSES]),
    sessionReadableWhere({ userId, roster: reader.roster })
  );
  const carrying = db
    .select({
      ...named,
      trackId: focusSessions.trackId,
      criteria: focusSessions.criteria,
    })
    .from(focusSessions)
    .where(and(inArray(focusSessions.trackId, [...trackIds]), readable));
  const linked = db
    .select({
      ...named,
      trackId: links.toId,
      criterionKey: drizzleSql<
        string | null
      >`${links.metadata}->>'criterionKey'`,
    })
    .from(links)
    // `links.from_id` is text, a session id a uuid: probe the key with the
    // text read as a uuid (a cast key would scan every session).
    .innerJoin(
      focusSessions,
      eq(focusSessions.id, uuidFromTextSql(drizzleSql`${links.fromId}`))
    )
    .where(
      and(
        eq(links.linkType, "serves"),
        eq(links.fromType, "session"),
        eq(links.toType, "track"),
        inArray(links.toId, [...trackIds]),
        readable
      )
    );
  const [carryingRows, linkedRows] = await Promise.all([carrying, linked]);
  const rows = [
    ...carryingRows.flatMap((r) =>
      criteriaForGoal(r.criteria, r.trackId!).map((c) => ({
        ...r,
        criterionKey: c.key,
      }))
    ),
    ...linkedRows,
  ].sort(
    (a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime()
  );
  for (const r of rows) {
    if (!r.trackId || !r.criterionKey) continue;
    const key = `${r.trackId}:${r.criterionKey}`;
    const list = out.get(key) ?? [];
    if (list.some((s) => s.sessionId === r.sessionId)) continue;
    list.push({
      sessionId: r.sessionId,
      title: resolveSessionTitle({ title: r.title, goal: r.goal }),
      status: r.status,
    });
    out.set(key, list);
  }
  return out;
}

/** A claim's evidence — an object with something in it, else none. */
function readClaimEvidence(raw: unknown): Record<string, unknown> | null {
  return raw &&
    typeof raw === "object" &&
    !Array.isArray(raw) &&
    Object.keys(raw).length > 0
    ? (raw as Record<string, unknown>)
    : null;
}

/** The kind of work, read tolerantly (a value no option declares reads as none). */
export function readTrackWorkKind(v: unknown): TrackWorkKind | null {
  return isTrackWorkKind(v) ? v : null;
}

/** The uncertainty, read tolerantly. */
export function readTrackUncertainty(v: unknown): TrackUncertainty | null {
  return isTrackUncertainty(v) ? v : null;
}
