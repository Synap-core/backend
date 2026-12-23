/**
 * Hub Protocol REST — automations
 */

import { z } from "@hono/zod-openapi";

import { ErrorSchema, uuidQueryParam } from "./_codecs/_openapi.js";
import {
  AutomationLifecycleRequestSchema,
  CreateAutomationRequestSchema,
  DryRunAutomationRequestSchema,
  ListAutomationsQuerySchema,
  TriggerAutomationRequestSchema,
  UpdateAutomationRequestSchema,
  WireAutomationSchema,
} from "./_codecs/automation.js";
import { registerOpenApi } from "./_codecs/_register.js";
import {
  confineWorkspaceOrForbidden,
  getCaller,
  hasScope,
  httpStatusForTrpcError,
  logger,
  resolveActingContext,
  resolveActorId,
  type HubHono,
  type HubVariables,
  readJsonBody,
  requireUuidParam,
} from "./_shared.js";
import type { Context } from "hono";
import { jsonGoverned } from "../proposal-response.js";
import { AUTOMATION_SCHEMA } from "./automation-schema-doc.js";
import { convertStartersToActivators } from "../../../services/playbooks/convert-starters.js";
import { starterConversionDeps } from "../convert-starters-door.js";

const ConvertStartersRequestSchema = z.object({
  /** Default true: report only. */
  dryRun: z.boolean().optional(),
  workspaceId: z.string().uuid().nullable().optional(),
});

const ConvertStartersResponseSchema = z.object({
  dryRun: z.boolean(),
  outcomes: z.array(
    z.object({
      automationId: z.string(),
      automationName: z.string(),
      playbookId: z.string(),
      status: z.enum(["converted", "would_convert", "skipped", "failed"]),
      activatorKey: z.string().optional(),
      reason: z.string().optional(),
      activatorWrite: z.enum(["proposed", "applied"]).optional(),
      retireWrite: z.enum(["proposed", "applied"]).optional(),
      proposalIds: z.array(z.string()).optional(),
    })
  ),
});

export function registerAutomationsRoutes(app: HubHono): void {
  // ── OpenAPI metadata for /automations* routes ────────────────────────────
  registerOpenApi(app, {
    method: "post",
    path: "/automations/create",
    tags: ["Automations"],
    summary: "Create an automation",
    description:
      "Creates an automation. Defaults to status=draft. Use POST /automations/{id}/activate to enable it.",
    request: {
      body: CreateAutomationRequestSchema,
    },
    responses: {
      200: { description: "Created automation", schema: WireAutomationSchema },
      400: { description: "Bad request", schema: ErrorSchema },
      403: { description: "Forbidden", schema: ErrorSchema },
      500: { description: "Internal error", schema: ErrorSchema },
    },
  });

  registerOpenApi(app, {
    method: "post",
    path: "/automations/convert-starters",
    tags: ["Automations"],
    summary: "Move one-step starts onto their playbooks",
    description:
      "Turns each live automation whose whole flow is `trigger → run one playbook` into an activator declared on that playbook (with its params), and archives the automation. Both writes go through the governed doors: an agent's call files proposals, a person's applies. `dryRun` (default true) reports what would move and writes nothing. A flow with steps of its own, and a start an activator cannot say exactly, are skipped with the reason.",
    request: {
      body: ConvertStartersRequestSchema,
    },
    responses: {
      200: {
        description:
          "One outcome per starter: converted (with the proposals filed), would_convert, skipped (with the reason) or failed",
        schema: ConvertStartersResponseSchema,
      },
      400: { description: "Bad request", schema: ErrorSchema },
      403: { description: "Forbidden", schema: ErrorSchema },
      500: { description: "Internal error", schema: ErrorSchema },
    },
  });

  registerOpenApi(app, {
    method: "get",
    path: "/automations",
    tags: ["Automations"],
    summary: "List automations",
    description:
      "Returns automations for the user, optionally filtered by status.",
    request: {
      query: ListAutomationsQuerySchema,
    },
    responses: {
      200: {
        description: "Array of automations",
        schema: z.array(WireAutomationSchema),
      },
      400: { description: "Bad request", schema: ErrorSchema },
      403: { description: "Forbidden", schema: ErrorSchema },
      500: { description: "Internal error", schema: ErrorSchema },
    },
  });

  registerOpenApi(app, {
    method: "get",
    path: "/automations/{automationId}",
    tags: ["Automations"],
    summary: "Get an automation",
    request: {
      params: z.object({ automationId: z.string() }),
      query: z.object({
        userId: z.string(),
        workspaceId: uuidQueryParam.optional(),
      }),
    },
    responses: {
      200: { description: "Automation", schema: WireAutomationSchema },
      400: { description: "Bad request", schema: ErrorSchema },
      403: { description: "Forbidden", schema: ErrorSchema },
      404: { description: "Automation not found", schema: ErrorSchema },
      500: { description: "Internal error", schema: ErrorSchema },
    },
  });

  registerOpenApi(app, {
    method: "post",
    path: "/automations/{automationId}/trigger",
    tags: ["Automations"],
    summary: "Manually trigger an automation",
    description:
      "Runs the automation flow once with an optional payload. Bypasses the automation's normal trigger config.",
    request: {
      params: z.object({ automationId: z.string() }),
      body: TriggerAutomationRequestSchema,
    },
    responses: {
      200: {
        description: "Trigger result (run id, status, optional output)",
        schema: z.record(z.string(), z.unknown()),
      },
      400: { description: "Bad request", schema: ErrorSchema },
      403: { description: "Forbidden", schema: ErrorSchema },
      404: { description: "Automation not found", schema: ErrorSchema },
      500: { description: "Internal error", schema: ErrorSchema },
    },
  });

  registerOpenApi(app, {
    method: "post",
    path: "/automations/dry-run",
    tags: ["Automations"],
    summary: "Dry-run an unsaved automation",
    description:
      "Previews what the automation in `definition` would do, step by step, on its latest real matching events (default 5): the write each step would make (before and after for an edit), the call outside the pod it would make (never made), and whether it would need approval. Writes nothing.",
    request: {
      body: DryRunAutomationRequestSchema,
    },
    responses: {
      200: {
        description:
          "Dry-run result: the previewed runs (one per event) and caveats",
        schema: z.record(z.string(), z.unknown()),
      },
      400: { description: "Bad request", schema: ErrorSchema },
      403: { description: "Forbidden", schema: ErrorSchema },
      500: { description: "Internal error", schema: ErrorSchema },
    },
  });

  registerOpenApi(app, {
    method: "post",
    path: "/automations/{automationId}/dry-run",
    tags: ["Automations"],
    summary: "Dry-run an automation",
    description:
      "Previews what this automation would do, step by step, on its latest real matching events (default 5). Writes nothing and calls nothing outside the pod. Only the person it runs for (or their agent) may preview it.",
    request: {
      params: z.object({ automationId: z.string() }),
      body: DryRunAutomationRequestSchema,
    },
    responses: {
      200: {
        description:
          "Dry-run result: the previewed runs (one per event) and caveats",
        schema: z.record(z.string(), z.unknown()),
      },
      400: { description: "Bad request", schema: ErrorSchema },
      403: { description: "Forbidden", schema: ErrorSchema },
      404: { description: "Automation not found", schema: ErrorSchema },
      500: { description: "Internal error", schema: ErrorSchema },
    },
  });

  registerOpenApi(app, {
    method: "patch",
    path: "/automations/{automationId}",
    tags: ["Automations"],
    summary: "Update an automation",
    request: {
      params: z.object({ automationId: z.string() }),
      body: UpdateAutomationRequestSchema,
    },
    responses: {
      200: { description: "Updated automation", schema: WireAutomationSchema },
      400: { description: "Bad request", schema: ErrorSchema },
      403: { description: "Forbidden", schema: ErrorSchema },
      500: { description: "Internal error", schema: ErrorSchema },
    },
  });

  registerOpenApi(app, {
    method: "post",
    path: "/automations/{automationId}/activate",
    tags: ["Automations"],
    summary: "Activate an automation",
    request: {
      params: z.object({ automationId: z.string() }),
      body: AutomationLifecycleRequestSchema,
    },
    responses: {
      200: {
        description: "Activated automation",
        schema: WireAutomationSchema,
      },
      400: { description: "Bad request", schema: ErrorSchema },
      403: { description: "Forbidden", schema: ErrorSchema },
      500: { description: "Internal error", schema: ErrorSchema },
    },
  });

  registerOpenApi(app, {
    method: "post",
    path: "/automations/{automationId}/pause",
    tags: ["Automations"],
    summary: "Pause an automation",
    request: {
      params: z.object({ automationId: z.string() }),
      body: AutomationLifecycleRequestSchema,
    },
    responses: {
      200: { description: "Paused automation", schema: WireAutomationSchema },
      400: { description: "Bad request", schema: ErrorSchema },
      403: { description: "Forbidden", schema: ErrorSchema },
      500: { description: "Internal error", schema: ErrorSchema },
    },
  });

  /**
   * POST /automations/create
   */
  app.post("/automations/create", async (c) => {
    if (!hasScope(c.get("scopes") as string[], "hub-protocol.write")) {
      return c.json({ error: "Missing scope: hub-protocol.write" }, 403);
    }
    const body = (await c.req.json().catch(() => null)) as Record<
      string,
      unknown
    > | null;
    if (!body) return c.json({ error: "Invalid JSON in request body" }, 400);

    // Service-key workspace confinement (Item 3): pin/clamp before the workspace
    // reaches resolveActingContext, getCaller, OR the re-supplied
    // createAutomation input (input wins).
    const confined = confineWorkspaceOrForbidden(
      c,
      (body.workspaceId as string | null | undefined) ?? null
    );
    if (!confined.ok) return c.json({ error: confined.error }, 403);
    const clampedWorkspaceId = confined.workspaceId;
    if (!body.name) {
      return c.json({ error: "name is required" }, 400);
    }
    if (!body.triggerType) {
      return c.json({ error: "triggerType is required" }, 400);
    }

    // SECURITY — acting identity MUST come from the verified auth context,
    // never `body.userId` directly (governed-agent-write → ungoverned-
    // operator-write IDOR). Mirrors POST /profiles / POST /property-defs.
    const acting = await resolveActingContext(c, {
      userId: body.userId as string | undefined,
      ...(clampedWorkspaceId ? { workspaceId: clampedWorkspaceId } : {}),
    });
    if (!acting.ok) return c.json({ error: acting.error }, acting.status);

    const ctxAgentUserId = c.get("agentUserId") as string | undefined;
    const resolvedAgentUserId =
      (body.agentUserId as string | undefined) ?? ctxAgentUserId;
    const actorResolution = await resolveActorId(
      resolvedAgentUserId,
      acting.userId
    );
    if ("error" in actorResolution)
      return c.json({ error: actorResolution.error }, 400);

    try {
      const caller = await getCaller(c, {
        userId: acting.userId,
        workspaceId: acting.workspaceId,
        sourceMessageId: (body.sourceMessageId as string) ?? null,
      });
      const result = await caller.automations.createAutomation({
        userId: acting.userId,
        agentUserId: resolvedAgentUserId,
        workspaceId: acting.workspaceId,
        sourceMessageId: body.sourceMessageId as string | undefined,
        name: body.name as string,
        description: body.description as string | undefined,
        triggerType: body.triggerType as
          "event" | "cron" | "webhook" | "manual",
        triggerConfig: (body.triggerConfig as Record<string, unknown>) ?? {},
        flowDefinition: body.flowDefinition as {
          nodes: Record<string, unknown>[];
          edges: Record<string, unknown>[];
        },
        status: body.status as
          "draft" | "active" | "paused" | "error" | undefined,
        metadata: body.metadata as Record<string, unknown> | undefined,
      });
      return jsonGoverned(c, result);
    } catch (err) {
      logger.error({ err }, "automations.create failed");
      return c.json(
        { error: err instanceof Error ? err.message : "Unknown error" },
        httpStatusForTrpcError(err)
      );
    }
  });

  /**
   * GET /automations?userId=...&workspaceId=...&status=...&limit=...
   */
  app.get("/automations", async (c) => {
    if (!hasScope(c.get("scopes") as string[], "hub-protocol.read")) {
      return c.json(
        { error: "Missing scope: hub-protocol.read required" },
        403
      );
    }
    const userId = c.req.query("userId");
    const workspaceId = c.req.query("workspaceId");
    if (!userId) return c.json({ error: "userId is required" }, 400);

    try {
      const caller = await getCaller(c, {
        userId,
        workspaceId: workspaceId ?? null,
      });
      const result = await caller.automations.listAutomations({
        userId,
        workspaceId: workspaceId ?? null,
        status: (c.req.query("status") || undefined) as
          "draft" | "active" | "paused" | "error" | undefined,
        limit: c.req.query("limit")
          ? parseInt(c.req.query("limit")!, 10)
          : undefined,
      });
      return c.json(result);
    } catch (err) {
      logger.error({ err }, "automations.list failed");
      return c.json(
        { error: err instanceof Error ? err.message : "Unknown error" },
        httpStatusForTrpcError(err)
      );
    }
  });

  /**
   * POST /automations/convert-starters
   *
   * Static: declared BEFORE every `/automations/:automationId/...` route.
   * Writes only through the governed doors, as the caller (an agent's call
   * files proposals). `dryRun` defaults to true.
   */
  app.post("/automations/convert-starters", async (c) => {
    if (!hasScope(c.get("scopes") as string[], "hub-protocol.write")) {
      return c.json({ error: "Missing scope: hub-protocol.write" }, 403);
    }
    const read = await readJsonBody(c);
    if (!read.ok) return read.res;
    const parsed = ConvertStartersRequestSchema.safeParse(read.body ?? {});
    if (!parsed.success) {
      return c.json(
        { error: parsed.error.issues[0]?.message ?? "Bad body" },
        400
      );
    }
    const confined = confineWorkspaceOrForbidden(
      c,
      parsed.data.workspaceId ?? null
    );
    if (!confined.ok) return c.json({ error: confined.error }, 403);
    const dryRun = parsed.data.dryRun ?? true;
    try {
      const outcomes = await convertStartersToActivators({
        deps: starterConversionDeps({
          userId: c.get("userId"),
          scopes: c.get("scopes"),
          agentUserId: c.get("agentUserId"),
          sessionId: c.get("sessionId"),
          keyType: c.get("keyType"),
          keyWorkspaceId: c.get("keyWorkspaceId"),
        }),
        userId: c.get("userId"),
        workspaceId: confined.workspaceId,
        dryRun,
      });
      return c.json({ dryRun, outcomes });
    } catch (err) {
      logger.error({ err }, "automations.convert-starters failed");
      return c.json(
        { error: err instanceof Error ? err.message : "Unknown error" },
        httpStatusForTrpcError(err)
      );
    }
  });

  /**
   * GET /automations/schema
   *
   * Static, agent-readable automation reference document. Registered with the
   * standard hub-protocol.read Bearer scope check so AGENTS can read it — the
   * legacy apps/api mount was cookie-gated (authMiddleware) and 401'd Bearer
   * callers. MUST be declared BEFORE GET /automations/:automationId so Hono's
   * first-match router does not capture "schema" as an automationId.
   */
  app.get("/automations/schema", (c) => {
    if (!hasScope(c.get("scopes") as string[], "hub-protocol.read")) {
      return c.json(
        { error: "Missing scope: hub-protocol.read required" },
        403
      );
    }
    return c.json(AUTOMATION_SCHEMA);
  });

  /**
   * GET /automations/:automationId
   */
  app.get("/automations/:automationId", async (c) => {
    if (!hasScope(c.get("scopes") as string[], "hub-protocol.read")) {
      return c.json(
        { error: "Missing scope: hub-protocol.read required" },
        403
      );
    }
    const userId = c.req.query("userId");
    const workspaceId = c.req.query("workspaceId");
    if (!userId) return c.json({ error: "userId is required" }, 400);

    try {
      const caller = await getCaller(c, {
        userId,
        workspaceId: workspaceId ?? null,
      });
      const result = await caller.automations.getAutomation({
        userId,
        workspaceId: workspaceId ?? null,
        id: c.req.param("automationId"),
      });
      return jsonGoverned(c, result);
    } catch (err) {
      logger.error({ err }, "automations.get failed");
      return c.json(
        { error: err instanceof Error ? err.message : "Unknown error" },
        httpStatusForTrpcError(err)
      );
    }
  });

  /**
   * POST /automations/dry-run (unsaved `definition`) and
   * POST /automations/:automationId/dry-run (stored). A read: writes nothing.
   */
  const dryRun = async (
    c: Context<{ Variables: HubVariables }>,
    automationId: string | undefined
  ) => {
    if (!hasScope(c.get("scopes") as string[], "hub-protocol.read")) {
      return c.json({ error: "Missing scope: hub-protocol.read" }, 403);
    }
    const jsonRead = await readJsonBody(c);
    if (!jsonRead.ok) return jsonRead.res;
    const parsed = DryRunAutomationRequestSchema.safeParse(jsonRead.body);
    if (!parsed.success) {
      return c.json({ error: parsed.error.message }, 400);
    }
    const body = parsed.data;
    if (automationId ? body.definition : !body.definition) {
      return c.json(
        {
          error: automationId
            ? "A stored automation is named by the path: send no definition."
            : "definition is required (or POST /automations/{id}/dry-run).",
        },
        400
      );
    }
    // Service-key workspace confinement: pin/clamp BOTH workspaces (the
    // events lens and an unsaved automation's space) before either reaches
    // resolveActingContext or the caller.
    const confined = confineWorkspaceOrForbidden(c, body.workspaceId ?? null);
    if (!confined.ok) return c.json({ error: confined.error }, 403);
    const confinedDefinition = body.definition
      ? confineWorkspaceOrForbidden(c, body.definition.workspaceId ?? null)
      : null;
    if (confinedDefinition && !confinedDefinition.ok) {
      return c.json({ error: confinedDefinition.error }, 403);
    }
    // SECURITY: the acting identity comes from the verified auth context,
    // never `body.userId` alone.
    const acting = await resolveActingContext(c, {
      userId: body.userId,
      ...(confined.workspaceId ? { workspaceId: confined.workspaceId } : {}),
    });
    if (!acting.ok) return c.json({ error: acting.error }, acting.status);
    const ctxAgentUserId = c.get("agentUserId") as string | undefined;

    try {
      const caller = await getCaller(c, {
        userId: acting.userId,
        workspaceId: acting.workspaceId,
      });
      const result = await caller.automations.dryRunAutomation({
        userId: acting.userId,
        workspaceId: acting.workspaceId,
        ...(ctxAgentUserId ? { agentUserId: ctxAgentUserId } : {}),
        ...(automationId ? { id: automationId } : {}),
        ...(body.definition
          ? {
              definition: {
                ...body.definition,
                // A confined key's definition lands in its pinned space.
                workspaceId:
                  confinedDefinition && confinedDefinition.ok
                    ? (confinedDefinition.workspaceId ?? null)
                    : null,
                triggerConfig: (body.definition.triggerConfig ?? {}) as Record<
                  string,
                  unknown
                >,
                flowDefinition: body.definition.flowDefinition as {
                  nodes: Array<Record<string, unknown>>;
                  edges: Array<Record<string, unknown>>;
                },
              },
            }
          : {}),
        ...(body.eventCount ? { eventCount: body.eventCount } : {}),
        ...(body.windowDays ? { windowDays: body.windowDays } : {}),
      });
      return c.json(result);
    } catch (err) {
      logger.error({ err }, "automations.dryRun failed");
      return c.json(
        { error: err instanceof Error ? err.message : "Unknown error" },
        httpStatusForTrpcError(err)
      );
    }
  };
  // Static route first (Hono matches in order).
  app.post("/automations/dry-run", (c) => dryRun(c, undefined));
  app.post("/automations/:automationId/dry-run", (c) => {
    const automationId = requireUuidParam(c, "automationId");
    if (automationId instanceof Response) return automationId;
    return dryRun(c, automationId);
  });

  /**
   * POST /automations/:automationId/trigger
   */
  app.post("/automations/:automationId/trigger", async (c) => {
    if (!hasScope(c.get("scopes") as string[], "hub-protocol.write")) {
      return c.json({ error: "Missing scope: hub-protocol.write" }, 403);
    }
    const jsonRead = await readJsonBody(c);
    if (!jsonRead.ok) return jsonRead.res;
    const body = jsonRead.body as Record<string, unknown>;
    // Service-key workspace confinement (Item 3): pin/clamp before the workspace
    // reaches resolveActingContext, getCaller, OR the re-supplied
    // triggerAutomation input.
    const confined = confineWorkspaceOrForbidden(
      c,
      (body.workspaceId as string | null | undefined) ?? null
    );
    if (!confined.ok) return c.json({ error: confined.error }, 403);
    const clampedWorkspaceId = confined.workspaceId;

    // SECURITY — acting identity MUST come from the verified auth context,
    // never `body.userId` directly (governed-agent-write → ungoverned-
    // operator-write IDOR). Mirrors POST /profiles / POST /property-defs.
    const acting = await resolveActingContext(c, {
      userId: body.userId as string | undefined,
      ...(clampedWorkspaceId ? { workspaceId: clampedWorkspaceId } : {}),
    });
    if (!acting.ok) return c.json({ error: acting.error }, acting.status);

    // body.agentUserId wins; fall back to the auto-injected context value so
    // an IS call that authenticates as the agent (rather than passing the
    // field explicitly) still routes through the governance gate.
    const ctxAgentUserId = c.get("agentUserId") as string | undefined;
    const resolvedAgentUserId =
      (body.agentUserId as string | undefined) ?? ctxAgentUserId;
    const actorResolution = await resolveActorId(
      resolvedAgentUserId,
      acting.userId
    );
    if ("error" in actorResolution)
      return c.json({ error: actorResolution.error }, 400);

    try {
      const caller = await getCaller(c, {
        userId: acting.userId,
        workspaceId: acting.workspaceId,
      });
      const result = await caller.automations.triggerAutomation({
        userId: acting.userId,
        workspaceId: acting.workspaceId,
        id: c.req.param("automationId"),
        payload: body.payload as Record<string, unknown> | undefined,
        ...(resolvedAgentUserId
          ? { agentUserId: resolvedAgentUserId as string }
          : {}),
        reasoning: body.reasoning as string | undefined,
      });
      return jsonGoverned(c, result);
    } catch (err) {
      logger.error({ err }, "automations.trigger failed");
      return c.json(
        { error: err instanceof Error ? err.message : "Unknown error" },
        httpStatusForTrpcError(err)
      );
    }
  });

  /**
   * PATCH /automations/:automationId
   */
  app.patch("/automations/:automationId", async (c) => {
    if (!hasScope(c.get("scopes") as string[], "hub-protocol.write")) {
      return c.json({ error: "Missing scope: hub-protocol.write" }, 403);
    }
    const body = (await c.req.json().catch(() => null)) as Record<
      string,
      unknown
    > | null;
    if (!body) return c.json({ error: "Invalid JSON" }, 400);

    // Service-key workspace confinement (Item 3): pin/clamp before the workspace
    // reaches resolveActingContext, getCaller, OR the re-supplied
    // updateAutomation input.
    const confined = confineWorkspaceOrForbidden(
      c,
      body.workspaceId as string | undefined
    );
    if (!confined.ok) return c.json({ error: confined.error }, 403);
    const clampedWorkspaceId = confined.workspaceId;

    // SECURITY — acting identity MUST come from the verified auth context,
    // never `body.userId` directly (governed-agent-write → ungoverned-
    // operator-write IDOR). Mirrors POST /profiles / POST /property-defs.
    const acting = await resolveActingContext(c, {
      userId: body.userId as string | undefined,
      ...(clampedWorkspaceId ? { workspaceId: clampedWorkspaceId } : {}),
    });
    if (!acting.ok) return c.json({ error: acting.error }, acting.status);
    if (!acting.workspaceId) {
      return c.json({ error: "workspaceId is required" }, 400);
    }

    try {
      const caller = await getCaller(c, {
        userId: acting.userId,
        workspaceId: acting.workspaceId,
      });
      const result = await caller.automations.updateAutomation({
        userId: acting.userId,
        workspaceId: acting.workspaceId,
        id: c.req.param("automationId"),
        name: body.name as string | undefined,
        description: body.description as string | undefined,
        triggerType: body.triggerType as
          "event" | "cron" | "webhook" | "manual" | undefined,
        triggerConfig: body.triggerConfig as
          Record<string, unknown> | undefined,
        flowDefinition: body.flowDefinition as
          | {
              nodes: Record<string, unknown>[];
              edges: Record<string, unknown>[];
              precondition?: string;
            }
          | undefined,
        status: body.status as
          "draft" | "active" | "paused" | "error" | undefined,
        metadata: body.metadata as Record<string, unknown> | undefined,
        ...(typeof body.expectedVersion === "number"
          ? { expectedVersion: body.expectedVersion }
          : {}),
        ...(typeof body.reasoning === "string" && body.reasoning
          ? { reasoning: body.reasoning }
          : {}),
      });
      return jsonGoverned(c, result);
    } catch (err) {
      logger.error({ err }, "automations.update failed");
      return c.json(
        { error: err instanceof Error ? err.message : "Unknown error" },
        httpStatusForTrpcError(err)
      );
    }
  });

  /**
   * POST /automations/:automationId/activate
   */
  app.post("/automations/:automationId/activate", async (c) => {
    if (!hasScope(c.get("scopes") as string[], "hub-protocol.write")) {
      return c.json({ error: "Missing scope: hub-protocol.write" }, 403);
    }
    const jsonRead = await readJsonBody(c);
    if (!jsonRead.ok) return jsonRead.res;
    const body = jsonRead.body as Record<string, unknown>;
    // Service-key workspace confinement (Item 3): pin/clamp before the workspace
    // reaches resolveActingContext, getCaller, OR the re-supplied
    // activateAutomation input.
    const confined = confineWorkspaceOrForbidden(
      c,
      body.workspaceId as string | undefined
    );
    if (!confined.ok) return c.json({ error: confined.error }, 403);
    const clampedWorkspaceId = confined.workspaceId;

    // SECURITY — acting identity MUST come from the verified auth context,
    // never `body.userId` directly (governed-agent-write → ungoverned-
    // operator-write IDOR). Mirrors POST /profiles / POST /property-defs.
    const acting = await resolveActingContext(c, {
      userId: body.userId as string | undefined,
      ...(clampedWorkspaceId ? { workspaceId: clampedWorkspaceId } : {}),
    });
    if (!acting.ok) return c.json({ error: acting.error }, acting.status);
    if (!acting.workspaceId) {
      return c.json({ error: "workspaceId is required" }, 400);
    }

    try {
      const caller = await getCaller(c, {
        userId: acting.userId,
        workspaceId: acting.workspaceId,
      });
      const result = await caller.automations.activateAutomation({
        userId: acting.userId,
        workspaceId: acting.workspaceId,
        id: c.req.param("automationId"),
      });
      return c.json(result);
    } catch (err) {
      logger.error({ err }, "automations.activate failed");
      return c.json(
        { error: err instanceof Error ? err.message : "Unknown error" },
        httpStatusForTrpcError(err)
      );
    }
  });

  /**
   * POST /automations/:automationId/pause
   */
  app.post("/automations/:automationId/pause", async (c) => {
    if (!hasScope(c.get("scopes") as string[], "hub-protocol.write")) {
      return c.json({ error: "Missing scope: hub-protocol.write" }, 403);
    }
    const jsonRead = await readJsonBody(c);
    if (!jsonRead.ok) return jsonRead.res;
    const body = jsonRead.body as Record<string, unknown>;
    // Service-key workspace confinement (Item 3): pin/clamp before the workspace
    // reaches resolveActingContext, getCaller, OR the re-supplied
    // pauseAutomation input.
    const confined = confineWorkspaceOrForbidden(
      c,
      body.workspaceId as string | undefined
    );
    if (!confined.ok) return c.json({ error: confined.error }, 403);
    const clampedWorkspaceId = confined.workspaceId;

    // SECURITY — acting identity MUST come from the verified auth context,
    // never `body.userId` directly (governed-agent-write → ungoverned-
    // operator-write IDOR). Mirrors POST /profiles / POST /property-defs.
    const acting = await resolveActingContext(c, {
      userId: body.userId as string | undefined,
      ...(clampedWorkspaceId ? { workspaceId: clampedWorkspaceId } : {}),
    });
    if (!acting.ok) return c.json({ error: acting.error }, acting.status);
    if (!acting.workspaceId) {
      return c.json({ error: "workspaceId is required" }, 400);
    }

    try {
      const caller = await getCaller(c, {
        userId: acting.userId,
        workspaceId: acting.workspaceId,
      });
      const result = await caller.automations.pauseAutomation({
        userId: acting.userId,
        workspaceId: acting.workspaceId,
        id: c.req.param("automationId"),
      });
      return c.json(result);
    } catch (err) {
      logger.error({ err }, "automations.pause failed");
      return c.json(
        { error: err instanceof Error ? err.message : "Unknown error" },
        httpStatusForTrpcError(err)
      );
    }
  });
}
