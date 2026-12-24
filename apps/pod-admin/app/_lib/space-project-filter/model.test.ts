/**
 * The project filter of a space's Home (pure): the menu lists the projects
 * homed in or used by THIS space, the URL names one of them, the filter
 * applies to a cell Home on the Home tab only, and a failed read is an error
 * with Try again, never an empty list.
 */
import { describe, expect, it, vi } from "vitest";
import {
  PROJECT_PARAM,
  filterApplies,
  projectsRead,
  selectedProject,
  spaceProjects,
  withProjectParam,
  type ProjectRow,
} from "./model";

const SPACE = "22222222-2222-4222-8222-222222222222";
const OTHER = "99999999-9999-4999-8999-999999999999";

const rows: ProjectRow[] = [
  { id: "p-homed", name: "Launch", workspaceId: SPACE, usedWorkspaceIds: [] },
  {
    id: "p-used",
    name: "Brand refresh",
    workspaceId: OTHER,
    usedWorkspaceIds: [SPACE],
  },
  {
    id: "p-elsewhere",
    name: "Elsewhere",
    workspaceId: OTHER,
    usedWorkspaceIds: [OTHER],
  },
  { id: "p-none", name: "Personal", workspaceId: null, usedWorkspaceIds: [] },
  { id: "p-archived", name: "Old", workspaceId: SPACE, status: "archived" },
  { id: "p-noindex", name: "Late", workspaceId: SPACE },
];

describe("spaceProjects", () => {
  it("lists the projects homed in or used by the space, by name", () => {
    expect(spaceProjects(rows, SPACE).map((p) => p.id)).toEqual([
      "p-used",
      "p-noindex",
      "p-homed",
    ]);
  });

  it("leaves out a project of another space, a personal one and an archived one", () => {
    const ids = spaceProjects(rows, SPACE).map((p) => p.id);
    expect(ids).not.toContain("p-elsewhere");
    expect(ids).not.toContain("p-none");
    expect(ids).not.toContain("p-archived");
  });

  it("names a nameless project by its id, never a blank row", () => {
    expect(
      spaceProjects([{ id: "p-1", name: " ", workspaceId: SPACE }], SPACE)
    ).toEqual([{ id: "p-1", name: "p-1" }]);
  });
});

describe("the URL state (?project=)", () => {
  const list = spaceProjects(rows, SPACE);

  it("names a project of the list", () => {
    expect(selectedProject("p-used", list)?.name).toBe("Brand refresh");
  });

  it("an id the space does not list is no filter (a stale link)", () => {
    expect(selectedProject("p-elsewhere", list)).toBeNull();
    expect(selectedProject("", list)).toBeNull();
    expect(selectedProject(null, list)).toBeNull();
  });

  it("sets and clears the param, leaving the others", () => {
    const params = new URLSearchParams("tab=home&layer=data");
    withProjectParam(params, "p-used");
    expect(params.get(PROJECT_PARAM)).toBe("p-used");
    expect(params.get("layer")).toBe("data");
    withProjectParam(params, null);
    expect(params.has(PROJECT_PARAM)).toBe(false);
    expect(params.toString()).toBe("tab=home&layer=data");
  });
});

describe("filterApplies", () => {
  it("only a cell Home on the Home tab can be narrowed", () => {
    expect(filterApplies("home", "cell")).toBe(true);
    for (const state of [
      "surface",
      "unbound",
      "undrawable",
      "loading",
      "failed",
    ]) {
      expect(filterApplies("home", state)).toBe(false);
    }
    expect(filterApplies("members", "cell")).toBe(false);
  });
});

describe("projectsRead: empty and failed are different facts", () => {
  const base = { isLoading: false, isError: false, refetch: vi.fn() };

  it("a failed read is failed, with Try again that reads again", () => {
    const refetch = vi.fn();
    const read = projectsRead(
      { ...base, isError: true, data: undefined, refetch },
      SPACE
    );
    expect(read.state).toBe("failed");
    if (read.state === "failed") read.retry();
    expect(refetch).toHaveBeenCalledTimes(1);
  });

  it("a failure after earlier data is still failed, never the old list as if fresh", () => {
    const read = projectsRead(
      { ...base, isError: true, data: { items: rows } },
      SPACE
    );
    expect(read.state).toBe("failed");
  });

  it("an answered read with no project of the space is ready and empty", () => {
    expect(projectsRead({ ...base, data: { items: [] } }, SPACE)).toEqual({
      state: "ready",
      projects: [],
    });
  });

  it("an unanswered read is loading", () => {
    expect(projectsRead({ ...base, isLoading: true }, SPACE).state).toBe(
      "loading"
    );
  });
});
