/**
 * A PROJECT's Home through `synap_set_start_page {projectId}`: a view or a
 * document, or none. It is the surface door's own write (`attachSurface` with
 * slot `detail`, which replaces the slot's one look; `detachSurface` for
 * "none"), so the floor, the `surface/attach` gate, the proposal an agent
 * files and the approval of it are the ones `synap_attach_surface` has: this
 * is an alias that names the Home, never a second write path. The store is
 * `setScopeHome`'s (the project's `detail` slot).
 *
 * A cell or a website on a project is not made here: a cell needs an instance
 * made with it (`synap_promote_cell_to_renderer {target: {kind: "home"}}`).
 */
import type { SurfaceAnchor, SurfaceRef } from "@synap-core/types/surfaces";

import { surfaceKeyRefusal } from "./key-binding.js";
import {
  attachSurface,
  attachmentsInSlot,
  detachSurface,
  type AttachOutcome,
  type DetachOutcome,
  type SurfaceActor,
} from "./attach.js";

export type ProjectHomeChoice =
  | { kind: "view"; viewId: string; title?: string }
  | { kind: "document"; documentId: string; title?: string }
  | null;

export async function setProjectHome(
  actor: SurfaceActor,
  input: {
    projectId: string;
    choice: ProjectHomeChoice;
    /** The calling key's space binding: a bound key reaches its own space only. */
    keyWorkspaceId?: string | null;
  }
): Promise<
  | AttachOutcome
  | DetachOutcome
  | { status: "cleared" | "absent"; outcomes: DetachOutcome[] }
> {
  const anchor: SurfaceAnchor = { kind: "project", id: input.projectId };
  const { choice } = input;
  if (choice) {
    const surface: SurfaceRef =
      choice.kind === "view"
        ? { type: "view", id: choice.viewId }
        : { type: "document", id: choice.documentId };
    const offKey = await surfaceKeyRefusal({
      keyWorkspaceId: input.keyWorkspaceId,
      userId: actor.userId,
      anchor,
      surface,
    });
    if (offKey) return offKey;
    return attachSurface(actor, {
      anchor,
      surface,
      slot: "detail",
      ...(choice.title ? { label: choice.title } : {}),
    });
  }
  // None: every look the Home slot carries comes off.
  const offKey = await surfaceKeyRefusal({
    keyWorkspaceId: input.keyWorkspaceId,
    userId: actor.userId,
    anchor,
  });
  if (offKey) return offKey;
  const outcomes: DetachOutcome[] = [];
  for (const surface of await attachmentsInSlot(anchor, "detail")) {
    const outcome = await detachSurface(actor, { anchor, surface });
    if (outcome.status === "refused" || outcome.status === "denied") {
      return outcome;
    }
    outcomes.push(outcome);
  }
  return { status: outcomes.length === 0 ? "absent" : "cleared", outcomes };
}
