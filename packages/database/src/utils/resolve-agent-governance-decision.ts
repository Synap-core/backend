import {
  and,
  count,
  eq,
  gt,
  gte,
  inArray,
  isNotNull,
  isNull,
  like,
  ne,
  notInArray,
  notLike,
  or,
  sql,
} from "drizzle-orm";
import { users, type AgentMetadata } from "../schema/users.js";
import { workspaces, type WorkspaceSettings } from "../schema/workspaces.js";
import {
  governanceRules,
  GOVERNANCE_PRINCIPAL_CLASSES,
  ORCHESTRATOR_HAND_OFF_EVENT_KEY,
  ORCHESTRATOR_PRINCIPAL_CLASS,
} from "../schema/governance-rules.js";
import {
  governanceCeilings,
  type GovernanceCeilingAxis,
} from "../schema/governance-ceilings.js";
import { events } from "../schema/events.js";
import { channels, ChannelType } from "../schema/channels.js";
import { entities } from "../schema/entities.js";
import { profiles } from "../schema/profiles.js";
import { focusSessions } from "../schema/focus-sessions.js";
import { links } from "../schema/links.js";
import {
  decideAgentPolicy,
  governanceLaneFor,
  ENTITY_BODY_LANES,
  matchesActionPattern,
  CEILING_DEFAULTS,
  TIGHTEN_ONLY_CEILING_AXES,
  PROPOSE_REASON,
  DENIED_BY_RULE,
  REVERSIBLE_CLASS_PATTERN,
  OWN_ORGANISE_CLASS_PATTERN,
  INTERNAL_CLASS_PATTERN,
  POD_CLASS_PATTERNS,
  isInternalClassWrite,
  isOwnOrganiseWrite,
  isNamedRuleOnlyWrite,
  CAPABILITY_TARGET_SPECIFICITY,
  principalSpecificity,
  scopeSpecificity,
  verdictStrictness,
  type ChannelCapabilityGrant,
} from "@synap/governance-policy";
import {
  AGENT_POSTURE_NAMES,
  isAgentPostureName,
  resolveAgentPosture,
  type AgentPostureName,
} from "@synap/governance-policy/postures";
import { isLabPod } from "@synap/shared-utils";
import { filterUncoveredActions } from "./floor-covered-actions.js";
import { isUuid } from "@synap-core/types/property-render";
import {
  readFloorsYield,
  readPodFloorsYield,
  readPodInternalDefault,
  readReversibleDefault,
} from "./reversible-default.js";
import {
  AGENT_WRITE_MODE_LINE,
  effectiveAgentWriteMode,
  resolveAgentWriteMode,
  type AgentEffectiveWriteMode,
} from "@synap-core/types/agents";
import {
  SETTINGS_MIRROR_CREATED_BY_PREFIX,
  settingsMirrorCreatedBy,
} from "./governance-rule-provenance.js";
import {
  resolveGuidelines,
  resolveMostSpecificPosture,
} from "./config-settings.js";
import { getHeldWritesApprovedBy } from "./request-write-context.js";
import {
  readAgentLimit,
  readAgentLimitFold,
  type AgentLimit,
  type AgentLimitFoldMark,
} from "./agent-limit.js";
import { parsePermission } from "@synap-core/types/grants";
import {
  HOST_SEED_CREATED_BY_PREFIX,
  revokeHostSeeds,
  seedHostRules,
} from "./host-seed.js";

// The host seed travels with the agent-governance door its writers import.
export * from "./host-seed.js";
// The one limit per AI (rung 1's read) travels with it too (`@synap/database/agent-governance`).
export * from "./agent-limit.js";

/**
 * Shared agent-governance orchestration — the SINGLE SOURCE OF TRUTH for the
 * `(b) confirm-agent → (c) load-workspace-settings → (d) decideAgentPolicy →
 * (e) verdict` ladder that BOTH governance doors run:
 *   - `checkPermissionOrPropose` (@synap/api — the chat-AI write path)
 *   - `checkAutomationWriteOrPropose` (@synap/jobs — the automation write path)
 *
 * WHY IT LIVES HERE (packages/database/src/utils/, next to
 * `insertPendingProposal` / `openRunSession`):
 *   @synap/api depends on @synap/jobs (api → jobs), so a shared helper in api
 *   would be a circular import for the jobs door. Pushed down to @synap/database
 *   — which both layers already depend on AND which already depends on
 *   @synap/governance-policy — it is importable by both without a cycle. The two
 *   doors used to fork this ladder inline (the automation copy carried a
 *   documented DRIFT RISK); this collapses them.
 *
 * WHAT STAYS WITH EACH CALLER (deliberately NOT here):
 *   - Step (a) the RBAC `verifyPermission` call and its FAILURE handling — the
 *     chat door files role-insufficient proposals on failure,
 *     the automation door simply denies. Those side effects diverge, so RBAC is
 *     each caller's concern; this helper runs AFTER RBAC has passed.
 *   - The `propose`/`execute` SIDE EFFECTS (proposal creation, auto-approve
 *     audit row, broadcasts) — legitimately different between the two doors.
 *
 * This helper is PURE of side effects: it reads two rows and returns a plain
 * verdict. `db` is INJECTED (like `verifyPermission({ db, … })`) so the caller's
 * connection — and the test's mock — flow straight through.
 */

/** The injected Drizzle handle. Type-only reference — never loads the pg client. */
type DbHandle = typeof import("../client-pg.js").db;

export interface ResolveAgentGovernanceInput {
  /** Injected Drizzle handle (the caller's `db`). */
  db: DbHandle;
  /**
   * The acting agent's user id. Chat door: `agentUserId`. Automation door:
   * `ownerId` (the automation's owning principal). The helper confirms it is
   * actually an agent user before applying agent policy.
   */
  agentUserId: string;
  /** Null/undefined for pod-scope (no workspace lens) — settings load is skipped. */
  workspaceId?: string | null;
  subjectType: string;
  action: string;
  /**
   * The door's own act, when the write is judged as a lighter one (an agent's
   * change to its own pending whiteboard pieces is judged as a placement): a
   * person's rule on it that is STRICTER than the judged act's wins. It never
   * widens anything.
   */
  alsoRuledAs?: { subjectType: string; action: string };
  /**
   * Per-channel capability grant (chat door, when inside a multiplayer channel).
   * Automation writes are never channel writes → omitted → no per-channel tightening.
   */
  channelCapabilities?: Partial<ChannelCapabilityGrant> | null;
  /** Write subject's profile slug (chat door, governance-by-kind). Automation omits. */
  subjectProfileSlug?: string | null;
  /**
   * The entity the write targets, when known. Read ONLY to resolve its kind
   * for a kind-limited agent capability (`entity.knowledge.update`) when the
   * payload carried no profile slug.
   */
  subjectEntityId?: string | null;
  /** The kinds of a write over many records (`packKinds`): rung 1 asks for each. */
  subjectKinds?: readonly (string | null)[] | null;
  /** `uo_validated` of a user_observation subject (chat door). Automation omits. */
  subjectUoValidated?: boolean | null;
  /** Force a proposal even on an otherwise auto-approved write (chat door). Automation omits. */
  forcePropose?: boolean;
  /** Rung 2.1's words when the force stands for a batch member's reason (`capture.execute`). Automation omits. */
  forcedForMemberReason?: string;
  /**
   * Rung 2.1's words when the force is the CONFUSED-DEPUTY GUARD's: a person's
   * automation an AI's change set off (`checkAutomationWriteOrPropose`).
   * Names `AGENT_SET_OFF_AUTOMATION`; never forces anything by itself.
   */
  setOffAutomation?: boolean;
  /**
   * With `setOffAutomation`: the confused-deputy force follows the pod. On an
   * optimistic pod (its `@internal` row on, founder 17 Dec 2026) a write that
   * stays inside the pod (`isInternalClassWrite`) is judged by the producing
   * agent's own ladder, unforced: its posture, a person's Never and every
   * floor still decide. Anything that reaches outside (a webhook, a channel
   * post, a capability run) is never internal and keeps the force in every
   * mode. Read here, beside the pod's other switches, so the jobs door reads
   * no setting of its own.
   */
  setOffFollowsPod?: boolean;
  /** Rung 2.1 (criteria) — an AI write that CHANGES a focus session's criteria (chat door). Automation omits. */
  criteriaChange?: boolean;
  /** Rung 2.1 (duplicate) — an AI create the duplicate door found a possible twin of. Automation omits. */
  possibleDuplicate?: boolean;
  /**
   * FB1020 B3 — the door PROVED this write organises the acting agent's own
   * fresh work (`own-organise.ts`). Lets the own-organise class row match
   * (and nothing else widen it). Automation omits.
   */
  ownWorkOrganise?: boolean;
  /**
   * FB1020 B6 — the write lands as the person's held DRAFT (an agent's direct
   * playbook run): the engine's plain default yields to their accept
   * (`heldAsDraft` on `decideAgentPolicy`). Automation omits.
   */
  heldAsDraft?: boolean;
  /** With `heldAsDraft`: held whole, so rung 5 yields too (`decideAgentPolicy`). */
  heldBeforeAnyEffect?: boolean;
  /**
   * Rungs 2.075 / 2.85 / 2.86 — the write MOVES a lifecycle status (work model
   * W14), classified by the `moveStatus` door from the option it enters.
   */
  lifecycleMove?: {
    intoTerminal: boolean;
    humanOnly: boolean;
    outOfTerminal?: boolean;
    atSessionBirth?: boolean;
    /** Born in this status (create/attach floor), not moved into it. */
    born?: boolean;
  };
  /**
   * Rung 2.07 — the write links a required field or a default onto a
   * pod-admin-owned kind and its principal is not a pod admin (chat door,
   * resolved in `permission-check.ts`). Automation omits.
   */
  podAdminSchemaChange?: boolean;
  /**
   * Rung 2.09 (page) — the write makes an executable HTML page
   * (`writesHtmlPage`, resolved in `permission-check.ts`). Automation omits.
   */
  agentHtmlPage?: boolean;
  /**
   * The acting channel id, when the write is evaluated in a channel context
   * (chat door — an inbound-message agent turn). Threaded to rung 2.55's
   * origin-trust resolver (`resolveOriginTrust`). Absent → no channel context →
   * rung 2.55 no-ops. Automation writes are never channel writes → omitted.
   */
  channelId?: string | null;
  /**
   * The HUMAN owner behind the write (`opts.userId` at the chat door) — used
   * ONLY for the config_settings pod-wide owner floor in the origin-trust
   * posture override. Absent → workspace-scoped postures only.
   */
  userId?: string | null;
  /**
   * `autoApproveFor` precedence — the ONE decideAgentPolicy input that differs
   * between the doors, preserved EXACTLY:
   *   - chat door (`true`): the agent's own `agentMetadata.autoApproveFor` wins,
   *     falling back to the workspace override.
   *   - automation door (`false`): only the workspace override is consulted.
   */
  preferAgentMetadataAutoApproveFor: boolean;
  /**
   * The write subject's id when it is a DOCUMENT (the gate `data.id`). Only read
   * for a key in `ENTITY_BODY_LANES` (`document.update`): the resolver then asks
   * whether that document is a human-owned entity's body
   * ({@link isHumanOwnedEntityBody}) and, if so, decides it on the entity lane.
   */
  subjectDocumentId?: string | null;
  /**
   * The ONE object this write acts on and its version, for a rule that names
   * it (0420): today the playbook of a `playbook.run` and its
   * `playbooks.version`. Only a rule naming this subject at this version
   * matches; without it a subject rule never matches.
   */
  ruleSubject?: RuleSubject | null;
  /**
   * The hand-off door PROVED, at decision time, that the acting agent is the
   * person's current orchestrator (`gateAgentHandOff`). Only then may the
   * person's "my orchestrator may hand work without asking" row for the space
   * match (`ORCHESTRATOR_PRINCIPAL_CLASS`). Every other door omits it.
   */
  orchestratorOf?: OrchestratorProof | null;
}

/**
 * The acting agent IS `forUserId`'s orchestrator right now, re-read by the
 * door (`currentOrchestratorAgentId`): the agent they chose while usable, or
 * their Synap AI when they chose none; never Synap AI in place of a chosen
 * agent that is paused or gone.
 */
export interface OrchestratorProof {
  agentUserId: string;
  forUserId: string;
}

/** The object a write acts on, as a subject rule names it (0420). */
export interface RuleSubject {
  id: string;
  version: number;
  /** The person the acting agent works for: a subject rule covers only that person's agents. */
  forUserId: string;
}

/**
 * Is `documentId` the BODY (`entities.document_id`) of a live entity whose owner
 * is a human (`users.user_type = 'human'`)? The I/O half of the engine's
 * `bodyOfHumanOwnedEntity` classification (text tiers b). An agent-owned
 * entity's body, a standalone document and a view canvas all answer false and
 * keep the document lane.
 */
export async function isHumanOwnedEntityBody(
  db: DbHandle,
  documentId: string
): Promise<boolean> {
  const [row] = await db
    .select({ ownerType: users.userType })
    .from(entities)
    .innerJoin(users, eq(users.id, entities.userId))
    .where(and(eq(entities.documentId, documentId), isNull(entities.deletedAt)))
    .limit(1);
  return row?.ownerType === "human";
}

/**
 * The classification + the rule-store key for one write — shared by both
 * callers of the engine that resolve rules (`resolveAgentGovernanceDecision`
 * and the anonymous-principal branch of `checkPermissionOrPropose`), so the
 * rule store is always queried on the lane the engine decides on.
 */
export async function resolveGovernanceLane(input: {
  db: DbHandle;
  subjectType: string;
  action: string;
  subjectDocumentId?: string | null;
}): Promise<{
  bodyOfHumanOwnedEntity: boolean | undefined;
  subjectType: string;
  action: string;
}> {
  const { db, subjectType, action, subjectDocumentId } = input;
  const bodyOfHumanOwnedEntity =
    subjectDocumentId && ENTITY_BODY_LANES[`${subjectType}.${action}`]
      ? await isHumanOwnedEntityBody(db, subjectDocumentId)
      : undefined;
  return {
    bodyOfHumanOwnedEntity,
    ...governanceLaneFor(subjectType, action, bodyOfHumanOwnedEntity),
  };
}

/**
 * The resolved verdict. `not-agent` means the actor is not an agent user, so the
 * caller applies its own non-agent handling (chat: fall through to the legacy
 * AI-source path; automation: human-RBAC-only → grant). `execute` carries the
 * resolved workspace `explicitAutoApproveFor` so the chat door can stamp the
 * auto-approve audit row's `matchedPattern` exactly as before.
 */
export type AgentGovernanceResolution =
  | { decision: "not-agent" }
  /** `reasonCode` = the engine's typed refusal (`DENIED_BY_RULE`), when set. */
  | {
      decision: "deny";
      reason: string;
      reasonCode?: string;
      /** `AGENT_CAPABILITY_DENIED`: the permission the agent's limit lacks. */
      missingPermission?: string;
      decidedBy?: GovernanceDecidedBy;
    }
  | {
      decision: "propose";
      reason?: string;
      reasonCode?: string;
      /** The `propose` rule that made it ask (rung 2.8), when one did. */
      governanceRuleId?: string;
      decidedBy?: GovernanceDecidedBy;
    }
  | {
      decision: "execute";
      explicitAutoApproveFor?: readonly string[];
      /** The `governance_rules` row that decided (rung 2.8), when one did. */
      governanceRuleId?: string;
      /**
       * That row NAMES the write's subject at its version (0420): a person
       * allowed this one object, not a class of writes. Only then may a door
       * lift a hold no broad rule may lift (an agent's playbook run).
       */
      namesSubject?: true;
      decidedBy?: GovernanceDecidedBy;
      /**
       * A LAB pod (`isLabPod()`) turned a would-be proposal into this
       * execute (UI loop D1). The door records reason `lab-pod` on the
       * receipt so the write stays visible.
       */
      labPod?: true;
    };

/**
 * WHICH PASS of the host step decided ({@link resolveAgentGovernanceDecision}):
 * the agent as itself, or the computer it runs on (`users.host_user_id`).
 * Present only for an agent that runs on a computer — an agent with no host
 * has one pass, and its verdict is its own.
 */
export type GovernanceDecidedBy =
  { principal: "agent" } | { principal: "computer"; computerUserId: string };

/** A candidate row's specificity-scoring columns (subset of `governanceRules`). */
interface GovernanceRuleCandidate {
  id: string;
  principalKind: "agent" | "any" | "class";
  scopeKind: "workspace" | "pod";
  targetKind: "action" | "profile" | "capability" | "connection";
  targetPattern: string;
  targetProfile: string | null;
  targetSubjectId: string | null;
  targetSubjectVersion: number | null;
  principalOwnerId: string | null;
  /** Read so the orchestrator row is told apart (`isOrchestratorRow`). */
  principalClass?: string | null;
  verdict: GovernanceRuleVerdict;
  createdAt: Date;
  /** The agent posture that wrote the row (0536), else null. */
  posture: string | null;
}

/**
 * Principal specificity — ONE ranking for rules AND ceilings: a specific
 * agent (2) > every agent of a class, e.g. "for all computers" (1) > any (0).
 * Its one spelling is `@synap/governance-policy`'s rule ranking (finding
 * ac28928c), re-exported here for the callers that read it from this module.
 */
export { principalSpecificity };

/**
 * The SQL eligibility of a principal for `agentUserId`: `any`, that agent's
 * own rows, and the rows of its CLASS (its `users.agent_type`, read in the
 * same statement — e.g. 'machine' for "for all computers"). Shared by the
 * rule and both ceiling resolvers so the three can never disagree.
 */
function principalEligible(
  table: typeof governanceRules | typeof governanceCeilings,
  agentUserId: string
) {
  return or(
    eq(table.principalKind, "any"),
    and(eq(table.principalKind, "agent"), eq(table.agentUserId, agentUserId)),
    and(
      eq(table.principalKind, "class"),
      // Only the classes an agent_type names: never `orchestrator`, which is
      // also the agent_type of every person's Synap AI (see
      // ORCHESTRATOR_PRINCIPAL_CLASS). That row is matched below, on proof.
      inArray(table.principalClass, [...GOVERNANCE_PRINCIPAL_CLASSES]),
      sql`${table.principalClass} = (SELECT ${users.agentType} FROM ${users} WHERE ${users.id} = ${agentUserId})`
    )
  );
}

/**
 * The person's "my orchestrator may hand work without asking" row, eligible
 * only when the door proved the acting agent is their current orchestrator.
 */
function orchestratorEligible(proof: OrchestratorProof) {
  return and(
    eq(governanceRules.principalKind, "class"),
    eq(governanceRules.principalClass, ORCHESTRATOR_PRINCIPAL_CLASS),
    eq(governanceRules.principalOwnerId, proof.forUserId),
    // Exactly the shape its one door writes: one space, the hand-off itself.
    eq(governanceRules.scopeKind, "workspace"),
    eq(governanceRules.targetKind, "action"),
    eq(governanceRules.targetPattern, ORCHESTRATOR_HAND_OFF_EVENT_KEY)
  );
}

/** Is this candidate the orchestrator row? */
function isOrchestratorRow(rule: {
  principalKind: string;
  principalClass?: string | null;
}): boolean {
  return (
    rule.principalKind === "class" &&
    rule.principalClass === ORCHESTRATOR_PRINCIPAL_CLASS
  );
}

/**
 * Target-match score for one candidate row against the write being resolved,
 * or `undefined` if the row's target does not match at all (not a candidate).
 * Higher = more specific: exact action / exact capability (3) > profile (2) >
 * glob action (1) > bare "*" catch-all (0). An EXACT action rule that also
 * names a profile scores 3 too (it only narrows WHICH writes match, never how
 * strongly), so between it and a plain exact rule the NEWEST wins — a later
 * posture takes back an older grant, a later grant outranks an older posture. `matchesActionPattern` (the same
 * matcher every `autoApproveFor` glob check uses) only recognizes exact and
 * "<subject>.*" globs — NOT a bare "*" — so the catch-all case is handled
 * explicitly here.
 *
 * `target_kind: "capability"` rows match by exact `capabilityId` OR the
 * capability's stable VERB NAME (Option B, phase 2 D1, ratified 2026-07-27;
 * verb-name matching added 2026-07-27 so a rule survives a reinstall,
 * which re-creates the skill/tool row with a new id — see capability-gate's
 * KNOWN LIMITATION note). Both are only threaded in from the capability-gate
 * call site (`gateCapabilityExecution` → `@synap/capability-gate`); every
 * other caller (chat-write door, automation door) never passes either, so a
 * capability rule never matches a plain data-write resolution. A row naming
 * the TOOL the action belongs to (`capabilityContainerIds`) scores 2.
 * Since D2 (document b387ca45) these rows are the ONLY answer to "may this
 * tool run without asking?": a grant means only "may use".
 */
function scoreRuleTarget(
  rule: Pick<
    GovernanceRuleCandidate,
    "targetKind" | "targetPattern" | "targetProfile"
  > &
    Partial<
      Pick<
        GovernanceRuleCandidate,
        "targetSubjectId" | "targetSubjectVersion" | "principalOwnerId"
      >
    >,
  eventKey: string,
  profileSlug: string | null | undefined,
  capabilityId?: string | null,
  capabilityVerbName?: string | null,
  subject?: RuleSubject | null,
  capabilityContainerIds?: readonly string[] | null
): number | undefined {
  // A rule that NAMES one object (0420) matches only that object at the
  // version it was approved for, on its exact action, for an agent of the
  // person who made it: it can only NARROW, with the same score as a plain
  // exact rule. Any other shape (a glob, another
  // kind) matches nothing: widening a whole class from one object's approval
  // is exactly what it must never do. Guard: `subject-rule-narrows.test.ts`.
  if (rule.targetSubjectId) {
    const namesSubject =
      subject != null &&
      rule.targetSubjectId === subject.id &&
      rule.targetSubjectVersion === subject.version &&
      rule.principalOwnerId === subject.forUserId;
    if (!namesSubject) return undefined;
    // A playbook's approval need (`needs-approval.ts`): the verb it runs, by
    // id or stable name, inside a run of that playbook at that version. Never
    // the tool-container step: the row names one verb.
    if (rule.targetKind === "capability") {
      return (capabilityId != null && rule.targetPattern === capabilityId) ||
        (capabilityVerbName != null &&
          rule.targetPattern === capabilityVerbName)
        ? CAPABILITY_TARGET_SPECIFICITY.action
        : undefined;
    }
    return rule.targetKind === "action" && rule.targetPattern === eventKey
      ? 3
      : undefined;
  }
  if (rule.targetKind === "profile") {
    return profileSlug != null && rule.targetProfile === profileSlug
      ? 2
      : undefined;
  }
  if (rule.targetKind === "action") {
    // An EXACT action rule that also names a profile (the trust ladder's
    // narrowest grant, `nextRungRuleDraft`: agent × action × profile) matches
    // ONLY that action on that profile — it can only NARROW. Same score as a
    // plain exact rule (3): the profile never makes a rule STRONGER, so an
    // older grant never outranks a newer `propose` of equal specificity (ties
    // go to the newest). A NON-exact pattern (`entity.*`, `*`) keeps the old
    // behaviour and IGNORES the profile: narrowing a broad `propose` rule
    // would LOOSEN it (let a broader `auto` rule execute). Tripwire:
    // `profile-rule-narrows.tripwire.test.ts`.
    if (rule.targetProfile && rule.targetPattern === eventKey) {
      return profileSlug != null && rule.targetProfile === profileSlug
        ? 3
        : undefined;
    }
    if (rule.targetPattern === "*") return 0;
    if (rule.targetPattern === eventKey) return 3;
    if (matchesActionPattern(eventKey, [rule.targetPattern])) return 1;
    return undefined;
  }
  // A CONNECTION rule governs sync writes only — resolved by
  // `resolveConnectionSyncDecision` (connection-governance.ts), never here. Its
  // pattern is a secrets row id, so letting it fall through to the capability arm
  // below would make it match any caller that passed that id as a capabilityId.
  if (rule.targetKind === "connection") return undefined;
  // targetKind === "capability" — match the row id (legacy/back-compat) OR the
  // stable verb name (preferred; reinstall-safe). Same score either way: both
  // are exact-identity matches for "this exact capability", just keyed
  // differently.
  if (
    (capabilityId != null && rule.targetPattern === capabilityId) ||
    (capabilityVerbName != null && rule.targetPattern === capabilityVerbName)
  ) {
    return CAPABILITY_TARGET_SPECIFICITY.action;
  }
  // A row naming the TOOL (the capability container the action is a member
  // of, `member_of`) covers each of its actions, one step below a row naming
  // the action itself (decision D3, document b387ca45: "everyone x this tool
  // x pod -> auto" is one row; a row on one action outranks it).
  return capabilityContainerIds?.includes(rule.targetPattern)
    ? CAPABILITY_TARGET_SPECIFICITY.tool
    : undefined;
}

/**
 * A DRAFT (unsaved) governance rule's target, as the Calibration UI holds it
 * before `governanceRules.create`. Same fields the resolver reads off a stored
 * `governance_rules` row, minus persistence columns.
 */
export interface DraftGovernanceRuleTarget {
  principalKind: "any" | "agent" | "class";
  agentUserId?: string | null;
  /** Set when principalKind = 'class' (e.g. 'machine'). */
  principalClass?: string | null;
  scopeKind: "pod" | "workspace";
  workspaceId?: string | null;
  targetKind: "action" | "profile" | "capability" | "connection";
  targetPattern: string;
  targetProfile?: string | null;
  verdict: "auto" | "propose";
}

/**
 * One governed write, reconstructed from a historical proposal row, in the exact
 * tuple `resolveGovernanceRule` matches against.
 */
export interface GovernedWriteDescriptor {
  subjectType: string;
  action: string;
  profileSlug?: string | null;
  agentUserId?: string | null;
  /** The acting agent's class (`users.agent_type`), for a `class` rule. */
  agentClass?: string | null;
  workspaceId?: string | null;
  capabilityId?: string | null;
  capabilityVerbName?: string | null;
  /** The tools (capability containers) the capability is a member of. */
  capabilityContainerIds?: readonly string[] | null;
}

/**
 * Would this DRAFT rule's target MATCH a given governed write? Reuses the exact
 * `scoreRuleTarget` matcher the live rung-2.8 resolver (`resolveGovernanceRule`)
 * ranks with, plus the SAME principal/scope eligibility that resolver's SQL
 * encodes — so a "would-have-caught-N" retro preview can never drift from real
 * enforcement. Pure; no I/O.
 *
 * SCOPE CAVEAT: this answers "does the rule's TARGET match", NOT "would the write
 * ultimately auto-approve" — it does NOT re-run the floors (rungs 2–2.6, which
 * force a proposal regardless of any rule). A caller comparing against a
 * recorded outcome must account for that (a `verdict:"propose"` draft is always
 * honorable — it only ever tightens; a `verdict:"auto"` draft may be overridden
 * by a floor, so a matched-review row is not guaranteed to have flipped).
 */
export function draftRuleMatchesWrite(
  rule: DraftGovernanceRuleTarget,
  write: GovernedWriteDescriptor
): boolean {
  // Principal eligibility — mirrors `principalCondition` in resolveGovernanceRule:
  // an "agent" rule only matches its own agent's writes; "any" matches all.
  if (rule.principalKind === "agent") {
    if (!write.agentUserId || rule.agentUserId !== write.agentUserId) {
      return false;
    }
  }
  if (rule.principalKind === "class") {
    if (
      !write.agentUserId ||
      !rule.principalClass ||
      // Only an agent_type class; the orchestrator row needs a door's proof,
      // which a historical write does not carry (ORCHESTRATOR_PRINCIPAL_CLASS).
      !(GOVERNANCE_PRINCIPAL_CLASSES as readonly string[]).includes(
        rule.principalClass
      ) ||
      rule.principalClass !== write.agentClass
    ) {
      return false;
    }
  }
  // Scope eligibility — mirrors the pod-vs-workspace branch: a "pod" rule is
  // eligible for any write; a "workspace" rule only for its own workspace.
  if (rule.scopeKind === "workspace") {
    if (!write.workspaceId || rule.workspaceId !== write.workspaceId) {
      return false;
    }
  }
  // Same attribution prerequisite as the resolver: no agent, no class lane.
  if (
    !write.agentUserId &&
    (rule.targetPattern === REVERSIBLE_CLASS_PATTERN ||
      rule.targetPattern === INTERNAL_CLASS_PATTERN)
  ) {
    return false;
  }
  // A non-auto class row is a switch position, never a rule (as the ranking).
  if (
    rule.verdict !== "auto" &&
    (POD_CLASS_PATTERNS as readonly string[]).includes(rule.targetPattern)
  ) {
    return false;
  }
  // Target match — the SAME scorer the resolver uses (undefined = no match).
  const score = scoreRuleTarget(
    {
      targetKind: rule.targetKind,
      targetPattern: rule.targetPattern,
      targetProfile: rule.targetProfile ?? null,
    },
    `${write.subjectType}.${write.action}`,
    write.profileSlug ?? null,
    write.capabilityId,
    write.capabilityVerbName,
    null,
    write.capabilityContainerIds
  );
  return score !== undefined;
}

/**
 * Does this matched row NAME the write (target score 3) rather than cover it
 * through a class, glob, `*` or profile-wide target? For a capability run the
 * exact action `capability.run` still covers every capability, so only a
 * capability-target row names one: the action itself (its id or verb name),
 * or the one tool it belongs to (D3: "this tool" is a named target, never a
 * broad one).
 */
function ruleNamesWrite(
  rule: Pick<GovernanceRuleCandidate, "targetKind">,
  targetScore: number,
  eventKey: string
): boolean {
  if (eventKey === CAPABILITY_RUN_EVENT_KEY) {
    return rule.targetKind === "capability";
  }
  return targetScore === 3;
}

/** The event key of a tool run, the one write whose ties go to the stricter verdict. */
const CAPABILITY_RUN_EVENT_KEY = "capability.run";

// Ask before run, refuse before ask: the stricter verdict wins a tool run's
// tie. `verdictStrictness` is the shared rule ranking's
// (`@synap/governance-policy`), the same pod admin's tool page reads.

export interface ResolveGovernanceRuleInput {
  /** Injected Drizzle handle. */
  db: DbHandle;
  /**
   * The acting agent's user id. Absent/null for a caller with NO agent
   * attribution (the legacy AI-source path, `permission-check.ts`'s
   * `source:"ai"`/`"intelligence"` branch with no `agentUserId`) — in that
   * case only `principal_kind = 'any'` rows can match (see `includeAgent`).
   */
  agentUserId?: string | null;
  workspaceId?: string | null;
  subjectType: string;
  action: string;
  profileSlug?: string | null;
  /**
   * The capability being resolved (tool/skill/command id), when the caller
   * is the capability-execution gate (`@synap/capability-gate`) — lets a
   * `target_kind: "capability"` row match by row id (see `scoreRuleTarget`).
   * Absent for every data-write door.
   */
  capabilityId?: string | null;
  /**
   * The capability's stable VERB NAME (`tools.name`/`skills.name`, = the
   * `verbId` a `run_capability` caller uses) — the PREFERRED, reinstall-stable
   * match for a `target_kind: "capability"` row (see `scoreRuleTarget`).
   * Passed alongside `capabilityId` by the capability-execution gate; absent
   * for every data-write door.
   */
  capabilityVerbName?: string | null;
  /**
   * The tools (capability containers, `capabilities.id`) the capability is a
   * member of (`member_of`), so a row naming the tool covers each of its
   * actions (target score 2, below a row naming the action). Passed by the
   * capability-execution gate only.
   */
  capabilityContainerIds?: readonly string[] | null;
  /**
   * The capability's kind, when the caller is the capability-execution gate.
   * With `capabilityId` and no `capabilityContainerIds`, the resolver reads
   * the tools it is a member of itself (`member_of` links).
   */
  capabilityKind?: "tool" | "skill" | "command" | null;
  /**
   * Whether `principal_kind = 'agent'` rows are eligible to match at all.
   * Defaults to `true` (agent-scoped rows are considered whenever an
   * `agentUserId` is present). The AUTOMATION door passes `false` here to
   * preserve its pre-existing-rules behavior: automation writes were never
   * governed by the agent's OWN `agentMetadata.autoApproveFor` (only the
   * workspace override), so a rule BACKFILLED from that same per-agent JSONB
   * list must not suddenly apply to automation writes either — only the chat
   * door (`preferAgentMetadataAutoApproveFor: true`) consults per-agent rules.
   */
  includeAgentPrincipal?: boolean;
  /**
   * FB1020 B3 — the door proved the write organises the agent's own fresh
   * work. Only then may the own-organise class row match, and then it is the
   * ONLY row that may say `auto` (every other `auto` row is skipped; a
   * `propose` row still matches and tightens, ranked as usual).
   */
  ownWorkOrganise?: boolean;
  /** The write's subject, for a rule that names one (0420). */
  ruleSubject?: RuleSubject | null;
  /** See {@link ResolveAgentGovernanceInput.orchestratorOf}. */
  orchestratorOf?: OrchestratorProof | null;
  /**
   * The subject's STORED kind, read only when `profileSlug` is absent and a
   * candidate row names a kind. An entity update's payload names a kind only
   * when it changes it, so without this a rule naming the kind ("let Claude
   * Code update changes", agent × `entity.update` × `change`) never fired on
   * the updates it names (pod admin's "Always", design c38564eb).
   */
  storedProfileSlug?: () => Promise<string | null | undefined>;
}

/** A stored rule's verdict: `deny` is a person's "Never" (0381). */
type GovernanceRuleVerdict = "auto" | "propose" | "deny";

/** A resolved rule match: the winning verdict + the pattern that matched (for audit stamping). */
export interface GovernanceRuleMatch {
  /**
   * The winning row's id — lets a preview surface (dry-run / the Governance
   * Rules editor) chip→open the exact rule that decided rung 2.8. Additive:
   * enforcement callers (`resolveAgentGovernanceDecision`) read only `verdict`
   * / `matchedPattern`, so surfacing the id changes no decision.
   */
  ruleId: string;
  verdict: GovernanceRuleVerdict;
  /** The matched target — an action pattern, or `profile:<slug>` for a profile-kind rule. */
  matchedPattern: string;
  /**
   * The winning row NAMES this write — an exact action (optionally narrowed to
   * a profile) or an exact capability (target score 3) — rather than covering
   * it by a class (`@reversible`), glob, `*` or profile-wide target. Fed to the
   * engine as `governanceRuleNamesWrite`: only such a rule may widen a move
   * into a terminal lifecycle option (rung 2.8 / 2.85).
   */
  namesWrite: boolean;
  /**
   * The winning row names the write's subject at its version (0420). Present
   * only then, so every match from before 0420 keeps its exact shape.
   */
  namesSubject?: true;
}

/**
 * Resolve the `governance_rules` store's verdict for a `(principal, scope,
 * target)` tuple — rung 2.8's I/O half (the engine itself, `decideAgentPolicy`,
 * stays pure). Mirrors `findRedeemableGrant`'s (vault-resolver.ts) active
 * predicate: `revoked_at IS NULL AND (expires_at IS NULL OR expires_at > now())`.
 *
 * Ranks every matching ACTIVE row by specificity — principal (agent=2,
 * class=1, any=0) + scope (workspace=2, pod=0) + target (exact action or
 * named tool action=3, profile or tool=2, glob=1, "*"=0) — and returns the
 * top-ranked row's verdict, breaking ties by the newest `created_at` (a tool
 * run: by the stricter verdict). Returns `undefined` when no rule matches, so
 * the engine's rung 2.8 simply no-ops.
 *
 * A `deny` row (a person's "Never", 0381) ranks on the SAME score: a more
 * specific `auto` or `propose` outranks a broader deny (the person widened
 * one act inside a wider "never"), and a more specific deny outranks a
 * broader auto. On an EQUAL score the deny wins whatever its age — refusing
 * is the safe side of a tie, and a later "Always" of the same reach does not
 * silently undo a "Never" (revoke the deny to take it back).
 *
 * ONE EXCEPTION, for rows a person did not write: an agent POSTURE's
 * `propose` row (`posture` set, 0536) only tightens, so it never outranks a
 * deny: when the rows without the posture would refuse, however broad the
 * deny, the deny decides (`rankGovernanceRuleCandidates`).
 */
export async function resolveGovernanceRule(
  input: ResolveGovernanceRuleInput
): Promise<GovernanceRuleMatch | undefined> {
  const {
    db,
    agentUserId,
    workspaceId,
    subjectType,
    action,
    profileSlug: givenProfileSlug,
    capabilityId,
    capabilityVerbName,
    capabilityContainerIds: givenContainerIds = null,
    capabilityKind = null,
    includeAgentPrincipal = true,
    ownWorkOrganise = false,
    ruleSubject = null,
    storedProfileSlug,
    orchestratorOf = null,
  } = input;
  const eventKey = `${subjectType}.${action}`;
  const capabilityContainerIds =
    givenContainerIds ??
    (capabilityId && capabilityKind
      ? await readCapabilityContainerIds(db, capabilityKind, capabilityId)
      : null);
  // B3: the class may cover only an attributed write its door proved.
  const organise =
    ownWorkOrganise && !!agentUserId && isOwnOrganiseWrite(eventKey);
  // The orchestrator row needs a proof FOR THE AGENT THIS PASS JUDGES, or
  // for the agent its computer pass stands in for (the door sets both ids).
  const orchestrator =
    orchestratorOf && agentUserId && includeAgentPrincipal
      ? orchestratorOf
      : null;
  const candidates = await selectGovernanceRuleCandidates(db, {
    agentUserId,
    includeAgentPrincipal,
    workspaceId,
    orchestratorOf: orchestrator,
  });

  // The kind a kind-naming row is matched against: the payload's, else the
  // subject's stored kind, read once and only when such a row is a candidate.
  const profileSlug =
    givenProfileSlug ??
    (storedProfileSlug &&
    candidates.some((r) => r.targetKind === "profile" || !!r.targetProfile)
      ? ((await storedProfileSlug()) ?? null)
      : givenProfileSlug);

  return rankGovernanceRuleCandidates(candidates, {
    eventKey,
    attributed: !!agentUserId,
    includeAgentPrincipal,
    organise,
    profileSlug,
    capabilityId,
    capabilityVerbName,
    ruleSubject,
    capabilityContainerIds,
  });
}

/**
 * The ACTIVE rule rows a principal is eligible for, in the pod and in
 * `workspaceId`: the ONE read behind `resolveGovernanceRule` and
 * {@link resolveEffectiveAgentVerdicts}.
 */
async function selectGovernanceRuleCandidates(
  db: DbHandle,
  input: {
    agentUserId?: string | null;
    includeAgentPrincipal: boolean;
    workspaceId?: string | null;
    orchestratorOf?: OrchestratorProof | null;
  }
): Promise<GovernanceRuleCandidate[]> {
  const { agentUserId, includeAgentPrincipal, workspaceId, orchestratorOf } =
    input;
  // A CLASS row ("for all computers") is per-agent-identity like an agent
  // row, so it follows the same `includeAgentPrincipal` gate.
  const eligible =
    includeAgentPrincipal && agentUserId
      ? principalEligible(governanceRules, agentUserId)
      : eq(governanceRules.principalKind, "any");
  const principalCondition = orchestratorOf
    ? or(eligible, orchestratorEligible(orchestratorOf))
    : eligible;

  return (await db
    .select({
      id: governanceRules.id,
      principalKind: governanceRules.principalKind,
      scopeKind: governanceRules.scopeKind,
      targetKind: governanceRules.targetKind,
      targetPattern: governanceRules.targetPattern,
      targetProfile: governanceRules.targetProfile,
      targetSubjectId: governanceRules.targetSubjectId,
      targetSubjectVersion: governanceRules.targetSubjectVersion,
      principalOwnerId: governanceRules.principalOwnerId,
      principalClass: governanceRules.principalClass,
      verdict: governanceRules.verdict,
      createdAt: governanceRules.createdAt,
      posture: governanceRules.posture,
    })
    .from(governanceRules)
    .where(
      and(
        isNull(governanceRules.revokedAt),
        or(
          isNull(governanceRules.expiresAt),
          gt(governanceRules.expiresAt, new Date())
        ),
        principalCondition,
        or(
          eq(governanceRules.scopeKind, "pod"),
          workspaceId
            ? and(
                eq(governanceRules.scopeKind, "workspace"),
                eq(governanceRules.workspaceId, workspaceId)
              )
            : sql`false` // pod-scope call (no workspaceId) — no workspace-scoped rule can match
        )
      )
    )) as GovernanceRuleCandidate[];
}

/** What the ranking reads about the write, besides the candidate rows. */
interface RankGovernanceRuleContext {
  eventKey: string;
  /** An agent is attributed: only then may the `@reversible` class row match. */
  attributed: boolean;
  includeAgentPrincipal: boolean;
  /** The door proved an own-organise write (see `ownWorkOrganise`). */
  organise: boolean;
  profileSlug: string | null | undefined;
  capabilityId?: string | null;
  capabilityVerbName?: string | null;
  ruleSubject?: RuleSubject | null;
  capabilityContainerIds?: readonly string[] | null;
}

/**
 * A row an agent POSTURE wrote (0536 `posture` marker): it only tightens. The
 * marker is stamped by the posture writer itself ({@link applyAgentPosture}),
 * never inferred from `created_by` (whose settings-mirror prefix is also on
 * the autoApproveFor mirror's rows, and absent when a `system:` author
 * applies a posture).
 */
function isPostureTighteningRow(
  rule: Pick<GovernanceRuleCandidate, "posture" | "verdict">
): boolean {
  return !!rule.posture && rule.verdict === "propose";
}

/**
 * THE ranking of `resolveGovernanceRule`, pure: which of the candidate rows
 * decides this write. Shared with {@link resolveEffectiveAgentVerdicts}, which
 * ranks one read of the rows for many keys, so the effective view can never
 * rank rows another way than the gate does.
 *
 * A POSTURE NEVER OUTRANKS A "NEVER" (finding 84e0854d). A posture writes
 * agent-principal, exact-key `propose` rows, so on specificity alone it
 * outranks a person's broader deny (pod-wide, for everyone, a glob or `*`),
 * and "Never" read as "ask" for an ask-first agent. A posture means "ask me
 * first where this agent would otherwise act": it only tightens. So when a
 * posture row wins, the rows WITHOUT the posture are ranked again (the
 * person's own rules, by today's specificity), and if their winner is a
 * deny, that deny decides. A person's own rules keep their documented
 * semantics: a more specific `auto` or `propose` still outranks a broader
 * deny, and a more specific person rule still outranks the posture.
 */
function rankGovernanceRuleCandidates(
  candidates: readonly GovernanceRuleCandidate[],
  ctx: RankGovernanceRuleContext
): GovernanceRuleMatch | undefined {
  const best = rankDefaultsBelowNever(candidates, ctx);
  if (!best?.isPostureRow) return best?.match;
  // A posture only tightens: ranked again without it, a deny decides. The
  // re-rank goes through the same default-below-Never rule, so an optimistic
  // pod's `@internal` row never hides a person's broad "Never" from an
  // ask-first agent (finding 84e0854d).
  const withoutPosture = rankDefaultsBelowNever(
    candidates.filter((r) => !isPostureTighteningRow(r)),
    ctx
  );
  return withoutPosture?.match.verdict === "deny"
    ? withoutPosture.match
    : best.match;
}

/**
 * THE OPTIMISTIC POD NEVER OUTRANKS A NEVER. `@internal` is a pod default,
 * ranked like a glob (1): a person's broader "Never" (`*`, score 0) would
 * lose to it on specificity alone. A default is not the person's answer:
 * when it is what would decide, any deny that matches decides instead.
 *
 * The person's orchestrator switch (`ORCHESTRATOR_PRINCIPAL_CLASS`) yields
 * the same way: it lets the orchestrator hand work on without asking, never
 * past an explicit "Never" for the hand-off (an agent's, a space's `any`, a
 * pod-wide one), whatever their specificity (lead's decision on #2059).
 */
function rankDefaultsBelowNever(
  candidates: readonly GovernanceRuleCandidate[],
  ctx: RankGovernanceRuleContext
): ReturnType<typeof rankBySpecificity> {
  const best = rankBySpecificity(candidates, ctx);
  if (
    best?.match.verdict === "auto" &&
    (best.match.matchedPattern === INTERNAL_CLASS_PATTERN ||
      candidates.some(
        (r) => r.id === best.match.ruleId && isOrchestratorRow(r)
      ))
  ) {
    const deny = rankBySpecificity(
      candidates.filter((r) => r.verdict === "deny"),
      ctx
    );
    if (deny) return deny;
  }
  return best;
}

/** Specificity ranking alone (see {@link rankGovernanceRuleCandidates}). */
function rankBySpecificity(
  candidates: readonly GovernanceRuleCandidate[],
  ctx: RankGovernanceRuleContext
): { match: GovernanceRuleMatch; isPostureRow: boolean } | undefined {
  const {
    eventKey,
    attributed,
    includeAgentPrincipal,
    organise,
    profileSlug,
    capabilityId,
    capabilityVerbName,
    ruleSubject,
    capabilityContainerIds,
  } = ctx;
  const namedRuleOnly = isNamedRuleOnlyWrite(eventKey);
  let best:
    | {
        id: string;
        score: number;
        createdAt: Date;
        verdict: GovernanceRuleVerdict;
        matchedPattern: string;
        namesWrite: boolean;
        namesSubject: boolean;
        isPostureRow: boolean;
      }
    | undefined;
  for (const rule of candidates) {
    // Defence-in-depth: the SQL `principalCondition` above already excludes
    // agent-principal rows when `includeAgentPrincipal` is false — this
    // in-memory re-check is a no-op against a correct query, but means a
    // future query change (or a hand-built candidate list, e.g. in tests)
    // can never accidentally let an agent-scoped rule leak into a caller
    // (the automation door) that must not consult per-agent rules.
    if (!includeAgentPrincipal && rule.principalKind !== "any") continue;
    // The orchestrator row covers ONE write, the hand-off itself: never a
    // removal, a goal hand-off or anything else, whatever its stored target.
    if (
      isOrchestratorRow(rule) &&
      eventKey !== ORCHESTRATOR_HAND_OFF_EVENT_KEY
    ) {
      continue;
    }
    // ATTRIBUTION IS THE PREREQUISITE of the reversible-by-default lane: an
    // anonymous write (no agent) never matches the class row, so it keeps the
    // floor it had (rung 8 / propose).
    if (
      !attributed &&
      (rule.targetPattern === REVERSIBLE_CLASS_PATTERN ||
        rule.targetPattern === INTERNAL_CLASS_PATTERN)
    ) {
      continue;
    }
    // A pod class row is a SWITCH: only its active `auto` row means
    // anything. A non-auto one (an off `@internal` written by an older
    // build, a hand-made `propose` on a class) matches no write: else it
    // would tie `@reversible` and, the newer row winning, tighten every
    // internal write of a pod nobody switched.
    if (
      rule.targetKind === "action" &&
      rule.verdict !== "auto" &&
      (POD_CLASS_PATTERNS as readonly string[]).includes(rule.targetPattern)
    ) {
      continue;
    }
    // B3: the own-organise class row is matched HERE, with the door's proof —
    // never by the generic scorer (its pattern matches nothing there). While
    // the write is an organise write, no other row may widen it.
    const isOrganiseClassRow =
      rule.targetKind === "action" &&
      rule.targetPattern === OWN_ORGANISE_CLASS_PATTERN;
    if (isOrganiseClassRow && !organise) continue;
    if (organise && !isOrganiseClassRow && rule.verdict === "auto") continue;
    const targetScore = isOrganiseClassRow
      ? 1 // ranked like a class / glob: any more specific rule outranks it
      : scoreRuleTarget(
          rule,
          eventKey,
          profileSlug,
          capabilityId,
          capabilityVerbName,
          ruleSubject,
          capabilityContainerIds
        );
    if (targetScore === undefined) continue;
    const namesWrite = ruleNamesWrite(rule, targetScore, eventKey);
    // The outward floor: a broad `auto` never widens a capability run or a
    // capability grant. Skipped, not ranked, so a lower-ranked rule naming the
    // write still decides; a `propose` row still matches and tightens.
    if (namedRuleOnly && rule.verdict === "auto" && !namesWrite) continue;
    const principalScore = principalSpecificity(rule.principalKind);
    const scopeScore = scopeSpecificity(rule.scopeKind);
    const score = principalScore + scopeScore + targetScore;
    const tie = !!best && score === best.score;
    // A tool run's tie goes to the STRICTER verdict, whatever the age (D2,
    // document b387ca45): never > ask first > run. Every other write keeps
    // "deny wins a tie, else the newest", which postures rely on (a later
    // posture takes back an older grant of the same reach).
    const stricter =
      tie && eventKey === CAPABILITY_RUN_EVENT_KEY
        ? verdictStrictness(rule.verdict) - verdictStrictness(best!.verdict)
        : 0;
    const denyTie =
      tie && (rule.verdict === "deny") !== (best!.verdict === "deny");
    if (
      !best ||
      score > best.score ||
      (stricter !== 0
        ? stricter > 0
        : denyTie
          ? rule.verdict === "deny"
          : tie && rule.createdAt > best.createdAt)
    ) {
      best = {
        id: rule.id,
        score,
        createdAt: rule.createdAt,
        verdict: rule.verdict,
        matchedPattern:
          rule.targetKind === "profile"
            ? `profile:${rule.targetProfile}`
            : rule.targetPattern,
        namesWrite,
        namesSubject: !!rule.targetSubjectId,
        isPostureRow: isPostureTighteningRow(rule),
      };
    }
  }
  return best
    ? {
        match: {
          ruleId: best.id,
          verdict: best.verdict,
          matchedPattern: best.matchedPattern,
          namesWrite: best.namesWrite,
          ...(best.namesSubject ? { namesSubject: true as const } : {}),
        },
        isPostureRow: best.isPostureRow,
      }
    : undefined;
}

/** One action a listing asks about: its row id, its verb name, its tools. */
export interface CapabilityVerdictTarget {
  key: string;
  capabilityId?: string | null;
  capabilityVerbName?: string | null;
  capabilityContainerIds?: readonly string[] | null;
}

/**
 * What EVERYONE gets on each listed action — the approval rows with no agent
 * (`principal_kind = 'any'`), in the pod or in `workspaceId`, ranked exactly
 * as `resolveGovernanceRule` ranks them for a tool run (scope, then the
 * action over its tool, the stricter verdict winning a tie). ONE read for a
 * whole listing. `undefined` for an action no such row names: it asks first.
 *
 * NOT the gate: a row for one agent or one class is not seen (a listing has
 * no agent), and no floor is applied. A tool page or a catalog reads this to
 * say "runs on its own" only when the row for everyone says so.
 */
export async function resolveEveryoneCapabilityVerdicts(input: {
  db: DbHandle;
  workspaceId?: string | null;
  targets: readonly CapabilityVerdictTarget[];
}): Promise<Map<string, GovernanceRuleVerdict>> {
  const out = new Map<string, GovernanceRuleVerdict>();
  if (input.targets.length === 0) return out;
  const { db, workspaceId } = input;
  const rows = (await db
    .select({
      scopeKind: governanceRules.scopeKind,
      targetKind: governanceRules.targetKind,
      targetPattern: governanceRules.targetPattern,
      targetProfile: governanceRules.targetProfile,
      verdict: governanceRules.verdict,
    })
    .from(governanceRules)
    .where(
      and(
        isNull(governanceRules.revokedAt),
        or(
          isNull(governanceRules.expiresAt),
          gt(governanceRules.expiresAt, new Date())
        ),
        eq(governanceRules.principalKind, "any"),
        eq(governanceRules.targetKind, "capability"),
        // A row naming one object at one version (a playbook's approval need)
        // is not a rule for everyone on the action.
        isNull(governanceRules.targetSubjectId),
        or(
          eq(governanceRules.scopeKind, "pod"),
          workspaceId
            ? and(
                eq(governanceRules.scopeKind, "workspace"),
                eq(governanceRules.workspaceId, workspaceId)
              )
            : sql`false`
        )
      )
    )) as Array<
    Pick<
      GovernanceRuleCandidate,
      "scopeKind" | "targetKind" | "targetPattern" | "targetProfile" | "verdict"
    >
  >;
  for (const t of input.targets) {
    let best: { score: number; verdict: GovernanceRuleVerdict } | undefined;
    for (const rule of rows) {
      const targetScore = scoreRuleTarget(
        rule,
        CAPABILITY_RUN_EVENT_KEY,
        null,
        t.capabilityId ?? null,
        t.capabilityVerbName ?? null,
        null,
        t.capabilityContainerIds ?? null
      );
      if (targetScore === undefined) continue;
      const score = scopeSpecificity(rule.scopeKind) + targetScore;
      if (
        !best ||
        score > best.score ||
        (score === best.score &&
          verdictStrictness(rule.verdict) > verdictStrictness(best.verdict))
      ) {
        best = { score, verdict: rule.verdict };
      }
    }
    if (best) out.set(t.key, best.verdict);
  }
  return out;
}

/**
 * The tools (capability containers) one action belongs to: its `member_of`
 * links (`tool|skill|command --member_of--> capability`), the same graph
 * `getCapabilityMemberParts` walks the other way.
 */
async function readCapabilityContainerIds(
  db: DbHandle,
  kind: "tool" | "skill" | "command",
  id: string
): Promise<string[]> {
  const rows = (await db
    .select({ toId: links.toId })
    .from(links)
    .where(
      and(
        eq(links.fromType, kind),
        eq(links.fromId, id),
        eq(links.toType, "capability"),
        eq(links.linkType, "member_of")
      )
    )) as Array<{ toId: string }>;
  return rows.map((r) => r.toId);
}

export interface SyncAutoApproveRulesInput {
  /** Injected Drizzle handle. */
  db: DbHandle;
  principalKind: "agent" | "any";
  /** Required when `principalKind === "agent"`. */
  agentUserId?: string | null;
  scopeKind: "workspace" | "pod";
  /** Required when `scopeKind === "workspace"`. */
  workspaceId?: string | null;
  /**
   * The FULL desired autoApproveFor list. Replaces (not merges with) every
   * currently-active SETTINGS-AUTHORED rule for this (principal, scope)
   * tuple, mirroring the JSONB field's "whole list" write semantics — the
   * workspace/agent-governance PATCH handlers replace the entire array on
   * every write, so the mirrored rules must too.
   */
  actions: readonly string[];
  /**
   * The acting principal — normally the HUMAN whose settings are being
   * mirrored. It is stored NAMESPACED (`system:settings-mirror:<id>`, applied
   * inside this function via `settingsMirrorCreatedBy`) so a mirrored row can
   * never be mistaken for a rule that human authored in the Rules editor. See
   * `governance-rule-provenance.ts` for why that distinction is load-bearing.
   */
  createdBy: string;
}

/**
 * One-store write helper (Phase B/D-write-surfaces): mirror an autoApproveFor
 * PATCH into `governance_rules` — action-target, `verdict: "auto"` rows — so
 * the rung-2.8 reader (which is now the enforcement path, see
 * `resolveAgentGovernanceDecision` below) reflects the write immediately.
 *
 * REPLACE semantics: revokes every currently-active row this same write
 * surface could have created for this (principal, scope) tuple — scoped to
 * `source_proposal_id IS NULL` so an EARNED rule (granted from a card the
 * person approved, or a legacy `governance.widen_lane` approval — a DIFFERENT
 * authority) is never touched by a plain settings PATCH — then inserts one fresh row per entry in `actions`. An empty list
 * legitimately clears the mirrored rules (revoke-only, no insert), matching
 * "workspace clears its autoApproveFor override."
 *
 * This mirrors a caller-supplied `autoApproveFor` list INTO `governance_rules`
 * (diff-only vs the code floor; REPLACE over the rows this surface owns, scoped
 * to `source_proposal_id IS NULL`). It does NOT write the JSONB column: after
 * the Phase B / W1 retirement, callers NO LONGER persist the `autoApproveFor`
 * sub-key at all — `governance_rules` is the ONE store the engine reads from,
 * and this keeps it in sync with what the operator just set.
 */
export async function syncAutoApproveRules(
  input: SyncAutoApproveRulesInput
): Promise<void> {
  const {
    db,
    principalKind,
    agentUserId,
    scopeKind,
    workspaceId,
    actions,
    createdBy,
  } = input;

  const principalCondition =
    principalKind === "agent"
      ? and(
          eq(governanceRules.principalKind, "agent"),
          agentUserId
            ? eq(governanceRules.agentUserId, agentUserId)
            : isNull(governanceRules.agentUserId)
        )
      : eq(governanceRules.principalKind, "any");

  const scopeCondition =
    scopeKind === "workspace"
      ? and(
          eq(governanceRules.scopeKind, "workspace"),
          workspaceId
            ? eq(governanceRules.workspaceId, workspaceId)
            : isNull(governanceRules.workspaceId)
        )
      : eq(governanceRules.scopeKind, "pod");

  // DIFF-ONLY (Convergence Plan D2): drop patterns already covered by the
  // DEFAULT_AUTO_APPROVE code floor (rung 8) — mirroring them as rows would
  // restate the floor and change no enforcement outcome (pure flood). Only
  // GENUINE widenings become rows. The REPLACE revoke below still clears the
  // prior mirrored set, so a PATCH that narrows to floor-only correctly leaves
  // zero mirrored rows. (Genuine widenings: e.g. channel.create, relation.update,
  // playbook.create, tool.create, skill.create, or a broad glob like "*".)
  const uniqueActions = Array.from(new Set(filterUncoveredActions(actions)));

  // ATOMICITY (S1): the REPLACE revoke + the re-insert must commit as ONE unit.
  // Run as two separate awaits, a decision resolving in the gap between them
  // would see zero active rules for the (principal, scope) tuple — a transient
  // wrong verdict. A single transaction closes that window. REPLACE semantics
  // and the diff-only filtering above are unchanged.
  await db.transaction(async (tx) => {
    const replaced = await tx
      .update(governanceRules)
      .set({ revokedAt: new Date() })
      .where(
        and(
          isNull(governanceRules.revokedAt),
          isNull(governanceRules.sourceProposalId),
          eq(governanceRules.targetKind, "action"),
          // A pod class row (`@reversible`, `@internal`, the floor switches,
          // `@own-organise`) is a Settings switch, not a mirrored
          // autoApproveFor entry — a list PATCH never switches it off.
          notInArray(governanceRules.targetPattern, [...POD_CLASS_PATTERNS]),
          // A person's "never" is not a mirrored allow: an allow-list PATCH
          // never takes it back (as `applyAgentPosture`).
          ne(governanceRules.verdict, "deny"),
          // A host seed is an agent's approval on its box, not this
          // principal's own list (host-seed.ts).
          notLike(governanceRules.createdBy, `${HOST_SEED_CREATED_BY_PREFIX}%`),
          principalCondition,
          scopeCondition
        )
      )
      .returning({ id: governanceRules.id });
    await revokeHostSeeds(
      tx,
      replaced.map((r) => r.id)
    );

    // Empty list legitimately clears the mirrored rules (revoke-only) — the
    // transaction still commits the revoke above.
    if (uniqueActions.length === 0) return;

    const written = await tx
      .insert(governanceRules)
      .values(
        uniqueActions.map((targetPattern) => ({
          principalKind,
          scopeKind,
          ...(principalKind === "agent" && agentUserId ? { agentUserId } : {}),
          ...(scopeKind === "workspace" && workspaceId ? { workspaceId } : {}),
          targetKind: "action" as const,
          targetPattern,
          verdict: "auto" as const,
          // PROVENANCE (not enforcement): stamp the mirror's own namespace, here
          // rather than at the call sites, so a future third caller cannot
          // reintroduce the bare-user-id ambiguity by forgetting to.
          createdBy: settingsMirrorCreatedBy(createdBy),
        }))
      )
      .returning();
    await seedHostRules(tx, written);
  });
}

/**
 * Apply a NAMED posture (`@synap/governance-policy/postures`) to one agent —
 * THE writer behind `PATCH /agent-users/:id/governance { posture }` and the
 * new-agent default (D2). Not a second store: it writes ordinary rows into
 * `governance_rules` (agent-scoped, pod scope, `verdict` auto | propose — the
 * store's own enum) and the agent's `writesRequireProposal` dial, and stamps
 * `agentMetadata.governancePosture` so a reader (`synap init`) can tell a
 * configured agent from an untouched one.
 *
 * REPLACE semantics over the SAME row set `syncAutoApproveRules` owns (the
 * settings-mirror rows: action target, no `source_proposal_id`), so a later
 * autoApproveFor PATCH replaces a posture and vice versa. A human-approved
 * widening (`source_proposal_id` set) is never touched.
 *
 * ONE transaction for rules + dial + marker. Order matters for the failure
 * case: a new agent is inserted STRICT (`writesRequireProposal: true`) and only
 * this commit loosens it, so a failed apply leaves the agent proposing
 * everything — never auto-approving an update without its `propose` rule.
 *
 * SCOPE (founder decision 2026-10-08: "Its writes" applies pod-wide OR to ONE
 * chosen space, never silently "the first granted space"). `scope` omitted or
 * `{kind:"pod"}` = the pod-wide posture above, unchanged. `{kind:"workspace"}`
 * writes the SAME rule set with `scope_kind = 'workspace'` for that space —
 * an agent+workspace rule outranks the agent+pod rule inside that space at
 * rung 2.8 (`resolveGovernanceRule`), either direction, so a space posture is
 * honoured there and nowhere else. A space posture never touches the pod
 * marker or the dial (both are pod-wide facts), and its REPLACE revokes ONLY
 * that space's settings-mirror rows for this agent (`created_by` under
 * `system:settings-mirror:`) and the rows a posture wrote there (`posture`,
 * 0536) — a rule a person typed into the Rules editor for that space (`user:`
 * prefix) or an earned widening is never touched. The read half derives the
 * space's posture from those rows ({@link readAgentGovernance}); each row's
 * own `posture` marker names the posture boot re-applies
 * ({@link reconcileAgentPostures}), so no marker lives apart from the rows.
 */
export type AgentPostureScope =
  { kind: "pod" } | { kind: "workspace"; workspaceId: string };

/**
 * THE rows a named posture is stored as — the projection every posture writer
 * inserts ({@link applyAgentPosture}, its space half) and every reader compares
 * against (`matchPostureName`, {@link reconcileAgentPostures}). One function,
 * so a reader can never compare a set the writer does not write.
 */
export function postureRuleSet(
  name: AgentPostureName
): Array<{ targetPattern: string; verdict: "auto" | "propose" }> {
  const posture = resolveAgentPosture(name);
  return [
    ...Array.from(new Set(filterUncoveredActions(posture.autoApproveFor))).map(
      (p) => ({ targetPattern: p, verdict: "auto" as const })
    ),
    ...Array.from(new Set(posture.proposeFor)).map((p) => ({
      targetPattern: p,
      verdict: "propose" as const,
    })),
  ];
}

export async function applyAgentPosture(input: {
  db: DbHandle;
  agentUserId: string;
  /**
   * A stricter preset, or `null` = "follow the pod default": revoke this
   * agent's own override rows and drop the marker — nothing new is written.
   * In a space: `null` drops the space override, so the pod posture applies.
   */
  posture: AgentPostureName | null;
  /** The acting human — stored namespaced like every settings-mirror row. */
  createdBy: string;
  /** Where the posture applies. Omitted ⇒ pod-wide (the historical door). */
  scope?: AgentPostureScope;
}): Promise<{
  posture: AgentPostureName | null;
  writesRequireProposal: boolean;
}> {
  const { db, agentUserId, createdBy } = input;
  if (input.scope?.kind === "workspace") {
    return applyAgentSpacePosture({
      db,
      agentUserId,
      workspaceId: input.scope.workspaceId,
      posture: input.posture,
      createdBy,
    });
  }
  const posture = input.posture ? resolveAgentPosture(input.posture) : null;
  const rows = posture ? postureRuleSet(posture.name) : [];
  // Clearing never loosens rung 5 either: the flag stays strict, and the pod
  // default (rung 2.8) is what lets the agent act on reversible writes.
  const marker = JSON.stringify({
    writesRequireProposal: true,
    ...(posture ? { governancePosture: posture.name } : {}),
  });

  await db.transaction(async (tx) => {
    const replaced = await tx
      .update(governanceRules)
      .set({ revokedAt: new Date() })
      .where(podPostureRowsWhere(agentUserId))
      .returning({ id: governanceRules.id });
    await revokeHostSeeds(
      tx,
      replaced.map((r) => r.id)
    );
    if (posture && rows.length > 0) {
      const written = await tx
        .insert(governanceRules)
        .values(
          rows.map((r) => ({
            principalKind: "agent" as const,
            agentUserId,
            scopeKind: "pod" as const,
            targetKind: "action" as const,
            targetPattern: r.targetPattern,
            verdict: r.verdict,
            // THE posture marker (0536): what makes this row only tighten
            // (it never outranks a "Never") and names the posture it encodes.
            posture: posture.name,
            createdBy: settingsMirrorCreatedBy(createdBy),
          }))
        )
        .returning();
      await seedHostRules(tx, written);
    }
    await tx
      .update(users)
      .set({
        agentMetadata: sql`(coalesce(${users.agentMetadata}, '{}'::jsonb) - 'governancePosture') || ${marker}::jsonb`,
      })
      .where(and(eq(users.id, agentUserId), eq(users.userType, "agent")));
  });
  return {
    posture: posture ? posture.name : null,
    writesRequireProposal: true,
  };
}

/**
 * Rows a POD posture REPLACES: this agent's own active pod-scope action rules,
 * except an earned widening (`source_proposal_id`), a person's "Never" (a
 * posture never writes one, 0381, so it never takes one back) and an approval
 * seeded from one of its agents (host-seed.ts).
 */
function podPostureRowsWhere(agentUserId: string) {
  return and(
    isNull(governanceRules.revokedAt),
    isNull(governanceRules.sourceProposalId),
    eq(governanceRules.targetKind, "action"),
    eq(governanceRules.principalKind, "agent"),
    eq(governanceRules.agentUserId, agentUserId),
    eq(governanceRules.scopeKind, "pod"),
    ne(governanceRules.verdict, "deny"),
    notLike(governanceRules.createdBy, `${HOST_SEED_CREATED_BY_PREFIX}%`)
  );
}

/**
 * POSTURE ROWS FOLLOW THE CLASS. A pod posture is stored as rows that are a
 * SNAPSHOT of its class (`REVERSIBLE_EVENT_KEYS`, through
 * {@link postureRuleSet}) at apply time, while the agent's marker
 * (`governancePosture`) names the posture. When the class grows, the marker
 * still says "Ask first" and the new keys act (live: the devbox agents lacked
 * `knowledgeKey.create`, synap.live also `entity.transition`). This
 * re-applies the named posture through THE writer, {@link applyAgentPosture},
 * wherever the stored rows are not exactly the posture's rows today.
 *
 * Template→installed convergence (backend-rules): it stamps NOTHING. The
 * comparator is the rows themselves, read with the writer's own REPLACE
 * predicate ({@link podPostureRowsWhere}) and compared with the writer's own
 * projection ({@link postureRuleSet}), on every run; a pass that finds them
 * equal writes nothing.
 *
 * LEFT ALONE (honest under-convergence, counted in `leftAlone`): an agent
 * whose replaceable rows include one not written by a posture or the settings
 * mirror (a person's rule from the Rules editor). The REPLACE would revoke it,
 * and a boot pass never takes back what a person wrote. Space postures are
 * reconciled the same way, keyed on the rows' posture marker (0536):
 * {@link reconcileSpacePostures}.
 */
export async function reconcileAgentPostures(input: { db: DbHandle }): Promise<{
  checked: number;
  reapplied: string[];
  leftAlone: string[];
  /**
   * Left-alone postures whose missing rows were added (pod: the agent id;
   * space: `<agentUserId>:<workspaceId>`): `fillMissingPostureRows`.
   */
  filled: string[];
  /** Space postures, one entry `<agentUserId>:<workspaceId>` each. */
  spacesChecked: number;
  spacesReapplied: string[];
  spacesLeftAlone: string[];
}> {
  const { db } = input;
  const agents = await db
    .select({ id: users.id, agentMetadata: users.agentMetadata })
    .from(users)
    .where(
      and(
        eq(users.userType, "agent"),
        inArray(sql<string>`${users.agentMetadata}->>'governancePosture'`, [
          ...AGENT_POSTURE_NAMES,
        ])
      )
    );
  const reapplied: string[] = [];
  const leftAlone: string[] = [];
  const filled: string[] = [];
  for (const agent of agents) {
    const { posture } = writePostureOf(agent.agentMetadata);
    if (!posture || !isAgentPostureName(posture)) continue;
    const rows = await db
      .select({
        pattern: governanceRules.targetPattern,
        verdict: governanceRules.verdict,
        posture: governanceRules.posture,
        createdBy: governanceRules.createdBy,
      })
      .from(governanceRules)
      .where(podPostureRowsWhere(agent.id));
    if (postureRowsAre(rows, posture)) continue;
    if (rows.some((r) => !isPostureWriterRow(r))) {
      leftAlone.push(agent.id);
      // Left alone, the posture still holds for every key it covers today:
      // the keys none of the agent's own rows decide get their row.
      if (
        await fillMissingPostureRows(db, {
          agentUserId: agent.id,
          posture,
          rows,
          scope: { kind: "pod" },
        })
      )
        filled.push(agent.id);
      continue;
    }
    await applyAgentPosture({
      db,
      agentUserId: agent.id,
      posture,
      // The person who last applied it stays its author; an agent whose rows
      // are all gone is re-applied in the mirror's own name.
      createdBy:
        rows[0]?.createdBy ?? `${SETTINGS_MIRROR_CREATED_BY_PREFIX}system`,
    });
    reapplied.push(agent.id);
  }
  const spaces = await reconcileSpacePostures(db);
  return {
    checked: agents.length,
    reapplied,
    leftAlone,
    filled: [...filled, ...spaces.filled],
    spacesChecked: spaces.checked,
    spacesReapplied: spaces.reapplied,
    spacesLeftAlone: spaces.leftAlone,
  };
}

/**
 * Are these stored rows exactly the named posture's rows today, marker
 * included? The ONE comparator of both reconcile halves (pod and space), over
 * the writer's own projection ({@link postureRuleSet}). A row without the
 * marker (written before 0536 and not backfilled) is a difference, so the
 * re-apply stamps it.
 */
function postureRowsAre(
  rows: ReadonlyArray<{
    pattern: string;
    verdict: string;
    posture: string | null;
  }>,
  name: AgentPostureName
): boolean {
  const key = (v: string, p: string, m: string | null) => `${v} ${p} ${m}`;
  const have = rows.map((r) => key(r.verdict, r.pattern, r.posture));
  const want = new Set(
    postureRuleSet(name).map((r) => key(r.verdict, r.targetPattern, name))
  );
  return have.length === want.size && have.every((k) => want.has(k));
}

/**
 * A row a re-apply may take back: one the posture writer stamped (0536), or a
 * settings-mirror row (the store the posture writer REPLACES). Anything else
 * (a person's rule from the Rules editor) makes the pass leave the agent
 * alone: a boot pass never takes back what a person wrote.
 */
function isPostureWriterRow(r: {
  posture: string | null;
  createdBy: string;
}): boolean {
  return (
    !!r.posture || r.createdBy.startsWith(SETTINGS_MIRROR_CREATED_BY_PREFIX)
  );
}

/**
 * SPACE POSTURES FOLLOW THE CLASS too (finding 84e0854d, second half). A
 * space posture stores the same snapshot as a pod posture, in one space, and
 * before 0536 nothing named the posture it meant, so a changed definition
 * left it reading "Custom" (`matchPostureName`) and deciding by its older
 * rows. Its rows now carry the posture marker (0536 backfilled the existing
 * ones), so each (agent, space) whose marked rows are not exactly that
 * posture's rows today is re-applied through THE writer
 * ({@link applyAgentPosture} with `scope: workspace`).
 *
 * LEFT ALONE (counted): a space whose rows name two postures, or a posture
 * that no longer exists, or whose owned rows include one the posture writer
 * did not stamp (a mirrored allow-list entry): re-applying would revoke it.
 */
async function reconcileSpacePostures(db: DbHandle): Promise<{
  checked: number;
  reapplied: string[];
  leftAlone: string[];
  filled: string[];
}> {
  const marked = await db
    .selectDistinct({
      agentUserId: governanceRules.agentUserId,
      workspaceId: governanceRules.workspaceId,
      posture: governanceRules.posture,
    })
    .from(governanceRules)
    .where(
      and(
        isNull(governanceRules.revokedAt),
        isNull(governanceRules.sourceProposalId),
        isNotNull(governanceRules.posture),
        eq(governanceRules.targetKind, "action"),
        eq(governanceRules.principalKind, "agent"),
        eq(governanceRules.scopeKind, "workspace")
      )
    );
  const spaces = new Map<
    string,
    { agentUserId: string; workspaceId: string; names: Set<string> }
  >();
  for (const m of marked) {
    if (!m.agentUserId || !m.workspaceId || !m.posture) continue;
    const id = `${m.agentUserId}:${m.workspaceId}`;
    const space = spaces.get(id) ?? {
      agentUserId: m.agentUserId,
      workspaceId: m.workspaceId,
      names: new Set<string>(),
    };
    space.names.add(m.posture);
    spaces.set(id, space);
  }
  const reapplied: string[] = [];
  const leftAlone: string[] = [];
  const filled: string[] = [];
  for (const [id, space] of spaces) {
    const [name, ...others] = [...space.names];
    if (!name || others.length > 0 || !isAgentPostureName(name)) {
      leftAlone.push(id);
      continue;
    }
    const rows = await db
      .select({
        pattern: governanceRules.targetPattern,
        verdict: governanceRules.verdict,
        posture: governanceRules.posture,
        createdBy: governanceRules.createdBy,
      })
      .from(governanceRules)
      .where(spacePostureRowsWhere(space.agentUserId, space.workspaceId));
    if (postureRowsAre(rows, name)) continue;
    if (rows.some((r) => !r.posture)) {
      leftAlone.push(id);
      if (
        await fillMissingPostureRows(db, {
          agentUserId: space.agentUserId,
          posture: name,
          rows,
          scope: { kind: "workspace", workspaceId: space.workspaceId },
        })
      )
        filled.push(id);
      continue;
    }
    await applyAgentPosture({
      db,
      agentUserId: space.agentUserId,
      posture: name,
      createdBy: rows[0]!.createdBy,
      scope: { kind: "workspace", workspaceId: space.workspaceId },
    });
    reapplied.push(id);
  }
  return { checked: spaces.size, reapplied, leftAlone, filled };
}

/**
 * A LEFT-ALONE POSTURE STILL HOLDS. A posture the boot cannot re-apply
 * (a person wrote one of the agent's rows, which a REPLACE would revoke) used
 * to keep only the keys it covered when it was applied: a key a class opened
 * since (`@internal`'s rules and skills, an optimistic pod's structure) then
 * acted for an agent the person set to "ask first". This adds the posture's
 * row for every key it covers today that NONE of the agent's own rows in that
 * scope decides (exact, glob, `*` or class), marked as the posture's (0536),
 * in the name of the posture's last author. It never revokes, edits or
 * outranks a row a person wrote: a key one of them covers is left to it.
 * Returns whether it wrote anything.
 */
async function fillMissingPostureRows(
  db: DbHandle,
  input: {
    agentUserId: string;
    posture: AgentPostureName;
    rows: ReadonlyArray<{
      pattern: string;
      posture: string | null;
      createdBy: string;
    }>;
    scope: AgentPostureScope;
  }
): Promise<boolean> {
  const { agentUserId, posture, rows, scope } = input;
  const decidedByOwnRow = (key: string) =>
    rows.some(
      (r) => r.pattern === "*" || matchesActionPattern(key, [r.pattern])
    );
  const missing = postureRuleSet(posture).filter(
    (r) => !decidedByOwnRow(r.targetPattern)
  );
  if (missing.length === 0) return false;
  const author =
    rows.find((r) => isPostureWriterRow(r))?.createdBy ??
    `${SETTINGS_MIRROR_CREATED_BY_PREFIX}system`;
  await db.transaction(async (tx) => {
    const written = await tx
      .insert(governanceRules)
      .values(
        missing.map((r) => ({
          principalKind: "agent" as const,
          agentUserId,
          scopeKind:
            scope.kind === "workspace"
              ? ("workspace" as const)
              : ("pod" as const),
          workspaceId: scope.kind === "workspace" ? scope.workspaceId : null,
          targetKind: "action" as const,
          targetPattern: r.targetPattern,
          verdict: r.verdict,
          posture,
          createdBy: settingsMirrorCreatedBy(author),
        }))
      )
      .returning();
    await seedHostRules(tx, written);
  });
  return true;
}

/**
 * Rows a SPACE posture owns: this agent's settings-mirror action rules there,
 * and every row a posture wrote there (0536 marker), so a posture applied in a
 * `system:` author's name (`settingsMirrorCreatedBy` keeps that author as it
 * is) is still replaced by the next one.
 */
function spacePostureRowsWhere(agentUserId: string, workspaceId?: string) {
  return and(
    isNull(governanceRules.revokedAt),
    isNull(governanceRules.sourceProposalId),
    eq(governanceRules.targetKind, "action"),
    eq(governanceRules.principalKind, "agent"),
    eq(governanceRules.agentUserId, agentUserId),
    eq(governanceRules.scopeKind, "workspace"),
    or(
      like(governanceRules.createdBy, `${SETTINGS_MIRROR_CREATED_BY_PREFIX}%`),
      isNotNull(governanceRules.posture)
    ),
    ...(workspaceId ? [eq(governanceRules.workspaceId, workspaceId)] : [])
  );
}

/** The space half of {@link applyAgentPosture} — same rule set, one space. */
async function applyAgentSpacePosture(input: {
  db: DbHandle;
  agentUserId: string;
  workspaceId: string;
  posture: AgentPostureName | null;
  createdBy: string;
}): Promise<{
  posture: AgentPostureName | null;
  writesRequireProposal: boolean;
}> {
  const { db, agentUserId, workspaceId, createdBy } = input;
  const posture = input.posture ? resolveAgentPosture(input.posture) : null;
  const rows = posture ? postureRuleSet(posture.name) : [];
  await db.transaction(async (tx) => {
    const replaced = await tx
      .update(governanceRules)
      .set({ revokedAt: new Date() })
      .where(spacePostureRowsWhere(agentUserId, workspaceId))
      .returning({ id: governanceRules.id });
    await revokeHostSeeds(
      tx,
      replaced.map((r) => r.id)
    );
    if (posture && rows.length > 0) {
      const written = await tx
        .insert(governanceRules)
        .values(
          rows.map((r) => ({
            principalKind: "agent" as const,
            agentUserId,
            scopeKind: "workspace" as const,
            workspaceId,
            targetKind: "action" as const,
            targetPattern: r.targetPattern,
            verdict: r.verdict,
            // THE posture marker (0536): what makes this row only tighten
            // (it never outranks a "Never") and names the posture it encodes.
            posture: posture.name,
            createdBy: settingsMirrorCreatedBy(createdBy),
          }))
        )
        .returning();
      await seedHostRules(tx, written);
    }
  });
  return {
    posture: posture ? posture.name : null,
    writesRequireProposal: true,
  };
}

/**
 * Which named posture a set of settings-mirror rows IS — exact set equality
 * against every preset's (auto, propose) projection, so the read can only claim
 * a name the rows actually encode. Rows matching no preset ⇒ `null` (custom).
 */
function matchPostureName(
  rows: ReadonlyArray<{ pattern: string; verdict: GovernanceRuleVerdict }>
): AgentPostureName | null {
  const key = (v: string, p: string) => `${v} ${p}`;
  const have = new Set(rows.map((r) => key(r.verdict, r.pattern)));
  for (const name of AGENT_POSTURE_NAMES) {
    const want = new Set(
      postureRuleSet(name).map((r) => key(r.verdict, r.targetPattern))
    );
    if (want.size === have.size && [...want].every((k) => have.has(k)))
      return name;
  }
  return null;
}

/** What `GET /agent-users/:id/governance` returns (null ⇒ no such agent). */
export interface AgentGovernanceState {
  /** The named posture last applied, or null (custom / never set). */
  posture: AgentPostureName | null;
  writesRequireProposal: boolean;
  /** Active agent-scoped, pod-scope action rules (this agent's own), its
   * "Never"s (`deny`, 0381) included. */
  rules: Array<{ pattern: string; verdict: GovernanceRuleVerdict }>;
  /**
   * Per-space overrides written by a SPACE posture ({@link applyAgentPosture}
   * with `scope.kind = "workspace"`), one entry per space that has any.
   * `posture` is DERIVED from the rows (exact match to a preset), `null` when
   * they match none. Inside that space it outranks the pod posture.
   */
  spaces: Array<{ workspaceId: string; posture: AgentPostureName | null }>;
  /**
   * Has anyone ever set this agent's governance? A posture marker, any own
   * rule, or `writesRequireProposal` explicitly off. `synap init` reads this
   * before writing, so re-running it never overwrites a choice.
   */
  configured: boolean;
}

/** The posture fields an agent's metadata carries (the one derivation). */
function writePostureOf(
  agentMetadata: unknown
): Pick<AgentGovernanceState, "posture" | "writesRequireProposal"> {
  const meta = (agentMetadata ?? {}) as Partial<AgentMetadata>;
  return {
    posture: meta.governancePosture ?? null,
    writesRequireProposal: meta.writesRequireProposal === true,
  };
}

/**
 * The write posture of many agents in ONE read: the two fields of
 * {@link readAgentGovernance} a write-mode line needs (an app list shows it
 * per row, review S7). An id that is not an agent is absent from the map, as
 * `readAgentGovernance` answers null for it.
 */
export async function readAgentWritePostures(input: {
  db: DbHandle;
  agentUserIds: readonly string[];
}): Promise<
  Map<string, Pick<AgentGovernanceState, "posture" | "writesRequireProposal">>
> {
  const ids = [...new Set(input.agentUserIds)];
  if (ids.length === 0) return new Map();
  const rows = await input.db
    .select({ id: users.id, agentMetadata: users.agentMetadata })
    .from(users)
    .where(and(inArray(users.id, ids), eq(users.userType, "agent")));
  return new Map(rows.map((r) => [r.id, writePostureOf(r.agentMetadata)]));
}

/**
 * How an agent's writes REALLY land, pod-wide: the stricter of its own write
 * mode and the mode of the computer it runs on — the host step
 * ({@link resolveAgentGovernanceDecision}) said as a mode. Each side's mode is
 * the ONE derivation (`resolveAgentWriteMode`) of its own posture; the host is
 * the same `users.host_user_id` the resolver follows; "stricter wins" is
 * `effectiveAgentWriteMode`. Without this, an agent set to Normal on an
 * ask-first computer read "Normal" while every create proposed (finding
 * 168956d8). Null when the id is not an agent.
 *
 * What it does NOT see: a computer's hand-written rules that match no posture
 * (they decide writes but name no mode), and per-space postures. Its parity
 * with the write path is pinned for every pair of postures by
 * `effective-agent-permission.pglite.test.ts`.
 */
export async function readEffectiveAgentWriteMode(input: {
  db: DbHandle;
  agentUserId: string;
}): Promise<
  | (Omit<AgentEffectiveWriteMode, "computer"> & {
      /** The computer it runs on (named by the caller: `loadMachineNames`). */
      computerUserId: string | null;
    })
  | null
> {
  const { db, agentUserId } = input;
  const [agent] = await db
    .select({
      agentMetadata: users.agentMetadata,
      hostUserId: users.hostUserId,
    })
    .from(users)
    .where(and(eq(users.id, agentUserId), eq(users.userType, "agent")))
    .limit(1);
  if (!agent) return null;
  const hostUserId =
    agent.hostUserId && agent.hostUserId !== agentUserId
      ? agent.hostUserId
      : null;
  const [host] = hostUserId
    ? await db
        .select({ agentMetadata: users.agentMetadata })
        .from(users)
        .where(and(eq(users.id, hostUserId), eq(users.userType, "agent")))
        .limit(1)
    : [];
  const podDefault = await readReversibleDefault(db);
  const sideOf = (agentMetadata: unknown) => {
    const { posture, writesRequireProposal } = writePostureOf(agentMetadata);
    return {
      posture,
      mode: resolveAgentWriteMode({
        posture,
        podDefaultEnabled: podDefault.enabled,
        writesRequireProposal,
      }),
    };
  };
  const { mode, decidedBy } = effectiveAgentWriteMode(
    sideOf(agent.agentMetadata),
    host ? sideOf(host.agentMetadata) : null
  );
  return {
    writeMode: mode,
    line: AGENT_WRITE_MODE_LINE[mode],
    decidedBy,
    computerUserId: host ? hostUserId : null,
  };
}

/** The read half of {@link applyAgentPosture}. */
export async function readAgentGovernance(input: {
  db: DbHandle;
  agentUserId: string;
}): Promise<AgentGovernanceState | null> {
  const { db, agentUserId } = input;
  const [agent] = await db
    .select({ agentMetadata: users.agentMetadata })
    .from(users)
    .where(and(eq(users.id, agentUserId), eq(users.userType, "agent")))
    .limit(1);
  if (!agent) return null;
  const meta = (agent.agentMetadata ?? {}) as Partial<AgentMetadata>;
  const { posture, writesRequireProposal } = writePostureOf(meta);
  const rows = await db
    .select({
      pattern: governanceRules.targetPattern,
      verdict: governanceRules.verdict,
    })
    .from(governanceRules)
    .where(
      and(
        isNull(governanceRules.revokedAt),
        eq(governanceRules.targetKind, "action"),
        eq(governanceRules.principalKind, "agent"),
        eq(governanceRules.agentUserId, agentUserId),
        eq(governanceRules.scopeKind, "pod")
      )
    );
  const rules = rows.map((r) => ({ pattern: r.pattern, verdict: r.verdict }));
  const spaceRows = await db
    .select({
      workspaceId: governanceRules.workspaceId,
      pattern: governanceRules.targetPattern,
      verdict: governanceRules.verdict,
    })
    .from(governanceRules)
    .where(spacePostureRowsWhere(agentUserId));
  const bySpace = new Map<
    string,
    Array<{ pattern: string; verdict: GovernanceRuleVerdict }>
  >();
  for (const r of spaceRows) {
    if (!r.workspaceId) continue;
    const list = bySpace.get(r.workspaceId) ?? [];
    list.push({ pattern: r.pattern, verdict: r.verdict });
    bySpace.set(r.workspaceId, list);
  }
  const spaces = [...bySpace.entries()]
    .map(([workspaceId, list]) => ({
      workspaceId,
      posture: matchPostureName(list),
    }))
    .sort((a, b) => a.workspaceId.localeCompare(b.workspaceId));
  return {
    posture,
    writesRequireProposal,
    rules,
    spaces,
    configured:
      posture !== null ||
      rules.length > 0 ||
      spaces.length > 0 ||
      meta.writesRequireProposal === false,
  };
}

export interface ResolveOriginTrustInput {
  /** Injected Drizzle handle. */
  db: DbHandle;
  /**
   * The acting channel to classify. Absent/null (the common case — a pod or
   * workspace write with no acting channel) → returns `undefined`, so rung 2.55
   * no-ops (tighten-only: `undefined` never downgrades anything).
   */
  channelId?: string | null;
  /**
   * The HUMAN owner behind the write — used ONLY for the config_settings
   * pod-wide owner floor in the posture override (a pod-wide guideline applies
   * only to its owner). Absent → only workspace-scoped postures are consulted;
   * the base channel classification is unaffected.
   */
  userId?: string | null;
  workspaceId?: string | null;
  /** The capability being run, when this is a capability-run resolution. */
  capabilityId?: string | null;
}

/**
 * Resolve the instruction-provenance ORIGIN TRUST of the acting channel —
 * rung 2.55's I/O half. The pure engine (`decideAgentPolicy`) stays I/O-free and
 * just consumes the `"trusted" | "untrusted" | undefined` this returns. Follows
 * the rung-2.8 shape EXACTLY: the I/O caller resolves a signal, the pure engine
 * consumes it.
 *
 * CLASSIFICATION (server-side ONLY — never the request body, like `IssuerTrust`):
 *   1. ONE indexed channel read (by PK id): a channel that is EXTERNAL
 *      (`ChannelType.EXTERNAL`) OR carries an `externalSource` (a bridge /
 *      `source`-produced channel — Discord / Unipile / mail feeds) is
 *      UNTRUSTED by default; every other owner-side channel (PERSONAL / THREAD
 *      / AGENT_COLLAB with no external source) is TRUSTED (owner-authored).
 *   2. OVERRIDABLE via the `config_settings` POSTURE ladder (this is what
 *      ACTIVATES the dormant `GuidelineValue.posture`): the most-specific
 *      applicable guideline posture wins — `posture:"auto"` RESTORES trust for a
 *      specific trusted bridge/channel (owner-approved), `posture:"propose"`
 *      tightens an otherwise-trusted channel to review.
 *
 * LAYERING: this reads the channel ROW directly (schema lives here in
 * @synap/database) rather than `getChannelOrigin` (which lives in @synap/api —
 * importing it would be an illegal upward dependency). The channel's
 * `channelType` / `externalSource` columns already carry the EXTERNAL /
 * source-produced signal the `produced` origin edge encodes, so one indexed
 * read is the honest, sufficient database-layer equivalent.
 *
 * Returns `undefined` when there is no channel context or the channel can't be
 * read — rung 2.55 then no-ops (tighten-only default is "don't downgrade").
 */
export async function resolveOriginTrust(
  input: ResolveOriginTrustInput
): Promise<"trusted" | "untrusted" | undefined> {
  const { db, channelId, userId, workspaceId, capabilityId } = input;
  if (!channelId) return undefined;

  const [channel] = await db
    .select({
      channelType: channels.channelType,
      externalSource: channels.externalSource,
      workspaceId: channels.workspaceId,
    })
    .from(channels)
    .where(eq(channels.id, channelId))
    .limit(1);
  if (!channel) return undefined;

  const externalOrigin =
    channel.channelType === ChannelType.EXTERNAL ||
    channel.externalSource != null;

  // Posture override (owner-authored, activates GuidelineValue.posture). Only
  // the `posture` field is consulted here — the guideline TEXT is for
  // `message.interpret`, not governance. The pod-wide owner floor needs the
  // human userId; without it, only workspace-scoped postures can match.
  if (userId) {
    const guidelines = await resolveGuidelines({
      db,
      userId,
      channelId,
      channelType: channel.channelType,
      workspaceId: workspaceId ?? channel.workspaceId ?? null,
      capabilityId: capabilityId ?? null,
    });
    const posture = resolveMostSpecificPosture(guidelines);
    if (posture === "auto") return "trusted"; // operator restored auto
    if (posture === "propose") return "untrusted"; // operator tightened
  }

  return externalOrigin ? "untrusted" : "trusted";
}

// ---------------------------------------------------------------------------
// Rung 2.56 — daily write ceiling (governance_ceilings axis daily_write_count)
// ---------------------------------------------------------------------------

/** Start of the current UTC day (00:00:00.000Z). */
function startOfUtcDay(now: Date = new Date()): Date {
  return new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate())
  );
}

export interface ResolveDailyWriteCeilingInput {
  /** Injected Drizzle handle. */
  db: DbHandle;
  agentUserId: string;
  workspaceId?: string | null;
}

/**
 * Resolve the effective per-UTC-day auto-execute write limit for this agent —
 * rung 2.56's LIMIT half. Reads `governance_ceilings` (axis `daily_write_count`)
 * for the acting (agent, scope) tuple and returns the most-specific ACTIVE row's
 * `limit_value`, ranked EXACTLY like `resolveGovernanceRule`: principal
 * (agent=2, any=0) + scope (workspace=2, pod=0), ties broken by newest
 * `created_at`. Returns `DEFAULT_DAILY_WRITE_CEILING` (@synap/governance-policy —
 * the ONE source of the fallback) when no row matches: `null`, NO LIMIT. The
 * ceiling is opt-in; every caller treats `null` as "nothing to enforce, raise
 * or recommend".
 *
 * Mirrors `findRedeemableGrant`'s active predicate: `revoked_at IS NULL AND
 * (expires_at IS NULL OR expires_at > now())`.
 */
export async function resolveDailyWriteCeiling(
  input: ResolveDailyWriteCeilingInput
): Promise<number | null> {
  return (
    await resolveCeiling({
      db: input.db,
      axis: "daily_write_count",
      agentUserId: input.agentUserId,
      workspaceId: input.workspaceId ?? null,
    })
  ).value;
}

// ---------------------------------------------------------------------------
// THE ceiling resolver (the caps fold, W1c / 0330)
// ---------------------------------------------------------------------------

/**
 * Compile-time floor: `CEILING_DEFAULTS` (@synap/governance-policy) names
 * exactly the axis enum. A new axis with no default — or a default for an axis
 * that no longer exists — collapses this to `never` and the build stops.
 */
type _CeilingDefaultsCoverAxes = [
  Exclude<GovernanceCeilingAxis, keyof typeof CEILING_DEFAULTS>,
  Exclude<keyof typeof CEILING_DEFAULTS, GovernanceCeilingAxis>,
] extends [never, never]
  ? true
  : never;
const _ceilingDefaultsCoverAxes: _CeilingDefaultsCoverAxes = true;
void _ceilingDefaultsCoverAxes;

export interface ResolveCeilingInput {
  db: DbHandle;
  axis: GovernanceCeilingAxis;
  /** The acting agent; omitted ⇒ only `any` rows apply. */
  agentUserId?: string | null;
  workspaceId?: string | null;
  /** The one thing the limit is for (e.g. `{ type: "automation", id }`). */
  subject?: { type: string; id: string } | null;
}

export interface ResolvedCeiling<V extends number | null = number> {
  /** `null` only for an axis whose default is "no limit" and no row decided. */
  value: V;
  /** `row` — a stored ceiling decided it; `default` — `CEILING_DEFAULTS`. */
  source: "row" | "default";
  ceilingId: string | null;
}

/**
 * The value type an axis resolves to: `number | null` for an axis whose
 * default is "no limit" (`CEILING_DEFAULTS[axis]` is null — `daily_write_count`),
 * `number` for every axis with a numeric default. Derived from the table, so a
 * caller of a numeric axis never has to handle a null it cannot get.
 */
export type CeilingValue<A extends GovernanceCeilingAxis> =
  null extends (typeof CEILING_DEFAULTS)[A] ? number | null : number;

/**
 * THE reader of every numeric governance limit. The most specific ACTIVE row
 * wins: subject match (+8) > principal (agent 2 · class 1 · any 0) > scope
 * (workspace 2 · pod 0), newest `created_at` breaking ties — the same ranking
 * `resolveGovernanceRule` uses, with the subject on top. A row naming another
 * subject never applies. No row ⇒ `CEILING_DEFAULTS[axis]` (`null` = no limit,
 * for an opt-in axis). A tighten-only axis (`TIGHTEN_ONLY_CEILING_AXES`) never
 * resolves above its default.
 */
export async function resolveCeiling<A extends GovernanceCeilingAxis>(
  input: ResolveCeilingInput & { axis: A }
): Promise<ResolvedCeiling<CeilingValue<A>>> {
  const { db, axis, agentUserId, workspaceId, subject } = input;
  const candidates = (await db
    .select({
      id: governanceCeilings.id,
      principalKind: governanceCeilings.principalKind,
      scopeKind: governanceCeilings.scopeKind,
      subjectId: governanceCeilings.subjectId,
      limitValue: governanceCeilings.limitValue,
      createdAt: governanceCeilings.createdAt,
    })
    .from(governanceCeilings)
    .where(
      and(
        eq(governanceCeilings.axis, axis),
        isNull(governanceCeilings.revokedAt),
        or(
          isNull(governanceCeilings.expiresAt),
          gt(governanceCeilings.expiresAt, new Date())
        ),
        agentUserId
          ? principalEligible(governanceCeilings, agentUserId)
          : eq(governanceCeilings.principalKind, "any"),
        or(
          eq(governanceCeilings.scopeKind, "pod"),
          workspaceId
            ? and(
                eq(governanceCeilings.scopeKind, "workspace"),
                eq(governanceCeilings.workspaceId, workspaceId)
              )
            : sql`false`
        ),
        or(
          isNull(governanceCeilings.subjectId),
          subject
            ? and(
                eq(governanceCeilings.subjectType, subject.type),
                eq(governanceCeilings.subjectId, subject.id)
              )
            : sql`false`
        )
      )
    )) as Array<{
    id: string;
    principalKind: "agent" | "any" | "class";
    scopeKind: "workspace" | "pod";
    subjectId: string | null;
    limitValue: number;
    createdAt: Date;
  }>;

  let best: ((typeof candidates)[number] & { score: number }) | undefined;
  for (const row of candidates) {
    const score =
      (row.subjectId ? 8 : 0) +
      principalSpecificity(row.principalKind) +
      (row.scopeKind === "workspace" ? 2 : 0);
    if (
      !best ||
      score > best.score ||
      (score === best.score && row.createdAt > best.createdAt)
    ) {
      best = { ...row, score };
    }
  }

  const fallback: number | null = CEILING_DEFAULTS[axis];
  // The casts below only restate `CeilingValue<A>`: `fallback` is null only
  // for an axis whose CeilingValue admits null.
  if (!best) {
    return {
      value: fallback as CeilingValue<A>,
      source: "default",
      ceilingId: null,
    };
  }
  const tightenOnly = (
    TIGHTEN_ONLY_CEILING_AXES as ReadonlyArray<GovernanceCeilingAxis>
  ).includes(axis);
  return {
    value: (tightenOnly && fallback !== null
      ? Math.min(best.limitValue, fallback)
      : best.limitValue) as CeilingValue<A>,
    source: "row",
    ceilingId: best.id,
  };
}

/**
 * A limit that has BOTH an owner-set value (an automation's `triggerConfig`, a
 * worker enablement's `maxPendingApprovals`) and a ceiling axis: the owner's
 * value stands, and a stored ceiling row can only TIGHTEN it — never loosen a
 * stricter setting. With no own value, the resolved ceiling (row or default).
 */
export function limitWithOwnValue(
  own: number | null | undefined,
  ceiling: ResolvedCeiling
): number {
  if (own == null) return ceiling.value;
  return ceiling.source === "row" ? Math.min(ceiling.value, own) : own;
}

export interface ResolvePendingProposalCapInput {
  db: DbHandle;
  agentUserId: string;
}

/**
 * Resolve the effective cap on an agent's SIMULTANEOUSLY-PENDING proposals — the
 * F2 anti-flood floor's LIMIT half on the PROPOSE path (`createProposal` in
 * @synap/api). Reads `governance_ceilings` (axis `pending_proposal_cap`) and
 * returns the most-specific ACTIVE row's `limit_value`, ranked like
 * `resolveDailyWriteCeiling` (principal agent=2 > any=0, newest `created_at`
 * breaks ties). Pod scope only: the proposal cap is a per-agent pod-wide budget,
 * exactly like the daily write ceiling. Returns `null` when no row matches — the
 * fallback (base 10 × trust multiplier) lives in the API's `agentProposalCap`,
 * NOT here, so the trust logic stays single-sourced in one package.
 */
export async function resolvePendingProposalCap(
  input: ResolvePendingProposalCapInput
): Promise<number | null> {
  // Pod scope only: the proposal cap is a per-agent pod-wide budget. `null`
  // when no row decided — the api applies its trust multiplier to the default.
  const r = await resolveCeiling({
    db: input.db,
    axis: "pending_proposal_cap",
    agentUserId: input.agentUserId,
    workspaceId: null,
  });
  return r.source === "row" ? r.value : null;
}

/**
 * Entities' stored kinds (each one's profile slug, else its `type`), by id:
 * the kind the rule store matches a write that names none against. ONE read
 * for any number of ids; an id with no row is absent from the map. Read by
 * the resolver and by the "Always" dry run over waiting requests
 * (`governanceRules.alwaysFor`), so both see the same kind.
 */
export async function storedEntityKinds(
  db: DbHandle,
  entityIds: readonly string[]
): Promise<Map<string, string>> {
  const ids = [...new Set(entityIds)].filter(isUuid);
  if (ids.length === 0) return new Map();
  const rows = await db
    .select({ id: entities.id, slug: profiles.slug, type: entities.type })
    .from(entities)
    .leftJoin(profiles, eq(entities.profileId, profiles.id))
    .where(inArray(entities.id, ids));
  const kinds = new Map<string, string>();
  for (const r of rows) {
    const kind = r.slug ?? r.type;
    if (kind) kinds.set(r.id, kind);
  }
  return kinds;
}

/** An entity's stored kind, or undefined. */
async function storedEntityKind(
  db: DbHandle,
  entityId: string
): Promise<string | undefined> {
  return (await storedEntityKinds(db, [entityId])).get(entityId);
}

/**
 * The subject's kind for a KIND-LIMITED agent capability (`entity.<kind>.*`).
 * The payload's slug when it carried one; else, only when the agent actually
 * holds a kind-limited entity capability, the stored kind of the entity the
 * write targets (the same derivation the key-grant check uses). Otherwise no
 * read at all — an unrestricted agent pays nothing for this.
 */
async function capabilityKind(args: {
  db: DbHandle;
  subjectType: string;
  capabilities: readonly string[] | null | undefined;
  subjectProfileSlug?: string | null;
  subjectEntityId?: string | null;
}): Promise<string | undefined> {
  if (args.subjectProfileSlug) return args.subjectProfileSlug;
  if (args.subjectType !== "entity" || !args.subjectEntityId) return undefined;
  // A kind is named as `entity.<kind>.<action>` or, in a key grant's
  // spelling, `entity.<kind>` (every action): both parse to a qualifier.
  const kindLimited = (args.capabilities ?? []).some((c) => {
    try {
      const segs = parsePermission(c);
      return segs[0] === "entity" && segs.length >= 2 && segs[1] !== "*";
    } catch {
      const segs = c.split(".");
      return segs[0] === "entity" && segs.length === 3 && segs[1] !== "*";
    }
  });
  if (!kindLimited) return undefined;
  return storedEntityKind(args.db, args.subjectEntityId);
}

/**
 * Count the acting agent's auto-executed writes so far in the current UTC day —
 * rung 2.56's COUNT half. Uses the partial index `idx_events_ungoverned_agent`
 * (`(agent_user_id, timestamp) WHERE is_agent = true AND proposal_id IS NULL`):
 * the WHERE clause matches that index's predicate exactly so PG can serve the
 * count from it.
 *
 * SEMANTICS (first slice): this counts an agent's writes on the events spine
 * that have NOT been stamped with a `proposal_id` — i.e. the auto-executed /
 * ungoverned-lane population the ceiling is meant to backpressure. Pod-wide per
 * agent (NOT workspace-filtered): the ceiling is a per-agent daily budget.
 */
export async function countAgentWritesTodayUtc(
  db: DbHandle,
  agentUserId: string
): Promise<number> {
  const [row] = await db
    .select({ n: count() })
    .from(events)
    .where(
      and(
        eq(events.agentUserId, agentUserId),
        eq(events.isAgent, true),
        isNull(events.proposalId),
        // F2 (0365): the agent's bookkeeping of its OWN session is stamped at
        // write time (`isOwnSessionBookkeeping`) and is not work: it does not
        // spend the day's budget. NULL (every row before 0365) still counts.
        sql`${events.ceilingExempt} IS NOT TRUE`,
        gte(events.timestamp, startOfUtcDay())
      )
    );
  return row?.n ?? 0;
}

/** The session doors whose writes are bookkeeping, when the session is the caller's own. */
const OWN_SESSION_BOOKKEEPING_ACTIONS: ReadonlySet<string> = new Set([
  "create",
  "update",
]);

export interface OwnSessionBookkeepingInput {
  /** The person the agent acts for (the session's owner). */
  userId: string | null | undefined;
  /** The acting agent. */
  agentUserId: string | null | undefined;
  subjectType: string;
  action: string;
  /** The session id (`focus_session`) or its room's channel id (`channel`). */
  subjectId: string | null | undefined;
}

/**
 * F2 (founder, 2026-10-27) — is this write the acting agent's bookkeeping of
 * its OWN focus session: starting it, updating it (status, progress, an
 * outcome claimed or completed), or a write on that session's own room?
 *
 * Such a write still goes through every governance rung; it only does not
 * count toward, nor wait on, the daily write ceiling (rung 2.56): the work
 * rules require it and it touches nothing but the agent's own session.
 *
 * Proven from the pod's records, never from the caller: the session's owner
 * is `userId` AND the agent is on its roster (`agent_ids`). A session start
 * passes before the row exists: its id is minted by the create door, which
 * makes the caller the owner and puts the agent on the roster, so an id with
 * no row yet is the caller's own new session. An id that names an EXISTING
 * session is judged by that row, like an update. Every other subject, action
 * or a missing agent/owner is not bookkeeping.
 */
export async function isOwnSessionBookkeeping(
  db: DbHandle,
  input: OwnSessionBookkeepingInput
): Promise<boolean> {
  const { userId, agentUserId, subjectType, action, subjectId } = input;
  if (!userId || !agentUserId || !subjectId) return false;
  if (!OWN_SESSION_BOOKKEEPING_ACTIONS.has(action)) return false;
  if (subjectType === "focus_session") {
    const [session] = await db
      .select({
        userId: focusSessions.userId,
        agentIds: focusSessions.agentIds,
      })
      .from(focusSessions)
      .where(eq(focusSessions.id, subjectId))
      .limit(1);
    if (!session) return action === "create";
    return (
      session.userId === userId &&
      (session.agentIds ?? []).includes(agentUserId)
    );
  }
  if (subjectType === "channel") {
    const [session] = await db
      .select({ id: focusSessions.id })
      .from(focusSessions)
      .where(
        and(
          eq(focusSessions.channelId, subjectId),
          eq(focusSessions.userId, userId),
          sql`${agentUserId} = ANY(${focusSessions.agentIds})`
        )
      )
      .limit(1);
    return !!session;
  }
  return false;
}

/** How strict a resolution is — the host step keeps the stricter one. */
function strictness(r: AgentGovernanceResolution): number {
  switch (r.decision) {
    case "deny":
      return 2;
    case "propose":
      return 1;
    default:
      return 0;
  }
}

/**
 * THE call site of agent governance (`checkPermissionOrPropose`, the
 * automation door, the dry-run all come here).
 *
 * HOST STEP (MACHINE-IDENTITY-PLAN §2c, founder decision 1 "never looser"):
 * an agent that runs on a COMPUTER (`users.host_user_id`) is resolved twice
 * through the SAME ladder — once as itself, once as its computer — and the
 * STRICTER verdict wins (deny > propose > execute). No second engine: both
 * passes are `resolveForPrincipal`, which is the unchanged ladder. Floors and
 * the destructive rungs are untouched (they run in both passes). To loosen
 * "Claude Code on devbox" you loosen devbox itself, or "all computers".
 */
export async function resolveAgentGovernanceDecision(
  input: ResolveAgentGovernanceInput
): Promise<AgentGovernanceResolution> {
  const resolution = await resolveAgentGovernanceDecisionOnPod(input);
  return applyLabPodRelaxation(resolution, input);
}

/**
 * LAB POD (UI loop, founder decision D1): on a pod marked `SYNAP_LAB_POD=1`
 * (`isLabPod()`, written only by the control plane's lab provisioning) an
 * agent's write that would be filed as a proposal is applied directly. This is
 * the ONE place: both doors (chat, automation) and the dry run come through
 * `resolveAgentGovernanceDecision`. A `deny` (a person's Never, a missing
 * permission) is never relaxed, and a write held as the person's DRAFT is not
 * a proposal. A non-lab pod returns its resolution untouched.
 *
 * Reach: every caller of the resolver: chat (`checkPermissionOrPropose`),
 * automation, the dry run, connection-governance, host-seed, webhooks-inbound
 * and proposal-governance-decision.
 *
 * The lab's review switch (founder, 22 Dec 2026, option A): a person's
 * EXPLICIT `propose` rule (a `governance_rules` row, `governanceRuleId` on the
 * resolution) still files a proposal on a lab. That is how a preview of a
 * review screen gets a real waiting change: add the rule to turn review on for
 * those writes, remove it to turn it off. Only the defaults are relaxed, and
 * never for a command on the pod's machine: a pod admin approves it.
 */
function applyLabPodRelaxation(
  resolution: AgentGovernanceResolution,
  input: ResolveAgentGovernanceInput
): AgentGovernanceResolution {
  if (
    resolution.decision !== "propose" ||
    input.heldAsDraft ||
    resolution.governanceRuleId ||
    // A command on the pod's machine is no write of the lab's data.
    resolution.reasonCode === "ARBITRARY_EXECUTION" ||
    !isLabPod()
  ) {
    return resolution;
  }
  return {
    decision: "execute",
    ...(resolution.decidedBy ? { decidedBy: resolution.decidedBy } : {}),
    labPod: true,
  };
}

async function resolveAgentGovernanceDecisionOnPod(
  input: ResolveAgentGovernanceInput
): Promise<AgentGovernanceResolution> {
  // F2: proven once, for the ACTING agent (the session's roster names it, not
  // its computer), and only when rung 2.56 would otherwise read the count.
  let ownBookkeeping: Promise<boolean> | undefined;
  let agentLimitMark: Promise<AgentLimitFoldMark | null> | undefined;
  const principalInput: PrincipalInput = {
    ...input,
    agentLimitMark: () => (agentLimitMark ??= readAgentLimitFold(input.db)),
    ownSessionBookkeeping: () =>
      (ownBookkeeping ??= isOwnSessionBookkeeping(input.db, {
        userId: input.userId,
        agentUserId: input.agentUserId,
        subjectType: input.subjectType,
        action: input.action,
        subjectId: input.subjectEntityId,
      })),
  };
  const own = await resolveForPrincipal(principalInput);
  if (own.resolution.decision === "not-agent" || !own.hostUserId) {
    return own.resolution;
  }
  const host = await resolveForPrincipal({
    ...principalInput,
    agentUserId: own.hostUserId,
    hostPass: true,
    proofAgentUserId: input.agentUserId,
  });
  if (host.resolution.decision === "not-agent") return own.resolution;
  // Which pass won rides on the resolution, so the proposal it files (and the
  // dry run) can name the computer instead of reading as the agent's own rule.
  return strictness(host.resolution) > strictness(own.resolution)
    ? {
        ...host.resolution,
        decidedBy: { principal: "computer", computerUserId: own.hostUserId },
      }
    : { ...own.resolution, decidedBy: { principal: "agent" } };
}

/**
 * The orchestrator proof as THIS pass may use it. The agent's own pass: only
 * when the proof names that agent. The computer pass (`hostPass`): the
 * computer stands in for the proven agent (the person's orchestrator choice
 * is about the agent, not the machine it runs on). On EITHER pass the proof
 * is dropped when the principal it judges is set to ask first ("Every change
 * asks you first": its write mode, `resolveAgentWriteMode`, the one
 * derivation every surface shows): an orchestrator, or its computer, that
 * the person told to ask never hands work on without asking. A principal's
 * own `propose` or `deny` rule IN THE SAME SPACE still outranks the row
 * (agent principal 2 > class 1); a pod-wide `propose` does not (the shared
 * ranking: space 2 > pod 0, `rule-ranking.ts`), a `deny` always does
 * (`rankGovernanceRuleCandidates`).
 *
 * NOT the raw `writesRequireProposal` flag: every computer is inserted with
 * it on (`agent-identity-service.ts`), and with the pod default on it still
 * reads "pod-default", so the flag alone would switch the row off on every
 * computer.
 */
async function orchestratorProofFor(
  input: PrincipalInput,
  agentMetadata: AgentMetadata | null
): Promise<OrchestratorProof | null> {
  return passOrchestratorProof({
    db: input.db,
    proof: input.orchestratorOf ?? null,
    hostPass: !!input.hostPass,
    judgedAgentUserId: input.agentUserId,
    actingAgentUserId: input.hostPass
      ? input.proofAgentUserId
      : input.agentUserId,
    agentMetadata,
  });
}

/**
 * {@link orchestratorProofFor} for one pass, shared with the effective view
 * (`resolveEffectiveAgentVerdicts`) so a surface never shows "asks" for a
 * hand-off the gate lets run, or the reverse.
 */
async function passOrchestratorProof(p: {
  db: DbHandle;
  proof: OrchestratorProof | null;
  hostPass: boolean;
  /** The principal this pass judges (the agent, or its computer). */
  judgedAgentUserId: string | null | undefined;
  /** The agent acting (on the computer pass: the one it stands in for). */
  actingAgentUserId: string | null | undefined;
  agentMetadata: AgentMetadata | null;
}): Promise<OrchestratorProof | null> {
  if (!p.proof || !p.judgedAgentUserId) return null;
  if (p.actingAgentUserId !== p.proof.agentUserId) return null;
  return (await asksFirst(p.db, p.agentMetadata)) ? null : p.proof;
}

/** Does this principal read "Every change asks you first" (`resolveAgentWriteMode`)? */
async function asksFirst(
  db: DbHandle,
  agentMetadata: AgentMetadata | null
): Promise<boolean> {
  const posture = agentMetadata?.governancePosture ?? null;
  if (posture === "ask-first") return true;
  if (posture !== null || agentMetadata?.writesRequireProposal !== true) {
    return false;
  }
  return (
    resolveAgentWriteMode({
      posture,
      podDefaultEnabled: (await readReversibleDefault(db)).enabled,
      writesRequireProposal: true,
    }) === "ask-first"
  );
}

/** The resolver's per-principal input: the proven F2 answer rides along. */
type PrincipalInput = ResolveAgentGovernanceInput & {
  ownSessionBookkeeping?: () => Promise<boolean>;
  /**
   * The one-limit fold's stamp, read ONCE per decision and shared by both
   * passes (`readAgentLimit` would otherwise read it per pass).
   */
  agentLimitMark?: () => Promise<AgentLimitFoldMark | null>;
  /** This pass judges the agent's computer (the engine's `hostPass`). */
  hostPass?: boolean;
  /** On the computer pass: the acting agent it stands in for. */
  proofAgentUserId?: string;
};

/**
 * The acting principal as the ladder reads it: `null` when it is not an agent
 * user. `hostUserId` is the computer it runs on (never itself). Shared by
 * `resolveForPrincipal` and {@link resolveEffectiveAgentVerdicts}.
 */
async function loadAgentPrincipal(
  db: DbHandle,
  agentUserId: string,
  agentLimitMark?: () => Promise<AgentLimitFoldMark | null>
): Promise<{
  agentMetadata: AgentMetadata | null;
  hostUserId: string | null;
  /** Rung 1's ONE limit: its key grant, else its capabilities (`readAgentLimit`). */
  limit: AgentLimit;
} | null> {
  const [agentUser] = await db
    .select({
      userType: users.userType,
      agentMetadata: users.agentMetadata,
      hostUserId: users.hostUserId,
    })
    .from(users)
    .where(eq(users.id, agentUserId))
    .limit(1);
  if (agentUser?.userType !== "agent") return null;
  const agentMetadata = agentUser.agentMetadata as AgentMetadata | null;
  return {
    agentMetadata,
    limit: await readAgentLimit(
      db,
      agentUserId,
      agentMetadata,
      agentLimitMark ? await agentLimitMark() : undefined
    ),
    hostUserId:
      agentUser.hostUserId && agentUser.hostUserId !== agentUserId
        ? agentUser.hostUserId
        : null,
  };
}

/** The space as the ladder reads it; `undefined` at pod scope or when absent. */
async function loadGovernedWorkspace(
  db: DbHandle,
  workspaceId: string | null | undefined
): Promise<
  | { settings: WorkspaceSettings | undefined; workspaceType: string | null }
  | undefined
> {
  if (!workspaceId) return undefined;
  const [ws] = await db
    .select({
      settings: workspaces.settings,
      workspaceType: workspaces.workspaceType,
    })
    .from(workspaces)
    .where(eq(workspaces.id, workspaceId))
    .limit(1);
  return ws
    ? {
        settings: ws.settings as WorkspaceSettings | undefined,
        workspaceType: ws.workspaceType,
      }
    : undefined;
}

/** Rung 3's fact: the agent owns this space (its linked agent workspace). */
function ownsWorkspace(
  ws:
    | { settings: WorkspaceSettings | undefined; workspaceType: string | null }
    | undefined,
  agentUserId: string
): boolean {
  return (
    ws?.workspaceType === "agent" && ws.settings?.linkedAgentId === agentUserId
  );
}

async function resolveForPrincipal(input: PrincipalInput): Promise<{
  resolution: AgentGovernanceResolution;
  hostUserId: string | null;
}> {
  const { db, agentUserId, workspaceId, subjectType, action } = input;

  // (b) Confirm the actor is an agent user (defence-in-depth) + load metadata.
  const principal = await loadAgentPrincipal(
    db,
    agentUserId,
    input.agentLimitMark
  );
  if (!principal) {
    return { resolution: { decision: "not-agent" }, hostUserId: null };
  }
  const { hostUserId, agentMetadata, limit } = principal;

  // (c) Load workspace settings + compute agent-owned-workspace. At pod scope
  // (no workspace) there is no override source; both fall back to absent.
  const ws = await loadGovernedWorkspace(db, workspaceId);
  const isAgentOwnedWorkspace = ownsWorkspace(ws, agentUserId);

  // (c.5) Rung 2.8's I/O half — resolve the governance_rules store's verdict
  // for this (principal, scope, target) tuple. Pure query; the engine
  // (decideAgentPolicy) stays I/O-free and just consumes the resolved
  // "auto" | "propose" | undefined.
  //
  // ONE-STORE (Phase B): `includeAgentPrincipal` mirrors
  // `preferAgentMetadataAutoApproveFor` exactly — the chat door (`true`)
  // consults BOTH agent-scoped and workspace-scoped rules (agent's own
  // backfilled list can win, same precedence its old inline
  // `agentMetadata?.autoApproveFor ?? explicitAutoApproveFor` gave it);
  // the automation door (`false`) never did consult the agent's own
  // autoApproveFor, so it must not start matching a rule BACKFILLED from
  // that same per-agent JSONB list either — only "any"-principal
  // (workspace-authored) rules are eligible for it.
  // Text tiers (b): a human-owned entity's body is ruled on the entity lane —
  // the store is queried on the SAME key the engine's lists use.
  const lane = await resolveGovernanceLane({
    db,
    subjectType,
    action,
    subjectDocumentId: input.subjectDocumentId,
  });
  const judgedRule = await resolveGovernanceRule({
    db,
    agentUserId,
    workspaceId,
    subjectType: lane.subjectType,
    action: lane.action,
    profileSlug: input.subjectProfileSlug,
    // An entity write whose payload names no kind (an update that does not
    // change it): its rules are matched on the entity's stored kind.
    storedProfileSlug:
      subjectType === "entity" &&
      !input.subjectProfileSlug &&
      input.subjectEntityId
        ? () => storedEntityKind(db, input.subjectEntityId!)
        : undefined,
    includeAgentPrincipal: input.preferAgentMetadataAutoApproveFor,
    ownWorkOrganise: input.ownWorkOrganise,
    ruleSubject: input.ruleSubject,
    orchestratorOf: await orchestratorProofFor(input, agentMetadata),
  });
  const doorRule = input.alsoRuledAs
    ? await resolveGovernanceRule({
        db,
        agentUserId,
        workspaceId,
        ...input.alsoRuledAs,
        includeAgentPrincipal: input.preferAgentMetadataAutoApproveFor,
      })
    : undefined;
  const ruleMatch =
    doorRule &&
    verdictStrictness(doorRule.verdict) >
      verdictStrictness(judgedRule?.verdict ?? "auto")
      ? doorRule
      : judgedRule;

  // (c.55) Rungs 2.08 / 2.09's I/O half: is this write's floor family
  // switched on (its pod class row)? Read only for a write in a family.
  const floorsYield = await readFloorsYield(db, `${subjectType}.${action}`);

  // (c.56) The confused-deputy force, lifted for an internal write on an
  // optimistic pod (`setOffFollowsPod`). Read only for such a write.
  const liftSetOffForce =
    input.setOffFollowsPod === true &&
    input.setOffAutomation === true &&
    input.forcePropose === true &&
    isInternalClassWrite(`${subjectType}.${action}`) &&
    (await readPodInternalDefault(db)).enabled;

  // (c.6) Rung 2.55's I/O half — resolve the acting channel's instruction-
  // provenance ORIGIN TRUST. Pure query; the engine consumes the resolved
  // "trusted" | "untrusted" | undefined. No channelId → no channel read → no-op.
  const originTrust = await resolveOriginTrust({
    db,
    channelId: input.channelId,
    userId: input.userId,
    workspaceId,
  });

  // (d) Agent governance policy — SINGLE SOURCE OF TRUTH in
  // @synap/governance-policy. Absent optional inputs (the automation door omits
  // channel/profile/uo/forcePropose) read as `undefined`, so every door's
  // verdict is derived from the same pure engine regardless of which optional
  // inputs it supplies.
  //
  // ONE-STORE (Phase B): no `autoApproveFor` list is passed — rung 2.8
  // (`governanceRuleVerdict` above, backed by `governance_rules`) is the ONLY
  // additive auto-approve signal above the DEFAULT_AUTO_APPROVE code floor
  // (rung 8). For a pod that ran the Phase B backfill, every JSONB entry has an
  // equivalent ACTIVE row, so rung 2.8 resolves the verdict the JSONB list
  // used to give.
  const subjectKind = await capabilityKind({
    db,
    subjectType,
    capabilities: limit.permissions,
    subjectProfileSlug: input.subjectProfileSlug,
    subjectEntityId: input.subjectEntityId,
  });
  const basePolicyInput = {
    subjectType,
    action,
    // Rung 1: the agent's ONE limit — its key grant (decision 5), its stored
    // capabilities only where `readAgentLimit` says so.
    agentCapabilities: limit.permissions,
    subjectKind,
    subjectKinds: input.subjectKinds,
    writesRequireProposal: agentMetadata?.writesRequireProposal === true,
    isAgentOwnedWorkspace,
    channelCapabilities: input.channelCapabilities,
    subjectProfileSlug: input.subjectProfileSlug,
    subjectUoValidated: input.subjectUoValidated,
    forcePropose: liftSetOffForce ? false : input.forcePropose,
    forcedForMemberReason: input.forcedForMemberReason,
    setOffAutomation: liftSetOffForce ? false : input.setOffAutomation,
    criteriaChange: input.criteriaChange,
    possibleDuplicate: input.possibleDuplicate,
    lifecycleMove: input.lifecycleMove,
    podAdminSchemaChange: input.podAdminSchemaChange,
    agentHtmlPage: input.agentHtmlPage,
    floorsYield,
    governanceRuleVerdict: ruleMatch?.verdict,
    governanceRuleId: ruleMatch?.ruleId,
    governanceRuleNamesWrite: ruleMatch?.namesWrite,
    ownWorkOrganise: input.ownWorkOrganise,
    governanceRuleIsOwnOrganise:
      ruleMatch?.matchedPattern === OWN_ORGANISE_CLASS_PATTERN,
    heldAsDraft: input.heldAsDraft,
    heldBeforeAnyEffect: input.heldBeforeAnyEffect,
    originTrust,
    bodyOfHumanOwnedEntity: lane.bodyOfHumanOwnedEntity,
    hostPass: input.hostPass,
  };

  let decision = decideAgentPolicy(basePolicyInput);

  // (d.5) Rung 2.56's I/O half — daily write ceiling. LAZY BY DESIGN: we only
  // count the agent's writes (and resolve the limit) when the base verdict would
  // otherwise be `execute` — no count query at all for a write that is already
  // proposing/denying (the common tightened case), and the count is the one
  // signal that must be fresh the instant a would-be-auto write is decided.
  // Over the limit → inject `ceilingVerdict: "propose"` and re-run the pure
  // engine, which tightens execute→propose at rung 2.56. Re-running keeps the
  // rung the single decision site (no verdict is synthesised here). The replay
  // of a held-writes pack a person approved is not counted: the person already
  // answered the ceiling for those writes.
  // No ceiling row for this agent ⇒ no limit (the default, opt-in axis): the
  // count is not even taken.
  if (
    decision.verdict === "execute" &&
    !getHeldWritesApprovedBy() &&
    !(await input.ownSessionBookkeeping?.())
  ) {
    const limit = await resolveDailyWriteCeiling({
      db,
      agentUserId,
      workspaceId,
    });
    if (
      limit !== null &&
      (await countAgentWritesTodayUtc(db, agentUserId)) >= limit
    ) {
      decision = decideAgentPolicy({
        ...basePolicyInput,
        ceilingVerdict: "propose",
      });
    }
  }

  // (e) Verdict → plain resolution. All side effects stay with the caller.
  if (decision.verdict === "deny") {
    return {
      resolution: {
        decision: "deny",
        reason: decision.reason,
        ...(decision.reasonCode ? { reasonCode: decision.reasonCode } : {}),
        ...(decision.missingPermission
          ? { missingPermission: decision.missingPermission }
          : {}),
      },
      hostUserId,
    };
  }
  if (decision.verdict === "propose") {
    // `reasonCode` is the STRUCTURED companion to `reason` — the PROPOSE_REASON
    // KEY the pure engine stamped (undefined for the plain default-propose case).
    // Carried out so the chat door can persist it on the proposal row and the
    // review UI can branch on it (e.g. force-propose "why this needs you").
    return {
      resolution: {
        decision: "propose",
        reason: decision.reason,
        reasonCode: decision.reasonCode,
        // Set by the engine only when a `propose` rule at 2.8 decided.
        ...(decision.governanceRuleId
          ? { governanceRuleId: decision.governanceRuleId }
          : {}),
      },
      hostUserId,
    };
  }
  // `explicitAutoApproveFor` now carries the MATCHED RULE pattern (one-store),
  // not the raw JSONB list — the chat door's audit stamp
  // (`findMatchingPattern(eventKey, gov.explicitAutoApproveFor ?? DEFAULT_AUTO_APPROVE)`)
  // still resolves correctly: a rule match yields its own pattern; no match
  // (execute came from rung 3 ownership or rung 8 default) yields `undefined`,
  // which the caller already falls back to DEFAULT_AUTO_APPROVE for.
  return {
    resolution: {
      decision: "execute",
      explicitAutoApproveFor: ruleMatch
        ? [ruleMatch.matchedPattern]
        : undefined,
      // Set by the engine only when rung 2.8 decided — never inferred from a
      // match alone, since a rung above it may have been the one that executed.
      ...(decision.governanceRuleId
        ? { governanceRuleId: decision.governanceRuleId }
        : {}),
      ...(decision.governanceRuleId &&
      decision.governanceRuleId === ruleMatch?.ruleId &&
      ruleMatch.namesSubject
        ? { namesSubject: true as const }
        : {}),
    },
    hostUserId,
  };
}

/** One key's verdict in the effective view. */
export type EffectiveAgentVerdict = "auto" | "propose" | "deny";

/** A rule row as the effective view's caller reads it (the lens's rows). */
export interface EffectiveRuleRow {
  principalKind: "agent" | "any" | "class";
  /** Pod-wide or this space's (a pod class row is pod-wide). */
  scopeKind: "pod" | "workspace";
  targetKind: "action" | "profile" | "capability" | "connection";
  targetPattern: string;
  targetSubjectId: string | null;
  verdict: GovernanceRuleVerdict;
}

export interface ResolveEffectiveAgentVerdictsInput {
  db: DbHandle;
  workspaceId?: string | null;
  /**
   * The agent whose verdicts to read (the chat door: its own and its class's
   * rules count, its flags and its computer too). Absent: EVERY AI AGENT that
   * has no rule, flag, space or computer of its own (only `principal_kind =
   * 'any'` rows).
   */
  agentUserId?: string | null;
  /**
   * The keys to judge, given the rule rows of the lens (so a caller can judge
   * every key a rule names without reading the rules again). Full event keys
   * (`entity.create`).
   */
  eventKeys: (rules: readonly EffectiveRuleRow[]) => readonly string[];
  /**
   * `agentUserId` IS the person's current orchestrator (the api's
   * `orchestratorProof`): their "my orchestrator may hand work without
   * asking" row for this space counts for its hand-off, as at the gate.
   */
  orchestratorOf?: OrchestratorProof | null;
}

/**
 * The verdict the ladder gives each key for a write that carries no per-write
 * fact (no kind, subject, channel, lifecycle move, forced review or batch):
 * the effective view `synap_governance` shows. The SAME engine
 * (`decideAgentPolicy`), the SAME rule read and ranking as the gate
 * (`selectGovernanceRuleCandidates`, `rankGovernanceRuleCandidates`), the
 * same principal and space loaders as `resolveForPrincipal`, the pod's floor
 * switches and the host step (the stricter of the agent and its computer).
 * One read of each for every key.
 *
 * NOT SEEN, by construction: the daily write ceiling (a count that moves with
 * each write), a rule narrowed to a kind or naming one object, a document
 * body's entity lane, an untrusted channel. A preview of ONE write with those
 * facts is {@link dryRunAgentGovernanceDecision}; the two agree on every key
 * with no such fact (`effective-agent-verdicts.pglite.test.ts`).
 */
export async function resolveEffectiveAgentVerdicts(
  input: ResolveEffectiveAgentVerdictsInput
): Promise<{
  verdicts: Map<string, EffectiveAgentVerdict>;
  /** Whose lens was read: the agent asked for, or null (every AI agent) when none was asked for or it is not an agent. */
  agentUserId: string | null;
  /** The rule rows of that lens (pod and this space, active). */
  rules: readonly EffectiveRuleRow[];
  /** The space's settings, read once for the caller. */
  settings: WorkspaceSettings | undefined;
}> {
  const { db, workspaceId } = input;

  // One principal's pass, as `resolveForPrincipal` builds it for a write with
  // no per-write facts; `null` when it is not an agent.
  type Pass = {
    principalId: string | null;
    agentMetadata: AgentMetadata | null;
    /** Rung 1's limit list (`readAgentLimit`); undefined = not an agent. */
    limit: readonly string[] | null | undefined;
    hostUserId: string | null;
    candidates: GovernanceRuleCandidate[];
  };
  // The one-limit fold's stamp: read once for both passes.
  let agentLimitMark: Promise<AgentLimitFoldMark | null> | undefined;
  const readMark = () => (agentLimitMark ??= readAgentLimitFold(db));
  const loadPass = async (
    principalId: string | null,
    hostPass = false
  ): Promise<Pass | null> => {
    const principal = principalId
      ? await loadAgentPrincipal(db, principalId, readMark)
      : null;
    if (principalId && !principal) return null;
    // The orchestrator row counts for THIS pass as it does at the gate
    // (`orchestratorProofFor`).
    const orchestratorOf = await passOrchestratorProof({
      db,
      proof: input.orchestratorOf ?? null,
      hostPass,
      judgedAgentUserId: principalId,
      actingAgentUserId: input.agentUserId,
      agentMetadata: principal?.agentMetadata ?? null,
    });
    const candidates = await selectGovernanceRuleCandidates(db, {
      agentUserId: principalId,
      includeAgentPrincipal: true,
      workspaceId,
      orchestratorOf,
    });
    return {
      principalId,
      agentMetadata: principal?.agentMetadata ?? null,
      limit: principal?.limit.permissions,
      hostUserId: principal?.hostUserId ?? null,
      candidates,
    };
  };

  const [ws, floorsYield, asAgent] = await Promise.all([
    loadGovernedWorkspace(db, workspaceId),
    readPodFloorsYield(db),
    input.agentUserId ? loadPass(input.agentUserId) : null,
  ]);
  const own = asAgent ?? (await loadPass(null))!;
  const host = own.hostUserId ? await loadPass(own.hostUserId, true) : null;
  const eventKeys = input.eventKeys(own.candidates);

  const judge = (pass: Pass, hostPass: boolean) => {
    const verdicts = new Map<string, EffectiveAgentVerdict>();
    for (const key of eventKeys) {
      const { subjectType, action } = splitGovernanceEventKey(null, key);
      const ruleMatch = rankGovernanceRuleCandidates(pass.candidates, {
        eventKey: `${subjectType}.${action}`,
        // Every lens is an attributed agent's: the `@reversible` default
        // applies to it (an anonymous write is not an agent's view).
        attributed: true,
        includeAgentPrincipal: true,
        organise: false,
        profileSlug: null,
      });
      const decision = decideAgentPolicy({
        subjectType,
        action,
        agentCapabilities: pass.limit,
        writesRequireProposal:
          pass.agentMetadata?.writesRequireProposal === true,
        isAgentOwnedWorkspace:
          !!pass.principalId && ownsWorkspace(ws, pass.principalId),
        floorsYield,
        governanceRuleVerdict: ruleMatch?.verdict,
        governanceRuleId: ruleMatch?.ruleId,
        governanceRuleNamesWrite: ruleMatch?.namesWrite,
        governanceRuleIsOwnOrganise:
          ruleMatch?.matchedPattern === OWN_ORGANISE_CLASS_PATTERN,
        hostPass,
      });
      verdicts.set(
        key,
        decision.verdict === "execute" ? "auto" : decision.verdict
      );
    }
    return verdicts;
  };

  const ownVerdicts = judge(own, false);
  const hostVerdicts = host ? judge(host, true) : null;
  // The host step: the stricter of the agent and its computer, per key.
  const verdicts = new Map<string, EffectiveAgentVerdict>();
  for (const [key, verdict] of ownVerdicts) {
    const hostVerdict = hostVerdicts?.get(key) ?? verdict;
    verdicts.set(
      key,
      verdictStrictness(hostVerdict) > verdictStrictness(verdict)
        ? hostVerdict
        : verdict
    );
  }
  return {
    verdicts,
    agentUserId: asAgent ? input.agentUserId! : null,
    rules: own.candidates,
    settings: ws?.settings,
  };
}

// ---------------------------------------------------------------------------
// Dry-run entry point (AI Teaching Substrate — governance dry-run)
// ---------------------------------------------------------------------------

/** Which door is asking — controls the ONE input that differs between them. */
export type GovernanceDoor = "chat" | "automation";

export interface DryRunAgentGovernanceInput {
  db: DbHandle;
  userId?: string | null;
  agentUserId: string;
  workspaceId?: string | null;
  /**
   * The write's subject (`entity`, `document`, …). ABSENT (or empty) means
   * `action` is the FULL event key a real write resolves under
   * (`entity.create`, `entity.renderer.set`) — the shape every preview UI
   * holds, because the action catalogue (`governanceRules.platformDefaults`)
   * and rule patterns are event keys. {@link splitGovernanceEventKey} turns it
   * back into the `(subjectType, action)` pair the gates pass, so the preview
   * resolves the SAME `${subjectType}.${action}` key as the real write.
   */
  subjectType?: string | null;
  action: string;
  profileSlug?: string | null;
  door: GovernanceDoor;
  /**
   * The acting channel id, when previewing the verdict for a specific channel
   * context — threaded to rung 2.55's origin-trust resolver so the witness
   * reflects that channel's posture (external/bridge → untrusted → propose).
   * Absent → no channel context → rung 2.55 no-ops (the "any channel" preview).
   */
  channelId?: string | null;
  /**
   * `agentUserId` IS the person's current orchestrator (the api's
   * `orchestratorProof`): the preview of its hand-off reads the person's
   * "my orchestrator may hand work without asking" row, as the gate does.
   */
  orchestratorOf?: OrchestratorProof | null;
}

/**
 * A `(subjectType, action, profileSlug?)` write "would this auto-apply or
 * propose?" preview — the pure query behind the brief composer's governance
 * verdict and the `GET /workspaces/:id/governance` dry-run query params.
 *
 * SIDE-EFFECT FREE: reuses `resolveAgentGovernanceDecision`/`decideAgentPolicy`
 * (both pure) and MUST NEVER reach `createProposal` or insert anything — it
 * only reads the agent + workspace rows and returns a verdict. Never call
 * this from a real write path; it exists purely for teaching/preview UIs.
 *
 * `door` maps 1:1 to `preferAgentMetadataAutoApproveFor` — the ONE
 * `decideAgentPolicy` input that differs between the two real gates:
 *   - "chat"       → true  (permission-check.ts:708, the chat-AI write path —
 *                    the agent's own `agentMetadata.autoApproveFor` wins,
 *                    falling back to the workspace override)
 *   - "automation" → false (packages/jobs/src/utils/automation-governance.ts:151,
 *                    the automation write path — only the workspace override
 *                    is consulted)
 * `subjectUoValidated` / `channelCapabilities` / `forcePropose` are
 * deliberately omitted here: the dry-run previews the BASE verdict for a
 * subject kind, not a specific in-flight write's per-instance signals (a real
 * `user_observation` write, a channel-scoped write, or a forced proposal
 * still resolve through the real gates at execution time).
 */
export async function dryRunAgentGovernanceDecision(
  rawInput: DryRunAgentGovernanceInput
): Promise<{
  outcome: "auto" | "propose" | "deny";
  rung: string;
  reason: string;
  /**
   * The `governance_rules` row that WON rung 2.8's specificity contest for this
   * tuple, if any — so the editor can chip→open the exact rule. `null` when no
   * rule matched (the outcome came from a floor, ownership, or the default
   * whitelist). NOTE: a floor (ADMIN/DESTRUCTIVE/forcePropose) can still force
   * `outcome: "propose"` even when an "auto" rule matched here — `outcome`
   * remains the honest final verdict; `winningRule` is only "which rule the
   * store resolved at rung 2.8", read the `reason` for whether a floor overrode.
   */
  winningRule: {
    ruleId: string;
    verdict: GovernanceRuleVerdict;
    matchedPattern: string;
  } | null;
  /**
   * Which pass of the host step decided (an agent on a computer is judged as
   * itself and as its computer; the stricter wins). `winningRule` is the rule
   * of THAT pass. Absent for an agent that runs on no computer.
   */
  decidedBy?: GovernanceDecidedBy;
}> {
  // ONE key: a bare event key (no subjectType) is split back into the pair
  // the real gates pass. Before this, a preview sent `action:"entity.create"`
  // with no subject and resolved the key `.entity.create` — which no rule,
  // floor or whitelist ever matches — so every preview fell through to
  // "Requires proposal · rung default" while the real write auto-applied.
  const input = {
    ...rawInput,
    ...splitGovernanceEventKey(rawInput.subjectType, rawInput.action),
  };
  const resolution = await resolveAgentGovernanceDecision({
    db: input.db,
    agentUserId: input.agentUserId,
    workspaceId: input.workspaceId,
    subjectType: input.subjectType,
    action: input.action,
    subjectProfileSlug: input.profileSlug,
    // Thread the channel + human owner so rung 2.55 (origin-trust posture) and
    // its config_settings pod-wide owner floor resolve for real in the preview
    // — the resolver already forwards both to `resolveOriginTrust`; the dry-run
    // used to drop them, silently omitting channel posture from the witness.
    channelId: input.channelId,
    userId: input.userId,
    preferAgentMetadataAutoApproveFor: input.door === "chat",
    ...(input.orchestratorOf ? { orchestratorOf: input.orchestratorOf } : {}),
  });

  // Side-effect-free re-read of ONLY rung 2.8 (the same store enforcement uses,
  // same principal eligibility as the resolution above) to name the winning
  // rule for the editor. Not consulted for the outcome — that stays the full
  // ladder's verdict from `resolveAgentGovernanceDecision`. Read for the pass
  // that DECIDED: when the agent's computer was stricter, its rule is the one
  // that made the write ask, never the agent's own `auto`.
  const decidedBy =
    resolution.decision === "not-agent" ? undefined : resolution.decidedBy;
  const ruleMatch = await resolveGovernanceRule({
    db: input.db,
    agentUserId:
      decidedBy?.principal === "computer"
        ? decidedBy.computerUserId
        : input.agentUserId,
    workspaceId: input.workspaceId,
    subjectType: input.subjectType,
    action: input.action,
    profileSlug: input.profileSlug,
    includeAgentPrincipal: input.door === "chat",
    // The agent's own pass may read the orchestrator row (its proof names
    // it); the computer's re-read never names it as the computer's rule.
    ...(input.orchestratorOf && decidedBy?.principal !== "computer"
      ? { orchestratorOf: input.orchestratorOf }
      : {}),
  });
  const winningRule = ruleMatch
    ? {
        ruleId: ruleMatch.ruleId,
        verdict: ruleMatch.verdict,
        matchedPattern: ruleMatch.matchedPattern,
      }
    : null;

  switch (resolution.decision) {
    case "not-agent":
      // Not an agent user — the real gates fall through to the legacy
      // AI-source / direct-user path, which always executes/grants. The
      // dry-run has no agent policy to preview here, so it reports "auto"
      // with that reasoning rather than fabricating a ladder rung.
      return {
        outcome: "auto",
        rung: "not-agent",
        reason:
          "The acting user is not an agent — the agent governance ladder does not apply.",
        winningRule,
        ...(decidedBy ? { decidedBy } : {}),
      };
    case "deny":
      return {
        outcome: "deny",
        // A person's "Never" (rung 1.5) or the CBAC allowlist (rung 1).
        rung:
          resolution.reasonCode === DENIED_BY_RULE
            ? "denied-by-rule"
            : "cbac-capability-allowlist",
        reason: resolution.reason,
        winningRule,
        ...(decidedBy ? { decidedBy } : {}),
      };
    case "propose":
      return {
        outcome: "propose",
        rung: resolution.reason ? reasonToRung(resolution.reason) : "default",
        reason: resolution.reason ?? "No auto-approve rule matched.",
        winningRule,
        ...(decidedBy ? { decidedBy } : {}),
      };
    case "execute":
      // Rung 2.8 decided: name the rule, not the retired JSONB list (the
      // resolver reports a rule win as `explicitAutoApproveFor:[pattern]` for
      // back-compat, which used to read as "the workspace's autoApproveFor").
      if (resolution.governanceRuleId) {
        return {
          outcome: "auto",
          rung: "governance-rule",
          reason: `Matched governance rule "${resolution.explicitAutoApproveFor?.[0] ?? winningRule?.matchedPattern ?? ""}".`,
          winningRule,
          ...(decidedBy ? { decidedBy } : {}),
        };
      }
      return {
        outcome: "auto",
        rung: resolution.explicitAutoApproveFor
          ? "workspace-auto-approve-for"
          : "default-auto-approve",
        reason: resolution.explicitAutoApproveFor
          ? `Matched the workspace's explicit autoApproveFor list.`
          : "Matched the default auto-approve whitelist (or agent/workspace ownership).",
        winningRule,
        ...(decidedBy ? { decidedBy } : {}),
      };
  }
}

/**
 * `(subjectType?, action)` → the pair a real gate resolves. With a subject,
 * returned as-is. Without one, `action` is a full event key and splits at the
 * FIRST dot — subjects never contain a dot, actions may (`renderer.set`), so
 * `entity.renderer.set` → `("entity", "renderer.set")`. The resolver re-joins
 * them as `${subjectType}.${action}`, so the round-trip is the identity on the
 * key. A dot-less action with no subject stays `("", action)` (fail-closed:
 * it matches nothing, exactly as before).
 */
export function splitGovernanceEventKey(
  subjectType: string | null | undefined,
  action: string
): { subjectType: string; action: string } {
  if (subjectType) return { subjectType, action };
  const dot = action.indexOf(".");
  if (dot <= 0) return { subjectType: "", action };
  return { subjectType: action.slice(0, dot), action: action.slice(dot + 1) };
}

/**
 * Map a `decideAgentPolicy` propose-reason string back to the ladder rung
 * name that produced it — for the dry-run verdict's `rung` field only (a
 * human-readable "which one" companion; never consulted by real gates).
 */
/**
 * The engine's propose reason → the rung token the dry-run names. EVERY
 * `PROPOSE_REASON` has its own token (the matrix's "Decided by" words are keyed
 * by them, `GOVERNANCE_RUNGS` in `@synap-core/types/agent-matrix`); `default`
 * is only "no reason given" (rung 9). Pinned by
 * `resolve-agent-governance-decision.rungs.test.ts`, which derives the reason
 * set from `PROPOSE_REASON` itself.
 */
export function reasonToRung(reason: string): string {
  switch (reason) {
    case PROPOSE_REASON.HUMAN_GATE:
      return "human-gate";
    case PROPOSE_REASON.ARBITRARY_EXECUTION:
      return "arbitrary-execution";
    case PROPOSE_REASON.HUMAN_ONLY_STATUS:
      return "human-only-status";
    case PROPOSE_REASON.LIFECYCLE_TERMINAL:
      return "lifecycle-terminal";
    case PROPOSE_REASON.BORN_FINAL:
      return "born-final";
    case PROPOSE_REASON.LIFECYCLE_REOPEN:
      return "lifecycle-reopen";
    case PROPOSE_REASON.REOPENS_FINISHED:
      return "reopens-finished";
    case PROPOSE_REASON.ADMIN:
      return "admin-actions";
    case PROPOSE_REASON.SCOPE_IDENTITY_CHANGE:
      return "force-propose";
    case PROPOSE_REASON.HOME_SPACE_CHANGE:
      return "home-space-change";
    case PROPOSE_REASON.PROJECT_FILING:
      return "project-filing";
    case PROPOSE_REASON.AGENT_SET_OFF_AUTOMATION:
      return "agent-set-off-automation";
    case PROPOSE_REASON.WITHDRAWS_PERSONS_ASK:
      return "withdraws-persons-ask";
    case PROPOSE_REASON.SESSION_ASKS_FIRST:
      return "session-asks-first";
    case PROPOSE_REASON.RELEASES_BLOCKER_NOT_ITS_OWN:
      return "releases-blocker-not-its-own";
    case PROPOSE_REASON.WHOLE_REWRITE:
      return "whole-rewrite";
    case PROPOSE_REASON.PAGE_CODE_CHANGE:
      return "page-code";
    case PROPOSE_REASON.APPROVED_SKILL_EDIT:
      return "approved-skill-edit";
    case PROPOSE_REASON.CRITERIA_CHANGE:
      return "criteria-change";
    case PROPOSE_REASON.POSSIBLE_DUPLICATE:
      return "possible-duplicate";
    case PROPOSE_REASON.POD_ADMIN_SCHEMA_CHANGE:
      return "pod-admin-schema-change";
    case PROPOSE_REASON.AGENT_SCHEMA_DEFINITION:
      return "agent-schema-definition";
    case PROPOSE_REASON.AGENT_STRUCTURE_WRITE:
      return "agent-structure-write";
    case PROPOSE_REASON.DESTRUCTIVE_HARD_FLOOR:
      return "destructive-actions-hard-floor";
    case PROPOSE_REASON.IRREVERSIBLE_ACT:
      return "irreversible-act";
    case PROPOSE_REASON.USER_OBSERVATION_INFERENCE:
      return "user-observation-inference";
    case PROPOSE_REASON.CAPABILITY_PROPOSE:
      return "per-capability-governance";
    case PROPOSE_REASON.AGENT_OWNED_DESTRUCTIVE:
      return "agent-owned-workspace-destructive";
    case PROPOSE_REASON.WRITES_REQUIRE_PROPOSAL:
      return "writes-require-proposal";
    case PROPOSE_REASON.CHANNEL_PROPOSE:
      return "per-channel-capability-gate";
    case PROPOSE_REASON.UNTRUSTED_ORIGIN:
      return "untrusted-origin";
    case PROPOSE_REASON.DAILY_WRITE_CEILING:
      return "daily-write-ceiling";
    case PROPOSE_REASON.GOVERNANCE_RULE:
      return "governance-rule";
    case PROPOSE_REASON.HOST_ASKS_FIRST:
      return "host-asks-first";
    default:
      return "default";
  }
}

// The read-through snapshot the matrix feeds this resolver (one ladder).
export { createReadSnapshot, type ReadSnapshotStats } from "./read-snapshot.js";
