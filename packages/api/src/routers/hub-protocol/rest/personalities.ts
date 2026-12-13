/**
 * GET /api/hub/personalities — the personalities Synap AI can wear on a chat
 * turn for this person (slice 1, design 880e6ec7 §4, decision 5c657b30): the
 * pod-wide ones and the person's own, one per slug (theirs first). An app or
 * the chat picker lists them, then names one on the turn as `personality`
 * (`POST /api/chat/turns`, `POST /api/chat/stream`, `POST /api/hub/chat/stream`).
 *
 * GET /api/hub/personalities/:slug — one, as the person resolves it; 404 when
 * none.
 *
 * Read through the access layer (registry rule on `personalities`). Gate: the
 * grant fence admits a scoped key that reads `agent` (a PERSON door,
 * `GRANT_REST_GET_READS`): what Synap AI may be asked to wear is the person's
 * roster, which no space holds. Needs `hub-protocol.read`. Writes stay on the
 * person's own doors (`personalities.upsert` / `archive`, governed).
 */
import { z } from "@hono/zod-openapi";
import { createLogger } from "@synap-core/core";
import { AccessContext } from "../../../access/index.js";
import {
  PersonalitySlugSchema,
  getPersonality,
  listPersonalities,
  type PersonalityView,
} from "../../../services/personalities/personalities.js";
import { registerOpenApi } from "./_codecs/_register.js";
import { hasScope, httpStatusForTrpcError, type HubHono } from "./_shared.js";

const logger = createLogger({ module: "hub-personalities" });

/**
 * The documented shape: a duty's `writeMode` / `worker` (0506) are the agent
 * page's, not what a chat turn wears, so this door keeps its contract.
 */
function hubView(view: PersonalityView) {
  const { writeMode: _writeMode, worker: _worker, ...rest } = view;
  return rest;
}

const PersonalitySchema = z.object({
  id: z.string(),
  slug: z.string(),
  name: z.string(),
  icon: z.string().nullable(),
  description: z.string().nullable(),
  instructions: z.string(),
  skills: z.array(z.string()),
  contextRefs: z.array(z.object({ kind: z.string(), id: z.string() })),
  toolEmphasis: z.array(z.string()),
  modelTier: z.string().nullable(),
  scope: z.enum(["pod", "person"]),
  mine: z.boolean(),
  origin: z.string(),
  archived: z.boolean(),
  updatedAt: z.string(),
});
const ErrorSchema = z.object({ error: z.string() });

export function registerPersonalitiesRoutes(app: HubHono): void {
  registerOpenApi(app, {
    method: "get",
    path: "/personalities",
    tags: ["Personalities"],
    summary: "The personalities Synap AI can wear on a chat turn",
    description:
      "Pod-wide personalities and the caller's own, one per slug (the caller's own first), archived ones left out. " +
      "Name one on a chat turn as `personality` (its slug). Requires hub-protocol.read; a scoped key needs `agent.read`.",
    responses: {
      200: {
        description: "Personalities",
        schema: z.object({ personalities: z.array(PersonalitySchema) }),
      },
      403: { description: "Missing scope", schema: ErrorSchema },
    },
  });
  registerOpenApi(app, {
    method: "get",
    path: "/personalities/{slug}",
    tags: ["Personalities"],
    summary: "One personality, as the caller resolves its slug",
    description:
      "The caller's own personality of that slug, else the pod-wide one. Requires hub-protocol.read; a scoped key needs `agent.read`.",
    request: { params: z.object({ slug: z.string() }) },
    responses: {
      200: { description: "The personality", schema: PersonalitySchema },
      403: { description: "Missing scope", schema: ErrorSchema },
      404: { description: "No such personality", schema: ErrorSchema },
    },
  });

  app.get("/personalities", async (c) => {
    if (!hasScope(c.get("scopes") as string[], "hub-protocol.read")) {
      return c.json({ error: "Missing scope: hub-protocol.read" }, 403);
    }
    const userId = c.get("userId") as string;
    try {
      return c.json({
        personalities: (
          await listPersonalities(AccessContext.agent({ userId }))
        ).map(hubView),
      });
    } catch (err) {
      const status = httpStatusForTrpcError(err);
      if (status === 500)
        logger.error({ err }, "Could not read the personalities");
      return c.json({ error: "Could not read the personalities" }, status);
    }
  });

  app.get("/personalities/:slug", async (c) => {
    if (!hasScope(c.get("scopes") as string[], "hub-protocol.read")) {
      return c.json({ error: "Missing scope: hub-protocol.read" }, 403);
    }
    const slug = c.req.param("slug");
    if (!PersonalitySlugSchema.safeParse(slug).success) {
      return c.json({ error: `No personality "${slug}".` }, 404);
    }
    const userId = c.get("userId") as string;
    try {
      const found = await getPersonality(AccessContext.agent({ userId }), slug);
      if (!found) return c.json({ error: `No personality "${slug}".` }, 404);
      return c.json(hubView(found));
    } catch (err) {
      const status = httpStatusForTrpcError(err);
      if (status === 500)
        logger.error({ err, slug }, "Could not read the personality");
      return c.json({ error: "Could not read the personality" }, status);
    }
  });
}
