/**
 * What a space's home draws (`homePlan`), decided from the pod's one read.
 * Each case rules out a wrong draw: a failed read folded into "nothing
 * declared", a start page that is not a cell hosted with a project picker it
 * cannot honour, a declared cell lost to the derived fallback, a picked
 * project that is not the space's.
 */
import { describe, expect, it } from "vitest";
import {
  homePlan,
  pickedProject,
  projectStartPlaybooks,
  type SpaceHome,
} from "./model";

const home = (over: Partial<SpaceHome> = {}): SpaceHome => ({
  workspaceId: "w1",
  startPage: null,
  startPageUnavailable: null,
  fallback: null,
  projects: [],
  projectsOmitted: 0,
  projectsUnavailable: null,
  ...over,
});
const read = (data: SpaceHome | undefined, error?: string) => ({
  isLoading: false,
  error: error ? { message: error } : null,
  data,
});

describe("homePlan", () => {
  it("loading is its own state", () => {
    expect(homePlan({ isLoading: true, error: null, data: undefined })).toEqual(
      { state: "loading" }
    );
  });

  it("a failed read is failed with its message, never 'nothing declared'", () => {
    expect(homePlan(read(undefined, "boom"))).toEqual({
      state: "failed",
      error: "boom",
    });
    // Data absent without an error is not an empty home either.
    expect(homePlan(read(undefined)).state).toBe("failed");
  });

  it("a declared cell is hosted, whatever the contract would derive", () => {
    const plan = homePlan(
      read(
        home({
          startPage: {
            body: "cell",
            cellKey: "cell:brand:home",
            title: "Brand system",
            openUrl: "/open/cell/x",
          },
          fallback: { status: "derived", kind: "deal", noun: "Deal" },
        })
      )
    );
    expect(plan).toEqual({
      state: "cell",
      cellKey: "cell:brand:home",
      title: "Brand system",
    });
  });

  it("a start page that is not a cell keeps its door (no project filter can reach it)", () => {
    expect(
      homePlan(
        read(
          home({
            startPage: {
              body: "app",
              title: "CRM",
              openUrl: "https://crm.example",
            },
          })
        )
      )
    ).toEqual({ state: "door", title: "CRM", openUrl: "https://crm.example" });
  });

  it("no start page: the main thing the contract derives", () => {
    expect(
      homePlan(
        read(
          home({ fallback: { status: "derived", kind: "deal", noun: "Deal" } })
        )
      )
    ).toEqual({ state: "derived", noun: "Deal", kind: "deal" });
  });

  it("no main thing, or an unreadable contract or store: the map with the reason", () => {
    expect(homePlan(read(home({ fallback: { status: "none" } })))).toEqual({
      state: "map",
      reason: "no-main",
    });
    expect(
      homePlan(read(home({ fallback: { status: "unavailable", error: "x" } })))
    ).toEqual({ state: "map", reason: "unreadable" });
    // The start-page store failing is not "declares nothing".
    expect(
      homePlan(read(home({ startPageUnavailable: "store failed" })))
    ).toEqual({ state: "map", reason: "unreadable" });
  });
});

describe("pickedProject", () => {
  const projects = [{ id: "p1" }, { id: "p2" }];
  it("keeps a project of the list, else the whole space", () => {
    expect(pickedProject("p2", projects)).toBe("p2");
    expect(pickedProject("elsewhere", projects)).toBeNull();
    expect(pickedProject(null, projects)).toBeNull();
    expect(pickedProject(undefined, [])).toBeNull();
  });
});

describe("projectStartPlaybooks", () => {
  const rows = [
    { id: "a", name: "A", scope: "project" },
    { id: "b", name: "B", scope: "session" },
    { id: "c", name: "C", scope: null },
    { id: "d", name: "D", scope: "project" },
    { id: "e", name: "E", scope: "project" },
    { id: "f", name: "F", scope: "project" },
  ];
  it("only project-scoped playbooks fit; the overflow is counted", () => {
    const { fits, more } = projectStartPlaybooks(rows, 2);
    expect(fits.map((p) => p.id)).toEqual(["a", "d"]);
    expect(more).toBe(2);
  });
  it("none fitting is none, never a guessed pick", () => {
    expect(projectStartPlaybooks([rows[1]!, rows[2]!])).toEqual({
      fits: [],
      more: 0,
    });
  });
});
