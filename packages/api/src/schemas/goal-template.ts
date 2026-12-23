/**
 * `metadata.goal` — what a GOAL TEMPLATE says about the goal it starts, beside
 * its end state (`goalTemplate`) and checks (`criteria`). A goal template is a
 * playbook with `scope: "project"` and no stages: starting it copies those
 * onto the goal (`services/tracks/goal-template.ts`).
 *
 * MIRRORED by the catalog (`synap-app` workspace-templates
 * `schema/goal-template.ts`): the same keys and the same refusals, pinned by
 * its mirror tripwire. Change both sides. The catalog also checks what only it
 * can: that every playbook named in `movedBy` exists.
 */

import { z } from "zod";
import {
  GOAL_CRITERIA_MAX,
  GOAL_CRITERIA_MIN,
  TRACK_WORK_KINDS,
} from "@synap-core/types/units";
import { MEASURE_CHECK_VERB } from "../services/capabilities/measure-check.js";

const criterionKey = z.string().min(1).max(80);

export const goalTemplateSchema = z.strictObject({
  /** The kind of work the goal is. */
  workKind: z.enum(TRACK_WORK_KINDS).optional(),
  /**
   * The sub-project the goal belongs in, by name (`{project}` and the
   * params read as anywhere), and the spaces it uses beside its own, by
   * template slug. Left out when the goal belongs in an existing project.
   */
  subProject: z
    .strictObject({
      name: z.string().trim().min(1).max(200),
      uses: z.array(z.string().trim().min(1).max(200)).max(12).optional(),
    })
    .optional(),
  /** Check key → the names of the playbooks that move it. */
  movedBy: z
    .record(
      criterionKey,
      z.array(z.string().trim().min(1).max(500)).min(1).max(12)
    )
    .optional(),
  /**
   * Counted check key → the param whose answer is its number. The person
   * gives the number: the template's own `threshold` is only a placeholder.
   */
  thresholds: z.record(criterionKey, z.string().trim().min(1)).optional(),
});

export type GoalTemplate = z.infer<typeof goalTemplateSchema>;

/** Read a stored `metadata.goal`. `null` = none, or not a readable one. */
export function readGoalTemplate(metadata: unknown): GoalTemplate | null {
  const raw = (metadata as { goal?: unknown } | null | undefined)?.goal;
  if (raw === undefined || raw === null) return null;
  const parsed = goalTemplateSchema.safeParse(raw);
  return parsed.success ? parsed.data : null;
}

export interface GoalTemplateProblem {
  path: Array<string | number>;
  message: string;
}

/**
 * Why a playbook declaring `metadata.goal` cannot be a goal template. A
 * playbook that declares none has no problem here.
 */
export function goalTemplateProblems(pb: {
  scope?: unknown;
  stages?: unknown;
  criteria?: unknown;
  params?: unknown;
  metadata?: unknown;
}): GoalTemplateProblem[] {
  const raw = (pb.metadata as { goal?: unknown } | null | undefined)?.goal;
  if (raw === undefined) return [];
  const at = ["metadata", "goal"];
  const parsed = goalTemplateSchema.safeParse(raw);
  if (!parsed.success) {
    return parsed.error.issues.map((i) => ({
      path: [
        ...at,
        ...i.path.map((p) => (typeof p === "number" ? p : String(p))),
      ],
      message: i.message,
    }));
  }
  const goal = parsed.data;
  const problems: GoalTemplateProblem[] = [];
  if (pb.scope !== "project") {
    problems.push({
      path: ["scope"],
      message: 'metadata.goal is for a goal template: set scope to "project"',
    });
  }
  if (Array.isArray(pb.stages) && pb.stages.length > 0) {
    problems.push({
      path: ["stages"],
      message:
        "A goal template has no stages: the work is in the playbooks that move its checks (metadata.goal.movedBy)",
    });
  }
  const criteria = (Array.isArray(pb.criteria) ? pb.criteria : []) as Array<{
    key?: unknown;
    check?: { capability?: unknown };
  }>;
  if (
    criteria.length < GOAL_CRITERIA_MIN ||
    criteria.length > GOAL_CRITERIA_MAX
  ) {
    problems.push({
      path: ["criteria"],
      message: `A goal template has ${GOAL_CRITERIA_MIN} to ${GOAL_CRITERIA_MAX} checks, not ${criteria.length}`,
    });
  }
  const byKey = new Map(criteria.map((c) => [c.key, c]));
  for (const key of Object.keys(goal.movedBy ?? {})) {
    if (!byKey.has(key)) {
      problems.push({
        path: [...at, "movedBy", key],
        message: `movedBy names "${key}", which is not one of its checks`,
      });
    }
  }
  const params = (Array.isArray(pb.params) ? pb.params : []) as Array<{
    name?: unknown;
    type?: unknown;
    required?: unknown;
  }>;
  for (const [key, name] of Object.entries(goal.thresholds ?? {})) {
    if (byKey.get(key)?.check?.capability !== MEASURE_CHECK_VERB) {
      problems.push({
        path: [...at, "thresholds", key],
        message: `thresholds names "${key}", which is not one of its counted checks`,
      });
    }
    const param = params.find((p) => p.name === name);
    if (param?.type !== "number" || param.required !== true) {
      problems.push({
        path: [...at, "thresholds", key],
        message: `thresholds reads "${name}", which must be a required number param: the person gives the number`,
      });
    }
  }
  return problems;
}
