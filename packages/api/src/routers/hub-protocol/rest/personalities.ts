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
 * roster, which no space holds. Needs `hub-protocol.read`.
 *
 * AN AGENT PROPOSES (decision 689e87e9), never writes: needs
 * `hub-protocol.write` and an agent key; each files ONE proposal through the
 * service the MCP tools share (`services/personalities/propose-personality.ts`)
 * and always waits for a person. A person writes on their own signed-in door
 * (`personalities.upsert` / `archive`).
 *
 * POST  /api/hub/personalities                → propose making one
 * PATCH /api/hub/personalities/:slug          → propose an edit (fields sent)
 * POST  /api/hub/personalities/:slug/archive  → propose archiving it
 */
import { z } from "@hono/zod-openapi";
import type { Context } from "hono";
import { ZodError } from "zod";
import { createLogger } from "@synap-core/core";
import { AccessContext } from "../../../access/index.js";
import {
  PersonalitySlugSchema,
  PersonalityWriteRefused,
  getPersonality,
  listPersonalities,
  type PersonalityUpsertInput,
  type PersonalityView,
} from "../../../services/personalities/personalities.js";
import {
  proposePersonalityArchive,
  proposePersonalityCreate,
  proposePersonalityUpdate,
  type PersonalityEditPatch,
  type PersonalityProposalResult,
} from "../../../services/personalities/propose-personality.js";
import { registerOpenApi } from "./_codecs/_register.js";
import {
  hasScope,
  httpStatusForTrpcError,
  readJsonBody,
  type HubHono,
  type HubVariables,
} from "./_shared.js";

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

const ScopeSchema = z.enum(["person", "pod"]);
/** What an agent may set; an edit sends only what changes. */
const WriteFieldsSchema = z.object({
  name: z.string().max(200).optional(),
  icon: z.string().max(40).nullable().optional(),
  description: z.string().max(300).nullable().optional(),
  instructions: z.string().max(20_000).optional(),
  skills: z.array(z.string()).max(20).optional(),
  toolEmphasis: z.array(z.string()).max(20).optional(),
  modelTier: z.string().nullable().optional(),
  reasoning: z.string().max(2_000).optional(),
});
const CreateBodySchema = WriteFieldsSchema.extend({
  slug: z.string(),
  name: z.string().max(200),
  scope: ScopeSchema.optional(),
});
const UpdateBodySchema = WriteFieldsSchema.extend({
  scope: ScopeSchema.optional(),
});
const ArchiveBodySchema = z.object({
  scope: ScopeSchema.optional(),
  reasoning: z.string().max(2_000).optional(),
});
const ProposedSchema = z.object({
  status: z.literal("proposed"),
  proposalId: z.string(),
  slug: z.string(),
});

/** The service's answer as HTTP: proposed is 200; a refusal its code. */
async function proposalAnswer(
  c: Context<{ Variables: HubVariables }>,
  run: () => Promise<PersonalityProposalResult>
) {
  try {
    const result = await run();
    if (result.status === "denied")
      return c.json({ error: result.reason }, 403);
    return c.json(result);
  } catch (err) {
    if (err instanceof PersonalityWriteRefused)
      return c.json(
        { error: err.message },
        { NOT_FOUND: 404, CONFLICT: 409, FORBIDDEN: 403 }[err.code] as
          403 | 404 | 409
      );
    if (err instanceof ZodError)
      return c.json({ error: "Invalid request body" }, 400);
    const status = httpStatusForTrpcError(err);
    if (status === 500)
      logger.error({ err }, "Could not file the personality proposal");
    return c.json({ error: "Could not file the personality proposal" }, status);
  }
}

/** The fields of a body the service takes (reasoning and scope apart). */
function writeFieldsOf(
  body: z.infer<typeof WriteFieldsSchema>
): PersonalityEditPatch {
  const { reasoning: _reasoning, ...fields } = body;
  return Object.fromEntries(
    Object.entries(fields).filter(([, v]) => v !== undefined)
  ) as PersonalityEditPatch;
}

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

  registerOpenApi(app, {
    method: "post",
    path: "/personalities",
    tags: ["Personalities"],
    summary: "An agent proposes a new personality",
    description:
      "Files ONE proposal a person approves or refuses; nothing is written until then, and no grant, rule or pod setting applies it on its own. " +
      "Needs hub-protocol.write and an agent key (a person writes signed in). Refused: a slug already taken (live or archived), a pod-wide one the key's person may not change.",
    request: { body: CreateBodySchema },
    responses: {
      200: { description: "Proposed", schema: ProposedSchema },
      400: { description: "Invalid body", schema: ErrorSchema },
      403: { description: "Refused", schema: ErrorSchema },
      409: { description: "Slug already taken", schema: ErrorSchema },
    },
  });
  registerOpenApi(app, {
    method: "patch",
    path: "/personalities/{slug}",
    tags: ["Personalities"],
    summary: "An agent proposes an edit of a personality",
    description:
      "Send only the fields that change. Files ONE proposal; the approval is refused if the personality changed since. Needs hub-protocol.write and an agent key.",
    request: {
      params: z.object({ slug: z.string() }),
      body: UpdateBodySchema,
    },
    responses: {
      200: { description: "Proposed", schema: ProposedSchema },
      400: { description: "Invalid body", schema: ErrorSchema },
      403: { description: "Refused", schema: ErrorSchema },
      409: { description: "The edit changes nothing", schema: ErrorSchema },
      404: { description: "No live personality", schema: ErrorSchema },
    },
  });
  registerOpenApi(app, {
    method: "post",
    path: "/personalities/{slug}/archive",
    tags: ["Personalities"],
    summary: "An agent proposes archiving a personality",
    description:
      "Files ONE proposal; once a person approves, no agent wears it (the row stays). Needs hub-protocol.write and an agent key.",
    request: {
      params: z.object({ slug: z.string() }),
      body: ArchiveBodySchema,
    },
    responses: {
      200: { description: "Proposed", schema: ProposedSchema },
      403: { description: "Refused", schema: ErrorSchema },
      404: { description: "No live personality", schema: ErrorSchema },
    },
  });

  app.post("/personalities", async (c) => {
    if (!hasScope(c.get("scopes") as string[], "hub-protocol.write")) {
      return c.json({ error: "Missing scope: hub-protocol.write" }, 403);
    }
    const read = await readJsonBody(c);
    if (!read.ok) return read.res;
    const parsed = CreateBodySchema.safeParse(read.body);
    if (!parsed.success) return c.json({ error: "Invalid request body" }, 400);
    const { slug, scope, reasoning, ...rest } = parsed.data;
    return proposalAnswer(c, () =>
      proposePersonalityCreate({
        userId: c.get("userId") as string,
        agentUserId: c.get("agentUserId") as string | undefined,
        personality: {
          ...writeFieldsOf(rest),
          name: rest.name,
          slug,
          scope: scope ?? "person",
        } as PersonalityUpsertInput,
        ...(reasoning ? { reasoning } : {}),
      })
    );
  });

  app.post("/personalities/:slug/archive", async (c) => {
    if (!hasScope(c.get("scopes") as string[], "hub-protocol.write")) {
      return c.json({ error: "Missing scope: hub-protocol.write" }, 403);
    }
    const read = await readJsonBody(c);
    if (!read.ok) return read.res;
    const parsed = ArchiveBodySchema.safeParse(read.body);
    if (!parsed.success) return c.json({ error: "Invalid request body" }, 400);
    return proposalAnswer(c, () =>
      proposePersonalityArchive({
        userId: c.get("userId") as string,
        agentUserId: c.get("agentUserId") as string | undefined,
        slug: c.req.param("slug"),
        scope: parsed.data.scope ?? "person",
        ...(parsed.data.reasoning ? { reasoning: parsed.data.reasoning } : {}),
      })
    );
  });

  app.patch("/personalities/:slug", async (c) => {
    if (!hasScope(c.get("scopes") as string[], "hub-protocol.write")) {
      return c.json({ error: "Missing scope: hub-protocol.write" }, 403);
    }
    const read = await readJsonBody(c);
    if (!read.ok) return read.res;
    const parsed = UpdateBodySchema.safeParse(read.body);
    if (!parsed.success) return c.json({ error: "Invalid request body" }, 400);
    const { scope, reasoning, ...rest } = parsed.data;
    return proposalAnswer(c, () =>
      proposePersonalityUpdate({
        userId: c.get("userId") as string,
        agentUserId: c.get("agentUserId") as string | undefined,
        slug: c.req.param("slug"),
        scope: scope ?? "person",
        patch: writeFieldsOf(rest),
        ...(reasoning ? { reasoning } : {}),
      })
    );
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
