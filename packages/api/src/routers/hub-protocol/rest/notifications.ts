/**
 * Hub Protocol REST — notifications (IS → backend notification persistence)
 */

import { NotificationService } from "../../../notifications/NotificationService.js";

import { ErrorSchema } from "./_codecs/_openapi.js";
import {
  CreateNotificationRequestSchema,
  CreateNotificationResponseSchema,
} from "./_codecs/notification.js";
import { registerOpenApi } from "./_codecs/_register.js";
import {
  confineWorkspaceOrForbidden,
  hasScope,
  logger,
  resolveActingContext,
  type HubHono,
  httpStatusForTrpcError,
} from "./_shared.js";

export function registerNotificationsRoutes(app: HubHono): void {
  // ── OpenAPI metadata ─────────────────────────────────────────────────────
  registerOpenApi(app, {
    method: "post",
    path: "/notifications",
    tags: ["Notifications"],
    summary: "Create a notification",
    description:
      "Persists a notification (e.g. skill.triggered) and emits notification:new to the frontend.",
    request: {
      body: CreateNotificationRequestSchema,
    },
    responses: {
      200: {
        description: "Created notification id",
        schema: CreateNotificationResponseSchema,
      },
      400: { description: "Bad request", schema: ErrorSchema },
      403: { description: "Forbidden", schema: ErrorSchema },
      500: { description: "Internal error", schema: ErrorSchema },
    },
  });

  /**
   * POST /notifications
   * IS calls this to persist a notification (e.g. skill.triggered) and emit
   * notification:new to the frontend. Backend-originated notifications (vault,
   * proposals) use NotificationService directly — this endpoint is for IS-side events.
   */
  app.post("/notifications", async (c) => {
    if (!hasScope(c.get("scopes") as string[], "hub-protocol.write")) {
      return c.json(
        { error: "Insufficient scope: hub-protocol.write required" },
        403
      );
    }

    const body = (await c.req.json()) as {
      userId: string;
      workspaceId: string;
      type: string;
      sourceType?: string;
      sourceId?: string;
      workspaceUrl?: string;
      groupKey?: string;
      data?: Record<string, unknown>;
    };

    if (!body.userId || !body.workspaceId || !body.type) {
      return c.json(
        { error: "userId, workspaceId, and type are required" },
        400
      );
    }

    // Item 3 Part 3: confine a bound service key to its workspace BEFORE it
    // reaches resolveActingContext or the write.
    const confined = confineWorkspaceOrForbidden(c, body.workspaceId);
    if (!confined.ok) return c.json({ error: confined.error }, 403);
    const clampedWorkspaceId = confined.workspaceId;

    // SECURITY — acting identity MUST come from the verified auth context,
    // never `body.userId` directly (governed-agent-write → ungoverned-
    // operator-write IDOR). Mirrors POST /profiles / POST /property-defs.
    const acting = await resolveActingContext(c, {
      userId: body.userId,
      ...(clampedWorkspaceId ? { workspaceId: clampedWorkspaceId } : {}),
    });
    if (!acting.ok) return c.json({ error: acting.error }, acting.status);
    // An AI words this notice itself: it goes to the person the AI works for.
    // The pod's own AI service, on no person's behalf, names whose turn it runs.
    const forNobody =
      c.get("keyType") === "is_internal" && !c.get("linkedUserId");
    if (acting.userId !== c.get("userId") && !forNobody) {
      return c.json(
        { error: "A notification goes to the person you work for" },
        403
      );
    }
    if (!acting.workspaceId) {
      return c.json({ error: "workspaceId is required" }, 400);
    }

    try {
      const id = await NotificationService.create({
        workspaceId: acting.workspaceId,
        userId: acting.userId,
        type: body.type,
        sourceType: (body.sourceType ?? "system") as
          "proposal" | "connector" | "agent" | "system" | "inbox_item",
        sourceId: body.sourceId,
        workspaceUrl: body.workspaceUrl,
        groupKey: body.groupKey,
        data: body.data ?? {},
      });

      return c.json({ id });
    } catch (err) {
      logger.error({ err }, "notifications.create failed");
      return c.json(
        { error: err instanceof Error ? err.message : "Unknown error" },
        httpStatusForTrpcError(err)
      );
    }
  });
}
