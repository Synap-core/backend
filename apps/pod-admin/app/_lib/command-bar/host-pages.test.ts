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
  settingsFor,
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
  settings: "Settings",
  settingsGroup: (g) => `G:${g.id}`,
  settingsPage: (p) => `T:${p.id}`,
  scopeRow: (row) => (row === "home" ? "Home" : "Settings"),
  scope: (kind) => (kind === "workspace" ? "Space" : "Project"),
};

const ADMIN = { role: "admin", viewAs: "owner" } as const;
const MEMBER = { role: "member", viewAs: "member" } as const;

const pathOnly = (path: string) => path.split("?")[0]!;

/** Every door of the menu for this viewer: each section's row and its pages. */
function navDoors(role: NavAudience): string[] {
  return navFor(role).flatMap((g) =>
    g.sections.flatMap((v) => [v.href, ...v.pages.map((p) => p.href)])
  );
}

describe("the bar's pages come from the nav", () => {
  // Pages a member may open that neither their menu nor their Settings lists.
  const MEMBER_UNLISTED = [
    "/history",
    "/automations",
    "/sources",
    "/marketplace",
  ];
  for (const [viewer, unlisted] of [
    [ADMIN, NAV_ITEMS.map((i) => i.href)],
    [MEMBER, MEMBER_UNLISTED],
  ] as const) {
    it(`on a pod-wide page they are the menu's doors, Settings' pages and the table's unlisted ones, no more, no fewer (${viewer.role})`, () => {
      const pages = hostPages({ ...viewer, scope: null, words });
      const doors = navDoors(viewer.role);
      expect(doors.length).toBeGreaterThan(3);
      const settings = settingsFor(viewer.role, viewer.viewAs).flatMap((g) =>
        g.pages.map((p) => p.href)
      );
      expect(settings.length).toBeGreaterThan(3);
      expect(pages.map((p) => p.path).sort()).toEqual(
        [...new Set([...doors, ...settings, ...unlisted])].sort()
      );
      // Each with the nav's words: a section by its name, a page by its
      // name with its section's beside it. Team opens on its first page, so
      // that page (People) is the one entry for the path, found by its own
      // name and by "Team".
      for (const g of navFor(viewer.role))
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

  it("says Settings on every page of Settings, and on the parts of one", () => {
    const pages = hostPages({ ...ADMIN, scope: null, words });
    expect(pages).toContainEqual({
      id: "settings:roles",
      title: "T:roles",
      path: "/permissions",
      subtitle: "Settings",
      keywords: ["Settings", "G:access"],
    });
    // Storage is a part of Status: found by its own name, and by "Status".
    expect(pages).toContainEqual({
      id: "page:storage",
      title: "P:storage",
      path: "/disk",
      subtitle: "Settings",
      keywords: ["Settings", "T:status"],
    });
    // A page a member keeps outside their Settings does not claim to be in it.
    const sources = hostPages({ ...MEMBER, scope: null, words }).find(
      (p) => p.path === "/sources"
    );
    expect(sources).toEqual({
      id: "page:sources",
      title: "P:sources",
      path: "/sources",
    });
  });

  it("offers Ownership to an owner viewing as themselves, and to nobody else", () => {
    const has = (
      viewer: Pick<Parameters<typeof hostPages>[0], "role" | "viewAs">
    ) =>
      hostPages({ ...viewer, scope: null, words }).some(
        (p) => p.path === "/settings/ownership"
      );
    expect(has(ADMIN)).toBe(true);
    expect(has({ role: "admin", viewAs: "admin" })).toBe(false);
    expect(has(MEMBER)).toBe(false);
  });

  it("every page of the nav table is one the bar finds, the ones with no sidebar row too", () => {
    const paths = hostPages({
      ...ADMIN,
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
        ...ADMIN,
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
        settings: t("nav.settings"),
        settingsGroup: (g) => t(`settings.group.${g.id}` as keyof typeof en),
        settingsPage: (p) => t(`settings.page.${p.id}` as keyof typeof en),
      };
      for (const viewer of [ADMIN, MEMBER])
        for (const p of hostPages({ ...viewer, scope: null, words: real }))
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
    const nav = (role: NavAudience): NavGroupView[] => {
      const groups = navFor(role);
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
      ...ADMIN,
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
      hostPages({ ...ADMIN, scope: null, words }).map((p) => p.path)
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
        ...MEMBER,
        scope,
        words,
      });
      expect(pages.length).toBeGreaterThan(0);
      for (const p of pages)
        expect(routeAccess(pathOnly(p.path)), p.path).not.toBe("admin");
    }
    const paths = hostPages({
      ...MEMBER,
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

  it("an admin is handed the admin pages", () => {
    const paths = hostPages({ ...ADMIN, scope: null, words }).map(
      (p) => p.path
    );
    expect(paths).toEqual(
      expect.arrayContaining(["/permissions", "/permissions/roles", "/kinds"])
    );
  });

  it("the route policy is asked again: a member page the nav would hand an admin path is dropped", () => {
    const nav = (role: NavAudience): NavGroupView[] => {
      const groups = navFor(role);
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
        ...MEMBER,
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
    const pages = hostPages({ ...ADMIN, scope, words });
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
    // The scope's pages come in the pod sidebar's order: Interfaces, Data,
    // Engine.
    const at = (id: string) => scoped.findIndex((p) => p.id === id);
    expect(at("scope:page:buildingBlocks")).toBeLessThan(
      at("scope:section:data")
    );
    expect(at("scope:section:data")).toBeLessThan(at("scope:section:engine"));
    // Interfaces and its pages open inside the space too: Building blocks
    // on its first part (its bare address redirects and drops the query).
    const inSpace = `space=${SPACE}&scope=workspace%3A${SPACE}`;
    // In a space Interfaces opens on Views, which stands for it: searchable
    // as "Views" and as "Interfaces" (its subtitle and keyword).
    expect(pages.map((p) => p.id)).not.toContain("scope:section:interfaces");
    expect(pages.find((p) => p.id === "scope:page:views")).toEqual(
      expect.objectContaining({
        subtitle: "Space · S:interfaces",
        keywords: ["S:interfaces", "Space"],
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
    const pages = hostPages({ ...MEMBER, scope, words });
    expect(pages[0]?.path).toBe(`/open/workspace/${SPACE}`);
    expect(pages.map((p) => p.id)).not.toContain("scope:settings");
    // The space's Data opens on its own page, with the records and documents
    // they may read; Kinds stays an admin's.
    const scoped = `scope=workspace%3A${SPACE}`;
    const byId = (id: string) => pages.find((p) => p.id === id)?.path;
    expect(byId("scope:section:data")).toBe(`/data?${scoped}`);
    expect(byId("scope:page:documents")).toBe(
      `/documents?space=${SPACE}&${scoped}`
    );
    expect(byId("scope:page:kinds")).toBeUndefined();
    expect(byId("scope:page:views")).toBe(`/views?space=${SPACE}&${scoped}`);
    expect(byId("scope:page:pages")).toBe(`/pages?space=${SPACE}&${scoped}`);
    // Engine is no section of a member's console.
    expect(byId("scope:section:engine")).toBeUndefined();
  });

  it("a project: its Home, its sections, no Settings (a project has none yet)", () => {
    const scope = { kind: "project" as const, id: PROJECT };
    const pages = hostPages({ ...ADMIN, scope, words });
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
      ...ADMIN,
      scope: { kind: "workspace", id: SPACE },
      words: {
        section: (s) => s.label,
        page: (i) => i.label,
        settings: "Settings",
        settingsGroup: (g) => g.label,
        settingsPage: (p) => p.label,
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
