/**
 * stageIntakeSource — THE one door that turns an intake INPUT into a readable,
 * openable `documents` row (intake plan, locked decision 5 / D5 "full doc").
 *
 * Every input a capture or import structures — typed text, a URL, a file's
 * extracted text, an import item, a degraded capture — becomes a document with
 * a content hash, tagged with the run's session. Proposals and the run
 * manifest carry only the document ID: proposal LIST reads select `data`, so a
 * raw body inlined there would ride every list.
 *
 * ── Two storage shapes, one metadata contract ─────────────────────────────
 *   - TEXT (text / url / import_item / a file's extracted text): the body is
 *     uploaded as markdown and written as the v1 version through
 *     `DocumentRepository.create({ content })` — the same path the Hub
 *     documents door uses.
 *   - BYTES (`file.keepBytes`): the original file through `stageSourceBlob`,
 *     the one upload implementation, with the extracted text (when any) as v1.
 *     Used for a DEGRADED file capture: without its bytes it could never be
 *     re-structured, which is the whole point of keeping it.
 *
 * `documents.metadata.intakeSource` = {@link IntakeSourceMetadata}. A
 * `degraded` marker records that structuring did not run (spend guard, IS
 * down) so the source can be selected for re-structure later — it is NOT a
 * proposal and adds no queue debt (decision D6).
 *
 * ── Idempotency ───────────────────────────────────────────────────────────
 * Same user + same session + same content hash ⇒ the existing document is
 * returned (`deduplicated: true`), so a retried capture does not store its
 * input twice. A later NON-degraded staging of a source that was stored
 * degraded clears the marker and records `restructuredAt`.
 */

import { shortenTitle, TITLE_SOFT_MAX } from "@synap-core/types/titles";
import { createHash } from "crypto";
import {
  DocumentRepository,
  documents as documentsTable,
  eventRepository,
  createDocumentWithContent,
  INTAKE_SOURCE_KEY,
  and,
  eq,
  isNull,
  drizzleSql,
  type db as DbType,
} from "@synap/database";
import {
  stageSourceBlob,
  type StagedSourceBlob,
} from "../../utils/store-entity-source-blob.js";
import { fileSha256Of } from "./known-source-hashes.js";
import { createLogger } from "@synap-core/core";

const logger = createLogger({ module: "stage-intake-source" });

export const INTAKE_SOURCE_METADATA_KEY = INTAKE_SOURCE_KEY;

export type IntakeSourceKind = "text" | "url" | "file" | "import_item";

/**
 * Why structuring did not run on a source, and who captured it: the sweep
 * re-structures a source saved without AI as the same actor, so the result
 * goes through the governance the first capture would have taken.
 */
export interface IntakeDegradedMarker {
  reason: string;
  /** The failure class the pod read (`utils/ai-failure.ts`), when it read one. */
  failureClass?: string;
  /** The agent that captured it; null for a person. Absent on older rows. */
  agentUserId?: string | null;
}

/** See {@link IntakeSourceMetadata.restructureSweep}. */
export interface RestructureSweepRecord {
  /** Attempts that failed for a reason other than AI being unavailable. */
  failures: number;
  lastAttemptAt: string;
  lastOutcome: string;
  lastReason?: string;
  /** The UTC day of `dayAttempts` (YYYY-MM-DD): the sweep's daily cap reads it. */
  day: string;
  dayAttempts: number;
}

export interface IntakeSourceMetadata {
  version: 1;
  kind: IntakeSourceKind;
  /** sha256 over kind + url + path + body (or the file bytes). */
  contentHash: string;
  sessionId: string | null;
  door: string;
  url?: string;
  path?: string;
  filename?: string;
  mimeType?: string;
  /**
   * Plain sha256 of the file BYTES (no kind/path folded in, unlike
   * `contentHash`) — the "already imported" ledger key
   * (`known-source-hashes.ts`). Set for every file source, kept or text-only.
   */
  fileSha256?: string;
  /**
   * Client-declared sha256 of the ORIGINAL asset, when the client re-encoded
   * before sending (a re-encode is not byte-stable). Second ledger key.
   */
  sourceSha256?: string;
  degraded?: IntakeDegradedMarker & { at: string };
  restructuredAt?: string;
  /**
   * The degraded-capture sweep's record of its attempts on this source
   * (`services/captures/restructure-degraded-captures.ts`). Kept after a
   * re-structure clears `degraded`, as its provenance.
   */
  restructureSweep?: RestructureSweepRecord;
  /**
   * The caller asked for text only (`keepRaw: false`) but nothing could be
   * read from the file, so its ORIGINAL bytes were kept anyway — raw is never
   * lost before it has been structured. Records the declined retention so a
   * later purge can honour it. (No purge exists yet.)
   */
  retainedUntilStructured?: true;
  /**
   * `capturePlanKey`s of the plans structured FROM this source in its session
   * (a clarification answer re-structures the same raw into a new plan, so a
   * list). `capture.execute` finds the raw its plan was made from by these —
   * the session alone is too coarse: a person's own session holds many captures.
   */
  planKeys?: string[];
  /** The `messages.id` the raw came from (a chat message interpreted). */
  sourceMessageId?: string;
  /** The outside system's own id for the raw (a Cal.com booking uid). */
  externalRef?: string;
  /**
   * A STAGED import item (Import → Curate → Build): nothing has read it yet
   * and nobody has decided what it is. Every capture/document list and the
   * search reindex skip it (`notStagedImportItemWhere`, @synap/database);
   * Build clears it. See `@synap-core/types/imports` IMPORT_STAGED_MARKER.
   */
  pending?: "awaiting_curation";
}

export interface StageIntakeSourceInput {
  database: typeof DbType;
  userId: string;
  workspaceId?: string | null;
  sessionId: string | null;
  door: string;
  kind: IntakeSourceKind;
  title?: string;
  /** The readable body (text, fetched/pasted html, extracted text, item content). */
  text?: string;
  url?: string;
  /** Import item path (folder/file.md). */
  path?: string;
  file?: {
    buffer: Buffer;
    mimeType: string;
    filename?: string;
    extractedText?: string;
    extractedTextTruncated?: boolean;
    /** Store the ORIGINAL bytes (degraded / re-structurable), not only text. */
    keepBytes: boolean;
    /** Client-declared sha256 of the original asset (64 hex), when re-encoded. */
    sourceSha256?: string;
    /** See {@link IntakeSourceMetadata.retainedUntilStructured}. */
    retainedUntilStructured?: boolean;
  };
  /** Structuring did not run — the source is kept for re-structure. */
  degraded?: IntakeDegradedMarker;
  /** The plan structured from this source — appended to `planKeys`. */
  planKey?: string;
  /** See {@link IntakeSourceMetadata.sourceMessageId}. */
  sourceMessageId?: string;
  /** See {@link IntakeSourceMetadata.externalRef}. */
  externalRef?: string;
  /** See {@link IntakeSourceMetadata.pending}. Written on CREATE only. */
  pending?: "awaiting_curation";
  /**
   * Sibling metadata keys written beside `intakeSource` on CREATE only (an
   * import item's `importItem` / `importCuration`). `intakeSource` itself is
   * never overridable through this bag.
   */
  extraMetadata?: Record<string, unknown>;
  /**
   * A replay of a raw that is ALREADY stored (rerun, structure again): reuse
   * that row — the caller's own, live intake source — instead of matching by
   * session + content hash, so a redo never stages a second copy of its raw.
   * Not found (foreign, deleted, not an intake source) ⇒
   * {@link IntakeSourceNotFoundError}; never a silent copy.
   */
  reuseDocumentId?: string;
}

export interface StagedIntakeSource {
  documentId: string;
  contentHash: string;
  deduplicated: boolean;
  degraded: boolean;
  /** The stored ORIGINAL bytes, when this source kept them (a file with `keepBytes`). */
  blob?: StagedSourceBlob;
}

export class IntakeSourceEmptyError extends Error {
  readonly code = "INTAKE_SOURCE_EMPTY" as const;
  constructor() {
    super("Intake source has no body to store");
    this.name = "IntakeSourceEmptyError";
  }
}

export class IntakeSourceNotFoundError extends Error {
  readonly code = "INTAKE_SOURCE_NOT_FOUND" as const;
  constructor(documentId: string) {
    super(`Intake source ${documentId} not found`);
    this.name = "IntakeSourceNotFoundError";
  }
}

const TITLE_MAX = 120;

function deriveTitle(input: StageIntakeSourceInput): string {
  // Prose is shortened at a clause or word (never mid-word, no "…"); a URL,
  // path or file name is an identifier and keeps its own spelling.
  if (input.title?.trim()) return shortenTitle(input.title, TITLE_MAX);
  if (input.kind === "url" && input.url) return input.url.slice(0, TITLE_MAX);
  if (input.kind === "import_item" && input.path)
    return input.path.slice(0, TITLE_MAX);
  if (input.file?.filename) return input.file.filename.slice(0, TITLE_MAX);
  const firstLine = (input.text ?? "").trim().split("\n")[0] ?? "";
  return shortenTitle(firstLine, TITLE_SOFT_MAX) || "Captured source";
}

export function computeIntakeContentHash(input: {
  kind: IntakeSourceKind;
  url?: string;
  path?: string;
  text?: string;
  bytes?: Buffer;
}): string {
  const h = createHash("sha256");
  h.update(`${input.kind}\0${input.url ?? ""}\0${input.path ?? ""}\0`);
  if (input.bytes) h.update(input.bytes);
  else h.update(input.text ?? "");
  return h.digest("hex");
}

export async function stageIntakeSource(
  input: StageIntakeSourceInput
): Promise<StagedIntakeSource> {
  const { database, userId } = input;
  const keepBytes = Boolean(input.file?.keepBytes);
  const body =
    input.text ??
    input.file?.extractedText ??
    (input.kind === "url" ? input.url : undefined);
  if (!keepBytes && !body?.trim()) throw new IntakeSourceEmptyError();

  const contentHash = computeIntakeContentHash({
    kind: input.kind,
    url: input.url,
    path: input.path,
    ...(keepBytes ? { bytes: input.file!.buffer } : { text: body }),
  });
  const now = new Date().toISOString();

  if (input.reuseDocumentId || input.sessionId) {
    const [existing] = await database
      .select({
        id: documentsTable.id,
        metadata: documentsTable.metadata,
        storageKey: documentsTable.storageKey,
        storageUrl: documentsTable.storageUrl,
        size: documentsTable.size,
        mimeType: documentsTable.mimeType,
      })
      .from(documentsTable)
      .where(
        and(
          eq(documentsTable.userId, userId),
          isNull(documentsTable.deletedAt),
          ...(input.reuseDocumentId
            ? [
                eq(documentsTable.id, input.reuseDocumentId),
                drizzleSql`${documentsTable.metadata} ? ${INTAKE_SOURCE_METADATA_KEY}`,
              ]
            : [
                drizzleSql`${documentsTable.metadata} #>> '{intakeSource,sessionId}' = ${input.sessionId}`,
                drizzleSql`${documentsTable.metadata} #>> '{intakeSource,contentHash}' = ${contentHash}`,
              ])
        )
      )
      .limit(1);
    if (!existing && input.reuseDocumentId) {
      throw new IntakeSourceNotFoundError(input.reuseDocumentId);
    }
    if (existing) {
      const meta = (existing.metadata ?? {}) as Record<string, unknown>;
      const source = meta[INTAKE_SOURCE_METADATA_KEY] as
        IntakeSourceMetadata | undefined;
      const wasDegraded = Boolean(source?.degraded);
      const clearDegraded = wasDegraded && !input.degraded;
      const addPlanKey =
        input.planKey !== undefined &&
        !(source?.planKeys ?? []).includes(input.planKey);
      if (source && (clearDegraded || addPlanKey)) {
        const { degraded: priorDegraded, ...rest } = source;
        await new DocumentRepository(database, eventRepository).update(
          existing.id,
          {
            metadata: {
              ...meta,
              [INTAKE_SOURCE_METADATA_KEY]: {
                ...rest,
                ...(clearDegraded
                  ? { restructuredAt: now }
                  : priorDegraded
                    ? { degraded: priorDegraded }
                    : {}),
                ...(addPlanKey
                  ? { planKeys: [...(source.planKeys ?? []), input.planKey] }
                  : {}),
              },
            },
          },
          userId
        );
      }
      // Bytes kept ⇔ the row stores the file's own mime (the rule
      // `findRunStagedSource` reads), not a markdown rendition.
      const keptBytes =
        source?.kind === "file" &&
        Boolean(existing.storageKey) &&
        existing.mimeType !== null &&
        existing.mimeType === source.mimeType;
      return {
        documentId: existing.id,
        // A reused row keeps the hash it was stored under (a replay may send
        // the same raw in another form, e.g. a long text as a .md file).
        contentHash: source?.contentHash ?? contentHash,
        deduplicated: true,
        degraded: wasDegraded && Boolean(input.degraded),
        ...(keptBytes
          ? {
              blob: {
                documentId: existing.id,
                storageKey: existing.storageKey!,
                storageUrl: existing.storageUrl ?? "",
                size: existing.size,
                mimeType: existing.mimeType!,
                ...(source?.filename ? { filename: source.filename } : {}),
              },
            }
          : {}),
      };
    }
  }

  const sourceMeta: IntakeSourceMetadata = {
    version: 1,
    kind: input.kind,
    contentHash,
    sessionId: input.sessionId,
    door: input.door,
    ...(input.url ? { url: input.url } : {}),
    ...(input.path ? { path: input.path } : {}),
    ...(input.file?.filename ? { filename: input.file.filename } : {}),
    ...(input.file?.mimeType ? { mimeType: input.file.mimeType } : {}),
    ...(input.file?.buffer?.length
      ? { fileSha256: fileSha256Of(input.file.buffer) }
      : {}),
    ...(input.file?.sourceSha256
      ? { sourceSha256: input.file.sourceSha256.toLowerCase() }
      : {}),
    ...(input.degraded
      ? {
          degraded: {
            reason: input.degraded.reason,
            ...(input.degraded.failureClass
              ? { failureClass: input.degraded.failureClass }
              : {}),
            ...(input.degraded.agentUserId !== undefined
              ? { agentUserId: input.degraded.agentUserId }
              : {}),
            at: now,
          },
        }
      : {}),
    ...(input.file?.retainedUntilStructured
      ? { retainedUntilStructured: true as const }
      : {}),
    ...(input.planKey ? { planKeys: [input.planKey] } : {}),
    ...(input.sourceMessageId
      ? { sourceMessageId: input.sourceMessageId }
      : {}),
    ...(input.externalRef ? { externalRef: input.externalRef } : {}),
    ...(input.pending ? { pending: input.pending } : {}),
  };
  const title = deriveTitle(input);
  const { [INTAKE_SOURCE_METADATA_KEY]: _ignored, ...extraMetadata } =
    input.extraMetadata ?? {};

  if (keepBytes) {
    const staged = await stageSourceBlob({
      database,
      userId,
      buffer: input.file!.buffer,
      mimeType: input.file!.mimeType,
      filename: input.file!.filename ?? title,
      workspaceId: input.workspaceId ?? null,
      keyScope: `intake-${contentHash.slice(0, 16)}`,
      ...(input.file!.extractedText
        ? { extractedText: input.file!.extractedText }
        : {}),
      ...(input.file!.extractedTextTruncated
        ? { extractedTextTruncated: true }
        : {}),
      metadata: { ...extraMetadata, [INTAKE_SOURCE_METADATA_KEY]: sourceMeta },
    });
    return {
      documentId: staged.documentId,
      contentHash,
      deduplicated: false,
      degraded: Boolean(input.degraded),
      blob: staged,
    };
  }

  // The ONE create door: fresh-key upload + row + v1 checkpoint.
  const { id: documentId } = await createDocumentWithContent(
    database,
    eventRepository,
    {
      ownerUserId: userId,
      workspaceId: input.workspaceId ?? null,
      title,
      type: "markdown",
      content: body as string,
      mimeType: "text/markdown",
      metadata: { ...extraMetadata, [INTAKE_SOURCE_METADATA_KEY]: sourceMeta },
      provenance: { createdByKind: "human" },
      // The raw a re-structure replays: kept byte for byte (no one-title drop).
      verbatim: true,
    }
  );
  return {
    documentId,
    contentHash,
    deduplicated: false,
    degraded: Boolean(input.degraded),
  };
}

/**
 * Mark an intake source ALREADY stored as "structuring did not run", so the
 * degraded-capture sweep organises it later. `stageIntakeSource` only ever
 * CLEARS the marker on a reused row; a door that stored the words first (the
 * person's Tab in the palette, `submitPersonCapture`) and then saw structuring
 * fail marks it here. Keeps an existing marker (the first reason stands).
 *
 * Returns `false` when the row was not marked (already marked, or the write
 * failed, which is logged): the words are
 * still stored, they just wait for a person's "Structure again" instead of the
 * sweep. Never throws.
 */
export async function markIntakeSourceDegraded(args: {
  database: typeof DbType;
  userId: string;
  documentId: string;
  degraded: IntakeDegradedMarker;
}): Promise<boolean> {
  const { database, userId, documentId } = args;
  try {
    const marker: Record<string, unknown> = {
      reason: args.degraded.reason,
      ...(args.degraded.failureClass
        ? { failureClass: args.degraded.failureClass }
        : {}),
      ...(args.degraded.agentUserId !== undefined
        ? { agentUserId: args.degraded.agentUserId }
        : {}),
      at: new Date().toISOString(),
    };
    // One key, set in place (as the sweep records its attempts): the structure
    // call may have just rewritten this row, which a whole-metadata write would
    // race. Bookkeeping on the source, so nothing is owed for it.
    const marked = await database
      .update(documentsTable)
      .set({
        metadata: drizzleSql`jsonb_set(${documentsTable.metadata}, ${`{${INTAKE_SOURCE_METADATA_KEY},degraded}`}::text[], ${JSON.stringify(marker)}::jsonb, true)`,
      })
      .where(
        and(
          eq(documentsTable.id, documentId),
          eq(documentsTable.userId, userId),
          isNull(documentsTable.deletedAt),
          drizzleSql`${documentsTable.metadata} ? ${INTAKE_SOURCE_METADATA_KEY}`,
          // The first reason stands.
          drizzleSql`${documentsTable.metadata} #> ${`{${INTAKE_SOURCE_METADATA_KEY},degraded}`}::text[] is null`
        )
      )
      .returning({ id: documentsTable.id });
    if (marked.length === 0) return false;
    return true;
  } catch (err) {
    logger.error(
      { err, userId, documentId },
      "intake source could not be marked degraded (the words are stored; the sweep will not see them)"
    );
    return false;
  }
}
