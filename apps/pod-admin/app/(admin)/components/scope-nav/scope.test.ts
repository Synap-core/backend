/**
 * Which sidebar the console draws, and where a scope's rows lead (plan
 * c3968cb8 S2). The cases that matter: a space's and a project's own pages
 * turn the sidebar; a row that opens a console page keeps it; a `?space=`
 * FILTER never does; one row, the most specific, marks where you are.
 */
import { describe, expect, it } from "vitest";
import { spaceNav } from "@synap-core/types/space-nav";
import { activeRowKey, scopeHref, scopeOf } from "./scope";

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

  it("keeps the space's sidebar on the console pages a row opens, and the href reads back as the same scope", () => {
    for (const target of [
      { kind: "kind", profileSlug: "lead" },
      { kind: "all-kinds" },
      { kind: "process", id: "p1" },
      { kind: "all-processes" },
      { kind: "add-kind" },
    ] as const) {
      const href = scopeHref(ws, target);
      const [path, query] = href.split("?");
      expect(scopeOf(path, q(query ?? "")), href).toEqual(ws);
    }
  });

  it("opens a kind's records and a space's processes filtered to the space", () => {
    expect(scopeHref(ws, { kind: "kind", profileSlug: "lead" })).toBe(
      `/entities?space=${WS}&kind=lead&scope=workspace%3A${WS}`
    );
    expect(scopeHref(ws, { kind: "all-processes" })).toBe(
      `/processes?space=${WS}&scope=workspace%3A${WS}`
    );
  });

  it("opens objects, goals and chats at their /open pages, and a project's space as that space", () => {
    expect(scopeHref(ws, { kind: "view", id: "v1" })).toBe("/open/view/v1");
    expect(scopeHref(ws, { kind: "document", id: "d1" })).toBe(
      "/open/document/d1"
    );
    expect(scopeHref(ws, { kind: "goal", id: "g1" })).toBe("/open/track/g1");
    expect(scopeHref(ws, { kind: "chat", id: "c1" })).toBe("/open/channel/c1");
    expect(
      scopeHref({ kind: "project", id: PR }, { kind: "space", id: WS })
    ).toBe(`/workspaces/${WS}`);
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
    intent: { produces: ["lead", "company"] },
    heldKinds: [],
    sidebarItems: [],
    processes: [{ id: "p1", name: "Find leads", subjectKind: "lead" }],
    views: [],
    chats: [],
  });

  it("marks Home on the space's page and its map, Settings on any other tab", () => {
    expect(activeRowKey(nav, `/workspaces/${WS}`, q(""))).toBe("home");
    expect(
      activeRowKey(nav, `/workspaces/${WS}`, q("tab=map&layer=data"))
    ).toBe("home");
    expect(activeRowKey(nav, `/workspaces/${WS}`, q("tab=overview"))).toBe(
      "settings"
    );
    expect(activeRowKey(nav, `/workspaces/${WS}`, q("tab=members"))).toBe(
      "settings"
    );
  });

  it("marks the one kind whose records are open, and a process under it", () => {
    expect(
      activeRowKey(
        nav,
        "/entities",
        q(`space=${WS}&kind=company&scope=workspace:${WS}`)
      )
    ).toBe("kind:company");
    expect(activeRowKey(nav, "/processes/p1", q(`scope=workspace:${WS}`))).toBe(
      "process:p1"
    );
  });
});
