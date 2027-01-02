/**
 * Governance Rules Router
 *
 * CRUD over `governance_rules` (Governance Convergence Plan, Phase A schema —
 * see docs/decisions/agent-governance.md). This is the "always approve for X" door:
 * approving a proposal can additionally widen governance by inserting ONE
 * revocable, audited rule instead of hand-editing `workspaces.settings` or
 * `agentMetadata` JSONB. The resolver that *consumes* these rows
 * (`resolveGovernanceRule`, rung 2.8 of `decideAgentPolicy`, and the
 * capability gate) is wired; this router stores, lists and revokes them. For
 * a tool run a capability row is the ONLY "runs without asking" (decision D2).
 *
 * The five "always approve for X" granularities the UI offers map to `create`
 * inputs as:
 *   - this capability  -> targetKind: "capability", targetPattern: <capabilityId>
 *   - this action type -> targetKind: "action", targetPattern: <exact action or glob>
 *   - this profile     -> targetKind: "profile", targetPattern: "*", targetProfile: <slug>
 *   - this agent        -> principalKind: "agent", agentUserId: <id>
 *   - globally          -> principalKind: "any", scopeKind: "pod", targetPattern: "*"
 * (principal and target are orthogonal axes — e.g. "this agent" + "this profile"
 * both narrow the same rule.)
 *
 * Gating (creating/revoking a rule WIDENS or narrows governance, so it is
 * itself gated, same as any other governance-affecting write):
 *   - scopeKind "pod"       -> pod-admin only (assertPodAdmin)
 *   - scopeKind "workspace" -> editor/admin/owner membership in that workspace
 *   - principalKind "agent" -> caller must own the agent (users.createdByUserId)
 *                              or be pod-admin; otherwise FORBIDDEN
 * `verdict: "deny"` (0381, a founder decision) is a person's stored "Never":
 * the resolver refuses the matching write with `DENIED_BY_RULE`. Refusing more
 * is always safe, so a deny may be as broad as the caller may manage; the
 * request's "Never" option writes the narrow one (this agent × this act).
 */

import { presenceInput } from "../utils/presence-input.js";
import { z } from "zod";
import { router, protectedProcedure, credentialProcedure } from "../trpc.js";
import { assertPodAdmin, assertWorkspaceUsable } from "../trpc.js";
import { isPodAdmin } from "../utils/workspace-role.js";
import { assertWorkspaceWrite } from "../utils/workspace-write-access.js";
import { TRPCError } from "@trpc/server";
import {
  db,
  eq,
  inArray,
  and,
  or,
  isNotNull,
  isNull,
  ne,
  desc,
  ProposalStatus,
  authoredCreatedBy,
  getRequestGrant,
  isFullAccessGrant,
  readReversibleDefault,
  setReversibleDefault,
  readOwnOrganiseDefault,
  setOwnOrganiseDefault,
  readPodClassDefault,
  readPodGovernanceMode,
  setPodGovernanceMode,
  nonWidenableFloorAtPod,
  setPodClassDefault,
  readPodNumberSetting,
  readPodNumberSettings,
  POD_NUMBER_SETTINGS,
  POD_NUMBER_SETTING_KEYS,
  POD_CHOICE_SETTINGS,
  POD_CHOICE_SETTING_KEYS,
  isPodChoiceSettingKey,
  isPodChoiceValue,
  readPodChoiceSetting,
  readPodChoiceSettings,
} from "@synap/database";
import {
  GOVERNANCE_PRINCIPAL_CLASSES,
  type GovernancePrincipal,
  governanceRules,
  workspaces,
  users,
  proposals,
  secrets,
  playbooks,
} from "@synap/database/schema";
import {
  GOVERNANCE_PRINCIPAL_KINDS,
  PLAYBOOK_RUN_ACTION,
  type GovernancePrincipalKind,
} from "@synap-core/types/governance-rules";
import { isAgentCaller } from "../services/library/agent-door.js";
import { preApprovalEligibility } from "../services/playbooks/pre-approved-run.js";
import {
  planPlaybookNeedsApproval,
  revokeNeedsRules,
  writeNeedsRules,
} from "../services/playbooks/needs-approval.js";
import {
  mayCarryHostSeed,
  revokeHostSeeds,
  seedHostRules,
} from "@synap/database/agent-governance";
import { userVisibleWhere } from "../utils/user-visible-where.js";
import { AccessContext, scopedDb } from "../access/index.js";
import {
  NEXT_RUNG_BATCH_MAX,
  fileNextRung,
  fileRuleGrant,
  loadVisibleNextRungRow,
  projectNextRung,
  floorsYieldFor,
  readAlwaysApproved,
  readNextRungs,
} from "../services/proposals/next-rung.js";
import { applyGovConfigChange } from "../services/proposals/gov-config.js";
import { readAlwaysFor } from "../services/proposals/always-for.js";
import { authoredByUser } from "../services/agent-identity-service.js";
import { appAgentGovernanceDenial } from "../services/app-agent-floor.js";
import { readAgentMatrix } from "../services/governance/agent-matrix.js";
import { orchestratorProof } from "../services/agent-dispatch/orchestrator.js";
import {
  readOrchestratorHandOff,
  setOrchestratorHandOff,
} from "../services/governance/orchestrator-hand-off.js";
import { resolveOrchestratorHandOffPersonOnlyLine } from "@synap-core/types/vocabulary";
import {
  ACTION_ALWAYS_ASKS,
  ACTION_MODES_BATCH_MAX,
  actionsMayRunOnTheirOwn,
  assertPersonSetsActionMode,
  readActionModes,
  writeActionMode,
} from "../services/governance/action-mode.js";
import {
  ACTION_RUN_MODES,
  isRootSwitchRule,
} from "@synap-core/types/governance-rules";
import {
  draftMatrixWiden,
  loadAgentOwner,
} from "../services/governance/widen-cell.js";
import {
  activeRulePredicate,
  podOrWorkspaceScopePredicate,
  mapRulesWithAgentLabels,
} from "../utils/governance-rule-reads.js";
import {
  DEFAULT_AUTO_APPROVE,
  DESTRUCTIVE_ACTIONS,
  ADMIN_ACTIONS,
  AGENT_SCHEMA_DEFINITION_EVENT_KEYS,
  AGENT_STRUCTURE_WRITE_EVENT_KEYS,
  REVERSIBLE_EVENT_KEYS,
  OWN_ORGANISE_EVENT_KEYS,
  AGENT_BUILDS_STRUCTURE_EVENT_KEYS,
  FLOOR_CLASS_PATTERNS,
  AGENT_DEFINES_KINDS_CLASS_PATTERN,
  AGENT_BUILDS_STRUCTURE_CLASS_PATTERN,
  floorClassOf,
  type FloorClassPattern,
} from "@synap/governance-policy";

// The active-rule predicate, the pod∪workspace scope lens, and the agent-label
// resolver live in ONE place (`utils/governance-rule-reads.ts`) so this editor
// door and `getEffectiveGovernance`'s introspection surface can never drift.

/**
 * READ-visibility gate for a workspace lens on the preview doors: the caller
 * must be able to SEE the workspace (member / owner / pod-visible), or be a pod
 * admin. Mirrors `userVisibleWhere`'s floor so a preview can never reveal rules
 * for a workspace the caller has no access to.
 */
async function assertWorkspaceVisible(
  userId: string,
  workspaceId: string
): Promise<void> {
  if (await isPodAdmin(userId)) return;
  const [row] = await db
    .select({ id: workspaces.id })
    .from(workspaces)
    .where(
      and(
        eq(workspaces.id, workspaceId),
        userVisibleWhere(workspaces.id, userId)
      )
    )
    .limit(1);
  if (!row) {
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "You do not have access to this workspace",
    });
  }
}

/**
 * Shared gate for both `create` and `revoke` — a rule's authority to
 * exist/be-undone is determined by its scope + principal, never by who is
 * asking. Throws FORBIDDEN when the caller isn't allowed.
 */
export async function assertCanManageRule(
  userId: string,
  rule: {
    scopeKind: "workspace" | "pod";
    workspaceId?: string | null;
    principalKind: "agent" | "any" | "class";
    agentUserId?: string | null;
  }
): Promise<void> {
  const podAdmin = await isPodAdmin(userId);

  if (rule.scopeKind === "pod") {
    if (!podAdmin) {
      throw new TRPCError({
        code: "FORBIDDEN",
        message: "Pod admin required for pod-scope (global) governance rules",
      });
    }
  } else {
    if (!rule.workspaceId) {
      throw new TRPCError({
        code: "BAD_REQUEST",
        message: "workspaceId is required for workspace-scope rules",
      });
    }
    if (!podAdmin) {
      await assertWorkspaceWrite(db, userId, { workspaceId: rule.workspaceId });
    }
  }

  if (rule.principalKind === "agent") {
    if (!rule.agentUserId) {
      throw new TRPCError({
        code: "BAD_REQUEST",
        message: "agentUserId is required for agent-scoped rules",
      });
    }
    if (!podAdmin) {
      const agent = await db.query.users.findFirst({
        where: and(eq(users.id, rule.agentUserId), eq(users.userType, "agent")),
        columns: { createdByUserId: true },
      });
      if (!agent) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "agentUserId must be an existing agent user",
        });
      }
      if (agent.createdByUserId !== userId) {
        throw new TRPCError({
          code: "FORBIDDEN",
          message: "You do not own this agent — cannot manage its rules",
        });
      }
    }
  }
}

/** `revoked_reason` of a rule naming an object that a newer approval replaced. */
export const SUBJECT_RULE_REPLACED = "replaced_by_newer_approval";

/**
 * A newer approval of one object replaces the same person's older ones for the
 * same principal and place (they name a version that no longer runs), and their
 * host seeds with them. Another person's approvals are left alone. A helper, not
 * inline in `create`: the read-scoping tripwire slices a procedure to the next
 * builder it knows (`credentialProcedure` is none), so a `.where(` written in
 * `create` reads as part of `ownOrganiseDefault`, a query.
 */
async function revokeReplacedSubjectRules(
  rule: typeof governanceRules.$inferSelect,
  ownerUserId: string
): Promise<void> {
  if (!rule.targetSubjectId) return;
  const replaced = await db
    .update(governanceRules)
    .set({ revokedAt: new Date(), revokedReason: SUBJECT_RULE_REPLACED })
    .where(
      and(
        activeRulePredicate(),
        eq(governanceRules.targetSubjectId, rule.targetSubjectId),
        eq(governanceRules.targetPattern, rule.targetPattern),
        eq(governanceRules.principalKind, rule.principalKind),
        eq(governanceRules.principalOwnerId, ownerUserId),
        eq(governanceRules.scopeKind, rule.scopeKind),
        rule.workspaceId
          ? eq(governanceRules.workspaceId, rule.workspaceId)
          : isNull(governanceRules.workspaceId),
        rule.agentUserId
          ? eq(governanceRules.agentUserId, rule.agentUserId)
          : isNull(governanceRules.agentUserId),
        ne(governanceRules.id, rule.id)
      )
    )
    .returning({ id: governanceRules.id });
  await revokeHostSeeds(
    db,
    replaced.map((r) => r.id)
  );
}

/**
 * "My orchestrator may hand work without asking" is the PERSON's switch
 * (founder decision 3, plan 50e1ee8e W0): an agent credential and a scoped
 * key (an app's sign-in) are refused before anything is read, as for a
 * playbook's pre-approval. Only a person's full-access sign-in.
 */
function assertPersonSetsOrchestratorHandOff(ctx: {
  agentUserId?: string | null;
  keyType?: string | null;
}): void {
  const grant = isAgentCaller(ctx) ? null : getRequestGrant();
  if (isAgentCaller(ctx) || (!!grant && !isFullAccessGrant(grant))) {
    throw new TRPCError({
      code: "FORBIDDEN",
      message: resolveOrchestratorHandOffPersonOnlyLine(),
      cause: { reasonCode: "PERSON_ONLY" },
    });
  }
}

/**
 * Letting agents run a playbook without asking is the PERSON's act (founder
 * decision, 10 Nov 2026): an agent credential may ask for it, never grant it.
 * The rule holds for the version the person saw, so a playbook edited since
 * is refused with its current version, and the rule lives where the playbook
 * does (its space, or pod-wide for a pod-wide playbook).
 */
async function assertPersonAllowsPlaybook(
  ctx: { agentUserId?: string | null; keyType?: string | null },
  p: {
    playbookId: string;
    version: number;
    scopeKind: "workspace" | "pod";
    workspaceId: string | null;
  }
): Promise<void> {
  // A scoped key (an app's sign-in) is refused too, as for an action's mode
  // (`assertPersonSetsActionMode`): only a person's full-access sign-in.
  const grant = isAgentCaller(ctx) ? null : getRequestGrant();
  if (isAgentCaller(ctx) || (!!grant && !isFullAccessGrant(grant))) {
    throw new TRPCError({
      code: "FORBIDDEN",
      message:
        "Only a person can let agents run a playbook without asking: an agent or an app cannot.",
      cause: { reasonCode: "PERSON_ONLY" },
    });
  }
  const playbook = await db.query.playbooks.findFirst({
    where: eq(playbooks.id, p.playbookId),
    columns: { version: true, workspaceId: true },
  });
  if (!playbook) {
    throw new TRPCError({ code: "NOT_FOUND", message: "Playbook not found" });
  }
  if (playbook.version !== p.version) {
    throw new TRPCError({
      code: "CONFLICT",
      message: `This playbook changed since you looked at it: it is now version ${playbook.version}. Look at it again, then allow that version.`,
      cause: { reasonCode: "SUBJECT_VERSION_CHANGED" },
    });
  }
  const sameHome = playbook.workspaceId
    ? p.scopeKind === "workspace" && p.workspaceId === playbook.workspaceId
    : p.scopeKind === "pod";
  if (!sameHome) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message:
        "A rule for one playbook lives where the playbook does: its space, or pod-wide for a pod-wide playbook.",
    });
  }
}

/**
 * A connection rule widens (or narrows) what a connection may write without
 * review — only the connection's owner gives or withdraws that consent, so
 * `create` and `revoke` both require it.
 */
async function assertOwnsConnection(
  userId: string,
  connectionId: string
): Promise<void> {
  const conn = await db.query.secrets.findFirst({
    where: eq(secrets.id, connectionId),
    columns: { userId: true },
  });
  if (!conn) {
    throw new TRPCError({ code: "NOT_FOUND", message: "Connection not found" });
  }
  if (conn.userId !== userId) {
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "You do not own this connection — cannot manage its rules",
    });
  }
}

/**
 * An app's agent (App Connect or pod app) is governed by the app's owner:
 * an agent's credential may not write or revoke its rules (PB4,
 * `appAgentGovernanceDenial`), even acting for that owner.
 */
async function assertNotAgentOnAppAgent(
  agentUserId: string | null | undefined,
  ctx: { agentUserId?: string | null; keyType?: string | null }
): Promise<void> {
  const denial = await appAgentGovernanceDenial(agentUserId, ctx);
  if (denial) throw new TRPCError({ code: "FORBIDDEN", message: denial });
}

// The stored principal enum and the kinds the rule words are keyed by
// (`@synap-core/types/governance-rules`) are ONE set: a new kind is a build
// error here until the words name it.
const _principalKindsAreStored: [
  GovernancePrincipal,
  GovernancePrincipalKind,
] extends [GovernancePrincipalKind, GovernancePrincipal]
  ? true
  : never = true;
void _principalKindsAreStored;

const CreateInputSchema = z
  .object({
    principalKind: z.enum(GOVERNANCE_PRINCIPAL_KINDS),
    agentUserId: z.string().min(1).optional(),
    /** `class` only: which class — "machine" = "for all computers". */
    principalClass: z.enum(GOVERNANCE_PRINCIPAL_CLASSES).optional(),
    scopeKind: z.enum(["workspace", "pod"]),
    workspaceId: z.string().uuid().optional(),
    targetKind: z.enum(["action", "profile", "capability", "connection"]),
    targetPattern: z.string().min(1),
    targetProfile: z.string().min(1).optional(),
    verdict: z.enum(["auto", "propose", "deny"]),
    sourceProposalId: z.string().uuid().optional(),
    expiresAt: z.coerce.date().optional(),
    /**
     * ONE object the rule names, at the version the person saw (0420). Today
     * only a playbook, for `playbook.run`: "let agents run this without
     * asking". Built by `playbookPreApprovalRule` (@synap-core/types).
     */
    targetSubjectId: z.string().uuid().optional(),
    targetSubjectVersion: z.number().int().positive().optional(),
    /**
     * An approval of a playbook (a rule naming it) also writes the verbs its
     * runs need (`needs-approval.ts`). An OUTWARD verb is written only when
     * named here; every other outward verb keeps asking each time.
     */
    tickedVerbIds: z.array(z.string().min(1)).max(100).optional(),
  })
  .refine((v) => !!v.targetSubjectId === (v.targetSubjectVersion != null), {
    message:
      "targetSubjectId and targetSubjectVersion go together: a rule naming an object holds for one version of it",
    path: ["targetSubjectVersion"],
  })
  .refine(
    (v) =>
      !v.targetSubjectId ||
      (v.targetKind === "action" &&
        v.targetPattern === PLAYBOOK_RUN_ACTION &&
        v.principalKind !== "class"),
    {
      message: `a rule naming an object is an exact "${PLAYBOOK_RUN_ACTION}" action rule for an agent or any agent`,
      path: ["targetSubjectId"],
    }
  )
  .refine((v) => v.principalKind !== "agent" || !!v.agentUserId, {
    message: "agentUserId is required when principalKind is 'agent'",
    path: ["agentUserId"],
  })
  .refine((v) => (v.principalKind === "class") === !!v.principalClass, {
    message:
      "principalClass is required when (and only when) principalKind is 'class'",
    path: ["principalClass"],
  })
  .refine((v) => v.scopeKind !== "workspace" || !!v.workspaceId, {
    message: "workspaceId is required when scopeKind is 'workspace'",
    path: ["workspaceId"],
  })
  .refine((v) => v.targetKind !== "profile" || !!v.targetProfile, {
    message: "targetProfile is required when targetKind is 'profile'",
    path: ["targetProfile"],
  })
  // A connection rule governs a connection's SYNC writes, which run as the
  // connection's owner — there is no agent to narrow to.
  .refine((v) => v.targetKind !== "connection" || v.principalKind === "any", {
    message: "a connection rule applies to any principal (principalKind 'any')",
    path: ["principalKind"],
  })
  // A connection's sync is kept or stopped by the person who connected it
  // (auto | propose); "Never" is disconnecting, not a rule.
  .refine((v) => v.targetKind !== "connection" || v.verdict !== "deny", {
    message: "a connection rule is 'auto' or 'propose', never 'deny'",
    path: ["verdict"],
  });

type StoredRule = typeof governanceRules.$inferSelect;

/** May this caller take this rule back? The one gate of `revoke` (and of a replace). */
async function assertMayRevokeRule(
  ctx: { userId: string; agentUserId?: string | null; keyType?: string | null },
  existing: StoredRule
): Promise<void> {
  await assertCanManageRule(ctx.userId, existing);
  await assertNotAgentOnAppAgent(existing.agentUserId, ctx);
  if (existing.targetKind === "connection") {
    await assertOwnsConnection(ctx.userId, existing.targetPattern);
  }
}

/**
 * The still-active rules a `create` replaces, each gated as `revoke` gates
 * it. One that does not exist is refused (NOT_FOUND); one already revoked is
 * left out (taking it back again changes nothing).
 */
async function readRevocableRules(
  ctx: { userId: string; agentUserId?: string | null; keyType?: string | null },
  ids: readonly string[]
): Promise<StoredRule[]> {
  const wanted = [...new Set(ids)];
  if (wanted.length === 0) return [];
  const rows = await db.query.governanceRules.findMany({
    where: inArray(governanceRules.id, wanted),
  });
  if (rows.length !== wanted.length) {
    throw new TRPCError({ code: "NOT_FOUND", message: "Rule not found" });
  }
  const live = rows.filter((r) => !r.revokedAt);
  for (const row of live) await assertMayRevokeRule(ctx, row);
  return live;
}

/**
 * Revoke these rules (soft, `revokedAt`) and the host seeds that copy them,
 * on the handle given: inside the caller's transaction when it has one.
 * Returns the revoked rows as the update returned them.
 */
async function revokeRulesIn(
  handle: Pick<typeof db, "select" | "insert" | "update">,
  rules: readonly StoredRule[]
): Promise<StoredRule[]> {
  if (rules.length === 0) return [];
  const ids = rules.map((r) => r.id);
  const rows = await handle
    .update(governanceRules)
    .set({ revokedAt: new Date() })
    .where(inArray(governanceRules.id, ids))
    .returning();
  const seeded = rules.filter(mayCarryHostSeed).map((r) => r.id);
  if (seeded.length > 0) await revokeHostSeeds(handle, seeded);
  return rows;
}

/**
 * One platform floor as Settings and the desktop list it. `switchedBy`: the
 * pod switch that lets the other approval rules decide it (`floorClassOf`);
 * absent, no switch lifts it.
 */
export interface PlatformFloor {
  key:
    | "admin"
    | "agent-schema"
    | "agent-builds-structure"
    | "agent-structure"
    | "destructive"
    | "force-propose";
  label: string;
  rung: string;
  editable: false;
  actions: readonly string[];
  note?: string;
  switchedBy?: FloorClassPattern;
}

export const governanceRulesRouter = router({
  /**
   * THE agent × work matrix (agent routing W2): every agent's verdict on every
   * process of every space, answered by the ONE resolver through a read
   * snapshot (`services/governance/agent-matrix.ts`). `lens: "pod"` needs a pod
   * admin; `lens: "mine"` is the caller's own agents in the spaces they see.
   */
  matrix: protectedProcedure
    .input(z.object({ lens: z.enum(["pod", "mine"]) }))
    .query(async ({ ctx, input }) => {
      if (input.lens === "pod") await assertPodAdmin(ctx.userId);
      return readAgentMatrix({ userId: ctx.userId, lens: input.lens });
    }),
  /**
   * List active rules (not revoked, not expired) visible to the caller:
   * pod-scope rules (visible to everyone — they're global) plus workspace-scope
   * rules for the workspace the caller passes (defaults to ctx.workspaceId).
   * Newest first.
   */
  list: protectedProcedure
    .input(
      z.object({
        workspaceId: z.string().uuid().optional(),
      })
    )
    .query(async ({ ctx, input }) => {
      const workspaceId = input.workspaceId ?? ctx.workspaceId ?? undefined;
      // A protectedProcedure: the workspace (input or header) is unvetted. Its
      // rules say who is auto-approved for what there: members only (F11).
      if (workspaceId) await assertWorkspaceUsable(ctx.userId, workspaceId);

      const scopePredicate = podOrWorkspaceScopePredicate(workspaceId);

      const rows = await db.query.governanceRules.findMany({
        where: and(activeRulePredicate(), scopePredicate),
        orderBy: [desc(governanceRules.createdAt)],
      });

      return { rules: await mapRulesWithAgentLabels(rows) };
    }),

  /**
   * List active rules across EVERY workspace the caller can see (pod ∪ all
   * visible workspaces), not just one. Mirrors the `.list`/`.listAll` convention
   * (backend-rules.md): floored by `userVisibleWhere` on `workspace_id` so
   * pod-scope rules (NULL workspace → global) and workspace-scope rules for the
   * caller's workspaces are returned, and no rule outside the caller's
   * visibility ever leaks. Powers the Adjuncts facet's "an agent's overrides
   * across every workspace" view. Newest first.
   */
  listAll: protectedProcedure.query(async ({ ctx }) => {
    const rows = await db.query.governanceRules.findMany({
      where: and(
        activeRulePredicate(),
        userVisibleWhere(governanceRules.workspaceId, ctx.userId)
      ),
      orderBy: [desc(governanceRules.createdAt)],
    });

    return { rules: await mapRulesWithAgentLabels(rows) };
  }),

  /**
   * Side-effect-free "Test policy" preview: would a given `(agent, action,
   * subject, profile?)` write auto-apply or propose, and WHICH rule (if any)
   * decided rung 2.8? Wraps `dryRunAgentGovernanceDecision` (the same pure
   * resolver enforcement runs — it reads the rules store, never writes). Gated
   * on workspace visibility so a caller can only preview within workspaces they
   * can see.
   */
  dryRun: protectedProcedure
    .input(
      z.object({
        agentUserId: z.string().min(1),
        action: z.string().min(1),
        subjectType: z.string().min(1).optional(),
        profileSlug: z.string().min(1).optional(),
        door: z.enum(["chat", "automation"]).optional(),
        workspaceId: z.string().uuid().optional(),
        channelId: z.string().uuid().optional(),
      })
    )
    .query(async ({ ctx, input }) => {
      const workspaceId = input.workspaceId ?? ctx.workspaceId ?? undefined;
      if (workspaceId) {
        await assertWorkspaceVisible(ctx.userId, workspaceId);
      }

      const { dryRunAgentGovernanceDecision } =
        await import("@synap/database/agent-governance");
      const result = await dryRunAgentGovernanceDecision({
        db,
        userId: ctx.userId,
        agentUserId: input.agentUserId,
        workspaceId,
        // Absent → `action` is the full event key (what every preview UI
        // holds); the dry-run splits it the way a real write carries it.
        subjectType: input.subjectType,
        action: input.action,
        profileSlug: input.profileSlug,
        door: input.door ?? "chat",
        channelId: input.channelId,
        // The preview reads the person's orchestrator switch as the gate does.
        orchestratorOf: await orchestratorProof(ctx.userId, input.agentUserId),
      });

      // Enrich the rung-2.8 winner into a full chip the editor can open.
      let winningRule:
        Awaited<ReturnType<typeof mapRulesWithAgentLabels>>[number] | null =
        null;
      if (result.winningRule) {
        const row = await db.query.governanceRules.findFirst({
          where: eq(governanceRules.id, result.winningRule.ruleId),
        });
        if (row) {
          winningRule = (await mapRulesWithAgentLabels([row]))[0] ?? null;
        }
      }

      return {
        outcome: result.outcome,
        rung: result.rung,
        reason: result.reason,
        winningRule,
      };
    }),

  /**
   * "Would-have-caught-N": for a DRAFT rule (pre-`create`), how many recent
   * historical proposals would its target MATCH, and of those, how many would
   * the draft's verdict CHANGE? Powers the Calibration UI's retro-impact number
   * next to the dry-run verdict.
   *
   * Pure read. Scans the most-recent agent-authored proposals the caller can see
   * (`userVisibleWhere`, capped at 500 — the same window + floor the agent
   * scorecard uses), reconstructs each into the exact tuple the live rung-2.8
   * resolver matched (`targetType`→subject, `proposalType`→action,
   * `data.profileSlug`→profile), and tests it with `draftRuleMatchesWrite` — the
   * SAME `scoreRuleTarget` matcher `resolveGovernanceRule` ranks with, so the
   * preview can't lie about what the rule targets.
   *
   * `wouldFlip` compares the draft `verdict` against each matched proposal's
   * RECORDED outcome (`auto_approved` → currently "auto"; every other status →
   * routed to review). HONEST SCOPE: this is over the SAMPLED window, not
   * lifetime, and it does NOT re-run the floors (destructive/admin/scope always
   * force review). So a `verdict:"propose"` draft's count is exact (a rule can
   * always pin an auto-approve to review), but a `verdict:"auto"` draft's count
   * is an UPPER BOUND — a floored review row is counted as a flip though a floor
   * would still hold it. The `scope` string states this.
   *
   * A `verdict:"deny"` draft (a "Never") refuses every matched act at the door,
   * above every floor, so nothing is filed for review and nothing runs. A
   * matched proposal flips unless it already ended refused, i.e. a person
   * rejected it (`rejected`): every other status ran, waits, or was put in
   * front of a person, which a deny would have stopped. Exact over the window,
   * with one caveat: a `withdrawn`, `expired` or `approval_failed` row never
   * ran either, but it is counted, since a deny would still have changed it
   * from "filed for review" to "refused".
   */
  retroImpact: protectedProcedure
    .input(
      z.object({
        principalKind: z.enum(["any", "agent"]),
        agentUserId: z.string().min(1).optional(),
        scopeKind: z.enum(["pod", "workspace"]),
        workspaceId: z.string().uuid().optional(),
        targetKind: z.enum(["action", "profile", "capability", "connection"]),
        targetPattern: z.string().min(1),
        targetProfile: z.string().min(1).optional(),
        verdict: z.enum(["auto", "propose", "deny"]),
        /** Cap the scan window (defaults to, and is clamped to, 500). */
        window: z.number().int().min(1).max(500).optional(),
      })
    )
    .query(async ({ ctx, input }) => {
      if (input.scopeKind === "workspace" && input.workspaceId) {
        await assertWorkspaceVisible(ctx.userId, input.workspaceId);
      }

      const SCAN_LIMIT = 500;
      const limit = Math.min(input.window ?? SCAN_LIMIT, SCAN_LIMIT);

      // Agent-only: rung 2.8 governs AGENT writes, so a human-filed proposal
      // (agentUserId NULL) was never subject to a rule — exclude it.
      // "How many of MY past proposals would this draft rule have flipped?" —
      // LENS **or** OWNERSHIP, the same window+floor `allAgentsScorecard` uses,
      // so the retro metric and the grid it is read beside cannot disagree.
      // (Not an authorization gate — `assertCanManageRule` above is that.)
      const rows = await db
        .select({
          targetType: proposals.targetType,
          proposalType: proposals.proposalType,
          data: proposals.data,
          status: proposals.status,
          agentUserId: proposals.agentUserId,
          workspaceId: proposals.workspaceId,
        })
        .from(proposals)
        .where(
          and(
            isNotNull(proposals.agentUserId),
            or(
              userVisibleWhere(proposals.workspaceId, ctx.userId),
              authoredByUser(ctx.userId)
            )
          )
        )
        .orderBy(desc(proposals.createdAt))
        .limit(limit);

      const { draftRuleMatchesWrite } =
        await import("@synap/database/agent-governance");

      const draft = {
        principalKind: input.principalKind,
        agentUserId: input.agentUserId,
        scopeKind: input.scopeKind,
        workspaceId: input.workspaceId,
        targetKind: input.targetKind,
        targetPattern: input.targetPattern,
        targetProfile: input.targetProfile,
        // The matcher reads only the principal, scope and target, never the
        // verdict; its draft type does not name "deny" yet.
        verdict: input.verdict === "deny" ? "propose" : input.verdict,
      };

      let matched = 0;
      let wouldFlip = 0;
      for (const row of rows) {
        const data = (row.data ?? {}) as Record<string, unknown>;
        const profileSlug =
          typeof data.profileSlug === "string" ? data.profileSlug : null;
        if (
          !draftRuleMatchesWrite(draft, {
            subjectType: row.targetType,
            action: row.proposalType,
            profileSlug,
            agentUserId: row.agentUserId,
            workspaceId: row.workspaceId,
          })
        ) {
          continue;
        }
        matched++;
        if (input.verdict === "deny") {
          if (row.status !== ProposalStatus.REJECTED) wouldFlip++;
          continue;
        }
        const currentOutcome =
          row.status === ProposalStatus.AUTO_APPROVED ? "auto" : "propose";
        if (currentOutcome !== input.verdict) wouldFlip++;
      }

      return {
        matched,
        wouldFlip,
        sampled: rows.length,
        scope:
          `matched over the last ${rows.length} agent proposal(s) visible to you ` +
          `(newest first, capped at ${SCAN_LIMIT}) — not lifetime. ` +
          (input.verdict === "auto"
            ? "wouldFlip is an UPPER BOUND: floors (destructive/admin/scope) are not re-evaluated, so a floored review row is still counted."
            : input.verdict === "deny"
              ? "wouldFlip counts every matched proposal a person did not reject: a deny refuses the act at the door, above every floor."
              : "wouldFlip is exact: a rule can always pin an auto-approve to review."),
      };
    }),

  /**
   * The read-only PLATFORM FLOOR, for display alongside user-authored rules.
   * Sources the REAL engine constants from `@synap/governance-policy` (imported,
   * never copied) so the editor can never drift from what `decideAgentPolicy`
   * actually enforces:
   *   - `autoApproveFor` — the DEFAULT_AUTO_APPROVE whitelist (rung 8 floor).
   *   - `alwaysPropose`  — the hard floors that always route to a proposal
   *     regardless of any rule: ADMIN (rung 2), AGENT-DEFINED SCHEMA (rung
   *     2.08), AGENT STRUCTURE (rung 2.09, split into the part a pod switch
   *     lifts and the part none does), DESTRUCTIVE (rung 2.5), and the
   *     forcePropose scope/identity floor (rung 2.1, applied dynamically — not
   *     a fixed action list). Every entry is read-only (not user-editable); one
   *     a pod switch lifts names it (`switchedBy`).
   */
  platformDefaults: protectedProcedure.query(async () => {
    const alwaysPropose: PlatformFloor[] = [
      {
        key: "admin" as const,
        label: "Administrative actions",
        rung: "2",
        editable: false as const,
        actions: ADMIN_ACTIONS,
      },
      {
        key: "agent-schema" as const,
        label: "Agents defining kinds or roles",
        rung: "2.08",
        editable: false as const,
        actions: AGENT_SCHEMA_DEFINITION_EVENT_KEYS as readonly string[],
        note: "An agent defining a kind or role always goes to review, and no rule can widen it, unless the pod switch lets the other approval rules decide. A person defining one is unaffected.",
        switchedBy: AGENT_DEFINES_KINDS_CLASS_PATTERN,
      },
      {
        key: "agent-builds-structure" as const,
        label:
          "Agents creating playbooks, automations or spaces, or turning an automation on",
        rung: "2.09",
        editable: false as const,
        actions: AGENT_BUILDS_STRUCTURE_EVENT_KEYS as readonly string[],
        note: "Always goes to review, and no rule can widen it, unless the pod switch lets the other approval rules decide. A person doing the same is unaffected.",
        switchedBy: AGENT_BUILDS_STRUCTURE_CLASS_PATTERN,
      },
      {
        key: "agent-structure" as const,
        label:
          "Agents changing playbooks or automations, or adding cells and renderers",
        rung: "2.09",
        editable: false as const,
        // The structure floor no switch lifts.
        actions: AGENT_STRUCTURE_WRITE_EVENT_KEYS.filter(
          (key) => floorClassOf(key) === null
        ) as readonly string[],
        note: "Always goes to review, and no rule or switch can widen it. A person doing the same is unaffected.",
      },
      {
        key: "destructive" as const,
        label: "Destructive actions (delete / archive / purge / merge)",
        rung: "2.5",
        editable: false as const,
        actions: DESTRUCTIVE_ACTIONS,
      },
      {
        key: "force-propose" as const,
        label: "Scope / identity changes",
        rung: "2.1",
        editable: false as const,
        actions: [] as readonly string[],
        note: "Applied dynamically when a write alters a record's scope or identity (e.g. promote-to-global, change of profile kind) — not a fixed action list.",
      },
    ];
    return {
      autoApproveFor: {
        key: "default-auto-approve" as const,
        label: "Default auto-approve whitelist",
        rung: "8",
        editable: false as const,
        actions: DEFAULT_AUTO_APPROVE,
      },
      alwaysPropose,
    };
  }),

  /**
   * The POD DEFAULT "reversible writes act" (founder, 2026-09-28): is the one
   * `@reversible` pod rule active, which writes it lets an agent do directly
   * (`REVERSIBLE_EVENT_KEYS`, derived from the engine's door class), and may
   * the caller switch it. Read by Settings › Approvals.
   */
  reversibleDefault: protectedProcedure.query(async ({ ctx }) => {
    const state = await readReversibleDefault(db);
    return {
      ...state,
      reversibleActions: REVERSIBLE_EVENT_KEYS,
      canManage: await isPodAdmin(ctx.userId),
    };
  }),

  /**
   * Switch the pod default. A pod-scope rule, so pod-admin only — the same
   * gate `create`/`revoke` apply to a global rule. Humans only: this is a
   * Kratos `protectedProcedure`, never on the agent (Hub/MCP) doors.
   */
  setReversibleDefault: credentialProcedure
    .input(presenceInput)
    .input(z.object({ enabled: z.boolean() }))
    .mutation(async ({ ctx, input }) => {
      await assertPodAdmin(ctx.userId);
      return setReversibleDefault(db, {
        enabled: input.enabled,
        userId: ctx.userId,
      });
    }),

  /**
   * FB1020 B3 — the pod default "an agent organises its OWN FRESH work
   * directly" (filing its records into a project the person named, filing
   * its own session there, closing its own task — each with a receipt and
   * Undo). ONE `@own-organise` pod rule, seeded ON (0346b). Read by
   * Settings › Approvals beside the reversible default.
   */
  ownOrganiseDefault: protectedProcedure.query(async ({ ctx }) => {
    const state = await readOwnOrganiseDefault(db);
    return {
      ...state,
      actions: OWN_ORGANISE_EVENT_KEYS as readonly string[],
      canManage: await isPodAdmin(ctx.userId),
    };
  }),

  /**
   * Switch it. Pod-admin only, humans only — same gate as the reversible
   * default, including its step-up: it writes a governance rule, so a Synap
   * app's device token needs a fresh sign-in (`credentialProcedure`).
   */
  setOwnOrganiseDefault: credentialProcedure
    .input(presenceInput)
    .input(z.object({ enabled: z.boolean() }))
    .mutation(async ({ ctx, input }) => {
      await assertPodAdmin(ctx.userId);
      return setOwnOrganiseDefault(db, {
        enabled: input.enabled,
        userId: ctx.userId,
      });
    }),

  /**
   * "My orchestrator may hand work without asking" in ONE space: is the
   * person's switch on, who their orchestrator is right now, and the one
   * sentence a surface shows (`services/governance/orchestrator-hand-off.ts`).
   * The caller's own switch only; refused to an agent or a scoped key.
   */
  orchestratorHandOff: protectedProcedure
    .input(z.object({ workspaceId: z.string().uuid() }))
    .query(async ({ ctx, input }) => {
      assertPersonSetsOrchestratorHandOff(ctx);
      await assertWorkspaceUsable(ctx.userId, input.workspaceId);
      return readOrchestratorHandOff({
        userId: ctx.userId,
        workspaceId: input.workspaceId,
      });
    }),

  /**
   * Switch it for one space: on, the person's CURRENT orchestrator hands a
   * session to one of their agents there without a proposal; a reassign, a
   * removal, another agent and another space still ask. A person only (an
   * agent or a scoped key is refused before anything is written), a space
   * they may write in, with the step-up of every rule-writing door.
   */
  setOrchestratorHandOff: credentialProcedure
    .input(presenceInput)
    .input(z.object({ workspaceId: z.string().uuid(), enabled: z.boolean() }))
    .mutation(async ({ ctx, input }) => {
      assertPersonSetsOrchestratorHandOff(ctx);
      await assertWorkspaceWrite(db, ctx.userId, {
        workspaceId: input.workspaceId,
      });
      return setOrchestratorHandOff({
        userId: ctx.userId,
        workspaceId: input.workspaceId,
        enabled: input.enabled,
      });
    }),

  /**
   * The floors a pod may switch (`FLOOR_CLASS_PATTERNS`): each family's class
   * row state, the writes it covers, and the pod's number settings the
   * governance reads (`POD_NUMBER_SETTINGS`): each its value, its range and
   * the switch it is a parameter of; and its choice settings
   * (`POD_CHOICE_SETTINGS`, e.g. which read-only recipes run without
   * asking): each its value, its options and its default. Read by Settings ›
   * Approvals.
   */
  podFloorDefaults: protectedProcedure.query(async ({ ctx }) => {
    const families = await Promise.all(
      FLOOR_CLASS_PATTERNS.map(async (pattern) => ({
        pattern,
        ...(await readPodClassDefault(db, pattern)),
        actions:
          pattern === AGENT_DEFINES_KINDS_CLASS_PATTERN
            ? (AGENT_SCHEMA_DEFINITION_EVENT_KEYS as readonly string[])
            : (AGENT_BUILDS_STRUCTURE_EVENT_KEYS as readonly string[]),
      }))
    );
    const [values, choiceValues] = await Promise.all([
      readPodNumberSettings(db),
      readPodChoiceSettings(db),
    ]);
    return {
      families,
      settings: POD_NUMBER_SETTING_KEYS.map((key) => {
        const spec: { min: number; max: number; parameterOf?: string } =
          POD_NUMBER_SETTINGS[key];
        return {
          key: key as string,
          value: values[key] as number,
          min: spec.min,
          max: spec.max,
          parameterOf: spec.parameterOf ?? null,
        };
      }),
      choices: POD_CHOICE_SETTING_KEYS.map((key) => {
        const spec: { options: readonly string[]; default: string } =
          POD_CHOICE_SETTINGS[key];
        return {
          key: key as string,
          value: choiceValues[key],
          options: [...spec.options],
          default: spec.default,
        };
      }),
      canManage: await isPodAdmin(ctx.userId),
    };
  }),

  /**
   * Switch one floor family: on, its floor yields to the other approval
   * rules (never auto by itself); off, the floor holds. Pod-admin only,
   * humans only, with the reversible default's step-up.
   */
  setPodFloorDefault: credentialProcedure
    .input(presenceInput)
    .input(
      z.object({
        pattern: z.enum(FLOOR_CLASS_PATTERNS),
        enabled: z.boolean(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      await assertPodAdmin(ctx.userId);
      return setPodClassDefault(db, {
        pattern: input.pattern,
        enabled: input.enabled,
        userId: ctx.userId,
      });
    }),

  /**
   * THE POD'S MODE (founder, 17 Dec 2026): Optimistic (every write that
   * stays inside the pod applies with Undo; outward sends, purges, hard
   * deletes, members, keys, connections and a person's Never ask) or Careful
   * (only reversible writes apply). Read from the class rows the mode is made
   * of (`readPodGovernanceMode`); `custom` when the switches under Advanced
   * say otherwise. Read by Settings › Approvals and onboarding.
   */
  podMode: protectedProcedure.query(async ({ ctx }) => {
    const state = await readPodGovernanceMode(db);
    return { ...state, canManage: await isPodAdmin(ctx.userId) };
  }),

  /**
   * Put the pod in a mode: each switch it is made of, through the one
   * class-row writer. Pod-admin only, humans only, with the reversible
   * default's step-up.
   */
  setPodMode: credentialProcedure
    .input(presenceInput)
    .input(z.object({ mode: z.enum(["optimistic", "careful"]) }))
    .mutation(async ({ ctx, input }) => {
      await assertPodAdmin(ctx.userId);
      return setPodGovernanceMode(db, {
        mode: input.mode,
        userId: ctx.userId,
      });
    }),

  /**
   * Set one of the pod's governance settings, through the gov-config
   * store-write (versioned): a number within its range, or one of a choice
   * setting's options (`governance.read_recipe_trust`). Pod-admin only,
   * humans only, with step-up.
   */
  setPodSetting: credentialProcedure
    .input(presenceInput)
    .input(
      z
        .object({
          key: z.enum([...POD_NUMBER_SETTING_KEYS, ...POD_CHOICE_SETTING_KEYS]),
          value: z.union([z.number().int(), z.string().min(1).max(64)]),
        })
        .superRefine(({ key, value }, ctx) => {
          if (isPodChoiceSettingKey(key)) {
            if (!isPodChoiceValue(key, value)) {
              ctx.addIssue({
                code: z.ZodIssueCode.custom,
                path: ["value"],
                message: `One of: ${POD_CHOICE_SETTINGS[key].options.join(", ")}.`,
              });
            }
            return;
          }
          const { min, max } = POD_NUMBER_SETTINGS[key];
          if (typeof value !== "number" || value < min || value > max) {
            ctx.addIssue({
              code: z.ZodIssueCode.custom,
              path: ["value"],
              message: `From ${min} to ${max}.`,
            });
          }
        })
    )
    .mutation(async ({ ctx, input }) => {
      await assertPodAdmin(ctx.userId);
      const { key, value } = input;
      // The one gov-config store-write, as every settings change.
      await applyGovConfigChange({
        store: "config_settings",
        op: "set",
        spec: {
          podSetting: isPodChoiceSettingKey(key)
            ? { key, value: String(value) }
            : { key, value: Number(value) },
        },
        createdBy: ctx.userId,
      });
      return {
        value: isPodChoiceSettingKey(key)
          ? await readPodChoiceSetting(db, key)
          : await readPodNumberSetting(db, key),
      };
    }),

  /**
   * Create one rule — the "always approve for X" door. See file header for
   * how the five granularities map to inputs.
   *
   * REPLACING (`replacesRuleIds`): the rows this one takes the place of are
   * revoked in the SAME transaction as the insert, so a reader never sees both
   * or neither (a tool's page changing every AI's verdict, lane W3). Each is
   * gated exactly as `revoke` gates it; the person's proof names them, since
   * they are part of this call's input.
   */
  create: credentialProcedure
    .input(presenceInput)
    .input(CreateInputSchema)
    .input(
      z.object({
        replacesRuleIds: z.array(z.string().uuid()).max(20).optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      // A Settings switch owns its pod row (one active row each): a second one
      // written here would make the switch read either of two rows.
      if (isRootSwitchRule(input)) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: `ROOT_SWITCH: "${input.targetPattern}" is a Settings switch; switch it in Settings › Purpose and defaults.`,
        });
      }
      // A rule that can never fire is refused, not stored (B3). An exact action
      // key behind a non-widenable floor resolves ABOVE the rule store (rung
      // 2.8), so an `auto` row there would be a success toast for a grant that
      // does nothing. The answer comes from the engine itself, never a list here.
      if (input.verdict === "auto" && input.targetKind === "action") {
        const floor = await nonWidenableFloorAtPod(db, input.targetPattern);
        if (floor) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: `NON_WIDENABLE_FLOOR (${floor}): "${input.targetPattern}" always needs review — no governance rule can auto-approve it.`,
          });
        }
      }
      // The same for a capability the gate never widens (a public post, a
      // verb declaring `metadata.proposeOnly`): the one derivation it reads.
      if (
        input.verdict === "auto" &&
        input.targetKind === "capability" &&
        !(await actionsMayRunOnTheirOwn([input.targetPattern])).get(
          input.targetPattern
        )
      ) {
        throw new TRPCError({
          code: "PRECONDITION_FAILED",
          message: `"${input.targetPattern}" publishes in public or cannot be undone: it always asks you first.`,
          cause: { reasonCode: ACTION_ALWAYS_ASKS },
        });
      }
      // A tool action that runs without asking is the PERSON's to allow
      // (founder, 21 Nov 2026, answer 11): an AI's credential or an app's
      // sign-in never writes it, here or through `setActionMode`, or an agent
      // could let its own verb run without review.
      if (input.verdict === "auto" && input.targetKind === "capability") {
        assertPersonSetsActionMode(ctx);
      }

      await assertCanManageRule(ctx.userId, input);
      await assertNotAgentOnAppAgent(
        input.principalKind === "agent" ? input.agentUserId : null,
        ctx
      );
      if (input.targetKind === "connection") {
        await assertOwnsConnection(ctx.userId, input.targetPattern);
      }
      if (input.targetSubjectId && input.targetSubjectVersion != null) {
        await assertPersonAllowsPlaybook(ctx, {
          playbookId: input.targetSubjectId,
          version: input.targetSubjectVersion,
          scopeKind: input.scopeKind,
          workspaceId: input.workspaceId ?? null,
        });
      }
      // The rows it replaces, each gated as `revoke` gates it, BEFORE anything
      // is written: one the caller may not take back refuses the whole call.
      const replaced = await readRevocableRules(
        ctx,
        input.replacesRuleIds ?? []
      );

      // A playbook's approval also writes what its runs need, from the one
      // manifest (`needs-approval.ts`), read BEFORE anything is written. A
      // tick must name a verb of that manifest.
      const needsPlan =
        input.targetSubjectId && input.targetSubjectVersion != null
          ? await planPlaybookNeedsApproval({
              playbookId: input.targetSubjectId,
              userId: ctx.userId,
              ticked: input.tickedVerbIds ?? [],
            })
          : null;
      if (needsPlan) {
        const named = new Set([
          ...needsPlan.allowed,
          ...needsPlan.asksEachTime.map((a) => a.verbId),
        ]);
        const stray = (input.tickedVerbIds ?? []).filter((v) => !named.has(v));
        if (stray.length > 0) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: `Not something this playbook needs: ${stray.join(", ")}`,
          });
        }
      }

      const insertRule = (handle: Pick<typeof db, "insert">) =>
        handle
          .insert(governanceRules)
          .values({
            principalKind: input.principalKind,
            agentUserId:
              input.principalKind === "agent" ? input.agentUserId : null,
            principalClass:
              input.principalKind === "class" ? input.principalClass : null,
            scopeKind: input.scopeKind,
            workspaceId:
              input.scopeKind === "workspace" ? input.workspaceId : null,
            targetKind: input.targetKind,
            targetPattern: input.targetPattern,
            targetProfile:
              input.targetKind === "profile" ? input.targetProfile : null,
            targetSubjectId: input.targetSubjectId ?? null,
            targetSubjectVersion: input.targetSubjectVersion ?? null,
            // The person whose agents a rule naming one object covers.
            principalOwnerId: input.targetSubjectId ? ctx.userId : null,
            verdict: input.verdict,
            sourceProposalId: input.sourceProposalId ?? null,
            // PROVENANCE (display only, never an enforcement input): this is the
            // ONLY door where a HUMAN authors a rule directly, so it is the only
            // one allowed to stamp the `user:` namespace. The settings mirror
            // (`syncAutoApproveRules`) stamps `system:settings-mirror:<id>`, so a
            // machine-minted grant never reads as deliberately authored.
            createdBy: authoredCreatedBy(ctx.userId),
            expiresAt: input.expiresAt ?? null,
          })
          .returning();
      const [rule] =
        replaced.length === 0 && !needsPlan
          ? await insertRule(db)
          : await db.transaction(async (tx) => {
              const rows = await insertRule(tx);
              await revokeRulesIn(tx, replaced);
              if (needsPlan) await writeNeedsRules(tx, needsPlan, ctx.userId);
              return rows;
            });
      // A newer approval of the same object by the same person, for the same
      // principal and place, replaces their older ones (they name a version
      // that no longer runs), with the seeds copied from them; before this
      // rule is seeded, so its own seed is never caught. Another person's
      // approvals are left alone.
      if (rule?.targetSubjectId) {
        await revokeReplacedSubjectRules(rule, ctx.userId);
      }
      // The same rule for the agent's box, when the box is the agent's
      // (host-seed.ts). A seed that fails leaves the box asking: stricter.
      if (rule) await seedHostRules(db, [rule]);

      return {
        rule,
        // What the approval covers: the verbs that run without asking and the
        // ones that ask each time (and why); null for any other rule.
        needs: needsPlan
          ? {
              allowed: needsPlan.allowed,
              asksEachTime: needsPlan.asksEachTime,
              changed: needsPlan.changed,
              unresolved: needsPlan.unresolved,
            }
          : null,
      };
    }),

  /**
   * The caller's own active rules naming ONE object (0420), e.g. whether their
   * agents may run a playbook without asking (`playbookPreApprovalState`), and
   * for a playbook whether a run of it can start on such an approval at all
   * (`preApproval`, the run's own derivation: `preApprovalEligibility`). Same
   * visibility as `listAll`: pod rules and the caller's visible spaces only.
   * `preApproval` is null when the subject is no playbook the caller can read.
   */
  forSubject: protectedProcedure
    .input(z.object({ subjectId: z.string().uuid() }))
    .query(async ({ ctx, input }) => {
      const [rows, playbook] = await Promise.all([
        db.query.governanceRules.findMany({
          where: and(
            activeRulePredicate(),
            eq(governanceRules.targetSubjectId, input.subjectId),
            eq(governanceRules.principalOwnerId, ctx.userId),
            userVisibleWhere(governanceRules.workspaceId, ctx.userId)
          ),
          orderBy: [desc(governanceRules.createdAt)],
        }),
        scopedDb(AccessContext.from(ctx)).findFirst<
          Pick<
            typeof playbooks.$inferSelect,
            "id" | "version" | "executor" | "runner" | "stages" | "tools"
          >
        >(playbooks, {
          where: eq(playbooks.id, input.subjectId),
          columns: {
            id: true,
            version: true,
            executor: true,
            runner: true,
            stages: true,
            tools: true,
          },
        }),
      ]);
      return {
        rules: await mapRulesWithAgentLabels(rows),
        preApproval: playbook
          ? await preApprovalEligibility({ playbook, userId: ctx.userId })
          : null,
      };
    }),

  /**
   * THE TRUST LADDER, read: for each card (a proposal the caller can see), the
   * rung it sits on, the next-rung offer (or `null`), and the exact rule
   * accepting it would write. Projected here because only the server may read
   * the engine's reversibility class — `@synap-core/types/trust-ladder`.
   * An id the caller cannot see is omitted, like one that does not exist.
   */
  nextRungs: protectedProcedure
    .input(
      z.object({
        proposalIds: z.array(z.string().uuid()).max(NEXT_RUNG_BATCH_MAX),
      })
    )
    .query(async ({ ctx, input }) => ({
      rungs: await readNextRungs({
        userId: ctx.userId,
        proposalIds: input.proposalIds,
      }),
    })),
  /**
   * "Always", read (design c38564eb, B1/B5): for one request the caller can
   * see, the kind a standing rule would name and, per approve level, the
   * WAITING requests that rule would decide — a dry run over pending rows
   * (the resolver's matcher, floors included), never `retroImpact`'s upper
   * bound. Read only: approving them is the person's separate, opt-in
   * `proposals.batchApprove`, each with its own receipt. Humans only.
   */
  alwaysFor: protectedProcedure
    .input(z.object({ proposalId: z.string().uuid() }))
    .query(async ({ ctx, input }) =>
      readAlwaysFor({ userId: ctx.userId, proposalId: input.proposalId })
    ),
  /**
   * Settings › Trust rules › Calibration, "Always approved": the kinds of work
   * the caller can see that an agent has EARNED (`streak.met`) and no rule
   * covers yet, each as the projection of its newest approval. Accepting one
   * is `proposeNextRung` on that card — the same guards, the same back half.
   * Humans only, like the rest of the ladder. `readable: false` = the history
   * could not be read, so nothing is offered (decision e8939070).
   */
  alwaysApproved: protectedProcedure.query(async ({ ctx }) =>
    readAlwaysApproved({ userId: ctx.userId })
  ),
  /**
   * THE TRUST LADDER, write: accept a card's next rung ("Next time, do it and
   * tell me"). Writes the NARROWEST rule (agent × workspace × exact action ×
   * profile, `auto`) — never past a floor, never on an irreversible write
   * (refused PRECONDITION_FAILED `NO_NEXT_RUNG`).
   *
   * WHO GRANTS: exactly the gate `create` applies (`assertCanManageRule`). A
   * caller who passes it — the agent's owner acting on their own card, or a pod
   * admin — IS the approver, so the rule is written now (`created`). Anyone
   * else who can see the card files a pending `settings.update` for the
   * agent's owner (`proposed`). An identical active rule answers
   * `already_covered`. Humans only: a Kratos `protectedProcedure`, never on
   * the agent (Hub/MCP) doors — an agent does not widen its own lane.
   */
  proposeNextRung: credentialProcedure
    .input(presenceInput)
    .input(
      z.object({
        itemRef: z.object({
          kind: z.literal("proposal"),
          id: z.string().uuid(),
        }),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const row = await loadVisibleNextRungRow(ctx.userId, input.itemRef.id);
      const { rule } = projectNextRung(row, await floorsYieldFor([row]));
      let mayGrant = false;
      if (rule) {
        try {
          await assertCanManageRule(ctx.userId, {
            scopeKind: rule.scopeKind,
            workspaceId: rule.workspaceId ?? null,
            principalKind: rule.principalKind,
            agentUserId: rule.agentUserId ?? null,
          });
          mayGrant = true;
        } catch (err) {
          if (!(err instanceof TRPCError) || err.code !== "FORBIDDEN")
            throw err;
        }
      }
      return fileNextRung({ userId: ctx.userId, row, mayGrant });
    }),
  /**
   * WIDEN one matrix cell's probe (agent routing W3): the narrowest `auto` rule
   * for that agent × space × action × kind (`services/governance/widen-cell.ts`),
   * filed through the trust ladder's back half (`fileRuleGrant`).
   *
   * WHO GRANTS (founder decision 8, 2026-10-14): the agent's OWNER (or a pod
   * admin on an agent nobody owns) who passes `assertCanManageRule` writes the
   * rule now (`created`). A pod admin on ANOTHER user's agent files a pending
   * `settings.update` for that owner (`proposed`) — the admin's pod reach is
   * never a direct grant on someone else's agent. Anyone else: FORBIDDEN.
   * Humans only (Kratos `protectedProcedure`); an agent never widens itself.
   */
  widenCell: credentialProcedure
    .input(presenceInput)
    .input(
      z.object({
        agentUserId: z.string().min(1),
        workspaceId: z.string().uuid().nullable(),
        action: z.string().regex(/^[A-Za-z_]+\.[A-Za-z_.]+$/),
        profileSlug: z.string().min(1).nullable(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const owner = await loadAgentOwner(input.agentUserId);
      const podAdmin = await isPodAdmin(ctx.userId);
      const owns = owner === ctx.userId || (owner === null && podAdmin);
      if (!owns && !podAdmin) {
        throw new TRPCError({
          code: "FORBIDDEN",
          message: "You do not own this agent — cannot widen what it may do",
        });
      }
      const rule = await draftMatrixWiden(input, owner);
      let mayGrant = false;
      if (owns) {
        try {
          await assertCanManageRule(ctx.userId, {
            scopeKind: rule.scopeKind,
            workspaceId: rule.workspaceId ?? null,
            principalKind: rule.principalKind,
            agentUserId: rule.agentUserId ?? null,
          });
          mayGrant = true;
        } catch (err) {
          if (!(err instanceof TRPCError) || err.code !== "FORBIDDEN")
            throw err;
        }
      }
      return fileRuleGrant({
        userId: ctx.userId,
        rule,
        mayGrant,
        fromProposalId: null,
      });
    }),
  /**
   * Each action's pod-wide run mode (`services/governance/action-mode.ts`):
   * runs on its own, asks first, or never, for every AI. Read by a tool's
   * page and by an approval's "Approve always". A pure read of the rules.
   */
  actionModes: protectedProcedure
    .input(
      z.object({
        actions: z.array(z.string().min(1)).max(ACTION_MODES_BATCH_MAX),
      })
    )
    .query(async ({ input }) => ({
      modes: await readActionModes(input.actions),
    })),
  /**
   * Set ONE action's run mode for every AI on the whole pod: the person's
   * "runs on its own / asks first / never" on a tool's page, and the rule half
   * of "Approve always" on a request (`sourceProposalId`, a request that runs
   * this action). Pod-wide, so a pod admin (`assertCanManageRule`). A person
   * only: an AI's credential and a scoped key (an app's sign-in) are refused,
   * before anything is read. A public post never runs on its own
   * (`ACTION_ALWAYS_ASKS`). Undo = set it back; the rules list shows it too.
   */
  setActionMode: credentialProcedure
    .input(
      z.object({
        action: z.string().min(1).max(200),
        mode: z.enum(ACTION_RUN_MODES),
        sourceProposalId: z.string().uuid().optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      assertPersonSetsActionMode(ctx);
      await assertCanManageRule(ctx.userId, {
        scopeKind: "pod",
        principalKind: "any",
      });
      return writeActionMode({
        userId: ctx.userId,
        action: input.action,
        mode: input.mode,
        ...(input.sourceProposalId
          ? { sourceProposalId: input.sourceProposalId }
          : {}),
      });
    }),
  /**
   * Revoke a rule (soft — sets revokedAt). Gated identically to `create`:
   * whoever could have created this rule may undo it. `moreIds`: other rules
   * taken back in the SAME transaction, each gated the same way (a slot whose
   * rows tie, cleared by one call from a tool's page; lane W3).
   */
  revoke: protectedProcedure
    .input(
      z.object({
        id: z.string().uuid(),
        moreIds: z.array(z.string().uuid()).max(20).optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const existing = await db.query.governanceRules.findFirst({
        where: eq(governanceRules.id, input.id),
      });

      if (!existing) {
        throw new TRPCError({ code: "NOT_FOUND", message: "Rule not found" });
      }
      const more = await readRevocableRules(
        ctx,
        (input.moreIds ?? []).filter((id) => id !== input.id)
      );
      if (existing.revokedAt && more.length === 0) {
        return { rule: existing };
      }

      if (!existing.revokedAt) await assertMayRevokeRule(ctx, existing);
      const rules = [...(existing.revokedAt ? [] : [existing]), ...more];

      // An agent's approval seeded on its box goes with it (host-seed.ts), in
      // the same transaction: a rule revoked while its seed stays would leave
      // the box allowed, and a retry stops at `revokedAt` above. Several rules,
      // or one that carries a seed, go in one transaction; one that cannot
      // carry a seed is revoked alone.
      // A playbook's approval ends with the rows it wrote from its needs.
      const endsNeeds = rules.filter(
        (r) =>
          r.targetSubjectId &&
          r.targetPattern === PLAYBOOK_RUN_ACTION &&
          r.principalOwnerId
      );
      const revoked =
        rules.length > 1 || endsNeeds.length > 0 || rules.some(mayCarryHostSeed)
          ? await db.transaction(async (tx) => {
              const done = await revokeRulesIn(tx, rules);
              for (const r of endsNeeds) {
                await revokeNeedsRules(
                  tx,
                  r.targetSubjectId!,
                  r.principalOwnerId!
                );
              }
              return done;
            })
          : await revokeRulesIn(db, rules);
      // One rule: the row the update returned, as before; several: this id's.
      const rule =
        (rules.length === 1
          ? revoked[0]
          : revoked.find((r) => r.id === input.id)) ?? existing;

      return { rule };
    }),
});
