/**
 * Hub Protocol REST — relations
 */

import { z } from "@hono/zod-openapi";

import { ErrorSchema } from "./_codecs/_openapi.js";
import { registerOpenApi } from "./_codecs/_register.js";
import {
  CreateRelationRequestSchema,
  DeleteRelationRequestSchema,
  ListRelationsQuerySchema,
  WireRelationSchema,
  ListRelationsResponseSchema,
} from "./_codecs/relation.js";
import {
  actingUserIdFor,
  confineWorkspaceOrForbidden,
  getCaller,
  hasScope,
  httpStatusForTrpcError,
  logger,
  resolveActingContext,
  resolveActorId,
  type HubHono,
  requireUuidParam,
} from "./_shared.js";
import { jsonGoverned } from "../proposal-response.js";
import { RELATIONS_LIST_MAX_SOURCE_IDS } from "../../list-door-limits.js";
import { resolveCaptureActorUserId } from "../../../services/capture-agent/resolve-capture-actor.js";

/** `limit` / `offset` of GET /relations; absent keeps the tRPC defaults. */
const ListRelationsPageSchema = z.object({
  limit: z.coerce.number().int().min(1).max(200).optional(),
  offset: z.coerce.number().int().min(0).optional(),
  // Comma-separated: the edges of a page of rows in one call.
  sourceIds: z
    .string()
    .optional()
    .transform((raw) =>
      raw === undefined
        ? undefined
        : [
            ...new Set(
              raw
                .split(",")
                .map((id) => id.trim())
                .filter(Boolean)
            ),
          ]
    )
    .pipe(
      z
        .array(z.string().uuid())
        .min(1)
        .max(RELATIONS_LIST_MAX_SOURCE_IDS)
        .optional()
    ),
});

export function registerRelationsRoutes(app: HubHono): void {
  // ── OpenAPI metadata ─────────────────────────────────────────────────────
  registerOpenApi(app, {
    method: "get",
    path: "/relations",
    tags: ["Relations"],
    summary: "List relations",
    description:
      "Without `entityId`, returns `{ relations }`: relation rows in the workspace (or pod-wide when no workspace is given), optionally filtered by `type`. With `entityId`, returns `{ entities, configLinks }`: that entity's neighbours on either side of an edge, not relation rows (use `/entities/{id}/connections` when you need each edge's type and direction).",
    request: {
      query: ListRelationsQuerySchema,
    },
    responses: {
      200: {
        description:
          "`{ relations }`, or `{ entities, configLinks }` with `entityId`",
        schema: ListRelationsResponseSchema,
      },
      400: { description: "Missing required param", schema: ErrorSchema },
      403: { description: "Forbidden", schema: ErrorSchema },
      500: { description: "Internal error", schema: ErrorSchema },
    },
  });

  registerOpenApi(app, {
    method: "post",
    path: "/relations",
    tags: ["Relations"],
    summary: "Create a relation",
    description: "Creates a typed edge between two entities.",
    request: {
      body: CreateRelationRequestSchema,
    },
    responses: {
      200: { description: "Created relation", schema: WireRelationSchema },
      400: { description: "Bad request", schema: ErrorSchema },
      403: { description: "Forbidden", schema: ErrorSchema },
      500: { description: "Internal error", schema: ErrorSchema },
    },
  });

  registerOpenApi(app, {
    method: "delete",
    path: "/relations/{relationId}",
    tags: ["Relations"],
    summary: "Delete a relation",
    request: {
      params: z.object({ relationId: z.string() }),
      body: DeleteRelationRequestSchema,
    },
    responses: {
      200: {
        description: "Deletion result",
        schema: z.object({ ok: z.boolean() }).passthrough(),
      },
      400: { description: "Bad request", schema: ErrorSchema },
      403: { description: "Forbidden", schema: ErrorSchema },
      500: { description: "Internal error", schema: ErrorSchema },
    },
  });

  /**
   * GET /relations?userId=...&workspaceId=...&entityId=...&type=...
   */
  app.get("/relations", async (c) => {
    if (!hasScope(c.get("scopes") as string[], "hub-protocol.read")) {
      return c.json(
        { error: "Insufficient scope: hub-protocol.read required" },
        403
      );
    }
    // Bind the acting identity + workspace to the authenticated principal — a
    // session caller can't list another tenant's relations via ?userId=.
    const acting = await resolveActingContext(c, {
      userId: c.req.query("userId"),
      workspaceId: c.req.query("workspaceId"),
    });
    if (!acting.ok) return c.json({ error: acting.error }, acting.status);
    const { userId, workspaceId } = acting;
    const entityId = c.req.query("entityId");
    const type = c.req.query("type");
    const page = ListRelationsPageSchema.safeParse({
      limit: c.req.query("limit"),
      offset: c.req.query("offset"),
      sourceIds: c.req.query("sourceIds"),
    });
    if (!page.success) {
      return c.json(
        { error: "Invalid query", details: page.error.flatten() },
        400
      );
    }
    const { limit, offset, sourceIds } = page.data;
    // Opt-in history (round 2): live stays the default.
    const includeReleased = c.req.query("includeReleased") === "true";
    try {
      // No workspace lens → pod-wide user floor (all accessible workspaces +
      // pod-wide globals). A provided workspaceId narrows to that workspace,
      // unchanged. The pinned Discord bridge always passes a workspaceId, so its
      // behavior is untouched.
      if (!workspaceId) {
        const caller = await getCaller(c, { userId });
        const result = await caller.relations.listRelationsPodWide({
          userId,
          entityId,
          type,
          ...(sourceIds ? { sourceIds } : {}),
          limit,
          offset,
          includeReleased,
        });
        return c.json(result);
      }
      const caller = await getCaller(c, { userId, workspaceId });
      const result = await caller.relations.listRelations({
        userId,
        workspaceId,
        entityId,
        type,
        ...(sourceIds ? { sourceIds } : {}),
        limit,
        offset,
        includeReleased,
      });
      return c.json(result);
    } catch (err) {
      logger.error({ err }, "listRelations failed");
      return c.json(
        { error: err instanceof Error ? err.message : "Unknown error" },
        httpStatusForTrpcError(err)
      );
    }
  });

  /**
   * POST /relations
   */
  app.post("/relations", async (c) => {
    if (!hasScope(c.get("scopes") as string[], "hub-protocol.write")) {
      return c.json({ error: "Missing scope: hub-protocol.write" }, 403);
    }
    const body = (await c.req.json()) as {
      userId: string;
      workspaceId: string;
      sourceEntityId: string;
      targetEntityId: string;
      type: string;
      metadata?: Record<string, unknown>;
      agentUserId?: string;
      reasoning?: string;
      sourceMessageId?: string;
    };
    // Service-key workspace confinement (Item 3): pin/clamp the requested
    // workspace before it reaches resolveActingContext and the re-supplied
    // createRelation input (`relations.create` prefers input.workspaceId).
    const confined = confineWorkspaceOrForbidden(c, body.workspaceId);
    if (!confined.ok) return c.json({ error: confined.error }, 403);
    const requestedWorkspaceId = confined.workspaceId;
    // Bind the acting identity + workspace to the authenticated principal, and
    // membership-check the workspace for the resolved user (closes the IDOR).
    const acting = await resolveActingContext(c, {
      ...body,
      workspaceId: requestedWorkspaceId ?? undefined,
    });
    if (!acting.ok) return c.json({ error: acting.error }, acting.status);
    const { userId, workspaceId } = acting;
    // No 400 for a missing workspace: createRelation DERIVES it from the two
    // endpoints (rung 4). The service-key clamp already ran (getConfinedWorkspace
    // above), so a bound key stays pinned; an unbound/absent lens means "derive".
    try {
      // On the capture path (X-Capture: 1) attribute the edge to the seeded
      // Capture agent so relation.create auto-approves (its explicit
      // autoApproveFor covers it); a body-supplied agentUserId still wins, and a
      // non-capture caller keeps its own agent identity (normal governance).
      // That identity is the body's, else the authenticated key's agent: an
      // agent key that does not echo its own id must not resolve as the human
      // (ungoverned + unattributed — the relates_to edges seen live 2026-09-13).
      const resolvedAgentUserId = await resolveCaptureActorUserId(
        c,
        body.agentUserId ?? (c.get("agentUserId") as string | undefined)
      );
      const actorResolution = await resolveActorId(resolvedAgentUserId, userId);
      if ("error" in actorResolution)
        return c.json({ error: actorResolution.error }, 400);
      const actorId = actorResolution.actorId;
      const caller = await getCaller(c, {
        userId: actorId,
        workspaceId,
        sourceMessageId: body.sourceMessageId,
      });
      const result = await caller.relations.createRelation({
        userId,
        // null (pod-personal) → undefined so the door derives from the endpoints.
        ...(workspaceId ? { workspaceId } : {}),
        sourceEntityId: body.sourceEntityId,
        targetEntityId: body.targetEntityId,
        type: body.type,
        metadata: body.metadata,
        ...(resolvedAgentUserId ? { agentUserId: resolvedAgentUserId } : {}),
        reasoning: body.reasoning,
      });
      return jsonGoverned(c, result);
    } catch (err) {
      logger.error({ err }, "createRelation failed");
      // Classify, never a blanket 500: an endpoint still pending as a proposal
      // is NOT_FOUND, an unknown relation slug BAD_REQUEST, a floor FORBIDDEN.
      return c.json(
        { error: err instanceof Error ? err.message : "Unknown error" },
        httpStatusForTrpcError(err)
      );
    }
  });

  /**
   * DELETE /relations/:relationId
   */
  app.delete("/relations/:relationId", async (c) => {
    if (!hasScope(c.get("scopes") as string[], "hub-protocol.write")) {
      return c.json({ error: "Missing scope: hub-protocol.write" }, 403);
    }
    const relationId = requireUuidParam(c, "relationId");
    if (relationId instanceof Response) return relationId;
    const body = (await c.req.json().catch(() => null)) as {
      userId?: string;
      workspaceId?: string;
      agentUserId?: string;
      reasoning?: string;
      sourceMessageId?: string;
    } | null;
    if (!body) return c.json({ error: "Invalid JSON in request body" }, 400);

    // Service-key workspace confinement (Item 3): pin/clamp the requested
    // workspace at the point of read. A bound service key that omits it is
    // positive-pinned to its workspace (no pod-wide delete); a mismatch 403s.
    const confined = confineWorkspaceOrForbidden(c, body.workspaceId);
    if (!confined.ok) return c.json({ error: confined.error }, 403);
    const requestedWorkspaceId = confined.workspaceId;

    // Bind the acting identity to the authenticated principal (closes the IDOR).
    // When workspaceId is given, membership-check it; when omitted the relation
    // is pod-wide (workspace = null) — preserve that without forcing resolution.
    const queryUserId = c.req.query("userId");
    let userId: string;
    let effectiveWorkspaceId: string | undefined;
    if (!requestedWorkspaceId) {
      const authUserId = c.get("userId") as string | undefined;
      if (!authUserId) return c.json({ error: "Unauthenticated" }, 403);
      const claimed = body.userId ?? queryUserId;
      const actingUserId = actingUserIdFor(c, claimed);
      if (!actingUserId) {
        return c.json(
          { error: "userId does not match the authenticated session" },
          403
        );
      }
      userId = actingUserId;
      effectiveWorkspaceId = undefined;
    } else {
      const acting = await resolveActingContext(c, {
        userId: body.userId ?? queryUserId,
        workspaceId: requestedWorkspaceId,
      });
      if (!acting.ok) return c.json({ error: acting.error }, acting.status);
      userId = acting.userId;
      effectiveWorkspaceId = acting.workspaceId ?? undefined;
    }
    try {
      // Body wins, else the authenticated key's agent (same shape as POST).
      // Validated through resolveActorId like every other write door — the
      // body id used to reach getCaller unchecked.
      const resolvedAgentUserId =
        body.agentUserId ?? (c.get("agentUserId") as string | undefined);
      const actorResolution = await resolveActorId(resolvedAgentUserId, userId);
      if ("error" in actorResolution)
        return c.json({ error: actorResolution.error }, 400);
      const caller = await getCaller(c, {
        userId: actorResolution.actorId,
        workspaceId: effectiveWorkspaceId,
        sourceMessageId: body.sourceMessageId,
      });
      const result = await caller.relations.deleteRelation({
        userId,
        workspaceId: effectiveWorkspaceId,
        relationId,
        ...(resolvedAgentUserId ? { agentUserId: resolvedAgentUserId } : {}),
        reasoning: body.reasoning,
      });
      return jsonGoverned(c, result);
    } catch (err) {
      logger.error({ err, relationId }, "deleteRelation failed");
      return c.json(
        { error: err instanceof Error ? err.message : "Unknown error" },
        httpStatusForTrpcError(err)
      );
    }
  });
}
