/**
 * A GOAL TEMPLATE — a project-scoped playbook with NO stages. Starting a goal
 * from one COPIES its end state and checks onto the goal and leaves the
 * goal's method (`project_tracks.playbook_id`) empty: the goal then holds its
 * own text (an update of the template never changes a live goal), and the
 * goal loop, which runs a goal's method, never runs the template itself.
 * Where it came from stays in the pinned snapshot
 * (`definition_snapshot.playbookId` + `.version`).
 *
 * A project-scoped playbook WITH stages stays a method, as before: its stage
 * sessions run off the goal's `playbook_id` and pinned stages.
 */

import { TRPCError } from "@trpc/server";
import type { Playbook, ProjectTrack } from "@synap/database/schema";
import {
  describeMissingParams,
  readCriteria,
  readPlaybookParams,
  validatePlaybookParams,
  type SessionCriterion,
} from "@synap/playbooks";
import { CELL_BRIDGE_READ_OPS } from "@synap-core/types/cell-bridge";
import type { TrackWorkKind } from "@synap-core/types/units";
import { readGoalTemplate } from "../../schemas/goal-template.js";
import {
  MEASURE_CHECK_VERB,
  type MeasureOp,
} from "../capabilities/measure-check.js";
import { parseCommandTemplate } from "../../utils/command-template.js";

/** Is this project-scoped playbook a goal template (copied), not a method? */
export function isGoalTemplate(playbook: Pick<Playbook, "stages">): boolean {
  return !Array.isArray(playbook.stages) || playbook.stages.length === 0;
}

/**
 * The playbook a goal was started from: its method, or the template it was
 * copied from. `null` = started from neither.
 */
export function goalStartedFrom(
  track: Pick<ProjectTrack, "playbookId" | "definitionSnapshot">
): string | null {
  const copied = track.definitionSnapshot?.playbookId;
  return track.playbookId ?? (typeof copied === "string" ? copied : null);
}

/**
 * A counted check reads one goal's project only when it names the goal: fill
 * it, for the ops that take one. A goal the template names itself is kept.
 */
function countInsideGoal(
  criterion: SessionCriterion,
  trackId: string
): SessionCriterion {
  const { check } = criterion;
  if (check.capability !== MEASURE_CHECK_VERB || !check.params) {
    return criterion;
  }
  const takes = CELL_BRIDGE_READ_OPS[check.params.op as MeasureOp] as
    readonly string[] | undefined;
  if (!takes?.includes("trackId")) return criterion;
  const own = (check.params.params ?? {}) as Record<string, unknown>;
  if (own.trackId !== undefined) return criterion;
  return {
    ...criterion,
    check: {
      ...check,
      params: { ...check.params, params: { ...own, trackId } },
    },
  };
}

/** The number the person gave for this counted check, when it asks for one. */
function withAnsweredThreshold(
  criterion: SessionCriterion,
  param: string | undefined,
  answers: Record<string, unknown>
): SessionCriterion {
  const threshold = param === undefined ? undefined : answers[param];
  if (typeof threshold !== "number" || !criterion.check.params) {
    return criterion;
  }
  return {
    ...criterion,
    check: {
      ...criterion.check,
      params: { ...criterion.check.params, threshold },
    },
  };
}

/**
 * What a goal started from `playbook` holds: its end state and checks, and
 * the kind of work it says it is (`metadata.goal`), with the start's answers
 * written in. Refuses a start that leaves a required
 * answer out: no later session would ask for it, and the goal would read
 * "{offer}" for good.
 */
export function goalContentFromTemplate(
  playbook: Pick<
    Playbook,
    "name" | "goalTemplate" | "criteria" | "params" | "metadata"
  >,
  answers: Record<string, unknown>,
  trackId: string
): {
  endState: string;
  criteria: SessionCriterion[] | null;
  workKind?: TrackWorkKind;
} {
  const goal = readGoalTemplate(playbook.metadata);
  const declared = readPlaybookParams(playbook.params);
  const { declaredValues, missingRequired } = validatePlaybookParams(
    declared,
    answers
  );
  if (missingRequired.length > 0) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message:
        `"${playbook.name}" needs an answer before it can start: ` +
        `${describeMissingParams(missingRequired)}. ` +
        `Pass params: ${missingRequired.map((p) => p.name).join(", ")}.`,
    });
  }
  // An optional answer left out reads as a blank, never as its braces.
  const values = Object.fromEntries(
    declared.map((p) => [p.name, String(declaredValues[p.name] ?? "")])
  );
  const fill = (text: string) =>
    parseCommandTemplate(text).substituteWithMisses(values).text;
  // structuredClone: the goal must share no object with the playbook row.
  const criteria = readCriteria(structuredClone(playbook.criteria)).map((c) =>
    countInsideGoal(
      withAnsweredThreshold(
        {
          ...c,
          statement: fill(c.statement),
          check: {
            ...c.check,
            ...(c.check.hint ? { hint: fill(c.check.hint) } : {}),
          },
        },
        goal?.thresholds?.[c.key],
        declaredValues
      ),
      trackId
    )
  );
  return {
    endState: fill(playbook.goalTemplate),
    // `null`, never absent: a proposal says the template had no checks, so its
    // approval cannot add some the person did not see.
    criteria: criteria.length > 0 ? criteria : null,
    ...(goal?.workKind ? { workKind: goal.workKind } : {}),
  };
}
