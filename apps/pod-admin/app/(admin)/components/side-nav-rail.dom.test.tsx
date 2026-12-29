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
  // framer-motion still asks the old listener names.
  vi.stubGlobal("matchMedia", () => ({
    matches: false,
    addEventListener() {},
    removeEventListener() {},
    addListener() {},
    removeListener() {},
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
  // One mount per section: a menu left open would answer for the next one.
  it.each(sectionsWithPages(role).map((v) => [v.section.id, v] as const))(
    "%s opens its pages, its own page first",
    async (_id, view) => {
      await act(async () => {
        root.render(
          <ConsoleRoleProvider role={role}>
            <SideNav />
          </ConsoleRoleProvider>
        );
      });
      const trigger = host.querySelector<HTMLElement>(
        `button[aria-haspopup][aria-label="${view.section.label}"]`
      );
      expect(trigger).not.toBeNull();
      await act(async () => trigger!.click());
      const hrefs = [...document.querySelectorAll('[role="menu"] a[href]')].map(
        (a) => a.getAttribute("href")
      );
      expect(hrefs[0]).toBe(view.href);
      for (const page of view.pages) expect(hrefs).toContain(page.href);
    }
  );

  it("has Views among them: the door a tablet had lost", () => {
    expect(
      sectionsWithPages(role).some((v) =>
        v.pages.some((p) => p.href === navHref("views"))
      )
    ).toBe(true);
  });
});
