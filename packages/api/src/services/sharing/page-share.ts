/**
 * A MADE PAGE SHARED WITH ONE PERSON (0588): a private publication.
 *
 * One `resource_shares` row, `audience = 'person'`, names the page, the
 * address invited, the account that accepted, the exact version sent and the
 * data that version may show. It reuses the public copy's machinery (the pin,
 * the frozen reads of `buildPublishedPage`, the permanent revoke) without the
 * public part: there is no token, and it opens for one signed-in account.
 *
 * THE DOCUMENT READ FLOOR DOES NOT KNOW THESE ROWS. The person never becomes a
 * reader of the page's document, nor of the document it was made from: every
 * other door (`documents.get`, versions, the live room, frame reads, search)
 * keeps answering "not found". {@link openSharedPage} is the one read, and it
 * returns the composed page and four words about it, never an id.
 *
 * WHO SHARES. A person who may write the page AND owns it or administers its
 * space, when the space's policy lets a document go to guests. An agent
 * always files a proposal (`share/create`, ADMIN-floored, `op: "share_page"`),
 * replayed through {@link planPageShare} as the proposal's subject.
 *
 * THE VERSION is the one the sharer names, never "the latest" or "the
 * release" guessed here: they send what they previewed. Making the page again
 * changes nothing for the person until the owner sends the new version.
 *
 * JOINING. The person is invited by one `page` invite (`invites`, 7 days),
 * emailed ONCE, when it is made, by the pod's one mailer (`emailInvite`); when
 * no email went the sharer copies its link. Sharing again while it is open
 * emails nobody. They accept through the one accept door, which writes
 * `grantee_user_id` on the row and nothing else: no space, pod or project seat.
 */

import { TRPCError } from "@trpc/server";
import { randomUUID } from "node:crypto";
import {
  getDb,
  getRequestApiKeyId,
  drizzleSql,
  and,
  desc,
  eq,
  gt,
  inArray,
  isNull,
} from "@synap/database";
import {
  documents,
  documentVersions,
  invites,
  resourceShares,
  users,
  workspaces,
} from "@synap/database/schema";
import { checkPermissionOrPropose } from "../../utils/permission-check.js";
import { assertWorkspaceWrite } from "../../utils/workspace-write-access.js";
import { grantWriteDenial } from "../../utils/grant-write-check.js";
import { auditLog } from "../../utils/audit-log.js";
import {
  inviteTokenColumns,
  newInviteToken,
} from "../../routers/workspaces/invite-token.js";
import {
  emailInvite,
  INVITE_TTL_MS,
  type InviteEmailIssue,
} from "../../routers/workspaces/helpers.js";
import { isFramePage } from "../surfaces/frame-read.js";
import {
  assertMaySharePage,
  liveShareWhere,
  openNowWhere,
  pageInviteWhere,
  revokeRows,
  sharedPageNotFound,
  type Db,
} from "./page-share-rows.js";
import { resolveExposurePolicy } from "./exposure-policy.js";
import {
  projectPublishedProperties,
  publicTitleAndProperties,
  readPinnedBody,
  redactInternalIds,
} from "./public-read.js";
import {
  PUBLISHED_PAGE_KEY,
  buildPublishedPage,
  composePublishedPage,
  pageReadsForReview,
  readPublishedPagePayload,
} from "./published-page.js";
import {
  agentOf,
  assertHumanSession,
  attributedShareCaller,
  mayReceiveShareSecret,
  type ShareActor,
} from "./share-service.js";

const badRequest = (message: string) =>
  new TRPCError({ code: "BAD_REQUEST", message });

const shareNotFound = () =>
  new TRPCError({ code: "NOT_FOUND", message: "Share not found" });

/** The most people one page's list returns. */
export const PAGE_SHARE_LIST_CAP = 100;

const EMAIL_SHAPE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// ── Who may ──────────────────────────────────────────────────────────────────

interface PageRow {
  id: string;
  title: string;
  workspaceId: string;
  ownerId: string;
}

/**
 * A live HTML page filed in a space that `userId` may share, or the refusal
 * that says what to do. Who may is asked FIRST: a caller who may not learns
 * nothing of what the document is.
 */
async function loadSharablePage(
  database: Db,
  userId: string,
  documentId: string
): Promise<PageRow> {
  const [doc] = await database
    .select({
      id: documents.id,
      title: documents.title,
      workspaceId: documents.workspaceId,
      ownerId: documents.userId,
      type: documents.type,
      mimeType: documents.mimeType,
    })
    .from(documents)
    .where(and(eq(documents.id, documentId), isNull(documents.deletedAt)))
    .limit(1);
  if (!doc) {
    throw new TRPCError({ code: "NOT_FOUND", message: "Page not found" });
  }
  if (doc.workspaceId) {
    await assertMaySharePage(database, userId, {
      workspaceId: doc.workspaceId,
      ownerId: doc.ownerId,
    });
  } else {
    await assertWorkspaceWrite(database, userId, doc);
  }
  if (!isFramePage(doc)) {
    throw badRequest(
      "Only a page can be shared this way. Share a document through its project."
    );
  }
  if (!doc.workspaceId) {
    throw badRequest("File this page in a space first, then share it.");
  }
  return { ...doc, workspaceId: doc.workspaceId };
}

/** Does the space let a document be read by somebody invited to it? */
async function spaceLetsGuestsRead(
  database: Db,
  workspaceId: string
): Promise<boolean> {
  const [ws] = await database
    .select({ settings: workspaces.settings })
    .from(workspaces)
    .where(eq(workspaces.id, workspaceId))
    .limit(1);
  return (
    !!ws && resolveExposurePolicy(ws.settings).document.guest.read === "direct"
  );
}

// ── Share ────────────────────────────────────────────────────────────────────

export interface PageShareRequest {
  documentId: string;
  /** The version sent: the one the sharer previewed. */
  versionId: string;
  email: string;
  /** A date sets it, `null` clears it, `undefined` keeps what the row has. */
  expiresAt?: Date | null;
  /**
   * A new version for THIS share only. When it was stopped meanwhile (a
   * proposal can wait for days) nothing is shared again.
   */
  shareId?: string;
}

export interface PageSharePlan {
  page: PageRow;
  versionId: string;
  versionNumber: number;
  /** Trimmed, lower-cased. */
  email: string;
  expiresAt: Date | null | undefined;
}

/**
 * Validate + authorize for `userId` (the human it is for), from LOADED rows.
 * Re-run verbatim by the approval executor, so a policy tightened or a page
 * deleted while a proposal waited still refuses.
 */
export async function planPageShare(
  database: Db,
  userId: string,
  req: PageShareRequest
): Promise<PageSharePlan> {
  const page = await loadSharablePage(database, userId, req.documentId);
  if (!(await spaceLetsGuestsRead(database, page.workspaceId))) {
    throw new TRPCError({
      code: "FORBIDDEN",
      message:
        "This space does not let its documents be shared with people outside it.",
    });
  }

  const email = req.email.trim().toLowerCase();
  if (!EMAIL_SHAPE.test(email) || email.length > 320) {
    throw badRequest("email is not an email address.");
  }
  if (req.expiresAt && req.expiresAt.getTime() <= Date.now()) {
    throw badRequest("expiresAt must be in the future.");
  }

  const [version] = await database
    .select({ id: documentVersions.id, version: documentVersions.version })
    .from(documentVersions)
    .where(
      and(
        eq(documentVersions.id, req.versionId),
        eq(documentVersions.documentId, page.id)
      )
    )
    .limit(1);
  if (!version) throw badRequest("This version is not one of this page's.");
  // What cannot be opened is never sent: the read door would answer "not
  // found" to the person for ever.
  const body = await readPinnedBody(version.id, page.id);
  if (!body.ok || body.body?.format !== "html") {
    throw badRequest("This version has nothing to show. Send another one.");
  }

  if (req.shareId) {
    const live = await loadLiveShare(database, page.id, email);
    if (live?.id !== req.shareId) throw shareNotFound();
    if (live.expiresAt && live.expiresAt.getTime() <= Date.now()) {
      throw badRequest("This share is past its date. Share the page again.");
    }
  }

  return {
    page,
    versionId: version.id,
    versionNumber: version.version,
    email,
    expiresAt: req.expiresAt,
  };
}

/** What a share did about the person's way in. */
export interface PagePersonInvite {
  /** `joined`: they already accepted, so they read it now. */
  status: "invited" | "already_invited" | "joined";
  inviteId: string | null;
  expiresAt: Date | null;
  emailSent: boolean;
  /** Why the email of a NEW invite did not go; the link is then copied. */
  emailError: string | null;
  /**
   * `emailError` as a key: this pod cannot send, nobody answered in time (the
   * email may still arrive), or it did not go. Null when it went or none was due.
   */
  emailIssue: InviteEmailIssue | null;
  /** The invite link's token: ONCE, to a signed-in person's fresh invite only. */
  token?: string;
}

export type PageShareResult =
  | { status: "proposed"; proposalId: string }
  | {
      /** `updated`: the same person, now with this version (or this expiry). */
      status: "created" | "updated" | "exists";
      shareId: string;
      email: string;
      versionId: string;
      expiresAt: Date | null;
      person: PagePersonInvite;
      /** How many of the page's reads were frozen, and how many as errors. */
      frozen: { reads: number; failed: number } | null;
      rowsWritten: number;
    };

/** THE door: a person is applied directly, an agent gets a proposal. */
export async function sharePageWithPerson(
  actor: ShareActor,
  req: PageShareRequest
): Promise<PageShareResult> {
  const agentUserId = attributedShareCaller(
    actor,
    "Sharing needs a signed-in person, an agent key (run `synap init`) or an app you signed in to; this API key is none of them."
  );
  const database = await getDb();
  const plan = await planPageShare(database, actor.userId, req);

  const perm = await checkPermissionOrPropose({
    userId: actor.userId,
    agentUserId: agentUserId ?? undefined,
    workspaceId: plan.page.workspaceId,
    // Judged in the page's space, FILED in none: a request in a space is read
    // by its editors, and this one names the person's address. In no space it
    // is read by who it is for, who made it and the pod's admins.
    proposalWorkspaceId: null,
    subjectType: "share",
    action: "create",
    source: actor.source ?? undefined,
    reasoning: actor.reasoning,
    data: {
      id: randomUUID(),
      op: "share_page",
      audience: "person",
      resourceType: "document",
      resourceId: plan.page.id,
      workspaceId: plan.page.workspaceId,
      // What the reviewer decides on: the page, the version, the person and
      // the data that will be frozen into their copy.
      pageTitle: plan.page.title,
      versionId: plan.versionId,
      versionNumber: plan.versionNumber,
      inviteEmail: plan.email,
      // Left out = "keep the row's": the replay must tell it from "clear".
      ...(plan.expiresAt !== undefined
        ? { expiresAt: plan.expiresAt?.toISOString() ?? null }
        : {}),
      ...(req.shareId ? { shareId: req.shareId } : {}),
      pageReads: await pageReadsForReview(database, plan.page.id),
    },
  });
  if ("denied" in perm && perm.denied) {
    throw new TRPCError({ code: "FORBIDDEN", message: perm.reason });
  }
  if ("proposalId" in perm) {
    return { status: "proposed", proposalId: perm.proposalId };
  }
  return applyPageShare(database, plan, {
    userId: actor.userId,
    agentUserId,
    agentApiKeyId: agentUserId ? (getRequestApiKeyId() ?? null) : null,
    mintToken: mayReceiveShareSecret(actor, agentUserId),
  });
}

/** Write an authorized plan. Idempotent per page, address and version. */
export async function applyPageShare(
  database: Db,
  plan: PageSharePlan,
  opts: {
    userId: string;
    agentUserId?: string | null;
    /** The key the agent's proposal was filed with: its grant bounds the reads. */
    agentApiKeyId?: string | null;
    sourceProposalId?: string;
    mintToken: boolean;
  }
): Promise<Exclude<PageShareResult, { status: "proposed" }>> {
  const live = await loadLiveShare(database, plan.page.id, plan.email);
  const expiresAt =
    plan.expiresAt === undefined ? (live?.expiresAt ?? null) : plan.expiresAt;
  const same =
    live?.versionId === plan.versionId &&
    (live.expiresAt?.getTime() ?? null) === (expiresAt?.getTime() ?? null);

  // The reads run once, now, as the sharer (bounded by the agent's key when
  // one is in the chain). Before the write: they read the pod, and a failed
  // brand read must leave nothing half shared.
  const payload =
    live?.versionId === plan.versionId
      ? null
      : await buildPublishedPage(database, {
          publisherUserId: opts.userId,
          documentId: plan.page.id,
          proposedBy: opts.agentUserId
            ? {
                agentUserId: opts.agentUserId,
                apiKeyId: opts.agentApiKeyId ?? null,
              }
            : null,
        });
  const frozen = payload && {
    publishedDocumentVersionId: plan.versionId,
    publishedProperties: {
      ...projectPublishedProperties({ title: plan.page.title }),
      [PUBLISHED_PAGE_KEY]: payload,
    } as Record<string, unknown>,
  };

  const now = new Date();
  const token = newInviteToken();
  const written = await database.transaction(async (tx) => {
    // One share of this page with this address at a time: two at once after
    // the invite ran out would each make, and email, a new one.
    await tx.execute(
      drizzleSql`select pg_advisory_xact_lock(hashtext(${`page-invite:${plan.page.id}:${plan.email}`}))`
    );
    let shareId: string;
    let joined: boolean;
    if (live) {
      // Only a row still live: a revoke that landed meanwhile wins.
      const [row] = same
        ? [live]
        : await tx
            .update(resourceShares)
            .set({
              ...(frozen ?? {}),
              ...(frozen ? { publishedAt: now, publishedBy: opts.userId } : {}),
              expiresAt,
              updatedAt: now,
            })
            .where(
              and(
                eq(resourceShares.id, live.id),
                isNull(resourceShares.revokedAt)
              )
            )
            .returning({
              id: resourceShares.id,
              granteeUserId: resourceShares.granteeUserId,
            });
      if (!row) throw concurrentChange();
      shareId = row.id;
      joined = !!row.granteeUserId;
    } else {
      const [row] = await tx
        .insert(resourceShares)
        .values({
          resourceType: "document",
          resourceId: plan.page.id,
          workspaceId: plan.page.workspaceId,
          audience: "person",
          granteeEmail: plan.email,
          state: "published",
          publishedAt: now,
          publishedBy: opts.userId,
          ...frozen!,
          expiresAt,
          createdBy: opts.userId,
          permissions: { read: true },
        })
        .onConflictDoNothing()
        .returning({ id: resourceShares.id });
      if (!row) throw concurrentChange();
      shareId = row.id;
      joined = false;
    }

    if (joined) return { shareId, invite: null, status: "joined" as const };
    const [open] = await tx
      .select({ id: invites.id, expiresAt: invites.expiresAt })
      .from(invites)
      .where(
        and(
          pageInviteWhere(plan.page.id, plan.email),
          gt(invites.expiresAt, now)
        )
      )
      .limit(1);
    if (open) {
      return { shareId, invite: open, status: "already_invited" as const };
    }
    // A dead link leaves with the new one: one invite per page and address.
    await tx.delete(invites).where(pageInviteWhere(plan.page.id, plan.email));
    const [invite] = await tx
      .insert(invites)
      .values({
        type: "page",
        workspaceId: null,
        resourceType: "document",
        resourceId: plan.page.id,
        email: plan.email,
        role: "guest",
        ...inviteTokenColumns(token),
        invitedBy: opts.userId,
        expiresAt: new Date(now.getTime() + INVITE_TTL_MS),
      })
      .returning({ id: invites.id, expiresAt: invites.expiresAt });
    return { shareId, invite: invite!, status: "invited" as const };
  });

  const fresh = written.status === "invited";
  const status = !live ? "created" : same && !fresh ? "exists" : "updated";
  auditLog({
    subjectType: "sharing",
    action: live ? "update" : "create",
    phase: "completed",
    subjectId: written.shareId,
    userId: opts.userId,
    agentUserId: opts.agentUserId ?? undefined,
    proposalId: opts.sourceProposalId,
    workspaceId: plan.page.workspaceId,
    // Ids only: the space's members read this line, and the address is the
    // owner's to show.
    data: {
      op: "share_page",
      shareId: written.shareId,
      resourceType: "document",
      resourceId: plan.page.id,
      versionId: plan.versionId,
      inviteId: written.invite?.id ?? null,
      outcome: status,
    },
  });

  // After the commit: a failed email never undoes the share, and its link is
  // still handed over below. The title is the frozen one, as the link shows.
  const mail = fresh
    ? await emailInvite({
        type: "page",
        email: plan.email,
        role: "guest",
        inviteToken: token,
        inviterUserId: opts.userId,
        resourceTitle: publicTitleAndProperties(
          frozen?.publishedProperties ?? live?.snapshot
        ).title,
        accessEndsAt: expiresAt,
      })
    : null;

  return {
    status,
    shareId: written.shareId,
    email: plan.email,
    versionId: plan.versionId,
    expiresAt,
    person: {
      status: written.status,
      inviteId: written.invite?.id ?? null,
      expiresAt: written.invite?.expiresAt ?? null,
      emailSent: mail?.sent ?? false,
      emailError: mail && !mail.sent ? mail.reason : null,
      emailIssue: mail && !mail.sent ? mail.issue : null,
      ...(fresh && opts.mintToken ? { token } : {}),
    },
    frozen: payload && {
      reads: payload.reads.length,
      failed: payload.reads.filter((r) => !r.ok).length,
    },
    rowsWritten: status === "exists" ? 0 : 1,
  };
}

const concurrentChange = () =>
  new TRPCError({
    code: "CONFLICT",
    message: "This share just changed. Open the list again, then try again.",
  });

async function loadLiveShare(database: Db, pageId: string, email: string) {
  const [row] = await database
    .select({
      id: resourceShares.id,
      versionId: resourceShares.publishedDocumentVersionId,
      expiresAt: resourceShares.expiresAt,
      granteeUserId: resourceShares.granteeUserId,
      snapshot: resourceShares.publishedProperties,
    })
    .from(resourceShares)
    .where(liveShareWhere(pageId, email))
    .limit(1);
  return row;
}

/**
 * Send another version to somebody the page is already shared with. The same
 * door, the same gate and the same rule as {@link sharePageWithPerson}; the
 * expiry stays what it was.
 */
export async function updatePageShare(
  actor: ShareActor,
  req: { shareId: string; versionId: string }
): Promise<PageShareResult> {
  const database = await getDb();
  const share = await loadManagedShare(database, actor.userId, req.shareId);
  if (share.revokedAt) throw shareNotFound();
  return sharePageWithPerson(actor, {
    documentId: share.pageId,
    versionId: req.versionId,
    email: share.email,
    shareId: share.id,
  });
}

// ── Stop ─────────────────────────────────────────────────────────────────────

/**
 * A share the caller may manage. An id that names no share and one the caller
 * may not manage are the SAME answer: the person it was sent to knows its id.
 */
async function loadManagedShare(
  database: Db,
  userId: string,
  shareId: string
): Promise<{
  id: string;
  pageId: string;
  workspaceId: string;
  email: string;
  revokedAt: Date | null;
}> {
  const [row] = await database
    .select({
      id: resourceShares.id,
      audience: resourceShares.audience,
      pageId: resourceShares.resourceId,
      workspaceId: resourceShares.workspaceId,
      email: resourceShares.granteeEmail,
      revokedAt: resourceShares.revokedAt,
      ownerId: documents.userId,
    })
    .from(resourceShares)
    // A deleted page's shares can still be stopped.
    .leftJoin(documents, eq(documents.id, resourceShares.resourceId))
    .where(eq(resourceShares.id, shareId))
    .limit(1);
  if (!row || row.audience !== "person" || !row.workspaceId || !row.email) {
    throw shareNotFound();
  }
  try {
    await assertMaySharePage(database, userId, {
      workspaceId: row.workspaceId,
      ownerId: row.ownerId ?? "",
    });
  } catch (err) {
    if (err instanceof TRPCError && err.code === "FORBIDDEN") {
      throw shareNotFound();
    }
    throw err;
  }
  return {
    id: row.id,
    pageId: row.pageId,
    workspaceId: row.workspaceId,
    email: row.email,
    revokedAt: row.revokedAt,
  };
}

/**
 * Stop sharing a page with one person, permanently: their next open is "not
 * found" and an unused invite link is dead, in one transaction. Direct for
 * everyone (it only narrows), inside a key's grant. A copy already open in a
 * tab cannot be taken back.
 */
export async function unsharePage(
  actor: ShareActor,
  shareId: string
): Promise<{ status: "revoked" | "already_revoked"; shareId: string }> {
  const database = await getDb();
  const share = await loadManagedShare(database, actor.userId, shareId);
  const denied = await grantWriteDenial({
    subjectType: "share",
    action: "delete",
    workspaceId: share.workspaceId,
  });
  if (denied) throw new TRPCError({ code: "FORBIDDEN", message: denied });
  const revoked = await database.transaction((tx) =>
    revokeRows(tx, eq(resourceShares.id, share.id), actor.userId)
  );
  if (revoked.length === 0) return { status: "already_revoked", shareId };
  auditLog({
    subjectType: "sharing",
    action: "delete",
    phase: "completed",
    subjectId: shareId,
    userId: actor.userId,
    agentUserId: agentOf(actor) ?? undefined,
    workspaceId: share.workspaceId,
    data: {
      op: "unshare_page",
      shareId,
      resourceType: "document",
      resourceId: share.pageId,
      revoked: true,
    },
  });
  return { status: "revoked", shareId };
}

// ── Open ─────────────────────────────────────────────────────────────────────

export interface SharedPage {
  title: string | null;
  /** The page, composed to run in a scripts-allowed sandbox with no bridge. */
  page: string;
  /** Who sent it, by name; null when the account has none. Never an address. */
  sharedBy: string | null;
  sharedAt: Date;
}

/**
 * THE one read of a page shared with a person: the frozen copy, for the
 * signed-in account the row names. The row is found by share id AND account in
 * one query, so another person's id and an unknown id are the same miss, and
 * so is every other reason (revoked, expired, page gone, a version that is not
 * the page's, a space that no longer lets guests read). A FAILED read throws:
 * it is never folded into "not found".
 */
export async function openSharedPage(
  actor: ShareActor,
  shareId: string
): Promise<SharedPage> {
  assertHumanSession(actor, "Opening a page shared with you");
  const database = await getDb();
  const [row] = await database
    .select({
      pageId: documents.id,
      type: documents.type,
      mimeType: documents.mimeType,
      workspaceId: resourceShares.workspaceId,
      pinId: resourceShares.publishedDocumentVersionId,
      snapshot: resourceShares.publishedProperties,
      publishedAt: resourceShares.publishedAt,
      sharedBy: users.name,
    })
    .from(resourceShares)
    .innerJoin(documents, eq(documents.id, resourceShares.resourceId))
    .leftJoin(users, eq(users.id, resourceShares.publishedBy))
    .where(
      and(
        eq(resourceShares.id, shareId),
        eq(resourceShares.granteeUserId, actor.userId),
        eq(resourceShares.audience, "person"),
        eq(resourceShares.resourceType, "document"),
        openNowWhere(new Date()),
        isNull(documents.deletedAt)
      )
    )
    .limit(1);
  if (
    !row?.workspaceId ||
    !row.publishedAt ||
    !isFramePage(row) ||
    !(await spaceLetsGuestsRead(database, row.workspaceId))
  ) {
    throw sharedPageNotFound();
  }
  const pinned = await readPinnedBody(row.pinId, row.pageId);
  const payload = readPublishedPagePayload(row.snapshot?.[PUBLISHED_PAGE_KEY]);
  if (!pinned.ok || pinned.body?.format !== "html" || !payload) {
    throw sharedPageNotFound();
  }
  return {
    title: publicTitleAndProperties(row.snapshot).title ?? null,
    page: redactInternalIds(composePublishedPage(pinned.body.content, payload)),
    sharedBy: row.sharedBy?.trim() || null,
    sharedAt: row.publishedAt,
  };
}

// ── List ─────────────────────────────────────────────────────────────────────

export interface PageSharePerson {
  shareId: string;
  email: string;
  /** Their account's name once they joined, else null. */
  name: string | null;
  /** `expired`: past its date. `invite_expired`: never joined, link dead. */
  status: "joined" | "invited" | "invite_expired" | "expired";
  inviteId: string | null;
  versionId: string | null;
  versionNumber: number | null;
  /** The page has a newer version than the one they were sent. */
  behind: boolean;
  sharedAt: Date | null;
  expiresAt: Date | null;
}

export interface PageShareListing {
  /** The page's newest version: what "Send the new version" sends. */
  latestVersion: { id: string; number: number; createdAt: Date } | null;
  /** May this space's documents go to people outside it (its policy)? */
  allowed: boolean;
  people: PageSharePerson[];
  truncated: boolean;
}

/**
 * Who a page is shared with by name. For the people who may share it only, and
 * only signed in: it carries addresses. The page's public link is a separate
 * row with its own read (`shares.publicCopy`), and the screen shows both.
 */
export async function listPageShares(
  actor: ShareActor,
  documentId: string
): Promise<PageShareListing> {
  assertHumanSession(actor, "Seeing who a page is shared with");
  const database = await getDb();
  const page = await loadSharablePage(database, actor.userId, documentId);
  const [latest, rows, allowed] = await Promise.all([
    database
      .select({
        id: documentVersions.id,
        number: documentVersions.version,
        createdAt: documentVersions.createdAt,
      })
      .from(documentVersions)
      .where(eq(documentVersions.documentId, page.id))
      .orderBy(desc(documentVersions.version), desc(documentVersions.createdAt))
      .limit(1),
    database
      .select({
        shareId: resourceShares.id,
        email: resourceShares.granteeEmail,
        granteeUserId: resourceShares.granteeUserId,
        name: users.name,
        versionId: resourceShares.publishedDocumentVersionId,
        versionNumber: documentVersions.version,
        sharedAt: resourceShares.publishedAt,
        expiresAt: resourceShares.expiresAt,
      })
      .from(resourceShares)
      .leftJoin(users, eq(users.id, resourceShares.granteeUserId))
      .leftJoin(
        documentVersions,
        eq(documentVersions.id, resourceShares.publishedDocumentVersionId)
      )
      .where(
        and(
          eq(resourceShares.audience, "person"),
          eq(resourceShares.resourceId, page.id),
          isNull(resourceShares.revokedAt)
        )
      )
      .orderBy(desc(resourceShares.createdAt))
      .limit(PAGE_SHARE_LIST_CAP + 1),
    spaceLetsGuestsRead(database, page.workspaceId),
  ]);
  const shown = rows.slice(0, PAGE_SHARE_LIST_CAP);
  const waiting = shown.filter((r) => !r.granteeUserId).map((r) => r.email!);
  const open = waiting.length
    ? await database
        .select({ id: invites.id, email: invites.email })
        .from(invites)
        .where(
          and(
            eq(invites.type, "page"),
            eq(invites.resourceId, page.id),
            inArray(invites.email, waiting),
            gt(invites.expiresAt, new Date())
          )
        )
    : [];
  const inviteOf = new Map(open.map((i) => [i.email, i.id]));
  const now = Date.now();
  return {
    latestVersion: latest[0] ?? null,
    allowed,
    people: shown.map((r) => {
      const inviteId = inviteOf.get(r.email!) ?? null;
      return {
        shareId: r.shareId,
        email: r.email!,
        name: r.name?.trim() || null,
        status:
          r.expiresAt && r.expiresAt.getTime() <= now
            ? "expired"
            : r.granteeUserId
              ? "joined"
              : inviteId
                ? "invited"
                : "invite_expired",
        inviteId,
        versionId: r.versionId,
        versionNumber: r.versionNumber,
        behind: !!latest[0] && r.versionId !== latest[0].id,
        sharedAt: r.sharedAt,
        expiresAt: r.expiresAt,
      };
    }),
    truncated: rows.length > PAGE_SHARE_LIST_CAP,
  };
}
