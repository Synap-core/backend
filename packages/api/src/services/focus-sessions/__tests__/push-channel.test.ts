/**
 * The push-channel rule (pollers-vs-push plan b14ac588, Q3; decision D1):
 * `synap_wait_for_answer` tells an agent `will_wake` ONLY when a push is
 * certain to deliver THIS wait's result: a fresh synap-bridge feed of its own
 * conversation, bound to the session, listening to every kind the wait asks
 * for, all of them waking kinds. Every doubt keeps the long-poll. The doors,
 * end to end, are in session-change-feed.pglite.test.ts.
 */
import { afterEach, describe, expect, it } from "vitest";
import type { SessionChangeKind } from "@synap-core/types/focus-sessions";
import {
  FEED_GAP_GRACE_MS,
  WILL_WAKE_NEXT,
  __resetConversationFeedsForTest,
  heldConversationFeedKinds,
  holdConversationFeed,
  pushChannelFor,
} from "../push-channel.js";

const USER = "11111111-1111-4111-8111-111111111111";
const AGENT = "22222222-2222-4222-8222-222222222222";
const SESSION = "33333333-3333-4333-8333-333333333333";
const OTHER_SESSION = "44444444-4444-4444-8444-444444444444";
const CONV = "claude-code:0f1e2d3c-4b5a-4968-8776-655443322110";
const FEED_KINDS = new Set<SessionChangeKind>([
  "answer",
  "owner_message",
  "proposal_decided",
]);
const HOLD_MS = 25_000;

afterEach(() => __resetConversationFeedsForTest());

const hold = (
  over: Partial<Parameters<typeof holdConversationFeed>[0]> = {},
  now?: () => number
) =>
  holdConversationFeed(
    {
      userId: USER,
      conversation: CONV,
      boundSessionId: SESSION,
      kinds: FEED_KINDS,
      holdMs: HOLD_MS,
      ...over,
    },
    now
  );

describe("a held conversation feed", () => {
  it("counts while held up to its own deadline, through the short gap after it, then not", () => {
    let t = 1_000_000;
    const now = () => t;
    const at = { userId: USER, conversation: CONV, sessionId: SESSION };
    expect(heldConversationFeedKinds(at, now)).toBeNull();
    const release = hold({}, now);
    t += HOLD_MS;
    expect(heldConversationFeedKinds(at, now)).toBe(FEED_KINDS);
    release();
    release(); // idempotent
    t += FEED_GAP_GRACE_MS;
    expect(heldConversationFeedKinds(at, now)).toBe(FEED_KINDS);
    t += 1;
    expect(heldConversationFeedKinds(at, now)).toBeNull();
  });

  it("a hold never released (a bridge that died mid-wait) is stale past its deadline", () => {
    let t = 0;
    const now = () => t;
    hold({}, now);
    t += HOLD_MS + 1;
    expect(
      heldConversationFeedKinds(
        { userId: USER, conversation: CONV, sessionId: SESSION },
        now
      )
    ).toBeNull();
  });

  it("covers only its bound session, its conversation and its person; no bound session marks nothing", () => {
    hold();
    for (const at of [
      { userId: USER, conversation: CONV, sessionId: OTHER_SESSION },
      { userId: USER, conversation: "claude-code:x", sessionId: SESSION },
      { userId: "someone-else", conversation: CONV, sessionId: SESSION },
    ])
      expect(heldConversationFeedKinds(at)).toBeNull();
    __resetConversationFeedsForTest();
    hold({ boundSessionId: null });
    expect(
      heldConversationFeedKinds({
        userId: USER,
        conversation: CONV,
        sessionId: SESSION,
      })
    ).toBeNull();
  });
});

describe("pushChannelFor: will_wake only when the push is certain", () => {
  const base = {
    userId: USER,
    sessionId: SESSION,
    agentUserId: AGENT,
    conversation: CONV,
  };

  it("bridge: the answers form, or waking kinds the feed listens to", () => {
    hold();
    expect(pushChannelFor(base)).toBe("bridge");
    expect(
      pushChannelFor({
        ...base,
        kinds: new Set<SessionChangeKind>(["answer", "owner_message"]),
      })
    ).toBe("bridge");
  });

  it("a non-waking kind, a kind the feed does not hear, or none: the long-poll", () => {
    hold();
    for (const kinds of [
      ["stage_moved"],
      ["answer", "stage_moved"],
      ["session_message"],
      [],
    ] as SessionChangeKind[][])
      expect(pushChannelFor({ ...base, kinds: new Set(kinds) })).toBeNull();
  });

  it("no fresh feed, another conversation, no conversation: the long-poll", () => {
    expect(pushChannelFor(base)).toBeNull();
    hold({ conversation: "claude-code:another" });
    expect(pushChannelFor(base)).toBeNull();
    hold();
    expect(pushChannelFor({ ...base, conversation: null })).toBeNull();
  });

  it("a person's key and a peek always wait", () => {
    hold();
    expect(pushChannelFor({ ...base, agentUserId: null })).toBeNull();
    expect(pushChannelFor({ ...base, peek: true })).toBeNull();
  });

  it("the reply tells the agent to END its turn, never to wait again", () => {
    expect(WILL_WAKE_NEXT).toMatch(/END YOUR TURN/);
    expect(WILL_WAKE_NEXT).toMatch(/do not call synap_wait_for_answer again/);
  });
});
