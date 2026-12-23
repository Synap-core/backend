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
  users,
} from "@synap/database";
import type { AgentDuty } from "@synap-core/types/agents";
import { resolveServiceName } from "@synap-core/types/service-marks";
import { openLink } from "../utils/deep-links.js";
import { agentWearsRole } from "./personalities/agent-personalities.js";

export const AGENT_WEAR_ROLE_TARGET_TYPE = "agent";
export const AGENT_WEAR_ROLE_PROPOSAL_TYPE = "wear_role";
/**
 * `/setup/agent`'s refusal (409) of a role asked without `idempotent` of an
 * agent that already works on that instance: the client predates 0530 (it
 * reads `alreadyValid` without a key as an error). The role was still asked
 * (`role`, with its `reviewUrl`).
 */
export const AGENT_ROLE_NEEDS_NEWER_CLI = "AGENT_ROLE_NEEDS_NEWER_CLI";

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
 * Who the request names: the agent by its program, on its computer, as its
 * OS user ("Codex on devbox (OS user antoine)"), as an `agent/connect`
 * request names the computer it came from.
 */
async function agentPlaceName(agentUserId: string): Promise<string> {
  const [agent] = await db
    .select({
      agentType: users.agentType,
      name: users.name,
      hostUserId: users.hostUserId,
      hostSeat: users.hostSeat,
    })
    .from(users)
    .where(eq(users.id, agentUserId))
    .limit(1);
  const program = agent?.agentType
    ? resolveServiceName(agent.agentType)
    : agent?.name?.trim() || "This agent";
  const [computer] = agent?.hostUserId
    ? await db
        .select({ name: users.name })
        .from(users)
        .where(eq(users.id, agent.hostUserId))
        .limit(1)
    : [];
  const on = computer?.name?.trim() ? ` on ${computer.name.trim()}` : "";
  const seat = agent?.hostSeat?.trim()
    ? ` (OS user ${agent.hostSeat.trim()})`
    : "";
  return `${program}${on}${seat}`;
}

/**
 * Ask the person to let `agentUserId` wear `duty` (an `agent/wear_role`
 * request). Asks nothing when the agent already wears it, and joins the
 * request already waiting for the same agent and role. `askedBy` says who
 * asked (a computer, or an approval made by someone else than its person).
 */
export async function requestAgentRole(input: {
  agentUserId: string;
  /** The agent's person: the request is theirs to decide. */
  ownerUserId: string;
  duty: AgentDuty;
  askedBy?: "computer" | "admin_approval";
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

  const who = await agentPlaceName(input.agentUserId);
  const why =
    input.askedBy === "admin_approval"
      ? `A pod admin approved ${who}'s connection, which asked for it to be ${duty.label} too; only its person gives it a role.`
      : `${who} asked from its computer to be ${duty.label} too.`;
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
        name: who,
        role: asked,
        // What the person gives it, read by the shared duty reading.
        duty: {
          label: duty.label,
          sentence: duty.sentence,
          skills: duty.skills,
          writeMode: duty.writeMode,
          worker: duty.worker,
        },
        summary: `${who} asks to also be ${duty.label}`,
        reasoning: `${why} One agent per program on a computer: approving gives it this role, nothing else changes.`,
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

/**
 * The same request for a role read back from a stored request (its slug):
 * resolved among the roles the agent's person can give; one they cannot
 * give asks nothing (`not_wearable`).
 */
export async function requestAgentRoleBySlug(input: {
  agentUserId: string;
  ownerUserId: string;
  role: AskedAgentRole;
  askedBy: "computer" | "admin_approval";
}): Promise<AgentRoleAnswer> {
  const { resolveAgentDuty, UnknownAgentDutyError } =
    await import("./agent-duties.js");
  let duty: AgentDuty | null = null;
  try {
    duty = await resolveAgentDuty({
      role: input.role.slug,
      ownerUserId: input.ownerUserId,
    });
  } catch (err) {
    if (!(err instanceof UnknownAgentDutyError)) throw err;
  }
  if (!duty) return { ...input.role, state: "not_wearable" };
  return requestAgentRole({
    agentUserId: input.agentUserId,
    ownerUserId: input.ownerUserId,
    duty,
    askedBy: input.askedBy,
  });
}
