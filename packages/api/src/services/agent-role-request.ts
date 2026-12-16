/**
 * A ROLE asked for an agent by a KEY (0530: one agent per program per
 * computer; a role is worn, never a second agent). A key never wears a role
 * by itself: the person decides.
 *
 *   - Asked with a new connection (`/setup/agent` minting a pending key):
 *     the role rides on that `agent/connect` request and is worn when the
 *     person approves it (`approvePendingAgentKey`).
 *   - Asked of an agent that already works on this computer (its live key
 *     for this instance, `alreadyValid`): a small `agent/wear_role` request
 *     the person approves (`requestAgentRole`); its executor wears it
 *     (`routers/proposals/executors/agent.ts`).
 *
 * Every answer of `/setup/agent` that was asked a role says what happened to
 * it (`AgentRoleAnswer`), so the computer never claims a role the pod did not
 * give.
 */

import {
  and,
  db,
  eq,
  drizzleSql,
  insertPendingProposal,
  proposals,
  ProposalStatus,
} from "@synap/database";
import type { AgentDuty } from "@synap-core/types/agents";
import { openLink } from "../utils/deep-links.js";
import { agentWearsRole } from "./personalities/agent-personalities.js";

export const AGENT_WEAR_ROLE_TARGET_TYPE = "agent";
export const AGENT_WEAR_ROLE_PROPOSAL_TYPE = "wear_role";

/**
 * What `/setup/agent` did with the role it was asked (`role` on its answer).
 *   worn          given now (an operator credential, never a key);
 *   already       the agent already had it;
 *   proposed      a request the person approves (`proposalId`, `reviewUrl`);
 *   on_approval   rides on the pending connection: given when it is approved;
 *   not_wearable  no role its person can give has this slug: nothing changed.
 */
export interface AgentRoleAnswer {
  slug: string;
  label: string | null;
  state: "worn" | "already" | "proposed" | "on_approval" | "not_wearable";
  proposalId?: string;
  reviewUrl?: string;
}

/** The role a stored request carries (`agent/connect` or `agent/wear_role`). */
export interface AskedAgentRole {
  slug: string;
  label: string | null;
}

/** The stored shape of the role a request carries; null when it names none. */
export function readAskedAgentRole(data: unknown): AskedAgentRole | null {
  const outer = (data ?? {}) as Record<string, unknown>;
  const inner = (
    outer.role === undefined && outer.data ? outer.data : outer
  ) as Record<string, unknown>;
  const role = inner.role;
  if (!role || typeof role !== "object") return null;
  const { slug, label } = role as Record<string, unknown>;
  if (typeof slug !== "string" || !slug.trim()) return null;
  return {
    slug: slug.trim(),
    label: typeof label === "string" && label.trim() ? label.trim() : null,
  };
}

/** The role a request carries, as the connection request stores it. */
export function askedAgentRoleOf(duty: AgentDuty): AskedAgentRole {
  return { slug: duty.slug, label: duty.label };
}

/**
 * Ask the person to let `agentUserId` wear `duty` (an `agent/wear_role`
 * request). Asks nothing when the agent already wears it, and joins the
 * request already waiting for the same agent and role.
 */
export async function requestAgentRole(input: {
  agentUserId: string;
  /** The agent's person: the request is theirs to decide. */
  ownerUserId: string;
  agentName: string;
  duty: AgentDuty;
}): Promise<AgentRoleAnswer> {
  const { duty } = input;
  const asked = { slug: duty.slug, label: duty.label };
  if (await agentWearsRole(input.agentUserId, duty.slug))
    return { ...asked, state: "already" };

  const [waiting] = await db
    .select({ id: proposals.id })
    .from(proposals)
    .where(
      and(
        eq(proposals.targetType, AGENT_WEAR_ROLE_TARGET_TYPE),
        eq(proposals.proposalType, AGENT_WEAR_ROLE_PROPOSAL_TYPE),
        eq(proposals.targetId, input.agentUserId),
        eq(proposals.status, ProposalStatus.PENDING),
        drizzleSql`${proposals.data}->'role'->>'slug' = ${duty.slug}`
      )
    )
    .limit(1);
  if (waiting)
    return {
      ...asked,
      state: "proposed",
      proposalId: waiting.id,
      reviewUrl: openLink(waiting.id),
    };

  // The pod's own db handle, named: never the package's internal default.
  const { proposal } = await insertPendingProposal(
    {
      workspaceId: null,
      // Literals, so the approval-half tripwire's pair scan sees this filing.
      targetType: "agent",
      targetId: input.agentUserId,
      proposalType: "wear_role",
      data: {
        agentUserId: input.agentUserId,
        name: input.agentName,
        role: asked,
        // What the person gives it, read by the shared duty reading.
        duty: {
          label: duty.label,
          sentence: duty.sentence,
          skills: duty.skills,
          writeMode: duty.writeMode,
          worker: duty.worker,
        },
        summary: `${input.agentName} asks to also be ${duty.label}`,
        reasoning: `A computer asked for ${input.agentName} to be ${duty.label} too. One agent per program on a computer: approving gives it this role, nothing else changes.`,
      },
      createdBy: input.ownerUserId,
      proposedByUserId: null,
      subjectUserId: input.ownerUserId,
    },
    db
  );
  return {
    ...asked,
    state: "proposed",
    proposalId: proposal.id,
    reviewUrl: openLink(proposal.id),
  };
}
