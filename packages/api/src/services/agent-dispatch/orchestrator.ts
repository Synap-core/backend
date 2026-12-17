/**
 * THE DESIGNATED ORCHESTRATOR (founder decisions, 15 Dec 2026, orchestration
 * plan 50e1ee8e §2): any agent a person owns can orchestrate their work,
 * Synap AI by default, switchable, one at a time.
 *
 * Stored on the person's own preferences row
 * (`user_preferences.orchestrator_agent_id`, 0534). NULL = Synap AI (the
 * person's personal agent). One row per person, so one orchestrator at a
 * time.
 *
 * Written ONLY here, by a person: an AI never appoints the orchestrator, so
 * every door refuses an agent caller before calling `setOrchestrator`
 * (`agentUsers.setOrchestrator`, `PUT /api/hub/agents/orchestrator`). The
 * agent must be the person's own (the lineage door, `ownAgentUserFilter`;
 * not `ownedAgentIds`, a pick floor only `route()` calls), an
 * agent and not a computer, not an app's own agent, and not paused. Naming
 * the person's own Synap AI stores NULL: it is the default.
 *
 * Read by the roster (`orchestrator: true` on the designated row) and the
 * intelligence service through it. A pointer whose agent is gone or no longer
 * the person's reads as NULL (Synap AI): the reader joins, never trusts the
 * id alone. A role is guidance, never a grant: being the orchestrator grants
 * nothing.
 */

import { TRPCError } from "@trpc/server";
import {
  and,
  db,
  drizzleSql,
  eq,
  findPersonalAgentUserId,
  isNull,
  notAnAppAgent,
  userPreferences,
  users,
} from "@synap/database";
import type { OrchestratorProof } from "@synap/database/agent-governance";
import { MACHINE_AGENT_TYPE } from "@synap-core/types/agents";
import { auditLog } from "../../utils/audit-log.js";
import { ownAgentUserFilter } from "../agent-identity-service.js";

/**
 * The agent that orchestrates `userId`'s work, or `null` = Synap AI. A
 * pointer naming an agent that is gone, not theirs (the one lineage door,
 * `ownAgentUserFilter`), or paused since it was named reads null. One read.
 */
export async function readOrchestratorAgentId(
  userId: string
): Promise<string | null> {
  const [row] = await db
    .select({ id: users.id })
    .from(userPreferences)
    .innerJoin(users, eq(users.id, userPreferences.orchestratorAgentId))
    .where(
      and(
        eq(userPreferences.userId, userId),
        ownAgentUserFilter(userPreferences.orchestratorAgentId, userId),
        isNull(users.agentPausedAt)
      )
    )
    .limit(1);
  return row?.id ?? null;
}

/**
 * The agent that orchestrates `userId`'s work RIGHT NOW, for the hand-off
 * PROOF and the switch's sentence: the agent the person CHOSE
 * (`user_preferences.orchestrator_agent_id`, read raw), else their Synap AI.
 *
 * A chosen agent that is paused, gone or no longer theirs orchestrates
 * NOTHING (null): it never falls back to Synap AI, which the person did not
 * choose. Only an unset choice means Synap AI, and a paused Synap AI
 * orchestrates nothing either. Read fresh at every hand-off, never cached:
 * a switch or a pause takes effect on the next hand-off.
 *
 * Not {@link readOrchestratorAgentId}: that read folds an unusable pointer
 * into "Synap AI" for routing, which is the right default there and the
 * wrong one for a grant.
 */
export async function currentOrchestratorAgentId(
  userId: string
): Promise<string | null> {
  const [pref] = await db
    .select({ chosen: userPreferences.orchestratorAgentId })
    .from(userPreferences)
    .where(eq(userPreferences.userId, userId))
    .limit(1);
  if (pref?.chosen) return readOrchestratorAgentId(userId);
  const synapAi = await findPersonalAgentUserId(db, userId);
  if (!synapAi) return null;
  const [row] = await db
    .select({ pausedAt: users.agentPausedAt })
    .from(users)
    .where(eq(users.id, synapAi))
    .limit(1);
  return row && !row.pausedAt ? synapAi : null;
}

/**
 * The proof the governance resolver needs before the person's "my
 * orchestrator may hand work without asking" row may match
 * (`OrchestratorProof`): `agentUserId` IS `userId`'s current orchestrator.
 * Null for any other agent: its hand-off asks as before.
 */
export async function orchestratorProof(
  userId: string,
  agentUserId: string
): Promise<OrchestratorProof | null> {
  const current = await currentOrchestratorAgentId(userId);
  return current !== null && current === agentUserId
    ? { agentUserId, forUserId: userId }
    : null;
}

/** Why a named agent cannot be the orchestrator (the door's sentences). */
export const ORCHESTRATOR_REFUSALS = {
  notFound: "No agent has this id.",
  notOwned:
    "Only one of your own agents can orchestrate your work. This agent is not yours.",
  computer:
    "A computer is not an agent: name one of the agents that run on it.",
  app: "An app's own agent cannot orchestrate your work.",
  paused:
    "This agent is paused. Resume it first, then make it your orchestrator.",
} as const;

/**
 * Set (an agent id) or clear (`null` = back to Synap AI) the person's
 * orchestrator. The CALLER must be a person: every door refuses an agent
 * credential before this runs. Throws a TRPCError naming why an agent cannot
 * be the orchestrator; nothing is written then.
 */
export async function setOrchestrator(p: {
  callerId: string;
  agentUserId: string | null;
}): Promise<{ orchestratorAgentId: string | null; synapAi: boolean }> {
  let stored: string | null = null;
  if (p.agentUserId) {
    const [agent] = await db
      .select({
        id: users.id,
        agentType: users.agentType,
        isPersonalAgent: users.isPersonalAgent,
        pausedAt: users.agentPausedAt,
        // TRUE for an agent that is no app's own.
        notApp: drizzleSql<boolean>`${notAnAppAgent(users.id)}`,
        // TRUE for one of the caller's own agents (the one lineage door).
        owned: drizzleSql<boolean>`${ownAgentUserFilter(users.id, p.callerId)}`,
      })
      .from(users)
      .where(and(eq(users.id, p.agentUserId), eq(users.userType, "agent")))
      .limit(1);
    if (!agent) {
      throw new TRPCError({
        code: "NOT_FOUND",
        message: ORCHESTRATOR_REFUSALS.notFound,
      });
    }
    if (!agent.owned) {
      throw new TRPCError({
        code: "FORBIDDEN",
        message: ORCHESTRATOR_REFUSALS.notOwned,
      });
    }
    if (agent.agentType === MACHINE_AGENT_TYPE) {
      throw new TRPCError({
        code: "BAD_REQUEST",
        message: ORCHESTRATOR_REFUSALS.computer,
      });
    }
    if (!agent.notApp) {
      throw new TRPCError({
        code: "BAD_REQUEST",
        message: ORCHESTRATOR_REFUSALS.app,
      });
    }
    if (agent.pausedAt) {
      throw new TRPCError({
        code: "CONFLICT",
        message: ORCHESTRATOR_REFUSALS.paused,
      });
    }
    // The person's own Synap AI is the default: stored as none.
    stored = agent.isPersonalAgent ? null : agent.id;
  }
  const now = new Date();
  await db
    .insert(userPreferences)
    .values({ userId: p.callerId, orchestratorAgentId: stored, updatedAt: now })
    .onConflictDoUpdate({
      target: userPreferences.userId,
      set: { orchestratorAgentId: stored, updatedAt: now },
    });
  await auditLog({
    subjectType: "agent_user",
    action: "update",
    phase: "completed",
    subjectId: stored ?? p.agentUserId ?? p.callerId,
    userId: p.callerId,
    data: { orchestrator: stored, synapAi: stored === null },
  });
  return { orchestratorAgentId: stored, synapAi: stored === null };
}
