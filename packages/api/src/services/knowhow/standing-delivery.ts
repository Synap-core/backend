/**
 * THE STANDING READ, DELIVERED (K2 W1) — what an agent that connects (Claude
 * Code, Codex, Hermes, any MCP client with a key) is handed of the pod's
 * standing rules: the `standing` block of the `synap_orient` and
 * `synap_start_session` replies, and the `synap_standing` tool (founder
 * decision k2-outside-agents, 22 Dec 2026: "Deliver rules to connected agents
 * now"; design k2 §2 C).
 *
 * ONE READ: the words, their version and every fence are
 * `readStandingForAgent`'s (`./standing-for-agent.ts`), run under the calling
 * key's grant (`getRequestGrant`, entered by the MCP door). Nothing here reads
 * a rule row. What this adds:
 *   - which agent is calling: the roster floor (`loadAgent`), as the key's
 *     person;
 *   - the reply's words for each refusal: an agent the pod runs gets NO block
 *     (its turn already carries the rules, design §2 C.4); a key that may not
 *     read them (`grant`), another person's key (`person`), an agent its
 *     person cannot list (`agent`) and a failed read (`read-failed`) get
 *     `{status: 'unavailable'}`, never an error and never an empty list;
 *   - `unchanged` when the caller already holds this version
 *     (`standingVersion`), so a repeat costs a few bytes, not the rules;
 *   - the block's budget, in the design's order: the rules' WORDS are the IS
 *     tier (2,000 tokens, newest first, whole rules only: a rule that does not
 *     fit is left out, counted and named, never cut); every-turn skills are
 *     names and load refs, at most {@link STANDING_SKILLS_NAMED}, the rest
 *     counted;
 *   - the served stamp (`agent_standing_served`), written by the caller once
 *     the words are actually in a reply ({@link stampStandingServed});
 *   - the one line the MCP `instructions` carry ({@link standingPointerFor}):
 *     how many rules, never their words, so no stamp.
 */

import { createLogger } from "@synap-core/core";
import { and, db, eq, focusSessions, getRequestGrant } from "@synap/database";
import {
  agentStandingServed,
  type AgentStandingChannel,
} from "@synap/database/schema";
import { loadAgent } from "./agent-reach.js";
import { readStandingForAgent, type Standing } from "./standing-for-agent.js";

const logger = createLogger({ module: "knowhow/standing-delivery" });

/** Every-turn skills named in one block; the rest are counted. */
export const STANDING_SKILLS_NAMED = 10;
/** Rules left out of the tier named in one block; the rest are counted. */
export const STANDING_LEFT_OUT_NAMED = 10;

/** Why nothing was served, said to the agent. */
export type StandingUnavailable = "grant" | "person" | "agent" | "read-failed";

const UNAVAILABLE_MESSAGE: Record<StandingUnavailable, string> = {
  grant:
    "This key may not read the pod's rules here, so none were sent. The person can widen its access in pod admin.",
  person:
    "This key acts for another person than this agent's, so the agent's rules were not sent.",
  agent: "This agent is not on its person's agent list, so no rules were sent.",
  "read-failed":
    "The pod's rules could not be read just now, so none were sent: this is a failure, not an empty list. Ask again with `standing`.",
};

/** How the agent uses a served block (tool names are stems, as the instructions). */
const SERVED_HOW =
  "Follow these on every turn unless the person says otherwise. Pass `standingVersion` with this version to `orient` or `start_session` and they are not sent again while unchanged; `standing` reads them any time.";

export type StandingBlock =
  | {
      status: "served";
      version: string;
      /** The STANDING RULES section, byte for byte what a pod-run turn gets. */
      text: string;
      rules: Standing["rules"];
      /** Skills a pod-run turn carries every time: load them by `ref`. */
      everyTurnSkills: Array<{
        name: string;
        ref: string | null;
        why: Standing["everyTurnSkills"][number]["why"];
      }>;
      /** What the block does not carry, and how much of it. */
      leftOut?: {
        /** Rules whose words did not fit the tier, named up to a cap. */
        rules?: { count: number; names: string[] };
        /** Every-turn skills past the named cap. */
        everyTurnSkills?: number;
      };
      /** Parts of the read that failed (the space brief, the personality). */
      unavailable?: Standing["unavailable"];
      how: string;
    }
  | { status: "unchanged"; version: string }
  | { status: "unavailable"; why: StandingUnavailable; message: string };

/** The served block of one standing read, cut to its budget. */
function servedBlock(standing: Standing): StandingBlock {
  const named = standing.everyTurnSkills.slice(0, STANDING_SKILLS_NAMED);
  const skillsOver = standing.everyTurnSkills.length - named.length;
  const leftOut = {
    ...(standing.skipped.length > 0
      ? {
          rules: {
            count: standing.skipped.length,
            names: standing.skipped
              .slice(0, STANDING_LEFT_OUT_NAMED)
              .map((s) => s.name),
          },
        }
      : {}),
    ...(skillsOver > 0 ? { everyTurnSkills: skillsOver } : {}),
  };
  return {
    status: "served",
    version: standing.version,
    text: standing.text,
    rules: standing.rules,
    everyTurnSkills: named.map(({ name, ref, why }) => ({ name, ref, why })),
    ...(Object.keys(leftOut).length > 0 ? { leftOut } : {}),
    ...(standing.unavailable.length > 0
      ? { unavailable: standing.unavailable }
      : {}),
    how: SERVED_HOW,
  };
}

/**
 * The space the rules are read in, or a read of it: a read that fails is then
 * said as `read-failed`, and the reply carrying the block still goes out.
 */
export type StandingSpace = string | null | (() => Promise<string | null>);

/**
 * The standing block for the calling agent, in one space (or none).
 *
 * @param agentUserId the calling agent; absent (a person's own key): `null`.
 * @param personUserId the person the calling key acts for.
 * @param knownVersion the version the caller already holds (`standingVersion`).
 * @returns `null` when there is nothing to say: no agent is calling, or the
 *   pod runs it (its turn carries the rules).
 */
export async function standingBlockFor(input: {
  agentUserId: string | undefined;
  personUserId: string;
  workspaceId: StandingSpace;
  knownVersion?: string | undefined;
}): Promise<StandingBlock | null> {
  if (!input.agentUserId) return null;
  const unavailable = (why: StandingUnavailable): StandingBlock => ({
    status: "unavailable",
    why,
    message: UNAVAILABLE_MESSAGE[why],
  });
  let read: Awaited<ReturnType<typeof readStandingForAgent>>;
  try {
    const agent = await loadAgent(input.personUserId, input.agentUserId);
    if (!agent) return unavailable("agent");
    read = await readStandingForAgent({
      agent,
      workspaceId:
        typeof input.workspaceId === "function"
          ? await input.workspaceId()
          : input.workspaceId,
      grant: getRequestGrant() ?? null,
      keyPersonUserId: input.personUserId,
    });
  } catch (err) {
    logger.warn(
      { err, agentUserId: input.agentUserId },
      "standing read failed"
    );
    return unavailable("read-failed");
  }
  if (!read.served)
    return read.why === "house-agent" ? null : unavailable(read.why);
  if (input.knownVersion && input.knownVersion === read.standing.version)
    return { status: "unchanged", version: read.standing.version };
  return servedBlock(read.standing);
}

/**
 * The space an agent's standing rules are read in outside a session: the one
 * the caller pinned, else the agent's focus, else none. Read by orient and the
 * instructions pointer line.
 */
export async function agentStandingSpace(
  pinned: string | undefined,
  agentUserId: string | undefined
): Promise<string | null> {
  if (pinned || !agentUserId) return pinned ?? null;
  const { getAgentFocusWorkspaceId } =
    await import("../agent-identity-service.js");
  return getAgentFocusWorkspaceId(agentUserId);
}

/**
 * The `instructions` line that says rules are waiting, or `undefined` when the
 * agent is sent none (no agent, one the pod runs, a refused or failed read, no
 * rule). Counted from the block the agent would be served, under the calling
 * key's grant: never a second derivation of which rules apply. Never throws.
 */
export async function standingPointerFor(input: {
  agentUserId: string | undefined;
  personUserId: string;
  /** The space pinned on the connection, if any. */
  workspaceId: string | undefined;
}): Promise<string | undefined> {
  const block = await standingBlockFor({
    agentUserId: input.agentUserId,
    personUserId: input.personUserId,
    workspaceId: () => agentStandingSpace(input.workspaceId, input.agentUserId),
  });
  if (block?.status !== "served" || block.rules.length === 0) return undefined;
  const n = block.rules.length;
  return n === 1
    ? "1 standing rule applies to you: it comes in orient and start_session as standing."
    : `${n} standing rules apply to you: they come in orient and start_session as standing.`;
}

/**
 * Record that `version` was SENT to the agent on `channel` (one row per agent
 * and channel). Call it only once the words are in the reply. A failed write
 * is logged and the reply goes out: the agent still has the rules, Know-how
 * only cannot say when it last got them.
 */
export async function stampStandingServed(input: {
  agentUserId: string;
  channel: AgentStandingChannel;
  version: string;
}): Promise<void> {
  const servedAt = new Date();
  try {
    await db
      .insert(agentStandingServed)
      .values({ ...input, servedAt })
      .onConflictDoUpdate({
        target: [agentStandingServed.agentUserId, agentStandingServed.channel],
        set: { version: input.version, servedAt },
      });
  } catch (err) {
    logger.warn(
      { err, agentUserId: input.agentUserId, channel: input.channel },
      "standing served stamp failed"
    );
  }
}

/**
 * The channel of a `synap_standing` call, from the client's own name
 * (`X-Synap-Client`): the bridge reads it beside each prompt, a worker at each
 * run; anyone else asked for it.
 */
export function standingChannelOf(
  clientName: string | undefined
): AgentStandingChannel {
  if (clientName?.startsWith("synap-bridge/")) return "prompt";
  if (clientName?.startsWith("synap-worker/")) return "run";
  return "on-request";
}

/** How an agent that connects gets the words, as Know-how says it. */
export type ReachSentBy = "session-start" | "prompt" | "run";

/** What the pod has sent one agent, on the most frequent way it has. */
export interface StandingSent {
  sentBy: ReachSentBy;
  lastSentAt: Date | null;
  sentVersions: string[];
}

/**
 * The served stamps of one agent, read on its most frequent way: `prompt`,
 * else `run`, else the start of work (every other channel together). The time
 * and versions are that way's alone. A frequent way counts only while it is
 * current: once another channel sent different words after it, the bridge or
 * worker is taken as gone and the start of work speaks. Never stamped: the
 * start of work.
 */
export async function readStandingSent(
  agentUserId: string
): Promise<StandingSent> {
  const rows = await db
    .select({
      channel: agentStandingServed.channel,
      version: agentStandingServed.version,
      servedAt: agentStandingServed.servedAt,
    })
    .from(agentStandingServed)
    .where(eq(agentStandingServed.agentUserId, agentUserId));
  const current = (c: "prompt" | "run") => {
    const own = rows.find((r) => r.channel === c);
    return (
      !!own &&
      !rows.some(
        (r) =>
          r.channel !== c &&
          r.servedAt > own.servedAt &&
          r.version !== own.version
      )
    );
  };
  const sentBy: ReachSentBy =
    (["prompt", "run"] as const).find(current) ?? "session-start";
  const used =
    sentBy === "session-start"
      ? rows
      : rows.filter((r) => r.channel === sentBy);
  return {
    sentBy,
    lastSentAt: used.reduce<Date | null>(
      (last, r) => (last && last >= r.servedAt ? last : r.servedAt),
      null
    ),
    sentVersions: used.map((r) => r.version),
  };
}

/**
 * The space of a session the person owns (`null`: it has none), or
 * `undefined` when there is no such session: the same floor as
 * `synap_get_session`.
 */
export async function sessionSpaceFor(
  sessionId: string,
  personUserId: string
): Promise<string | null | undefined> {
  const [row] = await db
    .select({ workspaceId: focusSessions.workspaceId })
    .from(focusSessions)
    .where(
      and(
        eq(focusSessions.id, sessionId),
        eq(focusSessions.userId, personUserId)
      )
    )
    .limit(1);
  return row ? row.workspaceId : undefined;
}
