/**
 * Hub Protocol REST — capabilities (capability-template applier)
 *
 * Headless seam so an external CLI (eve) can apply a CAPABILITY TEMPLATE — a
 * config descriptor that instantiates a set of {vault secrets · tools · skills}
 * in ONE call. The capability-layer counterpart to `workspaces.createFromDefinition`
 * (which instantiates {profiles · views}).
 *
 * Reuse, not duplication: this is a thin HTTP door. It resolves the trusted
 * acting identity (resolveActingContext — closes the cross-tenant IDOR), builds
 * a hub-protocol caller context (the SAME pattern rest/tools.ts & rest/skills-crud.ts
 * use), then delegates to `createCapabilityFromDefinition`, which itself creates
 * every tool/skill through the GOVERNED router callers (so governance, audit, and
 * side-effects are identical to the Phase-1 POST /tools & POST /skills routes).
 *
 * Routes:
 *   POST /capabilities/apply  — apply a CapabilityDefinition (inline) or a
 *                               seed templateKey + params (proposal-gated per resource)
 */

import { z } from "@hono/zod-openapi";
import { PACKAGE_UPDATE_ROW_KINDS } from "@synap-core/types/package-updates";
import {
  CapabilityComputerSpecSchema,
  TOOL_AUTH_BINDINGS,
  pickComputerSpec,
} from "@synap-core/types/capability-manifest";

import { loadCapabilityTemplate } from "../../../services/capabilities/create-from-definition.js";
import { ParamObtainSchema } from "../../../services/capabilities/param-obtain.js";
import {
  applyCapabilityDefinition,
  capabilityInstallParamsSchema,
} from "../../../services/capabilities/marketplace-install.js";
import { SYNAP_CATALOG } from "../../../services/capabilities/container-address.js";
import { assertMayApplyCapabilityDefinition } from "../../../services/capabilities/install-scope.js";
import {
  isSetupRequiredLike,
  SETUP_FAILURE_CLASSES,
} from "../../../services/proposals/setup-required-error.js";
import { mapSetupRequiredToTRPC } from "../../../utils/error-mappers.js";
import { INTENT_SLUG_RE } from "@synap/database/schema";
import {
  intentError,
  isKnownIntent,
} from "../../../services/capabilities/intent-registry.js";
import { rankByTerms } from "../../../utils/term-match.js";
import { foldVerbsByIntent } from "../../../services/capabilities/capability-intent-index.js";
import { reconcileCapabilitiesToTemplates } from "../../../services/capabilities/reconcile-capabilities-to-templates.js";
import {
  reconcileStandaloneConfigsToTemplates,
  detachStandaloneConfigSource,
} from "../../../services/capabilities/reconcile-standalone-configs-to-templates.js";
import { capabilitiesRouter } from "../../capabilities.js";
import { playbooksRouter } from "../../playbooks.js";
import { getConfinedWorkspace } from "../confine-workspace.js";
import { createHubProtocolCallerContext } from "../utils.js";
import { grantWriteDenial } from "../../../utils/grant-write-check.js";
import { isPodAdmin } from "../../../utils/workspace-role.js";
import { POD_WIDE_UPDATES_ARE_ADMINS } from "../../../services/package-updates/refusals.js";

import { ErrorSchema } from "./_codecs/_openapi.js";
import { registerOpenApi } from "./_codecs/_register.js";
import {
  getUserAccessibleWorkspaceIds,
  hasScope,
  logger,
  resolveActingContext,
  type HubHono,
  readJsonBody,
  httpStatusForTrpcError,
  requireUuidParam,
} from "./_shared.js";
import { playbookDefinitionSchema } from "../../../schemas/playbook-definition.js";

// ── Local OpenAPI schemas ────────────────────────────────────────────────────

export const ParamSpecSchema = z.object({
  name: z.string(),
  label: z.string().optional(),
  // Superset of @synap/playbooks' `PlaybookParamType` by exactly one member:
  // "password". It is an INPUT-RENDERING hint (mask the prompt) — nothing in the
  // applier reads `type` — and `proton.capability.json` ships three params
  // declaring it. Rejecting a whole capability install because a param is
  // labelled as a secret is disproportionate to what the field does.
  // FOLLOW-UP (outside this door): reconcile "password" into `PlaybookParamType`
  // so the TS union and this schema stop being a superset/subset pair.
  type: z
    .enum(["text", "number", "entity", "choice", "boolean", "password"])
    .optional(),
  required: z.boolean().optional(),
  default: z.unknown().optional(),
  description: z.string().optional(),
  // How a person gets this value: numbered steps + an https page, the act
  // ask's bounds (`services/capabilities/param-obtain.ts`).
  obtain: ParamObtainSchema.optional(),
});

export const VaultDefSchema = z.object({
  ref: z.string().min(1),
  name: z.string().min(1),
  /**
   * A SHARED pod key (e.g. an MCP server's service credential) rather than one
   * user's secret. Applied only to a pod-wide install. Sets `secrets.is_pod_wide`,
   * which removes the per-user vault-GRANT requirement for using it — the RUN is
   * still governed by the capability gate (same contract as 0211 connections).
   */
  podWide: z.boolean().optional(),
  value: z.string(),
  type: z
    .enum([
      "password",
      "api_key",
      "credential",
      "note",
      "card",
      "identity",
      "ssh_key",
      "certificate",
      "env_variable",
      "database",
      "oauth",
    ])
    .optional(),
  service: z.string().optional(),
  description: z.string().optional(),
});

export const ToolDefSchema = z.object({
  name: z.string().min(1),
  kind: z.enum(["builtin", "api", "mcp", "provider", "external", "script"]),
  description: z.string().optional(),
  inputSchema: z.record(z.string(), z.unknown()).optional(),
  credentialRef: z.string().optional(),
  /**
   * Whose credential the tool runs with: "static" (its own credentialRef,
   * the default), "fixed" (the same key, always: a company account),
   * "per_user", "per_agent" or "per_entity" (a vault key per principal). Persisted on the tool row at install. The rule that a
   * per-principal binding needs a vault credential is checked by the
   * installer (`capabilityAuthProblems`, @synap-core/types/capability-manifest).
   */
  authBinding: z.enum(TOOL_AUTH_BINDINGS).optional(),
  /** What the login will be allowed to do (shown to the person; not enforced). */
  scopes: z.array(z.string().min(1)).optional(),
  /**
   * Several ways to connect (design 26e884d9): each method carries its own
   * `credentialRef` / `authBinding` / `scopes`, plus `key`, `label`, `acts`,
   * `gives`, `podWide` and `config`. Shape-checked by the installer
   * (`capabilityAuthProblems`), which names every problem at once — a Zod
   * shape here would report only the first. Without this slot zod stripped
   * it and a methods[] tool installed with no credential at all.
   */
  methods: z.array(z.record(z.string(), z.unknown())).optional(),
  /** Method keys, most preferred first. Checked by the installer, like `methods`. */
  preference: z.array(z.string()).optional(),
  executor: z.enum(["is-agent", "external-agent", "hybrid"]).optional(),
  config: z.record(z.string(), z.unknown()).optional(),
  // Descriptive behavioral config stored in tool.metadata (the applier passes
  // t.metadata — omitting it here silently dropped inline-apply tool metadata).
  metadata: z.record(z.string(), z.unknown()).optional(),
});

export const SkillDefSchema = z.object({
  name: z.string().min(1),
  // Mirrors @synap/playbooks CapabilitySkillDef: instruction (prompt) · code (JS
  // in the IS isolate) · declarative (in-process provider-verb spec).
  kind: z.enum(["instruction", "code", "declarative", "builtin"]).optional(),
  scope: z.enum(["pod", "user", "workspace"]).optional(),
  agentTypes: z.array(z.string()).optional(),
  description: z.string().optional(),
  // Optional: a `declarative` skill carries `providerSpec` instead of code, and
  // an `instruction` skill may carry only documentation.
  code: z.string().min(1).optional(),
  /** Declarative provider-verb spec (kind="declarative"). */
  providerSpec: z.record(z.string(), z.unknown()).optional(),
  parameters: z.record(z.string(), z.unknown()).optional(),
  category: z.string().optional(),
  /**
   * Definition-owned keys of the skill's `metadata` bag — `readOnly` (the
   * authored read-only declaration the capability gate auto-runs on) and
   * `allowedHosts` (the sandbox egress allow-list). Same silent-strip class as
   * ToolDefSchema's `metadata`, whose slot was added for exactly this reason:
   * with no slot here zero strips the bag, `projectSkillMetadata(null, undefined)`
   * writes neither key, and an INLINE-applied definition (`POST
   * /capabilities/apply`, the path a private/agent-authored capability takes)
   * installs a read verb as a write — proposing on every agent call — and a code
   * verb with no egress, failing at run with `domain_not_approved`.
   */
  metadata: z.record(z.string(), z.unknown()).optional(),
  /**
   * ROUTING intent — what this verb MEANS, independent of its vendor. Validated
   * HERE, at the door, not only in the applier: `resolveVerbIntent` throws on an
   * unknown value, and that throw lands in this route's generic catch as a
   * **500**. A caller's bad input reported as a server fault is wrong twice —
   * it misattributes the failure, and 5xx is retryable, so an agent re-sends the
   * same invalid value instead of fixing it (this repo has already watched a
   * retry loop replay a schema error four times). Zod rejects it as a 400 with
   * the valid set named.
   */
  intent: z.string().regex(INTENT_SLUG_RE).optional(),
  // How the verb's parameters are read from its intent's one input (0368).
  // Shape-checked by the applier (`inputMapProblems`), which names every
  // problem at once — a Zod shape here would report only the first.
  inputMap: z.record(z.string(), z.unknown()).optional(),
  // What the verb offers for something a person typed (0610). An offer that
  // cannot work is dropped by the applier (`readVerbOffer`), never a refusal:
  // a later package may name a shape this pod has not learned.
  offer: z.record(z.string(), z.unknown()).optional(),
  executionMode: z.enum(["sync", "async", "box"]).optional(),
  timeoutSeconds: z.number().min(1).max(300).optional(),
  requires: z.array(z.string()).optional(),
  /**
   * The method keys of its tool that can serve this verb (absent: every
   * method). Checked by the installer (`capabilityAuthProblems`).
   */
  methods: z.array(z.string()).optional(),
});

// A PLAYBOOK template the definition seeds — the ONE playbook definition
// schema (schemas/playbook-definition.ts), the definition half of
// `playbooks.create`'s input. The local copy it replaces had no `scope`, so a
// capability-embedded project method was forced session-scoped. String fields
// support `{{param}}` interpolation like the rest of the definition.
export const PlaybookDefSchema = playbookDefinitionSchema.extend({
  // Kind + Facets: { facetSlug, filter? } — the facet twin of subjectProfile
  // (which role the playbook operates over). Type-level / forward-compat only:
  // validated at the definition boundary, not yet persisted (no column).
  subjectFacet: z.record(z.string(), z.unknown()).optional(),
});

export const McpServerDefSchema = z.object({
  slug: z
    .string()
    .min(1)
    .max(64)
    .regex(/^[a-z0-9-]+$/),
  name: z.string().min(1).max(128),
  description: z.string().optional(),
  transport: z.enum(["http", "stdio"]),
  // A capability definition is a TEMPLATE: the applier interpolates `{{param}}`
  // in every string field AFTER this validation runs. `.url()` alone therefore
  // rejected the pre-interpolation text — `datagouv.capability.json` declares
  // `url: "{{mcpUrl}}"` and could not install. Accept either a real URL or a
  // string carrying a placeholder; anything else is still rejected here.
  url: z
    .string()
    .min(1)
    .refine((v) => v.includes("{{") || URL.canParse(v), {
      message: "Must be a valid URL or contain a {{param}} placeholder",
    })
    .optional(),
  command: z.string().optional(),
  args: z.array(z.string()).optional(),
  env: z.record(z.string(), z.string()).optional(),
  enabled: z.boolean().optional(),
  /** Trusted package install may approve the official public MCP endpoint. */
  approved: z.boolean().optional(),
  /**
   * http: authenticate with a vault secret. `credentialRef` is a template-local
   * `vault[].ref` (rewritten to `vault://<id>` at install) or an existing
   * `vault://<id>`. The secret is resolved server-side, sent to the IS as a
   * header, and never stored on the row or shown to the agent.
   */
  auth: z
    .object({
      credentialRef: z.string().min(1),
      header: z
        .string()
        .regex(/^[A-Za-z0-9-]+$/, "Must be a valid HTTP header name"),
      prefix: z.string().optional(),
    })
    .optional(),
  /**
   * Which tools an agent may call INLINE; every other tool goes through the
   * pod's governance door. Omitted = governed (fail-closed). Declare
   * `{ default: "inline" }` only for a server that exposes nothing but reads.
   */
  toolPolicy: z
    .object({
      default: z.enum(["governed", "inline"]),
      inline: z.array(z.string().min(1)).optional(),
    })
    .optional(),
  metadata: z.record(z.string(), z.unknown()).optional(),
});

export const CapabilityDefinitionSchema = z
  .object({
    key: z.string().min(1),
    name: z.string().min(1),
    description: z.string().optional(),
    params: z.array(ParamSpecSchema).optional(),
    vault: z.array(VaultDefSchema).optional(),
    // OPTIONAL, defaulting to []. A capability is legitimately tools-only (a
    // Discord/Telegram bot: one transport tool, zero skills) or skills-only (an
    // `agency-skills`-style prompt pack: zero tools). Of the 25 shipped CP
    // capability templates, 8 carry `tools: []` and 8 carry `skills: []` — the
    // empty array is the norm, so REQUIRING the key was pure ceremony that made
    // an otherwise-valid definition un-appliable (the live 400 on the Discord
    // bridge's inline definition, which omits `skills` entirely).
    // `.default([])` also NORMALIZES: the applier iterates `def.tools` /
    // `def.skills` unguarded, so parsing here is what keeps that safe.
    tools: z.array(ToolDefSchema).optional().default([]),
    skills: z.array(SkillDefSchema).optional().default([]),
    // Optional: MCP servers registered so agents get live tools + mcp:// resolves.
    mcpServers: z.array(McpServerDefSchema).optional(),
    // Optional: session-template playbooks seeded alongside {vault · tools · skills}.
    playbooks: z.array(PlaybookDefSchema).optional(),
    // Optional: WHEN→THEN automations seeded alongside the capability (e.g. a
    // cron source-ingest). Loosely shaped; validated by automations.create.
    automations: z
      .array(
        z.object({
          name: z.string().min(1),
          description: z.string().optional(),
          triggerType: z.enum(["event", "cron", "webhook", "manual"]),
          triggerConfig: z.record(z.string(), z.unknown()).optional(),
          flowDefinition: z.object({
            nodes: z.array(z.record(z.string(), z.unknown())),
            edges: z.array(z.record(z.string(), z.unknown())),
          }),
          status: z.enum(["draft", "active", "paused", "error"]).optional(),
          metadata: z.record(z.string(), z.unknown()).optional(),
        })
      )
      .optional(),
    // Where it runs and how a computer installs, checks and removes it
    // (reconciliation f75fbb48 §3.5). Documented open here; the ONE rule
    // (`CapabilityComputerSpecSchema`, @synap-core/types/capability-manifest,
    // the catalog's own) checks them below, so a refusal names every problem
    // the catalog would.
    placement: z.record(z.string(), z.unknown()).optional(),
    install: z.record(z.string(), z.unknown()).optional(),
    verify: z.record(z.string(), z.unknown()).optional(),
    uninstall: z.record(z.string(), z.unknown()).optional(),
    permissions: z.record(z.string(), z.unknown()).optional(),
    licence: z.string().optional(),
    services: z.array(z.record(z.string(), z.unknown())).optional(),
    recipes: z.array(z.record(z.string(), z.unknown())).optional(),
    loginItem: z.record(z.string(), z.unknown()).optional(),
    postInstall: z.record(z.string(), z.unknown()).optional(),
    settings: z.record(z.string(), z.unknown()).optional(),
  })
  .superRefine((def, ctx) => {
    const blocks = pickComputerSpec(def as Record<string, unknown>);
    if (!blocks) return;
    const parsed = CapabilityComputerSpecSchema.safeParse(blocks);
    if (parsed.success) return;
    for (const issue of parsed.error.issues)
      ctx.addIssue({
        code: "custom",
        path: issue.path.map((p) => (typeof p === "symbol" ? String(p) : p)),
        message: issue.message,
      });
  });

const ApplyCapabilityRequestSchema = z
  .object({
    /** Apply an inline definition. Mutually exclusive with templateKey. */
    definition: CapabilityDefinitionSchema.optional(),
    /** Apply a seed template loaded by key (e.g. "generic-apikey"). */
    templateKey: z
      .string()
      .max(64)
      .regex(/^[a-z0-9-]+$/)
      .optional(),
    /** Param values substituted into `{{param}}` placeholders. */
    params: capabilityInstallParamsSchema.optional(),
    /** Omit for pod-wide. */
    workspaceId: z.string().uuid().optional(),
  })
  .refine((b) => !!b.definition || !!b.templateKey, {
    message: "Either definition or templateKey is required",
  });

const ApplyCapabilityResponseSchema = z.object({
  capabilityKey: z.string(),
  created: z.object({
    vault: z.array(z.record(z.string(), z.unknown())),
    mcpServers: z.array(z.record(z.string(), z.unknown())).optional(),
    tools: z.array(z.record(z.string(), z.unknown())),
    skills: z.array(z.record(z.string(), z.unknown())),
    playbooks: z.array(z.record(z.string(), z.unknown())),
    // `createCapabilityFromDefinition` returns an `automations` array too — keep
    // this doc schema in lockstep with the actual `CreateCapabilityResult.created`.
    automations: z.array(z.record(z.string(), z.unknown())),
  }),
  proposals: z.array(z.string()),
  /**
   * Each installed tool a provider calls back: `{tool, toolId, provider, url,
   * rotated, missingConfig, setupStep}`, or `{tool, toolId, provider, error}`.
   * The url carries a secret — show it to the person, never log it.
   */
  webhooks: z.array(z.record(z.string(), z.unknown())),
});

/**
 * The body the apply door returns when an install needs a HUMAN first — a
 * required param was not supplied (`missing_field`) or an account is not
 * connected (`no_connection`). Mirrors {@link SetupRequiredLike}; the status is
 * 400 / 412, never 500 (see the catch in `POST /capabilities/apply`).
 */
const SetupRequiredResponseSchema = z.object({
  failureClass: z.enum(SETUP_FAILURE_CLASSES),
  missingFields: z.array(z.string()),
  connection: z
    .object({
      provider: z.string().optional(),
      state: z.string().optional(),
    })
    .optional(),
  message: z.string(),
});

const CapabilitiesListResponseSchema = z.object({
  capabilities: z.array(z.record(z.string(), z.unknown())),
});

const CapabilityContainersListResponseSchema = z.object({
  capabilities: z.array(z.record(z.string(), z.unknown())),
});

const ReconcileCapabilitiesRequestSchema = z.object({
  dryRun: z.boolean().optional(),
});

const CapabilityReconcileEntrySchema = z.object({
  containerId: z.string(),
  name: z.string(),
  templateKey: z.string().optional(),
  reason: z.string(),
});

const ReconcileCapabilitiesResponseSchema = z.object({
  checked: z.number(),
  dryRun: z.boolean(),
  applied: z.array(CapabilityReconcileEntrySchema),
  skipped: z.array(CapabilityReconcileEntrySchema),
  updatesAvailable: z.array(CapabilityReconcileEntrySchema),
  conflicts: z.array(CapabilityReconcileEntrySchema),
});

const StandaloneKindSchema = z.enum(PACKAGE_UPDATE_ROW_KINDS);

const ReconcileConfigsRequestSchema = z.object({
  dryRun: z.boolean().optional(),
  /** Only the rows installed from these packages. */
  packageSlugs: z.array(z.string().min(1)).optional(),
  /** Only these view / skill / automation / agent template rows. */
  ids: z.array(z.string().uuid()).optional(),
});

const StandaloneReconcileEntrySchema = z.object({
  kind: StandaloneKindSchema,
  id: z.string(),
  name: z.string(),
  packageSlug: z.string().optional(),
  reason: z.string(),
});

const ReconcileConfigsResponseSchema = z.object({
  checked: z.number(),
  dryRun: z.boolean(),
  updated: z.array(StandaloneReconcileEntrySchema),
  ownerOwnedSkipped: z.array(StandaloneReconcileEntrySchema),
  skipped: z.array(StandaloneReconcileEntrySchema),
  conflicts: z.array(StandaloneReconcileEntrySchema),
});

const DetachConfigRequestSchema = z.object({
  kind: StandaloneKindSchema,
  id: z.string().uuid(),
});

const DetachConfigResponseSchema = z.object({
  detached: z.boolean(),
  kind: StandaloneKindSchema,
  id: z.string(),
  outcome: z.enum(["updated", "proposed"]).optional(),
  reason: z.string().optional(),
});

// ── Register function ──────────────────────────────────────────────────────

/**
 * Container ids holding at least one member brick that declares `intent`.
 *
 * `intent` is a property of a VERB, and the container list door returns
 * `capabilities` rows plus member COUNTS — no verbs. So the match cannot be
 * folded out of the containers themselves; it is resolved against the capability
 * REGISTRY (the one place verbs and their intents live, and the same
 * `foldVerbsByIntent` the `/capabilities` door and `synap_list_capabilities`
 * use) and mapped back through each brick's DERIVED `containerId`.
 *
 * Same lens shape as every other pod-wide read here: a workspace narrows to that
 * lens, its absence fans out over every accessible workspace and merges deduped
 * by capability id — one fold AFTER the merge, because `foldVerbsByIntent`
 * prefers a GRANTED duplicate and folding per-workspace could keep an un-granted
 * copy and drop the granted one.
 *
 * A brick with `containerId == null` (in no container) contributes nothing: it
 * is reachable through `GET /capabilities`, which has its own intent filter, and
 * inventing a container for it would be a placeholder, not an answer.
 */
async function containerIdsDeclaringIntent(
  userId: string,
  scopes: string[],
  workspaceId: string | null,
  intent: string
): Promise<Set<string>> {
  const wsIds = workspaceId
    ? [workspaceId]
    : await getUserAccessibleWorkspaceIds(userId);
  const settled = await Promise.allSettled(
    wsIds.map(async (wsId) => {
      const ctx = await createHubProtocolCallerContext(userId, scopes, wsId);
      return playbooksRouter
        .createCaller(ctx as never)
        .capabilityRegistry.list();
    })
  );
  const seen = new Set<string>();
  const caps = settled
    .flatMap((r) => (r.status === "fulfilled" ? r.value : []))
    .filter((cap) => {
      if (seen.has(cap.id)) return false;
      seen.add(cap.id);
      return true;
    });
  const containerOf = new Map<string, string | null>(
    caps.map((cap) => [
      cap.id,
      (cap as { containerId?: string | null }).containerId ?? null,
    ])
  );
  const out = new Set<string>();
  // NO CAST. `caps` is already RegistryCapability[] here, and the cast this
  // replaces is exactly what hid the containers-door defect: `as never` was
  // added because a container row is NOT a RegistryCapability, which erased the
  // one signal that would have said so. Typechecked without it — if a future
  // change makes this argument the wrong shape, tsc must say so.
  for (const match of foldVerbsByIntent(caps).get(intent) ?? []) {
    const containerId = containerOf.get(match.capabilityId);
    if (containerId) out.add(containerId);
  }
  return out;
}

/** An operator's pass changes what waits: the line on Home follows at once. */
async function sayWhatStillWaits(): Promise<void> {
  const { syncSpaceUpdateNotices } =
    await import("../../../services/package-updates/space-update-notices.js");
  await syncSpaceUpdateNotices();
}

export function registerCapabilitiesRoutes(app: HubHono): void {
  registerOpenApi(app, {
    method: "get",
    path: "/capabilities",
    tags: ["Capabilities"],
    summary: "List the capability read-model (verb × grant × approval matrix)",
    description:
      "Returns the unified `Capability[]` read-model for a workspace (pod-wide + " +
      "the given workspace): tools + skills + commands, each with `verbs` " +
      "(label/kind/granted/effectiveExecMode/govDefault), `governance` (the run " +
      "posture for an agent: auto runs now, propose files a review, none nothing " +
      "runs here) and `enabled` (the approval gate — a separate fact). Reuses the same `listCapabilities` adapter the " +
      "tRPC `playbooks.capabilityRegistry.list` exposes. Requires " +
      "hub-protocol.read scope. Pass `workspaceId` to scope to one workspace; " +
      "OMIT it for the pod-wide read (all accessible workspaces + globals, deduped). " +
      "Pass `intent` (a registry slug) to keep only the capabilities " +
      "declaring at least one verb with that vendor-independent routing intent — " +
      "applied AFTER the pod-wide merge, so a capability visible through two " +
      "workspaces is judged once. A verb declaring no intent never matches.",
    request: {
      query: z.object({
        workspaceId: z.string().uuid().optional(),
        intent: z.string().regex(INTENT_SLUG_RE).optional(),
      }),
    },
    responses: {
      200: {
        description: "Capability read-model",
        schema: CapabilitiesListResponseSchema,
      },
      400: { description: "Bad request", schema: ErrorSchema },
      403: { description: "Forbidden", schema: ErrorSchema },
      500: { description: "Internal error", schema: ErrorSchema },
    },
  });

  // ── GET /capabilities ──────────────────────────────────────────────────────
  // Door over the tRPC `playbooks.capabilityRegistry.list` (a workspaceProcedure).
  // workspaceId is OPTIONAL: provided → scope to that workspace; omitted → fan out
  // across the caller's accessible workspaces + pod-wide globals and merge (deduped).
  app.get("/capabilities", async (c) => {
    if (!hasScope(c.get("scopes") as string[], "hub-protocol.read")) {
      return c.json(
        { error: "Insufficient scope: hub-protocol.read required" },
        403
      );
    }

    const workspaceId = c.req.query("workspaceId");
    // workspaceId is OPTIONAL now: present → validate + scope to it; absent →
    // pod-wide read. Only reject a malformed (non-UUID) value that was supplied.
    if (
      workspaceId !== undefined &&
      !z.string().uuid().safeParse(workspaceId).success
    ) {
      return c.json({ error: "workspaceId query param must be a UUID" }, 400);
    }

    const intentRaw = c.req.query("intent")?.trim() || undefined;
    // Rejected at the door, never ignored: silently dropping an unknown filter
    // returns the WHOLE catalog under a question it did not answer.
    if (intentRaw !== undefined && !(await isKnownIntent(intentRaw))) {
      return c.json({ error: intentError(intentRaw) }, 400);
    }

    /**
     * Keep the capabilities declaring `intentRaw`, via the SHARED reverse index
     * — the same fold `synap_list_capabilities({intent})` uses, so the two doors
     * can never disagree about what "declares send_message" means.
     *
     * Deliberately applied to the MERGED, deduped list (and to the single-lens
     * list) rather than inside the fan-out: `foldVerbsByIntent` prefers a GRANTED
     * duplicate, so folding per-workspace and then merging could keep an
     * un-granted copy and drop the granted one. One fold, after the merge.
     */
    const applyIntentFilter = <T extends { id: string }>(caps: T[]): T[] => {
      if (intentRaw === undefined) return caps;
      const matchedCapIds = new Set(
        (foldVerbsByIntent(caps as never).get(intentRaw) ?? []).map(
          (m) => m.capabilityId
        )
      );
      return caps.filter((cap) => matchedCapIds.has(cap.id));
    };

    try {
      const acting = await resolveActingContext(c, { workspaceId });
      if (!acting.ok) return c.json({ error: acting.error }, acting.status);

      const scopes = c.get("scopes") as string[];

      // POD-WIDE (no workspace lens): the registry read is workspace-scoped
      // (pod-wide globals + the one workspace), so fan out across every workspace
      // the caller can access and merge, deduped by capability id. Mirrors the
      // GET /entities `scope=all` merge.
      if (!acting.workspaceId) {
        const wsIds = await getUserAccessibleWorkspaceIds(acting.userId);
        const settled = await Promise.allSettled(
          wsIds.map(async (wsId) => {
            const ctx = await createHubProtocolCallerContext(
              acting.userId,
              scopes,
              wsId
            );
            return playbooksRouter
              .createCaller(ctx as never)
              .capabilityRegistry.list();
          })
        );
        const seen = new Set<string>();
        const capabilities = settled
          .flatMap((r) => (r.status === "fulfilled" ? r.value : []))
          .filter((cap) => {
            if (seen.has(cap.id)) return false;
            seen.add(cap.id);
            return true;
          });
        return c.json({ capabilities: applyIntentFilter(capabilities) }, 200);
      }

      const ctx = await createHubProtocolCallerContext(
        acting.userId,
        scopes,
        acting.workspaceId
      );
      const caller = playbooksRouter.createCaller(ctx as never);
      const capabilities = await caller.capabilityRegistry.list();
      return c.json({ capabilities: applyIntentFilter(capabilities) }, 200);
    } catch (err) {
      logger.error({ err }, "capabilities list failed");
      return c.json(
        { error: err instanceof Error ? err.message : "Unknown error" },
        httpStatusForTrpcError(err) as never
      );
    }
  });

  registerOpenApi(app, {
    method: "get",
    path: "/capabilities/containers",
    tags: ["Capabilities"],
    summary:
      "List capability CONTAINERS (named bundles) the agent can discover",
    description:
      "Returns the capability containers visible in a workspace (pod-wide + the " +
      "given workspace). Each container is a named bundle of parts — Connections " +
      "(tools), Skills, and Built-ins — grouped via the `links` table as " +
      "`tool|skill --member_of--> capability`. Each returned container includes " +
      "its `parts` (connections/builtins/skills with names + kinds) so the agent " +
      "knows what each bundle contains. Thin door over the tRPC " +
      "`capabilities.containers.list` + `.get` callers. Pass `query` to SEARCH " +
      "(ranked match over container name/description + member names) instead of " +
      "the full dump; `limit` caps the result count (default 20 with a query). " +
      "No `kind` filter here — a container is a bundle, not a single-kind verb " +
      "(use the plain `/capabilities` list's `kind` filter for that axis). " +
      "Requires hub-protocol.read scope. Pass `workspaceId` to scope to one " +
      "workspace; OMIT it for the pod-wide read (all accessible workspaces + " +
      "globals, deduped). Pass `intent` (a registry slug) to keep " +
      "only the containers holding at least one MEMBER brick that declares that " +
      "vendor-independent routing intent — the intent lives on the verb, so the " +
      "match is resolved against the capability REGISTRY and mapped back through " +
      "each brick's `containerId`. A container whose members declare no intent " +
      "never matches.",
    request: {
      query: z.object({
        workspaceId: z.string().uuid().optional(),
        query: z.string().optional(),
        intent: z.string().regex(INTENT_SLUG_RE).optional(),
        limit: z.coerce.number().int().positive().optional(),
      }),
    },
    responses: {
      200: {
        description: "Capability containers with their member parts",
        schema: CapabilityContainersListResponseSchema,
      },
      400: { description: "Bad request", schema: ErrorSchema },
      403: { description: "Forbidden", schema: ErrorSchema },
      500: { description: "Internal error", schema: ErrorSchema },
    },
  });

  // ── GET /capabilities/containers ───────────────────────────────────────────
  // Thin door over the tRPC `capabilities.containers.list` + per-container `.get`
  // (both queries on a protectedProcedure). Static route — declared BEFORE any
  // dynamic `/capabilities/:id` (none today) per the Hono ordering rule.
  app.get("/capabilities/containers", async (c) => {
    if (!hasScope(c.get("scopes") as string[], "hub-protocol.read")) {
      return c.json(
        { error: "Insufficient scope: hub-protocol.read required" },
        403
      );
    }

    const workspaceId = c.req.query("workspaceId");
    // workspaceId is OPTIONAL: present → validate + scope to it; absent →
    // pod-wide read. Only reject a malformed (non-UUID) value that was supplied.
    if (
      workspaceId !== undefined &&
      !z.string().uuid().safeParse(workspaceId).success
    ) {
      return c.json({ error: "workspaceId query param must be a UUID" }, 400);
    }

    const intentRaw = c.req.query("intent")?.trim() || undefined;
    // Rejected at the door, never ignored: silently dropping an unknown filter
    // returns the WHOLE catalog under a question it did not answer.
    if (intentRaw !== undefined && !(await isKnownIntent(intentRaw))) {
      return c.json({ error: intentError(intentRaw) }, 400);
    }

    const query = c.req.query("query")?.trim() || undefined;
    const limitCheck = z.coerce
      .number()
      .int()
      .positive()
      .optional()
      .safeParse(c.req.query("limit"));
    const limit = limitCheck.success ? limitCheck.data : undefined;

    try {
      const acting = await resolveActingContext(c, { workspaceId });
      if (!acting.ok) return c.json({ error: acting.error }, acting.status);
      const scopes = c.get("scopes") as string[];

      // Enrich a workspace's containers with their member parts (names + kinds)
      // so the agent sees what each bundle holds, not just counts.
      const enrichForWs = async (wsId: string) => {
        const ctx = await createHubProtocolCallerContext(
          acting.userId,
          scopes,
          wsId
        );
        const caller = capabilitiesRouter.createCaller(ctx as never);
        const containers = await caller.containers.list({ workspaceId: wsId });
        return Promise.all(
          containers.map(async (container) => {
            const detail = await caller.containers.get({ id: container.id });
            return { ...container, members: detail.parts };
          })
        );
      };

      // POD-WIDE (no workspace lens): the container read is workspace-scoped, so
      // fan out across every accessible workspace and merge, deduped by container
      // id. Mirrors the GET /entities `scope=all` merge. A provided workspaceId
      // scopes to just that workspace (unchanged).
      let enriched: Awaited<ReturnType<typeof enrichForWs>>;
      if (!acting.workspaceId) {
        const wsIds = await getUserAccessibleWorkspaceIds(acting.userId);
        // One caller per workspace (a cheap ctx object), reused for the list AND
        // the detail fetch.
        const callerForWs = new Map<
          string,
          ReturnType<typeof capabilitiesRouter.createCaller>
        >();
        const getCaller = async (wsId: string) => {
          let caller = callerForWs.get(wsId);
          if (!caller) {
            const ctx = await createHubProtocolCallerContext(
              acting.userId,
              scopes,
              wsId
            );
            caller = capabilitiesRouter.createCaller(ctx as never);
            callerForWs.set(wsId, caller);
          }
          return caller;
        };

        // LIST across every accessible workspace, then dedup container ids
        // BEFORE the per-container `.get()` enrichment. A pod-wide global
        // container appears in EVERY workspace lens, so enriching per
        // (workspace, container) was an O(W×C) N+1 that fetched the same detail
        // repeatedly and deduped AFTER. Dedup first — keeping the first-seen
        // workspace so the surviving object and its detail-caller match the
        // prior dedup-after result — then fetch each unique container's detail
        // exactly once. `containers.get` scopes by userVisibleWhere(userId), so
        // the detail is identical regardless of which workspace's caller runs it.
        const listed = await Promise.allSettled(
          wsIds.map(async (wsId) => {
            const caller = await getCaller(wsId);
            const containers = await caller.containers.list({
              workspaceId: wsId,
            });
            return containers.map((container) => ({ container, wsId }));
          })
        );
        const seen = new Set<string>();
        const uniqueContainers = listed
          .flatMap((r) => (r.status === "fulfilled" ? r.value : []))
          .filter(({ container }) => {
            if (seen.has(container.id)) return false;
            seen.add(container.id);
            return true;
          });
        const settled = await Promise.allSettled(
          uniqueContainers.map(async ({ container, wsId }) => {
            const caller = await getCaller(wsId);
            const detail = await caller.containers.get({ id: container.id });
            return { ...container, members: detail.parts };
          })
        );
        enriched = settled.flatMap((r) =>
          r.status === "fulfilled" ? [r.value] : []
        );
      } else {
        enriched = await enrichForWs(acting.workspaceId);
      }

      // INTENT filter — applied here, after BOTH branches have produced the
      // merged/deduped list, and BEFORE `query`/`limit` so the intent narrows
      // the corpus the text matcher then ranks rather than the other way round.
      //
      // NOT the same fold as `GET /capabilities`. `intent` lives on a VERB
      // (`RegistryCapability.verbs[].intent`) and a container row carries no
      // verbs at all — it is a `capabilities` row plus member COUNTS. Folding
      // the containers themselves therefore matched nothing, ever, and returned
      // an empty list for every intent while typechecking clean behind the
      // `as never` the fold's argument needed. Resolve against the registry and
      // map back through each brick's `containerId` instead.
      if (intentRaw !== undefined) {
        const matched = await containerIdsDeclaringIntent(
          acting.userId,
          scopes,
          acting.workspaceId,
          intentRaw
        );
        enriched = enriched.filter((container) => matched.has(container.id));
      }

      // Search (D1): rank containers against `query` using the SAME matcher the
      // registry's `list_capabilities(query)` uses — no second implementation.
      // Matches the container name (primary), member names (secondary), and
      // description (tertiary).
      let result = enriched;
      if (query) {
        result = rankByTerms(query, enriched, (container) => ({
          primary: container.name,
          secondary: [
            ...container.members.connections,
            ...container.members.builtins,
            ...container.members.skills,
          ].map((p) => p.name),
          tertiary: container.description,
        }))
          .map((s) => s.item)
          .slice(0, limit ?? 20);
      } else if (limit !== undefined) {
        result = result.slice(0, limit);
      }

      return c.json({ capabilities: result }, 200);
    } catch (err) {
      logger.error({ err }, "capabilities containers list failed");
      return c.json(
        { error: err instanceof Error ? err.message : "Unknown error" },
        httpStatusForTrpcError(err) as never
      );
    }
  });

  registerOpenApi(app, {
    method: "post",
    path: "/capabilities/apply",
    tags: ["Capabilities"],
    summary: "Apply a capability template",
    description:
      "Instantiates a set of {vault secrets · tools · skills} from a config " +
      "descriptor (inline `definition` or a seed `templateKey`) + `params`. " +
      "`{{param}}` placeholders are interpolated; each tool/skill is created " +
      "through the governed routers (proposal-gated — proposal ids are surfaced " +
      "in `proposals`). An agent's re-apply that changes what an approved skill " +
      'says, runs or reaches is proposed (`status: "proposed"` and a `note` on ' +
      "that skill): the approved version stays in use until a person approves " +
      "it. Requires hub-protocol.write scope.",
    request: { body: ApplyCapabilityRequestSchema },
    responses: {
      200: {
        description: "Applied capability (created + proposed resources)",
        schema: ApplyCapabilityResponseSchema,
      },
      400: { description: "Bad request", schema: ErrorSchema },
      403: { description: "Forbidden", schema: ErrorSchema },
      404: { description: "Template not found", schema: ErrorSchema },
      412: {
        description: "Setup required — a human must supply a param or connect",
        schema: SetupRequiredResponseSchema,
      },
      500: { description: "Internal error", schema: ErrorSchema },
    },
  });

  app.post("/capabilities/apply", async (c) => {
    if (!hasScope(c.get("scopes") as string[], "hub-protocol.write")) {
      return c.json(
        { error: "Insufficient scope: hub-protocol.write required" },
        403
      );
    }

    const parsed = ApplyCapabilityRequestSchema.safeParse(
      await c.req.json().catch(() => null)
    );
    if (!parsed.success) {
      return c.json({ error: parsed.error.message }, 400);
    }
    const body = parsed.data;

    try {
      // SERVICE-KEY CONFINEMENT (Item 3): positive-pin a bound service key to its
      // workspace BEFORE the value reaches the acting-context resolve, the template
      // load, or the caller ctx (a mismatching body → 403). The door ctx-clamp does
      // NOT reach here — createCapabilityFromDefinition runs on a DIRECT
      // createHubProtocolCallerContext (not getCaller), and the inner resources read
      // the value we hand in.
      const workspaceId = getConfinedWorkspace(c, body.workspaceId);

      // Trusted acting identity + workspace (closes the cross-tenant IDOR).
      const acting = await resolveActingContext(c, {
        workspaceId: workspaceId ?? undefined,
      });
      if (!acting.ok) return c.json({ error: acting.error }, acting.status);

      // Resolve the definition: inline body wins, else load the seed template.
      let definition;
      try {
        definition =
          body.definition ??
          (await loadCapabilityTemplate(body.templateKey!, {
            workspaceId: workspaceId ?? null,
          }));
      } catch (loadErr) {
        return c.json(
          {
            error:
              loadErr instanceof Error ? loadErr.message : "Template not found",
          },
          404
        );
      }

      // Installed only where the person may install it (finding 15f4851e);
      // a refusal is a 403 (FORBIDDEN, below).
      await assertMayApplyCapabilityDefinition({
        userId: acting.userId,
        definition,
        workspaceId: workspaceId ?? null,
      });

      const ctx = await createHubProtocolCallerContext(
        acting.userId,
        c.get("scopes") as string[],
        workspaceId ?? null
      );

      // The shared apply step (marketplace-install.applyCapabilityDefinition)
      // normalizes the two collection fields the applier iterates unguarded
      // (`for (const t of def.tools)` / `for (const s of def.skills)`) and threads
      // `params` into the governed `createCapabilityFromDefinition`.
      const result = await applyCapabilityDefinition(
        definition,
        body.params,
        ctx,
        body.definition ? {} : { catalogSource: SYNAP_CATALOG }
      );
      return c.json(result, 200);
    } catch (err) {
      // SERVICE-KEY CONFINEMENT: a bound service key targeting another workspace
      // throws FORBIDDEN — surface 403, not a blanket 500. Duck-typed on `.code`
      // (bundled-build TRPCError identity defeats instanceof).
      if ((err as { code?: unknown })?.code === "FORBIDDEN")
        return c.json(
          { error: err instanceof Error ? err.message : "Forbidden" },
          403
        );
      // SETUP REQUIRED: an install that needs a HUMAN before it can apply (a
      // required param missing, or an account not connected) throws
      // `SetupRequiredError`, which carries NO `.code`. The generic mapping
      // below speaks only tRPC codes, so it would collapse this actionable
      // failure into an opaque 500. Surface the structured body with the SAME
      // status codes `failure-classification.ts`'s CLASS_TRPC_CODE assigns:
      // missing_field → BAD_REQUEST (400), no_connection → PRECONDITION_FAILED
      // (412).
      if (isSetupRequiredLike(err))
        return c.json(
          {
            failureClass: err.failureClass,
            missingFields: err.missingFields,
            connection: err.connection,
            message: err.message,
          },
          httpStatusForTrpcError(mapSetupRequiredToTRPC(err))
        );
      logger.error({ err }, "capabilities apply failed");
      return c.json(
        { error: err instanceof Error ? err.message : "Unknown error" },
        httpStatusForTrpcError(err) as never
      );
    }
  });

  // ── POST /capabilities/reconcile ───────────────────────────────────────────
  // On-demand trigger for the capability→template reconcile (the same pass the
  // boot hook runs). Runs in-process and returns the report synchronously —
  // both a manual "converge now" and the door to push an already-fixed CP
  // template (e.g. the `nango-google` `calendar_list` fix) onto a running pod
  // without waiting for the next restart.
  registerOpenApi(app, {
    method: "post",
    path: "/capabilities/reconcile",
    tags: ["Capabilities"],
    summary:
      "Reconcile installed capabilities to their Control-Plane templates",
    description:
      "Re-projects drifted capability-template skills (providerSpec/parameters/" +
      "code/description) onto their installed containers through the governed " +
      "`createCapabilityFromDefinition` applier — add-only, never touches a " +
      "skill the template doesn't declare. `dryRun:true` computes the report " +
      "without writing. Requires hub-protocol.write scope.",
    request: { body: ReconcileCapabilitiesRequestSchema },
    responses: {
      200: {
        description: "Reconcile report",
        schema: ReconcileCapabilitiesResponseSchema,
      },
      403: { description: "Forbidden", schema: ErrorSchema },
      500: { description: "Internal error", schema: ErrorSchema },
    },
  });

  app.post("/capabilities/reconcile", async (c) => {
    if (!hasScope(c.get("scopes") as string[], "hub-protocol.write")) {
      return c.json(
        { error: "Insufficient scope: hub-protocol.write required" },
        403
      );
    }
    const jsonRead = await readJsonBody(c);
    if (!jsonRead.ok) return jsonRead.res;
    const parsed = ReconcileCapabilitiesRequestSchema.safeParse(jsonRead.body);
    if (!parsed.success) {
      return c.json({ error: parsed.error.message }, 400);
    }

    // A non-dryRun reconcile fans out ADD-ONLY re-projection writes across every
    // installed capability pod-wide (each attributed to its own owner). That is an
    // operator/admin convergence action, NOT an agent action — an agent credential
    // must never trigger a pod-wide re-projection (same stance as rejectAgentReviewer).
    // A dryRun is read-only (no writes), so it's allowed for anyone with the scope.
    const agentUserId = c.get("agentUserId");
    if (agentUserId && !parsed.data.dryRun) {
      logger.warn(
        { agentUserId },
        "agent credential attempted a pod-wide capability reconcile — blocked (operator action)"
      );
      return c.json(
        {
          error:
            "An agent credential cannot trigger a pod-wide capability reconcile. Run it from a human/operator session, or pass { dryRun: true } to preview.",
        },
        403
      );
    }
    if (!parsed.data.dryRun) {
      const grantDenied = await grantWriteDenial({
        subjectType: "capability",
        action: "update",
      });
      if (grantDenied) return c.json({ error: grantDenied }, 403);
    }
    // Resolve a trusted acting identity (not just a bearer scope) — closes the
    // "any write-scoped key" gap; boot-time reconcile is unaffected (it never
    // hits this route).
    const acting = await resolveActingContext(c, {});
    if (!acting.ok) return c.json({ error: acting.error }, acting.status);

    try {
      if (!parsed.data.dryRun && !(await isPodAdmin(acting.userId)))
        return c.json({ error: POD_WIDE_UPDATES_ARE_ADMINS }, 403);
      const report = await reconcileCapabilitiesToTemplates({
        dryRun: parsed.data.dryRun,
        personAsked: true,
      });
      if (!report.dryRun) {
        const { recordCapabilitiesApplied } =
          await import("../../../services/package-updates/receipts.js");
        await recordCapabilitiesApplied(acting.userId, report.applied);
        await sayWhatStillWaits();
      }
      return c.json(report, 200);
    } catch (err) {
      logger.error({ err }, "capabilities reconcile failed");
      return c.json(
        { error: err instanceof Error ? err.message : "Unknown error" },
        httpStatusForTrpcError(err) as never
      );
    }
  });

  // ── POST /configs/reconcile ────────────────────────────────────────────────
  // On-demand trigger for the STANDALONE-CONFIG reconcile (views / skills /
  // automations) — the lighter-config counterpart to POST /capabilities/reconcile
  // and the same pass the boot hook runs. Field-level 3-way merge: never
  // overwrites a user-edited field. `dryRun:true` computes the report without
  // writing. Requires hub-protocol.write scope.
  registerOpenApi(app, {
    method: "post",
    path: "/configs/reconcile",
    tags: ["Capabilities"],
    summary:
      "Reconcile standalone-installed views/skills/automations to their templates",
    description:
      "Advances each standalone-installed view/skill/automation's untouched " +
      "fields to its source marketplace template through the governed per-kind " +
      "`.update` door. A user-edited field is owner-owned — left alone and " +
      "reported. A private/unsynced package is skipped. `packageSlugs` and " +
      "`ids` narrow the pass to those packages and rows (an empty list " +
      "reconciles nothing). `dryRun:true` computes the report without " +
      "writing. Requires hub-protocol.write scope.",
    request: { body: ReconcileConfigsRequestSchema },
    responses: {
      200: {
        description: "Reconcile report",
        schema: ReconcileConfigsResponseSchema,
      },
      403: { description: "Forbidden", schema: ErrorSchema },
      500: { description: "Internal error", schema: ErrorSchema },
    },
  });

  app.post("/configs/reconcile", async (c) => {
    if (!hasScope(c.get("scopes") as string[], "hub-protocol.write")) {
      return c.json(
        { error: "Insufficient scope: hub-protocol.write required" },
        403
      );
    }
    const jsonRead = await readJsonBody(c);
    if (!jsonRead.ok) return jsonRead.res;
    const parsed = ReconcileConfigsRequestSchema.safeParse(jsonRead.body);
    if (!parsed.success) {
      return c.json({ error: parsed.error.message }, 400);
    }

    // A non-dryRun reconcile fans out convergence writes across every installed
    // standalone config pod-wide — an operator/admin action, NOT an agent one
    // (same stance as the capability reconcile above). A dryRun is read-only and
    // allowed for anyone with the scope.
    const agentUserId = c.get("agentUserId");
    if (agentUserId && !parsed.data.dryRun) {
      logger.warn(
        { agentUserId },
        "agent credential attempted a pod-wide config reconcile — blocked (operator action)"
      );
      return c.json(
        {
          error:
            "An agent credential cannot trigger a pod-wide config reconcile. Run it from a human/operator session, or pass { dryRun: true } to preview.",
        },
        403
      );
    }
    if (!parsed.data.dryRun) {
      const grantDenied = await grantWriteDenial({
        subjectType: "capability",
        action: "update",
      });
      if (grantDenied) return c.json({ error: grantDenied }, 403);
    }
    // Resolve a trusted acting identity (not just a bearer scope).
    const acting = await resolveActingContext(c, {});
    if (!acting.ok) return c.json({ error: acting.error }, acting.status);

    try {
      if (!parsed.data.dryRun && !(await isPodAdmin(acting.userId)))
        return c.json({ error: POD_WIDE_UPDATES_ARE_ADMINS }, 403);
      const report = await reconcileStandaloneConfigsToTemplates({
        dryRun: parsed.data.dryRun,
        packageSlugs: parsed.data.packageSlugs,
        ids: parsed.data.ids,
        receipt: { source: "person", userId: acting.userId },
      });
      if (!parsed.data.dryRun) await sayWhatStillWaits();
      return c.json(report, 200);
    } catch (err) {
      logger.error({ err }, "configs reconcile failed");
      return c.json(
        { error: err instanceof Error ? err.message : "Unknown error" },
        httpStatusForTrpcError(err) as never
      );
    }
  });

  // ── POST /configs/detach ───────────────────────────────────────────────────
  // Sever a standalone config's marketplace source-link so it stops reconciling.
  // Persists through the governed per-kind `.update` door (attributed to the
  // acting user). Requires hub-protocol.write scope.
  registerOpenApi(app, {
    method: "post",
    path: "/configs/detach",
    tags: ["Capabilities"],
    summary: "Detach a view/skill/automation from its marketplace template",
    description:
      "Clears the `marketSource` source-link on a standalone-installed " +
      "view/skill/automation so a future template change no longer reconciles " +
      "onto it. Persisted through the governed per-kind `.update` door. Requires " +
      "hub-protocol.write scope.",
    request: { body: DetachConfigRequestSchema },
    responses: {
      200: { description: "Detach result", schema: DetachConfigResponseSchema },
      400: { description: "Bad request", schema: ErrorSchema },
      403: { description: "Forbidden", schema: ErrorSchema },
      500: { description: "Internal error", schema: ErrorSchema },
    },
  });

  app.post("/configs/detach", async (c) => {
    if (!hasScope(c.get("scopes") as string[], "hub-protocol.write")) {
      return c.json(
        { error: "Insufficient scope: hub-protocol.write required" },
        403
      );
    }
    const parsed = DetachConfigRequestSchema.safeParse(
      await c.req.json().catch(() => null)
    );
    if (!parsed.success) {
      return c.json({ error: parsed.error.message }, 400);
    }

    // Detach is a mutating config-lifecycle action — an operator one, NOT an agent
    // one (same stance as /configs/reconcile above). Block a bare agent credential
    // so the write can't skip the AI-governance ladder by being attributed to the
    // acting human at the downstream .update door.
    const agentUserId = c.get("agentUserId");
    if (agentUserId) {
      logger.warn(
        { agentUserId, ...parsed.data },
        "agent credential attempted a config detach — blocked (operator action)"
      );
      return c.json(
        {
          error:
            "An agent credential cannot detach a config from its template. Run it from a human/operator session.",
        },
        403
      );
    }
    const grantDenied = await grantWriteDenial({
      subjectType: "capability",
      action: "update",
    });
    if (grantDenied) return c.json({ error: grantDenied }, 403);

    const acting = await resolveActingContext(c, {});
    if (!acting.ok) return c.json({ error: acting.error }, acting.status);

    try {
      const result = await detachStandaloneConfigSource({
        kind: parsed.data.kind,
        id: parsed.data.id,
        userId: acting.userId,
      });
      return c.json(result, 200);
    } catch (err) {
      logger.error({ err }, "config detach failed");
      return c.json(
        { error: err instanceof Error ? err.message : "Unknown error" },
        httpStatusForTrpcError(err) as never
      );
    }
  });

  // ── DELETE /capabilities/containers/:id ──────────────────────────────────
  // UNINSTALL a capability: its member links, the container, and the member
  // tools and skills that belong to no other capability. Used by `synap cap rm`.
  // Delegates to the tRPC `containers.delete`: the owner / pod-admin floor runs
  // first, then the gate. A person's own call uninstalls at once; an AI's is a
  // request (`status: "proposed"`) and runs when the person approves it.
  registerOpenApi(app, {
    method: "delete",
    path: "/capabilities/containers/{id}",
    tags: ["Capabilities"],
    summary:
      "Uninstall a capability by id (an AI's call is a request the person approves)",
    request: { params: z.object({ id: z.string().uuid() }) },
    responses: {
      200: {
        description: "Uninstalled, or the request that was filed",
        schema: z.object({
          ok: z.boolean(),
          status: z.literal("proposed").optional(),
          proposalId: z.string().optional(),
        }),
      },
      400: { description: "Bad request", schema: ErrorSchema },
      403: { description: "Forbidden", schema: ErrorSchema },
      500: { description: "Internal error", schema: ErrorSchema },
    },
  });

  app.delete("/capabilities/containers/:id", async (c) => {
    if (!hasScope(c.get("scopes") as string[], "hub-protocol.write")) {
      return c.json(
        { error: "Insufficient scope: hub-protocol.write required" },
        403
      );
    }
    const id = requireUuidParam(c, "id");
    if (id instanceof Response) return id;
    if (!z.string().uuid().safeParse(id).success) {
      return c.json({ error: "id path param (UUID) is required" }, 400);
    }
    try {
      const acting = await resolveActingContext(c, {
        workspaceId: c.req.query("workspaceId"),
      });
      if (!acting.ok) return c.json({ error: acting.error }, acting.status);

      const ctx = await createHubProtocolCallerContext(
        acting.userId,
        c.get("scopes") as string[],
        null
      );
      const caller = capabilitiesRouter.createCaller(ctx as never);
      const result = await caller.containers.delete({ id });
      return c.json(result, 200);
    } catch (err) {
      logger.error({ err }, "capabilities container delete failed");
      return c.json(
        { error: err instanceof Error ? err.message : "Unknown error" },
        httpStatusForTrpcError(err) as never
      );
    }
  });
}
