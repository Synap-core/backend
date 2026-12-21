import { describe, expect, it } from "vitest";
import {
  homeEmptyState,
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
} from "./kind-home-model";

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
  it("has four tabs, Home first, and defaults to Home", () => {
    expect(KIND_TABS).toEqual(["home", "records", "work", "settings"]);
    expect(kindTabFromParam(null)).toBe("home");
    expect(kindTabFromParam("nope")).toBe("home");
    expect(kindTabFromParam("work")).toBe("work");
    expect(kindTabFromParam("settings")).toBe("settings");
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
