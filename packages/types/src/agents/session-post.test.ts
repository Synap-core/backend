/**
 * The coordination-post codec: the reader accepts only a whole stamp (a
 * malformed one never addresses or wakes a session), and the strip removes a
 * caller's forged copy while keeping everything else it sent.
 */
import { describe, expect, it } from "vitest";
import {
  SESSION_POST_META_KEY,
  isAnswerToTarget,
  isWakeWorthySessionPostIntent,
  readSessionPost,
} from "./index.js";

const FROM = "11111111-1111-4111-8111-111111111111";
const TO = "22222222-2222-4222-8222-222222222222";
const AGENT = "33333333-3333-4333-8333-333333333333";

const stamp = (over: Record<string, unknown> = {}) => ({
  intent: "handoff",
  from: {
    sessionId: FROM,
    agentUserId: AGENT,
    harness: "claude-code",
    conversationId: "abc",
  },
  to: { sessionId: TO },
  hop: 0,
  wake: true,
  ...over,
});

describe("readSessionPost", () => {
  it("reads a whole stamp back", () => {
    expect(
      readSessionPost({
        [SESSION_POST_META_KEY]: stamp({
          refs: [{ kind: "slot", id: TO, label: "API key" }],
          cause: "m1",
          hop: 1,
        }),
      })
    ).toEqual({
      ...stamp({ hop: 1 }),
      refs: [{ kind: "slot", id: TO, label: "API key" }],
      cause: "m1",
    });
  });

  it.each([
    ["no stamp", {}],
    ["an unknown intent", { [SESSION_POST_META_KEY]: stamp({ intent: "x" }) }],
    [
      "no target",
      { [SESSION_POST_META_KEY]: stamp({ to: { sessionId: "" } }) },
    ],
    [
      "no sender agent",
      {
        [SESSION_POST_META_KEY]: stamp({ from: { sessionId: FROM } }),
      },
    ],
  ])("%s reads as null", (_name, metadata) => {
    expect(readSessionPost(metadata)).toBeNull();
  });

  it("wake is true only when stamped true", () => {
    expect(
      readSessionPost({ [SESSION_POST_META_KEY]: stamp({ wake: "yes" }) })?.wake
    ).toBe(false);
  });

  it("drops refs it cannot read, keeps the rest", () => {
    expect(
      readSessionPost({
        [SESSION_POST_META_KEY]: stamp({
          refs: [
            { kind: "nope", id: "x" },
            { kind: "proposal", id: "p1" },
          ],
        }),
      })?.refs
    ).toEqual([{ kind: "proposal", id: "p1" }]);
  });
});

describe("wake-worthy intents", () => {
  it.each([
    ["blocked_on_you", true],
    ["handoff", true],
    ["done", false],
    ["fyi", false],
    ["reply", false],
    [null, false],
  ])("%s → %s", (intent, wakes) => {
    expect(isWakeWorthySessionPostIntent(intent)).toBe(wakes);
  });
});

describe("a reply", () => {
  it("is a stamp the reader keeps", () => {
    expect(
      readSessionPost({
        [SESSION_POST_META_KEY]: stamp({
          intent: "reply",
          cause: "m1",
          hop: 1,
        }),
      })?.intent
    ).toBe("reply");
  });

  // The question FROM → TO; TO's reply goes back to FROM.
  const question = {
    intent: "blocked_on_you",
    from: { sessionId: FROM },
    to: { sessionId: TO },
  };
  const thanks = { ...question, intent: "done" };
  const reply = { ...question, intent: "reply" };
  const OTHER = "44444444-4444-4444-8444-444444444444";

  it.each([
    ["answers the question, back to its asker", question, TO, FROM, true],
    ["answers a done post (a thanks)", thanks, TO, FROM, false],
    ["answers a reply (a conversation)", reply, TO, FROM, true],
    ["has no cause", null, TO, FROM, false],
    ["comes from a sender bound to no session", question, null, FROM, false],
    [
      "answers a post addressed to another session",
      question,
      OTHER,
      FROM,
      false,
    ],
    ["goes to a session that did not ask", question, TO, OTHER, false],
  ] as const)(
    "a reply that %s",
    (_name, cause, fromSessionId, toSessionId, wakes) => {
      expect(
        isAnswerToTarget(cause as never, { fromSessionId, toSessionId })
      ).toBe(wakes);
    }
  );
});

describe("rootId and the newer holds read back", () => {
  it("keeps a rootId and the fresh_limit / conversation_done holds; drops an unknown hold", () => {
    expect(
      readSessionPost({ sessionPost: stamp({ rootId: FROM }) })?.rootId
    ).toBe(FROM);
    expect(readSessionPost({ sessionPost: stamp() })?.rootId).toBeUndefined();
    for (const hold of ["fresh_limit", "conversation_done"]) {
      expect(
        readSessionPost({ sessionPost: stamp({ wake: false, wakeHeld: hold }) })
          ?.wakeHeld
      ).toBe(hold);
    }
    expect(
      readSessionPost({ sessionPost: stamp({ wakeHeld: "bogus" }) })?.wakeHeld
    ).toBeUndefined();
  });
});
