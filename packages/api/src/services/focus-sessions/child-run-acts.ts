/**
 * CHILD ACTS (plan 50e1ee8e W2): a person, or their orchestrator within
 * governance, acts on a session's running agent.
 *
 *   - stop       the run ends now: the agent is taken off the session
 *                (`removeAs: "stop"`), its run fenced with cause `stop`;
 *   - take over  the person replaces the run: the agent is taken off
 *                (`removeAs: "take_over"`), cause `takeover`;
 *   - reassign   the session is handed to another agent in the SAME act
 *                (an add and a removal together), cause `reassign`. Never a
 *                parameter: derived from the act.
 *
 * Every act goes through the ONE detach door (`detachSessionAgent`), which
 * fences the old run (a late write gets 409 RUN_SUPERSEDED, its poll reads
 * `X-Synap-Fence-Cause`), records who caused it (0538) and, after its commit,
 * puts one plain line in the session's room ({@link tellRoomOfChildAct}).
 * No new door: `removeAs` rides the existing removal (MCP
 * `synap_update_session`, Hub `PATCH /focus-sessions/:id`, tRPC
 * `focusSessions.detachAgent`), and an agent's act asks the same gates
 * (`gateAgentRemoval`; a reassign files ONE hand-off proposal carrying the
 * removal, never auto-granted: `gateAgentHandOff` `replacesAgentId`).
 */
import {
  db,
  eq,
  focusSessions,
  users,
  type RosterReplaced,
  type RunFenceCause,
} from "@synap/database";
import { createLogger } from "@synap-core/core";
import {
  resolveChildActRoomLine,
  type ChildRunAct,
} from "@synap-core/types/vocabulary";
import { randomUUID } from "node:crypto";

const logger = createLogger({ module: "child-run-acts" });

/** How a removal says what it is (`removeAs`); absent = a plain removal (`handoff`). */
export const REMOVE_AS = ["stop", "take_over"] as const;
export type RemoveAs = (typeof REMOVE_AS)[number];

/**
 * The fence cause of one removal: what the caller named (`removeAs`), else a
 * reassign when the same act also put another agent on the session, else a
 * plain hand-off. Pure.
 */
export function removalCause(p: {
  removeAs?: RemoveAs | null;
  reassign?: boolean;
}): RunFenceCause {
  if (p.removeAs === "stop") return "stop";
  if (p.removeAs === "take_over") return "takeover";
  return p.reassign ? "reassign" : "handoff";
}

/** The refusal of a `removeAs` sent with no `removeAgentId`: nothing to say it of. */
export const REMOVE_AS_WITHOUT_REMOVAL_SENTENCE =
  "removeAs says why an agent comes off the session (stop, take_over): send it with removeAgentId.";

/**
 * The refusal of an AGENT's wholesale roster (`agentIds`) that leaves another
 * agent out (anything but one plain swap): taking an agent off is its own
 * governed write, never a side effect of a list.
 */
export const WHOLESALE_DROP_SENTENCE =
  "An agent takes another agent off a session with removeAgentId (its own reviewed write), never by leaving it out of agentIds. To hand the session from one agent to another, send addAgentId with removeAgentId.";

/**
 * What an AGENT's wholesale roster (`agentIds`) does to the agents it leaves
 * out (security review of #2040, the #1761 rule). Leaving itself out is the
 * agent removing itself, which it may. Leaving out exactly ONE other agent
 * while bringing exactly ONE new one is a swap: a reassign, filed as the
 * one hand-off proposal that carries the removal (`swap`). Any other list
 * that leaves another agent out is refused (`refuse`). `keep`: it leaves no
 * other agent out, and the list goes on as before. Pure.
 */
export function agentWholesaleRoster(
  actingAgentId: string,
  roster: readonly string[],
  agentIds: readonly string[]
):
  | { kind: "keep" }
  | { kind: "swap"; addAgentId: string; removeAgentId: string }
  | { kind: "refuse" } {
  const wanted = new Set(agentIds.map((a) => a.trim()).filter(Boolean));
  const droppedAll = roster.filter((a) => !wanted.has(a));
  const dropped = droppedAll.filter((a) => a !== actingAgentId);
  if (dropped.length === 0) return { kind: "keep" };
  const added = [...wanted].filter((a) => !roster.includes(a));
  if (
    dropped.length === 1 &&
    droppedAll.length === 1 &&
    added.length === 1 &&
    added[0] !== actingAgentId
  ) {
    return { kind: "swap", addAgentId: added[0]!, removeAgentId: dropped[0]! };
  }
  return { kind: "refuse" };
}

/**
 * The agent an AGENT's reassign takes off: the act hands the session to
 * `handedTo` and removes ANOTHER agent (neither itself nor the one it hands
 * to). Undefined when the act is not such a reassign: a person's act (no
 * gate), an agent removing itself (it may), or no removal. Pure.
 */
export function reassignReplaces(
  actingAgentId: string | null | undefined,
  handedTo: string,
  p: { removeAgentId?: string }
): string | undefined {
  const removing = p.removeAgentId?.trim();
  if (!actingAgentId || !removing) return undefined;
  if (removing === actingAgentId || removing === handedTo.trim())
    return undefined;
  return removing;
}

/** The causes a person reads in the room; the others say nothing there. */
function roomAct(cause: RunFenceCause): ChildRunAct | null {
  return cause === "stop" || cause === "takeover" || cause === "reassign"
    ? cause
    : null;
}

async function nameOf(
  userId: string | null | undefined
): Promise<string | null> {
  if (!userId) return null;
  const [row] = await db
    .select({ name: users.name })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);
  return row?.name ?? null;
}

/** Several agents' names, joined ("Codex, Claude"); null when none is named. */
async function namesOf(ids: readonly string[]): Promise<string | null> {
  const names = (await Promise.all([...new Set(ids)].map(nameOf))).filter(
    (n): n is string => !!n?.trim()
  );
  return names.length > 0 ? names.join(", ") : null;
}

/**
 * The room line of one child act, after its commit. "Stopped by <who>" only
 * when a run was actually stopped (`fenced > 0`); "Taken over by <who>" and
 * "Handed to <agent>" whenever the agent came off. A pod notice (role
 * system), in the session owner's language. Best-effort: never throws, the
 * act stands without its line.
 */
export async function tellRoomOfChildAct(p: {
  sessionId: string;
  cause: RunFenceCause;
  /** Who the line names for a stop or a take over: who acted, or approved. */
  byUserId?: string | null;
  /** A reassign: the agent the session was handed to. */
  handedToAgentId?: string | null;
  /** A reassign that put several agents on (a wholesale replace): all named. */
  handedToAgentIds?: readonly string[];
  /** Worker runs the act fenced. */
  fenced: number;
  /** The act's idempotency key (an approval: its proposal); default: a fresh one. */
  key?: string;
}): Promise<void> {
  const act = roomAct(p.cause);
  if (!act) return;
  if (act === "stop" && p.fenced === 0) return;
  try {
    const [session] = await db
      .select({
        id: focusSessions.id,
        userId: focusSessions.userId,
        channelId: focusSessions.channelId,
      })
      .from(focusSessions)
      .where(eq(focusSessions.id, p.sessionId))
      .limit(1);
    if (!session?.channelId) return;
    const [{ ownerWords }, { roomLine }, name] = await Promise.all([
      import("./close-ask.js"),
      import("../playbooks/stage-child.js"),
      act === "reassign"
        ? namesOf([
            ...(p.handedToAgentId ? [p.handedToAgentId] : []),
            ...(p.handedToAgentIds ?? []),
          ])
        : nameOf(p.byUserId),
    ]);
    const { locale } = await ownerWords(session.userId);
    await roomLine(
      session,
      resolveChildActRoomLine(act, name, locale),
      `child-act:${act}:${p.sessionId}:${p.key ?? randomUUID()}`
    );
  } catch (err) {
    logger.warn(
      { err, sessionId: p.sessionId, cause: p.cause },
      "child act: room line failed (the act stands)"
    );
  }
}

/**
 * The room line of a WHOLESALE roster replace that took an agent off
 * (`writeSessionPatch` `onRosterReplaced`): the same words as every other
 * door, so the person never meets silence on one path. A replace that also
 * put an agent on is a reassign ("Handed to …"); one that only took agents
 * off is a plain hand-off and, as on the other doors, says nothing.
 */
export function tellRoomOfRosterReplace(
  sessionId: string,
  change: RosterReplaced
): Promise<void> {
  return tellRoomOfChildAct({
    sessionId,
    cause: change.cause,
    handedToAgentIds: change.added,
    fenced: change.fenced,
  });
}
