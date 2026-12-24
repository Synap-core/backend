/**
 * `/start/tools`' tiles. Each row rules out a wrong outcome: tiles that do
 * not follow the intent, a tool the catalog does not hold drawn anyway, the
 * same package twice, a step left blank while the catalog has tools, more
 * than the count.
 */
import { describe, expect, it } from "vitest";
import {
  pickToolTiles,
  proposedToolSlugs,
  TOOL_TILE_COUNT,
} from "./tools-model";

const catalog = (...slugs: string[]) => slugs.map((slug) => ({ slug }));
const ALL = catalog(
  "a-first",
  "apollo",
  "cal-com",
  "github-read",
  "github-issues",
  "nango-google",
  "notion",
  "slack",
  "stripe",
  "vercel",
  "posthog-analytics",
  "postiz"
);

describe("proposedToolSlugs", () => {
  it("follows the intent", () => {
    expect(proposedToolSlugs("builder")[0]).toBe("github-read");
    expect(proposedToolSlugs("crm")).toContain("apollo");
    expect(proposedToolSlugs("content-os")[0]).toBe("postiz");
  });

  it.each([[null], ["life-os"]])("%s falls back to the general set", (i) => {
    expect(proposedToolSlugs(i)).toEqual(proposedToolSlugs(null));
    expect(proposedToolSlugs(i)).toContain("slack");
  });
});

describe("pickToolTiles", () => {
  it("proposal order wins over catalog order, and is capped", () => {
    const tiles = pickToolTiles(ALL, "builder");
    expect(tiles).toHaveLength(TOOL_TILE_COUNT);
    expect(tiles.slice(0, 3).map((t) => t.slug)).toEqual([
      "github-read",
      "github-issues",
      "slack",
    ]);
  });

  it("never draws a package the catalog does not hold, and fills from the catalog", () => {
    const tiles = pickToolTiles(catalog("zeta", "alpha", "slack"), "crm");
    expect(tiles.map((t) => t.slug)).toEqual(["slack", "zeta", "alpha"]);
  });

  it("each package once", () => {
    const tiles = pickToolTiles([...ALL, ...catalog("slack", "slack")], "crm");
    const slugs = tiles.map((t) => t.slug);
    expect(new Set(slugs).size).toBe(slugs.length);
  });

  it("an empty catalog gives no tiles", () => {
    expect(pickToolTiles([], "crm")).toEqual([]);
  });

  it("is deterministic: the same answer, the same tiles", () => {
    expect(pickToolTiles(ALL, "crm")).toEqual(pickToolTiles(ALL, "crm"));
  });
});
