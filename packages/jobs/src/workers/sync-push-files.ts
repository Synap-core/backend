/**
 * Sync Push Files Worker
 *
 * Cron job (every 10 minutes) that pushes document content and file blobs
 * to registered push peers.
 *
 * Event replication (sync-push) handles entity/view metadata but NOT the actual
 * document content stored in S3/MinIO. This worker closes that gap by:
 *
 * 1. For each enabled push peer:
 *    a. Read `supplementaryCursors.files` from the peer's sync_state row
 *    b. Query documents WHERE `updatedAt > fileCursor` that have a storageKey
 *    c. For each document: download content from local storage, POST to peer
 *    d. Advance the files cursor on success
 *
 * 2. Also syncs document_versions created since the last cursor, sending the
 *    stored version snapshot bytes so the peer has full version history.
 *
 * 3. Releases (0533, versions plan b24e4f1a). A release MARKS an existing row,
 *    often one already sent, so it travels three ways (the receiver's side is
 *    `@synap/database` `sync-document-release.ts`):
 *    - phase A carries the document's `releasedVersionId` pointer (promote
 *      bumps `documents.updated_at`, so the document is sent again);
 *    - phase B carries a row's release fields when the row is sent;
 *    - phase C re-sends the release of every row released since its own
 *      cursor (`supplementaryCursors.releases`, on `released_at`): a row
 *      released after phase B sent it would otherwise reach the peer as a
 *      draft forever.
 *
 * File content is base64-encoded in JSON for Phase 4 simplicity.
 * A future phase can switch to multipart/streaming for large files.
 */

import {
  db,
  syncPeers,
  syncState,
  eq,
  and,
  or,
  gt,
  drizzleSql,
  openSyncPeerToken,
  screenForPeer,
  releaseFieldsForSync,
} from "@synap/database";
import { documents, documentVersions } from "@synap/database/schema";
import { getViewCategory } from "@synap-core/types/views";
import { boardTextWithoutRecordCopies } from "@synap-core/types/whiteboard";
import { storage } from "@synap/storage";
import { createLogger } from "@synap-core/core";

const logger = createLogger({ module: "sync-push-files" });

/** Maximum consecutive errors before we stop retrying (requires manual reset) */
const MAX_ERROR_COUNT = 10;

/** Maximum documents per cycle per peer */
const BATCH_SIZE = 50;

/** HTTP timeout for file sync requests (ms) — longer than event sync due to file size */
const SYNC_TIMEOUT_MS = 120_000;

/** Maximum file size to sync in this phase (10 MB). Larger files are skipped with a warning. */
const MAX_FILE_SIZE = 10 * 1024 * 1024;

/**
 * A board's stored bytes for a peer granted only some spaces: an older board
 * may hold copies of records from a space it was not granted. null: bytes that
 * cannot be read for them are withheld. A whole-pod peer holds every record
 * already, so it gets the bytes as stored.
 */
function bytesForPeer(
  peerWorkspaceIds: readonly string[] | null,
  documentType: string | null,
  bytes: Buffer
): Buffer | null {
  const isBoard = getViewCategory(documentType ?? "") === "canvas";
  if (!isBoard || !peerWorkspaceIds?.length) return bytes;
  const text = boardTextWithoutRecordCopies(bytes.toString("utf-8"));
  return text === null ? null : Buffer.from(text, "utf-8");
}

/** Source pod identifier (from env or fallback) */
const SOURCE_POD_ID =
  process.env.POD_ID || process.env.SYNAP_POD_ID || "unknown";

interface FileReceiveResponse {
  received: boolean;
  backpressure?: boolean;
}

// ============================================================================
// Cursor helpers — files cursor lives in supplementaryCursors.files
// ============================================================================

function getFileCursor(state: {
  supplementaryCursors: Record<string, string> | null;
}): Date {
  const raw = state.supplementaryCursors?.files;
  if (!raw) return new Date(0);
  const parsed = new Date(raw);
  return isNaN(parsed.getTime()) ? new Date(0) : parsed;
}

/** The `released_at` cursor of phase C (releases), epoch when never run. */
function getReleaseCursor(state: {
  supplementaryCursors: Record<string, string> | null;
}): Date {
  const raw = state.supplementaryCursors?.releases;
  if (!raw) return new Date(0);
  const parsed = new Date(raw);
  return isNaN(parsed.getTime()) ? new Date(0) : parsed;
}

function buildUpdatedSupplementaryCursors(
  existing: Record<string, string> | null,
  newFileCursor: Date,
  newReleaseCursor: Date
): Record<string, string> {
  return {
    ...(existing ?? {}),
    files: newFileCursor.toISOString(),
    releases: newReleaseCursor.toISOString(),
  };
}

// ============================================================================
// Push files to a single peer
// ============================================================================

async function pushFilesToPeer(peer: {
  id: string;
  peerPodUrl: string;
  authToken: string | null;
  workspaceIds: string[] | null;
}): Promise<void> {
  // Ensure sync_state row exists for this peer
  let state = await db.query.syncState.findFirst({
    where: eq(syncState.syncPeerId, peer.id),
  });

  if (!state) {
    const [inserted] = await db
      .insert(syncState)
      .values({ syncPeerId: peer.id })
      .returning();
    state = inserted;
  }

  // If error count exceeded, don't retry
  if (state.errorCount >= MAX_ERROR_COUNT) {
    logger.warn(
      { peerId: peer.id, errorCount: state.errorCount },
      "Sync peer exceeded max errors — skipping file sync until manual reset"
    );
    return;
  }

  const fileCursor = getFileCursor(state);
  const releaseCursor = getReleaseCursor(state);

  // -------------------------------------------------------------------
  // Phase A: Sync document storage blobs (files with a storageKey)
  // -------------------------------------------------------------------

  const docsToSync = await db
    .select({
      id: documents.id,
      storageKey: documents.storageKey,
      storageUrl: documents.storageUrl,
      mimeType: documents.mimeType,
      size: documents.size,
      title: documents.title,
      type: documents.type,
      currentVersion: documents.currentVersion,
      workspaceId: documents.workspaceId,
      releasedVersionId: documents.releasedVersionId,
      structure: documents.structure,
      updatedAt: documents.updatedAt,
    })
    .from(documents)
    .where(
      and(
        gt(documents.updatedAt, fileCursor),
        drizzleSql`${documents.storageKey} IS NOT NULL`,
        drizzleSql`${documents.deletedAt} IS NULL`
      )
    )
    .orderBy(documents.updatedAt)
    .limit(BATCH_SIZE);

  if (docsToSync.length === 0) {
    // Nothing new — still check for document versions below
  }

  let filesSent = 0;
  let latestCursor = fileCursor;

  const baseUrl = peer.peerPodUrl.replace(/(?<!\/)\/+$/, "");
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    "X-Source-Pod-Id": SOURCE_POD_ID,
  };
  // Throws when the stored token is unreadable: never call a peer unauthenticated.
  const authToken = openSyncPeerToken(peer);
  if (authToken) {
    headers["Authorization"] = `Bearer ${authToken}`;
  }

  // The ONE scope rule (sync-replica-scope.ts), as on receive: a scoped peer
  // never gets a personal (space-less) document or one of a space it was not
  // granted. A withheld document still moves the cursor, so it is never sent.
  const docsForPeer = new Set(
    screenForPeer(docsToSync, peer.workspaceIds, (d) => ({
      id: d.id,
      spaces: [d.workspaceId ?? null],
    })).admitted
  );

  for (const doc of docsToSync) {
    if (!docsForPeer.has(doc)) {
      if (doc.updatedAt > latestCursor) latestCursor = doc.updatedAt;
      continue;
    }
    try {
      // Skip documents that are too large for Phase 4
      if (doc.size > MAX_FILE_SIZE) {
        logger.warn(
          { documentId: doc.id, size: doc.size, maxSize: MAX_FILE_SIZE },
          "Skipping large file — exceeds Phase 4 size limit"
        );
        // Still advance cursor past this doc so we don't re-attempt every cycle
        if (doc.updatedAt > latestCursor) {
          latestCursor = doc.updatedAt;
        }
        continue;
      }

      // Download content from local storage
      let content: Buffer | null;
      try {
        content = bytesForPeer(
          peer.workspaceIds,
          doc.type,
          await storage.downloadBuffer(doc.storageKey!)
        );
      } catch (downloadErr) {
        logger.warn(
          { documentId: doc.id, storageKey: doc.storageKey, err: downloadErr },
          "Failed to download file from local storage — skipping"
        );
        if (doc.updatedAt > latestCursor) {
          latestCursor = doc.updatedAt;
        }
        continue;
      }

      if (content === null) {
        logger.warn({ documentId: doc.id }, "Board withheld from scoped peer");
        if (doc.updatedAt > latestCursor) latestCursor = doc.updatedAt;
        continue;
      }

      // POST to peer
      const payload = {
        documentId: doc.id,
        storageKey: doc.storageKey,
        mimeType: doc.mimeType ?? "application/octet-stream",
        size: doc.size,
        title: doc.title,
        type: doc.type,
        currentVersion: doc.currentVersion,
        workspaceId: doc.workspaceId,
        releasedVersionId: doc.releasedVersionId,
        structure: doc.structure,
        contentBase64: content.toString("base64"),
      };

      const response = await fetch(`${baseUrl}/api/sync/receive-file`, {
        method: "POST",
        headers,
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(SYNC_TIMEOUT_MS),
      });

      if (!response.ok) {
        const errorText = await response.text().catch(() => "unknown");
        throw new Error(
          `Peer responded ${response.status}: ${errorText.slice(0, 200)}`
        );
      }

      const result = (await response.json()) as FileReceiveResponse;

      if (result.backpressure) {
        logger.info(
          { peerId: peer.id },
          "Peer signalled backpressure for file sync — stopping this cycle"
        );
        break;
      }

      filesSent++;
      if (doc.updatedAt > latestCursor) {
        latestCursor = doc.updatedAt;
      }
    } catch (err) {
      const errorMessage = err instanceof Error ? err.message : String(err);
      logger.error(
        { peerId: peer.id, documentId: doc.id, error: errorMessage },
        "Failed to push file to sync peer"
      );

      // Increment error count and bail out of this peer for this cycle
      const newErrorCount = state.errorCount + 1;
      await db
        .update(syncState)
        .set({
          status: newErrorCount >= MAX_ERROR_COUNT ? "error" : "idle",
          errorCount: newErrorCount,
          lastError: `File sync: ${errorMessage.slice(0, 500)}`,
          lastSyncAt: new Date(),
          updatedAt: new Date(),
        })
        .where(eq(syncState.id, state.id));
      return;
    }
  }

  // -------------------------------------------------------------------
  // Phase B: Sync document versions (stored snapshots for version history)
  // -------------------------------------------------------------------

  const versionsToSync = await db
    .select({
      id: documentVersions.id,
      documentId: documentVersions.documentId,
      version: documentVersions.version,
      content: documentVersions.content,
      storageUrl: documentVersions.storageUrl,
      storageKey: documentVersions.storageKey,
      size: documentVersions.size,
      mimeType: documentVersions.mimeType,
      checksum: documentVersions.checksum,
      author: documentVersions.author,
      authorId: documentVersions.authorId,
      message: documentVersions.message,
      createdAt: documentVersions.createdAt,
      kind: documentVersions.kind,
      releaseNumber: documentVersions.releaseNumber,
      label: documentVersions.label,
      releasedBy: documentVersions.releasedBy,
      releasedAt: documentVersions.releasedAt,
      structure: documentVersions.structure,
      documentType: documents.type,
      // A version lives in its document's space (the scope rule below).
      workspaceId: documents.workspaceId,
    })
    .from(documentVersions)
    .leftJoin(documents, eq(documents.id, documentVersions.documentId))
    .where(gt(documentVersions.createdAt, fileCursor))
    .orderBy(documentVersions.createdAt)
    .limit(BATCH_SIZE);

  const versionsForPeer = new Set(
    screenForPeer(versionsToSync, peer.workspaceIds, (v) => ({
      id: v.id,
      spaces: [v.workspaceId ?? null],
    })).admitted
  );

  for (const ver of versionsToSync) {
    if (!versionsForPeer.has(ver)) {
      if (ver.createdAt > latestCursor) latestCursor = ver.createdAt;
      continue;
    }
    try {
      const stored = ver.storageKey
        ? await storage.downloadBuffer(ver.storageKey)
        : Buffer.from(ver.content ?? "", "utf-8");
      const versionBuffer = bytesForPeer(
        peer.workspaceIds,
        ver.documentType,
        stored
      );
      if (versionBuffer === null) {
        logger.warn({ versionId: ver.id }, "Board withheld from scoped peer");
        if (ver.createdAt > latestCursor) latestCursor = ver.createdAt;
        continue;
      }
      const cleaned = !versionBuffer.equals(stored);
      const payload = {
        versionId: ver.id,
        documentId: ver.documentId,
        version: ver.version,
        // The start of the body, kept beside it: cut too short to be cleaned.
        content: cleaned ? "" : ver.content,
        contentBase64: versionBuffer.toString("base64"),
        mimeType: ver.mimeType,
        size: cleaned ? versionBuffer.length : ver.size,
        checksum: cleaned ? null : ver.checksum,
        author: ver.author,
        authorId: ver.authorId,
        message: ver.message,
        structure: ver.structure,
        createdAt:
          ver.createdAt instanceof Date
            ? ver.createdAt.toISOString()
            : String(ver.createdAt),
        ...releaseFieldsForSync(ver),
      };

      const response = await fetch(`${baseUrl}/api/sync/receive-file-version`, {
        method: "POST",
        headers,
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(SYNC_TIMEOUT_MS),
      });

      if (!response.ok) {
        const errorText = await response.text().catch(() => "unknown");
        throw new Error(
          `Peer responded ${response.status}: ${errorText.slice(0, 200)}`
        );
      }

      const result = (await response.json()) as FileReceiveResponse;
      if (result.backpressure) {
        logger.info(
          { peerId: peer.id },
          "Peer signalled backpressure for version sync — stopping this cycle"
        );
        break;
      }

      filesSent++;
      if (ver.createdAt > latestCursor) {
        latestCursor = ver.createdAt;
      }
    } catch (err) {
      const errorMessage = err instanceof Error ? err.message : String(err);
      logger.error(
        { peerId: peer.id, versionId: ver.id, error: errorMessage },
        "Failed to push document version to sync peer"
      );
      // Don't increment error count for version failures — file sync is best-effort
      break;
    }
  }

  // -------------------------------------------------------------------
  // Phase C: releases marked since the last cycle (on `released_at`)
  // -------------------------------------------------------------------

  const latestReleaseCursor = await pushReleasesToPeer({
    peer,
    baseUrl,
    headers,
    releaseCursor,
  });

  // -------------------------------------------------------------------
  // Update cursor
  // -------------------------------------------------------------------

  if (latestCursor > fileCursor || latestReleaseCursor > releaseCursor) {
    await db
      .update(syncState)
      .set({
        supplementaryCursors: buildUpdatedSupplementaryCursors(
          state.supplementaryCursors,
          latestCursor,
          latestReleaseCursor
        ),
        lastSyncAt: new Date(),
        status: "idle",
        errorCount: 0,
        lastError: null,
        updatedAt: new Date(),
      })
      .where(eq(syncState.id, state.id));

    logger.info(
      {
        peerId: peer.id,
        filesSent,
        cursor: latestCursor.toISOString(),
      },
      "File sync push cycle completed"
    );
  } else {
    // Nothing new — just mark as idle
    await db
      .update(syncState)
      .set({ status: "idle", lastSyncAt: new Date(), updatedAt: new Date() })
      .where(eq(syncState.id, state.id));
  }
}

// ============================================================================
// Phase C — releases
// ============================================================================

/**
 * Send the release of every version released after `releaseCursor` (oldest
 * first, one batch), screened like phase B. Content never travels here: a row
 * the peer does not hold yet reaches it through phase B, release included.
 * Returns the cursor to keep: the last release the peer took or refused for
 * good (400/403). Any other failure (a peer that predates releases answers
 * 404, a 5xx, the network) stops the phase there, so nothing is skipped.
 */
async function pushReleasesToPeer(input: {
  peer: { id: string; workspaceIds: string[] | null };
  baseUrl: string;
  headers: Record<string, string>;
  releaseCursor: Date;
}): Promise<Date> {
  const { peer, baseUrl, headers, releaseCursor } = input;
  const released = await db
    .select({
      id: documentVersions.id,
      documentId: documentVersions.documentId,
      kind: documentVersions.kind,
      releaseNumber: documentVersions.releaseNumber,
      label: documentVersions.label,
      releasedBy: documentVersions.releasedBy,
      releasedAt: documentVersions.releasedAt,
      workspaceId: documents.workspaceId,
    })
    .from(documentVersions)
    .innerJoin(documents, eq(documents.id, documentVersions.documentId))
    .where(gt(documentVersions.releasedAt, releaseCursor))
    .orderBy(documentVersions.releasedAt, documentVersions.id)
    .limit(BATCH_SIZE);

  const forPeer = new Set(
    screenForPeer(released, peer.workspaceIds, (r) => ({
      id: r.id,
      spaces: [r.workspaceId ?? null],
    })).admitted
  );

  let latest = releaseCursor;
  for (const row of released) {
    const at = row.releasedAt!;
    if (!forPeer.has(row)) {
      if (at > latest) latest = at;
      continue;
    }
    try {
      const response = await fetch(`${baseUrl}/api/sync/receive-file-release`, {
        method: "POST",
        headers,
        body: JSON.stringify({
          versionId: row.id,
          documentId: row.documentId,
          ...releaseFieldsForSync(row),
        }),
        signal: AbortSignal.timeout(SYNC_TIMEOUT_MS),
      });
      // 400 / 403: the peer refuses THIS release for good (not a release it
      // reads, a document out of its scope or another document's row); it is
      // logged and passed so one row never holds every later release back.
      if (response.status === 400 || response.status === 403) {
        logger.warn(
          { peerId: peer.id, versionId: row.id, status: response.status },
          "Sync peer refused a document release: skipped"
        );
      } else if (!response.ok) {
        const errorText = await response.text().catch(() => "unknown");
        throw new Error(
          `Peer responded ${response.status}: ${errorText.slice(0, 200)}`
        );
      }
      if (at > latest) latest = at;
    } catch (err) {
      logger.error(
        {
          peerId: peer.id,
          versionId: row.id,
          error: err instanceof Error ? err.message : String(err),
        },
        "Failed to push a document release to sync peer"
      );
      break;
    }
  }
  return latest;
}

// ============================================================================
// Main handler — called by pg-boss cron every 10 minutes
// ============================================================================

export async function handleSyncPushFiles(): Promise<void> {
  try {
    // Fetch all enabled push/bidirectional peers
    const peers = await db.query.syncPeers.findMany({
      where: and(
        or(
          eq(syncPeers.direction, "push"),
          eq(syncPeers.direction, "bidirectional")
        ),
        eq(syncPeers.enabled, true)
      ),
    });

    if (peers.length === 0) {
      return; // No push peers configured — nothing to do
    }

    logger.debug({ peerCount: peers.length }, "Starting file sync push cycle");

    // Process each peer sequentially (avoid overwhelming outbound bandwidth)
    for (const peer of peers) {
      try {
        await pushFilesToPeer(peer);
      } catch (err) {
        // Catch-all so one peer failing doesn't block others
        logger.error(
          { peerId: peer.id, err },
          "Unexpected error pushing files to sync peer"
        );
      }
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (msg.includes("relation") && msg.includes("does not exist")) {
      logger.debug("Sync push files skipped — sync tables not yet migrated");
    } else {
      logger.error({ err }, "Sync push files worker top-level error");
    }
  }
}

export const SYNC_PUSH_FILES_QUEUE = "sync-push-files";
