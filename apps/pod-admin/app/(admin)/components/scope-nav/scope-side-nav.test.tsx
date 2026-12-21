/**
 * The scope's sidebar as drawn (plan c3968cb8 S2): the shell swaps the
 * pod's nav for it on a space's or a project's page and gives it back
 * everywhere else; each state says what it is (loading, not found, failed
 * with Retry, a part failed, an empty space invites).
 *
 * Data, Display and Engine are the pod sidebar's own sections (its row,
 * its arrow, its pages, its words), each door carrying the scope; Chats
 * always show (founder, 9 Dec 2026), and #1755's per-browser hide is
 * forgotten.
 *
 * Not covered: the reads themselves (`use-scope-nav.ts`, mocked here; the
 * seam from their answers is `scope-shape.test.ts`), the phone drawer's
 * opening (HeroUI's Drawer draws nothing on the server), and the clicks
 * (the arrows: `side-nav-sections.test.tsx` holds `useOpenSections`).
 */
import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { spaceNav } from "@synap-core/types/space-nav";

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
vi.mock("../side-nav-badges", () => ({ useConsoleBadges: () => ({}) }));
const state = vi.hoisted(() => ({ current: { status: "loading" } as unknown }));
vi.mock("./use-scope-nav", () => ({ useScopeNav: () => state.current }));

import { en } from "./copy";
import { en as shell } from "../copy";
import { ConsoleRoleProvider } from "../side-nav-role";
import {
  forgetHiddenChats,
  RETIRED_HIDDEN_CHATS_KEY,
  ScopeNavView,
} from "./scope-side-nav";
import { ShellSideNav } from "./shell-nav";
import type { ScopeNavState } from "./use-scope-nav";

const WS = "808939d1-86b3-4c52-a153-ae06ece2c54e";
const scope = { kind: "workspace", id: WS } as const;
const retry = () => {};

function ready(
  over: Parameters<typeof spaceNav>[0] = { scope }
): ScopeNavState {
  return {
    status: "ready",
    name: "Sales",
    nav: spaceNav({ ...over, scope }),
    retry,
  };
}
const draw = (s: ScopeNavState, size: "column" | "sheet" = "column") =>
  renderToStaticMarkup(
    <ConsoleRoleProvider role="admin">
      <ScopeNavView scope={scope} state={s} size={size} />
    </ConsoleRoleProvider>
  );

/** The `<a>` tag with this href, or null. */
function link(html: string, href: string): string | null {
  return (
    (html.match(/<a [^>]*>/g) ?? []).find((a) =>
      a.includes(`href="${href.replace(/&/g, "&amp;")}"`)
    ) ?? null
  );
}

describe("the shell's side nav", () => {
  it("is the space's own on its page, and the pod's again once you leave", () => {
    state.current = ready({ scope, chats: [] });
    at.path = `/workspaces/${WS}`;
    at.search = "";
    const inside = renderToStaticMarkup(<ShellSideNav />);
    expect(inside).toContain(`aria-label="${en["scope.nav.workspace"]}"`);
    expect(inside).not.toContain('data-nav="pod"');

    at.path = "/home";
    const outside = renderToStaticMarkup(<ShellSideNav />);
    expect(outside).toContain('data-nav="pod"');
    expect(outside).not.toContain(en["scope.nav.workspace"]);
  });

  it("stays the space's on a console page a row opened, and is the project's on a project", () => {
    at.path = "/processes/p1";
    at.search = `scope=workspace:${WS}`;
    expect(renderToStaticMarkup(<ShellSideNav />)).toContain(
      en["scope.nav.workspace"]
    );
    at.path = "/projects/d4b84ad8-6fbe-4c09-9cee-5715be1637d9";
    at.search = "";
    expect(renderToStaticMarkup(<ShellSideNav />)).toContain(
      en["scope.nav.project"]
    );
  });
});

describe("the scope's sidebar, by state", () => {
  it("ready, a space: back to the pod, the name, Home, Data, Display, Engine, its chats, Settings", () => {
    at.path = `/workspaces/${WS}`;
    at.search = "";
    const html = draw(
      ready({ scope, chats: [{ id: "c1", title: "Sales team" }] })
    );
    const order = [
      en["scope.back"],
      "Sales",
      en["scope.row.home"],
      shell["nav.section.data"],
      shell["nav.section.display"],
      shell["nav.section.engine"],
      en["scope.group.chats"],
      "Sales team",
      en["scope.row.settings"],
    ].map((w) => html.indexOf(`>${w}<`));
    expect(
      order.every((i) => i >= 0),
      JSON.stringify(order)
    ).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(html).toContain('href="/home"');
    expect(html).toContain(`href="/data?scope=workspace%3A${WS}"`);
    expect(html).toContain(`href="/engine?scope=workspace%3A${WS}"`);
    expect(html).toContain('href="/open/channel/c1"');
    // The chats cannot be hidden: no close on their heading, no way back
    // needed at the foot.
    expect(html).not.toMatch(/aria-label="Hide [^"]*"/);
    expect(html).not.toContain(">Show Chats<");
    // Data, Display and Engine carry the pod sidebar's arrow, closed here;
    // Display opens on its first page, Views.
    expect(html).toContain(
      `href="/views?space=${WS}&amp;scope=workspace%3A${WS}"`
    );
    for (const section of ["data", "display", "engine"]) {
      expect(html).toMatch(
        new RegExp(
          `data-scope-section="${section}"[\\s\\S]*?aria-expanded="false"`
        )
      );
    }
    // Where you are: Home, marked once.
    expect(html.match(/aria-current="page"/g)).toHaveLength(1);
    expect(html).not.toContain(en["scope.partial"]);
  });

  it("opens the section a console page inside the space belongs to, its page current and scoped", () => {
    at.path = "/processes";
    at.search = `space=${WS}&scope=workspace:${WS}`;
    const scoped = `scope=workspace%3A${WS}`;
    for (const size of ["column", "sheet"] as const) {
      const html = draw(ready({ scope, chats: [] }), size);
      // Engine's list is open, the pod sidebar's pages in it, each scoped.
      expect(link(html, `/processes?space=${WS}&${scoped}`)).toContain(
        'aria-current="page"'
      );
      expect(link(html, `/automations?${scoped}`), size).not.toBeNull();
      // Tools left Engine for a row of its own, outside a scope's sidebar.
      expect(link(html, `/tools?${scoped}`), size).toBeNull();
      // Its row is not the page you are on; Data's list stays closed.
      expect(link(html, `/engine?${scoped}`)).not.toContain("aria-current");
      expect(link(html, `/kinds?${scoped}`), size).toBeNull();
    }
    at.path = "/entities";
    at.search = `space=${WS}&scope=workspace:${WS}`;
    const data = draw(ready({ scope, chats: [] }));
    expect(link(data, `/kinds?${scoped}`)).not.toBeNull();
    expect(link(data, `/entities?space=${WS}&${scoped}`)).toContain(
      'aria-current="page"'
    );
    expect(data).toContain(`>${shell["nav.page.kinds"]}<`);
    at.path = `/workspaces/${WS}`;
    at.search = "";
  });

  it("always draws the chats, and forgets the hide #1755 kept in this browser", () => {
    const html = draw(
      ready({ scope, chats: [{ id: "c1", title: "Sales team" }] })
    );
    expect(html).toContain(`>${en["scope.group.chats"]}<`);
    expect(html).toContain('href="/open/channel/c1"');

    const kept = new Map([[RETIRED_HIDDEN_CHATS_KEY, "1"]]);
    forgetHiddenChats({ removeItem: (k) => void kept.delete(k) });
    expect(kept.has(RETIRED_HIDDEN_CHATS_KEY)).toBe(false);
    // A storage that throws is left alone, quietly.
    expect(() =>
      forgetHiddenChats({
        removeItem: () => {
          throw new Error("denied");
        },
      })
    ).not.toThrow();
  });

  it("a part that failed says so, with Retry, and the rest still draws", () => {
    const html = draw(ready({ scope, chats: null }));
    expect(html).toContain(en["scope.partial"]);
    expect(html).toContain(`>${en["scope.retry"]}<`);
    expect(html).toContain(`>${shell["nav.section.data"]}<`);
  });

  it("loading, failed and not found keep the way back, and only failed offers Retry", () => {
    for (const s of [
      { status: "loading" },
      { status: "failed", retry },
      { status: "notFound" },
    ] as ScopeNavState[]) {
      expect(draw(s)).toContain(`>${en["scope.back"]}<`);
    }
    expect(draw({ status: "loading" })).toContain(
      `aria-label="${en["scope.loading"]}"`
    );
    expect(draw({ status: "failed", retry })).toContain(
      en["scope.failed.workspace"]
    );
    expect(draw({ status: "failed", retry })).toContain(
      `>${en["scope.retry"]}<`
    );
    expect(draw({ status: "notFound" })).toContain(
      en["scope.notFound.workspace"]
    );
    expect(draw({ status: "notFound" })).not.toContain(en["scope.retry"]);
  });

  it("caps a long group, with Show more in place", () => {
    const html = draw(
      ready({
        scope,
        chats: Array.from({ length: 11 }, (_, i) => ({
          id: `c${i}`,
          title: `Room ${i}`,
        })),
      })
    );
    expect(html).toContain(">Room 7<");
    expect(html).not.toContain(">Room 8<");
    expect(html).toContain(">Show 3 more<");
  });

  it("a project's Goals heading is the door to its goals map; its Spaces heading, and a space's Chats, stay words", () => {
    const PR = "d4b84ad8-6fbe-4c09-9cee-5715be1637d9";
    const project = { kind: "project", id: PR } as const;
    at.path = `/projects/${PR}`;
    at.search = "";
    const html = renderToStaticMarkup(
      <ConsoleRoleProvider role="admin">
        <ScopeNavView
          scope={project}
          state={{
            status: "ready",
            name: "Launch",
            nav: spaceNav({
              scope: project,
              goals: [{ id: "g1", name: "First three clients" }],
              spaces: [{ id: WS, name: "Sales" }],
            }),
            retry,
          }}
          size="column"
        />
      </ConsoleRoleProvider>
    );
    expect(html).toMatch(
      new RegExp(
        `<a [^>]*href="/projects/${PR}/goals"[^>]*>${en["scope.group.goals"]}</a>`
      )
    );
    // Each goal opens inside the project, each space as the project's part
    // of it (21 Dec 2026).
    expect(html).toContain(`href="/projects/${PR}/goals/g1"`);
    expect(html).toContain(`href="/projects/${PR}/spaces/${WS}"`);
    expect(html).not.toContain('href="/open/track/g1"');
    expect(html).toMatch(
      new RegExp(`<p class="[^"]*">${en["scope.group.spaces"]}</p>`)
    );
    at.path = `/workspaces/${WS}`;
    const space = draw(
      ready({ scope, chats: [{ id: "c1", title: "Sales team" }] })
    );
    expect(space).toMatch(
      new RegExp(`<p class="[^"]*">${en["scope.group.chats"]}</p>`)
    );
  });
});
