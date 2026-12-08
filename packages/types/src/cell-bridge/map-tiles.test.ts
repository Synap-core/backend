/**
 * Map tiles (`map-tiles.ts`): the ONE image host a Synap map cell's frame may
 * load from, the declaration hosts read, and the policy it opens (`img-src`
 * only, never `connect-src`, never in review).
 */
import { describe, expect, it } from "vitest";
import {
  CELL_FRAME_MAP_TILES_CONFIG_KEY,
  SYNAP_MAP_TILE_ORIGIN,
  SYNAP_MAP_TILES,
  buildCellModuleFrameCsp,
  buildCellModuleFrameSrcdoc,
  cellDeclaresMapTiles,
  cellFrameImageHosts,
  withoutMapTilesGrant,
} from "./index.js";

function directives(csp: string): Map<string, string> {
  return new Map(
    csp.split("; ").map((part) => {
      const at = part.indexOf(" ");
      return [part.slice(0, at), part.slice(at + 1)] as [string, string];
    })
  );
}

const CELL = "export default function Cell() { return null; }";
const declaring = {
  defaultConfig: { [CELL_FRAME_MAP_TILES_CONFIG_KEY]: true },
};

describe("the tile provider: one constant, one origin", () => {
  it("the origin is parsed from the provider's URL", () => {
    expect(SYNAP_MAP_TILE_ORIGIN).toBe("https://tile.openstreetmap.org");
    expect(SYNAP_MAP_TILES.url.startsWith(`${SYNAP_MAP_TILE_ORIGIN}/`)).toBe(
      true
    );
    expect(CELL_FRAME_MAP_TILES_CONFIG_KEY).toBe("mapTiles");
  });
});

describe("cellDeclaresMapTiles / cellFrameImageHosts", () => {
  it("a cell whose config holds mapTiles: true gets the tile origin", () => {
    expect(cellDeclaresMapTiles(declaring)).toBe(true);
    expect(cellFrameImageHosts(declaring)).toEqual([SYNAP_MAP_TILE_ORIGIN]);
  });

  it("anything else gets no image host", () => {
    for (const def of [
      null,
      undefined,
      "mapTiles",
      42,
      {},
      { defaultConfig: null },
      { defaultConfig: [] },
      { defaultConfig: "mapTiles" },
      { defaultConfig: {} },
      { defaultConfig: { mapTiles: false } },
      { defaultConfig: { mapTiles: "true" } },
      { defaultConfig: { mapTiles: 1 } },
      { mapTiles: true },
    ]) {
      expect(cellDeclaresMapTiles(def)).toBe(false);
      expect(cellFrameImageHosts(def)).toEqual([]);
    }
  });

  it("withoutMapTilesGrant drops only the grant", () => {
    expect(
      withoutMapTilesGrant({
        editorSchema: 3,
        [CELL_FRAME_MAP_TILES_CONFIG_KEY]: true,
      })
    ).toEqual({ editorSchema: 3 });
    expect(withoutMapTilesGrant({ inputs: ["proposed"] })).toEqual({
      inputs: ["proposed"],
    });
    expect(withoutMapTilesGrant(null)).toEqual({});
    expect(withoutMapTilesGrant([true])).toEqual({});
  });
});

describe("the module policy's image hosts: img-src only", () => {
  it("the tile origin is added to img-src and to nothing else", () => {
    const base = directives(buildCellModuleFrameCsp());
    const map = directives(
      buildCellModuleFrameCsp([], [SYNAP_MAP_TILE_ORIGIN])
    );
    expect(map.get("img-src")).toBe(`data: blob: ${SYNAP_MAP_TILE_ORIGIN}`);
    expect(map.get("connect-src")).toBe("blob:");
    const changed = [...base.keys()].filter((k) => base.get(k) !== map.get(k));
    expect(changed).toEqual(["img-src"]);
  });

  it("with approved hosts, connect-src keeps only them and img-src dedupes", () => {
    const csp = directives(
      buildCellModuleFrameCsp(
        ["https://api.example.com"],
        [SYNAP_MAP_TILE_ORIGIN, "https://api.example.com"]
      )
    );
    expect(csp.get("connect-src")).toBe("blob: https://api.example.com");
    expect(csp.get("img-src")).toBe(
      `data: blob: https://api.example.com ${SYNAP_MAP_TILE_ORIGIN}`
    );
  });

  it("a wildcard, a path or junk image host is dropped", () => {
    const csp = directives(
      buildCellModuleFrameCsp(
        [],
        ["https://*", "https://*.tile.tld", `${SYNAP_MAP_TILES.url}`, "nope"]
      )
    );
    expect(csp.get("img-src")).toBe("data: blob:");
  });

  it("the srcdoc carries the image host, and a cell in review carries none", () => {
    const input = {
      code: CELL,
      language: "module" as const,
      theme: "light" as const,
      imageHosts: cellFrameImageHosts(declaring),
      hostModules: { tokensCss: "" },
    };
    const granted = buildCellModuleFrameSrcdoc(input);
    expect(granted).toContain(
      buildCellModuleFrameCsp([], [SYNAP_MAP_TILE_ORIGIN])
    );
    const review = buildCellModuleFrameSrcdoc({ ...input, review: true });
    expect(review).toContain(buildCellModuleFrameCsp([], []));
    expect(review).not.toContain(SYNAP_MAP_TILE_ORIGIN);
  });
});
