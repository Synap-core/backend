/**
 * Push channel — does a PUSH reach the agent that asks to wait? (pollers-vs-push
 * plan b14ac588, Q3; founder decision D1, 20 Dec 2026.)
 *
 * Founder principle: everything is a reaction. An agent that a push will wake
 * on the answer must not hold a long-poll for it: `synap_wait_for_answer`
 * answers `will_wake` at once and the agent ends its turn. ONLY on a positive
 * signal, never by default — a wrong `will_wake` strands the agent, a missed
 * one only costs a held wait (the long-poll, as before).
 *
 * The signals, each a channel that already exists:
 *   - `bridge`   synap-bridge holds THIS conversation's change feed (a
 *                conversation-scope wait, `waitForConversationChanges`) bound
 *                to THIS session, now or within {@link FEED_GAP_GRACE_MS}
 *                (the gap between two of its waits: its cursor covers it). The
 *                bridge injects a `[Synap] …` prompt on the news. Read from
 *                THIS process's held feeds ({@link holdConversationFeed}):
 *                `session_runners` does not say which runner row is a feed and
 *                which an agent's own wait, so a feed held on another api
 *                process is not seen — the agent long-polls, as before.
 *                Bound session only: the bridge leaves a subagent's or a
 *                teammate's session to that agent (`newsForBinding`).
 *   - `dispatch` the agent has a dispatch binding (THE reach rule,
 *                `resolveAgentReach`, decided by the `dispatched_via` edge):
 *                the answer door sends through it (`wakeSessionHolder`).
 * NOT signals:
 *   - reach `pod`: an in-app agent has no wait tool (the answer starts its
 *     turn), and the reach rule also reads an agent that owns no key yet as
 *     `pod` — an absence, never a positive signal;
 *   - a computer's waker (yet): it only offers sessions no run is on, so a
 *     run waiting on its own session is not covered by it.
 */

import { createLogger } from "@synap-core/core";
import { resolveAgentReach } from "../agent-dispatch/agent-binding.js";

const logger = createLogger({ module: "push-channel" });

export type PushChannel = "bridge" | "dispatch";

/**
 * How long a feed that just returned still counts as held: the bridge calls
 * its next wait at once, from the cursor the last one gave, so nothing landing
 * in the gap is lost to it.
 */
export const FEED_GAP_GRACE_MS = 15_000;

interface FeedMark {
  held: number;
  lastSeen: number;
}

/** `<userId>\n<conversation>\n<bound session>` → its held feeds. */
const feeds = new Map<string, FeedMark>();

const feedKey = (userId: string, conversation: string, sessionId: string) =>
  `${userId}\n${conversation}\n${sessionId}`;

/**
 * Mark a conversation feed held, bound to `boundSessionId`, until the returned
 * release is called. A feed with no bound session marks nothing: which
 * session's news it delivers is the bridge's to decide.
 */
export function holdConversationFeed(
  p: { userId: string; conversation: string; boundSessionId?: string | null },
  now: () => number = Date.now
): () => void {
  if (!p.boundSessionId) return () => undefined;
  const key = feedKey(p.userId, p.conversation, p.boundSessionId);
  const mark = feeds.get(key) ?? { held: 0, lastSeen: now() };
  mark.held += 1;
  mark.lastSeen = now();
  feeds.set(key, mark);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    mark.held = Math.max(0, mark.held - 1);
    mark.lastSeen = now();
  };
}

/** Whether a conversation feed bound to `sessionId` is held now (or just was). */
export function isConversationFeedHeld(
  p: { userId: string; conversation: string; sessionId: string },
  now: () => number = Date.now
): boolean {
  const key = feedKey(p.userId, p.conversation, p.sessionId);
  const mark = feeds.get(key);
  if (!mark) return false;
  if (mark.held > 0) return true;
  if (now() - mark.lastSeen <= FEED_GAP_GRACE_MS) return true;
  feeds.delete(key);
  return false;
}

/** Test-only: forget every held feed. */
export function __resetConversationFeedsForTest(): void {
  feeds.clear();
}

/**
 * The push channel that will wake THIS agent on the session's news, or null
 * (keep the long-poll). A person's key (no agent) and a peek (a watcher) are
 * never told to end their turn. A failed reach read is null: the wait holds.
 */
export async function pushChannelFor(
  p: {
    userId: string;
    sessionId: string;
    agentUserId?: string | null;
    /** The conversation the request names (`<harness>:<id>`), if any. */
    conversation?: string | null;
    /** `stamp: false` — a watcher's read. */
    peek?: boolean;
  },
  deps: { reach?: typeof resolveAgentReach; now?: () => number } = {}
): Promise<PushChannel | null> {
  if (!p.agentUserId || p.peek) return null;
  if (
    p.conversation &&
    isConversationFeedHeld(
      {
        userId: p.userId,
        conversation: p.conversation,
        sessionId: p.sessionId,
      },
      deps.now
    )
  ) {
    return "bridge";
  }
  try {
    const reach = await (deps.reach ?? resolveAgentReach)(p.agentUserId);
    if (reach === "dispatch") return "dispatch";
  } catch (err) {
    logger.warn(
      { err, agentUserId: p.agentUserId },
      "push channel: reach read failed — the wait holds"
    );
  }
  return null;
}

/** What `will_wake` tells the agent to do, per channel. */
export function willWakeNext(channel: PushChannel): string {
  const by =
    channel === "bridge"
      ? "synap-bridge will start your next turn with a [Synap] prompt"
      : "the pod will send it to you through your dispatch binding";
  return `Nothing new yet, and you will be woken: when the person answers, ${by}. END YOUR TURN now (say in one line what you wait on); do not call synap_wait_for_answer again.`;
}
