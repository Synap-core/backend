import { describe, expect, it } from "vitest";
import { catalogProblems } from "@synap-core/types/i18n";
import { en, fr } from "./copy";
import {
  filterProjects,
  goalProgress,
  pillarsMark,
  projectStatusOf,
  projectStatusValues,
  type ProjectCardLike,
} from "./projects-grid-model";

function project(
  id: string,
  over: Partial<ProjectCardLike> = {}
): ProjectCardLike {
  return {
    id,
    name: id,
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
  };
}

// Newest first, as `projects.adminList` answers.
const ALL = [
  project("launch", { goalCount: 5, openGoalCount: 3 }),
  project("old", { status: "archived" }),
  project("site", { status: "completed", goalCount: 2, openGoalCount: 0 }),
  project("content"),
];

describe("the Projects grid filter", () => {
  it("shows every project but the archived ones under All", () => {
    expect(filterProjects(ALL, null).map((p) => p.id)).toEqual([
      "launch",
      "site",
      "content",
    ]);
    expect(filterProjects(ALL, "archived").map((p) => p.id)).toEqual(["old"]);
  });

  it("offers the statuses the projects hold, from the data, with their counts", () => {
    expect(projectStatusValues(ALL)).toEqual({
      all: 3,
      values: [
        { status: "active", count: 2 },
        { status: "archived", count: 1 },
        { status: "completed", count: 1 },
      ],
    });
    expect(projectStatusValues([])).toEqual({ all: 0, values: [] });
  });

  it("keeps a status from the URL only when some project holds it", () => {
    expect(projectStatusOf("completed", ALL)).toBe("completed");
    expect(projectStatusOf("paused", ALL)).toBeNull();
    expect(projectStatusOf(null, ALL)).toBeNull();
  });
});

describe("a project card's progress", () => {
  it("is the share of goals no longer live", () => {
    expect(goalProgress(ALL[0]!)).toEqual({ closed: 2, total: 5, value: 0.4 });
    expect(goalProgress(ALL[2]!)).toEqual({ closed: 2, total: 2, value: 1 });
  });

  it("draws no bar for a project with no goal, never a bar at 0", () => {
    expect(goalProgress(ALL[3]!)).toBeNull();
  });
});

describe("the Projects grid's words", () => {
  it("translates every English key, with the same arguments", () => {
    expect(catalogProblems({ en, fr })).toEqual([]);
  });
});

describe("what a card says about its pillars", () => {
  it("counts the pillars moving out of those the project has", () => {
    expect(pillarsMark({ pillarsMoving: 2, pillarsTotal: 3 })).toEqual({
      state: "counted",
      moving: 2,
      total: 3,
    });
    expect(pillarsMark({ pillarsMoving: 0, pillarsTotal: 2 })).toEqual({
      state: "counted",
      moving: 0,
      total: 2,
    });
  });

  it("a failed read is failed, never zero pillars moving", () => {
    expect(pillarsMark({ status: "unavailable" })).toEqual({ state: "failed" });
  });

  it("a project with no pillar, or a pod that sends no health, says nothing", () => {
    expect(pillarsMark({ pillarsMoving: 0, pillarsTotal: 0 })).toEqual({
      state: "omit",
    });
    expect(pillarsMark(undefined)).toEqual({ state: "omit" });
  });
});
