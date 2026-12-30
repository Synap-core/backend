/**
 * Whether an object has its OWN page: the surface a person or an agent
 * attached in its `detail` slot (`profiles.getEffectiveRenderers`, answered
 * as `attached`). PURE. Never the look of its whole kind nor the bundle's
 * default cell: those draw inside the object's basic page.
 *
 *   loading   not known yet: the page waits, it never shows the basic page
 *             first and swaps it
 *   none      the basic page (also when the read failed: that page's own
 *             body, `RenderedObject`, says the read failed)
 *   unshown   it has one this reader or this pod cannot open: the basic page,
 *             with one line saying so
 *   cell / surface   the page is that look
 */
import { readAttachedLooks } from "@synap-core/types/renderer-resolution";
import type { ReadLike } from "../content/use-object-renderer";

export type OwnLook =
  | { state: "loading" }
  | { state: "none" }
  | { state: "unshown" }
  | { state: "cell"; cellKey: string }
  | {
      state: "surface";
      surface: { type: "view" | "document"; id: string };
      title: string | null;
    };

export function ownLookOf(read: ReadLike): OwnLook {
  if (read.error) return { state: "none" };
  if (read.isLoading) return { state: "loading" };
  const look = readAttachedLooks(read.data)?.["entity-detail"] ?? null;
  if (!look) return { state: "none" };
  if (look.cellKey) return { state: "cell", cellKey: look.cellKey };
  const type = look.surface?.type;
  if (!look.hidden && look.surface && (type === "view" || type === "document"))
    return {
      state: "surface",
      surface: { type, id: look.surface.id },
      title: look.title ?? null,
    };
  return { state: "unshown" };
}
