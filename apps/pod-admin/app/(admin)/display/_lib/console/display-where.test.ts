/**
 * Where Display's items live (founder, 15 Dec 2026): the ONE rule every
 * Display page, read and count reads. The scope Display was opened in
 * (`?scope=`) bounds; the Space chip (`?space=`) narrows inside it.
 */
import { describe, expect, it } from "vitest";
import {
  displayScopeOf,
  displayWhere,
  scopeWhere,
  spaceChipOptions,
  spaceChipShown,
  whereInput,
  whereMatches,
  whereState,
} from "./display-where";

const A = "aaaaaaaa-0000-4000-8000-000000000001";
const B = "bbbbbbbb-0000-4000-8000-000000000002";
const C = "cccccccc-0000-4000-8000-000000000003";
const P = "dddddddd-0000-4000-8000-000000000004";

describe("the scope Display was opened in", () => {
  it("is read from ?scope= by the console's one reader", () => {
    expect(displayScopeOf({ scope: `workspace:${A}` })).toEqual({
      kind: "workspace",
      id: A,
    });
    expect(displayScopeOf({ scope: `project:${P}` })).toEqual({
      kind: "project",
      id: P,
    });
    expect(displayScopeOf({})).toBeNull();
    expect(displayScopeOf({ scope: "team:x" })).toBeNull();
    // A bare ?space= is a filter, never a scope.
    expect(displayScopeOf({ space: A })).toBeNull();
  });
});

describe("where the items live", () => {
  const space = { kind: "workspace" as const, id: A };
  const project = { kind: "project" as const, id: P };

  it("in a space: that space, whatever the chip says", () => {
    expect(displayWhere(space, null)).toEqual({ kind: "space", id: A });
    expect(displayWhere(space, B)).toEqual({ kind: "space", id: A });
    expect(displayWhere(space, "pod")).toEqual({ kind: "space", id: A });
    expect(spaceChipShown(space)).toBe(false);
  });

  it("in a project: its spaces; the chip narrows to one of them, another space is no filter", () => {
    expect(displayWhere(project, null, [A, B])).toEqual({
      kind: "project",
      id: P,
      spaces: [A, B],
    });
    expect(displayWhere(project, B, [A, B])).toEqual({ kind: "space", id: B });
    expect(displayWhere(project, C, [A, B])).toEqual({
      kind: "project",
      id: P,
      spaces: [A, B],
    });
    expect(displayWhere(project, "pod", [A, B]).kind).toBe("project");
    // Not read yet: still the project, its state said.
    expect(whereState(displayWhere(project, B, "loading"))).toBe("loading");
    expect(whereState(displayWhere(project, null, "failed"))).toBe("failed");
    expect(spaceChipShown(project)).toBe(true);
  });

  it("on the whole pod: the chip as it always was", () => {
    expect(displayWhere(null, null)).toEqual({ kind: "all" });
    expect(displayWhere(null, "pod")).toEqual({ kind: "pod-wide" });
    expect(displayWhere(null, A)).toEqual({ kind: "space", id: A });
    expect(spaceChipShown(null)).toBe(true);
  });

  it("the counts read the scope alone, never the chip", () => {
    expect(scopeWhere(null)).toEqual({ kind: "all" });
    expect(scopeWhere(space)).toEqual({ kind: "space", id: A });
    expect(scopeWhere(project, [A])).toEqual({
      kind: "project",
      id: P,
      spaces: [A],
    });
  });
});

describe("what a door is asked, and what a list keeps", () => {
  it("asks a door for one space, the pod-wide items, a project, or nothing", () => {
    expect(whereInput({ kind: "all" })).toEqual({});
    expect(whereInput({ kind: "pod-wide" })).toEqual({ workspaceId: null });
    expect(whereInput({ kind: "space", id: A })).toEqual({ workspaceId: A });
    expect(whereInput({ kind: "project", id: P, spaces: "loading" })).toEqual({
      projectId: P,
    });
  });

  it("keeps an item living in the place, never a pod-wide one in a space or project", () => {
    const inProject = { kind: "project" as const, id: P, spaces: [A, B] };
    expect(whereMatches(inProject, A)).toBe(true);
    expect(whereMatches(inProject, C)).toBe(false);
    expect(whereMatches(inProject, null)).toBe(false);
    expect(whereMatches({ kind: "space", id: A }, A)).toBe(true);
    expect(whereMatches({ kind: "space", id: A }, null)).toBe(false);
    expect(whereMatches({ kind: "pod-wide" }, null)).toBe(true);
    expect(whereMatches({ kind: "pod-wide" }, A)).toBe(false);
    expect(whereMatches({ kind: "all" }, C)).toBe(true);
    // Spaces not read yet: nothing listed (the page says it is loading).
    expect(whereMatches({ kind: "project", id: P, spaces: "loading" }, A)).toBe(
      false
    );
  });
});

describe("the Space chip's choices", () => {
  const spaces = [
    { id: A, name: "Sales" },
    { id: B, name: "Ops" },
    { id: C, name: "Brand" },
  ];
  const podWide = { offered: true, label: "Whole pod" };

  it("in a project: only its spaces, no pod-wide choice", () => {
    expect(
      spaceChipOptions({ kind: "project", id: P }, spaces, [A, B], podWide)
    ).toEqual([
      { id: A, label: "Sales" },
      { id: B, label: "Ops" },
    ]);
    expect(
      spaceChipOptions({ kind: "project", id: P }, spaces, "loading", podWide)
    ).toEqual([]);
  });

  it("on the whole pod: pod-wide, then every space", () => {
    expect(spaceChipOptions(null, spaces, "loading", podWide)).toEqual([
      { id: "pod", label: "Whole pod" },
      { id: A, label: "Sales" },
      { id: B, label: "Ops" },
      { id: C, label: "Brand" },
    ]);
  });
});
