/**
 * `metadata.goal` — what a GOAL TEMPLATE says about the goal it starts, beside
 * its end state (`goalTemplate`) and checks (`criteria`). A goal template is a
 * playbook with `scope: "project"` and no stages: starting it copies those
 * onto the goal (`services/tracks/goal-template.ts`).
 *
 * MIRRORED by the catalog (`synap-app` workspace-templates
 * `schema/goal-template.ts`): the same keys and the same refusals, pinned by
 * its mirror tripwire. Change both sides. The catalog also checks what only it
 * can: that every playbook named in `movedBy` exists, and that no key is
 * misspelled. HERE an unknown key passes: it may come from a newer catalog,
 * and must not break this pod's install.
 */

import { z } from "zod";
import {
  GOAL_CRITERIA_MAX,
  GOAL_CRITERIA_MIN,
  GOAL_END_STATE_MAX,
  TRACK_WORK_KINDS,
} from "@synap-core/types/units";
import { readPlaybookParams } from "@synap/playbooks";
import {
  MEASURE_CHECK_VERB,
  MEASURE_PARAM_KEYS,
  MEASURE_PERIODS,
  MEASURE_REDUCES,
  filterValueParam,
  measureKeyParam,
  measureParamPaths,
} from "../services/capabilities/measure-check.js";
import { findGoalPlaceholderProblems } from "../services/playbooks/goal-references.js";

const criterionKey = z.string().min(1).max(80);

/** The days a counted check may look back over: 1 to 10 years. */
export const GOAL_WINDOW_DAYS_MIN = 1;
export const GOAL_WINDOW_DAYS_MAX = 3650;

/**
 * The param a counted check's `windowDays` reads: `{ param: "days" }` in
 * place of a number. `null` for a literal number or anything else.
 */
export function windowDaysParam(value: unknown): string | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const name = (value as { param?: unknown }).param;
  return typeof name === "string" ? name : null;
}

/** Why a window is not a number of days a check can look back over; `null` = fine. */
export function windowDaysProblem(raw: unknown): string | null {
  // A param's default may be written as text ("30"): the start reads it as a number.
  const days = typeof raw === "string" && raw.trim() !== "" ? Number(raw) : raw;
  if (
    typeof days !== "number" ||
    !Number.isInteger(days) ||
    days < GOAL_WINDOW_DAYS_MIN ||
    days > GOAL_WINDOW_DAYS_MAX
  )
    return `must be a whole number of days from ${GOAL_WINDOW_DAYS_MIN} to ${GOAL_WINDOW_DAYS_MAX}`;
  return null;
}

/** What a goal is about, when it is one record: a job. */
export const goalJobSchema = z.looseObject({
  /** The kind of that record (`engagement`). */
  kind: z.string().trim().min(1).max(200),
  /** The kinds that belong to it, by a link of their own (`deliverable`); [] = none. */
  along: z.array(z.string().trim().min(1).max(200)).max(12),
});
export type GoalJob = z.infer<typeof goalJobSchema>;

export const goalTemplateSchema = z.looseObject({
  /** The kind of work the goal is. */
  workKind: z.enum(TRACK_WORK_KINDS).optional(),
  /**
   * The sub-project the goal belongs in, by name (`{project}` and the
   * params read as anywhere), and the spaces it uses beside its own, by
   * template slug. Left out when the goal belongs in an existing project.
   */
  subProject: z
    .looseObject({
      name: z.string().trim().min(1).max(200),
      uses: z.array(z.string().trim().min(1).max(200)).max(12).optional(),
    })
    .optional(),
  /**
   * The record the goal is about, and what goes along with it: filed into the
   * goal's own project, and missed by its checks when it is not
   * (`services/tracks/goal-job-records.ts`).
   */
  job: goalJobSchema.optional(),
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

export interface GoalTemplateProblem {
  path: Array<string | number>;
  message: string;
}

/** A goal template's fields, as a playbook row or a package carries them. */
export interface GoalTemplateInput {
  scope?: unknown;
  stages?: unknown;
  goalTemplate?: unknown;
  criteria?: unknown;
  params?: unknown;
  metadata?: unknown;
}

type Check = {
  key?: unknown;
  statement?: unknown;
  check?: {
    kind?: unknown;
    capability?: unknown;
    hint?: unknown;
    params?: unknown;
  };
};
const AT = ["metadata", "goal"];
const checksOf = (pb: GoalTemplateInput): Check[] =>
  Array.isArray(pb.criteria) ? (pb.criteria as Check[]) : [];

/**
 * Read `metadata.goal`: absent, read, or UNREADABLE with why. Never "absent"
 * for one that is there and malformed: the start would drop what the person
 * answered.
 */
export function readGoalTemplate(
  metadata: unknown
): { goal: GoalTemplate | null } | { problems: GoalTemplateProblem[] } {
  const raw = (metadata as { goal?: unknown } | null | undefined)?.goal;
  if (raw === undefined) return { goal: null };
  const parsed = goalTemplateSchema.safeParse(raw);
  if (parsed.success) return { goal: parsed.data };
  return {
    problems: parsed.error.issues.map((i) => ({
      path: [
        ...AT,
        ...i.path.map((p) => (typeof p === "number" ? p : String(p))),
      ],
      message: i.message,
    })),
  };
}

/** Every string a start writes the answers into, with where it is. */
function textsOf(
  pb: GoalTemplateInput
): Array<{ path: Array<string | number>; text: string }> {
  const out: Array<{ path: Array<string | number>; text: string }> = [];
  const walk = (value: unknown, path: Array<string | number>) => {
    if (typeof value === "string") out.push({ path, text: value });
    else if (Array.isArray(value))
      value.forEach((v, i) => walk(v, [...path, i]));
    else if (value && typeof value === "object")
      for (const [k, v] of Object.entries(value)) walk(v, [...path, k]);
  };
  walk(pb.goalTemplate, ["goalTemplate"]);
  checksOf(pb).forEach((c, i) => {
    walk(c.statement, ["criteria", i, "statement"]);
    walk(c.check?.hint, ["criteria", i, "check", "hint"]);
    walk(c.check?.params, ["criteria", i, "check", "params"]);
  });
  return out;
}

/** Grammar only a run fills (`{{trigger.x}}`, `@{context:…}`): never a goal. */
const RUN_ONLY = /\{\{[^{}]*\}\}|@\{(?!arg:)[^{}]*\}/g;

/**
 * What would make a START wrong: a placeholder nothing fills, a number that
 * would be lost, a check that could change something. Refused at publish and
 * again at start, for a playbook written on this pod.
 */
export function goalTemplateStartProblems(
  pb: GoalTemplateInput
): GoalTemplateProblem[] {
  const problems: GoalTemplateProblem[] = [];
  const names = readPlaybookParams(pb.params).map((p) => p.name);
  const known =
    names.length > 0
      ? `Its params are: ${names.join(", ")}.`
      : "It declares no params.";
  for (const { path, text } of textsOf(pb)) {
    const unfilled = [
      ...findGoalPlaceholderProblems(text, pb.params).map((p) => p.text),
      ...(text.match(RUN_ONLY) ?? []),
    ];
    if (unfilled.length > 0)
      problems.push({
        path,
        message: `Nothing fills ${[...new Set(unfilled)].join(", ")}. ${known}`,
      });
  }
  checksOf(pb).forEach((c, i) => {
    // The evaluator runs a check's verb as the session's owner, on every
    // grading. The measure only reads; no other verb can be shown to.
    if (
      c.check?.kind === "capability" &&
      c.check.capability !== MEASURE_CHECK_VERB
    )
      problems.push({
        path: ["criteria", i, "check", "capability"],
        message: `A goal template's check may only read: use ${MEASURE_CHECK_VERB}, not "${String(c.check.capability)}"`,
      });
  });
  const declaredParams = readPlaybookParams(pb.params);
  checksOf(pb).forEach((c, i) => {
    const own = (c.check?.params as { params?: { windowDays?: unknown } })
      ?.params;
    const at = ["criteria", i, "check", "params", "params", "windowDays"];
    if (own?.windowDays === undefined) return;
    const name = windowDaysParam(own.windowDays);
    if (name === null) return; // a literal (or a "{days}" text) keeps working
    const param = declaredParams.find((p) => p.name === name);
    if (param?.type !== "number")
      problems.push({
        path: at,
        message: `windowDays reads "${name}", which must be a number param the template declares. ${known}`,
      });
    else if (
      param.default !== undefined &&
      windowDaysProblem(param.default) !== null
    )
      problems.push({
        path: at,
        message: `windowDays reads "${name}", whose default ${windowDaysProblem(param.default)}`,
      });
  });
  checksOf(pb).forEach((c, i) => {
    const filters = (c.check?.params as { filters?: unknown } | undefined)
      ?.filters;
    if (!Array.isArray(filters)) return;
    filters.forEach((f, j) => {
      const name = filterValueParam(f);
      if (name === null) return; // a literal (or a "{practice}" text) keeps working
      if (!declaredParams.some((p) => p.name === name))
        problems.push({
          path: ["criteria", i, "check", "params", "filters", j, "value"],
          message: `The filter reads "${name}", which must be a param the template declares. ${known}`,
        });
    });
  });
  // `period: { param }` and `reduce: { param }`: a choice the person makes
  // at the start, among values the check takes.
  const choices: Record<
    (typeof MEASURE_PARAM_KEYS)[number],
    readonly string[]
  > = { period: MEASURE_PERIODS, reduce: MEASURE_REDUCES };
  checksOf(pb).forEach((c, i) => {
    const measure = c.check?.params as Record<string, unknown> | undefined;
    for (const key of MEASURE_PARAM_KEYS) {
      const name = measureKeyParam(measure?.[key]);
      if (name === null) continue;
      const allowed = choices[key];
      const param = declaredParams.find((p) => p.name === name);
      const options = param?.options ?? [];
      if (
        param?.type !== "choice" ||
        options.length === 0 ||
        options.some((o) => !allowed.includes(o)) ||
        (param.default !== undefined &&
          !allowed.includes(String(param.default)))
      )
        problems.push({
          path: ["criteria", i, "check", "params", key],
          message: `${key} reads "${name}", which must be a choice param the template declares, its options and default among ${allowed.join(", ")}. ${known}`,
        });
    }
  });
  const read = readGoalTemplate(pb.metadata);
  if ("problems" in read) return [...problems, ...read.problems];
  const byKey = new Map(checksOf(pb).map((c) => [c.key, c]));
  const params = readPlaybookParams(pb.params);
  for (const [key, name] of Object.entries(read.goal?.thresholds ?? {})) {
    if (byKey.get(key)?.check?.capability !== MEASURE_CHECK_VERB)
      problems.push({
        path: [...AT, "thresholds", key],
        message: `thresholds names "${key}", which is not one of its counted checks`,
      });
    const param = params.find((p) => p.name === name);
    if (param?.type !== "number" || param.required !== true)
      problems.push({
        path: [...AT, "thresholds", key],
        message: `thresholds reads "${name}", which must be a required number param: the person gives the number`,
      });
  }
  return problems;
}

/**
 * Where a playbook that is NO goal template names a param in a check: nothing
 * would ever fill it (only a goal's start does), so the check could never be
 * measured. A goal template has none of these.
 */
export function criteriaParamProblems(
  pb: GoalTemplateInput
): GoalTemplateProblem[] {
  if (
    (pb.metadata as { goal?: unknown } | null | undefined)?.goal !== undefined
  )
    return [];
  const message =
    "names a param, which only a goal template (metadata.goal) fills: write the value itself";
  const problems: GoalTemplateProblem[] = [];
  checksOf(pb).forEach((c, i) => {
    for (const path of measureParamPaths(c.check?.params))
      problems.push({
        path: ["criteria", i, "check", "params", ...path],
        message,
      });
  });
  return problems;
}

/**
 * Why a playbook declaring `metadata.goal` cannot be PUBLISHED as a goal
 * template: what a start would refuse, and its shape. A playbook that
 * declares none has no problem here.
 */
export function goalTemplateProblems(
  pb: GoalTemplateInput
): GoalTemplateProblem[] {
  if (
    (pb.metadata as { goal?: unknown } | null | undefined)?.goal === undefined
  )
    return [];
  const problems = goalTemplateStartProblems(pb);
  if (pb.scope !== "project")
    problems.push({
      path: ["scope"],
      message: 'metadata.goal is for a goal template: set scope to "project"',
    });
  if (Array.isArray(pb.stages) && pb.stages.length > 0)
    problems.push({
      path: ["stages"],
      message:
        "A goal template has no stages: the work is in the playbooks that move its checks (metadata.goal.movedBy)",
    });
  if (
    typeof pb.goalTemplate === "string" &&
    pb.goalTemplate.trim().length > GOAL_END_STATE_MAX
  )
    problems.push({
      path: ["goalTemplate"],
      message: `A goal template's goal becomes the goal's end state: at most ${GOAL_END_STATE_MAX} characters, not ${pb.goalTemplate.trim().length}`,
    });
  const criteria = checksOf(pb);
  if (
    criteria.length < GOAL_CRITERIA_MIN ||
    criteria.length > GOAL_CRITERIA_MAX
  )
    problems.push({
      path: ["criteria"],
      message: `A goal template has ${GOAL_CRITERIA_MIN} to ${GOAL_CRITERIA_MAX} checks, not ${criteria.length}`,
    });
  const read = readGoalTemplate(pb.metadata);
  const keys = new Set(criteria.map((c) => c.key));
  for (const key of Object.keys(
    ("goal" in read ? read.goal?.movedBy : undefined) ?? {}
  ))
    if (!keys.has(key))
      problems.push({
        path: [...AT, "movedBy", key],
        message: `movedBy names "${key}", which is not one of its checks`,
      });
  return problems;
}
