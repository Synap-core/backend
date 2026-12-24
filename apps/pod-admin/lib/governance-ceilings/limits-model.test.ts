import { describe, expect, it } from "vitest";
import {
  EMPTY_LIMIT_DRAFT,
  LIMIT_VALUE_MAX,
  createLimitInput,
  defaultLimitLines,
  limitAxis,
  limitCountsToday,
  limitEndsAt,
  limitSpaceId,
  limitUsage,
  limitWho,
  parseLimitValue,
  type LimitRowLike,
} from "./limits-model";

const row = (over: Partial<LimitRowLike> = {}): LimitRowLike => ({
  id: "c1",
  principalKind: "agent",
  agentUserId: "a1",
  agentLabel: "Scout",
  scopeKind: "pod",
  workspaceId: null,
  limitValue: 50,
  expiresAt: null,
  ...over,
});

describe("limitWho", () => {
  const names = new Map([["a1", "Scout (roster)"]]);

  it("names one agent from the roster first, then the pod's label", () => {
    expect(limitWho(row(), names)).toEqual({
      kind: "agent",
      agentUserId: "a1",
      name: "Scout (roster)",
    });
    expect(limitWho(row(), new Map())).toMatchObject({ name: "Scout" });
  });

  it("never shows an id as a name", () => {
    // The pod's label falls back to the id when the agent has none.
    expect(
      limitWho(row({ agentUserId: "a9", agentLabel: "a9" }), new Map())
    ).toMatchObject({ kind: "agent", name: null });
  });

  it("says every agent, or every computer, for a pod-wide principal", () => {
    expect(limitWho(row({ principalKind: "any" }), names)).toEqual({
      kind: "any",
    });
    expect(
      limitWho(
        row({ principalKind: "class", principalClass: "machine" }),
        names
      )
    ).toEqual({ kind: "computers" });
  });
});

describe("limitSpaceId / limitEndsAt", () => {
  it("reads the whole pod as null and a space as its id", () => {
    expect(limitSpaceId(row())).toBeNull();
    expect(
      limitSpaceId(row({ scopeKind: "workspace", workspaceId: "w1" }))
    ).toBe("w1");
  });

  it("reads an allow-today raise's end, and none for a standing limit", () => {
    expect(limitEndsAt(row())).toBeNull();
    expect(limitEndsAt(row({ expiresAt: "2026-11-21T00:00:00.000Z" }))).toBe(
      Date.UTC(2026, 10, 21)
    );
  });
});

describe("limitUsage", () => {
  it("has no gauge without a count (a limit on every agent)", () => {
    expect(limitUsage(undefined, 50)).toBeNull();
    expect(limitUsage(3, 0)).toBeNull();
  });

  it("warns from 80% and says when the limit is reached", () => {
    expect(limitUsage(10, 50)).toMatchObject({
      pct: 20,
      warn: false,
      reached: false,
    });
    expect(limitUsage(40, 50)).toMatchObject({ warn: true, reached: false });
    expect(limitUsage(60, 50)).toMatchObject({
      pct: 100,
      warn: true,
      reached: true,
    });
  });
});

describe("parseLimitValue", () => {
  it("takes a whole number from 1 up to the column's maximum", () => {
    expect(parseLimitValue(" 25 ")).toBe(25);
    expect(parseLimitValue(String(LIMIT_VALUE_MAX))).toBe(LIMIT_VALUE_MAX);
  });

  it("refuses zero, fractions, signs, words and overflow", () => {
    for (const bad of ["", "0", "2.5", "-3", "+4", "ten", "1e3"]) {
      expect(parseLimitValue(bad)).toBeNull();
    }
    expect(parseLimitValue(String(LIMIT_VALUE_MAX + 1))).toBeNull();
  });
});

describe("createLimitInput", () => {
  it("builds a pod-wide limit on every agent", () => {
    expect(createLimitInput({ ...EMPTY_LIMIT_DRAFT, value: "100" })).toEqual({
      axis: "daily_write_count",
      principalKind: "any",
      scopeKind: "pod",
      limitValue: 100,
    });
  });

  it("builds one agent's limit in one space", () => {
    expect(
      createLimitInput({
        axis: "daily_write_count",
        who: "agent",
        agentUserId: "a1",
        where: "space",
        workspaceId: "w1",
        value: "20",
      })
    ).toEqual({
      axis: "daily_write_count",
      principalKind: "agent",
      agentUserId: "a1",
      scopeKind: "workspace",
      workspaceId: "w1",
      limitValue: 20,
    });
  });

  it("stays incomplete until the agent, the space and the number are set", () => {
    expect(createLimitInput(EMPTY_LIMIT_DRAFT)).toBeNull();
    expect(
      createLimitInput({ ...EMPTY_LIMIT_DRAFT, who: "agent", value: "5" })
    ).toBeNull();
    expect(
      createLimitInput({ ...EMPTY_LIMIT_DRAFT, where: "space", value: "5" })
    ).toBeNull();
  });

  it("builds a read-only runs limit on its own axis (0467)", () => {
    expect(
      createLimitInput({
        ...EMPTY_LIMIT_DRAFT,
        axis: "read_recipe_open_runs",
        value: "3",
      })
    ).toEqual({
      axis: "read_recipe_open_runs",
      principalKind: "any",
      scopeKind: "pod",
      limitValue: 3,
    });
  });
});

// 0467 (founder, 30 Nov 2026: "Make it a real setting"): the read-only runs
// one agent may have open is a limit on this page, beside the daily writes.
describe("which limit a row is", () => {
  it("reads the two axes of this page; a row with none is the daily write limit", () => {
    expect(limitAxis(row())).toBe("daily_write_count");
    expect(limitAxis(row({ axis: "read_recipe_open_runs" }))).toBe(
      "read_recipe_open_runs"
    );
    // An axis another door sets is drawn by its own name, never as writes.
    expect(limitAxis(row({ axis: "worker_pending_approvals" }))).toBe("other");
  });

  it("only the daily write limit counts today's use", () => {
    expect(limitCountsToday("daily_write_count")).toBe(true);
    expect(limitCountsToday("read_recipe_open_runs")).toBe(false);
    expect(limitCountsToday("other")).toBe(false);
  });
});

describe("defaultLimitLines", () => {
  const defaults = [
    { axis: "daily_write_count", value: null },
    { axis: "read_recipe_open_runs", value: 5 },
  ];

  it("shows the read-only runs default (5); the daily writes have none to show", () => {
    expect(defaultLimitLines([], defaults)).toEqual([
      { axis: "read_recipe_open_runs", value: 5 },
    ]);
  });

  it("a pod-wide limit for every agent replaces the default; a narrower one does not", () => {
    const podWide = row({
      axis: "read_recipe_open_runs",
      principalKind: "any",
      scopeKind: "pod",
      limitValue: 8,
    });
    expect(defaultLimitLines([podWide], defaults)).toEqual([]);
    const oneAgent = row({ axis: "read_recipe_open_runs", limitValue: 2 });
    expect(defaultLimitLines([oneAgent], defaults)).toEqual([
      { axis: "read_recipe_open_runs", value: 5 },
    ]);
    // A daily write limit does not replace the read default.
    expect(
      defaultLimitLines([row({ principalKind: "any" })], defaults)
    ).toHaveLength(1);
  });

  it("an unread list of defaults shows none (never a guessed number)", () => {
    expect(defaultLimitLines([], undefined)).toEqual([]);
  });
});
