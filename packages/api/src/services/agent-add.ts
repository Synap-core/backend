/**
 * Add an agent from a template to a computer, from pod admin (founder
 * decision 6d3306dd: after one install, no `synap agents add` in a terminal).
 *
 *   1. CLICK (a signed-in person, proof of presence: `machines.addAgent`).
 *      The click IS the approval. The pod makes the agent on that computer
 *      (the ONE identity door, `findOrCreateServiceAgentUser`, resolved by
 *      person × program × computer × seat × duty, so a second click finds the
 *      same agent), sets its posture, links its template, and queues ONE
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
import { and, db, eq, inArray, isNull, drizzleSql } from "@synap/database";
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
  HostJobAgentKeyAnswer,
} from "@synap-core/types/host-jobs";
import { resolveServiceName } from "@synap-core/types/service-marks";
import { auditLog } from "../utils/audit-log.js";
import {
  findOrCreateServiceAgentUser,
  provisionSurfaceAgentKey,
} from "./agent-identity-service.js";
import {
  resolveAgentDutyForTrpc,
  syncAgentDutyPractices,
} from "./agent-duties.js";
import { linkAgentToTemplate } from "./agent-templates/link.js";
import { loadTemplateToolSurface } from "./agent-templates/installed.js";
import {
  agentPostureAtConnect,
  resolveMachineKeyTtlDays,
} from "./machine-connect.js";
import { loadManageableMachine } from "./machine-roster.js";
import {
  claimAgentAddKey,
  type AgentKeyClaimRefusal,
  type HostRunner,
} from "./host-jobs/host-jobs.js";
import { signalHostJobQueued } from "./host-jobs/host-job-signals.js";

const logger = createLogger({ module: "agent-add" });

const OPEN_JOB = ["queued", "leased", "running"] as const;

/** The click's answer. */
export interface AgentAddQueued {
  status: "queued";
  jobId: string;
  agentUserId: string;
  agentType: string;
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
async function hostRunnerSeat(machine: {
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
        isNull(apiKeys.revokedAt)
      )
    );
  const hosting = keys.filter((k) =>
    ((k.scope ?? []) as string[]).includes(HOST_RUNNER_SCOPE)
  );
  const name = machine.name ?? "this computer";
  if (hosting.length === 0)
    throw new TRPCError({
      code: "PRECONDITION_FAILED",
      message: `Turn on "Installs from the pod" for ${name} first: it is how the computer picks up the new agent.`,
    });
  const seats = new Set(hosting.map((k) => (k.instanceId ? k.seat : null)));
  if (seats.size > 1)
    throw new TRPCError({
      code: "PRECONDITION_FAILED",
      message: `${name} has several users. Add the agent on it with \`synap agents add\` from the user it is for.`,
    });
  return [...seats][0] ?? null;
}

/**
 * The click: make the agent on the computer and queue its `agent_add` job.
 * The caller has already checked that a signed-in person acts, with proof of
 * presence; `personId` is that person, and only their own computer is found.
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
    throw new TRPCError({
      code: "NOT_FOUND",
      message: `No agent template "${args.templateSlug}" is installed on this pod.`,
    });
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

  // The SAME identity the key door resolves at collect (same metadata), so
  // the agent made here is the one its key is minted for.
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
    agentRole: role,
    logger,
  });

  const open = async () => {
    const [row] = await db
      .select({ id: hostJobs.id })
      .from(hostJobs)
      .where(
        and(
          eq(hostJobs.kind, "agent_add"),
          inArray(hostJobs.status, [...OPEN_JOB]),
          drizzleSql`${hostJobs.spec} ->> 'agentUserId' = ${agentUserId}`
        )
      )
      .limit(1);
    return row?.id ?? null;
  };
  const waiting = await open();
  if (waiting)
    return {
      status: "queued",
      jobId: waiting,
      agentUserId,
      agentType,
      alreadyQueued: true,
    };

  // Posture FIRST, before any key exists (the device door's rule): the mode
  // the person chose, else ask-first for an agent nobody configured yet.
  await agentPostureAtConnect(
    agentUserId,
    args.personId,
    args.writeMode ?? null
  );
  if (duty) await syncAgentDutyPractices(db, agentUserId, duty);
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
    const raced = await open();
    if (!raced) throw err;
    return {
      status: "queued",
      jobId: raced,
      agentUserId,
      agentType,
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
    alreadyQueued: false,
  };
}

/** Why a collect was refused, as the Hub route answers it. */
export type AgentKeyCollectRefusal =
  AgentKeyClaimRefusal | { ok: false; code: "AGENT_CHANGED" };

/**
 * The collect: the computer holding the running `agent_add` job takes the
 * agent's key, ONCE. Claimed first (`claimAgentAddKey`), then minted by the
 * ONE key door as the device flow mints an added agent's: live at once, its
 * grant clipped to the computer's, the agent's earlier keys replaced. A mint
 * that fails after the claim burns the job (the person clicks again), as a
 * failed device collection burns its request.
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
  const [computer] = await db
    .select({ name: users.name })
    .from(users)
    .where(eq(users.id, job.machineUserId))
    .limit(1);
  const duty = spec.role
    ? await resolveAgentDutyForTrpc({ role: spec.role }).catch(() => null)
    : null;
  const shown = agentInComputerName({
    agentType: spec.agentType,
    role: spec.role,
    roleLabel: duty?.label ?? null,
    hostName: computer?.name ?? null,
  });
  const firstKeyToolSurface = await loadTemplateToolSurface(
    spec.agentType,
    spec.templateSlug
  );
  let changed = false;
  const provisioned = await provisionSurfaceAgentKey({
    agentType: spec.agentType,
    createdByUserId: job.userId,
    linkedUserId: job.userId,
    hostUserId: job.machineUserId,
    hostSeat: spec.seat,
    agentRole: spec.role,
    createdVia: "ui",
    agentLabel: resolveServiceName(spec.agentType),
    ensureRegistryRow: true,
    ttlDays: await resolveMachineKeyTtlDays(job.machineUserId),
    agentDescription: `${shown} — added from pod admin`,
    keyName: `${shown} Hub Key`,
    keyDescription: `Hub Protocol key for ${shown}`,
    ...(firstKeyToolSurface ? { firstKeyToolSurface } : {}),
    // The click made this agent; anything else (it was moved or removed
    // since) mints nothing.
    onAgentUserResolved: async (agentUserId) => {
      if (agentUserId !== spec.agentUserId) {
        changed = true;
        throw new Error("agent_add: the agent changed since the click");
      }
    },
  }).catch((err: unknown) => {
    if (changed) return null;
    throw err;
  });
  if (!provisioned) return { ok: false, code: "AGENT_CHANGED" };
  if (
    provisioned.alreadyValid ||
    provisioned.registration.outcome !== "CONNECTED_VERIFIED"
  )
    throw new Error("agent_add: the agent's key failed verification");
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
