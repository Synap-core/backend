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
import {
  flowReach,
  readFlowStepSkillLookup,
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
  const reach = flowReach(
    flow,
    await readFlowStepSkillLookup(flow, lens.userId, lens.workspaceId)
  );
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
