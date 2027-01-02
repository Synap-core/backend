/**
 * THE PUBLISH DOOR — put a record on the public web, and take it
 * off again. Every door calls this module: tRPC `shares.publish` /
 * `shares.unpublish`, Hub REST `POST /shares/publish` / `POST /shares/unpublish`,
 * and the `share/create` approval executor (an agent's publish).
 *
 * WHAT A PUBLICATION IS (0276). One `resource_shares` row per record with
 * `audience = 'public'`, addressed by a TOKEN exactly like a link row (the same
 * token machinery: `generateShareToken`, stored as SHA-256 + a 6-char prefix, handed
 * out by the publish that makes it and, when the pod can keep it encrypted,
 * again by `public-link.ts`). `GET /public/shares/:token` (`public-read.ts`) serves it only while
 * `state = 'published'`, not revoked, not expired. What it serves is fixed HERE,
 * at publish time, never read from the live record:
 *   - `published_properties` — a SNAPSHOT of exactly the keys the workspace's
 *     workspace exposure policy's PUBLIC cell for that kind allowlists in
 *     `fields` (`resolvePublicFields`, `exposure-policy.ts`; `title`
 *     = the record's title), scalar values only (string / finite number /
 *     boolean; a Date becomes its ISO string), re-filtered through the SAME
 *     `projectPublishedProperties` the read uses (identity keys and id-valued
 *     properties never enter the row);
 *   - `published_document_version_id` — the record's document's RELEASE when
 *     it has one (`documents.released_version_id`, versions plan b24e4f1a
 *     slice 5), so the public copy does not drift as drafts continue; a
 *     document never released keeps the latest `document_versions` checkpoint;
 *   - for an HTML page (Surfaces P6b, `published-page.ts`): its declared reads,
 *     run as the publisher, and its anchor's brand, under the reserved key
 *     `@page` of the same snapshot — what its `window.synap.query` answers
 *     from in published mode. Never a live read.
 * Re-publishing takes a NEW snapshot and a new pin; the URL stays the same.
 *
 * WHAT CAN BE PUBLISHED. An entity, or a document (which resolves to its
 * owning entity — documents follow their entity). An HTML page (a
 * `type: "html"` document, never an entity's body) has no owning entity: it
 * is published as ITSELF (`resource_type = 'document'`). Views and projects
 * are refused. A pod-wide record (no workspace) is refused: there is no
 * workspace policy to publish it under.
 * Whoever publishes a record can open the text its link shows
 * ({@link assertOpensText}); taking a link down asks only to write the record.
 * The policy must say `public.read = 'direct'` for the requested kind (the
 * default denies public entirely).
 *
 * GOVERNANCE. Publishing files the SAME gate door as sharing — `share/create`,
 * with `audience: 'public'` in the payload — which is ADMIN-floored in
 * `@synap/governance-policy`: the human owner publishes DIRECTLY, an agent
 * ALWAYS gets a proposal and no `governance_rules` row can widen it. (A
 * dedicated `share/publish` door would need a new gate pair in
 * governance-policy + its dist rebuilt; publishing IS sharing with the public
 * audience, so the one floored door is the honest home.) Approval replays
 * {@link planPublish} on the proposal's subject and publishes WITHOUT a token,
 * the VERSION the request names, and only while the record still says what it
 * said then ({@link publicationAsAsked});
 * the signed-in owner then calls publish again, which mints the missing token.
 *
 * UNPUBLISH narrows, so it is DIRECT for everyone (agents included), like
 * unshare: `state` goes back to `draft` and the URL answers the uniform 404.
 * The token is KEPT, so publishing again restores the same URL. It never
 * touches a revoked row (the lookup is `revoked_at IS NULL`, and the 0276
 * trigger freezes a revoked row anyway): revocation is permanent.
 *
 * REVOKE ({@link revokePublication}) is the permanent stop: direct for
 * everyone, the url dies for good, and publishing again mints a NEW url.
 */

import { TRPCError } from "@trpc/server";
import { createHash, randomUUID } from "node:crypto";
import {
  getDb,
  getRequestApiKeyId,
  and,
  eq,
  isNull,
  readDocumentVersionContent,
} from "@synap/database";
import {
  entities,
  documents,
  documentVersions,
  resourceShares,
  workspaces,
} from "@synap/database/schema";
import { checkPermissionOrPropose } from "../../utils/permission-check.js";
import { assertWorkspaceWrite } from "../../utils/workspace-write-access.js";
import { loadReadableDocument } from "../../utils/document-edit-access.js";
import { grantWriteDenial } from "../../utils/grant-write-check.js";
import { auditLog } from "../../utils/audit-log.js";
import { generateShareToken, hashToken } from "../../utils/share-token.js";
import { sharePageUrl } from "../../utils/deep-links.js";
import {
  resolveExposurePolicy,
  resolvePublicFields,
  type ShareKind,
} from "./exposure-policy.js";
import { projectPublishedProperties } from "./public-read.js";
import { isPublicationLive } from "./publication-live.js";
import { sealShareToken } from "./kept-token.js";
import { isFramePage } from "../surfaces/frame-read.js";
import {
  isPublicCopyDrawn,
  pageRunsScripts,
} from "@synap-core/types/documents";
import { stableStringify } from "../../utils/stable-stringify.js";
import {
  PUBLISHED_PAGE_KEY,
  buildPublishedPage,
  pageAsAsked,
} from "./published-page.js";
import { publishPinId, saveTextToPublish } from "./published-text.js";
import {
  agentOf,
  attributedShareCaller,
  isShareRefusal,
  mayReceiveShareSecret,
  type ShareActor,
} from "./share-service.js";
import {
  owningEntityOrder,
  owningEntityWhere,
} from "../document-owner/document-owner.js";

type Db = Awaited<ReturnType<typeof getDb>>;

const notFound = (what: string) =>
  new TRPCError({ code: "NOT_FOUND", message: `${what} not found` });
const badRequest = (message: string) =>
  new TRPCError({ code: "BAD_REQUEST", message });

export interface PublishRequest {
  resourceType: ShareKind;
  resourceId: string;
}

/** The validated, authorized plan — what the gate carries and approval replays. */
export interface PublishPlan {
  requestedKind: "entity" | "document";
  /** What the publication row names: an entity, or an HTML page published as itself. */
  resourceType: "entity" | "document";
  resourceId: string;
  workspaceId: string;
  documentId: string | null;
  /** The policy's public `fields` allowlist for the requested kind. */
  fields: string[];
}

/**
 * Load the record a publish names. A document resolves to its owning entity;
 * an HTML page (no owning entity) is its own record.
 */
async function loadRecord(
  database: Db,
  req: PublishRequest
): Promise<{
  kind: "entity" | "document";
  id: string;
  workspaceId: string | null;
  ownerId: string;
  documentId: string | null;
}> {
  if (req.resourceType !== "entity" && req.resourceType !== "document") {
    throw badRequest(
      "Only a record (an entity, or its document) can be published; views and projects are shared with guests or by link."
    );
  }
  const [row] = await database
    .select({
      id: entities.id,
      workspaceId: entities.workspaceId,
      userId: entities.userId,
      documentId: entities.documentId,
    })
    .from(entities)
    .where(
      req.resourceType === "entity"
        ? and(eq(entities.id, req.resourceId), isNull(entities.deletedAt))
        : owningEntityWhere(req.resourceId)
    )
    // A document resolves to its owner by the ONE owner rule (the one
    // `documents.get` names), never to whichever row comes first.
    .orderBy(...owningEntityOrder())
    .limit(1);
  if (!row && req.resourceType === "document") {
    const [page] = await database
      .select({
        id: documents.id,
        workspaceId: documents.workspaceId,
        userId: documents.userId,
        type: documents.type,
        mimeType: documents.mimeType,
      })
      .from(documents)
      .where(and(eq(documents.id, req.resourceId), isNull(documents.deletedAt)))
      .limit(1);
    if (page && isFramePage(page)) {
      return {
        kind: "document",
        id: page.id,
        workspaceId: page.workspaceId,
        ownerId: page.userId,
        documentId: page.id,
      };
    }
  }
  if (!row) {
    throw req.resourceType === "entity"
      ? new TRPCError({
          code: "NOT_FOUND",
          message: "Entity not found",
          cause: new PublishRecordRefused("not_found"),
        })
      : new TRPCError({
          code: "BAD_REQUEST",
          message:
            "This document has no owning entity, so it cannot be published (a document follows its entity; only an HTML page is published as itself).",
          cause: new PublishRecordRefused("no_owner"),
        });
  }
  return {
    kind: "entity",
    id: row.id,
    workspaceId: row.workspaceId,
    ownerId: row.userId,
    documentId: row.documentId ?? null,
  };
}

/**
 * The person can open the text this record's link shows, by the document's own
 * read floor (what opening it asks). Asked AFTER the write floor by publish,
 * its approval, the status and the copied link; never by stopping a link. The
 * refusal is the one of any record that is not theirs to publish. A record
 * with no text has nothing to ask.
 */
export async function assertOpensText(
  userId: string,
  record: { documentId: string | null }
): Promise<void> {
  if (!record.documentId) return;
  try {
    await loadReadableDocument(userId, record.documentId);
  } catch (err) {
    if (!(err instanceof TRPCError && err.code === "NOT_FOUND")) throw err;
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "This can't be shared with a public link from here.",
    });
  }
}

/**
 * The record, for somebody who may take it off the public web: whoever may
 * write it. Copying its link again also asks {@link assertOpensText}
 * (`public-link.ts`).
 */
export async function loadManagedRecord(
  database: Db,
  userId: string,
  req: PublishRequest
) {
  const record = await loadRecord(database, req);
  await assertWorkspaceWrite(database, userId, {
    workspaceId: record.workspaceId,
    ownerId: record.ownerId,
  });
  return record;
}

/**
 * The cause of {@link planPublish}'s policy refusal: the record resolved (a
 * document to its owner, an HTML page to itself) and the person may write it,
 * but the space's exposure policy denies publishing this kind. Carries the
 * resolved record, so a surface can still read the record's publication and
 * name the space whose policy decides. Never sent to a client (tRPC does not
 * serialize a cause).
 */
export class PublishPolicyDenied extends Error {
  constructor(
    readonly record: {
      resourceType: "entity" | "document";
      resourceId: string;
      workspaceId: string;
      documentId: string | null;
    }
  ) {
    super("The space's exposure policy denies publishing this kind.");
    this.name = "PublishPolicyDenied";
  }
}

/**
 * Why {@link planPublish} refused a record before any policy was read: it
 * does not exist (`not_found`), it is a document no entity owns and not an
 * HTML page (`no_owner`), or it is pod-wide, so no space's policy covers it
 * (`pod_wide`). Carried as the refusal's cause, so a surface can say which
 * and the one next step (`public-copy.ts`). Never sent to a client.
 */
export class PublishRecordRefused extends Error {
  constructor(readonly reason: "not_found" | "no_owner" | "pod_wide") {
    super(`The record cannot be published: ${reason}.`);
    this.name = "PublishRecordRefused";
  }
}

/**
 * Validate + authorize a publish for `userId` (the human it is for). Reads
 * LOADED rows only. Re-run verbatim by the approval executor on the proposal's
 * subject, so a policy tightened while a proposal waited still refuses.
 */
export async function planPublish(
  database: Db,
  userId: string,
  req: PublishRequest
): Promise<PublishPlan> {
  const record = await loadRecord(database, req);
  if (!record.workspaceId) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "A pod-wide record has no workspace policy to publish it under.",
      cause: new PublishRecordRefused("pod_wide"),
    });
  }
  await assertWorkspaceWrite(database, userId, {
    workspaceId: record.workspaceId,
    ownerId: record.ownerId,
  });
  await assertOpensText(userId, record);
  const [ws] = await database
    .select({ settings: workspaces.settings })
    .from(workspaces)
    .where(eq(workspaces.id, record.workspaceId))
    .limit(1);
  if (!ws) throw notFound("Workspace");
  const kind = req.resourceType as "entity" | "document";
  if (resolveExposurePolicy(ws.settings)[kind].public.read !== "direct") {
    throw new TRPCError({
      code: "FORBIDDEN",
      message: `This workspace's exposure policy does not allow publishing a ${kind}.`,
      // The ONE refusal a surface tells apart (`public-copy.ts`): the record
      // resolved and the person may write it; only the space's policy says no.
      cause: new PublishPolicyDenied({
        resourceType: record.kind,
        resourceId: record.id,
        workspaceId: record.workspaceId,
        documentId: record.documentId,
      }),
    });
  }
  return {
    requestedKind: kind,
    resourceType: record.kind,
    resourceId: record.id,
    workspaceId: record.workspaceId,
    documentId: record.documentId,
    fields: resolvePublicFields(ws.settings, kind),
  };
}

/**
 * The publish plan `userId` would get for this record, or `null` when the gate
 * refuses: {@link planPublish} itself, never a second rule. A failed read
 * throws, never `null`.
 */
export async function planPublishOrRefused(
  database: Db,
  userId: string,
  req: PublishRequest
): Promise<PublishPlan | null> {
  try {
    return await planPublish(database, userId, req);
  } catch (err) {
    if (isShareRefusal(err)) return null;
    throw err;
  }
}

/** A property value the snapshot may hold, or `undefined` to leave it out. */
function scalar(value: unknown): string | number | boolean | undefined {
  if (typeof value === "string" || typeof value === "boolean") return value;
  if (typeof value === "number")
    return Number.isFinite(value) ? value : undefined;
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? undefined : value.toISOString();
  }
  return undefined;
}

/** The snapshot: the allowlisted keys, scalar values, re-filtered by the read's own projector. */
export async function buildPublishedSnapshot(
  database: Db,
  plan: PublishPlan
): Promise<Record<string, string | number | boolean>> {
  if (plan.fields.length === 0) return {};
  // An HTML page published as itself has a title and no properties.
  const [row] =
    plan.resourceType === "document"
      ? await database
          .select({ title: documents.title })
          .from(documents)
          .where(
            and(eq(documents.id, plan.resourceId), isNull(documents.deletedAt))
          )
          .limit(1)
      : await database
          .select({ title: entities.title, properties: entities.properties })
          .from(entities)
          .where(eq(entities.id, plan.resourceId))
          .limit(1);
  if (!row)
    throw notFound(plan.resourceType === "document" ? "Document" : "Entity");
  const props = ("properties" in row ? (row.properties ?? {}) : {}) as Record<
    string,
    unknown
  >;
  const raw: Record<string, unknown> = {};
  for (const key of plan.fields) {
    const v = scalar(key === "title" ? row.title : props[key]);
    if (v !== undefined) raw[key] = v;
  }
  return projectPublishedProperties(raw);
}

/** What an approved request asked to publish. */
export interface PublicationHeld {
  /** The version it named; null when the record had no text to pin. */
  versionId: string | null;
  fingerprint: string;
  /** Its page, when its text is one (`pageAsAsked`): name, space and reads. */
  pageFingerprint: string | null;
}

const publicationChanged = () =>
  new TRPCError({
    code: "CONFLICT",
    message:
      "This changed since it was asked to be published (its name, its space, its public fields, its text or what it reads), so nothing was published. Reject this request and ask to publish it again as it is now.",
  });

/** The page is not the one its publisher was shown: nothing goes public. */
const shownChanged = () =>
  new TRPCError({
    code: "CONFLICT",
    message:
      "This page changed since it was shown (its text, its name, its space or what it reads), so nothing was published. Read it again, then publish it.",
  });

/**
 * What a publication of this plan holds beside its version and its page, as one
 * value: the space, the record and its document, its name, and the public
 * fields with their values. `snapshot` is the one about to be stored, so what is
 * compared is what is published.
 */
async function publicationHolds(
  database: Db,
  plan: PublishPlan,
  snapshot: Record<string, string | number | boolean>
): Promise<{ title: string | null; fingerprint: string }> {
  const [record] =
    plan.resourceType === "document"
      ? await database
          .select({ title: documents.title })
          .from(documents)
          .where(eq(documents.id, plan.resourceId))
          .limit(1)
      : await database
          .select({ title: entities.title })
          .from(entities)
          .where(eq(entities.id, plan.resourceId))
          .limit(1);
  const title = record?.title ?? null;
  const fingerprint = createHash("sha256")
    .update(
      stableStringify({
        space: plan.workspaceId,
        record: [plan.resourceType, plan.resourceId, plan.documentId],
        title,
        snapshot,
      })
    )
    .digest("hex");
  return { title, fingerprint };
}

/** A version of this record's document, or undefined. */
async function versionOf(
  database: Db,
  plan: PublishPlan,
  versionId: string | null
): Promise<{ number: number; released: boolean } | undefined> {
  if (!versionId || !plan.documentId) return undefined;
  const [v] = await database
    .select({ number: documentVersions.version, kind: documentVersions.kind })
    .from(documentVersions)
    .where(
      and(
        eq(documentVersions.id, versionId),
        eq(documentVersions.documentId, plan.documentId)
      )
    )
    .limit(1);
  return v && { number: v.number, released: v.kind === "release" };
}

/** What a request to publish shows, and what holds its approval to it. */
async function publicationAsAsked(database: Db, plan: PublishPlan) {
  const snapshot = await buildPublishedSnapshot(database, plan);
  const versionId = await publishPinId(database, plan.documentId);
  const version = await versionOf(database, plan, versionId);
  const { title, fingerprint } = await publicationHolds(
    database,
    plan,
    snapshot
  );
  return {
    publicTitle: title,
    versionId,
    versionNumber: version?.number ?? null,
    versionReleased: version?.released ?? false,
    // Names only: a value goes public once, when it is approved.
    publicFields: Object.keys(snapshot).sort(),
    publicationFingerprint: fingerprint,
  };
}

export type PublishResult =
  | { status: "proposed"; proposalId: string }
  | {
      status: "published" | "republished";
      shareId: string;
      /** Plaintext token — present ONCE, when a human's publish minted it. */
      token?: string;
      /**
       * The page a person opens for it (`SYNAP_SHARE_PAGE_URL` + `/d/<token>`),
       * with the token, so present ONCE too — and only when the pod has a page.
       */
      pageUrl?: string;
      tokenPrefix: string | null;
      /** False after an agent's approved publish: the owner publishes again to mint it. */
      hasToken: boolean;
      publishedAt: Date;
      /** The keys the snapshot actually holds. */
      publishedFields: string[];
      pinned: boolean;
      rowsWritten: number;
      /** An HTML page: how many declared reads its snapshot answers, and how many it holds as errors. */
      page?: { reads: number; failed: number };
    };

/**
 * THE owner publish door. A human is applied directly (and handed a new token
 * once); an agent gets a proposal (ADMIN floor on `share.create`).
 */
export async function publishResource(
  actor: ShareActor,
  req: PublishRequest & {
    reasoning?: string;
    /** A web page as its publisher was shown it (`pageSending`). */
    shown?: { versionId: string; pageFingerprint: string };
  }
): Promise<PublishResult> {
  // ATTRIBUTION FLOOR — the one rule of every share door.
  const agentUserId = attributedShareCaller(
    actor,
    "Publishing needs a signed-in person, an agent key (run `synap init`) or an app you signed in to; this API key is none of them."
  );
  const database = await getDb();
  const plan = await planPublish(database, actor.userId, req);
  // An HTML page: the reads its publication will freeze onto the public web,
  // shown to whoever reviews the publish (decision D2), and what holds the
  // approval to them, from ONE read of it.
  const page = (await isPageDocument(database, plan.documentId))
    ? await pageAsAsked(database, plan.documentId!)
    : null;
  const asked = await publicationAsAsked(database, plan);
  if (
    req.shown &&
    (req.shown.versionId !== asked.versionId ||
      req.shown.pageFingerprint !== page?.pageFingerprint)
  ) {
    throw shownChanged();
  }

  const perm = await checkPermissionOrPropose({
    userId: actor.userId,
    agentUserId: agentUserId ?? undefined,
    workspaceId: plan.workspaceId,
    subjectType: "share",
    action: "create",
    source: actor.source ?? undefined,
    reasoning: actor.reasoning ?? req.reasoning,
    data: {
      id: randomUUID(),
      op: "publish",
      audience: "public",
      resourceType: req.resourceType,
      resourceId: req.resourceId,
      resolvedResourceType: plan.resourceType,
      resolvedResourceId: plan.resourceId,
      workspaceId: plan.workspaceId,
      ...asked,
      ...(page
        ? { pageReads: page.pageReads, pageFingerprint: page.pageFingerprint }
        : {}),
    },
  });
  if ("denied" in perm && perm.denied) {
    throw new TRPCError({ code: "FORBIDDEN", message: perm.reason });
  }
  if ("proposalId" in perm) {
    return { status: "proposed", proposalId: perm.proposalId };
  }
  // A person publishes the text on their screen: made a version first, and
  // that version is what goes out. Never for what was shown and is held.
  const saved =
    !agentUserId && !page && !req.shown
      ? await saveTextToPublish(database, actor.userId, plan.documentId)
      : null;
  return applyPublish(database, plan, {
    ...(saved ? { versionId: saved } : {}),
    userId: actor.userId,
    agentUserId,
    agentApiKeyId: agentUserId ? (getRequestApiKeyId() ?? null) : null,
    // Held to what was shown, by the rule an approved request is held to.
    ...(req.shown
      ? {
          held: {
            versionId: asked.versionId,
            fingerprint: asked.publicationFingerprint,
            pageFingerprint: req.shown.pageFingerprint,
          },
        }
      : {}),
    // Belt and braces: an agent is never granted here (ADMIN floor); if it
    // ever were, it still gets no token; nor does a key.
    mintToken: mayReceiveShareSecret(actor, agentUserId),
  });
}

/**
 * Write an authorized plan: snapshot, pin, `state = 'published'`. Reuses the
 * record's LIVE public row (so the URL survives unpublish → publish), or
 * inserts one. A missing token is minted only when `mintToken`.
 */
export async function applyPublish(
  database: Db,
  plan: PublishPlan,
  opts: {
    userId: string;
    agentUserId?: string | null;
    /** The key the agent's publish proposal was filed with (its grant bounds the page's reads). */
    agentApiKeyId?: string | null;
    sourceProposalId?: string;
    /** The version just saved for this publish: that one, nothing newer. */
    versionId?: string;
    /** What was asked, or shown to who publishes: no more and no newer. */
    held?: PublicationHeld;
    mintToken: boolean;
  }
): Promise<Extract<PublishResult, { status: "published" | "republished" }>> {
  // A request says "ask again"; a person's own press, "read it again".
  const changed = opts.sourceProposalId ? publicationChanged : shownChanged;
  const snapshot = await buildPublishedSnapshot(database, plan);
  const pin = opts.held
    ? opts.held.versionId
    : (opts.versionId ?? (await publishPinId(database, plan.documentId)));
  // An HTML page also keeps what its published mode answers from.
  const page = (await isPageDocument(database, plan.documentId))
    ? await buildPublishedPage(database, {
        publisherUserId: opts.userId,
        documentId: plan.documentId!,
        proposedBy: opts.agentUserId
          ? {
              agentUserId: opts.agentUserId,
              apiKeyId: opts.agentApiKeyId ?? null,
            }
          : null,
        ...(opts.held?.pageFingerprint
          ? {
              asked: {
                fingerprint: opts.held.pageFingerprint,
                changed,
              },
            }
          : {}),
      })
    : null;
  // Last, over the very snapshot that is stored: nothing is written before it.
  if (opts.held) {
    const current = await publicationHolds(database, plan, snapshot);
    const versionGone = pin !== null && !(await versionOf(database, plan, pin));
    if (
      versionGone ||
      current.fingerprint !== opts.held.fingerprint ||
      // A page the request does not hold, or one that is no page any more.
      !!page !== !!opts.held.pageFingerprint
    ) {
      throw changed();
    }
  }
  const stored: Record<string, unknown> = page
    ? { ...snapshot, [PUBLISHED_PAGE_KEY]: page }
    : snapshot;
  const now = new Date();

  const [live] = await database
    .select({
      id: resourceShares.id,
      audience: resourceShares.audience,
      resourceType: resourceShares.resourceType,
      state: resourceShares.state,
      revokedAt: resourceShares.revokedAt,
      expiresAt: resourceShares.expiresAt,
      publishedAt: resourceShares.publishedAt,
      tokenHash: resourceShares.tokenHash,
      tokenPrefix: resourceShares.tokenPrefix,
      pin: resourceShares.publishedDocumentVersionId,
    })
    .from(resourceShares)
    .where(
      and(
        eq(resourceShares.resourceType, plan.resourceType),
        eq(resourceShares.resourceId, plan.resourceId),
        eq(resourceShares.audience, "public"),
        isNull(resourceShares.revokedAt),
        // The record's STANDALONE publication only: a site member row (0336)
        // is the same record published into a site, under that site's token,
        // and a standalone publish must never re-point or re-token it.
        isNull(resourceShares.siteShareId)
      )
    )
    .limit(1);

  const minted =
    opts.mintToken && !live?.tokenHash ? generateShareToken() : undefined;
  let shareId: string;
  let rowsWritten = 0;
  let tokenPrefix: string | null;
  let hasToken: boolean;

  if (live) {
    tokenPrefix = minted ? minted.slice(0, 6) : live.tokenPrefix;
    hasToken = !!minted || !!live.tokenHash;
    const updated = await database
      .update(resourceShares)
      .set({
        state: "published",
        publishedAt: now,
        publishedBy: opts.userId,
        // A live publication never loses its pin (0276 trigger); keep the old
        // one if the document has no checkpoint now.
        publishedDocumentVersionId: pin ?? live.pin,
        publishedProperties: stored,
        ...(minted
          ? {
              tokenHash: hashToken(minted),
              tokenEncrypted: sealShareToken(minted, live.id),
              tokenPrefix: minted.slice(0, 6),
            }
          : {}),
        updatedAt: now,
      })
      .where(
        and(eq(resourceShares.id, live.id), isNull(resourceShares.revokedAt))
      )
      .returning({ id: resourceShares.id });
    if (updated.length === 0) {
      throw new TRPCError({
        code: "CONFLICT",
        message: "This publication was revoked meanwhile; publish again.",
      });
    }
    shareId = live.id;
    rowsWritten = updated.length;
  } else {
    tokenPrefix = minted ? minted.slice(0, 6) : null;
    hasToken = !!minted;
    // Named first: the kept token is bound to its row.
    const id = randomUUID();
    const [row] = await database
      .insert(resourceShares)
      .values({
        id,
        resourceType: plan.resourceType,
        resourceId: plan.resourceId,
        workspaceId: plan.workspaceId,
        audience: "public",
        anchorProjectId: null,
        state: "published",
        publishedAt: now,
        publishedBy: opts.userId,
        publishedDocumentVersionId: pin,
        publishedProperties: stored,
        createdBy: opts.userId,
        permissions: { read: true },
        tokenHash: minted ? hashToken(minted) : null,
        tokenEncrypted: minted ? sealShareToken(minted, id) : null,
        tokenPrefix,
      })
      .returning({ id: resourceShares.id });
    shareId = row!.id;
    rowsWritten = row ? 1 : 0;
  }

  const status =
    live && isPublicationLive({ ...live, hasToken: !!live.tokenHash })
      ? ("republished" as const)
      : ("published" as const);
  auditLog({
    subjectType: "sharing",
    action: live ? "update" : "create",
    phase: "completed",
    subjectId: shareId,
    userId: opts.userId,
    agentUserId: opts.agentUserId ?? undefined,
    proposalId: opts.sourceProposalId,
    workspaceId: plan.workspaceId,
    // Keys only — never values, never the token.
    data: {
      op: "publish",
      shareId,
      resourceType: plan.resourceType,
      resourceId: plan.resourceId,
      publishedFields: Object.keys(snapshot),
      pinned: !!(pin ?? live?.pin),
      outcome: status,
    },
  });

  // The page link: a showcase site's for every body; pod admin's own only
  // for a body its page draws (a text document, a web page), never one it
  // would only name (the link is handed out once).
  const pageUrl = minted
    ? sharePageUrl(minted, {
        podAdminDraws: await podAdminDrawsBody(database, plan.documentId),
        runsScripts: await versionRunsScripts(database, plan.documentId, pin),
      })
    : undefined;
  return {
    status,
    shareId,
    ...(minted ? { token: minted } : {}),
    ...(pageUrl ? { pageUrl } : {}),
    tokenPrefix,
    hasToken,
    publishedAt: now,
    publishedFields: Object.keys(snapshot),
    pinned: !!(pin ?? live?.pin),
    rowsWritten,
    ...(page
      ? {
          page: {
            reads: page.reads.length,
            failed: page.reads.filter((r) => !r.ok).length,
          },
        }
      : {}),
  };
}

/** The record's body document (its type and mime type), or null. */
async function bodyDocument(
  database: Db,
  documentId: string | null
): Promise<{ type: string; mimeType: string | null } | null> {
  if (!documentId) return null;
  const [doc] = await database
    .select({ type: documents.type, mimeType: documents.mimeType })
    .from(documents)
    .where(and(eq(documents.id, documentId), isNull(documents.deletedAt)))
    .limit(1);
  return doc ?? null;
}

/** Does the web page this version holds run anything (`pageRunsScripts`)? */
export async function versionRunsScripts(
  database: Db,
  documentId: string | null,
  versionId: string | null
): Promise<boolean> {
  if (!versionId || !(await isPageDocument(database, documentId))) return false;
  const [version] = await database
    .select({
      content: documentVersions.content,
      storageKey: documentVersions.storageKey,
      mimeType: documentVersions.mimeType,
    })
    .from(documentVersions)
    .where(eq(documentVersions.id, versionId))
    .limit(1);
  return (
    !!version && pageRunsScripts(await readDocumentVersionContent(version))
  );
}

/** Is this document an HTML page (what a published page is made of)? */
async function isPageDocument(
  database: Db,
  documentId: string | null
): Promise<boolean> {
  const doc = await bodyDocument(database, documentId);
  return !!doc && isFramePage(doc);
}

/**
 * Does pod admin's own public copy page draw this record's body? The ONE
 * rule (`isPublicCopyDrawn`, `@synap-core/types/documents`): only then is pod admin's page handed out as the copy's link
 * (`sharePageUrl`).
 */
export async function podAdminDrawsBody(
  database: Db,
  documentId: string | null
): Promise<boolean> {
  const doc = await bodyDocument(database, documentId);
  return !!doc && isPublicCopyDrawn(doc.type);
}

/**
 * Take a record off the public web: its live publication goes back to
 * `draft` (uniform 404 from the public read). Direct for everyone — it only
 * narrows. Keeps the token (publish again = same URL). Never un-revokes.
 */
export async function unpublishResource(
  actor: ShareActor,
  req: PublishRequest
): Promise<{ status: "unpublished" | "none"; shareId?: string }> {
  const database = await getDb();
  const record = await loadManagedRecord(database, actor.userId, req);
  // A key narrows only inside its grant (no grant = a person): taking a
  // record off the public web is a `share.update` in the record's space.
  const denied = await grantWriteDenial({
    subjectType: "share",
    action: "update",
    workspaceId: record.workspaceId,
  });
  if (denied) throw new TRPCError({ code: "FORBIDDEN", message: denied });
  const updated = await database
    .update(resourceShares)
    .set({ state: "draft", updatedAt: new Date() })
    .where(
      and(
        eq(resourceShares.resourceType, record.kind),
        eq(resourceShares.resourceId, record.id),
        eq(resourceShares.audience, "public"),
        eq(resourceShares.state, "published"),
        isNull(resourceShares.revokedAt)
      )
    )
    .returning({ id: resourceShares.id });
  const shareId = updated[0]?.id;
  if (shareId) {
    auditLog({
      subjectType: "sharing",
      action: "update",
      phase: "completed",
      subjectId: shareId,
      userId: actor.userId,
      agentUserId: agentOf(actor) ?? undefined,
      workspaceId: record.workspaceId ?? undefined,
      data: {
        op: "unpublish",
        shareId,
        resourceType: record.kind,
        resourceId: record.id,
      },
    });
    return { status: "unpublished", shareId };
  }
  return { status: "none" };
}

/**
 * REVOKE a record's publication, permanently. Direct for everyone, agents
 * included — it only narrows, like unpublish and like `revokeLink` (a link
 * revoke is direct and permanent too). Sets `revoked_at` / `revoked_by` and drafts
 * the row in the same statement, so no revoked row ever reads as published;
 * the 0276 `resource_shares_revoke_is_permanent` trigger then freezes it (no
 * un-revoke, no re-publish, no re-token) and the public read answers its token with
 * the uniform 404. Publishing again creates a NEW row with a NEW url.
 *
 * Unlike unpublish it also reaches a DRAFT publication (an unpublished url can
 * otherwise be restored by publishing again): "revoke" means that url is dead.
 * Idempotent: no live public row → `none`.
 */
export async function revokePublication(
  actor: ShareActor,
  req: PublishRequest
): Promise<{ status: "revoked" | "none"; shareId?: string }> {
  const database = await getDb();
  const record = await loadManagedRecord(database, actor.userId, req);
  // A key revokes only inside its grant (no grant = a person): killing a
  // public url for good is a `share.delete` in the record's space.
  const denied = await grantWriteDenial({
    subjectType: "share",
    action: "delete",
    workspaceId: record.workspaceId,
  });
  if (denied) throw new TRPCError({ code: "FORBIDDEN", message: denied });
  const now = new Date();
  const revoked = await database
    .update(resourceShares)
    .set({
      revokedAt: now,
      revokedBy: actor.userId,
      state: "draft",
      tokenEncrypted: null,
      updatedAt: now,
    })
    .where(
      and(
        eq(resourceShares.resourceType, record.kind),
        eq(resourceShares.resourceId, record.id),
        eq(resourceShares.audience, "public"),
        isNull(resourceShares.revokedAt)
      )
    )
    .returning({ id: resourceShares.id });
  const shareId = revoked[0]?.id;
  if (!shareId) return { status: "none" };
  auditLog({
    subjectType: "sharing",
    action: "delete",
    phase: "completed",
    subjectId: shareId,
    userId: actor.userId,
    agentUserId: agentOf(actor) ?? undefined,
    workspaceId: record.workspaceId ?? undefined,
    data: {
      op: "revoke_publication",
      shareId,
      resourceType: record.kind,
      resourceId: record.id,
      revoked: true,
    },
  });
  return { status: "revoked", shareId };
}
