/**
 * An app's chat turns, bounded by the app's grant.
 *
 * POST /api/hub/chat/turns (+ `/chat/turns/:turnId/events`, `/:turnId/cancel`)
 * — the durable turn: the SAME door as a person's `/api/chat/turns`
 * (`services/chat-turns/turn-door.ts`): `channels.sendMessage` runs as the
 * person, its frames are AI-SDK UI message stream v1, every frame is journaled,
 * so an app that loses its connection replays the turn instead of polling.
 * The app's grant decides only whether it may START a turn here (`chat.stream`
 * in the turn's workspace, `chatStreamPermitted`); the turn itself runs with
 * `appTurn` set in its tRPC context (never from the body), so its AI reads
 * under the person's Synap AI ceiling only (`ceilingRequired`, founder 2 Dec
 * 2026, "chat-turn-grant-model").
 *
 * POST /api/hub/chat/stream — DEPRECATED until synap-chat moves to the turns
 * door: the same turn as `/api/external/chat/stream`, raw IS frames, nothing
 * journaled (`services/chat-turns/stream-chat-request.ts`).
 *
 * AN OUTSIDE AI (an agent key; founder decision 4, 19 Dec 2026) may run a
 * Synap AI turn on `/chat/turns` too, bounded by its OWN grant AND Synap AI's
 * (`outsideAgentTurn` in the context → `caller_grant` on the delegation → the
 * hub intersects; `services/chat-turns/outside-agent-turn.ts`). Only in a
 * conversation it alone speaks in, its text fenced as untrusted data, at most
 * 3 turns per 10 minutes. It follows (`events`) and stops (`cancel`) only its
 * own turns. The AI service itself, and Synap AI's own key, never start one
 * (a turn waking itself). `/chat/stream` refuses an agent: it has none of
 * these bounds.
 */
import { z } from "@hono/zod-openapi";
import type { Context as HonoContext } from "hono";
import { db, getDb, getRequestGrant, type KeyGrant } from "@synap/database";
import { permits, type GrantScope } from "@synap/governance-policy/grants";
import { holderOfGrant, parsePlace } from "@synap-core/types/grants";
import {
  handleChatStream,
  streamBodySchema,
} from "../../../services/chat-turns/stream-chat-request.js";
import {
  cancelChatTurnResponse,
  chatTurnEventsResponse,
  parseAfterSeq,
  streamChatTurn,
} from "../../../services/chat-turns/turn-door.js";
import {
  getChatTurnByRequest,
  getChatTurnForUser,
  type DurableChatTurn,
} from "../../../services/chat-turns/chat-turn-store.js";
import { readOwnAiConversation } from "../../../services/chat-turns/app-turn-reach.js";
import { synapAiGate } from "../../../services/synap-ai-ceiling.js";
import { isAgentCaller } from "../../../services/library/agent-door.js";
import { agentDisplayName } from "../../../services/agent-dispatch/binding-call.js";
import { resolveTurnAgentUserId } from "../../../services/messaging/turn-principal.js";
import { stableUuidFromSeed } from "../../../services/chat-turns/stable-uuid-from-seed.js";
import {
  OUTSIDE_AGENT_TURN_LIMIT,
  countRecentOutsideAgentTurns,
  isOutsideAgentConversation,
  outsideAgentTurnCapMessage,
  readOutsideAgentLimit,
} from "../../../services/chat-turns/outside-agent-turn.js";
import { boundByAgentLimit } from "../../../services/grant-intersection.js";
import { markServedRequest } from "../../../access/guest-containment.js";
import {
  chatThreadTitle,
  createChatThread,
  resolveChatTarget,
} from "../../../utils/resolve-chat-target.js";
import type { Context as TrpcContext } from "../../../types/context.js";
import { channelSendMessageInputSchema } from "../../channels/helpers.js";
import { registerOpenApi } from "./_codecs/_register.js";
import {
  hasScope,
  requireUuidParam,
  type HubHono,
  type HubVariables,
} from "./_shared.js";

/**
 * Does the grant reach `chat.stream` in this workspace? A person's own session
 * (no grant) is not narrowed here. Exported for the grant tests.
 */
export function chatStreamPermitted(
  grant: KeyGrant | null | undefined,
  workspaceId: string
): boolean {
  if (!grant) return true;
  return grant.scopes.some((scope: GrantScope) =>
    permits(scope, { subject: "chat", action: "stream", workspaceId })
  );
}

/**
 * Does the grant reach `chat.stream` in at least one workspace? The bar for a
 * pod-wide conversation (the person's own AI thread has no workspace): the app
 * may start a turn there from any workspace it reaches.
 */
export function chatStreamPermittedSomewhere(
  grant: KeyGrant | null | undefined
): boolean {
  if (!grant) return true;
  const holder = holderOfGrant(grant);
  return grant.scopes.some((scope: GrantScope) => {
    const place = parsePlace(scope, holder);
    // The pod place holds only writes on its list (decision 097415a5), never
    // `chat.stream`: it reaches no conversation.
    if (place.kind === "podPlace") return false;
    return place.kind === "spaces"
      ? place.ids.some((workspaceId) =>
          permits(scope, { subject: "chat", action: "stream", workspaceId })
        )
      : permits(scope, { subject: "chat", action: "stream" });
  });
}

/**
 * The body of an app's turn: the person's `/api/chat/turns` body, narrowed to
 * what keeps the turn in one AI conversation of the person (no other channel,
 * parent, agent, anchor, attachment or skill), plus `newChannelId` as on
 * `/chat/stream`. `clientRequestId` is required: a retry must never run the
 * model twice.
 */
export const appChatTurnBodySchema = channelSendMessageInputSchema
  .pick({
    channelId: true,
    content: true,
    workspaceId: true,
    personality: true,
    deepAnalysis: true,
    turnContext: true,
  })
  .extend({
    clientRequestId: z.string().uuid(),
    /**
     * Start a NEW AI conversation with this id (a UUID the app mints) in the
     * turn's workspace; a later turn sends it as `channelId` to continue it.
     * Never with `channelId`.
     */
    newChannelId: z.string().uuid().optional(),
  });

/**
 * Who starts or follows this turn: the person (their own session or an app),
 * or an OUTSIDE AI (an agent key, decision 4). A refusal for the AI service's
 * own key (a turn of Synap AI waking Synap AI) and for Synap AI's own key.
 * Shared with the AI command run (`POST /commands/:id/run`, rest/commands.ts).
 */
export async function turnCaller(
  c: HonoContext<{ Variables: HubVariables }>,
  userId: string
): Promise<{ agentUserId: string | null } | Response> {
  const agentUserId = (c.get("agentUserId") as string | undefined) ?? null;
  const keyType = c.get("keyType") as string | undefined;
  if (!isAgentCaller({ agentUserId, keyType })) return { agentUserId: null };
  if (keyType === "is_internal" || !agentUserId) {
    return c.json(
      {
        error:
          "Synap AI cannot start a turn of itself from its own turn. Post in a room.",
      },
      403
    );
  }
  if (
    agentUserId === (await resolveTurnAgentUserId({ principalUserId: userId }))
  ) {
    return c.json(
      {
        error:
          "This is Synap AI's own key: it cannot start a turn of itself. Post in a room.",
      },
      403
    );
  }
  return { agentUserId };
}

/**
 * The turn, when this app may follow it: the person's own, in one of their AI
 * conversations, in a workspace the grant reaches with `chat.stream` (any one
 * for a pod-wide conversation). Anything else reads as "not found".
 */
async function findAppTurn(
  turnId: string,
  userId: string,
  grant: KeyGrant | undefined,
  agentUserId: string | null = null
): Promise<DurableChatTurn | undefined> {
  const turn = await getChatTurnForUser({ turnId, userId });
  if (!turn) return undefined;
  const channel = await readOwnAiConversation(turn.channelId, userId);
  if (!channel) return undefined;
  const reached = channel.workspaceId
    ? chatStreamPermitted(grant, channel.workspaceId)
    : chatStreamPermittedSomewhere(grant);
  if (!reached) return undefined;
  // An outside AI follows only turns in a conversation it alone speaks in:
  // never the person's own conversations.
  if (
    agentUserId &&
    !(await isOutsideAgentConversation({
      channelId: turn.channelId,
      agentUserId,
    }))
  )
    return undefined;
  return turn;
}

/**
 * The person's tRPC context of a Synap AI turn a Hub caller starts, as
 * `/api/chat/turns` builds it, plus `appTurn` (the AI reads under the
 * person's Synap AI ceiling, never the caller's grant) and, for an OUTSIDE AI,
 * `outsideAgentTurn` (its text fenced, its grant within its limit bounding the
 * turn with the ceiling, decisions 4 and 5). Both are set HERE, never from a
 * request. Shared by the chat turn and the AI command run
 * (`POST /commands/:id/run`, rest/commands.ts).
 */
export async function appTurnContext(
  c: HonoContext<{ Variables: HubVariables }>,
  p: {
    userId: string;
    workspaceId: string | null;
    agentUserId: string | null;
    grant: KeyGrant | null | undefined;
  }
): Promise<TrpcContext> {
  markServedRequest(c.req.raw);
  return {
    db: await getDb(),
    authenticated: true,
    userId: p.userId,
    user: null,
    session: null,
    req: c.req.raw,
    workspaceId: p.workspaceId,
    projectId: null,
    appTurn: true,
    ...(p.agentUserId
      ? {
          outsideAgentTurn: {
            agentUserId: p.agentUserId,
            agentName: await agentDisplayName(p.agentUserId),
            // The key's grant within the AI's ONE limit (decision 5): a held
            // AI's wider key never reaches past its capabilities.
            callerGrant: boundByAgentLimit(
              p.grant ?? null,
              await readOutsideAgentLimit(p.agentUserId)
            ),
          },
        }
      : {}),
  };
}

const ErrorSchema = z.object({ error: z.string() });
const TurnIdParams = z.object({ turnId: z.string() });

export function registerChatRoutes(app: HubHono): void {
  // ── POST /chat/turns ─────────────────────────────────────────────────────
  registerOpenApi(app, {
    method: "post",
    path: "/chat/turns",
    tags: ["Chat"],
    summary: "Run one durable AI chat turn for an app (SSE)",
    description:
      "Runs one chat turn in one of the person's AI conversations, in a workspace the app's grant reaches with `chat.stream`. " +
      "Streams AI-SDK UI message stream v1 frames (`x-vercel-ai-ui-message-stream: v1`), the same as /api/chat/turns. " +
      "Every frame is journaled: after a disconnect, POST again with the same `clientRequestId` (it replays; the model never runs twice) " +
      "or read GET /chat/turns/{turnId}/events?after=<seq>. The AI reads under the person's Synap AI ceiling, never the app's grant. " +
      "Requires hub-protocol.write scope.",
    request: { body: appChatTurnBodySchema },
    responses: {
      200: {
        description:
          "text/event-stream of the turn (AI-SDK UI message stream v1)",
        schema: z.string(),
      },
      400: { description: "Invalid body", schema: ErrorSchema },
      403: {
        description: "Outside the grant, or an agent key",
        schema: ErrorSchema,
      },
      404: { description: "Conversation not found", schema: ErrorSchema },
      409: {
        description:
          "Synap AI is not connected, or the clientRequestId names a turn in another conversation",
        schema: ErrorSchema,
      },
    },
  });

  app.post("/chat/turns", async (c) => {
    const receivedAt = Date.now();
    if (!hasScope(c.get("scopes") as string[], "hub-protocol.write")) {
      return c.json(
        { error: "Insufficient scope: hub-protocol.write required" },
        403
      );
    }
    const userId = c.get("userId") as string;
    const caller = await turnCaller(c, userId);
    if (caller instanceof Response) return caller;
    const { agentUserId } = caller;

    let body: z.infer<typeof appChatTurnBodySchema>;
    try {
      const parsed = appChatTurnBodySchema.safeParse(await c.req.json());
      if (!parsed.success) {
        return c.json(
          { error: "Invalid request body", details: parsed.error.issues },
          400
        );
      }
      body = parsed.data;
    } catch {
      return c.json({ error: "Request body must be valid JSON" }, 400);
    }
    if (body.channelId && body.newChannelId) {
      return c.json(
        {
          error: "Send channelId (an existing chat) or newChannelId, not both",
        },
        400
      );
    }
    // An outside AI that names no conversation starts its own, never the
    // person's AI thread. Derived from its retry key, so a retry of the same
    // turn lands in the same conversation.
    if (agentUserId && !body.channelId && !body.newChannelId) {
      body = {
        ...body,
        newChannelId: stableUuidFromSeed(
          `outside-agent-turn:${agentUserId}:${body.clientRequestId}`
        ),
      };
    }

    // The ONE resolver of the chat doors: an explicit channel must be an
    // active one the person reads; none = the person's own AI thread.
    const target = await resolveChatTarget(db, userId, {
      workspaceId: body.workspaceId,
      channelId: body.channelId,
      newChannelId: body.newChannelId,
    });
    if (!target.ok) return c.json({ error: target.error }, target.status);
    // Only one of the person's own AI conversations (`app-turn-reach.ts`).
    let channelWorkspaceId: string | null = null;
    if (!target.create) {
      const channel = await readOwnAiConversation(target.channelId, userId);
      if (!channel) return c.json({ error: "Channel not found" }, 404);
      channelWorkspaceId = channel.workspaceId;
      // An outside AI runs turns only where it alone speaks: the person's
      // conversations (and their history) stay out of its reach.
      if (
        agentUserId &&
        !(await isOutsideAgentConversation({
          channelId: target.channelId,
          agentUserId,
        }))
      ) {
        return c.json(
          {
            error:
              "An AI runs Synap AI turns only in a conversation it started. Send no channel (or a newChannelId) to start one.",
          },
          403
        );
      }
    }

    // The grant: `chat.stream` in the turn's workspace AND in the
    // conversation's own workspace when it has one.
    const grant = getRequestGrant();
    if (
      !chatStreamPermitted(grant, target.workspaceId) ||
      (channelWorkspaceId !== null &&
        !chatStreamPermitted(grant, channelWorkspaceId))
    ) {
      return c.json(
        { error: "This chat is outside the grant this app holds" },
        403
      );
    }

    // The turn runs through the person's connected Synap AI: not connected
    // (or paused) is refused before anything is written.
    const gate = await synapAiGate(
      userId,
      process.env.PUBLIC_URL || new URL(c.req.url).origin
    );
    if (!gate.open) return c.json(gate.body, gate.status);

    // A retry key names one turn of this person: it may only reconnect to a
    // turn in THIS conversation, never replay one from another of theirs.
    const prior = await getChatTurnByRequest({
      userId,
      requestId: body.clientRequestId,
    });
    if (prior && prior.channelId !== target.channelId) {
      return c.json(
        { error: "clientRequestId already names a turn in another chat" },
        409
      );
    }
    // The wake cap agents already meet (3 per pair per 10 minutes). A retry
    // of a turn already started reconnects and is not counted.
    if (
      agentUserId &&
      !prior &&
      (await countRecentOutsideAgentTurns({ userId, agentUserId })) >=
        OUTSIDE_AGENT_TURN_LIMIT
    ) {
      return c.json({ error: outsideAgentTurnCapMessage() }, 429);
    }

    // A new conversation is made only now, once every refusal above is past.
    if (target.create) {
      const made = await createChatThread(db, {
        id: target.channelId,
        userId,
        workspaceId: target.workspaceId,
        title: chatThreadTitle(body.content),
      });
      if (!made) return c.json({ error: "Channel not found" }, 404);
    }

    // The person's context, as `/api/chat/turns` builds it, plus `appTurn`
    // (and an outside AI's bounds): set HERE, never read from the request.
    const context: TrpcContext = {
      ...(await appTurnContext(c, {
        userId,
        workspaceId: target.workspaceId,
        agentUserId,
        grant,
      })),
      ...(target.create ? { newThread: true } : {}),
    };
    const { newChannelId: _created, ...turn } = body;
    return streamChatTurn(c, {
      context,
      input: {
        ...turn,
        channelId: target.channelId,
        workspaceId: target.workspaceId,
      },
      userId,
      receivedAt,
    });
  });

  // ── GET /chat/turns/:turnId/events ───────────────────────────────────────
  registerOpenApi(app, {
    method: "get",
    path: "/chat/turns/:turnId/events",
    tags: ["Chat"],
    summary: "Replay an app's chat turn after a disconnect (SSE)",
    description:
      "The turn's journaled frames after `after` (exclusive event seq), as AI-SDK UI message stream v1; the stream then closes. " +
      "Read again with the last seq while the turn still runs. Requires hub-protocol.read scope.",
    request: { params: TurnIdParams },
    responses: {
      200: {
        description: "text/event-stream of the journaled frames",
        schema: z.string(),
      },
      400: { description: "Invalid turnId or after", schema: ErrorSchema },
      403: {
        description: "Missing scope, or an agent key",
        schema: ErrorSchema,
      },
      404: { description: "Chat turn not found", schema: ErrorSchema },
    },
  });

  app.get("/chat/turns/:turnId/events", async (c) => {
    if (!hasScope(c.get("scopes") as string[], "hub-protocol.read")) {
      return c.json(
        { error: "Insufficient scope: hub-protocol.read required" },
        403
      );
    }
    const userId = c.get("userId") as string;
    const caller = await turnCaller(c, userId);
    if (caller instanceof Response) return caller;
    const turnId = requireUuidParam(c, "turnId");
    if (turnId instanceof Response) return turnId;
    const after = parseAfterSeq(c.req.query("after"));
    if (after === null) {
      return c.json({ error: "after must be a non-negative integer" }, 400);
    }
    const turn = await findAppTurn(
      turnId,
      userId,
      getRequestGrant(),
      caller.agentUserId
    );
    if (!turn) return c.json({ error: "Chat turn not found" }, 404);
    return chatTurnEventsResponse(c, turn, after);
  });

  // ── POST /chat/stream (deprecated) ───────────────────────────────────────
  registerOpenApi(app, {
    method: "post",
    path: "/chat/stream",
    tags: ["Chat"],
    summary: "Stream one AI chat turn for an app (SSE, deprecated)",
    description:
      "Deprecated: use POST /chat/turns (durable, replayable, cancellable). " +
      "Streams one chat turn in a workspace the app's grant reaches with `chat.stream`. " +
      "Same SSE frames as /api/external/chat/stream; the AI reads under the person's Synap AI ceiling, never the app's grant. " +
      "Requires hub-protocol.write scope.",
    request: {
      body: streamBodySchema,
    },
    responses: {
      200: {
        description: "text/event-stream of the turn",
        schema: z.string(),
      },
      401: {
        description: "Unauthenticated",
        schema: ErrorSchema,
      },
      403: {
        description: "Outside the grant",
        schema: ErrorSchema,
      },
    },
  });

  app.post("/chat/stream", async (c) => {
    if (!hasScope(c.get("scopes") as string[], "hub-protocol.write")) {
      return c.json(
        { error: "Insufficient scope: hub-protocol.write required" },
        403
      );
    }
    // An agent runs a Synap AI turn on /chat/turns only, bounded by its own
    // grant too (decision 4); this deprecated door has none of those bounds.
    if (
      isAgentCaller({
        agentUserId: c.get("agentUserId") as string | undefined,
        keyType: c.get("keyType") as string | undefined,
      })
    ) {
      return c.json(
        {
          error:
            "An AI runs a Synap AI turn with POST /chat/turns (bounded by its own access). This door is for apps.",
        },
        403
      );
    }
    const userId = c.get("userId") as string;
    const grant = getRequestGrant();
    return handleChatStream(c, {
      userId,
      authorizeTarget: ({ workspaceId }) =>
        chatStreamPermitted(grant, workspaceId),
      // An app's turn: the app's grant decides only whether it may start the
      // chat (`authorizeTarget`); the AI then reads under the person's Synap AI
      // ceiling, never the app's grant (no grant = the person, as before).
      appTurn: Boolean(grant),
    });
  });

  // ── POST /chat/turns/:turnId/cancel ──────────────────────────────────────
  // Registered last: the guard tripwire reads a handler up to the next
  // registration, and every other route here documents a text/event-stream.
  registerOpenApi(app, {
    method: "post",
    path: "/chat/turns/:turnId/cancel",
    tags: ["Chat"],
    summary: "Stop an app's running chat turn",
    description:
      "Marks the durable turn cancelled and aborts its AI call. Requires hub-protocol.write scope.",
    request: { params: TurnIdParams },
    responses: {
      200: {
        description: "Cancellation scheduled",
        schema: z.object({
          turnId: z.string(),
          cancelled: z.literal(true),
          abortDelivered: z.boolean(),
          cancellationScheduled: z.literal(true),
        }),
      },
      400: { description: "Invalid turnId", schema: ErrorSchema },
      403: {
        description: "Missing scope, or an agent key",
        schema: ErrorSchema,
      },
      404: {
        description: "Chat turn not found or no longer active",
        schema: ErrorSchema,
      },
    },
  });

  app.post("/chat/turns/:turnId/cancel", async (c) => {
    if (!hasScope(c.get("scopes") as string[], "hub-protocol.write")) {
      return c.json(
        { error: "Insufficient scope: hub-protocol.write required" },
        403
      );
    }
    const userId = c.get("userId") as string;
    const caller = await turnCaller(c, userId);
    if (caller instanceof Response) return caller;
    const turnId = requireUuidParam(c, "turnId");
    if (turnId instanceof Response) return turnId;
    const turn = await findAppTurn(
      turnId,
      userId,
      getRequestGrant(),
      caller.agentUserId
    );
    if (!turn) {
      return c.json({ error: "Chat turn not found or no longer active" }, 404);
    }
    return cancelChatTurnResponse(c, { turnId: turn.id, userId });
  });
}
