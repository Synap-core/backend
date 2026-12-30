/**
 * Hub Protocol REST — UI surface gateway
 *
 * Allows IS agents and the CLI to put something on the calling person's screen.
 * Who may, what they may show and the receipt: `services/surfaces/show.ts`.
 *
 * Routes:
 *   POST /ui/focus — emit a ui:focus event to the person's screen
 */

import { z } from "@hono/zod-openapi";
import { showSurface } from "../../../services/surfaces/show.js";
import { ErrorSchema, uuidQueryParam } from "./_codecs/_openapi.js";
import { registerOpenApi } from "./_codecs/_register.js";
import { hasScope, logger, type HubHono } from "./_shared.js";

// ── Wire schemas ───────────────────────────────────────────────────────────

const SurfaceSchema = z.object({
  kind: z.enum([
    "cell",
    "view",
    "entity",
    "document",
    "channel",
    "app",
    "session",
    "proposal",
    "playbook",
    "project",
    "marketplace",
    "place",
  ]),
  sessionId: z.string().optional(),
  proposalId: z.string().optional(),
  playbookId: z.string().optional(),
  projectId: z.string().optional(),
  slug: z.string().optional(),
  place: z.string().optional(),
  cellKey: z.string().optional(),
  props: z.record(z.string(), z.unknown()).optional(),
  viewId: z.string().optional(),
  entityId: z.string().optional(),
  documentId: z.string().optional(),
  channelId: z.string().optional(),
  appId: z.string().optional(),
  placement: z.enum(["main", "side"]).optional(),
  /** Accepted and dropped: the pod titles the window from the object. */
  title: z.string().optional(),
  workspaceId: uuidQueryParam.optional(),
});

const FocusBodySchema = z.object({
  surface: SurfaceSchema,
});

const FocusResponseSchema = z.object({
  ok: z.literal(true),
  shown: z.enum(["sent_to_screen", "no_screen", "unknown"]),
});

// ── Registration ───────────────────────────────────────────────────────────

export function registerUiRoutes(app: HubHono): void {
  registerOpenApi(app, {
    method: "post",
    path: "/ui/focus",
    tags: ["UI"],
    summary: "Show something on the person's screen",
    description:
      "Emits a ui:focus event to the caller's own person, to open an object they can read or a named place. Refused for apps, and above 5 a minute per key. `shown` says whether their desktop app is connected, not that they saw it.",
    request: {
      body: FocusBodySchema,
    },
    responses: {
      200: {
        description: "Event emitted",
        schema: FocusResponseSchema,
      },
      400: { description: "Bad request", schema: ErrorSchema },
      403: { description: "Forbidden", schema: ErrorSchema },
      404: { description: "Nothing readable to show", schema: ErrorSchema },
      429: { description: "Too many in a minute", schema: ErrorSchema },
    },
  });

  /**
   * POST /ui/focus
   * Emit a ui:focus realtime event to the calling person's screen.
   */
  app.post("/ui/focus", async (c) => {
    if (!hasScope(c.get("scopes") as string[], "hub-protocol.write")) {
      return c.json(
        { error: "Insufficient scope: hub-protocol.write required" },
        403
      );
    }

    let body: { surface: unknown };
    try {
      body = await c.req.json();
    } catch {
      return c.json({ error: "Invalid JSON body" }, 400);
    }

    const parsed = FocusBodySchema.safeParse(body);
    if (!parsed.success) {
      const message = parsed.error.issues
        .map((i) => {
          const path = i.path.join(".");
          return path ? `${path}: ${i.message}` : i.message;
        })
        .join(", ");
      return c.json({ error: message || "Validation failed" }, 400);
    }

    const userId = c.get("userId") as string;
    const { surface } = parsed.data;

    const result = await showSurface(
      {
        userId,
        agentUserId: c.get("agentUserId") as string | undefined,
        keyType: c.get("keyType") as string | undefined,
      },
      surface
    );
    if (!result.ok) return c.json({ error: result.message }, result.status);

    logger.info({ userId, surface, shown: result.shown }, "ui:focus emitted");
    return c.json({ ok: true as const, shown: result.shown });
  });
}
