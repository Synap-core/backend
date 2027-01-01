/**
 * Which sidebar the console draws, and where a scope's rows lead (plan
 * c3968cb8 S2; decision 573c6a88: Views, Building blocks, Data and Engine inside the
 * scope). The cases that matter: a space's and a project's own pages turn
 * the sidebar; a section row keeps it and filters the page to the scope; a
 * `?space=` FILTER alone never turns it; one row marks where you are.
 */
import { describe, expect, it } from "vitest";
import { SPACE_NAV_SECTIONS, spaceNav } from "@synap-core/types/space-nav";
import { navSection, sectionFor } from "../../../../lib/console-nav";
import {
  activeRowKey,
  navRows,
  scopeBesideObject,
  scopeGoalsHref,
  scopeHref,
  scopedSectionView,
  lensOf,
  scopeOf,
  sectionOfPath,
} from "./scope";

const WS = "808939d1-86b3-4c52-a153-ae06ece2c54e";
const PR = "d4b84ad8-6fbe-4c09-9cee-5715be1637d9";
const q = (s: string) => new URLSearchParams(s);

describe("scopeOf", () => {
  it("a space's update, read by its owner, keeps the reader's own nav", () => {
    expect(scopeOf(`/workspaces/${WS}/updates/crm`, null)).toBeNull();
    expect(lensOf(`/workspaces/${WS}/updates/crm`)).toBeNull();
  });

  it("is the space on its page and below it, the project on its page", () => {
    expect(scopeOf(`/workspaces/${WS}`, q(""))).toEqual({
      kind: "workspace",
      id: WS,
    });
    expect(scopeOf(`/workspaces/${WS}`, q("tab=extensions"))).toEqual({
      kind: "workspace",
      id: WS,
    });
    expect(scopeOf(`/projects/${PR}`, null)).toEqual({
      kind: "project",
      id: PR,
    });
  });

  it("is the pod's nav on the spaces list and every other console page", () => {
    expect(scopeOf("/workspaces", q(""))).toBeNull();
    expect(scopeOf("/home", q(""))).toBeNull();
    expect(scopeOf("/processes", q(`space=${WS}`))).toBeNull();
  });

  it("keeps the scope a row carried onto another console page", () => {
    expect(scopeOf("/processes/p1", q(`scope=workspace:${WS}`))).toEqual({
      kind: "workspace",
      id: WS,
    });
    expect(scopeOf("/entities", q(`scope=project:${PR}`))).toEqual({
      kind: "project",
      id: PR,
    });
  });

  it("ignores a scope it cannot read", () => {
    expect(scopeOf("/entities", q("scope=team:" + WS))).toBeNull();
    expect(scopeOf("/entities", q("scope=workspace:../x"))).toBeNull();
    expect(scopeOf("/workspaces/new", q(""))).toBeNull();
  });
});

describe("scopeHref", () => {
  const ws = { kind: "workspace", id: WS } as const;
  const pr = { kind: "project", id: PR } as const;

  it("opens Data and Engine with the scope, and the href reads back as the same scope", () => {
    for (const scope of [ws, pr]) {
      for (const section of SPACE_NAV_SECTIONS) {
        const href = scopeHref(scope, { kind: "section", section });
        const [path, query] = href.split("?");
        expect(scopeOf(path, q(query ?? "")), href).toEqual(scope);
      }
    }
    expect(scopeHref(ws, { kind: "section", section: "data" })).toBe(
      `/data?scope=workspace%3A${WS}`
    );
    expect(scopeHref(pr, { kind: "section", section: "engine" })).toBe(
      `/engine?scope=project%3A${PR}`
    );
  });

  it("opens Interfaces on Views, filtered to a space", () => {
    const href = scopeHref(ws, { kind: "section", section: "interfaces" });
    expect(href.split("?")[0]).toBe("/views");
    expect(q(href.split("?")[1]).get("space")).toBe(WS);
    expect(q(href.split("?")[1]).get("scope")).toBe(`workspace:${WS}`);
  });

  it("opens each of its pages with the scope: Building blocks on its first part (never the redirect that drops the query), every one that filters filtered to a space", () => {
    const view = scopedSectionView(
      ws,
      sectionFor(navSection("interfaces"), "admin")!
    );
    const by = Object.fromEntries(view.pages.map((p) => [p.id, p.href]));
    expect(by.views.split("?")[0]).toBe("/views");
    expect(by.pages.split("?")[0]).toBe("/pages");
    expect(by.buildingBlocks.split("?")[0]).toBe("/building-blocks/cells");
    for (const id of ["pages", "views", "buildingBlocks"]) {
      expect(q(by[id].split("?")[1]).get("space"), id).toBe(WS);
    }
    // Apps lists no space's: it opens whole, the space's sidebar kept.
    const apps = by.yourApps.split("?");
    expect(apps[0]).toBe("/interfaces/apps");
    expect(q(apps[1]).get("space")).toBeNull();
    expect(q(apps[1]).get("scope")).toBe(`workspace:${WS}`);
    // A project: no space chip set, the scope rides along, sidebar kept.
    const projectView = scopedSectionView(
      pr,
      sectionFor(navSection("interfaces"), "admin")!
    );
    for (const p of projectView.pages) {
      expect(q(p.href.split("?")[1]).get("space"), p.id).toBeNull();
      expect(q(p.href.split("?")[1]).get("scope"), p.id).toBe(`project:${PR}`);
    }
  });

  it("opens chats at their /open pages, a project's goal and space inside the project", () => {
    expect(scopeHref(ws, { kind: "chat", id: "c1" })).toBe("/open/channel/c1");
    // Inside a project, a space and a goal keep the project (21 Dec 2026).
    expect(scopeHref(pr, { kind: "space", id: WS })).toBe(
      `/projects/${PR}/spaces/${WS}`
    );
    expect(scopeHref(pr, { kind: "goal", id: "g1" })).toBe(
      `/projects/${PR}/goals/g1`
    );
    // Outside one they are as they were: the whole space, the outside page.
    expect(scopeHref(ws, { kind: "goal", id: "g1" })).toBe("/open/track/g1");
    expect(scopeHref(ws, { kind: "space", id: WS })).toBe(`/workspaces/${WS}`);
  });

  it("puts a space's settings on its page's settings tab", () => {
    expect(scopeHref(ws, { kind: "home" })).toBe(`/workspaces/${WS}`);
    expect(scopeHref(ws, { kind: "settings" })).toBe(
      `/workspaces/${WS}?tab=overview`
    );
  });
});

describe("activeRowKey inside a project", () => {
  const nav = spaceNav({
    scope: { kind: "project", id: PR },
    goals: [{ id: "g1", name: "First three clients" }],
    spaces: [
      { id: WS, name: "Sales" },
      { id: "9f93c23b-4774-48ec-83b0-aaa570f5441d", name: "Content" },
    ],
  });
  const rowOf = (target: Parameters<typeof scopeHref>[1]) =>
    navRows(nav).find(
      (r) => JSON.stringify(r.target) === JSON.stringify(target)
    )?.key ?? null;

  it("keeps the project's sidebar on a space seen through it, with that space row marked", () => {
    const path = `/projects/${PR}/spaces/${WS}`;
    expect(scopeOf(path, q(""))).toEqual({ kind: "project", id: PR });
    const key = rowOf({ kind: "space", id: WS });
    expect(key).not.toBeNull();
    expect(activeRowKey(nav, path, q(""))).toBe(key);
    // The other space is not marked.
    expect(activeRowKey(nav, path, q(""))).not.toBe(
      rowOf({ kind: "space", id: "9f93c23b-4774-48ec-83b0-aaa570f5441d" })
    );
  });

  it("keeps the project's sidebar on a goal inside it, with that goal row marked", () => {
    const path = `/projects/${PR}/goals/g1`;
    expect(scopeOf(path, q(""))).toEqual({ kind: "project", id: PR });
    const key = rowOf({ kind: "goal", id: "g1" });
    expect(key).not.toBeNull();
    expect(activeRowKey(nav, path, q(""))).toBe(key);
  });
});

describe("activeRowKey", () => {
  const nav = spaceNav({
    scope: { kind: "workspace", id: WS },
    chats: [{ id: "c1", title: "Team" }],
  });

  it("marks Home on the space's page, Settings on any other tab", () => {
    expect(activeRowKey(nav, `/workspaces/${WS}`, q(""))).toBe("home");
    expect(activeRowKey(nav, `/workspaces/${WS}`, q("tab=overview"))).toBe(
      "settings"
    );
    expect(activeRowKey(nav, `/workspaces/${WS}`, q("tab=extensions"))).toBe(
      "settings"
    );
    // An old map link shows the Home, where the map is now.
    expect(activeRowKey(nav, `/workspaces/${WS}`, q("tab=map"))).toBe("home");
  });

  it("marks the section a console page belongs to", () => {
    const scoped = q(`scope=workspace:${WS}`);
    expect(activeRowKey(nav, "/data", scoped)).toBe("section:data");
    expect(activeRowKey(nav, "/entities", scoped)).toBe("section:data");
    expect(activeRowKey(nav, "/engine", scoped)).toBe("section:engine");
    expect(activeRowKey(nav, "/processes/p1", scoped)).toBe("section:engine");
    for (const path of [
      "/building-blocks/in-use",
      "/views",
      "/pages",
      "/interfaces/apps",
    ]) {
      expect(activeRowKey(nav, path, scoped), path).toBe("section:interfaces");
    }
    expect(sectionOfPath("/database")).toBeNull();
  });
});

describe("scopedSectionView: the pod sidebar's sections, inside the scope", () => {
  const ws = { kind: "workspace", id: WS } as const;
  const pr = { kind: "project", id: PR } as const;
  const pod = (id: (typeof SPACE_NAV_SECTIONS)[number]) =>
    sectionFor(navSection(id), "admin")!;

  it("lists the very pages the pod's sidebar lists, in its order (one table, never a copy)", () => {
    for (const id of SPACE_NAV_SECTIONS) {
      const view = scopedSectionView(ws, pod(id));
      expect(view.section).toBe(pod(id).section);
      expect(view.pages.map((p) => p.id)).toEqual(
        pod(id).pages.map((p) => p.id)
      );
      expect(view.pages.length, id).toBeGreaterThan(0);
    }
    // What the founder named: Data › Kinds, Entities, Documents (17 Dec
    // 2026, plan v4); Engine › Processes,
    // Automations (Tools is a row of its own since 10–11 Dec 2026).
    expect(pod("data").pages.map((p) => p.id)).toEqual([
      "kinds",
      "entities",
      "documents",
    ]);
    expect(pod("engine").pages.map((p) => p.id)).toEqual([
      "processes",
      "automations",
    ]);
  });

  it("opens every row and page with the scope, so the scope's sidebar stays", () => {
    for (const scope of [ws, pr]) {
      for (const id of SPACE_NAV_SECTIONS) {
        const view = scopedSectionView(scope, pod(id));
        for (const href of [view.href, ...view.pages.map((p) => p.href)]) {
          const [path, query] = href.split("?");
          expect(scopeOf(path, q(query ?? "")), href).toEqual(scope);
          // A page opened inside the scope lights its own section.
          expect(sectionOfPath(path), href).toBe(id);
        }
      }
    }
    expect(scopedSectionView(ws, pod("data")).href).toBe(
      `/data?scope=workspace%3A${WS}`
    );
  });

  it("filters to a space the pages whose list reads ?space=, and only those", () => {
    const space = (scope: typeof ws | typeof pr, id: "data" | "engine") =>
      Object.fromEntries(
        scopedSectionView(scope, pod(id)).pages.map((p) => [
          p.id,
          q(p.href.split("?")[1]).get("space"),
        ])
      );
    expect(space(ws, "data")).toEqual({
      kinds: null,
      entities: WS,
      documents: WS,
    });
    expect(space(ws, "engine")).toEqual({
      processes: WS,
      automations: null,
    });
    // A project: no list filters by project yet, every page opens whole.
    for (const id of ["data", "engine"] as const) {
      expect(Object.values(space(pr, id)).every((v) => v === null)).toBe(true);
    }
  });
});

describe("scopeGoalsHref", () => {
  it("a project's goals map is its own page; a space has none", () => {
    expect(
      scopeGoalsHref({ kind: "project", id: "d4b84ad8-6fbe-4c09-9cee" })
    ).toBe("/projects/d4b84ad8-6fbe-4c09-9cee/goals");
    expect(scopeGoalsHref({ kind: "workspace", id: "808939d1" })).toBeNull();
  });
});

describe("scopeBesideObject: side panel first for a chat (16 Dec 2026)", () => {
  it("a chat row opens its conversation beside the page, its page as the link", () => {
    const ID = "44444444-4444-4444-8444-444444444444";
    expect(scopeBesideObject({ kind: "chat", id: ID })).toEqual({
      kind: "channel",
      id: ID,
    });
    expect(
      scopeHref({ kind: "workspace", id: WS }, { kind: "chat", id: ID })
    ).toBe(`/open/channel/${ID}`);
  });

  it("every other row leads to its page", () => {
    expect(scopeBesideObject({ kind: "home" })).toBeNull();
    expect(scopeBesideObject({ kind: "goal", id: PR })).toBeNull();
    expect(scopeBesideObject({ kind: "space", id: WS })).toBeNull();
  });
});

const SP = "9f93c23b-4774-48ec-83b0-aaa570f5441d";
const GOAL = "1e03ca98-861c-476c-90fd-a021ee751499";

describe("lensOf: the place the top bar names (design note 39964291)", () => {
  it("is null for the pod's own pages", () => {
    expect(lensOf("/home", null)).toBeNull();
    expect(lensOf("/sessions", q(""))).toBeNull();
    expect(lensOf("/projects", null)).toBeNull();
    expect(lensOf("/workspaces/not-an-id!", null)).toBeNull();
  });

  it("is the project on its page and below it (map, history)", () => {
    for (const path of [
      `/projects/${PR}`,
      `/projects/${PR}/map`,
      `/projects/${PR}/history`,
    ])
      expect(lensOf(path, null)).toEqual({ projectId: PR, spaceId: null });
  });

  it("is the space on its page", () => {
    expect(lensOf(`/workspaces/${WS}`, q("tab=extensions"))).toEqual({
      projectId: null,
      spaceId: WS,
    });
  });

  it("is BOTH for a space seen through a project", () => {
    expect(lensOf(`/projects/${PR}/spaces/${SP}`, null)).toEqual({
      projectId: PR,
      spaceId: SP,
    });
  });

  it("is the project alone on a goal: the goal is the page's object, not the bar's", () => {
    expect(lensOf(`/projects/${PR}/goals/${GOAL}`, null)).toEqual({
      projectId: PR,
      spaceId: null,
    });
  });

  it("reads a console page opened inside a scope as that scope", () => {
    expect(lensOf("/data", q(`scope=project:${PR}`))).toEqual({
      projectId: PR,
      spaceId: null,
    });
    expect(lensOf("/data", q(`scope=workspace:${WS}`))).toEqual({
      projectId: null,
      spaceId: WS,
    });
    // A bare ?space= filter never turns the bar into that space.
    expect(lensOf("/entities", q(`space=${WS}`))).toBeNull();
  });
});

describe("a project's Map and History rows", () => {
  it("lead to its pages, and light on them", () => {
    const nav = spaceNav({
      scope: { kind: "project", id: PR },
      goals: [],
      spaces: [],
    });
    expect(nav.underHome?.map((r) => r.target.kind)).toEqual([
      "map",
      "history",
    ]);
    expect(scopeHref(nav.scope, { kind: "map" })).toBe(`/projects/${PR}/map`);
    expect(activeRowKey(nav, `/projects/${PR}/map`, q(""))).toBe("map");
    expect(activeRowKey(nav, `/projects/${PR}/history`, q(""))).toBe("history");
    const space = spaceNav({
      scope: { kind: "workspace", id: WS },
      chats: [],
    });
    expect(space.underHome).toBeUndefined();
  });
});
