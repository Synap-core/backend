/**
 * File Upload REST Endpoint (Hono)
 *
 * REST because tRPC doesn't support multipart/form-data.
 *
 * POST /upload — multipart file upload → entity creation
 * GET /:entityId/url — presigned download URL for a file entity
 *
 * Both URL doors answer `{ url, expiresAt, mimeType }` (`mimeType` null when
 * unknown).
 */

import { TRPCError } from "@trpc/server";
import { Hono } from "hono";
import { randomUUID } from "crypto";
import { createLogger } from "@synap-core/core";
import { storage } from "@synap/storage";
// The subpath, not the barrel: tests replace the barrel with a mock storage.
import { signedGetWindow } from "@synap/storage/signed-get";
import {
  db,
  eq,
  entities,
  documents,
  documentReadColumns,
  materializeEntity,
  resolveImportEntityPlacement,
  eventRepository,
  EntityBodyService,
  entityFactWorkspaceId,
  getRequestGrant,
  runWithoutGrant,
} from "@synap/database";
import { channelContextItems, channels } from "@synap/database/schema";
import { appSessionMiddleware } from "../middleware/app-session.js";
import { refuseGuestSession } from "../access/guest-containment.js";
import { dispatchOwed, oweEvent } from "@synap/events";
import {
  commitEntityWrite,
  entityFactReceipt,
  owedOfReceipt,
} from "../services/entities/entity-fact.js";
import { MEDIA_COPY_UPLOAD_KIND } from "../services/media-copy/media-copy-documents.js";
import { canRead, canWrite, userPrincipal } from "../access/door.js";
import { assertRoleMayPostToChannel } from "../utils/role-interaction.js";
import { assertTeamRoleMayWrite } from "../utils/team-role-write-check.js";
import {
  loadSignableDocument,
  loadSignableFileEntity,
  type SignableFileEntity,
} from "../utils/stored-file-access.js";
import {
  DOCUMENT_AT_MISS,
  isNoReleaseMiss,
} from "../services/document-patch/document-at.js";
import {
  requestPresignedUpload,
  storeDocumentFromPresignedUpload,
  parsePresignedUploadKey,
} from "./file-upload-presign.js";
import { isUuid } from "@synap-core/types/property-render";
import {
  FILE_BUFFERED_MAX_BYTES,
  maxBufferedUploadBytes,
  maxUploadBytesForMimeType,
} from "@synap-core/types/capability-media";

const logger = createLogger({ module: "file-upload" });

/**
 * Max buffered file size: 10 MB. THE value and the per-type table (contract
 * C4) live in `@synap-core/types/capability-media`, read by the upload doors
 * and the one door for outside media alike.
 */
export const MAX_FILE_SIZE = FILE_BUFFERED_MAX_BYTES;
export { maxUploadBytesForMimeType, maxBufferedUploadBytes };

/** Allowed MIME type prefixes and exact types */
const ALLOWED_MIME_TYPES = new Set([
  "application/pdf",
  "text/csv",
  "text/plain",
  "text/markdown",
  "application/json",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  "application/zip",
  // Active type, stored as-is (D10). Safe only because every signed GET is
  // `attachment` and `/synap-storage/*` carries `CSP: sandbox`; viewing is a
  // sandboxed `srcdoc` iframe. Tripwire: active-mime-needs-attachment-disposition.
  "text/html",
  // Source code (ticket 15bc541d), stored as-is. Safe only because every
  // signed GET serves these as `text/plain` (`servedContentTypeOverride`,
  // @synap/storage) under Caddy's `nosniff`: a `<script src>` on the pod origin
  // ignores `attachment`, so the served TYPE is what keeps them inert (plan
  // D1). Same tripwire.
  "text/javascript",
  "application/javascript",
  "text/css",
  // Brand fonts (C4: 5 MB cap). Font files are inert data — no script vector.
  "font/woff2",
  "font/woff",
  "font/ttf",
  "font/otf",
]);

export function isAllowedMimeType(mimeType: string): boolean {
  if (mimeType.startsWith("image/")) return true;
  if (mimeType.startsWith("audio/")) return true;
  if (mimeType.startsWith("video/")) return true;
  return ALLOWED_MIME_TYPES.has(mimeType);
}

/**
 * THE sentence for a type the store does not accept: every upload door
 * (multipart, base64, presigned request and finalize, `synap_request_upload`,
 * the import units) and the one door for outside media say it the same way.
 */
export function mimeTypeNotAllowedMessage(mimeType: string): string {
  return `MIME type not allowed: ${mimeType}`;
}

/** `brand-asset.asset-kind` for an upload's mime (contract C3). */
export function brandAssetKindForMimeType(mimeType: string): string {
  if (mimeType.startsWith("image/")) return "image";
  if (mimeType.startsWith("video/")) return "video";
  if (mimeType.startsWith("audio/")) return "audio";
  if (mimeType.startsWith("font/")) return "font";
  if (mimeType === "application/pdf") return "document";
  return "other";
}

/**
 * The entity-shaping fields every upload door accepts — ONE parser, so the
 * Kratos `/upload`, the Hub `/files` multipart door and the presigned finalize
 * read `profileSlug` / `storageKeyProperty` / `properties` identically.
 */
export interface UploadEntityFields {
  profileSlug: string;
  storageKeyProperty: string;
  properties: Record<string, unknown>;
  /**
   * The project the upload is filed into (the lens it was made under — e.g. an
   * asset added to a project's brand). Stamped by the materializer's one
   * project-link door (`linkEntityToProject`), never re-derived here.
   */
  projectId?: string;
}

export function parseUploadEntityFields(
  body: Record<string, unknown>
): UploadEntityFields | { error: string } {
  const str = (v: unknown) => (typeof v === "string" && v ? v : undefined);
  let properties: Record<string, unknown> = {};
  const raw = body["properties"];
  if (raw !== undefined && raw !== null && raw !== "") {
    let parsed: unknown = raw;
    if (typeof raw === "string") {
      try {
        parsed = JSON.parse(raw);
      } catch {
        return { error: "properties must be valid JSON" };
      }
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return { error: "properties must be a JSON object" };
    }
    properties = parsed as Record<string, unknown>;
  }
  const projectId = str(body["projectId"]);
  if (projectId !== undefined && !isUuid(projectId)) {
    return { error: "projectId must be a UUID" };
  }
  return {
    profileSlug: str(body["profileSlug"]) ?? "file",
    storageKeyProperty: str(body["storageKeyProperty"]) ?? "storageKey",
    properties,
    ...(projectId ? { projectId } : {}),
  };
}

/**
 * The property bag a stored upload's entity is created with — shared by the
 * direct materializer path and the governed `entities.create` path so both
 * shape a `brand-asset` (asset-document-id + asset-kind) and a canonical `file`
 * (no duplicated storage pointers) the same way.
 */
export function uploadEntityProperties(params: {
  profileSlug: string;
  storageKeyProperty?: string;
  properties?: Record<string, unknown>;
  mimeType: string;
  size: number;
  filename: string;
  documentId: string;
  storageKey: string;
}): Record<string, unknown> {
  const { profileSlug, mimeType, filename, documentId } = params;
  const extraProperties = params.properties ?? {};
  const storageKeyProperty = params.storageKeyProperty || "storageKey";
  // Legacy callers can still choose the storage-key property, but brand uploads
  // link through asset-document-id so asset-url remains an actual external URL.
  const effectiveStorageKeyProperty =
    profileSlug === "brand-asset" && storageKeyProperty === "asset-url"
      ? "storageKey"
      : storageKeyProperty;
  const documentProperties =
    profileSlug === "brand-asset"
      ? {
          "asset-document-id": documentId,
          "asset-kind":
            (extraProperties["asset-kind"] as string | undefined) ??
            brandAssetKindForMimeType(mimeType),
        }
      : {};
  // Canonical `file` entities keep their storage pointers on the documents
  // row + entities.documentId ONLY — never duplicated into entity properties
  // (and `fileName` is dropped in favour of the entity title). Other profiles
  // (`brand-asset`) still receive the property pointers below.
  const storagePointerProperties =
    profileSlug === "file"
      ? {}
      : {
          fileName: filename,
          documentId,
          [effectiveStorageKeyProperty]: params.storageKey,
        };
  return {
    ...extraProperties,
    ...documentProperties,
    mimeType,
    fileSize: params.size,
    ...storagePointerProperties,
  };
}

/**
 * Result of {@link uploadBufferAsFileEntity}. Loosely typed on purpose so this
 * exported signature stays self-contained (no drizzle-inferred types leak into
 * the package `.d.ts`, which would break the `--declaration` portability check).
 */
export interface UploadedFileEntity {
  entity: { id: string; [k: string]: unknown };
  document: { id: string; storageKey: string | null; [k: string]: unknown };
  /** The document's canonical storage url (`metadata.url`). */
  url: string;
  /** The storage object key/path (`metadata.path`) — usable with `storage.getSignedUrl`. */
  storageKey: string;
}

/**
 * Result of {@link storeDocumentFromBuffer} — the STORE-ONLY half (blob →
 * `documents` row + immutable v1 `documentVersions` snapshot) with NO entity.
 * Loosely typed on `document` for the same `.d.ts` portability reason as
 * {@link UploadedFileEntity}.
 */
export interface StoredDocument {
  documentId: string;
  /** `metadata.path` — the object storage key (usable with `storage.getSignedUrl`). */
  storageKey: string;
  /** `metadata.url` — the document's canonical storage url. */
  storageUrl: string;
  /** `metadata.size` — stored byte size. */
  size: number;
  /** The inserted `documents` row. */
  document: { id: string; storageKey: string | null; [k: string]: unknown };
}

/**
 * STORE-ONLY half of the upload pipeline: uploads the blob to object storage
 * and writes the canonical `documents` row + immutable v1 `documentVersions`
 * snapshot — but creates NO entity.
 *
 * Extracted from {@link uploadBufferAsFileEntity} so the governed `/files`
 * multipart door can store the document, then mint its entity through the
 * governed `entities.create` procedure (same permission membrane as every other
 * write) instead of the direct `materializeEntity`. `uploadBufferAsFileEntity`
 * itself now calls this then materializes, so its existing callers are
 * unchanged.
 */
export async function storeDocumentFromBuffer(params: {
  userId: string;
  /** Workspace the document lands in. `null` = pod-personal. */
  workspaceId: string | null;
  buffer: Buffer;
  mimeType: string;
  filename: string;
  /** Human-facing document title. Defaults to `filename` when omitted. */
  title?: string;
  /**
   * The agent that stored this blob, when the caller is a machine/agent key
   * (ctx.agentUserId). When set, provenance is `ai_agent` attributed to this id
   * — NEVER falsified as `human`. Omit for a genuine human upload (Kratos).
   */
  actorAgentUserId?: string;
  /**
   * The pod itself stored this blob — a background job nobody asked for in
   * the moment (the media copy of an entity's external image). Provenance is
   * `system`, still owned by `userId`. Never `human`: no person uploaded it.
   */
  storedBySystem?: boolean;
  /**
   * The entity this blob is a pod-held MEDIA COPY of (its cover/avatar copied
   * from an external URL). Marks the row `uploadKind: "media-copy"` +
   * `mediaCopyOf`, so document lists (Files, mentions) leave it out: it is the
   * entity's picture, not a document anyone filed.
   */
  mediaCopyOf?: string;
  /**
   * Extra `documents.metadata` keys (merged last) — e.g. a Library item's
   * media copy names its item (`libraryMediaCopyMetadata`).
   */
  metadata?: Record<string, unknown>;
}): Promise<StoredDocument> {
  const { userId, workspaceId, buffer, mimeType, filename } = params;

  // Thin wrapper over the canonical body door (EntityBodyService bytes-mode):
  // it uploads the blob + the immutable v1 version snapshot and writes the
  // `documents` row (+ v1 `document_versions`) atomically through
  // DocumentRepository.create — the same storage/type/snapshot logic this
  // function used to inline. The service owns storage + version cleanup
  // (deleteBody), so callers no longer track the snapshot object key themselves.
  logger.info(
    { fileName: filename, size: buffer.length, mimeType },
    "Uploading file to storage"
  );
  const entityBodyService = new EntityBodyService(db, eventRepository);
  const result = await entityBodyService.setBody({
    // No entity exists yet — this id only namespaces the storage/version keys.
    entityId: randomUUID(),
    userId,
    workspaceId,
    title: params.title,
    filename,
    mimeType,
    bytes: buffer,
    ...(params.mediaCopyOf || params.metadata
      ? {
          metadata: {
            ...(params.mediaCopyOf
              ? {
                  uploadKind: MEDIA_COPY_UPLOAD_KIND,
                  mediaCopyOf: params.mediaCopyOf,
                }
              : {}),
            ...params.metadata,
          },
        }
      : {}),
    // Honest provenance: an agent-key upload (the general `/files` door) is
    // attributed to the agent, a Kratos-session upload stays human. Never
    // falsify an agent write as human (the sibling entity is attributed to the
    // agent too — the document row must agree).
    provenance: params.actorAgentUserId
      ? { createdByKind: "ai_agent", createdByUserId: params.actorAgentUserId }
      : params.storedBySystem
        ? { createdByKind: "system", createdByUserId: userId }
        : { createdByKind: "human", createdByUserId: userId },
  });

  // Re-read the inserted row so the return keeps the FULL `documents` record its
  // callers expect (title/type/metadata/…), not just the id the service returns.
  const [document] = await db
    .select(documentReadColumns)
    .from(documents)
    .where(eq(documents.id, result.documentId as string))
    .limit(1);

  return {
    documentId: result.documentId as string,
    storageKey: result.storageKey as string,
    storageUrl: result.storageUrl as string,
    size: result.size as number,
    document: document as {
      id: string;
      storageKey: string | null;
      [k: string]: unknown;
    },
  };
}

/**
 * FORBIDDEN, in the refusal's words, when the person's TEAM ROLE (0597) does
 * not let them make the record this upload makes. Asked as the gate asks an
 * `entities.create`: the record's kind, where it lands, the fields it names.
 * For the doors that create the entity directly (`materializeEntity`), BEFORE
 * anything is stored; the governed ones ask it at their gate.
 */
async function assertRoleMayUpload(p: {
  userId: string;
  workspaceId: string | null;
  profileSlug?: string;
  properties?: Record<string, unknown>;
  projectId?: string;
}): Promise<void> {
  const profileSlug = p.profileSlug || "file";
  const placement = await resolveImportEntityPlacement(db, {
    userId: p.userId,
    profileSlug,
    sourceWorkspaceId: p.workspaceId,
  });
  await assertTeamRoleMayWrite(
    p.userId,
    {
      subjectType: "entity",
      action: "create",
      workspaceId: placement.workspaceId,
      projectId: p.projectId ?? null,
      data: { profileSlug, properties: p.properties ?? {} },
    },
    // A role that asks first adds a file as before: adding one is taking part,
    // and there is nothing to ask through. One that never changes things adds
    // none, in the space or on the project.
    { changesIn: p.workspaceId }
  );
}

/**
 * Core upload → document → file-entity pipeline, shared by the Kratos-authed
 * `POST /upload` multipart route AND the Hub-Protocol (API-key) attachment route.
 *
 * Given a decoded `Buffer` + mime/filename, this:
 *   1. uploads the blob to object storage,
 *   2. creates the canonical `documents` row + immutable `documentVersions` v1
 *      snapshot,
 *   3. creates the `file` (or caller-specified profile) entity via
 *      `EntityRepository` — including the `brand-asset` property mapping the
 *      route used before — and cleans up storage/document on entity failure.
 *
 * This is a straight extraction of the original `/upload` handler body; the
 * route now calls it so both auth surfaces share ONE storage/entity path.
 */
export async function uploadBufferAsFileEntity(params: {
  userId: string;
  /** Workspace the document + entity land in. `null` = pod-personal. */
  workspaceId: string | null;
  buffer: Buffer;
  mimeType: string;
  filename: string;
  /** Human-facing document/entity title. Defaults to `filename` when omitted. */
  title?: string;
  /**
   * The agent that authored this upload, when the caller is a machine/agent key
   * (ctx.agentUserId). When set, provenance is recorded as `ai_agent` attributed
   * to this id — NOT falsified as `human`. Omit for a genuine human upload
   * (Kratos session), which stays `human`.
   */
  actorAgentUserId?: string;
  /** Defaults to "file" — same as the plain-file upload route. */
  profileSlug?: string;
  /** Property key that receives the storage path. Defaults to "storageKey". */
  storageKeyProperty?: string;
  /** Extra entity properties merged in (e.g. from the multipart `properties`). */
  properties?: Record<string, unknown>;
  /** File the entity into this project (see {@link UploadEntityFields.projectId}). */
  projectId?: string;
}): Promise<UploadedFileEntity> {
  await assertRoleMayUpload(params);
  const stored = await storeDocumentFromBuffer({
    userId: params.userId,
    workspaceId: params.workspaceId,
    buffer: params.buffer,
    mimeType: params.mimeType,
    filename: params.filename,
    title: params.title,
  });
  return createFileEntityForStoredDocument(stored, params);
}

/**
 * The entity half of {@link uploadBufferAsFileEntity}: given a stored document
 * (from the buffered door OR a finalized presigned upload), materialize its
 * entity and — on failure — reverse the document + storage objects.
 */
export async function createFileEntityForStoredDocument(
  stored: StoredDocument,
  params: {
    userId: string;
    workspaceId: string | null;
    mimeType: string;
    filename: string;
    title?: string;
    actorAgentUserId?: string;
    profileSlug?: string;
    storageKeyProperty?: string;
    properties?: Record<string, unknown>;
    /** File the entity into this project (see {@link UploadEntityFields.projectId}). */
    projectId?: string;
    /**
     * Keep the document + bytes when the entity create fails. The presigned
     * finalize sets it: its bytes cannot be re-sent cheaply, and a retry
     * resumes on the unclaimed document instead.
     */
    keepDocumentOnFailure?: boolean;
  }
): Promise<UploadedFileEntity> {
  const { userId, workspaceId, mimeType, filename } = params;
  // Human-facing title: caller-supplied (e.g. `synap upload --title`) or the
  // filename. `filename` remains the storage key / originalFileName provenance.
  const displayTitle = params.title?.trim() || filename;
  const profileSlug = params.profileSlug || "file";
  const document = stored.document;

  // D1: the upload's workspace is a CONTEXT signal — route placement through the
  // one door so a pod-scope kind (e.g. a generic `file`) lands pod-wide (NULL)
  // while a workspace-scoped one (e.g. `brand-asset`) stays in its lens.
  // A pod-wide answer is HOMED in the upload's workspace (0355).
  const placement = await resolveImportEntityPlacement(db, {
    userId,
    profileSlug,
    sourceWorkspaceId: workspaceId,
  });
  // The file and its `entity.create` fact commit together: an automation, a
  // webhook or search hears an upload like any other new thing.
  const factWorkspaceId = entityFactWorkspaceId(placement);
  const fact = entityFactReceipt({
    workspaceId: factWorkspaceId,
    agentUserId: params.actorAgentUserId ?? null,
    data: { profileSlug, title: displayTitle },
  });
  let createdEntity;
  let committed;
  try {
    committed = await commitEntityWrite(db, async (tx, events) => {
      const { entity } = await materializeEntity(
        {
          profileSlug,
          title: displayTitle,
          workspaceId: placement.workspaceId,
          homeWorkspaceId: placement.homeWorkspaceId,
          userId,
          documentId: document.id,
          properties: uploadEntityProperties({
            profileSlug,
            storageKeyProperty: params.storageKeyProperty,
            properties: params.properties,
            mimeType,
            size: stored.size,
            filename,
            documentId: document.id,
            storageKey: stored.storageKey,
          }),
        },
        {
          db: tx as unknown as typeof db,
          eventRepo: events,
          echo: fact,
          // The materializer's project-link invariant — the same door
          // (`linkEntityToProject`, visibility-checked) every create files
          // `belongs_to_project` through.
          projectId: params.projectId ?? null,
          // Attribute honestly: an agent-key upload is `ai_agent` (attributed to
          // the agent), a Kratos-session upload is `human`. Never falsify agent
          // writes as human in the audit trail.
          provenance: params.actorAgentUserId
            ? {
                createdByKind: "ai_agent",
                createdByUserId: params.actorAgentUserId,
              }
            : { createdByKind: "human", createdByUserId: userId },
        }
      );
      const owed = await oweEvent(tx, {
        ...owedOfReceipt(fact),
        subjectType: "entity",
        action: "create",
        subjectId: entity.id,
        userId,
        workspaceId: factWorkspaceId,
        routeWorkspaceId: factWorkspaceId ?? workspaceId,
        data: { profileSlug, title: displayTitle },
        delivery: "full",
      });
      return { entity, owed };
    });
    createdEntity = committed.result.entity;
  } catch (createError) {
    if (params.keepDocumentOnFailure) throw createError;
    try {
      // Reverse-cascade via the service — deletes the `documents` row AND its
      // storage objects (current + any version snapshot).
      await new EntityBodyService(db, eventRepository).deleteBody({
        documentId: document.id,
      });
    } catch (cleanupError) {
      logger.warn(
        { err: cleanupError, documentId: document.id },
        "Failed to clean up uploaded document after entity creation failure"
      );
    }
    throw createError;
  }

  // Committed: a failure here never undoes the upload, and the sweeper
  // delivers a fact left owed.
  try {
    await committed.afterCommit();
    await dispatchOwed(committed.result.owed);
  } catch (deliverError) {
    logger.warn(
      { err: deliverError, entityId: createdEntity.id },
      "An uploaded file's fact is left to the outbox sweeper"
    );
  }

  return {
    entity: createdEntity as { id: string; [k: string]: unknown },
    document: document as {
      id: string;
      storageKey: string | null;
      [k: string]: unknown;
    },
    url: stored.storageUrl,
    storageKey: stored.storageKey,
  };
}

export const fileUploadApp = new Hono<{
  Variables: {
    userId: string;
    user: { id: string; email: string; name?: string };
    authenticated: boolean;
  };
}>();

/**
 * FORBIDDEN unless the person may post in the channel an upload is linked to:
 * they read it and their role lets them post there, as sending a message to it
 * asks. Asked before anything is stored; no channel named, nothing asked.
 */
async function assertMayLinkToChannel(
  userId: string,
  channelId: unknown
): Promise<void> {
  if (!channelId) return;
  if (
    typeof channelId !== "string" ||
    !isUuid(channelId) ||
    !(await canRead(userPrincipal(userId), { table: channels, id: channelId }))
  ) {
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "Channel not found or access denied",
    });
  }
  await assertRoleMayPostToChannel(userId, channelId);
}

/** A refusal in its own words (the team role's), never a failed upload. */
const isRefusal = (error: unknown): error is TRPCError =>
  error instanceof TRPCError && error.code === "FORBIDDEN";

// Auth: a Kratos session or a Synap app's device token (app-session.ts). The
// guest refusal also enters the person's team roles for the rest of the request.
fileUploadApp.use("/*", appSessionMiddleware());
fileUploadApp.use("/*", refuseGuestSession);

// ---------------------------------------------------------------------------
// POST /upload — multipart file upload
// ---------------------------------------------------------------------------
fileUploadApp.post("/upload", async (c) => {
  const userId = c.get("userId");
  if (!userId) {
    return c.json({ error: "Unauthorized" }, 401);
  }

  try {
    const body = await c.req.parseBody();

    const file = body["file"];
    const workspaceId = body["workspaceId"] as string | undefined;
    const channelId = body["channelId"] as string | undefined;
    // Optional: caller-specified profile slug (default "file") and which property key
    // receives the storage path (default "storageKey"). Allows callers to create any
    // entity type in one round-trip instead of upload + separate create.
    const fields = parseUploadEntityFields(body);
    if ("error" in fields) return c.json({ error: fields.error }, 400);
    const {
      profileSlug,
      storageKeyProperty,
      properties: extraProperties,
      projectId,
    } = fields;

    // Validate required fields
    if (!workspaceId || typeof workspaceId !== "string") {
      return c.json({ error: "workspaceId is required" }, 400);
    }

    // Same write gate as the presigned lane (`/uploads`): a session must
    // never write into a workspace it cannot edit.
    if (!(await canWrite(userPrincipal(userId), { workspace: workspaceId }))) {
      return c.json({ error: "Forbidden" }, 403);
    }

    if (!file || !(file instanceof File)) {
      return c.json({ error: "file is required (multipart file field)" }, 400);
    }

    // Validate MIME type
    const mimeType = file.type || "application/octet-stream";
    if (!isAllowedMimeType(mimeType)) {
      return c.json({ error: mimeTypeNotAllowedMessage(mimeType) }, 415);
    }

    // Validate file size — this door buffers the body, so it is capped at the
    // smaller of the mime's cap and 10MB; larger files use the presigned lane.
    const maxBytes = maxBufferedUploadBytes(mimeType);
    if (file.size > maxBytes) {
      return c.json(
        {
          error: `File too large. Maximum size is ${maxBytes / 1024 / 1024}MB here${
            maxUploadBytesForMimeType(mimeType) > maxBytes
              ? " — use POST /uploads (presigned) for larger files"
              : ""
          }`,
        },
        413
      );
    }

    await assertMayLinkToChannel(userId, channelId);

    const originalFileName = file.name || "unnamed";

    // Read file into Buffer
    const arrayBuffer = await file.arrayBuffer();
    const buffer = Buffer.from(arrayBuffer);

    // Canonical storage + document + file-entity pipeline (shared with the
    // Hub-Protocol attachment route). Behavior is unchanged from the previous
    // inline implementation.
    const {
      entity: createdEntity,
      document,
      storageKey,
    } = await uploadBufferAsFileEntity({
      userId,
      workspaceId,
      buffer,
      mimeType,
      filename: originalFileName,
      profileSlug,
      storageKeyProperty,
      properties: extraProperties,
      projectId,
    });
    // Use the canonical entity ID returned by the repository
    const createdEntityId = createdEntity.id;

    logger.info(
      { entityId: createdEntityId, workspaceId, fileName: originalFileName },
      "File entity created"
    );

    return c.json(
      await finishUpload({
        userId,
        workspaceId,
        channelId,
        entityId: createdEntityId,
        documentId: document.id,
        storageKey,
        mimeType,
        fileName: originalFileName,
        size: file.size,
      })
    );
  } catch (error) {
    if (isRefusal(error)) return c.json({ error: error.message }, 403);
    logger.error({ err: error }, "File upload failed");
    return c.json({ error: "File upload failed" }, 500);
  }
});

/**
 * The shared tail of the Kratos upload doors (buffered `/upload` and presigned
 * `/uploads/finalize`): optional channel-context link, image preview URL, and
 * the response body — so both doors answer in the same shape.
 */
async function finishUpload(p: {
  userId: string;
  workspaceId: string | null;
  channelId?: string;
  entityId: string;
  documentId: string;
  storageKey: string;
  mimeType: string;
  fileName: string;
  size: number;
}) {
  const { userId, workspaceId, channelId, mimeType, storageKey } = p;
  const createdEntityId = p.entityId;
  if (channelId) {
    try {
      // Linked to a conversation its person reads; the file is kept either way.
      const readsIt = await canRead(userPrincipal(userId), {
        room: `channel:${channelId}`,
      });
      if (!readsIt) throw new Error("Channel not found");
      await db
        .insert(channelContextItems)
        .values({
          channelId,
          objectType: "entity",
          objectId: createdEntityId,
          relationshipType: "used_as_context",
          userId,
          workspaceId,
        })
        .onConflictDoNothing();
    } catch (err) {
      // Non-fatal — entity is still created
      logger.warn(
        { err, entityId: createdEntityId, channelId },
        "Failed to link file to channel context"
      );
    }
  }

  // Generate a preview URL for images
  let previewUrl: string | undefined;
  if (mimeType.startsWith("image/")) {
    try {
      previewUrl = await storage.getSignedUrl(storageKey, 3600, {
        contentType: mimeType,
      });
    } catch {
      // Non-fatal
    }
  }

  return {
    entityId: createdEntityId,
    fileName: p.fileName,
    mimeType,
    size: p.size,
    storageKey,
    documentId: p.documentId,
    previewUrl: previewUrl ?? null,
  };
}

// ---------------------------------------------------------------------------
// POST /uploads — presigned (large-file) upload, step 1: get a PUT URL.
// Body (JSON): { workspaceId, filename, mimeType, size }
// ---------------------------------------------------------------------------
fileUploadApp.post("/uploads", async (c) => {
  const userId = c.get("userId");
  if (!userId) return c.json({ error: "Unauthorized" }, 401);
  let body: Record<string, unknown>;
  try {
    body = (await c.req.json()) as Record<string, unknown>;
  } catch {
    return c.json({ error: "Invalid JSON body" }, 400);
  }
  const workspaceId = body.workspaceId;
  if (typeof workspaceId !== "string" || !workspaceId) {
    return c.json({ error: "workspaceId is required" }, 400);
  }
  if (!(await canWrite(userPrincipal(userId), { workspace: workspaceId }))) {
    return c.json({ error: "Forbidden" }, 403);
  }
  const ticket = await requestPresignedUpload({
    userId,
    workspaceId,
    filename: typeof body.filename === "string" ? body.filename : "",
    mimeType: typeof body.mimeType === "string" ? body.mimeType : "",
    size: Number(body.size),
  });
  if (!ticket.ok) {
    return c.json({ error: ticket.error, code: ticket.code }, ticket.status);
  }
  const { ok: _ok, ...rest } = ticket;
  return c.json(rest);
});

// ---------------------------------------------------------------------------
// POST /uploads/finalize — step 3: the PUT landed; create the entity exactly as
// `/upload` does. Body (JSON): { uploadToken, title?, channelId?, profileSlug?,
// storageKeyProperty?, properties?, projectId? }
// ---------------------------------------------------------------------------
fileUploadApp.post("/uploads/finalize", async (c) => {
  const userId = c.get("userId");
  if (!userId) return c.json({ error: "Unauthorized" }, 401);
  let body: Record<string, unknown>;
  try {
    body = (await c.req.json()) as Record<string, unknown>;
  } catch {
    return c.json({ error: "Invalid JSON body" }, 400);
  }
  const fields = parseUploadEntityFields(body);
  if ("error" in fields) return c.json({ error: fields.error }, 400);
  const uploadToken =
    typeof body.uploadToken === "string" ? body.uploadToken : "";
  const bound = parsePresignedUploadKey(uploadToken);
  if (
    bound &&
    !(await canWrite(userPrincipal(userId), { workspace: bound.workspaceId }))
  ) {
    return c.json({ error: "Forbidden" }, 403);
  }
  try {
    await assertMayLinkToChannel(userId, body.channelId);
    if (bound) {
      await assertRoleMayUpload({
        ...fields,
        userId,
        workspaceId: bound.workspaceId,
      });
    }
    const fin = await storeDocumentFromPresignedUpload({
      userId,
      uploadToken,
      title: typeof body.title === "string" ? body.title : undefined,
      profileSlug: fields.profileSlug,
    });
    if (!fin.ok) {
      return c.json({ error: fin.error, code: fin.code }, fin.status);
    }
    const { entity } = await createFileEntityForStoredDocument(fin.stored, {
      userId,
      workspaceId: fin.workspaceId,
      mimeType: fin.mimeType,
      filename: fin.filename,
      title: typeof body.title === "string" ? body.title : undefined,
      profileSlug: fields.profileSlug,
      storageKeyProperty: fields.storageKeyProperty,
      properties: fields.properties,
      projectId: fields.projectId,
      keepDocumentOnFailure: true,
    });
    return c.json(
      await finishUpload({
        userId,
        workspaceId: fin.workspaceId,
        channelId:
          typeof body.channelId === "string" ? body.channelId : undefined,
        entityId: entity.id,
        documentId: fin.stored.documentId,
        storageKey: fin.stored.storageKey,
        mimeType: fin.mimeType,
        fileName: fin.filename,
        size: fin.stored.size,
      })
    );
  } catch (error) {
    if (isRefusal(error)) return c.json({ error: error.message }, 403);
    logger.error({ err: error }, "Presigned upload finalize failed");
    return c.json({ error: "File upload failed" }, 500);
  }
});

/** How long a signed GET of the file doors lives when the caller names no TTL. */
export const FILE_URL_DEFAULT_TTL_SECONDS = 3600;

// ---------------------------------------------------------------------------
// GET /documents/:documentId/url — presigned download URL for document storage
// ---------------------------------------------------------------------------
fileUploadApp.get("/documents/:documentId/url", async (c) => {
  const userId = c.get("userId");
  if (!userId) {
    return c.json({ error: "Unauthorized" }, 401);
  }

  const documentId = c.req.param("documentId");

  try {
    // The read floor, not owner-or-member of the document's workspace: a
    // pod-wide document (no workspace) is also readable through an entity the
    // caller can read that holds it (its file, a media copy, or a media
    // property its kind declares). `?entityId=` names that entity, so the door
    // checks one row instead of searching for a holder.
    const viaEntityId = c.req.query("entityId");
    if (viaEntityId !== undefined && !isUuid(viaEntityId)) {
      return c.json({ error: "entityId must be a uuid" }, 400);
    }
    const document = await loadSignableDocument(userId, documentId, {
      viaEntityId,
    });
    if (!document) {
      const exists = await db.query.documents.findFirst({
        where: eq(documents.id, documentId),
        columns: { id: true },
      });
      return exists
        ? c.json({ error: "Forbidden" }, 403)
        : c.json({ error: "Document file not found" }, 404);
    }
    if (!document.storageKey) {
      return c.json({ error: "Document file not found" }, 404);
    }

    const expiresInSeconds = FILE_URL_DEFAULT_TTL_SECONDS;
    // Read BEFORE signing: the signer floors to a window (`signedGetWindow`),
    // so the URL's real expiry is never earlier than the one said here.
    const signedAt = new Date();
    const url = await storage.getSignedUrl(
      document.storageKey,
      expiresInSeconds,
      { contentType: document.mimeType }
    );
    const expiresAt = signedGetWindow(
      expiresInSeconds,
      signedAt
    ).expiresAt.toISOString();

    // `mimeType`: a stored media ref may carry no mime (an entityRef, an
    // upload), and drawability is decided on the SERVED type, so the door
    // says what it signed. Dimensions are not stored for uploads.
    return c.json({ url, expiresAt, mimeType: document.mimeType });
  } catch (error) {
    // The version read's typed miss (NO_RELEASE), said as the document read
    // says it.
    if (isNoReleaseMiss(error)) {
      return c.json(
        { error: (error as Error).message, code: DOCUMENT_AT_MISS.noRelease },
        404
      );
    }
    logger.error(
      { err: error, documentId },
      "Failed to generate document presigned URL"
    );
    return c.json({ error: "Failed to generate URL" }, 500);
  }
});

/** Which floor refused a file the caller asked for (the 403's `refusedBy`). */
export type FileReadRefusal = "key_grant" | "person";

/** The 403's words, by the floor that refused (ticket 66e66dce). */
const FILE_READ_REFUSED: Readonly<Record<FileReadRefusal, string>> = {
  key_grant:
    "Forbidden: this file is outside what this key's grant reaches (its spaces, projects or objects). The person can widen the key's grant, or share the file into a space the key reaches. Nothing was signed.",
  person:
    "Forbidden: the person this key acts for cannot read this file (it is not theirs and was not shared with them). Nothing was signed.",
};

/**
 * The file entity `userId` may READ, or why not — the read floor and the
 * 403/404 split every `…/:entityId/…` file door shares (`signFileEntityUrl`,
 * Hub `POST /files/:entityId/transcribe`). `loadSignableFileEntity` reads
 * through `scopedDb`, so a key's grant narrows it.
 *
 * A 403 says WHICH floor refused (`refusedBy`): when a key's grant is in
 * force, the same read is asked again for the person alone
 * (`runWithoutGrant`, a verdict about the person, never rows returned). A
 * file the person reads is outside the key's grant; one the person cannot
 * read is refused for the person. A bare "Forbidden" sent agents guessing
 * between a missing scope, a space pin and a sharing gap.
 */
export async function readableFileEntity(
  userId: string,
  entityId: string
): Promise<
  | { ok: true; entity: SignableFileEntity }
  | {
      ok: false;
      status: 403 | 404;
      error: string;
      refusedBy?: FileReadRefusal;
    }
> {
  const entity = await loadSignableFileEntity(userId, entityId);
  if (entity) return { ok: true, entity };
  const exists = await db.query.entities.findFirst({
    where: eq(entities.id, entityId),
    columns: { id: true },
  });
  if (!exists) {
    return { ok: false, status: 404, error: "File entity not found" };
  }
  const refusedBy: FileReadRefusal =
    getRequestGrant() &&
    (await runWithoutGrant(() => loadSignableFileEntity(userId, entityId)))
      ? "key_grant"
      : "person";
  return {
    ok: false,
    status: 403,
    error: FILE_READ_REFUSED[refusedBy],
    refusedBy,
  };
}

/** What a file-entity URL door answers: the signed GET, or why not. */
export type FileEntityUrlResult =
  | {
      ok: true;
      body: { url: string; expiresAt: string; mimeType: string | null };
      /** The file the URL signs, as the read floor returned it (never on the wire). */
      entity: SignableFileEntity;
    }
  | {
      ok: false;
      status: 403 | 404;
      error: string;
      refusedBy?: FileReadRefusal;
    };

/**
 * Sign a file entity's blob for `userId` — the ONE body of every
 * `…/:entityId/url` door (Kratos `GET /api/files/:entityId/url`, Hub
 * `GET /api/hub/files/:entityId/url`), so they can never disagree on who may
 * read, on the 403/404 split, or on the response shape.
 *
 * The entity's own read floor (registered `entities` rule, through
 * `scopedDb` — so a key's grant narrows it too) — a pod-wide file entity is
 * readable by more than its author. The bytes follow it only from a document
 * its OWNER owns: `entities.document_id` is reachable from writers
 * (`attachSourceBlob` once took a proposal-carried id), so a link alone never
 * proves the document is the entity's to share.
 *
 * Returns the URL only. The signer (`storage.getSignedUrl`) forces an
 * `attachment` disposition — an active blob (HTML, SVG) can never render from
 * this URL (D10) — and serves a script or style blob as `text/plain`,
 * every other type as stored (tripwire
 * `active-mime-needs-attachment-disposition`). `mimeType` is the stored type;
 * it differs from the served one only for script and style, which no client
 * draws.
 */
export async function signFileEntityUrl(
  userId: string,
  entityId: string,
  /**
   * How long the URL lives. The HTTP doors keep the default; a tool verb that
   * receives a pod file asks for its own lifetime (15 min sync, 6 h async:
   * `file-parameters.ts`), minted after approval so it never expires waiting.
   */
  opts: { expiresInSeconds?: number } = {}
): Promise<FileEntityUrlResult> {
  const readable = await readableFileEntity(userId, entityId);
  if (!readable.ok) return readable;
  const { entity } = readable;
  if (!entity.storageKey) {
    return { ok: false, status: 404, error: "File has no storage key" };
  }

  const expiresInSeconds =
    opts.expiresInSeconds ?? FILE_URL_DEFAULT_TTL_SECONDS;
  // Read BEFORE signing: the signer floors to a window (`signedGetWindow`),
  // so the URL's real expiry is never earlier than the one said here.
  const signedAt = new Date();
  const url = await storage.getSignedUrl(entity.storageKey, expiresInSeconds, {
    contentType: entity.mimeType,
  });
  const expiresAt = signedGetWindow(
    expiresInSeconds,
    signedAt
  ).expiresAt.toISOString();
  return {
    ok: true,
    body: { url, expiresAt, mimeType: entity.mimeType },
    entity,
  };
}

// ---------------------------------------------------------------------------
// GET /:entityId/url — presigned download URL
// ---------------------------------------------------------------------------
fileUploadApp.get("/:entityId/url", async (c) => {
  const userId = c.get("userId");
  if (!userId) {
    return c.json({ error: "Unauthorized" }, 401);
  }

  const entityId = c.req.param("entityId");

  try {
    const result = await signFileEntityUrl(userId, entityId);
    return result.ok
      ? c.json(result.body)
      : c.json({ error: result.error }, result.status);
  } catch (error) {
    logger.error({ err: error, entityId }, "Failed to generate presigned URL");
    return c.json({ error: "Failed to generate URL" }, 500);
  }
});

export default fileUploadApp;
