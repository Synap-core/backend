/**
 * Where a goal sits (its KPI, the goal it is part of, its pillars, the
 * rollup line), as the pure model reads the three pod reads.
 *
 * Rows, each ruling out a wrong outcome:
 *  - a KPI's value always says it is stated, not measured, and by whom only
 *    when the pod names them (rules out "a stated number read as a measure"
 *    and "a raw user id on the page");
 *  - a part the pod could not read is "unread", never an empty answer
 *    (rules out "an unread parent reads as a root goal", "an unread rollup
 *    reads as nothing stuck", "unread pillars read as no pillar");
 *  - a rollup with nothing stuck and nothing waited on is omitted.
 */
import { describe, expect, it } from "vitest";
import { createT } from "@synap-core/types/i18n";
import { resolveWaitKindLabel } from "@synap-core/types/vocabulary";
import { en, fr } from "../work-map/copy";
import {
  goalKpiLine,
  goalPillars,
  goalRollupLine,
  goalStanding,
} from "./goal-standing-model";

const GOAL = "8ee85334-618c-4b5f-b918-7478337ee227";
const PARENT = "5d0c3b1e-0000-4000-8000-000000000001";
const ME = "11111111-1111-4111-8111-111111111111";
const AGENT = "22222222-2222-4222-8222-222222222222";
const t = createT("en", { en, fr });
const ok = (data: unknown) => ({ isLoading: false, error: null, data });
const failed = { isLoading: false, error: new Error("500"), data: undefined };
const loading = { isLoading: true, error: null, data: undefined };

describe("goalKpiLine", () => {
  const who = {
    viewerId: ME,
    participants: [{ principalId: AGENT, displayName: "Claude Code" }],
  };

  it("no KPI: no line", () => {
    expect(goalKpiLine(null, who, t)).toBeNull();
    expect(goalKpiLine({ label: "" }, who, t)).toBeNull();
  });

  it("a stated value: the fraction, and that it is stated, not measured", () => {
    const kpi = { label: "Paying clients", target: 3, current: 1 };
    expect(goalKpiLine({ ...kpi, updatedBy: ME }, who, t)).toEqual({
      label: "Paying clients",
      value: "1 / 3",
      stated: "stated by you, not measured",
    });
    expect(goalKpiLine({ ...kpi, updatedBy: AGENT }, who, t)?.stated).toBe(
      "stated by Claude Code, not measured"
    );
  });

  it("someone the pod did not name: still not measured, and never their id", () => {
    const line = goalKpiLine(
      {
        label: "MRR",
        unit: "€",
        target: 5000,
        current: 1200,
        updatedBy: "x-9",
      },
      who,
      t
    );
    expect(line?.value).toBe("1200 / 5000 €");
    expect(line?.stated).toBe("stated, not measured");
    expect(JSON.stringify(line)).not.toContain("x-9");
  });

  it("no value yet: the target, and that nothing is stated", () => {
    expect(
      goalKpiLine({ label: "Leads", unit: "leads", target: 10 }, who, t)
    ).toEqual({
      label: "Leads",
      value: "Target 10 leads",
      stated: "no value stated yet",
    });
  });

  it("speaks French", () => {
    const say = createT("fr", { en, fr });
    expect(
      goalKpiLine({ label: "Clients", target: 3, current: 1 }, who, say)?.stated
    ).toBe("déclaré, non mesuré");
  });
});

describe("goalStanding", () => {
  const rollup = (stuck: number, waits: Record<string, number>) => ({
    stuck,
    waits,
    byCategory: {},
    goals: 1,
    sessions: 3,
    children: [],
  });
  const answer = (extra: Record<string, unknown>) =>
    ok([{ id: GOAL, type: "goal", ...extra }]);

  it("reads the goals it is part of (never its sessions) and the rollup", () => {
    const out = goalStanding(
      answer({
        links: {
          serves: [
            { type: "goal", id: PARENT, name: "First three clients" },
            { type: "session", id: "s-1", name: "A session" },
          ],
          servedBy: [{ type: "goal", id: "child", name: "A sub-goal" }],
        },
        rollup: rollup(2, { approval: 1, answer: 3 }),
      }),
      GOAL
    );
    expect(out).toEqual({
      state: "ready",
      parents: [{ id: PARENT, name: "First three clients" }],
      rollup: {
        stuck: 2,
        waits: [
          { kind: "answer", label: resolveWaitKindLabel("answer"), n: 3 },
          { kind: "approval", label: resolveWaitKindLabel("approval"), n: 1 },
        ],
      },
    });
  });

  it("a root goal with nothing stuck and nothing waited on: no parent, no line", () => {
    expect(
      goalStanding(
        answer({
          links: { serves: [], servedBy: [] },
          rollup: rollup(0, { approval: 0 }),
        }),
        GOAL
      )
    ).toEqual({ state: "ready", parents: [], rollup: null });
    expect(goalRollupLine({ stuck: 0, waits: {} })).toBeNull();
  });

  it("a part the pod could not read is unread, never a root goal or nothing stuck", () => {
    expect(
      goalStanding(
        answer({
          links: { status: "unavailable" },
          rollup: { status: "unavailable" },
        }),
        GOAL
      )
    ).toEqual({ state: "ready", parents: "unread", rollup: "unread" });
    // A part the answer does not carry at all was not read either.
    expect(goalStanding(answer({}), GOAL)).toEqual({
      state: "ready",
      parents: "unread",
      rollup: "unread",
    });
  });

  it("a failed read, or an answer that is not this goal, is failed; a read in flight is loading", () => {
    expect(goalStanding(failed, GOAL)).toEqual({ state: "failed" });
    expect(goalStanding(ok([]), GOAL)).toEqual({ state: "failed" });
    expect(goalStanding(ok([{ id: GOAL, type: "unknown" }]), GOAL)).toEqual({
      state: "failed",
    });
    expect(goalStanding(loading, GOAL)).toEqual({ state: "loading" });
  });
});

describe("goalPillars", () => {
  const pillar = (
    workspaceId: string,
    workspaceName: string,
    goals: { goalId: string; role: "primary" | "contributing" }[]
  ) => ({ workspaceId, workspaceName, goals });

  it("the spaces this goal advances, primary first; never another goal's", () => {
    const read = ok({
      pillars: [
        pillar("w-ops", "Operations", [{ goalId: GOAL, role: "contributing" }]),
        pillar("w-fin", "Finance", [{ goalId: "other", role: "primary" }]),
        pillar("w-sales", "Sales", [{ goalId: GOAL, role: "primary" }]),
      ],
    });
    expect(goalPillars(read, GOAL)).toEqual([
      { workspaceId: "w-sales", name: "Sales" },
      { workspaceId: "w-ops", name: "Operations" },
    ]);
  });

  it("no pillar is []; pillars the pod could not read are unread, never []", () => {
    expect(goalPillars(ok({ pillars: [] }), GOAL)).toEqual([]);
    expect(goalPillars(ok({ pillars: { status: "unavailable" } }), GOAL)).toBe(
      "unread"
    );
    expect(goalPillars(ok({}), GOAL)).toBe("unread");
    expect(goalPillars(failed, GOAL)).toBe("unread");
    expect(goalPillars(loading, GOAL)).toBe("loading");
  });
});
