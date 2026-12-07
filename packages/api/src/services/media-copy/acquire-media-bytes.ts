/**
 * THE byte layer of the one door for outside media (design "one door for
 * outside media", pod document a16285af): the ONLY place a remote fetch and a
 * store meet. `hold-external-media.ts` is its one caller in this PR; the
 * `external-media-one-door` tripwire fails any other file that references
 * both a fetcher and a store (the Library and cover copies are its ratchet
 * baseline until they move here, PR 3).
 *
 *   guarded fetch  → by kind: an image through `fetchExternalImage` (bytes
 *                    sniffed, decoder bounds), a video through
 *                    `fetchExternalVideoToSink` (sniffed head, streamed
 *                    straight into storage), anything else through
 *                    `fetchGuardedBytes` (the served type must match a
 *                    declared one and be a type the store accepts). Every
 *                    hop is SSRF-guarded and, under `httpsOnly`, https.
 *   retry          → a transient refusal (5xx, timeout, "later", a dropped
 *                    socket) is tried twice more in the same call, with a
 *                    short backoff; a permanent one never.
 *   policy         → the kinds, mimes and byte ceiling the caller allows
 *                    (ONE table of ceilings: `MEDIA_KIND_MAX_BYTES`).
 *   sha256         → the per-person bytes ledger (`intakeSource.fileSha256`).
 *   ledger reuse   → a live `file` of the same person already holding the
 *                    same bytes and type is REUSED: nothing is stored.
 *   store          → a `documents` row stamped with the sha (a file to be
 *                    minted by the governed create), or a STAGED source blob
 *                    (bytes kept as provenance of an existing entity).
 *
 * Never throws: every refusal is a typed reason from the shared vocabulary
 * (`@synap-core/types/capability-media`). Never logs a URL: the caller logs
 * the host only (a signed URL's credential lives in its query).
 */

import { randomUUID } from "node:crypto";
import { safePublicFetch, type SafePublicFetchInit } from "@synap/shared-utils";
import {
  db as defaultDb,
  eventRepository,
  EntityBodyService,
} from "@synap/database";
import {
  MEDIA_KIND_MAX_BYTES,
  RETRIED_FETCH_FAILURES,
  baseMimeType,
  mediaKindOfMime,
  type MediaIntakeFailure,
  type MediaKind,
} from "@synap-core/types/capability-media";
import {
  fetchGuardedBytes,
  type GuardedFetchDeps,
  type RemoteFetchFailure,
} from "./remote-fetch.js";
import { fetchExternalImage } from "./fetch-image.js";
import {
  fetchExternalVideoToSink,
  libraryMediaVideoMaxBytes,
} from "./fetch-video.js";
import { isStorageUnconfigured } from "./copy-entity-media.js";
import {
  isAllowedMimeType,
  storeDocumentFromBuffer,
  type StoredDocument,
} from "../../routers/file-upload.js";
import {
  SOURCE_BLOB_MAX_BYTES,
  stageSourceBlob,
  type StagedSourceBlob,
} from "../../utils/store-entity-source-blob.js";
import {
  fileSha256Of,
  findHeldFileBySha256,
} from "../intake/known-source-hashes.js";

// Coverage floor: every reason the guarded download can give is a word of
// the door's vocabulary — a new one stops the build until it is named there.
type _RemoteFetchInVocabulary = RemoteFetchFailure extends MediaIntakeFailure
  ? true
  : never;
const _remoteFetchInVocabulary: _RemoteFetchInVocabulary = true;
void _remoteFetchInVocabulary;

/** One piece of outside media handed to the door: a URL, or bytes in hand. */
export type MediaSource =
  | {
      url: string;
      kind?: MediaKind;
      /** The type the caller declares: the served type must agree. */
      mime?: string;
      name?: string;
      role?: string;
    }
  | {
      bytes: Buffer;
      mime: string;
      name: string;
      kind?: MediaKind;
      role?: string;
    };

/** A non-image, non-video download's whole budget (headers + body). */
const FETCH_TIMEOUT_MS = 30_000;
/** Backoff before the 2nd and 3rd attempt of a transient refusal. */
const RETRY_BACKOFF_MS = [250, 750] as const;

/**
 * The byte ceiling of a kind: THE table (`MEDIA_KIND_MAX_BYTES`); a video's
 * is also bounded by the operator's video cap
 * (`SYNAP_LIBRARY_MEDIA_VIDEO_MAX_BYTES`), which can only lower it.
 */
export function mediaKindCeiling(kind: MediaKind): number {
  return kind === "video"
    ? Math.min(MEDIA_KIND_MAX_BYTES.video, libraryMediaVideoMaxBytes())
    : MEDIA_KIND_MAX_BYTES[kind];
}

/** The storage seams of the byte layer (default: the real doors). */
export interface AcquireStoreDeps {
  /** Store buffered bytes as a `documents` row (no entity). */
  storeBuffer: typeof storeDocumentFromBuffer;
  /** Stage bytes as a source blob (a `documents` row, no entity). */
  stageSource: (
    input: Omit<Parameters<typeof stageSourceBlob>[0], "database">
  ) => Promise<StagedSourceBlob>;
  /** Stream an object into storage; `checksum` is `sha256:<hex>`. */
  uploadStream: (
    key: string,
    body: AsyncIterable<Uint8Array>,
    contentType: string
  ) => Promise<{ size: number; checksum: string }>;
  /** Adopt a streamed object as a `documents` row. */
  adoptStoredObject: (args: {
    userId: string;
    workspaceId: string;
    storageKey: string;
    size: number;
    mimeType: string;
    filename: string;
    title?: string;
    agentUserId?: string;
    metadata: Record<string, unknown>;
  }) => Promise<StoredDocument>;
  removeObject: (key: string) => Promise<void>;
  /** The ledger: a live file of this person holding these bytes. */
  findHeldFile: (args: {
    userId: string;
    fileSha256: string;
    mimeType: string;
  }) => Promise<{ fileEntityId: string; documentId: string } | null>;
}

export interface AcquireDeps {
  database?: typeof defaultDb;
  /** The socket (default: the pinned `safePublicFetch`, https-only on demand). */
  fetch?: GuardedFetchDeps["fetch"];
  validate?: GuardedFetchDeps["validate"];
  store?: Partial<AcquireStoreDeps>;
  sleep?: (ms: number) => Promise<void>;
}

/** Every storage seam, defaulted to the real door. */
export function resolveStoreDeps(deps: AcquireDeps): AcquireStoreDeps {
  const database = deps.database ?? defaultDb;
  return {
    storeBuffer: deps.store?.storeBuffer ?? storeDocumentFromBuffer,
    stageSource:
      deps.store?.stageSource ??
      ((input) => stageSourceBlob({ database, ...input })),
    uploadStream:
      deps.store?.uploadStream ??
      (async (key, body, contentType) => {
        const { storage } = await import("@synap/storage");
        const meta = await storage.uploadStream(key, body, { contentType });
        return { size: meta.size, checksum: meta.checksum };
      }),
    adoptStoredObject:
      deps.store?.adoptStoredObject ??
      (async (a) => {
        const result = await new EntityBodyService(
          database,
          eventRepository
        ).setBody({
          entityId: randomUUID(),
          userId: a.userId,
          workspaceId: a.workspaceId,
          title: a.title,
          storedObject: {
            storageKey: a.storageKey,
            size: a.size,
            mimeType: a.mimeType,
            filename: a.filename,
            metadata: a.metadata,
          },
          provenance: a.agentUserId
            ? { createdByKind: "ai_agent", createdByUserId: a.agentUserId }
            : { createdByKind: "human", createdByUserId: a.userId },
        });
        const documentId = result.documentId as string;
        return {
          documentId,
          storageKey: a.storageKey,
          storageUrl: (result.storageUrl as string | undefined) ?? "",
          size: a.size,
          document: { id: documentId, storageKey: a.storageKey },
        };
      }),
    removeObject:
      deps.store?.removeObject ??
      (async (key) => {
        const { storage } = await import("@synap/storage");
        await storage.delete(key);
      }),
    findHeldFile:
      deps.store?.findHeldFile ??
      ((a) => findHeldFileBySha256({ database, ...a })),
  };
}

/** The one fetch the door makes: the pinned door, https on every hop. */
function httpsOnlyFetch(
  url: string,
  init?: SafePublicFetchInit,
  maxRedirects?: number
): Promise<Response> {
  return safePublicFetch(url, init, maxRedirects, { httpsOnly: true });
}

/** A file name: the caller's, else the URL's last path segment, else "download". */
export function mediaFilename(name: string | undefined, url?: string): string {
  const clean = (s: string) => s.replace(/[\\/\0]/g, "").trim();
  if (name && clean(name)) return clean(name);
  if (url) {
    try {
      const last = new URL(url).pathname.split("/").filter(Boolean).pop() ?? "";
      let decoded = last;
      try {
        decoded = decodeURIComponent(last);
      } catch {
        // a malformed escape: keep the raw segment
      }
      if (clean(decoded)) return clean(decoded);
    } catch {
      // not a URL
    }
  }
  return "download";
}

type Fetched =
  | { ok: true; bytes: Buffer; mime: string; kind: MediaKind }
  | { ok: false; reason: MediaIntakeFailure };

/**
 * The served-vs-declared type rule (moved here from the deleted
 * `services/files/fetch-url-file.ts`): a server that names no real type
 * (absent, or the generic octet-stream) leaves the declared one; a server
 * that names one must agree with a declared one; the result must be a type
 * the store accepts.
 */
function judgeServedType(
  served: string | null,
  declared: string | null
): { ok: true; mime: string } | { ok: false; reason: MediaIntakeFailure } {
  const generic = !served || served === "application/octet-stream";
  if (declared && !generic && served !== declared) {
    return { ok: false, reason: "type_mismatch" };
  }
  const mime = generic ? declared : served;
  if (!mime || !isAllowedMimeType(mime)) {
    return { ok: false, reason: "type_not_allowed" };
  }
  return { ok: true, mime };
}

/**
 * ONE guarded, buffered download, by kind. No kind (a caller that does not
 * know what the URL is) reads it as any file and takes the kind of the type
 * it turns out to be. Never throws.
 */
export async function fetchMediaBytes(
  url: string,
  opts: {
    kind?: MediaKind;
    declaredMime?: string;
    maxBytes: number;
    httpsOnly: boolean;
    fetch?: GuardedFetchDeps["fetch"];
    validate?: GuardedFetchDeps["validate"];
  }
): Promise<Fetched> {
  const fetch = opts.fetch ?? (opts.httpsOnly ? httpsOnlyFetch : undefined);
  const declared = baseMimeType(opts.declaredMime);
  if (opts.kind === "image") {
    const got = await fetchExternalImage(url, {
      fetch,
      validate: opts.validate,
      maxBytes: opts.maxBytes,
    });
    if (!got.ok) return got;
    if (declared && declared !== got.mime) {
      return { ok: false, reason: "type_mismatch" };
    }
    return { ok: true, bytes: got.bytes, mime: got.mime, kind: "image" };
  }
  if (opts.kind === "video") {
    const got = await fetchExternalVideoToSink(
      url,
      async (body) => {
        const chunks: Uint8Array[] = [];
        for await (const c of body) chunks.push(c);
        return Buffer.concat(chunks);
      },
      { fetch, validate: opts.validate, maxBytes: opts.maxBytes }
    );
    if (!got.ok) return { ok: false, reason: got.reason };
    if (declared && declared !== got.mime) {
      return { ok: false, reason: "type_mismatch" };
    }
    return { ok: true, bytes: got.stored, mime: got.mime, kind: "video" };
  }
  const got = await fetchGuardedBytes(url, {
    maxBytes: opts.maxBytes,
    timeoutMs: FETCH_TIMEOUT_MS,
    accept: declared ?? "*/*",
    fetch,
    validate: opts.validate,
  });
  if (!got.ok) return got;
  const judged = judgeServedType(baseMimeType(got.contentType), declared);
  if (!judged.ok) return judged;
  const kind = mediaKindOfMime(judged.mime);
  if (opts.kind && kind !== opts.kind) {
    return { ok: false, reason: "type_mismatch" };
  }
  return { ok: true, bytes: got.bytes, mime: judged.mime, kind };
}

/** Run `attempt`, again up to twice for a transient refusal. */
async function withRetries<T extends { ok: boolean; reason?: string }>(
  attempt: () => Promise<T>,
  sleep: (ms: number) => Promise<void>
): Promise<{ result: T; attempts: number }> {
  let result = await attempt();
  let attempts = 1;
  for (const backoff of RETRY_BACKOFF_MS) {
    if (
      result.ok ||
      !(RETRIED_FETCH_FAILURES as readonly string[]).includes(
        result.reason ?? ""
      )
    ) {
      break;
    }
    await sleep(backoff);
    result = await attempt();
    attempts++;
  }
  return { result, attempts };
}

export interface AcquireMediaInput {
  source: MediaSource;
  /** The kinds this call accepts. */
  kinds: readonly MediaKind[];
  /** The types it accepts (narrows only). */
  mimes?: readonly string[];
  /** Narrows the kind's ceiling, never widens it. */
  maxBytes?: number;
  httpsOnly: boolean;
  /** A new pod file (with ledger reuse), or provenance of an existing entity. */
  as:
    | { kind: "file"; reuse: boolean; title?: string }
    | { kind: "source-of"; entityId: string };
  owner: { userId: string; agentUserId?: string; workspaceId: string };
}

interface AcquiredFacts {
  kind: MediaKind;
  mime: string;
  bytes: number;
  sha256: string;
  filename: string;
  attempts: number;
}

export type AcquireResult =
  | ({
      ok: true;
      outcome: "reused";
      fileEntityId: string;
      documentId: string;
    } & AcquiredFacts)
  | ({ ok: true; outcome: "stored"; document: StoredDocument } & AcquiredFacts)
  | ({ ok: true; outcome: "staged"; staged: StagedSourceBlob } & AcquiredFacts)
  | {
      ok: false;
      reason: MediaIntakeFailure;
      attempts: number;
      cause?: unknown;
    };

/** The kind/type/size policy, applied to what the bytes turned out to be. */
function policyRefusal(
  input: AcquireMediaInput,
  kind: MediaKind,
  mime: string,
  size: number
): MediaIntakeFailure | null {
  if (!input.kinds.includes(kind)) return "type_not_allowed";
  if (input.mimes && !input.mimes.includes(mime)) return "type_not_allowed";
  if (!isAllowedMimeType(mime)) return "type_not_allowed";
  if (size === 0) return "empty";
  const cap = Math.min(mediaKindCeiling(kind), input.maxBytes ?? Infinity);
  if (size > cap) return "too_large";
  return null;
}

/**
 * The byte cap a download of `kind` may read. A download of a kind not known
 * before the bytes arrive is BUFFERED, so it reads at most the largest
 * buffered ceiling (never the video one: a video is streamed only when the
 * caller says it is one).
 */
function downloadCap(input: AcquireMediaInput, kind?: MediaKind): number {
  const buffered = input.kinds.filter((k) => k !== "video");
  const kinds = kind ? [kind] : buffered.length ? buffered : input.kinds;
  const ceiling = Math.max(...kinds.map(mediaKindCeiling));
  return Math.min(
    kind ? ceiling : Math.min(ceiling, MEDIA_KIND_MAX_BYTES.image),
    input.maxBytes ?? Infinity
  );
}

/**
 * What a URL source is before a byte is read: the kind it names, else the
 * kind of the type it declares, else the only kind the call accepts.
 */
function expectedKind(
  src: Extract<MediaSource, { url: string }>,
  kinds: readonly MediaKind[]
): MediaKind | undefined {
  if (src.kind) return src.kind;
  const declared = baseMimeType(src.mime);
  if (declared) return mediaKindOfMime(declared);
  return kinds.length === 1 ? kinds[0] : undefined;
}

/**
 * One source → bytes held by the pod (stored, staged or reused). The caller
 * (`holdExternalMedia`) has already checked the URL's scheme and host. Never
 * throws: a store that throws is `store_failed` (or `store_unavailable` when
 * the pod has no usable storage), with its cause for the caller's log.
 */
export async function acquireMediaBytes(
  asked: AcquireMediaInput,
  deps: AcquireDeps = {}
): Promise<AcquireResult> {
  // A staged source blob is held in memory and capped by its own door.
  const input: AcquireMediaInput =
    asked.as.kind === "source-of"
      ? {
          ...asked,
          maxBytes: Math.min(asked.maxBytes ?? Infinity, SOURCE_BLOB_MAX_BYTES),
        }
      : asked;
  const store = resolveStoreDeps(deps);
  const sleep =
    deps.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
  const src = input.source;
  const storeFailure = (err: unknown, attempts: number): AcquireResult => ({
    ok: false,
    reason: isStorageUnconfigured(err) ? "store_unavailable" : "store_failed",
    attempts,
    cause: err,
  });

  const urlKind = "url" in src ? expectedKind(src, input.kinds) : undefined;
  // A video for a new file streams straight into storage: never buffered.
  if ("url" in src && urlKind === "video" && input.as.kind === "file") {
    return acquireStreamedVideo(input, src, store, deps, sleep);
  }

  let bytes: Buffer;
  let mime: string;
  let kind: MediaKind;
  let attempts = 1;
  if ("url" in src) {
    const { result, attempts: n } = await withRetries(
      () =>
        fetchMediaBytes(src.url, {
          kind: urlKind,
          declaredMime: src.mime,
          maxBytes: downloadCap(input, urlKind),
          httpsOnly: input.httpsOnly,
          fetch: deps.fetch,
          validate: deps.validate,
        }),
      sleep
    );
    attempts = n;
    if (!result.ok) return { ok: false, reason: result.reason, attempts };
    ({ bytes, mime, kind } = result);
  } else {
    bytes = src.bytes;
    mime = baseMimeType(src.mime) ?? "";
    kind = src.kind ?? mediaKindOfMime(mime);
  }
  const refused = policyRefusal(input, kind, mime, bytes.length);
  if (refused) return { ok: false, reason: refused, attempts };

  const facts: AcquiredFacts = {
    kind,
    mime,
    bytes: bytes.length,
    sha256: fileSha256Of(bytes),
    filename: mediaFilename(src.name, "url" in src ? src.url : undefined),
    attempts,
  };
  const ledger = { intakeSource: { fileSha256: facts.sha256 } };
  try {
    if (input.as.kind === "source-of") {
      const staged = await store.stageSource({
        userId: input.owner.userId,
        buffer: bytes,
        mimeType: mime,
        filename: facts.filename,
        workspaceId: input.owner.workspaceId,
        keyScope: input.as.entityId,
        metadata: ledger,
      });
      return { ok: true, outcome: "staged", staged, ...facts };
    }
    if (input.as.reuse) {
      const held = await store.findHeldFile({
        userId: input.owner.userId,
        fileSha256: facts.sha256,
        mimeType: mime,
      });
      if (held) return { ok: true, outcome: "reused", ...held, ...facts };
    }
    const document = await store.storeBuffer({
      userId: input.owner.userId,
      workspaceId: input.owner.workspaceId,
      buffer: bytes,
      mimeType: mime,
      filename: facts.filename,
      ...(input.as.title ? { title: input.as.title } : {}),
      ...(input.owner.agentUserId
        ? { actorAgentUserId: input.owner.agentUserId }
        : {}),
      metadata: ledger,
    });
    return { ok: true, outcome: "stored", document, ...facts };
  } catch (err) {
    return storeFailure(err, attempts);
  }
}

const STORAGE_SHA256 = /^sha256:([0-9a-f]{64})$/;

/** A video for a new file: guarded, sniffed, streamed into storage, adopted. */
async function acquireStreamedVideo(
  input: AcquireMediaInput,
  src: Extract<MediaSource, { url: string }>,
  store: AcquireStoreDeps,
  deps: AcquireDeps,
  sleep: (ms: number) => Promise<void>
): Promise<AcquireResult> {
  const asFile = input.as as Extract<AcquireMediaInput["as"], { kind: "file" }>;
  const filename = mediaFilename(src.name, src.url);
  let key = "";
  const { result: got, attempts } = await withRetries(
    () =>
      fetchExternalVideoToSink(
        src.url,
        async (body, mime) => {
          key = `files/${input.owner.workspaceId}/${randomUUID()}/${filename}`;
          return store.uploadStream(key, body, mime);
        },
        {
          fetch: deps.fetch ?? (input.httpsOnly ? httpsOnlyFetch : undefined),
          validate: deps.validate,
          maxBytes: downloadCap(input, "video"),
        }
      ),
    sleep
  );
  if (!got.ok) {
    if (got.reason === "store_failed") {
      return {
        ok: false,
        reason: isStorageUnconfigured(got.cause)
          ? "store_unavailable"
          : "store_failed",
        attempts,
        cause: got.cause,
      };
    }
    return { ok: false, reason: got.reason, attempts };
  }
  const discard = () => store.removeObject(key).catch(() => undefined);
  const declared = baseMimeType(src.mime);
  if (declared && declared !== got.mime) {
    await discard();
    return { ok: false, reason: "type_mismatch", attempts };
  }
  const refused = policyRefusal(input, "video", got.mime, got.bytes);
  if (refused) {
    await discard();
    return { ok: false, reason: refused, attempts };
  }
  const sha = STORAGE_SHA256.exec(got.stored.checksum)?.[1];
  if (!sha) {
    await discard();
    return {
      ok: false,
      reason: "store_failed",
      attempts,
      cause: new Error("storage returned no sha256 checksum for the video"),
    };
  }
  const facts: AcquiredFacts = {
    kind: "video",
    mime: got.mime,
    bytes: got.bytes,
    sha256: sha,
    filename,
    attempts,
  };
  try {
    if (asFile.reuse) {
      const held = await store.findHeldFile({
        userId: input.owner.userId,
        fileSha256: sha,
        mimeType: got.mime,
      });
      if (held) {
        await discard();
        return { ok: true, outcome: "reused", ...held, ...facts };
      }
    }
    const document = await store.adoptStoredObject({
      userId: input.owner.userId,
      workspaceId: input.owner.workspaceId,
      storageKey: key,
      size: got.bytes,
      mimeType: got.mime,
      filename,
      ...(asFile.title ? { title: asFile.title } : {}),
      ...(input.owner.agentUserId
        ? { agentUserId: input.owner.agentUserId }
        : {}),
      metadata: { intakeSource: { fileSha256: sha } },
    });
    return { ok: true, outcome: "stored", document, ...facts };
  } catch (err) {
    await discard();
    return {
      ok: false,
      reason: isStorageUnconfigured(err) ? "store_unavailable" : "store_failed",
      attempts,
      cause: err,
    };
  }
}
