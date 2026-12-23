/**
 * Pod admin's command pack (`host-pages.ts`, frame contract 41): the pages
 * the bar's cell is told on a show come from the ONE navigation source (the
 * sidebar's `navFor`, the scope sidebar's `spaceNav`), and only the pages the
 * viewer may open.
 */
import { describe, expect, it } from "vitest";
import {
  COMMAND_BAR_PAGES_MAX,
  commandBarMessage,
  parseCommandBarMessage,
} from "@synap-core/types/cell-bridge";
import { createT } from "@synap-core/types/i18n";

import {
  NAV_ITEMS,
  navFor,
  type NavAudience,
  type NavGroupView,
  type NavItem,
} from "../../../lib/console-nav";
import { routeAccess } from "../../../lib/route-policy";
import { en, fr } from "../../(admin)/components/copy";
import {
  hostPages,
  hostPagesScope,
  mayOpenPath,
  type HostPageWords,
} from "./host-pages";

const SPACE = "0b7e8c1a-1111-4a5b-9c3d-000000000001";
const PROJECT = "0b7e8c1a-2222-4a5b-9c3d-000000000002";

const words: HostPageWords = {
  section: (s) => `S:${s.id}`,
  page: (i) => `P:${i.id}`,
  scopeRow: (row) => (row === "home" ? "Home" : "Settings"),
  scope: (kind) => (kind === "workspace" ? "Space" : "Project"),
};

const pathOnly = (path: string) => path.split("?")[0]!;

/** Every door the sidebar draws for this viewer: each section's row and its pages. */
function navDoors(role: NavAudience, opens: NavAudience): string[] {
  return navFor(role, opens).flatMap((g) =>
    g.sections.flatMap((v) => [v.href, ...v.pages.map((p) => p.href)])
  );
}

describe("the bar's pages come from the nav", () => {
  // The nav table's pages the sidebar has no row for.
  const MEMBER_UNLISTED = ["/history", "/settings/review"];
  const OWNER_UNLISTED = [
    ...MEMBER_UNLISTED,
    "/access",
    "/approvals/limits",
    "/approvals/calibration",
  ];
  for (const [role, opens, unlisted] of [
    ["admin", "admin", NAV_ITEMS.map((i) => i.href)],
    ["member", "member", MEMBER_UNLISTED],
    // A pod owner who keeps operations off: shown the member console, the
    // admin gate kept (the sidebar's own case).
    ["member", "admin", OWNER_UNLISTED],
  ] as const) {
    it(`on a pod-wide page they are the sidebar's doors and the table's unlisted pages, no more, no fewer (${role} shown, opens ${opens})`, () => {
      const pages = hostPages({ role, opens, scope: null, words });
      const doors = navDoors(role, opens);
      expect(doors.length).toBeGreaterThan(3);
      expect(pages.map((p) => p.path).sort()).toEqual(
        [...new Set([...doors, ...unlisted])].sort()
      );
      // Each with the nav's words: a section by its name, a page by its
      // name with its section's beside it. Display opens on its first page, so
      // that page (Views) is the one entry for the path, found by its own
      // name and by "Display".
      for (const g of navFor(role, opens))
        for (const v of g.sections)
          for (const item of v.pages)
            expect(pages).toContainEqual({
              id: `page:${item.id}`,
              title: `P:${item.id}`,
              path: item.href,
              subtitle: `S:${v.section.id}`,
              keywords: [`S:${v.section.id}`],
            });
    });
  }

  it("every page of the nav table is one the bar finds, the ones with no sidebar row too", () => {
    const paths = hostPages({
      role: "admin",
      opens: "admin",
      scope: null,
      words,
    }).map((p) => p.path);
    for (const item of NAV_ITEMS) expect(paths, item.id).toContain(item.href);
    const added: NavItem = {
      id: "folded",
      href: "/folded",
      label: "Folded",
      icon: "House",
      audience: "member",
      within: "review",
    };
    expect(
      hostPages({
        role: "admin",
        opens: "admin",
        scope: null,
        words,
        table: [...NAV_ITEMS, added],
      })
    ).toContainEqual({
      id: "page:folded",
      title: "P:folded",
      path: "/folded",
      subtitle: "S:review",
      keywords: ["S:review"],
    });
  });

  it("is named with the console's own catalog words, for every viewer and language", () => {
    for (const locale of ["en", "fr"] as const) {
      const t = createT(locale, { en, fr });
      const real: HostPageWords = {
        ...words,
        section: (s) =>
          s.kind ? s.label : t(`nav.section.${s.id}` as keyof typeof en),
        page: (i) =>
          i.kind ? i.label : t(`nav.page.${i.id}` as keyof typeof en),
      };
      for (const [role, opens] of [
        ["admin", "admin"],
        ["member", "member"],
        ["member", "admin"],
      ] as const)
        for (const p of hostPages({ role, opens, scope: null, words: real }))
          expect(p.title, p.path).toBeTruthy();
    }
  });

  it("a page added to the nav is a page the bar finds", () => {
    const added: NavItem = {
      id: "newPage",
      href: "/new-page",
      label: "New page",
      icon: "House",
      audience: "member",
    };
    const nav = (role: NavAudience, opens: NavAudience): NavGroupView[] => {
      const groups = navFor(role, opens);
      const [first, ...rest] = groups;
      const [section, ...others] = first!.sections;
      return [
        {
          ...first!,
          sections: [
            { ...section!, pages: [...section!.pages, added] },
            ...others,
          ],
        },
        ...rest,
      ];
    };
    const pages = hostPages({
      role: "admin",
      opens: "admin",
      scope: null,
      words,
      nav,
    });
    expect(pages).toContainEqual(
      expect.objectContaining({
        id: "page:newPage",
        title: "P:newPage",
        path: "/new-page",
      })
    );
    expect(
      hostPages({ role: "admin", opens: "admin", scope: null, words }).map(
        (p) => p.path
      )
    ).not.toContain("/new-page");
  });
});

describe("the bar's pages are the ones the viewer may open", () => {
  it("a member is handed no page the route policy keeps for admins", () => {
    for (const scope of [
      null,
      { kind: "workspace" as const, id: SPACE },
      { kind: "project" as const, id: PROJECT },
    ]) {
      const pages = hostPages({
        role: "member",
        opens: "member",
        scope,
        words,
      });
      expect(pages.length).toBeGreaterThan(0);
      for (const p of pages)
        expect(routeAccess(pathOnly(p.path)), p.path).not.toBe("admin");
    }
    const paths = hostPages({
      role: "member",
      opens: "member",
      scope: null,
      words,
    }).map((p) => p.path);
    expect(paths).toContain("/home");
    for (const admin of [
      "/status",
      "/safety",
      "/keys",
      "/permissions",
      "/kinds",
    ])
      expect(paths).not.toContain(admin);
  });

  it("an admin, and an owner who keeps operations off, are handed the admin pages", () => {
    for (const role of ["admin", "member"] as const) {
      const paths = hostPages({ role, opens: "admin", scope: null, words }).map(
        (p) => p.path
      );
      expect(paths).toEqual(
        expect.arrayContaining(["/permissions", "/permissions/roles", "/kinds"])
      );
    }
  });

  it("the route policy is asked again: a member page the nav would hand an admin path is dropped", () => {
    const nav = (role: NavAudience, opens: NavAudience): NavGroupView[] => {
      const groups = navFor(role, opens);
      const [first, ...rest] = groups;
      const [section, ...others] = first!.sections;
      return [
        {
          ...first!,
          sections: [
            {
              ...section!,
              pages: [
                ...section!.pages,
                {
                  id: "keys",
                  href: "/keys",
                  label: "Keys",
                  icon: "House",
                  audience: "member",
                },
              ],
            },
            ...others,
          ],
        },
        ...rest,
      ];
    };
    expect(
      hostPages({
        role: "member",
        opens: "member",
        scope: null,
        words,
        nav,
      }).map((p) => p.path)
    ).not.toContain("/keys");
    expect(mayOpenPath("/keys?x=1", "member")).toBe(false);
    expect(mayOpenPath("/keys", "admin")).toBe(true);
    expect(mayOpenPath("/home", "member")).toBe(true);
  });
});

describe("inside a space or a project, its pages first", () => {
  it("a space: its Home, its sections opened inside it, its Settings, then the pod's", () => {
    const scope = { kind: "workspace" as const, id: SPACE };
    const pages = hostPages({ role: "admin", opens: "admin", scope, words });
    expect(pages[0]).toEqual({
      id: "scope:home",
      title: "Home",
      path: `/workspaces/${SPACE}`,
      subtitle: "Space",
      keywords: ["Space"],
    });
    const scoped = pages.filter((p) => p.id.startsWith("scope:"));
    expect(scoped.map((p) => p.id)).toEqual(
      expect.arrayContaining([
        "scope:section:data",
        "scope:page:views",
        "scope:page:pages",
        "scope:page:buildingBlocks",
        "scope:section:engine",
        "scope:page:processes",
        "scope:settings",
      ])
    );
    // The scope's pages come in the pod sidebar's order: Data, Display, Engine.
    const at = (id: string) => scoped.findIndex((p) => p.id === id);
    expect(at("scope:section:data")).toBeLessThan(at("scope:page:views"));
    expect(at("scope:page:buildingBlocks")).toBeLessThan(
      at("scope:section:engine")
    );
    // Display and its three pages open inside the space too: Building blocks
    // on its first part (its bare address redirects and drops the query).
    const inSpace = `space=${SPACE}&scope=workspace%3A${SPACE}`;
    // Display has no page of its own: Views stands for it, searchable as
    // "Views" and as "Display" (its subtitle and keyword).
    expect(pages.map((p) => p.id)).not.toContain("scope:section:display");
    expect(pages.find((p) => p.id === "scope:page:views")).toEqual(
      expect.objectContaining({
        subtitle: "Space · S:display",
        keywords: ["S:display", "Space"],
      })
    );
    expect(pages.find((p) => p.id === "scope:page:views")?.path).toBe(
      `/views?${inSpace}`
    );
    expect(pages.find((p) => p.id === "scope:page:buildingBlocks")?.path).toBe(
      `/building-blocks/cells?${inSpace}`
    );
    expect(pages.find((p) => p.id === "scope:page:pages")?.path).toBe(
      `/pages?${inSpace}`
    );
    expect(pages.find((p) => p.id === "scope:section:data")?.path).toBe(
      `/data?scope=workspace%3A${SPACE}`
    );
    expect(pages.find((p) => p.id === "scope:page:processes")).toEqual(
      expect.objectContaining({
        path: `/processes?space=${SPACE}&scope=workspace%3A${SPACE}`,
        subtitle: "Space · S:engine",
      })
    );
    expect(pages.find((p) => p.id === "scope:settings")?.path).toBe(
      `/workspaces/${SPACE}?tab=overview`
    );
    // The scope's pages come before every pod page.
    const firstPod = pages.findIndex((p) => !p.id.startsWith("scope:"));
    expect(firstPod).toBe(scoped.length);
    // The pod's own pages are still there.
    expect(pages.map((p) => p.path)).toEqual(
      expect.arrayContaining(["/home", "/data", "/processes"])
    );
  });

  it("a member in a space: its Home is their own page of it, no Settings", () => {
    const scope = { kind: "workspace" as const, id: SPACE };
    const pages = hostPages({ role: "member", opens: "member", scope, words });
    expect(pages[0]?.path).toBe(`/open/workspace/${SPACE}`);
    expect(pages.map((p) => p.id)).not.toContain("scope:settings");
    // Members see Documents (founder, 17 Dec 2026), so the space's Data row
    // is theirs, and it opens the one Data page they may open, Documents
    // in this space (the scope sidebar's own row), never the admin's /data.
    // That row and its only page share one address, so the bar holds ONE
    // entry for it: the Documents page, found by its name and by "Data".
    const documents = pages.find(
      (p) => p.path === `/documents?space=${SPACE}&scope=workspace%3A${SPACE}`
    );
    expect(documents).toEqual(
      expect.objectContaining({
        id: "scope:page:documents",
        subtitle: "Space · S:data",
        keywords: ["S:data", "Space"],
      })
    );
    expect(pages.map((p) => p.id)).not.toContain("scope:section:data");
    for (const p of pages) expect(pathOnly(p.path), p.id).not.toBe("/data");
    // Views and Building blocks are admin pages: never a member's door.
    // Display opens on the one page of it they may open, Pages.
    for (const id of ["scope:page:views", "scope:page:buildingBlocks"])
      expect(pages.map((p) => p.id)).not.toContain(id);
    expect(pages.find((p) => p.id === "scope:page:pages")?.path).toBe(
      `/pages?space=${SPACE}&scope=workspace%3A${SPACE}`
    );
  });

  it("a project: its Home, its sections, no Settings (a project has none yet)", () => {
    const scope = { kind: "project" as const, id: PROJECT };
    const pages = hostPages({ role: "admin", opens: "admin", scope, words });
    expect(pages[0]).toEqual(
      expect.objectContaining({
        id: "scope:home",
        path: `/projects/${PROJECT}`,
        subtitle: "Project",
      })
    );
    expect(pages.map((p) => p.id)).not.toContain("scope:settings");
    expect(pages.find((p) => p.id === "scope:section:engine")?.path).toBe(
      `/engine?scope=project%3A${PROJECT}`
    );
  });

  it("the scope is the page's project, else its space, else none", () => {
    expect(hostPagesScope({ workspaceId: SPACE, projectId: PROJECT })).toEqual({
      kind: "project",
      id: PROJECT,
    });
    expect(hostPagesScope({ workspaceId: SPACE, projectId: null })).toEqual({
      kind: "workspace",
      id: SPACE,
    });
    expect(hostPagesScope({ workspaceId: null, projectId: null })).toBeNull();
  });
});

describe("the pages fit the contract", () => {
  it("every page passes the frame's parser and the most a viewer gets fits one show", () => {
    const context = { workspaceId: SPACE, projectId: null, anchor: null };
    const pages = hostPages({
      role: "admin",
      opens: "admin",
      scope: { kind: "workspace", id: SPACE },
      words: {
        section: (s) => s.label,
        page: (i) => i.label,
        scopeRow: (row) => (row === "home" ? "Home" : "Settings"),
        scope: (kind) => (kind === "workspace" ? "Space" : "Project"),
      },
    });
    expect(pages.length).toBeLessThanOrEqual(COMMAND_BAR_PAGES_MAX);
    const sent = commandBarMessage(true, context, "", pages);
    expect(sent.pages).toEqual(pages);
    expect(parseCommandBarMessage(sent)?.pages).toEqual(pages);
    expect(new Set(pages.map((p) => p.id)).size).toBe(pages.length);
  });
});
