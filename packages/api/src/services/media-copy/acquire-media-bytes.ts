/**
 * THE byte layer of the one door for outside media (design "one door for
 * outside media", pod document a16285af): the ONLY place a remote fetch and a
 * store meet. Its callers: the door (`hold-external-media.ts`, a new pod file
 * or provenance of an entity) and the two media COPIES, whose records stay
 * their own (`as: copy`): the Library item copy (`copy-library-item-media.ts`)
 * and the entity cover copy (`copy-entity-media.ts`, a cache of a property,
 * not a file). The `external-media-one-door` tripwire fails any other file
 * that references both a fetcher and a store.
 *
 *   guarded fetch  → every hop SSRF-guarded (`safePublicFetch`), https under
 *                    `httpsOnly`, and the declared hosts checked on EVERY hop
 *                    (a redirect off the list is `blocked_host`). A video
 *                    for a new file streams straight into storage
 *                    (`fetchExternalVideoToSink`, sniffed head); everything
 *                    else is buffered (`fetchGuardedBytes`).
 *   one sniff rule → a URL's bytes that claim (or turn out) to be an image or
 *                    a video are SNIFFED: the bytes decide the type. An image
 *                    or video the sniffer cannot confirm is refused, unless
 *                    the call accepts any inert type (a connector's
 *                    attachments), which keeps the served type.
 *   retry          → a transient refusal (5xx, timeout, "later", a dropped
 *                    socket) is tried twice more in the same call, with a
 *                    short backoff; a permanent one never.
 *   deadline       → a call's `deadlineAt` bounds every attempt (each
 *                    timeout is cut to what is left) and every retry (none
 *                    starts past it): `timeout` when it runs out.
 *   policy         → kinds, type patterns (`image/*`), the accepted types
 *                    (the store's allow-list, or any inert type) and the
 *                    bytes: THE per-type table (C4,
 *                    `maxUploadBytesForMimeType`), buffered bytes also under
 *                    the buffered bound, narrowed by the call's `maxBytes`.
 *   sha256         → the door's own bytes ledger (`metadata.heldMedia`,
 *                    `heldMediaMetadata`: never `intakeSource`, which means
 *                    "a run's capture" to the pod).
 *   ledger reuse   → a live `file` of the same person, in the same space,
 *                    already holding the same bytes and type is REUSED:
 *                    nothing is stored. A copy that asks for reuse reads the
 *                    copies' own ledger instead (`intakeSource.fileSha256`,
 *                    `findStoredDocumentBySha256`).
 *   store          → a `documents` row stamped with the sha (a file to be
 *                    minted by the governed create), a STAGED source blob
 *                    (bytes kept as provenance of an existing entity: no
 *                    ledger stamp, it is never reused, and the discard of a
 *                    refused attach must find nothing that keeps it), or a
 *                    media COPY (`system` provenance, marked with the
 *                    caller's own metadata, never a file entity).
 *
 * Never throws: every refusal is a typed reason from the shared vocabulary
 * (`@synap-core/types/capability-media`). Never logs a URL: the caller logs
 * the host only (a signed URL's credential lives in its query).
 */

import { randomUUID } from "node:crypto";
import {
  safePublicFetch,
  type SafePublicFetchDeps,
  type SafePublicFetchInit,
} from "@synap/shared-utils";
import {
  db as defaultDb,
  eventRepository,
  EntityBodyService,
} from "@synap/database";
import {
  FILE_BUFFERED_MAX_BYTES,
  RETRIED_FETCH_FAILURES,
  baseMimeType,
  maxUploadBytesForMimeType,
  mediaHostAllowed,
  mediaKindOfMime,
  mimeMatches,
  type MediaIntakeFailure,
  type MediaKind,
} from "@synap-core/types/capability-media";
import {
  fetchGuardedBytes,
  type GuardedFetchDeps,
  type RemoteFetchFailure,
} from "./remote-fetch.js";
import { exceedsImageBounds } from "./fetch-image.js";
import {
  fetchExternalVideoToSink,
  VIDEO_HEADERS_TIMEOUT_MS,
  VIDEO_TOTAL_TIMEOUT_MS,
} from "./fetch-video.js";
import { sniffImageSize, sniffImageType } from "./image-sniff.js";
import { sniffVideoType, VIDEO_SNIFF_HEAD_BYTES } from "./video-sniff.js";
import { isStorageUnconfigured } from "./storage-unavailable.js";
import { isActiveMimeType } from "@synap/storage/active-types";
import {
  isAllowedMimeType,
  mimeTypeNotAllowedMessage,
  storeDocumentFromBuffer,
  type StoredDocument,
} from "../../routers/file-upload.js";
// Type-only: the staging door is loaded when a call stages (below), so the
// byte layer's static graph never pulls the permission check and, through it,
// `@synap/jobs` (its crons) into every module that imports a copy.
import type {
  stageSourceBlob,
  StagedSourceBlob,
} from "../../utils/store-entity-source-blob.js";
import {
  fileSha256Of,
  findHeldFileBySha256,
  findStoredDocumentBySha256,
  heldMediaMetadata,
} from "../intake/known-source-hashes.js";
import { filenameFor } from "./media-copy-documents.js";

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

/**
 * Which types a call accepts. `store-allowed` (default): the store's
 * allow-list (`isAllowedMimeType`); a declared type is a CLAIM the served
 * and sniffed types must agree with. `any-inert`: any type except one a
 * browser can run (`isActiveMimeType`, THE list in
 * `@synap/storage/active-types`: a connector's attachments keep their old
 * permissiveness, founder-overridable decision of this PR); a declared type
 * (a provider's `image/jpg` for an `image/jpeg`) is only a HINT: the served
 * type, and for an image or a video its bytes, decide; a file with no type
 * at all is kept as `application/octet-stream`.
 */
export type AcceptTypes = "store-allowed" | "any-inert";

/** A buffered download's whole budget (headers + body). */
const FETCH_TIMEOUT_MS = 30_000;
/** Backoff before the 2nd and 3rd attempt of a transient refusal. */
const RETRY_BACKOFF_MS = [250, 750] as const;

/** The storage seams of the byte layer (default: the real doors). */
interface AcquireStoreDeps {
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
    workspaceId: string | null;
    storageKey: string;
    size: number;
    mimeType: string;
    filename: string;
    title?: string;
    agentUserId?: string;
    /** A media copy: the pod stored it in the background (`system`). */
    storedBySystem?: boolean;
    metadata: Record<string, unknown>;
  }) => Promise<StoredDocument>;
  removeObject: (key: string) => Promise<void>;
  /** The ledger: a live file of this person holding these bytes. */
  findHeldFile: (args: {
    userId: string;
    /** Only a file of THIS space is reused (`findHeldFileBySha256`). */
    workspaceId: string;
    fileSha256: string;
    mimeType: string;
  }) => Promise<{ fileEntityId: string; documentId: string } | null>;
  /** The copies' ledger: a document of this person holding these bytes. */
  findStoredDocument: (args: {
    userId: string;
    fileSha256: string;
    mimeType: string;
  }) => Promise<{ documentId: string } | null>;
}

export interface AcquireDeps {
  database?: typeof defaultDb;
  /**
   * The pinned socket (default `safePublicFetch`). The door always calls it
   * with its own deps (`httpsOnly`, `isAllowedHost`), so a stub sees what the
   * door asked the real one to enforce.
   */
  fetch?: (
    url: string,
    init?: SafePublicFetchInit,
    maxRedirects?: number,
    deps?: SafePublicFetchDeps
  ) => Promise<Response>;
  validate?: GuardedFetchDeps["validate"];
  store?: Partial<AcquireStoreDeps>;
  sleep?: (ms: number) => Promise<void>;
  /** The clock a deadline is read against (default `Date.now`). */
  now?: () => number;
}

/** Every storage seam, defaulted to the real door. */
function resolveStoreDeps(deps: AcquireDeps): AcquireStoreDeps {
  const database = deps.database ?? defaultDb;
  return {
    storeBuffer: deps.store?.storeBuffer ?? storeDocumentFromBuffer,
    stageSource:
      deps.store?.stageSource ??
      (async (input) => {
        const { stageSourceBlob: stage } =
          await import("../../utils/store-entity-source-blob.js");
        return stage({ database, ...input });
      }),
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
            : a.storedBySystem
              ? { createdByKind: "system", createdByUserId: a.userId }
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
    findStoredDocument:
      deps.store?.findStoredDocument ??
      ((a) => findStoredDocumentBySha256({ database, ...a })),
  };
}

/**
 * The guarded socket of one call: the pinned door with `httpsOnly` and, when
 * the call names hosts, `isAllowedHost` on EVERY hop. `hostRefused()` says
 * whether a refusal came from the host list (so `blocked` reads
 * `blocked_host`): a typed flag set by the check itself, never a message
 * match.
 */
function guardedSocket(
  input: Pick<AcquireMediaInput, "httpsOnly" | "hosts">,
  deps: AcquireDeps
): { fetch: GuardedFetchDeps["fetch"]; hostRefused: () => boolean } {
  let refused = false;
  const hosts = input.hosts;
  const pinned = deps.fetch ?? safePublicFetch;
  const socketDeps: SafePublicFetchDeps = {
    ...(input.httpsOnly ? { httpsOnly: true } : {}),
    ...(hosts
      ? {
          isAllowedHost: (hostname: string) => {
            const ok = mediaHostAllowed(hostname, hosts);
            if (!ok) refused = true;
            return ok;
          },
        }
      : {}),
  };
  return {
    fetch: (url, init, maxRedirects) =>
      pinned(url, init, maxRedirects, socketDeps),
    hostRefused: () => refused,
  };
}

/** A file name: the caller's, else the URL's last path segment, else "download". */
function mediaFilename(name: string | undefined, url?: string): string {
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

/** A refusal, with the door's own words when it has more to say than the reason. */
interface Refusal {
  reason: MediaIntakeFailure;
  /** Never a URL: the types involved only. */
  message?: string;
}

/** THE refusal of a type the call does not accept (`mimeTypeNotAllowedMessage`). */
const typeNotAllowed = (mime: string): Refusal => ({
  reason: "type_not_allowed",
  message: mimeTypeNotAllowedMessage(mime),
});

/** The bytes (or the served type) are not the type the caller declared. */
const notDeclared = (
  what: "the URL serves" | "the bytes are",
  actual: string,
  declared: string
): Refusal => ({
  reason: "type_mismatch",
  message: `${what} ${actual}, not the declared ${declared}`,
});

type Judged =
  | { ok: true; mime: string; kind: MediaKind; size: ImageSize | null }
  | ({ ok: false } & Refusal);

type ImageSize = { width: number; height: number };

/** An image's pixel size, when its bytes prove a type the sniffer reads. */
function imageSizeOf(bytes: Buffer, mime: string): ImageSize | null {
  const image = sniffImageType(bytes.subarray(0, VIDEO_SNIFF_HEAD_BYTES));
  return image && image === mime ? sniffImageSize(bytes, image) : null;
}

const isMediaType = (mime: string | null): mime is string =>
  !!mime && (mime.startsWith("image/") || mime.startsWith("video/"));

/**
 * THE type rule of downloaded bytes: the served type against a declared one
 * (moved here from the deleted `services/files/fetch-url-file.ts`), then the
 * ONE sniff rule (an image or a video is what its bytes prove), then the
 * accepted types.
 */
function judgeDownloaded(
  bytes: Buffer,
  served: string | null,
  declared: string | null,
  accept: AcceptTypes
): Judged {
  const hint = accept === "any-inert";
  const generic = !served || served === "application/octet-stream";
  if (declared && served && !generic && served !== declared && !hint) {
    return { ok: false, ...notDeclared("the URL serves", served, declared) };
  }
  let mime = generic ? declared : served;
  const head = bytes.subarray(0, VIDEO_SNIFF_HEAD_BYTES);
  const image = sniffImageType(head);
  const sniffed: string | null = image ?? sniffVideoType(head);
  if (isMediaType(mime)) {
    if (sniffed) {
      // The bytes decide; a caller that DECLARED another exact type is told
      // (a connector's declared type is a hint: the bytes win silently).
      if (declared && declared !== sniffed && !hint) {
        return {
          ok: false,
          ...notDeclared("the bytes are", sniffed, declared),
        };
      }
      mime = sniffed;
    } else if (!hint) {
      return {
        ok: false,
        reason: mime.startsWith("image/") ? "not_image" : "not_video",
      };
    }
  } else if (!mime && sniffed) {
    mime = sniffed;
  }
  if (!mime) {
    if (!hint) {
      return {
        ok: false,
        reason: "type_not_allowed",
        message:
          "the URL serves no content type; pass `mimeType` to say what the file is",
      };
    }
    mime = "application/octet-stream";
  }
  if (hint) {
    // THE runnable types (`@synap/storage/active-types`, the list the serve
    // path and its tripwire read): a document or a script/style type.
    if (isActiveMimeType(mime)) return { ok: false, ...typeNotAllowed(mime) };
  } else if (!isAllowedMimeType(mime)) {
    return { ok: false, ...typeNotAllowed(mime) };
  }
  const size = image && image === mime ? sniffImageSize(bytes, image) : null;
  // The decoder bounds of an image (a tiny header can claim a huge canvas).
  if (size && exceedsImageBounds(size)) {
    return { ok: false, reason: "too_large" };
  }
  return { ok: true, mime, kind: mediaKindOfMime(mime), size };
}

/**
 * Run `attempt`, again up to twice for a transient refusal, never starting
 * one past the call's deadline (`left`: the milliseconds that remain).
 */
async function withRetries<T extends { ok: boolean; reason?: string }>(
  attempt: () => Promise<T>,
  sleep: (ms: number) => Promise<void>,
  left: () => number
): Promise<{ result: T; attempts: number }> {
  let result = await attempt();
  let attempts = 1;
  for (const backoff of RETRY_BACKOFF_MS) {
    if (
      result.ok ||
      !(RETRIED_FETCH_FAILURES as readonly string[]).includes(
        result.reason ?? ""
      ) ||
      left() <= backoff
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
  /** The type patterns it accepts (`image/png`, `image/*`); narrows only. */
  mimes?: readonly string[];
  /** Narrows THE per-type ceiling, never widens it. */
  maxBytes?: number;
  /**
   * RAISES the buffered bound for this call (default
   * `FILE_BUFFERED_MAX_BYTES`): only a connector's attachments
   * (`CONNECTOR_BUFFERED_MAX_BYTES`), the PDF verbs' engine output and the
   * Library / cover image copies (`COPY_IMAGE_MAX_BYTES`) pass it (the door's
   * `MediaPolicy.bufferedMaxBytes`). A type's own smaller ceiling still holds.
   */
  bufferedMaxBytes?: number;
  httpsOnly: boolean;
  /** Host patterns every hop must match (`*.fal.media`). */
  hosts?: readonly string[];
  accept?: AcceptTypes;
  /**
   * A new pod file (with ledger reuse), provenance of an existing entity, or
   * a media COPY whose record is the caller's own.
   */
  as: AcquireFileAs | AcquireSourceOfAs | AcquireCopyAs;
  /**
   * Whose bytes. `workspaceId` null (pod-personal) is for a copy, or a file
   * stored owner-only (never reused); a source blob without a space is
   * refused `no_workspace`.
   */
  owner: { userId: string; agentUserId?: string; workspaceId: string | null };
  /** Epoch ms past which nothing is fetched or retried (`timeout`). */
  deadlineAt?: number;
}

export type AcquireFileAs = { kind: "file"; reuse: boolean; title?: string };
export type AcquireSourceOfAs = { kind: "source-of"; entityId: string };
/**
 * A media copy (the Library item copy, the entity cover copy): a `documents`
 * row stored by the pod in the background (`system` provenance), marked with
 * the caller's own `metadata` (given the bytes' sha256), named after the URL
 * with the sniffed type's extension (`filenameFor`). Never a file entity and
 * never the door's `heldMedia` ledger: its record stays the caller's.
 */
export type AcquireCopyAs = {
  kind: "copy";
  metadata: (sha256: string) => Record<string, unknown>;
  /** Reuse a document of this person already holding these bytes (`findStoredDocumentBySha256`). */
  reuse: boolean;
  title?: string;
};

interface AcquiredFacts {
  kind: MediaKind;
  mime: string;
  bytes: number;
  sha256: string;
  filename: string;
  attempts: number;
  /** An image's pixel size, when its bytes prove a type the sniffer reads. */
  width?: number;
  height?: number;
}

export type AcquireFailure = {
  ok: false;
  reason: MediaIntakeFailure;
  /** The door's own words (the types involved; never a URL). */
  message?: string;
  attempts: number;
  cause?: unknown;
};

export type AcquireResult =
  | ({
      ok: true;
      outcome: "reused";
      fileEntityId: string;
      documentId: string;
    } & AcquiredFacts)
  | ({ ok: true; outcome: "stored"; document: StoredDocument } & AcquiredFacts)
  | ({ ok: true; outcome: "staged"; staged: StagedSourceBlob } & AcquiredFacts)
  | AcquireFailure;

/** What an `as: copy` call answers: a document stored, or one reused. */
export type AcquireCopyResult =
  | ({ ok: true; outcome: "stored"; document: StoredDocument } & AcquiredFacts)
  | ({ ok: true; outcome: "reused"; documentId: string } & AcquiredFacts)
  | AcquireFailure;

/** The call's own type policy on what the bytes are: its kinds and type patterns. */
function typePolicyRefusal(
  input: AcquireMediaInput,
  kind: MediaKind,
  mime: string
): Refusal | null {
  if (!input.kinds.includes(kind)) return typeNotAllowed(mime);
  if (input.mimes && !mimeMatches(mime, input.mimes)) {
    return typeNotAllowed(mime);
  }
  return null;
}

/**
 * The buffered bound of this call for this type: the call's bound (default
 * `FILE_BUFFERED_MAX_BYTES`, raised only by a connector), except a type whose
 * own ceiling is SMALLER than the default (a font, 5 MB) keeps it.
 */
function bufferedBoundOf(input: AcquireMediaInput, mime: string): number {
  const bound = input.bufferedMaxBytes ?? FILE_BUFFERED_MAX_BYTES;
  const own = maxUploadBytesForMimeType(mime);
  return own < FILE_BUFFERED_MAX_BYTES ? Math.min(bound, own) : bound;
}

/**
 * The call's policy on BUFFERED bytes: its type policy, then the bytes under
 * THE per-type table's buffered bound, narrowed by `maxBytes`. (A streamed
 * video is judged as its head arrives, `acquireStreamedVideo`.)
 */
function bufferedPolicyRefusal(
  input: AcquireMediaInput,
  kind: MediaKind,
  mime: string,
  size: number
): Refusal | null {
  const typeRefused = typePolicyRefusal(input, kind, mime);
  if (typeRefused) return typeRefused;
  if (size === 0) return { reason: "empty" };
  const ceiling = Math.min(
    bufferedBoundOf(input, mime),
    input.maxBytes ?? Infinity
  );
  return size > ceiling ? { reason: "too_large" } : null;
}

/** The milliseconds left before the call's deadline (Infinity without one). */
function timeLeft(input: AcquireMediaInput, deps: AcquireDeps): () => number {
  const now = deps.now ?? Date.now;
  return () =>
    input.deadlineAt === undefined ? Infinity : input.deadlineAt - now();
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
 * One source → bytes held by the pod (stored, staged or reused). The door
 * (`holdExternalMedia`) has already checked the first URL's scheme and host;
 * a copy hands its URL as the reader found it; the socket checks every hop.
 * Never throws: a store that throws is `store_failed` (or `store_unavailable`
 * when the pod has no usable storage), with its cause for the caller's log.
 */
export function acquireMediaBytes(
  input: AcquireMediaInput & { as: AcquireCopyAs },
  deps?: AcquireDeps
): Promise<AcquireCopyResult>;
export function acquireMediaBytes(
  input: AcquireMediaInput & { as: AcquireFileAs | AcquireSourceOfAs },
  deps?: AcquireDeps
): Promise<AcquireResult>;
export async function acquireMediaBytes(
  input: AcquireMediaInput,
  deps: AcquireDeps = {}
): Promise<AcquireResult | AcquireCopyResult> {
  const store = resolveStoreDeps(deps);
  const sleep =
    deps.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
  const src = input.source;
  const accept = input.accept ?? "store-allowed";
  const left = timeLeft(input, deps);
  if (left() <= 0) return { ok: false, reason: "timeout", attempts: 0 };
  // A source blob lives in a space; a copy or a file may be pod-personal (a
  // file only when the caller names it: the door's owner-only home).
  if (input.as.kind === "source-of" && input.owner.workspaceId === null) {
    return { ok: false, reason: "no_workspace", attempts: 0 };
  }

  const urlKind = "url" in src ? expectedKind(src, input.kinds) : undefined;
  // A video for a new file (or a copy) streams straight into storage: never
  // buffered. The stream's sniffer knows MP4 and WebM only: under
  // `any-inert`, a video it cannot confirm (a QuickTime from a phone) is read
  // like any other inert file, through the buffered path below (same policy,
  // the buffered bound).
  if ("url" in src && urlKind === "video" && input.as.kind !== "source-of") {
    const streamed = await acquireStreamedVideo(
      input,
      src,
      store,
      deps,
      sleep,
      left
    );
    if (
      streamed.ok ||
      accept !== "any-inert" ||
      streamed.reason !== "not_video"
    ) {
      return streamed;
    }
  }

  let bytes: Buffer;
  let mime: string;
  let kind: MediaKind;
  let size: ImageSize | null;
  let attempts = 1;
  if ("url" in src) {
    const socket = guardedSocket(input, deps);
    const { result, attempts: n } = await withRetries(
      () =>
        fetchGuardedBytes(src.url, {
          maxBytes: Math.min(
            input.bufferedMaxBytes ?? FILE_BUFFERED_MAX_BYTES,
            input.maxBytes ?? Infinity
          ),
          // Each attempt's budget, cut to what is left of the deadline.
          timeoutMs: Math.max(1, Math.min(FETCH_TIMEOUT_MS, left())),
          accept: baseMimeType(src.mime) ?? "*/*",
          fetch: socket.fetch,
          validate: deps.validate,
        }),
      sleep,
      left
    );
    attempts = n;
    if (!result.ok) {
      const reason =
        result.reason === "blocked" && socket.hostRefused()
          ? "blocked_host"
          : result.reason;
      return { ok: false, reason, attempts };
    }
    const judged = judgeDownloaded(
      result.bytes,
      baseMimeType(result.contentType),
      baseMimeType(src.mime),
      accept
    );
    if (!judged.ok) {
      const { ok: _ok, ...refusal } = judged;
      return { ok: false, ...refusal, attempts };
    }
    // The kind the source named (or declared) is a claim, except a
    // connector's hint.
    if (urlKind && judged.kind !== urlKind && accept !== "any-inert") {
      return {
        ok: false,
        reason: "type_mismatch",
        message: `the bytes are ${judged.mime}, not the declared ${urlKind}`,
        attempts,
      };
    }
    ({ mime, kind, size } = judged);
    bytes = result.bytes;
  } else {
    bytes = src.bytes;
    if (accept === "any-inert") {
      // An untrusted party's own bytes (a connector's attachment: an email's
      // file part): the SAME rule as downloaded bytes, the declared type
      // being the hint (a runnable type is refused, an image or a video is
      // what its bytes prove). The store's allow-list alone would admit
      // `text/html`.
      const judged = judgeDownloaded(
        bytes,
        null,
        baseMimeType(src.mime),
        accept
      );
      if (!judged.ok) {
        const { ok: _ok, ...refusal } = judged;
        return { ok: false, ...refusal, attempts };
      }
      ({ mime, kind, size } = judged);
    } else {
      // Bytes in hand are the caller's own (an agent's inline file): the
      // store's type rule, as at the upload doors; no sniff.
      mime = baseMimeType(src.mime) ?? "";
      kind = src.kind ?? mediaKindOfMime(mime);
      if (!isAllowedMimeType(mime)) {
        return { ok: false, ...typeNotAllowed(mime), attempts };
      }
      size = imageSizeOf(bytes, mime);
    }
  }
  const refused = bufferedPolicyRefusal(input, kind, mime, bytes.length);
  if (refused) return { ok: false, ...refused, attempts };

  const facts: AcquiredFacts = {
    kind,
    mime,
    bytes: bytes.length,
    sha256: fileSha256Of(bytes),
    filename:
      input.as.kind === "copy" && "url" in src
        ? filenameFor(src.url, mime)
        : mediaFilename(src.name, "url" in src ? src.url : undefined),
    attempts,
    ...(size ?? {}),
  };
  const space = input.owner.workspaceId;
  try {
    if (input.as.kind === "copy") {
      if (input.as.reuse) {
        const known = await store.findStoredDocument({
          userId: input.owner.userId,
          fileSha256: facts.sha256,
          mimeType: mime,
        });
        if (known) {
          return {
            ok: true,
            outcome: "reused",
            documentId: known.documentId,
            ...facts,
          };
        }
      }
      const document = await store.storeBuffer({
        userId: input.owner.userId,
        workspaceId: space,
        buffer: bytes,
        mimeType: mime,
        filename: facts.filename,
        ...(input.as.title ? { title: input.as.title } : {}),
        // Nobody uploaded this: the pod copied it in the background.
        storedBySystem: true,
        metadata: input.as.metadata(facts.sha256),
      });
      return { ok: true, outcome: "stored", document, ...facts };
    }
    if (input.as.kind === "source-of") {
      if (space === null) {
        return { ok: false, reason: "no_workspace", attempts };
      }
      // No ledger stamp: staged provenance is never reused, and a refused
      // attach must leave nothing that keeps the blob (`discardSourceBlob`).
      const staged = await store.stageSource({
        userId: input.owner.userId,
        buffer: bytes,
        mimeType: mime,
        filename: facts.filename,
        workspaceId: space,
        keyScope: input.as.entityId,
      });
      return { ok: true, outcome: "staged", staged, ...facts };
    }
    // An owner-only file (no space) is never reused: the ledger is floored on
    // a space (`findHeldFileBySha256`).
    if (input.as.reuse && space !== null) {
      const held = await store.findHeldFile({
        userId: input.owner.userId,
        workspaceId: space,
        fileSha256: facts.sha256,
        mimeType: mime,
      });
      if (held) return { ok: true, outcome: "reused", ...held, ...facts };
    }
    const document = await store.storeBuffer({
      userId: input.owner.userId,
      workspaceId: space,
      buffer: bytes,
      mimeType: mime,
      filename: facts.filename,
      ...(input.as.title ? { title: input.as.title } : {}),
      ...(input.owner.agentUserId
        ? { actorAgentUserId: input.owner.agentUserId }
        : {}),
      metadata: heldMediaMetadata(facts.sha256),
    });
    return { ok: true, outcome: "stored", document, ...facts };
  } catch (err) {
    return {
      ok: false,
      reason: isStorageUnconfigured(err) ? "store_unavailable" : "store_failed",
      attempts,
      cause: err,
    };
  }
}

const STORAGE_SHA256 = /^sha256:([0-9a-f]{64})$/;

/**
 * A video for a new file or a copy: guarded, sniffed, streamed into storage,
 * adopted.
 *
 * Judged BEFORE the body is read: a call that accepts no video is refused
 * with no request at all; the sniffed head is checked against the declared
 * type, the accepted types and the call's type policy inside the sink,
 * before a byte reaches storage; the size is the stream's own cap (THE
 * per-type ceiling of a video, narrowed by the call), cut the moment it
 * passes.
 */
async function acquireStreamedVideo(
  input: AcquireMediaInput,
  src: Extract<MediaSource, { url: string }>,
  store: AcquireStoreDeps,
  deps: AcquireDeps,
  sleep: (ms: number) => Promise<void>,
  left: () => number
): Promise<AcquireResult | AcquireCopyResult> {
  if (!input.kinds.includes("video")) {
    return {
      ok: false,
      ...typeNotAllowed(baseMimeType(src.mime) ?? "video"),
      attempts: 0,
    };
  }
  const as = input.as as AcquireFileAs | AcquireCopyAs;
  const space = input.owner.workspaceId;
  // A copy is named after its sniffed type (set in the sink, once known).
  let filename = mediaFilename(src.name, src.url);
  const declared = baseMimeType(src.mime);
  const socket = guardedSocket(input, deps);
  let key = "";
  // What the sniffed head was refused for, before anything was stored (a
  // holder: the sink sets it, the code after the fetch reads it).
  const head: { refused: Refusal | null } = { refused: null };
  const { result: got, attempts } = await withRetries(
    () =>
      fetchExternalVideoToSink(
        src.url,
        async (body, mime) => {
          const hint = input.accept === "any-inert";
          head.refused =
            declared && declared !== mime && !hint
              ? notDeclared("the bytes are", mime, declared)
              : !hint && !isAllowedMimeType(mime)
                ? typeNotAllowed(mime)
                : typePolicyRefusal(input, "video", mime);
          if (head.refused) {
            throw new Error(
              `video refused before storing: ${head.refused.reason}`
            );
          }
          if (as.kind === "copy") filename = filenameFor(src.url, mime);
          key = `files/${space ?? "pod"}/${randomUUID()}/${filename}`;
          return store.uploadStream(key, body, mime);
        },
        {
          fetch: socket.fetch,
          validate: deps.validate,
          // THE per-type ceiling of a streamed video, narrowed by the call.
          maxBytes: Math.min(
            maxUploadBytesForMimeType("video/*"),
            input.maxBytes ?? Infinity
          ),
          // Each attempt's budget, cut to what is left of the deadline.
          headersTimeoutMs: Math.max(
            1,
            Math.min(VIDEO_HEADERS_TIMEOUT_MS, left())
          ),
          totalTimeoutMs: Math.max(1, Math.min(VIDEO_TOTAL_TIMEOUT_MS, left())),
        }
      ),
    sleep,
    left
  );
  if (!got.ok) {
    if (head.refused) return { ok: false, ...head.refused, attempts };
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
    const reason =
      got.reason === "blocked" && socket.hostRefused()
        ? "blocked_host"
        : got.reason;
    return { ok: false, reason, attempts };
  }
  const discard = () => store.removeObject(key).catch(() => undefined);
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
    if (as.kind === "copy" && as.reuse) {
      const known = await store.findStoredDocument({
        userId: input.owner.userId,
        fileSha256: sha,
        mimeType: got.mime,
      });
      if (known) {
        await discard();
        return {
          ok: true,
          outcome: "reused",
          documentId: known.documentId,
          ...facts,
        };
      }
    }
    if (as.kind === "file" && as.reuse && space !== null) {
      const held = await store.findHeldFile({
        userId: input.owner.userId,
        workspaceId: space,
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
      workspaceId: space,
      storageKey: key,
      size: got.bytes,
      mimeType: got.mime,
      filename,
      ...(as.title ? { title: as.title } : {}),
      ...(as.kind === "copy"
        ? { storedBySystem: true, metadata: as.metadata(sha) }
        : {
            ...(input.owner.agentUserId
              ? { agentUserId: input.owner.agentUserId }
              : {}),
            metadata: heldMediaMetadata(sha),
          }),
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
