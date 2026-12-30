/**
 * PlaybookStage — the ONE runtime WRITE-boundary schema.
 *
 * `PlaybookStage` (@synap/playbooks) was a TypeScript-only fiction: every write
 * door validated `stages` as `z.array(z.record(...))`, an unvalidated bag, and
 * readers defended with inline `as` casts. This is the runtime half — the single
 * place a stage is validated before it lands in the `playbooks.stages` jsonb.
 *
 * It lives HERE, not in @synap/playbooks, on purpose: that package is a
 * dependency-free contract package ("the Hub-REST door + service own
 * validation"), and every consumer of this schema is in @synap/api. The pure
 * half — the `PlaybookStage` type, `PlaybookStageCategory`, the category list,
 * and `resolveStageCategory` (the ONE place a legacy stage's category is
 * defaulted) — stays with the type it describes.
 *
 * Stages are stored as jsonb, so the object schema is LOOSE (`z.looseObject`):
 * unknown keys are preserved, never stripped — a strict object would silently
 * DROP fields on an update round-trip.
 */

import { z } from "zod";
import {
  PLAYBOOK_STAGE_CATEGORIES,
  STAGE_GATE_PROPOSAL_TYPES,
  AWAITED_GATE_PROPOSAL_TYPES,
  type AwaitedGateProposalType,
  MAX_STAGE_LESSONS,
  PLAYBOOK_FOR_EACH_MAX_BATCH,
  PLAYBOOK_FOR_EACH_MAX_ITEMS,
  PLAYBOOK_STAGE_TIERS,
  PLAYBOOK_TOOL_MAX_CHARS,
  PLAYBOOK_TOOLS_MAX,
  STAGE_LESSON_MAX_CHARS,
  type PlaybookStage,
  type PlaybookStageCategory,
  type PlaybookStageTier,
  type StageGateProposalType,
} from "@synap/playbooks";
import type { TrackStageDeclaration } from "@synap-core/types/units";
import { sessionCriteriaSchema } from "./session-criteria.js";
import { AskSchema } from "@synap-core/types/ask";
import {
  requiresSchema,
  stageRunnerSchema,
  stageUsesSchema,
} from "./playbook-runner.js";

/**
 * The six, as a zod enum. Derived from the contract package's list rather than
 * re-typed, so the door can never drift from the type.
 */
export const playbookStageCategorySchema = z.enum(
  PLAYBOOK_STAGE_CATEGORIES as readonly [
    PlaybookStageCategory,
    ...PlaybookStageCategory[],
  ]
);

/**
 * The model tiers, as a zod enum derived from the contract package's
 * list so the door cannot drift from the type.
 */
export const playbookStageTierSchema = z.enum(
  PLAYBOOK_STAGE_TIERS as readonly [PlaybookStageTier, ...PlaybookStageTier[]]
);

/**
 * A relation-type slug (`made_for`, `derived_from`) — what a slot's
 * `relationToSubject` names. Shared by the stage-level and playbook-level slot
 * schemas so the two levels cannot accept different spellings.
 */
export const relationTypeSlugSchema = z
  .string()
  .trim()
  .min(1)
  .max(80)
  .regex(/^[a-z][a-z0-9_-]*$/, {
    message:
      'relationToSubject must be a relation type slug (lowercase, e.g. "made_for")',
  });

/** See `PlaybookStageEndAsk`: label, facts, what moves, the ask, its options source. */
export const stageEndAskSchema = z
  .strictObject({
    label: z.string().trim().min(1).max(200),
    why: z.string().trim().min(1).max(500).optional(),
    unblocks: z.string().trim().min(1).max(200).optional(),
    ask: AskSchema,
    optionsFrom: z
      .strictObject({ relation: relationTypeSlugSchema })
      .optional(),
    advanceOn: z.string().trim().min(1).max(200).optional(),
  })
  .refine(
    (e) =>
      e.advanceOn === undefined ||
      (e.ask.mode === "confirm" && e.advanceOn === "yes") ||
      (e.ask.mode === "choose" &&
        e.ask.options.some((o) => (o.value ?? o.label) === e.advanceOn)),
    {
      message:
        'endAsk.advanceOn names a declared choose option\'s value, or "yes" for a confirm',
      path: ["advanceOn"],
    }
  )
  .refine((e) => !e.optionsFrom || e.ask.mode === "choose", {
    message: "endAsk.optionsFrom fills only a choose ask",
    path: ["optionsFrom"],
  });

const IDENTIFIER_PATH = /^[A-Za-z_][A-Za-z0-9_]*(\.[A-Za-z_][A-Za-z0-9_]*)*$/;
const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]*$/;
/** A path segment that reaches the prototype chain when resolved against an object. */
const UNSAFE_SEGMENTS = new Set(["__proto__", "constructor", "prototype"]);
const hasNoUnsafeSegment = (path: string) =>
  !path.split(".").some((seg) => UNSAFE_SEGMENTS.has(seg));
const UNSAFE_SEGMENT_MESSAGE =
  "a path may not contain __proto__, constructor or prototype";
const FOR_EACH_AS_MESSAGE =
  'forEach.as must be a plain identifier (e.g. "shot"), not prose';
const FOR_EACH_MESSAGE =
  'forEach must name a collection as an identifier path (e.g. "shots" or "subject.shots"), not prose';

const WHEN_PARAM_MESSAGE =
  'when.param must name a run param or output as an identifier path (e.g. "needsVoiceover" or "subject.kind"), not prose';

const STAGE_DOMAIN_MESSAGE =
  'Stage domain must be a workspace template slug (lowercase, e.g. "crm"), not a workspace id or name';

/**
 * One stage. `category` is REQUIRED here (the write boundary) while optional on
 * the `PlaybookStage` interface — legacy stored stages have none and must keep
 * reading fine, but nothing new may be written without one.
 */
export const playbookStageSchema = z.looseObject({
  /**
   * Stable identifier; the value that lands on `focus_sessions.currentStage`.
   * Bounded and whitespace-trimmed because it is an id, not prose.
   */
  key: z
    .string()
    .min(1)
    .max(120)
    .refine((v) => v.trim() === v, {
      message: "Stage key must not have leading or trailing whitespace",
    }),
  name: z.string().min(1).max(200),
  category: playbookStageCategorySchema,
  description: z.string().max(5000).optional(),
  goal: z.string().max(5000).optional(),
  /**
   * The tools of this stage, a SUBSET of its playbook's `tools` (refused
   * otherwise, `foldPlaybookTools`): while it is active the run gets its class
   * floor plus these only. See `PlaybookStage.tools`.
   */
  tools: z
    .array(z.string().trim().min(1).max(PLAYBOOK_TOOL_MAX_CHARS))
    .max(PLAYBOOK_TOOLS_MAX)
    .optional(),
  /** DEPRECATED input: folded into `tools` at the write door, never stored. */
  grants: z
    .array(
      z.looseObject({
        kind: z.enum(["tool", "skill", "command"]),
        id: z.string().min(1),
      })
    )
    .optional(),
  expectedOutputs: z
    .array(
      z.looseObject({
        kind: z.string().min(1),
        label: z.string().min(1),
        icon: z.string().optional(),
        // Parsed, not carried: a pinned stage's slots become a session's.
        ask: AskSchema.nullable().optional(),
        /** See `ExpectedOutput.relationToSubject` — the edge written output → subject on satisfy. */
        relationToSubject: relationTypeSlugSchema.optional(),
        /** See `ExpectedOutput.optional` — produced if it applies, never owed. */
        optional: z.boolean().optional(),
      })
    )
    .optional(),
  suggestedTasks: z.array(z.string()).optional(),
  /** Order WITHIN the category group — never a global order. */
  position: z.number().int().optional(),
  indefinite: z.boolean().optional(),
  /**
   * Entry gate (optional; absent ⇒ the stage advances freely).
   *
   * STRICT, unlike its siblings: the surrounding stage object is loose because
   * dropping an unknown stage field on a round-trip would lose data, but a gate
   * is a CONTROL. A misspelled key inside a control that silently survives
   * validation is how "the stage looked gated and wasn't" happens — so an
   * unknown key here is a parse error, not a preserved passenger.
   */
  gate: z
    .union([
      z.strictObject({
        // "check" evaluates the criteria of the stage being LEFT before the run
        // may continue (services/playbooks/stage-gate.ts).
        kind: z.enum(["human", "check"]),
        // Closed set, derived from the contract package — see the comment on
        // `PlaybookStageGate.proposalType` for why a free string here would file
        // gates that approve without ever resuming the run.
        proposalType: z
          .enum(
            STAGE_GATE_PROPOSAL_TYPES as readonly [
              StageGateProposalType,
              ...StageGateProposalType[],
            ]
          )
          .optional(),
      }),
      // A stage that WAITS FOR A NAMED PROPOSAL (`PlaybookStageAwaitedGate`):
      // no pause, no stage-gate proposal — the named proposal's approval
      // advances the stage. Closed set, same reason as above.
      z.strictObject({
        kind: z.literal("awaits").optional(),
        proposalType: z.enum(
          AWAITED_GATE_PROPOSAL_TYPES as readonly [
            AwaitedGateProposalType,
            ...AwaitedGateProposalType[],
          ]
        ),
      }),
    ])
    .optional(),
  /** Binary acceptance criteria belonging to this stage (stageKey stamped at instantiate). */
  criteria: sessionCriteriaSchema.optional(),
  /** What earlier runs of this stage taught — see `PlaybookStage.lessons`. */
  lessons: z
    .array(z.string().trim().min(1).max(STAGE_LESSON_MAX_CHARS))
    .max(MAX_STAGE_LESSONS)
    .optional(),
  /**
   * The DOMAIN this stage is worked in — a workspace TEMPLATE slug
   * (`workspaces.package_slug`), see `PlaybookStage.domain`. Slug-shaped so a
   * workspace id or a display name is refused at the door rather than stored
   * as a domain no workspace will ever carry.
   */
  domain: z
    .string()
    .trim()
    .min(1)
    .max(120)
    .regex(/^@?[a-z0-9][a-z0-9._/-]*$/, { message: STAGE_DOMAIN_MESSAGE })
    .refine(
      (v) =>
        !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(
          v
        ),
      { message: STAGE_DOMAIN_MESSAGE }
    )
    .optional(),
  /**
   * The subject status value this stage corresponds to — see
   * `PlaybookStage.subjectStatus`. Meaningful only when the playbook's
   * `subjectProfile.statusProperty` names the property; a stage carrying one
   * on a playbook without it is inert (never refused: the property may be
   * declared later).
   */
  subjectStatus: z.string().trim().min(1).max(200).optional(),
  /**
   * The subject status value this stage's APPROVED work reaches — see
   * `PlaybookStage.onApproved` (decision D2). Same shape and same inertness
   * as `subjectStatus`.
   */
  onApproved: z.string().trim().min(1).max(200).optional(),
  /**
   * Where a failed gate returns the run — see `PlaybookStage.onFail`. STRICT
   * like `gate`: it is a control, and a misspelled key must not survive.
   */
  onFail: z
    .strictObject({ toStage: z.string().trim().min(1).max(200) })
    .optional(),
  /**
   * Model tier — see `PlaybookStage.tier`. Closed set: a typo
   * ("fast", "Deep") is refused at the door rather than stored as a tier no
   * executor will ever map.
   */
  tier: playbookStageTierSchema.optional(),
  /**
   * Run the stage once per item of a collection — see `PlaybookStage.forEach`.
   * STRICT like `gate` and `onFail`: it is a control, so a misspelled key
   * ("each", "ovr") must not survive as a stage that looks fanned out and is
   * not. `over` and `as` are identifier paths, so prose or a template string is
   * refused at the door.
   */
  forEach: z
    .strictObject({
      over: z
        .string()
        .trim()
        .regex(IDENTIFIER_PATH, { message: FOR_EACH_MESSAGE })
        .refine(hasNoUnsafeSegment, { message: UNSAFE_SEGMENT_MESSAGE })
        .max(200),
      as: z
        .string()
        .trim()
        .regex(IDENTIFIER, { message: FOR_EACH_AS_MESSAGE })
        .refine(hasNoUnsafeSegment, { message: UNSAFE_SEGMENT_MESSAGE })
        .max(60)
        .optional(),
      /** Declared ceiling on items per run; never above the pod-wide cap. */
      max: z.number().int().min(1).max(PLAYBOOK_FOR_EACH_MAX_ITEMS).optional(),
      /** Items per child run (default 1). */
      batch: z
        .number()
        .int()
        .min(1)
        .max(PLAYBOOK_FOR_EACH_MAX_BATCH)
        .optional(),
    })
    .optional(),
  /**
   * Run the stage only when a condition holds — see `PlaybookStage.when`.
   * STRICT like `gate`, `onFail` and `forEach`: a misspelled key ("equal",
   * "exist") must not survive as a stage that looks conditional and is not.
   * `param` is an identifier path, so prose or an expression is refused; a
   * condition with neither `equals` nor `exists` tests nothing and is refused.
   */
  when: z
    .strictObject({
      param: z
        .string()
        .trim()
        .regex(IDENTIFIER_PATH, { message: WHEN_PARAM_MESSAGE })
        .refine(hasNoUnsafeSegment, { message: UNSAFE_SEGMENT_MESSAGE })
        .max(200),
      equals: z
        .union([z.string().max(500), z.number(), z.boolean(), z.null()])
        .optional(),
      exists: z.boolean().optional(),
    })
    .refine((w) => w.equals !== undefined || w.exists !== undefined, {
      message: "when needs `equals` or `exists`",
    })
    .optional(),
  /**
   * WHO does this step — see `PlaybookStage.runner` and `playbook-runner.ts`.
   * Absent ⇒ the run's own agent.
   */
  runner: stageRunnerSchema.optional(),
  /**
   * The step IS another playbook, pinned at a version — see
   * `PlaybookStage.uses`. The write door fills in `version` and checks the
   * playbook exists, the chain has no cycle and is not too deep
   * (`services/playbooks/stage-uses.ts`).
   */
  uses: stageUsesSchema.optional(),
  /** The tools this step needs, by capability key — see `PlaybookStage.requires`. */
  requires: requiresSchema.optional(),
  /**
   * The question the POD asks the person when a run's turn ends this stage —
   * see `PlaybookStageEndAsk` (`services/runs/stage-end-ask.ts` raises it).
   * STRICT like `gate`: it is a control, so a misspelled key must not survive
   * as a stage that looks like it asks and never does. The ask is parsed by
   * the ONE ask schema; `optionsFrom` fills only a `choose`.
   */
  endAsk: stageEndAskSchema.optional(),
});

// ── Compile-time coverage floor: every stage field is CLASSIFIED ─────────────
//
// A track reads its pinned stages through ONE whitelist, `readStage`
// (@synap-core/types/units track.ts). A field added here (the write door) or on
// `PlaybookStage` (the type) but not there is stored, pinned into every track
// snapshot — and silently invisible to every track reader. That is how
// `stage.domain` would have been lost (W2a). So every key of BOTH the type and
// this schema must be classified: READ by the track (and therefore declared on
// `TrackStageDeclaration`) or WITHHELD with a reason. A new unclassified key
// makes `_stageFieldsClassified` `never` and the build stops here.
//
// What this does NOT prove: that `readStage` actually ASSIGNS a READ field —
// only that its output type declares it. `track.test.ts` covers the values.

/** Stage fields the track read (`readStage`) projects. */
const _TRACK_READ_STAGE_FIELDS = [
  "key",
  "name",
  "category",
  "description",
  "goal",
  "expectedOutputs",
  "suggestedTasks",
  "criteria",
  "gate",
  "indefinite",
  "domain",
] as const satisfies ReadonlyArray<
  keyof PlaybookStage & keyof TrackStageDeclaration
>;

/** Stage fields a track never reads — each with its reason. */
const _TRACK_WITHHELD_STAGE_FIELDS = [
  // A stage's tools narrow a session RUN of the playbook (the run's tool
  // profile); a track stage session is started without a template binding.
  // `grants` is their deprecated input, folded into `tools` at the write door.
  "tools",
  "grants",
  // Order within a category group — the snapshot's array order is the track's.
  "position",
  // Agent guidance revised by the lessons scanner on the LIVE playbook; a
  // pinned copy would go stale.
  "lessons",
  // A track has NO entity subject (services/tracks/* use subjectType "track"),
  // so a stage's tie to a subject's lifecycle value has nothing to write and
  // nothing to follow on a track; it governs session RUNS of the playbook.
  "subjectStatus",
  // Same reason: the value an approved stage reaches is a subject's.
  "onApproved",
  // The failed-gate return path is applied by the SESSION run's gate
  // (`stage-on-fail.ts`); a track's gate holds and resumes explicitly.
  "onFail",
  // The model tier of a session RUN's turn; a track stage session is started
  // by the tracks service, which does not pick a model.
  "tier",
  // A track stage session is started once by the tracks service; fanning a
  // stage out over a collection into child runs is a session RUN's concern
  // (the stage runner, `stage-for-each.ts`).
  "forEach",
  // A track stage session is started by the tracks service; skipping a stage
  // on a condition is a session RUN's concern, and nothing consumes it yet.
  "when",
  // Who does a step, the step that IS a playbook, and the tools it needs are
  // a session RUN's concern (the stage runner hands the step over); a track
  // stage session is started by the tracks service and the `project` scope is
  // legacy (spec 7111934d §6).
  "runner",
  "uses",
  "requires",
  // Raised by the pod when a session RUN's turn ends the stage
  // (`services/runs/stage-end-ask.ts`); a track stage session has no run turn.
  "endAsk",
] as const satisfies ReadonlyArray<keyof PlaybookStage>;

type ClassifiedStageField =
  | (typeof _TRACK_READ_STAGE_FIELDS)[number]
  | (typeof _TRACK_WITHHELD_STAGE_FIELDS)[number];
type _StageFieldsClassified =
  Exclude<
    keyof PlaybookStage | keyof typeof playbookStageSchema.shape,
    ClassifiedStageField
  > extends never
    ? true
    : never;
const _stageFieldsClassified: _StageFieldsClassified = true;
void _stageFieldsClassified;

/**
 * A playbook's full ordered stage list. `key` must be UNIQUE within one
 * playbook: `focus_sessions.currentStage` stores a bare key, so a duplicate
 * makes the active stage ambiguous.
 */
export const playbookStagesSchema = z
  .array(playbookStageSchema)
  .superRefine((stages, ctx) => {
    const seen = new Set<string>();
    stages.forEach((stage, index) => {
      if (seen.has(stage.key)) {
        ctx.addIssue({
          code: "custom",
          message:
            `Duplicate stage key "${stage.key}" — stage keys must be unique ` +
            "within a playbook (focus_sessions.currentStage stores the bare key)",
          path: [index, "key"],
        });
      }
      seen.add(stage.key);
    });
  });

export type PlaybookStageInput = z.infer<typeof playbookStageSchema>;
