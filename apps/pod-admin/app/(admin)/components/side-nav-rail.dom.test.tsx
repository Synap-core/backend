// @vitest-environment jsdom
/**
 * The rail (a tablet, or the collapsed menu) hides the lists under the
 * sections, so a section with pages opens them as a menu from its icon, its
 * own page first. Rules out a page with no door there: Views, Agents, a
 * member's Skills.
 */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({
  usePathname: () => "/home",
  useRouter: () => ({ replace() {}, push() {} }),
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("next/link", () => ({
  default: (props: Record<string, unknown>) => <a {...props} />,
}));
vi.mock("./side-nav-badges", () => ({ useConsoleBadges: () => ({}) }));

import { navFor, navHref } from "../../../lib/console-nav";
import { SideNav } from "./side-nav";
import { ConsoleRoleProvider } from "./side-nav-role";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let host: HTMLDivElement;
beforeEach(() => {
  vi.stubGlobal("matchMedia", () => ({
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  }));
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});

const sectionsWithPages = (role: "admin" | "member") =>
  navFor(role)
    .flatMap((g) => g.sections)
    .filter((v) => v.pages.length > 0);

describe.each(["admin", "member"] as const)("the %s rail", (role) => {
  it("opens every section's pages, its own page first", async () => {
    await act(async () => {
      root.render(
        <ConsoleRoleProvider role={role}>
          <SideNav />
        </ConsoleRoleProvider>
      );
    });
    const sections = sectionsWithPages(role);
    expect(sections.length).toBeGreaterThan(0);
    for (const view of sections) {
      const trigger = host.querySelector<HTMLElement>(
        `button[aria-haspopup][aria-label="${view.section.label}"]`
      );
      expect(trigger, view.section.id).not.toBeNull();
      await act(async () => trigger!.click());
      const hrefs = [...document.querySelectorAll('[role="menu"] a[href]')].map(
        (a) => a.getAttribute("href")
      );
      expect(hrefs[0], view.section.id).toBe(view.href);
      for (const page of view.pages) {
        expect(hrefs, view.section.id).toContain(page.href);
      }
      await act(async () => {
        document.activeElement!.dispatchEvent(
          new KeyboardEvent("keydown", { key: "Escape", bubbles: true })
        );
        document.activeElement!.dispatchEvent(
          new KeyboardEvent("keyup", { key: "Escape", bubbles: true })
        );
      });
    }
    // Views is one of them: the door a tablet had lost.
    expect(
      sections.some((v) => v.pages.some((p) => p.href === navHref("views")))
    ).toBe(true);
  });
});
