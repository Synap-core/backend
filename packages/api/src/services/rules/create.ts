/**
 * The ONE governed persistence path for a RULE.
 *
 * A rule is materialized as a `skills` row (`kind: "instruction"`,
 * `category: "rule"`) whose `metadata.rule` blob carries intent / scope
 * (including the cross-cutting `projectId`) / `expiresAt` / lineage /
 * divergence snapshot — see `./index.ts` for the full persistence decision and
 * why it is a composition, not a new table.
 *
 * Governed under its OWN door (`rule/create`, declared in
 * `@synap/governance-policy`) rather than piggy-backing on `skill/create`,
 * because approving a rule must ALSO write the lineage edges to its fact and
 * behaviour halves — work `skill/create`'s approval half knows nothing about.
 * The approval half lives in
 * `routers/proposals/executors/rule.ts` and re-enters THIS function.
 */

import { randomUUID } from "node:crypto";
import { db, ownerAndActor, skills } from "@synap/database";
import { createLogger } from "@synap-core/core";
import {
  checkPermissionOrPropose,
  type IssuerTrust,
} from "../../utils/permission-check.js";
import {
  classifyRuleIntent,
  type RuleShape,
} from "../knowledge/classify-intent.js";
import {
  RULE_CATEGORY,
  RULE_METADATA_KEY,
  buildRuleMetadata,
  hashFlowDefinition,
  linkRuleHalves,
  ruleNameFromIntent,
  type RuleBehaviourRecord,
  type RuleReaction,
  type RuleRouting,
  type RuleScope,
  type RuleSeed,
} from "./index.js";
import { normalizeExpiresAt } from "./expiry.js";
import {
  withRuleStrength,
  type RuleStrength,
} from "@synap-core/types/skill-rule";
import { compileRuleSentence, type RuleCompileFailure } from "./compile.js";
import { applyRuleProjectScope } from "./scope.js";
import { readRuleSentence } from "./sentence-schema.js";
import {
  FILED_FOR_A_POD_ADMIN,
  POD_WIDE_RULE_MADE_BY_A_POD_ADMIN,
  podWideRuleNeedsAPodAdmin,
} from "./pod-wide.js";
import { FOR_POD_ADMIN_KEY } from "../proposals/pod-wide-change.js";
import { automations, eq, inArray, setAutomationStatus } from "@synap/database";
import { AUTOMATION_STATUSES } from "@synap-core/types/units";

const logger = createLogger({ module: "rules-create" });

export interface CreateRuleGovernedInput {
  userId: string;
  /** Present ⇒ an AGENT authored this; the gate routes it to a proposal. */
  agentUserId?: string;
  /**
   * The FRAMED VIEW that asks (frame contract 39, the palette brain's
   * `create_rule`): its trust as the pod resolved it (`resolveViewTrust`),
   * handed to the gate as the issuer, so an untrusted cell's rule is a
   * proposal, like an agent's. Absent: the caller's own rule, unchanged.
   */
  issuer?: IssuerTrust;
  /**
   * The approval replay of this write's proposal: who authored it (recorded
   * as the automation's actor) and whether a person approved it. The replay
   * re-enters with no `agentUserId`, so the gate auto-grants for the operator;
   * the automation's status is decided from these facts
   * (`automationStatusAtCreate`).
   */
  approval?: { authorAgentUserId: string | null; personApproved: boolean };
  /**
   * Whose rule and automation these are, when a request is applied: its own
   * person. `userId` (the approver) only gives the right to write them.
   */
  ownerUserId?: string;
  workspaceId?: string | null;
  intent: string;
  scope: RuleScope;
  /**
   * When this rule stops applying. Accepted as any parseable instant and
   * normalised to canonical ISO-8601 UTC; a non-instant is REFUSED here rather
   * than stored (a rule that cannot expire is not the same rule).
   */
  expiresAt?: string | Date;
  /** Skill id of a SEPARATE fact half, when the rule did not author its own. */
  factSkillId?: string;
  /**
   * The rule's structured WHEN/WHERE/THEN sentence, as it arrived off the wire
   * (tRPC input, stored proposal payload, Hub REST body) — `unknown` by design;
   * it is parsed here through `readRuleSentence`, never trusted.
   *
   * Present ⇒ this rule has BEHAVIOUR, and it is compiled into an automation
   * by this door or the create is REFUSED. Absent ⇒ prose-only (a `fact` rule),
   * which is legitimate and unchanged.
   */
  sentence?: unknown;
  /**
   * DRAFT — save the rule WITH ITS HOLES and compile nothing.
   *
   * The founder's decision (Zapier's model, unanimous across the prior art):
   * an incomplete rule must be able to EXIST with visible holes and must not be
   * able to FIRE. Ours is not symmetrical with Zapier's, though: an unresolved
   * WHERE predicate here does not narrow-and-wait, it is DROPPED by
   * `toBackendTrigger` and WIDENS the rule. So a draft may not be "compiled but
   * switched off" — it must produce no automation at all. See the `draft` note
   * on `RuleMetadata` for why the absence of the artifact is the interlock.
   *
   * The sentence is still SHAPE-checked (an unreadable blob is refused, because
   * a stored sentence nobody can parse is a rule that can never be activated) —
   * it is only the COMPILER that is not run.
   */
  draft?: boolean;
  /** Automations this rule produced. */
  automationIds?: string[];
  /** Folded into the gate payload for observability. */
  auditSource?: string;
  /** WHY this write — shown to the reviewer when an agent's call is proposed. */
  reasoning?: string;
  /**
   * Template provenance (`metadata.rule.seed`) — set ONLY by the template-rule
   * applier (`./template-rules.ts`). Rides the proposal payload so an approved
   * template rule is stamped exactly like a direct one.
   */
  seed?: RuleSeed;
  /**
   * The reaction this rule makes visible and pausable (`metadata.rule.
   * reaction`) — set ONLY by the reactions compile pass. Such a rule carries
   * no sentence: the reactions reactor runs it, never the matcher.
   */
  reaction?: RuleReaction;
  /**
   * The pod's own reactions compile pass (`../reactions/reaction-rules-compile.ts`)
   * keeps this rule in step with a declaration the pod already holds: it is the
   * pod's write, not somebody's request, so a pod-wide one is made as the
   * declaration's person, not filed for a pod admin. Set by no other caller.
   */
  keptByThePod?: true;
  /**
   * How hard the rule is meant (`guidance` default, `must`). Stored beside the
   * loop blob at `metadata.strength` (`withRuleStrength`), only when `must`.
   */
  strength?: RuleStrength;
}

/**
 * NON-FATAL signal: the rule's text describes something that RUNS, but no
 * behaviour is attached to it, so nothing will.
 *
 * This is INFORMATION, not a refusal — the rule is created either way. It now
 * covers exactly ONE case: a rule whose text describes a behaviour but which
 * carries NO sentence to compile and NO linked automation, so it is stored as
 * prose that will never execute. A rule WITH a sentence never carries this — it
 * either compiles into an automation or the create is refused outright.
 * (Before the compiler existed this door only LINKED pre-existing automations
 * and every live caller passed `automationIds: []`, so this was the common
 * case rather than the residue.)
 *
 * A `fact` rule ("Acme prefers async") is legitimately prose-only, so it never
 * carries this. Neither does a one-shot ask, which is not a standing rule at
 * all.
 */
export interface RuleBehaviourGap {
  /** The behavioural shape the text implies. */
  shape: RuleShape;
  /** Short, human. Safe to show a user verbatim. */
  reason: string;
}

export type CreateRuleGovernedResult =
  | {
      status: "created";
      ruleId: string;
      /**
       * Every automation this rule is now linked to — the ones passed in PLUS
       * the one compiled from the sentence here. Returned because the approval
       * executor writes a `materialized` receipt for revert/audit, and reading
       * the request payload instead omitted the only automation the approval
       * actually created.
       */
      automationIds: string[];
      needsBehaviour?: RuleBehaviourGap;
      /** Present when the rule is LIMITED to its project (`./scope.ts`). */
      scopeNote?: string;
    }
  | {
      status: "proposed";
      proposalId: string;
      needsBehaviour?: RuleBehaviourGap;
      /** Same as on `created`: what the rule will be limited to once approved. */
      scopeNote?: string;
    }
  | {
      status: "denied";
      reason: string;
      /**
       * Present when the refusal came from COMPILING the sentence — names the
       * clause (WHEN / WHERE / THEN) so the editor can point at the row that
       * failed instead of showing a bare error.
       */
      failure?: RuleCompileFailure;
    };

/**
 * A shape is BEHAVIOURAL when materialising it would mean something running:
 * everything except a statement of fact and the honest `unknown` fallback.
 */
function isBehaviouralShape(shape: RuleShape): boolean {
  return shape !== "fact" && shape !== "unknown";
}

/**
 * Snapshot each behaviour automation's flowDefinition AT CREATION so a reader
 * can later detect that a directly-edited automation no longer matches its
 * rule. Detection only — nothing reconciles.
 *
 * EXPORTED for `./update.ts`, which must re-snapshot after it has recompiled.
 * That is the ONLY honest way for an update to clear `diverged`: the snapshot is
 * re-earned by hashing an automation this call actually rewrote from the rule's
 * own sentence. Stamping the automation's CURRENT hash without recompiling would
 * be the durable-lie shape this repo names in `.claude/rules/backend-rules.md` —
 * a marker asserting a convergence that never ran, which then short-circuits the
 * divergence reader forever.
 */
export async function snapshotBehaviours(
  automationIds: string[]
): Promise<RuleBehaviourRecord[]> {
  if (automationIds.length === 0) return [];
  const rows = await db
    .select({ id: automations.id, flowDefinition: automations.flowDefinition })
    .from(automations)
    .where(inArray(automations.id, automationIds));
  const byId = new Map(rows.map((r) => [r.id, r.flowDefinition]));
  return automationIds.map((automationId) => ({
    automationId,
    // A missing row hashes its own absence — the divergence reader reports it
    // as "missing" from the automations query, not as a silent match.
    flowHash: hashFlowDefinition(byId.get(automationId) ?? null),
  }));
}

export async function createRuleGoverned(
  input: CreateRuleGovernedInput
): Promise<CreateRuleGovernedResult> {
  const intent = input.intent.trim();
  if (!intent) {
    return { status: "denied", reason: "A rule needs an intent." };
  }
  // Normalised BEFORE the gate so the proposal payload and a direct create
  // store the same canonical string, and so a bad instant is refused up front
  // rather than after a proposal has been filed.
  const expiresAt = normalizeExpiresAt(input.expiresAt);
  const workspaceId =
    input.scope.kind === "workspace"
      ? (input.scope.workspaceId ?? input.workspaceId ?? null)
      : (input.workspaceId ?? null);
  // A rule for a space is kept in a space.
  if (input.scope.kind === "workspace" && !workspaceId) {
    return {
      status: "denied",
      reason: "A rule for a space names the space. Nothing was made.",
    };
  }
  // A rule for the whole pod is a pod admin's to make. Anybody else's is filed
  // for one to decide, and a pod admin applies it by their own right: where a
  // request is being applied (or there is no way to file one) and the one
  // applying is not a pod admin, it is refused.
  const toPodAdmin =
    input.keptByThePod !== true &&
    (await podWideRuleNeedsAPodAdmin(input.scope.kind, input.userId));
  if (toPodAdmin && input.ownerUserId !== undefined) {
    return { status: "denied", reason: POD_WIDE_RULE_MADE_BY_A_POD_ADMIN };
  }
  // Where the gate asks for a seat: in the space of a rule for a space. A rule
  // for the whole pod is judged where the pod is (a pod admin makes it by their
  // own right, for every space; anybody else's waits for one), and one that is
  // only the person's own needs no space.
  // An AGENT keeps the space it works in for its governance whatever the
  // rule's reach (a space's own posture can be stricter than the pod's); a rule
  // filed for a pod admin always asks and names none.
  const byAnAgent = !!input.agentUserId;
  const gateWorkspaceId =
    input.scope.kind !== "workspace" && !byAnAgent
      ? undefined
      : (workspaceId ?? undefined);
  // COPIED, not aliased: the compiled automation's id is pushed onto this below,
  // and `skills.createRule` passes its zod-parsed array straight in — mutating a
  // caller's input is a side effect nobody reading the call site can see.
  const automationIds = [...(input.automationIds ?? [])];
  /** Only the ids this call CREATED — the compensation below must not archive
   *  a pre-existing automation the caller merely linked. */
  const automationsCreatedHere: string[] = [];
  const ruleId = randomUUID();

  // ── BEHAVIOUR: compile the sentence, or REFUSE ──────────────────────────
  // Before the gate, because compiling is PURE and a rule that cannot run must
  // not cost the owner a proposal to review. A refusal names the clause.
  const draft = input.draft === true;
  let compiled: ReturnType<typeof compileRuleSentence> | null = null;
  let scopeNote: string | undefined;
  if (input.sentence !== undefined && input.sentence !== null) {
    const sentence = readRuleSentence(input.sentence);
    if (!sentence) {
      return {
        status: "denied",
        reason:
          "This rule's WHEN/THEN could not be read. It was not saved, because a rule stored with an unreadable sentence would silently never run.",
        failure: {
          clause: "WHEN",
          reason: "The rule sentence did not match the expected shape.",
        },
      };
    }
    // ── THE DRAFT INTERLOCK ────────────────────────────────────────────
    // A draft is NOT compiled. Not "compiled and left inactive" — not compiled
    // at all, so no `triggerConfig.filters` is ever built from a sentence whose
    // WHERE may contain an operator the runtime cannot evaluate, and no
    // `automations` row exists for a later status flip to arm. Activation
    // (`updateRuleGoverned` with `draft: false`) is what runs the compiler, and
    // it refuses by clause exactly as a direct create does.
    if (draft) {
      compiled = null;
    } else {
      compiled = compileRuleSentence(sentence);
      if (!compiled.ok) {
        // The whole point of this wave: an intent that describes something
        // running is never persisted as prose that cannot run. Nine automation
        // products were surveyed and not one stores an enabled-but-inert rule.
        return {
          status: "denied",
          reason: compiled.failure.reason,
          failure: compiled.failure,
        };
      }
      // ── SCOPE: the project lens must reach the MATCHER, not only metadata ──
      // Refused by clause when the WHEN cannot be limited — see `./scope.ts`.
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

  // Classify BEFORE the gate so the routing rides in the proposal payload —
  // an approved rule must be byte-identical to a directly created one.
  // Context is empty by contract: the classifier is then a PURE function of
  // `intent`, which is what makes the approval replay reproduce this exact
  // routing without the payload having to be trusted.
  const route = classifyRuleIntent(intent, {});
  const routing: RuleRouting = {
    shape: route.primary,
    confidence: route.shapes[0]?.confidence ?? 0,
    oneShot: route.oneShot,
    cues: route.shapes[0]?.cues ?? [],
  };

  // Non-fatal: reported, never enforced. Nothing below branches on it.
  const needsBehaviour: RuleBehaviourGap | undefined =
    isBehaviouralShape(routing.shape) &&
    !routing.oneShot &&
    // A DRAFT is deliberately incomplete — that is the whole point of it.
    // Reporting "this describes something that should run but nothing will" for
    // a rule the author explicitly saved as unfinished is noise that trains
    // people to ignore the signal where it is real.
    !draft &&
    automationIds.length === 0 &&
    // A compiled sentence IS the behaviour — it becomes an automation below.
    compiled === null
      ? {
          shape: routing.shape,
          reason: `This rule describes something that should run (${routing.shape}), but no automation is attached to it — it is stored as prose and will not execute until a behaviour is linked.`,
        }
      : undefined;

  const perm = await checkPermissionOrPropose({
    userId: input.userId,
    agentUserId: input.agentUserId,
    workspaceId: gateWorkspaceId,
    // A rule that is only the person's own asks no seat, but a key limited to
    // spaces is still held to the space it writes from.
    ...(input.scope.kind === "user" && workspaceId
      ? { grantWorkspaceId: workspaceId }
      : {}),
    subjectType: "rule",
    action: "create",
    // An untrusted framed view always proposes (rung 4b).
    ...(input.issuer ? { issuer: input.issuer } : {}),
    ...(toPodAdmin ? FILED_FOR_A_POD_ADMIN : {}),
    // Judged with the space the agent works in (its "never" still holds), but
    // filed for a pod admin, in no space.
    ...(toPodAdmin && byAnAgent ? { proposalWorkspaceId: null } : {}),
    ...(input.reasoning ? { reasoning: input.reasoning } : {}),
    // FULL payload — an approved proposal must materialize the real rule
    // (intent + scope + expiry + both halves), never a labelled shell. That
    // "the gate stored only {id}" shape is the exact defect this repo has
    // shipped three times.
    data: {
      id: ruleId,
      ...(toPodAdmin ? { [FOR_POD_ADMIN_KEY]: true } : {}),
      intent,
      scope: input.scope,
      ...(expiresAt ? { expiresAt } : {}),
      // Replay sufficiency: a proposal filed for a DRAFT must approve INTO a
      // draft. Dropping this from the payload would make the approval replay
      // compile a sentence the author had explicitly not finished — an approver
      // clicking "approve" on an unfinished rule would arm it.
      ...(draft ? { draft: true } : {}),
      ...(input.factSkillId ? { factSkillId: input.factSkillId } : {}),
      automationIds,
      routing,
      // Replay sufficiency: an approved rule must be byte-identical to a direct
      // create, and the automation is built from the SENTENCE, not from the
      // prose. Storing only `intent` would approve a rule whose behaviour the
      // reviewer saw and the replay could not reproduce.
      ...(compiled || draft ? { sentence: input.sentence } : {}),
      ...(input.auditSource ? { auditSource: input.auditSource } : {}),
      ...(input.seed ? { seed: input.seed } : {}),
      ...(input.reaction ? { reaction: input.reaction } : {}),
      // Replay sufficiency: a Must filed for review approves into a Must.
      ...(input.strength === "must" ? { strength: "must" } : {}),
    },
  });

  if ("denied" in perm && perm.denied) {
    return { status: "denied", reason: perm.reason };
  }
  if ("proposalId" in perm) {
    return {
      status: "proposed",
      proposalId: perm.proposalId,
      ...(needsBehaviour ? { needsBehaviour } : {}),
      ...(scopeNote ? { scopeNote } : {}),
    };
  }

  // ── Materialize the compiled behaviour ─────────────────────────────────
  // AFTER the gate: a proposed rule must not leave an automation behind if the
  // owner never approves it. Through the ONE insert door, which decides the
  // status from who authored it and whether a person approved it.
  // Dynamic import mirrors `apply-approval.ts`: the router module pulls in the
  // whole tRPC surface, and a service must not depend on that at load time.
  if (compiled) {
    const { materializeAutomationForPrincipal } =
      await import("../../routers/automations.js");
    try {
      const automationId = await materializeAutomationForPrincipal({
        database: db,
        definition: {
          // THE RULE'S SCOPE, not the calling workspace. `workspaceId` above
          // resolves the POD branch to `input.workspaceId ?? null` — the
          // workspace the caller happened to be in — so a rule scoped
          // `{kind:"pod"}` compiled to an automation pinned to ONE workspace
          // while its `skills` row (line ~399, the same expression used here)
          // was correctly pod-wide. Every surface read the rule as pod-wide and
          // it fired for a fraction of what it said, with nothing to surface the
          // gap: `snapshotBehaviours` hashes only `flowDefinition`, so the
          // divergence reader is blind to scope.
          //
          // A pod-wide automation IS a supported lane — `podWideMatch`
          // (automation-trigger-matcher.ts) pairs `workspaceId IS NULL` with
          // the owner's PERSON (`podWideAutomationAnswersTo`, audience `me` by
          // default), so it matches the owner's events — and their agents' —
          // across every workspace, which is exactly what "pod" means here. The one gap is a
          // pod-wide automation meeting a pod-wide EVENT, which the matcher
          // skips with a loud warning — a pre-existing executor-side limitation,
          // not something this door introduces.
          workspaceId: input.scope.kind === "workspace" ? workspaceId : null,
          name: ruleNameFromIntent(intent),
          description: intent,
          triggerType: compiled.trigger.triggerType,
          triggerConfig: compiled.trigger.triggerConfig,
          flowDefinition: compiled.flow,
          status: "active",
          // `source: "user"` for BOTH principals, deliberately. The door's
          // `"ai" | "agent"` branch demands an authored Gets/Stores/Reacts data
          // contract, which a sentence-compiled flow has no way to produce — so
          // declaring an agent-authored rule "agent" here would refuse every
          // single one. The status is not source-based anyway: the door decides
          // it from `agentUserId` and `personApproved`.
          source: "user",
          // ── R3: the metadata the RULES LIST already reads ────────────────
          // `kind: "rule"` is not decoration — it is the ONE discriminator the
          // consumer filters on (`RulesList.tsx` drops every row whose
          // `metadata.kind !== "rule"`). Stamping only `ruleId` meant every
          // rule created through this governed door (MCP, CLI, Hub REST, the
          // browser's CommandPanel rule door, and the approval replay) was
          // invisible in the Rules list, while the older browser modal — which
          // writes the automation directly WITH `kind` — kept the list looking
          // like it worked. Same key, same value, both doors.
          //
          // `projectId` is the cross-cutting lens the same filter reads, and it
          // is the only other scope key this door actually holds. The list also
          // filters on `capabilityId` / `channelId` / `entityId`; `RuleScope`
          // here carries none of them, so a rule created through this door is
          // correctly absent from those SCOPED mounts rather than mislabelled.
          metadata: {
            ruleId,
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
        automationIds.push(automationId);
        automationsCreatedHere.push(automationId);
      }
    } catch (err) {
      // The insert door validates against the live catalog (does this command
      // exist? is this skill resolvable?) — checks the pure compiler cannot
      // make. A failure there means the rule cannot run, so it is a REFUSAL,
      // not a rule kept as prose.
      logger.warn({ err, ruleId }, "rule behaviour failed to materialize");
      return {
        status: "denied",
        reason: `This rule's THEN cannot run: ${(err as Error).message}`,
        failure: { clause: "THEN", reason: (err as Error).message },
      };
    }
  }

  const behaviours = await snapshotBehaviours(automationIds);
  const metadata = buildRuleMetadata({
    intent,
    scope: input.scope,
    ...(expiresAt ? { expiresAt } : {}),
    ...(draft ? { draft: true } : {}),
    ...(input.factSkillId ? { factSkillId: input.factSkillId } : {}),
    behaviours,
    routing,
    // Persist the authored WHEN/THEN so the rule stays REPLAYABLE. It was
    // written into the proposal payload and nowhere else, so a rule could be
    // dry-run while proposed and never once approved — preview available for
    // the rule you had not trusted yet, and not for the one that had been
    // running for a month.
    ...(input.sentence !== undefined ? { sentence: input.sentence } : {}),
    ...(input.seed ? { seed: input.seed } : {}),
    ...(input.reaction ? { reaction: input.reaction } : {}),
  });

  // COMPENSATION for the ordering below. The automation is created BEFORE the
  // rule row, because the rule's metadata carries a divergence snapshot of its
  // behaviour and cannot be built until the automation exists. If the rule
  // insert then fails, an ACTIVE automation is left behind whose
  // `metadata.ruleId` names a row that does not exist — a live trigger with no
  // rule, which nothing would ever surface or clean up. Archiving is the repo's
  // soft-delete convention and is what `status` gates firing on.
  const archiveOrphanedBehaviour = async (cause: unknown) => {
    if (automationsCreatedHere.length === 0) return;
    try {
      await setAutomationStatus(db, {
        from: AUTOMATION_STATUSES,
        to: "archived",
        where: inArray(automations.id, automationsCreatedHere),
      });
      logger.warn(
        { err: cause, ruleId, automationIds: automationsCreatedHere },
        "rule insert failed — archived the automation it had already created"
      );
    } catch (archiveErr) {
      // Nothing left to do but say so loudly: a live trigger with no rule.
      logger.error(
        { err: archiveErr, ruleId, automationIds: automationsCreatedHere },
        "rule insert failed AND its automation could not be archived — an active automation is orphaned"
      );
    }
  };

  let row: { id: string } | undefined;
  try {
    const owner = await ownerAndActor(
      db,
      input.ownerUserId ?? input.userId,
      input.agentUserId ?? input.approval?.authorAgentUserId
    );
    [row] = await db
      .insert(skills)
      .values({
        id: ruleId,
        userId: owner.ownerId,
        agentUserId: owner.agentUserId,
        workspaceId: input.scope.kind === "workspace" ? workspaceId : null,
        kind: "instruction",
        scope: input.scope.kind,
        category: RULE_CATEGORY,
        name: ruleNameFromIntent(intent),
        description: intent,
        // The rule's intent IS the fact the agent reads while reasoning — that is
        // why a rule lives in `skills` and not in a table of its own.
        body: intent,
        status: "active",
        // A rule is inert prose until an owner approves it, exactly like any
        // other agent-authored instruction skill (prompt-injection surface).
        approved: !input.agentUserId,
        tags: ["rule"],
        metadata: withRuleStrength(
          { [RULE_METADATA_KEY]: metadata },
          input.strength ?? "guidance"
        ),
      })
      .returning({ id: skills.id });
  } catch (err) {
    await archiveOrphanedBehaviour(err);
    throw err;
  }

  const materializedId = row?.id ?? ruleId;

  // An agent's rule is born switched off (`approved` above) and no person
  // reviewed it when a governance rule granted the create. File the ONE
  // "turn this on?" request (the same path an agent's skill takes), so a rule
  // that reaches every AI turn never sits off unseen. A person's rule, and the
  // replay of a create a person approved, are born on: nothing is filed.
  {
    const { requestAgentSkillTurnOn } =
      await import("../capabilities/request-skill-turn-on.js");
    await requestAgentSkillTurnOn({
      skill: {
        id: materializedId,
        name: ruleNameFromIntent(intent),
        approved: !input.agentUserId,
      },
      authorAgentUserId: input.agentUserId,
      personReviewed: false,
      userId: input.userId,
      workspaceId,
    });
  }

  // ── Lineage edges — NOT best-effort ──────────────────────────────────────
  // The `skill --activates--> automation` edge IS the rule's membership store
  // (`services/rules/lineage.ts` is the reader; divergence detection and
  // `skills.dryRunRule` resolve a rule's automations from it). Swallowing a
  // failure here therefore keeps a rule row that has silently lost its
  // behaviour — data loss dressed as a warning, which is what the old
  // `"rule created but lineage edges failed (rule kept)"` catch did.
  //
  // Compensate the same way the insert path does — archive the automation this
  // call created — and additionally delete the rule row this call inserted, so
  // the whole create unwinds rather than leaving a half-rule behind. Then
  // rethrow: the caller must not be told a rule was created.
  try {
    await linkRuleHalves({
      ruleSkillId: materializedId,
      ...(input.factSkillId ? { factSkillId: input.factSkillId } : {}),
      automationIds,
      workspaceId,
    });
  } catch (err) {
    await archiveOrphanedBehaviour(err);
    try {
      await db.delete(skills).where(eq(skills.id, materializedId));
    } catch (deleteErr) {
      logger.error(
        { err: deleteErr, ruleId: materializedId },
        "rule lineage edges failed AND the rule row could not be removed — a rule exists with no membership edge"
      );
    }
    throw err;
  }

  return {
    status: "created",
    ruleId: materializedId,
    automationIds,
    ...(needsBehaviour ? { needsBehaviour } : {}),
    ...(scopeNote ? { scopeNote } : {}),
  };
}
