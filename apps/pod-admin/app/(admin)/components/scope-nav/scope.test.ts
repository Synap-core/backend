/**
 * Which sidebar the console draws, and where a scope's rows lead (plan
 * c3968cb8 S2; decision 573c6a88: Display, Data and Engine inside the
 * scope). The cases that matter: a space's and a project's own pages turn
 * the sidebar; a section row keeps it and filters the page to the scope; a
 * `?space=` FILTER alone never turns it; one row marks where you are.
 */
import { describe, expect, it } from "vitest";
import { spaceNav } from "@synap-core/types/space-nav";
import {
  activeRowKey,
  mapLinkDestination,
  scopeHref,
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
      for (const section of ["display", "data", "engine"] as const) {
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

  it("opens Display filtered to a space (its first section, never the redirect that drops the query)", () => {
    const href = scopeHref(ws, { kind: "section", section: "display" });
    expect(href).toMatch(/^\/display\/[a-z]/);
    expect(q(href.split("?")[1]).get("space")).toBe(WS);
    // A project: Display has no project filter yet: unfiltered, sidebar kept.
    const projectHref = scopeHref(pr, { kind: "section", section: "display" });
    expect(q(projectHref.split("?")[1]).get("space")).toBeNull();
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
  });

  it("marks the section a console page belongs to", () => {
    const scoped = q(`scope=workspace:${WS}`);
    expect(activeRowKey(nav, "/data", scoped)).toBe("section:data");
    expect(activeRowKey(nav, "/entities", scoped)).toBe("section:data");
    expect(activeRowKey(nav, "/engine", scoped)).toBe("section:engine");
    expect(activeRowKey(nav, "/processes/p1", scoped)).toBe("section:engine");
    expect(activeRowKey(nav, "/display/kinds", scoped)).toBe("section:display");
    expect(sectionOfPath("/database")).toBeNull();
  });
});

describe("mapLinkDestination: an old map link, now the Map tab is gone", () => {
  const ws = { kind: "workspace", id: WS } as const;

  it("lands each layer on the section that holds it, in the scope", () => {
    expect(mapLinkDestination(ws, "data", null)).toBe(
      `/data?scope=workspace%3A${WS}`
    );
    expect(mapLinkDestination(ws, "machinery", null)).toBe(
      `/engine?scope=workspace%3A${WS}`
    );
    expect(mapLinkDestination(ws, "surfaces", null)).toMatch(/^\/display\//);
    expect(mapLinkDestination(ws, "outside", null)).toBe(
      `/data?scope=workspace%3A${WS}`
    );
    expect(mapLinkDestination(ws, null, "map")).toBe(
      `/data?scope=workspace%3A${WS}`
    );
  });

  it("leaves any other link on the page", () => {
    expect(mapLinkDestination(ws, null, null)).toBeNull();
    expect(mapLinkDestination(ws, null, "members")).toBeNull();
  });
});
