/**
 * The space page opens on its Home (wave eb60e1fd lane H: what is bound, else
 * the invitation to make one): the first tab is the default `UrlTabs` lands
 * on. The space map is drawn on the Home, under it (founder, 9 Dec 2026:
 * "I really wanted to back the map view"), so there is no Map tab and an
 * old `?tab=map` link shows the Home; every other tab stays. The page
 * builds its tabs in this order, reads at the project page's width on its
 * Home, tells a missing space from a failed read, and says every word
 * through its catalog.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { catalogProblems, createT } from "@synap-core/types/i18n";
import { SPACE_MAP_CATALOGS } from "../../../../_lib/space-map/copy";

import {
  SPACE_TABS,
  spaceHistoryHref,
  spacePageWidth,
  spaceReadMissing,
  spaceTabHref,
  spaceTabShown,
  movedTabRedirect,
  spaceExceptionsHref,
  spaceKeysHref,
  spacePeopleHref,
} from "./space-tabs";

const { en, fr } = SPACE_MAP_CATALOGS;

const source = (path: string) =>
  readFileSync(fileURLToPath(new URL(path, import.meta.url)), "utf8");

describe("the space page's tabs", () => {
  it("open on the Home, keep every tab but the Map", () => {
    expect(SPACE_TABS[0]).toBe("home");
    expect([...SPACE_TABS].sort()).toEqual([
      "extensions",
      "history",
      "home",
      "overview",
    ]);
  });

  it("are the order the page draws; the Home holds the space map under it", () => {
    const page = readFileSync(
      fileURLToPath(new URL("../page.tsx", import.meta.url)),
      "utf8"
    );
    expect(page).toContain("tabs={SPACE_TABS.map((key) => tabsByKey[key])}");
    const home = page.slice(
      page.indexOf('key: "home"'),
      page.indexOf('key: "overview"')
    );
    // The Home is mounted on the page's scope, with its picker control
    // (the invitation's and an undrawable Home's door; lane H3).
    expect(home).toMatch(
      /<ScopeHome\s+scope=\{homeScope\}\s+control=\{homeControl\}\s+projectFilter=\{projectFilter\}\s+holdForFilter=\{holdForFilter\}\s+onShowAll=\{\(\) => setProject\(null\)\}\s+unbound=\{\s*isDefaultHome && \(\s*<DefaultHome\b/
    );
    // The map the Map tab drew before #1755, the same cell, under the Home,
    // focused by the link's ?layer=.
    expect(home).toMatch(
      /<SpaceMap\s+anchor=\{\{ kind: "workspace", id: ws\.id \}\}/
    );
    expect(home.indexOf("<ScopeHome")).toBeLessThan(home.indexOf("<SpaceMap"));
    // What happened is the Home's LAST section (Hub order: the past after
    // the present), its "Show all" the History tab on the same range.
    expect(home.indexOf("<SpaceMap")).toBeLessThan(
      home.indexOf("<HappenedSection")
    );
    expect(home).toContain("spaceHistoryHref(ws.id, range");
    expect(page).toContain(
      "<HappenedHistory scope={{ workspaceId: ws.id }} />"
    );
    expect(home).toContain("layer={layer}");
    expect(page).toContain('parseMapLayer(searchParams.get("layer"))');
    // An old map link stays on this page (no redirect to Data any more).
    expect(page).not.toContain("router.replace(");
    expect(page.match(/<SpaceMap\b/g)).toHaveLength(1);
    // The default Home shows a picture of the map, so the live one is not
    // drawn under it (never twice); a chosen Home keeps it.
    expect(home).toMatch(
      /\{liveMap && \(\s*<section\s+aria-labelledby="scope-home-map"/
    );
    expect(page).toMatch(
      /const liveMap = home\.state !== "loading" && \(!isDefaultHome \|\| !!layer\);/
    );
  });

  it("never prints the space's raw id under its title (finding d63cb782)", () => {
    const page = source("../page.tsx");
    expect(page).not.toMatch(/font-mono[^>]*>\s*\{ws\.id\}/);
  });
});

describe("the space page's width follows the tab shown", () => {
  it("the Home (no ?tab=, or a tab no one has, the old map's too) reads wide", () => {
    expect(spaceTabShown(null)).toBe("home");
    expect(spaceTabShown("nope")).toBe("home");
    expect(spaceTabShown("map")).toBe("home");
    expect(spacePageWidth(null)).toBe("wide");
    expect(spacePageWidth("")).toBe("wide");
    expect(spacePageWidth("nope")).toBe("wide");
  });

  it("every other tab keeps the console's column", () => {
    for (const tab of SPACE_TABS.filter((key) => key !== "home")) {
      expect(spaceTabShown(tab)).toBe(tab);
      expect(spacePageWidth(tab)).toBe("console");
    }
  });

  it("the page's shell takes that width", () => {
    const page = source("../page.tsx");
    expect(page).toContain("spacePageWidth(tab)");
    expect(page).toContain('const tab = searchParams.get("tab")');
    expect(page).toContain("<PageShell width={width}>");
  });
});

describe("a link to one tab of a space", () => {
  it("names the tab, the first one by omitting ?tab=", () => {
    expect(spaceTabHref("w1", "overview")).toBe("/workspaces/w1?tab=overview");
    expect(spaceTabHref("w1", "home")).toBe("/workspaces/w1");
  });

  it("the History tab keeps the Happened range, the default by omission", () => {
    expect(spaceHistoryHref("w1", "last-7-days", "last-7-days")).toBe(
      "/workspaces/w1?tab=history"
    );
    expect(spaceHistoryHref("w1", "this-month", "last-7-days")).toBe(
      "/workspaces/w1?tab=history&range=this-month"
    );
  });
});

describe("a space read that brought no space", () => {
  it("is not found when it answered NOT_FOUND or nothing: no Try again", () => {
    expect(spaceReadMissing(null)).toBe(true);
    expect(spaceReadMissing(undefined)).toBe(true);
    expect(spaceReadMissing({ data: { code: "NOT_FOUND" } })).toBe(true);
  });

  it("failed on any other error: Try again, never “not found”", () => {
    for (const code of ["INTERNAL_SERVER_ERROR", "FORBIDDEN", "TIMEOUT"]) {
      expect(spaceReadMissing({ data: { code } })).toBe(false);
    }
    // A network failure carries no tRPC code at all.
    expect(spaceReadMissing({ data: null })).toBe(false);
  });

  it("the page offers Try again only on a failure, and says it in its words", () => {
    const page = source("../page.tsx");
    expect(page).toContain("spaceReadMissing(wsQuery.error)");
    expect(page).toContain(
      "onRetry={missing ? undefined : () => void wsQuery.refetch()}"
    );
    expect(page).not.toContain("Space not found.");
    expect(page).not.toContain("Couldn't load this space");
  });
});

describe("the space page says every word through its catalog", () => {
  it("translates every English key, with the same arguments", () => {
    expect(catalogProblems(SPACE_MAP_CATALOGS)).toEqual([]);
    const fr = createT("fr", SPACE_MAP_CATALOGS);
    expect(fr("map.tab")).toBe("Carte");
    expect(fr("space.door.people")).toBe("Personnes");
  });

  it("no English label is written in the page", () => {
    const page = source("../page.tsx");
    for (const word of [
      'label: "',
      'label="',
      'ariaLabel="',
      "navLabel(",
      "updated {",
    ]) {
      expect(page).not.toContain(word);
    }
    for (const key of [
      "space.tab.history",
      "space.tab.overview",
      "space.tab.extensions",
      "space.tabs.label",
    ]) {
      expect(page).toContain(`t("${key}")`);
    }
  });

  it("the page draws no back button of its own: the sidebar's Your pod is the way back", () => {
    const page = source("../page.tsx");
    for (const gone of [
      "space.back",
      "ArrowLeft",
      "router.push",
      "useRouter",
    ]) {
      expect(page).not.toContain(gone);
    }
    // The catalogs lost the key with the button.
    expect(en).not.toHaveProperty("space.back");
    expect(fr).not.toHaveProperty("space.back");
  });

  it("the header mark is the shared one, read from settings.identity", () => {
    const page = source("../page.tsx");
    expect(page).toContain("<EditableIdentityMark");
    expect(page).toContain("settingsIdentity(ws.settings)");
    expect(page).not.toContain("colorForWorkspace");
    expect(page).not.toContain("workspaceInitial");
  });

  it("the project filter is the page's ?project=, offered on the Home tab only", () => {
    const page = source("../page.tsx");
    expect(page).toContain("PROJECT_PARAM");
    expect(page).toContain("filterApplies(spaceTabShown(tab), home.state)");
    expect(page).toContain("projectFilter={projectFilter}");
  });
});

describe("a tab that moved is a door to its one home, filtered", () => {
  it("each old ?tab= link goes there", () => {
    expect(movedTabRedirect("connections", "w 1")).toBe("/sources?space=w%201");
    expect(movedTabRedirect("members", "w1")).toBe("/members?space=w1");
    expect(movedTabRedirect("api-keys", "w1")).toBe("/keys?space=w1");
    expect(movedTabRedirect("api-keys", "w1", "k1")).toBe(
      "/keys?space=w1&focus=k1"
    );
    expect(movedTabRedirect("governance", "w1")).toBe("/approvals?space=w1");
    for (const gone of ["connections", "members", "api-keys", "governance"]) {
      expect(SPACE_TABS).not.toContain(gone);
    }
  });

  it("any other tab value stays on the page", () => {
    for (const raw of [null, undefined, "", "overview", "map", "nope"]) {
      expect(movedTabRedirect(raw, "w1")).toBeNull();
    }
  });

  it("the page redirects through it and offers the four doors", () => {
    const page = source("../page.tsx");
    expect(page).toContain(
      'movedTabRedirect(tab, id, searchParams.get("focus"))'
    );
    for (const door of [
      ["spaceSourcesHref", "space.door.sources"],
      ["spacePeopleHref", "space.door.people"],
      ["spaceKeysHref", "space.door.keys"],
      ["spaceExceptionsHref", "space.door.exceptions"],
    ]) {
      expect(page).toContain(`href={${door[0]}(id)}`);
      expect(page).toContain(`t("${door[1]}")`);
    }
    expect(spacePeopleHref("w1")).toBe("/members?space=w1");
    expect(spaceKeysHref("w1")).toBe("/keys?space=w1");
    expect(spaceExceptionsHref("w1")).toBe("/approvals?space=w1");
  });

  it("the Overview draws no raw settings", () => {
    const overview = source("./overview-tab.tsx");
    expect(overview).not.toContain("JSON.stringify");
    expect(overview).not.toContain("<pre");
  });
});
