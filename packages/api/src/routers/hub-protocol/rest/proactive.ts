/**
 * Hub Protocol REST — proactive (IS → user's proactive feed channel)
 */

import { db, messages, eq, and, gte } from "@synap/database";

import { randomUUID } from "node:crypto";
import { outsidePostsSince } from "../../../services/delivery-settings.js";
import { routeSignal } from "../../../utils/delivery-router.js";
import { oweUnwrittenNudge } from "../../../utils/nudge-fact.js";
import type { ProactiveMessageType } from "../../../services/DeliveryService.js";

import { ErrorSchema } from "./_codecs/_openapi.js";
import {
  ProactivePostRequestSchema,
  ProactivePostResponseSchema,
} from "./_codecs/proactive.js";
import { registerOpenApi } from "./_codecs/_register.js";
import {
  confineWorkspaceOrForbidden,
  hasScope,
  logger,
  resolveActingContext,
  type HubHono,
  httpStatusForTrpcError,
} from "./_shared.js";

export function registerProactiveRoutes(app: HubHono): void {
  // ── OpenAPI metadata ─────────────────────────────────────────────────────
  registerOpenApi(app, {
    method: "post",
    path: "/proactive/post",
    tags: ["Proactive"],
    summary: "Post a proactive message into the user's feed channel",
    description:
      "Rate-limited: max 3 messages/hour and 10/day per (user, workspace). Returns posted=false when rate-limited.",
    request: {
      body: ProactivePostRequestSchema,
    },
    responses: {
      200: {
        description: "Delivery result (may be posted=false when rate-limited)",
        schema: ProactivePostResponseSchema,
      },
      400: { description: "Bad request", schema: ErrorSchema },
      403: { description: "Forbidden", schema: ErrorSchema },
      500: {
        description: "Internal error",
        schema: ProactivePostResponseSchema,
      },
    },
  });

  /**
   * POST /proactive/post
   * Allows the Intelligence Service to proactively post a message into a
   * user's proactive FEED channel.
   *
   * Rate-limited: max 3 messages/hour and 10 messages/24h per user+workspace.
   */
  app.post("/proactive/post", async (c) => {
    if (!hasScope(c.get("scopes") as string[], "hub-protocol.write")) {
      return c.json(
        { error: "Insufficient scope: hub-protocol.write required" },
        403
      );
    }

    const body = (await c.req.json()) as {
      userId?: string;
      workspaceId?: string;
      content?: string;
      proactiveType?: string;
      reasoning?: string;
      metadata?: Record<string, unknown>;
    };

    // ── Input validation ────────────────────────────────────────────────────
    if (
      !body.userId ||
      !body.workspaceId ||
      !body.content ||
      !body.proactiveType
    ) {
      return c.json(
        {
          error: "userId, workspaceId, content, and proactiveType are required",
        },
        400
      );
    }

    // Item 3 Part 3: confine a bound service key to its workspace BEFORE it
    // reaches resolveActingContext. Routed through both sinks below (feed
    // channel + signal router) and the event metadata, so a confined key can
    // never post into another workspace. body.workspaceId is a required
    // string (guarded above); the clamp returns the bound ws or the value
    // (never null/undefined for a non-null input), so the `?? body.workspaceId`
    // fallback only preserves the `string` type.
    const confined = confineWorkspaceOrForbidden(c, body.workspaceId);
    if (!confined.ok) return c.json({ error: confined.error }, 403);
    const clampedWorkspaceId: string = confined.workspaceId ?? body.workspaceId;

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

    const VALID_PROACTIVE_TYPES = [
      "insight",
      "suggestion",
      "alert",
      "nudge",
      "morning_briefing",
      "weekly_digest",
      "health_check",
    ] as const;

    if (
      !(VALID_PROACTIVE_TYPES as readonly string[]).includes(body.proactiveType)
    ) {
      return c.json(
        {
          error: `Invalid proactiveType "${body.proactiveType}". Must be one of: ${VALID_PROACTIVE_TYPES.join(", ")}`,
        },
        400
      );
    }

    if (body.content.length > 10000) {
      return c.json({ error: "content must be at most 10000 characters" }, 400);
    }

    try {
      // ── Rate limiting (DB-backed) ───────────────────────────────────────────
      const { ensureProactiveFeedChannel } =
        await import("../../../utils/personal-channel.js");
      const channel = await ensureProactiveFeedChannel(userId, workspaceId);

      const now = new Date();
      const oneHourAgo = new Date(now.getTime() - 60 * 60 * 1000);
      const twentyFourHoursAgo = new Date(now.getTime() - 24 * 60 * 60 * 1000);

      const recentMessages = await db.query.messages.findMany({
        where: and(
          eq(messages.channelId, channel.id),
          eq(messages.role, "system"),
          gte(messages.timestamp, twentyFourHoursAgo)
        ),
        columns: { metadata: true, timestamp: true },
      });

      // Filter to proactive messages only
      const proactiveMessages = recentMessages.filter((m) => {
        const meta = m.metadata as Record<string, unknown> | null;
        return meta?.proactiveAi === true;
      });

      // A post counts once, wherever it went: the feed, an outside channel (or
      // a request to post there), or both under one id.
      const posts = new Map<string, Date>();
      for (const [i, m] of proactiveMessages.entries()) {
        const id = (m.metadata as Record<string, unknown>).deliveryPostId;
        posts.set(typeof id === "string" ? id : `feed:${i}`, m.timestamp);
      }
      for (const p of await outsidePostsSince(
        userId,
        workspaceId,
        twentyFourHoursAgo
      )) {
        if (!posts.has(p.postId)) posts.set(p.postId, p.at);
      }
      const lastHourCount = [...posts.values()].filter(
        (at) => at >= oneHourAgo
      ).length;
      const last24hCount = posts.size;

      if (lastHourCount >= 3) {
        return c.json({
          posted: false,
          reason: "rate_limited",
          detail: "Maximum 3 proactive messages per hour exceeded",
        });
      }

      if (last24hCount >= 10) {
        return c.json({
          posted: false,
          reason: "rate_limited",
          detail: "Maximum 10 proactive messages per 24 hours exceeded",
        });
      }

      // ── Route the signal via delivery router ───────────────────────────────
      const postId = randomUUID();
      const result = await routeSignal({
        domain: "ai_insight",
        postId,
        agentUserId: (c.get("agentUserId") as string | undefined) ?? null,
        sessionId: (c.get("sessionId") as string | undefined) ?? null,
        content: body.content,
        userId,
        workspaceId,
        proactiveType: body.proactiveType as ProactiveMessageType,
        // Each message a surface writes owes its fact in its own transaction.
        oweNudge: true,
        metadata: {
          ...body.metadata,
          ...(body.reasoning ? { reasoning: body.reasoning } : {}),
          deliveryPostId: postId,
        },
      });

      // Surface the nudge on the event spine so it appears in the Reactions
      // Pulse as an AI reaction (subjectType "message"). OWED (durable events
      // E-δ1): `ai.nudge.posted` is catalogued `reach: "log"`, so its
      // delivery appends its ONE `events` row, retried, and reaches no
      // reactor. A message the feed or chat surface wrote already owed its
      // fact in its own transaction (`oweNudge`, above). Only a nudge that
      // wrote NO message (a notification, an outside connector) owes it here:
      // alone, after the send, a record of an outside action. The message is
      // already delivered: a failed owe is said loudly but never fails the
      // post.
      try {
        await oweUnwrittenNudge(result, {
          userId,
          workspaceId,
          proactiveType: body.proactiveType,
          content: body.content,
        });
      } catch (oweErr) {
        logger.error(
          { err: oweErr, userId, channelId: channel.id },
          "proactive/post: the nudge's fact could not be owed"
        );
      }

      return c.json({ posted: result.delivered, ...result });
    } catch (err) {
      logger.error({ err, userId, workspaceId }, "proactive/post failed");
      return c.json(
        {
          posted: false,
          reason: err instanceof Error ? err.message : "unknown_error",
        },
        httpStatusForTrpcError(err)
      );
    }
  });
}
