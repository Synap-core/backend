/**
 * A VIEW SHARED WITH ONE PERSON BY EMAIL (founder, 29 Dec 2026): somebody on
 * this pod sees it LIVE, anybody else gets a COPY as it is now. The sharer
 * never picks which: {@link viewPersonStanding} says it before they send, and
 * {@link shareViewWithPerson} enforces it.
 *
 * THE COPY is a `person` row of `resource_shares` (0588, 0601), beside a made
 * page's: the same invite, email, page to open and permanent stop
 * (`writePersonShare`, `unsharePage`). What it holds is `view-freeze.ts`'s: the
 * rows the SHARER sees and the columns the view shows, as text. The person
 * never becomes a reader of the view or of any record in it.
 *
 * WHAT IS SENT IS WHAT WAS SHOWN. The sharer names the columns they were told
 * about; a column that was added since is refused, never sent quietly. The rows
 * are the ones of the moment it is sent.
 *
 * LIVE writes nothing: the person already reads the view, or is added to its
 * space through that door (`workspaces.addMember`), which widens what they see
 * and is the sharer's own choice.
 *
 * WHO. The view's owner or an admin of its space, who may also write it, when
 * the space lets a view go to guests. A view in no space: its owner. An agent
 * always files a proposal (`share/create`, `op: "share_view"`).
 */

import { randomUUID } from "node:crypto";
import { TRPCError } from "@trpc/server";
import {
  and,
  desc,
  drizzleSql,
  eq,
  getDb,
  getRequestApiKeyId,
  getWorkspaceMembership,
  gt,
  inArray,
  isNull,
  podParticipantWhere,
} from "@synap/database";
import {
  entities,
  invites,
  resourceShares,
  users,
  views,
  workspaceMembers,
  workspaces,
} from "@synap/database/schema";
import { POD_ADMIN_SYSTEM_SLUG } from "@synap-core/types/console";
import { isSpaceManageRole } from "@synap-core/types/workspaces";
import type { Locale } from "@synap-core/types/i18n";
import { checkPermissionOrPropose } from "../../utils/permission-check.js";
import { resolveExposurePolicy } from "./exposure-policy.js";
import {
  assertMayShareView,
  openNowWhere,
  sharedPageNotFound,
  type Db,
} from "./page-share-rows.js";
import {
  EMAIL_SHAPE,
  PAGE_SHARE_LIST_CAP,
  badRequest,
  loadLiveShare,
  loadManagedShare,
  shareNotFound,
  writePersonShare,
  type PagePersonInvite,
  type SharedPage,
} from "./page-share.js";
import {
  projectPublishedProperties,
  publicTitleAndProperties,
} from "./public-read.js";
import { agentKeyReach } from "./published-page.js";
import {
  assertHumanSession,
  attributedShareCaller,
  mayReceiveShareSecret,
  type ShareActor,
} from "./share-service.js";
import {
  FROZEN_VIEW_KEY,
  ViewCopyRefused,
  drawFrozenView,
  freezeView,
  loadViewRow,
  readFrozenView,
  type CoreColumn,
  type ViewFreeze,
  type ViewRow,
} from "./view-freeze.js";

/** The people named when only they can add somebody to a space. */
const NAMED_ADMINS = 3;

const viewNotFound = () =>
  new TRPCError({ code: "NOT_FOUND", message: "View not found" });

function addressOf(raw: string): string {
  const email = raw.trim().toLowerCase();
  if (!EMAIL_SHAPE.test(email) || email.length > 320) {
    throw badRequest("email is not an email address.");
  }
  return email;
}

/** Does the view's space let a view be read by somebody invited to it? */
async function spaceLetsViewsOut(
  database: Db,
  workspaceId: string | null
): Promise<boolean> {
  if (!workspaceId) return true;
  const [ws] = await database
    .select({ settings: workspaces.settings })
    .from(workspaces)
    .where(eq(workspaces.id, workspaceId))
    .limit(1);
  return (
    !!ws && resolveExposurePolicy(ws.settings).view.guest.read === "direct"
  );
}

/** A view `userId` may share. Who may is asked before anything is said of it. */
async function loadSharableView(
  database: Db,
  userId: string,
  viewId: string
): Promise<ViewRow> {
  const view = await loadViewRow(database, viewId);
  if (!view) throw viewNotFound();
  await assertMayShareView(database, userId, view);
  return view;
}

/**
 * The person at this address when they take part in this pod, else null. An
 * account alone is not taking part: a guest, or somebody sent a page, is an
 * outsider here and is never told apart from an unknown address.
 */
async function memberAt(
  database: Db,
  email: string
): Promise<{ id: string; name: string | null } | null> {
  const [person] = await database
    .select({ id: users.id, name: users.name })
    .from(users)
    .where(
      and(
        eq(drizzleSql`lower(${users.email})`, email),
        eq(users.userType, "human"),
        podParticipantWhere(users.id)
      )
    )
    .limit(1);
  return person ?? null;
}

// ── Before sending ───────────────────────────────────────────────────────────

/** What a copy would hold, shown before it goes. */
export interface ViewCopyPreview {
  rows: number;
  /** The view has more rows than a copy holds. */
  more: boolean;
  columns: Array<{ key: string; label: string; core: CoreColumn | null }>;
  /** Shown by the view, never copied. */
  leftOut: string[];
}

export type ViewPersonStanding =
  /** The sharer's own address. */
  | { mode: "self" }
  /**
   * `name`: somebody on this pod whom the view can't be opened to live, because
   * it is in no space. Null for anybody else.
   */
  | { mode: "copy"; name: string | null; copy: ViewCopyPreview }
  | {
      mode: "no_copy";
      name: string | null;
      why: "type" | "policy" | "filter" | "nothing";
    }
  /** They open it now. `rows`: of the rows the sharer sees, how many they do. */
  | {
      mode: "live";
      name: string | null;
      rows: { seen: number; of: number; more: boolean } | null;
    }
  /** They can't open it yet. `add`: the sharer may add them to its space. */
  | {
      mode: "live_blocked";
      name: string | null;
      space: { id: string; name: string };
      add: { userId: string } | null;
      admins: string[];
    };

const previewOf = (freeze: ViewFreeze): ViewCopyPreview => ({
  rows: freeze.frozen.rows.length,
  more: freeze.frozen.more,
  columns: freeze.frozen.columns.map((c, i) => ({
    ...c,
    key: freeze.columnKeys[i]!,
  })),
  leftOut: freeze.leftOut,
});

/**
 * What sharing `viewId` with this address does, read before it is done. Only
 * for the people who may share the view, and only signed in: it says whether an
 * address belongs to somebody on the pod.
 */
export async function viewPersonStanding(
  actor: ShareActor,
  req: { viewId: string; email: string }
): Promise<ViewPersonStanding> {
  assertHumanSession(actor, "Seeing who a view can be shared with");
  const database = await getDb();
  const view = await loadSharableView(database, actor.userId, req.viewId);
  const email = addressOf(req.email);
  const member = await memberAt(database, email);
  if (member?.id === actor.userId) return { mode: "self" };
  if (member) {
    const live = await liveStanding(database, actor.userId, view, member);
    if (live) return live;
  }

  const name = member?.name?.trim() || null;
  const none = (why: "type" | "policy" | "filter" | "nothing") =>
    ({ mode: "no_copy", name, why }) as const;
  if (!(await spaceLetsViewsOut(database, view.workspaceId))) {
    return none("policy");
  }
  try {
    const freeze = await freezeView(database, view, { userId: actor.userId });
    return { mode: "copy", name, copy: previewOf(freeze) };
  } catch (err) {
    if (err instanceof ViewCopyRefused) return none(err.why);
    throw err;
  }
}

/** Null: this view can't be live for anybody but its owner (it is in no space). */
async function liveStanding(
  database: Db,
  sharerId: string,
  view: ViewRow,
  member: { id: string; name: string | null }
): Promise<ViewPersonStanding | null> {
  const { assertViewAccess, entityLensWhereForViews } =
    await import("../../routers/views.js");
  const name = member.name?.trim() || null;
  const opens = await assertViewAccess(view, member.id, "read").then(
    () => true,
    (err) => {
      if (err instanceof TRPCError && err.code === "FORBIDDEN") return false;
      throw err;
    }
  );
  if (opens) {
    // Counted among the SHARER's rows only: a number of rows the sharer can't
    // see themselves would tell them those exist.
    const seen = await recordsOf(database, sharerId, view);
    if (!seen) return { mode: "live", name, rows: null };
    const [count] =
      seen.ids.length > 0
        ? await database
            .select({ n: drizzleSql<number>`count(*)::int` })
            .from(entities)
            .where(
              and(
                inArray(entities.id, seen.ids),
                entityLensWhereForViews(
                  member.id,
                  view.workspaceId ?? undefined,
                  true
                )
              )
            )
        : [{ n: 0 }];
    return {
      mode: "live",
      name,
      rows: { seen: count?.n ?? 0, of: seen.ids.length, more: seen.more },
    };
  }

  if (!view.workspaceId) return null;
  const [space] = await database
    .select({ name: workspaces.name, systemSlug: workspaces.systemSlug })
    .from(workspaces)
    .where(eq(workspaces.id, view.workspaceId))
    .limit(1);
  if (!space) throw viewNotFound();
  const seat = await getWorkspaceMembership(
    database,
    view.workspaceId,
    sharerId
  );
  // The rule of `workspaces.addMember`, which decides again when it is pressed.
  const mayAdd =
    space.systemSlug === POD_ADMIN_SYSTEM_SLUG
      ? seat?.role === "owner"
      : isSpaceManageRole(seat?.role);
  const admins = mayAdd
    ? []
    : await database
        .select({ name: users.name })
        .from(workspaceMembers)
        .innerJoin(users, eq(users.id, workspaceMembers.userId))
        .where(
          and(
            eq(workspaceMembers.workspaceId, view.workspaceId),
            inArray(workspaceMembers.role, ["owner", "admin"]),
            eq(users.userType, "human")
          )
        )
        .orderBy(users.name)
        .limit(NAMED_ADMINS);
  return {
    mode: "live_blocked",
    name,
    space: { id: view.workspaceId, name: space.name },
    add: mayAdd ? { userId: member.id } : null,
    admins: admins.flatMap((a) => (a.name?.trim() ? [a.name.trim()] : [])),
  };
}

/** The records of a view that has rows, as the sharer sees them; null for a canvas. */
async function recordsOf(
  database: Db,
  userId: string,
  view: ViewRow
): Promise<{ ids: string[]; more: boolean } | null> {
  if (view.category !== "structured" || !view.scopeProfileIds?.length) {
    return null;
  }
  const { viewsRouter } = await import("../../routers/views.js");
  const read = await viewsRouter
    .createCaller({
      db: database,
      authenticated: true,
      userId,
      workspaceId: view.workspaceId,
    } as never)
    .execute({ id: view.id, limit: 500, offset: 0, includeRelations: false });
  return {
    ids: read.entities.map((e) => e.id),
    more: "hasMore" in read ? !!read.hasMore : false,
  };
}

// ── Send ─────────────────────────────────────────────────────────────────────

export interface ViewCopyRequest {
  viewId: string;
  email: string;
  /** The keys of the columns the sharer was shown (`ViewCopyPreview.columns`). */
  columns: string[];
  /** A new copy for THIS share only; stopped meanwhile, nothing is sent. */
  shareId?: string;
}

export interface ViewCopyPlan {
  view: ViewRow;
  email: string;
  columns: string[];
}

/** Validate + authorize for `userId`. Re-run verbatim by the approval executor. */
export async function planViewCopy(
  database: Db,
  userId: string,
  req: ViewCopyRequest
): Promise<ViewCopyPlan> {
  const view = await loadSharableView(database, userId, req.viewId);
  const email = addressOf(req.email);
  if (!(await spaceLetsViewsOut(database, view.workspaceId))) {
    throw new TRPCError({
      code: "FORBIDDEN",
      message:
        "This space does not let its views be shared with people outside it.",
    });
  }
  if (req.shareId) {
    const live = await loadLiveShare(database, view.id, email);
    if (live?.id !== req.shareId) throw shareNotFound();
  } else {
    // Live for the team: a copy would go stale beside the view they can open.
    const member = await memberAt(database, email);
    if (member && (view.workspaceId || member.id === userId)) {
      throw badRequest(
        "This person is on this pod: they see the live view, not a copy."
      );
    }
  }
  return { view, email, columns: req.columns };
}

export type ViewCopyResult =
  | { status: "proposed"; proposalId: string }
  | {
      status: "created" | "updated" | "exists";
      shareId: string;
      email: string;
      person: PagePersonInvite;
      copy: ViewCopyPreview;
      rowsWritten: number;
    };

/** THE door: a person is applied directly, an agent gets a proposal. */
export async function shareViewWithPerson(
  actor: ShareActor,
  req: ViewCopyRequest
): Promise<ViewCopyResult> {
  const agentUserId = attributedShareCaller(
    actor,
    "Sharing needs a signed-in person, an agent key (run `synap init`) or an app you signed in to; this API key is none of them."
  );
  const database = await getDb();
  const plan = await planViewCopy(database, actor.userId, req);
  const by = {
    userId: actor.userId,
    agentUserId,
    agentApiKeyId: agentUserId ? (getRequestApiKeyId() ?? null) : null,
  };
  const freeze = await freezePlan(database, plan, by);
  const copy = previewOf(freeze);

  const perm = await checkPermissionOrPropose({
    userId: actor.userId,
    agentUserId: agentUserId ?? undefined,
    workspaceId: plan.view.workspaceId ?? undefined,
    // Filed in no space, as a page's: it names the person's address.
    proposalWorkspaceId: null,
    subjectType: "share",
    action: "create",
    source: actor.source ?? undefined,
    reasoning: actor.reasoning,
    data: {
      id: randomUUID(),
      op: "share_view",
      audience: "person",
      resourceType: "view",
      resourceId: plan.view.id,
      workspaceId: plan.view.workspaceId,
      // What the reviewer decides on: the view, the person, and what of it goes.
      viewName: plan.view.name,
      inviteEmail: plan.email,
      columns: plan.columns,
      copy: {
        rows: copy.rows,
        more: copy.more,
        columns: copy.columns.map((c) => c.label),
        leftOut: copy.leftOut,
      },
      ...(req.shareId ? { shareId: req.shareId } : {}),
    },
  });
  if ("denied" in perm && perm.denied) {
    throw new TRPCError({ code: "FORBIDDEN", message: perm.reason });
  }
  if ("proposalId" in perm) {
    return { status: "proposed", proposalId: perm.proposalId };
  }
  return writeViewCopy(database, plan, freeze, {
    ...by,
    mintToken: mayReceiveShareSecret(actor, agentUserId),
  });
}

/** Freeze an authorized plan, and refuse a column the sharer was not shown. */
async function freezePlan(
  database: Db,
  plan: ViewCopyPlan,
  by: {
    userId: string;
    agentUserId?: string | null;
    agentApiKeyId?: string | null;
  }
): Promise<ViewFreeze> {
  const reach = by.agentUserId
    ? await agentKeyReach(database, by.agentApiKeyId ?? null)
    : null;
  if (by.agentUserId && !reach) {
    throw new TRPCError({
      code: "FORBIDDEN",
      message:
        "The key this copy was asked with can't be found, so nothing was read for it.",
    });
  }
  const freeze = await freezeView(database, plan.view, {
    userId: by.userId,
    agentUserId: by.agentUserId,
    reach,
  });
  const agreed = new Set(plan.columns);
  if (freeze.columnKeys.some((key) => !agreed.has(key))) {
    throw new TRPCError({
      code: "CONFLICT",
      message:
        "This view shows other columns now. Check what will be sent, then share it again.",
    });
  }
  return freeze;
}

/** Freeze and write an authorized plan: the approval executor's half. */
export async function applyViewCopy(
  database: Db,
  plan: ViewCopyPlan,
  opts: {
    userId: string;
    agentUserId?: string | null;
    agentApiKeyId?: string | null;
    sourceProposalId?: string;
    mintToken: boolean;
  }
): Promise<Exclude<ViewCopyResult, { status: "proposed" }>> {
  const freeze = await freezePlan(database, plan, opts);
  return writeViewCopy(database, plan, freeze, opts);
}

async function writeViewCopy(
  database: Db,
  plan: ViewCopyPlan,
  freeze: ViewFreeze,
  opts: Parameters<typeof applyViewCopy>[2]
): Promise<Exclude<ViewCopyResult, { status: "proposed" }>> {
  const written = await writePersonShare(database, {
    resource: {
      type: "view",
      id: plan.view.id,
      rowWorkspaceId: null,
      workspaceId: plan.view.workspaceId,
    },
    op: "share_view",
    email: plan.email,
    live: await loadLiveShare(database, plan.view.id, plan.email),
    same: false,
    expiresAt: null,
    frozen: {
      publishedDocumentVersionId: null,
      publishedProperties: {
        ...projectPublishedProperties({ title: plan.view.name }),
        [FROZEN_VIEW_KEY]: freeze.frozen,
      },
    },
    userId: opts.userId,
    agentUserId: opts.agentUserId,
    sourceProposalId: opts.sourceProposalId,
    mintToken: opts.mintToken,
  });
  return { ...written, email: plan.email, copy: previewOf(freeze) };
}

/** Send the view as it is now to somebody who already has a copy. */
export async function updateViewCopy(
  actor: ShareActor,
  req: { shareId: string; columns: string[] }
): Promise<ViewCopyResult> {
  const database = await getDb();
  const share = await loadManagedShare(database, actor.userId, req.shareId);
  if (share.revokedAt || share.resourceType !== "view") throw shareNotFound();
  return shareViewWithPerson(actor, {
    viewId: share.pageId,
    email: share.email,
    columns: req.columns,
    shareId: share.id,
  });
}

// ── Open ─────────────────────────────────────────────────────────────────────

/**
 * The copy this person was sent, or null when the share is no copy of theirs
 * (the caller then asks for a page: one answer for every miss). A deleted view,
 * or a space that no longer lets its views out, ends it.
 */
export async function openViewCopy(
  actor: ShareActor,
  shareId: string,
  locale: Locale
): Promise<SharedPage | null> {
  assertHumanSession(actor, "Opening a page shared with you");
  const database = await getDb();
  const [row] = await database
    .select({
      workspaceId: views.workspaceId,
      snapshot: resourceShares.publishedProperties,
      publishedAt: resourceShares.publishedAt,
      sharedBy: users.name,
    })
    .from(resourceShares)
    .innerJoin(views, eq(views.id, resourceShares.resourceId))
    .leftJoin(users, eq(users.id, resourceShares.publishedBy))
    .where(
      and(
        eq(resourceShares.id, shareId),
        eq(resourceShares.granteeUserId, actor.userId),
        eq(resourceShares.audience, "person"),
        eq(resourceShares.resourceType, "view"),
        openNowWhere(new Date())
      )
    )
    .limit(1);
  if (!row) return null;
  const frozen = readFrozenView(row.snapshot?.[FROZEN_VIEW_KEY]);
  if (
    !frozen ||
    !row.publishedAt ||
    !(await spaceLetsViewsOut(database, row.workspaceId))
  ) {
    throw sharedPageNotFound();
  }
  return {
    title: publicTitleAndProperties(row.snapshot).title ?? null,
    page: drawFrozenView(frozen, locale),
    sharedBy: row.sharedBy?.trim() || null,
    sharedAt: row.publishedAt,
    copy: { rows: frozen.rows.length, more: frozen.more },
  };
}

// ── List ─────────────────────────────────────────────────────────────────────

export interface ViewCopyPerson {
  shareId: string;
  email: string;
  name: string | null;
  /** `invite_expired`: never joined, and their link no longer works. */
  status: "joined" | "invited" | "invite_expired";
  sharedAt: Date | null;
}

/** Who holds a copy of a view. It carries addresses: the people who may share it only. */
export async function listViewCopies(
  actor: ShareActor,
  viewId: string
): Promise<{ people: ViewCopyPerson[]; truncated: boolean }> {
  assertHumanSession(actor, "Seeing who a view is shared with");
  const database = await getDb();
  const view = await loadSharableView(database, actor.userId, viewId);
  const rows = await database
    .select({
      shareId: resourceShares.id,
      email: resourceShares.granteeEmail,
      granteeUserId: resourceShares.granteeUserId,
      name: users.name,
      sharedAt: resourceShares.publishedAt,
      openInvite: invites.id,
    })
    .from(resourceShares)
    .leftJoin(users, eq(users.id, resourceShares.granteeUserId))
    .leftJoin(
      invites,
      and(
        eq(invites.type, "page"),
        eq(invites.resourceId, resourceShares.resourceId),
        eq(invites.email, resourceShares.granteeEmail),
        gt(invites.expiresAt, new Date())
      )
    )
    .where(
      and(
        eq(resourceShares.audience, "person"),
        eq(resourceShares.resourceType, "view"),
        eq(resourceShares.resourceId, view.id),
        isNull(resourceShares.revokedAt)
      )
    )
    .orderBy(desc(resourceShares.createdAt))
    .limit(PAGE_SHARE_LIST_CAP + 1);
  return {
    people: rows.slice(0, PAGE_SHARE_LIST_CAP).map((r) => ({
      shareId: r.shareId,
      email: r.email!,
      name: r.name?.trim() || null,
      status: r.granteeUserId
        ? "joined"
        : r.openInvite
          ? "invited"
          : "invite_expired",
      sharedAt: r.sharedAt,
    })),
    truncated: rows.length > PAGE_SHARE_LIST_CAP,
  };
}
