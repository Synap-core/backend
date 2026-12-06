/**
 * The side nav draws sections (decision 8ec6b558): the groups' words, each
 * section's row, and the list of the section you are in, open on first
 * paint, its page marked current. A member gets their own rows only.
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
import { SideNav } from "./side-nav";
import { ConsoleRoleProvider } from "./side-nav-role";

function draw(role: "admin" | "member", at: string): string {
  pathname = at;
  return renderToStaticMarkup(
    <ConsoleRoleProvider role={role}>
      <SideNav />
    </ConsoleRoleProvider>
  );
}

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
      "nav.group.network",
      "nav.group.running",
    ] as const) {
      expect(html, key).toContain(en[key]);
    }
    for (const href of ["/data", "/engine", "/people", "/governance", "/pod"]) {
      expect(link(html, href), href).not.toBeNull();
    }
    expect(html).not.toContain("All tools");
  });

  it("opens the list of the section you are in, its page current and its row not", () => {
    const html = draw("admin", "/members");
    expect(link(html, "/members")).toContain('aria-current="page"');
    expect(link(html, "/people")).not.toContain("aria-current");
    // The arrow of People says its list is open; Pod's list is closed.
    expect(html).toMatch(
      /aria-expanded="true" aria-controls="nav-list-people"/
    );
    expect(html).toMatch(/aria-expanded="false" aria-controls="nav-list-pod"/);
    expect(link(html, "/audit"), "a closed list draws no rows").toBeNull();
  });

  it("marks a section's own page current on its row", () => {
    const html = draw("admin", "/pod");
    expect(link(html, "/pod")).toContain('aria-current="page"');
  });

  it("badges a section with its landing page's badge", () => {
    const html = draw("admin", "/home");
    const requests = html.match(/<a [^>]*href="\/review"[^>]*>[\s\S]*?<\/a>/);
    expect(requests?.[0]).toContain(">3<");
  });

  it("gives a member their own rows only", () => {
    const html = draw("member", "/home");
    expect(link(html, "/my-devices")).not.toBeNull();
    expect(link(html, "/my-connections")).not.toBeNull();
    for (const href of ["/pod", "/data", "/devices", "/applications"]) {
      expect(link(html, href), href).toBeNull();
    }
  });
});
