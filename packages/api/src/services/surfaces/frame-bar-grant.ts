/**
 * THE COMMAND BAR FOR A KEY PINNED TO SPACES (plan "one input", lane E): the
 * second arm the frame read door admits a key that does not read the whole
 * frame floor through, beside a ROOM (`frame-room-grant.ts`). An app's server
 * feeds the ⌘K bar it publishes (`@synap-core/sdk/connect`
 * `createCommandBarHandlers`) with its own key, pinned to the spaces the
 * person granted it.
 *
 * The fence admits such a key on `channel.read` (`FRAME_READ`,
 * `access/grant-door-fence.ts`), blind to the body. The Hub REST door then
 * lets it read, beside a room, ONE cell: the pod's own command bar
 * ({@link isFencedBarSurface}: the default pack's `defaults["command-bar"]`
 * cell), and `frameRead` judges the rest:
 *
 *   1. THE CELL: the resolved row must be that cell's pod-wide `installed`
 *      row (a space's own row under the same key is refused). Its declared
 *      `reads` decide the ops, as for any frame.
 *   2. THE LENS, against the grant ({@link barReadsSpace}):
 *        a space     read only when the key reads every subject of the frame
 *                    floor (`FRAME_READ_FULL`) THERE, whole: every kind, no
 *                    project or object pin (`grantReadsInSpace`). Else 403
 *                    `FRAME_SPACE_FORBIDDEN` naming what it lacks there.
 *        a project   its spaces the caller reads, narrowed to the spaces the
 *                    key reads whole; none left: 403. Every other op of a
 *                    project page needs a space the key reads whole.
 *        pod-wide    (`podWide`) or no lens at all: 403
 *                    `FRAME_SPACE_FORBIDDEN`. Decided default, open to
 *                    override: a key pinned to spaces never reads the pod's
 *                    floor through the bar, as a key bound to one space
 *                    reads none (`keyBindingReaches`).
 *
 * In a space it reads whole, the key reads there what the person reads: the
 * same bar, the same declared reads, each op run as the caller through its
 * procedure with the grant ANDed by the access layer. Nothing here reads a
 * pod row: the door asks, then throws.
 */
import type { KeyGrant } from "@synap/database";
import {
  FRAME_READ_FULL,
  grantReadsInSpace,
} from "../../access/grant-door-fence.js";
import { readDefaultCommandBarCellKey } from "../renderers/read-renderer-bundle.js";

/**
 * Is this surface the pod's command bar, the one cell a key pinned to spaces
 * may read through the frame read door? The default pack's command bar cell
 * by its full type key, decided before anything is loaded or logged (the
 * packs' configuration only, no pod data).
 */
export async function isFencedBarSurface(surface: {
  kind: string;
  typeKey?: string;
}): Promise<boolean> {
  if (surface.kind !== "cell" || !surface.typeKey) return false;
  const key = await readDefaultCommandBarCellKey();
  return key !== null && surface.typeKey === key;
}

/**
 * Does the key read the bar in space `workspaceId`: every subject of the
 * frame floor there, whole? No space (pod-wide, or no lens) never qualifies;
 * no grant never qualifies (fail closed: the arm is for a fenced key only).
 */
export function barReadsSpace(
  grant: KeyGrant | null | undefined,
  workspaceId: string | null
): boolean {
  return (
    workspaceId !== null &&
    !!grant &&
    grantReadsInSpace(grant, FRAME_READ_FULL, workspaceId)
  );
}

/** The frame floor's permissions the key does not hold whole in `workspaceId`. */
export function barMissingIn(
  grant: KeyGrant | null | undefined,
  workspaceId: string | null
): string[] {
  return FRAME_READ_FULL.filter(
    (subject) =>
      workspaceId === null ||
      !grant ||
      !grantReadsInSpace(grant, [subject], workspaceId)
  ).map((subject) => `${subject}.read`);
}
