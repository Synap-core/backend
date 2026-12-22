import { describe, expect, it } from "vitest";
import {
  fieldsHeld,
  homeEmptyState,
  kindShape,
  nearestProcess,
  nextMove,
  recordsBoard,
  stageBar,
  stageGroups,
  tabsFor,
  workingStage,
  KIND_TABS,
  kindTabFromParam,
  recentlyMoved,
  runningOnKind,
  stageRows,
  startsOf,
  UNCLASSIFIED_KEY,
  workMap,
  type BoardColumnLike,
  type ProcessWithStarts,
  type StageOptionLike,
} from "./model";

const OPTIONS: StageOptionLike[] = [
  { key: "new", label: "New", category: "open", tone: "neutral" },
  { key: "qualified", label: "Qualified", category: "active", tone: "info" },
  { key: "won", label: "Won", category: "done", tone: "success" },
];

const item = (id: string, status: string, since: string) => ({
  id,
  name: id,
  status,
  since,
});

const COLUMNS: BoardColumnLike[] = [
  { key: "new", count: 4, items: [item("a", "new", "2026-12-01T00:00:00Z")] },
  {
    key: "qualified",
    count: 2,
    items: [
      item("b", "qualified", "2026-12-20T00:00:00Z"),
      item("c", "qualified", "2026-12-10T00:00:00Z"),
    ],
  },
  { key: UNCLASSIFIED_KEY, count: 1, items: [] },
];

describe("tabs", () => {
  it("has three tabs, Home first, and defaults to Home", () => {
    expect(KIND_TABS).toEqual(["home", "records", "work"]);
    expect(kindTabFromParam(null)).toBe("home");
    expect(kindTabFromParam("nope")).toBe("home");
    expect(kindTabFromParam("work")).toBe("work");
    // There is no Settings tab: an old link lands on Home.
    expect(kindTabFromParam("settings")).toBe("home");
  });
});

describe("stageRows", () => {
  it("follows the declared order, counts 0 for a stage the board omits", () => {
    const rows = stageRows(OPTIONS, COLUMNS);
    expect(rows.map((r) => [r.key, r.count])).toEqual([
      ["new", 4],
      ["qualified", 2],
      ["won", 0],
      [UNCLASSIFIED_KEY, 1],
    ]);
  });
  it("never draws an unclassified stage that is empty", () => {
    const rows = stageRows(OPTIONS, [
      { key: UNCLASSIFIED_KEY, count: 0, items: [] },
    ]);
    expect(rows.map((r) => r.key)).toEqual(["new", "qualified", "won"]);
  });
  it("an unread board is unmeasured (null), not 0", () => {
    expect(stageRows(OPTIONS, null).map((r) => r.count)).toEqual([
      null,
      null,
      null,
    ]);
  });
});

describe("recentlyMoved", () => {
  it("is newest first and capped", () => {
    expect(recentlyMoved(COLUMNS, 2).map((r) => r.id)).toEqual(["b", "c"]);
  });
  it("is empty when the board is unread", () => {
    expect(recentlyMoved(null, 5)).toEqual([]);
  });
});

describe("runningOnKind", () => {
  const w = (live: boolean, asksYou = false) => ({
    sessionId: "s",
    live,
    asksYou,
  });
  it("keeps only this kind's records with open work", () => {
    const r = runningOnKind(
      [
        { entityId: "1", title: "x", profileSlug: "lead", work: [w(true)] },
        {
          entityId: "2",
          title: "y",
          profileSlug: "lead",
          work: [w(false, true), w(true)],
        },
        { entityId: "3", title: "z", profileSlug: "deal", work: [w(true)] },
        { entityId: "4", title: "q", profileSlug: "lead", work: [] },
      ],
      "lead"
    );
    expect(r.records.map((x) => x.entityId)).toEqual(["1", "2"]);
    expect(r).toMatchObject({ sessions: 3, live: 2, asksYou: 1 });
  });
});

describe("startsOf", () => {
  it("reads created and enters_status, leaves the rest", () => {
    expect(
      startsOf({
        activators: [
          { on: "created" },
          { on: "enters_status", statusProperty: "status", status: "won" },
          { on: "schedule", cron: "0 9 * * *" },
          { on: "enters_status" },
        ],
      })
    ).toEqual([{ on: "created" }, { on: "enters_status", status: "won" }]);
  });
  it("is empty for a playbook with none", () => {
    expect(startsOf(null)).toEqual([]);
    expect(startsOf({ profileSlug: "lead" })).toEqual([]);
  });
});

describe("workMap", () => {
  const stages = stageRows(OPTIONS, COLUMNS);
  const p = (
    id: string,
    starts: ProcessWithStarts["starts"]
  ): ProcessWithStarts => ({ id, name: id, status: "active", starts });

  it("places each process on the stage it starts at", () => {
    const m = workMap(stages, [
      p("qualify", [{ on: "enters_status", status: "new" }]),
      p("greet", [{ on: "created" }]),
      p("celebrate", [{ on: "enters_status", status: "won" }]),
    ]);
    expect(m.onCreate.map((x) => x.id)).toEqual(["greet"]);
    expect(
      m.stages.map((s) => [s.stage.key, s.starting.map((x) => x.id)])
    ).toEqual([
      ["new", ["qualify"]],
      ["qualified", []],
      ["won", ["celebrate"]],
      [UNCLASSIFIED_KEY, []],
    ]);
  });
  it("separates by hand, orphaned and unread: never one for another", () => {
    const m = workMap(stages, [
      p("manual", []),
      p("old", [{ on: "enters_status", status: "gone" }]),
      p("failed", null),
    ]);
    expect(m.others.map((x) => x.id)).toEqual(["manual"]);
    expect(m.orphaned.map((x) => x.id)).toEqual(["old"]);
    expect(m.unread.map((x) => x.id)).toEqual(["failed"]);
    expect(m.stages.every((s) => s.starting.length === 0)).toBe(true);
  });
});

describe("homeEmptyState", () => {
  it("invites when there is no record, explains a role, waits when unread", () => {
    expect(homeEmptyState(false, 0)).toBe("no-records");
    expect(homeEmptyState(false, 3)).toBeNull();
    expect(homeEmptyState(false, null)).toBeNull();
    expect(homeEmptyState(true, 0)).toBe("role");
  });
});

const row = (
  key: string,
  category: string,
  count: number | null,
  tone = "neutral"
) => ({ key, label: key, tone, category, count });

describe("the page's state and its tabs (concept §3, §4)", () => {
  it("a role, an empty kind and a kind at work are told apart by facts", () => {
    expect(kindShape(true, 111)).toBe("role");
    expect(kindShape(false, 0)).toBe("empty");
    expect(kindShape(false, 3120)).toBe("busy");
    // Unread is not empty: the page does not claim "no records" it never read.
    expect(kindShape(false, null)).toBe("busy");
  });

  it("a brand-new empty kind has NO tabs; the others have Home, Records, Work", () => {
    expect(tabsFor("empty")).toEqual([]);
    expect(tabsFor("busy")).toEqual(["home", "records", "work"]);
    expect(tabsFor("role")).toEqual(["home", "records", "work"]);
  });
});

describe("where they stand, from the declared stages", () => {
  const stages = [
    row("open", "open", 2303),
    row("fixing", "active", 50, "info"),
    row("fixed", "done", 503, "success"),
    row("verified", "done", 16, "success"),
    row("superseded", "lost", 243),
    row("retracted", "lost", 5),
    row("wontfix", "lost", 0),
    row("provisional", "open", 0),
  ];

  it("lists stages in lifecycle order, ended ones apart, empty ones named not drawn", () => {
    const g = stageGroups(stages);
    expect(g.live.map((r) => r.key)).toEqual([
      "open",
      "fixing",
      "fixed",
      "verified",
    ]);
    expect(g.ended.map((r) => r.key)).toEqual(["superseded", "retracted"]);
    expect(g.none.map((r) => r.key)).toEqual(["wontfix", "provisional"]);
    expect(g.total).toBe(3120);
  });

  it("the finish line is the LAST declared done stage, never a hard-coded status", () => {
    expect(stageGroups(stages).finish?.key).toBe("verified");
    // Another kind, another vocabulary: the same rule, no slug.
    expect(
      stageGroups([row("new", "open", 1), row("won", "done", 2)]).finish?.key
    ).toBe("won");
    expect(stageGroups([row("a", "open", 1)]).finish).toBeNull();
  });

  it("a stage the board did not answer for is unmeasured, never 0 or none", () => {
    const g = stageGroups([row("open", "open", 4), row("won", "done", null)]);
    expect(g.unmeasured).toBe(1);
    expect(g.none).toEqual([]);
    expect(g.total).toBe(4);
  });

  it("the bar's shares come from the counts and sum to the whole", () => {
    const bar = stageBar(stageGroups(stages));
    expect(bar.map((b) => b.key)).toEqual([
      "open",
      "fixing",
      "fixed",
      "verified",
      "superseded",
      "retracted",
    ]);
    expect(bar.reduce((n, b) => n + b.share, 0)).toBeCloseTo(100, 5);
    expect(stageBar(stageGroups([row("a", "open", 0)]))).toEqual([]);
  });

  it("the working card is named by the first active stage that holds records", () => {
    expect(workingStage(stages)?.key).toBe("fixing");
    expect(workingStage([row("fixing", "active", 0)])).toBeNull();
    expect(workingStage([row("open", "open", 9)])).toBeNull();
  });
});

describe("the one filled button, per state (concept §5)", () => {
  const ready = { read: "ready" as const, asksYou: 0 };
  it("a kind with records and nothing waiting is made; a role is worn", () => {
    expect(nextMove({ ...ready, shape: "busy" })).toEqual({ kind: "new" });
    expect(nextMove({ ...ready, shape: "empty" })).toEqual({ kind: "new" });
    expect(nextMove({ ...ready, shape: "role" })).toEqual({ kind: "mark" });
  });
  it("something waiting on you leads, except for a role", () => {
    expect(nextMove({ ...ready, shape: "busy", asksYou: 3 })).toEqual({
      kind: "waiting",
      n: 3,
    });
    expect(nextMove({ ...ready, shape: "role", asksYou: 3 })).toEqual({
      kind: "mark",
    });
  });
  it("loading, failed and an open start edit leave no filled button", () => {
    expect(nextMove({ ...ready, read: "loading", shape: "busy" })).toEqual({
      kind: "none",
    });
    expect(nextMove({ ...ready, read: "failed", shape: "busy" })).toEqual({
      kind: "none",
    });
    expect(nextMove({ ...ready, shape: "busy", editing: true })).toEqual({
      kind: "none",
    });
  });
});

describe("what a record holds", () => {
  const f = (slug: string, required = false) => ({
    slug,
    label: slug,
    type: "text",
    required,
  });
  it("the needed fields come first, five show, the rest sit behind 'N more'", () => {
    const all = [
      f("a"),
      f("b"),
      f("c", true),
      f("d"),
      f("e", true),
      f("g"),
      f("h"),
    ];
    const held = fieldsHeld(all, 5);
    expect(held.shown.map((x) => x.slug)).toEqual(["c", "e", "a", "b", "d"]);
    expect(held.more.map((x) => x.slug)).toEqual(["g", "h"]);
  });
  it("a kind with few fields has nothing behind a disclosure", () => {
    expect(fieldsHeld([f("a")], 5).more).toEqual([]);
  });
});

describe("the empty kind's nearest process", () => {
  it("prefers an active process, else the first, else none", () => {
    const p = (id: string, status: string) => ({ id, name: id, status });
    expect(nearestProcess([p("a", "draft"), p("b", "active")])?.id).toBe("b");
    expect(nearestProcess([p("a", "draft")])?.id).toBe("a");
    expect(nearestProcess([])).toBeNull();
  });
});

describe("the Records board", () => {
  const stages = [
    { key: "open", label: "Open", tone: "neutral", category: "todo", count: 2 },
    { key: "done", label: "Done", tone: "success", category: "done", count: 1 },
  ];
  it("groups under declared stages in order and keeps empty ones", () => {
    const cols = recordsBoard(stages, [
      { id: "1", status: "done" },
      { id: "2", status: "open" },
    ]);
    expect(cols.map((c) => [c.stage.key, c.items.length])).toEqual([
      ["open", 1],
      ["done", 1],
    ]);
  });
  it("never drops a record on no declared stage", () => {
    const cols = recordsBoard(stages, [
      { id: "1", status: "gone" },
      { id: "2", status: null },
    ]);
    expect(cols.at(-1)?.stage.key).toBe(UNCLASSIFIED_KEY);
    expect(cols.at(-1)?.items).toHaveLength(2);
  });
});
