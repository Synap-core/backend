/**
 * One image of a markdown document, as its bytes (`documents.image`, frame
 * contract 71; the answer and its words: `@synap-core/types/cell-bridge`
 * `document-image.ts`).
 *
 * WHO MAY READ WHAT
 *   stored here  whatever pod address names the image, it is judged by the ONE
 *                file read floor as the VIEWER (`readableFileEntity`,
 *                `loadSignableDocument`): a link in a document proves nothing,
 *                and a signature in it is never used, so a link that expired
 *                still shows the image to whoever may see it.
 *   elsewhere    never fetched by being drawn. With `load` (a person's press)
 *                the POD fetches it through the guarded media download (https
 *                only, every hop resolved and refused on a non-public address,
 *                size and time capped) with nothing of the reader's on it. Two
 *                refusals keep this from becoming a way OUT for data: only a
 *                signed-in person may ask, and only for an address the STORED
 *                document holds, so a caller cannot make one up.
 *
 * Nothing fetched is stored.
 */

import {
  DOCUMENT_IMAGE_SRC_MAX_CHARS,
  FILE_IMAGE_FRAME_MAX_BYTES,
  type DocumentImageAnswer,
  type DocumentImageFailure,
} from "@synap-core/types/cell-bridge";
import { isUuid } from "@synap-core/types/property-render";
import { safePublicFetch } from "@synap/shared-utils";
import { TRPCError } from "@trpc/server";
import type { Context } from "../../types/context.js";
import { podPublicOrigin } from "../../utils/deep-links.js";
import { isPodAdminOrigin } from "../../utils/pod-admin-origin.js";
import {
  loadSignableDocument,
  loadSignableDocumentByKey,
} from "../../utils/stored-file-access.js";
import { requireUserId } from "../../utils/user-scoped.js";
import { isPersonSession } from "../capabilities/market-source-visibility.js";
import {
  exceedsImageBounds,
  type ImageFetchFailure,
} from "../media-copy/fetch-image.js";
import { sniffImageSize, sniffImageType } from "../media-copy/image-sniff.js";
import { fetchGuardedBytes } from "../media-copy/remote-fetch.js";

const EXTERNAL_TIMEOUT_MS = 8_000;
/** Stands in for the pod's origin where none is configured; never fetched. */
const NO_ORIGIN = "https://pod.invalid";

/** What an image's address names. */
export type DocumentImageAddress =
  /** A file entity, a document, or either one (`/open/<id>`), by its id. */
  | { kind: "file" | "document" | "object"; id: string; viaEntityId?: string }
  /** A stored object, by the key in a storage link. */
  | { kind: "key"; key: string }
  | { kind: "external"; url: URL }
  | { kind: "none"; reason: "relative" | "unsupported" };

const DOCUMENT_DOOR = /^\/api\/files\/documents\/([^/]+)\/url$/;
const FILE_DOOR = /^\/api\/(?:hub\/)?files\/(?:entities\/)?([^/]+)\/url$/;
const OPEN_LINK = /^\/open\/(?:[a-z][a-z0-9_-]*\/)?([^/]+)\/?$/;

/**
 * What `src` names. `storageBase`: where the store's objects are addressed
 * (`<base><key>`), null when it has no web address.
 */
export function documentImageAddress(
  src: string,
  at: {
    podOrigin: string | undefined;
    storageBase: string | null;
    isConsole?: (origin: string) => boolean;
  }
): DocumentImageAddress {
  const raw = src.trim();
  if (!raw || raw.length > DOCUMENT_IMAGE_SRC_MAX_CHARS)
    return { kind: "none", reason: "unsupported" };
  const hasScheme = /^[a-z][a-z0-9+.-]*:/i.test(raw);
  if (!hasScheme && !raw.startsWith("/"))
    return { kind: "none", reason: "relative" };
  const podOrigin = at.podOrigin ?? NO_ORIGIN;
  let url: URL;
  try {
    url = new URL(raw, podOrigin);
  } catch {
    return { kind: "none", reason: "unsupported" };
  }
  if (url.protocol !== "https:" && url.protocol !== "http:")
    return { kind: "none", reason: "unsupported" };

  if (at.storageBase) {
    const base = new URL(at.storageBase, podOrigin);
    if (url.host === base.host && url.pathname.startsWith(base.pathname)) {
      const encoded = url.pathname.slice(base.pathname.length);
      try {
        const key = decodeURIComponent(encoded);
        if (key) return { kind: "key", key };
      } catch {
        // Not a key: judged as any other address below.
      }
    }
  }
  const onPod = url.host === new URL(podOrigin).host;
  if (onPod || at.isConsole?.(url.origin)) {
    const document = onPod ? DOCUMENT_DOOR.exec(url.pathname)?.[1] : undefined;
    if (document && isUuid(document)) {
      const via = url.searchParams.get("entityId");
      return {
        kind: "document",
        id: document,
        ...(via && isUuid(via) ? { viaEntityId: via } : {}),
      };
    }
    const file = onPod ? FILE_DOOR.exec(url.pathname)?.[1] : undefined;
    if (file && isUuid(file)) return { kind: "file", id: file };
    const open = OPEN_LINK.exec(url.pathname)?.[1];
    if (open && isUuid(open)) return { kind: "object", id: open };
    // An address of the pod that names no file. A path (`/img/a.png`) was
    // written for another site's root.
    return { kind: "none", reason: hasScheme ? "unsupported" : "relative" };
  }
  return { kind: "external", url };
}

const failed = (reason: DocumentImageFailure): DocumentImageAnswer => ({
  status: "failed",
  reason,
});

/** The bytes decide the type; a declared one is never trusted. */
function imageAnswer(bytes: Buffer): DocumentImageAnswer {
  if (bytes.length > FILE_IMAGE_FRAME_MAX_BYTES) return failed("too-large");
  const mimeType = sniffImageType(bytes);
  if (!mimeType) return failed("not-an-image");
  const size = sniffImageSize(bytes, mimeType);
  if (size && exceedsImageBounds(size)) return failed("too-large");
  return {
    status: "ready",
    mimeType,
    size: bytes.length,
    base64: bytes.toString("base64"),
  };
}

/** The key of the stored file `address` names when `userId` may read it, else null. */
async function readableKey(
  userId: string,
  address: Exclude<DocumentImageAddress, { kind: "external" | "none" }>
): Promise<string | null> {
  if (address.kind === "key") {
    const doc = await loadSignableDocumentByKey(userId, address.key);
    return doc?.storageKey ?? null;
  }
  if (address.kind !== "document") {
    const { readableFileEntity } = await import("../../routers/file-upload.js");
    const file = await readableFileEntity(userId, address.id);
    if (file.ok && !file.entity.deletedAt && file.entity.storageKey)
      return file.entity.storageKey;
    if (address.kind === "file") return null;
  }
  const doc = await loadSignableDocument(
    userId,
    address.id,
    address.viaEntityId ? { viaEntityId: address.viaEntityId } : {}
  );
  return doc?.storageKey ?? null;
}

async function storedImage(key: string): Promise<DocumentImageAnswer> {
  const { isStorageObjectNotFound, storage } = await import("@synap/storage");
  try {
    // The size first: a stored video is never read whole to be refused.
    const { size } = await storage.getMetadata(key);
    if (size > FILE_IMAGE_FRAME_MAX_BYTES) return failed("too-large");
    return imageAnswer(await storage.downloadBuffer(key));
  } catch (err) {
    // A failed read is thrown (the reader may ask again), never "not there".
    if (isStorageObjectNotFound(err)) return failed("not-readable");
    throw err;
  }
}

/** Does the document, as this viewer reads it, hold this address? */
async function documentHolds(
  ctx: Context,
  documentId: string,
  src: string
): Promise<boolean> {
  const { documentsRouter } = await import("../../routers/documents.js");
  const { content } = await documentsRouter
    .createCaller(ctx)
    .get({ documentId });
  // As written, or with the `&` of its query escaped.
  return (
    content.includes(src) || content.includes(src.replaceAll("&", "&amp;"))
  );
}

function externalFailure(reason: ImageFetchFailure): DocumentImageFailure {
  switch (reason) {
    case "blocked":
      return "blocked";
    case "expired":
    case "http_4xx":
      return "gone";
    case "too_large":
      return "too-large";
    case "not_image":
    case "empty":
      return "not-an-image";
    default:
      return "unreachable";
  }
}

async function externalImage(url: URL): Promise<DocumentImageAnswer> {
  if (url.protocol !== "https:") return failed("blocked");
  const got = await fetchGuardedBytes(url.href, {
    maxBytes: FILE_IMAGE_FRAME_MAX_BYTES,
    timeoutMs: EXTERNAL_TIMEOUT_MS,
    accept: "image/*",
    fetch: (u, init, hops) =>
      safePublicFetch(u, init, hops, { httpsOnly: true }),
  });
  return got.ok ? imageAnswer(got.bytes) : failed(externalFailure(got.reason));
}

/** Where the store addresses its objects, or null (a local store has no web address). */
async function storageBase(): Promise<string | null> {
  const { storage } = await import("@synap/storage");
  const probe = "k";
  const url = await storage.objectUrl(probe);
  return /^https?:/i.test(url) ? url.slice(0, -probe.length) : null;
}

export async function readDocumentImage(
  ctx: Context,
  input: { src: string; documentId?: string; load?: boolean }
): Promise<DocumentImageAnswer> {
  const userId = requireUserId(ctx.userId);
  const podOrigin = podPublicOrigin();
  const address = documentImageAddress(input.src, {
    podOrigin,
    storageBase: await storageBase(),
    isConsole: (origin) => isPodAdminOrigin(origin, podOrigin ?? NO_ORIGIN),
  });
  if (address.kind === "none") return failed(address.reason);
  if (address.kind !== "external") {
    const key = await readableKey(userId, address);
    return key ? storedImage(key) : failed("not-readable");
  }
  if (!input.load) return { status: "external", site: address.url.host };
  if (!isPersonSession(ctx)) {
    throw new TRPCError({
      code: "FORBIDDEN",
      message:
        "Only a person signed in to this pod loads an image from another site.",
    });
  }
  if (
    !input.documentId ||
    !(await documentHolds(ctx, input.documentId, input.src))
  ) {
    return failed("not-saved");
  }
  return externalImage(address.url);
}
