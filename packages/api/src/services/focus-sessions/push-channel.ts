/**
 * Push channel — will a PUSH deliver THIS wait's result to the agent that
 * asks to wait? (pollers-vs-push plan b14ac588, Q3; founder decision D1.)
 *
 * `synap_wait_for_answer` answers `will_wake` at once (the agent ends its
 * turn) ONLY when a push is certain to deliver what this wait would have
 * returned; otherwise it keeps the long-poll. A lost wake strands the agent,
 * a held wait only costs load.
 *
 * The one signal: synap-bridge holds THIS conversation's change feed (a
 * conversation-scope wait, `waitForConversationChanges`) bound to THIS
 * session, listening to every kind this wait asks for, and every one of
 * those kinds is a waking kind (`WAKING_SESSION_CHANGE_KINDS`: the bridge
 * renders a `[Synap]` prompt for nothing else). Read from THIS process's held
 * feeds ({@link holdConversationFeed}): `session_runners` does not say which
 * runner row is a feed and which an agent's own wait, so a feed held on
 * another api process is not seen (the agent long-polls, as before). Bound
 * session only: the bridge leaves a subagent's or a teammate's session to
 * that agent (`newsForBinding`).
 *
 * FRESHNESS: a held feed counts only until its own deadline (the bridge asks
 * 25 s, `FEED_SECONDS`), so a bridge that died mid-wait stops counting by
 * then; after it returns, {@link FEED_GAP_GRACE_MS} covers the gap before the
 * bridge's next wait (it calls again at once, from the cursor it persisted:
 * `feed:<cc session>` in its store, so a reloaded bridge resumes from it).
 *
 * NOT signals, on purpose:
 *   - a dispatch binding: the answer door wakes the binding's runtime (a new
 *     run), never the conversation holding this wait, and only for the
 *     asker's own question;
 *   - reach `pod`: an in-app agent has no wait tool, and the reach rule reads
 *     an agent that owns no key yet as `pod` (an absence, not a signal);
 *   - a computer's waker: it only offers sessions no run is on.
 */

import { windowMs } from "@synap-core/types/time";
import {
  WAKING_SESSION_CHANGE_KINDS,
  type SessionChangeKind,
} from "@synap-core/types/focus-sessions";

export type PushChannel = "bridge";

/** After a feed wait returns: the bridge's next one starts at once. */
export const FEED_GAP_GRACE_MS = windowMs("feedGapGrace");

interface FeedMark {
  held: number;
  /** The latest deadline of a held wait: past it, a hold is stale. */
  heldUntil: number;
  /** When the last hold was released. */
  releasedAt: number;
  /** The kinds the feed listens to. */
  kinds: ReadonlySet<SessionChangeKind>;
}

/** `<userId>\n<conversation>\n<bound session>` → its held feeds. */
const feeds = new Map<string, FeedMark>();

const feedKey = (userId: string, conversation: string, sessionId: string) =>
  `${userId}\n${conversation}\n${sessionId}`;

/**
 * Mark a conversation feed held, bound to `boundSessionId` and listening to
 * `kinds`, for at most `holdMs` (its own timeout), until the returned release
 * is called. A feed bound to no session marks nothing.
 */
export function holdConversationFeed(
  p: {
    userId: string;
    conversation: string;
    boundSessionId?: string | null;
    kinds: ReadonlySet<SessionChangeKind>;
    holdMs: number;
  },
  now: () => number = Date.now
): () => void {
  if (!p.boundSessionId) return () => undefined;
  const key = feedKey(p.userId, p.conversation, p.boundSessionId);
  const at = now();
  const mark = feeds.get(key) ?? {
    held: 0,
    heldUntil: 0,
    releasedAt: 0,
    kinds: p.kinds,
  };
  mark.held += 1;
  mark.heldUntil = Math.max(mark.heldUntil, at + p.holdMs);
  mark.kinds = p.kinds;
  feeds.set(key, mark);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    mark.held = Math.max(0, mark.held - 1);
    mark.releasedAt = now();
  };
}

/** The kinds of a fresh feed bound to `sessionId`, or null (none fresh). */
export function heldConversationFeedKinds(
  p: { userId: string; conversation: string; sessionId: string },
  now: () => number = Date.now
): ReadonlySet<SessionChangeKind> | null {
  const key = feedKey(p.userId, p.conversation, p.sessionId);
  const mark = feeds.get(key);
  if (!mark) return null;
  const t = now();
  if (mark.held > 0 && t <= mark.heldUntil) return mark.kinds;
  if (mark.held === 0 && t - mark.releasedAt <= FEED_GAP_GRACE_MS)
    return mark.kinds;
  if (mark.held === 0) feeds.delete(key);
  return null;
}

/** Test-only: forget every held feed. */
export function __resetConversationFeedsForTest(): void {
  feeds.clear();
}

const WAKING = new Set<SessionChangeKind>(WAKING_SESSION_CHANGE_KINDS);

/**
 * The push channel that will deliver THIS wait's result, or null (keep the
 * long-poll). `kinds`: the events form's kinds; absent = the answers form
 * (`answer`). A person's key (no agent) and a peek (a watcher) always wait.
 */
export function pushChannelFor(
  p: {
    userId: string;
    sessionId: string;
    agentUserId?: string | null;
    /** The conversation the request names (`<harness>:<id>`), if any. */
    conversation?: string | null;
    /** `stamp: false` — a watcher's read. */
    peek?: boolean;
    kinds?: ReadonlySet<SessionChangeKind> | null;
  },
  now: () => number = Date.now
): PushChannel | null {
  if (!p.agentUserId || p.peek || !p.conversation) return null;
  const feed = heldConversationFeedKinds(
    { userId: p.userId, conversation: p.conversation, sessionId: p.sessionId },
    now
  );
  if (!feed) return null;
  const asked: readonly SessionChangeKind[] = p.kinds
    ? [...p.kinds]
    : ["answer"];
  if (asked.length === 0) return null;
  return asked.every((k) => WAKING.has(k) && feed.has(k)) ? "bridge" : null;
}

/** What `will_wake` tells the agent. */
export const WILL_WAKE_NEXT =
  "Nothing new yet; synap-bridge will start your next turn with a [Synap] prompt when it lands. END YOUR TURN now; do not call synap_wait_for_answer again.";
