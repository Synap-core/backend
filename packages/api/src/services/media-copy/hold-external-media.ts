/**
 * THE one door for outside media (design "one door for outside media", pod
 * document a16285af; finding 9f485d09): a URL (or bytes in hand) becomes a
 * pod FILE a person holds, never a bookmark of somebody else's CDN.
 *
 *   holdExternalMedia({ sources, actor, origin, policy, as, links })
 *     → HeldMediaReport: one item per source, in order (held | reused |
 *       proposed | failed). A failure is an item with its reason, never an
 *       empty list.
 *
 * Per source:
 *   1. policy before any fetch: a URL that is not https (unless the caller
 *      says otherwise) or whose host is off the declared list is `blocked` /
 *      `blocked_host` with ZERO network calls; past `maxItems` is `too_many`;
 *      past the call's `deadlineMs` is `timeout`; an agent's store or a
 *      capability's hold over the `files` bucket is `rate_limited`;
 *   2. the bytes: `acquireMediaBytes` (the byte layer: guarded fetch, sniff,
 *      kind/type/size policy, sha256, ledger reuse, `documents` row);
 *   3. the entity, GOVERNED: a new `file` through
 *      `createGovernedFileEntityForStoredDocument` (created, or proposed under
 *      a stricter policy: the bytes are held, the file lands on approval; a
 *      REFUSED create removes the bytes this call stored); or, for
 *      `as: source-of`, the staged bytes attached to an existing entity
 *      through the governed attach gate;
 *   4. the links (`held-media-links.ts`): one governed `relations.create` per
 *      asked edge (file → object), and a channel message's REFERENCED
 *      `channel_context_items` row. A proposed file's links are `pending`,
 *      never faked: they ride its proposal and are made on approval;
 *   5. the session artifact when a session asked;
 *   6. one structured log line (module `media-intake`): host only, never a
 *      path or a query (a signed URL's credential lives there).
 *
 * CONSENT: the bytes are fetched when a party allowed to ask for a store
 * hands the URL over (an agent calling store_file, a capability whose run was
 * delivered, a connector receiving a message); only the ENTITY is governed.
 *
 * Never throws. A failure no item can survive (the storage is not configured,
 * an unexpected throw) marks the current and every remaining item failed.
 */

import { TRPCError } from "@trpc/server";
import {
  db,
  eq,
  entities,
  getWorkspaceMembership,
  keepsToWhoHasIt,
  channelContextItems,
  ChannelContextObjectType,
  ChannelContextRelationshipType,
} from "@synap/database";
import { createLogger } from "@synap-core/core";
import { isSpaceWriteRole } from "@synap-core/types/workspaces";
import {
  CONNECTOR_BUFFERED_MAX_BYTES,
  MEDIA_KINDS,
  MEDIA_MAX_ITEMS_CEILING,
  MEDIA_MAX_ITEMS_DEFAULT,
  mediaHostAllowed,
  mediaSourceOrigin,
  type HeldMediaItem,
  type HeldMediaLink,
  type HeldMediaReport,
  type KeepSourceUrl,
  type MediaIntakeFailure,
  type MediaKind,
} from "@synap-core/types/capability-media";
import {
  acquireMediaBytes,
  type AcceptTypes,
  type AcquireDeps,
  type AcquireResult,
  type MediaSource,
} from "./acquire-media-bytes.js";
import type {
  GovernedFileEntityForDocumentParams,
  GovernedFileEntityResult,
} from "../../routers/create-governed-file-entity.js";
import type { StoredDocument } from "../../routers/file-upload.js";
import type {
  StagedSourceBlob,
  StoreEntitySourceBlobResult,
} from "../../utils/store-entity-source-blob.js";
import type { Context } from "../../context.js";
import { checkHubRateLimit } from "../../utils/hub-protocol-rate-limit.js";
import { findUserDefaultWorkspaceId } from "../../utils/user-default-workspace.js";
import { recordSessionArtifact } from "../focus-sessions/record-session-artifact.js";
import {
  applyHeldMediaLinks,
  ownerOnlyChannelRefusal,
  type HeldMediaLinksRecord,
  type RelationCreateInput,
} from "./held-media-links.js";

export type { MediaSource } from "./acquire-media-bytes.js";

const logger = createLogger({ module: "media-intake" });

/**
 * THE scopes handed to the governed file door's caller context by a non-HTTP
 * caller with no key of its own (a capability run, a connector, the PDF
 * verbs): `entities.create` reads none of them (governance keys on the
 * acting agent and the key grant in the request's ambient context).
 */
export const DOOR_SCOPES = ["hub-protocol.read", "hub-protocol.write"];

/**
 * WHERE the file lives, when the caller must say so (`input.home`):
 *   - `{ kind: "owner-only" }`: no space at all. The file is stored
 *     pod-personal and minted un-homed, readable by its owner only; never
 *     reused from the ledger, never defaulted to a space (finding 3725e619:
 *     a private document's PDF export).
 *   - `{ kind: "space", workspaceId }`: that space, whatever the actor's
 *     own `workspaceId` says.
 * Absent (`undefined`): today's behaviour, the actor's `workspaceId`, else
 * the person's default space. A tagged object on purpose: a bare `null`
 * cannot say "owner-only" here, because `actor.workspaceId: null` has always
 * meant "use the default space".
 *
 * A file that arrived in a conversation with somebody outside belongs to the
 * conversation (`keepsToWhoHasIt`, founder decision eff3f76e): with no `home`
 * named it is stored owner-only too, keeps its link to the channel, and the
 * same bytes arriving again are the same file.
 */
export type MediaHome =
  { kind: "owner-only" } | { kind: "space"; workspaceId: string };

/** Who asks. A person owns the file; an agent is only the actor. */
export interface MediaActor {
  userId: string;
  agentUserId?: string;
  /**
   * The space the call happens in; else the person's default space (a `null`
   * here is "not given", NOT owner-only: that is `input.home`).
   */
  workspaceId?: string | null;
  scopes?: string[];
  sessionId?: string | null;
  keyType?: string | null;
  keyWorkspaceId?: string | null;
  /** The declared session slot the file fulfils (store_file). */
  expectedLabel?: string;
}

/**
 * Why the bytes came in: written on the file and in the log. `backfill`: an
 * operator's pass over media the pod kept as links before this door existed
 * (`backfill-fal-bookmark-media.ts`); no run, no verb, only the provider.
 */
export type MediaOrigin =
  | { kind: "agent-store" }
  | { kind: "capability"; verb: string; provider?: string }
  | { kind: "connector"; provider: string }
  | { kind: "backfill"; provider: string };

/** What this call accepts. Every field narrows, except `bufferedMaxBytes` (a connector's raise of the buffered bound). */
export interface MediaPolicy {
  kinds?: readonly MediaKind[];
  /** Type patterns (`image/png`, `image/*`); narrows only. */
  mimes?: readonly string[];
  /** Narrows THE per-type ceiling (`maxUploadBytesForMimeType`), never widens it. */
  maxBytes?: number;
  /**
   * RAISES the buffered bound of this call (default 10 MB): only a
   * connector's attachments (`CONNECTOR_ATTACHMENT_POLICY`) and the PDF verbs'
   * own engine output (`STIRLING_RESPONSE_MAX_BYTES`, the bound it had
   * before it came through this door) set it.
   */
  bufferedMaxBytes?: number;
  maxItems?: number;
  /**
   * Host patterns (`*.fal.media`): the first URL is checked before any fetch,
   * every redirect by the pinned socket (a hop off the list: `blocked_host`).
   */
  hosts?: readonly string[];
  /** Default `store-allowed`; `any-inert` for a connector's attachments. */
  accept?: AcceptTypes;
  /** Default true: https on the first URL and on every redirect. */
  httpsOnly?: boolean;
  /** Default "origin": scheme + host + path, never the query. */
  keepSourceUrl?: KeepSourceUrl;
  /** `mediaRole` on each file, unless the item names its own. */
  role?: string;
}

/**
 * A connector's attachments (an inbound message's files): DECISION applied in
 * this PR, founder-overridable: they keep their previous permissiveness (any
 * served type except a runnable one, `accept: "any-inert"`), plain http as
 * before (every hop still refused off public addresses), and NO source URL
 * on the file (a bot's file URL can carry its token in the path).
 *
 * THE BYTES (founder, 8 Dec 2026): up to 25 MB for every file, as the old
 * runner allowed: `bufferedMaxBytes` raises the buffered bound for this call
 * (a font keeps its own 5 MB), `maxBytes` keeps 25 MB the most for a streamed
 * MP4/WebM. Nothing else gets past 10 MB.
 */
export const CONNECTOR_ATTACHMENT_POLICY: MediaPolicy = {
  accept: "any-inert",
  maxBytes: CONNECTOR_BUFFERED_MAX_BYTES,
  bufferedMaxBytes: CONNECTOR_BUFFERED_MAX_BYTES,
  httpsOnly: false,
  keepSourceUrl: "none",
};

export interface HoldExternalMediaInput {
  sources: readonly MediaSource[];
  actor: MediaActor;
  /**
   * Where the file lives (see `MediaHome`). Absent: the actor's space, else
   * the default space. Owner-only is refused for `as: source-of` (a source
   * blob lives in a space): `no_workspace`.
   */
  home?: MediaHome;
  origin: MediaOrigin;
  policy?: MediaPolicy;
  /**
   * `file` (default): a new pod file per source (`title` names each one,
   * else the source's file name). `source-of`: the bytes become provenance
   * of an existing entity (store_file `attachToEntityId`); no file, no links
   * (`title` names the session artifact the attach records).
   */
  as?:
    | { kind: "file"; title?: string }
    | { kind: "source-of"; entityId: string; title?: string };
  /**
   * The whole budget of the call, every item and retry included, for a
   * caller that WAITS on it (`MEDIA_HOLD_DEADLINE_MS`): each fetch is cut to
   * what is left, and an item reached past it is `failed` (`timeout`),
   * never dropped. Absent: each attempt keeps only its own timeouts.
   */
  deadlineMs?: number;
  links?: {
    /** file --relation--> entity, through the governed relations door. */
    entities?: ReadonlyArray<{
      entityId: string;
      relation: string;
      /** This edge's own metadata (`HeldMediaLinkRequest`). */
      metadata?: Record<string, string>;
    }>;
    /** The message the media arrived on (REFERENCED context item). */
    channel?: { channelId: string; messageId: string };
  };
}

/** Test seams (default: the real doors). */
export interface HoldExternalMediaDeps extends AcquireDeps {
  createFile?: (
    stored: StoredDocument,
    params: GovernedFileEntityForDocumentParams
  ) => Promise<GovernedFileEntityResult>;
  attachSource?: (input: {
    userId: string;
    entityId: string;
    staged: StagedSourceBlob;
    workspaceId: string;
    sessionId?: string;
    expectedLabel?: string;
  }) => Promise<StoreEntitySourceBlobResult>;
  createRelation?: (
    input: RelationCreateInput,
    actor: MediaActor & { workspaceId: string | null }
  ) => Promise<unknown>;
  linkChannel?: (row: {
    channelId: string;
    messageId: string;
    fileEntityId: string;
    userId: string;
    workspaceId: string | null;
  }) => Promise<void>;
  defaultWorkspace?: (userId: string) => Promise<string | null>;
  /** Does the channel the media arrived in keep to whoever has it? */
  keepsToWhoHasIt?: (channelId: string) => Promise<boolean>;
  /** May this person write in the space? (asked for an explicit `home` only) */
  canWriteSpace?: (userId: string, workspaceId: string) => Promise<boolean>;
  rateLimit?: (key: string) => void;
  /**
   * Remove a document THIS call stored when its file was refused: the row and
   * every blob it owns. Answers whether it was removed (false: kept, because
   * an entity holds it). Default: `discardRefusedDocument`.
   */
  discardStored?: (documentId: string) => Promise<boolean>;
}

/**
 * The compensating cleanup of a refused file create: the `documents` row the
 * byte layer stored for THIS call (`outcome: "stored"`, never a reused one)
 * and its blobs, through the one door that removes both
 * (`deleteDocumentAndBlobs`). Kept when any entity holds the document (a
 * create that landed its row before it failed): a document an entity
 * references is never removed here. Never throws: a cleanup that fails is
 * logged and the document kept.
 */
export async function discardRefusedDocument(
  documentId: string,
  database: typeof db = db
): Promise<boolean> {
  try {
    const [held] = await database
      .select({ id: entities.id })
      .from(entities)
      .where(eq(entities.documentId, documentId))
      .limit(1);
    if (held) return false;
    const { deleteDocumentAndBlobs } =
      await import("../../utils/delete-document-and-blobs.js");
    await deleteDocumentAndBlobs(documentId);
    return true;
  } catch (err) {
    logger.warn(
      { err, documentId },
      "media-intake: the stored bytes of a refused file could not be removed"
    );
    return false;
  }
}

/**
 * The one sentence per failure a door says to its caller (moved from the
 * deleted `services/files/fetch-url-file.ts`; the vocabulary is
 * `MEDIA_INTAKE_FAILURES`). A complete table: a new reason stops the build.
 */
const FAILURE_WORDS: Record<MediaIntakeFailure, string> = {
  blocked:
    "the URL is not allowed (only public https addresses, also after a redirect)",
  expired: "the URL no longer serves the file (403, 404 or 410)",
  http_4xx: "the server refused the request",
  http_retry_later: "the server asked to try later",
  http_5xx: "the server failed",
  too_large: "the file is larger than the store accepts",
  empty: "the URL served no bytes",
  timeout: "the download took too long",
  fetch_failed: "the download failed",
  not_image: "the bytes are not an image",
  not_video: "the bytes are not a video",
  type_mismatch: "the file is not of the declared type",
  type_not_allowed: "this type of file is not allowed",
  blocked_host: "the URL's host is not one this call may fetch from",
  too_many: "more files than this call may hold",
  rate_limited: "too many files stored this minute (30/min), retry shortly",
  store_failed: "storing the file failed",
  store_unavailable: "the pod has no file storage configured",
  no_workspace: "there is no space to store the file in",
  denied: "the write was refused",
};

/** What a failed item tells its caller: its own words, else the reason's. */
export function heldMediaFailureSentence(item: HeldMediaItem): string {
  return (
    item.message ??
    FAILURE_WORDS[item.reason ?? "store_failed"] ??
    FAILURE_WORDS.store_failed
  );
}

/** The source's host, for the report and the log: never its path or query. */
function hostOf(source: MediaSource): string | undefined {
  if (!("url" in source)) return undefined;
  try {
    return new URL(source.url).hostname.toLowerCase();
  } catch {
    return undefined;
  }
}

/** The scheme/host policy, checked before a byte is fetched. */
function urlRefusal(
  url: string,
  httpsOnly: boolean,
  hosts: readonly string[] | undefined
): MediaIntakeFailure | null {
  let u: URL;
  try {
    u = new URL(url.trim());
  } catch {
    return "blocked";
  }
  if (u.protocol !== "https:" && (httpsOnly || u.protocol !== "http:")) {
    return "blocked";
  }
  if (hosts && !mediaHostAllowed(u.hostname, hosts)) return "blocked_host";
  return null;
}

/** A governed write's refusal, in the door's vocabulary. */
function refusalOf(err: unknown): MediaIntakeFailure {
  if (err instanceof TRPCError && err.code === "FORBIDDEN") return "denied";
  const code = (err as { code?: unknown } | null)?.code;
  if (code === "SOURCE_BLOB_DENIED" || code === "SOURCE_BLOB_NOT_OWNED") {
    return "denied";
  }
  return "store_failed";
}

/**
 * May this person write in this space? THE question the door asks of an
 * explicit `home` (the default of `canWriteSpace`). Exported so a caller that
 * pays for work before it reaches the door (the PDF verbs, before the engine
 * converts anything) asks the SAME question first, never a second membership
 * check; the door still asks it again, as the backstop.
 */
export async function personCanWriteSpace(
  userId: string,
  workspaceId: string,
  database: typeof db = db
): Promise<boolean> {
  const member = await getWorkspaceMembership(database, workspaceId, userId);
  return !!member && isSpaceWriteRole(member.role);
}

function messageOf(err: unknown): string | undefined {
  return err instanceof Error ? err.message : undefined;
}

function resolveDeps(deps: HoldExternalMediaDeps) {
  return {
    createFile:
      deps.createFile ??
      (async (
        stored: StoredDocument,
        params: GovernedFileEntityForDocumentParams
      ) => {
        const { createGovernedFileEntityForStoredDocument } =
          await import("../../routers/create-governed-file-entity.js");
        return createGovernedFileEntityForStoredDocument(stored, params);
      }),
    attachSource:
      deps.attachSource ??
      (async (
        input: Parameters<NonNullable<HoldExternalMediaDeps["attachSource"]>>[0]
      ) => {
        const { gateAndAttachStagedSourceBlob } =
          await import("../../utils/store-entity-source-blob.js");
        return gateAndAttachStagedSourceBlob({
          database: deps.database ?? db,
          ...input,
        });
      }),
    createRelation:
      deps.createRelation ??
      (async (
        input: RelationCreateInput,
        actor: MediaActor & { workspaceId: string | null }
      ) => {
        const { relationsRouter } = await import("../../routers/relations.js");
        // The acting agent rides the caller context: `relations.create`
        // gates on `ctx.agentUserId`, and an agent's edge is judged as the
        // agent's (the same context the PDF verbs build).
        const caller = relationsRouter.createCaller({
          db: deps.database ?? db,
          authenticated: true as const,
          userId: actor.userId,
          workspaceId: actor.workspaceId ?? undefined,
          agentUserId: actor.agentUserId ?? null,
          sessionId: actor.sessionId ?? null,
        } as unknown as Context);
        return caller.create(input);
      }),
    linkChannel:
      deps.linkChannel ??
      (async (
        row: Parameters<NonNullable<HoldExternalMediaDeps["linkChannel"]>>[0]
      ) => {
        // REFERENCED = "this object was attached to a message"; the unique
        // (channel, object, type, relationship) index makes re-runs no-ops.
        await (deps.database ?? db)
          .insert(channelContextItems)
          .values({
            channelId: row.channelId,
            objectType: ChannelContextObjectType.ENTITY,
            objectId: row.fileEntityId,
            relationshipType: ChannelContextRelationshipType.REFERENCED,
            sourceMessageId: row.messageId,
            userId: row.userId,
            workspaceId: row.workspaceId,
          })
          .onConflictDoNothing();
      }),
    canWriteSpace:
      deps.canWriteSpace ??
      ((userId: string, workspaceId: string) =>
        personCanWriteSpace(userId, workspaceId, deps.database ?? db)),
    defaultWorkspace:
      deps.defaultWorkspace ??
      ((userId: string) =>
        findUserDefaultWorkspaceId(deps.database ?? db, userId)),
    keepsToWhoHasIt:
      deps.keepsToWhoHasIt ??
      ((channelId: string) => keepsToWhoHasIt(deps.database ?? db, channelId)),
    rateLimit:
      deps.rateLimit ?? ((key: string) => checkHubRateLimit(key, "files")),
    discardStored:
      deps.discardStored ??
      ((documentId: string) =>
        discardRefusedDocument(documentId, deps.database ?? db)),
  };
}

function report(items: HeldMediaItem[]): HeldMediaReport {
  const count = (s: HeldMediaItem["status"]) =>
    items.filter((i) => i.status === s).length;
  return {
    items,
    held: count("held"),
    reused: count("reused"),
    proposed: count("proposed"),
    failed: count("failed"),
  };
}

/**
 * The properties the door writes on a file it holds (all optional,
 * read-only), camelCase like the `file` kind's own (`mimeType`, `fileSize`).
 */
function fileProperties(
  source: MediaSource,
  input: HoldExternalMediaInput
): Record<string, unknown> {
  const props: Record<string, unknown> = {};
  if (
    "url" in source &&
    (input.policy?.keepSourceUrl ?? "origin") === "origin"
  ) {
    const origin = mediaSourceOrigin(source.url);
    if (origin) props.sourceUrl = origin;
  }
  if (input.origin.kind === "capability") {
    props.sourceVerb = input.origin.verb;
    if (input.origin.provider) props.sourceProvider = input.origin.provider;
  }
  if (input.origin.kind === "connector" || input.origin.kind === "backfill") {
    props.sourceProvider = input.origin.provider;
  }
  const role = source.role ?? input.policy?.role;
  if (role) props.mediaRole = role;
  return props;
}

/**
 * Hold every source of one call. Never throws; one item per source, in order.
 */
export async function holdExternalMedia(
  input: HoldExternalMediaInput,
  deps: HoldExternalMediaDeps = {}
): Promise<HeldMediaReport> {
  const d = resolveDeps(deps);
  const policy = input.policy ?? {};
  const as: NonNullable<HoldExternalMediaInput["as"]> = input.as ?? {
    kind: "file",
  };
  const kinds = policy.kinds?.length ? policy.kinds : MEDIA_KINDS;
  const maxItems = Math.min(
    policy.maxItems ?? MEDIA_MAX_ITEMS_DEFAULT,
    MEDIA_MAX_ITEMS_CEILING
  );
  const httpsOnly = policy.httpsOnly ?? true;
  const now = deps.now ?? Date.now;
  const deadlineAt =
    input.deadlineMs === undefined ? undefined : now() + input.deadlineMs;
  const items: HeldMediaItem[] = [];
  const failRest = (from: number, reason: MediaIntakeFailure) => {
    for (let i = from; i < input.sources.length; i++) {
      const sourceHost = hostOf(input.sources[i]!);
      items[i] = {
        index: i,
        status: "failed",
        reason,
        ...(sourceHost ? { sourceHost } : {}),
        links: [],
      };
    }
  };

  // The home: named by the caller (owner-only = no space, never defaulted),
  // else the conversation's own (none, for one that keeps to whoever has it),
  // else the actor's space, else the person's default space.
  const ownerOnlyFile = input.home?.kind === "owner-only" && as.kind === "file";
  let ofConversation = false;
  let workspaceId: string | null;
  try {
    if (!input.home && as.kind === "file" && input.links?.channel) {
      ofConversation = await d.keepsToWhoHasIt(input.links.channel.channelId);
    }
    if (ofConversation || input.home?.kind === "owner-only") {
      workspaceId = null;
    } else if (input.home?.kind === "space") {
      workspaceId = input.home.workspaceId;
      // The door stamps the document in this space: an explicit home is
      // checked once against the person (an absent home is the caller's own
      // space and stays the caller's check, as before).
      if (!(await d.canWriteSpace(input.actor.userId, workspaceId))) {
        failRest(0, "denied");
        return finish(input, items);
      }
    } else {
      workspaceId =
        input.actor.workspaceId ??
        (await d.defaultWorkspace(input.actor.userId));
    }
  } catch (err) {
    logger.warn(
      { err, origin: input.origin.kind },
      "media-intake: workspace lookup failed"
    );
    failRest(0, "store_failed");
    return finish(input, items);
  }
  // No space is a refusal unless the file is owner-only; a source blob always
  // needs a space.
  if (!workspaceId && !ownerOnlyFile && !ofConversation) {
    failRest(0, "no_workspace");
    return finish(input, items);
  }
  const actor = { ...input.actor, workspaceId };
  // A capability's edge names its verb (the PDF verbs' `derived_from` edges
  // carried `{ verb }` before they came through this door).
  const edgeMetadata: Record<string, string> = {
    origin: input.origin.kind,
    ...(input.origin.kind === "capability" ? { verb: input.origin.verb } : {}),
  };
  // The asked links, as a proposed file's proposal carries them. An
  // owner-only file never carries a channel link (refused below, as now).
  const carriedChannel = ownerOnlyFile ? undefined : input.links?.channel;
  const heldLinksRecord: HeldMediaLinksRecord | undefined =
    input.links?.entities?.length || carriedChannel
      ? {
          workspaceId: actor.workspaceId,
          ...(input.links?.entities?.length
            ? {
                entities: input.links.entities.map((l) => ({
                  entityId: l.entityId,
                  relation: l.relation,
                  ...(l.metadata ? { metadata: l.metadata } : {}),
                })),
              }
            : {}),
          ...(carriedChannel
            ? {
                channel: {
                  channelId: carriedChannel.channelId,
                  messageId: carriedChannel.messageId,
                },
              }
            : {}),
          metadata: edgeMetadata,
        }
      : undefined;

  let index = 0;
  try {
    for (; index < input.sources.length; index++) {
      const source = input.sources[index]!;
      const item = await holdOne(source, index);
      items[index] = item;
      if (item.reason === "store_unavailable") {
        // No storage: nothing after this can be held either.
        failRest(index + 1, "store_unavailable");
        break;
      }
    }
  } catch (err) {
    logger.error(
      { err, origin: input.origin.kind, index },
      "media-intake: unexpected failure"
    );
    failRest(index, "store_failed");
  }
  return finish(input, items);

  async function holdOne(
    source: MediaSource,
    i: number
  ): Promise<HeldMediaItem> {
    const sourceHost = hostOf(source);
    const base = {
      index: i,
      ...(sourceHost ? { sourceHost } : {}),
      links: [] as HeldMediaLink[],
    };
    const failed = (
      reason: MediaIntakeFailure,
      message?: string
    ): HeldMediaItem => ({
      ...base,
      status: "failed",
      reason,
      ...(message ? { message } : {}),
    });

    if (i >= maxItems) return failed("too_many");
    if (deadlineAt !== undefined && now() >= deadlineAt) {
      return failed("timeout");
    }
    if ("url" in source) {
      const refused = urlRefusal(source.url, httpsOnly, policy.hosts);
      if (refused) return failed(refused);
    }
    if (
      input.origin.kind === "agent-store" ||
      input.origin.kind === "capability"
    ) {
      // Bound the unreviewed-upload vector (the POST /files bucket, THE one
      // limiter and its config), keyed on the acting caller: the agent, else
      // the person. A capability run holds what it hands back after every
      // delivered run (up to `MEDIA_MAX_ITEMS_CEILING` items each), so it
      // spends the same bucket per item; an item past it is `rate_limited`.
      try {
        d.rateLimit(actor.agentUserId ?? actor.userId);
      } catch {
        return failed("rate_limited");
      }
    }

    const acquired: AcquireResult = await acquireMediaBytes(
      {
        source,
        kinds,
        ...(policy.mimes ? { mimes: policy.mimes } : {}),
        ...(policy.maxBytes !== undefined ? { maxBytes: policy.maxBytes } : {}),
        ...(policy.bufferedMaxBytes !== undefined
          ? { bufferedMaxBytes: policy.bufferedMaxBytes }
          : {}),
        ...(policy.hosts ? { hosts: policy.hosts } : {}),
        ...(policy.accept ? { accept: policy.accept } : {}),
        httpsOnly,
        as:
          as.kind === "source-of"
            ? { kind: "source-of", entityId: as.entityId }
            : {
                kind: "file",
                // Reuse is floored on the call's space (the ledger lookup);
                // a key confined to ANOTHER space reuses nothing (its create
                // is refused anyway, never answered with a file it cannot see).
                // An owner-only file is never reused (no space to floor on),
                // but a conversation's is, among the person's own un-homed.
                reuse:
                  (actor.workspaceId !== null || ofConversation) &&
                  (actor.keyWorkspaceId == null ||
                    actor.keyWorkspaceId === actor.workspaceId),
                ...(as.title ? { title: as.title } : {}),
              },
        owner: {
          userId: actor.userId,
          workspaceId: actor.workspaceId,
          ...(actor.agentUserId ? { agentUserId: actor.agentUserId } : {}),
        },
        ...(deadlineAt !== undefined ? { deadlineAt } : {}),
      },
      deps
    );
    if (!acquired.ok) {
      if (acquired.cause) {
        logger.warn(
          { err: acquired.cause, index: i, reason: acquired.reason },
          "media-intake: store failed"
        );
      }
      return failed(acquired.reason, acquired.message);
    }
    const facts = {
      kind: acquired.kind,
      mime: acquired.mime,
      bytes: acquired.bytes,
    };
    const title = as.title ?? acquired.filename;

    // ── provenance of an existing entity (store_file attachToEntityId) ──
    if (acquired.outcome === "staged") {
      const target = as.kind === "source-of" ? as.entityId : "";
      let attached: StoreEntitySourceBlobResult;
      // Invariant: only a `source-of` call stages, and it has a space.
      if (actor.workspaceId === null) {
        throw new Error("a staged source blob always has a space");
      }
      try {
        attached = await d.attachSource({
          userId: actor.userId,
          entityId: target,
          staged: acquired.staged,
          workspaceId: actor.workspaceId,
          ...(actor.sessionId ? { sessionId: actor.sessionId } : {}),
          ...(actor.expectedLabel
            ? { expectedLabel: actor.expectedLabel }
            : {}),
        });
      } catch (err) {
        return failed(refusalOf(err), messageOf(err));
      }
      if (attached.status === "proposed") {
        return {
          ...base,
          ...facts,
          status: "proposed",
          attachedToEntityId: target,
          documentId: attached.staged.documentId,
          proposalId: attached.proposalId,
          reviewUrl: attached.reviewUrl,
        };
      }
      await recordSessionArtifact({
        sessionId: actor.sessionId ?? undefined,
        workspaceId: actor.workspaceId,
        userId: actor.userId,
        kind: "document",
        refId: attached.documentId,
        title,
        agentUserId: actor.agentUserId,
        expectedLabel: actor.expectedLabel,
      });
      return {
        ...base,
        ...facts,
        status: "held",
        attachedToEntityId: target,
        documentId: attached.documentId,
      };
    }

    // ── a pod file: reused, or minted through the governed create ──
    let fileEntityId: string;
    let documentId: string;
    let status: "held" | "reused";
    if (acquired.outcome === "reused") {
      fileEntityId = acquired.fileEntityId;
      documentId = acquired.documentId;
      status = "reused";
    } else {
      let created: GovernedFileEntityResult;
      try {
        created = await d.createFile(acquired.document, {
          mimeType: acquired.mime,
          filename: acquired.filename,
          title,
          userId: actor.userId,
          workspaceId: actor.workspaceId,
          ...(actor.agentUserId ? { agentUserId: actor.agentUserId } : {}),
          scopes: actor.scopes ?? DOOR_SCOPES,
          sessionId: actor.sessionId ?? null,
          keyType: actor.keyType ?? null,
          keyWorkspaceId: actor.keyWorkspaceId ?? null,
          ...(actor.expectedLabel
            ? { expectedLabel: actor.expectedLabel }
            : {}),
          properties: fileProperties(source, input),
          // A proposed file's links ride its proposal and are made on
          // approval (`entity/create` → `applyHeldMediaLinksOnApproval`).
          ...(heldLinksRecord ? { heldMediaLinks: heldLinksRecord } : {}),
        });
      } catch (err) {
        // The bytes were stored by THIS call (`stored` is always a fresh
        // row, a reused file never reaches the create); the entity was
        // refused, and nothing sweeps an unlinked document. Remove what this
        // call stored, unless an entity holds it.
        const removed = await d.discardStored(acquired.document.documentId);
        return {
          ...failed(refusalOf(err), messageOf(err)),
          ...(removed ? {} : { documentId: acquired.document.documentId }),
        };
      }
      if (created.status === "proposed") {
        const pending: HeldMediaLink[] = [
          ...(input.links?.entities ?? []).map((l) => ({
            target: l.entityId,
            relation: l.relation,
            state: "pending" as const,
          })),
          ...(input.links?.channel
            ? [
                ownerOnlyFile
                  ? ownerOnlyChannelRefusal(input.links.channel.channelId)
                  : {
                      target: input.links.channel.channelId,
                      relation: "channel",
                      state: "pending" as const,
                    },
              ]
            : []),
        ];
        return {
          ...base,
          ...facts,
          status: "proposed",
          documentId: created.documentId,
          ...(created.proposalId ? { proposalId: created.proposalId } : {}),
          ...(created.reviewUrl ? { reviewUrl: created.reviewUrl } : {}),
          links: pending,
        };
      }
      fileEntityId = created.fileEntityId;
      documentId = created.documentId;
      status = "held";
    }

    // ── links: applied on a reuse too (idempotent: one edge per triple) ──
    // The PDF verbs' `derived_from` edges are made here (`run-pdf-verb.ts`
    // hands its governed relations caller as `createRelation`): the same
    // governed relations door, the same honest states. The channel row below
    // moved from `connectors/ingest-inbound-attachments.ts`, which calls here.
    const links = await applyHeldMediaLinks({
      fileEntityId,
      links: input.links,
      workspaceId: actor.workspaceId,
      metadata: edgeMetadata,
      ownerOnly: ownerOnlyFile,
      createRelation: (relation) => d.createRelation(relation, actor),
      linkChannel: (row) =>
        d.linkChannel({
          ...row,
          userId: actor.userId,
          workspaceId: actor.workspaceId,
        }),
    });

    // `kind: "entity"`: a held file IS a `file`-profile entity (`artifacts.kind`
    // has no `file` value). Best-effort by contract; no-ops without a session.
    await recordSessionArtifact({
      sessionId: actor.sessionId ?? undefined,
      workspaceId: actor.workspaceId,
      userId: actor.userId,
      kind: "entity",
      refId: fileEntityId,
      title,
      agentUserId: actor.agentUserId,
      expectedLabel: actor.expectedLabel,
    });
    return { ...base, ...facts, status, fileEntityId, documentId, links };
  }
}

/** One structured line per item (host only), then the report. */
function finish(
  input: HoldExternalMediaInput,
  items: HeldMediaItem[]
): HeldMediaReport {
  for (const item of items) {
    logger.info(
      {
        origin: input.origin.kind,
        ...(input.origin.kind === "capability"
          ? { verb: input.origin.verb }
          : {}),
        ...(input.origin.kind !== "agent-store" && input.origin.provider
          ? { provider: input.origin.provider }
          : {}),
        index: item.index,
        status: item.status,
        ...(item.reason ? { reason: item.reason } : {}),
        ...(item.sourceHost ? { host: item.sourceHost } : {}),
        ...(item.kind
          ? { kind: item.kind, mime: item.mime, bytes: item.bytes }
          : {}),
        ...(item.fileEntityId ? { fileEntityId: item.fileEntityId } : {}),
        ...(item.proposalId ? { proposalId: item.proposalId } : {}),
      },
      "media-intake: item"
    );
  }
  return report(items);
}
