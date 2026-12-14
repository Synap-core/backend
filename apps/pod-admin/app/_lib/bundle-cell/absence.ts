/**
 * The words' shared derivation, pure (imports only a type): see below.
 */
import type { BundleCellAbsence } from "./placement";

/**
 * What an `absent` cell means to the reader, ONE derivation for every page
 * that says it (the picker, the space map, the disk forecast): no bundle on
 * the pod is a Synap plan matter (`plan`); a bundle without the cell is a pod
 * whose renderers are older than the feature (`older`), and a plan does not
 * fix it: updating the renderers does.
 */
export function bundleCellAbsenceKind(
  reason: BundleCellAbsence
): "plan" | "older" {
  return reason === "no-cell" ? "older" : "plan";
}
