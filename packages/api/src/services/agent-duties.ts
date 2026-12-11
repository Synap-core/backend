/**
 * The duty catalog door (founder decisions of 30 Nov 2026 on proposal
 * 76e083c6): what an agent is FOR is chosen from the pod's duties, never
 * typed as free text.
 *
 * ONE OBJECT (0504, founder decisions of 10-11 Dec 2026): a duty IS a
 * personality. The catalog is the `personalities` table (pod-wide rows, plus
 * the agent's person's own where a door names that person); `agent_duties`
 * (0469) is frozen, read by nothing. An `AgentDuty` is the duty-shaped
 * projection of a personality row (`agentDutyOfRow`): name → label,
 * description → sentence, origin system → source official. Every door below
 * keeps its contract, so the role-setting doors, the device flow and the
 * duty picker read personalities unchanged. An agent's DEFAULT personality
 * is the duty it holds (`users.agent_role`); what it can also be is
 * `agent_personalities` (`personalities/agent-personalities.ts`).
 *
 *  - `listAgentDuties`: every duty the pod knows, official first.
 *  - `resolveAgentDuty`: the ONE check every door that sets a role runs
 *    (`setJob`, `move`, `/setup/agent`, the device flow). A known slug — or a
 *    label an older CLI sent beside a slug it derived ("CRM keeper" →
 *    `crm-worker`) — passes; anything else is REFUSED with the list and the
 *    way to add one (D5). Nothing is ever created from an unknown value.
 *  - `addAgentDuty`: a pod-local duty. A person, signed in (or a pod admin),
 *    adds it at once; an agent only files an `agentDuty/create` proposal
 *    that the person approves (`routers/proposals/executors/agent-duty.ts`).
 *  - `syncAgentDutyPractices`: the duty's skills, attached to its agent as
 *    the agent's `duty` preset (the one per-agent store, 0390), replaced when
 *    the duty changes and removed when it is cleared.
 */

import { TRPCError } from "@trpc/server";
import {
  and,
  db as defaultDb,
  drizzleSql,
  eq,
  insertPendingProposal,
  proposals,
  ProposalStatus,
  transitionProposal,
} from "@synap/database";
import {
  agentConfigs,
  users,
  type PersonalityRow,
} from "@synap/database/schema";
import {
  MACHINE_AGENT_TYPE,
  OFFICIAL_AGENT_DUTY_SLUGS,
  UNKNOWN_AGENT_DUTY,
  findAgentDuty,
  parseAgentDutyDraft,
  unknownAgentDutyMessage,
  type AgentDuty,
  type AgentDutyDraft,
  type AgentDutyWriteMode,
} from "@synap-core/types/agents";
import { auditLog } from "../utils/audit-log.js";
import {
  insertPodPersonality,
  wearablePersonalityRows,
} from "./personalities/personalities.js";

type Db = typeof defaultDb;
type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

/** The preset key a duty's skills are attached under (0390). */
export const DUTY_PRESET_KEY = "duty";

/** How the person sees that preset: "From the Reviewer duty". */
export function dutyPresetLabel(dutyLabel: string): string {
  return `From the ${dutyLabel} duty`;
}

/** A personality, as a duty (0504: one object). */
export function agentDutyOfRow(row: PersonalityRow): AgentDuty {
  return {
    slug: row.slug,
    label: row.name,
    sentence: row.description?.trim() ? row.description : null,
    skills: Array.isArray(row.skills) ? [...row.skills] : [],
    writeMode: (row.writeMode as AgentDutyWriteMode | null) ?? null,
    worker: row.worker === true,
    source: row.origin === "system" ? "official" : "pod",
  };
}

/**
 * Every duty the pod knows — its live personalities: the official ones in
 * catalog order, then the others by name. Pod-wide ones only, unless
 * `ownerUserId` names the agent's person: then their own too (theirs first
 * for a slug both hold), the personalities that person's agent may hold.
 */
export async function listAgentDuties(
  executor: Db | Tx = defaultDb,
  opts: { ownerUserId?: string | null } = {}
): Promise<AgentDuty[]> {
  const rows = await wearablePersonalityRows(opts.ownerUserId ?? null, {
    executor,
  });
  const order = new Map(OFFICIAL_AGENT_DUTY_SLUGS.map((s, i) => [s, i]));
  return rows.map(agentDutyOfRow).sort((a, b) => {
    if (a.source !== b.source) return a.source === "official" ? -1 : 1;
    if (a.source === "official")
      return (order.get(a.slug) ?? 99) - (order.get(b.slug) ?? 99);
    return a.label.localeCompare(b.label);
  });
}

/** The refusal of an unknown duty value, with the list (D5). */
export class UnknownAgentDutyError extends Error {
  readonly reasonCode = UNKNOWN_AGENT_DUTY;
  constructor(
    readonly value: string,
    readonly duties: AgentDuty[]
  ) {
    super(unknownAgentDutyMessage(value, duties));
    this.name = "UnknownAgentDutyError";
  }
}

/**
 * The duty a door was asked to set, or null for General (no duty). `role` is
 * the wire's slug and must be a duty's slug EXACTLY; `label` is the name an
 * older client sent beside a slug it derived from free text ("CRM keeper"
 * beside `crm-keeper`), matched by `findAgentDuty` (label, any case, or label
 * written as a slug). Throws {@link UnknownAgentDutyError} for anything the
 * pod does not list (D5).
 */
export async function resolveAgentDuty(
  input: {
    role: string | null | undefined;
    label?: string | null;
    /** The agent's person: their own personalities are theirs to hold too. */
    ownerUserId?: string | null;
  },
  executor: Db | Tx = defaultDb
): Promise<AgentDuty | null> {
  const role = input.role?.trim() || null;
  const label = input.label?.trim() || null;
  if (!role && !label) return null;
  const duties = await listAgentDuties(executor, {
    ownerUserId: input.ownerUserId ?? null,
  });
  const found =
    (role ? duties.find((d) => d.slug === role) : null) ??
    (label ? findAgentDuty(label, duties) : null);
  if (!found) throw new UnknownAgentDutyError(role ?? label!, duties);
  return found;
}

/** The same, for a tRPC door: BAD_REQUEST with `reasonCode` and the list. */
export async function resolveAgentDutyForTrpc(
  input: {
    role: string | null | undefined;
    label?: string | null;
    ownerUserId?: string | null;
  },
  executor: Db | Tx = defaultDb
): Promise<AgentDuty | null> {
  try {
    return await resolveAgentDuty(input, executor);
  } catch (err) {
    if (err instanceof UnknownAgentDutyError)
      throw new TRPCError({
        code: "BAD_REQUEST",
        message: err.message,
        cause: {
          reasonCode: UNKNOWN_AGENT_DUTY,
          duties: err.duties.map((d) => ({ slug: d.slug, label: d.label })),
        },
      });
    throw err;
  }
}

/**
 * Attach the duty's skills to its agent as the agent's `duty` preset, or
 * remove that preset (General, or a duty with no skills). Its own preset
 * only: the template's and the person's presets are never touched.
 */
export async function syncAgentDutyPractices(
  executor: Db | Tx,
  agentUserId: string,
  duty: AgentDuty | null
): Promise<void> {
  const [agent] = await executor
    .select({ agentType: users.agentType })
    .from(users)
    .where(eq(users.id, agentUserId))
    .limit(1);
  if (!agent?.agentType || agent.agentType === MACHINE_AGENT_TYPE) return;
  await executor
    .delete(agentConfigs)
    .where(
      and(
        eq(agentConfigs.userId, agentUserId),
        eq(agentConfigs.presetKey, DUTY_PRESET_KEY)
      )
    );
  const skills = [...new Set(duty?.skills ?? [])];
  if (!duty || skills.length === 0) return;
  // Replaced, never merged: the delete above cleared the old duty's preset.
  await executor.insert(agentConfigs).values({
    userId: agentUserId,
    workspaceId: null,
    agentType: agent.agentType,
    presetKey: DUTY_PRESET_KEY,
    presetLabel: dutyPresetLabel(duty.label),
    skillSlugs: skills,
  });
}

export type AddAgentDutyResult =
  | { status: "added"; duty: AgentDuty }
  | { status: "proposed"; proposalId: string; slug: string }
  | { status: "already_pending"; proposalId: string; slug: string };

/**
 * Add a pod-local duty. A person (signed in) or a pod admin adds it at once;
 * an agent (`agentUserId`) files an `agentDuty/create` proposal its person
 * approves — never a duty of its own making. A slug the pod already has is
 * refused (CONFLICT), naming the duty that holds it.
 */
export async function addAgentDuty(input: {
  /** The person the call acts for (the key's person, for an agent). */
  userId: string;
  /** Set when an agent asks: the add is filed as a proposal. */
  agentUserId?: string | null;
  draft: AgentDutyDraft;
  reason?: string | null;
}): Promise<AddAgentDutyResult> {
  const parsed = parseAgentDutyDraft(input.draft);
  if (!parsed.ok)
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: `A duty needs ${parsed.problems
        .map((p) => DRAFT_PROBLEM_WORDS[p])
        .join(", ")}.`,
      cause: { reasonCode: "INVALID_AGENT_DUTY", problems: parsed.problems },
    });
  const duty = parsed.duty;
  const duties = await listAgentDuties();
  const holder =
    duties.find((d) => d.slug === duty.slug) ??
    findAgentDuty(duty.label, duties);
  if (holder)
    throw new TRPCError({
      code: "CONFLICT",
      message: `This pod already has the duty "${holder.label}" (${holder.slug}).`,
      cause: { reasonCode: "AGENT_DUTY_EXISTS", slug: holder.slug },
    });

  if (input.agentUserId) {
    const [pending] = await defaultDb
      .select({ id: proposals.id })
      .from(proposals)
      .where(
        and(
          eq(proposals.targetType, "agentDuty"),
          eq(proposals.proposalType, "create"),
          eq(proposals.targetId, duty.slug),
          eq(proposals.status, ProposalStatus.PENDING)
        )
      )
      .limit(1);
    if (pending)
      return {
        status: "already_pending",
        proposalId: pending.id,
        slug: duty.slug,
      };
    const { proposal } = await insertPendingProposal({
      workspaceId: null,
      // Literals, so the approval-half tripwire's pair scan sees this filing.
      targetType: "agentDuty",
      targetId: duty.slug,
      proposalType: "create",
      data: {
        changeType: "create",
        duty,
        summary: `Add the duty "${duty.label}"`,
        reasoning:
          input.reason?.trim() ||
          `An agent asks to add the duty "${duty.label}": ${duty.sentence}`,
      },
      createdBy: input.userId,
      proposedByUserId: null,
      subjectUserId: input.userId,
      agentUserId: input.agentUserId,
    });
    return { status: "proposed", proposalId: proposal.id, slug: duty.slug };
  }

  const added = await insertPodDuty({
    duty,
    createdByUserId: input.userId,
    metadata: {},
  });
  return { status: "added", duty: added };
}

/** The `agentDuty/create` approval already ran (a re-approve writes nothing). */
export async function isAgentDutyProposalApproved(
  proposalId: string
): Promise<boolean> {
  const [row] = await defaultDb
    .select({ status: proposals.status })
    .from(proposals)
    .where(eq(proposals.id, proposalId))
    .limit(1);
  return row?.status === ProposalStatus.APPROVED;
}

/** Settle an `agentDuty/create` proposal approved, naming the duty it added. */
export async function markAgentDutyProposalApproved(
  proposalId: string,
  approverId: string,
  slug: string
): Promise<void> {
  await transitionProposal(defaultDb, {
    to: ProposalStatus.APPROVED,
    set: {
      reviewedBy: approverId,
      reviewedAt: new Date(),
      updatedAt: new Date(),
      data: drizzleSql`COALESCE(${proposals.data}, '{}'::jsonb) || ${JSON.stringify({ added: { slug } })}::jsonb`,
    },
    where: eq(proposals.id, proposalId),
  });
}

const DRAFT_PROBLEM_WORDS: Record<string, string> = {
  label: "a name of at most 80 characters",
  slug: "a name with letters or digits",
  sentence: "one sentence of at most 200 characters",
  skills: "at most 12 skill slugs, each without spaces",
  writeMode: "a write mode of ask-first or create-with-undo",
};

/**
 * Write one pod-local duty — a pod-wide personality (0504) — for the person's
 * add or an approved proposal. Never overwrites: a slug taken meanwhile (or
 * held by an archived pod-wide personality) is a CONFLICT.
 */
export async function insertPodDuty(input: {
  duty: Omit<AgentDuty, "source">;
  createdByUserId: string;
  metadata: Record<string, unknown>;
}): Promise<AgentDuty> {
  const row = await insertPodPersonality({
    slug: input.duty.slug,
    name: input.duty.label,
    description: input.duty.sentence,
    skills: input.duty.skills,
    writeMode: input.duty.writeMode,
    worker: input.duty.worker,
    actorUserId: input.createdByUserId,
    metadata: { ...input.metadata, addedAs: "duty" },
  });
  if (!row)
    throw new TRPCError({
      code: "CONFLICT",
      message: `This pod already has a duty "${input.duty.slug}".`,
      cause: { reasonCode: "AGENT_DUTY_EXISTS", slug: input.duty.slug },
    });
  void auditLog({
    subjectType: "agent_duty",
    action: "create",
    phase: "completed",
    subjectId: row.id,
    userId: input.createdByUserId,
    workspaceId: null,
    data: { kind: "agent_duty", slug: row.slug, label: row.name },
  });
  return agentDutyOfRow(row);
}
