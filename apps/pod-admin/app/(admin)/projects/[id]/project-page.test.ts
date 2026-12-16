/**
 * A project's console page (plan d6587451, wave 3): `/open/project/<id>`
 * lands a pod admin here (`openRedirect`), it is a pod-admin page like the
 * space page. It opens on the project's Home (wave eb60e1fd lane H: what is
 * bound, else the invitation to make one), its map under it (founder, 9 Dec
 * 2026: "I really wanted to back the map view"): the bundle's `space-map`
 * cell anchored to the project (so its reads take the project lens), with
 * the link's `?layer=` focus.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { projectHistoryHref } from "../../../_lib/happened/happened-model";
import { routeAccess } from "../../../../lib/route-policy";
import { openRedirect, parseOpenParams } from "../../../open/open-params";

const UUID = "33333333-3333-4333-8333-333333333333";
const page = readFileSync(
  fileURLToPath(new URL("./page.tsx", import.meta.url)),
  "utf8"
);

describe("the project page", () => {
  it("is where a pod admin's project link lands, and only a pod admin opens it", () => {
    const to = openRedirect(parseOpenParams("project", UUID), true);
    expect(to).toBe(`/projects/${UUID}`);
    expect(routeAccess(to!)).toBe("admin");
  });

  it("opens on its Home with the project's map under it, focused by ?layer=", () => {
    // The Home is mounted on the page's scope, with its picker control
    // (the invitation's and an undrawable Home's door; lane H3).
    expect(page).toContain(
      "<ScopeHome scope={homeScope} control={homeControl} />"
    );
    expect(page).toMatch(
      /<SpaceMap\s+anchor=\{\{ kind: "project", id: project\.id \}\}/
    );
    expect(page.indexOf("<ScopeHome")).toBeLessThan(page.indexOf("<SpaceMap"));
    expect(page).toContain('parseMapLayer(useSearchParams().get("layer"))');
    expect(page).toContain("layer={layer}");
    // No tabs: the map is on the Home, and an old map link stays here.
    expect(page).not.toContain('key: "map"');
    expect(page).not.toContain("router.replace(");
  });

  it("ends with what happened in it, its Show all the project's History page", () => {
    expect(page).toContain("<HappenedSection");
    expect(page).toContain("scope={{ projectId: project.id }}");
    expect(page.indexOf("<SpaceMap")).toBeLessThan(
      page.indexOf("<HappenedSection")
    );
    expect(projectHistoryHref("p1", "last-7-days", "last-7-days")).toBe(
      "/projects/p1/history"
    );
    expect(projectHistoryHref("p1", "today", "last-7-days")).toBe(
      "/projects/p1/history?range=today"
    );
    expect(routeAccess("/projects/p1/history")).toBe(
      routeAccess("/projects/p1")
    );
  });
});
