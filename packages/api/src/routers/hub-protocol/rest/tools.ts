/**
 * Hub Protocol REST — tools (capability substrate)
 *
 * Headless seam so an external CLI (eve) can seed `tools` rows — the agnostic
 * integration registry of the playbooks/capability substrate. Mirrors the tRPC
 * `tools.*` procedures 1:1, with the SAME governance
 * (proposal-gated via `checkPermissionOrPropose`).
 *
 * Reuse, not duplication: every route resolves the trusted acting identity
 * (resolveActingContext — closes the cross-tenant IDOR) then invokes the
 * top-level `toolsRouter` through a hub-protocol caller context. The insert,
 * the permission check, and the side-effects all run inside the tRPC handler —
 * this file is a thin HTTP door, never a second copy of the business logic.
 * (Same pattern hub-protocol/skills.ts uses with the regular skills router.)
 *
 * Routes (static before dynamic — Hono is first-match):
 *   POST   /tools                             — create a tool (proposal-gated)
 *   GET    /tools                             — list tools (pod-wide + the given workspace)
 *   GET    /tools/:id                         — get a tool + the skills that `require` it
 *   PATCH  /tools/:id                         — update a tool (proposal-gated; resets approval on exec-defining field changes)
 *   POST   /tools/:id/approve                 — approve/revoke tool execution (owner/pod-admin gated)
 *   POST   /tools/:id/auth-binding            — set a tool's dynamic auth binding (owner/pod-admin gated)
 *   POST   /tools/:id/webhook                 — mint/return the tool's inbound webhook URL (write-gated)
 *   GET    /tools/:id/credentials             — list bound credentials for a tool (owner-gated)
 *   POST   /tools/:id/credentials             — bind a credential to a principal/entity (owner-gated)
 *   DELETE /tools/:id/credentials/:linkId     — unbind a credential (owner-gated)
 *   DELETE /tools/:id                         — delete a tool (proposal-gated)
 */

import { hubDoor } from "../../../access/door-rule.js";
import { TOOL_AUTH_BINDINGS } from "@synap-core/types/capability-manifest";
import { presenceProofSchema } from "@synap-core/types/presence";
import { z } from "@hono/zod-openapi";

import { db, eq, tools as toolsTable } from "@synap/database";
import { toolsRouter } from "../../tools.js";
import { grantWriteDenial } from "../../../utils/grant-write-check.js";
import { createHubProtocolCallerContext } from "../utils.js";

import { ErrorSchema } from "./_codecs/_openapi.js";
import { registerOpenApi } from "./_codecs/_register.js";
import {
  confineWorkspaceOrForbidden,
  hasScope,
  httpStatusForTrpcError,
  logger,
  resolveActingContext,
  type HubHono,
  readJsonBody,
  rejectAgentApprover,
  requireUuidParam,
} from "./_shared.js";
import { refusalBody } from "./_presence.js";

// ── Local OpenAPI schemas ────────────────────────────────────────────────────

const TOOL_KINDS = [
  "builtin",
  "api",
  "mcp",
  "provider",
  "external",
  "script",
] as const;
const EXECUTORS = ["is-agent", "external-agent", "hybrid"] as const;

const CreateToolRequestSchema = z.object({
  name: z.string().min(1).max(255),
  kind: z.enum(TOOL_KINDS),
  description: z.string().optional(),
  inputSchema: z.record(z.string(), z.unknown()).optional(),
  credentialRef: z.string().optional(),
  executor: z.enum(EXECUTORS).optional(),
  config: z.record(z.string(), z.unknown()).optional(),
  /** Omit for pod-wide (null workspaceId). */
  workspaceId: z.string().uuid().optional(),
  agentUserId: z.string().uuid().optional(),
  source: z.string().optional(),
  reasoning: z.string().optional(),
});

const ToolWireSchema = z.object({
  id: z.string(),
  name: z.string(),
  kind: z.string(),
});

const CreateToolResponseSchema = z.object({
  tool: ToolWireSchema.nullable(),
  status: z.enum(["created", "proposed"]),
  proposalId: z.string().nullable(),
});

const ListToolsResponseSchema = z.object({
  tools: z.array(z.record(z.string(), z.unknown())),
});

const GetToolResponseSchema = z.object({
  tool: z.record(z.string(), z.unknown()),
  skills: z.array(z.record(z.string(), z.unknown())),
});

const DeleteToolResponseSchema = z.object({
  status: z.enum(["deleted", "proposed"]),
  proposalId: z.string().nullable(),
});

const ApproveToolRequestSchema = z.object({
  approved: z.boolean().default(true),
  /** Turning ON: the tool's `toolsOff[].digest`, as the person saw it. */
  digest: z.string().max(64).optional(),
  /** Proof of presence (W3): turning a tool ON is setup. */
  presence: presenceProofSchema.optional(),
});

const ApproveToolResponseSchema = z.object({
  id: z.string(),
  approved: z.boolean(),
  /** It is on, and its shared key waits until a pod admin checks its address. */
  waitsForAdmin: z.literal(true).optional(),
});

const UpdateToolResponseSchema = z.object({
  tool: ToolWireSchema.nullable(),
  status: z.enum(["updated", "proposed"]),
  proposalId: z.string().nullable(),
});

const ProvisionWebhookRequestSchema = z.object({
  rotate: z.boolean().optional(),
});

const ProvisionWebhookResponseSchema = z.object({
  // An agent caller PROPOSES (`status: "proposed"`, only `proposalId` set):
  // the person approves, nothing is minted until then.
  status: z.enum(["provisioned", "proposed"]),
  proposalId: z.string().optional(),
  provider: z.string().optional(),
  url: z.string().optional(),
  rotated: z.boolean().optional(),
  missingConfig: z.array(z.string()).optional(),
  setupStep: z.string().nullable().optional(),
});

const SetAuthBindingResponseSchema = z.object({
  // `tool` is null and `status` is "proposed" when an agent caller proposes.
  tool: ToolWireSchema.nullable(),
  status: z.enum(["updated", "proposed"]),
  proposalId: z.string().nullable(),
});

const CredentialBindingSchema = z.object({
  linkId: z.string(),
  principalType: z.string(),
  principalId: z.string(),
  secretId: z.string(),
});

const ListCredentialsResponseSchema = z.object({
  credentials: z.array(CredentialBindingSchema),
});

const BindCredentialResponseSchema = z.object({
  // `linkId` is null and `status` is "proposed" when an agent caller proposes.
  linkId: z.string().nullable(),
  status: z.enum(["updated", "proposed"]),
  proposalId: z.string().nullable(),
});

const UnbindCredentialResponseSchema = z.object({
  // `ok` is false while `status` is "proposed": nothing was detached yet.
  ok: z.boolean(),
  status: z.enum(["updated", "proposed"]),
  proposalId: z.string().nullable(),
});

// ── Register function ──────────────────────────────────────────────────────

export function registerToolsRoutes(app: HubHono): void {
  // ── OpenAPI metadata ─────────────────────────────────────────────────────

  registerOpenApi(app, {
    method: "post",
    path: "/tools",
    tags: ["Tools"],
    summary: "Create a tool (capability substrate)",
    description:
      "Seeds a `tools` row — the agnostic integration registry. Proposal-gated: " +
      "if the workspace governance requires review, returns status='proposed' " +
      "with a proposalId instead of creating. Requires hub-protocol.write scope.",
    request: { body: CreateToolRequestSchema },
    responses: {
      200: {
        description: "Created or proposed tool",
        schema: CreateToolResponseSchema,
      },
      400: { description: "Bad request", schema: ErrorSchema },
      403: { description: "Forbidden", schema: ErrorSchema },
      500: { description: "Internal error", schema: ErrorSchema },
    },
  });

  registerOpenApi(app, {
    method: "get",
    path: "/tools",
    tags: ["Tools"],
    summary: "List tools",
    description:
      "Lists tools visible to the caller: pod-wide (null workspaceId) plus the " +
      "given workspace. Requires hub-protocol.read scope.",
    request: {
      query: z.object({
        workspaceId: z.string().uuid().optional(),
        limit: z.string().optional(),
      }),
    },
    responses: {
      200: { description: "Tool list", schema: ListToolsResponseSchema },
      403: { description: "Forbidden", schema: ErrorSchema },
      500: { description: "Internal error", schema: ErrorSchema },
    },
  });

  registerOpenApi(app, {
    method: "get",
    path: "/tools/{id}",
    tags: ["Tools"],
    summary: "Get a tool and the skills that require it",
    request: { params: z.object({ id: z.string().uuid() }) },
    responses: {
      200: {
        description: "Tool + requiring skills",
        schema: GetToolResponseSchema,
      },
      403: { description: "Forbidden", schema: ErrorSchema },
      404: { description: "Not found", schema: ErrorSchema },
      500: { description: "Internal error", schema: ErrorSchema },
    },
  });

  registerOpenApi(app, {
    method: "post",
    path: "/tools/{id}/webhook",
    tags: ["Tools"],
    summary: "Mint or return a tool's inbound webhook URL",
    description:
      "For a tool whose provider calls the pod at /api/webhooks/<provider>/:token " +
      "(postiz, cal.com, fireflies, mailgun): returns the full URL, minting the " +
      "token on first call. Idempotent; `rotate:true` replaces the token. " +
      "Gated on write access to the tool's own row. The URL carries a secret: " +
      "show it to the person, never log it. Requires hub-protocol.write scope.",
    request: {
      params: z.object({ id: z.string().uuid() }),
      body: ProvisionWebhookRequestSchema,
    },
    responses: {
      200: {
        description: "The webhook URL",
        schema: ProvisionWebhookResponseSchema,
      },
      400: { description: "Not a webhook tool", schema: ErrorSchema },
      403: { description: "Forbidden", schema: ErrorSchema },
      404: { description: "Not found", schema: ErrorSchema },
      412: { description: "Pod has no PUBLIC_URL", schema: ErrorSchema },
      500: { description: "Internal error", schema: ErrorSchema },
    },
  });

  registerOpenApi(app, {
    method: "post",
    path: "/tools/{id}/approve",
    tags: ["Tools"],
    summary: "Approve or revoke a tool's execution",
    description:
      "Sets the `approved` flag on a tool — the draft→approve→run gate. " +
      "Owner-gated (workspace owner, or pod-admin for pod-wide tools) via the " +
      "governed toolsRouter.setApproved. Requires hub-protocol.write scope.",
    request: {
      params: z.object({ id: z.string().uuid() }),
      body: ApproveToolRequestSchema,
    },
    responses: {
      200: {
        description: "Updated approval state",
        schema: ApproveToolResponseSchema,
      },
      400: { description: "Bad request", schema: ErrorSchema },
      403: { description: "Forbidden", schema: ErrorSchema },
      404: { description: "Not found", schema: ErrorSchema },
      500: { description: "Internal error", schema: ErrorSchema },
    },
  });

  registerOpenApi(app, {
    method: "delete",
    path: "/tools/{id}",
    tags: ["Tools"],
    summary: "Delete a tool (capability substrate)",
    description:
      "Deletes a `tools` row. Proposal-gated: returns status='proposed' with a " +
      "proposalId when governance requires review (AI-initiated deletes propose, " +
      "human deletes execute). Requires hub-protocol.write scope.",
    request: { params: z.object({ id: z.string().uuid() }) },
    responses: {
      200: {
        description: "Deleted or proposed",
        schema: DeleteToolResponseSchema,
      },
      400: { description: "Bad request", schema: ErrorSchema },
      403: { description: "Forbidden", schema: ErrorSchema },
      404: { description: "Not found", schema: ErrorSchema },
      500: { description: "Internal error", schema: ErrorSchema },
    },
  });

  // ── PATCH /tools/:id ──────────────────────────────────────────────────────
  registerOpenApi(app, {
    method: "patch",
    path: "/tools/{id}",
    tags: ["Tools"],
    summary: "Update a tool (capability substrate)",
    description:
      "Updates a `tools` row. Proposal-gated: returns status='proposed' with " +
      "a proposalId when governance requires review. Changing " +
      "execution-defining fields (credentialRef, config, executor, kind, " +
      "inputSchema) resets approval to false. Pod-wide tools require pod-admin. " +
      "Requires hub-protocol.write scope.",
    request: {
      params: z.object({ id: z.string().uuid() }),
      body: z.object({
        name: z.string().min(1).max(255).optional(),
        description: z.string().optional(),
        credentialRef: z.string().optional(),
        config: z.record(z.string(), z.unknown()).optional(),
        metadata: z.record(z.string(), z.unknown()).optional(),
        executor: z.enum(EXECUTORS).optional(),
        kind: z.enum(TOOL_KINDS).optional(),
        inputSchema: z.record(z.string(), z.unknown()).optional(),
        status: z.enum(["active", "inactive", "error"]).optional(),
      }),
    },
    responses: {
      200: {
        description: "Updated or proposed tool",
        schema: UpdateToolResponseSchema,
      },
      400: { description: "Bad request", schema: ErrorSchema },
      403: { description: "Forbidden", schema: ErrorSchema },
      404: { description: "Not found", schema: ErrorSchema },
      500: { description: "Internal error", schema: ErrorSchema },
    },
  });

  // ── POST /tools/:id/auth-binding ──────────────────────────────────────────
  registerOpenApi(app, {
    method: "post",
    path: "/tools/{id}/auth-binding",
    tags: ["Tools"],
    summary: "Set a tool's dynamic auth binding",
    description:
      "Sets the `authBinding` on a tool (static/fixed/per_user/per_agent/per_entity). " +
      "Owner-gated: workspace owner, or pod-admin for pod-wide tools. " +
      "Changing the binding resets approval. Requires hub-protocol.write scope.",
    request: {
      params: z.object({ id: z.string().uuid() }),
      body: z.object({
        authBinding: z.enum(TOOL_AUTH_BINDINGS),
      }),
    },
    responses: {
      200: {
        description: "Updated auth binding",
        schema: SetAuthBindingResponseSchema,
      },
      400: { description: "Bad request", schema: ErrorSchema },
      403: { description: "Forbidden", schema: ErrorSchema },
      404: { description: "Not found", schema: ErrorSchema },
      500: { description: "Internal error", schema: ErrorSchema },
    },
  });

  // ── GET /tools/:id/credentials ───────────────────────────────────────────
  registerOpenApi(app, {
    method: "get",
    path: "/tools/{id}/credentials",
    tags: ["Tools"],
    summary: "List bound credentials for a tool",
    description:
      "Lists the connections (vault secrets) scoped to this tool's capability. " +
      "Owner-gated. Requires hub-protocol.read scope.",
    request: { params: z.object({ id: z.string().uuid() }) },
    responses: {
      200: {
        description: "Bound credential list",
        schema: ListCredentialsResponseSchema,
      },
      403: { description: "Forbidden", schema: ErrorSchema },
      404: { description: "Not found", schema: ErrorSchema },
      500: { description: "Internal error", schema: ErrorSchema },
    },
  });

  // ── POST /tools/:id/credentials ──────────────────────────────────────────
  registerOpenApi(app, {
    method: "post",
    path: "/tools/{id}/credentials",
    tags: ["Tools"],
    summary: "Bind a credential to a principal/entity for a tool",
    description:
      "Binds a vault secret to a principal (participant or entity) for this " +
      "tool's capability, stamping the secret's connection context. Owner-gated. " +
      "An agent's call is proposed and writes nothing until approved. " +
      "The secret must exist and belong to the acting user. Requires hub-protocol.write scope.",
    request: {
      params: z.object({ id: z.string().uuid() }),
      body: z.object({
        principalType: z.enum(["participant", "entity"]),
        principalId: z.string().min(1),
        secretId: z.string().uuid(),
      }),
    },
    responses: {
      200: {
        description: "Bound credential link",
        schema: BindCredentialResponseSchema,
      },
      400: { description: "Bad request", schema: ErrorSchema },
      403: { description: "Forbidden", schema: ErrorSchema },
      404: { description: "Not found", schema: ErrorSchema },
      500: { description: "Internal error", schema: ErrorSchema },
    },
  });

  // ── DELETE /tools/:id/credentials/:linkId ────────────────────────────────
  registerOpenApi(app, {
    method: "delete",
    path: "/tools/{id}/credentials/{linkId}",
    tags: ["Tools"],
    summary: "Unbind a credential from a tool",
    description:
      "Clears a secret's connection context (the `linkId` path param is the " +
      "secret id). Gated on secret ownership. An agent's call is proposed and " +
      "writes nothing until approved. Requires hub-protocol.write scope.",
    request: {
      params: z.object({
        id: z.string().uuid(),
        linkId: z.string().uuid(),
      }),
    },
    responses: {
      200: {
        description: "Credential unbound",
        schema: UnbindCredentialResponseSchema,
      },
      400: { description: "Bad request", schema: ErrorSchema },
      403: { description: "Forbidden", schema: ErrorSchema },
      404: { description: "Not found", schema: ErrorSchema },
      500: { description: "Internal error", schema: ErrorSchema },
    },
  });

  // ── POST /tools ────────────────────────────────────────────────────────────
  app.post("/tools", async (c) => {
    if (!hasScope(c.get("scopes") as string[], "hub-protocol.write")) {
      return c.json(
        { error: "Insufficient scope: hub-protocol.write required" },
        403
      );
    }

    const parsed = CreateToolRequestSchema.safeParse(
      await c.req.json().catch(() => null)
    );
    if (!parsed.success) {
      return c.json({ error: parsed.error.message }, 400);
    }
    const body = parsed.data;

    // Service-key workspace confinement (Item 3): pin/clamp the requested
    // workspace at the point of read, before it flows to resolveActingContext,
    // the caller ctx, OR the re-supplied `tools.create` input (input wins).
    const confined = confineWorkspaceOrForbidden(c, body.workspaceId);
    if (!confined.ok) return c.json({ error: confined.error }, 403);
    const workspaceId = confined.workspaceId;

    try {
      // Trusted acting identity + workspace (closes the cross-tenant IDOR).
      // workspaceId may be omitted for pod-wide tools; only membership-check
      // when one is supplied (resolveActingContext otherwise picks the caller's
      // first workspace, which would wrongly scope a pod-wide tool).
      const acting = await resolveActingContext(c, {
        workspaceId: workspaceId ?? undefined,
      });
      if (!acting.ok) return c.json({ error: acting.error }, acting.status);

      const ctx = await createHubProtocolCallerContext(
        acting.userId,
        c.get("scopes") as string[],
        workspaceId ?? null
      );
      const caller = toolsRouter.createCaller(ctx as never);

      // Reuse the tRPC create — governance (checkPermissionOrPropose), insert,
      // and side-effects all run inside the handler. No duplicated logic.
      const result = await caller.create({
        name: body.name,
        kind: body.kind,
        description: body.description,
        inputSchema: body.inputSchema,
        credentialRef: body.credentialRef,
        executor: body.executor ?? "is-agent",
        config: body.config,
        workspaceId: workspaceId ?? undefined,
        agentUserId:
          body.agentUserId ?? (c.get("agentUserId") as string | undefined),
        source: body.source,
        reasoning: body.reasoning,
      });

      return c.json(result, 200);
    } catch (err) {
      logger.error({ err }, "tools create failed");
      return c.json(
        { error: err instanceof Error ? err.message : "Unknown error" },
        httpStatusForTrpcError(err)
      );
    }
  });

  // ── GET /tools ───────────────────────────────────────────────────────────
  app.get("/tools", async (c) => {
    if (!hasScope(c.get("scopes") as string[], "hub-protocol.read")) {
      return c.json(
        { error: "Insufficient scope: hub-protocol.read required" },
        403
      );
    }

    const workspaceId = c.req.query("workspaceId");
    const limitRaw = c.req.query("limit");
    const limit = limitRaw ? Math.min(parseInt(limitRaw, 10) || 100, 200) : 100;

    try {
      const acting = await resolveActingContext(c, { workspaceId });
      if (!acting.ok) return c.json({ error: acting.error }, acting.status);

      const ctx = await createHubProtocolCallerContext(
        acting.userId,
        c.get("scopes") as string[],
        workspaceId ?? null
      );
      const caller = toolsRouter.createCaller(ctx as never);
      const tools = await caller.list({ workspaceId, limit });
      return c.json({ tools }, 200);
    } catch (err) {
      logger.error({ err }, "tools list failed");
      return c.json(
        { error: err instanceof Error ? err.message : "Unknown error" },
        httpStatusForTrpcError(err)
      );
    }
  });

  // ── GET /tools/:id ─────────────────────────────────────────────────────────
  app.get("/tools/:id", async (c) => {
    if (!hasScope(c.get("scopes") as string[], "hub-protocol.read")) {
      return c.json(
        { error: "Insufficient scope: hub-protocol.read required" },
        403
      );
    }

    const id = requireUuidParam(c, "id");
    if (id instanceof Response) return id;
    const idCheck = z.string().uuid().safeParse(id);
    if (!idCheck.success) {
      return c.json({ error: "id must be a UUID" }, 400);
    }
    try {
      const acting = await resolveActingContext(c, {});
      if (!acting.ok) return c.json({ error: acting.error }, acting.status);

      const ctx = await createHubProtocolCallerContext(
        acting.userId,
        c.get("scopes") as string[]
      );
      const caller = toolsRouter.createCaller(ctx as never);
      const result = await caller.get({ id });
      return c.json(result, 200);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Unknown error";
      logger.error({ err, id }, "tools get failed");
      return c.json({ error: msg }, httpStatusForTrpcError(err));
    }
  });

  // ── POST /tools/:id/webhook ────────────────────────────────────────────────
  // Thin door over toolsRouter.provisionWebhook (→ provisionInboundWebhook: the
  // visibility floor, the write gate on the loaded row and the mint run there).
  app.post("/tools/:id/webhook", async (c) => {
    if (!hasScope(c.get("scopes") as string[], "hub-protocol.write")) {
      return c.json(
        { error: "Insufficient scope: hub-protocol.write required" },
        403
      );
    }

    const id = requireUuidParam(c, "id");
    if (id instanceof Response) return id;

    const jsonRead = await readJsonBody(c);
    if (!jsonRead.ok) return jsonRead.res;
    const parsed = ProvisionWebhookRequestSchema.safeParse(jsonRead.body);
    if (!parsed.success) {
      return c.json({ error: parsed.error.message }, 400);
    }

    try {
      const acting = await resolveActingContext(c, {});
      if (!acting.ok) return c.json({ error: acting.error }, acting.status);

      const ctx = await createHubProtocolCallerContext(
        acting.userId,
        c.get("scopes") as string[]
      );
      const caller = toolsRouter.createCaller(ctx as never);
      const result = await caller.provisionWebhook({
        id,
        rotate: parsed.data.rotate,
      });
      return c.json(result, 200);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Unknown error";
      logger.error({ err, id }, "tools webhook provision failed");
      return c.json({ error: msg }, httpStatusForTrpcError(err));
    }
  });

  // ── POST /tools/:id/approve ────────────────────────────────────────────────
  // Thin door over the governed toolsRouter.setApproved (owner / pod-admin gate
  // runs inside the tRPC handler). Different method+path from /tools/:id — no
  // collision with GET/DELETE.
  app.post("/tools/:id/approve", async (c) => {
    if (!hasScope(c.get("scopes") as string[], "hub-protocol.write")) {
      return c.json(
        { error: "Insufficient scope: hub-protocol.write required" },
        403
      );
    }

    // SECURITY — approval is the human step: an agent caller (agent key or
    // the IS internal key) never reaches the approve, before the body is read.
    const blocked = rejectAgentApprover(c, "tool");
    if (blocked) return blocked;

    const id = requireUuidParam(c, "id");
    if (id instanceof Response) return id;
    const idCheck = z.string().uuid().safeParse(id);
    if (!idCheck.success) {
      return c.json({ error: "id must be a UUID" }, 400);
    }

    const jsonRead = await readJsonBody(c);
    if (!jsonRead.ok) return jsonRead.res;
    const parsed = ApproveToolRequestSchema.safeParse(jsonRead.body);
    if (!parsed.success) {
      return c.json({ error: parsed.error.message }, 400);
    }
    const approved = parsed.data.approved;

    try {
      // The key's grant bounds the act (T13: an app acting as the person never
      // holds a review verb): turning a tool on or off is the `tool.approve`
      // gate verb in the tool's own space. A pod-wide tool has none, so only a
      // grant pinned to no space reaches it. No grant = a signed-in person.
      const [target] = await db
        .select({ workspaceId: toolsTable.workspaceId })
        .from(toolsTable)
        .where(eq(toolsTable.id, id))
        .limit(1);
      const denial = await grantWriteDenial({
        subjectType: "tool",
        action: "approve",
        workspaceId: target?.workspaceId ?? null,
      });
      if (denial) return c.json({ error: denial }, 403);

      const acting = await resolveActingContext(c, {});
      if (!acting.ok) return c.json({ error: acting.error }, acting.status);

      const ctx = await createHubProtocolCallerContext(
        acting.userId,
        c.get("scopes") as string[]
      );
      const caller = toolsRouter.createCaller(ctx as never);
      // Reuse the governed setApproved — owner/pod-admin gate runs inside.
      const { waitsForAdmin } = await caller.setApproved({
        id,
        approved,
        ...(parsed.data.digest ? { digest: parsed.data.digest } : {}),
        ...(parsed.data.presence ? { presence: parsed.data.presence } : {}),
      });

      return c.json(
        { id, approved, ...(waitsForAdmin ? { waitsForAdmin } : {}) },
        200
      );
    } catch (err) {
      logger.error({ err, id }, "tools approve failed");
      // The typed refusal (PRESENCE_REQUIRED…) rides as `code`, as on
      // POST /proposals/:id/approve: the client asks for the proof and retries.
      return c.json(refusalBody(err), httpStatusForTrpcError(err));
    }
  });

  // ── DELETE /tools/:id ──────────────────────────────────────────────────────
  // Thin door over the governed toolsRouter.delete (write-gate on the loaded
  // row's workspaceId + checkPermissionOrPropose + audit all run inside).
  app.delete(
    "/tools/:id",
    hubDoor({
      class: "governed",
      act: "record.delete",
      target: { on: "row", table: "tools", field: "id" },
    }),
    async (c) => {
      if (!hasScope(c.get("scopes") as string[], "hub-protocol.write")) {
        return c.json(
          { error: "Insufficient scope: hub-protocol.write required" },
          403
        );
      }

      const id = requireUuidParam(c, "id");
      if (id instanceof Response) return id;
      const idCheck = z.string().uuid().safeParse(id);
      if (!idCheck.success) {
        return c.json({ error: "id must be a UUID" }, 400);
      }

      try {
        const acting = await resolveActingContext(c, {});
        if (!acting.ok) return c.json({ error: acting.error }, acting.status);

        const ctx = await createHubProtocolCallerContext(
          acting.userId,
          c.get("scopes") as string[]
        );
        const caller = toolsRouter.createCaller(ctx as never);
        const result = await caller.delete({ id });

        return c.json(
          { status: result.status, proposalId: result.proposalId ?? null },
          200
        );
      } catch (err) {
        const msg = err instanceof Error ? err.message : "Unknown error";
        logger.error({ err, id }, "tools delete failed");
        return c.json({ error: msg }, httpStatusForTrpcError(err));
      }
    }
  );

  // ── PATCH /tools/:id ────────────────────────────────────────────────────────
  app.patch("/tools/:id", async (c) => {
    if (!hasScope(c.get("scopes") as string[], "hub-protocol.write")) {
      return c.json(
        { error: "Insufficient scope: hub-protocol.write required" },
        403
      );
    }

    const id = requireUuidParam(c, "id");
    if (id instanceof Response) return id;
    const idCheck = z.string().uuid().safeParse(id);
    if (!idCheck.success) {
      return c.json({ error: "id must be a UUID" }, 400);
    }

    const parsed = z
      .object({
        name: z.string().min(1).max(255).optional(),
        description: z.string().optional(),
        credentialRef: z.string().optional(),
        config: z.record(z.string(), z.unknown()).optional(),
        metadata: z.record(z.string(), z.unknown()).optional(),
        executor: z.enum(EXECUTORS).optional(),
        kind: z.enum(TOOL_KINDS).optional(),
        inputSchema: z.record(z.string(), z.unknown()).optional(),
        status: z.enum(["active", "inactive", "error"]).optional(),
      })
      .safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) {
      return c.json({ error: parsed.error.message }, 400);
    }
    const body = parsed.data;

    try {
      const acting = await resolveActingContext(c, {});
      if (!acting.ok) return c.json({ error: acting.error }, acting.status);

      const ctx = await createHubProtocolCallerContext(
        acting.userId,
        c.get("scopes") as string[]
      );
      const caller = toolsRouter.createCaller(ctx as never);
      const result = await caller.update({
        id,
        name: body.name,
        description: body.description,
        credentialRef: body.credentialRef,
        config: body.config,
        metadata: body.metadata,
        executor: body.executor,
        kind: body.kind,
        inputSchema: body.inputSchema,
        status: body.status,
      });

      return c.json(result, 200);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Unknown error";
      logger.error({ err, id }, "tools update failed");
      return c.json({ error: msg }, httpStatusForTrpcError(err));
    }
  });

  // ── POST /tools/:id/auth-binding ────────────────────────────────────────────
  app.post("/tools/:id/auth-binding", async (c) => {
    if (!hasScope(c.get("scopes") as string[], "hub-protocol.write")) {
      return c.json(
        { error: "Insufficient scope: hub-protocol.write required" },
        403
      );
    }

    const id = requireUuidParam(c, "id");
    if (id instanceof Response) return id;
    const idCheck = z.string().uuid().safeParse(id);
    if (!idCheck.success) {
      return c.json({ error: "id must be a UUID" }, 400);
    }

    const parsed = z
      .object({
        authBinding: z.enum(TOOL_AUTH_BINDINGS),
      })
      .safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) {
      return c.json({ error: parsed.error.message }, 400);
    }
    const { authBinding } = parsed.data;

    try {
      const acting = await resolveActingContext(c, {});
      if (!acting.ok) return c.json({ error: acting.error }, acting.status);

      const ctx = await createHubProtocolCallerContext(
        acting.userId,
        c.get("scopes") as string[]
      );
      const caller = toolsRouter.createCaller(ctx as never);
      const result = await caller.setAuthBinding({ id, authBinding });

      return c.json(result, 200);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Unknown error";
      logger.error({ err, id }, "tools setAuthBinding failed");
      return c.json({ error: msg }, httpStatusForTrpcError(err));
    }
  });

  // ── GET /tools/:id/credentials ──────────────────────────────────────────────
  app.get("/tools/:id/credentials", async (c) => {
    if (!hasScope(c.get("scopes") as string[], "hub-protocol.read")) {
      return c.json(
        { error: "Insufficient scope: hub-protocol.read required" },
        403
      );
    }

    const id = requireUuidParam(c, "id");
    if (id instanceof Response) return id;
    const idCheck = z.string().uuid().safeParse(id);
    if (!idCheck.success) {
      return c.json({ error: "id must be a UUID" }, 400);
    }

    try {
      const acting = await resolveActingContext(c, {});
      if (!acting.ok) return c.json({ error: acting.error }, acting.status);

      const ctx = await createHubProtocolCallerContext(
        acting.userId,
        c.get("scopes") as string[]
      );
      const caller = toolsRouter.createCaller(ctx as never);
      const result = await caller.listBoundCredentials({ toolId: id });

      return c.json({ credentials: result }, 200);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Unknown error";
      logger.error({ err, id }, "tools listBoundCredentials failed");
      return c.json({ error: msg }, httpStatusForTrpcError(err));
    }
  });

  // ── POST /tools/:id/credentials ─────────────────────────────────────────────
  app.post(
    "/tools/:id/credentials",
    hubDoor({
      class: "governed",
      act: "record.change",
      target: { on: "row", table: "tools", field: "id" },
    }),
    async (c) => {
      if (!hasScope(c.get("scopes") as string[], "hub-protocol.write")) {
        return c.json(
          { error: "Insufficient scope: hub-protocol.write required" },
          403
        );
      }

      const id = requireUuidParam(c, "id");
      if (id instanceof Response) return id;
      const idCheck = z.string().uuid().safeParse(id);
      if (!idCheck.success) {
        return c.json({ error: "id must be a UUID" }, 400);
      }

      const parsed = z
        .object({
          principalType: z.enum(["participant", "entity"]),
          principalId: z.string().min(1),
          secretId: z.string().uuid(),
        })
        .safeParse(await c.req.json().catch(() => null));
      if (!parsed.success) {
        return c.json({ error: parsed.error.message }, 400);
      }
      const { principalType, principalId, secretId } = parsed.data;

      try {
        const acting = await resolveActingContext(c, {});
        if (!acting.ok) return c.json({ error: acting.error }, acting.status);

        const ctx = await createHubProtocolCallerContext(
          acting.userId,
          c.get("scopes") as string[]
        );
        const caller = toolsRouter.createCaller(ctx as never);
        const result = await caller.bindCredential({
          toolId: id,
          principalType,
          principalId,
          secretId,
        });

        return c.json(result, 200);
      } catch (err) {
        const msg = err instanceof Error ? err.message : "Unknown error";
        logger.error({ err, id }, "tools bindCredential failed");
        return c.json({ error: msg }, httpStatusForTrpcError(err));
      }
    }
  );

  // ── DELETE /tools/:id/credentials/:linkId ───────────────────────────────────
  app.delete(
    "/tools/:id/credentials/:linkId",
    // The `linkId` is the secret: its row is the one this changes.
    hubDoor({
      class: "governed",
      act: "record.change",
      target: { on: "row", table: "secrets", field: "linkId" },
    }),
    async (c) => {
      if (!hasScope(c.get("scopes") as string[], "hub-protocol.write")) {
        return c.json(
          { error: "Insufficient scope: hub-protocol.write required" },
          403
        );
      }

      const linkId = requireUuidParam(c, "linkId");
      if (linkId instanceof Response) return linkId;
      const linkIdCheck = z.string().uuid().safeParse(linkId);
      if (!linkIdCheck.success) {
        return c.json({ error: "linkId must be a UUID" }, 400);
      }

      try {
        const acting = await resolveActingContext(c, {});
        if (!acting.ok) return c.json({ error: acting.error }, acting.status);

        const ctx = await createHubProtocolCallerContext(
          acting.userId,
          c.get("scopes") as string[]
        );
        const caller = toolsRouter.createCaller(ctx as never);
        const result = await caller.unbindCredential({ linkId });

        return c.json(result, 200);
      } catch (err) {
        const msg = err instanceof Error ? err.message : "Unknown error";
        logger.error({ err, linkId }, "tools unbindCredential failed");
        return c.json({ error: msg }, httpStatusForTrpcError(err));
      }
    }
  );
}
