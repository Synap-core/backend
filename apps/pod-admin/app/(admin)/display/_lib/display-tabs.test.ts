/**
 * The place list (`display-tabs.ts`) against the routes on disk: a place
 * with no page is a link to a 404, a route with no place a page no one
 * reaches, an old `/display/...` address with no destination a dead
 * bookmark. Also: each tab lands on its first place, the active tab and
 * place come from the path, old addresses keep their query, and every label
 * exists in both catalogs.
 *
 * The routes live under the app's own folders (`views/`, `building-blocks/`)
 * and the old name keeps one catch-all that redirects. The scan below is
 * derived from the route table, so a new place joins by existing.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { catalogProblems } from "@synap-core/types/i18n";
import { en, fr } from "./copy";
import { openItemRedirect } from "./console/use-console-query";
import {
  CONSOLE_SECTIONS,
  DISPLAY_PLACES,
  DISPLAY_TABS,
  LEGACY_DISPLAY_PLACES,
  activeDisplayPlace,
  activeDisplayTab,
  blocksLandingHref,
  consoleItemHref,
  displayItemOf,
  displayParts,
  displayPlaceHref,
  displayTabHref,
  displayTabLanding,
  hasParts,
  kindPageHref,
  legacyDisplayDestination,
  placeSearch,
  type DisplayPlaceKey,
} from "./display-tabs";

const DISPLAY_DIR = fileURLToPath(new URL("..", import.meta.url));
const ADMIN_DIR = join(DISPLAY_DIR, "..");
const read = (path: string) => readFileSync(path, "utf8");
/** The route file of an address: `/building-blocks/cells` → its `page.tsx`. */
const pageOf = (href: string, dynamic = "") =>
  join(ADMIN_DIR, ...href.split("/").filter(Boolean), dynamic, "page.tsx");

describe("the place and tab list", () => {
  it("has two tabs, Views and Building blocks, and Building blocks reads Cells, In use, Renderers", () => {
    expect(DISPLAY_TABS.map((t) => t.key)).toEqual(["views", "blocks"]);
    expect(displayParts("blocks").map((p) => p.key)).toEqual([
      "cells",
      "in-use",
      "renderers",
    ]);
    // Pages is no place of this list: it is a Documents preset at `/pages`;
    // a kind's look is a section of the kind's page, no place either.
    const keys: string[] = DISPLAY_PLACES.map((p) => p.key);
    expect(keys).not.toContain("pages");
    expect(keys).not.toContain("kinds");
    expect(keys).not.toContain("surfaces");
  });

  it("has a page for every place, on its own address", () => {
    for (const place of DISPLAY_PLACES) {
      const href = displayPlaceHref(place.key);
      expect(existsSync(pageOf(href)), href).toBe(true);
      // The place's page is the one its component file mounts: as it is, or
      // behind a redirect for an old address (Renderers).
      expect(read(pageOf(href)), href).toMatch(
        place.key === "renderers"
          ? /return <RenderersPage \/>;/
          : /export default \w+;/
      );
    }
  });

  it("has a place for every route under Views and Building blocks, and the bare ones land", () => {
    const addresses = new Set(
      DISPLAY_PLACES.map((p) => displayPlaceHref(p.key as DisplayPlaceKey))
    );
    const found: string[] = [];
    const walk = (dir: string, href: string) => {
      for (const e of readdirSync(dir, { withFileTypes: true })) {
        if (!e.isDirectory()) continue;
        if (e.name.startsWith("[") || e.name.startsWith("_")) continue;
        const next = `${href}/${e.name}`;
        if (existsSync(join(dir, e.name, "page.tsx"))) found.push(next);
        walk(join(dir, e.name), next);
      }
    };
    walk(join(ADMIN_DIR, "views"), "/views");
    walk(join(ADMIN_DIR, "building-blocks"), "/building-blocks");
    // Every route folder with a page is a place (the bare `/views` is its
    // own page; `/building-blocks` is the redirect; `/building-blocks/looks`
    // holds only the catch-all that redirects the old Looks addresses).
    expect(new Set(found)).toEqual(
      new Set([...addresses].filter((a) => a !== "/views"))
    );
    expect(read(join(ADMIN_DIR, "views/page.tsx"))).toMatch(/views-page/);
    expect(read(join(ADMIN_DIR, "building-blocks/page.tsx"))).toMatch(
      /redirect\(blocksLandingHref\(\)\)/
    );
    expect(blocksLandingHref()).toBe("/building-blocks/cells");
  });

  it("keeps no page under the old name: one catch-all sends every old address on", () => {
    const folders = readdirSync(DISPLAY_DIR, { withFileTypes: true })
      .filter((e) => e.isDirectory())
      .map((e) => e.name);
    // `[[...path]]` is the one route; the rest are code folders (`_lib`,
    // and the code of the places, which hold no `page.tsx`).
    expect(folders).toContain("[[...path]]");
    const routed: string[] = [];
    const walk = (dir: string) => {
      for (const e of readdirSync(dir, { withFileTypes: true })) {
        if (e.isDirectory()) walk(join(dir, e.name));
        else if (e.name === "page.tsx") routed.push(join(dir, e.name));
      }
    };
    walk(DISPLAY_DIR);
    expect(routed.map((p) => p.slice(DISPLAY_DIR.length))).toEqual([
      "[[...path]]/page.tsx",
    ]);
    expect(read(join(DISPLAY_DIR, "[[...path]]/page.tsx"))).toMatch(
      /redirect\(legacyDisplayDestination\(path, await searchParams\)\)/
    );
  });

  it("lands a tab on its first place", () => {
    for (const tab of DISPLAY_TABS) {
      const first = displayParts(tab.key)[0].key as DisplayPlaceKey;
      expect(displayTabLanding(tab.key)).toBe(displayTabHref(first));
    }
    expect(displayTabLanding("views")).toBe("/views");
    expect(displayTabLanding("blocks")).toBe("/building-blocks/cells");
  });

  it("carries a place's query, encoded", () => {
    expect(displayTabHref("renderers")).toBe("/building-blocks/renderers");
    expect(displayTabHref("views", { drawn: "no", q: "a b" })).toBe(
      "/views?drawn=no&q=a+b"
    );
  });

  it("knows the active tab and place from the path", () => {
    for (const place of DISPLAY_PLACES) {
      const href = displayTabHref(place.key);
      expect(activeDisplayTab(href)).toBe(place.tab);
      expect(activeDisplayPlace(href)).toBe(place.key);
      expect(activeDisplayPlace(`${href}?x=1`)).toBe(place.key);
    }
    expect(activeDisplayPlace("/views/x")).toBe("views");
    // The bare Building blocks address redirects: not a place.
    expect(activeDisplayPlace("/building-blocks")).toBeNull();
    expect(activeDisplayPlace("/building-blocks/looks")).toBeNull();
    expect(activeDisplayTab("/display")).toBeNull();
    expect(activeDisplayTab("/viewsx")).toBeNull();
    expect(activeDisplayTab("/building-blocksx/cells")).toBeNull();
  });

  it("searches the places that have a list to search, with their own words", () => {
    const searched = DISPLAY_PLACES.filter((p) => placeSearch(p.key));
    expect(searched.map((p) => p.key)).toEqual(["views", "cells", "in-use"]);
    for (const place of searched) {
      const key = placeSearch(place.key)!;
      expect(en[key], place.key).toBeTruthy();
      expect(fr[key], place.key).toBeTruthy();
    }
    // Renderers is a status, not a list.
    expect(placeSearch("renderers")).toBeNull();
  });

  it("labels each tab and each part in English and French", () => {
    expect(catalogProblems({ en, fr })).toEqual([]);
    for (const tab of DISPLAY_TABS) {
      expect(en[tab.label], tab.key).toBeTruthy();
      expect(fr[tab.label], tab.key).toBeTruthy();
    }
    for (const place of DISPLAY_PLACES) {
      if (!hasParts(place.tab)) continue;
      expect("label" in place && place.label, place.key).toBeTruthy();
    }
  });

  it("says Display nowhere in its words, English or French", () => {
    for (const [key, text] of Object.entries(en)) {
      expect(`${key} ${text}`, key).not.toMatch(/display/i);
    }
    for (const [key, text] of Object.entries(fr)) {
      expect(`${key} ${text}`, key).not.toMatch(
        /apparence\b(?!s)|affichage\b/i
      );
    }
  });
});

describe("every old /display address lands somewhere real", () => {
  const NO_QUERY = {};

  it("sends each place's old paths, with its query, to the place", () => {
    const expected: Record<string, string> = {
      views: "/views",
      "blocks/cells": "/building-blocks/cells",
      "blocks/in-use": "/building-blocks/in-use",
      "looks/kinds": "/building-blocks/in-use",
      "looks/surfaces": "/building-blocks/in-use",
      kinds: "/building-blocks/in-use",
      surfaces: "/building-blocks/in-use",
      "blocks/renderers": "/building-blocks/renderers",
    };
    for (const place of DISPLAY_PLACES) {
      for (const legacy of place.legacyPaths) {
        const want = expected[legacy];
        expect(want, `${place.key} ${legacy}`).toBeTruthy();
        expect(
          legacyDisplayDestination(legacy.split("/"), NO_QUERY),
          legacy
        ).toBe(want);
        // ... and what it lands on is a real page.
        expect(existsSync(pageOf(want!)), want).toBe(true);
      }
    }
    expect(
      legacyDisplayDestination(["blocks", "cells"], { origin: "custom" })
    ).toBe("/building-blocks/cells?origin=custom");
    expect(
      legacyDisplayDestination(["looks", "kinds"], { chosen: "you" })
    ).toBe("/building-blocks/in-use?chosen=you");
    expect(
      legacyDisplayDestination(["views"], {
        drawn: ["no", "yes"],
        gone: undefined,
      })
    ).toBe("/views?drawn=no");
  });

  it("sends the addresses from before the four tabs (/display/<key>) the same way", () => {
    expect([...LEGACY_DISPLAY_PLACES].sort()).toEqual([
      "cells",
      "in-use",
      "renderers",
    ]);
    for (const key of LEGACY_DISPLAY_PLACES) {
      expect(legacyDisplayDestination([key], NO_QUERY), key).toBe(
        displayTabHref(key)
      );
    }
    expect(legacyDisplayDestination(["cells"], { origin: "custom" })).toBe(
      "/building-blocks/cells?origin=custom"
    );
  });

  it("sends an item's old page to the item's page, its key kept (decoded, then encoded once)", () => {
    expect(
      legacyDisplayDestination(["blocks", "cells", "cell%3Acrm"], NO_QUERY)
    ).toBe("/building-blocks/cells/cell%3Acrm");
  });

  it("sends a kind's old look page to the kind's own page, where its Default view is", () => {
    expect(kindPageHref("deal")).toBe("/kinds/deal");
    expect(kindPageHref("a b")).toBe("/kinds/a%20b");
    expect(
      legacyDisplayDestination(["looks", "kinds", "deal"], { space: "ws" })
    ).toBe("/kinds/deal");
    expect(legacyDisplayDestination(["kinds", "deal"], NO_QUERY)).toBe(
      "/kinds/deal"
    );
    // The same answer for the old `/building-blocks/looks/...` route, which
    // hands its segments on after "looks".
    expect(
      read(join(ADMIN_DIR, "building-blocks/looks/[[...path]]/page.tsx"))
    ).toMatch(
      /legacyDisplayDestination\(\["looks", \.\.\.\(path \?\? \[\]\)\]/
    );
  });

  it("sends every old /building-blocks/looks/** address where the page's redirect would", () => {
    // The route hands its segments on after "looks": run the same call.
    const old = (path: string[], query = NO_QUERY) =>
      legacyDisplayDestination(["looks", ...path], query);
    expect(old([])).toBe("/building-blocks/in-use");
    expect(old(["kinds"])).toBe("/building-blocks/in-use");
    expect(old(["kinds", "deal"])).toBe("/kinds/deal");
    expect(old(["surfaces"])).toBe("/building-blocks/in-use");
    expect(old(["kinds"], { chosen: "you" })).toBe(
      "/building-blocks/in-use?chosen=you"
    );
  });

  it("sends a tab's bare address to its landing, Pages to Pages, and a page to the document it is", () => {
    expect(legacyDisplayDestination(["blocks"], NO_QUERY)).toBe(
      "/building-blocks/cells"
    );
    expect(legacyDisplayDestination(["looks"], NO_QUERY)).toBe(
      "/building-blocks/in-use"
    );
    expect(legacyDisplayDestination(["pages"], { space: "ws" })).toBe(
      "/pages?space=ws"
    );
    expect(legacyDisplayDestination(["pages", "p-1"], NO_QUERY)).toBe(
      "/open/document/p-1"
    );
  });

  it("sends /display itself, and anything that was never a page, to Views", () => {
    expect(legacyDisplayDestination(undefined, NO_QUERY)).toBe("/views");
    expect(legacyDisplayDestination([], NO_QUERY)).toBe("/views");
    expect(legacyDisplayDestination(["nope"], NO_QUERY)).toBe("/views");
    // A deeper address was never a page: the nearest real one.
    expect(
      legacyDisplayDestination(["blocks", "cells", "a", "b"], NO_QUERY)
    ).toBe("/building-blocks/cells");
  });
});

describe("an item of a section is its own page (founder, 7 Dec 2026)", () => {
  it("every console section has an item route that mounts its item page", () => {
    const items: Record<string, { param: string; mounts: RegExp }> = {
      cells: { param: "[key]", mounts: /CellItemPage/ },
    };
    expect(CONSOLE_SECTIONS.map((s) => s.place).sort()).toEqual(
      Object.keys(items).sort()
    );
    for (const section of CONSOLE_SECTIONS) {
      const item = items[section.place]!;
      const page = pageOf(displayPlaceHref(section.place), item.param);
      expect(existsSync(page), page).toBe(true);
      expect(read(page), page).toMatch(item.mounts);
    }
  });

  it("spells an item's page under its place, the key encoded, the filters kept", () => {
    expect(consoleItemHref("cells", "cell:crm:deal-board")).toBe(
      "/building-blocks/cells/cell%3Acrm%3Adeal-board"
    );
    expect(
      consoleItemHref("cells", "kpi", { origin: "custom", open: "old" })
    ).toBe("/building-blocks/cells/kpi?origin=custom");
    // No key: the section's list, its filters kept, never an `open`.
    expect(
      consoleItemHref("cells", null, { origin: "custom", open: "x" })
    ).toBe("/building-blocks/cells?origin=custom");
  });

  it("knows an item page from its path, and nothing else is one", () => {
    for (const section of CONSOLE_SECTIONS) {
      const key = "a key:with/odd%chars";
      const href = consoleItemHref(section.place, key, { space: "ws-1" });
      expect(displayItemOf(href), href).toEqual({
        place: section.place,
        section: section.key,
        key,
      });
      // The item page is still on its place (the frame reads it).
      expect(activeDisplayPlace(href)).toBe(section.place);
      // Its list is not an item page.
      expect(displayItemOf(displayTabHref(section.place))).toBeNull();
    }
    expect(displayItemOf("/views/x")).toBeNull();
    expect(displayItemOf("/building-blocks/renderers/x")).toBeNull();
    expect(displayItemOf("/building-blocks/cells/a/b")).toBeNull();
    expect(displayItemOf("/building-blocks/cells/")).toBeNull();
  });

  it("sends an old ?open= address to the item's page, with its other filters", () => {
    expect(
      openItemRedirect("cells", { open: "cell:x", origin: "custom" })
    ).toBe("/building-blocks/cells/cell%3Ax?origin=custom");
    expect(openItemRedirect("cells", { space: "ws-1" })).toBeNull();
  });
});
