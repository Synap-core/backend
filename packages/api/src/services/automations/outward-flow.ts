/**
 * Does an automation's flow reach OUTSIDE the pod? (finding a959d0a3; founder,
 * 17 Dec 2026: "only purge or hard delete, outward sends, writes whose
 * reactions reach outside, and admin or connect acts ask".)
 *
 * An agent's automation runs under its agent's rules, so each run's outward
 * step is BLOCKED (`guardAgentOutwardEffect`) or files its own send; on an
 * Optimistic pod its create applied as a silent draft nobody was asked about.
 * So the agent's create, its edit of what runs and its switch-on are forced
 * to ONE proposal when the flow reaches outside; the person's approval of the
 * definition is what its runs then act on (0466).
 *
 * Read with the review's OWN reader, never a second one: `flowReach`
 * (`services/proposals/part-reach.ts`) reads each step the way the run door
 * would (a capability or skill step through the skill that answers it, a
 * fetch or webhook by its URL, a message by its tool), and a step it cannot
 * read counts. Outward = any host, any connection, any step it could not
 * read (fail closed), or a message into an EXTERNAL channel, which the run's
 * channel guard judges outward (an unreadable channel is outward too).
 */
import { db, inArray } from "@synap/database";
import { ChannelType, channels } from "@synap/database/schema";
import {
  partReachWords,
  type ProposalPartReach,
} from "@synap-core/types/proposals";
import { isUuid } from "@synap-core/types/property-render";
import { VAULT_REF_PREFIX } from "@synap-core/types/vault";
import {
  flowReach,
  readFlowStepSkillLookup,
  type StepSkillLookup,
} from "../proposals/part-reach.js";

export interface OutwardFlow {
  outward: boolean;
  reach: ProposalPartReach;
  /** Messages it posts into an outside conversation. */
  externalMessages: number;
}

function bag(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

/** The channel ids its `channel_message` outputs name, written out. */
function namedChannelIds(flow: unknown): string[] {
  const nodes = bag(flow).nodes;
  if (!Array.isArray(nodes)) return [];
  return nodes.flatMap((n) => {
    const node = bag(n);
    const data = bag(node.data);
    const id = bag(data.config).channelId;
    return node.type === "output" &&
      data.outputType === "channel_message" &&
      typeof id === "string" &&
      id.trim()
      ? [id.trim()]
      : [];
  });
}

export async function automationReachesOutside(
  flow: unknown,
  lens: { userId: string; workspaceId: string | null }
): Promise<OutwardFlow> {
  return reachOf(
    flow,
    await readFlowStepSkillLookup(flow, lens.userId, lens.workspaceId)
  );
}

async function reachOf(
  flow: unknown,
  lookup: StepSkillLookup
): Promise<OutwardFlow> {
  const reach = flowReach(flow, lookup);
  const ids = namedChannelIds(flow);
  const readable = ids.filter((id) => isUuid(id));
  const types = new Map<string, string>();
  if (readable.length > 0) {
    const rows = await db
      .select({ id: channels.id, channelType: channels.channelType })
      .from(channels)
      .where(inArray(channels.id, readable));
    for (const row of rows) types.set(row.id, row.channelType);
  }
  const externalMessages = ids.filter((id) => {
    const type = types.get(id);
    return !type || type === ChannelType.EXTERNAL;
  }).length;
  return {
    outward:
      reach.hosts.length > 0 ||
      reach.connections.length > 0 ||
      reach.unreadSteps > 0 ||
      externalMessages > 0,
    reach,
    externalMessages,
  };
}

/** The review card's why, when the flow reaches outside. */
export function outwardAutomationReason(flow: OutwardFlow): string {
  const parts = [
    ...(flow.reach.hosts.length ||
    flow.reach.connections.length ||
    flow.reach.unreadSteps
      ? [partReachWords(flow.reach)]
      : []),
    ...(flow.externalMessages > 0
      ? ["messages into an outside conversation"]
      : []),
  ];
  return `This automation reaches outside the pod (${parts.join("; ")}), so it asks you once before it runs.`;
}

/**
 * The steps that run on whatever the owner can reach, so what they touch is
 * not written in the flow: a playbook, a command, sandboxed code, another
 * automation.
 */
const OWNER_REACH_STEP_TYPES = new Set([
  "playbook_run",
  "command",
  "compute",
  "sub_automation",
]);

/**
 * The steps that only read, decide or write inside the pod. Any step type
 * not here and not a capability, skill, fetch or output counts as using the
 * owner's accounts (fail closed: a new step type is refused until it is
 * judged here).
 */
const POD_ONLY_STEP_TYPES = new Set([
  "trigger",
  "condition",
  "switch",
  "select",
  "transform",
  "delay",
  "loop",
  "guard",
  "claim",
  "query",
  "entity_read",
  "related_entities",
  "messages_query",
  "runs_query",
  "proposals_query",
]);

/**
 * Built-in verbs that act through the person who runs them: their connected
 * accounts, their computer, their search or reader provider. `flowReach`
 * reads a built-in as reaching nothing, so these are named here.
 */
const OWNER_ACCOUNT_BUILTINS = new Set([
  "connector.health_check",
  "computer.run_recipe",
  "messaging.accounts",
  "messaging.send",
  "channel.history",
  "channel.ingest",
  "library.search",
  "web.search",
  "capability.rotate_key",
  "inbound_source.connect",
]);

export interface OwnerAccountsUse {
  uses: boolean;
  /** The first reason found, for logs and tests. */
  why: string | null;
}

function holdsVaultRef(value: unknown): boolean {
  if (typeof value === "string") return value.includes(VAULT_REF_PREFIX);
  if (Array.isArray(value)) return value.some(holdsVaultRef);
  if (value && typeof value === "object") {
    return Object.values(value as Record<string, unknown>).some(holdsVaultRef);
  }
  return false;
}

/**
 * Does this flow act with its OWNER's accounts (a connection, a vault key,
 * their computer, an outside conversation) or with something that cannot be
 * read (counted as yes)? An automation runs as its owner, so such a flow is
 * started by hand only by its owner (`assertMayStartAutomation`). Read in the
 * owner's lens, with the review's own reader (`flowReach`).
 */
export function flowUsesOwnerAccountsWith(
  flow: unknown,
  lookup: StepSkillLookup,
  outward: OutwardFlow
): OwnerAccountsUse {
  const yes = (why: string): OwnerAccountsUse => ({ uses: true, why });
  if (outward.reach.connections.length > 0) {
    return yes(`connection: ${outward.reach.connections.join(", ")}`);
  }
  if (outward.reach.unreadSteps > 0) return yes("a step that cannot be read");
  if (outward.externalMessages > 0) return yes("an outside conversation");
  if (holdsVaultRef(flow)) return yes("a saved key");
  const nodes = bag(flow).nodes;
  if (nodes !== undefined && !Array.isArray(nodes)) {
    return yes("a flow that cannot be read");
  }
  for (const n of Array.isArray(nodes) ? nodes : []) {
    const node = bag(n);
    const type = typeof node.type === "string" ? node.type : "";
    const data = bag(node.data);
    if (OWNER_REACH_STEP_TYPES.has(type)) return yes(`a ${type} step`);
    if (type === "capability" || type === "skill") {
      const key =
        type === "capability"
          ? typeof data.verbId === "string"
            ? lookup.byVerb(data.verbId)
            : undefined
          : typeof data.skillId === "string"
            ? lookup.byId(data.skillId)
            : undefined;
      const name = typeof key?.name === "string" ? key.name : "";
      if (key?.kind === "builtin" && OWNER_ACCOUNT_BUILTINS.has(name)) {
        return yes(`the ${name} step`);
      }
      if (
        key?.kind === "builtin" &&
        name === "web.read" &&
        bag(data.inputMapping).reader !== undefined
      ) {
        return yes("the web.read step through a reader");
      }
      continue;
    }
    if (type === "fetch" || type === "output") continue;
    if (!POD_ONLY_STEP_TYPES.has(type))
      return yes(`a ${type || "nameless"} step`);
  }
  return { uses: false, why: null };
}

/** {@link flowUsesOwnerAccountsWith}, read from the pod in the owner's lens. */
export async function flowUsesOwnerAccounts(
  flow: unknown,
  owner: { userId: string; workspaceId: string | null }
): Promise<OwnerAccountsUse> {
  const lookup = await readFlowStepSkillLookup(
    flow,
    owner.userId,
    owner.workspaceId
  );
  return flowUsesOwnerAccountsWith(flow, lookup, await reachOf(flow, lookup));
}
