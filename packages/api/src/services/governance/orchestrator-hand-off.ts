/**
 * "MY ORCHESTRATOR MAY HAND WORK WITHOUT ASKING" (founder decision 3,
 * orchestration plan 50e1ee8e W0): a person's switch, per space.
 *
 * Stored as ONE `governance_rules` row per person and space: principal
 * `class` / `orchestrator`, `principal_owner_id` = the person, scope
 * `workspace`, target the exact action `focus_session.assign_agent`, verdict
 * `auto`. The resolver matches it only with the hand-off gate's proof that
 * the acting agent is the person's CURRENT orchestrator (`gateAgentHandOff` →
 * `orchestratorProof`), never by `users.agent_type`. A reassign, a removal,
 * another agent and another space still ask.
 *
 * Written ONLY here, by a person (`governanceRules.setOrchestratorHandOff`
 * refuses an agent and a scoped key before calling it). The generic rule door
 * cannot write it (`principalClass` is an enum of `machine` only); the
 * generic revoke takes it back like any rule.
 */
import {
  and,
  authoredCreatedBy,
  db,
  desc,
  eq,
  isNull,
  governanceRules,
  users,
} from "@synap/database";
import {
  ORCHESTRATOR_HAND_OFF_EVENT_KEY,
  ORCHESTRATOR_PRINCIPAL_CLASS,
} from "@synap/database/schema";
import { resolveOrchestratorHandOffLine } from "@synap-core/types/vocabulary";
import { currentOrchestratorAgentId } from "../agent-dispatch/orchestrator.js";

export interface OrchestratorHandOffState {
  workspaceId: string;
  enabled: boolean;
  /** The active row, so a surface can name it; null when off. */
  ruleId: string | null;
  /** The orchestrator the switch is about right now (null = none yet). */
  orchestrator: { agentUserId: string | null; name: string };
  /** The one sentence a surface shows beside the switch (en). */
  line: string;
}

/** The person's active row for the space (the newest, should two race). */
function rowWhere(userId: string, workspaceId: string) {
  return and(
    eq(governanceRules.principalKind, "class"),
    eq(governanceRules.principalClass, ORCHESTRATOR_PRINCIPAL_CLASS),
    eq(governanceRules.principalOwnerId, userId),
    eq(governanceRules.scopeKind, "workspace"),
    eq(governanceRules.workspaceId, workspaceId),
    isNull(governanceRules.revokedAt)
  );
}

/** Read the switch for one space. The caller has checked the space. */
export async function readOrchestratorHandOff(p: {
  userId: string;
  workspaceId: string;
}): Promise<OrchestratorHandOffState> {
  const [[row], agentUserId] = await Promise.all([
    db
      .select({ id: governanceRules.id, verdict: governanceRules.verdict })
      .from(governanceRules)
      .where(rowWhere(p.userId, p.workspaceId))
      .orderBy(desc(governanceRules.createdAt))
      .limit(1),
    currentOrchestratorAgentId(p.userId),
  ]);
  const [agent] = agentUserId
    ? await db
        .select({ name: users.name })
        .from(users)
        .where(eq(users.id, agentUserId))
        .limit(1)
    : [];
  const enabled = row !== undefined && row.verdict === "auto";
  const name = agent?.name?.trim() || "Synap AI";
  return {
    workspaceId: p.workspaceId,
    enabled,
    ruleId: enabled ? row!.id : null,
    orchestrator: { agentUserId, name },
    line: resolveOrchestratorHandOffLine({ enabled, who: name }),
  };
}

/**
 * Switch it. Idempotent: on keeps one active row (any older one is revoked
 * first, in the same transaction), off revokes every active row of the
 * person for the space.
 */
export async function setOrchestratorHandOff(p: {
  userId: string;
  workspaceId: string;
  enabled: boolean;
}): Promise<OrchestratorHandOffState> {
  await db.transaction(async (tx) => {
    await tx
      .update(governanceRules)
      .set({ revokedAt: new Date() })
      .where(rowWhere(p.userId, p.workspaceId));
    if (p.enabled) {
      await tx.insert(governanceRules).values({
        principalKind: "class",
        principalClass: ORCHESTRATOR_PRINCIPAL_CLASS,
        principalOwnerId: p.userId,
        scopeKind: "workspace",
        workspaceId: p.workspaceId,
        targetKind: "action",
        targetPattern: ORCHESTRATOR_HAND_OFF_EVENT_KEY,
        verdict: "auto",
        createdBy: authoredCreatedBy(p.userId),
      });
    }
  });
  return readOrchestratorHandOff(p);
}
