/**
 * A project's console page (plan d6587451, wave 3): `/open/project/<id>`
 * lands a pod admin here (`openRedirect`). It opens DIRECTLY on the project's
 * Home (design note 39964291 §3, founder 22 Dec 2026): no avatar, title,
 * description or breadcrumb above it (the top bar's lens carries them), the
 * Map and What happened are rows of its sidebar, and with no Home there is ONE
 * invitation and nothing else.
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
const map = readFileSync(
  fileURLToPath(new URL("./map/page.tsx", import.meta.url)),
  "utf8"
);

describe("the project page", () => {
  it("is where a pod admin's project link lands, and only a pod admin opens it", () => {
    const to = openRedirect(parseOpenParams("project", UUID), true);
    expect(to).toBe(`/projects/${UUID}`);
    expect(routeAccess(to!)).toBe("admin");
  });

  it("opens directly on its Home: a hidden h1, the Home, the picker, nothing above or below", () => {
    expect(page).toContain('<h1 className="sr-only">{project.name}</h1>');
    expect(page).toContain("<ScopeHome");
    expect(page).toContain("scope={homeScope}");
    expect(page).toContain("control={homeControl}");
    // The header block left the page: the lens header says where you are.
    for (const gone of [
      "<PageHeader",
      "<ObjectHeader",
      "EditableIdentityMark",
      "ChangeHomeButton",
      "<SpaceMap",
      "<HappenedSection",
    ])
      expect(page).not.toContain(gone);
    expect(page.indexOf("<h1")).toBeLessThan(page.indexOf("<ScopeHome"));
    expect(page.indexOf("<ScopeHome")).toBeLessThan(
      page.indexOf("<HomePicker")
    );
  });

  it("offers the map as the invitation's quiet door, and follows an old ?layer= link to the Map page", () => {
    expect(page).toContain("mapHref={`/projects/");
    expect(page).toContain('parseMapLayer(useSearchParams().get("layer"))');
    expect(page).toContain("/map?layer=${layer}");
    expect(page).toContain("router.replace(");
  });

  it("keeps the project's Map and History on their own pages, History's Show all unchanged", () => {
    expect(map).toMatch(
      /<SpaceMap\s+anchor=\{\{ kind: "project", id: project\.id \}\}/
    );
    expect(map).toContain("layer={layer}");
    expect(projectHistoryHref("p1", "last-7-days", "last-7-days")).toBe(
      "/projects/p1/history"
    );
    expect(projectHistoryHref("p1", "today", "last-7-days")).toBe(
      "/projects/p1/history?range=today"
    );
    expect(routeAccess("/projects/p1/map")).toBe(routeAccess("/projects/p1"));
    expect(routeAccess("/projects/p1/history")).toBe(
      routeAccess("/projects/p1")
    );
  });
});

describe("a space seen through the project", () => {
  const pair = readFileSync(
    fileURLToPath(new URL("./spaces/[spaceId]/page.tsx", import.meta.url)),
    "utf8"
  );
  it("opens directly on the Home narrowed to the project, with no header block, link or note", () => {
    expect(pair).toContain('<h1 className="sr-only">{space.name}</h1>');
    expect(pair).toContain("projectFilter={project.id}");
    for (const gone of [
      "<ObjectHeader",
      "<Link",
      "lens.unfiltered",
      'role="note"',
    ])
      expect(pair).not.toContain(gone);
  });
});
