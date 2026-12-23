/**
 * The WORK metrics' pure halves (marks, values, reasons) and the two reads
 * that go through an existing door rather than SQL of their own:
 * `work.stuck` (`readRunningStalls`, the read global diagnose uses, over
 * `listRuns`) and `work.owed_to_person` (`signals.needsYou` as the pod
 * owner). Those doors are stubbed at their edge (`listRuns`, the signals
 * router, the owner resolver): their own suites pin them; here the test
 * asserts the metric calls them as stated and reads their answer right.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";

const h = vi.hoisted(() => ({
  owner: "owner-1" as string | null,
  runs: [] as unknown[],
  listRunsCalls: [] as unknown[],
  needsYouCalls: [] as unknown[],
  ctxUserIds: [] as unknown[],
  answer: null as unknown,
}));

vi.mock("../../../../capabilities/pod-owner.js", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  resolvePodOwnerUserId: async () => h.owner,
}));
vi.mock("../../../../runs/index.js", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  listRuns: async (input: unknown) => {
    h.listRunsCalls.push(input);
    return h.runs;
  },
}));
vi.mock("../../../../../routers/signals.js", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  signalsRouter: {
    createCaller: (ctx: { userId: string }) => {
      h.ctxUserIds.push(ctx.userId);
      return {
        needsYou: async (input: unknown) => {
          h.needsYouCalls.push(input);
          return h.answer;
        },
      };
    },
  },
}));

import { DEFAULT_STUCK_THRESHOLD_HOURS } from "@synap-core/types/run-activity";
import { RUNNING_RUNS_LIMIT } from "../../../../diagnose/stall.js";
import { WORK_METRICS } from "../index.js";
import { shapeHoldsWithoutWait } from "../holds-without-wait.js";
import { shapeStuck, stuckMetric } from "../stuck.js";
import {
  CLOSED_PROPERLY_ATTENTION,
  CLOSED_PROPERLY_OK,
  closeCheckStampOf,
  closedProperlyMark,
  shapeClosedProperly,
} from "../closed-properly.js";
import { shapeOnPlaybook } from "../on-playbook.js";
import { shapeFiledIntoGoal } from "../filed-into-goal.js";
import { shapeTimeInStage } from "../time-in-stage.js";
import {
  OWED_OLDEST_ATTENTION_DAYS,
  owedToPersonMetric,
  shapeOwedToPerson,
} from "../owed-to-person.js";
import { shapeLinkUse } from "../link-use.js";

const NOW = new Date("2026-12-04T12:00:00.000Z");
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

beforeEach(() => {
  h.owner = "owner-1";
  h.runs = [];
  h.listRunsCalls = [];
  h.needsYouCalls = [];
  h.ctxUserIds = [];
  h.answer = null;
});

describe("the WORK registry", () => {
  it("registers the eleven metrics in display order, each keyed work.<name>", () => {
    expect(WORK_METRICS.map((m) => m.key)).toEqual([
      "work.stuck",
      "work.closed_properly",
      "work.on_playbook",
      "work.time_in_stage",
      "work.owed_to_person",
      "work.filed_into_goal",
      "work.link_use",
      "work.holds_without_wait",
      "work.open_without_wait",
      "work.reconciler_would_close",
      "work.asks_per_day",
    ]);
    for (const m of WORK_METRICS) expect(m.section).toBe("work");
    // Only closed_properly writes in the background.
    expect(WORK_METRICS.filter((m) => m.prepare).map((m) => m.key)).toEqual([
      "work.closed_properly",
    ]);
  });
});

describe("work.stuck", () => {
  const run = (over: Record<string, unknown>) => ({
    id: "r",
    flowType: "session",
    flowId: null,
    flowName: "A run",
    startedAt: new Date(NOW.getTime() - HOUR),
    lastActivityAt: new Date(NOW.getTime() - 60_000),
    ...over,
  });

  it("reads the owner's running runs and marks an aged run degraded", async () => {
    h.runs = [
      run({
        id: "s-aged",
        flowName: "Old session",
        startedAt: new Date(
          NOW.getTime() - (DEFAULT_STUCK_THRESHOLD_HOURS + 5) * HOUR
        ),
      }),
      run({
        id: "p-idle",
        flowType: "playbook",
        flowId: "pb-1",
        flowName: "Quiet playbook",
        lastActivityAt: new Date(NOW.getTime() - 10 * HOUR),
      }),
      run({ id: "c-unknown", flowType: "capture", lastActivityAt: null }),
      run({ id: "s-fine" }),
    ];
    const v = await stuckMetric.read({ now: NOW });
    expect(h.listRunsCalls).toEqual([
      expect.objectContaining({
        userId: "owner-1",
        status: "running",
        limit: RUNNING_RUNS_LIMIT,
      }),
    ]);
    expect(v.value).toBe(2);
    expect(v.exact).toBe(true);
    expect(v.mark).toBe("degraded");
    expect(v.breakdown).toEqual({ aged: 1, idle: 1, unobservable: 1 });
    // Aged first; a playbook run points at its playbook.
    expect(v.sample?.map((s) => [s.kind, s.id])).toEqual([
      ["session", "s-aged"],
      ["playbook", "pb-1"],
    ]);
  });

  it("marks idle-only attention, none ok, and says a capped read is a floor", () => {
    const idle = {
      id: "i",
      flowType: "session" as const,
      flowName: "S",
      ageHours: 1,
      idleMinutes: 300,
      verdict: "idle" as const,
    };
    const base = { aged: [], unobservable: 0, agedHours: 24 };
    const attention = shapeStuck({ ...base, idle: [idle], capped: true });
    expect(attention.mark).toBe("attention");
    expect(attention.exact).toBe(false);
    expect(attention.reason).toContain("1+ runs");
    const ok = shapeStuck({ ...base, idle: [], capped: false });
    expect(ok.mark).toBe("ok");
    expect(ok.value).toBe(0);
  });

  it("is not measured on a pod with no owner", async () => {
    h.owner = null;
    const v = await stuckMetric.read({ now: NOW });
    expect(v.value).toBeNull();
    expect(h.listRunsCalls).toEqual([]);
  });
});

describe("work.closed_properly marks", () => {
  it("is ok from 0.9, attention from 0.7, degraded below", () => {
    expect(CLOSED_PROPERLY_OK).toBe(0.9);
    expect(CLOSED_PROPERLY_ATTENTION).toBe(0.7);
    expect(closedProperlyMark(0.9)).toBe("ok");
    expect(closedProperlyMark(0.89)).toBe("attention");
    expect(closedProperlyMark(0.7)).toBe("attention");
    expect(closedProperlyMark(0.69)).toBe("degraded");
  });

  it("leaves budget stops and unchecked sessions out of the rate", () => {
    const v = shapeClosedProperly({
      proper: 9,
      notDone: 1,
      notYetChecked: 4,
      checkFailed: 2,
      budgetStopped: 3,
    });
    expect(v.value).toBe(0.9);
    expect(v.numerator).toBe(9);
    expect(v.denominator).toBe(10);
    expect(v.mark).toBe("ok");
    expect(v.reason).toContain("4 more are not checked yet");
    expect(v.reason).toContain("2 could not be checked");
    expect(v.breakdown?.checkFailed).toBe(2);
  });

  it("is null and neutral when nothing checked ended", () => {
    const v = shapeClosedProperly({
      proper: 0,
      notDone: 0,
      notYetChecked: 0,
      checkFailed: 0,
      budgetStopped: 2,
    });
    expect(v.value).toBeNull();
    expect(v.mark).toBe("neutral");
  });

  it("stamps open when any required work is open", () => {
    const none = {
      criteria: [],
      outcomes: [],
      owedByPerson: [],
      unreadMessages: [],
      waiting: { criteria: [], outcomes: [] },
    };
    expect(closeCheckStampOf(none, NOW)).toEqual({
      open: false,
      criteria: 0,
      outcomes: 0,
      owedByPerson: 0,
      unreadMessages: 0,
      at: NOW.toISOString(),
    });
    const owed = closeCheckStampOf(
      { ...none, owedByPerson: [{}] } as unknown as typeof none,
      NOW
    );
    expect(owed.open).toBe(true);
    expect(owed.owedByPerson).toBe(1);
  });
});

describe("work.on_playbook and work.filed_into_goal", () => {
  it("names both shares and stays neutral", () => {
    const v = shapeOnPlaybook({ started: 10, chosen: 3, inherited: 5 });
    expect(v.value).toBe(0.8);
    expect(v.mark).toBe("neutral");
    expect(v.breakdown).toEqual({
      started: 10,
      onPlaybook: 8,
      chosen: 3,
      inherited: 5,
    });
    expect(v.reason).toContain("30% chose it");
    expect(v.reason).toContain("50% inherited it");
  });

  it("is null, never 0, with no session started", () => {
    expect(
      shapeOnPlaybook({ started: 0, chosen: 0, inherited: 0 }).value
    ).toBeNull();
    expect(shapeFiledIntoGoal({ started: 0, filed: 0 }).value).toBeNull();
    expect(shapeFiledIntoGoal({ started: 4, filed: 1 }).value).toBe(0.25);
  });
});

describe("work.time_in_stage", () => {
  it("reads p50 as the value and keeps p90 and exits beside it", () => {
    const v = shapeTimeInStage({ exits: 12, p50: 5.04, p90: 40.26 }, [
      { id: "s", label: "Sess", stage: "Review", days: 6.7 },
    ]);
    expect(v.value).toBe(5);
    expect(v.breakdown).toEqual({ p50: 5, p90: 40.3, exits: 12 });
    expect(v.sample?.[0]?.note).toBe("in Review for 6 days");
    expect(v.mark).toBe("neutral");
  });

  it("is null when no stage was left", () => {
    expect(
      shapeTimeInStage({ exits: 0, p50: null, p90: null }).value
    ).toBeNull();
  });
});

describe("work.owed_to_person", () => {
  const answer = (needsYou: number, ages: number[], truncated = false) => ({
    count: { needsYou },
    truncated,
    rows: {
      needs_you: ages.map((d, i) => ({
        id: `r${i}`,
        occurredAt: new Date(NOW.getTime() - d * DAY),
      })),
    },
  });

  it("reads THE needs-you door as the pod owner and reports the oldest age", async () => {
    h.answer = answer(3, [1, 9, 2]);
    const v = await owedToPersonMetric.read({ now: NOW });
    expect(h.ctxUserIds).toEqual(["owner-1"]);
    expect(h.needsYouCalls).toEqual([{ limit: 200 }]);
    expect(v.value).toBe(3);
    expect(v.breakdown).toEqual({ count: 3, oldestDays: 9 });
    expect(v.mark).toBe("attention");
    expect(v.exact).toBe(true);
  });

  it("is neutral below the age threshold, and a floor when truncated", () => {
    expect(OWED_OLDEST_ATTENTION_DAYS).toBe(7);
    const young = shapeOwedToPerson(
      {
        count: 2,
        oldestAt: new Date(NOW.getTime() - 6 * DAY),
        truncated: true,
      },
      NOW
    );
    expect(young.mark).toBe("neutral");
    expect(young.exact).toBe(false);
    expect(young.reason).toContain("2+ things");
    const atSeven = shapeOwedToPerson(
      {
        count: 1,
        oldestAt: new Date(NOW.getTime() - 7 * DAY),
        truncated: false,
      },
      NOW
    );
    expect(atSeven.mark).toBe("attention");
    const none = shapeOwedToPerson(
      { count: 0, oldestAt: null, truncated: false },
      NOW
    );
    expect(none.value).toBe(0);
    expect(none.mark).toBe("neutral");
  });

  it("is not measured on a pod with no owner", async () => {
    h.owner = null;
    const v = await owedToPersonMetric.read({ now: NOW });
    expect(v.value).toBeNull();
    expect(h.needsYouCalls).toEqual([]);
  });
});

describe("work.link_use", () => {
  it("totals every type and names the non-zero ones", () => {
    const v = shapeLinkUse({
      blockedBy: 2,
      decisionArms: 1,
      serves: 0,
      spawnedFrom: 3,
      otherLinks: 0,
      relations: 4,
    });
    expect(v.value).toBe(10);
    expect(v.mark).toBe("neutral");
    expect(v.reason).toBe(
      "10 links were made in the last 7 days: 2 waits, 1 decision options, 3 child sessions, 4 links between records."
    );
  });
});

describe("work.holds_without_wait", () => {
  const held = (subjectType: string, subjectId: string) =>
    ({
      subjectType,
      subjectId,
      hold: { on: "thing", until: { moves: "ai:available" } },
    }) as unknown as Parameters<
      typeof shapeHoldsWithoutWait
    >[0]["unbound"][number];

  it("0 unbound reads ok, with the ended ones counted apart", () => {
    const r = shapeHoldsWithoutWait({ withUntil: 4, unbound: [], ended: 1 });
    expect(r).toMatchObject({
      value: 0,
      mark: "ok",
      breakdown: { withUntil: 4, unbound: 0, ended: 1 },
    });
    expect(r.sample).toBeUndefined();
  });

  it("an unbound hold reads attention, named in the sample (a run with no page is left out)", () => {
    const r = shapeHoldsWithoutWait({
      withUntil: 3,
      unbound: [held("focus_session", "s1"), held("playbook_run", "r1")],
      ended: 0,
      names: new Map([["focus_session:s1", "Ship the blog"]]),
    });
    expect(r).toMatchObject({ value: 2, mark: "attention" });
    expect(r.sample).toEqual([
      {
        kind: "session",
        id: "s1",
        label: "Ship the blog",
        note: "paused until ai:available, with no Wait to resume it",
      },
    ]);
  });
});
