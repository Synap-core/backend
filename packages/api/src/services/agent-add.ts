/**
 * Add an agent from a template to a computer, from pod admin (founder
 * decision 6d3306dd: after one install, no `synap agents add` in a terminal).
 *
 *   1. CLICK (a signed-in person, proof of presence: `machines.addAgent`).
 *      The click IS the approval. The pod makes the agent on that computer
 *      (the ONE identity door, `findOrCreateServiceAgentUser`, resolved by
 *      person × program × computer × seat, so a second click finds the same
 *      agent; a duty asked is worn by it, 0530), sets its posture, links its
 *      template, and queues ONE
 *      `agent_add` host job for the computer. A second click while that job
 *      is open returns it (`uq_host_jobs_one_open_agent_add`).
 *   2. LEASE (the computer's host runner, `jobKinds: ["agent_add"]`): the
 *      job's spec says which template, agent, duty and seat. NO SECRET.
 *   3. COLLECT (the same runner, while the job runs:
 *      `POST /host-jobs/:id/agent-key`): the device flow's collection rule —
 *      CLAIM before mint (`claimAgentAddKey`, once per job), then the ONE key
 *      door (`provisionSurfaceAgentKey`) mints the agent's key, live at once,
 *      replacing the agent's earlier keys. The key exists only from here: it
 *      never sits inactive on the pod (an inactive agent key reads as an
 *      `agent/connect` request waiting for approval everywhere), and it is
 *      never stored in clear, logged, or written into the job.
 *
 * An AI never adds an agent here: it asks through `agent/connect`
 * (`POST /api/hub/setup/agent`, decision 810fc5ef), which files a proposal
 * the person approves. The tRPC door refuses any key with that path named.
 */

import { TRPCError } from "@trpc/server";
import { createLogger } from "@synap-core/core";
import {
  and,
  asc,
  db,
  eq,
  gt,
  inArray,
  isNull,
  lt,
  or,
  drizzleSql,
} from "@synap/database";
import {
  HOST_RUNNER_SCOPE,
  agentTemplates,
  apiKeys,
  hostJobs,
  users,
} from "@synap/database/schema";
import { aiDefaultCapabilities } from "@synap-core/types/grants";
import {
  agentInComputerName,
  type AgentWriteMode,
} from "@synap-core/types/agents";
import type {
  AgentAddJobSpec,
  AgentAddRefusal,
  HostJobAgentKeyAnswer,
} from "@synap-core/types/host-jobs";
import { resolveServiceName } from "@synap-core/types/service-marks";
import { auditLog } from "../utils/audit-log.js";
import {
  findOrCreateServiceAgentUser,
  provisionSurfaceAgentKey,
  wearDecidedRole,
} from "./agent-identity-service.js";
import { resolveAgentDutyForTrpc } from "./agent-duties.js";
import { linkAgentToTemplate } from "./agent-templates/link.js";
import { loadTemplateToolSurface } from "./agent-templates/installed.js";
import {
  agentPostureAtConnect,
  resolveMachineKeyTtlDays,
} from "./machine-connect.js";
import { loadManageableMachine } from "./machine-roster.js";
import {
  AGENT_ADD_EXPIRED,
  AGENT_ADD_QUEUED_MAX_SECONDS,
  agentAddsOf,
  claimAgentAddKey,
  closeOpenAgentAdds,
  noteCollectedAgentKey,
  type AgentKeyClaimRefusal,
  type HostRunner,
} from "./host-jobs/host-jobs.js";
import { signalHostJobQueued } from "./host-jobs/host-job-signals.js";

const logger = createLogger({ module: "agent-add" });

const OPEN_JOB = ["queued", "leased", "running"] as const;

/** A refused click, its reason typed (`data.reasonCode`, init-trpc.ts). */
const refused = (
  code: "PRECONDITION_FAILED" | "NOT_FOUND" | "CONFLICT",
  reasonCode: AgentAddRefusal,
  message: string
) => new TRPCError({ code, message, cause: { reasonCode } });

/** The click's answer. */
export interface AgentAddQueued {
  status: "queued";
  jobId: string;
  agentUserId: string;
  agentType: string;
  /** The template the queued add installs (the one waiting, when it already was). */
  templateSlug: string;
  /** true: an add for this agent was already waiting; it is that one. */
  alreadyQueued: boolean;
}

/**
 * The OS user the computer's host runner runs as: the seat of its live keys
 * that hold `host.runner` (one per seat, 0395), null for a key from before
 * seats. The computer must run one (refused otherwise: the job would wait
 * forever), and one only: with two, which user's agent the click means is
 * not guessed.
 */
export async function hostRunnerSeat(machine: {
  id: string;
  name: string | null;
}): Promise<string | null> {
  const keys = await db
    .select({
      scope: apiKeys.scope,
      instanceId: apiKeys.instanceId,
      seat: apiKeys.instanceLabel,
    })
    .from(apiKeys)
    .where(
      and(
        eq(apiKeys.userId, machine.id),
        eq(apiKeys.isActive, true),
        isNull(apiKeys.revokedAt),
        or(isNull(apiKeys.expiresAt), gt(apiKeys.expiresAt, new Date()))
      )
    );
  const hosting = keys.filter((k) =>
    ((k.scope ?? []) as string[]).includes(HOST_RUNNER_SCOPE)
  );
  const name = machine.name ?? "this computer";
  if (hosting.length === 0)
    throw refused(
      "PRECONDITION_FAILED",
      "installs_off",
      `Turn on "Installs from the pod" for ${name} first: it is how the computer picks up the new agent.`
    );
  const seats = new Set(hosting.map((k) => (k.instanceId ? k.seat : null)));
  if (seats.size > 1)
    throw refused(
      "PRECONDITION_FAILED",
      "several_users",
      `${name} has several users. Add the agent on it with \`synap agents add\` from the user it is for.`
    );
  return [...seats][0] ?? null;
}

/**
 * The person's agent of this program on this computer and seat: the identity
 * the one key door resolves (`findOrCreateServiceAgentUser`, oldest first),
 * read without creating anything. Whatever its role (0530: one agent per
 * program per computer). Null: none.
 */
async function agentOnComputer(q: {
  personId: string;
  agentType: string;
  machineId: string;
  seat: string | null;
}): Promise<{ id: string; templateSlug: string | null } | null> {
  const [row] = await db
    .select({ id: users.id, templateSlug: users.agentTemplateSlug })
    .from(users)
    .where(
      and(
        eq(users.userType, "agent"),
        eq(users.agentType, q.agentType),
        eq(users.createdByUserId, q.personId),
        eq(users.isPersonalAgent, false),
        eq(users.hostUserId, q.machineId),
        q.seat ? eq(users.hostSeat, q.seat) : isNull(users.hostSeat)
      )
    )
    .orderBy(asc(users.createdAt))
    .limit(1);
  return row ?? null;
}

/** The person's agent of this program on NO computer, if any (any role). */
async function computerlessAgent(q: {
  personId: string;
  agentType: string;
}): Promise<string | null> {
  const [row] = await db
    .select({ id: users.id })
    .from(users)
    .where(
      and(
        eq(users.userType, "agent"),
        eq(users.agentType, q.agentType),
        eq(users.createdByUserId, q.personId),
        eq(users.isPersonalAgent, false),
        isNull(users.hostUserId)
      )
    )
    .limit(1);
  return row?.id ?? null;
}

/** Does this agent hold a working key now (active, not revoked, not expired)? */
async function hasLiveKey(agentUserId: string): Promise<boolean> {
  const [row] = await db
    .select({ id: apiKeys.id })
    .from(apiKeys)
    .where(
      and(
        eq(apiKeys.userId, agentUserId),
        eq(apiKeys.keyType, "hub_inbound"),
        eq(apiKeys.isActive, true),
        isNull(apiKeys.revokedAt),
        or(isNull(apiKeys.expiresAt), gt(apiKeys.expiresAt, new Date()))
      )
    )
    .limit(1);
  return !!row;
}

/** The open add of this agent, with the template it installs. */
async function openAddOf(
  agentUserId: string
): Promise<{ id: string; templateSlug: string } | null> {
  const [row] = await db
    .select({
      id: hostJobs.id,
      templateSlug: drizzleSql<string>`${hostJobs.spec} ->> 'templateSlug'`,
    })
    .from(hostJobs)
    .where(
      and(
        eq(hostJobs.kind, "agent_add"),
        inArray(hostJobs.status, [...OPEN_JOB]),
        agentAddsOf([agentUserId])
      )
    )
    .limit(1);
  return row ?? null;
}

const otherTemplate = (shown: string, slug: string) =>
  refused(
    "CONFLICT",
    "other_template",
    `${shown} already follows the ${slug} template. Remove it first to add it from another template.`
  );

/**
 * The click: make the agent on the computer and queue its `agent_add` job.
 * The caller has already checked that a signed-in person acts, with proof of
 * presence; `personId` is that person, and only their own computer is found.
 *
 * Lead decision (session ed32d30f): this door ADDS an agent, nothing else. An
 * agent already working on this computer (a live key) is refused, as is
 * another template for the same program; a new key for an existing agent is
 * a future explicit action, never a side effect of a click. The person's
 * agent of this program on NO computer is not pulled in silently: the click
 * is refused with the move door named.
 */
export async function addAgentToComputer(args: {
  personId: string;
  machineId: string;
  templateSlug: string;
  role?: string | null;
  writeMode?: AgentWriteMode | null;
}): Promise<AgentAddQueued> {
  // Their own computer only, a pod admin included: the agent acts for the
  // computer's person, so nobody else makes one on it.
  const machine = await loadManageableMachine(
    args.machineId,
    args.personId,
    false
  );
  const seat = await hostRunnerSeat(machine);
  const [template] = await db
    .select({ slug: agentTemplates.slug, harness: agentTemplates.harness })
    .from(agentTemplates)
    .where(eq(agentTemplates.slug, args.templateSlug))
    .limit(1);
  if (!template)
    throw refused(
      "NOT_FOUND",
      "no_template",
      `No agent template "${args.templateSlug}" is installed on this pod.`
    );
  const agentType = template.harness;
  const duty = args.role
    ? await resolveAgentDutyForTrpc({ role: args.role })
    : null;
  const role = duty?.slug ?? null;
  const shown = agentInComputerName({
    agentType,
    role,
    roleLabel: duty?.label ?? null,
    hostName: machine.name,
  });
  const identity = {
    personId: args.personId,
    agentType,
    machineId: machine.id,
    seat,
  };
  // The SAME identity the key door resolves at collect (same metadata), so
  // the agent made here is the one its key is minted for. The click is the
  // person's decision: the agent found or made WEARS the duty asked (0530:
  // one agent per program per computer), its default when it has none (with
  // its skills), else one it can also be.
  const identityDoor = async () => {
    const { agentUserId } = await findOrCreateServiceAgentUser({
      creatorId: args.personId,
      agentType,
      label: resolveServiceName(agentType),
      metadata: {
        description: `${shown} — added from pod admin`,
        capabilities: aiDefaultCapabilities(),
      },
      createdVia: "ui",
      hostUserId: machine.id,
      hostSeat: seat,
      logger,
    });
    if (role) await wearDecidedRole({ agentUserId, role, logger });
    return agentUserId;
  };

  const existing = await agentOnComputer(identity);
  if (existing) {
    if (existing.templateSlug && existing.templateSlug !== template.slug)
      throw otherTemplate(shown, existing.templateSlug);
    // A click nobody served within a day ends before it is looked at.
    await closeOpenAgentAdds(
      and(
        agentAddsOf([existing.id]),
        eq(hostJobs.status, "queued"),
        lt(
          hostJobs.queuedAt,
          new Date(Date.now() - AGENT_ADD_QUEUED_MAX_SECONDS * 1000)
        )
      )!,
      AGENT_ADD_EXPIRED
    );
    const waiting = await openAddOf(existing.id);
    if (waiting) {
      if (waiting.templateSlug !== template.slug)
        throw otherTemplate(shown, waiting.templateSlug);
      // The agent waiting for its key wears the duty this click asks.
      if (role) await identityDoor();
      return {
        status: "queued",
        jobId: waiting.id,
        agentUserId: existing.id,
        agentType,
        templateSlug: waiting.templateSlug,
        alreadyQueued: true,
      };
    }
    // One agent per program per computer (0530): a duty is worn by the
    // agent already working here, given on its page, never a second agent.
    if (await hasLiveKey(existing.id))
      throw refused(
        "CONFLICT",
        "already_here",
        duty
          ? `${resolveServiceName(agentType)} is already on ${machine.name ?? "this computer"}. Give it the ${duty.label} duty on its page instead of adding a second one.`
          : `${shown} is already on this computer.`
      );
  } else if (await computerlessAgent(identity)) {
    throw refused(
      "PRECONDITION_FAILED",
      "on_no_computer",
      `You already have ${resolveServiceName(agentType)} on no computer. Move it onto ${machine.name ?? "this computer"} from its page (Move to a computer) instead of adding a second one.`
    );
  }

  // No computer-less agent exists (refused above), so nothing is adopted.
  const agentUserId = await identityDoor();
  if (existing && agentUserId !== existing.id)
    throw new Error("agent_add: the identity door found another agent");

  // Posture FIRST, before any key exists (the device door's rule): the mode
  // the person chose, else ask-first for an agent nobody configured yet.
  await agentPostureAtConnect(
    agentUserId,
    args.personId,
    args.writeMode ?? null
  );
  // The click is the approval: the template applies now (never a second step).
  await linkAgentToTemplate(agentUserId, template.slug);

  const spec: AgentAddJobSpec = {
    op: "agent_add",
    templateSlug: template.slug,
    agentType,
    agentUserId,
    role,
    seat,
  };
  let jobId: string;
  try {
    const [job] = await db
      .insert(hostJobs)
      .values({
        kind: "agent_add",
        installationId: null,
        userId: args.personId,
        machineUserId: machine.id,
        spec: { ...spec },
      })
      .returning({ id: hostJobs.id });
    jobId = job!.id;
  } catch (err) {
    // Two clicks at once: the one-open-add index let one through; the other
    // answers it.
    const raced = await openAddOf(agentUserId);
    if (!raced) throw err;
    return {
      status: "queued",
      jobId: raced.id,
      agentUserId,
      agentType,
      templateSlug: raced.templateSlug,
      alreadyQueued: true,
    };
  }
  signalHostJobQueued(machine.id);
  void auditLog({
    subjectType: "user",
    action: "create",
    phase: "completed",
    subjectId: agentUserId,
    userId: args.personId,
    agentUserId: machine.id,
    workspaceId: null,
    data: {
      kind: "agent_add_queued",
      hostJobId: jobId,
      templateSlug: template.slug,
      role,
      seat,
    },
  });
  return {
    status: "queued",
    jobId,
    agentUserId,
    agentType,
    templateSlug: template.slug,
    alreadyQueued: false,
  };
}

/** Why a collect was refused, as the Hub route answers it. */
export type AgentKeyCollectRefusal =
  AgentKeyClaimRefusal | { ok: false; code: "AGENT_CHANGED" };

/**
 * A duty's display name for the collect's answer: read, none, or a read that
 * FAILED (the name then shows the duty's slug, and the failure is logged:
 * an unreadable catalog never blocks a key the person already approved).
 */
async function dutyLabelOf(
  role: string | null
): Promise<
  { state: "none" } | { state: "read"; label: string } | { state: "failed" }
> {
  if (!role) return { state: "none" };
  try {
    const duty = await resolveAgentDutyForTrpc({ role });
    return duty ? { state: "read", label: duty.label } : { state: "none" };
  } catch (err) {
    logger.warn({ err, role }, "agent_add: the duty's name could not be read");
    return { state: "failed" };
  }
}

/**
 * The collect: the computer holding the running `agent_add` job takes the
 * agent's key, ONCE. Claimed first (`claimAgentAddKey`); then the agent the
 * click made must still be there, as it was (this person's, on this
 * computer and seat), or nothing is minted (`AGENT_CHANGED`: a removed
 * agent never comes back through the find-or-create door). Then minted by
 * the ONE key door as the device flow mints an added agent's: live at once,
 * its grant clipped to the computer's, the agent's earlier keys replaced; its
 * id is noted on the job, so an add that then fails or stalls revokes it. A
 * mint that fails after the claim burns the job (the person clicks again),
 * as a failed device collection burns its request.
 */
export async function collectAgentAddKey(input: {
  jobId: string;
  leaseId: string;
  runner: HostRunner;
}): Promise<
  { ok: true; body: HostJobAgentKeyAnswer } | AgentKeyCollectRefusal
> {
  const claim = await claimAgentAddKey(input);
  if (!claim.ok) return claim;
  const job = claim.job;
  const spec = job.spec as unknown as AgentAddJobSpec;
  const agent = await agentOnComputer({
    personId: job.userId,
    agentType: spec.agentType,
    machineId: job.machineUserId,
    seat: spec.seat,
  });
  if (!agent || agent.id !== spec.agentUserId)
    return { ok: false, code: "AGENT_CHANGED" };
  const [computer] = await db
    .select({ name: users.name })
    .from(users)
    .where(eq(users.id, job.machineUserId))
    .limit(1);
  const duty = await dutyLabelOf(spec.role);
  const shown = agentInComputerName({
    agentType: spec.agentType,
    role: spec.role,
    roleLabel: duty.state === "read" ? duty.label : null,
    hostName: computer?.name ?? null,
  });
  const firstKeyToolSurface = await loadTemplateToolSurface(
    spec.agentType,
    spec.templateSlug
  );
  const provisioned = await provisionSurfaceAgentKey({
    agentType: spec.agentType,
    createdByUserId: job.userId,
    linkedUserId: job.userId,
    hostUserId: job.machineUserId,
    hostSeat: spec.seat,
    createdVia: "ui",
    agentLabel: resolveServiceName(spec.agentType),
    ensureRegistryRow: true,
    ttlDays: await resolveMachineKeyTtlDays(job.machineUserId),
    agentDescription: `${shown} — added from pod admin`,
    keyName: `${shown} Hub Key`,
    keyDescription: `Hub Protocol key for ${shown}`,
    ...(firstKeyToolSurface ? { firstKeyToolSurface } : {}),
    // Checked above; a change in between mints nothing (the route answers it).
    onAgentUserResolved: async (agentUserId) => {
      if (agentUserId !== spec.agentUserId)
        throw new Error("agent_add: the agent changed since the click");
    },
  });
  if (
    provisioned.alreadyValid ||
    provisioned.registration.outcome !== "CONNECTED_VERIFIED"
  )
    throw new Error("agent_add: the agent's key failed verification");
  await noteCollectedAgentKey(job.id, provisioned.keyId);
  void auditLog({
    subjectType: "apiKey",
    action: "create",
    phase: "completed",
    subjectId: provisioned.keyId,
    userId: job.userId,
    agentUserId: job.machineUserId,
    workspaceId: null,
    data: {
      kind: "agent_add_collected",
      hostJobId: job.id,
      agentUserId: provisioned.agentUserId,
      templateSlug: spec.templateSlug,
    },
  });
  return {
    ok: true,
    body: {
      agentUserId: provisioned.agentUserId,
      agentType: spec.agentType,
      templateSlug: spec.templateSlug,
      role: spec.role,
      seat: spec.seat,
      displayName: shown,
      apiKey: provisioned.plainKey,
      keyId: provisioned.keyId,
      expiresAt: provisioned.apiKey.expiresAt?.toISOString() ?? null,
    },
  };
}
