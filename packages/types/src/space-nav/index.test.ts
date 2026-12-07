/**
 * `spaceNav`: a space's or a project's own sidebar, DERIVED from what it
 * declares and holds (plan c3968cb8 S1). Each case is a reason the
 * derivation exists: the template orders and labels, the declared kinds
 * lead, processes sit under the kind they work, a failed read is never an
 * empty group, an empty space invites.
 */
import { describe, expect, it } from "vitest";
import { resolveObjectNounPlural } from "../vocabulary/index.js";
import {
  SPACE_NAV_CAP,
  SPACE_NAV_PROCESSES_PER_KIND,
  spaceNav,
  type SpaceNav,
  type SpaceNavShape,
} from "./index.js";

const ws = { kind: "workspace", id: "ws-1" } as const;

function base(over: Partial<SpaceNavShape> = {}): SpaceNavShape {
  return {
    scope: ws,
    sidebarItems: [],
    intent: { produces: [] },
    heldKinds: [],
    processes: [],
    views: [],
    chats: [],
    ...over,
  };
}

const group = (nav: SpaceNav, key: string) =>
  nav.groups.find((g) => g.key === key);
const labels = (nav: SpaceNav, key: string) =>
  group(nav, key)?.rows.map((r) => r.label) ?? [];

describe("spaceNav: a space's kinds", () => {
  it("lists the primary kind first, then outputs, then helpers, then kinds only held", () => {
    const nav = spaceNav(
      base({
        intent: {
          produces: ["task", "story", "feature"],
          primary: "feature",
          helpers: ["story"],
        },
        heldKinds: [
          { profileSlug: "note", count: 3 },
          { profileSlug: "task", count: 40 },
          { profileSlug: "person", count: 9 },
          { profileSlug: "empty", count: 0 },
        ],
      })
    );
    expect(group(nav, "kinds")!.rows.map((r) => r.key)).toEqual([
      "kind:feature",
      "kind:task",
      "kind:story",
      "kind:person",
      "kind:note",
    ]);
  });

  it("names a kind by its plural noun from the vocabulary, in the reader's language", () => {
    const shape = base({ intent: { produces: ["task"] } });
    expect(labels(spaceNav(shape, "en"), "kinds")).toEqual([
      resolveObjectNounPlural("task", "en"),
    ]);
    expect(labels(spaceNav(shape, "fr"), "kinds")).toEqual([
      resolveObjectNounPlural("task", "fr"),
    ]);
  });

  it("lets the template's sidebar order and label the kinds it names", () => {
    const nav = spaceNav(
      base({
        sidebarItems: [
          { kind: "profile", profileSlug: "deal", label: "Pipeline" },
        ],
        intent: { produces: ["company", "deal"] },
      })
    );
    expect(group(nav, "kinds")!.rows.map((r) => r.key)).toEqual([
      "kind:deal",
      "kind:company",
    ]);
    expect(labels(nav, "kinds")[0]).toBe("Pipeline");
  });

  it("puts each process under the kind it works, a few per kind", () => {
    const nav = spaceNav(
      base({
        intent: { produces: ["lead"] },
        processes: [
          { id: "p2", name: "Qualify leads", subjectKind: "lead" },
          { id: "p1", name: "Find leads", subjectKind: "lead" },
          { id: "p3", name: "Nurture", subjectKind: "lead" },
          { id: "p4", name: "Re-engage", subjectKind: "lead" },
        ],
      })
    );
    const lead = group(nav, "kinds")!.rows[0];
    expect(lead.children?.map((c) => c.label)).toEqual([
      "Find leads",
      "Nurture",
      "Qualify leads",
    ]);
    expect(lead.children).toHaveLength(SPACE_NAV_PROCESSES_PER_KIND);
    expect(lead.children![0].target).toEqual({ kind: "process", id: "p1" });
    // The one past the cap is not lost: it has a door in Processes.
    expect(labels(nav, "processes")).toEqual(["Re-engage"]);
  });

  it("gives a process that works no listed kind its own group, with a door to them all", () => {
    const nav = spaceNav(
      base({
        intent: { produces: ["lead"] },
        processes: [
          { id: "p1", name: "Weekly review", subjectKind: null },
          { id: "p2", name: "Ship invoices", subjectKind: "invoice" },
          { id: "p3", name: "Find leads", subjectKind: "lead" },
        ],
      })
    );
    expect(labels(nav, "processes")).toEqual([
      "Ship invoices",
      "Weekly review",
    ]);
    expect(group(nav, "processes")!.all).toEqual({ kind: "all-processes" });
    expect(group(nav, "kinds")!.all).toEqual({ kind: "all-kinds" });
  });
});

describe("spaceNav: views", () => {
  it("shows the template's views first under its labels, resolved by id or by name, then the rest by name", () => {
    const nav = spaceNav(
      base({
        sidebarItems: [
          { kind: "view", viewName: "Task Board", label: "Tasks" },
          { kind: "view", viewId: "v-dep" },
          { kind: "view", viewName: "Not installed" },
          { kind: "app", label: "Dashboard" },
          { kind: "document", documentId: "d-1", label: "Handbook" },
        ],
        views: [
          { id: "v-z", name: "Zeta" },
          { id: "v-dep", name: "Deployments" },
          { id: "v-task", name: "Task Board" },
          { id: "v-a", name: "Alpha" },
        ],
      })
    );
    expect(group(nav, "views")!.rows.map((r) => [r.key, r.label])).toEqual([
      ["view:v-task", "Tasks"],
      ["view:v-dep", "Deployments"],
      ["document:d-1", "Handbook"],
      ["view:v-a", "Alpha"],
      ["view:v-z", "Zeta"],
    ]);
    // The browser app is not a door pod admin can open: counted, not drawn.
    expect(nav.skipped).toBe(1);
  });

  it("caps each group and says how many show", () => {
    const views = Array.from({ length: SPACE_NAV_CAP + 3 }, (_, i) => ({
      id: `v${i}`,
      name: `View ${String(i).padStart(2, "0")}`,
    }));
    const g = group(spaceNav(base({ views })), "views")!;
    expect(g.rows).toHaveLength(SPACE_NAV_CAP + 3);
    expect(g.cap).toBe(SPACE_NAV_CAP);
    expect(g.all).toBeNull();
  });
});

describe("spaceNav: states", () => {
  it("omits every empty group, keeps Home and Settings", () => {
    const nav = spaceNav(
      base({ heldKinds: [{ profileSlug: "task", count: 1 }] })
    );
    expect(nav.groups.map((g) => g.key)).toEqual(["kinds"]);
    expect(nav.home.target).toEqual({ kind: "home" });
    expect(nav.settings?.target).toEqual({ kind: "settings" });
  });

  it("invites to add a kind when the space names none", () => {
    const nav = spaceNav(base());
    expect(nav.groups).toEqual([]);
    expect(nav.invite?.target).toEqual({ kind: "add-kind" });
    expect(nav.unavailable).toEqual([]);
  });

  it("never reads a failed part as empty: it is named, and it never invites", () => {
    const nav = spaceNav(
      base({ heldKinds: null, processes: null, chats: null })
    );
    expect(nav.unavailable).toEqual(["heldKinds", "processes", "chats"]);
    expect(nav.invite).toBeNull();
  });

  it("draws chats as doors and drops a room with no title", () => {
    const nav = spaceNav(
      base({
        chats: [
          { id: "c1", title: "Team" },
          { id: "c2", title: null },
          { id: "c3", title: "  " },
        ],
      })
    );
    expect(group(nav, "chats")!.rows).toEqual([
      { key: "chat:c1", target: { kind: "chat", id: "c1" }, label: "Team" },
    ]);
  });
});

describe("spaceNav: a project", () => {
  const project = { kind: "project", id: "p-1" } as const;

  it("lists its goals, then the spaces it uses, then its chats; no settings, no kinds", () => {
    const nav = spaceNav({
      scope: project,
      goals: [{ id: "g1", name: "Launch" }],
      spaces: [
        { id: "s2", name: "Sales" },
        { id: "s1", name: "Brand" },
      ],
      chats: [{ id: "c1", title: "Launch room" }],
    });
    expect(nav.groups.map((g) => g.key)).toEqual(["goals", "spaces", "chats"]);
    expect(labels(nav, "spaces")).toEqual(["Brand", "Sales"]);
    expect(group(nav, "goals")!.rows[0].target).toEqual({
      kind: "goal",
      id: "g1",
    });
    expect(nav.settings).toBeNull();
    expect(nav.invite).toBeNull();
  });

  it("names only a project's own failed parts", () => {
    const nav = spaceNav({
      scope: project,
      goals: null,
      spaces: [],
      chats: [],
    });
    expect(nav.unavailable).toEqual(["goals"]);
  });
});
