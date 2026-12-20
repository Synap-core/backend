/**
 * The push-channel rule (pollers-vs-push plan b14ac588, Q3; decision D1):
 * `synap_wait_for_answer` tells an agent `will_wake` ONLY on a positive
 * signal that a push reaches it — a held synap-bridge feed of its own
 * conversation bound to the session, or a dispatch binding — never by
 * default. A wrong `will_wake` strands the agent; every doubt keeps the wait.
 * The doors, end to end, are in session-change-feed.pglite.test.ts.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  FEED_GAP_GRACE_MS,
  __resetConversationFeedsForTest,
  holdConversationFeed,
  isConversationFeedHeld,
  pushChannelFor,
  willWakeNext,
} from "../push-channel.js";

const USER = "11111111-1111-4111-8111-111111111111";
const AGENT = "22222222-2222-4222-8222-222222222222";
const SESSION = "33333333-3333-4333-8333-333333333333";
const OTHER_SESSION = "44444444-4444-4444-8444-444444444444";
const CONV = "claude-code:0f1e2d3c-4b5a-4968-8776-655443322110";

afterEach(() => __resetConversationFeedsForTest());

describe("a held conversation feed", () => {
  it("is held while its wait runs, through the gap after it, then not", () => {
    let t = 1_000_000;
    const now = () => t;
    const at = { userId: USER, conversation: CONV, sessionId: SESSION };
    expect(isConversationFeedHeld(at, now)).toBe(false);
    const release = holdConversationFeed(
      { userId: USER, conversation: CONV, boundSessionId: SESSION },
      now
    );
    t += 10 * 60_000;
    expect(isConversationFeedHeld(at, now)).toBe(true);
    release();
    release(); // idempotent: a second release never frees another hold
    t += FEED_GAP_GRACE_MS;
    expect(isConversationFeedHeld(at, now)).toBe(true);
    t += 1;
    expect(isConversationFeedHeld(at, now)).toBe(false);
  });

  it("covers only its bound session, its conversation and its person", () => {
    holdConversationFeed({
      userId: USER,
      conversation: CONV,
      boundSessionId: SESSION,
    });
    expect(
      isConversationFeedHeld({
        userId: USER,
        conversation: CONV,
        sessionId: OTHER_SESSION,
      })
    ).toBe(false);
    expect(
      isConversationFeedHeld({
        userId: USER,
        conversation: "claude-code:another",
        sessionId: SESSION,
      })
    ).toBe(false);
    expect(
      isConversationFeedHeld({
        userId: "someone-else",
        conversation: CONV,
        sessionId: SESSION,
      })
    ).toBe(false);
  });

  it("a feed bound to no session marks nothing", () => {
    holdConversationFeed({ userId: USER, conversation: CONV });
    expect(
      isConversationFeedHeld({
        userId: USER,
        conversation: CONV,
        sessionId: SESSION,
      })
    ).toBe(false);
  });

  it("two feeds: one released, the other still holds", () => {
    let t = 0;
    const now = () => t;
    const key = { userId: USER, conversation: CONV, boundSessionId: SESSION };
    const a = holdConversationFeed(key, now);
    holdConversationFeed(key, now);
    a();
    t += FEED_GAP_GRACE_MS * 10;
    expect(
      isConversationFeedHeld(
        { userId: USER, conversation: CONV, sessionId: SESSION },
        now
      )
    ).toBe(true);
  });
});

describe("pushChannelFor: will_wake only on a positive signal", () => {
  const base = { userId: USER, sessionId: SESSION, agentUserId: AGENT };

  it("bridge: this conversation's feed bound to this session is held", async () => {
    holdConversationFeed({
      userId: USER,
      conversation: CONV,
      boundSessionId: SESSION,
    });
    const reach = vi.fn();
    expect(
      await pushChannelFor({ ...base, conversation: CONV }, { reach })
    ).toBe("bridge");
    expect(reach).not.toHaveBeenCalled();
  });

  it("dispatch: the agent has a dispatch binding", async () => {
    expect(await pushChannelFor(base, { reach: async () => "dispatch" })).toBe(
      "dispatch"
    );
  });

  it("no signal keeps the wait: a pull agent, reach `pod` (an absence of key), a failed read", async () => {
    expect(await pushChannelFor(base, { reach: async () => "pull" })).toBe(
      null
    );
    expect(await pushChannelFor(base, { reach: async () => "pod" })).toBe(null);
    expect(
      await pushChannelFor(base, {
        reach: async () => {
          throw new Error("db down");
        },
      })
    ).toBe(null);
  });

  it("a feed of ANOTHER conversation or session is no signal", async () => {
    holdConversationFeed({
      userId: USER,
      conversation: CONV,
      boundSessionId: OTHER_SESSION,
    });
    const pull = { reach: async () => "pull" as const };
    expect(await pushChannelFor({ ...base, conversation: CONV }, pull)).toBe(
      null
    );
    holdConversationFeed({
      userId: USER,
      conversation: "claude-code:another",
      boundSessionId: SESSION,
    });
    expect(await pushChannelFor({ ...base, conversation: CONV }, pull)).toBe(
      null
    );
    expect(await pushChannelFor({ ...base, conversation: null }, pull)).toBe(
      null
    );
  });

  it("a person's key and a peek always wait, whatever the signals", async () => {
    holdConversationFeed({
      userId: USER,
      conversation: CONV,
      boundSessionId: SESSION,
    });
    const reach = async () => "dispatch" as const;
    expect(
      await pushChannelFor(
        { ...base, agentUserId: null, conversation: CONV },
        { reach }
      )
    ).toBe(null);
    expect(
      await pushChannelFor(
        { ...base, conversation: CONV, peek: true },
        { reach }
      )
    ).toBe(null);
  });

  it("the reply tells the agent to END its turn, never to wait again", () => {
    for (const channel of ["bridge", "dispatch"] as const) {
      const next = willWakeNext(channel);
      expect(next).toMatch(/END YOUR TURN/);
      expect(next).toMatch(/do not call synap_wait_for_answer again/);
    }
  });
});
