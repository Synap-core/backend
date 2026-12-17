/**
 * Governance Rules — the ONE store for agent/pod auto-approve policy
 * (Governance Convergence Plan, Phase A).
 *
 * A rule says: for this principal (a specific agent, or "any"), in this
 * scope (a workspace, or pod-wide), targeting this action/profile/capability
 * pattern — auto-execute, route to a proposal, or refuse it. `deny` (0381,
 * founder decision G3, 30 Oct 2026) is a person's "Never": from then on the
 * pod refuses that write with the typed reason `DENIED_BY_RULE`. It can only
 * tighten, so it is the one verdict that ranks ABOVE the floors (a floor
 * proposes; "Never" refuses).
 *
 * Resolution (rung 2.8, `resolveGovernanceRule` in
 * utils/resolve-agent-governance-decision.ts, wired into the engine and the
 * capability gate) ranks matching rows by specificity — agent > class > any,
 * workspace > pod, exact action > profile or tool > glob > `*` — and takes
 * the top-ranked active row — except that a row an agent POSTURE wrote
 * (`posture` set, 0536) never outranks a matching `deny`. For a tool run (target `capability`) it is the
 * ONLY answer to "may this run without asking?" (decision D2, 0435): a grant
 * means only "may use".
 */

import {
  pgTable,
  pgEnum,
  uuid,
  text,
  integer,
  timestamp,
  index,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";

/**
 * `class` (0320): every agent of one CLASS — today only `machine` ("for all
 * computers"), named in `principal_class`. Ranked between a specific agent and
 * `any`: agent=2 > class=1 > any=0, the same in governance_ceilings.
 */
export const governancePrincipalEnum = pgEnum("governance_principal", [
  "agent",
  "any",
  "class",
]);
export const GOVERNANCE_PRINCIPALS = governancePrincipalEnum.enumValues;
export type GovernancePrincipal = (typeof GOVERNANCE_PRINCIPALS)[number];

/**
 * The classes a `class` principal may name (`principal_class`) through the
 * generic doors, matched against the acting agent's `users.agent_type`.
 */
export const GOVERNANCE_PRINCIPAL_CLASSES = ["machine"] as const;
export type GovernancePrincipalClass =
  (typeof GOVERNANCE_PRINCIPAL_CLASSES)[number];

/**
 * "My orchestrator may hand work without asking" (founder decision 3,
 * orchestration plan 50e1ee8e W0): ONE row per person and space,
 * `principal_kind 'class'`, `principal_class 'orchestrator'`,
 * `principal_owner_id` = the person, scope `workspace`, target the exact
 * action {@link ORCHESTRATOR_HAND_OFF_EVENT_KEY}, verdict `auto`. Written
 * only by the person's door (`governanceRules.setOrchestratorHandOff`).
 *
 * NEVER matched by `users.agent_type`: the person's own Synap AI has
 * agent_type "orchestrator" (`personal-agent-user.ts`), so an agent_type
 * match would let this row cover every write of every Synap AI. It is
 * eligible only when the hand-off door PROVED, at decision time, that the
 * acting agent is the person's current orchestrator (`OrchestratorProof`).
 */
export const ORCHESTRATOR_PRINCIPAL_CLASS = "orchestrator" as const;

/** The one write the orchestrator row covers: an agent handing a session to another agent. */
export const ORCHESTRATOR_HAND_OFF_EVENT_KEY =
  "focus_session.assign_agent" as const;

export const governanceScopeEnum = pgEnum("governance_scope", [
  "workspace",
  "pod",
]);
export const GOVERNANCE_SCOPES = governanceScopeEnum.enumValues;
export type GovernanceScope = (typeof GOVERNANCE_SCOPES)[number];

// `connection` (0260): target_pattern = the `secrets` connection row id. Resolved
// ONLY by `resolveConnectionSyncDecision` (utils/connection-governance.ts) for
// sync writes; the rung-2.8 agent resolver never matches it.
export const governanceTargetEnum = pgEnum("governance_target", [
  "action",
  "profile",
  "capability",
  "connection",
]);
export const GOVERNANCE_TARGETS = governanceTargetEnum.enumValues;
export type GovernanceTarget = (typeof GOVERNANCE_TARGETS)[number];

/**
 * 'auto' widens the door (auto-execute), 'propose' keeps it reviewable,
 * 'deny' (0381) closes it: a person's stored "Never". A rule can never widen a
 * floor; a `deny` only ever refuses more.
 */
export const governanceVerdictEnum = pgEnum("governance_verdict", [
  "auto",
  "propose",
  "deny",
]);
export const GOVERNANCE_VERDICTS = governanceVerdictEnum.enumValues;
export type GovernanceVerdict = (typeof GOVERNANCE_VERDICTS)[number];

export const governanceRules = pgTable(
  "governance_rules",
  {
    id: uuid("id").defaultRandom().primaryKey(),

    principalKind: governancePrincipalEnum("principal_kind").notNull(),
    // Set when principalKind = 'agent'.
    agentUserId: text("agent_user_id"),
    // Set when principalKind = 'class' (an agent_type, e.g. 'machine').
    principalClass: text("principal_class"),

    scopeKind: governanceScopeEnum("scope_kind").notNull(),
    // Set when scopeKind = 'workspace'.
    workspaceId: uuid("workspace_id"),

    targetKind: governanceTargetEnum("target_kind").notNull(),
    // e.g. 'entity.create', 'entity.*', '*', or a capability/verb id.
    targetPattern: text("target_pattern").notNull(),
    // Entity profile slug when target_kind = 'profile'.
    targetProfile: text("target_profile"),
    // ONE object an exact action rule is narrowed to (0420), at the version a
    // person approved: today a playbook for `playbook.run` ("let agents run
    // this without asking"). A version bump leaves the rule matching nothing.
    targetSubjectId: uuid("target_subject_id"),
    targetSubjectVersion: integer("target_subject_version"),
    // The person whose agents a rule naming one object covers (0420): only an
    // agent acting for this person matches it.
    principalOwnerId: text("principal_owner_id"),

    verdict: governanceVerdictEnum("verdict").notNull(),

    // The named agent posture (`@synap/governance-policy/postures`) whose
    // writer (`applyAgentPosture`) wrote this row (0536). NULL for every
    // other row: a person's own rule, an earned widening, a settings-mirror
    // allow, a host seed. A posture's `propose` row only TIGHTENS: it never
    // outranks a `deny` that also matches (`rankGovernanceRuleCandidates`).
    // Also names the posture a SPACE posture's rows encode, so boot can
    // re-apply it (`reconcileAgentPostures`).
    posture: text("posture"),

    sourceProposalId: uuid("source_proposal_id"),

    createdBy: text("created_by").notNull(),
    createdAt: timestamp("created_at", { mode: "date", withTimezone: true })
      .defaultNow()
      .notNull(),
    revokedAt: timestamp("revoked_at", { mode: "date", withTimezone: true }),
    expiresAt: timestamp("expires_at", { mode: "date", withTimezone: true }),
    // Why it stopped acting (0380). NULL for a person's own revoke; the trust
    // ladder's pause writes `RULE_PAUSED_AFTER_REVERTS`.
    revokedReason: text("revoked_reason"),
  },
  (table) => ({
    // Resolver's primary lookup: active rules for a (scope, workspace,
    // principal) tuple, ranked by specificity in application code.
    scopePrincipalIdx: index("governance_rules_scope_principal_idx")
      .on(
        table.scopeKind,
        table.workspaceId,
        table.principalKind,
        table.agentUserId
      )
      .where(sql`${table.revokedAt} IS NULL`),
    agentActiveIdx: index("governance_rules_agent_active_idx")
      .on(table.agentUserId)
      .where(sql`${table.revokedAt} IS NULL`),
    sourceProposalIdx: index("governance_rules_source_proposal_idx").on(
      table.sourceProposalId
    ),
  })
);

export type GovernanceRule = typeof governanceRules.$inferSelect;
export type NewGovernanceRule = typeof governanceRules.$inferInsert;
