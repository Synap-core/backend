/**
 * The Display page's ONE tab list (`display-tabs.ts`) against the routes on
 * disk: a tab with no folder is a link to a 404, a folder with no tab a page
 * no one reaches. Also: `/display` lands on the first tab, the active tab
 * comes from the path, and every tab's label exists in both catalogs.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { catalogProblems } from "@synap-core/types/i18n";
import { en, fr } from "./copy";
import {
  DISPLAY_TABS,
  activeDisplayTab,
  defaultDisplayTabHref,
  displayTabHref,
} from "./display-tabs";

const DISPLAY_DIR = fileURLToPath(new URL("..", import.meta.url));

describe("the Display tab list", () => {
  it("has a route folder with a page for every tab, and a tab for every route folder", () => {
    const folders = readdirSync(DISPLAY_DIR, { withFileTypes: true })
      .filter((e) => e.isDirectory() && !e.name.startsWith("_"))
      .map((e) => e.name)
      .sort();
    expect(folders).toEqual(DISPLAY_TABS.map((t) => t.key).sort());
    for (const tab of DISPLAY_TABS) {
      expect(existsSync(join(DISPLAY_DIR, tab.key, "page.tsx")), tab.key).toBe(
        true
      );
    }
  });

  it("has unique keys", () => {
    const keys = DISPLAY_TABS.map((t) => t.key);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it("lands /display on the first tab, through the one list", () => {
    expect(defaultDisplayTabHref()).toBe(`/display/${DISPLAY_TABS[0].key}`);
    const page = readFileSync(join(DISPLAY_DIR, "page.tsx"), "utf8");
    expect(page).toMatch(/redirect\(defaultDisplayTabHref\(\)\)/);
  });

  it("carries a tab's query, encoded", () => {
    expect(displayTabHref("renderers")).toBe("/display/renderers");
    expect(displayTabHref("renderers", { drawn: "no", q: "a b" })).toBe(
      "/display/renderers?drawn=no&q=a+b"
    );
  });

  it("knows the active tab from the path, on its own segment only", () => {
    for (const tab of DISPLAY_TABS) {
      expect(activeDisplayTab(displayTabHref(tab.key))).toBe(tab.key);
      expect(activeDisplayTab(`${displayTabHref(tab.key)}/x`)).toBe(tab.key);
    }
    expect(activeDisplayTab("/display")).toBeNull();
    expect(activeDisplayTab("/display/nope")).toBeNull();
    expect(activeDisplayTab("/displayed/renderers")).toBeNull();
    expect(activeDisplayTab(displayTabHref("renderers", { a: "b" }))).toBe(
      "renderers"
    );
  });

  it("labels each tab in English and French", () => {
    expect(catalogProblems({ en, fr })).toEqual([]);
    for (const tab of DISPLAY_TABS) {
      expect(en[tab.label], tab.key).toBeTruthy();
      expect(fr[tab.label], tab.key).toBeTruthy();
    }
  });
});
