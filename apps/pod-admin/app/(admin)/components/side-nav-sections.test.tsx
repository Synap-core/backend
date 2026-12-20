/**
 * The side nav draws sections (decision 8ec6b558): the groups' words, each
 * section's row, and the list of the section you are in, open on first
 * paint, its page marked current. The member console (founder, 15 Dec
 * 2026) is Your pod, Team, Apps and Devices: whole for an owner who keeps
 * operations off, only the doors a plain member may open for them.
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
import { ConsoleRoleProvider, OwnerOperationsProvider } from "./side-nav-role";

function draw(
  role: "admin" | "member",
  at: string,
  operations: "on" | "off" | null = null
): string {
  pathname = at;
  return renderToStaticMarkup(
    <ConsoleRoleProvider role={role}>
      <OwnerOperationsProvider choice={operations}>
        <SideNav />
      </OwnerOperationsProvider>
    </ConsoleRoleProvider>
  );
}

/** Hrefs no member-console viewer is offered: Sources, AI providers, Running the pod. */
const OPERATIONS_ONLY = [
  "/sources",
  "/intelligence",
  "/marketplace",
  "/status",
  "/safety",
  "/updates",
];

/** The `<a>` tags of the markup, by href. */
function link(html: string, href: string): string | null {
  const anchors = html.match(/<a [^>]*>/g) ?? [];
  expect(anchors.length).toBeGreaterThan(0);
  return anchors.find((a) => a.includes(`href="${href}"`)) ?? null;
}

describe("the side nav's sections", () => {
  it("draws an admin's groups and sections, without the All tools switch", () => {
    const html = draw("admin", "/home");
    for (const key of [
      "nav.group.work",
      "nav.group.pod",
      "nav.group.team",
      "nav.group.network",
      "nav.group.running",
    ] as const) {
      expect(html, key).toContain(en[key]);
    }
    for (const href of [
      "/data",
      "/engine",
      "/knowhow",
      "/status",
      "/safety",
      "/members",
      "/permissions",
      "/tools",
      "/intelligence",
      "/updates",
    ]) {
      expect(link(html, href), href).not.toBeNull();
    }
    expect(html).not.toContain("All tools");
  });

  it("opens the list of the section you are in, its page current and its row not", () => {
    const html = draw("admin", "/approvals");
    expect(link(html, "/approvals")).toContain('aria-current="page"');
    expect(link(html, "/permissions")).not.toContain("aria-current");
    // The arrow of Permissions says its list is open; Safety's is closed.
    expect(html).toMatch(
      /aria-expanded="true" aria-controls="nav-list-permissions"/
    );
    // A closed list is not in the page: its arrow names no element.
    const safetyArrow = html.match(
      /<button[^>]*aria-label="Show the pages in Safety"[^>]*>/
    )?.[0];
    expect(safetyArrow).toContain('aria-expanded="false"');
    expect(safetyArrow).not.toContain("aria-controls");
    expect(link(html, "/audit"), "a closed list draws no rows").toBeNull();
  });

  it("marks a section's own page current on its row", () => {
    const html = draw("admin", "/status");
    expect(link(html, "/status")).toContain('aria-current="page"');
  });

  it("badges a section with its landing page's badge", () => {
    const html = draw("admin", "/home");
    const requests = html.match(/<a [^>]*href="\/review"[^>]*>[\s\S]*?<\/a>/);
    expect(requests?.[0]).toContain(">3<");
  });

  it("gives an owner who keeps operations off Your pod, Team, Apps and Devices whole (founder, 15 Dec 2026)", () => {
    const html = draw("member", "/home", "off");
    for (const href of [
      "/home",
      "/review",
      "/workspaces",
      "/projects",
      "/data",
      "/engine",
      "/tools",
      "/knowhow",
      "/views",
      "/building-blocks",
      "/members",
      "/agents",
      "/permissions",
      "/applications",
      "/devices",
    ]) {
      expect(link(html, href), href).not.toBeNull();
    }
    for (const href of [...OPERATIONS_ONLY, "/my-connections", "/my-devices"]) {
      expect(link(html, href), href).toBeNull();
    }
    for (const key of [
      "nav.group.pod",
      "nav.group.team",
      "nav.group.network",
    ] as const) {
      expect(html, key).toContain(en[key]);
    }
    expect(html).not.toContain(en["nav.group.running"]);
  });

  it("gives a plain member the same console, only the doors they may open", () => {
    const html = draw("member", "/home");
    for (const href of [
      "/home",
      "/review",
      "/workspaces",
      "/projects",
      // Engine and Know-how lead to their first page a member opens.
      "/processes",
      "/tools",
      "/knowhow/skills",
      "/members",
      // Their OWN apps and devices.
      "/my-connections",
      "/my-devices",
    ]) {
      expect(link(html, href), href).not.toBeNull();
    }
    // Admin pages and admin hubs are never offered: no dead doors.
    for (const href of [
      ...OPERATIONS_ONLY,
      "/data",
      "/engine",
      "/knowhow",
      "/views",
      "/building-blocks",
      "/agents",
      "/permissions",
      "/applications",
      "/devices",
    ]) {
      expect(link(html, href), href).toBeNull();
    }
    expect(html).toContain(en["nav.group.pod"]);
    expect(html).not.toContain(en["nav.group.running"]);
  });

  it("previews, for an owner who runs operations, what a plain member sees", () => {
    // The member preview shrinks the shown role while the choice is `on`:
    // it opens what a member opens, never the owner's full sections.
    const html = draw("member", "/home", "on");
    expect(link(html, "/my-devices")).not.toBeNull();
    for (const href of ["/data", "/agents", "/devices"]) {
      expect(link(html, href), href).toBeNull();
    }
  });

  it("marks Views on its page, and Building blocks on a part's page (never both)", () => {
    const views = draw("admin", "/views");
    expect(link(views, "/views")).toContain('aria-current="page"');
    expect(link(views, "/building-blocks")).not.toContain("aria-current");
    const blocks = draw("admin", "/building-blocks/cells");
    expect(link(blocks, "/building-blocks")).toContain('aria-current="page"');
    expect(link(blocks, "/views")).not.toContain("aria-current");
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
