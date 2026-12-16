import { describe, expect, it, vi } from "vitest";
import type { EventsWindowAnswer } from "@synap-core/types/cell-bridge";
import {
  asksTimelineWindow,
  planTimelineWindow,
  runTimelineWindow,
  type WindowRead,
} from "./timeline-window.js";

// 14 Dec 2026, 00:30 in Paris (still the 13th in UTC).
const now = new Date("2026-12-13T23:30:00Z");
const paris = { timeZone: "Europe/Paris", now };

const page = (over: Partial<EventsWindowAnswer> = {}): EventsWindowAnswer => ({
  from: "f",
  to: "t",
  items: [],
  nextCursor: null,
  ...over,
});

describe("asksTimelineWindow: a range is from, to or preset", () => {
  it("a goal, a session or a PR alone is the old timeline", () => {
    expect(asksTimelineWindow({ sessionId: "s" })).toBe(false);
    expect(asksTimelineWindow({ goalId: "g" })).toBe(false);
    expect(asksTimelineWindow({ from: "2026-10-01" })).toBe(true);
    expect(asksTimelineWindow({ to: "2026-10-01" })).toBe(true);
    expect(asksTimelineWindow({ preset: "today" })).toBe(true);
  });
});

describe("planTimelineWindow: the tool's words to events.window's input", () => {
  it("days are read in the person's zone; a day as `to` includes it", () => {
    const plan = planTimelineWindow(
      { from: "2026-10-01", to: "2026-10-31", workspaceId: "w" },
      paris
    );
    expect(plan.ok && plan.mode === "range" && plan.range).toEqual({
      from: new Date("2026-09-30T22:00:00Z"),
      to: new Date("2026-10-31T23:00:00Z"),
    });
    expect(plan.ok && plan.scope.workspaceId).toBe("w");
  });

  it("`to` defaults to now; a preset is cut in the zone", () => {
    const open = planTimelineWindow({ from: "2026-12-01T00:00:00Z" }, paris);
    expect(open.ok && open.mode === "range" && open.range.to).toEqual(now);
    const today = planTimelineWindow({ preset: "today" }, paris);
    expect(today.ok && today.mode === "range" && today.range.from).toEqual(
      new Date("2026-12-13T23:00:00Z")
    );
  });

  it("named things carry their types (entity and document by default)", () => {
    const plan = planTimelineWindow(
      { from: "2026-01-01", subjectIds: ["a", " a ", "b"] },
      paris
    );
    expect(plan.ok && plan.scope).toMatchObject({
      subjectIds: ["a", "b"],
      subjectTypes: ["entity", "document"],
    });
    const typed = planTimelineWindow(
      {
        from: "2026-01-01",
        subjectIds: ["s"],
        subjectTypes: ["focus_session"],
      },
      paris
    );
    expect(typed.ok && typed.scope.subjectTypes).toEqual(["focus_session"]);
  });

  it("refuses what it cannot read, with what to do instead", () => {
    const refused = (args: Parameters<typeof planTimelineWindow>[0]) => {
      const p = planTimelineWindow(args, paris);
      return p.ok ? null : p.error;
    };
    expect(refused({ preset: "today", goalId: "g" })).toMatch(/not `goalId`/);
    expect(refused({ to: "2026-10-01" })).toMatch(/needs `from`/);
    expect(refused({ from: "yesterday-ish" })).toMatch(/ISO instants/);
    expect(refused({ preset: "today", from: "2026-10-01" })).toMatch(
      /not both/
    );
    expect(refused({ preset: "forever" })).toMatch(/Unknown preset/);
    expect(refused({ preset: "on-this-day", cursor: "c" })).toMatch(/one day/);
  });

  it("a project is a scope of its own: its filed records and its sessions", () => {
    const plan = planTimelineWindow(
      { preset: "today", projectId: " p1 " },
      paris
    );
    expect(plan.ok && plan.scope.projectId).toBe("p1");
  });

  it("a key confined to a space reads that space and no other", () => {
    const pinned = planTimelineWindow(
      { preset: "today" },
      { ...paris, confinedWorkspaceId: "w1" }
    );
    expect(pinned.ok && pinned.scope.workspaceId).toBe("w1");
    const other = planTimelineWindow(
      { preset: "today", workspaceId: "w2" },
      { ...paris, confinedWorkspaceId: "w1" }
    );
    expect(other.ok).toBe(false);
  });
});

describe("runTimelineWindow: one door, every page through it", () => {
  it("a range is one events.window page; truncated when more exists", async () => {
    const read = vi.fn<WindowRead>(async () =>
      page({ from: "a", to: "b", nextCursor: "next" })
    );
    const plan = planTimelineWindow(
      { preset: "last-7-days", sessionId: "s", cursor: "c" },
      paris
    );
    if (!plan.ok) throw new Error(plan.error);
    const answer = await runTimelineWindow(plan, read, "Europe/Paris");
    expect(read).toHaveBeenCalledTimes(1);
    expect(read.mock.calls[0]![0]).toMatchObject({
      sessionId: "s",
      cursor: "c",
      limit: 100,
    });
    expect(answer).toMatchObject({
      from: "a",
      to: "b",
      timeZone: "Europe/Paris",
      truncated: true,
      nextCursor: "next",
    });
  });

  it("a project with more things than one read names says its scope was cut", async () => {
    const read = vi.fn<WindowRead>(async () =>
      page({ truncated: "scope", nextCursor: null })
    );
    const plan = planTimelineWindow(
      { preset: "today", projectId: "p1" },
      paris
    );
    if (!plan.ok) throw new Error(plan.error);
    const answer = await runTimelineWindow(plan, read, "UTC");
    expect(read.mock.calls[0]![0]).toMatchObject({ projectId: "p1" });
    expect(answer).toMatchObject({ truncated: "scope" });
  });

  it("on this day reads each day's window; empty days are left out, counted", async () => {
    const read = vi.fn<WindowRead>(async (input) =>
      input.from.toISOString() === "2025-12-13T23:00:00.000Z"
        ? page({
            items: [
              {
                id: "e",
                at: "2025-12-14T10:00:00Z",
                type: "entity.update.completed",
                subject: null,
                workspaceId: null,
                sessionId: null,
                actor: null,
              },
            ],
          })
        : page()
    );
    const plan = planTimelineWindow({ preset: "on-this-day" }, paris);
    if (!plan.ok) throw new Error(plan.error);
    const answer = await runTimelineWindow(plan, read, "Europe/Paris");
    expect(read).toHaveBeenCalledTimes(16);
    expect(answer).toMatchObject({ daysRead: 16 });
    const { days } = answer as { days: Array<{ day: string }> };
    expect(days.map((d) => d.day)).toEqual(["2025-12-14"]);
  });

  it("a failed day fails the answer: never an empty one", async () => {
    const plan = planTimelineWindow({ preset: "on-this-day" }, paris);
    if (!plan.ok) throw new Error(plan.error);
    let n = 0;
    const read: WindowRead = async () => {
      if (++n === 3) throw new Error("read failed");
      return page();
    };
    await expect(runTimelineWindow(plan, read, "UTC")).rejects.toThrow(
      "read failed"
    );
  });
});
