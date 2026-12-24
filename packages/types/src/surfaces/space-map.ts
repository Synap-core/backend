/**
 * The space map's layers (plan d6587451; decision 90f67404): the ONE list
 * every host and the `space-map` cell read, so a focus a host asks for
 * (`filters.layer`, the `?layer=` of a space's or a project's page and of
 * the `/open/workspace|project/<id>` link) is always one the cell draws.
 *
 * Four layers, back to front in the cell's scene: Surfaces (what people
 * see), Data (kinds and roles, their flows), Machinery (playbooks,
 * automations, their runs), Outside (sources, webhooks, connected services,
 * skills). A focus is one layer, or all of them.
 *
 * Pinned by `space-map.test.ts`. The cell (app-bases
 * `packages/web/src/renderer-bundle/cells/space-map/types.ts`) keeps a copy
 * until it imports this one: change both together.
 */

/** The layers, by index (the scene's plane order). */
export const SPACE_MAP_LAYERS = [
  "surfaces",
  "data",
  "machinery",
  "outside",
] as const;
export type SpaceMapLayer = (typeof SPACE_MAP_LAYERS)[number];

/** The focus a host asks for (`filters.layer`): one layer, or all. */
export const SPACE_MAP_FOCUSES = ["all", ...SPACE_MAP_LAYERS] as const;
export type SpaceMapFocus = (typeof SPACE_MAP_FOCUSES)[number];

/** A focus as a host reads it from a link or a filter; anything else is null. */
export function parseSpaceMapFocus(value: unknown): SpaceMapFocus | null {
  const raw = Array.isArray(value) ? value[0] : value;
  return typeof raw === "string" &&
    (SPACE_MAP_FOCUSES as readonly string[]).includes(raw)
    ? (raw as SpaceMapFocus)
    : null;
}
