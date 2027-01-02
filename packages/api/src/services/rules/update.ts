/**
 * The ONE governed UPDATE door for a RULE — and the door that ACTIVATES a draft.
 *
 * ── WHY THIS EXISTS ─────────────────────────────────────────────────────────
 * There was no update path for a rule at all. The skills router exposed
 * `createRule · dryRunRule · listRules · renewRule · getRule` and nothing that
 * could change a rule's sentence, and `skills.update` is not a substitute:
 * `intent` and `expiresAt` do not reach it, and `scope` is an OBJECT on
 * `createRule` and a BARE ENUM on `skills.update` — the fork class this
 * codebase repeatedly pays for. So editing a rule meant delete-and-recreate: a
 * new id, lost run history, lost lineage.
 *
 * The one back door — editing the compiled automation directly — is what the
 * system already reports as DAMAGE: `detectRuleDivergence` (./index.ts)
 * compares the flow hash the rule recorded against the automation's hash today,
 * and the phone renders it as "Its automation has been edited since the rule was
 * written, so what runs may no longer match this sentence." A product that
 * detects an edit as damage and offers no way to make the edit properly is
 * telling the user their only available action is the wrong one.
 *
 * ── THE SAME SHAPE AS CREATE, DELIBERATELY ──────────────────────────────────
 * This door takes `createRule`'s input shape — `intent`, the `RuleScope`
 * OBJECT (kind + workspaceId + projectId), `expiresAt`, `factSkillId`,
 * `sentence`, `automationIds`, `draft` — and rebuilds the whole metadata blob
 * through `buildRuleMetadata`. It does not shallow-merge. That is the lesson
 * `renewRule` already documents in its own header: `skills.update` merges a
 * metadata patch onto the row bag, so a caller who omits `intent` erases the
 * prose an agent reads and a caller who omits `behaviours` erases the
 * divergence snapshot. A door that silently corrupts the thing it edits is
 * worse than no door, because it looks like it works.
 *
 * `renewRule` stays: it is the cheap, ungoverned, single-field review-date move.
 * This is the governed full-shape edit.
 *
 * ── HOW `diverged` IS CLEARED (earned, never stamped) ───────────────────────
 * By RECOMPILING the sentence, REWRITING the automation from it, and only then
 * re-hashing. The snapshot is therefore a claim about a convergence this call
 * actually performed. Setting `flowHash` to the automation's current hash
 * without recompiling would be the durable-lie shape `.claude/rules/backend-rules.md`
 * names: a marker asserting a convergence that never ran, which then
 * short-circuits the comparator forever.
 *
 * ── THE AUTOMATION IS UPDATED IN PLACE, NOT REPLACED ────────────────────────
 * Through the automations router's own `update` procedure (via `createCaller`,
 * the pattern `executors/capability.ts` already uses for `skills.setApproved`),
 * so the rule inherits that door's event-pattern check, its
 * `assertValidTriggerFilters` gate, its flow-node + catalog validation, its
 * `assertWorkspaceWrite` floor and its monotonic `version` bump — with no
 * second implementation to drift. Keeping the automation's ID is the point:
 * `automation_runs` reference it, so replacing the row is exactly the
 * "lost run history" this door exists to avoid.
 *
 * The ONE case that cannot be an in-place update is a scope change that moves
 * the automation to a different workspace — `automations.update` cannot move a
 * row between workspaces, and a rule that changes workspace genuinely is a
 * different behaviour in a different lens. That path archives and re-creates,
 * and says so.
 */

import { TRPCError } from "@trpc/server";
import {
  db,
  skills,
  automations,
  eq,
  and,
  or,
  getActingAgentUserId,
  inArray,
  personOfOwner,
  setAutomationStatus,
  setSkillVersionContext,
  withCronTimezone,
} from "@synap/database";
import { AUTOMATION_STATUSES } from "@synap-core/types/units";
import {
  AUTOMATION_READ_SCOPE_KEY,
  keepRecordClause,
  AUTOMATION_SAVE_SPACE_KEY,
  MAX_AI_DISPATCHES_PER_DAY_KEY,
  MAX_RUNS_PER_DAY_KEY,
} from "@synap-core/types/automations";
import { createLogger } from "@synap-core/core";
import type { Context } from "../../context.js";
import { checkPermissionOrPropose } from "../../utils/permission-check.js";
import { isPodAdmin } from "../../utils/workspace-role.js";
import { assertWorkspaceWrite } from "../../utils/workspace-write-access.js";
import type { NamedGrantPermission } from "../../utils/grant-write-check.js";
import { classifyRuleIntent } from "../knowledge/classify-intent.js";
import {
  assertUnchangedSinceBase,
  editBaseOf,
  type EditBase,
} from "../proposals/edit-base.js";
import {
  APPROVED_VERSION_IN_USE_NOTE,
  agentEditHold,
  skillEditNeedsApproval,
  type SkillEditToJudge,
} from "../skills/skill-edit-approval.js";
import { visibleSkillsWhere } from "../skills/visibility.js";
import { FOR_POD_ADMIN_KEY } from "../proposals/pod-wide-change.js";
import { FILED_FOR_A_POD_ADMIN } from "./pod-wide.js";
import {
  PROSE_RULE_EDIT_MESSAGE,
  RULE_CATEGORY,
  RULE_METADATA_KEY,
  buildRuleMetadata,
  isProseRule,
  linkRuleHalves,
  readRuleMetadata,
  ruleNameFromIntent,
  unlinkRuleBehaviours,
  type RuleMetadata,
  type RuleRouting,
  type RuleScope,
  type RuleSeed,
} from "./index.js";
import { normalizeExpiresAt } from "./expiry.js";
import {
  readRuleStrength,
  withRuleStrength,
  type RuleStrength,
} from "@synap-core/types/skill-rule";
import { compileRuleSentence, type RuleCompileFailure } from "./compile.js";
import { applyRuleProjectScope } from "./scope.js";
import { readRuleSentence } from "./sentence-schema.js";
import { readRuleAutomationIds } from "./lineage.js";
import {
  changedMeanwhile,
  lockAsJudged,
  RULE_CHANGED_AFTER_ITS_AUTOMATIONS,
  SKILL_CHANGED_MEANWHILE,
  SkillChangedMeanwhile,
  THE_WORDS,
} from "../skills/judged-write.js";
import { snapshotBehaviours } from "./create.js";

/**
 * `triggerConfig` keys that are RUN POLICY set on the behaviour (the Rules
 * page's daily cap, the AI-dispatch cap), not part of the rule sentence. A
 * recompile carries them from the automation it replaces; every other key is
 * the sentence's and comes from the compiler alone (carrying all old keys would
 * keep a stale `eventPattern` across an event → schedule edit).
 */
export const RULE_RUN_POLICY_TRIGGER_KEYS = [
  MAX_RUNS_PER_DAY_KEY,
  MAX_AI_DISPATCHES_PER_DAY_KEY,
  // Where it saves in no space: chosen on the behaviour, not in the sentence.
  AUTOMATION_SAVE_SPACE_KEY,
  // What its runs read: chosen on the behaviour, not in the sentence.
  AUTOMATION_READ_SCOPE_KEY,
] as const;

export function withRunPolicy(
  compiled: Record<string, unknown>,
  previous: unknown
): Record<string, unknown> {
  const prev =
    previous && typeof previous === "object"
      ? (previous as Record<string, unknown>)
      : {};
  const carried: Record<string, unknown> = {};
  for (const key of RULE_RUN_POLICY_TRIGGER_KEYS) {
    if (prev[key] != null && !(key in compiled)) carried[key] = prev[key];
  }
  return { ...compiled, ...carried };
}

const logger = createLogger({ module: "rules-update" });

export interface UpdateRuleGovernedInput {
  userId: string;
  /** Present ⇒ an AGENT authored this edit; the gate routes it to a proposal. */
  agentUserId?: string;
  /**
   * The approval replay of this write's proposal: who authored it (recorded
   * as the automation's actor) and whether a person approved it. The replay
   * re-enters with no `agentUserId`, so the gate auto-grants for the operator;
   * the automation's status is decided from these facts
   * (`automationStatusAtCreate`).
   */
  approval?: { authorAgentUserId: string | null; personApproved: boolean };
  /**
   * Whose an automation this edit makes is, when a request is applied: its own
   * person. `userId` (the approver) only gives the right to write it.
   */
  ownerUserId?: string;
  /**
   * The approval replay only: the base this edit was proposed on
   * (`services/proposals/edit-base`, stamped below). The rule is rebuilt whole,
   * so a rule that changed since is refused, never overwritten.
   */
  editBase?: EditBase;
  /** The rule (`skills`) row being edited. */
  ruleId: string;
  /** The caller's workspace lens — used for the VISIBILITY floor, not the write. */
  workspaceId?: string | null;
  intent: string;
  scope: RuleScope;
  /** `null` CLEARS the review date; absent LEAVES IT UNCHANGED. */
  expiresAt?: string | Date | null;
  factSkillId?: string;
  /**
   * The full WHEN/WHERE/THEN. THREE states, like `expiresAt`: a sentence
   * REPLACES the behaviour, `null` REMOVES it (the rule becomes prose-only and
   * its automation is retired), and ABSENT leaves the stored sentence alone —
   * which then gets recompiled, so an edit to the prose cannot silently drop
   * the behaviour.
   */
  sentence?: unknown;
  /** Automations to link BESIDES the one this rule compiles. */
  automationIds?: string[];
  /**
   * `true` keeps (or returns) the rule to DRAFT: nothing is compiled and the
   * rule's own automation is archived, so a rule with holes has no artifact
   * that could fire. `false` ACTIVATES: the stored sentence is recompiled and
   * refused by clause if it still has a hole — which is why activation can
   * never be a status flip.
   */
  draft?: boolean;
  auditSource?: string;
  /** WHY this write — shown to the reviewer when an agent's call is proposed. */
  reasoning?: string;
  /**
   * The pod's own reactions compile pass keeping a rule in step with a
   * declaration the pod already holds (see `CreateRuleGovernedInput`): its
   * write, not somebody's request. Set by no other caller.
   */
  keptByThePod?: true;
  /**
   * A NEW template stamp — set only by the template-rule applier when it
   * updates a rule its owner never touched. Absent ⇒ the stored seed is
   * carried forward UNCHANGED, which is what makes an owner's edit visible to
   * the next reconcile (its fields no longer hash to the seed).
   */
  seed?: RuleSeed;
  /**
   * A NAMED permission that also permits this edit at rung 0 (the key's
   * grant), for a door whose act is narrower than editing any rule: a
   * playbook worker's pause or resume (`setWorkerPaused`, `playbook.update`
   * in the playbook's space). Rung 0 only; every later rung runs unchanged.
   */
  grantNamedPermission?: NamedGrantPermission;
  /**
   * How hard the rule is meant: `guidance` or `must` (`@synap-core/types/
   * skill-rule`). ABSENT leaves the stored strength alone, like `expiresAt`.
   * The only field a PROSE rule takes through this door: see
   * {@link proseStrengthOnlyProblem}.
   */
  strength?: RuleStrength;
}

export type UpdateRuleGovernedResult =
  | {
      status: "updated";
      ruleId: string;
      /** Every automation the rule is linked to AFTER the edit. */
      automationIds: string[];
      /** True when this edit left the rule as a draft (nothing can fire). */
      draft: boolean;
      /** Present when the edited behaviour is LIMITED to its project (`./scope.ts`). */
      scopeNote?: string;
    }
  | {
      status: "proposed";
      proposalId: string;
      scopeNote?: string;
      /** Present when an approved version stays in use meanwhile. */
      note?: string;
    }
  | { status: "not_found" }
  | {
      status: "denied";
      reason: string;
      /** Present when the refusal came from COMPILING — names WHEN/WHERE/THEN. */
      failure?: RuleCompileFailure;
    };

/**
 * Is this automation the rule's OWN behaviour (compiled by the rule door), as
 * opposed to a pre-existing automation the author merely linked?
 *
 * `metadata.ruleId` is stamped by `createRuleGoverned` and by this door. The
 * distinction is load-bearing: an edit may rewrite or archive the automation the
 * RULE produced, and must never touch one the author attached.
 */
function isRuleOwned(metadata: unknown, ruleId: string): boolean {
  if (!metadata || typeof metadata !== "object") return false;
  return (metadata as Record<string, unknown>).ruleId === ruleId;
}

type RuleRow = typeof skills.$inferSelect;

/**
 * The space a rule is kept in, by its own row: whoever changes the rule writes
 * there, whatever space the edit names. Null for a pod-wide rule and for a
 * person's own.
 */
function spaceOfRule(
  row: Pick<RuleRow, "scope" | "workspaceId">
): string | null {
  return row.scope === "workspace" ? row.workspaceId : null;
}

/**
 * A pod-wide rule steers everybody's agents. A pod admin changes it. Its own
 * person changes it at once only by taking away (`addsToWhatAgentsDo`); what
 * adds to what the pod's agents read or do is a request to a pod admin, from
 * its own person as from anybody else.
 */
async function isPodAdminsToDecide(
  row: Pick<RuleRow, "scope" | "userId">,
  userId: string,
  adds: boolean
): Promise<boolean> {
  if (row.scope !== "pod") return false;
  const own =
    row.userId === userId ||
    (!!row.userId && (await personOfOwner(db, row.userId)) === userId);
  if (own && !adds) return false;
  return !(await isPodAdmin(userId));
}

/** The same content, whatever order a stored object's keys come back in. */
function sameContent(a: unknown, b: unknown): boolean {
  const plain = (v: unknown): unknown =>
    Array.isArray(v)
      ? v.map(plain)
      : v && typeof v === "object"
        ? Object.fromEntries(
            Object.entries(v as Record<string, unknown>)
              .filter(([, x]) => x !== undefined)
              .sort(([k], [l]) => (k < l ? -1 : k > l ? 1 : 0))
              .map(([k, x]) => [k, plain(x)])
          )
        : v;
  return JSON.stringify(plain(a)) === JSON.stringify(plain(b));
}

/**
 * Does this edit give the pod's agents more to read or do than the stored rule
 * does? Its words, its sentence, its strength when made firmer, a later review
 * date (or none), switching it on again, a wider scope, a linked automation or
 * fact. What only takes away (off, shorter, weaker, less, narrower) does not.
 */
export async function addsToWhatAgentsDo(
  row: Pick<RuleRow, "id" | "body" | "metadata">,
  existing: RuleMetadata,
  input: UpdateRuleGovernedInput
): Promise<boolean> {
  if (input.intent.trim() !== (row.body?.trim() || existing.intent))
    return true;
  if (
    input.scope.kind === "pod" &&
    existing.scope.projectId &&
    input.scope.projectId !== existing.scope.projectId
  )
    return true;
  if (
    input.sentence !== undefined &&
    input.sentence !== null &&
    !sameContent(input.sentence, existing.sentence)
  )
    return true;
  if (input.strength === "must" && readRuleStrength(row.metadata) !== "must")
    return true;
  if (input.expiresAt !== undefined && existing.expiresAt) {
    const next = normalizeExpiresAt(input.expiresAt);
    if (!next || next > existing.expiresAt) return true;
  }
  if (existing.draft === true && input.draft !== true) return true;
  const linked = new Set(await readRuleAutomationIds(row.id));
  if ((input.automationIds ?? []).some((a) => !linked.has(a))) return true;
  if (input.factSkillId && input.factSkillId !== existing.factSkillId)
    return true;
  return false;
}

/** Applying a request is the approver's own act: it files no second one. */
const isApplyingARequest = (input: UpdateRuleGovernedInput): boolean =>
  input.ownerUserId !== undefined;

const POD_WIDE_RULE_REFUSAL =
  "A rule for the whole pod is changed by its own person or a pod admin, and only a pod admin makes a space's or a person's own rule one. Nothing was changed.";

/** Why `userId` may not bring a rule into this space, or null when they may. */
async function moveRefusal(
  userId: string,
  workspaceId: string
): Promise<string | null> {
  try {
    await assertWorkspaceWrite(db, userId, { workspaceId });
    return null;
  } catch (err) {
    if (err instanceof TRPCError && err.code === "FORBIDDEN")
      return "This would move the rule into a space where you do not write. Nothing was changed.";
    throw err;
  }
}

/** What a rule edit rewrites on its row: the base its approval is checked on. */
const RULE_EDIT_PATHS = [
  "name",
  "description",
  "body",
  "scope",
  "workspaceId",
  "metadata.rule",
  "metadata.strength",
] as const;

/**
 * Does this rule own an automation that runs now? An edit then rewrites a live
 * behaviour in place (`caller.update` below, as the person), whatever the
 * rule's own approval says.
 */
async function ownsActiveAutomation(ruleId: string): Promise<boolean> {
  const ids = await readRuleAutomationIds(ruleId);
  if (ids.length === 0) return false;
  const rows = await db
    .select({ status: automations.status, metadata: automations.metadata })
    .from(automations)
    .where(inArray(automations.id, ids));
  return rows.some(
    (a) => a.status === "active" && isRuleOwned(a.metadata, ruleId)
  );
}

/**
 * The gate options for this edit. An agent's edit is held on an approved
 * rule when it changes what was approved, and ALWAYS on an unapproved rule
 * that owns an active automation: that edit rewrites the running automation,
 * and the automation door would have made the same change a proposal, which
 * no "auto" setting lifts (security review 23 Dec, finding C).
 */
async function ruleEditHold(
  row: RuleRow,
  input: UpdateRuleGovernedInput,
  edit: SkillEditToJudge
) {
  const byAgent = !!(getActingAgentUserId() ?? input.agentUserId);
  if (!byAgent) return {};
  if (!row.approved) {
    return (await ownsActiveAutomation(row.id))
      ? {
          forcePropose: true as const,
          forcedForMemberReason: "LIVE_RULE_AUTOMATION_EDIT",
        }
      : {};
  }
  const needsApproval = await skillEditNeedsApproval({
    edit,
    existing: row,
    userId: input.userId,
    byAgent,
  });
  return agentEditHold({ needsApproval, byAgent, approved: row.approved });
}

export async function updateRuleGoverned(
  input: UpdateRuleGovernedInput
): Promise<UpdateRuleGovernedResult> {
  const intent = input.intent.trim();
  if (!intent) {
    return { status: "denied", reason: "A rule needs an intent." };
  }

  // ── Load, floored by the SAME visibility predicate every rule door uses ──
  // `includeExpired: true` because an expired rule is a prime edit target — the
  // same reasoning `renewRule` and `getRule` already document. Enforcing expiry
  // on this read would make the door unable to act on one of its main cases.
  const seen = await db.query.skills.findFirst({
    where: and(
      eq(skills.id, input.ruleId),
      eq(skills.category, RULE_CATEGORY),
      visibleSkillsWhere(input.userId, input.workspaceId ?? undefined, {
        includeExpired: true,
      })
    ),
  });
  // A request to make a space's rule, or a person's own, pod-wide is a pod
  // admin's to decide, with or without a seat there: they apply it on the rule
  // itself. A person's own rule is reached only for the request of its own
  // person; nothing else opens it.
  const row =
    !seen &&
    input.scope.kind === "pod" &&
    isApplyingARequest(input) &&
    (await isPodAdmin(input.userId))
      ? await db.query.skills.findFirst({
          where: and(
            eq(skills.id, input.ruleId),
            eq(skills.category, RULE_CATEGORY),
            or(
              eq(skills.scope, "workspace"),
              and(
                eq(skills.scope, "user"),
                eq(skills.userId, input.ownerUserId ?? "")
              )
            )
          ),
        })
      : seen;
  if (!row) return { status: "not_found" };
  if (input.editBase) {
    assertUnchangedSinceBase(
      "rule",
      row as unknown as Record<string, unknown>,
      input.editBase
    );
  }

  const existing = readRuleMetadata(
    row.metadata as Record<string, unknown> | null
  );
  if (!existing) {
    if (!isProseRule(row)) {
      return {
        status: "denied",
        reason:
          "This skill is categorised as a rule but carries no rule metadata, so there is nothing to edit.",
      };
    }
    // A PROSE rule takes ONE edit here: its strength, which lives beside the
    // loop blob (never in it), so setting it cannot turn the row into a
    // half-formed loop rule. Every other change goes to the skill door.
    const problem = proseStrengthOnlyProblem(row, input);
    if (problem) return { status: "denied", reason: problem };
    return updateProseRuleStrength(row, input, input.strength!);
  }

  // ABSENT leaves the stored date alone; `null` clears it. Two different acts,
  // spelled differently, exactly as `renewRule` distinguishes them.
  const expiresAt =
    input.expiresAt === undefined
      ? existing.expiresAt
      : normalizeExpiresAt(input.expiresAt);

  const draft = input.draft === true;
  const workspaceId =
    input.scope.kind === "workspace"
      ? (input.scope.workspaceId ?? input.workspaceId ?? null)
      : (input.workspaceId ?? null);

  // Where the rule is kept, and whether this edit takes it to another space.
  const keptIn = spaceOfRule(row);
  /** A space's or a person's own rule made the whole pod's: a pod admin's to decide, whosever. */
  const goesPodWide = row.scope !== "pod" && input.scope.kind === "pod";
  // The pod's own pass keeps a rule where it is; it never takes one to the pod.
  if (goesPodWide && input.keptByThePod === true)
    return { status: "denied", reason: POD_WIDE_RULE_REFUSAL };
  const toPodAdmin = goesPodWide
    ? !(await isPodAdmin(input.userId))
    : input.keptByThePod === true
      ? false
      : await isPodAdminsToDecide(
          row,
          input.userId,
          await addsToWhatAgentsDo(row, existing, input)
        );
  if (toPodAdmin && isApplyingARequest(input))
    return { status: "denied", reason: POD_WIDE_RULE_REFUSAL };
  const movesTo =
    (keptIn || toPodAdmin) &&
    input.scope.kind === "workspace" &&
    workspaceId !== keptIn
      ? workspaceId
      : null;

  // ── COMPILE (or, for a draft, deliberately do not) ──────────────────────
  // Before the gate: compiling is pure, and a rule that cannot run must not
  // cost the owner a proposal to review. Identical contract to the create door,
  // including the DRAFT INTERLOCK — see the `draft` note on `RuleMetadata`.
  /**
   * ABSENT means "the sentence is not part of this edit" — so the STORED one is
   * carried forward and recompiled. Explicit `null` means "remove the
   * behaviour".
   *
   * ⚠️ This distinction is load-bearing and its absence was a real defect in the
   * first cut of this door: `sentence` is optional on the wire, so a caller
   * editing only the prose (or only the review date) sent no sentence, the door
   * compiled nothing, and the archive branch below RETIRED THE RULE'S
   * AUTOMATION — silently destroying the behaviour of a rule whose author had
   * touched one word of its description. Same three-state shape as `expiresAt`
   * above, for the same reason: set / clear / not-mentioned are three different
   * acts and collapsing any two of them destroys data.
   */
  const sentenceInput =
    input.sentence === undefined ? existing.sentence : input.sentence;

  let compiled: ReturnType<typeof compileRuleSentence> | null = null;
  let scopeNote: string | undefined;
  if (sentenceInput !== undefined && sentenceInput !== null) {
    const sentence = readRuleSentence(sentenceInput);
    if (!sentence) {
      return {
        status: "denied",
        reason:
          "This rule's WHEN/THEN could not be read. Nothing was changed, because a rule stored with an unreadable sentence would silently never run.",
        failure: {
          clause: "WHEN",
          reason: "The rule sentence did not match the expected shape.",
        },
      };
    }
    if (!draft) {
      compiled = compileRuleSentence(sentence);
      if (!compiled.ok) {
        // ACTIVATION IS A RECOMPILE, NOT A FLIP. This is the refusal that makes
        // the draft state safe: a hole that was tolerated while the rule sat as
        // a draft is named here, by clause, at the moment someone tries to make
        // it real. There is no code path that arms a rule without passing here.
        return {
          status: "denied",
          reason: compiled.failure.reason,
          failure: compiled.failure,
        };
      }
      // ── SCOPE: same binding as the create door — see `./scope.ts`. An
      // activation (draft → live) passes here too, so a draft saved with a
      // project its WHEN cannot carry is refused at the moment it would arm.
      const scoped = applyRuleProjectScope(compiled, input.scope.projectId);
      if (!scoped.ok) {
        return {
          status: "denied",
          reason: scoped.failure.reason,
          failure: scoped.failure,
        };
      }
      ({ compiled, scopeNote } = scoped);
    }
  }

  // Re-classified from the NEW intent, for the same reason the create door
  // classifies: the classifier is a pure function of `intent` with an empty
  // context, so the stored routing must track the text it describes. Keeping
  // the old routing after an intent rewrite would leave a stored explanation of
  // a decision made about different words.
  const route = classifyRuleIntent(intent, {});
  const routing: RuleRouting = {
    shape: route.primary,
    confidence: route.shapes[0]?.confidence ?? 0,
    oneShot: route.oneShot,
    cues: route.shapes[0]?.cues ?? [],
  };

  /** The rule block this edit stores, around what only the write can know. */
  const nextRuleBlock = (
    derived: Pick<RuleMetadata, "behaviours" | "routing">
  ) => ({
    ...buildRuleMetadata({
      intent,
      scope: input.scope,
      ...(expiresAt ? { expiresAt } : {}),
      ...(draft ? { draft: true } : {}),
      ...(input.factSkillId
        ? { factSkillId: input.factSkillId }
        : existing.factSkillId
          ? { factSkillId: existing.factSkillId }
          : {}),
      behaviours: derived.behaviours,
      ...(derived.routing ? { routing: derived.routing } : {}),
      ...(sentenceInput !== undefined && sentenceInput !== null
        ? { sentence: sentenceInput }
        : {}),
      // Template provenance survives every edit — dropping it would make the
      // next template reconcile miss the rule and install it a second time.
      ...((input.seed ?? existing.seed)
        ? { seed: (input.seed ?? existing.seed)! }
        : {}),
      // A reaction's rule stays one through every edit (its pause included):
      // dropping it would orphan the reaction's pause from its row.
      ...(existing.reaction ? { reaction: existing.reaction } : {}),
    }),
    // `createdAt` is the RULE's birthday, not this edit's. `buildRuleMetadata`
    // stamps `now`, which would silently reset it on every save.
    createdAt: existing.createdAt,
  });

  const perm = await checkPermissionOrPropose({
    userId: input.userId,
    agentUserId: input.agentUserId,
    // Asked where the rule is kept; where it goes is asked below.
    workspaceId:
      toPodAdmin || goesPodWide
        ? undefined
        : (keptIn ?? workspaceId ?? undefined),
    subjectType: "rule",
    action: "update",
    // An agent's edit that needs approval stays in its proposal, under an auto
    // rule too. Judged on what the edit CHANGES: this door always sends the
    // whole rule, so unchanged words are left out, and the parts the write
    // derives (the flow snapshot, the routing) or keeps as bookkeeping (the
    // template stamp) are held as stored.
    ...(await ruleEditHold(
      { ...row, metadata: { ...row.metadata, [RULE_METADATA_KEY]: existing } },
      input,
      {
        columns: {
          scope: input.scope.kind,
          workspaceId: input.scope.kind === "workspace" ? workspaceId : null,
          ...(intent !== (row.body?.trim() || existing.intent)
            ? { body: intent }
            : {}),
        },
        metadata: {
          [RULE_METADATA_KEY]: {
            ...nextRuleBlock(existing),
            seed: existing.seed,
          },
          ...(input.strength ? { strength: input.strength } : {}),
        },
      }
    )),
    ...(toPodAdmin ? FILED_FOR_A_POD_ADMIN : {}),
    ...(input.grantNamedPermission
      ? { grantNamedPermission: input.grantNamedPermission }
      : {}),
    ...(input.reasoning ? { reasoning: input.reasoning } : {}),
    // FULL payload — an approved edit must reproduce THIS edit, not a labelled
    // shell. `id` is the rule being changed, so the executor re-enters this same
    // door rather than creating a second rule.
    data: {
      id: input.ruleId,
      ...(toPodAdmin ? { [FOR_POD_ADMIN_KEY]: true } : {}),
      intent,
      // Filed where the rule is kept: a move says where it goes.
      scope: movesTo ? { ...input.scope, workspaceId: movesTo } : input.scope,
      ...(expiresAt ? { expiresAt } : {}),
      // Explicit `null` must survive into the payload: "clear the review date"
      // is a real edit, and dropping it would approve into "leave it alone".
      ...(input.expiresAt === null ? { clearExpiresAt: true } : {}),
      ...(draft ? { draft: true } : {}),
      ...(input.factSkillId ? { factSkillId: input.factSkillId } : {}),
      automationIds: input.automationIds ?? [],
      routing,
      // The RESOLVED sentence, not the request's: an approval replay must
      // rebuild the behaviour this edit actually produces, including one
      // carried forward from the stored rule.
      ...(sentenceInput !== undefined && sentenceInput !== null
        ? { sentence: sentenceInput }
        : {}),
      // An explicit REMOVAL has to survive into the payload as its own signal,
      // or approving it would fall back to "carry the stored sentence forward"
      // and quietly keep the behaviour the author asked to delete.
      ...(input.sentence === null ? { clearSentence: true } : {}),
      ...(input.auditSource ? { auditSource: input.auditSource } : {}),
      ...(input.seed ? { seed: input.seed } : {}),
      // Absent stays absent across the approval hop ("leave it alone").
      ...(input.strength ? { strength: input.strength } : {}),
      // The base the approval is checked against, as `skill/update` carries.
      __editBase: editBaseOf(row, RULE_EDIT_PATHS),
    },
  });

  if ("denied" in perm && perm.denied) {
    return { status: "denied", reason: perm.reason };
  }
  if ("proposalId" in perm) {
    return {
      status: "proposed",
      proposalId: perm.proposalId,
      ...(row.approved ? { note: APPROVED_VERSION_IN_USE_NOTE } : {}),
      ...(scopeNote ? { scopeNote } : {}),
    };
  }

  if (movesTo) {
    const refused = await moveRefusal(input.userId, movesTo);
    if (refused) return { status: "denied", reason: refused };
  }

  // Judged on one read, written on another: if the row moved since, stop HERE,
  // before the first automation is touched, so "nothing was changed" is true.
  {
    const [now] = await db
      .select()
      .from(skills)
      .where(eq(skills.id, input.ruleId));
    if (!now || changedMeanwhile(row, now, THE_WORDS))
      return { status: "denied", reason: SKILL_CHANGED_MEANWHILE };
  }

  // ── Reconcile the BEHAVIOUR half ────────────────────────────────────────
  // Membership from the EDGE — the store — never from `metadata.behaviours[]`,
  // which holds only the divergence snapshot.
  const linkedIds = await readRuleAutomationIds(input.ruleId);
  const linkedRows = linkedIds.length
    ? await db
        .select({
          id: automations.id,
          workspaceId: automations.workspaceId,
          createdBy: automations.createdBy,
          metadata: automations.metadata,
          triggerConfig: automations.triggerConfig,
        })
        .from(automations)
        .where(inArray(automations.id, linkedIds))
    : [];
  const owned = linkedRows.filter((a) => isRuleOwned(a.metadata, input.ruleId));
  /** Automations the AUTHOR attached. Never rewritten, never archived here. */
  const attached = linkedIds.filter((id) => !owned.some((o) => o.id === id));

  const targetWorkspaceId =
    input.scope.kind === "workspace" ? workspaceId : null;
  const ownedAfter: string[] = [];
  /** Made by this call: retired again if the row moved before it is written. */
  const madeNow: string[] = [];
  const toArchive: string[] = [];

  if (compiled) {
    const reusable = owned.find((a) => a.workspaceId === targetWorkspaceId);
    // The run POLICY the user set on the behaviour — not part of the sentence,
    // so the compiler never emits it, and `automations.update` REPLACES
    // `triggerConfig` wholesale. Without this carry, re-saving a rule from the
    // composer silently dropped its daily cap (the Rules page "≤ N a day").
    const replaced = (reusable ?? owned[0])?.triggerConfig;
    // A schedule that names no zone keeps the zone of the behaviour it
    // replaces, also when a scope change re-creates it (decision 4dd3094e).
    const triggerConfig = await withCronTimezone(db, {
      triggerType: compiled.trigger.triggerType,
      // The sentence has no words for a `record` clause: it stays as stored.
      triggerConfig: keepRecordClause(
        compiled.trigger.triggerType,
        withRunPolicy(compiled.trigger.triggerConfig, replaced),
        replaced
      ),
      replaces: replaced,
    });
    // Any owned automation we are NOT reusing is retired — including one left
    // in the wrong workspace by a scope change, which `automations.update`
    // cannot move.
    toArchive.push(
      ...owned.filter((a) => a.id !== reusable?.id).map((a) => a.id)
    );
    if (reusable) {
      // IN PLACE, through the automations router's own door — see the header.
      // The id survives, so `automation_runs` keep pointing at the same
      // behaviour and the rule's run history is preserved across the edit.
      const { automationsRouter } =
        await import("../../routers/automations.js");
      const caller = automationsRouter.createCaller({
        db,
        authenticated: true as const,
        // Only its owner changes an automation: the request's person when it
        // is theirs, else whoever writes.
        userId:
          input.ownerUserId && reusable.createdBy === input.ownerUserId
            ? input.ownerUserId
            : input.userId,
        workspaceId: targetWorkspaceId,
        governedByParentWrite: "rule.update",
      } as unknown as Context);
      try {
        await caller.update({
          id: reusable.id,
          name: ruleNameFromIntent(intent),
          description: intent,
          triggerType: compiled.trigger.triggerType,
          triggerConfig,
          flowDefinition: compiled.flow,
          metadata: {
            ruleId: input.ruleId,
            kind: RULE_CATEGORY,
            ...(input.scope.projectId
              ? { projectId: input.scope.projectId }
              : {}),
          },
        });
      } catch (err) {
        // The door validates against the live catalog — checks the pure
        // compiler cannot make. A failure means the edited rule cannot run, so
        // it is a REFUSAL and NOTHING is written: the rule keeps the sentence
        // and the behaviour it had before this call.
        return {
          status: "denied",
          reason: `This rule's THEN cannot run: ${(err as Error).message}`,
          failure: { clause: "THEN", reason: (err as Error).message },
        };
      }
      ownedAfter.push(reusable.id);
    } else {
      const { materializeAutomationForPrincipal } =
        await import("../../routers/automations.js");
      try {
        const automationId = await materializeAutomationForPrincipal({
          database: db,
          definition: {
            workspaceId: targetWorkspaceId,
            name: ruleNameFromIntent(intent),
            description: intent,
            triggerType: compiled.trigger.triggerType,
            triggerConfig,
            flowDefinition: compiled.flow,
            status: "active",
            source: "user",
            metadata: {
              ruleId: input.ruleId,
              kind: RULE_CATEGORY,
              ...(input.scope.projectId
                ? { projectId: input.scope.projectId }
                : {}),
            },
          } as Parameters<
            typeof materializeAutomationForPrincipal
          >[0]["definition"],
          createdBy: input.ownerUserId ?? input.userId,
          agentUserId:
            input.agentUserId ?? input.approval?.authorAgentUserId ?? null,
          personApproved: input.approval?.personApproved ?? false,
        });
        if (automationId) {
          ownedAfter.push(automationId);
          madeNow.push(automationId);
        }
      } catch (err) {
        return {
          status: "denied",
          reason: `This rule's THEN cannot run: ${(err as Error).message}`,
          failure: { clause: "THEN", reason: (err as Error).message },
        };
      }
    }
  } else {
    // NO compiled behaviour — the rule is now a draft, or prose-only. EVERY
    // automation this rule owns is archived, so the rule's inertness is the
    // absence of a firing artifact rather than a flag on one. This is what makes
    // "return a live rule to draft" safe: there is nothing left to flip active.
    toArchive.push(...owned.map((a) => a.id));
  }

  if (toArchive.length > 0) {
    await setAutomationStatus(db, {
      from: AUTOMATION_STATUSES,
      to: "archived",
      where: inArray(automations.id, toArchive),
    });
    // Drop the membership edge too. An archived automation still named by the
    // `activates` edge would read as a permanent `"missing"` divergence on a
    // rule that is actually fine.
    await unlinkRuleBehaviours({
      ruleSkillId: input.ruleId,
      automationIds: toArchive,
      userId: input.userId,
    });
    logger.info(
      { ruleId: input.ruleId, automationIds: toArchive, draft },
      "rule update retired the automations it no longer owns"
    );
  }

  const automationIdsAfter = [
    ...new Set([...attached, ...(input.automationIds ?? []), ...ownedAfter]),
  ];

  // ── Re-snapshot — the ONLY honest way to clear `diverged` ────────────────
  // Hashes the automations AS THEY NOW ARE, after this call rewrote them from
  // the rule's own sentence. Earned, not stamped.
  const behaviours = await snapshotBehaviours(automationIdsAfter);

  const metadata = nextRuleBlock({ behaviours, routing });

  try {
    await db.transaction(async (tx) => {
      // Who wrote these words: the row keeps its owner whoever edits it.
      await setSkillVersionContext(tx, { authorId: input.userId });
      const current = await lockAsJudged(tx, row, THE_WORDS);
      await tx
        .update(skills)
        .set({
          workspaceId: input.scope.kind === "workspace" ? workspaceId : null,
          scope: input.scope.kind,
          name: ruleNameFromIntent(intent),
          description: intent,
          // The rule's intent IS the fact an agent reads while reasoning — that is
          // why a rule lives in `skills`. Editing the prose must edit the body.
          body: intent,
          // The strength rides beside the blob: absent in the edit keeps the
          // stored one (the bag is carried), a value replaces it.
          metadata: withRuleStrength(
            {
              ...((current.metadata as Record<string, unknown> | null) ?? {}),
              [RULE_METADATA_KEY]: metadata,
            },
            input.strength ?? readRuleStrength(current.metadata)
          ),
          updatedAt: new Date(),
        })
        .where(eq(skills.id, input.ruleId));
    });
  } catch (err) {
    if (err instanceof SkillChangedMeanwhile) {
      // What this call made is not left running beside a rule it never reached.
      if (madeNow.length > 0)
        await setAutomationStatus(db, {
          from: AUTOMATION_STATUSES,
          to: "archived",
          where: inArray(automations.id, madeNow),
        });
      return {
        status: "denied",
        reason: RULE_CHANGED_AFTER_ITS_AUTOMATIONS,
      };
    }
    // Any other failure: what this call made is not left running unlinked.
    if (madeNow.length > 0)
      await setAutomationStatus(db, {
        from: AUTOMATION_STATUSES,
        to: "archived",
        where: inArray(automations.id, madeNow),
      }).catch(() => undefined);
    throw err;
  }

  // Idempotent (the links unique edge absorbs a replay), so re-linking an
  // automation the rule already had is a no-op and a newly compiled one gains
  // its edge. NOT best-effort, for the same reason as on create: the edge is
  // the membership store, so a rule whose edge failed to write has silently
  // lost its behaviour.
  await linkRuleHalves({
    ruleSkillId: input.ruleId,
    ...(metadata.factSkillId ? { factSkillId: metadata.factSkillId } : {}),
    automationIds: automationIdsAfter,
    workspaceId,
  });

  return {
    status: "updated",
    ruleId: input.ruleId,
    automationIds: automationIdsAfter,
    draft,
    ...(scopeNote ? { scopeNote } : {}),
  };
}

/**
 * Why a PROSE rule refuses this edit, or null when the edit is a strength
 * change and nothing else. A prose rule's words are its skill body and its
 * scope is the row's own, so the edit must send them back UNCHANGED (the full
 * shape this door takes) and carry no review date, sentence, draft, fact skill
 * or automation, none of which a prose rule has. Anything else is the skill
 * door's (`PROSE_RULE_EDIT_MESSAGE`), as before.
 */
export function proseStrengthOnlyProblem(
  row: {
    body: string | null;
    description: string | null;
    name: string;
    scope: "pod" | "user" | "workspace";
    workspaceId: string | null;
  },
  input: Pick<
    UpdateRuleGovernedInput,
    | "intent"
    | "scope"
    | "strength"
    | "expiresAt"
    | "sentence"
    | "draft"
    | "factSkillId"
    | "automationIds"
  >
): string | null {
  if (!input.strength) return PROSE_RULE_EDIT_MESSAGE;
  const words = (
    row.body?.trim() ||
    row.description?.trim() ||
    row.name.trim()
  ).trim();
  const sameWords = input.intent.trim() === words;
  const sameScope =
    input.scope.kind === row.scope &&
    (row.scope !== "workspace" ||
      (input.scope.workspaceId ?? row.workspaceId) === row.workspaceId) &&
    !input.scope.projectId;
  const nothingElse =
    (input.expiresAt === undefined || input.expiresAt === null) &&
    (input.sentence === undefined || input.sentence === null) &&
    input.draft !== true &&
    !input.factSkillId &&
    (input.automationIds ?? []).length === 0;
  return sameWords && sameScope && nothingElse
    ? null
    : `${PROSE_RULE_EDIT_MESSAGE} Its strength can be set here: send its words and scope unchanged with only \`strength\`.`;
}

/**
 * Set a PROSE rule's strength, through the same gate as every rule edit
 * (`rule/update`): an agent's edit is a proposal, and its replay re-enters
 * {@link updateRuleGoverned} with the same fields, landing here again.
 */
async function updateProseRuleStrength(
  row: RuleRow,
  input: UpdateRuleGovernedInput,
  strength: RuleStrength
): Promise<UpdateRuleGovernedResult> {
  const toPodAdmin = await isPodAdminsToDecide(
    row,
    input.userId,
    strength === "must" && readRuleStrength(row.metadata) !== "must"
  );
  if (toPodAdmin && isApplyingARequest(input))
    return { status: "denied", reason: POD_WIDE_RULE_REFUSAL };
  const workspaceId = toPodAdmin
    ? null
    : (spaceOfRule(row) ?? input.workspaceId ?? null);
  const perm = await checkPermissionOrPropose({
    userId: input.userId,
    agentUserId: input.agentUserId,
    workspaceId: workspaceId ?? undefined,
    subjectType: "rule",
    action: "update",
    ...(await ruleEditHold(row, input, {
      columns: {},
      metadata: { strength },
    })),
    ...(toPodAdmin ? FILED_FOR_A_POD_ADMIN : {}),
    ...(input.reasoning ? { reasoning: input.reasoning } : {}),
    // The payload the replay needs to land here again: the words and scope
    // unchanged, and the strength.
    data: {
      id: input.ruleId,
      ...(toPodAdmin ? { [FOR_POD_ADMIN_KEY]: true } : {}),
      intent: input.intent.trim(),
      scope: input.scope,
      automationIds: [],
      strength,
      ...(input.auditSource ? { auditSource: input.auditSource } : {}),
      __editBase: editBaseOf(row, RULE_EDIT_PATHS),
    },
  });
  if ("denied" in perm && perm.denied) {
    return { status: "denied", reason: perm.reason };
  }
  if ("proposalId" in perm) {
    return {
      status: "proposed",
      proposalId: perm.proposalId,
      ...(row.approved ? { note: APPROVED_VERSION_IN_USE_NOTE } : {}),
    };
  }
  try {
    await db.transaction(async (tx) => {
      const current = await lockAsJudged(tx, row, THE_WORDS);
      await tx
        .update(skills)
        .set({
          metadata: withRuleStrength(current.metadata, strength),
          updatedAt: new Date(),
        })
        .where(eq(skills.id, input.ruleId));
    });
  } catch (err) {
    if (err instanceof SkillChangedMeanwhile)
      return { status: "denied", reason: SKILL_CHANGED_MEANWHILE };
    throw err;
  }
  return {
    status: "updated",
    ruleId: input.ruleId,
    automationIds: [],
    draft: false,
  };
}
