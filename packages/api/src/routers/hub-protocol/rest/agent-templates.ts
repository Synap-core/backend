/**
 * Hub Protocol REST — the agent templates INSTALLED on this pod, served to a
 * computer (wave d25e149c W4a, decision 99fec634), so the CLI reads the
 * program it runs from the pod and keeps no copy of its own:
 *
 *   GET /agent-templates         → { templates: lean[] }   (slug order)
 *   GET /agent-templates/:slug   → { template: full }       404 NOT_FOUND
 *                                  (`:slug` may be `<source>/<slug>`)
 *
 * Lean = what a computer needs to detect, connect and run each program:
 * slug, name, harness, aliases, worker, tried, detect, mcp, home, accepts,
 * requires, run, wake, timeoutSeconds, mark (its logo id), connect (how a
 * person connects it: copy text, never run), official (one of Synap's own:
 * the official source AND vendor, 0526, still running the catalog's wake).
 * Full adds practices, the starting
 * tool surface, launch, reopen, doors, triedAt and the catalog version.
 * `tried` is the EFFECTIVE one (`loadServedAgentTemplates`): the official
 * catalog's word, or a run that proved this wake and run on this pod.
 *
 * WHO MAY CALL: a computer's own key (`users.agent_type = 'machine'`) and the
 * person's own (a person's key, or signed in). Any other holder (an agent's
 * key, an app's, a service's, an integration key handed to another app) is
 * refused `NOT_ALLOWED` before a row is read. Needs `hub-protocol.read`.
 * The rows are pod-wide catalog data: no space, no grant subject; the
 * computer's key is a scoped grant, so the fence lists these two routes
 * (`grant-door-fence.ts`) and the admission is the route's.
 */

import { z } from "@hono/zod-openapi";
import type { Context } from "hono";
import {
  hasScope,
  isNonCliIntegrationKey,
  logger,
  type HubHono,
  type HubVariables,
} from "./_shared.js";
import { registerOpenApi } from "./_codecs/_register.js";
import { ErrorSchema } from "./_codecs/_openapi.js";
import {
  leanAgentTemplate,
  loadServedAgentTemplates,
} from "../../../services/agent-templates/installed.js";

const json = z.unknown().nullable();
const LeanSchema = z
  .object({
    slug: z.string(),
    name: z.string(),
    harness: z.string(),
    aliases: z.array(z.string()),
    worker: z.boolean(),
    tried: z.boolean(),
    detect: json,
    installPackage: z.string().nullable().openapi({
      description:
        "The tool package (a capability) that installs the program; null = none.",
    }),
    mcp: json,
    home: json,
    accepts: z.array(z.string()).nullable(),
    requires: json,
    run: json,
    wake: json,
    timeoutSeconds: z.number().int().nullable(),
    mark: z.string().nullable().openapi({
      description:
        "The service-marks id of the template's logo; null = its slug.",
    }),
    connect: json.openapi({
      description:
        "How a person connects it: COPY TEXT shown to a person (a deeplink, a command or steps), never run by the pod; null = not declared. Same shape as `connect` of the catalog's agent spec.",
    }),
    official: z.boolean().optional().openapi({
      description:
        "One of Synap's own templates (installed from the official source, published by the official vendor) whose wake is still the catalog's (equal to its update baseline). A local wake edit, keeping one's own wake over a catalog update, or an Undo of an applied wake update serves false (until the catalog's wake is applied again); so does a definition a person supplied. A computer re-pins a changed wake of an official template without a terminal; anything else asks.",
    }),
  })
  .openapi("AgentTemplateLean");
const FullSchema = LeanSchema.extend({
  practices: z.object({ skills: z.array(z.string()) }),
  toolProfile: z.string().nullable(),
  toolGroups: z.array(z.string()),
  launch: json,
  reopen: json,
  doors: z.array(z.string()).nullable(),
  triedAt: z.string().nullable(),
  version: z.string().nullable(),
}).openapi("AgentTemplate");

/** A computer's own key, or the person's: the callers this door serves. */
function refusal(
  c: Context<{ Variables: HubVariables }>
): { code: string; error: string } | null {
  if (!hasScope(c.get("scopes") ?? [], "hub-protocol.read"))
    return {
      code: "SCOPE_REQUIRED",
      error: "Insufficient scope: hub-protocol.read required",
    };
  const held = c.get("keyPrincipal");
  // No key principal = a signed-in session (or a device token): the person,
  // unless an agent acts.
  const person = held ? held.kind === "human" : !c.get("agentUserId");
  const computer = held?.kind === "machine";
  if (
    (!person && !computer) ||
    isNonCliIntegrationKey(c.get("keyType"), c.get("keyHubId"))
  )
    return {
      code: "NOT_ALLOWED",
      error:
        "Only a computer's own key or its person reads the agent templates.",
    };
  return null;
}

export function registerAgentTemplatesRoutes(app: HubHono): void {
  registerOpenApi(app, {
    method: "get",
    path: "/agent-templates",
    tags: ["Agents"],
    summary: "The agent templates installed on this pod (lean)",
    description:
      "A computer's own key or the person's. Every installed agent template with what a computer needs to detect, connect and run its program. `tried` is the effective one: the official catalog's, or a run that proved this wake and run on this pod.",
    responses: {
      200: {
        description: "The installed templates, by slug",
        schema: z.object({ templates: z.array(LeanSchema) }),
      },
      401: { description: "Unauthorized", schema: ErrorSchema },
      403: {
        description:
          "Not a computer's key nor the person's, or no hub-protocol.read",
        schema: ErrorSchema,
      },
      503: {
        description: "The templates could not be read",
        schema: ErrorSchema,
      },
    },
  });
  app.get("/agent-templates", async (c) => {
    if (!c.get("userId"))
      return c.json({ code: "UNAUTHORIZED", error: "Unauthorized" }, 401);
    const no = refusal(c);
    if (no) return c.json(no, 403);
    try {
      const all = await loadServedAgentTemplates();
      return c.json({ templates: all.map(leanAgentTemplate) });
    } catch (err) {
      logger.error({ err }, "agent templates could not be read");
      return c.json(
        {
          code: "TEMPLATES_UNAVAILABLE",
          error: "The agent templates could not be read. Try again.",
        },
        503
      );
    }
  });

  registerOpenApi(app, {
    method: "get",
    path: "/agent-templates/:slug",
    tags: ["Agents"],
    summary: "One installed agent template (full record)",
    description:
      "A computer's own key or the person's. The installed template `slug` with every field the pod keeps for it.",
    request: { params: z.object({ slug: z.string() }) },
    responses: {
      200: {
        description: "The template",
        schema: z.object({ template: FullSchema }),
      },
      401: { description: "Unauthorized", schema: ErrorSchema },
      403: {
        description:
          "Not a computer's key nor the person's, or no hub-protocol.read",
        schema: ErrorSchema,
      },
      404: {
        description: "No template installed by that slug",
        schema: ErrorSchema,
      },
      503: {
        description: "The template could not be read",
        schema: ErrorSchema,
      },
    },
  });
  // `{.+}`: a template from an added source is installed as
  // `<source>/<slug>` (`qualifiedPackageId`), one more path segment.
  app.get("/agent-templates/:slug{.+}", async (c) => {
    if (!c.get("userId"))
      return c.json({ code: "UNAUTHORIZED", error: "Unauthorized" }, 401);
    const no = refusal(c);
    if (no) return c.json(no, 403);
    const slug = c.req.param("slug");
    try {
      const [template] = await loadServedAgentTemplates(slug);
      if (!template)
        return c.json(
          {
            code: "NOT_FOUND",
            error: "No agent template is installed by that name.",
          },
          404
        );
      return c.json({ template });
    } catch (err) {
      logger.error({ err, slug }, "agent template could not be read");
      return c.json(
        {
          code: "TEMPLATES_UNAVAILABLE",
          error: "The agent template could not be read. Try again.",
        },
        503
      );
    }
  });
}
