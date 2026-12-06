/**
 * The Display page's ONE tab and place list (`display-tabs.ts`) against the
 * routes on disk: a place with no page is a link to a 404, a folder with no
 * place a page no one reaches, an old address with no redirect a dead
 * bookmark. Also: `/display` and each tab land on their first place, the
 * active tab and place come from the path, old addresses keep their query,
 * and every label exists in both catalogs.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { catalogProblems } from "@synap-core/types/i18n";
import { en, fr } from "./copy";
import {
  DISPLAY_PLACES,
  DISPLAY_TABS,
  LEGACY_DISPLAY_PLACES,
  activeDisplayPlace,
  activeDisplayTab,
  defaultDisplayTabHref,
  displayParts,
  displayPlacePath,
  displayTabHref,
  displayTabLanding,
  hasParts,
  legacyDisplayRedirect,
  placeSearch,
  type DisplayPlaceKey,
} from "./display-tabs";

const DISPLAY_DIR = fileURLToPath(new URL("..", import.meta.url));
const read = (rel: string) => readFileSync(join(DISPLAY_DIR, rel), "utf8");

describe("the Display tab and place list", () => {
  it("has four tabs, in the founder's order (decision 284356a7)", () => {
    expect(DISPLAY_TABS.map((t) => t.key)).toEqual([
      "views",
      "pages",
      "looks",
      "blocks",
    ]);
  });

  it("has a page for every place, and a tab or an old address for every route folder", () => {
    for (const place of DISPLAY_PLACES) {
      const path = displayPlacePath(place.key);
      expect(existsSync(join(DISPLAY_DIR, path, "page.tsx")), path).toBe(true);
    }
    const folders = readdirSync(DISPLAY_DIR, { withFileTypes: true })
      .filter((e) => e.isDirectory() && !e.name.startsWith("_"))
      .map((e) => e.name)
      .sort();
    const expected = [
      ...DISPLAY_TABS.map((t) => t.key),
      ...LEGACY_DISPLAY_PLACES,
    ].sort();
    expect(folders).toEqual(expected);
    // Non-vacuity: the old addresses are the four places that moved.
    expect([...LEGACY_DISPLAY_PLACES].sort()).toEqual([
      "cells",
      "kinds",
      "renderers",
      "surfaces",
    ]);
  });

  it("redirects every old address to its new home through the one helper", () => {
    for (const key of LEGACY_DISPLAY_PLACES) {
      const page = read(`${key}/page.tsx`);
      expect(page, key).toMatch(
        new RegExp(
          `redirect\\(legacyDisplayRedirect\\("${key}", await searchParams\\)\\)`
        )
      );
    }
  });

  it("sends each old address, with its query, to the place inside its tab", () => {
    expect(legacyDisplayRedirect("kinds", {})).toBe("/display/looks/kinds");
    expect(legacyDisplayRedirect("surfaces", {})).toBe(
      "/display/looks/surfaces"
    );
    expect(legacyDisplayRedirect("cells", { origin: "custom" })).toBe(
      "/display/blocks/cells?origin=custom"
    );
    expect(
      legacyDisplayRedirect("renderers", {
        drawn: ["no", "yes"],
        gone: undefined,
      })
    ).toBe("/display/blocks/renderers?drawn=no");
  });

  it("lands a tab with parts on its first part, through its own page", () => {
    for (const tab of DISPLAY_TABS) {
      const first = displayParts(tab.key)[0].key as DisplayPlaceKey;
      expect(displayTabLanding(tab.key)).toBe(displayTabHref(first));
      if (hasParts(tab.key)) {
        expect(read(`${tab.key}/page.tsx`)).toMatch(
          new RegExp(`redirect\\(displayTabLanding\\("${tab.key}"\\)\\)`)
        );
      }
    }
    expect(displayTabLanding("looks")).toBe("/display/looks/kinds");
    expect(displayTabLanding("blocks")).toBe("/display/blocks/cells");
  });

  it("lands /display on the console's first section, through the one list", () => {
    expect(defaultDisplayTabHref()).toBe("/display/looks/kinds");
    expect(read("page.tsx")).toMatch(/redirect\(defaultDisplayTabHref\(\)\)/);
  });

  it("carries a place's query, encoded", () => {
    expect(displayTabHref("renderers")).toBe("/display/blocks/renderers");
    expect(displayTabHref("views", { drawn: "no", q: "a b" })).toBe(
      "/display/views?drawn=no&q=a+b"
    );
  });

  it("knows the active tab and place from the path", () => {
    for (const place of DISPLAY_PLACES) {
      const href = displayTabHref(place.key);
      expect(activeDisplayTab(href)).toBe(place.tab);
      expect(activeDisplayPlace(href)).toBe(place.key);
      expect(activeDisplayPlace(`${href}?x=1`)).toBe(place.key);
    }
    expect(activeDisplayPlace("/display/views/x")).toBe("views");
    expect(activeDisplayPlace("/display/looks")).toBeNull();
    expect(activeDisplayTab("/display")).toBeNull();
    expect(activeDisplayTab("/display/nope")).toBeNull();
    expect(activeDisplayTab("/displayed/views")).toBeNull();
    // An old address is not a tab: it only redirects.
    expect(activeDisplayTab("/display/renderers")).toBeNull();
  });

  it("searches the places that have a list to search, with their own words", () => {
    const searched = DISPLAY_PLACES.filter((p) => placeSearch(p.key));
    expect(searched.map((p) => p.key)).toEqual([
      "views",
      "pages",
      "kinds",
      "cells",
    ]);
    for (const place of searched) {
      const key = placeSearch(place.key)!;
      expect(en[key], place.key).toBeTruthy();
      expect(fr[key], place.key).toBeTruthy();
    }
    // Single objects is paged by cursor with no search door; Renderers is
    // a status, not a list.
    expect(placeSearch("surfaces")).toBeNull();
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
});
