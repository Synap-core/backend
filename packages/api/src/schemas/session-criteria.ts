/**
 * SessionCriterion — the WRITE-boundary schema for a session's / playbook's /
 * stage's acceptance criteria. The pure half (type, check kinds, tolerant
 * `readCriteria`) lives in @synap/playbooks; this is the strict half every door
 * validates with before a list lands in jsonb.
 *
 * Strict objects (unlike the loose stage object): a criterion is a CONTROL — a
 * misspelled `evidenceKey` that survived validation is a criterion that can
 * never be met.
 */

import { z } from "zod";
import { looksLikeNeedRef, needRefProblem } from "@synap-core/types/needs";
import {
  CRITERION_ABOUT,
  CRITERION_CHECK_KINDS,
  CRITERION_CHECK_MEANINGS,
  MAX_SESSION_CRITERIA,
  MAX_STORED_SESSION_CRITERIA,
  type CriterionAbout,
  type CriterionCheckKind,
  type CriterionCheckMeaning,
} from "@synap/playbooks";
import { checkCriterionMeaning } from "@synap-core/types/units";
import { DECLARED_SLOT_KEY_RE } from "../services/focus-sessions/slot-keys.js";
import {
  MEASURE_CHECK_VERB,
  NAMES_A_PARAM,
  measureParamPaths,
  templateMeasureSpecSchema,
} from "../services/capabilities/measure-check.js";
import {
  SESSION_FACTS_VERB,
  sessionFactSpecSchema,
} from "../services/focus-sessions/evaluations/session-facts-spec.js";

/** The longest a criterion's `check.params` may be, as JSON. */
const CHECK_PARAMS_MAX_CHARS = 2000;

/** ONE criterion, a goal template's measure naming its params included. */
const anyCriterionSchema = z
  .strictObject({
    key: z
      .string()
      .min(1)
      .max(80)
      .regex(/^[a-z0-9][a-z0-9_.-]*$/, {
        message: "Criterion key must be a lowercase slug",
      }),
    statement: z.string().trim().min(1).max(500),
    required: z.boolean().optional(),
    check: z.strictObject({
      kind: z.enum(
        CRITERION_CHECK_KINDS as readonly [
          CriterionCheckKind,
          ...CriterionCheckKind[],
        ]
      ),
      capability: z.string().min(1).max(200).optional(),
      evidenceKey: z.string().min(1).max(80).optional(),
      hint: z.string().max(1000).optional(),
      /**
       * kind=capability: the verb's arguments (P8). For `measure.check`:
       * `{ op, params, threshold, comparator }`, checked below.
       */
      params: z
        .record(z.string().max(80), z.unknown())
        .refine((p) => Object.keys(p).length <= 20, {
          message: "check.params holds at most 20 keys",
        })
        .refine((p) => JSON.stringify(p).length <= CHECK_PARAMS_MAX_CHARS, {
          message: `check.params is at most ${CHECK_PARAMS_MAX_CHARS} characters of JSON`,
        })
        .optional(),
    }),
    stageKey: z.string().min(1).max(120).optional(),
    /** R5 — what kind of check this is, in people's words. */
    checkKind: z
      .enum(
        CRITERION_CHECK_MEANINGS as readonly [
          CriterionCheckMeaning,
          ...CriterionCheckMeaning[],
        ]
      )
      .optional(),
    /** R7 — about the result (default) or the method. */
    about: z
      .enum(CRITERION_ABOUT as readonly [CriterionAbout, ...CriterionAbout[]])
      .optional(),
    /**
     * The key of the session output this criterion checks: THE pairing of a
     * criterion with an output (`criteriaByOutput`, `@synap-core/types/units`;
     * work-model W1, W4). The same alphabet as a declared slot key.
     */
    outputKey: z
      .string()
      .regex(DECLARED_SLOT_KEY_RE, {
        message:
          "outputKey must be an output key (a lowercase slug: a-z, 0-9, -)",
      })
      .optional(),
    /**
     * The goal it was copied from (`goal-run-criteria.ts`). Accepted so a
     * client that sends the whole stored list back keeps the mark.
     */
    fromGoal: z.string().uuid().optional(),
  })
  .superRefine((c, ctx) => {
    // R5: the declared meaning must fit the check that carries it.
    const incoherent = checkCriterionMeaning(c);
    if (incoherent) {
      ctx.addIssue({
        code: "custom",
        message: incoherent,
        path: ["checkKind"],
      });
    }
    // A criterion about HOW the work is done checks no output (W4).
    if (c.about === "method" && c.outputKey) {
      ctx.addIssue({
        code: "custom",
        message:
          'A criterion about the method names no output: drop outputKey or set about to "result"',
        path: ["outputKey"],
      });
    }
    if (c.check.kind === "capability" && !c.check.capability) {
      ctx.addIssue({
        code: "custom",
        message: "A capability check names the capability verb to run",
        path: ["check", "capability"],
      });
    }
    // Arguments belong to a verb: only a capability check runs one.
    if (c.check.params && c.check.kind !== "capability") {
      ctx.addIssue({
        code: "custom",
        message: "check.params goes with a capability check only",
        path: ["check", "params"],
      });
    }
    // A measure is checked here, at the write: a misspelled op or param would
    // be a criterion that measures something else, or nothing.
    if (c.check.capability === MEASURE_CHECK_VERB) {
      const measure = templateMeasureSpecSchema.safeParse(c.check.params ?? {});
      if (!measure.success) {
        for (const issue of measure.error.issues) {
          ctx.addIssue({
            code: "custom",
            message: `measure.check: ${issue.message}`,
            path: ["check", "params", ...issue.path.map(String)],
          });
        }
      }
    }
    // A fact the pod recorded: a misspelled one would never be met.
    if (c.check.capability === SESSION_FACTS_VERB) {
      const spec = sessionFactSpecSchema.safeParse(c.check.params ?? {});
      if (!spec.success) {
        for (const issue of spec.error.issues) {
          ctx.addIssue({
            code: "custom",
            message: `session.facts: ${issue.message}`,
            path: ["check", "params", ...issue.path.map(String)],
          });
        }
      }
    }
    // A need ref (0426) instead of a verb: it must name a need of the
    // vocabulary (and, with a suffix, one of its intents).
    if (c.check.capability && looksLikeNeedRef(c.check.capability)) {
      const problem = needRefProblem(c.check.capability);
      if (problem) {
        ctx.addIssue({
          code: "custom",
          message: problem,
          path: ["check", "capability"],
        });
      }
    }
  })
  // An evidence check with no evidenceKey is posted under the criterion's own
  // key: stored filled, so every reader reads one key.
  .transform((c) =>
    c.check.kind === "evidence" && !c.check.evidenceKey
      ? { ...c, check: { ...c.check, evidenceKey: c.key } }
      : c
  );

/**
 * ONE criterion of a session, a stage or a goal: values only. A param is a
 * goal TEMPLATE's (`playbookCriteriaSchema`), filled at the goal's start;
 * here nothing would ever fill it, and the check would never be measured.
 */
export const sessionCriterionSchema = anyCriterionSchema.superRefine(
  (c, ctx) => {
    if (c.check.capability !== MEASURE_CHECK_VERB) return;
    for (const path of measureParamPaths(c.check.params))
      ctx.addIssue({
        code: "custom",
        message: `measure.check: ${NAMES_A_PARAM}`,
        path: ["check", "params", ...path],
      });
  }
);

/** A criteria list of at most `max`, keys unique. */
const criteriaListSchema = <T extends z.ZodType<{ key: string }>>(
  max: number,
  item: T
) =>
  z
    .array(item)
    .max(max)
    .superRefine((list, ctx) => {
      const seen = new Set<string>();
      list.forEach((c, index) => {
        if (seen.has(c.key)) {
          ctx.addIssue({
            code: "custom",
            message: `Duplicate criterion key "${c.key}" — keys are unique within a session`,
            path: [index, "key"],
          });
        }
        seen.add(c.key);
      });
    });

/**
 * ONE declared list: a playbook's, a stage's, or a session's own at its start
 * — at most `MAX_SESSION_CRITERIA`.
 */
export const sessionCriteriaSchema = criteriaListSchema(
  MAX_SESSION_CRITERIA,
  sessionCriterionSchema
);

/**
 * A PLAYBOOK's own criteria: a goal template's checks may name its params
 * (`windowDays: { param }`, a filter's `value: { param }`), which the goal's
 * start fills (`goalContentFromTemplate`). A playbook that is no goal
 * template is refused them (`criteriaParamProblems`).
 */
export const playbookCriteriaSchema = criteriaListSchema(
  MAX_SESSION_CRITERIA,
  anyCriterionSchema
);

/**
 * `goalCriterionKeys` on every start and update door: which of the goal's
 * criteria the work is on (`goal-run-criteria.ts` checks them against it).
 */
export const goalCriterionKeysSchema = z
  .array(z.string().trim().min(1).max(80))
  .max(MAX_SESSION_CRITERIA);

/**
 * A session's WHOLE stored list (its playbook's criteria plus its own), as an
 * update writes it — at most `MAX_STORED_SESSION_CRITERIA`, so a playbook's
 * built-in criteria never use up the session's own room.
 */
export const storedSessionCriteriaSchema = criteriaListSchema(
  MAX_STORED_SESSION_CRITERIA,
  sessionCriterionSchema
);

/**
 * Evidence an agent posts for `evidence`-checked criteria: one entry per
 * `evidenceKey`, a boolean outcome plus an optional one-line detail. Keys are
 * matched against the session's criteria; an unmatched key grades nothing.
 */
export const sessionEvidenceSchema = z.record(
  z.string().min(1).max(80),
  z.strictObject({
    passed: z.boolean(),
    detail: z.string().max(2000).optional(),
  })
);
