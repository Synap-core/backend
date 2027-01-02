/**
 * Settings' own menu (decision 7020a986): the shell draws it on every address
 * of Settings and nowhere else, each viewer is shown their groups, the page
 * they are on is marked, and Back leads to a page of the console outside
 * Settings.
 *
 * Not covered: the phone drawer's opening (HeroUI's Drawer is a portal, not
 * drawn on the server; its body is what is tested) and the browser's storage
 * itself (`cameFrom` is the rule over what it kept).
 */
import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

const at = vi.hoisted(() => ({ path: "/home", search: "" }));
vi.mock("next/navigation", () => ({
  usePathname: () => at.path,
  useRouter: () => ({ replace() {}, push() {} }),
  useSearchParams: () => new URLSearchParams(at.search),
}));
vi.mock("../side-nav", async (actual) => ({
  ...(await actual<typeof import("../side-nav")>()),
  SideNav: () => <nav data-nav="pod" />,
  NavDrawer: () => null,
}));
vi.mock("./use-scope-nav", () => ({
  useScopeNav: () => ({ status: "loading" }),
}));

import type { ConsoleRole, ViewAs } from "../../../../lib/route-policy";
import { en as shell } from "../copy";
import { ConsoleRoleProvider } from "../side-nav-role";
import { en } from "./copy";
import { cameFrom } from "./settings-came-from";
import { AllSettingsButton, SettingsNavBody } from "./settings-side-nav";
import { ShellSideNav } from "./shell-nav";

const YOU = [
  "/settings/security",
  "/settings/language",
  "/my-connections",
  "/my-devices",
  "/my-notifications",
  "/accounts",
  "/settings/review",
];
const POD = [
  "/settings/look",
  "/settings/renderers",
  "/settings/pod",
  "/permissions",
  "/approvals",
  "/applications",
  "/sources",
  "/devices",
  "/intelligence",
  "/keys",
  "/status",
  "/safety",
  "/updates",
  "/audit",
];
const OWNERSHIP = "/settings/ownership";

const anchors = (html: string) => html.match(/<a [^>]*>/g) ?? [];
const hrefs = (html: string) =>
  anchors(html).map((a) => /href="([^"]*)"/.exec(a)![1]!);

function menu(role: ConsoleRole, view: ViewAs, size: "column" | "sheet") {
  return renderToStaticMarkup(
    <ConsoleRoleProvider role={role} view={view}>
      <SettingsNavBody size={size} />
    </ConsoleRoleProvider>
  );
}

const VIEWERS: [string, ConsoleRole, ViewAs, string[]][] = [
  ["a member", "member", { podRole: null, viewAs: "member" }, YOU],
  [
    "an admin",
    "admin",
    { podRole: "admin", viewAs: "admin" },
    [...YOU, ...POD],
  ],
  [
    "the owner",
    "admin",
    { podRole: "owner", viewAs: "owner" },
    [...YOU, ...POD, OWNERSHIP],
  ],
  [
    "the owner viewing as an admin",
    "admin",
    { podRole: "owner", viewAs: "admin" },
    [...YOU, ...POD],
  ],
  [
    "the owner viewing as a member",
    "member",
    { podRole: "owner", viewAs: "member" },
    YOU,
  ],
];

describe("Settings' menu", () => {
  for (const [who, role, view, pages] of VIEWERS) {
    it(`shows ${who} exactly their pages, after the way back`, () => {
      at.path = "/settings/security";
      for (const size of ["column", "sheet"] as const) {
        expect(hrefs(menu(role, view, size)), size).toEqual([
          "/home",
          ...pages,
        ]);
      }
    });
  }

  it("with no role known, shows the person's own pages alone", () => {
    at.path = "/settings/security";
    // No provider: the level nobody stamped.
    const html = renderToStaticMarkup(<SettingsNavBody size="column" />);
    expect(hrefs(html)).toEqual(["/home", ...YOU]);
    expect(html).toContain(shell["settings.group.you"]);
    expect(html).not.toContain(shell["settings.group.running"]);
  });

  it("marks the page of Settings an address belongs to, and only it", () => {
    for (const [path, href] of [
      ["/settings/renderers", "/settings/renderers"],
      ["/settings/security/passkeys", "/settings/security"],
      ["/disk", "/status"],
      ["/permissions/roles/r1", "/permissions"],
      ["/my-devices/d1", "/my-devices"],
    ] as const) {
      at.path = path;
      const html = menu(
        "admin",
        { podRole: "admin", viewAs: "admin" },
        "sheet"
      );
      const current = anchors(html).filter((a) =>
        a.includes('aria-current="page"')
      );
      expect(current, path).toHaveLength(1);
      expect(current[0], path).toContain(`href="${href}"`);
    }
  });
});

describe("the shell", () => {
  it("draws Settings' menu on its addresses, the pod's nav elsewhere", () => {
    at.search = "";
    for (const path of [
      "/settings/review",
      "/status",
      "/disk",
      "/my-devices",
    ]) {
      at.path = path;
      const html = renderToStaticMarkup(<ShellSideNav />);
      expect(html, path).toContain(`aria-label="${shell["nav.settings"]}"`);
      expect(html, path).toContain(en["settings.back"]);
      expect(html, path).not.toContain('data-nav="pod"');
    }
    at.path = "/home";
    const home = renderToStaticMarkup(<ShellSideNav />);
    expect(home).toContain('data-nav="pod"');
    expect(home).not.toContain(en["settings.back"]);
  });

  it("offers All settings over a page of Settings only", () => {
    const button = () =>
      renderToStaticMarkup(<AllSettingsButton onOpen={() => {}} />);
    at.path = "/keys";
    expect(button()).toContain(en["settings.all"]);
    at.path = "/home";
    expect(button()).toBe("");
  });
});

describe("Back to your pod", () => {
  it("is the page kept, its query with it", () => {
    expect(cameFrom("/entities?space=w1")).toBe("/entities?space=w1");
  });

  it("is Home with nothing kept, a page of Settings, or another site", () => {
    for (const kept of [
      null,
      "",
      "/keys",
      "/settings/review?x=1",
      "//evil.example",
      "/\\evil.example",
      "https://evil.example",
      "javascript:alert(1)",
    ]) {
      expect(cameFrom(kept), String(kept)).toBe("/home");
    }
  });
});
