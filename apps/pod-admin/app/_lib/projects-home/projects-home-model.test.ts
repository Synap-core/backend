import { describe, expect, it } from "vitest";

import type { DiagnoseSection } from "../../(admin)/home/_lib/needs-you";
import type { ProjectCardLike } from "../../(admin)/projects/_lib/projects-grid-model";
import {
  agentsAtWork,
  HOME_AGENTS_CAP,
  PILL_RESULTS_CAP,
  pillMove,
  pillRows,
  PROJECT_COUNT_WINDOW,
  PROJECT_ROW_CAP,
  projectRow,
  rowCandidates,
  sectionRead,
  stuckLine,
  workByAgent,
  type MovingLike,
  type ProjectCountLike,
  type RosterAgentLike,
} from "./projects-home-model";

function project(id: string, over: Partial<ProjectCardLike> = {}) {
  return {
    id,
    name: `Project ${id}`,
    description: null,
    status: "active",
    phase: null,
    colorSlot: null,
    icon: null,
    sample: false,
    targetDate: null,
    mainGoal: null,
    openGoalCount: 0,
    goalCount: 0,
    usedWorkspaces: [],
    ...over,
  } satisfies ProjectCardLike;
}

function counted(projectId: string, needsYou: number, truncated = false) {
  return {
    projectId,
    status: "ok",
    count: { needsYou, truncated },
  } satisfies ProjectCountLike;
}

function agent(id: string, over: Partial<RosterAgentLike> = {}) {
  return {
    agentUserId: id,
    name: `Agent ${id}`,
    duty: null,
    computer: null,
    lastSeenOn: null,
    live: false,
    paused: false,
    ...over,
  } satisfies RosterAgentLike;
}

const ids = (row: { cards: Array<{ project: { id: string } }> }) =>
  row.cards.map((c) => c.project.id);

describe("sectionRead: empty and failed are different facts", () => {
  it("is loading until the read answers", () => {
    expect(sectionRead({ data: undefined, isError: false })).toBe("loading");
  });

  it("is failed when the read never answered, never ready-and-empty", () => {
    expect(sectionRead({ data: undefined, isError: true })).toBe("failed");
  });

  it("is ready on an empty answer", () => {
    expect(sectionRead({ data: [], isError: false })).toBe("ready");
  });

  it("keeps the rows already read when a refresh failed", () => {
    expect(sectionRead({ data: [1], isError: true })).toBe("ready");
  });
});

describe("the projects row", () => {
  it("puts the projects that need the person first, the others in the read's order", () => {
    const row = projectRow(
      [project("a"), project("b"), project("c"), project("d")],
      [counted("a", 0), counted("b", 2), counted("c", 0), counted("d", 1)]
    );
    expect(ids(row)).toEqual(["b", "d", "a", "c"]);
  });

  it("leaves archived projects out of the row and of the total", () => {
    const row = projectRow(
      [project("a"), project("z", { status: "archived" }), project("b")],
      [counted("a", 0), counted("b", 0)]
    );
    expect(ids(row)).toEqual(["a", "b"]);
    expect(row.total).toBe(2);
  });

  it("caps the cards and still counts every live project", () => {
    const many = Array.from({ length: PROJECT_ROW_CAP + 5 }, (_, i) =>
      project(`p${i}`)
    );
    const row = projectRow(many, undefined);
    expect(row.cards).toHaveLength(PROJECT_ROW_CAP);
    expect(row.total).toBe(PROJECT_ROW_CAP + 5);
  });

  it("asks the count for one bounded list of live projects: the count window", () => {
    const many = [
      project("gone", { status: "archived" }),
      ...Array.from({ length: PROJECT_COUNT_WINDOW + 5 }, (_, i) =>
        project(`p${i}`)
      ),
    ];
    const asked = rowCandidates(many).map((p) => p.id);
    expect(asked).toHaveLength(PROJECT_COUNT_WINDOW);
    expect(asked).not.toContain("gone");
    expect(asked.slice(0, PROJECT_ROW_CAP)).toEqual(
      ids(projectRow(many, undefined))
    );
  });

  it("a project that needs the person reaches the row from beyond the newest cards", () => {
    const many = Array.from({ length: PROJECT_ROW_CAP + 5 }, (_, i) =>
      project(`p${i}`)
    );
    const late = `p${PROJECT_ROW_CAP + 3}`;
    const row = projectRow(
      many,
      many.map((p) => counted(p.id, p.id === late ? 2 : 0))
    );
    expect(row.cards).toHaveLength(PROJECT_ROW_CAP);
    expect(ids(row)[0]).toBe(late);
    expect(ids(row).slice(1)).toEqual(
      many.slice(0, PROJECT_ROW_CAP - 1).map((p) => p.id)
    );
  });

  it("a count the pod could not give is unavailable, never zero", () => {
    const row = projectRow(
      [project("a"), project("b")],
      [counted("a", 3), { projectId: "b", status: "unavailable" }]
    );
    expect(row.cards.map((c) => c.needs)).toEqual([
      { state: "counted", count: 3, floor: false },
      { state: "unavailable" },
    ]);
    expect(row.needsFailed).toBe(true);
  });

  it("a failed count read marks every card unavailable and keeps the cards", () => {
    const row = projectRow([project("a"), project("b")], "failed");
    expect(ids(row)).toEqual(["a", "b"]);
    expect(row.cards.every((c) => c.needs.state === "unavailable")).toBe(true);
    expect(row.needsFailed).toBe(true);
  });

  it("a count still in flight is pending: no failure is said", () => {
    const row = projectRow([project("a")], undefined);
    expect(row.cards[0]!.needs).toEqual({ state: "pending" });
    expect(row.needsFailed).toBe(false);
  });

  it("carries the pod's floor mark", () => {
    const row = projectRow([project("a")], [counted("a", 50, true)]);
    expect(row.cards[0]!.needs).toEqual({
      state: "counted",
      count: 50,
      floor: true,
    });
  });

  it("no project is an empty row, with nothing failed", () => {
    expect(projectRow([], undefined)).toEqual({
      cards: [],
      total: 0,
      needsFailed: false,
    });
  });
});

describe("agents at work", () => {
  const moving = (
    lines: Array<{ label: string; actor?: string; live?: boolean }>,
    unattached: MovingLike["unattached"] = []
  ): MovingLike => ({
    items: lines.map((l) => ({
      work: [{ label: l.label, actor: l.actor, live: l.live ?? false }],
    })),
    unattached,
  });

  it("gives a line to the one agent that holds its name", () => {
    const roster = [agent("1", { name: "Scout" }), agent("2", { name: "Ada" })];
    expect(
      workByAgent(roster, moving([{ label: "Write the brief", actor: "Ada" }]))
    ).toEqual(new Map([["2", "Write the brief"]]));
  });

  it("gives a line to nobody when two agents hold the name", () => {
    const roster = [
      agent("1", { name: "Claude Code" }),
      agent("2", { name: "Claude Code" }),
    ];
    expect(
      workByAgent(roster, moving([{ label: "Fix it", actor: "Claude Code" }]))
        .size
    ).toBe(0);
  });

  it("prefers a live line, and reads the work on no thing too", () => {
    const roster = [agent("1", { name: "Ada" }), agent("2", { name: "Bo" })];
    const work = workByAgent(
      roster,
      moving(
        [
          { label: "Idle one", actor: "Ada" },
          { label: "Live one", actor: "Ada", live: true },
        ],
        [{ label: "Loose work", actor: "Bo", live: false }]
      )
    );
    expect(work.get("1")).toBe("Live one");
    expect(work.get("2")).toBe("Loose work");
  });

  it("orders working agents first, then live ones, and caps the rows", () => {
    const roster = [
      agent("idle"),
      agent("live", { live: true }),
      agent("working", { name: "Ada" }),
      agent("working-live", { name: "Bo", live: true }),
      agent("idle-2"),
    ];
    const out = agentsAtWork(
      roster,
      moving([
        { label: "A", actor: "Ada" },
        { label: "B", actor: "Bo" },
      ])
    );
    expect(out.rows.map((r) => r.id)).toEqual([
      "working-live",
      "working",
      "live",
    ]);
    expect(out.rows).toHaveLength(HOME_AGENTS_CAP);
    expect(out.total).toBe(5);
    expect(out.live).toBe(2);
  });

  it("still draws the agents when what they are on could not be read", () => {
    const out = agentsAtWork([agent("1", { live: true })], null);
    expect(out.rows).toHaveLength(1);
    expect(out.rows[0]!.doing).toBeNull();
  });

  it("says where it runs, else where it was last seen, and its duty", () => {
    const out = agentsAtWork(
      [
        agent("1", {
          computer: { name: "devbox" },
          lastSeenOn: "MacBook",
          duty: { label: "CRM keeper", sentence: "Keeps the CRM up to date." },
        }),
        agent("2", { lastSeenOn: "MacBook" }),
        agent("3", { paused: true, live: true }),
      ],
      undefined
    );
    const byId = new Map(out.rows.map((r) => [r.id, r]));
    expect(byId.get("1")).toMatchObject({
      where: { kind: "on", name: "devbox" },
      duty: "CRM keeper",
      dutySentence: "Keeps the CRM up to date.",
    });
    expect(byId.get("2")).toMatchObject({
      where: { kind: "lastSeenOn", name: "MacBook" },
      duty: null,
    });
    // A paused agent is not counted live, whatever its runner says.
    expect(byId.get("3")!.state).toBe("paused");
    expect(out.live).toBe(0);
  });
});

describe("the one stuck line", () => {
  const section = (
    key: string,
    status: DiagnoseSection["status"],
    detail: Record<string, unknown> = {}
  ): DiagnoseSection => ({ key, status, headline: `${key} headline`, detail });
  const stuckRuns = section("stuck_runs", "attention", {
    count: 3,
    thresholdHours: 24,
  });
  const failedFlows = section("failed_flows", "degraded", {
    failingFlows: 2,
    windowDays: 7,
  });

  it("is absent when no stuck-work check needs a look", () => {
    expect(
      stuckLine(
        [
          section("stuck_runs", "ok"),
          section("failed_flows", "ok"),
          // The pod's own checks never make this line: they are the Pod page's.
          section("resources", "degraded"),
          section("schema_hygiene", "attention"),
        ],
        "admin"
      )
    ).toBeNull();
  });

  it("says the stuck runs in the health band's own words", () => {
    expect(stuckLine([stuckRuns], "admin")).toMatchObject({
      tone: "attention",
      headline: "3 runs still going after 24h",
      more: 0,
    });
  });

  it("leads with the worst and counts the other", () => {
    const line = stuckLine([stuckRuns, failedFlows], "admin");
    expect(line).toMatchObject({
      tone: "degraded",
      headline: "2 flows failing in the last 7 days",
      more: 1,
    });
  });

  it("is not offered to a member, who cannot open where it is fixed", () => {
    expect(stuckLine([stuckRuns, failedFlows], "member")).toBeNull();
  });
});

describe("the pill's rows", () => {
  it("draws the first rows and says when the bar holds more", () => {
    const results = Array.from({ length: PILL_RESULTS_CAP + 2 }, (_, i) => i);
    expect(pillRows(results)).toEqual({
      shown: results.slice(0, PILL_RESULTS_CAP),
      more: true,
    });
  });

  it("offers no more when every result is drawn", () => {
    expect(pillRows([1, 2])).toEqual({ shown: [1, 2], more: false });
    expect(pillRows([])).toEqual({ shown: [], more: false });
  });

  it("moves the highlight inside the rows drawn", () => {
    expect(pillMove(0, "ArrowDown", 3)).toBe(1);
    expect(pillMove(2, "ArrowDown", 3)).toBe(2);
    expect(pillMove(0, "ArrowUp", 3)).toBe(0);
    expect(pillMove(1, "ArrowUp", 3)).toBe(0);
    expect(pillMove(4, "ArrowDown", 0)).toBe(0);
  });
});
