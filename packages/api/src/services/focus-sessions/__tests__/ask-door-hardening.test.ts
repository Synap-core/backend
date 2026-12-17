/**
 * The question door, hardened (review of #2014 and #1967, Q-α):
 *   - F4: a folded question PROMOTED to head (its head closed) is on the card
 *     again, so it counts toward the session cap and can be a head itself;
 *   - F5: a commitment the POD forces (a pending plan/deploy gate, a gate
 *     cause, a pending human-only move on what it is about) is never folded,
 *     parked or answered from the pod, whatever the ask declares;
 *   - F6: a "+N more" line copied back into `why` is never stored, and the
 *     cost is counted from the door's one read of the agent's asks today;
 *   - F3: the withdraw takes the session row's lock before the room's
 *     message, as the correction does.
 *
 * Negative control: `!o.foldedInto` back in `visibleOpen`, the ask-only
 * stakes in the checks, no strip in `fileAskList`, a second read in
 * `readAskCost`, or the withdraw's session lock removed turns its row red.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import type { ExpectedOutput } from "@synap/playbooks";
import {
  checkBeforeFiling,
  fileAskList,
  type FileAskContext,
} from "../file-ask-list.js";
import { readAskCost } from "../file-ask-context.js";
import { NO_POD_STAKES_FACTS, slotStakes } from "../ask-stakes.js";
import { stripMoreLine } from "@synap-core/types/needs-you";

const AGENT = "agent-1";
const NOW = new Date("2026-12-16T12:00:00.000Z");
const ENTITY = "e0e0e0e0-e0e0-4e0e-8e0e-e0e0e0e0e0e0";
const MORE = "+1 more question from this agent: open the session.";

const open = (key: string, hoursAgo: number, extra: object = {}) =>
  ({
    key,
    label: `${key}?`,
    kind: "decision",
    owner: "human",
    blockedReason: "decision",
    owedSince: new Date(NOW.getTime() - hoursAgo * 3_600_000).toISOString(),
    askedBy: AGENT,
    ask: { mode: "confirm" },
    ...extra,
  }) as unknown as ExpectedOutput;
const posed = (label: string, extra: object = {}) =>
  ({
    label,
    kind: "decision",
    owner: "human",
    blockedReason: "decision",
    ask: { mode: "confirm" },
    ...extra,
  }) as unknown as ExpectedOutput;
const file = (
  before: ExpectedOutput[],
  q: ExpectedOutput,
  extra: Partial<FileAskContext> = {}
) =>
  fileAskList(before, [...before, q], {
    door: "output_mutations",
    provenance: { askedBy: AGENT },
    context: { now: NOW, ...extra },
  });
const answered = (o: ExpectedOutput) =>
  ({
    ...o,
    answer: {
      text: "Yes",
      messageId: null,
      answeredBy: "p",
      answeredAt: NOW.toISOString(),
    },
  }) as ExpectedOutput;

describe("F4: a promoted folded question is open: it counts, and it can be a head", () => {
  // "a" was answered; "f1" (folded under it, the earliest) is the head now,
  // "f2" still waits behind it. With "b" and "c", three are on the card.
  const before = [
    answered(open("a", 9)),
    open("f1", 8, { foldedInto: { key: "a", at: "x" } }),
    open("f2", 7, { foldedInto: { key: "a", at: "x" } }),
    open("b", 2),
    open("c", 1),
  ];

  it("a 4th question folds, under the promoted head", () => {
    const fourth = file(before, posed("Fourth?")).find(
      (o) => o.label === "Fourth?"
    )!;
    expect(fourth.foldedInto?.key).toBe("f1");
  });

  it("CONTROL: still hidden (its head still asked), it does not count", () => {
    const hidden = [
      open("a", 9),
      open("f1", 8, { foldedInto: { key: "a", at: "x" } }),
      open("b", 2),
    ];
    expect(
      file(hidden, posed("Third?")).find((o) => o.label === "Third?")!
        .foldedInto
    ).toBeUndefined();
  });
});

describe("F5: the effective stakes (the pod's facts) keep a commitment with the person", () => {
  const three = [open("a", 3), open("b", 2), open("c", 1)];
  const fourth = (extra: object, ctx: Partial<FileAskContext> = {}) =>
    file(three, posed("Fourth?", extra), ctx).find(
      (o) => o.label === "Fourth?"
    )!;

  it("never folded: a pending gate, a gate cause, a pending human-only move", () => {
    expect(
      fourth({}, { podFacts: { ...NO_POD_STAKES_FACTS, gatePending: true } })
        .foldedInto
    ).toBeUndefined();
    // The gate raised it (its cause, stamped by the door).
    expect(
      fileAskList(three, [...three, posed("Fourth?")], {
        door: "output_mutations",
        provenance: { askedBy: AGENT, askCause: { kind: "gate" } },
        context: { now: NOW },
      }).find((o) => o.label === "Fourth?")!.foldedInto
    ).toBeUndefined();
    expect(
      fourth(
        { ref: { kind: "entity", id: ENTITY } },
        {
          podFacts: {
            gatePending: false,
            humanOnlyMoveOn: new Set([ENTITY]),
          },
        }
      ).foldedInto
    ).toBeUndefined();
    // CONTROL: the same question with no forcing fact folds.
    expect(
      fourth({ ref: { kind: "entity", id: ENTITY } }).foldedInto?.key
    ).toBe("a");
  });

  it("never parked, never answered from a decided decision", () => {
    const waiting = posed("Ship once CI is green?", {
      resolvesWhen: { moves: "pr:synap-core/backend#2014" },
    });
    const gate = { podFacts: { ...NO_POD_STAKES_FACTS, gatePending: true } };
    expect(
      checkBeforeFiling([], [waiting], { now: NOW, ...gate })[0]!.parkedAt
    ).toBeUndefined();
    // CONTROL: routine, it parks.
    expect(checkBeforeFiling([], [waiting], { now: NOW })[0]!.parkedAt).toBe(
      NOW.toISOString()
    );
    const aboutDecision = posed("Go with the decision?", {
      ref: { kind: "entity", id: ENTITY },
    });
    const decided = { decisionStatuses: new Map([[ENTITY, "accepted"]]) };
    expect(
      checkBeforeFiling([], [aboutDecision], {
        now: NOW,
        ...decided,
        podFacts: { gatePending: false, humanOnlyMoveOn: new Set([ENTITY]) },
      })[0]!.retiredAt
    ).toBeUndefined();
    expect(
      checkBeforeFiling([], [aboutDecision], { now: NOW, ...decided })[0]!
        .retiredReason
    ).toBe("answered_elsewhere");
  });

  it("slotStakes: the ask's own stakes, raised by the pod, never lowered", () => {
    expect(slotStakes(posed("q"))).toBe("routine");
    expect(
      slotStakes(posed("q", { ask: { mode: "confirm", stakes: "commitment" } }))
    ).toBe("commitment");
    expect(
      slotStakes(posed("q"), { ...NO_POD_STAKES_FACTS, gatePending: true })
    ).toBe("commitment");
  });
});

describe("F6: the '+N more' line is never stored; the cost reads once", () => {
  it("a why copied back from a card is written without the line", () => {
    const after = file([], posed("Copied?", { why: `Because.\n\n${MORE}` }));
    expect(after[0]!.why).toBe("Because.");
    expect(stripMoreLine(MORE)).toBe("");
    expect(stripMoreLine("Plain.")).toBe("Plain.");
    expect(stripMoreLine(undefined)).toBeUndefined();
  });

  it("the cost is the door's count before the write plus its own asks, with no second read", async () => {
    // No database in this suite: a second read of `events` would fail and
    // say the cost as unknown (null).
    const cost = await readAskCost({
      agentUserId: AGENT,
      outputs: [open("a", 1)],
      owedAskIds: ["e1", "e2", "e2"],
      askedTodayBefore: 5,
    });
    expect(cost).toMatchObject({ askedTodayByAgent: 7, openInSession: 1 });
  });
});

describe("F3: the withdraw locks the session row before the room's message", () => {
  it("its transaction takes the session FOR UPDATE before it stamps the question", () => {
    const src = readFileSync(
      fileURLToPath(new URL("../session-answer.ts", import.meta.url)),
      "utf8"
    );
    const start = src.indexOf("async function withdrawRelayedQuestion(");
    const body = src.slice(start, src.indexOf("\n}\n", start));
    const lock = body.indexOf('.for("update")');
    const stamp = body.indexOf("stampOpenQuestion(");
    expect(start).toBeGreaterThan(0);
    expect(lock).toBeGreaterThan(0);
    expect(lock).toBeLessThan(stamp);
  });
});
