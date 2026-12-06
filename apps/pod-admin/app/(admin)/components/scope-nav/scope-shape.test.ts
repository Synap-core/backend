/**
 * The seam from the pod's answers to `spaceNav`: driven from the fields the
 * doors return (the space's stored settings, a playbook row's
 * `subjectProfile`, a paged list's `items`), through the real normaliser
 * and the real derivation, nothing hand-built in between.
 */
import { describe, expect, it } from "vitest";
import { spaceNav } from "@synap-core/types/space-nav";
import {
  projectShape,
  workspaceShape,
  type WorkspaceReads,
} from "./scope-shape";

const scope = { kind: "workspace", id: "ws-1" } as const;
const ok = <T>(data: T) => ({ data, failed: false });
const failed = { data: undefined, failed: true };

function reads(over: Partial<WorkspaceReads> = {}): WorkspaceReads {
  return {
    workspace: ok({
      name: "Sales",
      settings: {
        intent: {
          label: "Sales",
          produces: ["lead", "deal"],
          primary: "deal",
          source: "template",
        },
        layout: {
          sidebarItems: [
            {
              kind: "view",
              viewName: "Pipeline board",
              label: "Pipeline",
              icon: "kanban",
            },
            { kind: "app", appId: "dashboard" },
            { nonsense: true },
          ],
        },
      },
    }),
    held: ok([{ profileSlug: "person", count: 12 }]),
    playbooks: ok({
      playbooks: [
        {
          id: "p1",
          name: "Find leads",
          status: "active",
          subjectProfile: { profileSlug: "lead" },
        },
        {
          id: "p2",
          name: "Old way",
          status: "archived",
          subjectProfile: { profileSlug: "lead" },
        },
        {
          id: "p3",
          name: "Weekly review",
          status: "draft",
          subjectProfile: null,
        },
      ],
    }),
    views: ok({ items: [{ id: "v1", name: "Pipeline board" }] }),
    chats: ok({ channels: [{ id: "c1", title: "Sales team" }] }),
    ...over,
  };
}

describe("a space's reads, into its sidebar", () => {
  it("reads the declared kinds, the template's sidebar, each process's kind, the views and chats", () => {
    const nav = spaceNav(workspaceShape(scope, reads()));
    const kinds = nav.groups.find((g) => g.key === "kinds")!;
    expect(kinds.rows.map((r) => r.key)).toEqual([
      "kind:deal",
      "kind:lead",
      "kind:person",
    ]);
    expect(kinds.rows[1].children?.map((c) => c.label)).toEqual(["Find leads"]);
    // An archived playbook is not a process a person works.
    expect(JSON.stringify(nav)).not.toContain("Old way");
    expect(
      nav.groups.find((g) => g.key === "processes")!.rows.map((r) => r.label)
    ).toEqual(["Weekly review"]);
    expect(nav.groups.find((g) => g.key === "views")!.rows).toEqual([
      { key: "view:v1", target: { kind: "view", id: "v1" }, label: "Pipeline" },
    ]);
    expect(nav.groups.find((g) => g.key === "chats")!.rows[0].label).toBe(
      "Sales team"
    );
    expect(nav.skipped).toBe(1);
    expect(nav.unavailable).toEqual([]);
  });

  it("names each failed read and never draws it as empty", () => {
    const nav = spaceNav(
      workspaceShape(
        scope,
        reads({ held: failed, playbooks: failed, views: failed })
      )
    );
    expect(nav.unavailable).toEqual(["heldKinds", "processes", "views"]);
    expect(nav.invite).toBeNull();
  });

  it("invites to add a kind when a space with no template holds nothing", () => {
    const nav = spaceNav(
      workspaceShape(
        scope,
        reads({
          workspace: ok({ name: "Empty", settings: {} }),
          held: ok([]),
          playbooks: ok({ playbooks: [] }),
          views: ok({ items: [] }),
          chats: ok({ channels: [] }),
        })
      )
    );
    expect(nav.groups).toEqual([]);
    expect(nav.invite?.target).toEqual({ kind: "add-kind" });
  });
});

describe("a project's reads, into its sidebar", () => {
  it("lists its goals and the spaces it uses (a space with no name is left out)", () => {
    const nav = spaceNav(
      projectShape(
        { kind: "project", id: "p-1" },
        {
          project: ok({
            project: { name: "Launch" },
            usedWorkspaces: [
              { id: "s1", name: "Brand" },
              { id: "s2", name: null },
            ],
          }),
          goals: ok({ items: [{ id: "g1", name: "Ship v1" }] }),
          chats: failed,
        }
      )
    );
    expect(nav.groups.map((g) => [g.key, g.rows.map((r) => r.label)])).toEqual([
      ["goals", ["Ship v1"]],
      ["spaces", ["Brand"]],
    ]);
    expect(nav.unavailable).toEqual(["chats"]);
  });
});
