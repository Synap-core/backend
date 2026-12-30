/**
 * A VIEW SHARED WITH ONE PERSON BY EMAIL (founder, 29 Dec 2026): somebody on
 * this pod sees it LIVE, anybody else gets a COPY as it is now. The sharer
 * never picks which: {@link viewPersonStanding} says it before they send, and
 * {@link shareViewWithPerson} enforces it.
 *
 * Sending again to the same address replaces the copy they have.
 *
 * THE COPY is a `person` row of `resource_shares` (0588, 0601), beside a made
 * page's: the same invite, email, page to open and permanent stop
 * (`writePersonShare`, `unsharePage`). What it holds is `view-freeze.ts`'s: the
 * rows the SHARER sees and the columns the view shows, as text. The person
 * never becomes a reader of the view or of any record in it.
 *
 * WHAT IS SENT IS WHAT WAS SHOWN. The sharer names the columns they were told
 * about, and they must be the ones a copy holds now, no more and no fewer. A
 * proposal stores the columns the POD read, never the agent's list, and they are
 * what the reviewer sees; one that appears before the approval is refused then.
 * The rows are the ones of the moment it is sent; the VIEW is not: a proposal
 * keeps what decides its content (`viewFingerprint`), and a view that was renamed,
 * filtered, pointed at another kind or moved since is refused, to be asked again.
 *
 * WHO IS HERE is said to a signed-in person who may share the view and is no
 * guest, a bounded number of times ({@link mayAskWhoIsHere}), and only as
 * that: never a name. An agent or a key is not told, by a refusal either: its
 * request goes to a person as it is.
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
  gt,
  inArray,
  isNull,
  listableEntityWhere,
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
import type { Locale } from "@synap-core/types/i18n";
import { AccessContext } from "../../access/index.js";
import { checkHubRateLimit } from "../../utils/hub-protocol-rate-limit.js";
import { projectLensWhere } from "../../utils/project-scope.js";
import { viewPinFor } from "../../utils/view-share-pin.js";
import {
  assertMayAddPeople,
  assertPodOwnerForPodAdminSpace,
  getPodAdminRole,
} from "../../utils/workspace-role.js";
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
  isHumanSession,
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
): Promise<{ id: string } | null> {
  const [person] = await database
    .select({ id: users.id })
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

/** Throws unless this caller may learn whether an address belongs to somebody here. */
async function mayAskWhoIsHere(actor: ShareActor): Promise<void> {
  assertHumanSession(actor, "Seeing who a view can be shared with");
  const audience = await AccessContext.operator({
    userId: actor.userId,
  }).audience();
  if (audience !== "member") {
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "Only a member can share a view with a person.",
    });
  }
  checkHubRateLimit(actor.userId, "viewPerson");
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
   * `here`: somebody on this pod, but the view is in no space, so it can't be
   * opened to them live.
   */
  | { mode: "copy"; here: boolean; copy: ViewCopyPreview }
  | {
      mode: "no_copy";
      here: boolean;
      why: "type" | "policy" | "filter" | "nothing";
    }
  /** They open it now. `rows`: of the rows the sharer sees, how many they do. */
  | {
      mode: "live";
      rows: { seen: number; of: number; more: boolean } | null;
    }
  /**
   * They can't open it yet. `add`: the sharer may add them to its space, which
   * opens ALL of it. `copy`: the smaller choice, when a copy can be made.
   */
  | {
      mode: "live_blocked";
      copy: ViewCopyPreview | null;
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
  const database = await getDb();
  const view = await loadSharableView(database, actor.userId, req.viewId);
  const email = addressOf(req.email);
  await mayAskWhoIsHere(actor);
  const member = await memberAt(database, email);
  if (member?.id === actor.userId) return { mode: "self" };
  const live = member
    ? await liveStanding(database, actor.userId, view, member.id)
    : null;
  if (live?.mode === "live") return live;

  const offer = await copyOffer(database, actor.userId, view);
  if (live) return { ...live, copy: offer.copy ?? null };
  const here = member !== null;
  return offer.copy
    ? { mode: "copy", here, copy: offer.copy }
    : { mode: "no_copy", here, why: offer.why };
}

/** What a copy would hold now, or why there is none. */
async function copyOffer(
  database: Db,
  userId: string,
  view: ViewRow
): Promise<
  | { copy: ViewCopyPreview }
  | { copy?: undefined; why: "type" | "policy" | "filter" | "nothing" }
> {
  if (!(await spaceLetsViewsOut(database, view.workspaceId))) {
    return { why: "policy" };
  }
  try {
    return { copy: previewOf(await freezeView(database, view, { userId })) };
  } catch (err) {
    if (err instanceof ViewCopyRefused) return { why: err.why };
    throw err;
  }
}

/** A gate's own answer, as yes or no; any other failure is thrown. */
const allows = (gate: Promise<unknown>): Promise<boolean> =>
  gate.then(
    () => true,
    (err) => {
      if (err instanceof TRPCError && err.code === "FORBIDDEN") return false;
      throw err;
    }
  );

/** Can this person open the view now? */
async function opensNow(view: ViewRow, userId: string): Promise<boolean> {
  const { assertViewAccess } = await import("../../routers/views.js");
  return allows(assertViewAccess(view, userId, "read"));
}

/** Null: this view can't be live for anybody but its owner (it is in no space). */
async function liveStanding(
  database: Db,
  sharerId: string,
  view: ViewRow,
  memberId: string
): Promise<
  | Extract<ViewPersonStanding, { mode: "live" }>
  | Omit<Extract<ViewPersonStanding, { mode: "live_blocked" }>, "copy">
  | null
> {
  if (await opensNow(view, memberId)) {
    const { entityLensWhereForViews } = await import("../../routers/views.js");
    // The project the view is held to FOR THEM (`viewPinFor`): it may filter
    // them and not the sharer.
    const pin = await viewPinFor(view, memberId);
    // Counted among the SHARER's rows only: a number of rows the sharer can't
    // see themselves would tell them those exist.
    const seen = await recordsOf(database, sharerId, view);
    if (!seen) return { mode: "live", rows: null };
    const [count] =
      seen.ids.length > 0
        ? await database
            .select({ n: drizzleSql<number>`count(*)::int` })
            .from(entities)
            .where(
              and(
                inArray(entities.id, seen.ids),
                entityLensWhereForViews(
                  memberId,
                  view.workspaceId ?? undefined,
                  true
                ),
                // The listing rule, with their lens: as `views.execute` lists.
                listableEntityWhere({ projectLens: pin }),
                pin ? projectLensWhere(entities.id, pin) : undefined
              )
            )
        : [{ n: 0 }];
    return {
      mode: "live",
      rows: { seen: count?.n ?? 0, of: seen.ids.length, more: seen.more },
    };
  }

  if (!view.workspaceId) return null;
  const [space] = await database
    .select({ name: workspaces.name })
    .from(workspaces)
    .where(eq(workspaces.id, view.workspaceId))
    .limit(1);
  if (!space) throw viewNotFound();
  // The gates of `workspaces.addMember`, which decide again when it is pressed.
  const who = { actorId: sharerId, workspaceId: view.workspaceId };
  const mayAdd =
    (await allows(assertMayAddPeople(who))) &&
    (await allows(assertPodOwnerForPodAdminSpace(who)));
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
    space: { id: view.workspaceId, name: space.name },
    add: mayAdd ? { userId: memberId } : null,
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
}

export interface ViewCopyPlan {
  view: ViewRow;
  email: string;
  columns: string[];
  /** The view as it was when a proposal asked; a direct share has none. */
  fingerprint?: string;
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
  if (isHumanSession(actor)) {
    // Live for the team: a copy would go stale beside the view they can open.
    await mayAskWhoIsHere(actor);
    const member = await memberAt(database, plan.email);
    if (member && (await opensNow(plan.view, member.id))) {
      throw badRequest(
        "This person is on this pod and can open the live view: send them the link."
      );
    }
  }
  const by = {
    userId: actor.userId,
    agentUserId,
    agentApiKeyId: agentUserId ? (getRequestApiKeyId() ?? null) : null,
  };
  const freeze = await freezePlan(database, plan, by);
  if (plan.columns.some((key) => !freeze.columnKeys.includes(key))) {
    throw columnsChanged();
  }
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
      viewName: freeze.view.name,
      viewFingerprint: freeze.fingerprint,
      inviteEmail: plan.email,
      // The pod's own list, and the labels beside it name exactly these.
      columns: freeze.columnKeys,
      copy: {
        rows: copy.rows,
        more: copy.more,
        columns: copy.columns.map((c) => c.label),
        leftOut: copy.leftOut,
      },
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

const columnsChanged = () =>
  new TRPCError({
    code: "CONFLICT",
    message:
      "This view shows other columns now. Check what will be sent, then share it again.",
  });

/** Freeze an authorized plan, and refuse a column that was not agreed to. */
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
  if (
    plan.fingerprint !== undefined &&
    plan.fingerprint !== freeze.fingerprint
  ) {
    throw new TRPCError({
      code: "CONFLICT",
      message:
        "This view changed since the copy was asked for, so nothing was sent. Reject this request and ask for the copy again to send the view as it is now.",
    });
  }
  const agreed = new Set(plan.columns);
  if (freeze.columnKeys.some((key) => !agreed.has(key))) {
    throw columnsChanged();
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
        ...projectPublishedProperties({ title: freeze.view.name }),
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

/** One copy somebody sent of a view that is in no space. */
export interface LooseViewCopy {
  shareId: string;
  /** Who has it. */
  email: string;
  /** Who sent it, by name; null when the account has none. */
  sentBy: string | null;
  sharedAt: Date | null;
}

/**
 * The copies nobody else could find: of a view in no space, only its owner sees
 * who has one. For the pod's owner, signed in, to stop (`unsharePage`). It says
 * who sent what to whom and when, never the view's name nor anything in it.
 */
export async function listLooseViewCopies(
  actor: ShareActor
): Promise<{ copies: LooseViewCopy[]; truncated: boolean }> {
  assertHumanSession(actor, "Seeing the copies people sent");
  if ((await getPodAdminRole(actor.userId)) !== "owner") {
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "Only the pod's owner can see the copies people sent.",
    });
  }
  const database = await getDb();
  const rows = await database
    .select({
      shareId: resourceShares.id,
      email: resourceShares.granteeEmail,
      sentBy: users.name,
      sharedAt: resourceShares.publishedAt,
    })
    .from(resourceShares)
    .leftJoin(views, eq(views.id, resourceShares.resourceId))
    .leftJoin(users, eq(users.id, resourceShares.publishedBy))
    .where(
      and(
        eq(resourceShares.audience, "person"),
        eq(resourceShares.resourceType, "view"),
        isNull(resourceShares.revokedAt),
        isNull(views.workspaceId)
      )
    )
    .orderBy(desc(resourceShares.publishedAt))
    .limit(PAGE_SHARE_LIST_CAP + 1);
  return {
    copies: rows.slice(0, PAGE_SHARE_LIST_CAP).map((r) => ({
      ...r,
      email: r.email!,
      sentBy: r.sentBy?.trim() || null,
    })),
    truncated: rows.length > PAGE_SHARE_LIST_CAP,
  };
}
