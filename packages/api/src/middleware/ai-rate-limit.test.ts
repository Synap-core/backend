import { describe, expect, it } from "vitest";
import { TRPCError } from "@trpc/server";
import { EventNames } from "@synap-core/types/events";
import { t } from "../init-trpc.js";
import {
  AI_CHAT_MAX_REQUESTS,
  aiChatRateLimitMiddleware,
  aiRateLimitMiddleware,
  assertAiRateLimit,
  isPersonsOwnTurn,
} from "./ai-rate-limit.js";
import { createChatTurnFrameSequencer } from "../utils/chat-turn-sse.js";
import { readAiFailure } from "../utils/ai-failure-error.js";

/**
 * The AI limit says so (a turn refused by it is `rate_limited`, retryable, with
 * the seconds to wait) and a person's chat turns count apart from dictation and
 * captures. The store is process-wide: every test uses its own user id.
 */

const router = t.router({
  chat: t.procedure.use(aiChatRateLimitMiddleware).mutation(() => "ok"),
  shared: t.procedure.use(aiRateLimitMiddleware).mutation(() => "ok"),
});
const callerOf = t.createCallerFactory(router);
const as = (ctx: Record<string, unknown>) =>
  callerOf({ authenticated: true, ...ctx } as never);

async function spend(
  call: () => Promise<unknown>,
  times: number
): Promise<void> {
  for (let i = 0; i < times; i++) await call();
}

describe("a person's chat turns have their own counter", () => {
  it("60 turns pass, the 61st is refused as rate_limited with the wait", async () => {
    const caller = as({ userId: "person-chat" });
    await spend(() => caller.chat(), AI_CHAT_MAX_REQUESTS);

    const refusal = await caller.chat().catch((e: unknown) => e);
    expect(refusal).toBeInstanceOf(TRPCError);
    expect((refusal as TRPCError).code).toBe("TOO_MANY_REQUESTS");

    const readout = readAiFailure(refusal);
    expect(readout?.failure?.code).toBe("rate_limited");
    expect(readout?.failure?.class).toBe("rate_limit");
    expect(readout?.failure?.retryable).toBe(true);
    expect(readout?.retryAfterSeconds).toBeGreaterThanOrEqual(1);
    expect(readout?.retryAfterSeconds).toBeLessThanOrEqual(300);
  });

  it("the error frame carries code, recoverable and retryAfterSeconds", async () => {
    const caller = as({ userId: "person-frame" });
    await spend(() => caller.chat(), AI_CHAT_MAX_REQUESTS);
    const refusal = await caller.chat().catch((e: unknown) => e);

    const frames = createChatTurnFrameSequencer();
    frames.fromBroadcast({
      event: EventNames.CHAT_STREAM,
      data: { type: "start", threadId: "c1", triggerMessageId: "m1" },
    });
    const frame = frames.error(refusal);
    expect(frame.code).toBe("rate_limited");
    expect(frame.recoverable).toBe(true);
    expect(frame.needsOperator).toBe(false);
    expect(frame.retryAfterSeconds).toBe(
      readAiFailure(refusal)?.retryAfterSeconds
    );
    expect(String(frame.message)).toMatch(/wait \d+ seconds/);
  });

  it("dictation and captures never stop a conversation", async () => {
    const caller = as({ userId: "person-apart" });
    // Dictation spends the shared 20 and is refused...
    for (let i = 0; i < 20; i++) assertAiRateLimit("person-apart");
    expect(() => assertAiRateLimit("person-apart")).toThrow(/wait \d+ seconds/);
    await expect(caller.shared()).rejects.toMatchObject({
      code: "TOO_MANY_REQUESTS",
    });
    // ...and the conversation still goes on.
    await expect(caller.chat()).resolves.toBe("ok");
  });

  it("a whole conversation does not spend the dictation budget", async () => {
    const caller = as({ userId: "person-converse" });
    await spend(() => caller.chat(), AI_CHAT_MAX_REQUESTS);
    expect(() => assertAiRateLimit("person-converse")).not.toThrow();
  });

  it("assertAiRateLimit's refusal (dictation) carries the same verdict", () => {
    for (let i = 0; i < 20; i++) assertAiRateLimit("person-dictation");
    let thrown: unknown;
    try {
      assertAiRateLimit("person-dictation");
    } catch (e) {
      thrown = e;
    }
    expect(readAiFailure(thrown)?.failure?.code).toBe("rate_limited");
    expect(readAiFailure(thrown)?.retryAfterSeconds).toBeGreaterThanOrEqual(1);
  });
});

describe("an agent key stays at 20, on the shared counter", () => {
  it.each([
    ["an agent user", { agentUserId: "agent-1" }],
    [
      "an outside AI's turn",
      {
        outsideAgentTurn: {
          agentUserId: "a",
          agentName: "A",
          callerGrant: null,
        },
      },
    ],
    ["a hub_inbound key", { keyType: "hub_inbound" }],
    ["a service key", { keyType: "service" }],
    ["an internal key", { keyType: "is_internal" }],
  ])("%s is refused at the 21st chat turn", async (name, extra) => {
    const caller = as({ userId: `agent-user-${name}`, ...extra });
    await spend(() => caller.chat(), 20);
    await expect(caller.chat()).rejects.toMatchObject({
      code: "TOO_MANY_REQUESTS",
    });
  });

  it("its turns spend the shared counter, as before", async () => {
    const caller = as({ userId: "agent-shared", agentUserId: "agent-2" });
    await spend(() => caller.chat(), 20);
    expect(() => assertAiRateLimit("agent-shared")).toThrow();
  });
});

describe("isPersonsOwnTurn", () => {
  it("a session, a personal key and an app acting as the person are the person", () => {
    expect(isPersonsOwnTurn({})).toBe(true);
    expect(isPersonsOwnTurn({ keyType: "user_pat" })).toBe(true);
    expect(isPersonsOwnTurn({ keyType: "app_person" })).toBe(true);
    expect(isPersonsOwnTurn({ agentUserId: null, keyType: null })).toBe(true);
  });
  it("anything else is not", () => {
    expect(isPersonsOwnTurn({ agentUserId: "x" })).toBe(false);
    expect(isPersonsOwnTurn({ keyType: "agent" })).toBe(false);
    expect(isPersonsOwnTurn({ keyType: "system" })).toBe(false);
  });
});
