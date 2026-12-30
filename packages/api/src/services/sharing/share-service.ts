/**
 * THE SHARE CORE — every owner share door calls this module:
 * tRPC `shares.*`, Hub REST `/shares*`, the `relations.exposeToAnchor` alias,
 * and the `share/create` approval executor. No door re-implements a rule.
 *
 * MODEL (0276 + the exposure read floor)
 *   - An ANCHOR is always a `projects` row with a workspace. A pod-personal
 *     (NULL-workspace) project is refused.
 *   - GUEST exposure = the record becomes readable by the anchor's members,
 *     guests included:
 *       entity   → a `visible_to` edge  entity → project
 *       document → its ENTITY's edge (documents follow their entity); a
 *                  document with no owning entity cannot be shared
 *       view     → `views.exposed_at/exposed_by` (+ `project_id` = anchor when
 *                  the view was unpinned; a view pinned to ANOTHER project, and
 *                  a scoped surface, are refused)
 *       project  → nothing to expose (members already see their project); a
 *                  project is shared by LINK only
 *   - A LINK = a `resource_shares` row (audience 'link', anchored) whose token
 *     redeems into a `project_members` row with role 'guest'. A link share also
 *     writes the guest exposure, so a redeemer sees what the link names.
 *   - A PERSON (share slice 2) = a guest share with `inviteEmail`: the guest
 *     exposure, plus ONE `invites` row of type 'project' (0529) addressed to
 *     that email, emailed through the Control Plane (`emailInvite`, the one
 *     mailer `workspaces.createInvite` uses) and spent by the one accept door
 *     (`acceptInviteFor`) into the same guest `project_members` row a link
 *     gives. No second grant table, no second mailer, no second accept path.
 *     The person reads what is `visible_to` the anchor project: the owner
 *     picks the anchor, and a project shares everything exposed to it.
 *
 * GOVERNANCE. `share.create` is ADMIN-floored in `@synap/governance-policy`:
 * the human owner shares DIRECTLY (the gate grants a non-agent principal), an
 * agent ALWAYS gets a proposal and no `governance_rules` row can widen it.
 * Approval (`share-executors.ts`) replays `applyShare` re-floored on the
 * proposal's subject, and creates a link row WITHOUT a token — only a signed-in
 * human mints the secret (`rotateLink`). Unshare / revoke narrow access and are
 * DIRECT for everyone, agents included.
 *
 * SECRETS. A link token is shown ONCE (`share` for a human, `rotateLink`) and
 * stored as its SHA-256 only (`utils/share-token.ts`); `public_token` is never
 * written. It is never logged: no logger call in this module takes it, the tRPC
 * audit middleware redacts an input key named `token`, and no audit payload
 * carries it. Redemption looks it up through the unique `token_hash` index —
 * never a scan — and answers every miss (unknown, revoked, expired) with the
 * SAME NOT_FOUND.
 */

import { TRPCError } from "@trpc/server";
import {
  getDb,
  and,
  eq,
  isNull,
  isNotNull,
  desc,
  gt,
  inArray,
  drizzleSql,
  eventRepository,
  ProjectMemberRepository,
  WorkspaceRepository,
  getActingAgentUserId,
  personOfOwner,
  liveRelationWhere,
} from "@synap/database";
import {
  entities,
  documents,
  views,
  projects,
  relations,
  resourceShares,
  projectMembers,
  workspaces,
  invites,
  users,
  APP_PERSON_KEY_TYPE,
} from "@synap/database/schema";
import { randomUUID } from "node:crypto";
import { checkPermissionOrPropose } from "../../utils/permission-check.js";
import { assertWorkspaceWrite } from "../../utils/workspace-write-access.js";
import { grantWriteDenial } from "../../utils/grant-write-check.js";
import { auditLog } from "../../utils/audit-log.js";
import {
  createRelationOwing,
  deleteRelationOwing,
} from "../links/relation-writer.js";
import { addProjectMemberOwing } from "../project-member-fact.js";
import { writeSettingsOwing } from "../workspace-settings-fact.js";
import { recordLogOnly } from "@synap/events";
import { commitEntityWrite } from "../entities/entity-fact.js";
import { generateShareToken, hashToken } from "../../utils/share-token.js";
import {
  inviteTokenColumns,
  newInviteToken,
} from "../../routers/workspaces/invite-token.js";
import {
  emailInvite,
  INVITE_TTL_MS,
  type InviteEmailIssue,
} from "../../routers/workspaces/helpers.js";
import { VISIBLE_TO } from "../../utils/project-scope.js";
import { SHARE_PIN_KEY } from "../../utils/view-share-pin.js";
import { sharePageBase } from "../../utils/deep-links.js";
import { isPublicCopyDrawn } from "@synap-core/types/documents";
import { assertAnchorAdmin } from "./anchor-admin.js";
import { isPublicationLive } from "./publication-live.js";
import {
  parseExposurePolicyInput,
  resolveExposurePolicy,
  storedExposurePolicyRecord,
  type ResolvedExposurePolicy,
  type ShareKind,
} from "./exposure-policy.js";
import {
  PUBLIC_DOORS_KEY,
  resolvePublicDoors,
  sharedClientIpFromEnv,
  storedPublicDoorsChoice,
  type PublicDoorsState,
} from "./public-doors-switch.js";
import {
  owningEntityOrder,
  owningEntityWhere,
} from "../document-owner/document-owner.js";

// ── Actor ────────────────────────────────────────────────────────────────────

/** Who is calling. Built by each door from its own auth context. */
export interface ShareActor {
  /** The human the write is for (an agent key's linked operator). */
  userId: string;
  /** The acting agent, when the caller is one. */
  agentUserId?: string | null;
  /** Request source (`ai` / `intelligence` for an AI-sourced call). */
  source?: string | null;
  /** Set for any API-key authenticated request (never for a Kratos session). */
  keyType?: string | null;
  reasoning?: string;
}

/** The acting agent (ambient scope first). Shared with `publish-service.ts`. */
export function agentOf(actor: ShareActor): string | null {
  return getActingAgentUserId() ?? actor.agentUserId ?? null;
}

/**
 * THE ATTRIBUTION FLOOR of every share door that writes (share, publish,
 * configure a site, publish records or charts to it). A caller is attributed
 * when it is one of:
 *  - a signed-in person (no API key);
 *  - an agent key: the gate runs the agent ladder (share.create is
 *    ADMIN-floored, so it proposes);
 *  - a person's own app sign-in token (`app_person`, backend#1046 "every pod
 *    app acts as the person who connects it"): the ONE identity door
 *    (`access/key-identity.ts`) resolved it AS that person, its grant cut down
 *    to what the app may give them now, every write stamped "via <app>". The
 *    gate then judges the person's role against that grant (rung 0 denies
 *    `share.create` the app was not given). The type is read from the key ROW
 *    by the auth door, never from the caller.
 * Any other key with no agent behind it (a bare `user_pat` / `service` /
 * `hub_inbound` key) is neither: the gate would read it as the person and
 * apply it, so it is refused here, as `/mcp` refuses such writes.
 *
 * Returns the acting agent (null for a person).
 */
export function attributedShareCaller(
  actor: ShareActor,
  refusal: string
): string | null {
  const agentUserId = agentOf(actor);
  if (actor.keyType && !agentUserId && actor.keyType !== APP_PERSON_KEY_TYPE) {
    throw new TRPCError({ code: "FORBIDDEN", message: refusal });
  }
  return agentUserId;
}

/**
 * A new link or publication secret is handed only to a signed-in person in
 * the pod (as `assertHumanSession`): never to an agent, and never to an API
 * key, a person's app token included. A write applied for a key leaves the
 * row without a token; the owner mints it from the pod.
 */
export function mayReceiveShareSecret(
  actor: ShareActor,
  agentUserId: string | null
): boolean {
  return agentUserId === null && !actor.keyType;
}

/** Is the caller a signed-in person ({@link assertHumanSession}'s one test)? */
export function isHumanSession(actor: ShareActor): boolean {
  return !(
    agentOf(actor) ||
    actor.keyType ||
    actor.source === "ai" ||
    actor.source === "intelligence"
  );
}

/**
 * The doors only a SIGNED-IN HUMAN may use: set the policy, mint a secret,
 * redeem one. An agent (attributed or ambient), an AI-sourced call and any
 * API-key request are refused — an agent must never hold a link secret, and
 * "agents get no set_policy door". Shared with `site-service.ts` (going live
 * and rotating a site token mint the site's public secret).
 */
export function assertHumanSession(actor: ShareActor, what: string): void {
  if (!isHumanSession(actor)) {
    throw new TRPCError({
      code: "FORBIDDEN",
      message: `${what} is a signed-in person's action; agents and API keys cannot do it.`,
    });
  }
}

// ── Loading ──────────────────────────────────────────────────────────────────

export const SHARE_AUDIENCES = ["guest", "link"] as const;
export type ShareAudience = (typeof SHARE_AUDIENCES)[number];

/** A share target after resolution. `document` resolves to its entity. */
type Target =
  | { kind: "entity"; id: string; workspaceId: string | null; ownerId: string }
  | {
      kind: "view";
      id: string;
      workspaceId: string | null;
      ownerId: string;
      projectId: string | null;
      exposedAt: Date | null;
      metadata: Record<string, unknown>;
    }
  | {
      kind: "project";
      id: string;
      workspaceId: string | null;
      ownerId: string;
    };

interface Anchor {
  id: string;
  workspaceId: string;
  userId: string;
}

type Db = Awaited<ReturnType<typeof getDb>>;

const notFound = (what: string) =>
  new TRPCError({ code: "NOT_FOUND", message: `${what} not found` });
const badRequest = (message: string) =>
  new TRPCError({ code: "BAD_REQUEST", message });

async function loadTarget(
  database: Db,
  kind: ShareKind,
  id: string
): Promise<Target> {
  if (kind === "entity" || kind === "document") {
    const [row] = await database
      .select({
        id: entities.id,
        workspaceId: entities.workspaceId,
        userId: entities.userId,
      })
      .from(entities)
      .where(
        kind === "entity"
          ? and(eq(entities.id, id), isNull(entities.deletedAt))
          : owningEntityWhere(id)
      )
      // A document resolves to its owner by the ONE owner rule (the one
      // `documents.get` names), never to whichever row comes first.
      .orderBy(...owningEntityOrder())
      .limit(1);
    if (!row) {
      throw kind === "entity"
        ? notFound("Entity")
        : badRequest(
            "This document has no owning entity, so it cannot be shared (a document follows its entity)."
          );
    }
    return {
      kind: "entity",
      id: row.id,
      workspaceId: row.workspaceId,
      ownerId: row.userId,
    };
  }
  if (kind === "view") {
    const [row] = await database
      .select({
        id: views.id,
        workspaceId: views.workspaceId,
        userId: views.userId,
        projectId: views.projectId,
        exposedAt: views.exposedAt,
        metadata: views.metadata,
      })
      .from(views)
      .where(eq(views.id, id))
      .limit(1);
    if (!row) throw notFound("View");
    return {
      kind: "view",
      id: row.id,
      workspaceId: row.workspaceId,
      ownerId: row.userId,
      projectId: row.projectId,
      exposedAt: row.exposedAt,
      metadata: (row.metadata ?? {}) as Record<string, unknown>,
    };
  }
  const [row] = await database
    .select({
      id: projects.id,
      workspaceId: projects.workspaceId,
      userId: projects.userId,
    })
    .from(projects)
    .where(eq(projects.id, id))
    .limit(1);
  if (!row) throw notFound("Project");
  return {
    kind: "project",
    id: row.id,
    workspaceId: row.workspaceId,
    ownerId: row.userId,
  };
}

/**
 * Does pod admin's public copy page draw this entity's body (a text
 * document or a web page, `isPublicCopyDrawn`)? What decides whether its page is handed out
 * as a publication's link when no showcase site is set (`sharePageBase`).
 */
async function entityBodyDrawn(
  database: Db,
  entityId: string
): Promise<boolean> {
  const [row] = await database
    .select({ type: documents.type })
    .from(entities)
    .innerJoin(documents, eq(documents.id, entities.documentId))
    .where(eq(entities.id, entityId))
    .limit(1);
  return isPublicCopyDrawn(row?.type);
}

async function loadAnchor(
  database: Db,
  anchorProjectId: string
): Promise<Anchor> {
  const [row] = await database
    .select({
      id: projects.id,
      workspaceId: projects.workspaceId,
      userId: projects.userId,
    })
    .from(projects)
    .where(eq(projects.id, anchorProjectId))
    .limit(1);
  if (!row) throw notFound("Anchor project");
  if (!row.workspaceId) {
    throw badRequest(
      "A pod-personal project (no workspace) cannot anchor a share."
    );
  }
  return { id: row.id, workspaceId: row.workspaceId, userId: row.userId };
}

async function loadWorkspaceSettings(
  database: Db,
  workspaceId: string
): Promise<unknown> {
  const [ws] = await database
    .select({ settings: workspaces.settings })
    .from(workspaces)
    .where(eq(workspaces.id, workspaceId))
    .limit(1);
  if (!ws) throw notFound("Workspace");
  return ws.settings;
}

async function loadPolicy(
  database: Db,
  workspaceId: string
): Promise<ResolvedExposurePolicy> {
  return resolveExposurePolicy(
    await loadWorkspaceSettings(database, workspaceId)
  );
}

// ── Share (the gate) ─────────────────────────────────────────────────────────

export interface ShareRequest {
  resourceType: ShareKind;
  resourceId: string;
  /** Omitted for a project → the project itself. */
  anchorProjectId?: string;
  audience: ShareAudience;
  /** Links only. */
  expiresAt?: Date | null;
  /**
   * Share with ONE PERSON by email (audience `guest` only): the guest
   * exposure plus a project invite to this address, emailed. The person is
   * seated as a guest of the anchor when they accept.
   */
  inviteEmail?: string | null;
}

/** The validated, authorized plan — what the gate carries and approval replays. */
export interface SharePlan {
  requestedKind: ShareKind;
  /** The id the caller named (a document's id, before it resolved to its entity). */
  requestedId: string;
  target: Target;
  anchor: Anchor;
  audience: ShareAudience;
  expiresAt: Date | null;
  /** The workspace whose policy (and governance) applies. */
  policyWorkspaceId: string;
  /** The person invited (trimmed, lower-cased), or null. */
  inviteEmail: string | null;
}

/** The record half of the share gate: the sharer may write the record. */
async function assertMayWriteTarget(
  database: Db,
  userId: string,
  target: Target
): Promise<void> {
  await assertWorkspaceWrite(database, userId, {
    workspaceId: target.workspaceId,
    ownerId: target.ownerId,
  });
}

/** Does the policy let `kind` be shared with `audience` directly? */
function policyLetsShare(
  policy: ResolvedExposurePolicy,
  kind: ShareKind,
  audience: ShareAudience
): boolean {
  return policy[kind][audience].read === "direct";
}

/** The gate's refusals: what "may not" reads as. Anything else is a failure. */
export function isShareRefusal(err: unknown): boolean {
  return (
    err instanceof TRPCError &&
    (err.code === "FORBIDDEN" ||
      err.code === "BAD_REQUEST" ||
      err.code === "NOT_FOUND")
  );
}

/**
 * May `userId` share this record with guests or by link? The record half of
 * {@link planShare}, run by its own steps: the record resolves (a document to
 * its owner, by the owner rule), the person may write it, and the record's
 * workspace policy lets this kind go to guests or to a link. The anchor is
 * chosen when sharing and checked then ({@link assertAnchorAdmin}); a pod-wide
 * record takes its anchor's policy, so it is judged then too. A refusal of
 * the gate is `false`; a failed read throws, never `false`.
 */
export async function mayShareRecord(
  database: Db,
  userId: string,
  req: { resourceType: "entity" | "document"; resourceId: string }
): Promise<boolean> {
  try {
    const target = await loadTarget(database, req.resourceType, req.resourceId);
    await assertMayWriteTarget(database, userId, target);
    if (!target.workspaceId) return true;
    const policy = await loadPolicy(database, target.workspaceId);
    return SHARE_AUDIENCES.some((audience) =>
      policyLetsShare(policy, req.resourceType, audience)
    );
  } catch (err) {
    if (isShareRefusal(err)) return false;
    throw err;
  }
}

/**
 * Validate + authorize a share for `userId` (the human the write is for). Every
 * check reads LOADED rows, never request-supplied workspace ids. Re-run
 * verbatim by the approval executor on the proposal's subject.
 */
export async function planShare(
  database: Db,
  userId: string,
  req: ShareRequest
): Promise<SharePlan> {
  const target = await loadTarget(database, req.resourceType, req.resourceId);
  const anchorId =
    req.anchorProjectId ?? (target.kind === "project" ? target.id : undefined);
  if (!anchorId) throw badRequest("anchorProjectId is required");
  const anchor = await loadAnchor(database, anchorId);

  if (target.kind === "project") {
    if (req.audience !== "link") {
      throw badRequest(
        "A project is shared by link; its members already see it."
      );
    }
    if (anchor.id !== target.id) {
      throw badRequest("A project link must be anchored on that project.");
    }
  }
  if (target.kind === "view") {
    if (target.metadata.scopedSurface === true) {
      throw badRequest(
        "A scoped surface (a lens's canonical board or home) cannot be shared."
      );
    }
    if (target.projectId && target.projectId !== anchor.id) {
      throw badRequest(
        "This view is pinned to another project and cannot be shared with this one."
      );
    }
  }
  if (req.audience !== "link" && req.expiresAt) {
    throw badRequest("Only a link can expire.");
  }
  const inviteEmail = req.inviteEmail?.trim().toLowerCase() || null;
  if (inviteEmail) {
    if (req.audience !== "guest") {
      throw badRequest(
        "A person is invited with audience 'guest'; a link has no invitee."
      );
    }
    if (!EMAIL_SHAPE.test(inviteEmail) || inviteEmail.length > 320) {
      throw badRequest("inviteEmail is not an email address.");
    }
  }
  if (req.expiresAt && req.expiresAt.getTime() <= Date.now()) {
    throw badRequest("expiresAt must be in the future.");
  }

  // AuthZ on the LOADED rows: write the record AND administer the anchor.
  await assertMayWriteTarget(database, userId, target);
  await assertAnchorAdmin(database, userId, anchor);

  // Policy: the record's workspace; a pod-wide record uses the anchor's.
  const policyWorkspaceId = target.workspaceId ?? anchor.workspaceId;
  const policy = await loadPolicy(database, policyWorkspaceId);
  if (!policyLetsShare(policy, req.resourceType, req.audience)) {
    throw new TRPCError({
      code: "FORBIDDEN",
      message: `This workspace's exposure policy does not allow sharing a ${req.resourceType} with ${req.audience === "link" ? "a link" : "guests"}.`,
    });
  }

  return {
    requestedKind: req.resourceType,
    requestedId: req.resourceId,
    target,
    anchor,
    audience: req.audience,
    expiresAt: req.expiresAt ?? null,
    policyWorkspaceId,
    inviteEmail,
  };
}

/** One `@`, something on each side, a dot in the domain: the door's zod `.email()` is the real check. */
const EMAIL_SHAPE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export type ShareResult =
  | { status: "proposed"; proposalId: string }
  | {
      status: "created" | "exists";
      resourceType: Target["kind"];
      resourceId: string;
      anchorProjectId: string;
      audience: ShareAudience;
      /** The link row, for a link share. */
      shareId?: string;
      /** Plaintext link token — present ONCE, on a human's fresh link only. */
      token?: string;
      /** The person invited, for a share with `inviteEmail`. */
      invite?: PersonInvite;
      /** Rows the write statements reported (0 when everything existed). */
      rowsWritten: number;
    };

/**
 * What a share with `inviteEmail` did about the person. `invited` = a new
 * project invite, emailed (or not: `emailSent` false WITH `emailError`, the
 * invite still made and its link copyable); `already_invited` = an open
 * invite to this project and address exists (no new email: "Copy a new link"
 * is `workspaces.regenerateInvite`); `already_member` = an account with this
 * email already holds a seat on the project (it sees the record now).
 */
export interface PersonInvite {
  status: "invited" | "already_invited" | "already_member";
  email: string;
  /** The invite row (`invited`, `already_invited`), else null. */
  inviteId: string | null;
  expiresAt: Date | null;
  /** Did the invite email go? False when no email was attempted. */
  emailSent: boolean;
  /** Why the email of a NEW invite did not go; null when it went or none was attempted. */
  emailError: string | null;
  /** `emailError` as a key (`InviteEmailIssue`); null when it is null. */
  emailIssue: InviteEmailIssue | null;
  /**
   * The invite link's token — present ONCE, on a signed-in person's fresh
   * invite only (never for an agent's approved share or an API key), so the
   * owner can copy the link when no email went.
   */
  token?: string;
}

/** The gate payload an agent's proposal stores (never a token). */
function proposalData(plan: SharePlan, req: ShareRequest) {
  return {
    id: randomUUID(),
    resourceType: req.resourceType,
    resourceId: req.resourceId,
    resolvedResourceType: plan.target.kind,
    resolvedResourceId: plan.target.id,
    anchorProjectId: plan.anchor.id,
    audience: plan.audience,
    expiresAt: plan.expiresAt ? plan.expiresAt.toISOString() : null,
    workspaceId: plan.policyWorkspaceId,
    ...(plan.inviteEmail ? { inviteEmail: plan.inviteEmail } : {}),
  };
}

/**
 * THE owner share door. A human is applied directly (and, for a new link,
 * handed its token once); an agent gets a proposal.
 */
export async function shareResource(
  actor: ShareActor,
  req: ShareRequest
): Promise<ShareResult> {
  const agentUserId = attributedShareCaller(
    actor,
    "Sharing needs a signed-in person, an agent key (run `synap init`) or an app you signed in to; this API key is none of them."
  );
  const database = await getDb();
  const plan = await planShare(database, actor.userId, req);

  const perm = await checkPermissionOrPropose({
    userId: actor.userId,
    agentUserId: agentUserId ?? undefined,
    workspaceId: plan.policyWorkspaceId,
    subjectType: "share",
    action: "create",
    source: actor.source ?? undefined,
    reasoning: actor.reasoning,
    data: proposalData(plan, req),
  });
  if ("denied" in perm && perm.denied) {
    throw new TRPCError({ code: "FORBIDDEN", message: perm.reason });
  }
  if ("proposalId" in perm) {
    return { status: "proposed", proposalId: perm.proposalId };
  }
  // Belt and braces: `share.create` is ADMIN-floored, so an agent can never be
  // granted here. If it ever were, it still gets no token; nor does a key.
  return applyShare(database, plan, {
    userId: actor.userId,
    agentUserId,
    mintToken: mayReceiveShareSecret(actor, agentUserId),
  });
}

/**
 * Write an authorized plan. Idempotent: an existing exposure / live link is
 * reported as `exists` (and never re-mints a token — `rotateLink` does that).
 */
export async function applyShare(
  database: Db,
  plan: SharePlan,
  opts: {
    userId: string;
    agentUserId?: string | null;
    sourceProposalId?: string;
    mintToken: boolean;
  }
): Promise<Extract<ShareResult, { status: "created" | "exists" }>> {
  const { target, anchor } = plan;
  let exposed: "created" | "exists" | "none" = "none";
  // Rows the WRITE statements reported (RETURNING), for the approval receipt —
  // never inferred from "we got here".
  let rowsWritten = 0;

  if (target.kind === "entity") {
    const [edge] = await database
      .select({ id: relations.id })
      .from(relations)
      .where(
        and(
          eq(relations.sourceEntityId, target.id),
          eq(relations.targetEntityId, anchor.id),
          eq(relations.type, VISIBLE_TO),
          liveRelationWhere()
        )
      )
      .limit(1);
    if (edge) {
      exposed = "exists";
    } else {
      // The edge and its `relation.create` fact commit together.
      const edgeRow = await createRelationOwing(
        {
          id: randomUUID(),
          sourceEntityId: target.id,
          targetEntityId: anchor.id,
          type: VISIBLE_TO,
          workspaceId: anchor.workspaceId,
          userId: opts.userId,
          agentUserId: opts.agentUserId ?? undefined,
          sourceProposalId: opts.sourceProposalId,
        },
        {
          actingUserId: opts.userId,
          agentUserId: opts.agentUserId ?? null,
          proposalId: opts.sourceProposalId ?? null,
        },
        // This IS the share door: the only writer allowed to mint `visible_to`.
        { exposureShareDoor: true }
      );
      rowsWritten += edgeRow ? 1 : 0;
      exposed = "created";
    }
  } else if (target.kind === "view") {
    // Re-read inside the write: the plan may be days old (a proposal).
    const [row] = await database
      .select({ projectId: views.projectId, exposedAt: views.exposedAt })
      .from(views)
      .where(eq(views.id, target.id))
      .limit(1);
    if (!row) throw notFound("View");
    if (row.projectId && row.projectId !== anchor.id) {
      throw badRequest(
        "This view is pinned to another project and cannot be shared with this one."
      );
    }
    if (row.projectId === anchor.id && row.exposedAt) {
      exposed = "exists";
    } else {
      const updatedViews = await database
        .update(views)
        .set({
          projectId: anchor.id,
          exposedAt: new Date(),
          exposedBy: opts.userId,
          // Remember that SHARING pinned this view, so unshare can unpin it
          // again instead of leaving it looking like a project surface.
          ...(row.projectId
            ? {}
            : {
                metadata: {
                  ...target.metadata,
                  [SHARE_PIN_KEY]: true,
                },
              }),
          updatedAt: new Date(),
        })
        .where(eq(views.id, target.id))
        .returning({ id: views.id });
      rowsWritten += updatedViews.length;
      exposed = "created";
    }
  }

  let shareId: string | undefined;
  let token: string | undefined;
  let linkStatus: "created" | "exists" | "none" = "none";
  if (plan.audience === "link") {
    const [live] = await database
      .select({ id: resourceShares.id })
      .from(resourceShares)
      .where(
        and(
          eq(resourceShares.resourceType, target.kind),
          eq(resourceShares.resourceId, target.id),
          eq(resourceShares.anchorProjectId, anchor.id),
          eq(resourceShares.audience, "link"),
          isNull(resourceShares.revokedAt)
        )
      )
      .limit(1);
    if (live) {
      shareId = live.id;
      linkStatus = "exists";
    } else {
      const minted = opts.mintToken ? generateShareToken() : undefined;
      const [row] = await database
        .insert(resourceShares)
        .values({
          resourceType: target.kind,
          resourceId: target.id,
          workspaceId: target.workspaceId,
          audience: "link",
          anchorProjectId: anchor.id,
          state: "draft",
          expiresAt: plan.expiresAt,
          createdBy: opts.userId,
          permissions: { read: true },
          tokenHash: minted ? hashToken(minted) : null,
          tokenPrefix: minted ? minted.slice(0, 6) : null,
        })
        .returning({ id: resourceShares.id });
      shareId = row!.id;
      rowsWritten += row ? 1 : 0;
      token = minted;
      linkStatus = "created";
    }
  }

  let invite: PersonInvite | undefined;
  if (plan.inviteEmail) {
    invite = await invitePerson(database, plan, plan.inviteEmail, opts);
    if (invite.status === "invited") rowsWritten += 1;
  }

  const created =
    exposed === "created" ||
    linkStatus === "created" ||
    invite?.status === "invited";
  auditLog({
    subjectType: "sharing",
    action: "create",
    phase: "completed",
    subjectId: shareId ?? target.id,
    userId: opts.userId,
    agentUserId: opts.agentUserId ?? undefined,
    proposalId: opts.sourceProposalId,
    workspaceId: anchor.workspaceId,
    data: {
      resourceType: target.kind,
      resourceId: target.id,
      anchorProjectId: anchor.id,
      audience: plan.audience,
      ...(shareId ? { shareId } : {}),
      // The invite's id and outcome, never its address or token.
      ...(invite
        ? { inviteId: invite.inviteId, inviteOutcome: invite.status }
        : {}),
      outcome: created ? "created" : "exists",
    },
  });

  return {
    status: created ? "created" : "exists",
    resourceType: target.kind,
    resourceId: target.id,
    anchorProjectId: anchor.id,
    audience: plan.audience,
    ...(shareId ? { shareId } : {}),
    ...(token ? { token } : {}),
    ...(invite ? { invite } : {}),
    rowsWritten,
  };
}

/**
 * The person half of a share: ONE open project invite per (project, email),
 * emailed through the one mailer. Never re-mints or re-sends for an open
 * invite, and never invites an address whose account already holds a seat.
 */
async function invitePerson(
  database: Db,
  plan: SharePlan,
  email: string,
  opts: { userId: string; mintToken: boolean }
): Promise<PersonInvite> {
  const { anchor } = plan;
  const [seated] = await database
    .select({ userId: projectMembers.userId })
    .from(projectMembers)
    .innerJoin(users, eq(users.id, projectMembers.userId))
    .where(
      and(
        eq(projectMembers.projectId, anchor.id),
        eq(drizzleSql`lower(${users.email})`, email)
      )
    )
    .limit(1);
  if (seated) {
    return {
      status: "already_member",
      email,
      inviteId: null,
      expiresAt: null,
      emailSent: false,
      emailError: null,
      emailIssue: null,
    };
  }
  const [open] = await database
    .select({ id: invites.id, expiresAt: invites.expiresAt })
    .from(invites)
    .where(
      and(
        eq(invites.type, "project"),
        eq(invites.projectId, anchor.id),
        eq(drizzleSql`lower(${invites.email})`, email),
        gt(invites.expiresAt, new Date())
      )
    )
    .limit(1);
  if (open) {
    return {
      status: "already_invited",
      email,
      inviteId: open.id,
      expiresAt: open.expiresAt,
      emailSent: false,
      emailError: null,
      emailIssue: null,
    };
  }

  const token = newInviteToken();
  const [row] = await database
    .insert(invites)
    .values({
      type: "project",
      workspaceId: null,
      projectId: anchor.id,
      resourceType:
        plan.requestedKind === "project" ? null : plan.requestedKind,
      resourceId: plan.requestedKind === "project" ? null : plan.requestedId,
      email,
      role: "guest",
      ...inviteTokenColumns(token),
      invitedBy: opts.userId,
      expiresAt: new Date(Date.now() + INVITE_TTL_MS),
    })
    .returning({ id: invites.id, expiresAt: invites.expiresAt });

  const names = await readInviteNames(database, plan);
  const sent = await emailInvite({
    type: "project",
    email,
    role: "guest",
    inviteToken: token,
    inviterUserId: opts.userId,
    projectName: names.projectName,
    resourceTitle: names.resourceTitle,
  });
  return {
    status: "invited",
    email,
    inviteId: row!.id,
    expiresAt: row!.expiresAt,
    emailSent: sent.sent,
    emailError: sent.sent ? null : sent.reason,
    emailIssue: sent.sent ? null : sent.issue,
    ...(opts.mintToken ? { token } : {}),
  };
}

/** The words an invite email carries: the anchor's name and the record's title. */
async function readInviteNames(
  database: Db,
  plan: SharePlan
): Promise<{ projectName: string | null; resourceTitle: string | null }> {
  const [project, title] = await Promise.all([
    database
      .select({ name: projects.name })
      .from(projects)
      .where(eq(projects.id, plan.anchor.id))
      .limit(1),
    plan.target.kind === "entity"
      ? database
          .select({ title: entities.title })
          .from(entities)
          .where(eq(entities.id, plan.target.id))
          .limit(1)
      : plan.target.kind === "view"
        ? database
            .select({ title: views.name })
            .from(views)
            .where(eq(views.id, plan.target.id))
            .limit(1)
        : Promise.resolve([] as Array<{ title: string | null }>),
  ]);
  return {
    projectName: project[0]?.name ?? null,
    resourceTitle: title[0]?.title?.trim() || null,
  };
}

/**
 * What a person invite names, for its preview (`workspaces.previewInvite`,
 * token-bound, so no access floor): the anchor project's name and the shared
 * record's title (a document's own title first), and where it opens. Missing
 * rows read as null, never as a failure: the accept door re-checks.
 */
export async function readPersonInviteSubject(invite: {
  projectId: string | null;
  resourceType: "entity" | "document" | "view" | null;
  resourceId: string | null;
}): Promise<{
  projectName: string | null;
  resourceTitle: string | null;
  resource: { type: "entity" | "document" | "view"; id: string } | null;
}> {
  const database = await getDb();
  const resource =
    invite.resourceType && invite.resourceId
      ? { type: invite.resourceType, id: invite.resourceId }
      : null;
  const [project, title] = await Promise.all([
    invite.projectId
      ? database
          .select({ name: projects.name })
          .from(projects)
          .where(eq(projects.id, invite.projectId))
          .limit(1)
      : Promise.resolve([] as Array<{ name: string }>),
    !resource
      ? Promise.resolve([] as Array<{ title: string | null }>)
      : resource.type === "document"
        ? database
            .select({ title: documents.title })
            .from(documents)
            .where(eq(documents.id, resource.id))
            .limit(1)
        : resource.type === "view"
          ? database
              .select({ title: views.name })
              .from(views)
              .where(eq(views.id, resource.id))
              .limit(1)
          : database
              .select({ title: entities.title })
              .from(entities)
              .where(eq(entities.id, resource.id))
              .limit(1),
  ]);
  return {
    projectName: project[0]?.name ?? null,
    resourceTitle: title[0]?.title?.trim() || null,
    resource,
  };
}

// ── Unshare / revoke (direct for everyone) ──────────────────────────────────

/**
 * Stop sharing a record with a project: remove the guest exposure AND revoke
 * every live link of it into that project. Direct for everyone (it only
 * narrows); the caller must still administer the anchor or write the record.
 * Guests who already joined keep their membership (they lose sight of this
 * record only).
 */
export async function unshareResource(
  actor: ShareActor,
  req: { resourceType: ShareKind; resourceId: string; anchorProjectId?: string }
): Promise<{
  status: "removed" | "none";
  revokedLinks: number;
  /** Open person invites to this record on this project, now dead. */
  revokedInvites: number;
}> {
  const database = await getDb();
  const target = await loadTarget(database, req.resourceType, req.resourceId);
  const anchorId =
    req.anchorProjectId ?? (target.kind === "project" ? target.id : undefined);
  if (!anchorId) throw badRequest("anchorProjectId is required");
  const anchor = await loadAnchor(database, anchorId);
  await assertCanNarrow(database, actor.userId, target, anchor);
  // A key narrows only inside its grant (no grant = a person): unsharing is a
  // `share.delete` where its share was checked (`planShare`), into the anchor.
  const denied = await grantWriteDenial({
    subjectType: "share",
    action: "delete",
    workspaceId: target.workspaceId ?? anchor.workspaceId,
    projectId: anchor.id,
    storedProjectIds: [anchor.id],
  });
  if (denied) throw new TRPCError({ code: "FORBIDDEN", message: denied });

  let removed = false;
  if (target.kind === "entity") {
    const edges = await database
      .select({
        id: relations.id,
        userId: relations.userId,
        workspaceId: relations.workspaceId,
      })
      .from(relations)
      .where(
        and(
          eq(relations.sourceEntityId, target.id),
          eq(relations.targetEntityId, anchor.id),
          eq(relations.type, VISIBLE_TO),
          liveRelationWhere()
        )
      );
    for (const edge of edges) {
      // The repository deletes by (id, owner); the edge's own owner is passed
      // so an anchor admin can remove an edge someone else minted. The ACTOR
      // is the fact's user and is recorded in the sharing audit row below.
      // Each edge's delete and its `relation.delete` fact commit together.
      await deleteRelationOwing(
        {
          id: edge.id,
          ownerUserId: edge.userId ?? actor.userId,
          type: VISIBLE_TO,
          sourceEntityId: target.id,
          targetEntityId: anchor.id,
          workspaceId: edge.workspaceId,
        },
        { actingUserId: actor.userId, agentUserId: agentOf(actor) }
      );
      removed = true;
    }
  } else if (target.kind === "view") {
    if (target.projectId === anchor.id && target.exposedAt) {
      const pinnedByShare = target.metadata[SHARE_PIN_KEY] === true;
      const { [SHARE_PIN_KEY]: _drop, ...metadata } = target.metadata;
      await database
        .update(views)
        .set({
          exposedAt: null,
          exposedBy: null,
          ...(pinnedByShare ? { projectId: null, metadata } : {}),
          updatedAt: new Date(),
        })
        .where(eq(views.id, target.id));
      removed = true;
    }
  }

  const revoked = await database
    .update(resourceShares)
    .set({
      revokedAt: new Date(),
      revokedBy: actor.userId,
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(resourceShares.resourceType, target.kind),
        eq(resourceShares.resourceId, target.id),
        eq(resourceShares.anchorProjectId, anchor.id),
        isNull(resourceShares.revokedAt)
      )
    )
    .returning({ id: resourceShares.id });

  // The open person invites that name this record on this project die with
  // the share: accepting one later would seat a guest on a project that no
  // longer shows them the record. A guest already seated keeps the seat, as a
  // link's guest does (see the docblock).
  const droppedInvites = await database
    .delete(invites)
    .where(
      and(
        eq(invites.type, "project"),
        eq(invites.projectId, anchor.id),
        inArray(invites.resourceId, [...new Set([req.resourceId, target.id])])
      )
    )
    .returning({ id: invites.id });

  const changed = removed || revoked.length > 0 || droppedInvites.length > 0;
  if (changed) {
    auditLog({
      subjectType: "sharing",
      action: "delete",
      phase: "completed",
      subjectId: target.id,
      userId: actor.userId,
      agentUserId: agentOf(actor) ?? undefined,
      workspaceId: anchor.workspaceId,
      data: {
        resourceType: target.kind,
        resourceId: target.id,
        anchorProjectId: anchor.id,
        exposureRemoved: removed,
        revokedShareIds: revoked.map((r) => r.id),
        revokedInviteIds: droppedInvites.map((r) => r.id),
      },
    });
  }
  return {
    status: changed ? "removed" : "none",
    revokedLinks: revoked.length,
    revokedInvites: droppedInvites.length,
  };
}

/** Narrowing needs LESS than sharing: administer the anchor OR write the record. */
export async function assertCanNarrow(
  database: Db,
  userId: string,
  target: Target,
  anchor: Anchor
): Promise<void> {
  try {
    await assertAnchorAdmin(database, userId, anchor);
    return;
  } catch (err) {
    // Only "not an anchor admin" falls through to the record-write check. A
    // failed membership read is a fault, never a refusal to reinterpret.
    if (!(err instanceof TRPCError && err.code === "FORBIDDEN")) throw err;
  }
  await assertWorkspaceWrite(database, userId, {
    workspaceId: target.workspaceId,
    ownerId: target.ownerId,
  });
}

async function loadLink(database: Db, shareId: string) {
  const [row] = await database
    .select({
      id: resourceShares.id,
      resourceType: resourceShares.resourceType,
      resourceId: resourceShares.resourceId,
      audience: resourceShares.audience,
      anchorProjectId: resourceShares.anchorProjectId,
      revokedAt: resourceShares.revokedAt,
      expiresAt: resourceShares.expiresAt,
    })
    .from(resourceShares)
    .where(eq(resourceShares.id, shareId))
    .limit(1);
  if (!row || row.audience !== "link" || !row.anchorProjectId) {
    throw notFound("Link");
  }
  return row as typeof row & { anchorProjectId: string };
}

/**
 * Revoke ONE link, permanently (0276 trigger: a revoked row is frozen; sharing
 * again creates a NEW row).
 *
 * BY DEFAULT the guests this link admitted are removed too. Revoking access has
 * to mean revoking access: a leaked link that was redeemed would otherwise stay
 * open forever through the memberships it left behind, and nobody would see
 * them as the link's doing. Only memberships whose `granted_via_share_id` is
 * THIS link are touched — a guest the owner invited, or one who came through a
 * different link, keeps their place. It also runs on an already-revoked link,
 * so an old revoke that kept people can be finished later. Pass
 * `removeGuests: false` to keep the people and only kill the link.
 *
 * Revoking the LINK ROW itself is direct for anyone who administers the
 * anchor, agents included: it only stops future redemptions and can never
 * widen access, so it needs no review. Removing an EXISTING member is a
 * different, more consequential action — it can end someone's access to
 * everything the project exposes — so an agent actor never triggers it here:
 * `removeGuests` is forced to `false` for an agent regardless of what was
 * asked. A human reaches the same outcome directly, or an agent proposes it
 * through `removeGuest` for one person at a time.
 */
export async function revokeLink(
  actor: ShareActor,
  shareId: string,
  options: { removeGuests?: boolean } = {}
): Promise<{
  status: "revoked" | "already_revoked";
  shareId: string;
  removedGuests: number;
}> {
  const database = await getDb();
  const link = await loadLink(database, shareId);
  const anchor = await loadAnchor(database, link.anchorProjectId);
  await assertAnchorAdmin(database, actor.userId, anchor);
  // A key revokes only inside its grant (no grant = a person): a link revoke
  // is a `share.delete` in the space of the project it opens.
  const denied = await grantWriteDenial({
    subjectType: "share",
    action: "delete",
    workspaceId: anchor.workspaceId,
    projectId: anchor.id,
    storedProjectIds: [anchor.id],
  });
  if (denied) throw new TRPCError({ code: "FORBIDDEN", message: denied });
  const removedGuests =
    (options.removeGuests ?? true) && !agentOf(actor)
      ? await removeGuestsGrantedBy(database, actor, anchor, shareId)
      : 0;
  if (link.revokedAt) {
    return { status: "already_revoked", shareId, removedGuests };
  }
  await database
    .update(resourceShares)
    .set({
      revokedAt: new Date(),
      revokedBy: actor.userId,
      updatedAt: new Date(),
    })
    .where(
      and(eq(resourceShares.id, shareId), isNull(resourceShares.revokedAt))
    );
  auditLog({
    subjectType: "sharing",
    action: "delete",
    phase: "completed",
    subjectId: shareId,
    userId: actor.userId,
    agentUserId: agentOf(actor) ?? undefined,
    workspaceId: anchor.workspaceId,
    data: {
      shareId,
      resourceType: link.resourceType,
      resourceId: link.resourceId,
      anchorProjectId: anchor.id,
      revoked: true,
      removedGuests,
    },
  });
  return { status: "revoked", shareId, removedGuests };
}

/** Remove the guest memberships one link granted. Returns how many. */
async function removeGuestsGrantedBy(
  database: Db,
  actor: ShareActor,
  anchor: Anchor,
  shareId: string
): Promise<number> {
  const guests = await database
    .select({ userId: projectMembers.userId })
    .from(projectMembers)
    .where(
      and(
        eq(projectMembers.projectId, anchor.id),
        eq(projectMembers.grantedViaShareId, shareId),
        eq(projectMembers.role, "guest")
      )
    );
  // Each seat's removal and its `projectMember.delete` record (the catalog
  // binds it to the log: nobody reacts to it) commit together.
  const removed = await commitEntityWrite(database, async (tx, events) => {
    const repo = new ProjectMemberRepository(tx, events);
    for (const g of guests) {
      await repo.remove(
        { projectId: anchor.id, userId: g.userId },
        actor.userId
      );
      await recordLogOnly(tx, {
        type: "projectMember.delete.completed",
        subjectType: "projectMember",
        subjectId: g.userId,
        userId: actor.userId,
        agentUserId: agentOf(actor),
        workspaceId: anchor.workspaceId,
        data: {
          projectId: anchor.id,
          role: "guest",
          revokedShareId: shareId,
        },
      });
    }
  });
  await removed.afterCommit();
  return guests.length;
}

/**
 * Remove ONE person from a project, directly and for good. Either
 *  - `userId`: their GUEST membership is deleted, so they lose every record
 *    exposed to that project, AND every open person invite to that project
 *    addressed to their account's email dies with it (a removed person cannot
 *    walk back in through an invite already in their inbox); or
 *  - `inviteId`: a person invited by email who has not joined yet: that open
 *    invite is deleted, so its link answers "not found".
 * They can come back only through a new share or a live link. Anchor owner or
 * workspace owner/admin only. Only a GUEST membership: a member or viewer is
 * managed through the project's own member doors, never here.
 */
export async function removeGuest(
  actor: ShareActor,
  input: { projectId: string; userId?: string; inviteId?: string }
): Promise<{
  status: "removed" | "not_a_guest" | "not_invited";
  projectId: string;
  /** Open person invites to this project that died with this removal. */
  invitesRevoked: number;
}> {
  if (!input.userId === !input.inviteId) {
    throw badRequest("Pass exactly one of userId or inviteId.");
  }
  const database = await getDb();
  const anchor = await loadAnchor(database, input.projectId);
  await assertAnchorAdmin(database, actor.userId, anchor);

  if (input.inviteId) {
    const dropped = await database
      .delete(invites)
      .where(
        and(
          eq(invites.id, input.inviteId),
          eq(invites.type, "project"),
          eq(invites.projectId, anchor.id)
        )
      )
      .returning({ id: invites.id });
    if (dropped.length === 0) {
      return { status: "not_invited", projectId: anchor.id, invitesRevoked: 0 };
    }
    auditLog({
      subjectType: "invite",
      action: "delete",
      phase: "completed",
      subjectId: input.inviteId,
      userId: actor.userId,
      agentUserId: agentOf(actor) ?? undefined,
      workspaceId: anchor.workspaceId,
      data: { projectId: anchor.id, type: "project", disposition: "revoked" },
    });
    return { status: "removed", projectId: anchor.id, invitesRevoked: 1 };
  }

  const userId = input.userId!;
  const [member] = await database
    .select({ role: projectMembers.role, email: users.email })
    .from(projectMembers)
    .leftJoin(users, eq(users.id, projectMembers.userId))
    .where(
      and(
        eq(projectMembers.projectId, anchor.id),
        eq(projectMembers.userId, userId)
      )
    )
    .limit(1);
  if (!member || member.role !== "guest") {
    return { status: "not_a_guest", projectId: anchor.id, invitesRevoked: 0 };
  }
  await new ProjectMemberRepository(database, eventRepository).remove(
    { projectId: anchor.id, userId },
    actor.userId
  );
  const dropped = member.email
    ? await database
        .delete(invites)
        .where(
          and(
            eq(invites.type, "project"),
            eq(invites.projectId, anchor.id),
            eq(drizzleSql`lower(${invites.email})`, member.email.toLowerCase())
          )
        )
        .returning({ id: invites.id })
    : [];
  auditLog({
    subjectType: "projectMember",
    action: "delete",
    phase: "completed",
    subjectId: userId,
    userId: actor.userId,
    agentUserId: agentOf(actor) ?? undefined,
    workspaceId: anchor.workspaceId,
    data: {
      projectId: anchor.id,
      role: "guest",
      revokedInviteIds: dropped.map((r) => r.id),
    },
  });
  return {
    status: "removed",
    projectId: anchor.id,
    invitesRevoked: dropped.length,
  };
}

/**
 * Mint (or replace) a link's secret. HUMAN only. Returns the plaintext ONCE;
 * only its hash and a 6-character display prefix are stored. A revoked or
 * expired link cannot be re-tokened — share again for a new one.
 */
export async function rotateLink(
  actor: ShareActor,
  shareId: string
): Promise<{ shareId: string; token: string; tokenPrefix: string }> {
  assertHumanSession(actor, "Minting a link");
  const database = await getDb();
  const link = await loadLink(database, shareId);
  const anchor = await loadAnchor(database, link.anchorProjectId);
  await assertAnchorAdmin(database, actor.userId, anchor);
  if (link.revokedAt) {
    throw badRequest("This link was revoked; share again to get a new link.");
  }
  if (link.expiresAt && link.expiresAt.getTime() <= Date.now()) {
    throw badRequest("This link has expired; share again to get a new link.");
  }
  const token = generateShareToken();
  const tokenPrefix = token.slice(0, 6);
  const updated = await database
    .update(resourceShares)
    .set({ tokenHash: hashToken(token), tokenPrefix, updatedAt: new Date() })
    .where(
      and(eq(resourceShares.id, shareId), isNull(resourceShares.revokedAt))
    )
    .returning({ id: resourceShares.id });
  if (updated.length === 0) {
    throw badRequest("This link was revoked; share again to get a new link.");
  }
  auditLog({
    subjectType: "sharing",
    action: "update",
    phase: "completed",
    subjectId: shareId,
    userId: actor.userId,
    workspaceId: anchor.workspaceId,
    // The prefix is display-only (already shown in listShares); the token and
    // its hash never enter an audit row.
    data: { shareId, tokenRotated: true, tokenPrefix },
  });
  return { shareId, token, tokenPrefix };
}

/** The ONE answer for every redemption miss — no oracle between unknown,
 *  revoked and expired. */
const LINK_UNAVAILABLE = () =>
  new TRPCError({ code: "NOT_FOUND", message: "This link is not available." });

/**
 * A signed-in person presents a link token and becomes a GUEST of its anchor
 * project. Indexed hash lookup (unique `token_hash` index), never a scan.
 * Idempotent: an existing membership (any role) is returned as-is — a link
 * never demotes or promotes an existing member.
 */
export async function redeemLink(
  actor: ShareActor,
  token: string
): Promise<{ status: "joined" | "already_member"; projectId: string }> {
  assertHumanSession(actor, "Redeeming a link");
  if (typeof token !== "string" || token.length < 16 || token.length > 256) {
    throw LINK_UNAVAILABLE();
  }
  const database = await getDb();
  const [link] = await database
    .select({
      id: resourceShares.id,
      audience: resourceShares.audience,
      anchorProjectId: resourceShares.anchorProjectId,
      revokedAt: resourceShares.revokedAt,
      expiresAt: resourceShares.expiresAt,
    })
    .from(resourceShares)
    .where(eq(resourceShares.tokenHash, hashToken(token)))
    .limit(1);
  if (
    !link ||
    link.audience !== "link" ||
    !link.anchorProjectId ||
    link.revokedAt ||
    (link.expiresAt && link.expiresAt.getTime() <= Date.now())
  ) {
    throw LINK_UNAVAILABLE();
  }
  const projectId = link.anchorProjectId;

  const [existing] = await database
    .select({ id: projectMembers.id })
    .from(projectMembers)
    .where(
      and(
        eq(projectMembers.projectId, projectId),
        eq(projectMembers.userId, actor.userId)
      )
    )
    .limit(1);
  if (existing) return { status: "already_member", projectId };

  const [anchor] = await database
    .select({ workspaceId: projects.workspaceId })
    .from(projects)
    .where(eq(projects.id, projectId))
    .limit(1);
  if (!anchor) throw LINK_UNAVAILABLE();

  try {
    // The seat and its `projectMember.create` fact commit together; the log
    // row is the fact's one events row.
    await addProjectMemberOwing({
      member: {
        projectId,
        userId: actor.userId,
        role: "guest",
        grantedViaShareId: link.id,
      },
      actingUserId: actor.userId,
      workspaceId: anchor.workspaceId,
      auditData: { projectId, role: "guest", grantedViaShareId: link.id },
    });
  } catch (err) {
    // A concurrent redeem won the (project, user) unique index: same outcome.
    const [raced] = await database
      .select({ id: projectMembers.id })
      .from(projectMembers)
      .where(
        and(
          eq(projectMembers.projectId, projectId),
          eq(projectMembers.userId, actor.userId)
        )
      )
      .limit(1);
    if (raced) return { status: "already_member", projectId };
    throw err;
  }
  await database
    .update(resourceShares)
    .set({ lastAccessedAt: new Date() })
    .where(eq(resourceShares.id, link.id));
  return { status: "joined", projectId };
}

// ── Listing ──────────────────────────────────────────────────────────────────

export const LIST_SHARES_CAP = 100;

/** One person a project's shares reach (`ShareListing.people`). */
export interface SharePerson {
  /** `joined`: holds a guest seat. `invited`: an open invite, not yet accepted. */
  status: "invited" | "joined";
  /** The seated person (`joined`); null for an invite. What `removeGuest({userId})` takes. */
  userId: string | null;
  /** The open invite (`invited`); null for a seat. What `removeGuest({inviteId})` takes. */
  inviteId: string | null;
  /** Their name, else their email. */
  displayName: string;
  email: string | null;
  /** Up to two letters for an avatar. */
  initials: string;
  role: "guest";
  /** When the seat was given (`joined`) or the invite sent (`invited`). */
  invitedAt: Date;
  /** When an open invite stops working; null for a seat. */
  expiresAt: Date | null;
}

/**
 * A person's initials: the first letters of the first two words of their
 * name, else of the first two parts of their email's local part
 * ("ada.lovelace@…" → "AL"); "?" when there is neither.
 */
export function personInitials(
  name: string | null | undefined,
  email: string | null | undefined
): string {
  const fromName = (name ?? "").trim().split(/\s+/).filter(Boolean);
  const parts =
    fromName.length > 0
      ? fromName
      : (email ?? "")
          .split("@")[0]!
          .split(/[._+-]+/)
          .filter(Boolean);
  const letters =
    parts.length > 1
      ? `${parts[0]![0] ?? ""}${parts[1]![0] ?? ""}`
      : (parts[0] ?? "").slice(0, 2);
  return letters.toUpperCase() || "?";
}

export interface ShareListing {
  exposures: Array<{
    resourceType: "entity" | "view";
    resourceId: string;
    anchorProjectId: string;
  }>;
  links: Array<{
    id: string;
    resourceType: string;
    resourceId: string;
    anchorProjectId: string | null;
    tokenPrefix: string | null;
    hasToken: boolean;
    expiresAt: Date | null;
    revokedAt: Date | null;
    createdAt: Date;
    createdBy: string;
  }>;
  /**
   * The record's PUBLIC rows — current and past publications, so a
   * surface can mark "on the public web" for a publish made in any session.
   * Newest first, capped like the rest. A resource listing only: a
   * publication is never anchored on a project, so an anchor listing's is
   * always `[]`. Never a token, its hash, or a snapshot VALUE — the snapshot's
   * keys only.
   */
  publications: Array<{
    id: string;
    resourceType: string;
    resourceId: string;
    /** 'published' | 'draft' (unpublished, or revoked — a revoke also drafts). */
    state: string;
    publishedAt: Date | null;
    revokedAt: Date | null;
    tokenPrefix: string | null;
    /** False after an agent's approved publish until the owner mints the url. */
    hasToken: boolean;
    /**
     * THE one derivation of "served on the public web right now": published,
     * not revoked, not expired, and a url exists. Consumers read this, never
     * re-derive it from state + revokedAt.
     */
    live: boolean;
    /** The snapshot's keys (never its values). */
    publishedFields: string[];
    /**
     * The site this row publishes the record into (0336), or null for the
     * record's standalone publication. A member row has no token of its own:
     * it is live through its site.
     */
    siteShareId: string | null;
    createdAt: Date;
    createdBy: string;
  }>;
  /**
   * How many PEOPLE can see what this project shares: its distinct GUEST
   * members, however they joined (invite or any link). A share to a project
   * is a share to all of them, so the owner needs this number to know how far
   * a share reaches. A count only — never who.
   *
   * `null` on a resource listing: a record can be exposed to several projects,
   * so there is no single number; ask the anchor listing of each project.
   */
  guestCount: number | null;
  /**
   * WHO this project's shares reach, for its owner/admin to manage: its GUEST
   * members ("joined", however they came: an invite or a link) and the open
   * person invites to it ("invited", not yet accepted, unexpired). Newest
   * first, each half capped at {@link LIST_SHARES_CAP} (`truncated`). Only on
   * an ANCHOR listing, whose caller administers the anchor
   * ({@link assertAnchorAdmin}): a guest, or a person who only writes a
   * record, never reads who else it reaches. `null` on a resource listing
   * (a record can be exposed to several projects: ask each anchor's listing).
   */
  people: SharePerson[] | null;
  /**
   * Does this pod hand out a page people read a publication on
   * (`sharePageBase`: a showcase site, `SYNAP_SHARE_PAGE_URL`; or, for a
   * record whose body pod admin's page draws, pod admin's own `/d/` page)?
   * False = a publication has only its developer address, so a surface must
   * not promise a page.
   */
  publicPage: boolean;
  /** True when any list hit {@link LIST_SHARES_CAP}. */
  truncated: boolean;
}

/**
 * Who a record is shared with (by resource) or what a project shares (by
 * anchor). Capped. Never returns a token or its hash. The caller must be able
 * to administer the anchor, or write the record.
 */
export async function listShares(
  actor: ShareActor,
  req:
    | { resourceType: ShareKind; resourceId: string }
    | { anchorProjectId: string }
): Promise<ShareListing> {
  const database = await getDb();
  const cap = LIST_SHARES_CAP;
  const exposures: ShareListing["exposures"] = [];
  let publicationRows: Array<{
    id: string;
    audience: string;
    resourceType: string;
    resourceId: string;
    state: string;
    publishedAt: Date | null;
    revokedAt: Date | null;
    expiresAt: Date | null;
    tokenPrefix: string | null;
    tokenHash: string | null;
    publishedProperties: unknown;
    siteShareId: string | null;
    createdAt: Date;
    createdBy: string;
  }> = [];

  let guestCount: number | null = null;
  let people: SharePerson[] | null = null;
  let peopleTruncated = false;
  // The record a resource listing is about, when it is an entity: whether a
  // page link is handed out for it depends on its body (`publicPage`).
  let pageEntityId: string | null = null;
  let linkWhere;
  if ("anchorProjectId" in req) {
    const anchor = await loadAnchor(database, req.anchorProjectId);
    await assertAnchorAdmin(database, actor.userId, anchor);
    const [guests] = await database
      .select({
        n: drizzleSql<number>`count(distinct ${projectMembers.userId})::int`,
      })
      .from(projectMembers)
      .where(
        and(
          eq(projectMembers.projectId, anchor.id),
          eq(projectMembers.role, "guest")
        )
      );
    guestCount = Number(guests?.n ?? 0);
    const read = await readPeople(database, anchor.id, cap);
    people = read.people;
    peopleTruncated = read.truncated;
    const edges = await database
      .select({ sourceEntityId: relations.sourceEntityId })
      .from(relations)
      .where(
        and(
          eq(relations.targetEntityId, anchor.id),
          eq(relations.type, VISIBLE_TO),
          liveRelationWhere()
        )
      )
      .orderBy(desc(relations.createdAt))
      .limit(cap);
    for (const e of edges) {
      if (e.sourceEntityId)
        exposures.push({
          resourceType: "entity",
          resourceId: e.sourceEntityId,
          anchorProjectId: anchor.id,
        });
    }
    const exposedViews = await database
      .select({ id: views.id })
      .from(views)
      .where(and(eq(views.projectId, anchor.id), isNotNull(views.exposedAt)))
      .orderBy(desc(views.exposedAt))
      .limit(cap);
    for (const v of exposedViews) {
      exposures.push({
        resourceType: "view",
        resourceId: v.id,
        anchorProjectId: anchor.id,
      });
    }
    linkWhere = eq(resourceShares.anchorProjectId, anchor.id);
  } else {
    const target = await loadTarget(database, req.resourceType, req.resourceId);
    await assertWorkspaceWrite(database, actor.userId, {
      workspaceId: target.workspaceId,
      ownerId: target.ownerId,
    });
    if (target.kind === "entity") pageEntityId = target.id;
    if (target.kind === "entity") {
      const edges = await database
        .select({ targetEntityId: relations.targetEntityId })
        .from(relations)
        .where(
          and(
            eq(relations.sourceEntityId, target.id),
            eq(relations.type, VISIBLE_TO),
            liveRelationWhere()
          )
        )
        .limit(cap);
      for (const e of edges) {
        if (e.targetEntityId)
          exposures.push({
            resourceType: "entity",
            resourceId: target.id,
            anchorProjectId: e.targetEntityId,
          });
      }
    } else if (target.kind === "view" && target.projectId && target.exposedAt) {
      exposures.push({
        resourceType: "view",
        resourceId: target.id,
        anchorProjectId: target.projectId,
      });
    }
    linkWhere = and(
      eq(resourceShares.resourceType, target.kind),
      eq(resourceShares.resourceId, target.id)
    );
    // Publications. A document resolved to its entity above, and a RECORD
    // publication row is always `resource_type = 'entity'`, so this is the one
    // lookup for both kinds; a view has none. A project's public row is its
    // SITE (0336), which the site doors report (`siteStatus`), not this list.
    if (target.kind === "entity")
      publicationRows = await database
        .select({
          id: resourceShares.id,
          audience: resourceShares.audience,
          resourceType: resourceShares.resourceType,
          resourceId: resourceShares.resourceId,
          state: resourceShares.state,
          publishedAt: resourceShares.publishedAt,
          revokedAt: resourceShares.revokedAt,
          expiresAt: resourceShares.expiresAt,
          tokenPrefix: resourceShares.tokenPrefix,
          tokenHash: resourceShares.tokenHash,
          publishedProperties: resourceShares.publishedProperties,
          siteShareId: resourceShares.siteShareId,
          createdAt: resourceShares.createdAt,
          createdBy: resourceShares.createdBy,
        })
        .from(resourceShares)
        .where(
          and(
            eq(resourceShares.resourceType, target.kind),
            eq(resourceShares.resourceId, target.id),
            eq(resourceShares.audience, "public")
          )
        )
        .orderBy(desc(resourceShares.createdAt))
        .limit(cap);
  }

  const rows = await database
    .select({
      id: resourceShares.id,
      resourceType: resourceShares.resourceType,
      resourceId: resourceShares.resourceId,
      anchorProjectId: resourceShares.anchorProjectId,
      tokenPrefix: resourceShares.tokenPrefix,
      tokenHash: resourceShares.tokenHash,
      expiresAt: resourceShares.expiresAt,
      revokedAt: resourceShares.revokedAt,
      createdAt: resourceShares.createdAt,
      createdBy: resourceShares.createdBy,
    })
    .from(resourceShares)
    .where(and(linkWhere, eq(resourceShares.audience, "link")))
    .orderBy(desc(resourceShares.createdAt))
    .limit(cap);

  const now = Date.now();
  const publications: ShareListing["publications"] = publicationRows.map(
    ({ tokenHash, expiresAt, publishedProperties, audience, ...r }) => {
      const hasToken = !!tokenHash;
      return {
        ...r,
        hasToken,
        live: isPublicationLive(
          { ...r, audience, expiresAt, hasToken },
          { via: r.siteShareId ? "site" : "token", now }
        ),
        publishedFields:
          publishedProperties &&
          typeof publishedProperties === "object" &&
          !Array.isArray(publishedProperties)
            ? Object.keys(publishedProperties)
            : [],
      };
    }
  );

  return {
    exposures: exposures.slice(0, cap),
    links: rows.map(({ tokenHash, ...r }) => ({ ...r, hasToken: !!tokenHash })),
    publications,
    guestCount,
    people,
    publicPage:
      sharePageBase({ podAdminDraws: false }) !== undefined ||
      (pageEntityId !== null &&
        sharePageBase({ podAdminDraws: true }) !== undefined &&
        (await entityBodyDrawn(database, pageEntityId))),
    truncated:
      exposures.length >= cap ||
      rows.length >= cap ||
      publicationRows.length >= cap ||
      peopleTruncated,
  };
}

/**
 * The people of one anchor: its guest seats and its open person invites, two
 * bounded reads run together, newest first.
 */
async function readPeople(
  database: Db,
  projectId: string,
  cap: number
): Promise<{ people: SharePerson[]; truncated: boolean }> {
  const [seats, open] = await Promise.all([
    database
      .select({
        userId: projectMembers.userId,
        invitedAt: projectMembers.invitedAt,
        name: users.name,
        email: users.email,
      })
      .from(projectMembers)
      .leftJoin(users, eq(users.id, projectMembers.userId))
      .where(
        and(
          eq(projectMembers.projectId, projectId),
          eq(projectMembers.role, "guest")
        )
      )
      .orderBy(desc(projectMembers.invitedAt))
      .limit(cap),
    database
      .select({
        id: invites.id,
        email: invites.email,
        createdAt: invites.createdAt,
        expiresAt: invites.expiresAt,
      })
      .from(invites)
      .where(
        and(
          eq(invites.type, "project"),
          eq(invites.projectId, projectId),
          gt(invites.expiresAt, new Date())
        )
      )
      .orderBy(desc(invites.createdAt))
      .limit(cap),
  ]);
  const people: SharePerson[] = [
    ...seats.map((r): SharePerson => ({
      status: "joined",
      userId: r.userId,
      inviteId: null,
      displayName: r.name?.trim() || r.email || r.userId,
      email: r.email ?? null,
      initials: personInitials(r.name, r.email),
      role: "guest",
      invitedAt: r.invitedAt,
      expiresAt: null,
    })),
    ...open.map((r): SharePerson => ({
      status: "invited",
      userId: null,
      inviteId: r.id,
      displayName: r.email,
      email: r.email,
      initials: personInitials(null, r.email),
      role: "guest",
      invitedAt: r.createdAt,
      expiresAt: r.expiresAt,
    })),
  ].sort((a, b) => b.invitedAt.getTime() - a.invitedAt.getTime());
  return {
    people,
    truncated: seats.length >= cap || open.length >= cap,
  };
}

// ── Policy (owner only, human only) ──────────────────────────────────────────

/**
 * Does `userId` own this workspace (an agent principal stands for its person,
 * who owns the space)? The one test of {@link assertWorkspaceOwner}, the gate
 * of the policy and public-doors doors. No workspace = NOT_FOUND; a failed
 * read throws.
 */
export async function ownsWorkspace(
  database: Db,
  userId: string,
  workspaceId: string
): Promise<boolean> {
  const [ws] = await database
    .select({ ownerId: workspaces.ownerId })
    .from(workspaces)
    .where(eq(workspaces.id, workspaceId))
    .limit(1);
  if (!ws) throw notFound("Workspace");
  return (
    ws.ownerId === userId ||
    (await personOfOwner(database, userId)) === ws.ownerId
  );
}

async function assertWorkspaceOwner(
  database: Db,
  userId: string,
  workspaceId: string
): Promise<void> {
  if (!(await ownsWorkspace(database, userId, workspaceId))) {
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "Only the workspace owner can see or change what it shares.",
    });
  }
}

/**
 * The EFFECTIVE policy (defaults filled, ceiling applied), COMPLETE: every
 * kind × audience × action plus each public cell's `fields` allowlist. Owner
 * only — the owner is its one reader, so nothing is withheld. Exactly the
 * `kinds` that {@link setExposurePolicy} requires, so get → edit → set is a
 * lossless round-trip.
 */
export async function getExposurePolicy(
  actor: ShareActor,
  workspaceId: string
): Promise<ResolvedExposurePolicy> {
  const database = await getDb();
  await assertWorkspaceOwner(database, actor.userId, workspaceId);
  return loadPolicy(database, workspaceId);
}

/**
 * Store the owner's policy through the ONE writer. Owner + signed-in human
 * only — agents have no door here. `null` resets to the code default.
 * FULL REPLACE of a COMPLETE document: a payload missing any kind, audience,
 * action or public `fields` is refused (BAD_REQUEST) — never stored with the
 * omission silently reset to the default. The public-doors switch stored under
 * the same key is carried over untouched ({@link setPublicDoors} owns it).
 *
 * Tightening a cell NEVER retracts what is already shared: the policy is a
 * ceiling checked when something is shared or published, and no reader
 * re-checks it (`POLICY_CHANGE_EFFECT`, served as `shares.policyChangeEffect`).
 */
export async function setExposurePolicy(
  actor: ShareActor,
  workspaceId: string,
  policy: unknown
): Promise<ResolvedExposurePolicy> {
  assertHumanSession(actor, "Changing what a workspace shares");
  const database = await getDb();
  await assertWorkspaceOwner(database, actor.userId, workspaceId);
  let stored: Record<string, unknown> | null = null;
  if (policy !== null) {
    try {
      stored = parseExposurePolicyInput(policy) as Record<string, unknown>;
    } catch (err) {
      throw badRequest(
        `Invalid exposure policy: ${err instanceof Error ? err.message : String(err)}`
      );
    }
  }
  // The public-doors switch shares the stored key but not this door: it is set
  // only by `setPublicDoors`, so replacing (or resetting) the grid keeps it.
  const doors = storedPublicDoorsChoice(
    await loadWorkspaceSettings(database, workspaceId)
  );
  if (doors !== null) {
    stored = { ...(stored ?? {}), [PUBLIC_DOORS_KEY]: doors };
  }
  const { value: updated } = await writeSettingsOwing({
    workspaceId,
    userId: actor.userId,
    agentUserId: agentOf(actor),
    changedKeys: ["exposurePolicy"],
    write: async (tx, events) => ({
      wrote: true,
      value: await new WorkspaceRepository(
        tx as never,
        events
      ).setExposurePolicy(workspaceId, stored, actor.userId),
    }),
  });
  auditLog({
    subjectType: "sharing",
    action: "update",
    phase: "completed",
    subjectId: workspaceId,
    userId: actor.userId,
    workspaceId,
    data: { exposurePolicy: stored },
  });
  return resolveExposurePolicy(updated.settings);
}

// ── Public doors switch (owner only, human only to change) ──────────────────

/**
 * Do this workspace's public pages and forms answer right now, and why? Owner
 * only. `sharedClientIp` is the pod's reason for a default of OFF — the surface
 * says so beside the switch (see `public-doors-switch.ts`).
 */
export async function getPublicDoors(
  actor: ShareActor,
  workspaceId: string
): Promise<PublicDoorsState> {
  const database = await getDb();
  await assertWorkspaceOwner(database, actor.userId, workspaceId);
  return resolvePublicDoors(
    await loadWorkspaceSettings(database, workspaceId),
    sharedClientIpFromEnv()
  );
}

/**
 * Turn a workspace's public pages and forms on (`true`) or off (`false`), or
 * go back to the pod default (`null`). Owner + signed-in human only, like the
 * policy: an agent must never open a public door. Stored inside the
 * server-owned exposure-policy key through its ONE writer; the policy grid is
 * left exactly as it is.
 */
export async function setPublicDoors(
  actor: ShareActor,
  workspaceId: string,
  enabled: boolean | null
): Promise<PublicDoorsState> {
  assertHumanSession(actor, "Turning public pages and forms on or off");
  const database = await getDb();
  await assertWorkspaceOwner(database, actor.userId, workspaceId);
  const { [PUBLIC_DOORS_KEY]: _prior, ...rest } =
    storedExposurePolicyRecord(
      await loadWorkspaceSettings(database, workspaceId)
    ) ?? {};
  const next: Record<string, unknown> =
    enabled === null ? rest : { ...rest, [PUBLIC_DOORS_KEY]: enabled };
  const { value: updated } = await writeSettingsOwing({
    workspaceId,
    userId: actor.userId,
    agentUserId: agentOf(actor),
    changedKeys: ["exposurePolicy"],
    write: async (tx, events) => ({
      wrote: true,
      value: await new WorkspaceRepository(
        tx as never,
        events
      ).setExposurePolicy(
        workspaceId,
        Object.keys(next).length > 0 ? next : null,
        actor.userId
      ),
    }),
  });
  auditLog({
    subjectType: "sharing",
    action: "update",
    phase: "completed",
    subjectId: workspaceId,
    userId: actor.userId,
    workspaceId,
    data: { publicDoorsEnabled: enabled },
  });
  return resolvePublicDoors(updated.settings, sharedClientIpFromEnv());
}
