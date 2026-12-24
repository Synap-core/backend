/**
 * createGovernedFileEntityFromBuffer — the GOVERNED store→entity core of the
 * `POST /files` multipart door, extracted so it is callable WITHOUT HTTP.
 *
 * Given a decoded `Buffer` + mime/filename it:
 *   1. stores the blob → `documents` row + immutable v1 version snapshot
 *      (`storeDocumentFromBuffer`, NO entity yet),
 *   2. resolves the `file` kind's pod-vs-workspace scope so a pod-scope kind
 *      lands pod-wide (caller lens = null) while a workspace-scoped one stays in
 *      its lens,
 *   3. mints the `file` entity through the GOVERNED `entities.create` procedure
 *      (same permission membrane as every other write) — auto-applied when
 *      `entity.create ∈ DEFAULT_AUTO_APPROVE`, or returned as a `proposed`
 *      handle under a stricter workspace policy.
 *
 * This is a straight extraction of the Hono `/files` multipart branch body; that
 * branch now calls this, and the `synap_store_file` MCP tool reuses it as a
 * non-HTTP governed entry point. Never analyzes the bytes — deterministic store.
 */

import {
  db,
  getWorkspaceMembership,
  ProfileResolutionService,
  assertNoUnfiledAskDefinition,
  inlineBodyText,
} from "@synap/database";
import {
  storeDocumentFromBuffer,
  uploadEntityProperties,
  type StoredDocument,
} from "./file-upload.js";
import { entitiesRouter as regularEntitiesRouter } from "./entities.js";
import { isSpaceWriteRole } from "@synap-core/types/workspaces";
import { createHubProtocolCallerContext } from "./hub-protocol/utils.js";
import type { HeldMediaLinksRecord } from "../services/media-copy/held-media-links.js";

export interface CreateGovernedFileEntityParams {
  buffer: Buffer;
  mimeType: string;
  filename: string;
  /** Human-facing entity title. Defaults to `filename`. */
  title?: string;
  userId: string;
  /**
   * Workspace context (storage path + membership/governance lens). `null` =
   * no space: the blob is stored pod-personal and the entity is minted
   * un-homed, readable by its owner only (a PDF made from a private source,
   * finding 3725e619). Never substitute a default space for it.
   */
  workspaceId: string | null;
  /**
   * The agent that authored this upload (when a machine/agent key is calling).
   * Threaded so provenance is `ai_agent` and the governance check routes the
   * write through the proposal membrane — never falsified as human.
   */
  agentUserId?: string;
  /** Caller's key scopes (translated to hub scopes by the ctx factory). */
  scopes: string[];
  /** Active focus-session handle, for proposal/entity grouping. */
  sessionId?: string | null;
  /**
   * The declared session slot this file fulfils. Forwarded to `entities.create`,
   * whose gate resolves it against the session (rung 0) — the claim the
   * approval stamps by, the same label the session artifact records.
   */
  expectedLabel?: string;
  /** Service-key confinement (bound key → pinned workspace). */
  keyType?: string | null;
  keyWorkspaceId?: string | null;
  /** Entity kind. Defaults to `file` (same as the Kratos `/upload` door). */
  profileSlug?: string;
  /** Property key receiving the storage path (non-`file` kinds). */
  storageKeyProperty?: string;
  /** Extra entity properties (the multipart `properties` JSON). */
  properties?: Record<string, unknown>;
  /**
   * EXPLICIT placement pin (e.g. `synap upload --workspace X`). Without it the
   * workspace is a context signal only and a pod-scope kind (`file`) lands
   * pod-wide (decision D1). With it, `entities.create` receives
   * `targetWorkspaceId` — rung 1 — so the entity lands in that workspace.
   * Must equal `workspaceId` (the door membership-checked that one).
   */
  pinWorkspace?: boolean;
  /**
   * The links the one media door asked for this file (`hold-external-media`).
   * Stored on the proposal when the create is proposed, and made by the
   * `entity/create` executor on approval; the door makes them itself when
   * the file is created now.
   */
  heldMediaLinks?: HeldMediaLinksRecord;
}

/** {@link CreateGovernedFileEntityParams} minus the bytes. */
export type GovernedFileEntityForDocumentParams = Omit<
  CreateGovernedFileEntityParams,
  "buffer"
>;

/** Auto-approved outcome. */
export interface GovernedFileEntityCreated {
  status: "created";
  fileEntityId: string;
  documentId: string;
}

/** Proposal-gated outcome (stricter workspace policy). */
export interface GovernedFileEntityProposed {
  status: "proposed";
  proposalId?: string;
  reviewUrl?: string;
  documentId: string;
}

export type GovernedFileEntityResult =
  GovernedFileEntityCreated | GovernedFileEntityProposed;

/**
 * An AGENT's upload may not carry a question definition in
 * `properties.content`: `entities.create` refuses it, but only AFTER the blob
 * is stored, which would leave a stored document behind a refusal that says
 * nothing was written. Callers run this BEFORE they store anything. A
 * person's words (no `agentUserId`) stay as written. `ask-definition-guard.ts`.
 */
export function assertUploadPropertiesAskFree(
  properties: Record<string, unknown> | undefined,
  agentUserId: string | null | undefined
): void {
  assertNoUnfiledAskDefinition(
    [inlineBodyText(properties)],
    agentUserId ?? null,
    "write",
    "file"
  );
}

export async function createGovernedFileEntityFromBuffer(
  params: CreateGovernedFileEntityParams
): Promise<GovernedFileEntityResult> {
  // 0. Refuse before anything is stored.
  assertUploadPropertiesAskFree(params.properties, params.agentUserId);
  // 1. Store the blob → documents row + immutable v1 version (NO entity yet).
  //    Honest provenance: an agent-key upload is stamped `ai_agent`.
  const stored = await storeDocumentFromBuffer({
    userId: params.userId,
    workspaceId: params.workspaceId,
    buffer: params.buffer,
    mimeType: params.mimeType,
    filename: params.filename,
    title: params.title,
    actorAgentUserId: params.agentUserId,
  });
  return createGovernedFileEntityForStoredDocument(stored, params);
}

/**
 * Steps 2–3 for an ALREADY-stored document — shared by the buffered door
 * above and the presigned-upload finalize, so both mint the entity through the
 * same governed membrane.
 */
export async function createGovernedFileEntityForStoredDocument(
  stored: StoredDocument,
  params: GovernedFileEntityForDocumentParams
): Promise<GovernedFileEntityResult> {
  const { mimeType, filename, userId, workspaceId, agentUserId, scopes } =
    params;
  const profileSlug = params.profileSlug || "file";

  // 2. Resolve pod-wide vs workspace scope for the `file` kind — a pod-scope
  //    kind governs pod-wide (caller lens = null); a workspace-scoped one stays
  //    in its lens. `entities.create` still runs its own placement resolver;
  //    this only fixes the caller/governance lens.
  const profileService = new ProfileResolutionService(db);
  const entityScope = await profileService.getEntityScope(
    profileSlug,
    workspaceId
  );
  const callerWorkspaceId =
    entityScope === "pod" && !params.pinWorkspace ? null : workspaceId;
  const pin = params.pinWorkspace && workspaceId ? workspaceId : null;
  // The null caller lens above drops the space the upload came from, so name
  // it as the file's HOME (0355): that space's members may read it, and
  // `entities.create` governs the write THERE. Only a member who may write in
  // the space may file for it (`entities.create` refuses anyone else), and this
  // door's callers check workspace access more loosely than that — so anyone
  // else's upload lands un-homed (owner-only), as it did before 0355. No
  // space at all (`workspaceId: null`) lands un-homed too.
  const uploaderMembership =
    callerWorkspaceId === null && workspaceId
      ? await getWorkspaceMembership(db, workspaceId, userId)
      : null;
  const homeWorkspaceId =
    workspaceId &&
    uploaderMembership &&
    isSpaceWriteRole(uploaderMembership.role)
      ? workspaceId
      : undefined;

  // 3. Build the governed caller ctx (threads agent identity, session, and
  //    service-key confinement) and mint the `file` entity through the SAME
  //    permission membrane as every other create.
  const callerCtx = await createHubProtocolCallerContext(
    userId,
    scopes,
    callerWorkspaceId,
    undefined,
    params.sessionId ?? null,
    agentUserId ?? null,
    params.keyType,
    params.keyWorkspaceId
  );
  const entityCaller = regularEntitiesRouter.createCaller(
    callerCtx as Parameters<typeof regularEntitiesRouter.createCaller>[0]
  );

  // `agentUserId` is threaded as INPUT (entities.create reads it from input, not
  // ctx) so the permission check attributes provenance.
  const created = (await entityCaller.create({
    profileSlug,
    title: params.title ?? filename,
    documentId: stored.documentId,
    properties: uploadEntityProperties({
      profileSlug,
      storageKeyProperty: params.storageKeyProperty,
      properties: params.properties,
      mimeType,
      size: stored.size,
      filename,
      documentId: stored.documentId,
      storageKey: stored.storageKey,
    }),
    ...(pin ? { targetWorkspaceId: pin } : {}),
    // No space at all: pod-wide on purpose. Without it `entities.create` may
    // place the file by ontology (an installed space that claims the kind),
    // which would home a private file in that space.
    ...(workspaceId === null ? { global: true } : {}),
    ...(homeWorkspaceId ? { homeWorkspaceId } : {}),
    ...(agentUserId ? { agentUserId } : {}),
    ...(params.expectedLabel ? { expectedLabel: params.expectedLabel } : {}),
    ...(params.heldMediaLinks ? { heldMediaLinks: params.heldMediaLinks } : {}),
    source: "agent",
  })) as {
    status?: string;
    id?: string;
    proposalId?: string;
    reviewUrl?: string;
  };

  // Proposed (stricter policy): the document row is stored now; the entity is
  // created WITH its documentId on approval. A proposed-then-REJECTED upload
  // leaves an unlinked documents row (sweepable orphan).
  if (created.status === "proposed" || created.proposalId) {
    return {
      status: "proposed",
      proposalId: created.proposalId,
      reviewUrl: created.reviewUrl,
      documentId: stored.documentId,
    };
  }

  return {
    status: "created",
    fileEntityId: created.id as string,
    documentId: stored.documentId,
  };
}
