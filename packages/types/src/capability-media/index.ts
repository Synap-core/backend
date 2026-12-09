/**
 * OUTSIDE MEDIA, the pure half of the one door (design "one door for outside
 * media", pod document a16285af): the vocabulary every caller of the pod's
 * `holdExternalMedia` shares, and the ONE parser of a capability's media
 * declaration, read by the pod (the run seam and the drift comparator) and by
 * the catalog tooling.
 *
 * A capability that hands media back declares it as DATA on its skill, never
 * as code:
 *
 *   skills[].metadata.media = {
 *     from: "media",                 // dot-path to the array in the run result
 *     kinds: ["image"],              // what it may hand back
 *     mimes: ["image/png"],          // optional: narrows, never widens
 *     maxItems: 4,                   // default 8
 *     hosts: ["*.fal.media"],        // optional: checked before any fetch
 *     role: "generated",             // optional: `mediaRole` on each file
 *     linkTo: { entityParam: "postId", relation: "media_for" },
 *     keepSourceUrl: "origin",       // "origin" (scheme+host+path) | "none"
 *   }
 *
 * The skill returns `media: [{url, kind?, mime?, role?, name?}]` (or plain
 * URL strings, which take `kinds[0]`); the HOST holds the bytes after a
 * delivered run. Absent = the pod does nothing with the run's media.
 *
 * Pure (zod only): no database, no Node API.
 */
import { z } from "zod";

/** What outside media can be. Order matters nowhere. */
export const MEDIA_KINDS = ["image", "video", "audio", "document"] as const;
export type MediaKind = (typeof MEDIA_KINDS)[number];

const MB = 1024 * 1024;

/**
 * The buffered bound: a file the pod holds in memory while it checks it (a
 * multipart or base64 upload, a downloaded file that is not streamed) is at
 * most this big. `MAX_FILE_SIZE` in the api's `routers/file-upload.ts` is
 * this value.
 */
export const FILE_BUFFERED_MAX_BYTES = 10 * MB;

/**
 * A connector's inbound attachment may be buffered up to this (the bound the
 * old runner had, founder decision 8 Dec 2026): ONE named value, raised only
 * by `CONNECTOR_ATTACHMENT_POLICY`; every other caller keeps
 * {@link FILE_BUFFERED_MAX_BYTES}.
 */
export const CONNECTOR_BUFFERED_MAX_BYTES = 25 * MB;

/**
 * An IMAGE the Library copy or the entity cover copy keeps may be this big
 * (founder, 8 Dec 2026: "images 25 MB, video 500 MB"; PR 3 had cut it to the
 * 10 MB buffered default). ONE named value, raised only by those two copy
 * calls; a copied video keeps the per-type table's 500 MB.
 */
export const COPY_IMAGE_MAX_BYTES = 25 * MB;

/**
 * THE per-type file ceiling (contract C4), moved here from the api's
 * `routers/file-upload.ts` (which re-exports it) so the one door for outside
 * media, the upload doors and the declaration parser read ONE table. Bytes
 * that go straight to object storage (a presigned PUT, a streamed video) may
 * reach it; buffered bytes are also bounded by {@link FILE_BUFFERED_MAX_BYTES}
 * ({@link maxBufferedUploadBytes}).
 */
export function maxUploadBytesForMimeType(mimeType: string): number {
  if (mimeType.startsWith("video/")) return 500 * MB;
  if (mimeType.startsWith("audio/")) return 100 * MB;
  if (mimeType === "application/zip") return 200 * MB;
  if (mimeType.startsWith("font/")) return 5 * MB;
  return FILE_BUFFERED_MAX_BYTES;
}

/** Byte cap of the buffered (multipart / base64 / downloaded) doors for this mime. */
export function maxBufferedUploadBytes(mimeType: string): number {
  return Math.min(FILE_BUFFERED_MAX_BYTES, maxUploadBytesForMimeType(mimeType));
}

/**
 * The most bytes the one door for outside media holds for a KIND, derived
 * from the table above: a video is streamed into storage (its type's
 * ceiling), every other kind is buffered while it is checked (the buffered
 * bound). A declaration's `maxBytes` may narrow it, never widen it.
 */
export function mediaKindMaxBytes(kind: MediaKind): number {
  return kind === "video"
    ? maxUploadBytesForMimeType("video/*")
    : FILE_BUFFERED_MAX_BYTES;
}

/**
 * `synap_store_file`'s own cap on the bytes of one call, narrowing the table
 * above: a `sourceUrl` video (one the agent declares with a `video/*`
 * `mimeType`, so it is streamed) is held up to this; every other file is
 * buffered, so the buffered bound (10 MB, a font 5 MB) is its cap already.
 * Bigger: `synap_request_upload` (the presigned lane, the table's ceiling).
 */
export const STORE_FILE_MAX_BYTES = 100 * MB;

/**
 * The whole time budget of a hold a caller WAITS on (a capability run's
 * declared media, before its answer and before an approval's executor
 * returns; an MCP `synap_store_file({sourceUrl})` call), every item and
 * every retry included. An item still waiting at the deadline is reported
 * `failed` (`timeout`), never dropped. A connector's attachments are held
 * in a job and take no deadline (each attempt keeps its own timeouts).
 */
export const MEDIA_HOLD_DEADLINE_MS = 3 * 60_000;

/** Most items one call (or one run's declaration) may hand over by default. */
export const MEDIA_MAX_ITEMS_DEFAULT = 8;
/** No declaration may ask for more than this many items per run. */
export const MEDIA_MAX_ITEMS_CEILING = 32;

/** The relation a held file carries to the object it is media for. */
export const MEDIA_FOR_RELATION = "media_for";

/**
 * What the file keeps of where it came from: `origin` = scheme, host and path
 * (NEVER the query: a signed CDN URL carries its credential there), `none` =
 * nothing.
 */
export const KEEP_SOURCE_URL = ["origin", "none"] as const;
export type KeepSourceUrl = (typeof KEEP_SOURCE_URL)[number];

/**
 * Why one item was not held. The guarded download's own reasons
 * (`RemoteFetchFailure` in the pod's `media-copy/remote-fetch.ts`, pinned to
 * this list by a compile-time floor there), then the door's.
 */
export const MEDIA_INTAKE_FAILURES = [
  // the guarded download
  "blocked",
  "expired",
  "http_4xx",
  "http_retry_later",
  "http_5xx",
  "too_large",
  "empty",
  "timeout",
  "fetch_failed",
  // what the bytes are
  "not_image",
  "not_video",
  "type_mismatch",
  "type_not_allowed",
  // the call's policy
  "blocked_host",
  "too_many",
  "rate_limited",
  // the store
  "store_failed",
  "store_unavailable",
  "no_workspace",
  "denied",
] as const;
export type MediaIntakeFailure = (typeof MEDIA_INTAKE_FAILURES)[number];

/** Reasons the door itself retries inside one call (twice, short backoff). */
export const RETRIED_FETCH_FAILURES = [
  "http_5xx",
  "timeout",
  "http_retry_later",
  "fetch_failed",
] as const satisfies readonly MediaIntakeFailure[];

/** The kind a type names: `image/*`, `video/*`, `audio/*`, else a document. */
export function mediaKindOfMime(mime: string): MediaKind {
  const t = mime.trim().toLowerCase();
  if (t.startsWith("image/")) return "image";
  if (t.startsWith("video/")) return "video";
  if (t.startsWith("audio/")) return "audio";
  return "document";
}

/** `image/png; charset=…` → `image/png`; null when absent or blank. */
export function baseMimeType(
  contentType: string | null | undefined
): string | null {
  const t = contentType?.split(";")[0]?.trim().toLowerCase();
  return t ? t : null;
}

/**
 * A type pattern a declaration or a call's policy may name: an exact type
 * (`image/png`) or a whole family (`image/*`). Never a bare star, nor star-slash-star:
 * "any type" is not a narrowing, so it is not a pattern.
 */
const MIME_PATTERN = /^[a-z0-9.+-]+\/(\*|[a-z0-9.+-]+)$/;

export function isMimePattern(pattern: string): boolean {
  return MIME_PATTERN.test(pattern);
}

/**
 * Does `mime` match one of `patterns`? THE matcher of a type allow-list (the
 * parser validates with {@link isMimePattern}; the pod's door filters with
 * this): `image/*` matches any `image/...`, a plain pattern only itself.
 */
export function mimeMatches(
  mime: string,
  patterns: readonly string[]
): boolean {
  const m = mime.trim().toLowerCase();
  return patterns.some((p) => {
    const pattern = p.toLowerCase();
    return pattern.endsWith("/*")
      ? m.startsWith(pattern.slice(0, -1))
      : m === pattern;
  });
}

const HOST = /^(\*\.)?([a-z0-9-]+\.)+[a-z0-9-]+$/i;

/** A host pattern a declaration may name: `cdn.example.com` or `*.example.com` (any case; it is stored lowercased). */
export function isMediaHostPattern(pattern: string): boolean {
  return HOST.test(pattern);
}

/**
 * Does `host` match one of `patterns`? `*.fal.media` matches any subdomain of
 * fal.media (not fal.media itself); a plain pattern matches only that host.
 * An empty list allows nothing: a caller with no host rule passes `undefined`.
 */
export function mediaHostAllowed(
  host: string,
  patterns: readonly string[]
): boolean {
  const h = host.toLowerCase().replace(/\.$/, "");
  return patterns.some((p) => {
    const pattern = p.toLowerCase();
    return pattern.startsWith("*.")
      ? h.endsWith(pattern.slice(1)) && h.length > pattern.length - 1
      : h === pattern;
  });
}

/**
 * What a file keeps of its source URL under `keepSourceUrl: "origin"`:
 * scheme + host + path, never the query or the fragment (a signed URL's
 * credential lives there). `null` for a string that is not a URL.
 */
export function mediaSourceOrigin(url: string): string | null {
  try {
    const u = new URL(url);
    return `${u.protocol}//${u.host}${u.pathname}`;
  } catch {
    return null;
  }
}

const kindSchema = z.enum(MEDIA_KINDS);

const declaredMediaSchema = z
  .object({
    from: z
      .string()
      .min(1)
      .regex(/^[A-Za-z0-9_$-]+(\.[A-Za-z0-9_$-]+)*$/)
      .optional(),
    kinds: z.array(kindSchema).min(1),
    mimes: z.array(z.string().refine(isMimePattern)).min(1).optional(),
    maxItems: z.number().int().min(1).max(MEDIA_MAX_ITEMS_CEILING).optional(),
    maxBytes: z.number().int().min(1).optional(),
    hosts: z.array(z.string().refine(isMediaHostPattern)).min(1).optional(),
    role: z
      .string()
      .min(1)
      .max(64)
      .regex(/^[a-z0-9][a-z0-9_-]*$/)
      .optional(),
    linkTo: z
      .object({
        entityParam: z.string().min(1),
        relation: z
          .string()
          .regex(/^[a-z][a-z0-9_]*$/)
          .optional(),
      })
      .optional(),
    keepSourceUrl: z.enum(KEEP_SOURCE_URL).optional(),
  })
  // `maxBytes` narrows only: past the ceiling of ANY declared kind it is a
  // declaration that promises what the pod will refuse.
  .refine(
    (d) =>
      d.maxBytes === undefined ||
      d.kinds.every((k) => d.maxBytes! <= mediaKindMaxBytes(k))
  );

/** A capability's media declaration, defaults applied. */
export interface DeclaredMediaOutput {
  /** Dot-path to the array in the run result. */
  from: string;
  kinds: MediaKind[];
  mimes?: string[];
  maxItems: number;
  maxBytes?: number;
  hosts?: string[];
  role?: string;
  linkTo?: { entityParam: string; relation: string };
  keepSourceUrl: KeepSourceUrl;
}

/** The metadata key a skill declares its media under. */
export const SKILL_METADATA_MEDIA = "media";

/**
 * THE parser of `metadata.media`. `undefined` when absent or malformed: a
 * declaration the pod would not honour is never installed as if it worked
 * (the same contract as `writeBack`). Defaults: `from` "media", `maxItems` 8,
 * `keepSourceUrl` "origin", `linkTo.relation` "media_for".
 */
export function parseDeclaredMediaOutput(
  raw: unknown
): DeclaredMediaOutput | undefined {
  const parsed = declaredMediaSchema.safeParse(raw);
  if (!parsed.success) return undefined;
  const d = parsed.data;
  return {
    from: d.from ?? "media",
    kinds: [...new Set(d.kinds)],
    ...(d.mimes ? { mimes: d.mimes } : {}),
    maxItems: d.maxItems ?? MEDIA_MAX_ITEMS_DEFAULT,
    ...(d.maxBytes !== undefined ? { maxBytes: d.maxBytes } : {}),
    ...(d.hosts ? { hosts: d.hosts.map((h) => h.toLowerCase()) } : {}),
    ...(d.role ? { role: d.role } : {}),
    ...(d.linkTo
      ? {
          linkTo: {
            entityParam: d.linkTo.entityParam,
            relation: d.linkTo.relation ?? MEDIA_FOR_RELATION,
          },
        }
      : {}),
    keepSourceUrl: d.keepSourceUrl ?? "origin",
  };
}

/** One media item a run handed back, read against its declaration. */
export interface CapabilityMediaItem {
  url: string;
  kind: MediaKind;
  mime?: string;
  role?: string;
  name?: string;
}

function atPath(obj: unknown, path: string): unknown {
  return path.split(".").reduce<unknown>((acc, key) => {
    if (acc == null || typeof acc !== "object") return undefined;
    return (acc as Record<string, unknown>)[key];
  }, obj);
}

const str = (v: unknown): string | undefined =>
  typeof v === "string" && v.trim() ? v.trim() : undefined;

/**
 * The media a run's result hands back, read at the declaration's `from`.
 * A plain string item is a URL of `kinds[0]`; an object item names its own
 * `url` and may name `kind` (one of the declared kinds), `mime`, `role` and
 * `name`. An item that is neither, or names a kind the skill did not declare,
 * is counted in `unreadable` (never silently dropped, never guessed).
 * Nothing at the path is `{items: [], unreadable: 0}`: a run may make no media.
 */
export function readCapabilityMediaOut(
  result: unknown,
  declared: DeclaredMediaOutput
): { items: CapabilityMediaItem[]; unreadable: number } {
  const raw = atPath(result, declared.from);
  if (raw === undefined || raw === null) return { items: [], unreadable: 0 };
  if (!Array.isArray(raw)) return { items: [], unreadable: 1 };
  const items: CapabilityMediaItem[] = [];
  let unreadable = 0;
  for (const entry of raw) {
    if (typeof entry === "string") {
      const url = str(entry);
      if (url) items.push({ url, kind: declared.kinds[0]! });
      else unreadable++;
      continue;
    }
    if (!entry || typeof entry !== "object") {
      unreadable++;
      continue;
    }
    const e = entry as Record<string, unknown>;
    const url = str(e.url);
    const kind = e.kind === undefined ? declared.kinds[0] : e.kind;
    if (!url || !declared.kinds.includes(kind as MediaKind)) {
      unreadable++;
      continue;
    }
    const mime = str(e.mime);
    const role = str(e.role);
    const name = str(e.name);
    items.push({
      url,
      kind: kind as MediaKind,
      ...(mime ? { mime: mime.toLowerCase() } : {}),
      ...(role ? { role } : {}),
      ...(name ? { name } : {}),
    });
  }
  return { items, unreadable };
}

/** How one held item stands toward one object it was asked to be linked to. */
export interface HeldMediaLink {
  /** The entity id, or the channel id for a channel link. */
  target: string;
  /** The relation slug; `channel` for a message attachment. */
  relation: string;
  /**
   * `linked` made now, `exists` was already there, `proposed` awaits review,
   * `pending` the file itself awaits review (no edge can exist yet), `failed`
   * not made (`error` says why). Never faked.
   */
  state: "linked" | "exists" | "proposed" | "pending" | "failed";
  relationId?: string;
  proposalId?: string;
  error?: string;
}

/**
 * One source's fate at the one door, in the order the sources were handed
 * over: `held` a new pod file (or provenance attached to an entity), `reused`
 * a file of the same person already holding these bytes, `proposed` the bytes
 * are held and the file is created on approval, `failed` not held (`reason`).
 */
export interface HeldMediaItem {
  index: number;
  status: "held" | "reused" | "proposed" | "failed";
  reason?: MediaIntakeFailure;
  /** The door's own words for a failure (never a URL). */
  message?: string;
  fileEntityId?: string;
  /** The entity the bytes were attached to as provenance (`source-of`). */
  attachedToEntityId?: string;
  documentId?: string;
  proposalId?: string;
  reviewUrl?: string;
  kind?: MediaKind;
  mime?: string;
  bytes?: number;
  /** The source's host only: a URL's path and query are never reported. */
  sourceHost?: string;
  links: HeldMediaLink[];
}

/** What the one door did with every source of one call. Never empty for a failure. */
export interface HeldMediaReport {
  items: HeldMediaItem[];
  held: number;
  reused: number;
  proposed: number;
  failed: number;
  /** Items of a run's result the declaration could not read (`readCapabilityMediaOut`). */
  unreadable?: number;
}
