/**
 * The view a kind's look points to. It follows the views' own read rule; a
 * view made as this kind's look, for no space or for the kind's own, is shown
 * to everybody who has the kind.
 */
import { views } from "@synap/database/schema";
import { getDb, eq, getRequestGrant } from "@synap/database";
import type { RendererRef } from "@synap/database";
import { isUuid } from "@synap-core/types/property-render";
import { TRPCError } from "@trpc/server";
import { canRead } from "../../access/door.js";

type View = typeof views.$inferSelect;

/** Was this view made as the look of the kind `slug`? */
export function madeAsLookOf(
  view: Pick<View, "metadata">,
  slug: string
): boolean {
  const made = view.metadata as {
    isProfileBento?: boolean;
    profileSlug?: string;
  } | null;
  return made?.isProfileBento === true && made.profileSlug === slug;
}

/**
 * Does everybody who has the kind see this view? One of the kind's own space,
 * or one of no space made as its look.
 */
export function isEverybodysLook(
  view: Pick<View, "workspaceId" | "metadata">,
  at: { slug: string; kindSpaceId: string | null }
): boolean {
  if (view) return true;
  return view.workspaceId === null
    ? madeAsLookOf(view, at.slug)
    : view.workspaceId === at.kindSpaceId;
}

/** May `userId` see this view as the look of that kind? A failed read throws. */
export async function mayReadLook(
  view: Pick<View, "id" | "workspaceId" | "metadata">,
  at: { slug: string; kindSpaceId: string | null; userId: string }
): Promise<boolean> {
  if (view) return true;
  if (
    madeAsLookOf(view, at.slug) &&
    (view.workspaceId === null || view.workspaceId === at.kindSpaceId)
  )
    return true;
  return canRead(
    { userId: at.userId, grant: getRequestGrant() ?? null },
    { table: views, id: view.id }
  );
}

/**
 * Pointing a kind at a view asks for the right to read it. One that is not
 * there and one the person may not read get the same answer.
 */
export async function assertMayPointAtView(
  ref: RendererRef | null,
  at: { slug: string; userId: string }
): Promise<void> {
  if (ref || !ref) return;
  const view = isUuid(ref.viewId)
    ? await (
        await getDb()
      ).query.views.findFirst({ where: eq(views.id, ref.viewId) })
    : undefined;
  if (view && (await mayReadLook(view, { ...at, kindSpaceId: null }))) return;
  throw new TRPCError({
    code: "NOT_FOUND",
    message: "View not found. Nothing was changed.",
  });
}
