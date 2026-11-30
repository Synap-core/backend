/**
 * MOVE AN AGENT ONTO A COMPUTER — the one re-host door (founder-approved
 * 29 Nov 2026, pod note 836e13e2; findings 12b90604, 36ae87bd).
 *
 * An agent's computer (`users.host_user_id`, 0320) is part of its identity
 * (creator, engine, computer, OS user, job: 0395's unique index), and it used
 * to be written once: at creation, or by the one-time adoption onto a
 * person's ONLY computer (`adoptComputerlessAgent`). With two computers the
 * old computer-less agent was never moved, so every reconnect minted a
 * second "Claude Code on <computer>" next to it. This door moves the SAME
 * agent (same id, history, rules, posture, keys) onto a computer:
 *
 *   - the computer and the agent belong to the same person (its creator);
 *   - `agentType`, when the caller names it, is the agent's own engine;
 *   - the identity it takes on the computer is free: an agent that already
 *     holds it is REFUSED by name, never merged or replaced;
 *   - an agent reached through the Synap account never runs on a computer;
 *   - who may move it:
 *       `computer` — the computer's OWN key (the CLI worker binding the agent
 *         it runs): only an agent on NO computer, which the move narrows
 *         (its keys are clipped to the computer's reach) — the founder's
 *         adoption rule (Q-D2) made explicit;
 *       `person` — its owner or a pod admin, signed in (the person is
 *         present: `agentUsers.move`): any of the person's agents, including
 *         one on another computer.
 *
 * After the move every key the agent holds is clipped to the computer's live
 * grants (`clipHostedAgentGrants`), and from then on narrowing or revoking
 * the computer reaches it. An agent leaving another computer leaves its OS
 * user there (a seat names an OS user OF that computer); its job stays,
 * unless the move gives it one (`job`): its owner, signed in, may give it a
 * job in the same write, so a place its plain agent cannot take (another
 * agent of its engine already runs there) is taken under that job instead.
 * One write, so a refused move leaves its job as it was. Only the place
 * frees a place: a disconnected or paused agent still holds its own.
 *
 * A refusal is a value (`ok: false`, a stable `code`, one sentence, and the
 * agent already holding the place when that is why) so each door words it
 * its own way: tRPC throws it, the Hub REST door answers it with a status.
 */
import {
  and,
  apiKeys,
  asc,
  db,
  drizzleSql,
  eq,
  inArray,
  isNull,
  ne,
} from "@synap/database";
import { users } from "@synap/database/schema";
import { MACHINE_AGENT_TYPE, type AgentDuty } from "@synap-core/types/agents";
import { resolveAgentDuty, syncAgentDutyPractices } from "./agent-duties.js";
import { resolveServiceName } from "@synap-core/types/service-marks";
import { SYNAP_ACCOUNT_KEY_ORIGIN } from "./synap-account-client.js";
import { clipHostedAgentGrants } from "./key-grant.js";
import { isPodAdmin } from "../utils/workspace-role.js";
import { auditLog } from "../utils/audit-log.js";

/** Who moves the agent, and so what they may move (see the file header). */
export type AgentMoveDoor =
  { kind: "computer" } | { kind: "person"; callerId: string };

export interface MoveAgentInput {
  /** The computer (a `machine` agent user) the agent moves onto. */
  machineUserId: string;
  agentUserId: string;
  /** When named, the agent's engine must be this one. */
  agentType?: string | null;
  door: AgentMoveDoor;
  /**
   * A duty it takes with the move (a slug of the pod's duty catalog, the
   * Duty door's rule, `setAgentJob`): its owner only, signed in (the person
   * door). An unknown duty throws `UnknownAgentDutyError` (the tRPC door
   * resolves it first, `UNKNOWN_AGENT_DUTY`); it never renames.
   */
  job?: { role: string } | null;
}

export type AgentMoveRefusalCode =
  /** No such computer, or no such agent of the computer's person. */
  | "NOT_FOUND"
  /** The engine named is not the agent's. */
  | "WRONG_TYPE"
  /** A computer's key moves only an agent that runs on no computer. */
  | "ALREADY_ON_A_COMPUTER"
  /** Neither its owner nor a pod admin. */
  | "NOT_ALLOWED"
  /** An agent reached through the Synap account runs on no computer. */
  | "SYNAP_ACCOUNT_AGENT"
  /** Another agent already holds this place on the computer. */
  | "TAKEN";

export interface AgentMoveRefusal {
  ok: false;
  code: AgentMoveRefusalCode;
  message: string;
  /** For TAKEN: the agent already on the computer in that place. */
  holder?: { agentUserId: string; name: string | null };
}

export interface AgentMoved {
  ok: true;
  agentUserId: string;
  email: string;
  machineUserId: string;
  computerName: string;
  /** The computer it left; null = it ran on none. */
  fromMachineUserId: string | null;
  /** false = it already ran on this computer: nothing was written. */
  moved: boolean;
  /** Its keys whose grants the clip changed. */
  clippedKeys: number;
}

export type MoveAgentResult = AgentMoved | AgentMoveRefusal;

/**
 * Computers named by the roster's one rule (`machineName`). Imported at call
 * time: machine-roster reads machine-connect, which reads the identity
 * service, which reads this file — a static import would be a module cycle.
 */
async function loadMachineNames(
  ids: readonly string[]
): Promise<Map<string, { id: string; name: string }>> {
  const roster = await import("./machine-roster.js");
  return roster.loadMachineNames(ids);
}

const refuse = (
  code: AgentMoveRefusalCode,
  message: string,
  holder?: AgentMoveRefusal["holder"]
): AgentMoveRefusal => ({
  ok: false,
  code,
  message,
  ...(holder ? { holder } : {}),
});

export async function moveAgentToComputer(
  input: MoveAgentInput
): Promise<MoveAgentResult> {
  const [machine] = await db
    .select({
      id: users.id,
      agentType: users.agentType,
      createdByUserId: users.createdByUserId,
    })
    .from(users)
    .where(eq(users.id, input.machineUserId))
    .limit(1);
  if (
    !machine ||
    machine.agentType !== MACHINE_AGENT_TYPE ||
    !machine.createdByUserId
  )
    return refuse("NOT_FOUND", "That computer is not one of this pod's.");
  const computerName =
    (await loadMachineNames([machine.id])).get(machine.id)?.name ??
    "this computer";

  const [agent] = await db
    .select({
      id: users.id,
      email: users.email,
      name: users.name,
      userType: users.userType,
      agentType: users.agentType,
      isPersonalAgent: users.isPersonalAgent,
      createdByUserId: users.createdByUserId,
      hostUserId: users.hostUserId,
      hostSeat: users.hostSeat,
      agentRole: users.agentRole,
    })
    .from(users)
    .where(eq(users.id, input.agentUserId))
    .limit(1);
  // Not the computer's person's agent: the same answer as a missing one.
  if (
    !agent ||
    agent.userType !== "agent" ||
    !agent.agentType ||
    agent.agentType === MACHINE_AGENT_TYPE ||
    agent.isPersonalAgent ||
    agent.createdByUserId !== machine.createdByUserId
  )
    return refuse(
      "NOT_FOUND",
      `No agent of ${computerName}'s person has this id.`
    );
  const engine = resolveServiceName(agent.agentType);
  if (input.agentType && input.agentType !== agent.agentType)
    return refuse(
      "WRONG_TYPE",
      `This agent is ${engine}, not ${resolveServiceName(input.agentType)}.`
    );

  if (input.door.kind === "person") {
    const callerId = input.door.callerId;
    if (agent.createdByUserId !== callerId && !(await isPodAdmin(callerId)))
      return refuse(
        "NOT_ALLOWED",
        "Only the person who connected this agent, or a pod admin, can move it."
      );
  }

  // A job given with the move: the Job door's rule (owner only, signed in).
  const job = input.job ?? null;
  if (
    job &&
    (input.door.kind !== "person" ||
      agent.createdByUserId !== input.door.callerId)
  )
    return refuse(
      "NOT_ALLOWED",
      "Only the person who connected this agent can give it a duty."
    );
  if (job && agent.hostUserId === machine.id)
    return refuse(
      "ALREADY_ON_A_COMPUTER",
      `${engine} already runs on ${computerName}. Give it its duty on its own page.`
    );

  if (agent.hostUserId === machine.id)
    return {
      ok: true,
      agentUserId: agent.id,
      email: agent.email,
      machineUserId: machine.id,
      computerName,
      fromMachineUserId: machine.id,
      moved: false,
      clippedKeys: 0,
    };

  if (agent.hostUserId && input.door.kind === "computer") {
    const from =
      (await loadMachineNames([agent.hostUserId])).get(agent.hostUserId)
        ?.name ?? "another computer";
    return refuse(
      "ALREADY_ON_A_COMPUTER",
      `${engine} already runs on ${from}. Only its person, signed in, can move it to ${computerName}.`
    );
  }

  const [viaAccount] = await db
    .select({ id: apiKeys.id })
    .from(apiKeys)
    .where(
      and(
        eq(apiKeys.userId, agent.id),
        eq(apiKeys.origin, SYNAP_ACCOUNT_KEY_ORIGIN)
      )
    )
    .limit(1);
  if (viaAccount)
    return refuse(
      "SYNAP_ACCOUNT_AGENT",
      `${engine} is reached through your Synap account, so it runs on no computer.`
    );

  // Only a duty the pod lists (never free text); the duty never renames it.
  const duty: AgentDuty | null = job
    ? await resolveAgentDuty({ role: job.role })
    : null;

  // Its OS user belongs to the computer it leaves; its duty goes with it,
  // or the duty the move gives it.
  const seat = agent.hostUserId ? null : agent.hostSeat;
  const role = job ? (duty?.slug ?? null) : agent.agentRole;
  const name = agent.name;

  // The place it takes must be free (0395's unique index, checked first so
  // the refusal names the holder).
  const [holder] = await db
    .select({ id: users.id, name: users.name })
    .from(users)
    .where(
      and(
        ne(users.id, agent.id),
        eq(users.userType, "agent"),
        eq(users.createdByUserId, agent.createdByUserId),
        eq(users.agentType, agent.agentType),
        eq(users.isPersonalAgent, false),
        eq(users.hostUserId, machine.id),
        seat ? eq(users.hostSeat, seat) : isNull(users.hostSeat),
        role ? eq(users.agentRole, role) : isNull(users.agentRole)
      )
    )
    .limit(1);
  if (holder) return taken(holder, engine, computerName, role);

  let updated: { id: string }[];
  try {
    updated = await db
      .update(users)
      .set({
        hostUserId: machine.id,
        hostSeat: seat,
        ...(job ? { agentRole: role } : {}),
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(users.id, agent.id),
          // Only from where it was read: a concurrent move wins, this one
          // is refused rather than silently applied over it.
          agent.hostUserId
            ? eq(users.hostUserId, agent.hostUserId)
            : isNull(users.hostUserId)
        )
      )
      .returning({ id: users.id });
  } catch (err) {
    // A concurrent change took the place between the check and the write.
    if (/unique|duplicate/i.test(String((err as Error)?.message)))
      return taken(null, engine, computerName, role);
    throw err;
  }
  if (updated.length === 0)
    return refuse(
      "TAKEN",
      `${engine} was moved by someone else just now. Look again before moving it.`
    );

  // The duty given with the move brings its skills (its `duty` preset).
  if (job && role !== agent.agentRole)
    await syncAgentDutyPractices(db, agent.id, duty);

  const by = input.door.kind === "person" ? input.door.callerId : machine.id;
  // Its keys minted before now are cut to the computer's reach at once.
  const clippedKeys = await clipHostedAgentGrants(agent.id, by);

  void auditLog({
    subjectType: "agent_user",
    action: "update",
    phase: "completed",
    subjectId: agent.id,
    userId: by,
    workspaceId: null,
    data: {
      kind: "agent_move",
      door: input.door.kind,
      before: {
        hostUserId: agent.hostUserId,
        seat: agent.hostSeat,
        role: agent.agentRole,
        name: agent.name,
      },
      after: { hostUserId: machine.id, seat, role, name },
      clippedKeys,
    },
  });

  return {
    ok: true,
    agentUserId: agent.id,
    email: agent.email,
    machineUserId: machine.id,
    computerName,
    fromMachineUserId: agent.hostUserId,
    moved: true,
    clippedKeys,
  };
}

/**
 * The place is held. Say what frees it: a duty (same agent, same key) or
 * removing one of them. Never "retire" or "disconnect": a disconnected or
 * paused agent still holds its place (0395's index counts every row).
 */
function taken(
  holder: { id: string; name: string | null } | null,
  engine: string,
  computerName: string,
  role: string | null
): AgentMoveRefusal {
  const who = holder ? `${holder.name?.trim() || engine} (${holder.id})` : null;
  return refuse(
    "TAKEN",
    role
      ? `${who ?? `Another ${engine}`} already has this duty on ${computerName}. Give one of them another duty, or remove one of them.`
      : `${who ?? `Another ${engine}`} already runs on ${computerName} in this place. To free it, give one of them a duty, or remove one of them: a duty keeps the same agent and key. Disconnecting or pausing an agent does not free its place.`,
    holder ? { agentUserId: holder.id, name: holder.name } : undefined
  );
}

/**
 * The person's agents that run on NO computer, oldest first: seat-less (a
 * seat names an OS user of a computer), of `agentType` and `role` when
 * named, never one reached through the Synap account (it runs on no
 * computer by design, its seat says so since 0400; this holds for one
 * whose key came before its seat). What the adoption and the device flow's
 * "Move your <engine> here" offer.
 */
export async function computerlessAgentsOf(args: {
  creatorId: string;
  agentTypes?: readonly string[];
  /** undefined = any job; null = the engine's plain agent only. */
  role?: string | null;
}): Promise<
  Array<{
    id: string;
    name: string | null;
    agentType: string;
    role: string | null;
    lastSeenAt: Date | null;
  }>
> {
  const rows = await db
    .select({
      id: users.id,
      name: users.name,
      agentType: users.agentType,
      role: users.agentRole,
      createdAt: users.createdAt,
    })
    .from(users)
    .where(
      and(
        eq(users.userType, "agent"),
        eq(users.createdByUserId, args.creatorId),
        eq(users.isPersonalAgent, false),
        ne(users.agentType, MACHINE_AGENT_TYPE),
        isNull(users.hostUserId),
        isNull(users.hostSeat),
        args.agentTypes
          ? args.agentTypes.length > 0
            ? inArray(users.agentType, [...args.agentTypes])
            : drizzleSql`false`
          : undefined,
        args.role === undefined
          ? undefined
          : args.role
            ? eq(users.agentRole, args.role)
            : isNull(users.agentRole),
        drizzleSql`NOT EXISTS (SELECT 1 FROM ${apiKeys} WHERE ${apiKeys.userId} = ${users.id} AND ${apiKeys.origin} = ${SYNAP_ACCOUNT_KEY_ORIGIN})`
      )
    )
    .orderBy(asc(users.createdAt));
  if (rows.length === 0) return [];
  const seen = await db
    .select({ userId: apiKeys.userId, lastUsedAt: apiKeys.lastUsedAt })
    .from(apiKeys)
    .where(
      inArray(
        apiKeys.userId,
        rows.map((r) => r.id)
      )
    );
  const lastSeen = new Map<string, Date>();
  for (const k of seen) {
    const prev = lastSeen.get(k.userId);
    if (k.lastUsedAt && (!prev || k.lastUsedAt > prev))
      lastSeen.set(k.userId, k.lastUsedAt);
  }
  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    agentType: r.agentType!,
    role: r.role,
    lastSeenAt: lastSeen.get(r.id) ?? null,
  }));
}

/**
 * The computers an agent may be moved onto, for a person who may move it
 * (its owner or a pod admin): its person's computers, minus the one it is
 * on. `null` = the agent is not one the caller may move.
 */
export interface AgentMoveTargets {
  /** The computer it runs on now; null = none. */
  current: { id: string; name: string } | null;
  computers: Array<{
    id: string;
    name: string;
    /**
     * The agent already in its place there (same engine, OS user and job),
     * so a move there is refused (TAKEN) unless it takes a job; null = free.
     */
    holder: { id: string; name: string | null } | null;
  }>;
}

export async function agentMoveTargets(args: {
  callerId: string;
  agentUserId: string;
}): Promise<AgentMoveTargets | null> {
  const [agent] = await db
    .select({
      id: users.id,
      userType: users.userType,
      agentType: users.agentType,
      isPersonalAgent: users.isPersonalAgent,
      createdByUserId: users.createdByUserId,
      hostUserId: users.hostUserId,
      hostSeat: users.hostSeat,
      agentRole: users.agentRole,
    })
    .from(users)
    .where(eq(users.id, args.agentUserId))
    .limit(1);
  if (
    !agent ||
    agent.userType !== "agent" ||
    !agent.agentType ||
    agent.agentType === MACHINE_AGENT_TYPE ||
    agent.isPersonalAgent ||
    !agent.createdByUserId
  )
    return null;
  if (
    agent.createdByUserId !== args.callerId &&
    !(await isPodAdmin(args.callerId))
  )
    return null;
  const machines = await db
    .select({ id: users.id })
    .from(users)
    .where(
      and(
        eq(users.agentType, MACHINE_AGENT_TYPE),
        eq(users.createdByUserId, agent.createdByUserId)
      )
    );
  const names = await loadMachineNames([
    ...machines.map((m) => m.id),
    ...(agent.hostUserId ? [agent.hostUserId] : []),
  ]);
  const targetIds = machines
    .map((m) => m.id)
    .filter((id) => id !== agent.hostUserId);
  // Who holds its place on each: the same check as the move's (its seat
  // stays only when it runs on no computer; its job goes with it).
  const seat = agent.hostUserId ? null : agent.hostSeat;
  const holders: Array<{
    id: string;
    name: string | null;
    hostUserId: string | null;
  }> =
    targetIds.length === 0
      ? []
      : await db
          .select({
            id: users.id,
            name: users.name,
            hostUserId: users.hostUserId,
          })
          .from(users)
          .where(
            and(
              ne(users.id, agent.id),
              eq(users.userType, "agent"),
              eq(users.createdByUserId, agent.createdByUserId),
              eq(users.agentType, agent.agentType),
              eq(users.isPersonalAgent, false),
              inArray(users.hostUserId, targetIds),
              seat ? eq(users.hostSeat, seat) : isNull(users.hostSeat),
              agent.agentRole
                ? eq(users.agentRole, agent.agentRole)
                : isNull(users.agentRole)
            )
          );
  const holderOn = new Map<string, { id: string; name: string | null }>();
  for (const h of holders)
    if (h.hostUserId) holderOn.set(h.hostUserId, { id: h.id, name: h.name });
  return {
    current: agent.hostUserId ? (names.get(agent.hostUserId) ?? null) : null,
    computers: targetIds
      .map((id) => names.get(id))
      .filter((m): m is { id: string; name: string } => !!m)
      .map((m) => ({ ...m, holder: holderOn.get(m.id) ?? null }))
      .sort((a, b) => a.name.localeCompare(b.name)),
  };
}
