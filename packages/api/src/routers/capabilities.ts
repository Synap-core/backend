/**
 * Capabilities Router
 *
 * Discovers what features and intelligence services are available.
 * Frontend SDK calls this to dynamically adapt UI.
 *
 * Health model:
 *   - `list` returns cached lastHealthCheck from DB (fast, always available)
 *   - `checkHealth` pings a specific service and updates DB (called async by UI)
 *   - `serviceUsageStats` aggregates message counts by serviceId from messages JSONB
 */

import {
  PRESENCE_BATCH_MAX,
  presenceProofSchema,
} from "@synap-core/types/presence";
import { z } from "zod";
import { RendererRefSchema } from "../services/profiles/renderer-ref-schema.js";
import { TRPCError } from "@trpc/server";
import { buildDerivedSessionTitle } from "@synap-core/types/focus-sessions";
import {
  router,
  publicProcedure,
  protectedProcedure,
  assertPodAdmin,
  credentialProcedure,
  podAdminProcedure,
} from "../trpc.js";
import { doorMeta } from "../access/door-rule.js";
import {
  db,
  getDb,
  intelligenceServices,
  automations,
  playbooks,
  playbookAutomations,
  skills,
  tools as toolsTable,
  vaultGrants,
  secrets,
  links,
  entityExternalLinks,
  entities,
  capabilities as capabilitiesTable,
  openRunSession,
  resolveIdentity,
  signalsFromExplicit,
  normalizeIdentitySignal,
  ownedWorkspaceIds,
  getEffectiveCapabilityRenderer,
  eq,
  and,
  or,
  isNull,
  inArray,
  drizzleSql,
  listableEntityWhere,
  usableInSpaceWhere,
} from "@synap/database";
import type { CapabilityRendererPage } from "@synap/database";
import { MessageAuthorType } from "@synap/database/schema";
import { createLogger } from "@synap-core/core";
import { AccessContext, scopedDb } from "../access/index.js";
import { runSkill } from "../services/skills/run-skill.js";
import { requireUserId } from "../utils/user-scoped.js";
import { fetchIntelligenceService } from "../utils/intelligence-service-url.js";
import { completeFocusSession } from "../services/focus-sessions/complete-session.js";
import { listCapabilityCompositions } from "../services/diagnose/capability-composition.js";
import { getWorkspaceRole, requirePodAdmin } from "../utils/workspace-role.js";
import { setSkillApproved } from "../services/capabilities/set-skill-approved.js";
import { enableMany } from "../services/capabilities/enable-many.js";
import { assertWorkspaceWrite } from "../utils/workspace-write-access.js";
import { ownerPrivateVisibleWhere } from "../utils/user-visible-where.js";
import { visibleSkillsWhere } from "../services/skills/visibility.js";
import { entitiesRouter } from "./entities.js";
import { skillsRouter } from "./skills.js";
import {
  CreateVerbInput,
  createdVerbMetadata,
  validateCreateVerbInput,
} from "./mcp/validate-create-verb.js";
import {
  listCapabilities,
  sectionCapabilities,
  DEFAULT_QUERY_LIMIT,
  approvalVerdictForGrants,
} from "../services/capabilities/capability-registry.js";
import {
  buildProviderVerbSpec,
  parentToolMissingMessage,
  parentToolWhere,
  wireCreatedVerb,
} from "../services/capabilities/create-declarative-verb.js";
import {
  normalizeVerbResult,
  runEnrichmentVerb,
  fileEnrichmentProposal,
  EnrichmentProposalDeniedError,
} from "../services/capabilities/enrich-shared.js";
import { capabilityContainersRouter } from "./capability-containers.js";
import { buildCapabilityCatalog } from "../services/capabilities/capability-catalog.js";
import { buildAutomationCatalog } from "../services/capabilities/automation-catalog.js";
import { loadCapabilityTemplate } from "../services/capabilities/create-from-definition.js";
import {
  applyCapabilityDefinition,
  capabilityInstallParamsSchema,
} from "../services/capabilities/marketplace-install.js";
import { SYNAP_CATALOG } from "../services/capabilities/container-address.js";
import { assertMayApplyCapabilityDefinition } from "../services/capabilities/install-scope.js";
import { executeCapability } from "../services/capabilities/execute-capability.js";
import { CapabilityExecuteInput } from "../contracts/capability-execute.js";
import { bindCapabilityRenderer } from "../services/capabilities/bind-capability-renderer.js";
import { rendererRefScopeViolation } from "../services/profiles/renderer-ref-scope.js";
import {
  askBeforeUninstall,
  uninstallCapability,
} from "../services/capabilities/uninstall-capability.js";
import {
  findCapabilityShadows,
  retireCapabilityShadows,
  shadowRetireAuthority,
} from "../services/capabilities/capability-shadows.js";
import { reconcileCapabilitiesToTemplates } from "../services/capabilities/reconcile-capabilities-to-templates.js";
import { POD_WIDE_UPDATES_ARE_ADMINS } from "../services/package-updates/refusals.js";
import { isPodAdmin } from "../utils/workspace-role.js";
import {
  putBackBuiltInTool,
  removedBuiltInTools,
} from "../services/capabilities/ensure-synap-core.js";
import {
  addCredentialWithKeyUse,
  listCredentials,
  removeCredential,
  updateCredential,
  disconnectConnection,
} from "../services/capabilities/capability-connections.js";
import { checkCredentialKey } from "../services/capabilities/credential-key-check.js";

const logger = createLogger({ module: "capabilities" });

/**
 * Close a synchronous run session through the ONE door.
 *
 * `@synap-core/types/focus-sessions` states the invariant: every TERMINAL status
 * MUST go through `completeFocusSession` (review pack + running-run close +
 * session-bound ephemeral expiry + BOTH halves of the close event). This
 * replaces `closeRunSession` (@synap/database), which stamped `status:'closed'`
 * with a raw UPDATE and skipped all four — the dual-path defect. That helper
 * lived in @synap/database, which can never import this package (api →
 * database), so the close moves UP to its two callers rather than the door
 * moving down.
 *
 * NEVER THROWS — and that is load-bearing, not defensive padding. Both call
 * sites invoke this from a `finally`, where a throw would MASK the original
 * error (including the FORBIDDEN/proposed throws `completeFocusSession` raises
 * when governance forces a proposal). The raw UPDATE it replaces could not
 * throw meaningfully; the door can, so the throw is absorbed and logged here.
 *
 * Idempotent, like the helper it replaces: the door's own already-terminal
 * guard makes a double close (or a caller racing the reaper) a no-op.
 */
async function closeRunSessionViaDoor(
  sessionId: string,
  userId: string
): Promise<void> {
  try {
    await completeFocusSession({ sessionId, userId });
  } catch (err) {
    logger.warn(
      { err, sessionId },
      "Run session close failed — the run itself already completed; not masking the caller's result"
    );
  }
}

// ─── Health check helper ──────────────────────────────────────────────────────

async function pingServiceHealth(webhookUrl: string): Promise<boolean> {
  try {
    const healthUrl = `${webhookUrl.replace(/(?<!\/)\/+$/, "")}/health`;
    const res = await fetchIntelligenceService(healthUrl, {
      signal: AbortSignal.timeout(5000),
      method: "GET",
    });
    // Only the status is read: release the connection.
    await res.body?.cancel().catch(() => undefined);
    return res.ok;
  } catch {
    return false;
  }
}

/**
 * Readable fallback title for a LinkedIn contact when the scrape returned no
 * `scrapedName` — derived from the profile URL slug (`/in/john-doe-2a4f91` →
 * "John Doe"), stripping a trailing LinkedIn id hash. Never the raw URL.
 */
function titleFromLinkedinUrl(url: string): string {
  try {
    const path = new URL(url).pathname.replace(/(?<!\/)\/+$/, "");
    const slug = path.split("/").filter(Boolean).pop() ?? "";
    const cleaned = decodeURIComponent(slug)
      .replace(/-[a-z0-9]{6,}$/i, "") // trailing linkedin id hash
      .replace(/[-_]+/g, " ")
      .trim();
    if (!cleaned) return "LinkedIn contact";
    return cleaned.replace(/\b\w/g, (c) => c.toUpperCase());
  } catch {
    return "LinkedIn contact";
  }
}

// ─── Capability registry (the BRICK catalogue) ────────────────────────────────

/** The `CapabilityKind` discriminator, as a tRPC-facing enum. */
const CAPABILITY_KINDS = [
  "tool",
  "skill",
  "command",
  "source-provider",
  "builtin-tool",
  "teaching-doc",
] as const;

/**
 * Resolve the workspace LENS for a pod-altitude registry read.
 *
 * A caller-supplied `workspaceId` is untrusted input, so access is verified here
 * BEFORE it reaches the registry's `eq(workspaceId, …)` predicates — the
 * `workspaceProcedure` middleware that normally does this is deliberately not in
 * play (the catalogue must work with no workspace selected). Returns `null` for
 * pod altitude, which the registry narrows to pod-wide rows only.
 *
 * Access = MEMBERSHIP **or** OWNERSHIP. `workspaces.owner_id` is a first-class
 * column, SEPARATE from `workspace_members` (see `ownedWorkspaceIds`): a
 * sovereign/single-user pod's owner may have no member row at all, so a
 * membership-only gate would hard-FORBID them from their own catalogue.
 * Exported for the frame read door's `commands.list` (frame contract 22),
 * which reads the same registry in a host-named space.
 */
export async function resolveRegistryLens(
  userId: string,
  requested: string | null | undefined
): Promise<string | null> {
  if (!requested) return null;
  const role = await getWorkspaceRole(userId, requested);
  if (!role) {
    const owned = await ownedWorkspaceIds(userId);
    if (!owned.some((w) => w.id === requested)) {
      throw new TRPCError({
        code: "FORBIDDEN",
        message: "Access denied to workspace",
      });
    }
  }
  return requested;
}

const capabilityRegistryRouter = router({
  /**
   * The sectioned brick catalogue: integrations (with their verbs nested),
   * standalone skills, and commands — server-side searchable.
   *
   * This is `sectionCapabilities` lifted to tRPC. Until now its ONLY call site
   * was the MCP adapter, so the agent could see the deduped "what can I DO" view
   * and no human surface could. Same projection, same `ListCapabilitiesOptions`
   * (query/kind/limit) that were previously unreachable from tRPC.
   *
   * HONEST DEGRADATION, not empty results: with no workspace the catalogue
   * returns pod-wide tools/commands + the caller's pod/user skills, and says so
   * via `lens`. Grants and connections are resolved the same way at either
   * altitude (they hang off the tool + the caller, not the lens), so a pod-level
   * catalogue is genuinely useful — it just cannot show workspace-scoped bricks.
   *
   * Built-ins come back as REAL ROWS in their own `builtins` section (a UI
   * renders it collapsed), each carrying `runnableHere` — so a browser can
   * inspect a built-in brick while a flow-node picker still refuses to offer a
   * catalog-only one as a step. `excluded` is passed through verbatim and now
   * counts teaching docs only: a catalogue must be able to say "M teaching docs
   * are not shown here" rather than silently hiding them, and counting built-ins
   * there would be a lie now that they ARE shown.
   */
  sections: protectedProcedure
    .input(
      z
        .object({
          /** Workspace lens; omit/null for pod altitude. Membership is verified. */
          workspaceId: z.string().uuid().nullish(),
          /** Ranked tokenized substring match over name + verb labels + description. */
          query: z.string().optional(),
          kind: z.enum(CAPABILITY_KINDS).optional(),
          limit: z.number().int().min(1).max(500).optional(),
          /**
           * ONE read for every space: pod-wide rows + every row in any space
           * the caller can see (`userVisibleWhere`), each row tagged with its
           * own `workspaceId` (null = pod-wide). A space-scoped copy of a name
           * stays its own row; pod-wide duplicates still collapse. Mutually
           * exclusive with `workspaceId` (a lens and "all" contradict).
           */
          allSpaces: z.boolean().optional(),
        })
        .optional()
    )
    .query(async ({ ctx, input }) => {
      const userId = requireUserId(ctx.userId);
      const allSpaces = input?.allSpaces === true;
      if (allSpaces && input?.workspaceId) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message:
            "Pass either workspaceId (one space) or allSpaces (every space), not both.",
        });
      }
      const workspaceId = allSpaces
        ? null
        : await resolveRegistryLens(userId, input?.workspaceId);

      // `limit: null` — never slice the RAW flat list here. This door hands its
      // result straight to `sectionCapabilities`, which dedupes (a provider
      // installed twice, N backing-skill copies of one verb); slicing before
      // that fold could push a genuine match out of the window behind
      // duplicate rows of something else, so the picker could render "no
      // match" while a match exists. Cap AFTER dedup instead, below.
      const caps = await listCapabilities(
        { workspaceId, userId, ...(allSpaces ? { allSpaces: true } : {}) },
        {
          ...(input?.query ? { query: input.query } : {}),
          ...(input?.kind ? { kind: input.kind } : {}),
          limit: null,
        }
      );

      const sections = sectionCapabilities(caps, {
        // Same default as the flat door's own query-path cap
        // (`DEFAULT_QUERY_LIMIT`), just applied over distinct rows now. No cap
        // at all without a query — an unsearched catalogue must not be
        // silently short.
        limit: input?.limit ?? (input?.query ? DEFAULT_QUERY_LIMIT : undefined),
        ...(allSpaces ? { bySpace: true } : {}),
      });
      return {
        ...sections,
        /**
         * What this catalogue could see. `podOnly` is the honest signal a UI
         * needs to say "select a workspace to also see its capabilities"
         * instead of rendering an unexplained short list.
         */
        lens: {
          workspaceId,
          podOnly: workspaceId === null && !allSpaces,
          allSpaces,
        },
      };
    }),

  /**
   * Create a declarative provider verb — a new brick — on an ALREADY-installed
   * tool. The human/UI counterpart of the `synap_create_verb` MCP tool.
   *
   * Same steps, same helpers, no new business logic:
   *   1. `validateCreateVerbInput` (declarative-only, never accepts `code`);
   *   2. `parentToolWhere` — the parent tool must exist and be caller-visible;
   *   3. `skillsRouter.create` — the ONE governed door. `checkPermissionOrPropose`
   *      runs INSIDE it; no bypass flag, no direct insert here;
   *   4. WIRING — `skills.create` writes a bare skill row and nothing else, so
   *      without this step the verb is born ORPHANED: invisible to every read
   *      path that surfaces it. See the step-4 comment for the three edges.
   *
   * `agentUserId` is deliberately NOT threaded: this door is the HUMAN caller,
   * so governance evaluates the operator's own rights. An agent creating a verb
   * goes through MCP, which attributes its agent identity.
   *
   * A `status:"proposed"` outcome is a SUCCESS (the write is queued for review),
   * passed through verbatim — never converted into an error.
   */
  createVerb: protectedProcedure
    .input(CreateVerbInput)
    .mutation(async ({ ctx, input }) => {
      const userId = requireUserId(ctx.userId);
      const workspaceId = await resolveRegistryLens(userId, input.workspaceId);

      // Step 1 — the SAME pure validator the MCP door uses. Redundant against
      // the zod input above by construction (a strict object cannot carry
      // `kind`/`code` through), and kept anyway so there is exactly ONE place
      // that decides what a createable verb is.
      const validated = validateCreateVerbInput(input);
      if (!validated.ok) {
        throw new TRPCError({ code: "BAD_REQUEST", message: validated.error });
      }

      // Step 2 — parent-tool precondition. This door only ADDS a verb to an
      // existing tool; it never creates a tool or a connection as a side effect.
      const database = await getDb();
      const [parentTool] = await database
        .select({ id: toolsTable.id, name: toolsTable.name })
        .from(toolsTable)
        .where(
          parentToolWhere({ userId, toolName: input.toolName, workspaceId })
        )
        .limit(1);
      if (!parentTool) {
        throw new TRPCError({
          code: "PRECONDITION_FAILED",
          message: parentToolMissingMessage(input.toolName, workspaceId),
        });
      }

      // Step 3 — the governed create door, called exactly as MCP calls it.
      const skillsCaller = skillsRouter.createCaller({
        ...ctx,
        workspaceId,
      } as unknown as Parameters<typeof skillsRouter.createCaller>[0]);
      const result = await skillsCaller.create({
        ...(workspaceId ? { workspaceId } : {}),
        kind: "declarative",
        scope: workspaceId ? "workspace" : "pod",
        name: input.verbName,
        description: input.description,
        providerSpec: buildProviderVerbSpec(
          validated.data
        ) as unknown as Record<string, unknown>,
        parameters: input.parameters,
        metadata: createdVerbMetadata(input),
        executionMode: "sync",
        timeoutSeconds: 30,
      });

      // Step 4 — WIRING. `skills.create` inserts a bare skill row and writes no
      // links, so a verb created here would be born ORPHANED: invisible under
      // its tool, on its capability card, and in the Bricks registry catalogue.
      // The SHARED `wireCreatedVerb` writes all three edges through their
      // existing doors — the SAME call the MCP `synap_create_verb` door now
      // makes, so the two can never drift.
      //
      // Only on the `created` branch. A `proposed` result is a SUCCESS, but the
      // skill row does NOT exist yet (the insert is queued behind review), so
      // there is nothing to link to. The wiring for an approved proposal happens
      // where the proposal MATERIALIZES the skill (`insertSkillGoverned`); until
      // then `wiring` reports the verb is unwired rather than implying otherwise.
      const wiring =
        result.status === "created"
          ? await wireCreatedVerb(
              { ...ctx, workspaceId } as unknown as Parameters<
                typeof wireCreatedVerb
              >[0],
              {
                skillId: result.id,
                parentToolId: parentTool.id,
                verbName: input.verbName,
                ...(input.description
                  ? { description: input.description }
                  : {}),
                parameters: input.parameters,
              }
            )
          : { requires: false, catalogued: false, capabilityIds: [] };

      // Identity of the thing just created, so a UI can select it inline
      // (create-then-configure, never a wizard) — plus the brick's parent so the
      // caller knows where it landed. `status` is `"created" | "proposed"`,
      // verbatim from the governed door; `wiring` says which read paths the verb
      // actually reached.
      return {
        ...result,
        verbName: input.verbName,
        toolId: parentTool.id,
        toolName: parentTool.name,
        wiring,
      };
    }),
});

// ─── Dependent-process lookup (shared by usedInProcesses + blastRadius) ───────

/**
 * THE one place that answers "which automations/playbooks reference this
 * capability node?". Both `usedInProcesses` (per-VERB backlinks) and
 * `blastRadius` (per-TOOL disconnect pre-flight) call it, so the access
 * predicate can never fork between them.
 *
 * The access construction is load-bearing and is the recurring defect class on
 * this surface: `scopedDb(...).predicate(automations)` is ANDed FIRST as the
 * floor, and the workspace filter is only a NARROWING inside that AND. A bare
 * `isNull(automations.workspaceId)` floor would match only pod-wide automations,
 * hide every workspace-scoped dependent, and make a revoke dialog say "nothing
 * depends on this" immediately before it breaks six live automations.
 *
 * The select is wider than `usedInProcesses` needs (`triggerType`/`nextRunAt`)
 * — those are free on the same scan and let a caller say which dependents are
 * actively scheduled rather than merely enabled.
 */
async function findDependentProcesses(
  ctx: Parameters<typeof AccessContext.from>[0],
  containment: ReturnType<typeof drizzleSql>,
  workspaceId?: string
) {
  const database = await getDb();
  const automationVisibility = scopedDb(AccessContext.from(ctx)).predicate(
    automations
  );

  const automationRows = await database
    .select({
      automationId: automations.id,
      name: automations.name,
      status: automations.status,
      triggerType: automations.triggerType,
      nextRunAt: automations.nextRunAt,
    })
    .from(automations)
    .where(
      and(
        automationVisibility,
        // A specific workspace only NARROWS and still includes pod-wide
        // (NULL) automations; no workspace → no narrow (the user floor).
        workspaceId
          ? or(
              isNull(automations.workspaceId),
              eq(automations.workspaceId, workspaceId)
            )
          : undefined,
        containment
      )
    )
    .orderBy(automations.name);

  const matchedAutomationIds = automationRows.map((r) => r.automationId);

  // Playbooks are TRANSITIVE only — a playbook row carries no capability node of
  // its own, so it can only be reached through a matched automation. Skip the
  // whole query when nothing matched (an empty `inArray` is both wasteful and a
  // driver footgun here).
  let playbookRows: Array<{
    playbookId: string;
    name: string;
    status: string;
  }> = [];
  if (matchedAutomationIds.length > 0) {
    const playbookVisibility = scopedDb(AccessContext.from(ctx)).predicate(
      playbooks
    );

    playbookRows = await database
      .selectDistinct({
        playbookId: playbooks.id,
        name: playbooks.name,
        status: playbooks.status,
      })
      .from(playbooks)
      // The ONE playbook → automation link (0425): the join table only.
      .innerJoin(
        playbookAutomations,
        eq(playbookAutomations.playbookId, playbooks.id)
      )
      .where(
        and(
          playbookVisibility,
          workspaceId
            ? usableInSpaceWhere(playbooks.workspaceId, workspaceId, {
                type: "playbook",
                id: playbooks.id,
              })
            : undefined,
          inArray(playbookAutomations.automationId, matchedAutomationIds)
        )
      )
      .orderBy(playbooks.name);
  }

  return { automationRows, playbookRows };
}

// ─── Capability renderer schemas ──────────────────────────────────────────────

/** One page of a capability's ORDERED renderer page-set. */
const CapabilityRendererPageSchema = z.object({
  slot: z.string().min(1),
  title: z.string().min(1),
  // A capability page has no entity to open in its source app: the shared
  // placement rule refuses `source-app` here.
  ref: RendererRefSchema.superRefine((ref, ctx) => {
    const violation = rendererRefScopeViolation(ref, "capability", null);
    if (violation) ctx.addIssue({ code: "custom", message: violation });
  }),
});

// ─── Router ───────────────────────────────────────────────────────────────────

export const capabilitiesRouter = router({
  /** Capability CONTAINERS (the named bundles) — CRUD + part attach/detach. */
  containers: capabilityContainersRouter,

  /**
   * The capability-BRICK registry: browse the bricks, create a brick.
   *
   * WHY IT LIVES HERE. A capability verb is to a process what an entity is to
   * the pod — a brick. You browse bricks in the brick's own router, exactly as
   * you browse entities in `entities.*`. The pre-existing sectioned door sits at
   * `playbooks.capabilityRegistry.list`, i.e. INSIDE one of the brick's
   * consumers, which inverts the dependency (a catalogue hosted by a consumer
   * can only ever be as wide as that consumer's altitude) — and it is built on
   * `workspaceProcedure`, so it 400s pod-wide. Neither is fixable in place
   * without breaking that door's live callers, so the brick catalogue is a NEW
   * door in the brick's own home. `playbooks.capabilityRegistry.list` stays
   * exactly as it is.
   *
   * ALTITUDE: `protectedProcedure`, workspace OPTIONAL — the Capabilities app is
   * `defaultScope: {type:'pod'}` and a pod-level catalogue must not be gated on
   * a selected workspace. Degradation is honest, not empty (see `sections`).
   */
  registry: capabilityRegistryRouter,

  /**
   * The whole-pod CAPABILITY-COMPOSITION map (Studio "System" view). One frozen
   * `CapabilityComposition` per visible container — members (tool/skill/playbook/
   * automation with `wired` flags), rolled-up run health, and gaps — the SAME
   * composition the `diagnose` capability object-mode returns, in LIST form for
   * the graph. `CapabilityComposition.id` IS the container id, so it joins 1:1 to
   * an atlas `capability` node. Pure read, access/workspace-scoped like
   * `containers.list`: `workspaceId` NARROWS (pod-wide NULL rows always in);
   * omit → pod-wide floor.
   */
  compositions: protectedProcedure
    .input(z.object({ workspaceId: z.string().uuid().optional() }).optional())
    .query(async ({ ctx, input }) => {
      const userId = requireUserId(ctx.userId);
      return listCapabilityCompositions({
        userId,
        workspaceId: input?.workspaceId ?? null,
      });
    }),

  /**
   * Resolve a capability's EFFECTIVE renderer page-set — the browser hook's read
   * door. A direct clone of the profile renderer resolver, one subject over.
   *
   * Contract (what the browser consumes):
   *   { pages: Array<{ slot, title, ref: RendererRef }>, source }
   * 3-layer precedence (workspace overlay → capability default → system default).
   * `source: "default"` with `pages: []` is the honest "nothing bound" signal —
   * the browser keeps its hardcoded capability surface.
   */
  getEffectiveRenderer: protectedProcedure
    .input(
      z.object({
        capabilityId: z.string().uuid(),
        workspaceId: z.string().uuid().optional(),
      })
    )
    .query(async ({ input }) => {
      return getEffectiveCapabilityRenderer(
        db,
        input.capabilityId,
        input.workspaceId ?? null
      );
    }),

  /**
   * Bind a capability's renderer page-set — the WRITE door. Governed via
   * `checkPermissionOrPropose` (subjectType 'capability', action 'renderer.set',
   * DELIBERATELY absent from DEFAULT_AUTO_APPROVE like every meta-model write):
   * an operator applies immediately; an agent caller gets `status:"proposed"`,
   * which the `capability/renderer.set` proposal executor materializes on
   * approval via the SAME `setCapabilityRenderer` service. The gate and the
   * apply live in `bindCapabilityRenderer`, the door MCP
   * `synap_promote_cell_to_renderer` (capability target) also calls.
   *
   * scope 'workspace' (default) writes the per-workspace overlay
   * (workspaces.settings.capabilityRenderers[capabilityId]); scope 'capability'
   * writes the capability's own default (capabilities.metadata.renderers).
   * An empty `pages` array CLEARS the binding for the scope.
   */
  setRenderer: protectedProcedure
    .input(
      z.object({
        capabilityId: z.string().uuid(),
        /** Required for scope 'workspace'; the overlay's target workspace. */
        workspaceId: z.string().uuid().optional(),
        pages: z.array(CapabilityRendererPageSchema),
        scope: z.enum(["workspace", "capability"]).optional(),
        reasoning: z.string().optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const userId = requireUserId(ctx.userId);
      // The ONE governed door, shared with MCP `synap_promote_cell_to_renderer`
      // (capability target): authorize on the loaded capability, gate, apply.
      const result = await bindCapabilityRenderer({
        userId,
        source: "operator",
        capabilityId: input.capabilityId,
        workspaceId: input.workspaceId ?? null,
        scope: input.scope ?? "workspace",
        pages: input.pages as CapabilityRendererPage[],
        reasoning: input.reasoning,
      });
      return result.status === "proposed"
        ? { status: "proposed" as const, proposalId: result.proposalId }
        : { status: "applied" as const, proposalId: null };
    }),

  /**
   * Capability CREDENTIALS (Wave 4) — CRUD over a capability's credentials
   * (vault rows carrying `capability_id`). tRPC mirror of the Hub REST
   * `/capabilities/:capabilityId/credentials` doors so the browser can drive the
   * SAME owner-gated `capability-connections` service (acting as the authenticated
   * operator via `ctx.userId`). NEVER returns a secret value.
   */
  credentials: router({
    list: protectedProcedure
      .input(z.object({ capabilityId: z.string().uuid() }))
      .query(async ({ ctx, input }) => {
        const userId = requireUserId(ctx.userId);
        return listCredentials(input.capabilityId, userId);
      }),

    add: protectedProcedure
      .input(
        z.object({
          capabilityId: z.string().uuid(),
          label: z.string().min(1).max(255),
          value: z.string().optional(),
          contextType: z.string().nullable().optional(),
          contextId: z.string().nullable().optional(),
          accountHint: z.string().nullable().optional(),
          isDefault: z.boolean().optional(),
          isPodWide: z.boolean().optional(),
        })
      )
      .mutation(async ({ ctx, input }) => {
        const userId = requireUserId(ctx.userId);
        return addCredentialWithKeyUse(
          { ...input, actorUserId: userId },
          async (patch) => {
            const { toolsRouter } = await import("./tools.js");
            return toolsRouter.createCaller(ctx).update(patch);
          }
        );
      }),

    /**
     * Test a saved key (decision 746c54ba): runs the package's declared cheap
     * read (`metadata.keyCheck`) with THIS credential. A read: no write, no
     * proposal. `none` when the package declares no check.
     */
    check: protectedProcedure
      .input(
        z.object({
          capabilityId: z.string().uuid(),
          credentialId: z.string().uuid(),
        })
      )
      .query(async ({ ctx, input }) => {
        const userId = requireUserId(ctx.userId);
        return checkCredentialKey({ ...input, actorUserId: userId });
      }),

    update: protectedProcedure
      .meta(
        doorMeta({
          class: "person-only",
          act: "record.change",
          target: { on: "row", table: "secrets", field: "credentialId" },
        })
      )
      .input(
        z.object({
          capabilityId: z.string().uuid(),
          credentialId: z.string().uuid(),
          label: z.string().min(1).max(255).optional(),
          value: z.string().optional(),
          contextType: z.string().nullable().optional(),
          contextId: z.string().nullable().optional(),
          accountHint: z.string().nullable().optional(),
          isDefault: z.boolean().optional(),
          isPodWide: z.boolean().optional(),
        })
      )
      .mutation(async ({ ctx, input }) => {
        const userId = requireUserId(ctx.userId);
        return updateCredential({ ...input, actorUserId: userId });
      }),

    remove: protectedProcedure
      .meta(
        doorMeta({
          class: "person-only",
          act: "record.delete",
          target: { on: "row", table: "secrets", field: "credentialId" },
        })
      )
      .input(
        z.object({
          capabilityId: z.string().uuid(),
          credentialId: z.string().uuid(),
        })
      )
      .mutation(async ({ ctx, input }) => {
        const userId = requireUserId(ctx.userId);
        return removeCredential({ ...input, actorUserId: userId });
      }),

    /**
     * POD-WIDE disconnect of a Nango connection, addressed by the Nango
     * connectionId (== `accountHint`) so it works on a SYNTHETIC (non-persisted)
     * row from the merged list. Reuses the connector `revokeConnection` +
     * `detachNangoConnectionRegistry` doors. `connectionId` is NOT a `secrets`
     * uuid here (a synthetic row has none) — it is the Nango connectionId, so it
     * is a plain string, not `.uuid()`. The `{ podWide: true }` result tells the
     * UI to warn that the OAuth account is logged out everywhere.
     */
    disconnect: protectedProcedure
      .input(
        z.object({
          capabilityId: z.string().uuid(),
          connectionId: z.string().min(1),
        })
      )
      .mutation(async ({ ctx, input }) => {
        const userId = requireUserId(ctx.userId);
        return disconnectConnection({ ...input, actorUserId: userId });
      }),
  }),

  /**
   * List all available capabilities.
   *
   * Returns core features, plugins, and intelligence services with cached
   * health status (lastHealthCheck). Does NOT ping services — use checkHealth
   * for that so this query stays fast.
   */
  list: publicProcedure.query(async () => {
    logger.debug("Listing capabilities");

    const plugins: Array<{ name: string; version: string; enabled: boolean }> =
      [];

    // Include health-check columns
    const dbServices = await db.query.intelligenceServices.findMany({
      where: eq(intelligenceServices.status, "active"),
      columns: {
        id: true,
        serviceId: true,
        name: true,
        capabilities: true,
        pricing: true,
        version: true,
        webhookUrl: true,
        lastHealthCheck: true,
        lastHealthStatus: true,
      },
    });

    // The registry as it is. A synthetic "Synap Intelligence" row used to be
    // added here whenever no row had serviceId 'default', with no health
    // behind it, so a pod with no intelligence service registered showed one
    // anyway (and an empty registry could never be seen). Absent is absent.

    return {
      core: {
        version: "1.0.0",
        features: [
          "notes",
          "tasks",
          "chat",
          "entities",
          "events",
          "files",
          "inbox",
        ],
      },
      plugins,
      intelligenceServices: dbServices.map((s) => ({
        id: s.id,
        serviceId: s.serviceId,
        name: s.name,
        capabilities: s.capabilities,
        pricing: s.pricing || "free",
        version: s.version,
        webhookUrl: s.webhookUrl ?? null,
        lastHealthCheck: s.lastHealthCheck ?? null,
        lastHealthStatus: s.lastHealthStatus ?? null,
      })),
    };
  }),

  /**
   * Pack-grouped, status-computed capability CATALOG for a workspace.
   *
   * tRPC mirror of the Hub REST `GET /capabilities/catalog` door. Delegates to
   * the SAME `buildCapabilityCatalog` service: deriving the acting userId from
   * the authenticated ctx and the workspace from input. Returns one
   * `CapabilityCard` per pack (installed containers + available templates).
   */
  catalog: protectedProcedure
    // workspaceId OPTIONAL: capabilities are viewable POD-WIDE without an active
    // workspace lens (pod-global capabilities only). A lens ADDS its own containers.
    .input(z.object({ workspaceId: z.string().uuid().optional() }))
    .query(async ({ ctx, input }) => {
      return buildCapabilityCatalog({
        workspaceId: input.workspaceId ?? null,
        userId: ctx.userId,
      });
    }),

  /**
   * Automation CATALOG for a workspace — the automation SIBLING of `catalog`.
   *
   * Automations are a SEPARATE marketplace kind (they USE capabilities, they are
   * not merged INTO the "capability" kind), so this is an additive, distinct door
   * rather than a change to `catalog`'s return shape. Delegates to
   * `buildAutomationCatalog` (installed workspace automations + available
   * automation packages from the catalog cache).
   */
  automationCatalog: protectedProcedure
    .input(z.object({ workspaceId: z.string().uuid() }))
    .query(async ({ ctx, input }) => {
      return buildAutomationCatalog({
        workspaceId: input.workspaceId,
        userId: ctx.userId,
      });
    }),

  /**
   * Enable / disable (approve) a single capability verb (its backing skill) —
   * the capability-scoped counterpart to `skills.setApproved`. Gated, inside
   * `setSkillApproved`, on the skill's scope: a pod-scoped or unscoped skill
   * requires pod-admin whatever space its row names; a skill that stays in its
   * space requires the workspace owner. Leaves `skills.setApproved` intact — this is the
   * capability-surface enable path so the legitimate operator can flip a verb on
   * without the (intentionally separate) skills-router gate.
   */
  setToolEnabled: protectedProcedure
    .input(
      z.object({
        skillId: z.string().uuid(),
        enabled: z.boolean(),
        /** Proof of presence (W3): turning a verb ON is setup. */
        presence: presenceProofSchema.optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      await setSkillApproved({
        userId: requireUserId(ctx.userId),
        skillId: input.skillId,
        approved: input.enabled,
        agentUserId: ctx.agentUserId,
        presence: input.presence ?? null,
        door: "trpc.capabilities.setToolEnabled",
      });
      return { success: true };
    }),

  /**
   * Turn several verbs and tools ON with ONE proof of presence (founder,
   * 18 Nov 2026). The proof names the whole set (`capability_batch:<digest of
   * the sorted ids>`); each item then takes the same owner checks as its single
   * door, and comes back with its own result (a failed item never hides the
   * others). At most `PRESENCE_BATCH_MAX` in all.
   */
  enableMany: protectedProcedure
    .input(
      z.object({
        skillIds: z
          .array(z.string().uuid())
          .max(PRESENCE_BATCH_MAX)
          .default([]),
        toolIds: z.array(z.string().uuid()).max(PRESENCE_BATCH_MAX).default([]),
        /** Tool id → its `toolsOff[].digest`, as the person saw it. */
        digests: z.record(z.string().uuid(), z.string().max(64)).optional(),
        presence: presenceProofSchema.optional(),
      })
    )
    .mutation(async ({ ctx, input }) =>
      enableMany({
        userId: requireUserId(ctx.userId),
        skillIds: input.skillIds,
        toolIds: input.toolIds,
        digests: input.digests,
        agentUserId: ctx.agentUserId,
        presence: input.presence ?? null,
        door: "trpc.capabilities.enableMany",
      })
    ),

  /**
   * Apply a capability template — instantiate {vault · tools · skills · playbooks}
   * from an inline `definition` or a seed `templateKey`.
   *
   * tRPC mirror of the Hub REST `POST /capabilities/apply` door. Resolves the
   * definition the same way (inline body wins, else load the seed template) then
   * delegates to the GOVERNED `createCapabilityFromDefinition` service, scoping it
   * to `input.workspaceId` via the ctx.
   */
  install: credentialProcedure
    .input(
      z.object({
        templateKey: z.string().optional(),
        definition: z.any().optional(),
        /**
         * Install-time params — the credential(s)/config the template declares.
         * Threaded into the applier so a template with a REQUIRED credential param
         * installs WITH its key in one governed call (creating the vault secret),
         * instead of throwing. Mirrors the Hub REST `apply` door (rest/capabilities).
         */
        params: capabilityInstallParamsSchema.optional(),
        workspaceId: z.string().uuid(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const definition =
        input.definition ??
        (await loadCapabilityTemplate(input.templateKey!, {
          workspaceId: input.workspaceId,
        }));
      // Installed only where the caller may install it (finding 15f4851e).
      await assertMayApplyCapabilityDefinition({
        userId: requireUserId(ctx.userId),
        definition,
        workspaceId: input.workspaceId,
      });

      return applyCapabilityDefinition(
        definition,
        input.params,
        { ...ctx, workspaceId: input.workspaceId },
        input.definition ? {} : { catalogSource: SYNAP_CATALOG }
      );
    }),

  /**
   * Uninstall a capability container and its orphaned members (tools + skills).
   *
   * Auth: pod-scoped container (workspaceId=null) → pod admin; workspace-scoped
   * container → workspace owner. Members shared with another container are kept;
   * only orphaned members (linked to NO other container) are deleted. All steps
   * run in a single transaction.
   */
  uninstall: protectedProcedure
    .input(z.object({ capabilityId: z.string().uuid() }))
    .mutation(async ({ ctx, input }) => {
      const userId = requireUserId(ctx.userId);

      // Load the container to determine scope — never trust caller-supplied scope.
      const [container] = await db
        .select({
          id: capabilitiesTable.id,
          name: capabilitiesTable.name,
          workspaceId: capabilitiesTable.workspaceId,
        })
        .from(capabilitiesTable)
        .where(eq(capabilitiesTable.id, input.capabilityId))
        .limit(1);

      if (!container) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "Capability not found",
        });
      }

      if (container.workspaceId !== null) {
        const role = await getWorkspaceRole(userId, container.workspaceId);
        if (role !== "owner") {
          throw new TRPCError({
            code: "FORBIDDEN",
            message:
              "Only workspace owners can uninstall workspace capabilities.",
          });
        }
      } else {
        await requirePodAdmin(userId);
      }

      // An AI's uninstall is a request the person approves, after the floor.
      const asked = await askBeforeUninstall({ userId, container });
      if (asked)
        return {
          success: false as const,
          status: asked.status,
          proposalId: asked.proposalId,
        };

      return uninstallCapability(input.capabilityId, ctx);
    }),

  /**
   * Stale copies of a pack's skills/tools that live in NO pack yet still answer
   * by name (see `capability-shadows.ts`). The same list `diagnose` reports.
   */
  shadows: protectedProcedure.query(async ({ ctx }) => {
    const userId = requireUserId(ctx.userId);
    return { shadows: await findCapabilityShadows(userId) };
  }),

  /**
   * Remove stale copies. Destructive, so a PERSON's door: the service
   * re-derives the shadow set and refuses any id not in it, and each row is
   * held to the same floor as `uninstall` — workspace-scoped → that workspace's
   * owner, pod-wide → pod admin. Refusals come back per id, never dropped.
   */
  retireShadows: protectedProcedure
    .input(z.object({ ids: z.array(z.string().uuid()).min(1).max(200) }))
    .mutation(async ({ ctx, input }) => {
      const userId = requireUserId(ctx.userId);
      return retireCapabilityShadows({
        userId,
        ids: input.ids,
        authorize: shadowRetireAuthority(userId),
      });
    }),

  /**
   * Operator "Apply updates" door — converge installed capability CONTAINERS to
   * their drifted Control-Plane templates (the WRITE half of the boot reconcile).
   *
   * Runs the SAME engine as the boot hook + Hub `POST /capabilities/reconcile`,
   * but in-process with `dryRun:false`. This is `protectedProcedure`, so tRPC's
   * Kratos-cookie transport gates it to the operator — agent keys can NEVER reach
   * tRPC. That is the governance floor: NO re-implemented `agentUserId` block
   * (that guard belongs only to the Hub/agent-key REST transport). A pod
   * admin's alone, as on the Updates page. Optional
   * `containerIds` scopes the apply to just those containers.
   */
  applyUpdates: credentialProcedure
    .input(
      z
        .object({ containerIds: z.array(z.string().uuid()).optional() })
        .optional()
    )
    .mutation(async ({ ctx, input }) => {
      const userId = requireUserId(ctx.userId);
      if (!(await isPodAdmin(userId)))
        throw new TRPCError({
          code: "FORBIDDEN",
          message: POD_WIDE_UPDATES_ARE_ADMINS,
        });
      const report = await reconcileCapabilitiesToTemplates({
        dryRun: false,
        containerIds: input?.containerIds,
        // The operator clicking "Apply" IS the consent notify-policy defers to.
        applyNotifyPolicy: true,
      });

      const { recordCapabilitiesApplied } =
        await import("../services/package-updates/receipts.js");
      await recordCapabilitiesApplied(userId, report.applied);
      // The line on Home counts what still waits.
      const { syncSpaceUpdateNotices } =
        await import("../services/package-updates/space-update-notices.js");
      await syncSpaceUpdateNotices();

      return report;
    }),

  /** The built-in tools somebody removed from this pod. A pod admin's page. */
  removedBuiltIns: podAdminProcedure.query(async () => ({
    tools: await removedBuiltInTools(),
  })),

  /** Put one of them back, switched on. A pod admin's act, with their proof of presence. */
  putBackBuiltIn: credentialProcedure
    .input(
      z.object({
        name: z.string().min(1).max(200),
        /** Read by the gate (`SENSITIVE_ACTIONS`). */
        presence: presenceProofSchema.optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      await assertPodAdmin(requireUserId(ctx.userId));
      if (!(await putBackBuiltInTool(input.name)))
        throw new TRPCError({
          code: "NOT_FOUND",
          message: `"${input.name}" is not a removed built-in tool. Nothing was changed.`,
        });
      return { status: "put_back" as const, name: input.name };
    }),

  /**
   * "Check for updates now" — explicit operator button (NOT polled). Dry-run
   * convergence; returns only the drifted `updatePolicy:"notify"` capabilities
   * awaiting a human. `protectedProcedure` → operator-gated by the transport.
   */
  checkUpdates: protectedProcedure.query(async () => {
    const report = await reconcileCapabilitiesToTemplates({ dryRun: true });
    return { updatesAvailable: report.updatesAvailable };
  }),

  /**
   * Execute a registered capability — resolve a verb (= backing skill name) and
   * run it through the SAME governance gate every capability path uses.
   *
   * tRPC mirror of the Hub REST `POST /capabilities/execute` door. Delegates to
   * the shared `executeCapability` core (acting as the authenticated operator) and
   * returns its discriminated result verbatim (run / proposed / deny / not_found).
   */
  execute: protectedProcedure
    // ONE contract (`contracts/capability-execute.ts`), NARROWED — not a fourth
    // hand-written copy of the service's parameter list. This door used to
    // declare four of the service's twelve parameters, and the four it dropped
    // were the provenance ones: a browser-launched run could not carry
    // `sessionId`, so it landed with `proposals.session_id = NULL` (the live
    // pod's 2.6% session-provenance rate is this door), could not carry
    // `channelId`/`sourceMessageId` (origin-trust at rung 2.55 never activated
    // on a browser run), and could not carry `idempotencyKey`.
    //
    // The two `.extend`ed keys are TIGHTER than the contract on purpose:
    // `verbId` and `workspaceId` have always been REQUIRED here and the browser
    // client passes both. Narrowing a shared contract at a door is allowed;
    // silently dropping a field from it is what the input-parity tripwire (T5)
    // now refuses.
    .input(
      CapabilityExecuteInput.extend({
        verbId: z.string(),
        workspaceId: z.string().uuid(),
        /**
         * The framed view asking (frame contract 24), as pod admin's frame
         * host stamps it: its IDENTITY, never its trust. The service
         * resolves the trust from the cell's row; an untrusted view's run is
         * a proposal. Never set by the frame itself.
         */
        viewContext: z
          .object({
            viewId: z.string().uuid().optional(),
            typeKey: z.string().max(200).optional(),
          })
          .optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      return executeCapability({
        verbId: input.verbId,
        skillId: input.skillId,
        parameters: input.parameters,
        workspaceId: input.workspaceId,
        // Identity is the transport's, never the body's — a client-supplied
        // userId would be an impersonation door, which is why the contract does
        // not carry one.
        userId: ctx.userId,
        connectionSelector: input.connectionSelector,
        idempotencyKey: input.idempotencyKey,
        reasoning: input.reasoning,
        channelId: input.channelId ?? null,
        sourceMessageId: input.sourceMessageId ?? null,
        sessionId: input.sessionId ?? null,
        ...(input.viewContext ? { viewContext: input.viewContext } : {}),
      });
    }),

  /**
   * "Enrich this record" — the ONE light-launch door that makes an enrichment
   * run VISIBLE.
   *
   * Today the CRM does this client-side in two disconnected calls
   * (`capabilities.execute` then `entities.update`), so the run leaves no
   * receipt and its proposal is an orphan card. This door wraps the SAME verb
   * run in a `focus_session` and stamps that `sessionId` onto the resulting
   * proposal, so the write groups under one reviewable run in the proposal board
   * AND the run shows up in the RunsHome feed. It reinvents nothing: the verb
   * goes through `executeCapability` (the shared governed core) and the write
   * goes through `checkPermissionOrPropose` (the ONE governance door), with
   * `forcePropose` — machine-sourced data is always reviewed, never silently
   * written.
   *
   * The session opens only AFTER the verb actually ran: a `not_found` (capability
   * not installed) must not litter the feed with an empty receipt.
   */
  enrichEntity: protectedProcedure
    .input(
      z.object({
        entityId: z.string().uuid(),
        verbId: z.string(),
        parameters: z.record(z.string(), z.unknown()).default({}),
        workspaceId: z.string().uuid(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const userId = requireUserId(ctx.userId);

      // 1. Load the target by id ALONE, then gate on the LOADED row's workspace
      //    (never `input.workspaceId` — that is the cross-workspace write-leak
      //    class). A pod-wide (NULL-workspace) entity is gated on its owner.
      const entity = await db.query.entities.findFirst({
        where: and(eq(entities.id, input.entityId), isNull(entities.deletedAt)),
        columns: { id: true, title: true, workspaceId: true, userId: true },
      });
      if (!entity) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: `Entity not found: ${input.entityId}`,
        });
      }
      await assertWorkspaceWrite(db, userId, {
        workspaceId: entity.workspaceId,
        ownerId: entity.userId,
      });

      // The ENTITY'S OWN workspace is authoritative for where the run + proposal
      // land — never the caller-supplied `input.workspaceId`. A pod-wide entity
      // (NULL) → a pod-wide run governed by the pod-wide queue; using
      // `input.workspaceId` here would file the enriched data into an arbitrary
      // workspace the caller named. Verb RESOLUTION still tolerates the active
      // workspace (a pod-scoped enrichment verb is visible from either).
      const runWorkspaceId = entity.workspaceId;

      // 2. Run the verb through the shared governed core. Nothing ran → no
      //    session, no receipt: `setup_required` is the "capability isn't
      //    installed/connected here" signal the UI routes to Settings; `failed`
      //    is a run that reached its handler and failed (the failure text never
      //    leaks in as a proposed `error` property); `verb_proposed` is the
      //    verb's OWN run being governance-queued (non-owner running a pod-wide
      //    verb) — surface it in the SAME `proposed` shape (fieldCount 0 ⇒
      //    "queued for review", not "N changes") so the client's single branch
      //    renders it.
      const verb = await runEnrichmentVerb({
        verbId: input.verbId,
        parameters: input.parameters,
        workspaceId: runWorkspaceId ?? input.workspaceId,
        userId,
      });
      if (verb.status === "setup_required") {
        return { status: "setup_required" as const, message: verb.message };
      }
      if (verb.status === "denied") {
        return { status: "denied" as const, message: verb.message };
      }
      if (verb.status === "failed") {
        return { status: "failed" as const, message: verb.message };
      }
      if (verb.status === "verb_proposed") {
        return {
          status: "proposed" as const,
          sessionId: null,
          proposalId: verb.proposalId,
          reviewUrl: verb.reviewUrl,
          fieldCount: 0,
        };
      }

      // 3. Strip any run-metadata → the properties we intend to write.
      const mapped = normalizeVerbResult(verb.result);

      // 4. The receipt: one session per enrichment run. Channel-less by design —
      //    a single-tier run needs a receipt, not a live room. It is CLOSED on
      //    every terminal path (the `finally`): a synchronous run is done when we
      //    return, and nothing reaps a channel-less enrichment session otherwise.
      const { sessionId } = await openRunSession({
        userId,
        goal: `Enrich ${entity.title ?? "record"}`,
        title: buildDerivedSessionTitle({
          kind: "enrich",
          label: entity.title,
        }),
        workspaceId: runWorkspaceId,
        subjectEntityId: input.entityId,
        source: "enrichment",
      });
      try {
        // 5. The governed write — `forcePropose`, sessionId-stamped (shared door).
        const filed = await fileEnrichmentProposal({
          entityId: input.entityId,
          mapped,
          sessionId,
          workspaceId: runWorkspaceId,
          userId,
        });
        return { ...filed, sessionId };
      } catch (err) {
        if (err instanceof EnrichmentProposalDeniedError) {
          throw new TRPCError({ code: "FORBIDDEN", message: err.message });
        }
        throw err;
      } finally {
        await closeRunSessionViaDoor(sessionId, userId);
      }
    }),

  /**
   * "Import from a LinkedIn URL" — the server-side, canonical-dedup import door.
   *
   * Shares its spine with `enrichEntity` (the `enrich-shared` helpers): it runs
   * an enrichment VERB, then files the scraped fields as a governed proposal
   * under a run session. What it adds is IDENTITY-FIRST creation:
   *   1. Resolve the person by the `linkedin_url` STRONG signal via the canonical
   *      `IdentityResolutionService` (never a client-side list-scan).
   *   2. Existing (visible) match → enrich it in place (`mode:"existing"`).
   *   3. No match → run the verb, title a NEW person with the scraped name via the
   *      CANONICAL `entities.create` door (dedup + events + identity-signal
   *      registration all handled there — never a raw insert), then enrich it
   *      (`mode:"created"`).
   *
   * The verb ALWAYS runs exactly once; a run that yields no writable data touches
   * nothing (no create, no session), matching enrichEntity's "no empty receipt".
   */
  importContact: protectedProcedure
    .input(
      z.object({
        url: z.string(),
        // The catalog-discovered LinkedIn scrape verb — never hardcoded here.
        verbId: z.string(),
        workspaceId: z.string().uuid(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const userId = requireUserId(ctx.userId);

      // 1. Normalize the URL through the SAME door the `linkedin_url` strong-signal
      //    atom uses, so this lookup and any later write agree byte-for-byte
      //    (lowercase + strip trailing slash).
      const normalizedUrl = normalizeIdentitySignal("linkedin_url", input.url);

      // 2. Canonical dedup: resolve the person by the linkedin_url strong signal.
      //    `signalsFromExplicit` classifies the bare URL linkedin-vs-website via
      //    the same domain-anchored check used everywhere.
      const identity = await resolveIdentity(db, {
        userId,
        kindSlug: "person",
        signals: signalsFromExplicit({ url: normalizedUrl }),
        userScope: ownerPrivateVisibleWhere(
          entities.workspaceId,
          entities.userId,
          userId
        ),
        limit: 5,
      });

      // The strong identity index is GLOBAL (one subject per url pod-wide), so a
      // match may belong to a row the caller cannot see. Gate on the caller's
      // visibility floor; an invisible match falls through to CREATE (mirrors
      // entities.create's resolve-then-merge security gate) — never enrich or
      // return a row the caller can't see.
      const matched =
        identity.match === "strong" && identity.entity
          ? await db.query.entities.findFirst({
              where: and(
                eq(entities.id, identity.entity.id),
                isNull(entities.deletedAt),
                ownerPrivateVisibleWhere(
                  entities.workspaceId,
                  entities.userId,
                  userId
                )
              ),
              columns: { id: true, title: true, workspaceId: true },
            })
          : undefined;

      // 3. Run the enrichment verb ONCE through the shared governed core.
      const verb = await runEnrichmentVerb({
        verbId: input.verbId,
        parameters: { url: normalizedUrl },
        workspaceId: input.workspaceId,
        userId,
      });

      // A verb that produced no writable data touches nothing — no create, no
      // session. `mode` reflects the RESOLUTION (an existing contact is named so
      // the caller knows it's already there; a would-be create has no id yet).
      let mode: "existing" | "created" = matched ? "existing" : "created";
      if (verb.status === "setup_required") {
        return {
          mode,
          entityId: matched?.id ?? null,
          status: "setup_required" as const,
          message: verb.message,
        };
      }
      if (verb.status === "denied") {
        return {
          mode,
          entityId: matched?.id ?? null,
          status: "denied" as const,
          message: verb.message,
        };
      }
      if (verb.status === "failed") {
        return {
          mode,
          entityId: matched?.id ?? null,
          status: "failed" as const,
          message: verb.message,
        };
      }
      if (verb.status === "verb_proposed") {
        return {
          mode,
          entityId: matched?.id ?? null,
          status: "proposed" as const,
          sessionId: null,
          proposalId: verb.proposalId,
          reviewUrl: verb.reviewUrl,
          fieldCount: 0,
        };
      }

      // 4. Resolve the target entity: enrich the existing match, or create a
      //    titled person through the CANONICAL create door.
      let entityId: string;
      let runWorkspaceId: string | null;
      let goalTitle: string;
      if (matched) {
        entityId = matched.id;
        runWorkspaceId = matched.workspaceId;
        goalTitle = matched.title ?? "contact";
      } else {
        // scrapedName is the TITLE — read from the RAW verb result, BEFORE
        // normalize strips it as a meta key.
        const rawResult =
          verb.result &&
          typeof verb.result === "object" &&
          !Array.isArray(verb.result)
            ? (verb.result as Record<string, unknown>)
            : {};
        const scrapedName = rawResult.scrapedName;
        const title =
          (typeof scrapedName === "string" && scrapedName.trim()) ||
          titleFromLinkedinUrl(normalizedUrl);

        // Canonical create door — runs under the caller's workspace lens. Person
        // is pod-default (entityScope 'pod') → not workspace-scoped, so it joins
        // the un-fragmented global contact graph. The door registers the
        // linkedin_url signal + emits create events; it re-checks dedup, so a
        // race between our resolve and this create merges rather than duplicates.
        const created = await entitiesRouter
          .createCaller({
            ...ctx,
            workspaceId: input.workspaceId,
          } as unknown as Parameters<typeof entitiesRouter.createCaller>[0])
          .create({
            profileSlug: "person",
            title,
            properties: { linkedinUrl: normalizedUrl, source: "linkedin" },
            source: "user",
          });

        // A restricted member's create could be proposal-gated (no id yet) —
        // surface that instead of filing an enrichment against a phantom id.
        if (created.status === "proposed" || !("id" in created)) {
          return {
            mode: "created" as const,
            entityId: null,
            status: "proposed" as const,
            sessionId: null,
            proposalId: (created as { proposalId: string }).proposalId,
            reviewUrl: (created as { reviewUrl: string }).reviewUrl,
            fieldCount: 0,
          };
        }

        entityId = created.id;
        // The canonical door may have DEDUPED onto an existing row (resolve↔create
        // race, or a visible-elsewhere match) — report it as existing, not created.
        if ((created as { deduplicated?: boolean }).deduplicated) {
          mode = "existing";
        }
        // A person is pod-default (workspaceId null) — read the created row's own
        // workspace so the run + proposal land where the entity actually lives.
        const createdRow = await db.query.entities.findFirst({
          where: eq(entities.id, entityId),
          columns: { workspaceId: true, title: true },
        });
        runWorkspaceId = createdRow?.workspaceId ?? null;
        goalTitle = createdRow?.title ?? title;
      }

      // 5. One run session for the whole import, closed in `finally`. Opened only
      //    now (after a real run + a resolved entity) so a failed verb never
      //    litters the feed with an empty receipt.
      const { sessionId } = await openRunSession({
        userId,
        goal: `Import ${goalTitle}`,
        title: buildDerivedSessionTitle({ kind: "import", label: goalTitle }),
        workspaceId: runWorkspaceId,
        subjectEntityId: entityId,
        source: "import",
      });
      try {
        // The governed write — the SAME shared door enrichEntity uses.
        const filed = await fileEnrichmentProposal({
          entityId,
          mapped: normalizeVerbResult(verb.result),
          sessionId,
          workspaceId: runWorkspaceId,
          userId,
          reasoning: "LinkedIn import enrichment",
        });
        return { mode, entityId, ...filed, sessionId };
      } catch (err) {
        if (err instanceof EnrichmentProposalDeniedError) {
          throw new TRPCError({ code: "FORBIDDEN", message: err.message });
        }
        throw err;
      } finally {
        await closeRunSessionViaDoor(sessionId, userId);
      }
    }),

  /**
   * Dry-run a capability verb — preview the intended effects WITHOUT committing.
   *
   * Resolves the verb's backing skill exactly like `execute` (verb NAME scoped
   * pod-wide OR this workspace OR owned by the actor), then previews it through
   * the one skill door (`runSkill`, dryRun) — the SAME door the Hub REST
   * `/skills/:id/dry-run` uses (external writes recorded, reads real).
   *
   * Declarative verbs (`kind:"declarative"`) are in-process executors with
   * no isolate sandbox, so there is no dry-run path — we return a clear
   * "not available" result rather than executing them.
   */
  dryRun: protectedProcedure
    .input(
      z.object({
        verbId: z.string(),
        parameters: z.record(z.string(), z.unknown()).optional(),
        workspaceId: z.string().uuid(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const [skillRow] = await db
        .select({ id: skills.id, kind: skills.kind })
        .from(skills)
        .where(
          and(
            eq(skills.name, input.verbId),
            // The ONE skill lens (workspace tier is membership-checked).
            visibleSkillsWhere(ctx.userId, input.workspaceId)
          )
        )
        .limit(1);

      if (!skillRow) {
        return {
          kind: "not_found" as const,
          message: `Verb "${input.verbId}" not found in this workspace.`,
        };
      }

      // Declarative and builtin verbs run in-process — no isolate dry-run sandbox.
      if (skillRow.kind === "declarative" || skillRow.kind === "builtin") {
        return {
          kind: "dry-run-unavailable" as const,
          skillId: skillRow.id,
          message: `Dry-run not available for ${skillRow.kind} verbs (they run in-process, not in the code-skill sandbox).`,
        };
      }

      // The ONE skill door (R2), in preview: reads real, every write and send
      // recorded instead of performed. `result` stays the whole envelope (the
      // shape the IS dry-run answered), its effects beside it.
      let envelope: Awaited<ReturnType<typeof runSkill>>;
      try {
        envelope = await runSkill({
          skillId: skillRow.id,
          userId: ctx.userId,
          parameters: input.parameters ?? {},
          workspaceId: input.workspaceId,
          dryRun: true,
        });
      } catch (err) {
        throw new TRPCError({
          code: "INTERNAL_SERVER_ERROR",
          message: `Skill dry-run failed: ${err instanceof Error ? err.message : String(err)}`,
        });
      }
      const { dryRunEffects, ...result } = envelope;

      return {
        kind: "dry-run" as const,
        skillId: skillRow.id,
        // `?? null` keeps the wire type the IS-proxy version had (`{} | null`).
        result: (result as unknown) ?? null,
        dryRunEffects: (dryRunEffects ?? []) as unknown[],
      };
    }),

  /**
   * "Used in processes" — backlinks from a capability verb to the automations
   * that reference it. Matches any automation whose flow_definition has a
   * `type:"capability"` node with `data.verbId == verbId`, via a JSONB
   * containment query on the nodes array. Membership-scoped via the access layer
   * (mirrors automations.list) so a foreign workspaceId leaks nothing.
   *
   * ALSO surfaces playbooks that use the verb — TRANSITIVELY, via the
   * automation(s) they're composed with. A playbook has no `flowDefinition`
   * of its own (see `packages/database/src/schema/playbooks.ts`): its only
   * link to a capability-verb node is through its automations, read from
   * `playbook_automations` ONLY (0425: the one playbook → automation link; its
   * schedule and canvas flow are rows there too). So "a playbook uses this
   * capability" means "a matching automation from above is joined to it via
   * `playbook_automations`" —
   * never a direct verbId on the playbook row (there isn't one; a false direct
   * backlink would be worse than this correct transitive one).
   *
   * Output-shape change: the array is now a discriminated union
   * (`kind: "automation" | "playbook"`) instead of always
   * `{ automationId, name, status }`. Existing consumers
   * (`browser/.../CapabilityDetail.tsx`, `.../ToolDetailPage.tsx`) dedupe by
   * `p.automationId` and only know how to open an automation surface — they
   * need updating to branch on `kind` before playbook rows show up correctly.
   */
  usedInProcesses: protectedProcedure
    .input(
      z.object({
        verbId: z.string(),
        workspaceId: z.string().uuid().optional(),
      })
    )
    .query(async ({ ctx, input }) => {
      // The playbook match is the `playbook_automations` join (0425: the one
      // link), plus the access floor, in `findDependentProcesses` — the ONE
      // implementation this door and `blastRadius` share.
      const { automationRows, playbookRows } = await findDependentProcesses(
        ctx,
        drizzleSql`${automations.flowDefinition} -> 'nodes' @> ${JSON.stringify(
          [{ type: "capability", data: { verbId: input.verbId } }]
        )}::jsonb`,
        input.workspaceId
      );

      return [
        ...automationRows.map((r) => ({
          kind: "automation" as const,
          automationId: r.automationId,
          name: r.name,
          status: r.status,
        })),
        ...playbookRows.map((r) => ({
          kind: "playbook" as const,
          playbookId: r.playbookId,
          name: r.name,
          status: r.status,
        })),
      ];
    }),

  /**
   * "What breaks if I disconnect this?" — the ONE read door every revoke
   * surface calls before severing a tool or a connection. Today eight UI
   * surfaces sever connections with no warning at all.
   *
   * PER-TOOL vs PER-CONNECTION — the asymmetry that shapes this whole door:
   * `CapabilityNodeDef` (packages/database/src/schema/automations.ts) carries
   * `capabilityId` (the tool row id) and `verbId` and NO connectionId/secretId/
   * account selector — the connection is resolved at RUN time from `secrets`.
   * So a per-CONNECTION automation count is structurally unbackable and is
   * never produced here. `automations`/`playbooks`/`grants` are always
   * per-TOOL; `sourcedEntityCount` is the one honest per-connection number.
   *
   * One JSONB containment scan covers the whole tool, replacing the N parallel
   * per-verb queries the UI does today.
   */
  blastRadius: protectedProcedure
    .input(
      z.object({
        // `tools.id` is a uuid column: a non-uuid here would reach postgres as
        // a 22P02 (500) on a door that already models "not found" as a 404.
        toolId: z.string().uuid(),
        /** Only narrows `sourcedEntityCount` — never the automation counts. */
        connectionId: z.string().optional(),
        workspaceId: z.string().uuid().optional(),
      })
    )
    .query(async ({ ctx, input }) => {
      const database = await getDb();
      const userId = requireUserId(ctx.userId);

      // Subject gate. The dependent-process query is access-scoped on its own,
      // but neither `vault_grants` nor `entity_external_links` is a scoped
      // table — so the caller must first be able to SEE the tool.
      //
      // Visibility is NOT authority, and this is where the earlier version of
      // this door was wrong: `tools` is registered
      // `nullWorkspaceMeans:"podGlobalConfig"` (access/registry.ts), so every
      // pod-wide tool row is visible to every pod member. Seeing a tool
      // therefore cannot be the gate for reading its grants or another
      // member's connection. The two per-principal reads below carry their own
      // floors: grants are narrowed unless the caller OWNS the tool, and the
      // sourced-entity count is bound to the caller's own connection AND
      // joined through the `entities` access predicate.
      const [tool] = await database
        .select({
          id: toolsTable.id,
          createdBy: toolsTable.createdBy,
          credentialRef: toolsTable.credentialRef,
          config: toolsTable.config,
          verbs: toolsTable.capabilities,
        })
        .from(toolsTable)
        .where(
          and(
            scopedDb(AccessContext.from(ctx)).predicate(toolsTable),
            eq(toolsTable.id, input.toolId)
          )
        )
        .limit(1);
      if (!tool) {
        throw new TRPCError({ code: "NOT_FOUND", message: "Tool not found" });
      }

      // A `type:"capability"` node points at this tool in EITHER of two ways:
      // `data.capabilityId` (the tool row id) or `data.verbId` alone —
      // `CapabilityNodeDef.capabilityId` is OPTIONAL (schema/automations.ts)
      // and the shipped first-party report automation emits four verb-only
      // nodes (base.yaml's report automation). A capabilityId-only containment
      // reports ZERO dependents for the built-in `synap_core` tool — the exact
      // "nothing depends on this" lie this door exists to prevent. So the
      // tool's own verb catalog is ORed in alongside the id match.
      const capabilityNodeMatch = (data: Record<string, string>) =>
        drizzleSql`${automations.flowDefinition} -> 'nodes' @> ${JSON.stringify(
          [{ type: "capability", data }]
        )}::jsonb`;
      const byToolId = capabilityNodeMatch({ capabilityId: input.toolId });
      const verbIds = (tool.verbs ?? [])
        .map((v) => v.id)
        .filter((id): id is string => !!id);

      const { automationRows, playbookRows } = await findDependentProcesses(
        ctx,
        or(
          byToolId,
          ...verbIds.map((v) => capabilityNodeMatch({ verbId: v }))
        ) ?? byToolId,
        input.workspaceId
      );

      // Grants on the tool itself. Indexed by
      // (grantable_type, grantable_id, revoked_at) — the hot-path index.
      //
      // FLOOR, not just a lens: a grant row names a principal (`grantedTo`)
      // and a scope, so it is not public metadata. Unless the caller
      // OWNS the tool, only grants the caller is a party to (issued them, or is
      // the grantee) are returned. A supplied workspace then NARROWS on top —
      // the same `or(isNull, eq)` shape the automation query uses, so pod-wide
      // grants are never dropped by the narrowing alone.
      const callerOwnsTool = tool.createdBy === userId;
      const grantRowsRead = await database
        .select({
          grantId: vaultGrants.id,
          grantedTo: vaultGrants.grantedTo,
          workspaceId: vaultGrants.workspaceId,
          scope: vaultGrants.scope,
          expiresAt: vaultGrants.expiresAt,
        })
        .from(vaultGrants)
        .where(
          and(
            eq(vaultGrants.grantableType, "tool"),
            eq(vaultGrants.grantableId, input.toolId),
            isNull(vaultGrants.revokedAt),
            callerOwnsTool
              ? undefined
              : or(
                  eq(vaultGrants.createdBy, userId),
                  eq(vaultGrants.grantedTo, userId)
                ),
            input.workspaceId
              ? or(
                  isNull(vaultGrants.workspaceId),
                  eq(vaultGrants.workspaceId, input.workspaceId)
                )
              : undefined
          )
        )
        .orderBy(vaultGrants.createdAt);
      // How each grant's agent runs this tool: the approval row (decision D2),
      // never a column of the grant. Same wire shape as before (`execMode`).
      const verdictByGrant = await approvalVerdictForGrants(
        grantRowsRead.map((g) => ({
          id: g.grantId,
          grantableType: "tool",
          grantableId: input.toolId,
          grantedTo: g.grantedTo,
          workspaceId: g.workspaceId,
        }))
      );
      const grantRows = grantRowsRead.map((g) => ({
        grantId: g.grantId,
        grantedTo: g.grantedTo,
        scope: g.scope,
        execMode: verdictByGrant.get(g.grantId) ?? "propose",
        expiresAt: g.expiresAt,
      }));

      // The ONE honest per-connection number: literally the rows the detach
      // path flips to "disconnected" (capability-nango-sync.ts). `null` (not 0)
      // when no connectionId was passed — "not asked" must never render as
      // "nothing would be affected".
      //
      // `entity_external_links` carries NO userId and NO workspaceId column and
      // has NO VisibilityRule, so the access layer structurally cannot filter
      // it. Two gates stand in instead:
      //   (1) BINDING + OWNERSHIP — the connectionId must name one of the
      //       caller's live connection-registry rows (by row id, or by the
      //       broker connection id it pins) whose capability this tool is a
      //       member of. Without this, an arbitrary connectionId enumerates a
      //       stranger's link count, and a stale one returns a confident count
      //       for a DIFFERENT connection inside the one dialog whose job is to
      //       be trusted before a revoke.
      //   (2) VISIBILITY — the count joins `entities` under the access
      //       predicate, so it only counts rows the caller can already see.
      // Links carry the registry ROW id (sync door) or, when written before
      // it, the broker connection id — the same pair the detach path flips.
      let sourcedEntityCount: number | null = null;
      if (input.connectionId) {
        const [conn] = await database
          .select({ id: secrets.id, accountHint: secrets.accountHint })
          .from(secrets)
          .innerJoin(
            links,
            and(
              eq(links.fromType, "tool"),
              eq(links.fromId, input.toolId),
              eq(links.linkType, "member_of"),
              eq(links.toType, "capability"),
              drizzleSql`${links.toId} = ${secrets.capabilityId}::text`
            )
          )
          .where(
            and(
              or(
                drizzleSql`${secrets.id}::text = ${input.connectionId}`,
                eq(secrets.accountHint, input.connectionId)
              ),
              eq(secrets.userId, userId),
              isNull(secrets.deletedAt)
            )
          )
          .limit(1);
        if (!conn) {
          throw new TRPCError({
            code: "NOT_FOUND",
            message: "Connection not found for this tool",
          });
        }

        const linkIds = [conn.id, conn.accountHint].filter(
          (id): id is string => !!id
        );
        const [row] = await database
          .select({ count: drizzleSql<number>`count(*)::int` })
          .from(entityExternalLinks)
          .innerJoin(entities, eq(entities.id, entityExternalLinks.entityId))
          .where(
            and(
              scopedDb(AccessContext.from(ctx)).predicate(entities),
              // THE listing rule: counts leave probe and demo rows out.
              listableEntityWhere(),
              inArray(entityExternalLinks.nangoConnectionId, linkIds),
              eq(entityExternalLinks.status, "active")
            )
          );
        sourcedEntityCount = row?.count ?? 0;
      }

      return {
        automations: automationRows,
        playbooks: playbookRows,
        grants: grantRows,
        sourcedEntityCount,

        /**
         * ALWAYS TRUE — a hardcoded constant, never computed, never `false`.
         *
         * These counts are a FLOOR, never a total. The containment match sees
         * `type:"capability"` nodes only, so it structurally MISSES:
         *   - `skill` nodes — a verb resolves to a backing skill, so a skill
         *     node invokes the very same tool invisibly to this query;
         *   - `sub_automation` nodes — the child's nodes are never scanned;
         *   - `playbook_run` nodes — same, one level down;
         *   - tools an agent chooses at RUN time (unknowable before the run);
         *   - usage in workspaces the caller cannot see (correctly filtered out
         *     by the access floor, but still real breakage for someone else);
         *   - stale node ids pointing at already-deleted tools;
         *   - a verb-only node (`data.verbId`, no `capabilityId`) whose verb is
         *     NOT in this tool's `capabilities` catalog. The catalog is derived
         *     at apply time, so a node written against a verb the tool no longer
         *     advertises — or never did — is invisible to the ORed verb match.
         *
         * `grants` is likewise a FLOOR and not a total: unless the caller owns
         * the tool, grants the caller is not a party to are omitted (see the
         * grant query above). A team-mate's grant on a pod-wide tool still
         * breaks when the tool is revoked.
         * No transitive traversal exists anywhere in this codebase, so none of
         * the above can be closed by widening this query alone.
         *
         * Callers MUST render this as "at least N" / "N or more" — never as an
         * exhaustive total, and never as "nothing depends on this" when N is 0.
         */
        incomplete: true as const,
      };
    }),

  /**
   * Ping a specific intelligence service's /health endpoint.
   * Updates lastHealthCheck in DB and returns the health result.
   * Call this asynchronously from the UI — do NOT await on first paint.
   */
  checkHealth: protectedProcedure
    .input(z.object({ serviceId: z.string() }))
    .mutation(async ({ input }) => {
      // No short-circuit for 'default': it used to answer healthy without
      // pinging anything. A 'default' row is pinged like any other; with no
      // row there is nothing to ping, and that is not healthy.
      const svc = await db.query.intelligenceServices.findFirst({
        where: eq(intelligenceServices.serviceId, input.serviceId),
        columns: { id: true, webhookUrl: true },
      });

      if (!svc) {
        return {
          serviceId: input.serviceId,
          isHealthy: false,
          checkedAt: new Date(),
        };
      }

      const isHealthy = await pingServiceHealth(svc.webhookUrl);
      const checkedAt = new Date();

      await db
        .update(intelligenceServices)
        .set({
          lastHealthCheck: checkedAt,
          lastHealthStatus: isHealthy ? "healthy" : "unhealthy",
          updatedAt: checkedAt,
        })
        .where(eq(intelligenceServices.id, svc.id));

      logger.debug(
        { serviceId: input.serviceId, isHealthy },
        "Health check complete"
      );
      return { serviceId: input.serviceId, isHealthy, checkedAt };
    }),

  /**
   * Usage statistics per intelligence service.
   * Aggregates message counts + token usage from the messages table JSONB.
   *
   * Returns per-service stats for the given period (default: last 30 days).
   */
  serviceUsageStats: protectedProcedure
    .input(
      z.object({
        workspaceId: z.string().uuid().optional(),
        days: z.number().min(1).max(365).default(30),
      })
    )
    .query(async ({ input }) => {
      const since = new Date();
      since.setDate(since.getDate() - input.days);

      // Query: group by metadata->>'serviceId', count messages and sum tokens
      const rows = await db.execute(
        drizzleSql`
          SELECT
            COALESCE(metadata->>'serviceId', 'default') AS service_id,
            COUNT(*)::int                               AS message_count,
            SUM(COALESCE((metadata->>'tokens')::int, 0))::int AS total_tokens,
            AVG(COALESCE((metadata->>'latency')::float, 0))::float AS avg_latency_ms
          FROM messages
          WHERE author_type = ${MessageAuthorType.AI_AGENT}
            AND timestamp  >= ${since.toISOString()}
            AND deleted_at IS NULL
          GROUP BY service_id
          ORDER BY message_count DESC
        `
      );

      const stats = (
        rows as unknown as Array<{
          service_id: string;
          message_count: number;
          total_tokens: number;
          avg_latency_ms: number;
        }>
      ).map((r) => ({
        serviceId: r.service_id,
        messageCount: Number(r.message_count),
        totalTokens: Number(r.total_tokens),
        avgLatencyMs: Math.round(Number(r.avg_latency_ms)),
      }));

      return { stats, since: since.toISOString(), days: input.days };
    }),

  /**
   * Check if a specific capability is available.
   */
  hasCapability: publicProcedure
    .input(z.object({ capability: z.string() }))
    .query(async ({ input }) => {
      const dbServices = await db.query.intelligenceServices.findMany({
        where: eq(intelligenceServices.status, "active"),
      });

      // Only a registered, active service makes a capability available (the
      // synthetic default service that answered yes for chat, analysis,
      // commands, proposals and threads on any pod is gone).
      const available = dbServices.some((s) =>
        (s.capabilities as string[]).includes(input.capability)
      );

      return { available };
    }),
});
