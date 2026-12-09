/**
 * The seam from the pod's answers to `spaceNav` (decision 573c6a88): driven
 * from the fields the doors return (a chat list's `channels`, a project's
 * `usedWorkspaces`, a goal page's `items`), through the real normaliser and
 * the real derivation. Rows rule out a failed read drawn as an empty
 * group, and a nameless space or room drawn as a blank row.
 */
import { describe, expect, it } from "vitest";
import { spaceNav } from "@synap-core/types/space-nav";
import { projectShape, workspaceShape } from "./scope-shape";

const ok = <T>(data: T) => ({ data, failed: false });
const failed = { data: undefined, failed: true };

describe("a space's reads", () => {
  const scope = { kind: "workspace", id: "ws-1" } as const;

  it("draws its chats, a room with no title dropped", () => {
    const nav = spaceNav(
      workspaceShape(scope, {
        chats: ok({
          channels: [
            { id: "c1", title: "Team" },
            { id: "c2", title: null },
          ],
        }),
      })
    );
    expect(nav.after[0].rows.map((r) => r.label)).toEqual(["Team"]);
  });

  it("names a failed chats read, never an empty group", () => {
    const nav = spaceNav(workspaceShape(scope, { chats: failed }));
    expect(nav.unavailable).toEqual(["chats"]);
    expect(nav.after).toEqual([]);
  });
});

describe("a project's reads", () => {
  const scope = { kind: "project", id: "p-1" } as const;

  it("draws its goals and the spaces it uses, a nameless space dropped", () => {
    const nav = spaceNav(
      projectShape(scope, {
        project: ok({
          project: { name: "Launch" },
          usedWorkspaces: [
            { id: "s1", name: "Sales" },
            { id: "s2", name: null },
          ],
        }),
        goals: ok({ items: [{ id: "g1", name: "Ship" }] }),
      })
    );
    expect(nav.before.map((g) => [g.key, g.rows.map((r) => r.label)])).toEqual([
      ["goals", ["Ship"]],
      ["spaces", ["Sales"]],
    ]);
  });

  it("names a failed goals read", () => {
    const nav = spaceNav(
      projectShape(scope, {
        project: ok({ project: { name: "Launch" }, usedWorkspaces: [] }),
        goals: failed,
      })
    );
    expect(nav.unavailable).toEqual(["goals"]);
  });
});
