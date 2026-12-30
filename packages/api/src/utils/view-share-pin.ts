/**
 * WHO A VIEW'S PROJECT PIN FILTERS (`views.project_id`).
 *
 * Two acts write the same column. A person makes a view FOR a project: it
 * shows that project's records, to everyone. Or SHARING a view that had no
 * project pins it to the project it is shared through (`share-service.ts`,
 * marked {@link SHARE_PIN_KEY}): that pin says who the view was opened to, and
 * its own people keep seeing what they saw before.
 *
 * So a pin made by sharing filters only a reader the SHARE admits. A reader
 * who opens the view without it (a member of its space, the maker of a view in
 * no space) is not filtered; one who is both keeps their own access. Every
 * doubt filters. This only ever drops a NARROWING: the entity floor
 * (`accessScopeWhere`) is asked for everyone, unchanged.
 *
 * THE one answer for every reader of the pin (`views.execute`, which frame
 * reads call too, and a frame's context, `surface-context.ts`).
 */

import {
  db,
  drizzleSql,
  getRequestGrant,
  verifyPermission,
  views,
  type SQL,
} from "@synap/database";

/** `metadata`: sharing put this view in its project; unsharing takes it out. */
export const SHARE_PIN_KEY = "exposurePinnedProject";

export interface PinnedView {
  workspaceId: string | null;
  userId: string;
  projectId: string | null;
  exposedAt: Date | null;
  metadata: unknown;
}

const bag = (metadata: unknown): Record<string, unknown> =>
  metadata && typeof metadata === "object" && !Array.isArray(metadata)
    ? (metadata as Record<string, unknown>)
    : {};

/** The ordinary half of `assertViewAccess`'s read: never the exposed branch. */
async function opensWithoutTheShare(
  view: PinnedView,
  userId: string
): Promise<boolean> {
  if (!view.workspaceId) return view.userId === userId;
  const { allowed } = await verifyPermission({
    db,
    userId,
    workspace: { id: view.workspaceId },
    requiredPermission: "read",
  });
  return allowed;
}

/**
 * A key limited to some projects or records reaches this view THROUGH its
 * project: the person's own access is not the key's, so the pin still filters.
 */
function keyIsLimitedToSome(): boolean {
  return (getRequestGrant()?.scopes ?? []).some(
    (s) => Boolean(s.projectIds) || Boolean(s.entityIds)
  );
}

/** The project that filters this view for `userId`, or null. */
export async function viewPinFor(
  view: PinnedView,
  userId: string
): Promise<string | null> {
  if (!view.projectId) return null;
  const madeBySharing =
    !!view.exposedAt && bag(view.metadata)[SHARE_PIN_KEY] === true;
  if (!madeBySharing || keyIsLimitedToSome()) return view.projectId;
  return (await opensWithoutTheShare(view, userId)) ? null : view.projectId;
}

/**
 * The metadata a client sent, without {@link SHARE_PIN_KEY}: only the share
 * door writes it. A client could otherwise lift a project's filter, or drop the
 * mark that lets unsharing take the view back out.
 */
export function withoutSharePin(
  sent: Record<string, unknown>
): Record<string, unknown> {
  const { [SHARE_PIN_KEY]: _sent, ...rest } = sent;
  return rest;
}

/**
 * The same, for an UPDATE of a stored view: with the mark as the ROW holds it
 * when the write lands. In SQL, never from the row the caller read: a share
 * made between that read and this write would lose its mark.
 */
export function metadataKeepingSharePin(sent: Record<string, unknown>): SQL {
  const held = drizzleSql`CASE WHEN jsonb_typeof(${views.metadata}) = 'object' THEN ${views.metadata} -> ${SHARE_PIN_KEY}::text END`;
  return drizzleSql`${JSON.stringify(withoutSharePin(sent))}::jsonb || jsonb_strip_nulls(jsonb_build_object(${SHARE_PIN_KEY}::text, ${held}))`;
}
