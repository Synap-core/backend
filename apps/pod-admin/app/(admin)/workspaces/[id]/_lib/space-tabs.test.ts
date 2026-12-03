/**
 * The space page opens on its map (plan d6587451, wave 3): the first tab is
 * the default `UrlTabs` lands on, and every tab the page had before stays
 * reachable after it. The page builds its tabs in this order.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { SPACE_TABS } from "./space-tabs";

describe("the space page's tabs", () => {
  it("open on the map, and keep every tab it had", () => {
    expect(SPACE_TABS[0]).toBe("map");
    expect([...SPACE_TABS].sort()).toEqual([
      "api-keys",
      "connections",
      "governance",
      "map",
      "members",
      "overview",
    ]);
  });

  it("are the order the page draws, the map placed by the space-map cell", () => {
    const page = readFileSync(
      fileURLToPath(new URL("../page.tsx", import.meta.url)),
      "utf8"
    );
    expect(page).toContain("tabs={SPACE_TABS.map((key) => tabsByKey[key])}");
    expect(page).toMatch(
      /<SpaceMap\s+anchor=\{\{ kind: "workspace", id: ws\.id \}\}/
    );
  });
});
