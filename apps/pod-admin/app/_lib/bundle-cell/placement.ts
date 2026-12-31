/**
 * Where pod admin draws ONE cell of the pod's renderer bundle that a page
 * places itself (`cell:<bundle slug>:<name>`, never a default binding): the
 * space map on a space's page, the forecast on the Storage page. Pure: the
 * pages and their tests read it.
 *
 *   loading  the pod's renderer status is being read
 *   failed   that read failed, or answered no status (step `resolve`)
 *   absent   no bundle on this pod, only the bundle's public part, or a
 *            bundle without this frame cell: the page says why in its place,
 *            never a blank
 *   cell     the cell's type key, to run in a frame
 */
import { readFailure, type DrawFailure } from "../object/content/draw-failure";
import {
  bundleCellKey,
  readRenderersStatus,
  type ReadLike,
} from "../object/content/use-object-renderer";

export type BundleCellAbsence = "no-bundle" | "public-part" | "no-cell";

export type BundleCellPlacement =
  | { state: "loading" }
  | { state: "failed"; failure: DrawFailure }
  | { state: "absent"; reason: BundleCellAbsence }
  | { state: "cell"; cellKey: string };

/** The renderer status read → where the bundle's `name` cell is drawn from. */
export function bundleCellPlacement(
  status: ReadLike,
  name: string
): BundleCellPlacement {
  if (status.error) {
    return { state: "failed", failure: readFailure("resolve", status.error) };
  }
  if (status.isLoading) return { state: "loading" };
  const read = readRenderersStatus(status.data);
  if (!read) {
    return { state: "failed", failure: { step: "resolve", unusable: true } };
  }
  if (!read.bundle) return { state: "absent", reason: "no-bundle" };
  const cellKey = bundleCellKey(read.bundle.slug, name);
  const runs = read.installed.some(
    (c) => c.key === cellKey && c.runtime === "frame"
  );
  return runs
    ? { state: "cell", cellKey }
    : {
        state: "absent",
        reason: read.bundle.part === "public" ? "public-part" : "no-cell",
      };
}
