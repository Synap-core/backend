/**
 * Hub Protocol REST — governed workspace operations (R8a).
 *
 *   POST  /workspaces/:workspaceId/archive   { restore?, reasoning? }
 *   POST  /workspaces/:workspaceId/restore   { reasoning? }
 *   PATCH /workspaces/:workspaceId           { name?, description? } or { extension: { slug, on }, reasoning? }
 *   POST  /entities/move                     { entityIds[], workspaceId, reason? }
 *   POST  /automations/:automationId/move    { workspaceId, reasoning? }
 *   POST  /profiles/grant-access             { profileId, targetWorkspaceId, workspaceId?, reasoning? }
 *   POST  /projects/:projectId/file          { entityIds[], remove?, reasoning? }
 *   POST  /workspaces/:workspaceId/retire-into { dryRun?, reasoning? }
 *
 * Thin: each route validates the wire shape, resolves the acting user, and
 * forwards to `services/workspace-ops-doors.ts` — which forwards to the
 * governed tRPC procedure. An agent key gets `202 { status: "proposed" }`
 * (`jsonGoverned`); a human owner gets the applied result.
 */

import { z } from "zod";
import { z as oz } from "@hono/zod-openapi";
import type { Context } from "hono";
import {
  archiveWorkspaceDoor,
  fileIntoProjectDoor,
  grantProfileAccessDoor,
  moveEntitiesDoor,
  moveObjectDoor,
  renameWorkspaceDoor,
  setExtensionDoor,
  type WorkspaceOpsActor,
} from "../../../services/workspace-ops-doors.js";
import { retireIntoGoverned } from "../../../services/workspace-retire-into.js";
import { jsonGoverned } from "../proposal-response.js";
import { ErrorSchema } from "./_codecs/_openapi.js";
import { registerOpenApi } from "./_codecs/_register.js";
import {
  hasScope,
  httpStatusForTrpcError,
  isUuid,
  logger,
  readJsonBody,
  resolveActingContext,
  type HubHono,
  type HubVariables,
} from "./_shared.js";
import { hubDoor } from "../../../access/door-rule.js";

type Ctx = Context<{ Variables: HubVariables }, any>;

const reasoning = z.string().max(2000).optional();

/** Scope + acting user, or the error response to return. */
async function actorFor(
  c: Ctx
): Promise<
  { ok: true; actor: WorkspaceOpsActor } | { ok: false; res: Response }
> {
  const scopes = (c.get("scopes") as string[] | undefined) ?? [];
  if (!hasScope(scopes, "hub-protocol.write")) {
    return {
      ok: false,
      res: c.json(
        { error: "Insufficient scope: hub-protocol.write required" },
        403
      ),
    };
  }
  const acting = await resolveActingContext(c, {});
  if (!acting.ok) {
    return { ok: false, res: c.json({ error: acting.error }, acting.status) };
  }
  return {
    ok: true,
    actor: {
      userId: acting.userId,
      scopes,
      agentUserId: (c.get("agentUserId") as string | undefined) ?? null,
      sessionId: (c.get("sessionId") as string | undefined) ?? null,
      keyType: (c.get("keyType") as string | undefined) ?? null,
      keyWorkspaceId: (c.get("keyWorkspaceId") as string | undefined) ?? null,
    },
  };
}

function failure(c: Ctx, err: unknown, what: string) {
  logger.warn({ err }, `${what} failed`);
  return c.json(
    { error: err instanceof Error ? err.message : "Unknown error" },
    httpStatusForTrpcError(err)
  );
}

export function registerWorkspaceOpsRoutes(app: HubHono): void {
  const archiveOrRestore = (forceRestore: boolean) => async (c: Ctx) => {
    const a = await actorFor(c);
    if (!a.ok) return a.res;
    const workspaceId = c.req.param("workspaceId") ?? "";
    if (!isUuid(workspaceId)) {
      return c.json({ error: "workspaceId must be a UUID" }, 400);
    }
    const read = await readJsonBody(c);
    if (!read.ok) return read.res;
    const parsed = z
      .object({ restore: z.boolean().optional(), reasoning })
      .safeParse(read.body);
    if (!parsed.success) {
      return c.json(
        { error: "Invalid body", details: parsed.error.issues },
        400
      );
    }
    try {
      const result = await archiveWorkspaceDoor(a.actor, {
        workspaceId,
        restore: forceRestore || parsed.data.restore === true,
        reasoning: parsed.data.reasoning,
      });
      return jsonGoverned(c, result);
    } catch (err) {
      return failure(c, err, "workspace archive");
    }
  };

  app.post("/workspaces/:workspaceId/archive", archiveOrRestore(false));
  app.post("/workspaces/:workspaceId/restore", archiveOrRestore(true));

  // Move a space off a RETIRED template into the space of its replacement
  // (`services/workspace-retire-into.ts`). `dryRun` → 200 `{status:"plan"}`;
  // an agent key → 202 `{status:"proposed", proposalId, reviewUrl, plan}`; a
  // human → 200 `{status:"applied", plan, result}`; not retired / no
  // replacement / already archived → 409, replacement unreadable → 503, both
  // `{status:"refused", code, lifecycle, message, error}`.
  app.post("/workspaces/:workspaceId/retire-into", async (c) => {
    const a = await actorFor(c);
    if (!a.ok) return a.res;
    const workspaceId = c.req.param("workspaceId") ?? "";
    if (!isUuid(workspaceId)) {
      return c.json({ error: "workspaceId must be a UUID" }, 400);
    }
    const read = await readJsonBody(c);
    if (!read.ok) return read.res;
    const parsed = z
      .object({ dryRun: z.boolean().optional(), reasoning })
      .safeParse(read.body);
    if (!parsed.success) {
      return c.json(
        { error: "Invalid body", details: parsed.error.issues },
        400
      );
    }
    try {
      const result = await retireIntoGoverned({
        workspaceId,
        userId: a.actor.userId,
        agentUserId: a.actor.agentUserId,
        dryRun: parsed.data.dryRun === true,
        reasoning: parsed.data.reasoning,
      });
      if (result.status === "refused") {
        return c.json(
          { ...result, error: result.message },
          result.code === "TEMPLATE_UNREADABLE" ? 503 : 409
        );
      }
      return jsonGoverned(c, result);
    } catch (err) {
      return failure(c, err, "workspace retire-into");
    }
  });

  app.patch("/workspaces/:workspaceId", async (c) => {
    const a = await actorFor(c);
    if (!a.ok) return a.res;
    const workspaceId = c.req.param("workspaceId") ?? "";
    if (!isUuid(workspaceId)) {
      return c.json({ error: "workspaceId must be a UUID" }, 400);
    }
    const read = await readJsonBody(c);
    if (!read.ok) return read.res;
    const parsed = z
      .object({
        name: z.string().trim().min(1).max(100).optional(),
        description: z.string().max(2000).optional(),
        /** Switch an extension of the space off or on: a change of its own. */
        extension: z
          .object({ slug: z.string().min(1).max(200), on: z.boolean() })
          .optional(),
        reasoning,
      })
      .refine(
        (b) =>
          !b.extension || (b.name === undefined && b.description === undefined),
        { message: "Send extension alone, not with name or description" }
      )
      .safeParse(read.body);
    if (!parsed.success) {
      return c.json(
        { error: "Invalid body", details: parsed.error.issues },
        400
      );
    }
    try {
      const { extension, reasoning: why, ...rename } = parsed.data;
      const result = extension
        ? await setExtensionDoor(a.actor, {
            workspaceId,
            ...extension,
            reasoning: why,
          })
        : await renameWorkspaceDoor(a.actor, { workspaceId, ...rename });
      return jsonGoverned(c, result);
    } catch (err) {
      return failure(c, err, "workspace update");
    }
  });

  app.post("/entities/move", async (c) => {
    const a = await actorFor(c);
    if (!a.ok) return a.res;
    const read = await readJsonBody(c);
    if (!read.ok) return read.res;
    const parsed = z
      .object({
        entityIds: z.array(z.string().uuid()).min(1).max(500),
        workspaceId: z.string().uuid(),
        reason: z.string().max(2000).optional(),
      })
      .safeParse(read.body);
    if (!parsed.success) {
      return c.json(
        { error: "Invalid body", details: parsed.error.issues },
        400
      );
    }
    try {
      const result = await moveEntitiesDoor(a.actor, parsed.data);
      return c.json(result, 200);
    } catch (err) {
      return failure(c, err, "entity move");
    }
  });

  // Move one automation into another space (`moveObjectDoor` → `moveToSpace`,
  // the one move door, shared with MCP `synap_move_entities automationIds` and
  // tRPC `automations.move`). Refused (412) when its webhook source or its
  // trigger's project, record or channel is not in that space, naming each.
  const moveBody = oz.object({
    workspaceId: oz.string().uuid(),
    reasoning: oz.string().max(2000).optional(),
  });
  registerOpenApi(app, {
    method: "post",
    path: "/automations/{automationId}/move",
    tags: ["Automations"],
    summary: "Move an automation to another space",
    description:
      'Moves the automation into the destination space. Refused, naming each, when its webhook source is not in that space or its trigger watches a project, record or channel kept in another space. An agent key gets 202 `{status: "proposed"}`. `warnings` says what lapsed (an owner\'s approval that covered the old space).',
    request: {
      params: oz.object({ automationId: oz.string().uuid() }),
      body: moveBody,
    },
    responses: {
      200: {
        description: "Moved (or already there)",
        schema: oz.object({
          status: oz.enum(["moved", "unchanged"]),
          objectType: oz.literal("automation"),
          objectId: oz.string(),
          workspaceId: oz.string(),
          carriedAutomationIds: oz.array(oz.string()),
          warnings: oz.array(oz.string()),
        }),
      },
      202: {
        description: "Proposed: waits for a person's approval",
        schema: oz.object({
          status: oz.literal("proposed"),
          proposalId: oz.string(),
          reviewUrl: oz.string().optional(),
        }),
      },
      400: { description: "Bad request", schema: ErrorSchema },
      403: { description: "Forbidden", schema: ErrorSchema },
      404: { description: "Automation not found", schema: ErrorSchema },
      409: {
        description: "The space has one by that name",
        schema: ErrorSchema,
      },
      412: {
        description: "The move would break something",
        schema: ErrorSchema,
      },
      500: { description: "Internal error", schema: ErrorSchema },
    },
  });
  app.post("/automations/:automationId/move", async (c) => {
    const a = await actorFor(c);
    if (!a.ok) return a.res;
    const automationId = c.req.param("automationId") ?? "";
    if (!isUuid(automationId)) {
      return c.json({ error: "automationId must be a UUID" }, 400);
    }
    const read = await readJsonBody(c);
    if (!read.ok) return read.res;
    const parsed = moveBody.safeParse(read.body);
    if (!parsed.success) {
      return c.json(
        { error: "Invalid body", details: parsed.error.issues },
        400
      );
    }
    try {
      const result = await moveObjectDoor(a.actor, {
        objectType: "automation",
        objectId: automationId,
        workspaceId: parsed.data.workspaceId,
        reasoning: parsed.data.reasoning,
      });
      return jsonGoverned(c, result);
    } catch (err) {
      return failure(c, err, "automation move");
    }
  });

  app.post("/projects/:projectId/file", async (c) => {
    const a = await actorFor(c);
    if (!a.ok) return a.res;
    const projectId = c.req.param("projectId") ?? "";
    if (!isUuid(projectId)) {
      return c.json({ error: "projectId must be a UUID" }, 400);
    }
    const read = await readJsonBody(c);
    if (!read.ok) return read.res;
    const parsed = z
      .object({
        entityIds: z.array(z.string().uuid()).min(1).max(500),
        remove: z.boolean().optional(),
        reasoning,
      })
      .safeParse(read.body);
    if (!parsed.success) {
      return c.json(
        { error: "Invalid body", details: parsed.error.issues },
        400
      );
    }
    try {
      const result = await fileIntoProjectDoor(a.actor, {
        projectId,
        ...parsed.data,
      });
      return jsonGoverned(c, result);
    } catch (err) {
      return failure(c, err, "project file");
    }
  });

  app.post(
    "/profiles/grant-access",
    hubDoor({
      class: "governed",
      act: "record.change",
      target: { on: "row", table: "profiles", field: "profileId" },
    }),
    async (c) => {
      const a = await actorFor(c);
      if (!a.ok) return a.res;
      const read = await readJsonBody(c);
      if (!read.ok) return read.res;
      const parsed = z
        .object({
          profileId: z.string().uuid(),
          targetWorkspaceId: z.string().uuid(),
          workspaceId: z.string().uuid().optional(),
          reasoning,
        })
        .safeParse(read.body);
      if (!parsed.success) {
        return c.json(
          { error: "Invalid body", details: parsed.error.issues },
          400
        );
      }
      try {
        const result = await grantProfileAccessDoor(a.actor, parsed.data);
        return jsonGoverned(c, result);
      } catch (err) {
        return failure(c, err, "profile grant-access");
      }
    }
  );
}
