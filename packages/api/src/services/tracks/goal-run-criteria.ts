/**
 * WHICH of the goal's criteria a run works on. A goal criterion moves only
 * through a run that carries a criterion with the SAME key
 * (`deriveGoalCriteria`), so a start (or an update) under a goal may NAME the
 * keys it works on, and the server copies those criteria onto the session:
 * same key, wording and check, in the session's own `criteria`.
 *
 * What a copy is NOT:
 *   - required on the run (`required: false`): one session moves one part of a
 *     goal, so a goal criterion never holds its close; the close SAYS when it
 *     did not pass (`goalCriteriaNotPassedLine`). The goal's own LOOP is the
 *     exception: its runs exist to pass them, so they stay required there;
 *   - the playbook's: it is marked `fromGoal` (the goal's id), and the
 *     playbook's scorecard and lessons leave it out
 *     (`loadPlaybookScorecardRows`);
 *   - another goal's: a session moved to one still carries it, and only the
 *     goal it names reads it;
 *   - a new way to prove anything: who may accept a goal criterion is still
 *     `mayAcceptGoalCriterion`, and a pass counts by itself only against the
 *     check the goal asks now (`sameCriterionCheck`).
 *
 * Nothing here guesses: a start that names none is told which criteria are
 * open ({@link openGoalCriteriaLine}) and chooses.
 */
import { TRPCError } from "@trpc/server";
import { createLogger } from "@synap-core/core";
import type { ProjectTrack } from "@synap/database/schema";
import { readCriteria, type SessionCriterion } from "@synap/playbooks";
import {
  deriveGoalCriteria,
  sameCriterionCheck,
} from "@synap-core/types/units";
import {
  loadGoalRunsForRead,
  readAskedCriteria,
  readGoalCriteria,
  type GoalCriterion,
} from "./goal-content.js";
import { loadGoalJudge } from "./track-participant-store.js";

const logger = createLogger({ module: "goal-run-criteria" });

/** What this file reads of a goal. */
export type GoalOfRun = Pick<
  ProjectTrack,
  "id" | "name" | "userId" | "criteria" | "workKind"
>;

/** Longest criterion statement quoted in the start reply's line. */
const LINE_STATEMENT_MAX = 80;

/**
 * A goal criterion as a run carries it: the session shape, no judge's
 * decision, not required on the run, marked `fromGoal` and `about:
 * "method"`: it checks the goal through this run, not one of the run's
 * outputs or stages, so any `outputKey` / `stageKey` the goal named is dropped
 * (work-model W4; the schema refuses method + output).
 */
export function asRunCriterion(
  c: GoalCriterion,
  goalId: string
): SessionCriterion {
  const {
    acceptance: _decided,
    outputKey: _output,
    stageKey: _stage,
    ...criterion
  } = c;
  return { ...criterion, required: false, about: "method", fromGoal: goalId };
}

/**
 * The goal's criteria named by `keys`, as the run carries them. A key the goal
 * does not declare is refused with the valid ones; one already met may still
 * be named.
 */
export function pickGoalCriteria(
  goal: Pick<GoalOfRun, "id" | "name" | "criteria"> | null,
  keys: readonly string[]
): SessionCriterion[] {
  const named = [...new Set(keys)];
  if (named.length === 0) return [];
  if (!goal) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message:
        "goalCriterionKeys names criteria of a goal, and this work is in none: pass its trackId.",
    });
  }
  const criteria = readGoalCriteria(goal.criteria);
  const valid = criteria.map((c) => c.key);
  const unknown = named.filter((k) => !valid.includes(k));
  if (unknown.length > 0) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message:
        valid.length === 0
          ? `Goal "${goal.name}" has no criteria: leave goalCriterionKeys out.`
          : `Not a criterion of goal "${goal.name}": ${unknown.join(", ")}. Its criteria: ${valid.join(", ")}.`,
    });
  }
  return criteria
    .filter((c) => named.includes(c.key))
    .map((c) => asRunCriterion(c, goal.id));
}

/**
 * A START's declared criteria plus the goal's it named. The same key in both is
 * refused: the goal's copy is never required, so keeping either one silently
 * would drop what the caller declared.
 */
export function withNamedGoalCriteria(
  own: readonly SessionCriterion[],
  fromGoal: readonly SessionCriterion[]
): SessionCriterion[] {
  const twice = fromGoal.filter((c) => own.some((o) => o.key === c.key));
  if (twice.length > 0) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: `${twice.map((c) => c.key).join(", ")}: named in goalCriterionKeys and declared as this session's own criterion. Keep one: the goal's is copied for you, or give your own another key.`,
    });
  }
  return [...own, ...fromGoal];
}

/**
 * The criteria list of a LIVE session that now also names goal criteria (the
 * three update doors): `goalCriterionKeys` of the goal it is in, or of the one
 * this same patch files it into, added to its list. `notes` says what was not
 * simply added:
 *   - a copy whose check is no longer the goal's (its bar was edited, or the
 *     copy came with the session from another goal) is brought up to it: the
 *     grade it had was of the old check, and stays one (`criterion`, 0571);
 *   - the session's own (or its playbook's) criterion under that key is kept,
 *     even when it checks something else: its pass is then a claim.
 * Throws the refusal (`TRPCError`).
 */
export async function criteriaWithGoalKeys(input: {
  session: { trackId: string | null; criteria: unknown };
  patch: {
    trackId?: string | null;
    criteria?: unknown;
    goalCriterionKeys?: readonly string[];
  };
  userId: string;
}): Promise<{ criteria: SessionCriterion[]; notes: string[] }> {
  const { session, patch } = input;
  const criteria = [...readCriteria(patch.criteria ?? session.criteria)];
  const goal = await visibleGoal(
    patch.trackId === undefined ? session.trackId : patch.trackId,
    input.userId
  );
  const refreshed: string[] = [];
  for (const copy of pickGoalCriteria(goal, patch.goalCriterionKeys ?? [])) {
    const at = criteria.findIndex((c) => c.key === copy.key);
    const has = criteria[at];
    if (!has) {
      criteria.push(copy);
    } else if (has.fromGoal) {
      if (!sameCriterionCheck(copy.key, has, copy)) refreshed.push(copy.key);
      criteria[at] = {
        ...copy,
        ...(has.required !== undefined ? { required: has.required } : {}),
      };
    }
  }
  const differs = goalChecksDifferLine(goal, criteria);
  return {
    criteria,
    notes: [
      ...(refreshed.length > 0
        ? [
            `${refreshed.join(", ")}: now checked as the goal asks it today. An earlier grade was of another check: check again.`,
          ]
        : []),
      ...(differs ? [differs] : []),
    ],
  };
}

/** The goal a session is (or is being) filed in, on the caller's read floor. */
async function visibleGoal(
  trackId: string | null | undefined,
  userId: string
): Promise<GoalOfRun | null> {
  if (!trackId) return null;
  // Dynamic: `tracks-service.ts` is above this file.
  const { getTrack } = await import("./tracks-service.js");
  const goal = await getTrack(trackId, { userId });
  if (!goal) {
    throw new TRPCError({ code: "NOT_FOUND", message: "Goal not found" });
  }
  return goal;
}

/**
 * The goal's keys this list checks DIFFERENTLY than the goal does now (its
 * own criterion or its playbook's under the same key): a pass there does not
 * meet the goal by itself (`deriveGoalCriteria`), so it is said.
 */
export function goalChecksDifferLine(
  goal: Pick<GoalOfRun, "criteria"> | null,
  criteria: readonly SessionCriterion[]
): string | undefined {
  if (!goal) return undefined;
  const byKey = new Map(criteria.map((c) => [c.key, c]));
  const differs = readGoalCriteria(goal.criteria)
    .filter((c) => {
      const has = byKey.get(c.key);
      return has && !sameCriterionCheck(c.key, c, has);
    })
    .map((c) => c.key);
  if (differs.length === 0) return undefined;
  return `${differs.join(", ")}: checked here differently than the goal asks, so a pass is a claim the goal's judge decides, never met by itself.`;
}

/**
 * What an ADOPTION into a goal that names none of its criteria is told: the
 * same open list a start gets. `pending`: the filing waits on a person.
 */
export async function adoptedGoalCriteriaLine(input: {
  trackId: string;
  userId: string;
  sessionCriteria: unknown;
  pending: boolean;
}): Promise<string | undefined> {
  const line = await openGoalCriteriaLine(
    await visibleGoal(input.trackId, input.userId),
    input.sessionCriteria
  );
  return line && input.pending
    ? `${line} Send it once the filing is approved.`
    : line;
}

/**
 * Said when a start came back with a session that already existed (a twin, a
 * live run): the named keys it does not carry. Nothing was added to it.
 */
export function goalCriteriaNotCarriedLine(
  keys: readonly string[] | undefined,
  sessionCriteria: unknown
): string | undefined {
  const carried = new Set(readCriteria(sessionCriteria).map((c) => c.key));
  const missing = [...new Set(keys ?? [])].filter((k) => !carried.has(k));
  if (missing.length === 0) return undefined;
  return `This open session does not carry ${missing.join(", ")} yet: add with update_session goalCriterionKeys.`;
}

/** The goal's criteria nobody has met and nobody waits on its judge for. THROWS. */
export async function openGoalCriteria(
  goal: GoalOfRun
): Promise<GoalCriterion[]> {
  const criteria = readGoalCriteria(goal.criteria);
  if (criteria.length === 0) return [];
  const [{ runsOf }, judgeId] = await Promise.all([
    loadGoalRunsForRead([goal]),
    loadGoalJudge(goal),
  ]);
  const markOf = new Map(
    deriveGoalCriteria(
      readAskedCriteria(goal.criteria),
      runsOf.get(goal.id) ?? [],
      { judgeId, operation: goal.workKind === "operation" }
    ).map((s) => [s.key, s.mark])
  );
  return criteria.filter((c) => {
    const mark = markOf.get(c.key);
    return mark !== "met" && mark !== "claimed";
  });
}

/**
 * The one line a start under a goal gets when it carries none of the goal's
 * criteria: which are open (not met, not waiting on the judge), by key.
 * `undefined` when there is nothing to choose. A failed read says so, never
 * "none open", and never fails the start.
 */
export async function openGoalCriteriaLine(
  goal: GoalOfRun | null,
  sessionCriteria: unknown
): Promise<string | undefined> {
  if (!goal) return undefined;
  const criteria = readGoalCriteria(goal.criteria);
  if (criteria.length === 0) return undefined;
  const carried = new Set(
    readCriteria(sessionCriteria)
      .filter((c) => !c.fromGoal || c.fromGoal === goal.id)
      .map((c) => c.key)
  );
  if (criteria.some((c) => carried.has(c.key))) return undefined;
  try {
    const open = await openGoalCriteria(goal);
    if (open.length === 0) return undefined;
    const list = open
      .map((c) => {
        const s = c.statement;
        const said =
          s.length > LINE_STATEMENT_MAX
            ? `${s.slice(0, LINE_STATEMENT_MAX - 1)}…`
            : s;
        return `${c.key} (${said})`;
      })
      .join("; ");
    return `This work names none of its goal's open criteria: ${list}. If it moves one, say which: update_session goalCriterionKeys.`;
  } catch (err) {
    logger.warn({ err, goalId: goal.id }, "open goal criteria NOT read");
    return "This work names none of its goal's criteria, and which are open could not be read: see list_tracks, then update_session goalCriterionKeys.";
  }
}
