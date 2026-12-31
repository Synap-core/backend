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
 * EVERY BUILT-IN VERB, judged twice, in one table:
 *
 *  - `owner`: does a step of it act with its automation OWNER's accounts or
 *    lens (a read of what they can see, the pod's AI run for them, an outward
 *    send, a governance or install act)? `false`: it only writes into the pod
 *    through its own governed door, attributed to the run, or runs the pod's
 *    AI on the text it is given. Read by {@link flowUsesOwnerAccountsWith}.
 *  - `account`: does a run of it act with ONE PERSON's account or things (a
 *    connection, their messaging account, their conversations, their Library,
 *    their computer, a saved key), or read in their lens and hand back what
 *    it read (records, documents, files, a conversation)? A request to run it
 *    is then that person's (`services/capabilities/run-account.ts`). A
 *    function decides it from the run's parameters. `false` only for the pod's
 *    AI on given text, a governed write or edit of the pod's shared objects,
 *    an install or governance act, and reads of what is the pod's, not a
 *    person's.
 *
 * A key missing here is judged the strictest way by both readers (the
 * owner's; a person's account), and `owner-accounts.test.ts` fails until it
 * is classified.
 */
type AccountUse = boolean | ((parameters: Record<string, unknown>) => boolean);

/** `web.read`: the pod's own reader uses nobody's; a reader named by id is a verb that may use one. */
const READ_WITH_A_NAMED_READER: AccountUse = (parameters) =>
  typeof parameters.reader === "string" &&
  parameters.reader !== "" &&
  parameters.reader !== "builtin";

export const BUILTIN_VERB_REACH: Readonly<
  Record<string, { owner: boolean; account: AccountUse }>
> = {
  "ai.generate": { owner: false, account: false },
  "ai.triage": { owner: false, account: false },
  "channel.create": { owner: false, account: false },
  "feed.post": { owner: false, account: false },
  "entity.create": { owner: false, account: false },
  "entity.update": { owner: false, account: false },
  "entity_facet.attach": { owner: false, account: false },
  "entity_facet.update": { owner: false, account: false },
  "entity_facet.detach": { owner: false, account: false },
  "graph.link": { owner: false, account: false },
  "document.create": { owner: false, account: false },
  "number.claim": { owner: false, account: false },
  "output.generate": { owner: true, account: true },
  "message.interpret": { owner: true, account: true },
  "entity.query": { owner: true, account: true },
  "channel.resolve": { owner: true, account: true },
  "channel.ensure": { owner: true, account: true },
  "channel.bind": { owner: true, account: true },
  "graph.relations": { owner: true, account: true },
  "feed.read": { owner: true, account: true },
  "entity.delete": { owner: true, account: false },
  "document.update": { owner: true, account: false },
  "document.read": { owner: true, account: true },
  "document.freeze_charts": { owner: true, account: false },
  "document.stamp_diagnostics": { owner: true, account: false },
  "lens.page": { owner: true, account: true },
  "measure.check": { owner: true, account: true },
  "entity_facet.list": { owner: true, account: true },
  "market.search": { owner: true, account: false },
  "market.install": { owner: true, account: false },
  "inbound_source.connect": { owner: true, account: true },
  "market.scaffold": { owner: true, account: false },
  "tool.request": { owner: true, account: false },
  "computer.run_recipe": { owner: true, account: true },
  "connector.health_check": { owner: true, account: true },
  "capability.rotate_key": { owner: true, account: true },
  "channel.ingest": { owner: true, account: true },
  "messaging.send": { owner: true, account: true },
  "messaging.accounts": { owner: true, account: true },
  "channel.history": { owner: true, account: true },
  "governance.recommend_tighten": { owner: true, account: false },
  "governance.recommend_raise_ceiling": { owner: true, account: false },
  "governance.recommend_raise_proposal_cap": { owner: true, account: false },
  "governance.recommend_tighten_posture": { owner: true, account: false },
  "automation.recommend_health": { owner: true, account: false },
  "pod_health.read_section": { owner: true, account: false },
  "perf.report": { owner: true, account: false },
  "playbook.update": { owner: true, account: false },
  "automation.update": { owner: true, account: false },
  "automation.activate": { owner: true, account: false },
  "automation.pause": { owner: true, account: false },
  "automation.delete": { owner: true, account: false },
  "automation.archive": { owner: true, account: false },
  "view.update": { owner: true, account: false },
  "cell.update": { owner: true, account: false },
  "playbook.archive": { owner: true, account: false },
  "skill.update_rule": { owner: true, account: false },
  "profile.propose_retire": { owner: true, account: false },
  "pod_hygiene.propose_pack": { owner: true, account: false },
  "property_def.propose_retire": { owner: true, account: false },
  "web.read": { owner: true, account: READ_WITH_A_NAMED_READER },
  "http.get_json": { owner: true, account: false },
  "http.allow_host": { owner: true, account: false },
  "agent_report.mark_fixed": { owner: true, account: false },
  // Runs the person's own search provider, on their key.
  "web.search": { owner: true, account: true },
  "library.search": { owner: true, account: true },
  "library.add": { owner: true, account: true },
  "library.add_status": { owner: true, account: true },
  "snippet.render": { owner: true, account: true },
  "document.generate": { owner: true, account: false },
  "pdf.ocr": { owner: true, account: true },
  "pdf.compress": { owner: true, account: true },
  "pdf.merge": { owner: true, account: true },
  "pdf.split": { owner: true, account: true },
  "pdf.redact": { owner: true, account: true },
  "pdf.to_pdf": { owner: true, account: true },
  "pdf.to_markdown": { owner: true, account: true },
  "pdf.from_document": { owner: true, account: true },
  "pdf.info": { owner: true, account: true },
  "design.read": { owner: true, account: false },
  "design.catalog": { owner: true, account: false },
  "design.apply": { owner: true, account: false },
  "storybook.sync": { owner: true, account: true },
  "storybook.changed": { owner: true, account: true },
};

/** Built-ins that act with nothing of their automation owner's (`owner: false`). */
export const POD_ONLY_BUILTINS: ReadonlySet<string> = new Set(
  Object.entries(BUILTIN_VERB_REACH)
    .filter(([, v]) => !v.owner)
    .map(([k]) => k)
);

/** Built-ins judged as their automation owner's (`owner: true`), for the test. */
export const OWNER_SCOPED_BUILTINS: ReadonlySet<string> = new Set(
  Object.entries(BUILTIN_VERB_REACH)
    .filter(([, v]) => v.owner)
    .map(([k]) => k)
);

/**
 * Does a run of this built-in, with these parameters, act with one person's
 * account (`account` above)? A verb not in the table does (fail closed), and
 * so does any run whose parameters carry a saved key.
 */
export function builtinUsesAPersonsAccount(
  verb: string,
  parameters: Record<string, unknown>
): boolean {
  if (holdsVaultRef(parameters)) return true;
  const reach = Object.hasOwn(BUILTIN_VERB_REACH, verb)
    ? BUILTIN_VERB_REACH[verb]!
    : null;
  if (!reach) return true;
  return typeof reach.account === "function"
    ? reach.account(parameters)
    : reach.account;
}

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
