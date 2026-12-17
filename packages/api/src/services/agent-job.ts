/**
 * The Duty door (plan "Computer once, agents inside" rev 3 §6-§7, D1/D9;
 * duties: founder decisions of 30 Nov 2026 on proposal 76e083c6): a person
 * sets what an agent is FOR — its duty (`role` on the wire, a slug of the
 * pod's duty catalog, `agent_duties`) — and, for an agent made before seats,
 * the OS user it runs as. Same id, history, rules, bindings and key: no
 * re-key and no downtime.
 *
 * Only a duty the pod lists is accepted (`resolveAgentDutyForTrpc`): never
 * free text. Since 0506 a duty IS a personality, and this is the door that
 * sets an agent's DEFAULT personality (`personalities.setAgentDefault` calls
 * it): a pod-wide one, or one of its person's own. Setting a duty NEVER renames the agent (founder: "name and duty
 * are separate"); renaming is its own action (`agentUsers.update`). The
 * duty's skills ride with it as the agent's `duty` preset.
 *
 * Person-only (the router refuses every key) and owner-only. The duty is
 * never part of the identity (0530: one agent per person, engine, computer
 * and seat), so a duty change never collides; a seat given to an agent made
 * before seats is refused when another agent already holds that place, and a
 * seat change on an agent that already has one is refused (another OS user
 * is a new agent: it is a new place). Audited.
 */
import { TRPCError } from "@trpc/server";
import { and, db, eq, ne, isNull } from "@synap/database";
import { users } from "@synap/database/schema";
import {
  MACHINE_AGENT_TYPE,
  isUnclaimedSeat,
  isValidSeat,
} from "@synap-core/types/agents";
import { auditLog } from "../utils/audit-log.js";
import {
  resolveAgentDutyForTrpc,
  syncAgentDutyPractices,
} from "./agent-duties.js";

export interface SetAgentJobInput {
  callerId: string;
  agentUserId: string;
  /** The duty's slug, or null for General (the engine's own agent). */
  role: string | null;
  /** The OS user it runs as — only for an agent that has none yet. */
  seat?: string | null;
}

export interface SetAgentJobResult {
  agentUserId: string;
  role: string | null;
  /** The duty set, named; null for General. */
  duty: { slug: string; label: string } | null;
  /** Its name, unchanged by the duty. */
  name: string | null;
  seat: string | null;
}

export async function setAgentJob(
  input: SetAgentJobInput
): Promise<SetAgentJobResult> {
  // Owner-only door: the caller is the agent's person, so their own
  // personalities are theirs to give it (0506).
  const duty = await resolveAgentDutyForTrpc({
    role: input.role,
    ownerUserId: input.callerId,
  });
  const role = duty?.slug ?? null;

  const [agent] = await db
    .select({
      id: users.id,
      name: users.name,
      agentType: users.agentType,
      hostUserId: users.hostUserId,
      hostSeat: users.hostSeat,
      agentRole: users.agentRole,
      createdByUserId: users.createdByUserId,
    })
    .from(users)
    .where(and(eq(users.id, input.agentUserId), eq(users.userType, "agent")))
    .limit(1);
  // Not the caller's: the same answer as a missing one.
  if (
    !agent ||
    !agent.agentType ||
    agent.agentType === MACHINE_AGENT_TYPE ||
    agent.createdByUserId !== input.callerId
  )
    throw new TRPCError({ code: "NOT_FOUND", message: "Agent not found." });

  let seat = agent.hostSeat;
  const askedSeat = input.seat?.trim() || null;
  if (askedSeat !== null && askedSeat !== agent.hostSeat) {
    if (!agent.hostUserId)
      throw new TRPCError({
        code: "BAD_REQUEST",
        message: "This agent runs on no computer, so it has no OS user.",
      });
    if (!isValidSeat(askedSeat))
      throw new TRPCError({
        code: "BAD_REQUEST",
        message: "An OS user name has no colon and no space.",
      });
    if (!isUnclaimedSeat(agent.hostSeat))
      throw new TRPCError({
        code: "BAD_REQUEST",
        message:
          "This agent already runs as another OS user. Add a new agent for this one instead.",
      });
    seat = askedSeat;
  }

  // The place it would take must be free (0530's unique index, checked
  // first so the refusal names the holder). The duty is not in it.
  const [holder] = await db
    .select({ id: users.id, name: users.name })
    .from(users)
    .where(
      and(
        ne(users.id, agent.id),
        eq(users.userType, "agent"),
        eq(users.createdByUserId, input.callerId),
        eq(users.agentType, agent.agentType),
        eq(users.isPersonalAgent, false),
        // The index's own predicates: a template's row and a computer never
        // hold a place.
        isNull(users.agentTemplate),
        ne(users.agentType, MACHINE_AGENT_TYPE),
        agent.hostUserId
          ? eq(users.hostUserId, agent.hostUserId)
          : isNull(users.hostUserId),
        seat ? eq(users.hostSeat, seat) : isNull(users.hostSeat)
      )
    )
    .limit(1);
  if (holder) taken(holder.name);

  try {
    await db.transaction(async (tx) => {
      await tx
        .update(users)
        .set({ agentRole: role, hostSeat: seat, updatedAt: new Date() })
        .where(eq(users.id, agent.id));
      if (role !== agent.agentRole)
        await syncAgentDutyPractices(tx, agent.id, duty);
    });
  } catch (err) {
    // A concurrent change took it between the check and the write.
    if (/unique|duplicate/i.test(String((err as Error)?.message))) taken(null);
    throw err;
  }

  void auditLog({
    subjectType: "agent_user",
    action: "update",
    phase: "completed",
    subjectId: agent.id,
    userId: input.callerId,
    workspaceId: null,
    data: {
      kind: "agent_job",
      before: { role: agent.agentRole, seat: agent.hostSeat },
      after: { role, seat },
    },
  });
  return {
    agentUserId: agent.id,
    role,
    duty: duty ? { slug: duty.slug, label: duty.label } : null,
    name: agent.name,
    seat,
  };
}

function taken(holderName: string | null): never {
  throw new TRPCError({
    code: "CONFLICT",
    message: holderName
      ? `${holderName} already runs on this computer for this OS user.`
      : "Another agent already runs on this computer for this OS user.",
  });
}
