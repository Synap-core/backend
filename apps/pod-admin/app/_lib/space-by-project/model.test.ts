/**
 * The projects a space's page offers (pure): those homed in or used by THIS
 * space; a failed read is an error with Try again, never an empty list.
 */
import { describe, expect, it, vi } from "vitest";
import { projectsRead, spaceProjects, type ProjectRow } from "./model";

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
