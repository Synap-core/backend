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
  scopeBesideObject,
  scopeGoalsHref,
  scopeHref,
  scopedSectionView,
  scopeOf,
  sectionOfPath,
} from "./scope";

const WS = "808939d1-86b3-4c52-a153-ae06ece2c54e";
const PR = "d4b84ad8-6fbe-4c09-9cee-5715be1637d9";
const q = (s: string) => new URLSearchParams(s);

describe("scopeOf", () => {
  it("is the space on its page and below it, the project on its page", () => {
    expect(scopeOf(`/workspaces/${WS}`, q(""))).toEqual({
      kind: "workspace",
      id: WS,
    });
    expect(scopeOf(`/workspaces/${WS}`, q("tab=members"))).toEqual({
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

  it("opens Building blocks on its first part, filtered to a space (never the redirect that drops the query)", () => {
    const href = scopeHref(ws, { kind: "section", section: "buildingBlocks" });
    expect(href.split("?")[0]).toBe("/building-blocks/cells");
    expect(q(href.split("?")[1]).get("space")).toBe(WS);
    // A project: no space chip set, the scope rides along, sidebar kept.
    const projectHref = scopeHref(pr, {
      kind: "section",
      section: "buildingBlocks",
    });
    expect(q(projectHref.split("?")[1]).get("space")).toBeNull();
    expect(q(projectHref.split("?")[1]).get("scope")).toBe(`project:${PR}`);
  });

  it("opens Views with the scope, filtered to a space", () => {
    const href = scopeHref(ws, { kind: "section", section: "views" });
    expect(href.split("?")[0]).toBe("/views");
    expect(q(href.split("?")[1]).get("space")).toBe(WS);
  });

  it("opens Pages with the scope, filtered to a space", () => {
    const href = scopeHref(ws, { kind: "section", section: "pages" });
    expect(href.split("?")[0]).toBe("/pages");
    expect(q(href.split("?")[1]).get("space")).toBe(WS);
  });

  it("opens goals and chats at their /open pages, and a project's space as that space", () => {
    expect(scopeHref(ws, { kind: "goal", id: "g1" })).toBe("/open/track/g1");
    expect(scopeHref(ws, { kind: "chat", id: "c1" })).toBe("/open/channel/c1");
    expect(scopeHref(pr, { kind: "space", id: WS })).toBe(`/workspaces/${WS}`);
  });

  it("puts a space's settings on its page's settings tab", () => {
    expect(scopeHref(ws, { kind: "home" })).toBe(`/workspaces/${WS}`);
    expect(scopeHref(ws, { kind: "settings" })).toBe(
      `/workspaces/${WS}?tab=overview`
    );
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
    expect(activeRowKey(nav, `/workspaces/${WS}`, q("tab=members"))).toBe(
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
    expect(activeRowKey(nav, "/building-blocks/in-use", scoped)).toBe(
      "section:buildingBlocks"
    );
    expect(activeRowKey(nav, "/views", scoped)).toBe("section:views");
    expect(activeRowKey(nav, "/pages", scoped)).toBe("section:pages");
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
      // Views, Pages and Building blocks are plain rows: a landing, no pages.
      if (id === "views" || id === "pages" || id === "buildingBlocks") {
        expect(view.pages, id).toEqual([]);
      } else {
        expect(view.pages.length, id).toBeGreaterThan(0);
      }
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
