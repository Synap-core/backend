/**
 * The space map's layer focus (decision 90f67404): `?layer=` on a space's or
 * a project's page, and on the `/open/workspace|project/<id>` link that lands
 * there. Pure and import-free, so the server's `/open` route reads it too.
 */

/** The layer focus the cell takes (`filters.layer`, decision 90f67404). */
export const SPACE_MAP_LAYERS = [
  "all",
  "surfaces",
  "data",
  "machinery",
  "outside",
] as const;
export type SpaceMapLayer = (typeof SPACE_MAP_LAYERS)[number];

/** `?layer=` as a focus; anything else is no focus (the cell opens on all). */
export function parseMapLayer(value: unknown): SpaceMapLayer | null {
  const raw = Array.isArray(value) ? value[0] : value;
  return typeof raw === "string" &&
    (SPACE_MAP_LAYERS as readonly string[]).includes(raw)
    ? (raw as SpaceMapLayer)
    : null;
}
