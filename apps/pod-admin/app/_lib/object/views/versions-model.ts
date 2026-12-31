/**
 * An object's two versions (founder, 30 Dec 2026), PURE: whether a page was
 * CHOSEN for it. Which version an address opens: `versions-address.ts`.
 *
 * Chosen: the look attached to the object, else the one bound to it or to its
 * whole kind by a person or a template. Never a pack's own default cell: that
 * is how the normal version draws.
 */
import type { AttachedLook } from "@synap-core/types/renderer-resolution";
import { isInstalledCell } from "../content/renderer-switch-model";
import {
  bundleCellKey,
  type ObjectRendererState,
  type RenderersStatus,
} from "../content/use-object-renderer";

export type ChosenPage =
  | { state: "loading" }
  | { state: "none" }
  /** Whether one is chosen could not be read: never "none". */
  | { state: "unread" }
  /** One is chosen that this reader or this pod cannot open. */
  | { state: "hidden" }
  | { state: "cell"; cellKey: string }
  | {
      state: "surface";
      surface: { type: "view" | "document"; id: string };
      /** Its body: `html`, `document`, `view`, `bento`… */
      body: string;
      title: string | null;
    };

/** Whether `key` is a cell some installed pack draws a type with by default. */
export function isPackDefault(
  status: Pick<RenderersStatus, "packs">,
  key: string
): boolean {
  return status.packs.some(({ slug, defaults: { views, ...slots } }) =>
    [...Object.values(slots), ...Object.values(views ?? {})].some(
      (cell) => cell && bundleCellKey(slug, cell) === key
    )
  );
}

function surfacePage(
  look: Pick<AttachedLook, "surface" | "body" | "title">
): ChosenPage {
  const { surface } = look;
  if (surface?.type !== "view" && surface?.type !== "document")
    return { state: "hidden" };
  return {
    state: "surface",
    surface: { type: surface.type, id: surface.id },
    body: look.body,
    title: look.title ?? null,
  };
}

export function chosenPageOf(read: ObjectRendererState): ChosenPage {
  if (read.state === "loading") return { state: "loading" };
  if (read.state === "failed") return { state: "unread" };
  const { attached, missing, resolution, status } = read;
  // Read before the resolution: a cell that lives in one space is not in the
  // pod-wide list the resolution checks.
  if (attached) {
    if (attached.hidden) return { state: "hidden" };
    return attached.cellKey
      ? { state: "cell", cellKey: attached.cellKey }
      : surfacePage(attached);
  }
  if (resolution.readFailed) return { state: "unread" };
  if (resolution.kind === "surface") return surfacePage(resolution);
  if (
    resolution.kind === "cell" &&
    (resolution.via === "binding" || resolution.via === "view-binding")
  ) {
    const key = resolution.ref.cellKey;
    if (key && isInstalledCell(status, key) && !isPackDefault(status, key))
      return { state: "cell", cellKey: key };
  }
  // Bound, and not here for this reader: said, never passed over.
  if (missing) return { state: "hidden" };
  return { state: "none" };
}
