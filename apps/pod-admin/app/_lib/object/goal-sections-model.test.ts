import { describe, expect, it } from "vitest";
import {
  ALL_WAITS,
  filterMoving,
  goalPageLayout,
  goalProduced,
  goalProgressBySpace,
  waitChoices,
  type GoalLayoutInput,
  type MovingRow,
} from "./goal-sections-model";
import type { GoalOutputItem } from "./output-preview-model";

const base = (over: Partial<GoalLayoutInput> = {}): GoalLayoutInput => ({
  status: "active",
  criteria: { met: 0, total: 2 },
  mayDeclare: true,
  sessions: { total: 3, open: 2, asks: [] },
  ...over,
});
const ask = { sessionId: "s-1", reason: "decision" as const };

describe("goalPageLayout: status derives the sections and the one primary", () => {
  it("just created (no session at all): Done when, the invitation, primary Start work", () => {
    const l = goalPageLayout(
      base({ sessions: { total: 0, open: 0, asks: [] } })
    );
    expect(l.state).toBe("created");
    expect(l.sections).toEqual(["done-when", "invite"]);
    expect(l.primary).toEqual({ kind: "start" });
  });

  it("a criterion with a next move leads, in place of the invitation", () => {
    const next = { key: "live", act: "start" } as const;
    const born = goalPageLayout(
      base({ sessions: { total: 0, open: 0, asks: [] }, next })
    );
    expect(born.primary).toEqual({ kind: "criterion", next });
    expect(born.sections).toEqual(["done-when"]);
    expect(goalPageLayout(base({ next })).primary).toEqual({
      kind: "criterion",
      next,
    });
    // An ask waits on the person first; a closed goal has no next move.
    expect(
      goalPageLayout(
        base({ next, sessions: { total: 1, open: 1, asks: [ask] } })
      ).primary
    ).toMatchObject({ kind: "ask" });
    expect(goalPageLayout(base({ next, status: "completed" })).primary).toBe(
      null
    );
  });

  it("waiting on you: Done when, Needs you, Moving, Produced; primary is the first ask's verb", () => {
    const l = goalPageLayout(
      base({
        sessions: {
          total: 3,
          open: 2,
          asks: [ask, { sessionId: "s-2", reason: "owed" }],
        },
      })
    );
    expect(l.state).toBe("waiting");
    expect(l.sections).toEqual([
      "done-when",
      "needs-you",
      "moving",
      "produced",
    ]);
    expect(l.primary).toEqual({
      kind: "ask",
      reason: "decision",
      sessionId: "s-1",
    });
  });

  it("moving, nothing waits on you: no Needs you, no filled button", () => {
    const l = goalPageLayout(base());
    expect(l.state).toBe("moving");
    expect(l.sections).toEqual(["done-when", "moving", "produced"]);
    expect(l.primary).toBeNull();
  });

  it("every criterion met: Declare done leads, even with an ask open", () => {
    const l = goalPageLayout(
      base({
        criteria: { met: 2, total: 2 },
        sessions: { total: 3, open: 1, asks: [ask] },
      })
    );
    expect(l.state).toBe("met");
    expect(l.primary).toEqual({ kind: "declare" });
    expect(l.sections).toContain("needs-you");
  });

  it("every criterion met but the viewer may not declare: no Declare done", () => {
    const l = goalPageLayout(
      base({ criteria: { met: 2, total: 2 }, mayDeclare: false })
    );
    expect(l.state).toBe("moving");
    expect(l.primary).toBeNull();
  });

  it("no criteria is never 'every criterion met'", () => {
    expect(
      goalPageLayout(base({ criteria: { met: 0, total: 0 } })).primary
    ).toBeNull();
  });

  it("closed or dropped: Produced first, then the verdict; no Needs you, no Moving, no button", () => {
    for (const status of ["completed", "archived"]) {
      const l = goalPageLayout(
        base({ status, sessions: { total: 3, open: 1, asks: [ask] } })
      );
      expect(l.state).toBe("closed");
      expect(l.sections).toEqual(["produced", "done-when"]);
      expect(l.primary).toBeNull();
    }
  });

  it("sessions that could not be read: no guess (not 'just created'), no button", () => {
    const l = goalPageLayout(base({ sessions: "unread" }));
    expect(l.state).toBe("unread");
    expect(l.sections).not.toContain("invite");
    expect(l.primary).toBeNull();
  });
});

describe("goalProgressBySpace", () => {
  const pillars = [
    { workspaceId: "w-b", name: "Builder" },
    { workspaceId: "w-p", name: "Pod Admin" },
  ];
  it("counts the goal's open sessions per pillar; a pillar with none stays a row at 0", () => {
    const p = goalProgressBySpace(pillars, [
      { status: "active", workspaceId: "w-b", needsYou: true },
      { status: "active", workspaceId: "w-b" },
      { status: "done", workspaceId: "w-p" },
    ]);
    expect(p.rows).toEqual([
      { workspaceId: "w-b", name: "Builder", open: 2, asking: 1 },
      { workspaceId: "w-p", name: "Pod Admin", open: 0, asking: 0 },
    ]);
    expect(p.elsewhere).toBe(0);
  });

  it("work in a space that is no pillar is counted apart, not lost", () => {
    const p = goalProgressBySpace(pillars, [
      { status: "active", workspaceId: "w-x" },
      { status: "active", workspaceId: null },
    ]);
    expect(p.elsewhere).toBe(2);
    expect(p.rows.every((r) => r.open === 0)).toBe(true);
  });
});

const out = (
  id: string,
  kind: string,
  createdAt: string,
  extra: Record<string, unknown> = {}
): GoalOutputItem =>
  ({
    id,
    kind,
    title: `T ${id}`,
    ref: { kind, id },
    sessionId: "s",
    sessionTitle: "S",
    createdAt,
    ...extra,
  }) as GoalOutputItem;

describe("goalProduced", () => {
  const profile = (slug: string, plural: string) => ({
    entityProfile: { slug, plural, displayName: slug, icon: null },
  });
  const items = [
    out("d1", "document", "2026-12-19T10:00:00Z"),
    out("d2", "document", "2026-12-21T10:00:00Z"),
    out("p1", "document", "2026-12-20T10:00:00Z", {
      media: { mimeType: "text/html", documentId: "x", documentType: "html" },
    }),
    out(
      "e1",
      "entity",
      "2026-12-20T09:00:00Z",
      profile("decision", "Decisions")
    ),
    out(
      "e2",
      "entity",
      "2026-12-20T08:00:00Z",
      profile("decision", "Decisions")
    ),
    out("e3", "entity", "2026-12-20T07:00:00Z", profile("lesson", "Lessons")),
  ];

  it("groups by what each is: entity kind, page, else the output's own kind", () => {
    const g = goalProduced(items, 100);
    const keys = g.groups.map((x) => [x.key, x.items.length]);
    expect(keys).toContainEqual(["document", 2]);
    expect(keys).toContainEqual(["page", 1]);
    expect(keys).toContainEqual(["decision", 2]);
    expect(keys).toContainEqual(["lesson", 1]);
    expect(g.groups.find((x) => x.key === "decision")!.label).toBe("Decisions");
  });

  it("documents and pages are cards and come first; counts follow, biggest first", () => {
    const g = goalProduced(items, 100);
    expect(g.groups.map((x) => x.card)).toEqual([true, true, false, false]);
    expect(g.groups.at(-2)!.key).toBe("decision");
  });

  it("keeps each group newest first", () => {
    const docs = goalProduced(items, 100).groups.find(
      (x) => x.key === "document"
    )!;
    expect(docs.items.map((i) => i.id)).toEqual(["d2", "d1"]);
  });

  it("a read at its limit is a floor, never an exact count", () => {
    expect(goalProduced(items, 6).atLimit).toBe(true);
    expect(goalProduced(items, 100).atLimit).toBe(false);
  });

  it("nothing produced has no groups", () => {
    expect(goalProduced([], 100)).toEqual({ groups: [], atLimit: false });
  });
});

describe("the wait chip", () => {
  const row = (id: string, wait: string): MovingRow => ({
    id,
    title: id,
    status: undefined,
    wait,
  });
  const rows = [row("a", "ci"), row("b", "answer"), row("c", "ci")];
  const groups = [
    { key: "answer", label: "Your input" },
    { key: "ci", label: "CI and merge" },
  ];

  it("lists All first, then each wait with its count", () => {
    expect(waitChoices(rows, groups, "All")).toEqual([
      { key: ALL_WAITS, label: "All", n: 3 },
      { key: "answer", label: "Your input", n: 1 },
      { key: "ci", label: "CI and merge", n: 2 },
    ]);
  });

  it("filters Moving by the choice and keeps the read order; All keeps every row", () => {
    expect(filterMoving(rows, "ci").map((r) => r.id)).toEqual(["a", "c"]);
    expect(filterMoving(rows, ALL_WAITS).map((r) => r.id)).toEqual([
      "a",
      "b",
      "c",
    ]);
  });
});
