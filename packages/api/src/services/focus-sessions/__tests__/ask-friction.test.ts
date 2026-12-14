/**
 * A5 friction (plan b4e8769a §11.4): a session's questions counted
 * (`questionCountsOf`, what `evaluate_session` says), the cost of asking said
 * against the soft caps (`askCostWarning`), and the pod's asks a day
 * (`work.asks_per_day`).
 *
 * Negative control: counting every owed slot as open (parked included), a
 * cost line under the caps, or the metric never reading attention turns the
 * matching row red.
 */
import { describe, expect, it } from "vitest";
import type { ExpectedOutput } from "@synap/playbooks";
import {
  ASK_OPEN_PER_SESSION_CAP,
  ASK_PER_AGENT_PER_DAY_CAP,
} from "@synap-core/types/ask/envelope";
import { questionCountsOf } from "../question-counts.js";
import { askCostWarning } from "../file-ask-context.js";
import {
  ASKS_PER_DAY_ATTENTION,
  shapeAsksPerDay,
} from "../../health/metrics/work/asks-per-day.js";

const q = (extra: Partial<ExpectedOutput> = {}): ExpectedOutput =>
  ({
    kind: "decision",
    label: `Q ${Math.random()}`,
    owner: "human",
    blockedReason: "decision",
    ask: { mode: "confirm" },
    ...extra,
  }) as ExpectedOutput;

describe("questionCountsOf: where each question went", () => {
  it("counts open, parked, answered, not asked, merged, resolved, lapsed", () => {
    const at = "2026-12-14T09:00:00.000Z";
    const counts = questionCountsOf([
      q(),
      q(),
      q({ parkedAt: at } as Partial<ExpectedOutput>),
      q({
        answer: {
          text: "Yes",
          messageId: null,
          answeredBy: "p",
          answeredAt: at,
        },
      } as Partial<ExpectedOutput>),
      q({ retiredAt: at, retiredReason: "answered_elsewhere" }),
      q({ retiredAt: at, retiredReason: "merged" }),
      q({ retiredAt: at, retiredReason: "resolved" }),
      q({ retiredAt: at, retiredReason: "lapsed" }),
      // The agent's own deliverable is no question.
      { kind: "document", label: "Report" } as ExpectedOutput,
    ]);
    expect(counts).toEqual({
      asked: 8,
      open: 2,
      parked: 1,
      answered: 1,
      notAsked: 1,
      merged: 1,
      resolved: 1,
      lapsed: 1,
    });
  });
});

describe("askCostWarning: the soft caps, said", () => {
  const cost = (open: number, today: number) => ({
    openInSession: open,
    openPerSessionCap: ASK_OPEN_PER_SESSION_CAP,
    askedTodayByAgent: today,
    perAgentPerDayCap: ASK_PER_AGENT_PER_DAY_CAP,
  });

  it("is silent at the caps, and names each cap passed", () => {
    expect(ASK_OPEN_PER_SESSION_CAP).toBe(3);
    expect(ASK_PER_AGENT_PER_DAY_CAP).toBe(8);
    expect(askCostWarning(cost(3, 8))).toBeNull();
    expect(askCostWarning(cost(4, 1))).toMatch(
      /4 questions are open in this session \(soft cap 3\)/
    );
    expect(askCostWarning(cost(1, 9))).toMatch(
      /you asked 9 questions today \(soft cap 8\)/
    );
  });
});

describe("work.asks_per_day", () => {
  it("reads agents' asks a day over the window, attention at the default", () => {
    const quiet = shapeAsksPerDay({
      byAgent: new Map([
        ["a1", 10],
        ["a2", 4],
      ]),
      days: 7,
    });
    expect(quiet).toMatchObject({
      value: 2,
      mark: "neutral",
      breakdown: { asked: 14, agents: 2, topAgent: 10 },
    });
    const busy = shapeAsksPerDay({
      byAgent: new Map([["a1", ASKS_PER_DAY_ATTENTION * 7]]),
      days: 7,
    });
    expect(busy.mark).toBe("attention");
    expect(shapeAsksPerDay({ byAgent: new Map(), days: 7 })).toMatchObject({
      value: 0,
      mark: "neutral",
    });
  });
});
