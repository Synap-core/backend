/**
 * The scope's sidebar as drawn (plan c3968cb8 S2): the shell swaps the
 * pod's nav for it on a space's or a project's page and gives it back
 * everywhere else; each state says what it is (loading, not found, failed
 * with Retry, a part failed, an empty space invites).
 *
 * Not covered: the reads themselves (`use-scope-nav.ts`, mocked here; the
 * seam from their answers is `scope-shape.test.ts`), the phone drawer's
 * opening (HeroUI's Drawer draws nothing on the server), and the click.
 */
import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { spaceNav } from "@synap-core/types/space-nav";
import { resolveObjectNounPlural } from "@synap-core/types/vocabulary";

const at = vi.hoisted(() => ({ path: "/home", search: "" }));
vi.mock("next/navigation", () => ({
  usePathname: () => at.path,
  useRouter: () => ({ replace() {}, push() {} }),
  useSearchParams: () => new URLSearchParams(at.search),
}));
vi.mock("../side-nav", () => ({
  SideNav: () => <nav data-nav="pod" />,
  NavDrawer: () => null,
}));
const state = vi.hoisted(() => ({ current: { status: "loading" } as unknown }));
vi.mock("./use-scope-nav", () => ({ useScopeNav: () => state.current }));

import { en } from "./copy";
import { ScopeNavView } from "./scope-side-nav";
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
const draw = (s: ScopeNavState) =>
  renderToStaticMarkup(<ScopeNavView scope={scope} state={s} size="column" />);

describe("the shell's side nav", () => {
  it("is the space's own on its page, and the pod's again once you leave", () => {
    state.current = ready({ scope, intent: { produces: ["lead"] } });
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
  it("ready: back to the pod, the name, Home, the kinds with their processes, the doors, Settings", () => {
    at.path = `/workspaces/${WS}`;
    at.search = "";
    const html = draw(
      ready({
        scope,
        intent: { produces: ["lead"] },
        processes: [{ id: "p1", name: "Find leads", subjectKind: "lead" }],
        views: [{ id: "v1", name: "Pipeline" }],
        chats: [{ id: "c1", title: "Sales team" }],
      })
    );
    const order = [
      en["scope.back"],
      "Sales",
      en["scope.row.home"],
      resolveObjectNounPlural("lead", "en"),
      "Find leads",
      en["scope.group.views"],
      "Pipeline",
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
    expect(html).toContain('href="/open/view/v1"');
    expect(html).toContain(`href="/processes/p1?scope=workspace%3A${WS}"`);
    // Where you are: Home, marked once.
    expect(html.match(/aria-current="page"/g)).toHaveLength(1);
    expect(html).not.toContain(en["scope.partial"]);
  });

  it("an empty space invites to add a kind", () => {
    const html = draw(
      ready({
        scope,
        intent: { produces: [] },
        heldKinds: [],
        sidebarItems: [],
      })
    );
    expect(html).toContain(en["scope.addKind.hint"]);
    expect(html).toContain(`>${en["scope.row.addKind"]}<`);
  });

  it("a part that failed says so, with Retry, and the rest still draws", () => {
    const html = draw(
      ready({ scope, intent: { produces: ["lead"] }, views: null })
    );
    expect(html).toContain(en["scope.partial"]);
    expect(html).toContain(`>${en["scope.retry"]}<`);
    expect(html).toContain(`>${resolveObjectNounPlural("lead", "en")}<`);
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

  it("caps a long group, with Show all where a page lists them", () => {
    const html = draw(
      ready({
        scope,
        heldKinds: Array.from({ length: 11 }, (_, i) => ({
          profileSlug: `k${i}`,
          count: 20 - i,
        })),
      })
    );
    expect(html).toContain(`>${en["scope.showAll"]}<`);
    expect(html).toContain(
      `href="/entities?space=${WS}&amp;scope=workspace%3A${WS}"`
    );
    expect(html).not.toContain(`>${resolveObjectNounPlural("k10", "en")}<`);
  });
});
