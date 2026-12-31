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
import { z } from "zod";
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
import {
  goalTemplateStartProblems,
  readGoalTemplate,
  windowDaysParam,
  windowDaysProblem,
} from "../../schemas/goal-template.js";
import { playbookDefinitionSchema } from "../../schemas/playbook-definition.js";
import {
  MEASURE_CHECK_VERB,
  MEASURE_PARAM_KEYS,
  filterValueParam,
  measureCheckParams,
  measureKeyParam,
  type MeasureOp,
} from "../capabilities/measure-check.js";
import { VIEW_FILTER_VALUE_SHAPE, ViewFilterSchema } from "@synap-core/types";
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

/** One answer written into a template's text. */
type Answers = Readonly<Record<string, string | number | boolean>>;

const ONE_PLACEHOLDER = /^\{([A-Za-z_][A-Za-z0-9_-]*)\}$/;

/**
 * Write the answers into a check's arguments. A value that IS one placeholder
 * takes the answer with its type (`"{days}"` → 30): the measure reads numbers.
 */
function fillArguments(value: unknown, answers: Answers): unknown {
  if (typeof value === "string") {
    const name = ONE_PLACEHOLDER.exec(value.trim())?.[1];
    return name !== undefined && name in answers
      ? answers[name]
      : fillText(value, answers);
  }
  if (Array.isArray(value)) return value.map((v) => fillArguments(v, answers));
  if (value && typeof value === "object")
    return Object.fromEntries(
      Object.entries(value).map(([k, v]) => [k, fillArguments(v, answers)])
    );
  return value;
}

/**
 * A check's arguments with the answers written in, ONCE: the template's own
 * text first (`fillArguments`, so braces in an answer are never read), then
 * each value that names a param (`windowDays: { param }`, a filter's
 * `value: { param }`, `period` and `reduce`) takes that answer.
 */
function answersIntoCheck(
  raw: Record<string, unknown>,
  values: Answers
): Record<string, unknown> {
  const filled = fillArguments(raw, values) as Record<string, unknown>;
  const own = filled.params as Record<string, unknown> | undefined;
  const windowFrom = windowDaysParam(own?.windowDays);
  const days = windowFrom !== null ? values[windowFrom] : own?.windowDays;
  const filters = Array.isArray(filled.filters)
    ? filled.filters.map((f) => {
        const name = filterValueParam(f);
        return name === null ? f : { ...(f as object), value: values[name] };
      })
    : undefined;
  // `period: { param }`, `reduce: { param }`: the person's choice.
  const chosen = Object.fromEntries(
    MEASURE_PARAM_KEYS.flatMap((key) => {
      const name = measureKeyParam(filled[key]);
      return name === null ? [] : [[key, values[name]] as const];
    })
  );
  return {
    ...filled,
    ...(own && days !== undefined
      ? // A window written as text ("30") is stored as the number it reads.
        { params: { ...own, windowDays: asNumber(days) } }
      : {}),
    ...(filters ? { filters } : {}),
    ...chosen,
  };
}

/** "30" → 30; anything else as it is (the check refuses it by name). */
function asNumber(value: unknown): unknown {
  return typeof value === "string" &&
    value.trim() !== "" &&
    Number.isFinite(Number(value))
    ? Number(value)
    : value;
}

/** The param a value of the template names, in either form, or `null`. */
function paramNamed(value: unknown): string | null {
  if (typeof value === "string")
    return ONE_PLACEHOLDER.exec(value.trim())?.[1] ?? null;
  return windowDaysParam(value);
}

/**
 * Why a measure the start filled cannot be counted, or `null`. Checked on the
 * FILLED value, whatever wrote it (a literal, `"{days}"`, `{ param: "days" }`):
 * a window is a whole number of days in range, a one-value filter has a value,
 * and the verb's own parse takes the rest. `raw`: the template's, to name the
 * param to pass.
 */
function filledMeasureProblem(
  filled: Record<string, unknown>,
  raw: Record<string, unknown>,
  key: string
): string | null {
  const own = filled.params as Record<string, unknown> | undefined;
  if (own?.windowDays !== undefined) {
    const name = paramNamed(
      (raw.params as Record<string, unknown> | undefined)?.windowDays
    );
    const bad = windowDaysProblem(own.windowDays);
    if (bad)
      return name
        ? `"${name}" is how many days the check "${key}" looks back over, and it ${bad}. Pass params: ${name}.`
        : `the check "${key}" looks back over windowDays, which ${bad}.`;
  }
  const rawFilters = Array.isArray(raw.filters) ? raw.filters : [];
  const filters = Array.isArray(filled.filters) ? filled.filters : [];
  for (const [i, f] of filters.entries()) {
    const parsed = ViewFilterSchema.safeParse(f);
    const value = (f as { value?: unknown } | null)?.value;
    const blank =
      value === undefined || (typeof value === "string" && !value.trim());
    if (
      blank &&
      (!parsed.success ||
        VIEW_FILTER_VALUE_SHAPE[parsed.data.operator] === "single")
    ) {
      const rawValue = (rawFilters[i] as { value?: unknown } | null)?.value;
      const name = paramNamed(rawValue);
      // Blank, it would count nothing, and read as "none yet".
      return name
        ? `the check "${key}" counts only what matches "${name}", so it needs an answer. Pass params: ${name}.`
        : `the check "${key}" has a filter with no value.`;
    }
  }
  const verb = measureCheckParams.safeParse(filled);
  if (!verb.success)
    return `the check "${key}" cannot be counted as filled: ${verb.error.issues
      .map((i) => `${i.path.join(".") || "check"} ${i.message}`)
      .join("; ")}.`;
  return null;
}

/**
 * Write the answers into one text. What the TEMPLATE names and nothing fills
 * is refused: it would stay blank on the goal for good. Read with blank
 * answers, so braces inside a person's own answer are never taken for it.
 */
function fillText(text: string, answers: Answers): string {
  const template = parseCommandTemplate(text);
  const written = (value: (v: Answers[string]) => string) =>
    Object.fromEntries(
      Object.entries(answers).map(([k, v]) => [k, value(v)] as const)
    );
  const { misses } = template.substituteWithMisses(written(() => ""));
  if (misses.length > 0) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: `This goal template cannot start: nothing fills ${misses
        .map((m) => m.name)
        .join(", ")} in "${text}".`,
    });
  }
  return template.substituteWithMisses(written(String)).text;
}

/** What fills `{project}` in a home's name, unless the template asks it. */
const PROJECT_NAME = "project";

/**
 * The name of the sub-project a template opens (`metadata.goal.subProject`)
 * with the start's answers written in, and the answers it names: what makes
 * two homes of one template different. `{project}` is the chosen project's
 * name. A name nothing fills, or an answer left out, is refused.
 */
export function goalHomeName(
  playbook: Pick<Playbook, "name" | "params" | "metadata">,
  answers: Record<string, unknown>,
  projectName: string
): { name: string; answers: Record<string, string> } {
  const read = readGoalTemplate(playbook.metadata);
  const text = ("goal" in read && read.goal?.subProject?.name) || "";
  const declared = readPlaybookParams(playbook.params);
  const { declaredValues } = validatePlaybookParams(declared, answers);
  const values: Answers = {
    [PROJECT_NAME]: projectName,
    ...Object.fromEntries(
      declared.map((p) => [p.name, String(declaredValues[p.name] ?? "").trim()])
    ),
  };
  const used = parseCommandTemplate(text)
    .substituteWithMisses({})
    .misses.map((m) => m.name)
    .filter((n) => declared.some((p) => p.name === n));
  const blank = used.find((n) => values[n] === "");
  if (blank) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: `"${playbook.name}" names its sub-project with "${blank}": answer it (params) before it can start.`,
    });
  }
  return {
    name: fillText(text, values).trim(),
    answers: Object.fromEntries(used.map((n) => [n, String(values[n])])),
  };
}

/**
 * What a goal started from `playbook` holds: its end state and checks, and
 * the kind of work it says it is (`metadata.goal`), with the start's answers
 * written in. Refuses, naming why, what would leave the goal wrong for good:
 * a required answer left out, a placeholder nothing fills, an unreadable
 * `metadata.goal`, a check that could change something.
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
  const read = readGoalTemplate(playbook.metadata);
  const problems = goalTemplateStartProblems(playbook);
  if (problems.length > 0 || !("goal" in read)) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: `"${playbook.name}" cannot start a goal until it is corrected: ${problems
        .map((p) => `${p.path.join(".")}: ${p.message}`)
        .join("; ")}.`,
    });
  }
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
  const values: Answers = Object.fromEntries(
    declared.map((p) => {
      const v = declaredValues[p.name];
      return [
        p.name,
        typeof v === "number" || typeof v === "boolean" ? v : String(v ?? ""),
      ];
    })
  );
  // structuredClone: the goal must share no object with the playbook row.
  const criteria = readCriteria(structuredClone(playbook.criteria)).map((c) => {
    const numberFrom = read.goal?.thresholds?.[c.key];
    const params = c.check.params
      ? {
          ...answersIntoCheck(c.check.params, values),
          // Checked above: a required number, so it was answered.
          ...(numberFrom ? { threshold: values[numberFrom] } : {}),
        }
      : undefined;
    if (params && c.check.capability === MEASURE_CHECK_VERB) {
      const bad = filledMeasureProblem(params, c.check.params!, c.key);
      if (bad)
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: `"${playbook.name}": ${bad}`,
        });
    }
    return countInsideGoal(
      {
        ...c,
        statement: fillText(c.statement, values),
        check: {
          ...c.check,
          ...(c.check.hint ? { hint: fillText(c.check.hint, values) } : {}),
          ...(params ? { params } : {}),
        },
      },
      trackId
    );
  });
  return {
    endState: fillText(playbook.goalTemplate, values),
    // `null`, never absent: a proposal says the template had no checks, so its
    // approval cannot add some the person did not see.
    criteria: criteria.length > 0 ? criteria : null,
    ...(read.goal?.workKind ? { workKind: read.goal.workKind } : {}),
  };
}

/**
 * The template a goal was copied from, AS IT WAS THEN: what the goal's
 * snapshot pins. It travels with a proposal and with a reopen, so neither
 * reads the template again: the goal starts as it was approved, or as the
 * closed version was, whatever the template became since.
 */
const goalOriginSchema = playbookDefinitionSchema
  .pick({ goalTemplate: true })
  .extend({
    playbookId: z.string().min(1),
    version: z.number().int(),
    // As pinned: `readPlaybookParams` reads them, whatever wrote them.
    params: z.array(z.unknown()),
  });
export type GoalOrigin = z.infer<typeof goalOriginSchema>;

/** The origin a value holds, or `null` when it holds none that can be read. */
export function readGoalOrigin(raw: unknown): GoalOrigin | null {
  const parsed = goalOriginSchema.safeParse(raw);
  return parsed.success ? parsed.data : null;
}

/** The origin of a goal copied from a template; `null` for any other goal. */
export function goalOriginOf(
  track: Pick<ProjectTrack, "playbookId" | "definitionSnapshot">
): GoalOrigin | null {
  // Pinned stages: it ran a METHOD, whose playbook was deleted since.
  const stages = track.definitionSnapshot?.stages;
  if (track.playbookId || (Array.isArray(stages) && stages.length > 0)) {
    return null;
  }
  return readGoalOrigin(track.definitionSnapshot);
}

/**
 * A goal's checks carried to a new goal: a count that named the old goal
 * counts for the new one.
 */
export function recountForGoal(
  criteria: unknown,
  from: string,
  to: string
): unknown {
  if (!Array.isArray(criteria)) return criteria;
  return criteria.map((c) => {
    const params = (c as SessionCriterion).check?.params as
      { params?: { trackId?: unknown } } | undefined;
    if (params?.params?.trackId !== from) return c;
    return {
      ...c,
      check: {
        ...c.check,
        params: { ...params, params: { ...params.params, trackId: to } },
      },
    };
  });
}
