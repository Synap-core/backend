/**
 * Hub Protocol REST — GET /capabilities/catalog
 *
 * The pack-grouped, status-computed capability CATALOG — the keystone of the
 * capability UX consolidation (CAPABILITIES-NORTH-STAR (team pod) §8 Phase 1). Where
 * `GET /capabilities` returns the FLAT verb × grant matrix (every tool/skill its
 * own, duplicated, entry), this door returns ONE `CapabilityCard` per PACK:
 *   - one card per installed capability CONTAINER (member tools → connection,
 *     member skills → verbs), plus
 *   - one card per AVAILABLE template not yet installed.
 *
 * Each card carries a computed `status` (the §3 state machine) and exactly one
 * `nextAction`, so every surface (CLI / browser / Raycast) renders the same
 * status-driven view. Thin door: scope-gate + trusted acting identity, then
 * delegate to `buildCapabilityCatalog`. Read-only (hub-protocol.read).
 *
 * Routes:
 *   GET /capabilities/catalog?workspaceId=<uuid> — { capabilities: CapabilityCard[] }
 */

import { z } from "@hono/zod-openapi";

import { INTENT_SLUG_RE } from "@synap/database/schema";
import { buildCapabilityCatalog } from "../../../services/capabilities/capability-catalog.js";
import { buildAutomationCatalog } from "../../../services/capabilities/automation-catalog.js";

import { ErrorSchema } from "./_codecs/_openapi.js";
import { registerOpenApi } from "./_codecs/_register.js";
import {
  hasScope,
  logger,
  resolveActingContext,
  type HubHono,
  httpStatusForTrpcError,
} from "./_shared.js";

// ── OpenAPI response schema (mirrors the CapabilityCard contract) ─────────────

const ConnectionSchema = z.object({
  required: z.boolean(),
  kind: z.enum(["provider", "vault"]).nullable(),
  provider: z.string().optional(),
  state: z.enum(["connected", "missing", "expired", "unavailable"]),
  account: z.string().optional(),
  // Pod-internal credential (a `vault://` secret the operator holds) vs a
  // third-party OAuth account — the distinction a surface needs to label
  // "internal key" rather than "connected account".
  internal: z.boolean().optional(),
  // The provider's connection list could not be read (broker fault / truncated
  // list), so `missing` is unmeasured, not a confirmed absence.
  unverified: z.object({ reason: z.string(), message: z.string() }).optional(),
});

const VerbParamSchema = z.object({
  name: z.string(),
  type: z.string().optional(),
  required: z.boolean().optional(),
  description: z.string().optional(),
});

const VerbSchema = z.object({
  verbId: z.string(),
  // Backing skill UUID — null for a verb of an available (uninstalled)
  // template. A client that wants to act on the SKILL (enable it, open it)
  // cannot resolve it from `verbId` (a name) alone.
  skillId: z.string().nullable(),
  label: z.string(),
  description: z.string().nullable().optional(),
  // `action` is a THIRD class the builder emits (a mutating dispatch such as
  // reply/send, as opposed to a create/update). Declaring only read|write here
  // made every action verb a schema violation on the wire.
  type: z.enum(["read", "write", "action"]),
  enabled: z.boolean(),
  governance: z.enum(["auto", "propose"]),
  runnable: z.boolean(),
  // Parameter NAMES, then the typed schema — what `cap run <verb> --<param>`
  // and the run form are built from.
  params: z.array(z.string()),
  paramsSchema: z.array(VerbParamSchema),
  // Functional tag off the backing skill (e.g. "enrichment") — lets a surface
  // find "the enrichment verbs" by CONFIGURATION instead of hardcoded ids.
  category: z.string().optional(),
  // Vendor-independent ROUTING intent (`ABSTRACT_VERBS`). Optional by nature: a
  // verb outside the closed vocabulary omits it rather than inventing one. A
  // field emitted by the builder but absent HERE is invisible to every generated
  // client, so the two must move together.
  intent: z.string().regex(INTENT_SLUG_RE).optional(),
});

const InstallParamSchema = z.object({
  name: z.string(),
  label: z.string().optional(),
  type: z.string().optional(),
  required: z.boolean().optional(),
  description: z.string().optional(),
  // Prompt masked. Absent from the declared contract, a client had no way to
  // know an install param carries a secret.
  secret: z.boolean().optional(),
  // How a person gets this value (the manifest's `obtain`, validated on read
  // by `readParamObtain`): an agent installing from the catalog shows these
  // steps beside the field instead of guessing where the key lives.
  obtain: z
    .object({
      url: z.string().optional(),
      steps: z.array(z.string()),
    })
    .optional()
    .describe(
      "How a person gets this value: numbered steps (at most 7) and the " +
        "https page they start on, from the capability manifest."
    ),
});

const CapabilityCardSchema = z.object({
  id: z.string().nullable(),
  key: z.string(),
  name: z.string(),
  description: z.string().nullable().optional(),
  source: z.enum(["installed", "available"]),
  status: z.enum([
    "available",
    "needs_connection",
    "connected",
    "draft",
    "ready",
    "partial",
    "unavailable",
  ]),
  connection: ConnectionSchema.optional(),
  verbs: z.array(VerbSchema),
  // The pack's composition — what is inside it — so a hero UI can render it
  // without re-deriving from verbs/connection.
  anatomy: z.object({
    tools: z.array(z.string()),
    skills: z.array(z.string()),
    credential: z.string().optional(),
  }),
  // What the caller must supply to APPLY an available template. Without these
  // a REST client cannot prompt for them and installs without a credential.
  installParams: z.array(InstallParamSchema),
  // Its member tool rows the run gate refuses: every run through one is
  // refused until a person turns it on (POST /tools/:id/approve). Present only
  // when one is off. `sharedKey`: it uses a shared key whose address a pod
  // admin has to check; `hosts`: where it sends its key; `digest`: the same,
  // as one value.
  toolsOff: z
    .array(
      z.object({
        id: z.string(),
        name: z.string(),
        sharedKey: z.literal(true).optional(),
        hosts: z.array(z.string()).optional(),
        digest: z.string(),
      })
    )
    .optional(),
  // The pod-wide Synap Core pack (first-party verbs, not a connector). Absent
  // on every other card — agent listings summarise it as one line and expand
  // it with `?key=`.
  builtIn: z.boolean().optional(),
  nextAction: z.object({
    // `run` only when the execute door can launch one of the pack's verbs
    // (the shared runnable projection); a ready pack it cannot launch is
    // `none` with the reason in `hint`.
    kind: z.enum(["add", "connect", "enable", "run", "none"]),
    hint: z.string(),
    // Deep link to THIS card — where `kind` is actually performed. Absent for an
    // available-only template (no installed container to open). `opensIn` is
    // present exactly when `url` is, and says which client can perform `kind`
    // there: `web` (the pod's own page — turning verbs on, or nothing to do) or
    // `desktop` (`connect`: only the app can connect an account).
    url: z.string().optional(),
    opensIn: z.enum(["web", "desktop"]).optional(),
  }),
});

// Automations are a SEPARATE marketplace kind (they USE capabilities, they are
// not merged INTO the "capability" kind) — surfaced as a distinct array with its
// own card shape, NOT folded into `capabilities`.
const AutomationCardSchema = z.object({
  kind: z.literal("automation"),
  id: z.string().nullable(),
  key: z.string(),
  name: z.string(),
  description: z.string().nullable().optional(),
  source: z.enum(["installed", "available"]),
  status: z.enum(["available", "installed"]),
  lifecycle: z.enum(["draft", "active", "paused", "error"]).optional(),
  triggerType: z.enum(["event", "cron", "webhook", "manual"]).optional(),
  nextAction: z.object({
    kind: z.enum(["add", "run", "none"]),
    hint: z.string(),
  }),
});

const CatalogResponseSchema = z.object({
  capabilities: z.array(CapabilityCardSchema),
  automations: z.array(AutomationCardSchema),
});

// ── Register function ──────────────────────────────────────────────────────

export function registerCapabilitiesCatalogRoutes(app: HubHono): void {
  registerOpenApi(app, {
    method: "get",
    path: "/capabilities/catalog",
    tags: ["Capabilities"],
    summary:
      "Pack-grouped, status-computed capability catalog (one row per pack)",
    description:
      "Returns ONE `CapabilityCard` per capability PACK: each installed container " +
      "(member tools folded into `connection`, member skills into `verbs`) plus " +
      "each available template not yet installed. Every card carries a computed " +
      "`status` (available / needs_connection / connected / draft / ready / " +
      "partial / unavailable) and exactly one `nextAction`. De-duped by pack " +
      "identity (the " +
      "container/template name) so duplicate bare tools/skills collapse under " +
      "their pack. Requires hub-protocol.read scope and a `workspaceId` query param.",
    request: {
      query: z.object({
        workspaceId: z.string().uuid(),
        // Only the card whose key (or container id) matches — e.g. expand the
        // Synap Core verbs a listing summarised as one line.
        key: z.string().optional(),
      }),
    },
    responses: {
      200: {
        description: "Capability catalog (pack cards)",
        schema: CatalogResponseSchema,
      },
      400: { description: "Bad request", schema: ErrorSchema },
      403: { description: "Forbidden", schema: ErrorSchema },
      500: { description: "Internal error", schema: ErrorSchema },
    },
  });

  // ── GET /capabilities/catalog ──────────────────────────────────────────────
  // Static route — declared with the other static `/capabilities/*` doors,
  // BEFORE any dynamic `/capabilities/:id` (none today), per the Hono rule.
  app.get("/capabilities/catalog", async (c) => {
    if (!hasScope(c.get("scopes") as string[], "hub-protocol.read")) {
      return c.json(
        { error: "Insufficient scope: hub-protocol.read required" },
        403
      );
    }

    const workspaceId = c.req.query("workspaceId");
    const wsCheck = z.string().uuid().safeParse(workspaceId);
    if (!wsCheck.success) {
      return c.json(
        { error: "workspaceId query param (UUID) is required" },
        400
      );
    }

    try {
      const acting = await resolveActingContext(c, { workspaceId });
      if (!acting.ok) return c.json({ error: acting.error }, acting.status);

      // ?extraKey= resolves a specific key/name even if excluded from the
      // default-sync list (syncByDefault=false) — the CLI's fallback when a
      // name search comes up empty, before it gives up.
      const extraKey = c.req.query("extraKey");
      const key = c.req.query("key")?.trim() || undefined;
      const catalogCtx = {
        // workspaceId is a required, validated query param here (wsCheck above),
        // so the membership branch of resolveActingContext returns it non-null.
        workspaceId: wsCheck.data,
        userId: acting.userId,
        ...(extraKey ? { extraKey } : {}),
        ...(key ? { key } : {}),
      };
      // Capability read path is untouched; automations are surfaced additively
      // as a separate kind via a sibling builder.
      const [capabilities, automations] = await Promise.all([
        buildCapabilityCatalog(catalogCtx),
        buildAutomationCatalog(catalogCtx),
      ]);
      return c.json({ capabilities, automations }, 200);
    } catch (err) {
      logger.error({ err }, "capabilities catalog failed");
      return c.json(
        { error: err instanceof Error ? err.message : "Unknown error" },
        httpStatusForTrpcError(err)
      );
    }
  });
}
