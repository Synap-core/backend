/**
 * The ONE chat stream handler (`POST …/stream`), shared by the external API
 * (`/api/external/chat/stream`, an API key with `chat.stream`) and the Hub
 * door (`/api/hub/chat/stream`, an app's grant). Same behaviour on both: the
 * durable `chat_turns` ledger, the IS proxy, the IS credentials never leave the
 * pod. The two callers differ only in two hooks:
 *   - `authorizeTarget`: a narrower caller (an app's grant) may refuse the
 *     resolved workspace/channel (403);
 *   - `appTurn`: set for an app. It decides whether the app may start the
 *     turn at all (`authorizeTarget`, the Synap AI gate). The turn's IS token
 *     does NOT carry it: the AI reads under the person's Synap AI ceiling only
 *     (`ceiling_required`), and a signing failure refuses the turn (never the
 *     stored key).
 */

import type { Context, Env } from "hono";
import { z } from "zod";
import {
  db,
  agentOverridesForTurn,
  persistAssistantReply,
  isDelegationHeaders,
  mintIsDelegationToken,
  IS_DELEGATION_HEADER,
} from "@synap/database";
import { getPodCallback } from "../../utils/pod-callback.js";
import { resolveIntelligenceService } from "../../utils/intelligence-routing.js";
import { createLogger } from "@synap-core/core";
import {
  beginExternalDurableTurn,
  resolveExternalRequestId,
  safeFinishExternalTurn,
  SYNAP_TURN_ID_HEADER,
  wrapUpstreamStreamWithTurnLifecycle,
} from "../../services/chat-turns/external-durable-turn.js";
import {
  decideChatTurnClaimAction,
  hasUsefulAssistantForTurn,
  reopenChatTurn,
} from "../../services/chat-turns/chat-turn-store.js";
import {
  chatThreadTitle,
  createChatThread,
  resolveChatTarget,
} from "../../utils/resolve-chat-target.js";
import { createSseReplyCollector } from "./sse-reply-collector.js";
import { ensurePersonalAgentUser } from "../../utils/personal-agent-user.js";
import { synapAiGate } from "../synap-ai-ceiling.js";
import { listEnabledModels } from "./enabled-models.js";
import { createTurnTimer, type TurnTimer } from "./chat-turn-timing.js";
import { resolveTurnPersonalityForDoor } from "../personalities/personalities.js";

const logger = createLogger({ module: "external-chat" });

export const streamBodySchema = z.object({
  query: z.string().min(1, "query is required"),
  channelId: z.string().uuid().optional(),
  /**
   * Start a NEW AI conversation with this id (a UUID the app mints), instead
   * of the person's default thread: the pod makes it a thread in the turn's
   * workspace on the first turn, and a later turn (or a retry) that sends the
   * same id continues it. Never with `channelId`. The turn's first frame
   * (`type: "turn"`) names the channel every turn ran in.
   */
  newChannelId: z.string().uuid().optional(),
  workspaceId: z.string().uuid().optional(),
  agentType: z.string().optional(),
  /** Client idempotency key (UUID). Also accepted via X-Request-Id header. */
  requestId: z.string().uuid().optional(),
  /**
   * One of the pod's enabled models (`<providerId>/<model id>`, as
   * `GET /ai-providers/available` lists them). Pins the model for this turn only.
   */
  model: z.string().min(1).max(300).optional(),
  /**
   * The personality Synap AI wears on this turn, by slug (`GET
   * /api/hub/personalities`). Unset: the channel's, else the space's, else
   * none. A slug the person cannot wear is refused (400) before a turn is
   * reserved.
   */
  personality: z.string().trim().min(1).max(100).optional(),
});

export interface ChatStreamTarget {
  workspaceId: string;
  channelId: string;
}

export interface ChatStreamOptions {
  /** The person the turn runs as (the key's effective user). */
  userId: string;
  /** Refuse a resolved target the caller's grant does not reach. */
  authorizeTarget?: (target: ChatStreamTarget) => boolean;
  /**
   * The caller is an app (the Hub chat door, under the app's grant). The turn
   * then needs the person's connected Synap AI, and its IS token reads under
   * that AI's ceiling only (`ceilingRequired`, never the app's grant) and
   * cannot be built without signing: a signing failure refuses the turn (503)
   * instead of letting the IS use the stored full-access key. Unset (an API
   * key): the person's own token, as the external door always did.
   */
  appTurn?: boolean;
}

/**
 * The delegation headers of one chat turn. Every turn acts as the person's ONE personal AI (decision 6b45c6c3), so
 * every token names it as the acting agent (`act.sub`): the hub accepts it as the persona of the turn's writes
 * (`resolveActorId`) and bounds the turn by the standing grant the person gave it (`resolveSynapAiCeiling`). An app's
 * turn (`appTurn`) carries NO app grant (founder, 2 Dec 2026, pod ask "chat-turn-grant-model": "the AI working should
 * not have any logic with the app grant, and should be as separated from it as possible"): it is marked
 * `ceilingRequired`, so the hub bounds it by the ceiling alone and refuses it when the person set none, and it THROWS
 * when the token cannot be signed: the caller refuses the turn, the AI service never falls back to a stored key. A turn
 * that is not an app's keeps the transition fallback of `isDelegationHeaders` (no token on a pod that cannot sign yet).
 */
export async function chatTurnDelegation(opts: {
  /** The turn was started by an app (the Hub chat door, with the app's grant). */
  appTurn: boolean;
  /** The person's personal AI (`ensurePersonalAgentUser`), resolved by the caller. */
  agentUserId: string;
  turn: {
    isUrl: string;
    operatorUserId: string;
    channelId: string;
    runId: string;
  };
}): Promise<Record<string, string>> {
  const { appTurn, agentUserId, turn } = opts;
  return appTurn
    ? {
        [IS_DELEGATION_HEADER]: mintIsDelegationToken({
          ...turn,
          agentUserId,
          ceilingRequired: true,
        }),
      }
    : isDelegationHeaders({ ...turn, agentUserId });
}

/**
 * A read started ahead of the step that uses it: its failure is raised where it is awaited, never as an unhandled
 * rejection when an earlier refusal means nobody awaits it.
 */
function early<T>(read: Promise<T>): Promise<T> {
  read.catch(() => undefined);
  return read;
}

export async function handleChatStream<E extends Env>(
  c: Context<E>,
  opts: ChatStreamOptions
): Promise<Response> {
  const timer = createTurnTimer({ appTurn: opts.appTurn ?? false });
  let res: Response;
  try {
    res = await runChatStream(c, opts, timer);
  } catch (err) {
    timer.finish("threw", null);
    throw err;
  }
  // A streamed turn writes its own line when the stream ends.
  if (!timer.isStreaming()) {
    timer.finish(res.status >= 400 ? "refused" : "replayed", res.status);
  }
  return res;
}

async function runChatStream<E extends Env>(
  c: Context<E>,
  opts: ChatStreamOptions,
  timer: TurnTimer
): Promise<Response> {
  const { userId, authorizeTarget, appTurn = false } = opts;

  // Parse + validate request body
  let input: z.infer<typeof streamBodySchema>;
  try {
    const raw = await c.req.json();
    const parsed = streamBodySchema.safeParse(raw);
    if (!parsed.success) {
      return c.json(
        { error: "Invalid request body", details: parsed.error.issues },
        400
      );
    }
    input = parsed.data;
  } catch {
    return c.json({ error: "Request body must be valid JSON" }, 400);
  }
  if (input.channelId && input.newChannelId) {
    return c.json(
      { error: "Send channelId (an existing chat) or newChannelId, not both" },
      400
    );
  }

  // ── Steps 1-2: Resolve workspace + channel ──────────────────────────────
  // The ONE resolver, shared with `/api/chat/stream`: an explicit channelId
  // must be an ACTIVE channel the caller can read (never resolved by id
  // alone), and a refusal is a 404 that does not reveal the channel exists.
  const target = await timer.step("target", () =>
    resolveChatTarget(db, userId, {
      workspaceId: input.workspaceId,
      channelId: input.channelId,
      newChannelId: input.newChannelId,
    })
  );
  if (!target.ok) {
    return c.json({ error: target.error }, target.status);
  }
  const resolvedWorkspaceId = target.workspaceId;
  const resolvedChannelId = target.channelId;
  // A caller narrower than the user (an app's grant) may refuse the target.
  if (authorizeTarget && !authorizeTarget(target)) {
    return c.json(
      { error: "This chat is outside the grant this app holds" },
      403
    );
  }

  // THE PREPARATION READS START TOGETHER (24 Dec 2026: they ran one after another, each a round trip to the database).
  // Every one of them only READS and none needs another's answer, only the target above: the gate, the enabled-models
  // check, the person's overrides, the personality, and the AI service's address (used after the turn is reserved). Each
  // answer is then READ in the order the steps used to run, so a refusal is the same one as before when two would fail
  // (gate, then model, then overrides, then personality), and every refusal still comes before the first write
  // (`createChatThread`, `beginExternalDurableTurn`). A read nobody awaits has its failure swallowed (`early`): it is
  // raised, or not, only where it was awaited before. The gate is the one step that may write (it makes the person's
  // Synap AI key once); it is also the first to run today, so a refusal never has a write behind it that it did not have.
  const agentType = input.agentType ?? "meta";
  const gateRead = appTurn
    ? early(
        timer.step("gate", () =>
          synapAiGate(
            userId,
            process.env.PUBLIC_URL || new URL(c.req.url).origin
          )
        )
      )
    : null;
  const modelRead = input.model
    ? early(timer.step("model_check", () => listEnabledModels()))
    : null;
  const overridesRead = early(
    timer.step("overrides", () =>
      agentOverridesForTurn({
        userId,
        workspaceId: resolvedWorkspaceId,
        agentType,
      })
    )
  );
  // The personality the turn wears (pick › channel › space › the default of
  // the person's Synap AI › none): a refused pick leaves no turn row.
  const personalityRead = early(
    timer.step("personality", () =>
      resolveTurnPersonalityForDoor(
        {
          userId,
          pick: input.personality,
          channelId: resolvedChannelId,
          workspaceId: resolvedWorkspaceId,
        },
        (err) =>
          logger.error(
            { err: err instanceof Error ? err.message : String(err) },
            "Failed to read the turn's personality"
          )
      )
    )
  );
  const intelligenceRead = early(
    timer.step("resolve_is", () =>
      resolveIntelligenceService({
        userId,
        workspaceId: resolvedWorkspaceId,
      })
    )
  );

  // An app's turn runs through the person's connected Synap AI (the grant they set once on its Your AI tab): not
  // connected (or paused) is refused BEFORE the turn starts, with the page where they connect it.
  if (gateRead) {
    const gate = await gateRead;
    if (!gate.open) return c.json(gate.body, gate.status);
  }

  // A chosen model is checked against the models the pod has enabled and the person's own agent overrides are read
  // BEFORE a turn is reserved, so a refusal leaves no turn row. The request's `agentOverrides` REPLACES what the IS would
  // read itself, so the person's other overrides ride along and only `modelOverride` is set; a failed read is never sent
  // as "no overrides" (`agentOverridesForTurn` → undefined): the turn is refused rather than run on a wrong config.
  // With no `model`, the stored overrides ride as they are (model: person > space > pod default); a failed read is then
  // omitted and the turn runs, as on every other turn path.
  if (modelRead) {
    let enabled: Awaited<ReturnType<typeof listEnabledModels>>;
    try {
      enabled = await modelRead;
    } catch (err) {
      logger.error(
        { err: err instanceof Error ? err.message : String(err) },
        "Failed to read the enabled models"
      );
      return c.json({ error: "Could not check the requested model" }, 503);
    }
    if (!enabled.some((m) => m.id === input.model)) {
      return c.json(
        {
          error:
            "model is not enabled on this pod; choose one from GET /api/hub/ai-providers/available",
        },
        400
      );
    }
  }
  const turnOverrides = await overridesRead;
  if (input.model && turnOverrides === undefined) {
    return c.json({ error: "Could not read this agent's settings" }, 503);
  }

  const personality = await personalityRead;
  if (!personality.ok) {
    return c.json({ error: personality.error }, personality.status);
  }

  // A new conversation is made only now, once every refusal above is past:
  // a refused turn never leaves an empty chat behind.
  if (target.create) {
    let made: boolean;
    try {
      made = await timer.step("thread_create", () =>
        createChatThread(db, {
          id: resolvedChannelId,
          userId,
          workspaceId: resolvedWorkspaceId,
          title: chatThreadTitle(input.query),
        })
      );
    } catch (err) {
      logger.error(
        { err: err instanceof Error ? err.message : String(err) },
        "Failed to start the chat thread"
      );
      return c.json({ error: "Failed to start chat turn" }, 500);
    }
    if (!made) return c.json({ error: "Channel not found" }, 404);
  }

  // ── Step 3: Reserve durable chat_turn ────────────────────────────────────
  const requestId = resolveExternalRequestId(
    c.req.header("x-request-id") ?? c.req.header("X-Request-Id"),
    input.requestId
  );

  let durableTurn: Awaited<ReturnType<typeof beginExternalDurableTurn>>["turn"];
  let turnCreated: boolean;
  try {
    const claimed = await timer.step("durable_turn", () =>
      beginExternalDurableTurn({
        channelId: resolvedChannelId,
        userId,
        requestId,
        content: input.query,
        source: "external_chat",
      })
    );
    durableTurn = claimed.turn;
    timer.identify({ channelId: resolvedChannelId, turnId: durableTurn.id });
    turnCreated = claimed.created;
  } catch (err) {
    logger.error(
      { err: err instanceof Error ? err.message : String(err) },
      "Failed to create durable chat turn"
    );
    return c.json({ error: "Failed to start chat turn" }, 500);
  }

  // Idempotent claim policy under the same requestId (D5):
  // completed → skip; running → in_progress; failed + no assistant → reopen.
  if (!turnCreated) {
    const hasUsefulAssistant = await hasUsefulAssistantForTurn(
      durableTurn.assistantMessageId
    );
    const action = decideChatTurnClaimAction({
      created: false,
      status: durableTurn.status,
      hasUsefulAssistant,
    });

    if (action === "reopen_and_run") {
      const claimedReopen = await reopenChatTurn(durableTurn.id);
      if (!claimedReopen) {
        // Lost CAS race — another worker reopened first.
        const encoder = new TextEncoder();
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(
              encoder.encode(
                `data: ${JSON.stringify({
                  type: "turn",
                  turnId: durableTurn!.id,
                  requestId: durableTurn!.requestId,
                  channelId: resolvedChannelId,
                  status: "running",
                  reused: true,
                  error: "turn_in_progress",
                })}\n\n`
              )
            );
            controller.enqueue(encoder.encode("data: [DONE]\n\n"));
            controller.close();
          },
        });
        return new Response(stream, {
          headers: {
            "Content-Type": "text/event-stream",
            "Cache-Control": "no-cache",
            Connection: "keep-alive",
            [SYNAP_TURN_ID_HEADER]: durableTurn.id,
          },
        });
      }
      durableTurn = {
        ...durableTurn,
        status: "running",
        error: null,
        completedAt: null,
      };
      // Fall through to IS — same requestId, fresh attempt.
    } else {
      const encoder = new TextEncoder();
      const leading = `data: ${JSON.stringify({
        type: "turn",
        turnId: durableTurn.id,
        requestId: durableTurn.requestId,
        channelId: resolvedChannelId,
        status: durableTurn.status,
        reused: true,
      })}\n\n`;
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(encoder.encode(leading));
          if (action === "skip_completed") {
            controller.enqueue(
              encoder.encode(
                `data: ${JSON.stringify({ type: "complete", turnId: durableTurn.id, reused: true })}\n\n`
              )
            );
          } else if (action === "in_progress") {
            controller.enqueue(
              encoder.encode(
                `data: ${JSON.stringify({
                  type: "error",
                  turnId: durableTurn.id,
                  message: "Turn already in progress for this requestId",
                  reused: true,
                })}\n\n`
              )
            );
          } else {
            controller.enqueue(
              encoder.encode(
                `data: ${JSON.stringify({
                  type: "error",
                  turnId: durableTurn.id,
                  message: durableTurn.error ?? "Turn already finished",
                  reused: true,
                })}\n\n`
              )
            );
          }
          controller.close();
        },
      });
      return c.newResponse(stream, 200, {
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-cache",
        Connection: "keep-alive",
        "X-Accel-Buffering": "no",
        [SYNAP_TURN_ID_HEADER]: durableTurn.id,
      });
    }
  }

  // ── Step 4: Resolve IS endpoint ──────────────────────────────────────────
  let isUrl: string;
  let isApiKey: string;
  try {
    const resolved = await intelligenceRead;
    isUrl = resolved.endpoint;
    isApiKey = resolved.serviceApiKey;
  } catch (err) {
    logger.error(
      { err: err instanceof Error ? err.message : String(err) },
      "Failed to resolve intelligence service"
    );
    await safeFinishExternalTurn({
      turnId: durableTurn.id,
      status: "failed",
      error: "Intelligence service unavailable",
    });
    return c.json(
      {
        error: "Intelligence service unavailable",
        turnId: durableTurn.id,
      },
      502,
      { [SYNAP_TURN_ID_HEADER]: durableTurn.id }
    );
  }

  // ── Step 5: Build IS request body ────────────────────────────────────────
  // The person's ONE personal AI (decision 6b45c6c3): the turn acts as it,
  // named here and signed below. No agent ⇒ the turn is refused, never run as
  // the person.
  let actingAgentUserId: string;
  try {
    actingAgentUserId = await timer.step("agent_user", () =>
      ensurePersonalAgentUser(userId)
    );
  } catch (err) {
    logger.error(
      { err: err instanceof Error ? err.message : String(err) },
      "Failed to resolve the person's Synap AI"
    );
    await safeFinishExternalTurn({
      turnId: durableTurn.id,
      status: "failed",
      error: "Intelligence service agent unavailable",
    });
    return c.json(
      { error: "Intelligence service unavailable", turnId: durableTurn.id },
      503,
      { [SYNAP_TURN_ID_HEADER]: durableTurn.id }
    );
  }
  const isBody = {
    query: input.query,
    threadId: resolvedChannelId, // IS calls channels "threads"
    userId,
    agentUserId: actingAgentUserId,
    workspaceId: resolvedWorkspaceId,
    agentType,
    ...getPodCallback(),
    stream: true,
    ...(input.model
      ? {
          agentOverrides: {
            // `null` = the person has no row: the IS defaults for the rest.
            promptAppend: null,
            extraToolIds: [],
            disabledToolIds: [],
            maxStepsOverride: null,
            ...turnOverrides,
            modelOverride: input.model,
          },
        }
      : turnOverrides !== undefined
        ? { agentOverrides: turnOverrides }
        : {}),
    ...(personality.personality
      ? { personality: personality.personality }
      : {}),
  };

  // The turn's delegation headers. An app's token throws when it cannot be
  // signed and the turn is refused (503): the IS must never fall back to a
  // stored full-access key for an app. (`isDelegationHeaders` returns {} on a
  // signing failure, which is that fallback, so an app never uses it.)
  let delegationHeaders: Record<string, string>;
  try {
    const turn = {
      isUrl,
      operatorUserId: userId,
      channelId: resolvedChannelId,
      runId: durableTurn.id,
    };
    delegationHeaders = await timer.step("delegation", () =>
      chatTurnDelegation({
        appTurn,
        agentUserId: actingAgentUserId,
        turn,
      })
    );
  } catch (err) {
    logger.error(
      { err: err instanceof Error ? err.message : String(err) },
      "Failed to sign the chat turn delegation"
    );
    await safeFinishExternalTurn({
      turnId: durableTurn.id,
      status: "failed",
      error: "Intelligence service delegation unavailable",
    });
    return c.json(
      { error: "Intelligence service unavailable", turnId: durableTurn.id },
      503,
      { [SYNAP_TURN_ID_HEADER]: durableTurn.id }
    );
  }

  // ── Step 6: Proxy to IS and stream SSE back ──────────────────────────────
  let isResponse: Response;
  timer.mark("prepared");
  try {
    timer.mark("is_called");
    isResponse = await fetch(`${isUrl}/api/chat/stream`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-API-Key": isApiKey,
        "X-Synap-Channel": "api",
        // D4: this turn's hub calls run on a per-turn token (built by the caller).
        ...delegationHeaders,
      },
      body: JSON.stringify(isBody),
      signal: AbortSignal.timeout(120_000), // 2 min timeout for long AI responses
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    logger.error({ err: msg }, "Failed to reach intelligence service");
    await safeFinishExternalTurn({
      turnId: durableTurn.id,
      status: "failed",
      error: "Intelligence service unreachable",
    });
    // Never expose IS URL or IS API key in the error
    return c.json(
      {
        error: "Intelligence service unreachable",
        turnId: durableTurn.id,
      },
      502,
      { [SYNAP_TURN_ID_HEADER]: durableTurn.id }
    );
  }

  if (!isResponse.ok) {
    // Consume error body (never forward IS internals to caller)
    await isResponse.text().catch(() => "");
    logger.warn(
      { status: isResponse.status, channelId: resolvedChannelId },
      "Intelligence service returned non-OK status"
    );
    await safeFinishExternalTurn({
      turnId: durableTurn.id,
      status: "failed",
      error: `Chat stream failed: IS returned ${isResponse.status}`,
    });
    return c.json(
      {
        error: `Chat stream failed: IS returned ${isResponse.status}`,
        turnId: durableTurn.id,
      },
      502,
      { [SYNAP_TURN_ID_HEADER]: durableTurn.id }
    );
  }

  if (!isResponse.body) {
    await safeFinishExternalTurn({
      turnId: durableTurn.id,
      status: "failed",
      error: "Intelligence service returned empty response",
    });
    return c.json(
      {
        error: "Intelligence service returned empty response",
        turnId: durableTurn.id,
      },
      502,
      { [SYNAP_TURN_ID_HEADER]: durableTurn.id }
    );
  }

  // The first frame names the turn and the channel it runs in (a new
  // conversation's, or the default thread the pod picked).
  const leadingSseFrame = `data: ${JSON.stringify({
    type: "turn",
    turnId: durableTurn.id,
    requestId: durableTurn.requestId,
    channelId: resolvedChannelId,
  })}\n\n`;

  // The answer is the pod's to keep: the AI service streams it and keeps
  // nothing, so it is read as it passes and written in the channel when the
  // stream ends, as the reply to the person's message (whose turn reserved its
  // id). The turn runs to its end when the app goes away (a closed page): the
  // person finds the answer when they come back.
  const turn = durableTurn;
  const reply = createSseReplyCollector();
  timer.mark("is_responded");
  timer.streaming();
  const decoder = new TextDecoder();
  let sawFirstEvent = false;
  let sawFirstText = false;
  const body = wrapUpstreamStreamWithTurnLifecycle({
    upstream: isResponse.body,
    turnId: turn.id,
    leadingSseFrame,
    keepRunningWhenClientGoes: true,
    onChunk: (chunk) => {
      reply.feed(chunk);
      if (sawFirstText) return;
      if (!sawFirstEvent) {
        sawFirstEvent = true;
        timer.mark("first_event");
      }
      // The IS frames its answer text as `{"type":"content",...}`.
      if (
        /"type"\s*:\s*"content"/.test(decoder.decode(chunk, { stream: true }))
      ) {
        sawFirstText = true;
        timer.mark("first_token");
      }
    },
    // The chunk that carried the first text, handed to the client's stream: with `first_token` it says whether the pod
    // held the text (the two marks differ) or passed it on at once.
    onDelivered: () => {
      if (sawFirstText) timer.mark("first_token_sent");
    },
    beforeFinish: async (outcome) => {
      timer.finish(outcome, 200);
      const { text, completed } = reply.result();
      if (!text.trim()) return;
      await persistAssistantReply({
        assistantId: turn.assistantMessageId,
        channelId: resolvedChannelId,
        userMessageId: turn.userMessageId,
        triggerContent: input.query,
        content: text,
        userId,
        metadata: {
          source: "external_chat",
          turnId: turn.id,
          agentType,
          ...(completed ? {} : { incomplete: true }),
        },
      });
    },
  });

  return c.newResponse(body, 200, {
    "Content-Type": "text/event-stream",
    "Cache-Control": "no-cache",
    Connection: "keep-alive",
    "X-Accel-Buffering": "no",
    [SYNAP_TURN_ID_HEADER]: durableTurn.id,
  });
}
