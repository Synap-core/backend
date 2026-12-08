/**
 * MAP TILES: the one raster tile host a Synap renderer frame that draws a map
 * may load IMAGES from. Pure (no imports: the renderables leaf may read it).
 *
 *   declare  a renderer bundle's cell says it draws a map
 *            (`RendererBundleCell.mapTiles: true`); the pod's install grants
 *            it ONLY to a bundle from Synap (`FRAME_ROOM_SOURCE`, else
 *            FORBIDDEN `RENDERER_BUNDLE_MAP_TILES_NOT_SYNAP`) and keeps the
 *            declaration in the installed cell's config
 *            (`CELL_FRAME_MAP_TILES_CONFIG_KEY`). No other cell door writes
 *            that key (`defineCell` refuses it, and any other write to the
 *            row drops it; pod sync drops a peer's, `withoutMapTilesGrant`).
 *   grant    a host reads it (`cellFrameImageHosts`) and passes the result as
 *            the frame's `imageHosts`: `img-src` gains the tile origin, and
 *            nothing else changes (`connect-src` names no tile host; review
 *            mode names none).
 */

/**
 * THE tile provider: the CSP and the map cell both read this, so the provider
 * is swapped in one place.
 *
 * OpenStreetMap's public tile servers are for LIGHT use only (OSM Tile Usage
 * Policy: no heavy use, a valid identifying referer, attribution shown). The
 * founder must pick a provider (or self-host tiles) before this lands for real
 * users.
 */
export const SYNAP_MAP_TILES = {
  url: "https://tile.openstreetmap.org/{z}/{x}/{y}.png",
  attribution: "© OpenStreetMap contributors",
  maxZoom: 19,
} as const;

/**
 * The tile provider's origin, parsed from `SYNAP_MAP_TILES.url` (never a
 * second literal). `{z}` etc. sit in the path, so the URL parses as is.
 */
export const SYNAP_MAP_TILE_ORIGIN: string = new URL(SYNAP_MAP_TILES.url)
  .origin;

/** Where the pod keeps a cell's map-tiles grant: its stored `defaultConfig`. */
export const CELL_FRAME_MAP_TILES_CONFIG_KEY = "mapTiles" as const;

/**
 * Whether an installed cell (its definition as the pod answers it, with its
 * `defaultConfig`) declared it draws map tiles. Only a literal `true` counts;
 * anything unreadable is "no": a host never grants a host on a guess.
 */
// NEGATIVE CONTROL: the readers grant nothing and the sync strip is identity.
export function cellDeclaresMapTiles(_definition: unknown): boolean {
  return false;
}

export function cellFrameImageHosts(_definition: unknown): string[] {
  return [];
}

export function withoutMapTilesGrant(
  config: unknown
): Record<string, unknown> {
  return (config ?? {}) as Record<string, unknown>;
}
