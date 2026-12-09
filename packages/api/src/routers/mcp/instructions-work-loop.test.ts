/**
 * TRIPWIRE — the always-on MCP `instructions` carry the WORK LOOP.
 *
 * Founder decision 2026-09-25, from session 7c97c528: an agent worked two days
 * with no playbook, no stage, 0/5 criteria graded and never posted in the
 * session room — because the loop lived only in a skill it had to choose to
 * load, while the always-on field said just "name a unit of work with
 * start_session". The field every client shows is the one place the loop is
 * guaranteed to reach an agent.
 *
 * Read off the LIVE server (`createMCPServer` → the SDK's `_instructions`, what
 * `initialize` returns), so this checks what a client receives, not the file.
 * Asserts each step of the loop by the tool/field an agent must use, and the
 * ORDER that matters (grade before complete).
 *
 * Also pins the COST: the loop must not eat the live grounding. Before it
 * landed the reflexes left 588 bytes of grounding room; that is the floor here
 * (stricter than `instructions-budget.test.ts`'s generic ≥500).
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

const live = (): string => {
  const server = createMCPServer(undefined, "u1") as unknown as {
    _instructions?: string;
  };
  if (typeof server._instructions !== "string") {
    throw new Error("SDK Server no longer exposes _instructions");
  }
  return server._instructions;
};

describe("MCP instructions teach the session work loop", () => {
  const text = live();

  it("is the real reflexes, not the one-line fallback (non-vacuity)", () => {
    expect(text).toMatch(/1\. \*\*Recall first/);
  });

  it.each([
    ["start or resume a session", "`start_session`"],
    ["bind a playbook candidate", "`templateId`"],
    ["declare criteria", "`criteria`"],
    // Work model (2026-10-12): a step IS the subject's status, so the loop
    // teaches the one status door, not a session-local stage.
    ["move a status through the one door", "`expectedStatus`"],
    ["hand person-only work as a human-owned output", "`owner:'human'`"],
    ["…with a reason", "`blockedReason`"],
    ["…choose carries ONE recommended option", "`recommended`"],
    [
      "…then wait for the answer instead of ending the turn",
      "`wait_for_answer`",
    ],
    ["ask in the session's room", "`session.channelId`"],
    ["…by posting there", "`post_message`"],
    ["grade before done", "`evaluate_session`"],
    ["then complete", "`complete_session`"],
  ])("%s (%s)", (_step, token) => {
    expect(text).toContain(token);
  });

  it(`fits the ${INSTRUCTIONS_BUDGET_BYTES}-byte budget and leaves the pre-loop grounding room`, () => {
    expect(Buffer.byteLength(text)).toBeLessThanOrEqual(
      INSTRUCTIONS_BUDGET_BYTES
    );
    // 588 = grounding room with the reflexes as they were before the loop.
    // Lowered to 550 DELIBERATELY (2026-10-05): teaching `ask` on a human-owned
    // slot (confirm/choose/…) cost 35 bytes (after trimming 25 elsewhere);
    // without it agents filed bare "I did this" slots. Do not lower again
    // without trimming an equal amount — grounding must keep a real window.
    expect(groundingBudgetBytes()).toBeGreaterThanOrEqual(550);
  });

  it("teaches the question protocol: short id in chat, the person's chat answer relayed verbatim, asks closed before complete", () => {
    // A question answered in the agent's own chat
    // never reached the room, so it stayed open on Relay. The clause cost ~48
    // bytes net after trimming reflexes 3, 5, 7 and the opening line; the 550
    // floor held. Do not lower it — trim an equal amount.
    const work = text.split("\n").find((l) => l.startsWith("4. ")) ?? "";
    expect(work).toContain("`Q-<id8>`");
    expect(work).toContain("`relay_answer`, words verbatim");
    // grade, then close the open asks, then complete — in that order
    const order = [
      "`evaluate_session`",
      "close open asks",
      "`complete_session`",
    ].map((t) => work.indexOf(t));
    expect(order.every((i) => i >= 0)).toBe(true);
    expect([...order].sort((x, y) => x - y)).toEqual(order);
  });

  it("is ROOM-FIRST: progress, questions and results go to the room; the chat may repeat", () => {
    // Founder decision 2026-09-25: the person supervises from Relay, so the
    // room is where an agent TALKS — not only where it asks. "ask in its room"
    // (the previous wording) sent progress and results to the agent's own chat.
    expect(text).toContain(
      "post progress, questions and results in its room (`post_message` to `session.channelId`)"
    );
    expect(text).toContain("your own chat may repeat them");
  });

  it("teaches TRACKS at the door: a lasting goal is found, started, and worked with sessions filed into it", () => {
    // GRP agent-XP diagnosis 2026-09-28: the connector exposed every track
    // tool, but the always-on field never said "track" — so an agent asked to
    // pursue a project's goal started a free session instead. Work model W1
    // (2026-10-11): a track is LASTING and needs no stages — work in it is
    // `start_session` + `trackId`; the stage tools are legacy and never reach
    // the always-on field.
    const work = text.split("\n").find((l) => l.startsWith("4. ")) ?? "";
    expect(work).toContain("TRACK");
    for (const token of [
      "`list_tracks`",
      "`start_track`",
      "`start_session` + `trackId`",
    ]) {
      expect(work).toContain(token);
    }
    // Find before start: an existing track is resumed, never duplicated…
    expect(work.indexOf("`list_tracks`")).toBeLessThan(
      work.indexOf("`start_track`")
    );
    // …and work in it comes after starting it.
    expect(work.indexOf("`start_track`")).toBeLessThan(
      work.indexOf("`start_session` + `trackId`")
    );
    expect(work).not.toContain("`start_stage_session`");
    expect(work).not.toContain("`advance_track`");
  });

  it("teaches a typed `ask` on the human-owned slot (not a bare 'I did this' button)", () => {
    // `ask` also appears in reflex 1 (the recall door), so assert on the WORK
    // reflex, in the hand-back clause, between blockedReason and wait_for_answer.
    const work = text.split("\n").find((l) => l.startsWith("4. ")) ?? "";
    const clause = work.slice(
      work.indexOf("`blockedReason`"),
      work.indexOf("`wait_for_answer`")
    );
    expect(clause).toContain("`ask`");
    for (const mode of ["confirm", "choose", "form", "act", "provide"]) {
      expect(clause).toContain(mode);
    }
    expect(clause).toContain("`recommended`");
  });

  it("hands the person ONE review link for filed proposals (`reviewSetUrl`)", () => {
    // Founder rule bdecf868: one link with every id, never a list of single
    // links. Every proposed write's reply carries the set (`review-set.ts`).
    const proposed = text.split("\n").find((l) => l.includes("is success**"));
    expect(proposed).toContain("never retry");
    expect(proposed).toContain("`reviewSetUrl`");
  });

  it("grades BEFORE completing — the order is the rule", () => {
    expect(text.indexOf("`evaluate_session`")).toBeLessThan(
      text.indexOf("`complete_session`")
    );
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
