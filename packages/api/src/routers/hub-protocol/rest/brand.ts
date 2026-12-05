/**
 * Hub Protocol REST — brand kit (Content × Brand C2).
 *
 * GET /brand/kit?format=json|css|frame-md|od-design-system|dtcg|synap-css|css-shadcn
 *     [&projectId][&workspaceId]
 *
 * The ONE door every agent, the CLI and the IS use to read the caller's brand:
 * it resolves the Brand space and the brand identity in it for the project
 * (or the default brand) — see `services/brand/brand-kit-service.ts` — and
 * returns the kit rendered by the shared `@synap-core/types/brand-kit` module.
 *
 * `dtcg`, `synap-css` and `css-shadcn` render the brand's approved DTCG token
 * set instead of the kit: `dtcg` is the file, `css-shadcn` its shadcn
 * variables (a client app's kit, W6), `synap-css` its `--synap-*` declarations as JSON
 * `{vars, light, dark}` with no selector (the caller scopes them). Their `hash`
 * names the token set. A brand with no DTCG token set renders `{}` and empty
 * declarations: the caller keeps Synap's own values.
 *
 *   200 `{ format, content, hash, brandWorkspaceId, brandIdentityId,
 *          projectId, resolvedVia: "project" | "default-flag" | "only-brand",
 *          card }` — `card` is the brand card agents see at session start
 *       (`services/brand/brand-card.ts`, the same lines `synap_orient` gives),
 *       for a project's own brand; null otherwise. The IS appends it to the
 *       brand block of in-pod agents.
 *   404 `{ error, reason: "no-brand-space" | "no-brand-for-project" |
 *          "no-default-brand", message, brandWorkspaceId, projectId }` — a
 *       TYPED absence with a human `message`.
 *   5xx on a failed read — never an empty kit, never a 404.
 */

import { z } from "@hono/zod-openapi";
import { BRAND_KIT_FORMATS } from "@synap-core/types/brand-kit";

import { brandCardFor } from "../../../services/brand/brand-card.js";
import {
  exportResolvedBrandKit,
  resolveBrand,
} from "../../../services/brand/brand-kit-service.js";

import { ErrorSchema } from "./_codecs/_openapi.js";
import { registerOpenApi } from "./_codecs/_register.js";
import {
  hasScope,
  httpStatusForTrpcError,
  logger,
  resolveActingContext,
  type HubHono,
} from "./_shared.js";

const BrandKitQuerySchema = z.object({
  format: z
    .enum(BRAND_KIT_FORMATS as [string, ...string[]])
    .default("json")
    .transform((f) => f as (typeof BRAND_KIT_FORMATS)[number]),
  projectId: z.string().uuid().optional(),
  workspaceId: z.string().uuid().optional(),
});

const BrandKitResponseSchema = z.object({
  format: z.enum(BRAND_KIT_FORMATS as [string, ...string[]]),
  content: z.string(),
  hash: z.string(),
  brandWorkspaceId: z.string(),
  brandIdentityId: z.string(),
  projectId: z.string().nullable(),
  resolvedVia: z.enum(["project", "default-flag", "only-brand"]),
  card: z
    .string()
    .nullable()
    .describe(
      "The brand card agents see at session start: a few lines naming the brand, its grounds and primary colour, fonts, sonic logo and where to read more. Only for a project's own brand (`resolvedVia: project`); null otherwise."
    ),
});

const BrandKitNotFoundSchema = z.object({
  error: z.string(),
  reason: z.enum([
    "no-brand-space",
    "no-brand-for-project",
    "no-default-brand",
  ]),
  message: z.string(),
  brandWorkspaceId: z.string().nullable(),
  projectId: z.string().nullable(),
});

export function registerBrandRoutes(app: HubHono): void {
  registerOpenApi(app, {
    method: "get",
    path: "/brand/kit",
    tags: ["Brand"],
    summary:
      "The caller's brand kit (json, css, frame-md, od-design-system, dtcg, synap-css or css-shadcn)",
    description:
      "Resolves the Brand space (the given workspace or the brand source it " +
      "declares, else the pod's brand provider) and the brand identity in it — " +
      "the project's brand, else the brand flagged default, else the only " +
      "brand — and returns that brand's kit with a deterministic content " +
      "`hash`. `dtcg`, `synap-css` and `css-shadcn` render the brand's " +
      "approved DTCG token set instead (the file, its `--synap-*` " +
      "declarations, or its shadcn variables for a client app's kit, as JSON " +
      "`{vars, light, dark}` with no selector), hashed by that set; a brand " +
      "with none renders `{}` and empty declarations. " +
      "404 with a typed `reason` and a human `message` when there is " +
      "no brand; a failed read is a 5xx, never an empty kit.",
    request: { query: BrandKitQuerySchema },
    responses: {
      200: { description: "The kit", schema: BrandKitResponseSchema },
      400: { description: "Bad request", schema: ErrorSchema },
      403: { description: "Forbidden", schema: ErrorSchema },
      404: { description: "No brand", schema: BrandKitNotFoundSchema },
      500: { description: "Internal error", schema: ErrorSchema },
    },
  });

  app.get("/brand/kit", async (c) => {
    if (!hasScope(c.get("scopes") as string[], "hub-protocol.read")) {
      return c.json({ error: "Missing scope: hub-protocol.read" }, 403);
    }
    const parsed = BrandKitQuerySchema.safeParse({
      format: c.req.query("format") || undefined,
      projectId: c.req.query("projectId") || undefined,
      workspaceId: c.req.query("workspaceId") || undefined,
    });
    if (!parsed.success) {
      return c.json(
        { error: "Invalid query", details: parsed.error.flatten() },
        400
      );
    }
    // Identity only: the workspace is NOT membership-checked here — a Brand
    // Library is commonly pod-visible without membership. The resolver floors
    // every workspace with `userVisibleWhere` instead.
    const acting = await resolveActingContext(c, {});
    if (!acting.ok) return c.json({ error: acting.error }, acting.status);

    const { format, projectId, workspaceId } = parsed.data;
    try {
      const { resolution, kitSource } = await resolveBrand({
        userId: acting.userId,
        projectId,
        workspaceId,
      });
      if (!resolution.ok) {
        const { ok: _absent, ...absence } = resolution;
        return c.json({ error: absence.message, ...absence }, 404);
      }
      const { ok: _ok, ...resolved } = resolution;
      return c.json({
        ...exportResolvedBrandKit(kitSource, format),
        ...resolved,
        card: await brandCardFor({
          userId: acting.userId,
          resolution,
          kitSource,
        }),
      });
    } catch (err) {
      logger.error({ err }, "brand.kit failed");
      const status = httpStatusForTrpcError(err);
      return c.json(
        { error: err instanceof Error ? err.message : "Unknown error" },
        // A failed read must never look like a typed absence.
        status === 404 ? 500 : status
      );
    }
  });
}
