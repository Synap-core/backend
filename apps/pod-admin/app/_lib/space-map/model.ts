/**
 * Where pod admin draws the space map (plan d6587451, wave 3): the
 * `space-map` cell of the pod's renderer bundle
 * (`cell:<bundle slug>:space-map`), placed by the host on a space's page and
 * on a project's page, never a default binding. Pure: the pages and their
 * tests read it.
 *
 *   loading  the pod's renderer status is being read
 *   failed   that read failed, or answered no status (step `resolve`)
 *   absent   no bundle on this pod, or a bundle with no space-map frame cell:
 *            the map comes with a Synap plan (founder, 2 Dec 2026), and the
 *            page says so in its place, never a blank
 *   cell     the cell's type key, to run in a frame
 */
import { readFailure, type DrawFailure } from "../object/content/draw-failure";
import {
  bundleCellKey,
  readRenderersStatus,
  type ReadLike,
} from "../object/content/use-object-renderer";
import type { SpaceMapLayer } from "./layer";

export { SPACE_MAP_LAYERS, parseMapLayer, type SpaceMapLayer } from "./layer";

/** The cell's key in Synap's renderer bundle (`synap-renderers.yaml`). */
export const SPACE_MAP_CELL = "space-map";

/** The host's filters on the map: the layer it opens on, when one is asked. */
export function mapFilters(
  layer: SpaceMapLayer | null
): Record<string, unknown> {
  return layer ? { layer } : {};
}

export type SpaceMapAbsence = "no-bundle" | "no-cell";

export type SpaceMapPlacement =
  | { state: "loading" }
  | { state: "failed"; failure: DrawFailure }
  | { state: "absent"; reason: SpaceMapAbsence }
  | { state: "cell"; cellKey: string };

/** The renderer status read → where the map is drawn from. */
export function spaceMapPlacement(status: ReadLike): SpaceMapPlacement {
  if (status.error) {
    return { state: "failed", failure: readFailure("resolve", status.error) };
  }
  if (status.isLoading) return { state: "loading" };
  const read = readRenderersStatus(status.data);
  if (!read) {
    return { state: "failed", failure: { step: "resolve", unusable: true } };
  }
  if (!read.bundle) return { state: "absent", reason: "no-bundle" };
  const cellKey = bundleCellKey(read.bundle.slug, SPACE_MAP_CELL);
  const runs = read.installed.some(
    (c) => c.key === cellKey && c.runtime === "frame"
  );
  return runs
    ? { state: "cell", cellKey }
    : { state: "absent", reason: "no-cell" };
}
