/**
 * TRIPWIRE — every agent learns the WORK LOOP, and learns it where it is used.
 *
 * Founder decision 2026-09-25, from session 7c97c528: an agent worked two days
 * with no playbook, no stage, 0/5 criteria graded and never posted in the
 * session room, because the loop lived only in a skill it had to choose to
 * load. So the loop went into the always-on `instructions`.
 *
 * R5 P3 (founder 17 Dec 2026, "build P1-P8 in order"): the loop was 43 % of
 * those bytes, paid on every turn by every AI, one-shot work included, and
 * some clients never show `instructions` to their model. It now rides in
 * `synap_start_session`'s reply (`workLoop`, `session-work-loop.ts`): a tool
 * RESULT reaches every client, at the moment the agent opens the work. The
 * instructions keep the pointer: multi-step work starts with `start_session`,
 * whose reply teaches the rest. `session.work-loop-reply.test.ts` proves the
 * reply carries it; this file pins its words and the order that matters.
 *
 * Read off the LIVE server (`createMCPServer` → the SDK's `_instructions`,
 * what `initialize` returns) for the instructions half.
 *
 * Does NOT cover: whether a client honours the field at all.
 */
import { describe, it, expect, vi } from "vitest";

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return { ...actual, db: {} };
});

import {
  createMCPServer,
  groundingBudgetBytes,
  INSTRUCTIONS_BUDGET_BYTES,
} from "./index.js";
import { SESSION_WORK_LOOP } from "./session-work-loop.js";

const live = (): string => {
  const server = createMCPServer(undefined, "u1") as unknown as {
    _instructions?: string;
  };
  if (typeof server._instructions !== "string") {
    throw new Error("SDK Server no longer exposes _instructions");
  }
  return server._instructions;
};

const loop = SESSION_WORK_LOOP.join("\n");

describe("the instructions point multi-step work at start_session", () => {
  const text = live();

  it("is the real reflexes, not the one-line fallback (non-vacuity)", () => {
    expect(text).toMatch(/1\. \*\*Recall first/);
  });

  it("names the door, the goal it files into, and where the loop is", () => {
    const line = text.split("\n").find((l) => l.includes("`start_session`"));
    expect(line).toBeDefined();
    expect(line).toContain("`trackId`");
    expect(line).toContain("`workLoop`");
  });

  it("carries the loop no more (the bytes went back to grounding)", () => {
    for (const token of [
      "`wait_for_answer`",
      "`relay_answer`",
      "`evaluate_session`",
      "`owner:'human'`",
    ]) {
      expect(text).not.toContain(token);
    }
  });

  it("hands the person ONE review link for filed proposals (`reviewSetUrl`)", () => {
    // Founder rule bdecf868: one link with every id, never a list of single
    // links. Every proposed write's reply carries the set (`review-set.ts`).
    const proposed = text.split("\n").find((l) => l.includes("is success**"));
    expect(proposed).toContain("never retry");
    expect(proposed).toContain("`reviewSetUrl`");
  });

  it(`fits the ${INSTRUCTIONS_BUDGET_BYTES}-byte budget and leaves the pre-loop grounding room`, () => {
    expect(Buffer.byteLength(text)).toBeLessThanOrEqual(
      INSTRUCTIONS_BUDGET_BYTES
    );
    // 550 was the floor while the loop lived here; never below it.
    expect(groundingBudgetBytes()).toBeGreaterThanOrEqual(550);
  });

  it("keeps the sentence the Control Plane rewrites (gen-pod-tools.ts regex)", () => {
    // synap-control-plane-api/scripts/gen-pod-tools.ts replaces exactly this
    // sentence with the `pod__<stem>` note; rewording it silently leaves the
    // claude.ai connector telling models the wrong prefix.
    expect(text).toMatch(
      /Tool names below are stems; your door may prefix them \([^)]*\)\./
    );
  });
});

describe("start_session's workLoop teaches the loop", () => {
  it.each([
    // Work model (2026-10-12): a step IS the subject's status.
    ["move a status through the one door", "`expectedStatus`"],
    ["…or advance the session's own step", "`currentStage`"],
    ["hand person-only work as a human-owned output", "`owner:'human'`"],
    ["…with a reason", "`blockedReason`"],
    ["…choose carries ONE recommended option", "`recommended`"],
    [
      "…then wait for the answer instead of ending the turn",
      "`wait_for_answer`",
    ],
    ["ask in the session's room", "`session.channelId`"],
    ["…by posting there", "`post_message`"],
    ["a PR is an outcome", "`pr-<repo>-<n>`"],
    ["capture what was learned", "`capture`"],
    ["grade before done", "`evaluate_session`"],
    ["then complete", "`complete_session`"],
  ])("%s (%s)", (_step, token) => {
    expect(loop).toContain(token);
  });

  it("teaches the question protocol: short id in chat, the person's chat answer relayed verbatim", () => {
    expect(loop).toContain("`Q-<id8>`");
    expect(loop).toContain("`relay_answer` with their words verbatim");
  });

  it("is ROOM-FIRST: progress, questions and results go to the room; the chat may repeat", () => {
    // Founder decision 2026-09-25: the person supervises from Relay, so the
    // room is where an agent TALKS, not only where it asks.
    expect(loop).toContain(
      "post progress, questions and results with `post_message` to `session.channelId`"
    );
    expect(loop).toContain("your own chat may repeat them");
  });

  it("teaches a typed `ask` on the human-owned slot (not a bare 'I did this' button)", () => {
    const step = SESSION_WORK_LOOP.find((s) => s.includes("`owner:'human'`"))!;
    const clause = step.slice(
      step.indexOf("`blockedReason`"),
      step.indexOf("`wait_for_answer`")
    );
    expect(clause).toContain("`ask`");
    for (const mode of ["confirm", "choose", "form", "act", "provide"]) {
      expect(clause).toContain(mode);
    }
    expect(clause).toContain("`recommended`");
  });

  it("grades, then closes the open asks, then completes: the order is the rule", () => {
    const order = [
      "`evaluate_session`",
      "close open asks",
      "`complete_session`",
    ].map((t) => loop.indexOf(t));
    expect(order.every((i) => i >= 0)).toBe(true);
    expect([...order].sort((x, y) => x - y)).toEqual(order);
  });
});
