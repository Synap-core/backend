/**
 * The space map's layer focus (decision 90f67404): `?layer=` on a space's or
 * a project's page, and on the `/open/workspace|project/<id>` link that lands
 * there. The list is the ONE in `@synap-core/types/surfaces` (the cell's
 * focus list too): pure, so the server's `/open` route reads it as well.
 */
import {
  SPACE_MAP_FOCUSES,
  parseSpaceMapFocus,
  type SpaceMapFocus,
} from "@synap-core/types/surfaces";

/** The layer focus the cell takes (`filters.layer`, decision 90f67404). */
export const SPACE_MAP_LAYERS = SPACE_MAP_FOCUSES;
export type SpaceMapLayer = SpaceMapFocus;

/** `?layer=` as a focus; anything else is no focus (the cell opens on all). */
export const parseMapLayer: (value: unknown) => SpaceMapLayer | null =
  parseSpaceMapFocus;
