/**
 * The side nav draws sections (decision 8ec6b558): the groups' words, each
 * section's row, and the list of the section you are in, open on first
 * paint, its page marked current; and Settings at its foot (decision
 * 7020a986), whose pages have their own menu (`settings-side-nav.test.tsx`).
 * An owner viewing as a member is drawn a member's menu, no more.
 *
 * Not covered: the arrow's click and the browser's remembered lists (no
 * browser here); `useOpenSections` reads and writes `NAV_OPEN_KEY` once
 * mounted.
 */
import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

let pathname = "/members";
vi.mock("next/navigation", () => ({
  usePathname: () => pathname,
  useRouter: () => ({ replace() {}, push() {} }),
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("./side-nav-badges", () => ({
  useConsoleBadges: () => ({ review: { count: 3, text: "3", tone: "review" } }),
}));

import { en } from "./copy";
import { isSectionOpen, SideNav, toggleSectionChoice } from "./side-nav";
import { ConsoleRoleProvider } from "./side-nav-role";
import type { ViewAs } from "../../../lib/route-policy";

function draw(role: "admin" | "member", at: string, view?: ViewAs): string {
  pathname = at;
  return renderToStaticMarkup(
    <ConsoleRoleProvider role={role} view={view}>
      <SideNav />
    </ConsoleRoleProvider>
  );
}

/** What is set up once: Settings holds it, never a row of the menu. */
const IN_SETTINGS = [
  "/permissions",
  "/applications",
  "/devices",
  "/sources",
  "/intelligence",
  "/status",
  "/safety",
  "/updates",
  "/my-connections",
  "/my-devices",
];

/** Every `<a>` of the markup with this href (a section's row and its first page share one). */
function links(html: string, href: string): string[] {
  return (html.match(/<a [^>]*>/g) ?? []).filter((a) =>
    a.includes(`href="${href}"`)
  );
}

/** The `<a>` tags of the markup, by href. */
function link(html: string, href: string): string | null {
  const anchors = html.match(/<a [^>]*>/g) ?? [];
  expect(anchors.length).toBeGreaterThan(0);
  return anchors.find((a) => a.includes(`href="${href}"`)) ?? null;
}

describe("the side nav's sections", () => {
  it("draws an admin's groups and sections, and Settings at the foot", () => {
    const html = draw("admin", "/home");
    for (const key of ["nav.group.work", "nav.group.pod"] as const) {
      expect(html, key).toContain(en[key]);
    }
    for (const href of [
      "/interfaces",
      "/data",
      "/engine",
      "/knowhow",
      "/tools",
      "/members",
      "/marketplace",
      "/settings/security",
    ]) {
      expect(link(html, href), href).not.toBeNull();
    }
    for (const href of IN_SETTINGS) expect(link(html, href), href).toBeNull();
    expect(html).toContain(`>${en["nav.settings"]}<`);
  });

  it("opens the list of the section you are in, its page current and its row not", () => {
    const html = draw("admin", "/knowhow/rules");
    expect(link(html, "/knowhow/rules")).toContain('aria-current="page"');
    expect(link(html, "/knowhow")).not.toContain("aria-current");
    // The arrow of Know-how says its list is open; Data's is closed.
    expect(html).toMatch(
      /aria-expanded="true" aria-controls="nav-list-knowhow"/
    );
    // A closed list is not in the page: its arrow names no element.
    const dataArrow = html.match(
      /<button[^>]*aria-label="Show the pages in Data"[^>]*>/
    )?.[0];
    expect(dataArrow).toContain('aria-expanded="false"');
    expect(dataArrow).not.toContain("aria-controls");
    expect(link(html, "/kinds"), "a closed list draws no rows").toBeNull();
  });

  it("marks a section's own page current on its row", () => {
    const html = draw("admin", "/interfaces");
    expect(link(html, "/interfaces")).toContain('aria-current="page"');
  });

  it("badges a section with its landing page's badge", () => {
    const html = draw("admin", "/home");
    const requests = html.match(/<a [^>]*href="\/review"[^>]*>[\s\S]*?<\/a>/);
    expect(requests?.[0]).toContain(">3<");
  });

  it("gives a member the doors they may open, and Settings", () => {
    const html = draw("member", "/home");
    for (const href of [
      "/home",
      "/review",
      "/workspaces",
      "/projects",
      "/interfaces",
      "/data",
      // Know-how leads to the first page of it a member opens.
      "/processes",
      "/tools",
      "/members",
      "/settings/security",
    ]) {
      expect(link(html, href), href).not.toBeNull();
    }
    // Admin pages and admin hubs are never offered: no dead doors.
    for (const href of [
      ...IN_SETTINGS,
      "/engine",
      "/knowhow",
      "/marketplace",
    ]) {
      expect(link(html, href), href).toBeNull();
    }
    const data = draw("member", "/entities");
    expect(link(data, "/documents")).not.toBeNull();
    expect(link(data, "/kinds")).toBeNull();
  });

  it("draws an owner who views as a member exactly a member's menu", () => {
    for (const at of ["/home", "/entities", "/processes", "/agents"]) {
      expect(
        draw("member", at, { podRole: "owner", viewAs: "member" }),
        at
      ).toBe(draw("member", at));
    }
  });

  it("marks Views on its page, and Building blocks on a part's page (never both)", () => {
    const current = (html: string, href: string) =>
      links(html, href).filter((a) => a.includes('aria-current="page"'));
    const views = draw("admin", "/views");
    expect(current(views, "/views")).toHaveLength(1);
    expect(current(views, "/building-blocks")).toHaveLength(0);
    const blocks = draw("admin", "/building-blocks/cells");
    expect(current(blocks, "/building-blocks")).toHaveLength(1);
    expect(current(blocks, "/views")).toHaveLength(0);
  });

  it("marks People, not Team's row, on the page they share", () => {
    const team = links(draw("admin", "/members"), "/members");
    expect(team).toHaveLength(2);
    expect(team.filter((a) => a.includes('aria-current="page"'))).toHaveLength(
      1
    );
  });

  it("lights Requests on History, the past one step behind the present", () => {
    const html = draw("admin", "/history");
    expect(link(html, "/review")).toContain('aria-current="page"');
    expect(link(html, "/history"), "History has no row").toBeNull();
  });
});

describe("which section lists are open", () => {
  it("opens the section you are in, and only it, until an arrow is pressed", () => {
    expect(isSectionOpen({}, "permissions", "permissions")).toBe(true);
    expect(isSectionOpen({}, "safety", "permissions")).toBe(false);
    expect(isSectionOpen({}, "safety", null)).toBe(false);
  });

  it("remembers only what the arrows chose: visiting a section never pins it open", () => {
    // Open Safety by its arrow while on Permissions, then move to Data.
    const choices = toggleSectionChoice({}, "safety", "permissions");
    expect(choices).toEqual({ safety: true });
    expect(isSectionOpen(choices, "safety", "data")).toBe(true);
    // Permissions was open only because you were in it.
    expect(isSectionOpen(choices, "permissions", "data")).toBe(false);
  });

  it("closes the section you are in when its arrow says so, and keeps it closed", () => {
    const choices = toggleSectionChoice({}, "permissions", "permissions");
    expect(choices).toEqual({ permissions: false });
    expect(isSectionOpen(choices, "permissions", "permissions")).toBe(false);
  });
});
