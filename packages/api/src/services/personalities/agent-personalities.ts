/**
 * An agent's personalities (0506, founder decisions of 10-11 Dec 2026): ONE
 * default (or none) plus several it CAN ALSO BE, by request or when a
 * playbook step names one (`runner: { role: <slug> }`).
 *
 *  - The DEFAULT is `users.agent_role`: the default personality's slug. Since
 *    0530 it is NOT part of the agent's identity (one agent per person,
 *    program, computer and seat: a role is something the agent wears). A
 *    person sets it through `setAgentJob` (agent-job.ts), which also attaches
 *    its skills as the agent's `duty` preset.
 *  - What it CAN ALSO BE is `agent_personalities`; this file is its ONE
 *    writer (tripwire `personality-writes-person-only`). The default is never
 *    listed there a second time.
 *  - A role asked when the agent is found or made (connect, `synap agents
 *    add --as`, pod admin's add, the device flow) is WORN by the agent those
 *    doors find (`wearAgentRole`), once its PERSON decided it: called only by
 *    `wearDecidedRole` (agent-identity-service.ts), whose callers are each a
 *    person's click or approval. Its default when it has none, else one it
 *    can also be. Before 0530 those doors made a second agent instead.
 *
 * Which personalities an agent may hold: the ones its PERSON can wear (the
 * pod-wide ones and that person's own), read through
 * `wearablePersonalityRows` with the person's floor.
 *
 * Who: reading is the agent's person or a pod admin; changing is the agent's
 * person, signed in (the router refuses every key: no AI write door exists).
 * Anyone else gets NOT_FOUND, the same answer as a missing agent.
 *
 * A personality NEVER grants access: nothing here is read by a permission
 * check, and holding or wearing one changes no verdict
 * (`personality-never-grants.pglite.test.ts`).
 */

import { TRPCError } from "@trpc/server";
import { and, db, drizzleSql, eq, inArray, isNull, or } from "@synap/database";
import {
  agentPersonalities,
  personalities,
  playbooks,
  users,
  type PersonalityRow,
} from "@synap/database/schema";
import { MACHINE_AGENT_TYPE } from "@synap-core/types/agents";
import { runnerChoices, type PlaybookRunner } from "@synap/playbooks";
import { scopedDb, type AccessContext } from "../../access/index.js";
import { isPodAdmin } from "../../utils/workspace-role.js";
import { auditLog } from "../../utils/audit-log.js";
import { setAgentJob } from "../agent-job.js";
import { agentDutyOfRow, syncAgentDutyPractices } from "../agent-duties.js";
import {
  getPersonality,
  toPersonalityView,
  wearablePersonalityRows,
  type PersonalityView,
} from "./personalities.js";
import type { ReachDelivery } from "../knowhow/agent-reach.js";

/** An agent's personalities, as its page reads them. */
export interface AgentPersonalitiesView {
  agentUserId: string;
  /**
   * The default's slug as stored (`users.agent_role`); null = none. Set but
   * with `default` null: a value no personality its person can wear holds
   * (the page shows it as it is, never silently as "none").
   */
  defaultSlug: string | null;
  /** The default personality; null = none (or unresolved, see `defaultSlug`). */
  default: PersonalityView | null;
  /** What it can also be, by name; never the default. */
  available: PersonalityView[];
}

interface AgentRow {
  id: string;
  name: string | null;
  agentRole: string | null;
  createdByUserId: string | null;
}

/** The agent, when `callerId` may read it (its person, or a pod admin). */
async function readableAgent(
  callerId: string,
  agentUserId: string
): Promise<AgentRow | null> {
  const agent = await loadAgent(agentUserId);
  if (!agent) return null;
  if (agent.createdByUserId === callerId) return agent;
  return (await isPodAdmin(callerId)) ? agent : null;
}

/** The agent, when `callerId` is its person (the only one who changes it). */
async function ownAgent(
  callerId: string,
  agentUserId: string
): Promise<AgentRow> {
  const agent = await loadAgent(agentUserId);
  if (!agent || agent.createdByUserId !== callerId)
    throw new TRPCError({ code: "NOT_FOUND", message: "Agent not found." });
  return agent;
}

async function loadAgent(agentUserId: string): Promise<AgentRow | null> {
  const [agent] = await db
    .select({
      id: users.id,
      name: users.name,
      agentRole: users.agentRole,
      agentType: users.agentType,
      createdByUserId: users.createdByUserId,
    })
    .from(users)
    .where(and(eq(users.id, agentUserId), eq(users.userType, "agent")))
    .limit(1);
  // A computer is not an agent that wears a personality.
  if (!agent || agent.agentType === MACHINE_AGENT_TYPE) return null;
  return agent;
}

/** The live rows of what `agentUserId` can also be. */
async function heldRows(agentUserId: string): Promise<PersonalityRow[]> {
  const rows = await db
    .select({ p: personalities })
    .from(agentPersonalities)
    .innerJoin(
      personalities,
      eq(personalities.id, agentPersonalities.personalityId)
    )
    .where(
      and(
        eq(agentPersonalities.agentUserId, agentUserId),
        isNull(personalities.archivedAt)
      )
    );
  return rows.map((r) => r.p);
}

/**
 * An agent's default and what it can also be, read for `callerId` (its
 * person or a pod admin); null when they may not read it.
 */
export async function readAgentPersonalities(
  callerId: string,
  agentUserId: string
): Promise<AgentPersonalitiesView | null> {
  const agent = await readableAgent(callerId, agentUserId);
  if (!agent) return null;
  const owner = agent.createdByUserId;
  const [admin, held, defaultRows] = await Promise.all([
    isPodAdmin(callerId),
    heldRows(agent.id),
    agent.agentRole
      ? wearablePersonalityRows(owner, { slugs: [agent.agentRole] })
      : Promise.resolve([] as PersonalityRow[]),
  ]);
  const defaultRow = defaultRows[0] ?? null;
  const view = (r: PersonalityRow) => toPersonalityView(r, callerId, admin);
  return {
    agentUserId: agent.id,
    defaultSlug: agent.agentRole ?? null,
    default: defaultRow ? view(defaultRow) : null,
    available: held
      .filter((r) => r.slug !== agent.agentRole)
      .sort(
        (a, b) => a.name.localeCompare(b.name) || a.slug.localeCompare(b.slug)
      )
      .map(view),
  };
}

/** The live row `slug` names among what the agent's person can wear. */
async function wearableFor(
  ownerUserId: string,
  slug: string
): Promise<PersonalityRow> {
  const [row] = await wearablePersonalityRows(ownerUserId, { slugs: [slug] });
  if (!row)
    throw new TRPCError({
      code: "NOT_FOUND",
      message: `No personality "${slug}" is available to this agent.`,
    });
  return row;
}

/**
 * Set the agent's DEFAULT personality (`slug`; null = none) through the
 * identity door `setAgentJob`; it then leaves the "can also be" list.
 * The agent's person only.
 */
export async function setAgentDefaultPersonality(input: {
  callerId: string;
  agentUserId: string;
  slug: string | null;
}): Promise<AgentPersonalitiesView> {
  await ownAgent(input.callerId, input.agentUserId);
  const set = await setAgentJob({
    callerId: input.callerId,
    agentUserId: input.agentUserId,
    role: input.slug,
  });
  if (set.role) {
    const rows = await wearablePersonalityRows(input.callerId, {
      slugs: [set.role],
    });
    if (rows[0])
      await db
        .delete(agentPersonalities)
        .where(
          and(
            eq(agentPersonalities.agentUserId, input.agentUserId),
            eq(agentPersonalities.personalityId, rows[0].id)
          )
        );
  }
  return (await readAgentPersonalities(input.callerId, input.agentUserId))!;
}

export type AgentPersonalityChange = "added" | "removed" | "unchanged";

/**
 * Let the agent also be `slug`. Its default already: unchanged (never listed
 * twice). The agent's person only.
 */
export async function addAgentPersonality(input: {
  callerId: string;
  agentUserId: string;
  slug: string;
}): Promise<{ status: AgentPersonalityChange; agent: AgentPersonalitiesView }> {
  const agent = await ownAgent(input.callerId, input.agentUserId);
  const row = await wearableFor(input.callerId, input.slug);
  let status: AgentPersonalityChange = "unchanged";
  if (row.slug !== agent.agentRole) {
    const inserted = await db
      .insert(agentPersonalities)
      .values({
        agentUserId: agent.id,
        personalityId: row.id,
        addedByUserId: input.callerId,
      })
      .onConflictDoNothing()
      .returning({ id: agentPersonalities.personalityId });
    if (inserted.length > 0) status = "added";
  }
  if (status !== "unchanged") audit(input.callerId, agent.id, "add", row);
  return {
    status,
    agent: (await readAgentPersonalities(input.callerId, agent.id))!,
  };
}

/**
 * The agent no longer takes on `slug` (every row of that slug it holds). Its
 * default is not removed here: set another, or none. The agent's person only.
 */
export async function removeAgentPersonality(input: {
  callerId: string;
  agentUserId: string;
  slug: string;
}): Promise<{ status: AgentPersonalityChange; agent: AgentPersonalitiesView }> {
  const agent = await ownAgent(input.callerId, input.agentUserId);
  const ids = (
    await db
      .select({ id: personalities.id })
      .from(personalities)
      .where(eq(personalities.slug, input.slug))
  ).map((r) => r.id);
  const removed =
    ids.length === 0
      ? []
      : await db
          .delete(agentPersonalities)
          .where(
            and(
              eq(agentPersonalities.agentUserId, agent.id),
              inArray(agentPersonalities.personalityId, ids)
            )
          )
          .returning({ id: agentPersonalities.personalityId });
  const status: AgentPersonalityChange =
    removed.length > 0 ? "removed" : "unchanged";
  if (status === "removed")
    audit(input.callerId, agent.id, "remove", { slug: input.slug });
  return {
    status,
    agent: (await readAgentPersonalities(input.callerId, agent.id))!,
  };
}

/**
 * Whether `agentUserId` already wears `role`: its default, or one it can
 * also be. A read: a door that would ask the person to give it a role asks
 * nothing when it already has it.
 */
export async function agentWearsRole(
  agentUserId: string,
  role: string
): Promise<boolean> {
  const agent = await loadAgent(agentUserId);
  if (!agent) return false;
  if (agent.agentRole === role) return true;
  return (await heldRows(agentUserId)).some((p) => p.slug === role);
}

/** What wearing a role did to the agent (`wearAgentRole`). */
export type WornAgentRole =
  /** It had no default: the role is its default now (with its skills). */
  | "default"
  /** It had another default: it can also be this role now. */
  | "also"
  /** It already wore it (its default, or one it can also be). */
  | "already"
  /** No personality its person can wear has this slug: nothing changed. */
  | "not_wearable";

/**
 * The agent `agentUserId` (of `ownerUserId`) wears `role`, asked by a door
 * that found or made it for a role (0530: one agent per program per
 * computer, the role is worn, never a second agent). Its default when it has
 * none (the same writes as `setAgentJob`: the slug and its skills as the
 * `duty` preset), else one it can also be. Never replaces a default. The
 * door's own check of the role ran before (`resolveAgentDuty`); a slug its
 * person cannot wear changes nothing (`not_wearable`).
 *
 * Called ONLY by `wearDecidedRole` (agent-identity-service.ts), whose
 * callers are each the person's decision: their own click, or their approval
 * of a request; a key's request never wears a role by itself (tripwire
 * `personality-writes-person-only`).
 */
export async function wearAgentRole(input: {
  agentUserId: string;
  ownerUserId: string;
  role: string;
}): Promise<WornAgentRole> {
  const agent = await loadAgent(input.agentUserId);
  if (!agent || agent.createdByUserId !== input.ownerUserId)
    return "not_wearable";
  if (agent.agentRole === input.role) return "already";
  const [row] = await wearablePersonalityRows(input.ownerUserId, {
    slugs: [input.role],
  });
  if (!row) return "not_wearable";

  if (!agent.agentRole) {
    // Only over no default (compare-and-set): a default set meanwhile wins,
    // and this role is then one it can also be.
    const set = await db.transaction(async (tx) => {
      const updated = await tx
        .update(users)
        .set({ agentRole: row.slug, updatedAt: new Date() })
        .where(and(eq(users.id, agent.id), isNull(users.agentRole)))
        .returning({ id: users.id });
      if (updated.length === 0) return false;
      await syncAgentDutyPractices(tx, agent.id, agentDutyOfRow(row));
      // Never listed twice: the default leaves "can also be".
      await tx
        .delete(agentPersonalities)
        .where(
          and(
            eq(agentPersonalities.agentUserId, agent.id),
            eq(agentPersonalities.personalityId, row.id)
          )
        );
      return true;
    });
    if (set) {
      void auditLog({
        subjectType: "agent_user",
        action: "update",
        phase: "completed",
        subjectId: agent.id,
        userId: input.ownerUserId,
        workspaceId: null,
        data: {
          kind: "agent_job",
          via: "find_or_create",
          before: { role: null },
          after: { role: row.slug },
        },
      });
      return "default";
    }
    const [now] = await db
      .select({ agentRole: users.agentRole })
      .from(users)
      .where(eq(users.id, agent.id))
      .limit(1);
    if (now?.agentRole === row.slug) return "already";
  }

  const inserted = await db
    .insert(agentPersonalities)
    .values({
      agentUserId: agent.id,
      personalityId: row.id,
      addedByUserId: input.ownerUserId,
    })
    .onConflictDoNothing()
    .returning({ id: agentPersonalities.personalityId });
  if (inserted.length === 0) return "already";
  audit(input.ownerUserId, agent.id, "add", row);
  return "also";
}

function audit(
  callerId: string,
  agentUserId: string,
  change: "add" | "remove",
  personality: { slug: string; id?: string }
): void {
  void auditLog({
    subjectType: "agent_user",
    action: "update",
    phase: "completed",
    subjectId: agentUserId,
    userId: callerId,
    workspaceId: null,
    data: {
      kind: "agent_personality",
      change,
      slug: personality.slug,
      personalityId: personality.id ?? null,
    },
  });
}

// ── Who uses a personality ──────────────────────────────────────────────────

export interface PersonalityUsage {
  slug: string;
  /**
   * The agents that hold it: as their default, or as one they can also be.
   * `synapAi`: a person's own Synap AI (`isPersonalAgent`), drawn as the AI
   * tile the way the Agents list draws it (one object, one look); absent for
   * any other agent.
   */
  agents: {
    agentUserId: string;
    name: string | null;
    synapAi?: true;
    isDefault: boolean;
    /**
     * How it receives know-how (`reachDelivery`): a connected agent's default
     * reaches it through the standing read, when it starts work.
     */
    delivery: ReachDelivery;
    /**
     * A connected agent whose default this is, and whose words can never be
     * sent to it (`AgentReach.personalityTooLong`).
     */
    personalityTooLong?: true;
  }[];
  /**
   * The playbooks whose runner names it (`runner: { role: <slug> }`): the
   * playbook's own runner (`stageKey` null) or one step's.
   */
  playbookSteps: {
    playbookId: string;
    playbookName: string;
    stageKey: string | null;
    stageName: string | null;
  }[];
}

/** Does this runner name `slug` (`{ role }`, the personality's slug)? */
export function runnerNamesPersonality(runner: unknown, slug: string): boolean {
  return runnerChoices(runner as PlaybookRunner | null | undefined).some(
    (c) =>
      typeof c === "object" &&
      c !== null &&
      "role" in c &&
      (c as { role?: unknown }).role === slug
  );
}

/**
 * Who uses the personality `slug` resolves to for the reader (NOT_FOUND when
 * they cannot read one): the agents they may see that hold it (their own; a
 * pod admin every agent) and the playbooks they can read whose runner names
 * it. A pod-wide personality is not counted for an agent whose person holds
 * their own of the same slug (that agent wears its person's own).
 */
export async function personalityUsage(
  access: AccessContext,
  slug: string
): Promise<PersonalityUsage | null> {
  const resolved = await getPersonality(access, slug);
  if (!resolved) return null;
  const admin = await isPodAdmin(access.userId);

  const agentRows = await db
    .select({
      id: users.id,
      name: users.name,
      agentRole: users.agentRole,
      agentType: users.agentType,
      createdByUserId: users.createdByUserId,
      isPersonalAgent: users.isPersonalAgent,
      createdVia: users.createdVia,
    })
    .from(users)
    .where(
      and(
        eq(users.userType, "agent"),
        admin ? undefined : eq(users.createdByUserId, access.userId),
        or(
          eq(users.agentRole, slug),
          inArray(
            users.id,
            db
              .select({ id: agentPersonalities.agentUserId })
              .from(agentPersonalities)
              .where(eq(agentPersonalities.personalityId, resolved.id))
          )
        )
      )
    );
  const heldIds = new Set(
    (
      await db
        .select({ id: agentPersonalities.agentUserId })
        .from(agentPersonalities)
        .where(eq(agentPersonalities.personalityId, resolved.id))
    ).map((r) => r.id)
  );
  // Whose person holds their own of this slug (they wear theirs, not the pod's).
  const ownersWithOwn = new Set(
    (
      await db
        .select({ owner: personalities.ownerUserId })
        .from(personalities)
        .where(
          and(
            eq(personalities.slug, slug),
            eq(personalities.scope, "person"),
            isNull(personalities.archivedAt)
          )
        )
    )
      .map((r) => r.owner)
      .filter((o): o is string => !!o)
  );
  // A person's own row is read by its owner only, so it is the reader's.
  const wearsThisOne = (owner: string | null) =>
    resolved.scope === "person"
      ? owner === access.userId
      : !owner || !ownersWithOwn.has(owner);
  const { reachDelivery, readPersonalityTooLong } =
    await import("../knowhow/agent-reach.js");
  const listed = agentRows
    .filter((a) => a.agentType !== MACHINE_AGENT_TYPE)
    .map((a) => {
      const isDefault = a.agentRole === slug && wearsThisOne(a.createdByUserId);
      return {
        agentUserId: a.id,
        name: a.name,
        ...(a.isPersonalAgent ? { synapAi: true as const } : {}),
        isDefault,
        delivery: reachDelivery(a),
        row: a,
        held: heldIds.has(a.id),
      };
    })
    .filter((a) => a.isDefault || a.held)
    .map(({ held: _held, ...a }) => a)
    .sort((a, b) => (a.name ?? "").localeCompare(b.name ?? ""));

  const agents: PersonalityUsage["agents"] = await Promise.all(
    listed.map(async ({ row, ...a }) =>
      a.isDefault &&
      a.delivery === "connects" &&
      (await readPersonalityTooLong(access.userId, row))
        ? { ...a, personalityTooLong: true as const }
        : a
    )
  );
  // Narrowed in SQL to the rows whose runner text holds the slug, then
  // checked exactly (`runnerNamesPersonality`).
  const needle = `%${JSON.stringify(slug)}%`;
  const books = await scopedDb(access).findMany<{
    id: string;
    name: string;
    runner: unknown;
    stages: unknown;
  }>(playbooks, {
    where: drizzleSql`(${playbooks.runner}::text LIKE ${needle} OR ${playbooks.stages}::text LIKE ${needle})`,
  });
  const playbookSteps: PersonalityUsage["playbookSteps"] = [];
  for (const book of books) {
    if (runnerNamesPersonality(book.runner, slug))
      playbookSteps.push({
        playbookId: book.id,
        playbookName: book.name,
        stageKey: null,
        stageName: null,
      });
    const stages = Array.isArray(book.stages) ? book.stages : [];
    for (const stage of stages as {
      key?: unknown;
      name?: unknown;
      runner?: unknown;
    }[]) {
      if (stage && runnerNamesPersonality(stage.runner, slug))
        playbookSteps.push({
          playbookId: book.id,
          playbookName: book.name,
          stageKey: typeof stage.key === "string" ? stage.key : null,
          stageName: typeof stage.name === "string" ? stage.name : null,
        });
    }
  }
  playbookSteps.sort(
    (a, b) =>
      a.playbookName.localeCompare(b.playbookName) ||
      (a.stageKey ?? "").localeCompare(b.stageKey ?? "")
  );
  return { slug, agents, playbookSteps };
}
