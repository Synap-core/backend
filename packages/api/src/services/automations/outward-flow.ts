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
 * Steps that only decide, shape or wait: they read nothing of the owner's and
 * reach nothing outside. A `capability` / `skill` step is judged by its verb
 * (below); a `fetch` or `output` by what it reaches. Any other step type
 * counts as the owner's (fail closed: a new step type is refused until it is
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
  // Arithmetic, a fallback or the time (`executeComputeStep`): no read.
  "compute",
]);

/**
 * Built-in verbs that only WRITE into the pod, through their own governed
 * door, attributed to the run, or run the pod's AI on the text they are
 * given: they read nothing private of the owner's and spend none of their
 * accounts. Every other verb (a read in the owner's lens,
 * the pod's AI run for the owner, an outward send, a governance or install
 * act, a skill that is not built in) counts as the owner's.
 */
export const POD_ONLY_BUILTINS: ReadonlySet<string> = new Set([
  // The pod's AI on the text the step is given: it reads nothing by itself
  // and uses no person's account. What feeds it (a read step) is judged on
  // its own.
  "ai.generate",
  "ai.triage",
  "channel.create",
  "feed.post",
  "entity.create",
  "entity.update",
  "entity_facet.attach",
  "entity_facet.update",
  "entity_facet.detach",
  "graph.link",
  "document.create",
  "number.claim",
]);

/**
 * The built-ins judged as the owner's, written out so that every key of
 * `BUILTIN_VERBS` is classified one way or the other: a new built-in fails
 * `owner-accounts.test.ts` until somebody decides. The rule itself never
 * reads this list: anything not in {@link POD_ONLY_BUILTINS} is the owner's.
 */
export const OWNER_SCOPED_BUILTINS: ReadonlySet<string> = new Set([
  "output.generate",
  "message.interpret",
  "entity.query",
  "channel.resolve",
  "channel.ensure",
  "channel.bind",
  "graph.relations",
  "graph.neighbours",
  "feed.read",
  "entity.delete",
  "document.update",
  "document.read",
  "document.freeze_charts",
  "document.stamp_diagnostics",
  "lens.page",
  "measure.check",
  "entity_facet.list",
  "market.search",
  "market.install",
  "inbound_source.connect",
  "market.scaffold",
  "tool.request",
  "computer.run_recipe",
  "connector.health_check",
  "capability.rotate_key",
  "channel.ingest",
  "messaging.send",
  "messaging.accounts",
  "channel.history",
  "governance.recommend_tighten",
  "governance.recommend_raise_ceiling",
  "governance.recommend_raise_proposal_cap",
  "governance.recommend_tighten_posture",
  "automation.recommend_health",
  "pod_health.read_section",
  "perf.report",
  "playbook.update",
  "automation.update",
  "automation.activate",
  "automation.pause",
  "automation.delete",
  "automation.archive",
  "view.update",
  "cell.update",
  "playbook.archive",
  "skill.update_rule",
  "profile.propose_retire",
  "pod_hygiene.propose_pack",
  "property_def.propose_retire",
  "web.read",
  "http.get_json",
  "http.allow_host",
  "agent_report.mark_fixed",
  "web.search",
  "library.search",
  "library.add",
  "library.add_status",
  "snippet.render",
  "document.generate",
  "pdf.ocr",
  "pdf.compress",
  "pdf.merge",
  "pdf.split",
  "pdf.redact",
  "pdf.to_pdf",
  "pdf.to_markdown",
  "pdf.from_document",
  "pdf.info",
  "design.read",
  "design.catalog",
  "design.apply",
  "storybook.sync",
  "storybook.changed",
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
 * Does this flow act with its OWNER's accounts or lens (a connection, a vault
 * key, their computer, an outside conversation, a read of what they can see,
 * a verb that is not a plain pod write) or with something that cannot be read
 * (counted as yes)? An automation runs as its owner, so such a flow is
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
    if (type === "capability" || type === "skill") {
      const row =
        type === "capability"
          ? typeof data.verbId === "string"
            ? lookup.byVerb(data.verbId)
            : undefined
          : typeof data.skillId === "string"
            ? lookup.byId(data.skillId)
            : undefined;
      const name = typeof row?.name === "string" ? row.name : "";
      if (row?.kind === "builtin" && POD_ONLY_BUILTINS.has(name)) continue;
      return yes(`the ${name || "unread"} step`);
    }
    if (type === "fetch" || type === "output") continue;
    if (!POD_ONLY_STEP_TYPES.has(type)) {
      return yes(`a ${type || "nameless"} step`);
    }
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
