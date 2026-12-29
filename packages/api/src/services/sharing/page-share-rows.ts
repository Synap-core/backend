/**
 * The ROWS of what is shared with one person: a made page (`page-share.ts` has
 * the model) or a copy of a view (`view-copy.ts`). Who may share, the one way
 * a row is written and revoked, and what its `page`
 * invite gives. Apart from the share door so the accept doors (tRPC, the
 * console's sign-up, the Kratos hook) reach it without loading the page
 * renderer and the frame reads.
 */

import { TRPCError } from "@trpc/server";
import { getDb, and, eq, gt, isNotNull, isNull, ne, or } from "@synap/database";
import {
  documents,
  invites,
  resourceShares,
  users,
  views,
} from "@synap/database/schema";
import { assertWorkspaceWrite } from "../../utils/workspace-write-access.js";
import { assertAnchorAdmin } from "./anchor-admin.js";

export type Db = Awaited<ReturnType<typeof getDb>>;
type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

/** The one answer of every miss: which of the reasons it was is never said. */
export const SHARED_PAGE_NOT_FOUND = "This page is not shared with you.";
export const sharedPageNotFound = () =>
  new TRPCError({ code: "NOT_FOUND", message: SHARED_PAGE_NOT_FOUND });

/**
 * The people who decide who sees a page: they may write it AND own it or
 * administer its space. An editor alone cannot bring an outsider in.
 */
export async function assertMaySharePage(
  database: Db,
  userId: string,
  page: { workspaceId: string; ownerId: string }
): Promise<void> {
  await assertWorkspaceWrite(database, userId, page);
  try {
    await assertAnchorAdmin(database, userId, {
      workspaceId: page.workspaceId,
      userId: page.ownerId,
    });
  } catch (err) {
    if (!(err instanceof TRPCError && err.code === "FORBIDDEN")) throw err;
    throw new TRPCError({
      code: "FORBIDDEN",
      message:
        "Only the page's owner, or an owner or admin of its space, can share it with a person.",
    });
  }
}

/**
 * The same people for a VIEW. One in no space is its owner's alone, and to
 * anybody else it does not exist.
 */
export async function assertMayShareView(
  database: Db,
  userId: string,
  view: { workspaceId: string | null; userId: string }
): Promise<void> {
  if (!view.workspaceId) {
    if (view.userId === userId) return;
    throw new TRPCError({ code: "NOT_FOUND", message: "View not found" });
  }
  await assertWorkspaceWrite(database, userId, {
    workspaceId: view.workspaceId,
    ownerId: view.userId,
  });
  try {
    await assertAnchorAdmin(database, userId, view);
  } catch (err) {
    if (!(err instanceof TRPCError && err.code === "FORBIDDEN")) throw err;
    throw new TRPCError({
      code: "FORBIDDEN",
      message:
        "Only the view's owner, or an owner or admin of its space, can share it with a person.",
    });
  }
}

/** The one row that is not revoked for this page and address. */
export function liveShareWhere(pageId: string, email: string) {
  return and(
    eq(resourceShares.audience, "person"),
    eq(resourceShares.resourceId, pageId),
    eq(resourceShares.granteeEmail, email),
    isNull(resourceShares.revokedAt)
  );
}

export function pageInviteWhere(pageId: string, email: string) {
  return and(
    eq(invites.type, "page"),
    eq(invites.resourceId, pageId),
    eq(invites.email, email)
  );
}

/**
 * Revoke rows for good (the 0588 trigger freezes them) with their open invites.
 * What they held is emptied in the same write: after it, the trigger keeps the
 * row as it is, and a stopped copy must not sit in the pod for ever.
 */
export async function revokeRows(
  tx: Tx,
  where: ReturnType<typeof and>,
  revokedBy: string
): Promise<string[]> {
  const now = new Date();
  const rows = await tx
    .update(resourceShares)
    .set({
      revokedAt: now,
      revokedBy,
      state: "draft",
      publishedProperties: {},
      updatedAt: now,
    })
    .where(
      and(
        eq(resourceShares.audience, "person"),
        isNull(resourceShares.revokedAt),
        where
      )
    )
    .returning({
      id: resourceShares.id,
      pageId: resourceShares.resourceId,
      email: resourceShares.granteeEmail,
    });
  for (const row of rows) {
    await tx.delete(invites).where(pageInviteWhere(row.pageId, row.email!));
  }
  return rows.map((r) => r.id);
}

/**
 * A person's access to the pod ended. Every page and copy sent TO them is taken
 * back, by account and by their address for the ones not accepted yet; and every
 * copy of a view sent BY them, which holds what they alone could see and, for a
 * view in no space, nobody else could stop. A made page they sent stays: it is
 * always in a space, and its admins see it and can stop it.
 */
export async function revokePageSharesOf(
  userId: string,
  revokedBy: string
): Promise<number> {
  const database = await getDb();
  const [person] = await database
    .select({ email: users.email })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);
  const email = person?.email?.trim().toLowerCase();
  const revoked = await database.transaction((tx) =>
    revokeRows(
      tx,
      or(
        eq(resourceShares.granteeUserId, userId),
        email
          ? and(
              isNull(resourceShares.granteeUserId),
              eq(resourceShares.granteeEmail, email)
            )
          : undefined,
        and(
          eq(resourceShares.resourceType, "view"),
          eq(resourceShares.publishedBy, userId)
        )
      ),
      revokedBy
    )
  );
  return revoked.length;
}

// ── The invite ───────────────────────────────────────────────────────────────

type PageInvite = Pick<
  typeof invites.$inferSelect,
  "type" | "resourceId" | "email" | "invitedBy"
>;

/** A pending share that can still be joined: not revoked, not expired, its page or view there. */
async function loadJoinableShare(database: Db, invite: PageInvite) {
  if (invite.type !== "page" || !invite.resourceId) return undefined;
  const [row] = await database
    .select({
      id: resourceShares.id,
      workspaceId: resourceShares.workspaceId,
      // The FROZEN title, never the page's own today: this is read by whoever
      // holds the link, before anybody signs in.
      snapshot: resourceShares.publishedProperties,
    })
    .from(resourceShares)
    .leftJoin(documents, eq(documents.id, resourceShares.resourceId))
    .leftJoin(views, eq(views.id, resourceShares.resourceId))
    .where(
      and(
        liveShareWhere(invite.resourceId, invite.email.toLowerCase()),
        openNowWhere(new Date()),
        isNull(resourceShares.granteeUserId),
        or(
          and(
            eq(resourceShares.resourceType, "document"),
            isNotNull(documents.id),
            isNull(documents.deletedAt)
          ),
          and(eq(resourceShares.resourceType, "view"), isNotNull(views.id))
        )
      )
    )
    .limit(1);
  return row;
}

/** Published, not revoked, not past its date. */
export function openNowWhere(now: Date) {
  return and(
    eq(resourceShares.state, "published"),
    isNull(resourceShares.revokedAt),
    or(isNull(resourceShares.expiresAt), gt(resourceShares.expiresAt, now))
  );
}

/**
 * What a `page` invite opens, or null when its share is over. Asked by the
 * doors that make an ACCOUNT before they make one, and by the preview.
 */
export async function readPageInviteSubject(
  invite: PageInvite
): Promise<{ shareId: string; title: string | null } | null> {
  const share = await loadJoinableShare(await getDb(), invite);
  if (!share) return null;
  const title = share.snapshot?.title;
  return {
    shareId: share.id,
    title: typeof title === "string" ? title.trim() || null : null,
  };
}

/**
 * Give the page to the account that accepted, and nothing else. The address
 * must be the invited one EXACTLY, and an account with none is refused.
 *
 * `finish` runs in the same transaction (the invite is spent there).
 */
export async function acceptPageInvite(
  invite: PageInvite,
  user: { id: string; email?: string | null },
  finish: (tx: Tx) => Promise<void>
): Promise<{ shareId: string; workspaceId: string | null }> {
  if (user.email?.trim().toLowerCase() !== invite.email.trim().toLowerCase()) {
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "This invite is addressed to another email",
    });
  }
  const database = await getDb();
  return database.transaction(async (tx) => {
    const share = await loadJoinableShare(tx as unknown as Db, invite);
    if (!share) throw sharedPageNotFound();
    // The same page sent to this account under an older address: the newest
    // send is the one they keep (one live share per page and account).
    await revokeRows(
      tx,
      and(
        eq(resourceShares.resourceId, invite.resourceId!),
        eq(resourceShares.granteeUserId, user.id),
        ne(resourceShares.id, share.id)
      ),
      invite.invitedBy
    );
    const joined = await tx
      .update(resourceShares)
      .set({ granteeUserId: user.id, updatedAt: new Date() })
      .where(
        and(
          eq(resourceShares.id, share.id),
          isNull(resourceShares.granteeUserId),
          isNull(resourceShares.revokedAt)
        )
      )
      .returning({ id: resourceShares.id });
    if (joined.length === 0) throw sharedPageNotFound();
    await finish(tx);
    return { shareId: share.id, workspaceId: share.workspaceId };
  });
}

/** May `userId` cancel or renew this invite? The people who may share the page or view. */
export async function assertMayManagePageInvite(
  invite: PageInvite,
  userId: string
): Promise<void> {
  const database = await getDb();
  const [page] = invite.resourceId
    ? await database
        .select({
          workspaceId: documents.workspaceId,
          ownerId: documents.userId,
        })
        .from(documents)
        .where(eq(documents.id, invite.resourceId))
        .limit(1)
    : [];
  if (!page && invite.resourceId) {
    const [view] = await database
      .select({ workspaceId: views.workspaceId, userId: views.userId })
      .from(views)
      .where(eq(views.id, invite.resourceId))
      .limit(1);
    if (view) return assertMayShareView(database, userId, view);
  }
  if (!page?.workspaceId) {
    throw new TRPCError({ code: "NOT_FOUND", message: "Invite not found" });
  }
  await assertMaySharePage(database, userId, {
    workspaceId: page.workspaceId,
    ownerId: page.ownerId,
  });
}

/**
 * The invite was cancelled or declined: the share it was for ends with it
 * (never one already joined).
 */
export async function endPageInvite(
  invite: PageInvite,
  byUserId: string
): Promise<void> {
  if (!invite.resourceId) return;
  const pageId = invite.resourceId;
  const email = invite.email.toLowerCase();
  const database = await getDb();
  await database.transaction(async (tx) => {
    await revokeRows(
      tx,
      and(liveShareWhere(pageId, email), isNull(resourceShares.granteeUserId)),
      byUserId
    );
    await tx.delete(invites).where(pageInviteWhere(pageId, email));
  });
}
