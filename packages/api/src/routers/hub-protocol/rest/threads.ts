/**
 * Hub Protocol REST — threads (a legacy-named facade over the `channels` table)
 *
 * A "thread" here IS a typed channel: every route below reads/writes the
 * `channels` table (`channelType="thread"` and friends). The `/threads/*` wire
 * paths and the `threadId` path params are KEPT for backward compatibility —
 * browser, CLI, and IS clients depend on them, so renaming the wire surface to
 * channel vocabulary is intentionally deferred (see WAVE4-ROUTES-REPORT (team pod)).
 * Internally the data is channel rows.
 *
 * Routes are wired via `app.openapi(routeDef, handler)` so request bodies /
 * params / query strings are validated against the per-route Zod schema BEFORE
 * the handler runs. Validation failures bubble up through the `defaultHook` set
 * on the parent `OpenAPIHono` (see hub-protocol-rest.ts).
 *
 * Mount order matters: `POST /threads/:threadId/messages.batch` is registered
 * BEFORE `POST /threads/:threadId/messages` so the literal `.batch` segment
 * wins over Hono's first-match dynamic param resolution.
 */

import { notifyRoomPost } from "../../../services/messaging/notify-room-post.js";
import { sessionContextStampRefusal } from "../../../services/focus-sessions/session-context-stamp.js";
import {
  ROOM_POST_META_KEY,
  roomPostMeta,
} from "../../../services/messaging/room-post-kind.js";
import {
  SESSION_POST_META_KEY,
  withoutServerOwnedMessageMeta,
} from "@synap-core/types/agents";
import {
  resolveSessionPost,
  sessionPostDeliveryNote,
  type ResolvedSessionPost,
} from "../../../services/messaging/session-post.js";
import {
  answerGrantWrite,
  recordOwnerRoomReply,
} from "../../../services/focus-sessions/session-answer.js";
import { resolveRoomSession } from "../../../services/messaging/room-session.js";
import {
  grantWriteDenial,
  type GrantWriteInput,
} from "../../../utils/grant-write-check.js";
import { postChannelMessage } from "../../../services/messaging/post-message.js";
import type { SlotAsk } from "@synap/playbooks";
import { createRoute, z } from "@hono/zod-openapi";
import {
  db,
  channels,
  messages,
  drizzleSql,
  eq,
  and,
  or,
  asc,
  desc,
  inArray,
  computeMessageHash,
  dispatchMessageEvent,
  oweMessageEvent,
  isUniqueViolation,
  type OwedMessageEvent,
} from "@synap/database";
import {
  ChannelType,
  MessageAuthorType,
  RoutedSource,
  type MessageRole,
} from "@synap/database/schema";

import { ErrorSchema, uuidQueryParam } from "./_codecs/_openapi.js";
import {
  CreateThreadRequestSchema,
  CreateThreadResponseSchema,
  LinkDocumentRequestSchema,
  LinkEntityRequestSchema,
  LooseObjectResponseSchema,
  MessageSchema,
  PostMessageBatchRequestSchema,
  PostMessageBatchResponseSchema,
  PostMessageRequestSchema,
  PostMessageResponseSchema,
  SuccessResponseSchema,
  ThreadBranchesResponseSchema,
  ThreadSchema,
  UpdateThreadContextRequestSchema,
} from "./_codecs/thread.js";
import {
  actingUserIdFor,
  getCaller,
  getUserAccessibleWorkspaceIds,
  hasScope,
  httpStatusForTrpcError,
  isUuid,
  logger,
  resolveActingContext,
  resolveActorId,
  type HubHono,
} from "./_shared.js";
import { jsonGoverned } from "../proposal-response.js";
import { getConfinedWorkspace } from "../confine-workspace.js";
import { mayWriteStoredRow } from "../../../utils/stored-row-write.js";
import {
  canUserSeeChannel,
  channelVisibilityWhere,
} from "../../../utils/channel-visibility.js";
import { CHANNEL_LINK_REFUSED } from "../../../services/channels/may-link-external-channel.js";
import { mayRegisterConversation } from "../../../services/connectors/sees-conversation.js";
import { queryChannelMessages } from "../../../utils/query-channel-messages.js";
import { triggerAutoRespond } from "../../../utils/trigger-auto-respond.js";
import {
  assertMessageAnchorAllowed,
  MessageAnchorSchema,
} from "../../../utils/message-anchor.js";

/**
 * Channel floor for the write doors in this file: the channel the caller may
 * reach, or null.
 *
 * Neither message door used to verify that the caller may reach `threadId` at
 * all: any key holding `hub-protocol.write` plus a known channel UUID could
 * append to that channel — and, with `autoRespond`, make an agent answer
 * inside it.
 *
 * The predicate is `channelVisibilityWhere` — the canonical channel access
 * predicate, the SAME one the list route below and `hub-protocol/sessions.ts`
 * (`assertChannelVisible`) floor on. It is deliberately not a new rule.
 *
 * ⚠️ It is a READ predicate: "can SEE the channel". The two message doors add
 * the key's WRITE grant on top (`roomPostGrantWrite`); a true write predicate
 * would additionally have to honor a read-only membership role
 * (`channel_members` carries no role column) and an archived/closed channel
 * state — neither of which is modelled yet.
 *
 * `userId` MUST be the AUTHENTICATED key owner (`c.get("userId")`), never a
 * body- or item-supplied author: a service key legitimately mirrors messages
 * authored by OTHER people into a channel its owner can see, and that
 * delegation is separately gated by `resolveActingContext`.
 *
 * A non-UUID `threadId` is rejected here rather than being bound into a
 * Postgres `uuid` comparison (which throws `invalid input syntax for type
 * uuid` and escapes as a bare 500) — the path param is validated as
 * `z.string()`, not `.uuid()`.
 */
async function callerMayWriteToChannel(
  channelId: string,
  userId: string
): Promise<{
  id: string;
  workspaceId: string | null;
  ownerId: string;
} | null> {
  if (!isUuid(channelId)) return null;
  const row = await db
    .select({
      id: channels.id,
      workspaceId: channels.workspaceId,
      ownerId: channels.userId,
    })
    .from(channels)
    .where(and(eq(channels.id, channelId), channelVisibilityWhere(userId)))
    .limit(1);
  return row[0] ?? null;
}

/**
 * The GRANT request a post into this channel is, for the two message-append
 * doors (plan "The run's room inside the app", lane 1, 9 Nov 2026). The floor
 * above only says the key's owner can SEE the channel; without this, a key
 * whose grant may merely READ a room could write in it, and a person's post
 * there answers the session's open question (`recordOwnerRoomReply`) without
 * the grant the answer door asks.
 *
 *  - a SESSION's room (`resolveRoomSession`, the one rule the answer loop and
 *    the room notifier use): `session.update` at the session's own space and
 *    project (a project-only session: a space its project uses) — the rung
 *    of answering its asks (`answerGrantWrite`), since
 *    talking in a session's room is taking part in that session;
 *  - any other channel: `message.create` on the channel's own workspace (D4,
 *    the rule of `assertChannelWrite`; null = a pod-wide channel = pod scope,
 *    so a key pinned to spaces fails closed).
 *
 * `grantWriteDenial` is a no-op without a grant (a signed-in session, the
 * IS delegation's full grant).
 */
async function roomPostGrantWrite(channel: {
  id: string;
  workspaceId: string | null;
}): Promise<GrantWriteInput> {
  const session = await resolveRoomSession(channel.id);
  if (session) return answerGrantWrite(session.id);
  return {
    subjectType: "message",
    action: "create",
    workspaceId: channel.workspaceId,
    data: { id: channel.id },
  };
}

/**
 * Anchor gate for the two message-append doors. Their `metadata` is an open
 * record (dispatch stamps `agentType` on it), so only the `anchor` key is held
 * to the shared contract in `utils/message-anchor.ts`: strict shape, and a
 * proposal it names must be visible to the acting user (and belong to the
 * session, on a session channel). The returned metadata carries the PARSED
 * anchor, so what is stored is exactly what was validated.
 */
async function gateMessageAnchor(
  metadata: Record<string, unknown> | undefined,
  channelId: string,
  userId: string
): Promise<
  | { ok: true; metadata: Record<string, unknown> | undefined }
  | { ok: false; status: 400 | 403 | 500; error: string }
> {
  if (!metadata || metadata.anchor === undefined) return { ok: true, metadata };
  const parsed = MessageAnchorSchema.safeParse(metadata.anchor);
  if (!parsed.success) {
    return { ok: false, status: 400, error: "Invalid metadata.anchor" };
  }
  try {
    await assertMessageAnchorAllowed({
      anchor: parsed.data,
      channelId,
      userId,
      // Agent door: owner-only session reads, as every Hub door.
      roster: false,
    });
  } catch (err) {
    const status = threadsStatus(err);
    return {
      ok: false,
      // An unknown proposal answers like an invisible one (403, as these doors
      // already do for an unreachable thread) — no existence oracle.
      status: status === 404 ? 403 : status,
      error: err instanceof Error ? err.message : "Anchor not allowed",
    };
  }
  return { ok: true, metadata: { ...metadata, anchor: parsed.data } };
}

/**
 * These routes' typed OpenAPI responses declare only 400/403/404/500, so an
 * actionable refusal (CONFLICT 409 / PRECONDITION_FAILED 412 from the shared
 * mapper) is answered as the 400 it is for this caller — never a 500.
 */
function threadsStatus(err: unknown): 400 | 403 | 404 | 500 {
  const status = httpStatusForTrpcError(err);
  return status === 409 || status === 412 ? 400 : status;
}

/**
 * The session a turn this request starts runs in: the request's VERIFIED
 * session (`sessionMiddleware`, the caller's own or one whose room they take
 * part in). A parallel sub-agent posts its task into a CHILD channel, and the
 * turn runs later, outside this request: without this, the pod found its
 * session only by that child channel (none), and the sub-agent's writes left
 * the parent run's rule. None named: the trigger looks the channel up, as
 * before.
 */
function requestSessionForTurn(c: { get: (key: string) => unknown }): {
  focusSessionId?: string;
} {
  const sessionId = c.get("sessionId");
  return typeof sessionId === "string" && sessionId
    ? { focusSessionId: sessionId }
    : {};
}

export function registerThreadsRoutes(app: HubHono): void {
  // ── GET /threads ────────────────────────────────────────────────────────
  // List chat threads for a user (with parentThreadId for tree construction).
  const listThreadsRoute = createRoute({
    method: "get",
    path: "/threads",
    tags: ["Threads"],
    summary: "List chat threads for a user",
    description:
      "Returns threads owned by `userId`, scoped to either the requested " +
      "`workspaceId` or all of the user's accessible workspaces (plus " +
      "pod-wide personal/feed channels).",
    request: {
      query: z.object({
        userId: z.string(),
        workspaceId: uuidQueryParam.optional(),
        limit: z.string().optional(),
      }),
    },
    responses: {
      200: {
        description: "Threads list",
        content: { "application/json": { schema: z.array(ThreadSchema) } },
      },
      400: {
        description: "Bad request",
        content: { "application/json": { schema: ErrorSchema } },
      },
      403: {
        description: "Forbidden",
        content: { "application/json": { schema: ErrorSchema } },
      },
      500: {
        description: "Internal error",
        content: { "application/json": { schema: ErrorSchema } },
      },
    },
  });

  app.openapi(listThreadsRoute, async (c) => {
    if (!hasScope(c.get("scopes") as string[], "hub-protocol.read")) {
      return c.json(
        { error: "Insufficient scope: hub-protocol.read required" },
        403
      );
    }
    const query = c.req.valid("query");
    // A hub-read key may only list threads for an identity it HOLDS — without
    // this, `?userId=<anyone>` fed straight into the visibility predicate.
    const userId = actingUserIdFor(c, query.userId);
    if (!userId) {
      return c.json(
        { error: "userId does not match the authenticated session" },
        403
      );
    }
    const workspaceId = query.workspaceId;
    const limit = parseInt(query.limit ?? "50", 10);
    try {
      let whereClause;
      const podWideFilter = or(
        eq(channels.channelType, ChannelType.PERSONAL),
        eq(channels.channelType, ChannelType.FEED)
      );

      const visibility = channelVisibilityWhere(userId);
      if (workspaceId) {
        whereClause = and(
          visibility,
          or(eq(channels.workspaceId, workspaceId), podWideFilter)
        );
      } else {
        const accessibleWsIds = await getUserAccessibleWorkspaceIds(userId);
        whereClause = and(
          visibility,
          or(
            ...(accessibleWsIds.length > 0
              ? [inArray(channels.workspaceId, accessibleWsIds)]
              : []),
            podWideFilter
          )
        );
      }
      const channelRows = await db
        .select({
          id: channels.id,
          title: channels.title,
          assignedAgentId: channels.assignedAgentId,
          parentChannelId: channels.parentChannelId,
          branchPurpose: channels.branchPurpose,
          contextSummary: channels.contextSummary,
          createdAt: channels.createdAt,
          updatedAt: channels.updatedAt,
        })
        .from(channels)
        .where(whereClause)
        .orderBy(desc(channels.updatedAt))
        .limit(Math.min(limit, 200));
      return c.json(channelRows, 200);
    } catch (err) {
      logger.error({ err, userId }, "listThreads failed");
      return c.json(
        { error: err instanceof Error ? err.message : "Unknown error" },
        httpStatusForTrpcError(err) as never
      );
    }
  });

  // ── GET /threads/:threadId/context ──────────────────────────────────────
  const getThreadContextRoute = createRoute({
    method: "get",
    path: "/threads/{threadId}/context",
    tags: ["Threads"],
    summary: "Get a thread's context summary + linked items",
    request: {
      params: z.object({ threadId: z.string() }),
      query: z.object({
        recentEntities: z
          .enum(["true", "false"])
          .optional()
          .describe(
            "`false`: the caller's 10 recent entities are not read and `recentEntities` is empty. Default: read."
          ),
      }),
    },
    responses: {
      200: {
        description: "Context envelope",
        content: { "application/json": { schema: LooseObjectResponseSchema } },
      },
      400: {
        description: "Bad request",
        content: { "application/json": { schema: ErrorSchema } },
      },
      403: {
        description: "Forbidden",
        content: { "application/json": { schema: ErrorSchema } },
      },
      404: {
        description: "Thread not found",
        content: { "application/json": { schema: ErrorSchema } },
      },
      500: {
        description: "Internal error",
        content: { "application/json": { schema: ErrorSchema } },
      },
    },
  });

  app.openapi(getThreadContextRoute, async (c) => {
    if (!hasScope(c.get("scopes"), "hub-protocol.read")) {
      return c.json({ error: "Missing scope: hub-protocol.read" }, 403);
    }
    const { threadId } = c.req.valid("param");
    try {
      const caller = await getCaller(c);
      const result = await caller.context.getThreadContext({
        threadId,
        ...(c.req.valid("query").recentEntities === "false"
          ? { includeRecentEntities: false }
          : {}),
      });
      return c.json(result as Record<string, unknown>, 200);
    } catch (err) {
      logger.error({ err, threadId }, "getThreadContext failed");
      return c.json(
        { error: err instanceof Error ? err.message : "Unknown error" },
        threadsStatus(err)
      );
    }
  });

  // ── PATCH /threads/:threadId/context ────────────────────────────────────
  const updateThreadContextRoute = createRoute({
    method: "patch",
    path: "/threads/{threadId}/context",
    tags: ["Threads"],
    summary: "Update a thread's context summary or personality fingerprint",
    request: {
      params: z.object({ threadId: z.string() }),
      body: {
        content: {
          "application/json": { schema: UpdateThreadContextRequestSchema },
        },
      },
    },
    responses: {
      200: {
        description: "Updated",
        content: { "application/json": { schema: SuccessResponseSchema } },
      },
      403: {
        description: "Forbidden",
        content: { "application/json": { schema: ErrorSchema } },
      },
      500: {
        description: "Internal error",
        content: { "application/json": { schema: ErrorSchema } },
      },
    },
  });

  app.openapi(updateThreadContextRoute, async (c) => {
    if (!hasScope(c.get("scopes"), "hub-protocol.write")) {
      return c.json({ error: "Missing scope: hub-protocol.write" }, 403);
    }
    const { threadId } = c.req.valid("param");
    const body = c.req.valid("json");
    // SECURITY — the channel write floor, BEFORE either branch: the
    // fingerprint branch below writes the row directly, and both used to
    // accept any channel id (the summary + fingerprint are injected into that
    // channel's next AI turn). Same floor + answer as the message-append
    // doors in this file — see `callerMayWriteToChannel`.
    const authUserId = c.get("userId") as string | undefined;
    const thread = authUserId
      ? await callerMayWriteToChannel(threadId, authUserId)
      : null;
    if (!authUserId || !thread) {
      return c.json({ error: "Thread not found or not accessible" }, 403);
    }
    // Seeing a thread is not changing it: its owner, or a writer in its space.
    if (!(await mayWriteStoredRow(authUserId, thread))) {
      return c.json(
        {
          error:
            "Changing a conversation's context needs to own it, or write access in its space. Nothing was changed.",
        },
        403
      );
    }
    try {
      if (body.contextSummary !== undefined) {
        const caller = await getCaller(c);
        await caller.context.updateThreadContext({
          threadId,
          contextSummary: body.contextSummary ?? "",
        });
      }
      if (body.personalityFingerprint !== undefined) {
        await db
          .update(channels)
          .set({
            metadata: drizzleSql`COALESCE(metadata, '{}'::jsonb) || jsonb_build_object(
            'personalityFingerprint', ${body.personalityFingerprint}::text,
            'personalityFingerprintAt', ${new Date().toISOString()}::text
          )`,
          })
          .where(eq(channels.id, threadId));
      }
      return c.json({ success: true }, 200);
    } catch (err) {
      logger.error({ err, threadId }, "updateThreadContext failed");
      return c.json(
        { error: err instanceof Error ? err.message : "Unknown error" },
        httpStatusForTrpcError(err) as never
      );
    }
  });

  // ── POST /threads/:threadId/link-entity ─────────────────────────────────
  const linkEntityRoute = createRoute({
    method: "post",
    path: "/threads/{threadId}/link-entity",
    tags: ["Threads"],
    summary: "Link an entity to a thread",
    request: {
      params: z.object({ threadId: z.string() }),
      body: {
        content: {
          "application/json": { schema: LinkEntityRequestSchema },
        },
      },
    },
    responses: {
      200: {
        description: "Link result",
        content: { "application/json": { schema: LooseObjectResponseSchema } },
      },
      202: {
        // ONE proposal shape on every hub door (proposal-response.ts): a link
        // that became a proposal is success, and carries its review link.
        description:
          "Proposed for review — `{ status: 'proposed', proposalId, reviewUrl }`",
        content: { "application/json": { schema: LooseObjectResponseSchema } },
      },
      400: {
        description: "Bad request",
        content: { "application/json": { schema: ErrorSchema } },
      },
      403: {
        description: "Forbidden",
        content: { "application/json": { schema: ErrorSchema } },
      },
      404: {
        description: "Thread not found",
        content: { "application/json": { schema: ErrorSchema } },
      },
      500: {
        description: "Internal error",
        content: { "application/json": { schema: ErrorSchema } },
      },
    },
  });

  app.openapi(linkEntityRoute, async (c) => {
    if (!hasScope(c.get("scopes") as string[], "hub-protocol.write")) {
      return c.json(
        { error: "Insufficient scope: hub-protocol.write required" },
        403
      );
    }
    const { threadId } = c.req.valid("param");
    const body = c.req.valid("json");
    try {
      // SECURITY — acting identity MUST come from the verified auth context,
      // never `body.userId` directly (governed-agent-write → ungoverned-
      // operator-write IDOR). Mirrors POST /profiles / POST /property-defs.
      const acting = await resolveActingContext(c, { userId: body.userId });
      if (!acting.ok) return c.json({ error: acting.error }, acting.status);
      // Body wins, else the authenticated key's agent — an agent key that does
      // not echo its own id must not resolve as the human.
      const resolvedAgentUserId =
        body.agentUserId || (c.get("agentUserId") as string | undefined);
      const actorResolution = await resolveActorId(
        resolvedAgentUserId,
        acting.userId
      );
      if ("error" in actorResolution)
        return c.json({ error: actorResolution.error }, 400);
      const caller = await getCaller(c);
      const result = await caller.linking.linkEntity({
        userId: acting.userId,
        ...(resolvedAgentUserId ? { agentUserId: resolvedAgentUserId } : {}),
        threadId,
        entityId: body.entityId,
        relationshipType: body.relationshipType ?? "referenced",
        sourceMessageId: body.sourceMessageId,
      });
      return jsonGoverned(c, result as Record<string, unknown>);
    } catch (err) {
      logger.error({ err, threadId }, "linkEntity failed");
      return c.json(
        { error: err instanceof Error ? err.message : "Unknown error" },
        threadsStatus(err)
      );
    }
  });

  // ── POST /threads/:threadId/link-document ───────────────────────────────
  const linkDocumentRoute = createRoute({
    method: "post",
    path: "/threads/{threadId}/link-document",
    tags: ["Threads"],
    summary: "Link a document to a thread",
    request: {
      params: z.object({ threadId: z.string() }),
      body: {
        content: {
          "application/json": { schema: LinkDocumentRequestSchema },
        },
      },
    },
    responses: {
      200: {
        description: "Link result",
        content: { "application/json": { schema: LooseObjectResponseSchema } },
      },
      202: {
        // ONE proposal shape on every hub door (proposal-response.ts): a link
        // that became a proposal is success, and carries its review link.
        description:
          "Proposed for review — `{ status: 'proposed', proposalId, reviewUrl }`",
        content: { "application/json": { schema: LooseObjectResponseSchema } },
      },
      400: {
        description: "Bad request",
        content: { "application/json": { schema: ErrorSchema } },
      },
      403: {
        description: "Forbidden",
        content: { "application/json": { schema: ErrorSchema } },
      },
      404: {
        description: "Thread not found",
        content: { "application/json": { schema: ErrorSchema } },
      },
      500: {
        description: "Internal error",
        content: { "application/json": { schema: ErrorSchema } },
      },
    },
  });

  app.openapi(linkDocumentRoute, async (c) => {
    if (!hasScope(c.get("scopes") as string[], "hub-protocol.write")) {
      return c.json(
        { error: "Insufficient scope: hub-protocol.write required" },
        403
      );
    }
    const { threadId } = c.req.valid("param");
    const body = c.req.valid("json");
    try {
      // SECURITY — acting identity MUST come from the verified auth context,
      // never `body.userId` directly (governed-agent-write → ungoverned-
      // operator-write IDOR). Mirrors POST /profiles / POST /property-defs.
      const acting = await resolveActingContext(c, { userId: body.userId });
      if (!acting.ok) return c.json({ error: acting.error }, acting.status);
      // Body wins, else the authenticated key's agent — an agent key that does
      // not echo its own id must not resolve as the human.
      const resolvedAgentUserId =
        body.agentUserId || (c.get("agentUserId") as string | undefined);
      const actorResolution = await resolveActorId(
        resolvedAgentUserId,
        acting.userId
      );
      if ("error" in actorResolution)
        return c.json({ error: actorResolution.error }, 400);
      const caller = await getCaller(c);
      const result = await caller.linking.linkDocument({
        userId: acting.userId,
        ...(resolvedAgentUserId ? { agentUserId: resolvedAgentUserId } : {}),
        threadId,
        documentId: body.documentId,
        relationshipType: body.relationshipType ?? "referenced",
        sourceMessageId: body.sourceMessageId,
      });
      return jsonGoverned(c, result as Record<string, unknown>);
    } catch (err) {
      logger.error({ err, threadId }, "linkDocument failed");
      return c.json(
        { error: err instanceof Error ? err.message : "Unknown error" },
        threadsStatus(err)
      );
    }
  });

  // ── POST /threads ───────────────────────────────────────────────────────
  // Creates a new chat thread, OR upserts on (externalSource, externalId)
  // when both are provided.
  //
  // Upsert semantics:
  //   - If externalSource + externalId are both set, we look up an existing
  //     channel with that pair owned by the same userId. On hit we return
  //     `{ id, title, reused: true }` with HTTP 200. This lets sidecar
  //     pipelines (Open WebUI, etc.) idempotently mirror conversations
  //     without an in-process cache that resets on container restart.
  //   - On insert race, the partial unique index
  //     `channels_external_source_id_unique` raises a 23505 unique violation;
  //     we catch it, re-SELECT, and return that surviving row.
  const createThreadRoute = createRoute({
    method: "post",
    path: "/threads",
    tags: ["Threads"],
    summary: "Create or upsert a thread",
    description:
      "Creates a new thread, OR upserts on (externalSource, externalId) when " +
      "both are provided. Race-safe via partial unique index. Supports `Idempotency-Key`.",
    request: {
      body: {
        content: {
          "application/json": { schema: CreateThreadRequestSchema },
        },
      },
    },
    responses: {
      200: {
        description: "Thread created or reused",
        content: {
          "application/json": { schema: CreateThreadResponseSchema },
        },
      },
      400: {
        description: "Bad request",
        content: { "application/json": { schema: ErrorSchema } },
      },
      403: {
        description: "Forbidden",
        content: { "application/json": { schema: ErrorSchema } },
      },
      500: {
        description: "Internal error",
        content: { "application/json": { schema: ErrorSchema } },
      },
    },
  });

  app.openapi(createThreadRoute, async (c) => {
    if (!hasScope(c.get("scopes") as string[], "hub-protocol.write")) {
      return c.json(
        { error: "Insufficient scope: hub-protocol.write required" },
        403
      );
    }
    const body = c.req.valid("json");
    // Item 3 Part 3: positively pin a bound service key to its workspace
    // BEFORE it reaches resolveActingContext. CreateThreadRequestSchema
    // requires workspaceId (z.string()). A mismatching bound key throws
    // FORBIDDEN → surface 403, not a blanket 500.
    let clampedWorkspaceId: string;
    try {
      clampedWorkspaceId = getConfinedWorkspace(c, body.workspaceId) as string;
    } catch (err) {
      if ((err as { code?: unknown })?.code === "FORBIDDEN")
        return c.json(
          { error: err instanceof Error ? err.message : "Forbidden" },
          403
        );
      throw err;
    }
    // SECURITY — acting identity MUST come from the verified auth context,
    // never `body.userId` directly (governed-agent-write → ungoverned-
    // operator-write IDOR). Mirrors POST /profiles / POST /property-defs.
    const acting = await resolveActingContext(c, {
      userId: body.userId,
      workspaceId: clampedWorkspaceId,
    });
    if (!acting.ok) return c.json({ error: acting.error }, acting.status);
    if (!acting.workspaceId) {
      return c.json({ error: "workspaceId is required" }, 400);
    }
    const userId = acting.userId;
    const workspaceId = acting.workspaceId;

    // A session-context stamp is the session OWNER's to write
    // (`session-context-stamp.ts`).
    const stampRefusal = await sessionContextStampRefusal({
      userId,
      contextObjectType: body.contextObjectType,
      contextObjectId: body.contextObjectId,
    });
    if (stampRefusal) return c.json({ error: stampRefusal }, 403);

    const hasExternalKey =
      typeof body.externalSource === "string" &&
      body.externalSource.length > 0 &&
      typeof body.externalId === "string" &&
      body.externalId.length > 0;

    try {
      // A key of the pod's mailbox is a pod admin's to hold: its mail lands there.
      if (
        hasExternalKey &&
        !(await mayRegisterConversation(userId, body.externalSource as string))
      )
        return c.json({ error: CHANNEL_LINK_REFUSED }, 403);
      // Fast path: existing dedup row owned by the same caller
      if (hasExternalKey) {
        const existing = await db.query.channels.findFirst({
          where: and(
            eq(channels.externalSource, body.externalSource as string),
            eq(channels.externalId, body.externalId as string),
            eq(channels.userId, userId)
          ),
          columns: { id: true, title: true },
        });
        if (existing) {
          return c.json(
            {
              id: existing.id,
              title: existing.title,
              reused: true,
            },
            200
          );
        }
      }

      const { randomUUID } = await import("crypto");
      const threadId = randomUUID();
      try {
        const [thread] = await db
          .insert(channels)
          .values({
            id: threadId,
            userId,
            workspaceId,
            title: body.title ?? "New Thread",
            parentChannelId: body.parentChannelId ?? null,
            assignedAgentId: body.agentId ?? null,
            branchPurpose: body.branchPurpose ?? null,
            contextObjectType: body.contextObjectType ?? null,
            contextObjectId: body.contextObjectId ?? null,
            ...(hasExternalKey
              ? {
                  externalSource: body.externalSource,
                  externalId: body.externalId,
                }
              : {}),
          })
          .returning();
        return c.json({ id: thread.id, title: thread.title }, 200);
      } catch (insertErr) {
        // Concurrent insert hit the partial unique index — recover by SELECT.
        if (hasExternalKey && isUniqueViolation(insertErr)) {
          const existing = await db.query.channels.findFirst({
            where: and(
              eq(channels.externalSource, body.externalSource as string),
              eq(channels.externalId, body.externalId as string)
            ),
            columns: { id: true, title: true },
          });
          if (existing) {
            // The outside id may be another person's conversation: it is
            // answered only to someone who may read it, else refused with the
            // sentence `POST /channels` uses, naming nothing.
            if (!(await canUserSeeChannel(db, existing.id, userId))) {
              return c.json({ error: CHANNEL_LINK_REFUSED }, 403);
            }
            return c.json(
              {
                id: existing.id,
                title: existing.title,
                reused: true,
              },
              200
            );
          }
        }
        throw insertErr;
      }
    } catch (err) {
      logger.error({ err }, "createThread failed");
      return c.json(
        { error: err instanceof Error ? err.message : "Unknown error" },
        httpStatusForTrpcError(err) as never
      );
    }
  });

  // ── GET /threads/:threadId/branches ─────────────────────────────────────
  const getThreadBranchesRoute = createRoute({
    method: "get",
    path: "/threads/{threadId}/branches",
    tags: ["Threads"],
    summary: "List active branches under a thread",
    request: { params: z.object({ threadId: z.string() }) },
    responses: {
      200: {
        description: "Branches",
        content: {
          "application/json": { schema: ThreadBranchesResponseSchema },
        },
      },
      403: {
        description: "Forbidden",
        content: { "application/json": { schema: ErrorSchema } },
      },
      500: {
        description: "Internal error",
        content: { "application/json": { schema: ErrorSchema } },
      },
    },
  });

  app.openapi(getThreadBranchesRoute, async (c) => {
    if (!hasScope(c.get("scopes") as string[], "hub-protocol.read")) {
      return c.json(
        { error: "Insufficient scope: hub-protocol.read required" },
        403
      );
    }
    const { threadId } = c.req.valid("param");
    // The caller's channel floor — this listed the branches of ANY thread for
    // any hub key (2026-10-06 inventory).
    const userId = c.get("userId") as string | undefined;
    if (!userId) return c.json({ error: "Unauthenticated" }, 403);
    try {
      const branches = await db
        .select({
          channelId: channels.id,
          branchPurpose: channels.branchPurpose,
          status: channels.status,
        })
        .from(channels)
        .where(
          and(
            eq(channels.parentChannelId, threadId),
            eq(channels.status, "active"),
            channelVisibilityWhere(userId)
          )
        )
        .orderBy(asc(channels.createdAt));
      return c.json({ branches }, 200);
    } catch (err) {
      logger.error({ err, threadId }, "getBranches failed");
      return c.json(
        { error: err instanceof Error ? err.message : "Unknown error" },
        httpStatusForTrpcError(err) as never
      );
    }
  });

  // ── GET /threads/:threadId/messages ─────────────────────────────────────
  // A channel's messages, gated by the caller's channel floor AND its key's
  // grant (`channelVisibilityWhere` through the one history door). Until the
  // channels wave this door passed no userId ("pre-authorized by the scope
  // gate"), so any key with hub-protocol.read and a channel id read that
  // channel, whoever's it was. An unreadable or unknown channel is a 404.
  //
  // Paging (optional): `limit` returns the newest `limit` messages (before
  // `before` when given), oldest first. `before` is an ISO time; `beforeId`,
  // the id of the message a page ended on, breaks a tie of instants exactly.
  // No `limit` keeps the old answer: every message, oldest first.
  const getThreadMessagesRoute = createRoute({
    method: "get",
    path: "/threads/{threadId}/messages",
    tags: ["Threads"],
    summary: "List messages in a thread",
    request: {
      params: z.object({ threadId: z.string() }),
      query: z.object({
        limit: z.coerce
          .number()
          .int()
          .min(1)
          .max(200)
          .optional()
          .describe(
            "Return the newest N messages (oldest first). Omit for every message."
          ),
        before: z
          .string()
          .datetime({ offset: true })
          .optional()
          .describe("ISO time: only messages strictly before it."),
        beforeId: uuidQueryParam
          .optional()
          .describe(
            "The id of the message a page ended on: pages exactly before it (breaks a tie of instants)."
          ),
      }),
    },
    responses: {
      200: {
        description: "Messages",
        content: { "application/json": { schema: z.array(MessageSchema) } },
      },
      400: {
        description: "Bad request",
        content: { "application/json": { schema: ErrorSchema } },
      },
      403: {
        description: "Forbidden",
        content: { "application/json": { schema: ErrorSchema } },
      },
      404: {
        description: "No channel the caller can read",
        content: { "application/json": { schema: ErrorSchema } },
      },
      500: {
        description: "Internal error",
        content: { "application/json": { schema: ErrorSchema } },
      },
    },
  });

  app.openapi(getThreadMessagesRoute, async (c) => {
    if (!hasScope(c.get("scopes") as string[], "hub-protocol.read")) {
      return c.json(
        { error: "Insufficient scope: hub-protocol.read required" },
        403
      );
    }
    const { threadId } = c.req.valid("param");
    const { limit, before, beforeId } = c.req.valid("query");
    const userId = c.get("userId") as string | undefined;
    if (!userId) return c.json({ error: "Unauthenticated" }, 403);
    if (!isUuid(threadId)) {
      return c.json({ error: "Channel not found or access denied" }, 404);
    }
    const beforePoint =
      before || beforeId
        ? {
            ...(before ? { at: new Date(before) } : {}),
            ...(beforeId ? { id: beforeId } : {}),
          }
        : undefined;
    try {
      // Through the one door: the channel floor + the key's grant (userId),
      // and never a soft-deleted or ephemeral row.
      const msgs = await queryChannelMessages<
        Pick<
          typeof messages.$inferSelect,
          | "id"
          | "role"
          | "content"
          | "userId"
          | "timestamp"
          | "sessionId"
          | "authorType"
          | "metadata"
          | "direction"
          | "deliveryStatus"
          | "externalSource"
          | "externalMessageId"
        >
      >(db, {
        channelId: threadId,
        userId,
        // A page is the newest `limit` before the point: read newest first,
        // then hand it back oldest first like the unpaged answer.
        order: limit !== undefined ? "desc" : "asc",
        ...(limit !== undefined ? { limit } : {}),
        ...(beforePoint ? { before: beforePoint } : {}),
        columns: {
          id: true,
          role: true,
          content: true,
          userId: true,
          timestamp: true,
          sessionId: true,
          authorType: true,
          metadata: true,
          direction: true,
          deliveryStatus: true,
          externalSource: true,
          externalMessageId: true,
        },
      });
      return c.json(limit !== undefined ? msgs.reverse() : msgs, 200);
    } catch (err) {
      const status = threadsStatus(err);
      if (status !== 404)
        logger.error({ err, threadId }, "getThreadMessages failed");
      return c.json(
        { error: err instanceof Error ? err.message : "Unknown error" },
        status as never
      );
    }
  });

  // ── POST /threads/:threadId/messages.batch ──────────────────────────────
  // Insert N messages for a thread in a single transaction. Use cases:
  //   - Sidecar pipelines mirroring an entire conversation in one shot
  //   - Importers replaying historical chat logs
  //
  // Limits & guarantees:
  //   - 1..100 messages per request (enforced server-side via Zod)
  //   - All inserts run inside a single Drizzle transaction — partial
  //     batches roll back on any per-row failure (validation or DB).
  //   - Hash matches the single-message endpoint exactly:
  //     sha256(JSON.stringify({threadId, content, role})).
  //   - autoRespond fires for AT MOST ONE user message — the LAST in the
  //     batch — so a 50-message replay does not spawn 50 IS jobs.
  //
  // MUST be registered before the dynamic `/threads/:threadId/messages`
  // route so Hono matches `messages.batch` literally.
  const postMessagesBatchRoute = createRoute({
    method: "post",
    path: "/threads/{threadId}/messages.batch",
    tags: ["Threads"],
    summary: "Append up to 100 messages atomically",
    description:
      "All inserts run in a single Drizzle transaction. autoRespond fires for " +
      "AT MOST ONE message — the LAST user message in the batch. Supports `Idempotency-Key`.",
    request: {
      params: z.object({ threadId: z.string() }),
      body: {
        content: {
          "application/json": { schema: PostMessageBatchRequestSchema },
        },
      },
    },
    responses: {
      200: {
        description: "Inserted message ids",
        content: {
          "application/json": { schema: PostMessageBatchResponseSchema },
        },
      },
      400: {
        description: "Bad request",
        content: { "application/json": { schema: ErrorSchema } },
      },
      403: {
        description: "Forbidden",
        content: { "application/json": { schema: ErrorSchema } },
      },
      500: {
        description: "Internal error",
        content: { "application/json": { schema: ErrorSchema } },
      },
    },
  });

  app.openapi(postMessagesBatchRoute, async (c) => {
    if (!hasScope(c.get("scopes") as string[], "hub-protocol.write")) {
      return c.json(
        { error: "Insufficient scope: hub-protocol.write required" },
        403
      );
    }
    const { threadId } = c.req.valid("param");
    const body = c.req.valid("json");
    const items = body.messages;
    // Schema enforces min(1), max(100), and per-item required fields.

    try {
      // WRITE FLOOR — the caller must be able to reach this channel, and its
      // key's grant must allow a post in it, BEFORE any identity work or
      // insert. See `callerMayWriteToChannel` (why the floor is the
      // authenticated key owner) and `roomPostGrantWrite` (the grant).
      const authUserId = c.get("userId") as string | undefined;
      if (!authUserId) return c.json({ error: "Unauthenticated" }, 403);
      const room = await callerMayWriteToChannel(threadId, authUserId);
      if (!room) {
        return c.json({ error: "Thread not found or not accessible" }, 403);
      }
      // The key's WRITE grant on this room (`roomPostGrantWrite`).
      const denial = await grantWriteDenial(await roomPostGrantWrite(room));
      if (denial) return c.json({ error: denial }, 403);

      // SECURITY — the acting identity of EVERY item MUST come from the
      // verified auth context, never the per-item `userId` (governed-agent-
      // write → ungoverned-operator-write IDOR). Same door, same semantics as
      // the single-message route below: a service key may still delegate (this
      // door mirrors a whole conversation, whose turns belong to several
      // people), while any other key may only write as itself.
      const actingUserIds: string[] = [];
      for (const m of items) {
        const acting = await resolveActingContext(c, { userId: m.userId });
        if (!acting.ok) return c.json({ error: acting.error }, acting.status);
        actingUserIds.push(acting.userId);
      }

      // Every anchored item is gated for ITS acting user — a batch must not be
      // a way to pin one comment the single door would refuse.
      const metadataByIndex: Array<Record<string, unknown> | undefined> = [];
      for (let i = 0; i < items.length; i++) {
        const anchorGate = await gateMessageAnchor(
          items[i].metadata,
          threadId,
          actingUserIds[i]
        );
        if (!anchorGate.ok) {
          return c.json({ error: anchorGate.error }, anchorGate.status);
        }
        // `roomPost`, `sessionPost` and `routeChoice` are server-owned —
        // never accepted from a batch caller (a batch carries no coordination
        // post, and a forged `routeChoice` would draw a chip that starts a
        // turn on a message the caller picked).
        metadataByIndex.push(
          withoutServerOwnedMessageMeta(anchorGate.metadata)
        );
      }

      // ATTRIBUTION — mirrors the single-message door below: the agent id comes
      // ONLY from the verified auth context (a body-supplied one would be
      // spoofable), and `routedSource` MUST accompany `routedTeammateId` or the
      // UI resolver drops the attribution entirely. Without this the batch door
      // writes UNATTRIBUTED rows into the very same channel whose
      // single-message rows are attributed.
      // ⚠️ `sessionId` is deliberately NOT written here either — see the
      // single-message handler for why (focus-session id vs `sessions` FK).
      const ctxAgentUserId = c.get("agentUserId") as string | undefined;

      const { randomUUID } = await import("crypto");

      const prepared = items.map((m, i) => {
        const id = randomUUID();
        // Canonical tamper-hash: computeMessageHash(id, content) — the ONE
        // formula (see @synap/database message-hash.ts).
        const hash = computeMessageHash(id, m.content);
        const row: typeof messages.$inferInsert & { id: string } = {
          id,
          channelId: threadId,
          role: m.role as MessageRole,
          content: m.content,
          userId: actingUserIds[i],
          authorType: ctxAgentUserId
            ? MessageAuthorType.AI_AGENT
            : MessageAuthorType.HUMAN,
          ...(ctxAgentUserId
            ? {
                routedTeammateId: ctxAgentUserId,
                routedSource: RoutedSource.DIRECT,
              }
            : {}),
          hash,
          ...(metadataByIndex[i] ? { metadata: metadataByIndex[i] } : {}),
        };
        return row;
      });

      // Keystone fact, owed with the batch (W-b): one fact per landed row,
      // in the batch's own transaction — this door mirrors/imports a whole
      // conversation, so direction follows each item's own role (user = the
      // mirrored human/external side = inbound; assistant/system = the
      // agent/system side = outbound). No workspaceId/entityId lookup here —
      // honest absence over a per-item query (mirrors post-message.ts).
      const { messageIds, owed } = await db.transaction(async (tx) => {
        const inserted: string[] = [];
        const facts: OwedMessageEvent[] = [];
        for (let i = 0; i < prepared.length; i++) {
          await tx.insert(messages).values(prepared[i]);
          inserted.push(prepared[i].id);
          facts.push(
            await oweMessageEvent(tx, {
              type:
                prepared[i].role === "user"
                  ? "message.received"
                  : "message.sent",
              userId: actingUserIds[i],
              channelId: threadId,
              messageId: prepared[i].id,
              data: { role: prepared[i].role },
            })
          );
        }
        return { messageIds: inserted, owed: facts };
      });
      for (const fact of owed) await dispatchMessageEvent(fact);

      // autoRespond: only fire for the LAST user message in the batch to
      // avoid spawning N IS jobs for an N-message replay.
      if (body.autoRespond === true) {
        let lastUserIdx = -1;
        for (let i = items.length - 1; i >= 0; i--) {
          if (items[i].role === "user") {
            lastUserIdx = i;
            break;
          }
        }
        if (lastUserIdx >= 0) {
          const lastUser = items[lastUserIdx];
          const lastUserMsgId = messageIds[lastUserIdx];
          const meta = lastUser.metadata as Record<string, unknown> | undefined;
          const dispatchAgentType =
            typeof meta?.agentType === "string" ? meta.agentType : undefined;
          await triggerAutoRespond({
            channelId: threadId,
            userMessageId: lastUserMsgId,
            content: lastUser.content,
            // Verified acting identity, never the item-supplied `userId` — this
            // value reaches the IS turn as the requesting operator.
            sourceUserId: actingUserIds[lastUserIdx],
            agentType: dispatchAgentType,
            // The request's verified session (the parent run's, from
            // `sessionMiddleware`) rides to the turn this starts: a parallel
            // sub-agent's later turn runs under the run's rule.
            ...requestSessionForTurn(c),
          });
        }
      }

      return c.json({ messageIds }, 200);
    } catch (err) {
      logger.error({ err, threadId }, "postMessagesBatch failed");
      return c.json(
        { error: err instanceof Error ? err.message : "Unknown error" },
        httpStatusForTrpcError(err) as never
      );
    }
  });

  // ── POST /threads/:threadId/messages ────────────────────────────────────
  const postMessageRoute = createRoute({
    method: "post",
    path: "/threads/{threadId}/messages",
    tags: ["Threads"],
    summary: "Append a single message to a thread",
    description:
      "Inserts one message. When `autoRespond=true` and `role=user`, schedules " +
      "an A2AI agent reply via pg-boss. Supports `Idempotency-Key`.",
    request: {
      params: z.object({ threadId: z.string() }),
      body: {
        content: {
          "application/json": { schema: PostMessageRequestSchema },
        },
      },
    },
    responses: {
      200: {
        description: "Inserted message id",
        content: {
          "application/json": { schema: PostMessageResponseSchema },
        },
      },
      400: {
        description: "Bad request",
        content: { "application/json": { schema: ErrorSchema } },
      },
      403: {
        description: "Forbidden",
        content: { "application/json": { schema: ErrorSchema } },
      },
      500: {
        description: "Internal error",
        content: { "application/json": { schema: ErrorSchema } },
      },
    },
  });

  app.openapi(postMessageRoute, async (c) => {
    if (!hasScope(c.get("scopes") as string[], "hub-protocol.write")) {
      return c.json(
        { error: "Insufficient scope: hub-protocol.write required" },
        403
      );
    }
    const { threadId } = c.req.valid("param");
    const body = c.req.valid("json");
    // A typed ask only rides a QUESTION — the named slot's, or the one the
    // question becomes. Refused before anything is written.
    if (body.ask && body.kind !== "question") {
      return c.json({ error: "ask goes with kind 'question'" }, 400);
    }
    try {
      // SECURITY — acting identity MUST come from the verified auth context,
      // never `body.userId` directly (governed-agent-write → ungoverned-
      // operator-write IDOR). Mirrors POST /profiles / POST /property-defs.
      const acting = await resolveActingContext(c, { userId: body.userId });
      if (!acting.ok) return c.json({ error: acting.error }, acting.status);
      const userId = acting.userId;

      // WRITE FLOOR — identity answers "who", not "may they write HERE": this
      // door never checked the caller against `threadId`, so a key with
      // `hub-protocol.write` and a known channel UUID could post into any
      // channel on the pod. See `callerMayWriteToChannel`.
      const authUserId = c.get("userId") as string;
      const room = await callerMayWriteToChannel(threadId, authUserId);
      if (!room) {
        return c.json({ error: "Thread not found or not accessible" }, 403);
      }
      // The key's WRITE grant on this room (`roomPostGrantWrite`): a key that
      // may only read a session's room cannot talk in it.
      const denial = await grantWriteDenial(await roomPostGrantWrite(room));
      if (denial) return c.json({ error: denial }, 403);

      const anchorGate = await gateMessageAnchor(
        body.metadata,
        threadId,
        userId
      );
      if (!anchorGate.ok) {
        return c.json({ error: anchorGate.error }, anchorGate.status);
      }

      // AN AGENT'S QUESTION is posted by THE post service the MCP door calls
      // (`postChannelMessage`): the slot check and the escalation stop before
      // the insert, the push, and the ask filed on its slot. No question logic
      // lives in this door. (With `intent` / `cause` it is refused below.)
      const questionAgentId = c.get("agentUserId") as string | undefined;
      if (
        questionAgentId &&
        body.kind === "question" &&
        body.intent === undefined &&
        body.cause === undefined
      ) {
        const clientMetadata = withoutServerOwnedMessageMeta(
          anchorGate.metadata
        );
        const posted = await postChannelMessage({
          channelId: threadId,
          content: body.content,
          role: body.role,
          userId,
          floorUserId: authUserId,
          agentUserId: questionAgentId,
          kind: "question",
          slotLabel: body.slotLabel,
          ...(body.ask ? { ask: body.ask as SlotAsk } : {}),
          ...(clientMetadata ? { clientMetadata } : {}),
          separateCards: true,
        });
        if (body.autoRespond === true && body.role === "user") {
          const meta = body.metadata as Record<string, unknown> | undefined;
          await triggerAutoRespond({
            channelId: threadId,
            userMessageId: posted.messageId,
            content: body.content,
            sourceUserId: userId,
            agentType:
              typeof meta?.agentType === "string" ? meta.agentType : undefined,
            // The request's verified session (the parent run's, from
            // `sessionMiddleware`) rides to the turn this starts: a parallel
            // sub-agent's later turn runs under the run's rule.
            ...requestSessionForTurn(c),
          });
        }
        const { slot } = posted;
        return c.json(
          {
            success: true as const,
            messageId: posted.messageId,
            ...(slot
              ? {
                  slot: {
                    status: slot.status,
                    ...(slot.sessionId ? { sessionId: slot.sessionId } : {}),
                    ...(slot.key ? { key: slot.key } : {}),
                    ...(slot.proposalId ? { proposalId: slot.proposalId } : {}),
                    ...(slot.deduped ? { deduped: slot.deduped } : {}),
                    ...(slot.warnings ? { warnings: slot.warnings } : {}),
                  },
                }
              : {}),
          },
          200
        );
      }

      const { randomUUID } = await import("crypto");
      const msgId = randomUUID();
      // Canonical tamper-hash: computeMessageHash(id, content) — the ONE formula
      // (see @synap/database message-hash.ts).
      const hash = computeMessageHash(msgId, body.content);

      // ATTRIBUTION — `userId` is the HUMAN owner even for an agent key
      // (`api-key-auth.ts` remaps the agent principal to its owner), so a row
      // carrying only `userId` cannot say WHICH agent wrote it: two agents in one
      // channel produce byte-identical rows. The columns to fix that already
      // exist; they were simply never written.
      //
      // The agent id comes ONLY from the verified auth context — never from the
      // body. A body-supplied agent id would be spoofable and would reintroduce
      // the exact governed-agent-write → ungoverned-operator-write IDOR that
      // `resolveActingContext` exists to prevent.
      //
      // `routedSource` MUST be set alongside `routedTeammateId`: the UI resolver
      // (`@synap-core/channels` room-adapters/message.ts:92) returns undefined
      // unless BOTH are present, so writing the teammate id alone leaves the
      // attribution invisible in the surface it was added for. DIRECT is the
      // honest value — this agent posted on its own behalf, it was not routed
      // by an orchestrator and not summoned by a mention.
      //
      // This is the prerequisite for BOTH single-writer enforcement (who
      // committed?) and any "see what the agent did" audit trail. `sessionId`
      // comes from the global `sessionMiddleware`, which already verifies
      // ownership of the header — the insert just never read it.
      // Hash-safe: `computeMessageHash` covers (id, content, previousHash) only.
      // ⚠️ DO NOT stamp `ctx.sessionId` onto `messages.sessionId`. They are two
      // different session concepts: `messages.sessionId` FKs to `sessions` (the
      // channel-scoped CONVERSATION-MEMORY session — see `schema/sessions.ts`,
      // SessionStatus active|compacting|closed), while `X-Session-Id` carries a
      // FOCUS session id (`focus_sessions`). Writing one into the other violates
      // the foreign key and 500s the whole post — verified live against a
      // deployed pod, which is the only way this surfaces (tsc and the unit
      // suites are both blind to it, since the FK only exists in the database).
      //
      // It is also redundant: a focus session owns its channel
      // (`focus_sessions.channelId`), so every message in that channel is
      // already attributable to the session through the channel.
      const ctxAgentUserId = c.get("agentUserId") as string | undefined;

      // A COORDINATION POST (`intent`, or a `cause`: a reply): an agent's
      // typed message to ANOTHER session — the one whose room this thread is. The ONE codec the MCP
      // door uses (`session-post.ts`) derives the sender, the target and the
      // wake; it never notifies the person and never starts a turn.
      let sessionPost: ResolvedSessionPost | undefined;
      if (body.intent !== undefined || body.cause !== undefined) {
        if (
          body.kind === "question" ||
          body.slotLabel !== undefined ||
          body.ask !== undefined ||
          body.autoRespond === true
        ) {
          return c.json(
            {
              error:
                "a message to another session is for its agent — kind 'question', slotLabel, ask and autoRespond are for the person",
            },
            400
          );
        }
        sessionPost = await resolveSessionPost({
          userId,
          agentUserId: ctxAgentUserId,
          intent: body.intent,
          channelId: threadId,
          fromSessionId: body.fromSessionId,
          refs: body.refs,
          cause: body.cause,
        });
      }

      // `metadata.roomPost`, `metadata.sessionPost` and `metadata.routeChoice`
      // are SERVER-OWNED (`@synap-core/types/agents`
      // server-owned-message-meta): a caller's copy is dropped, and an AGENT's
      // post gets its kind (+ the slot a question is about) persisted, so the
      // owner's reply can answer it — and, for a coordination post, the stamp
      // the codec built.
      const { owed } = await db.transaction(async (tx) => {
        // The wake is decided HERE, in the insert's transaction, under the
        // pair lock (`ResolvedSessionPost.settle`).
        if (sessionPost) await sessionPost.settle(tx, msgId);
        const clientMetadata = withoutServerOwnedMessageMeta(
          anchorGate.metadata
        );
        const postMetadata = ctxAgentUserId
          ? {
              ...(clientMetadata ?? {}),
              // Never a question here (posted above), so no slot.
              [ROOM_POST_META_KEY]: roomPostMeta(body.kind),
              ...(sessionPost
                ? { [SESSION_POST_META_KEY]: sessionPost.meta }
                : {}),
            }
          : clientMetadata;

        await tx.insert(messages).values({
          id: msgId,
          channelId: threadId,
          role: body.role as MessageRole,
          content: body.content,
          userId,
          authorType: ctxAgentUserId
            ? MessageAuthorType.AI_AGENT
            : MessageAuthorType.HUMAN,
          ...(ctxAgentUserId
            ? {
                routedTeammateId: ctxAgentUserId,
                routedSource: RoutedSource.DIRECT,
              }
            : {}),
          hash,
          ...(postMetadata ? { metadata: postMetadata } : {}),
        });

        // Keystone fact, owed with the insert (W-b): this door mirrors the
        // MCP `synap_post_message` door — an identified acting identity
        // posted into the channel, so it is always `message.sent` regardless
        // of the chat-render `role`. No workspaceId/entityId lookup here —
        // honest absence over a per-post query (mirrors post-message.ts).
        const owed = await oweMessageEvent(tx, {
          type: "message.sent",
          userId,
          channelId: threadId,
          messageId: msgId,
          data: { role: body.role },
        });
        return { owed };
      });
      await dispatchMessageEvent(owed);

      // Who hears about it — the ONE resolution the MCP and tRPC post doors
      // share (`notify-room-post.ts`): @mentioned humans (an agent's operator
      // included), and for an agent in a session room the question push or
      // the in-app update. The agent comes ONLY from the auth context. Never
      // throws.
      await notifyRoomPost({
        channelId: threadId,
        content: body.content,
        messageId: msgId,
        userId,
        agentUserId: ctxAgentUserId,
        sessionPost: Boolean(sessionPost),
      });
      // THE ANSWER LOOP: a HUMAN key's post (never an agent's) may be the
      // session owner answering an agent's open question in its room — the
      // same one service the tRPC send door calls. No wake when this post
      // already schedules a turn (`autoRespond`). Never throws.
      if (!ctxAgentUserId && body.role === "user") {
        await recordOwnerRoomReply({
          channelId: threadId,
          messageId: msgId,
          content: body.content,
          userId,
          wake: body.autoRespond !== true,
        });
      }

      if (body.autoRespond === true && body.role === "user") {
        // Parallel dispatch_agent stamps metadata.agentType so A2AI runs the
        // specialist — not always orchestrator/meta.
        const meta = body.metadata as Record<string, unknown> | undefined;
        const dispatchAgentType =
          typeof meta?.agentType === "string" ? meta.agentType : undefined;
        await triggerAutoRespond({
          channelId: threadId,
          userMessageId: msgId,
          content: body.content,
          sourceUserId: userId,
          agentType: dispatchAgentType,
          // The request's verified session (the parent run's, from
          // `sessionMiddleware`) rides to the turn this starts: a parallel
          // sub-agent's later turn runs under the run's rule.
          ...requestSessionForTurn(c),
        });
      }

      const note = sessionPost
        ? sessionPostDeliveryNote(sessionPost.meta)
        : undefined;
      return c.json(
        {
          success: true as const,
          messageId: msgId,
          ...(sessionPost
            ? {
                sessionPost: {
                  intent: sessionPost.meta.intent,
                  from: { sessionId: sessionPost.meta.from.sessionId },
                  to: sessionPost.meta.to,
                  hop: sessionPost.meta.hop,
                  wake: sessionPost.meta.wake,
                  ...(sessionPost.meta.wakeHeld
                    ? { wakeHeld: sessionPost.meta.wakeHeld }
                    : {}),
                },
              }
            : {}),
          ...(note ? { note } : {}),
        },
        200
      );
    } catch (err) {
      logger.error({ err, threadId }, "postMessage failed");
      return c.json(
        { error: err instanceof Error ? err.message : "Unknown error" },
        httpStatusForTrpcError(err) as never
      );
    }
  });
}
