/**
 * Capability-Template Applier — "config descriptor → instantiates a set of
 * {vault secrets · tools · skills}".
 *
 * The capability-layer counterpart to `workspaces.createFromDefinition` (which
 * instantiates {profiles · views} from a JSON PackageDefinition). Given a
 * `CapabilityDefinition` + a `params` map it:
 *   1. interpolates every `{{paramName}}` placeholder (same `{{var}}` scheme the
 *      NotificationService templates use),
 *   2. creates each vault secret — reusing the SAME server-side encryption the
 *      `POST /vault/secrets` Hub-REST route calls — capturing the `vault://<id>`,
 *   3. remaps any tool `credentialRef` that points at a template-local vault
 *      `ref` to the real `vault://<id>`,
 *   4. creates each tool via the GOVERNED `toolsRouter.create` caller,
 *   5. creates each skill via the GOVERNED `skillsRouter.create` caller and wires
 *      its `requires` (resolving template-local tool NAMES → created tool ids)
 *      through the SAME router's `setRequiredTools`.
 *
 * ZERO duplicated insert/business logic for tools & skills — everything flows
 * through the existing governed router callers, so governance
 * (checkPermissionOrPropose), audit, and side-effects are identical to Phase 1.
 * When governance defers a create, the proposal id is surfaced in the result.
 *
 * Design doc: team/platform/playbooks-capability-substrate.mdx
 */

import { fileParameterDeclarationProblems } from "./file-parameters.js";
import { fileInputMapProblems } from "./file-input-map.js";
import { randomUUID } from "node:crypto";
import {
  encryptServerSide,
  db,
  and,
  eq,
  isNull,
  or,
  drizzleSql,
  vaultGrants,
  assertGrantScoped,
  getActingAgentUserId,
  inArray,
} from "@synap/database";
import {
  secrets,
  secretAuditLog,
  tools as toolsTable,
  skills as skillsTable,
  playbooks as playbooksTable,
  automations as automationsTable,
  capabilities as capabilitiesTable,
  mcpServers as mcpServersTable,
} from "@synap/database/schema";
import type { ToolVerbCatalogEntry } from "@synap/database/schema";
import { ABSTRACT_VERBS, isAbstractVerb } from "@synap/database/schema";
import { knownIntentSetFor } from "./intent-registry.js";
import { invalidateMcpCache } from "../../routers/channels.js";
import { invalidateUrlReaderCache } from "./url-reader-cache.js";
import type {
  CapabilityDefinition,
  CapabilitySkillDef,
  CapabilityToolDef,
  CapabilityVaultDef,
  ToolVerbKind,
} from "@synap/playbooks";
import type { PlaybookStageInput } from "../../schemas/playbook-stage.js";
import {
  SetupRequiredError,
  isBlankParamValue,
} from "../proposals/setup-required-error.js";
import {
  makeVaultReference,
  parseVaultReference,
  vaultSecretIdOf,
} from "@synap-core/types/vault";
import { fetchCPCapabilityTemplate } from "./cp-template-client.js";
import { keyCheckSkillOf } from "./key-check-skill.js";
import { mergeVerbCatalog } from "./verb-catalog.js";
import {
  approvedPlainToolsAdoptedBy,
  carryApprovalToAnchor,
  toolMethodRowSpecs,
  writeToolMethodRows,
} from "./tool-methods.js";
import {
  capabilityHome,
  notInstalledTwiceError,
  skillScopeAtHome,
} from "./capability-home.js";
import {
  CATALOG_SOURCE_KEY,
  SYNAP_CATALOG,
  findContainerByAddress,
} from "./container-address.js";
import {
  changeAutomationsGiven,
  givenAutomationKey,
  readAutomationsGiven,
  whyAutomationLeft,
} from "./automations-given.js";
import {
  catalogueAddOnVerbsOnBaseTool,
  resolveAddOnBase,
  skillsStillInBase,
  writeExtendsEdge,
} from "./addon.js";

import { createLogger } from "@synap-core/core";
// Validate DECLARED emit patterns before persisting them to `metadata.emits` —
// the SAME grammar the honest-menu "catalog"/"declared" tiers use. Sub-path
// import for the same tsup code-splitting reason routers/automations.ts cites.
import { validateEventPattern } from "@synap-core/types/events/unified";
import {
  capabilityAuthProblems,
  pickComputerSpec,
  toolAuthMethods,
} from "@synap-core/types/capability-manifest";
import { TRPCError } from "@trpc/server";
import { canonicalNeedSlug } from "@synap-core/types/needs";
import { playbooksRouter } from "../../routers/playbooks.js";
import { automationsRouter } from "../../routers/automations.js";
import { toolsRouter } from "../../routers/tools.js";
import {
  skillsRouter,
  SKILL_DEFINITION_APPLIER,
  assertSkillCodeAllowed,
  assertBoxNotReadOnly,
  boxSkillMetadata,
  skillRequiresEdges,
} from "../../routers/skills.js";
import { skillEditNeedsApproval } from "../skills/skill-edit-approval.js";
import {
  changedExecFieldNames,
  RE_APPROVAL_FIELDS,
  execFieldsChanged,
  MCP_SERVER_RE_APPROVAL_FIELDS,
  allowedHostsChanged,
  boxDeclarationChanged,
  proposeOnlyLoosened,
  readOnlyWidened,
} from "./skill-exec-fields.js";
import {
  canonicalJson,
  declaredBox,
  projectSkillMetadata,
  projectUrlPatterns,
  projectUrlPatternsSource,
  projectInputMap,
  projectVerbOffer,
  mergePreservingExisting,
  skillAgentTypesToApply,
  skillScopeAfterApply,
} from "./capability-drift.js";
import { guideWritten } from "./guides-left-off.js";
import { definitionInputMapProblems } from "./intent-input.js";
import { loadIntentInput } from "./intent-registry.js";
import { capabilityContainersRouter } from "../../routers/capability-containers.js";
import { CAPABILITY_DEFINITION_APPLIER } from "./definition-applier.js";
import { withoutWebhookTrust } from "../tools/webhook-token.js";
import type { Context } from "../../types/context.js";
import { assertWorkspaceWrite } from "../../utils/workspace-write-access.js";
import { assertMayNameKeys } from "../vault/may-name-key.js";
import { requireServerManager } from "../../utils/workspace-role.js";
import {
  assertMayPutKeysOnTool,
  markAfterTemplate,
  standingMark,
  targetWriter,
  vouchedByWriter,
  type TargetWriter,
} from "./shared-key-target.js";
import {
  interpolateDeep,
  interpolateString,
  interpolateVaultRefs,
  vaultPlaceholderRefs,
} from "../_shared/interpolate.js";
import { assertFreshAuthentication } from "../../utils/device-session.js";

const logger = createLogger({ module: "create-capability-from-definition" });

/** The `mcp_servers` columns the re-apply demotion compares — derived from the list. */
const MCP_EXEC_COLUMNS = Object.fromEntries(
  MCP_SERVER_RE_APPROVAL_FIELDS.map((f) => [f, mcpServersTable[f]])
) as {
  [
    K in (typeof MCP_SERVER_RE_APPROVAL_FIELDS)[number]
  ]: (typeof mcpServersTable)[K];
};

// Param interpolation (`{{var}}` scheme) is shared via services/_shared/interpolate.

/**
 * The container-level config a definition DECLARES, as the applier merges it
 * into `capabilities.metadata`: its `metadata`, plus its computer blocks
 * (`placement`, `install`, `verify`, `uninstall`, `permissions`, `licence`,
 * `services`, `recipes`; reconciliation f75fbb48 §3.5) under `computer`,
 * verbatim, where an installation request reads them
 * (`services/installations`). A definition with no computer block leaves any
 * stored one alone.
 *
 * And the NEEDS it fills (`fills`, 0426) under `fills`, as canonical need
 * slugs ({@link declaredNeedFills}): what the space binding reads to find an
 * installed provider for an empty need. One projection for the applier and
 * the reconcile's stamp, so a template that starts declaring `fills` (its
 * content hash changes) reaches every installed container on the next
 * reconcile.
 *
 * And the key check it declares (`keyCheck`, decision 746c54ba) under
 * `keyCheck`: the one read `credentials.check` runs to prove a saved key.
 */
export function declaredContainerMetadata(
  def: Pick<CapabilityDefinition, "metadata" | "fills" | "keyCheck">
): Record<string, unknown> {
  const computer = pickComputerSpec(def as Record<string, unknown>);
  const fills = declaredNeedFills(def.fills);
  const keyCheck = keyCheckSkillOf(def);
  return {
    ...(def.metadata ?? {}),
    ...(computer ? { computer } : {}),
    ...(fills !== undefined ? { fills } : {}),
    // The cheap read that proves a saved key (decision 746c54ba), read by
    // `credential-key-check.ts`, so the pod knows it without the catalog.
    ...(keyCheck ? { keyCheck: { skill: keyCheck } } : {}),
  };
}

/**
 * A definition's declared `fills`, as canonical need slugs (an alias becomes
 * its slug), deduped. `undefined` when the definition declares none (a stored
 * value is then left alone). An unknown slug is dropped and logged: the
 * catalog and the control plane refuse it before publish, so one reaching
 * the pod is a stale cache, never a reason to fail an install.
 */
export function declaredNeedFills(raw: unknown): string[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out: string[] = [];
  for (const v of raw) {
    const slug = canonicalNeedSlug(v);
    if (!slug) {
      logger.warn(
        { fill: v },
        "capability fills a need the pod does not know — not stamped"
      );
      continue;
    }
    if (!out.includes(slug)) out.push(slug);
  }
  return out;
}

/**
 * Normalize a definition's declared `emits` into the validated, deduped pattern
 * list stored on `capabilities.metadata.emits`. Each entry is checked with
 * `validateEventPattern`; a non-string or validator-illegal entry is silently
 * dropped so a phantom pattern is NEVER persisted (it would surface a fake
 * option in the honest WHEN menu). Returns `undefined` when the definition
 * declares no `emits` at all — so the applier leaves any existing declaration
 * untouched, and a boot backfill can tell "never declared" apart from
 * "explicitly declares nothing" (`[]`).
 */
export function sanitizeEmitPatterns(
  raw: string[] | undefined
): string[] | undefined {
  if (raw === undefined) return undefined;
  const out: string[] = [];
  for (const p of raw) {
    if (typeof p !== "string") continue;
    try {
      out.push(validateEventPattern(p));
    } catch {
      // Drop the phantom — never store an option the matcher can't fire.
    }
  }
  return [...new Set(out)];
}

// The template-UNDER-existing merge used on existing tools below lives in
// `capability-drift.ts` so the reconcile comparator diffs with the exact same
// function; re-exported here for existing importers.
export { mergePreservingExisting };

/** Refuse a saved key that is neither `userId`'s own nor shared pod-wide. */
async function assertMayNameKey(
  credentialRef: string,
  userId: string,
  slug: string
): Promise<void> {
  const id = vaultSecretIdOf(credentialRef);
  const [key] = id
    ? await db
        .select({ id: secrets.id })
        .from(secrets)
        .where(
          and(
            eq(secrets.id, id),
            or(eq(secrets.userId, userId), eq(secrets.isPodWide, true)),
            isNull(secrets.deletedAt)
          )
        )
        .limit(1)
    : [];
  if (!key)
    throw new Error(
      `MCP server "${slug}" names a saved key you cannot use (or that no longer exists).`
    );
}

/**
 * Re-apply a template tool onto its existing row inside ONE row-locked
 * transaction. `capabilities` has a second writer (`createDeclarativeVerb`
 * takes the same `.for("update")` lock, see its `wireCreatedVerb` step 3), and
 * `config` / `metadata` hold runtime state beside the template's defaults — a
 * running sync's cursor, lease and proposal id live under `metadata.sync`. All
 * three are read under the lock and merged there, so a write that landed after
 * the caller found the row is never overwritten. `by` is who re-applies it
 * (`shared-key-target.ts`), read before the transaction.
 */
export async function applyTemplateToExistingTool(
  database: Pick<typeof db, "transaction">,
  toolId: string,
  t: Pick<CapabilityToolDef, "name" | "description" | "config" | "metadata"> &
    Partial<Pick<CapabilityToolDef, "kind" | "executor">>,
  credentialRef: string | null | undefined,
  verbs: ToolVerbCatalogEntry[],
  by: TargetWriter
): Promise<void> {
  await database.transaction(async (tx) => {
    const [locked] = await tx
      .select()
      .from(toolsTable)
      .where(eq(toolsTable.id, toolId))
      .for("update")
      .limit(1);
    // The template owns the verbs it DECLARES (re-projected here — that is how
    // a template-side field like `intent` reaches the pod) but not the ones it
    // doesn't: a wholesale `capabilities: verbs` destroyed every user-minted
    // verb on a template-owned tool at the next re-apply. Merge additively,
    // matching the subset semantics `capabilityVerbCatalogDrift` compares with,
    // so a converged tool reports no drift next pass.
    const mergedVerbs =
      verbs.length > 0
        ? mergeVerbCatalog(locked?.capabilities, verbs)
        : undefined;
    const target = {
      credentialRef: credentialRef ?? null,
      // The template provides STRUCTURE + defaults; runtime values the
      // operator or a sync wrote win (template only fills NEW keys).
      config: mergePreservingExisting(
        t.config ?? {},
        (locked?.config ?? {}) as Record<string, unknown>
      ),
    };
    const [written] = await tx
      .update(toolsTable)
      .set({
        // Adopt the template's canonical name so skills can address the tool by
        // a known name (the bare provider tool was named by Nango's displayName).
        name: t.name,
        description: t.description,
        ...target,
        ...(locked
          ? {
              targetVouchedBy: await standingMark(tx, locked, {
                ...locked,
                ...target,
              }),
            }
          : {}),
        metadata: mergePreservingExisting(
          withoutWebhookTrust(t.metadata ?? {}),
          (locked?.metadata ?? {}) as Record<string, unknown>
        ),
        ...(mergedVerbs ? { capabilities: mergedVerbs } : {}),
        updatedAt: new Date(),
      })
      .where(eq(toolsTable.id, toolId))
      .returning();
    if (!written) return;
    await tx
      .update(toolsTable)
      .set({
        targetVouchedBy: markAfterTemplate(by, written, {
          credentialRef: target.credentialRef,
          config: t.config,
          executor: t.executor ?? "is-agent",
          kind: t.kind ?? "",
        }),
      })
      .where(eq(toolsTable.id, toolId));
  });
}

// ── templateKey → definition loader ───────────────────────────────────────────

/**
 * Load a `CapabilityDefinition` by templateKey from the Control Plane catalog —
 * the SINGLE source of truth (GET {CP}/api/marketplace/capabilities). The pod
 * stores NO templates of its own: no table, no files, no bundle. Discovery and
 * definitions both come from the CP, exactly like workspace packages.
 *
 * `_opts` is accepted for call-site compatibility but ignored — there is no
 * pod-local overlay anymore.
 */
export async function loadCapabilityTemplate(
  templateKey: string,
  _opts?: { workspaceId?: string | null }
): Promise<CapabilityDefinition> {
  const cpDef = await fetchCPCapabilityTemplate(templateKey);
  if (cpDef) return cpDef;

  throw new Error(
    `Synap's catalog did not give the capability "${templateKey}" to this pod: it does not have it, did not answer, or is switched off here. Nothing of it was added`
  );
}

// ── Playbook template shape ───────────────────────────────────────────────────
//
// Mirrors the `playbooks.create` tRPC input (createInputSchema in
// routers/playbooks.ts). A playbook is a session-template seeded alongside the
// {vault · tools · skills} of a capability. Kept local (not on the shared
// @synap/playbooks `CapabilityDefinition` contract) so the applier can accept it
// without a cross-package contract change.
export interface CapabilityPlaybookDef {
  name: string;
  description?: string;
  goalTemplate: string;
  params?: Record<string, unknown>[];
  inputStrategy?: Record<string, unknown>;
  channelSpec?: Record<string, unknown>;
  expectedOutputs?: Record<string, unknown>[];
  /**
   * PlaybookStage[] — validated by the ONE runtime schema (`playbookStagesSchema`)
   * at the Hub REST door and again by `playbooks.create`. `category` is required.
   */
  stages?: PlaybookStageInput[];
  /** { profileSlug, filter? } — which entity type this playbook operates over (Wave 0 subject spine). */
  subjectProfile?: Record<string, unknown>;
  schedule?: unknown;
  /** Free-form playbook metadata → `playbooks.metadata` (e.g. propose-only governance marker). */
  metadata?: Record<string, unknown>;
  executor?: "is-agent" | "external-agent" | "hybrid" | "generate";
  status?: "draft" | "active" | "paused" | "archived";
  /**
   * What this template instantiates (0240): `session` (a template of ONE focus
   * session — today's default) or `project` (a blueprint for a long-running
   * container whose ordered `stages` coordinate rather than execute). Omitted
   * reads as `session` at `playbooks.create`, so absence is a no-op.
   *
   * Without this a package could never SHIP a project template: every playbook
   * a capability seeded was forced session-scoped regardless of what it authored.
   */
  scope?: "session" | "project";
  /**
   * What a run of it may use beyond its class floor, "only these" (0419): run
   * tools, intent slugs, capabilities. `playbooks.create` validates it and
   * refuses a stage list outside it.
   */
  tools?: string[];
  /** DEPRECATED input: `playbooks.create` folds it into `tools`. */
  requiredIntents?: string[];
}

// Mirrors the `automations.create` tRPC input (routers/automations.ts:164). An
// automation seeded alongside the capability — a WHEN→THEN flow (e.g. a cron
// source-ingest). Stored loosely (the JSON rides the @synap/playbooks
// CapabilityDefinition contract) so the applier can accept it.
export interface CapabilityAutomationDef {
  name: string;
  description?: string;
  triggerType: "event" | "cron" | "webhook" | "manual";
  triggerConfig?: Record<string, unknown>;
  flowDefinition: {
    nodes: Record<string, unknown>[];
    edges: Record<string, unknown>[];
  };
  status?: "draft" | "active" | "paused" | "error";
  metadata?: Record<string, unknown>;
  /** Per-automation persistent config/state — resolves `{{automation.state.*}}`
   * (e.g. the grant-provision automation's clientsFolderId/grantTemplateFileId).
   * `automations.create` accepts it (routers/automations.ts:188); without this
   * the prefill is dropped when a capability seeds its automations. */
  state?: Record<string, unknown>;
}

/**
 * An MCP server the capability registers so agents get live tools and
 * `mcp://<slug>` tools can resolve. Idempotent on (workspaceId, slug).
 * Writing one needs `requireServerManager` for its scope; a row always lands
 * UNapproved — the owner approves it under Settings.
 */
export interface CapabilityMcpServerDef {
  slug: string;
  name: string;
  description?: string;
  transport: "http" | "stdio";
  /** Required when transport is "http". */
  url?: string;
  /** Required when transport is "stdio". */
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  enabled?: boolean;
  /**
   * IGNORED by the applier. A definition is caller-supplied (inline bodies
   * reach here unchanged) and carries no trustworthy provenance, so it can
   * never approve its own server. Kept so existing templates still parse.
   */
  approved?: boolean;
  /**
   * http: authenticate with a vault secret (0257). `credentialRef` is a
   * template-local `vault[].ref` or an existing `vault://<id>`.
   * MIRRORS `McpServerDefSchema.auth` in routers/hub-protocol/rest/capabilities.ts —
   * this interface is hand-written, not inferred, so a field added to the schema
   * and not here is rejected by nothing and silently dropped by the applier.
   */
  auth?: { credentialRef: string; header: string; prefix?: string };
  /** Inline vs governed tools (0257). Omitted = governed. Mirrors the schema. */
  toolPolicy?: { default: "governed" | "inline"; inline?: string[] };
  metadata?: Record<string, unknown>;
}

/** Definition the applier accepts — the shared contract plus optional playbooks + automations + MCP servers. */
export type CapabilityDefinitionWithPlaybooks = CapabilityDefinition & {
  playbooks?: CapabilityPlaybookDef[];
  automations?: CapabilityAutomationDef[];
  /** Register MCP server rows (live agent tools + mcp:// credential resolution). */
  mcpServers?: CapabilityMcpServerDef[];
};

// ── Result shape ──────────────────────────────────────────────────────────────

export interface CreateCapabilityResult {
  capabilityKey: string;
  created: {
    /** The capability CONTAINER the seeded tools + skills are grouped under. */
    container: {
      id: string;
      name: string;
      status: "created" | "reused";
      /**
       * Parts the installer seeded but could NOT attach to the container —
       * `addPart` refused (a pod-scoped container owned by someone else, and the
       * installer is not a pod admin). Reported, never swallowed: the tools and
       * skills are already written by this point, so throwing would abort a
       * half-finished install with no rollback, and a silent catch would claim a
       * complete install that is missing its membership edges.
       */
      partsNotAttached: number;
      /**
       * ADD-ON only: the base it extends, and its actions that are still
       * members of the base because `removePart` refused (reported, like
       * `partsNotAttached`: they show on both pages until a pod admin re-runs
       * the install).
       */
      addOnOf?: { id: string; name: string; partsNotMoved: number };
    } | null;
    vault: { ref: string; vaultRef: string; secretId: string }[];
    mcpServers: {
      slug: string;
      status: "created" | "reused";
      serverId: string | null;
    }[];
    tools: {
      name: string;
      status: "created" | "proposed";
      toolId: string | null;
      proposalId: string | null;
    }[];
    skills: {
      name: string;
      status: "created" | "proposed";
      skillId: string | null;
      proposalId: string | null;
      /** Present when an approved version stays in use meanwhile. */
      note?: string;
    }[];
    playbooks: {
      name: string;
      status: "created" | "reused" | "proposed" | "error";
      playbookId: string | null;
      proposalId: string | null;
      message?: string;
    }[];
    automations: {
      name: string;
      /** `kept`: the person deleted it, or may have. It is left so. */
      status: "created" | "reused" | "proposed" | "error" | "kept";
      automationId: string | null;
      proposalId: string | null;
      /** Made where nobody can tell whether a person had deleted it. */
      untold?: true;
      message?: string;
    }[];
  };
  proposals: string[];
}

// ── The applier ───────────────────────────────────────────────────────────────

/**
 * Stamp `metadata.sourceCapability = <templateKey>` on a seeded playbook or
 * automation — the back-pointer mirror of the `member_of` link and of the
 * mcpServers stamp. Read-modify-write so other metadata keys survive; non-fatal
 * (a stamp failure must never abort the apply). Two typed branches rather than a
 * union-typed drizzle table (whose `.set()` param does not narrow cleanly).
 */
async function stampSourceCapability(
  table: typeof playbooksTable | typeof automationsTable,
  id: string,
  capabilityKey: string
): Promise<void> {
  try {
    if (table === playbooksTable) {
      const [row] = await db
        .select({ metadata: playbooksTable.metadata })
        .from(playbooksTable)
        .where(eq(playbooksTable.id, id))
        .limit(1);
      const existing = (row?.metadata ?? {}) as Record<string, unknown>;
      await db
        .update(playbooksTable)
        .set({
          metadata: { ...existing, sourceCapability: capabilityKey },
          updatedAt: new Date(),
        })
        .where(eq(playbooksTable.id, id));
    } else {
      const [row] = await db
        .select({ metadata: automationsTable.metadata })
        .from(automationsTable)
        .where(eq(automationsTable.id, id))
        .limit(1);
      const existing = (row?.metadata ?? {}) as Record<string, unknown>;
      await db
        .update(automationsTable)
        .set({
          metadata: { ...existing, sourceCapability: capabilityKey },
          updatedAt: new Date(),
        })
        .where(eq(automationsTable.id, id));
    }
  } catch (err) {
    logger.warn(
      { err, id, capabilityKey },
      "createFromDefinition: sourceCapability stamp failed (non-fatal)"
    );
  }
}

/**
 * THE re-apply demotion rule for one definition skill against its installed
 * row: true when applying `s` would change what the approved skill executes,
 * so the applier sets it `approved: false`. Shared with the template reconcile
 * (`reconcile-capabilities-to-templates.ts`), which holds back an AUTOMATIC
 * update this rule would demote instead of letting a background pass switch
 * off a skill the owner turned on.
 *
 * The patch mirrors the applier's `.set({...})` projection exactly — a field
 * this comparator reads must be a field that update actually writes.
 *
 * Derived from {@link definitionSkillExecChanges}, so "does it change what
 * runs" and "which fields change it" are one rule, never two lists.
 */
export function definitionSkillChangesExecution(
  s: CapabilitySkillDef,
  existing: Record<string, unknown>,
  readerTrust: { officialSource: boolean }
): boolean {
  return definitionSkillExecChanges(s, existing, readerTrust).length > 0;
}

/**
 * The execution fields applying `s` would change on its installed row, by
 * name: the `RE_APPROVAL_FIELDS` columns (`code`, `inputMap`, ...) in that
 * order, then the `metadata` keys the same rule reads, as
 * `metadata.allowedHosts`, `metadata.box`, `metadata.readOnly` and
 * `metadata.proposeOnly`. Empty =
 * the update leaves what the skill runs alone. A held update names these to
 * the owner (`reconcile-capabilities-to-templates.ts`).
 */
export function definitionSkillExecChanges(
  s: CapabilitySkillDef,
  existing: Record<string, unknown>,
  readerTrust: { officialSource: boolean }
): string[] {
  const changed = changedExecFieldNames(
    RE_APPROVAL_FIELDS,
    {
      kind: s.kind ?? "code",
      code: s.code ?? null,
      providerSpec: s.providerSpec ?? null,
      parameters: s.parameters,
      executionMode: s.executionMode ?? "sync",
      timeoutSeconds: s.timeoutSeconds ?? 30,
      urlPatterns: projectUrlPatterns(s, readerTrust),
      inputMap: projectInputMap(s, readerTrust),
    },
    existing
  );
  const box = declaredBox(s.metadata);
  // Widening (or narrowing) the sandbox's egress allowlist is an
  // execution change — `metadata.allowedHosts` is the ONE thing deciding
  // which hosts an approved skill may reach. It cannot ride in
  // `RE_APPROVAL_FIELDS`: `metadata` is a shallow-merged bag, not a
  // spread column, so the field comparison literally cannot see it. This
  // is the SAME rule `routers/skills.ts` applies on the human/agent edit
  // door — the two doors drifted once, which is why the rule lives in
  // `skill-exec-fields.ts` and both doors call it.
  if (
    allowedHostsChanged(
      s.metadata as Record<string, unknown> | undefined,
      existing.metadata as Record<string, unknown> | null
    )
  ) {
    changed.push("metadata.allowedHosts");
  }
  // A box skill's declaration (packages, hosts, limits) is what the person
  // approved besides the code: a changed one re-earns approval, by the same
  // `boxDeclarationChanged` the skill edit door applies. Compared on the
  // NORMALISED declaration, as stored.
  if (
    boxDeclarationChanged(
      box !== undefined ? { box } : undefined,
      existing.metadata as Record<string, unknown> | null
    )
  ) {
    changed.push("metadata.box");
  }
  // Same blind spot, same bag, same both-doors rule: turning
  // `metadata.readOnly` ON makes the capability gate auto-run this verb
  // before any grant rung, converting a reviewed action into an
  // unattended one. Widening it must re-earn approval.
  if (
    readOnlyWidened(
      s.metadata as Record<string, unknown> | undefined,
      existing.metadata as Record<string, unknown> | null
    )
  ) {
    changed.push("metadata.readOnly");
  }
  // The mirror image: turning a declared `metadata.proposeOnly` OFF lets an
  // auto grant or rule run a verb that always asked. Turning it on tightens
  // and keeps the approval.
  if (
    proposeOnlyLoosened(
      s.metadata as Record<string, unknown> | undefined,
      existing.metadata as Record<string, unknown> | null
    )
  ) {
    changed.push("metadata.proposeOnly");
  }
  return changed;
}

/** The columns a held re-apply would change: what its proposal shows. */
function heldDefinitionEdit(
  existing: object,
  columns: Record<string, unknown>
): Record<string, unknown> {
  const live = existing as Record<string, unknown>;
  return Object.fromEntries(
    Object.entries(columns).filter(
      ([k, v]) =>
        v !== undefined &&
        canonicalJson(v ?? null) !== canonicalJson(live[k] ?? null)
    )
  );
}

/** How far the applier trusts where a definition came from. */
export interface CreateCapabilityOptions {
  /**
   * The definition comes from Synap's OFFICIAL vendor (the official catalog
   * source, a reconcile to an official template, a built-in). Only then may a
   * reader declare a pattern broader than one registrable domain
   * (`projectUrlPatterns`). Absent = not official: an inline definition, a
   * package dependency, a third-party source.
   */
  officialSource?: boolean;
  /**
   * The catalog the definition comes from, recorded on what it installs
   * (`capabilityHome`). Left out: Synap's when `officialSource`, else none
   * said (an inline definition).
   */
  catalogSource?: string;
  /**
   * A PERSON is applying this definition as an update they chose: the owner's
   * "Apply" on a catalog update (pod admin, `capabilities.applyUpdates`, or
   * the approval of an agent's update proposal, which runs as the approver).
   * That choice approves the new version, so a skill or MCP server that was
   * on stays on even when what it runs changed (founder, 2026-11-02: "when
   * updating a capability from marketplace, it seems to switch it off").
   * Absent (an automatic pass, an install, an inline definition): a change to
   * what an approved row runs demotes it, the content-swap-under-approval
   * rule. A skill that newly moves to `box` (it would start running on the
   * person's computer) is demoted either way, and approval is only ever
   * KEPT, never granted: a row that was off stays off.
   */
  personApprovesUpdate?: boolean;
}

/**
 * A package that would put somebody else's key on a tool (or an MCP server)
 * that is not here yet is refused, before anything of it, or of what it
 * requires, is written: `applyCapabilityOnce` asks before the requirements and
 * the applier asks again for the doors that come straight to it.
 */
export async function assertPackageKeysAllowed(
  rawDef: CapabilityDefinitionWithPlaybooks,
  params: Record<string, unknown>,
  ctx: Context,
  opts: CreateCapabilityOptions = {}
): Promise<void> {
  const { vault, tools, mcpServers } = interpolateDeep(
    {
      vault: rawDef.vault ?? [],
      tools: rawDef.tools ?? [],
      mcpServers: rawDef.mcpServers ?? [],
    },
    withDeclaredDefaults(rawDef, params)
  );
  const given = new Map(vault.map((v) => [v.ref, v.value]));
  const keyOf = (ref: string | null | undefined) => {
    const key = ref ? (given.get(ref) ?? ref) : null;
    return vaultSecretIdOf(key) ? key!.trim() : null;
  };
  const toolKeys = tools
    .flatMap((t) => [
      t.credentialRef,
      ...(toolMethodRowSpecs(t, (ref) => ref) ?? []).map(
        (m) => m.credentialRef
      ),
    ])
    .flatMap((ref) => keyOf(ref) ?? []);
  const serverKeys = mcpServers.flatMap((m) => {
    const ref = m.auth?.credentialRef;
    const named = !!ref && !given.has(ref);
    const key = named ? ref : keyOf(ref);
    return key ? [{ slug: m.slug, key, named }] : [];
  });
  if (toolKeys.length + serverKeys.length === 0) return;
  const userId = ctx.userId!;
  const home = await capabilityHome(db, {
    key: rawDef.key,
    skills: rawDef.skills ?? [],
    workspaceId: ctx.workspaceId ?? null,
    source: opts.catalogSource ?? (opts.officialSource ? SYNAP_CATALOG : null),
  });
  // It lands nowhere: refused here, in the applier's words, before what it
  // requires is written.
  if (home.elsewhere !== undefined || home.otherCatalog)
    throw await notInstalledTwiceError(db, home, { name: rawDef.name, userId });
  const { workspaceId } = home;
  // What a tool here already holds a tool may hold, and the same server its own.
  const here =
    toolKeys.length > 0
      ? await db
          .select({ ref: toolsTable.credentialRef })
          .from(toolsTable)
          .where(
            and(
              inArray(toolsTable.credentialRef, toolKeys),
              workspaceId
                ? eq(toolsTable.workspaceId, workspaceId)
                : isNull(toolsTable.workspaceId)
            )
          )
      : [];
  const servers =
    serverKeys.length > 0
      ? await db
          .select({ slug: mcpServersTable.slug, auth: mcpServersTable.auth })
          .from(mcpServersTable)
          .where(
            workspaceId
              ? eq(mcpServersTable.workspaceId, workspaceId)
              : isNull(mcpServersTable.workspaceId)
          )
      : [];
  const newForServers = serverKeys.filter(
    (k) =>
      !servers.some((s) => s.slug === k.slug && s.auth?.credentialRef === k.key)
  );
  await assertMayPutKeysOnTool({
    userId,
    by: await targetWriter(
      userId,
      (ctx as { agentUserId?: string | null }).agentUserId
    ),
    refs: [
      ...toolKeys.filter((key) => !here.some((r) => r.ref === key)),
      ...newForServers.map((k) => k.key),
    ],
    workspaceId,
    refusal: `"${rawDef.name}" would use a key that belongs to somebody else. A pod admin installs it in your space. Nothing was installed.`,
  });
  // A key named by its id must be one the installer may use.
  for (const k of newForServers)
    if (k.named) await assertMayNameKey(k.key, userId, k.slug);
}

/**
 * Refuse a definition whose skill `inputMap` (intent actions, 0368) would be
 * stored but cannot work: a source outside the mapping language, a parameter
 * the verb does not declare, an input field the intent does not have, an
 * intent with no input shape, or an account source that is not a read of the
 * same tool listing the fields it names. Checked only where the map is
 * projected (an official definition); elsewhere `projectInputMap` drops it.
 */
async function assertInputMaps(
  skills: readonly CapabilitySkillDef[],
  trust: { officialSource: boolean }
): Promise<void> {
  for (const s of skills) {
    if (s.inputMap === undefined || !trust.officialSource) continue;
    const intent = typeof s.intent === "string" ? s.intent : null;
    const row = intent ? await loadIntentInput(intent) : null;
    const problems = [
      ...definitionInputMapProblems(s, skills, row?.inputSchema ?? null),
      // Pod file ids reach the verb only through a declared file parameter.
      ...fileInputMapProblems(s, row?.inputSchema ?? null),
    ];
    if (problems.length > 0)
      throw new Error(
        `Capability skill "${s.name}" declares an invalid inputMap: ${problems.join("; ")}.`
      );
  }
}

/**
 * Apply a `CapabilityDefinition` (or a templateKey-loaded one), instantiating
 * its {vault · tools · skills} for the acting user/workspace in `ctx`.
 */
export async function createCapabilityFromDefinition(
  rawDef: CapabilityDefinitionWithPlaybooks,
  params: Record<string, unknown>,
  ctx: Context,
  opts: CreateCapabilityOptions = {}
): Promise<CreateCapabilityResult> {
  const readerTrust = { officialSource: opts.officialSource === true };
  const userId = ctx.userId;
  if (!userId)
    throw new Error("createCapabilityFromDefinition: missing userId");
  const workspaceId = ctx.workspaceId ?? undefined;

  // Interpolate the whole definition up front so every downstream value (vault
  // values, tool config, skill code, names) has params substituted. The
  // template-local `ref` / `requires` handles are plain identifiers (no `{{}}`)
  // and survive interpolation unchanged. The definition's own `name`/`key` are
  // exposed as implicit params so a template can self-reference (e.g. naming a
  // tool "{{name}} API"); explicit params win on collision.
  const effectiveParams = withDeclaredDefaults(rawDef, params);

  // A pod-scoped capability (all its skills are pod-scoped) exposes a POD-WIDE
  // connection: its vault secret, credentialed tool, skills and container must be
  // created with `workspace_id = null`, because every consumer reads pod-wide —
  // the Hub vault list, and the IS→dispatcher tool lookup (which never forwards a
  // workspaceId). Stamping the caller's ACTIVE workspace here is exactly what made
  // a pod capability install as a hidden, unrunnable workspace-scoped one. A
  // genuinely workspace-scoped capability (non-pod skills) keeps the workspace.
  // (Playbooks + automations stay on `workspaceId` — they are workspace-scoped by
  // construction.) Computed up-front (from RAW skills — `scope` is a fixed enum,
  // never a `{{param}}`) so the required-param guard below can look a candidate
  // secret up in the SAME scope createVaultSecret keys it by.
  //
  // Where that is comes from ONE decision (`capabilityHome`): one already
  // installed stays where it is.
  const catalogSource =
    opts.catalogSource ?? (opts.officialSource ? SYNAP_CATALOG : null);
  const home = await capabilityHome(db, {
    key: rawDef.key,
    skills: rawDef.skills ?? [],
    workspaceId: workspaceId ?? null,
    source: catalogSource,
  });
  if (home.elsewhere !== undefined || home.otherCatalog) {
    throw await notInstalledTwiceError(db, home, { name: rawDef.name, userId });
  }
  const connWorkspaceId = home.workspaceId ?? undefined;

  // Reject a missing REQUIRED param up front. Otherwise `{{param}}` interpolates
  // to "" and we would store a BLANK credential — which then reads as a falsely
  // "connected" connection (the bug that let `cap add` install a keyless cap).
  //
  // EXCEPTION (boot-time RECONCILE): a capability template is re-applied with `{}`
  // params to converge drifted verb specs. A required param exists only to SEED a
  // vault secret the FIRST time; on a re-apply that secret already exists, so the
  // param is not needed again. When the secret this param feeds is already
  // established (same userId + name + scope createVaultSecret keys by), SKIP the
  // param and let the tool/skill upserts proceed. A genuinely fresh install (the
  // secret does not exist yet) still throws exactly as before.
  //
  // BLANK IS MISSING. The guard used to read `=== undefined`, so `""` — the
  // value an empty form field, a dropped interpolation, or an agent's
  // `params: {apiKey: ""}` all produce — sailed straight through, interpolated
  // into `vault[].value`, and installed a capability with a BLANK credential
  // that then read as a satisfied connection. `isBlankParamValue` is SHARED
  // with the read-side `setup.satisfied` computation, so the form and the
  // installer can never disagree about what "filled in" means.
  const missing = await missingParams(
    rawDef,
    effectiveParams,
    userId,
    connWorkspaceId
  );
  if (missing) throw missing;

  const def = interpolateDeep(rawDef, effectiveParams);

  // NORMALIZE the two collection fields the applier iterates unguarded below
  // (`for (const t of def.tools)` / `def.skills.map`). A tools-only CP template —
  // e.g. `discord-bot`, which ships no `skills` key at all — would otherwise
  // TypeError into a 500 here. Done at the ONE place every door funnels into,
  // not in a wrapper only some callers use.
  if (!Array.isArray((def as { tools?: unknown }).tools))
    (def as { tools: unknown[] }).tools = [];
  if (!Array.isArray((def as { skills?: unknown }).skills))
    (def as { skills: unknown[] }).skills = [];

  // POD FILE PARAMETERS (plan e7c3c98e): a verb that takes pod files says how
  // (`file:url`), never asks for bytes before they are wired, and is never
  // read-only. Refused before anything is written.
  for (const s of def.skills) {
    const problems = fileParameterDeclarationProblems(s);
    if (problems.length > 0) {
      throw new Error(
        `Capability skill "${s.name}" declares invalid file parameters: ${problems.join("; ")}.`
      );
    }
  }

  // A skill's `providerSpec` holds RUNTIME `{{param}}` placeholders (maxResults,
  // id, calendarId, …) that `executeProviderVerb` resolves at CALL time from the
  // verb's own arguments — NOT capability-template params. interpolateDeep above
  // would wipe those unknown tokens to "" (e.g. `query.maxResults` → ""), silently
  // breaking every declarative verb. Restore the RAW providerSpec (by index; the
  // interpolation preserves skill order) so runtime placeholders survive apply.
  if (Array.isArray(def.skills) && Array.isArray(rawDef.skills)) {
    def.skills.forEach((s, i) => {
      const raw = rawDef.skills[i]?.providerSpec;
      if (raw !== undefined) {
        (s as { providerSpec?: unknown }).providerSpec = raw;
      }
    });
  }

  // A playbook's goal and stages carry their OWN run-time placeholders: params a
  // playbook RUN fills (`{leadName}`). The blanket pass above maps every `{{x}}`
  // it does not know to "" — which is how "Lead Outreach" / "Client Onboarding"
  // installed as `the lead ""` (discord-bot template, 2026-06-22): `{{leadName}}`
  // was a playbook param, not an install param, and the goal passed every check
  // afterwards because an empty string is no placeholder. Re-interpolate the RAW
  // playbooks substituting only the template's own params (declared, implicit
  // `name`/`key`, or supplied); any other `{{x}}` reaches `playbooks.create`
  // verbatim, where the double-brace form is refused loudly.
  const rawPlaybooks = rawDef.playbooks;
  if (Array.isArray(rawPlaybooks)) {
    const installParams: Record<string, unknown> = { ...effectiveParams };
    for (const p of rawDef.params ?? []) {
      if (!Object.hasOwn(installParams, p.name))
        installParams[p.name] = undefined;
    }
    def.playbooks = interpolateDeep(rawPlaybooks, installParams, "keep");
  }

  // `{{vault:<ref>}}` names one of THIS template's own `vault[]` entries —
  // checked BEFORE anything is written (see `assertVaultPlaceholdersDeclared`).
  assertVaultPlaceholdersDeclared(def);

  // Each credentialRef names a scheme the runtime calls or a vault[] entry of
  // THIS definition, and a per-principal authBinding sits on a vault key — the
  // ONE rule the control plane's publish and the install card share. Checked on
  // the interpolated definition, before anything is written: an unmapped ref
  // used to be stored as is and fail at the tool's first call.
  assertCapabilityAuth(def);

  // A required PROVIDER connection that is not connected. Installing anyway
  // produced a capability whose every verb 401s, filed as a raw sentence nobody
  // could act on. Derived through the SAME `deriveConnection` the catalog card
  // and the read-side `setup` use — three readers, one rule. Asked only once
  // the definition itself is valid: a manifest that cannot work is refused
  // (above), never turned into "connect <provider>" the person cannot fix.
  await assertProviderConnected(rawDef, userId);

  // An MCP server row is a COMMAND the Intelligence Service may spawn, so
  // writing one needs the same role as the settings door
  // (`routers/mcp-servers.ts`). Checked before ANY write, so a refused install
  // leaves no half-seeded vault secret behind.
  const mcpDefs = (def as CapabilityDefinitionWithPlaybooks).mcpServers ?? [];
  if (mcpDefs.length > 0) {
    await requireServerManager(userId, connWorkspaceId ?? null);
  }

  // ADD-ON (founder decision D6): refused before ANY write unless its base is
  // installed in a scope that covers it, and it declares no tool or credential
  // of its own. Its skills then `require` the BASE's tools by name, so they run
  // through the base's tool rows (services/capabilities/addon.ts).
  const addOnBase = await resolveAddOnBase(
    db,
    rawDef,
    connWorkspaceId ?? null,
    catalogSource
  );

  // Who sets where this definition's tools and servers send their keys. Read
  // only when it has one.
  const by: TargetWriter =
    def.tools.length > 0 || mcpDefs.length > 0
      ? await targetWriter(
          userId,
          (ctx as { agentUserId?: string | null }).agentUserId
        )
      : { id: userId, podAdmin: false };

  await assertPackageKeysAllowed(rawDef, params, ctx, opts);

  const proposals: string[] = [];

  // 1. Vault secrets — reuse the SAME server-side encryption the
  //    POST /vault/secrets route calls (encryptServerSide + secrets insert +
  //    audit row). Capture each created `vault://<id>` keyed by template-local ref.
  const vaultByRef = new Map<string, string>();
  const createdVault: CreateCapabilityResult["created"]["vault"] = [];
  for (const v of def.vault ?? []) {
    const vaultRef = await createVaultSecret(
      v,
      userId,
      connWorkspaceId ?? null
    );
    vaultByRef.set(v.ref, vaultRef.vaultRef);
    createdVault.push({ ref: v.ref, ...vaultRef });
  }
  await tagMethodSecrets(def, createdVault);

  // 1a. Hand each skill / tool the `vault://<id>` of its template's OWN secret
  //     (see `resolveVaultPlaceholders`). Grants nothing; idempotent.
  resolveVaultPlaceholders(def, vaultByRef);

  // An MCP server's `auth.credentialRef` names a template-local `vault[].ref`
  // (or an existing `vault://<id>`). Rewrite it to the created secret — and fail
  // LOUDLY on an unknown ref: silently storing an unresolvable reference would
  // install a server that 401s on every call with nothing pointing at why.
  const resolveMcpAuth = (
    auth:
      { credentialRef: string; header: string; prefix?: string } | undefined,
    slug: string
  ) => {
    if (!auth) return null;
    const ref = auth.credentialRef.startsWith("vault://")
      ? auth.credentialRef
      : vaultByRef.get(auth.credentialRef);
    if (!ref) {
      throw new Error(
        `MCP server "${slug}": auth.credentialRef "${auth.credentialRef}" matches no vault[] entry in this template.`
      );
    }
    return { credentialRef: ref, header: auth.header, prefix: auth.prefix };
  };

  // 1b. MCP servers — register before tools so `mcp://<slug>` credentialRefs
  //     resolve. Idempotent on (workspace scope, slug). Scope mirrors tools:
  //     pod-scoped capability → null workspaceId; else active workspace.
  const createdMcpServers: CreateCapabilityResult["created"]["mcpServers"] = [];
  for (const m of mcpDefs) {
    if (m.transport === "http" && !m.url) {
      throw new Error(
        `Capability "${def.key}" mcpServers["${m.slug}"] transport=http requires url`
      );
    }
    if (m.transport === "stdio" && !m.command) {
      throw new Error(
        `Capability "${def.key}" mcpServers["${m.slug}"] transport=stdio requires command`
      );
    }
    const [existingMcp] = await db
      .select({ id: mcpServersTable.id, ...MCP_EXEC_COLUMNS })
      .from(mcpServersTable)
      .where(
        and(
          eq(mcpServersTable.slug, m.slug),
          connWorkspaceId
            ? eq(mcpServersTable.workspaceId, connWorkspaceId)
            : isNull(mcpServersTable.workspaceId)
        )
      )
      .limit(1);

    const auth = resolveMcpAuth(m.auth, m.slug);

    // Every execution-defining column, written by both branches below and
    // compared by the re-apply demotion — the field list types the patch, so
    // a field added to the list and not written here fails to compile.
    const execPatch = {
      transport: m.transport,
      command: m.command ?? null,
      args: m.args ?? [],
      url: m.url ?? null,
      env: m.env ?? {},
      auth,
    } satisfies Record<(typeof MCP_SERVER_RE_APPROVAL_FIELDS)[number], unknown>;

    if (existingMcp) {
      // SAME rule as `mcpServersRouter.update`: a re-apply that re-points an
      // approved server demotes it. Compared by VALUE, so an unchanged
      // re-apply keeps the owner's approval, and so does an update the
      // person applying it approved (`personApprovesUpdate`).
      const execChanged = execFieldsChanged(
        MCP_SERVER_RE_APPROVAL_FIELDS,
        execPatch,
        existingMcp as unknown as Record<string, unknown>
      );
      const personApproves = opts.personApprovesUpdate === true;
      await db
        .update(mcpServersTable)
        .set({
          name: m.name,
          description: m.description ?? null,
          ...execPatch,
          toolPolicy: m.toolPolicy ?? null,
          // `enabled` is the owner's switch (`mcpServersRouter.update`): set
          // from the definition only when the row is created, never on a
          // re-apply, so an update cannot turn a server the owner switched
          // off back on, or the reverse.
          ...(personApproves ? {} : execChanged ? { approved: false } : {}),
          // `execPatch` writes the whole target, so its writer set it; a
          // person's word does not replace one about the same target.
          ...(execChanged || by.podAdmin
            ? { targetVouchedBy: vouchedByWriter(by, execPatch) }
            : {}),
          metadata: {
            ...((m.metadata as Record<string, unknown>) ?? {}),
            sourceCapability: def.key,
          },
          updatedAt: new Date(),
        })
        .where(eq(mcpServersTable.id, existingMcp.id));
      createdMcpServers.push({
        slug: m.slug,
        status: "reused",
        serverId: existingMcp.id,
      });
    } else {
      const [row] = await db
        .insert(mcpServersTable)
        .values({
          workspaceId: connWorkspaceId ?? null,
          slug: m.slug,
          name: m.name,
          description: m.description ?? null,
          ...execPatch,
          toolPolicy: m.toolPolicy ?? null,
          enabled: m.enabled !== false,
          approved: false,
          targetVouchedBy: vouchedByWriter(by, execPatch),
          metadata: {
            ...((m.metadata as Record<string, unknown>) ?? {}),
            sourceCapability: def.key,
          },
        })
        .returning({ id: mcpServersTable.id });
      createdMcpServers.push({
        slug: m.slug,
        status: "created",
        serverId: row?.id ?? null,
      });
    }
    invalidateMcpCache(connWorkspaceId ?? null);
  }

  // 2. Tools — through the GOVERNED toolsRouter caller. Remap a credentialRef
  //    that points at a template-local vault `ref` to the real `vault://<id>`.
  //    Each created tool's structured verb catalog (`tools.capabilities`) is
  //    DERIVED from the definition's skills that `requires` it — the
  //    capability-matrix axis, source-of-truth = this CapabilityDefinition.
  const toolsCaller = toolsRouter.createCaller(ctx as never);
  const toolIdByName = new Map<string, string>();
  // A skill's `requires` names a tool of THIS definition or, for an add-on, of
  // its base. Kept apart from `toolIdByName`, which is also the list of tools
  // this container owns (they become its members below).
  const requiredToolId = (name: string): string | undefined =>
    toolIdByName.get(name) ?? addOnBase?.toolIdByName.get(name);
  const createdTools: CreateCapabilityResult["created"]["tools"] = [];
  const knownIntents = await knownIntentSetFor(
    def.skills.map((s) => (s as { intent?: unknown }).intent)
  );
  await assertInputMaps(def.skills, readerTrust);
  for (const t of def.tools) {
    // SEVERAL WAYS TO CONNECT (design 26e884d9): a tool with `methods[]` is
    // ONE anchor row (name, governance, grants, verb catalog, the proposal
    // target) plus one row per method carrying its credential
    // (`tool-methods.ts`). Its credential refs are remapped like a plain
    // tool's below.
    const methodRows = toolMethodRowSpecs(
      t,
      (ref) => vaultByRef.get(ref) ?? ref
    );
    if (methodRows) {
      const verbs = deriveToolVerbs(
        t.name,
        def.skills,
        GRANT_DEFAULT_EXEC_MODE,
        knownIntents
      );
      // The anchor is found by name among the rows that are neither a method
      // row nor credentialed (a plain tool of the same name is not it).
      const [existingAnchor] = await db
        .select()
        .from(toolsTable)
        .where(
          and(
            eq(toolsTable.name, t.name),
            isNull(toolsTable.credentialRef),
            isNull(toolsTable.methodOf),
            connWorkspaceId
              ? eq(toolsTable.workspaceId, connWorkspaceId)
              : isNull(toolsTable.workspaceId)
          )
        )
        .limit(1);
      // A plain tool of an earlier version that holds one of these
      // credentials and was ON is adopted as a way below: its approval goes
      // to the anchor, so an update never switches off what a person turned
      // on (finding f7f51e2e). Read before the adoption; an acting agent
      // carries nothing (approval is the human step).
      const carryFrom =
        getActingAgentUserId() ||
        (ctx as { agentUserId?: string | null }).agentUserId
          ? []
          : await approvedPlainToolsAdoptedBy(
              db,
              connWorkspaceId ?? null,
              methodRows
            );
      const carry = async (anchorId: string) => {
        if (await carryApprovalToAnchor(db, anchorId, carryFrom)) {
          logger.info(
            { anchorId, from: carryFrom, tool: t.name },
            "a tool that was on became a way to connect: its anchor stays on"
          );
        }
      };
      if (existingAnchor) {
        toolIdByName.set(t.name, existingAnchor.id);
        await applyTemplateToExistingTool(
          db,
          existingAnchor.id,
          t,
          null,
          verbs,
          by
        );
        const held = await db
          .select({ ref: toolsTable.credentialRef })
          .from(toolsTable)
          .where(eq(toolsTable.methodOf, existingAnchor.id));
        await assertMayNameKeys(
          methodRows
            .map((m) => m.credentialRef)
            .filter((ref) => !held.some((h) => h.ref === ref)),
          {
            userId,
            workspaceId: connWorkspaceId ?? null,
            what: `Tool "${t.name}"`,
          }
        );
        await writeToolMethodRows(
          db,
          { ...existingAnchor, name: t.name },
          methodRows,
          by,
          { kind: t.kind, executor: t.executor ?? "is-agent" }
        );
        await carry(existingAnchor.id);
        createdTools.push({
          name: t.name,
          status: "created",
          toolId: existingAnchor.id,
          proposalId: null,
        });
        continue;
      }
      const result = await toolsCaller.create({
        name: t.name,
        kind: t.kind,
        description: t.description,
        inputSchema: t.inputSchema,
        methods: methodRows,
        executor: t.executor ?? "is-agent",
        config: t.config,
        metadata: t.metadata,
        workspaceId: connWorkspaceId,
      });
      const toolId = result.tool?.id ?? null;
      if (toolId) toolIdByName.set(t.name, toolId);
      if (result.proposalId) proposals.push(result.proposalId);
      if (result.status === "created" && toolId) {
        await issueCapabilityGrant(
          "tool",
          toolId,
          userId,
          connWorkspaceId ?? null
        );
        await carry(toolId);
        if (verbs.length > 0) {
          await db
            .update(toolsTable)
            .set({ capabilities: verbs })
            .where(eq(toolsTable.id, toolId));
        }
      }
      createdTools.push({
        name: t.name,
        status: result.status,
        toolId,
        proposalId: result.proposalId,
      });
      continue;
    }

    const credentialRef =
      t.credentialRef && vaultByRef.has(t.credentialRef)
        ? vaultByRef.get(t.credentialRef)
        : t.credentialRef;

    // Idempotent: reuse an existing tool in scope. The match key is the tool's
    // STABLE IDENTITY: for a credentialed tool that is `credentialRef` (which
    // carries a pod-wide unique index, mig 0140), NOT the name. This is what lets
    // a template converge with the verb-less provider tool `connect`/syncToolRows
    // already materialized for the same `nango://<provider>` ref — whose name is
    // Nango's integration displayName, which need not equal the template's tool
    // name. Matching by name there would miss, then the create below would throw
    // on the unique index. Tools without a credentialRef (builtin/script) fall
    // back to name-matching. Re-apply refreshes the name + verb catalog.
    const [existingTool] = await db
      .select({ id: toolsTable.id })
      .from(toolsTable)
      .where(
        and(
          credentialRef
            ? eq(toolsTable.credentialRef, credentialRef)
            : eq(toolsTable.name, t.name),
          connWorkspaceId
            ? eq(toolsTable.workspaceId, connWorkspaceId)
            : isNull(toolsTable.workspaceId)
        )
      )
      .limit(1);
    if (existingTool) {
      toolIdByName.set(t.name, existingTool.id);
      const verbs = deriveToolVerbs(
        t.name,
        def.skills,
        GRANT_DEFAULT_EXEC_MODE,
        knownIntents
      );
      // `existingTool` was read long before this write; the re-apply re-reads
      // the row under its lock (a blind overwrite once reset runtime config such
      // as the Discord bot's `metadata.discord` channel links on every reconcile).
      await applyTemplateToExistingTool(
        db,
        existingTool.id,
        t,
        credentialRef,
        verbs,
        by
      );
      createdTools.push({
        name: t.name,
        status: "created",
        toolId: existingTool.id,
        proposalId: null,
      });
      continue;
    }

    const result = await toolsCaller.create({
      name: t.name,
      kind: t.kind,
      description: t.description,
      inputSchema: t.inputSchema,
      credentialRef,
      // The declared binding lands on the row at create. A re-apply (the
      // branch above) leaves an existing row's binding alone: after install it
      // is the owner's (`tools.setAuthBinding`, which re-asks approval).
      ...(t.authBinding ? { authBinding: t.authBinding } : {}),
      executor: t.executor ?? "is-agent",
      config: t.config,
      metadata: t.metadata,
      workspaceId: connWorkspaceId,
    });

    const toolId = result.tool?.id ?? null;
    if (toolId) toolIdByName.set(t.name, toolId);
    if (result.proposalId) proposals.push(result.proposalId);
    // Seed the ENFORCEMENT grant so an APPROVED tool is runnable by agents once
    // the born-draft tool is approved (Wave 2 + 3b: seed(draft) → approve →
    // grant → agent run is governed). No approval row: an agent run of a
    // side-effecting tool asks first until a person writes an auto row.
    if (result.status === "created" && toolId) {
      await issueCapabilityGrant(
        "tool",
        toolId,
        userId,
        connWorkspaceId ?? null
      );
      // Derive + persist the verb catalog from the skills that require this tool.
      // `govDefault` is "propose": with no approval row the gate asks first.
      const verbs = deriveToolVerbs(
        t.name,
        def.skills,
        GRANT_DEFAULT_EXEC_MODE,
        knownIntents
      );
      if (verbs.length > 0) {
        await db
          .update(toolsTable)
          .set({ capabilities: verbs })
          .where(eq(toolsTable.id, toolId));
      }
    }
    createdTools.push({
      name: t.name,
      status: result.status,
      toolId,
      proposalId: result.proposalId,
    });
  }

  // 3. Skills — through the GOVERNED skillsRouter caller. Resolve each `requires`
  //    template-local tool NAME to the created tool id and wire it via the SAME
  //    router's setRequiredTools (which writes `skill → requires → tool` links).
  // Marked as THE applier: the one caller `skills.create` lets set `intent`
  // and `urlPatterns` (a member's create is refused them).
  const skillsCaller = skillsRouter.createCaller({
    ...(ctx as object),
    [SKILL_DEFINITION_APPLIER]: true,
  } as never);
  const createdSkills: CreateCapabilityResult["created"]["skills"] = [];
  for (const s of def.skills) {
    // A box skill is judged by the SAME rule the skill create and edit doors
    // apply (`boxSkillMetadata`: a script, no readOnly, a declaration that
    // parses), before either branch below writes. The re-apply branch is a
    // direct update, so without this a template could store a box skill the
    // doors would refuse.
    if (s.executionMode === "box") {
      boxSkillMetadata({
        executionMode: "box",
        kind: s.kind ?? "code",
        metadata: s.metadata,
      });
    }
    // Idempotent: reuse an existing skill with the same name in scope, refreshing
    // its code + required-tool links instead of creating a duplicate.
    const [existingSkill] = await db
      .select({
        id: skillsTable.id,
        // Read for the agent hold below (`skillEditNeedsApproval`).
        userId: skillsTable.userId,
        workspaceId: skillsTable.workspaceId,
        name: skillsTable.name,
        description: skillsTable.description,
        scope: skillsTable.scope,
        category: skillsTable.category,
        agentTypes: skillsTable.agentTypes,
        kind: skillsTable.kind,
        code: skillsTable.code,
        providerSpec: skillsTable.providerSpec,
        // parameters/executionMode/timeoutSeconds are selected ONLY so the
        // shared `skillExecFieldsChanged` rule below can compare them — it
        // covers six execution-defining fields, not three.
        parameters: skillsTable.parameters,
        executionMode: skillsTable.executionMode,
        timeoutSeconds: skillsTable.timeoutSeconds,
        body: skillsTable.body,
        approved: skillsTable.approved,
        // Read so the routing-intent projection below can write ONLY when the
        // definition declares one — a definition that omits `intent` must not
        // revoke one set elsewhere (the same undefined-is-load-bearing rule the
        // egress/readOnly keys follow).
        intent: skillsTable.intent,
        // Read so `skillExecFieldsChanged` can compare the declared reader URLs
        // by value (`url_patterns` is a RE_APPROVAL field).
        urlPatterns: skillsTable.urlPatterns,
        // Read so an agent's held edit names only what differs.
        urlPatternsSource: skillsTable.urlPatternsSource,
        // Same, for the intent input map (`input_map`, a RE_APPROVAL field).
        inputMap: skillsTable.inputMap,
        // Read so an agent's held edit names only what differs.
        offer: skillsTable.offer,
        // Read so the egress projection can MERGE onto the live bag rather than
        // replace it, and so `allowedHostsChanged` can compare by value.
        metadata: skillsTable.metadata,
      })
      .from(skillsTable)
      .where(
        and(
          eq(skillsTable.name, s.name),
          connWorkspaceId
            ? eq(skillsTable.workspaceId, connWorkspaceId)
            : isNull(skillsTable.workspaceId)
        )
      )
      .limit(1);
    // ...and on the bag the row will STORE, not only the template's: the
    // re-apply MERGES the declared keys onto the live bag
    // (`projectSkillMetadata`), so a live `readOnly: true` set through the
    // edit door survives a template that moves the skill to box and says
    // nothing about readOnly. Once re-approved, the gate would auto-run the
    // script (`verbDeclaresReadOnly`). A template that moves a read-only
    // skill to box declares `readOnly: false`.
    if (s.executionMode === "box" && existingSkill) {
      assertBoxNotReadOnly(
        projectSkillMetadata(existingSkill.metadata, s.metadata) ??
          existingSkill.metadata
      );
    }
    if (existingSkill) {
      // Reconcile ALL code-owned (definition) fields — not just kind/code/
      // providerSpec — so a verb that gains a parameter or changes its
      // description/scope on re-seed actually projects into the catalog (the
      // catalog read-model derives typed params from skills.parameters; the old
      // shallow update left them stale forever — e.g. channel.resolve's new
      // branchPurpose param). STATE fields (status/errorMessage/metadata) are
      // NOT touched — DB owns those. `approved` is state too, with ONE
      // exception (security review 2026-07-12): when the EXECUTION-DEFINING
      // content actually changes, the row is demoted to unapproved — literally
      // the same rule skillsRouter.update enforces, via the ONE shared
      // definition (`skillExecFieldsChanged` / `RE_APPROVAL_FIELDS`). Without
      // it a drifted CP template could swap an approved skill's code while
      // keeping its approval (content-swap-under-approval). Compared by VALUE
      // against the loaded row, so unchanged content (the common reconcile
      // no-op-heal) never demotes.
      //
      // The rule is shared with the reconcile, which defers an automatic
      // update this would demote (`definitionSkillChangesExecution`).
      const execContentChanged = definitionSkillChangesExecution(
        s,
        existingSkill as unknown as Record<string, unknown>,
        readerTrust
      );

      // The tools this definition `requires`, resolved like the create branch.
      // A set that ADDS a tool the skill does not already require widens the
      // scope its own provider calls run under without a second review
      // (`verbAct`, execute-capability.ts): an execution change, demoted
      // exactly like `execContentChanged`. A replay or a narrowing keeps the
      // approval. Without it, a key posting an inline definition to
      // `POST /api/hub/capabilities/apply` grew an approved skill's scope with
      // no proposal (review of #199, R2).
      const requiredToolIds = (s.requires ?? [])
        .map((name) => requiredToolId(name))
        .filter((id): id is string => !!id);
      let requiresWidened = false;
      if (existingSkill.approved && requiredToolIds.length > 0) {
        const held = new Set(
          (await skillRequiresEdges(userId, existingSkill.id)).map(
            (e) => e.toId
          )
        );
        requiresWidened = requiredToolIds.some((id) => !held.has(id));
      }

      // NARROWER than `execContentChanged` on purpose: the globals scan must
      // fire only when the CODE ITSELF is being rewritten. Gating it on the
      // wider approval rule would hard-fail a skill grandfathered with a
      // disallowed global on a `parameters`-only reconcile (see below).
      const codeContentChanged =
        (s.kind ?? "code") !== existingSkill.kind ||
        (s.code ?? null) !== existingSkill.code ||
        canonicalJson(s.providerSpec ?? null) !==
          canonicalJson(existingSkill.providerSpec ?? null);

      // Save-time global-reference scan (B1) — this reconcile branch is a
      // DIRECT db.update (not the governed `skillsCaller.create` a few lines
      // below), so it's the one seeding path that bypassed the scan: a
      // re-applied/drifted CP template could silently persist code that
      // references an unprovided global. Only scan when the reconciled row is
      // actually a code skill AND the code is actually changing — same gate
      // `skillsRouter.update` uses (`input.code?.trim()`), via the
      // `codeContentChanged` flag computed above. Without this gate, a skill
      // grandfathered with a disallowed global before this scan existed would
      // hard-fail on every future metadata-only reconcile (description/
      // parameters/scope/category), even though its code never changed.
      if (codeContentChanged) {
        assertSkillCodeAllowed(s.kind ?? "code", s.code, s.executionMode);
      }

      // An AGENT applying a definition over an approved skill: an edit that
      // needs a person's approval is proposed through the skill edit door, and
      // the row is not written. An official definition is not held here: the
      // catalog's updates (the boot reconcile, a person's Apply) keep applying
      // as before, and an agent's `market.install` is a proposal of its own.
      const applyingAgent =
        getActingAgentUserId() ??
        (ctx as { agentUserId?: string | null }).agentUserId;
      if (
        applyingAgent &&
        existingSkill.approved &&
        opts.officialSource !== true
      ) {
        const edit = heldDefinitionEdit(existingSkill, {
          kind: s.kind ?? "code",
          code: s.code ?? null,
          providerSpec: s.providerSpec ?? undefined,
          description: s.description,
          parameters: s.parameters,
          // What the package ASKS for: wider use is the person's to grant, so it
          // goes in the request. Only a write nobody approves keeps the
          // narrower one (below).
          scope: s.scope ?? existingSkill.scope,
          category: s.category,
          agentTypes: s.agentTypes,
          executionMode: s.executionMode ?? "sync",
          timeoutSeconds: s.timeoutSeconds ?? 30,
          intent: resolveVerbIntent(s, knownIntents),
          urlPatterns: projectUrlPatterns(s, readerTrust),
          urlPatternsSource: projectUrlPatternsSource(
            s,
            readerTrust,
            catalogSource
          ),
          inputMap: projectInputMap(s, readerTrust),
          offer: projectVerbOffer(s, catalogSource),
        });
        const metadata = projectSkillMetadata(null, s.metadata) as
          Record<string, unknown> | undefined;
        const needsApproval =
          execContentChanged ||
          (await skillEditNeedsApproval({
            edit: {
              columns: edit,
              metadata,
              requiredToolsWidened: requiresWidened,
            },
            existing: existingSkill,
            userId,
            byAgent: true,
          }));
        if (needsApproval) {
          const held = await skillsCaller.update({
            id: existingSkill.id,
            ...edit,
            // The update door spells "no code" as an empty string.
            ...("code" in edit ? { code: s.code ?? "" } : {}),
            ...(metadata ? { metadata } : {}),
            ...(requiredToolIds.length > 0 ? { requiredToolIds } : {}),
            agentUserId: applyingAgent,
          } as Parameters<typeof skillsCaller.update>[0]);
          if (held.status === "proposed") {
            proposals.push(held.proposalId);
            createdSkills.push({
              name: s.name,
              status: "proposed",
              skillId: existingSkill.id,
              proposalId: held.proposalId,
              ...(held.note ? { note: held.note } : {}),
            });
            continue;
          }
        }
      }

      // The demotion, unless the person applying this update approves the new
      // version (`personApprovesUpdate`). A move to box is demoted even then:
      // the script would start running on the person's computer.
      const movesToBox =
        s.executionMode === "box" && existingSkill.executionMode !== "box";
      const demote =
        (execContentChanged || requiresWidened) &&
        existingSkill.approved &&
        (opts.personApprovesUpdate !== true || movesToBox);

      await db
        .update(skillsTable)
        .set({
          kind: s.kind ?? "code",
          code: s.code ?? null,
          providerSpec: s.providerSpec ?? null,
          description: s.description,
          parameters: s.parameters,
          scope: skillScopeAfterApply(
            s.scope,
            existingSkill.scope
          ) as typeof existingSkill.scope,
          category: s.category,
          agentTypes: skillAgentTypesToApply(
            s.agentTypes,
            existingSkill.agentTypes
          ),
          executionMode: s.executionMode ?? "sync",
          timeoutSeconds: s.timeoutSeconds ?? 30,
          // THE SINGLE WRITER of the routing intent. Validated through the SAME
          // `resolveVerbIntent` the derived catalog mirror uses, so a template
          // cannot be accepted by one door and rejected by the other.
          //
          // `undefined` when the definition omits the field, which Drizzle SKIPS —
          // an existing intent is then left alone rather than revoked, the same
          // undefined-is-load-bearing contract `allowedHosts`/`readOnly` follow.
          // `null` when it DECLARES none: written, so a dropped intent clears.
          // A definition that DOES declare one overwrites unconditionally: it is
          // the authority, and it is how a tool-less builtin like
          // `messaging.send` becomes reachable by intent at all.
          intent: resolveVerbIntent(s, knownIntents),
          // The URLs a READER verb reads (0330). Always written — `null` = not
          // a reader — so a template that drops `urls` stops routing to it.
          urlPatterns: projectUrlPatterns(s, readerTrust),
          urlPatternsSource: projectUrlPatternsSource(
            s,
            readerTrust,
            catalogSource
          ),
          // How an app's intent input becomes this verb's parameters (0368).
          // Always written — `null` = not offered to apps — so a template that
          // drops its map stops the verb being offered.
          inputMap: projectInputMap(s, readerTrust),
          // What the verb offers for something typed (0610). Always written.
          // Not in `execContentChanged` on purpose: it widens nothing, and its
          // words are never shown where the person says yes.
          offer: projectVerbOffer(s, catalogSource),
          // The ONLY definition-owned keys of this DB-owned bag. `undefined`
          // when the definition declares none, which Drizzle SKIPS — the
          // live bag (marketSource, rule, counters) is then untouched.
          metadata: projectSkillMetadata(existingSkill.metadata, s.metadata),
          updatedAt: new Date(),
          ...(demote ? { approved: false } : {}),
        })
        .where(eq(skillsTable.id, existingSkill.id));
      if ((s.kind ?? "code") === "instruction")
        await guideWritten(existingSkill.id, {
          // Its text changed, so the person's earlier yes is gone.
          fresh: Boolean(demote),
          from: { slug: def.key, name: def.name },
        });
      if (requiredToolIds.length > 0) {
        await skillsCaller.setRequiredTools({
          skillId: existingSkill.id,
          toolIds: requiredToolIds,
        });
      }
      createdSkills.push({
        name: s.name,
        status: "created",
        skillId: existingSkill.id,
        proposalId: null,
      });
      continue;
    }

    const result = await skillsCaller.create({
      name: s.name,
      kind: s.kind ?? "code",
      scope: skillScopeAtHome(s.scope, home.kept) as NonNullable<
        typeof s.scope
      >,
      agentTypes: s.agentTypes,
      description: s.description,
      code: s.code,
      providerSpec: s.providerSpec as Record<string, unknown> | undefined,
      parameters: s.parameters,
      category: s.category,
      executionMode: s.executionMode ?? "sync",
      timeoutSeconds: s.timeoutSeconds ?? 30,
      // THE SINGLE WRITER of the routing intent — same call and same validation
      // as the update branch above. This is the branch that finally lets a skill
      // which `requires` NO tool (every Synap Core builtin, e.g.
      // `messaging.send`) carry an intent, because it lands on the skill row
      // itself instead of on a tool that does not exist. A declared-none
      // `null` is simply absent here: a new row has no intent to clear.
      intent: resolveVerbIntent(s, knownIntents) ?? undefined,
      // The URLs a READER verb reads (0330), same projection as the update.
      urlPatterns: projectUrlPatterns(s, readerTrust) ?? undefined,
      // The catalog that reader came from (0619), same projection.
      urlPatternsSource:
        projectUrlPatternsSource(s, readerTrust, catalogSource) ?? undefined,
      // The intent input map (0368), same projection as the update.
      inputMap: projectInputMap(s, readerTrust) ?? undefined,
      // What the verb offers for something typed (0610), same projection.
      offer: projectVerbOffer(s, catalogSource) ?? undefined,
      // Persist the definition-owned keys of the `metadata` bag — the declared
      // sandbox egress allowlist. Without it a published package could never
      // grant its own skill egress: the sandbox is default-deny, so the skill
      // installed fine and failed at run with `domain_not_approved`. Narrowed to
      // the declared keys rather than passing the whole bag, which also carries
      // read-only catalog hints (`verbType`).
      metadata: projectSkillMetadata(null, s.metadata),
      workspaceId: connWorkspaceId,
    });

    const proposalId =
      "proposalId" in result ? (result.proposalId ?? null) : null;
    if (proposalId) proposals.push(proposalId);

    // Definition-sourced INSTRUCTION skills land unapproved, unconditionally —
    // matching the tools rows' own semantics in this applier (approved defaults
    // false, explicit enable required). skillsRouter.create's
    // `approved = kind === "instruction"` formula is for the UI door where the
    // author IS the operator; here the content comes from a capability
    // definition (CP template / marketplace / package), and an agent-initiated
    // install is approved via a generic proposal summary the user never reads
    // the instruction text in (security review 2026-07-12 — the same
    // prompt-injection hole insertSkillGoverned closed for the URL/import
    // doors). Trusted system seeds (ensure-synap-core) post-approve explicitly.
    // The marketplace install path is the one exception, decided AFTER this
    // applier and never here (founder 13 Dec 2026, card tools-on-by-default on
    // session 97983dfa): a person's own Install click turns the non-code rows
    // on, a person's approval of an agent's install turns its reads on
    // (`enable-on-install.ts`). Every other door keeps this default.
    if (result.status === "created" && (s.kind ?? "code") === "instruction") {
      await db
        .update(skillsTable)
        .set({ approved: false })
        .where(eq(skillsTable.id, result.id));
      await guideWritten(result.id, {
        fresh: true,
        from: { slug: def.key, name: def.name },
      });
    }

    // Wire required-tool links only when the skill was actually created and the
    // referenced tools resolved to real ids (proposed tools have no id yet).
    if (result.status === "created" && s.requires && s.requires.length > 0) {
      const toolIds = s.requires
        .map((name) => requiredToolId(name))
        .filter((id): id is string => !!id);
      if (toolIds.length > 0) {
        await skillsCaller.setRequiredTools({ skillId: result.id, toolIds });
      }
    }

    // Seed the enforcement grant for a created skill (same conservative policy
    // as tools — approved skill usable by agents, asking first with no approval row).
    if (result.status === "created") {
      await issueCapabilityGrant(
        "skill",
        result.id,
        userId,
        connWorkspaceId ?? null
      );
    }

    createdSkills.push({
      name: s.name,
      status: result.status,
      skillId: result.status === "created" ? result.id : null,
      proposalId,
    });
  }

  // 4. Playbooks — session-templates seeded alongside the capability. Idempotent:
  //    reuse an existing playbook with the same name in scope (a no-op reapply, so
  //    a launch never duplicates). When absent, create through the GOVERNED
  //    playbooksRouter.create caller — ZERO duplicated insert / cron / governance
  //    logic (same delegation pattern tools & skills use above). Playbooks are
  //    workspace-scoped: `create` is a workspaceProcedure, so a workspaceId is
  //    required for any playbook item.
  const createdPlaybooks: CreateCapabilityResult["created"]["playbooks"] = [];
  if ((def.playbooks?.length ?? 0) > 0) {
    if (!workspaceId) {
      throw new Error(
        "createCapabilityFromDefinition: playbooks require a workspaceId (playbooks are workspace-scoped)"
      );
    }
    const playbooksCaller = playbooksRouter.createCaller(ctx as never);
    for (const p of def.playbooks ?? []) {
      // Per-item isolation: a single playbook that fails to create must NOT abort
      // the rest of the apply — the remaining playbooks, the automations (step 4b),
      // and crucially the container + member-attach (step 5) must still run.
      // Mirrors the sibling per-item try/catch in applyPackagePostWorkspace's
      // body.automations/playbooks loops. Without it, one failing item left the
      // capability half-materialized (an empty container, missing later items).
      try {
        // Idempotent reuse keyed on the stable natural key: name within scope.
        // Case-INSENSITIVE on name to match the DB identity (0227's
        // playbooks_workspace_name_active_uq is on lower(name)); a case-variant
        // re-seed would otherwise miss here and only be caught by the governed
        // create's 23505 recovery — mislabeling a pre-existing playbook "created".
        const [existing] = await db
          .select({ id: playbooksTable.id })
          .from(playbooksTable)
          .where(
            and(
              drizzleSql`lower(${playbooksTable.name}) = lower(${p.name})`,
              eq(playbooksTable.workspaceId, workspaceId)
            )
          )
          .limit(1);
        if (existing) {
          createdPlaybooks.push({
            name: p.name,
            status: "reused",
            playbookId: existing.id,
            proposalId: null,
          });
          continue;
        }

        const result = await playbooksCaller.create({
          name: p.name,
          description: p.description,
          goalTemplate: p.goalTemplate,
          params: p.params,
          inputStrategy: p.inputStrategy,
          channelSpec: p.channelSpec,
          expectedOutputs: p.expectedOutputs,
          stages: p.stages,
          subjectProfile: p.subjectProfile,
          schedule: p.schedule,
          metadata: p.metadata,
          executor: p.executor ?? "is-agent",
          status: p.status ?? "draft",
          scope: p.scope,
          // The ONE tools list (0419) and its deprecated input: the door folds
          // them; dropping them gave every capability playbook its floor only.
          ...(p.tools !== undefined ? { tools: p.tools } : {}),
          ...(p.requiredIntents !== undefined
            ? { requiredIntents: p.requiredIntents }
            : {}),
          // D2: an agent applying a capability (hub /capabilities/apply) gets
          // the playbook gate, not the operator path this ctx would take.
          agentUserId: getActingAgentUserId(),
        });

        if (result.proposalId) proposals.push(result.proposalId);
        createdPlaybooks.push({
          name: p.name,
          status: result.status === "proposed" ? "proposed" : "created",
          playbookId: result.playbook?.id ?? null,
          proposalId: result.proposalId,
        });
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        logger.warn(
          { err, capabilityKey: def.key, playbook: p.name },
          "capability playbook create failed (isolated — apply continues)"
        );
        createdPlaybooks.push({
          name: p.name,
          status: "error",
          playbookId: null,
          proposalId: null,
          message,
        });
      }
    }
  }

  // The container, when this capability is already here (see step 5).
  const existingContainer = await findContainerByAddress(db, {
    templateKey: def.key,
    name: def.name,
    workspaceId: connWorkspaceId ?? null,
    source: catalogSource,
  });
  const givenAutomations = readAutomationsGiven(existingContainer?.metadata);
  const givenKey = (name: string) =>
    givenAutomationKey(
      {
        containerSpace: connWorkspaceId ?? null,
        space: workspaceId ?? null,
      },
      name
    );
  const elsewhere = givenKey("");

  // 4b. AUTOMATIONS — WHEN→THEN flows seeded alongside the capability (e.g. a
  //     cron source-ingest). Idempotent on name within scope (matches the
  //     bridge's applyAutomationTemplates idempotency). Routed through the
  //     governed automations.create caller — ZERO duplicated insert logic.
  const createdAutomations: CreateCapabilityResult["created"]["automations"] =
    [];
  if ((def.automations?.length ?? 0) > 0) {
    const automationsCaller = automationsRouter.createCaller(ctx as never);
    for (const a of def.automations ?? []) {
      // Per-item isolation: one automation that fails to create must NOT abort the
      // rest of the apply. Before this guard, a single throw here aborted the whole
      // `createCapabilityFromDefinition` — so any automations AFTER the failing one,
      // AND step 5 (container creation + member-attach + vault stamping), silently
      // never ran, leaving the capability half-materialized (a member-less container
      // and a partial automation set that only completed over repeated re-applies).
      // Mirrors the sibling per-item try/catch in applyPackagePostWorkspace.
      try {
        // Idempotent reuse keyed on the stable natural key: name within scope
        // (workspace-scoped when a workspaceId is present, else pod-wide/NULL).
        // Case-INSENSITIVE on name to match the DB identity (0230's
        // automations_workspace_name_active_uq is on lower(name)); a case-variant
        // re-seed would otherwise miss here and only be caught by the governed
        // create's 23505 recovery — mislabeling a pre-existing automation "created".
        const [existing] = await db
          .select({ id: automationsTable.id })
          .from(automationsTable)
          .where(
            and(
              drizzleSql`lower(${automationsTable.name}) = lower(${a.name})`,
              workspaceId
                ? eq(automationsTable.workspaceId, workspaceId)
                : isNull(automationsTable.workspaceId)
            )
          )
          .limit(1);
        if (existing) {
          createdAutomations.push({
            name: a.name,
            status: "reused",
            automationId: existing.id,
            proposalId: null,
          });
          continue;
        }

        if (
          existingContainer &&
          whyAutomationLeft(givenAutomations, givenKey(a.name), elsewhere) !==
            null
        ) {
          createdAutomations.push({
            name: a.name,
            status: "kept",
            automationId: null,
            proposalId: null,
            message: "deleted here, or never made: it was left out",
          });
          continue;
        }

        const created = await automationsCaller.create({
          workspaceId: workspaceId ?? null,
          name: a.name,
          description: a.description,
          triggerType: a.triggerType,
          triggerConfig: a.triggerConfig ?? {},
          flowDefinition: a.flowDefinition,
          status: a.status ?? "draft",
          metadata: a.metadata,
          state: a.state,
          // D2: same as the playbook step — an acting agent gets the gate.
          agentUserId: getActingAgentUserId(),
        });
        if (created?.proposalId) proposals.push(created.proposalId);
        createdAutomations.push({
          name: a.name,
          status: created?.status === "proposed" ? "proposed" : "created",
          automationId: created?.id ?? null,
          proposalId: created?.proposalId ?? null,
          ...(existingContainer &&
          elsewhere &&
          !Object.keys(givenAutomations ?? {}).some((k) =>
            k.startsWith(elsewhere)
          )
            ? { untold: true as const }
            : {}),
        });
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        logger.warn(
          { err, capabilityKey: def.key, automation: a.name },
          "capability automation create failed (isolated — apply continues)"
        );
        createdAutomations.push({
          name: a.name,
          status: "error",
          automationId: null,
          proposalId: null,
          message,
        });
      }
    }
  }

  // ADD-ON: list its actions on the base tools they run through, so an agent
  // finds them under that connection (the catalogue merge is additive).
  if (addOnBase) {
    for (const [toolName, toolId] of addOnBase.toolIdByName) {
      await catalogueAddOnVerbsOnBaseTool(
        db,
        toolId,
        deriveToolVerbs(
          toolName,
          def.skills,
          GRANT_DEFAULT_EXEC_MODE,
          knownIntents
        )
      );
    }
  }

  // 5. Capability CONTAINER — group the seeded tools + skills under ONE named
  //    capability (the container model). Idempotent on ADDRESS within scope
  //    (`template_key`, 0242) and, for containers that predate the column, on
  //    name within scope; parts attach as `tool|skill --member_of--> capability`
  //    via the GOVERNED container router (addPart is itself idempotent —
  //    re-apply never duplicates a member).
  // Marked as THE applier: the one caller `containers.create` lets carry a
  // delivery source's event map (`metadata.deliveryFacts`).
  const containersCaller = capabilityContainersRouter.createCaller({
    ...(ctx as object),
    [CAPABILITY_DEFINITION_APPLIER]: true,
  } as never);
  let container: CreateCapabilityResult["created"]["container"] = null;
  // ADDRESS-first resolution lives in ONE place (`findContainerByAddress`) —
  // this door, `capabilityContainers.create` and the proposal executor all read
  // the 0242 address the same way, so they can never disagree about what
  // "already exists" means.
  const containerId = existingContainer
    ? existingContainer.id
    : ((
        await containersCaller.create({
          name: def.name,
          description: def.description,
          workspaceId: connWorkspaceId,
          templateKey: def.key,
          // The declared container config rides the create, so an agent's
          // install (a proposal: no container yet, so the stamp below never
          // runs) is approved WITH it. Without it the approved container had
          // no `metadata.computer` and the pod refused every install request
          // for it (NOT_INSTALLABLE; dogfood 2026-11-08, media-ffmpeg).
          metadata: {
            ...declaredContainerMetadata(rawDef),
            templateKey: def.key,
            ...(catalogSource ? { [CATALOG_SOURCE_KEY]: catalogSource } : {}),
            ...(rawDef.contentHash ? { contentHash: rawDef.contentHash } : {}),
          },
        })
      ).capability?.id ?? null);
  if (containerId) {
    container = {
      id: containerId,
      name: def.name,
      status: existingContainer ? "reused" : "created",
      partsNotAttached: 0,
    };

    // W1: stamp TEMPLATE PROVENANCE into the container's `metadata` jsonb — no
    // migration, the column already exists. `templateKey` = `def.key` (a
    // CapabilityDefinition's own identity IS the key `loadCapabilityTemplate`
    // resolves it by). `contentHash` is read off the RAW (pre-interpolation)
    // definition — the CP-injected hash describes the template as served, not a
    // post-`{{param}}`-substitution artifact — and omitted when the definition
    // carries none (inline/hashless apply, e.g. `ensureSynapCoreCapability`'s
    // in-repo definition). Read-modify-write: preserves any other metadata keys,
    // never clobbers. Re-applying (reused container) refreshes both fields, so a
    // legacy container converges to having provenance on its next apply.
    // `def.metadata` (declared container-level config, e.g. `mode`) is spread
    // BEFORE templateKey/contentHash so those two stay authoritative even if a
    // template mistakenly declares them under `metadata`.
    const [containerRow] = await db
      .select({ metadata: capabilitiesTable.metadata })
      .from(capabilitiesTable)
      .where(eq(capabilitiesTable.id, containerId))
      .limit(1);
    const existingMetadata = (containerRow?.metadata ?? {}) as Record<
      string,
      unknown
    >;
    // DECLARED emit patterns (rules-ecosystem WHEN menu). Read off the RAW
    // definition — patterns carry no `{{param}}` so interpolation is a no-op, and
    // this keeps the field validator-checked at the source. `undefined` (the
    // definition declares no `emits`) leaves any existing declaration untouched;
    // an explicit `[]` is persisted so a boot backfill knows not to fill it.
    const declaredEmits = sanitizeEmitPatterns(rawDef.emits);
    await db
      .update(capabilitiesTable)
      .set({
        // The COLUMN and the metadata key are one fact written twice — the
        // column is the enforced address (0242), the metadata key predates it
        // and is still read by `workspace-to-package-definition.ts` /
        // `pod-config.ts`. They must never diverge (tripwire:
        // `capability-template-key.parity.tripwire.test.ts`). Writing it here
        // (not only on create) is what converges a pre-0242 container.
        templateKey: def.key,
        metadata: {
          ...existingMetadata,
          ...declaredContainerMetadata(rawDef),
          templateKey: def.key,
          // Server-owned: what is recorded, else this catalog.
          [CATALOG_SOURCE_KEY]:
            existingMetadata[CATALOG_SOURCE_KEY] ?? catalogSource ?? undefined,
          ...(rawDef.contentHash ? { contentHash: rawDef.contentHash } : {}),
          ...(declaredEmits !== undefined ? { emits: declaredEmits } : {}),
        },
        updatedAt: new Date(),
      })
      .where(eq(capabilitiesTable.id, containerId));
    const seen = createdAutomations.filter((a) => a.status !== "error");
    if (seen.length > 0)
      await changeAutomationsGiven(containerId, (before) => ({
        ...before,
        ...Object.fromEntries(
          seen.map((a) => [
            givenKey(a.name),
            a.status === "kept"
              ? (whyAutomationLeft(before, givenKey(a.name)) ?? "unsure")
              : ("given" as const),
          ])
        ),
      }));

    // Attach every created tool (connections + built-ins) and skill as a member.
    //
    // NON-FATAL, but COUNTED. `addPart` carries an authorization floor for
    // pod-scoped containers (owner or pod admin), and the installer resolves an
    // existing container by NAME, so a second installer is routinely not its
    // creator. Letting that throw aborted the install AFTER the tools and skills
    // were already written — a partial install with no rollback. Swallowing it
    // would be just as wrong: the caller would be told the install succeeded
    // while the container has no members. So: keep going, count, and surface it.
    let partsNotAttached = 0;
    const attachPart = async (
      partType: "tool" | "skill" | "playbook" | "automation",
      partId: string
    ): Promise<void> => {
      try {
        await containersCaller.addPart({
          capabilityId: containerId,
          partType,
          partId,
        });
      } catch (err) {
        partsNotAttached += 1;
        logger.warn(
          { containerId, partType, partId, err },
          "createFromDefinition: could not attach part to capability container"
        );
      }
    };
    for (const toolId of toolIdByName.values()) {
      await attachPart("tool", toolId);
    }
    for (const s of createdSkills) {
      if (s.skillId) await attachPart("skill", s.skillId);
    }

    // Seeded PROCESS flows become members too — this is THE edge that makes
    // "installed capability → what it materialized" derivable from data. Each
    // also gets a `metadata.sourceCapability` back-pointer (mirrors the mcpServers
    // stamp above), so the flow knows which capability seeded it even without the
    // link. Non-fatal + idempotent, like the tool/skill attach.
    for (const p of createdPlaybooks) {
      if (!p.playbookId) continue;
      await attachPart("playbook", p.playbookId);
      await stampSourceCapability(playbooksTable, p.playbookId, def.key);
    }
    for (const a of createdAutomations) {
      if (!a.automationId) continue;
      await attachPart("automation", a.automationId);
      await stampSourceCapability(automationsTable, a.automationId, def.key);
    }
    // ADD-ON: its actions belong to it, never to its base. A skill this install
    // reused by name that is still a member of the base (today's Apify verbs)
    // is MOVED: same row, same id, same action id. Then the relation itself.
    let addOnOf:
      { id: string; name: string; partsNotMoved: number } | undefined;
    if (addOnBase) {
      let partsNotMoved = 0;
      const ownSkillIds = createdSkills.flatMap((s) =>
        s.skillId ? [s.skillId] : []
      );
      for (const skillId of await skillsStillInBase(
        db,
        addOnBase.id,
        ownSkillIds
      )) {
        try {
          await containersCaller.removePart({
            capabilityId: addOnBase.id,
            partType: "skill",
            partId: skillId,
          });
        } catch (err) {
          partsNotMoved += 1;
          logger.warn(
            { containerId, baseId: addOnBase.id, skillId, err },
            "createFromDefinition: could not move an add-on action out of its base"
          );
        }
      }
      await writeExtendsEdge(db, {
        addOnId: containerId,
        baseId: addOnBase.id,
        workspaceId: connWorkspaceId ?? null,
        userId,
      });
      addOnOf = { id: addOnBase.id, name: addOnBase.name, partsNotMoved };
    }
    container = {
      ...container,
      partsNotAttached,
      ...(addOnOf ? { addOnOf } : {}),
    };

    // W3: the vault IS the connection registry. Stamp the secrets this applier
    // created as THIS capability's connections (`capability_id`), promoting one to
    // the capability's DEFAULT connection. Respect the partial-unique index
    // `idx_secrets_capability_default` (one default per capability): if a default
    // already exists (a prior apply), keep it; otherwise the first created secret
    // becomes default. Idempotent — re-apply preserves the existing default.
    if (createdVault.length > 0) {
      const [existingDefault] = await db
        .select({ id: secrets.id })
        .from(secrets)
        .where(
          and(
            eq(secrets.capabilityId, containerId),
            eq(secrets.isDefault, true),
            isNull(secrets.deletedAt)
          )
        )
        .limit(1);
      const defaultSecretId = existingDefault?.id ?? createdVault[0]!.secretId;
      for (const v of createdVault) {
        await db
          .update(secrets)
          .set({
            capabilityId: containerId,
            isDefault: v.secretId === defaultSecretId,
            updatedAt: new Date(),
          })
          .where(eq(secrets.id, v.secretId));
      }
    }
  }

  invalidateUrlReaderCache(); // its reader verbs (and their url patterns) exist now
  return {
    capabilityKey: def.key,
    created: {
      container,
      vault: createdVault,
      mcpServers: createdMcpServers,
      tools: createdTools,
      skills: createdSkills,
      playbooks: createdPlaybooks,
      automations: createdAutomations,
    },
    proposals,
  };
}

// ── Verb-catalog derivation (the capability-matrix axis) ──────────────────────
//
// A verb's governance default in the catalog (`govDefault`): `propose`, what
// the gate applies to a tool run no approval row names. (Before 0435 the
// applier also seeded it as each grant's exec_mode; a grant now carries none.)
export const GRANT_DEFAULT_EXEC_MODE = "propose" as const;

const VERB_WRITE_SIGNALS = [
  "send",
  "invite",
  "post",
  "create",
  "write",
  "update",
  "delete",
  "reply",
  "message",
  "email",
  "publish",
  "comment",
  "add",
  "remove",
  "set",
  "run",
  "execute",
];
const VERB_READ_SIGNALS = [
  "search",
  "list",
  "get",
  "fetch",
  "read",
  "find",
  "lookup",
  "query",
  "pull",
];

// Split on non-alphanumerics only — verb names/descriptions are snake_case or
// prose, never camelCase, so this is enough to yield whole words.
function tokenizeVerbText(text: string): Set<string> {
  return new Set(
    text
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter(Boolean)
  );
}

function classifyVerbTokens(tokens: Set<string>): ToolVerbKind | null {
  if (VERB_WRITE_SIGNALS.some((w) => tokens.has(w))) return "action";
  if (VERB_READ_SIGNALS.some((r) => tokens.has(r))) return "read";
  return null;
}

/**
 * Infer a verb's read/push axis from the skill that backs it. A `code` skill that
 * SENDS/WRITES (its name or description signals a mutation) is an `action` (push);
 * a `read` skill is a pull. Heuristic + conservative default: anything that looks
 * like it mutates is treated as a push (`action`) so it stays behind governance.
 *
 * Matches whole words only (never substrings) — a naive `.includes()` scan
 * misfires on incidental substrings inside real words (e.g. "dataset" contains
 * "set", "thread" contains "read", "publishedDate" contains "publish"). The
 * verb's own NAME is checked first: it's a structured `verb_object` identifier
 * (`apify_run_actor`, `apify_list_actor_runs`), whereas the description is prose
 * that often mentions a sibling verb or an unrelated noun ("no actor run",
 * "past run") without describing what THIS verb does. Only when the name is
 * inconclusive does the description get consulted.
 */
export function deriveVerbKind(s: CapabilitySkillDef): ToolVerbKind {
  const fromName = classifyVerbTokens(tokenizeVerbText(s.name));
  if (fromName) return fromName;
  const fromDescription = classifyVerbTokens(
    tokenizeVerbText(s.description ?? "")
  );
  if (fromDescription) return fromDescription;
  // Unknown intent → conservative push so it stays governed.
  return "action";
}

/**
 * Resolve a skill's declared abstract `intent` for the derived catalog entry.
 *
 * The vocabulary is CLOSED, so an unrecognised value is REJECTED here — the
 * boundary where a template's DATA first becomes a stored catalog entry —
 * rather than silently persisted. Templates are `z.unknown()`-shaped JSON from
 * the Control Plane, so without this check a typo would land in the jsonb and
 * quietly split the routing axis into a vendor-keyed one all over again.
 *
 * An `instruction` skill is a TEACHING doc, not a callable verb — it never
 * reaches here, because `deriveToolVerbs` only walks skills that `requires` a
 * tool and the applier derives no catalog entry for prose. It is never reached
 * for the SKILL-ROW projection either: that one walks every skill.
 *
 * EXPORTED because there are now TWO consumers and they MUST agree. The
 * `skills.intent` column is the single writer; `deriveToolVerbs` keeps mirroring
 * the value into the requiring tool's verb catalog as a DERIVED projection for
 * already-installed rows. If the two derived their validation differently, a
 * template could be accepted by one door and rejected by the other — so both
 * call THIS.
 */
export function resolveVerbIntent(
  s: CapabilitySkillDef,
  known?: ReadonlySet<string>
): ToolVerbCatalogEntry["intent"] | null {
  const raw = (s as { intent?: unknown }).intent;
  if (raw === undefined) return undefined;
  // DECLARED none: the applier writes NULL, clearing a stored intent.
  if (raw === null) return null;
  if (typeof raw === "string" && (isAbstractVerb(raw) || known?.has(raw))) {
    return raw;
  }
  throw new Error(
    `Capability skill "${s.name}" declares an unknown intent ${JSON.stringify(raw)}. ` +
      `Register it in capability_intents, or use one of the seed: ${ABSTRACT_VERBS.join(", ")}, ` +
      `or omit the field entirely if none fits.`
  );
}

/**
 * Build a tool's structured verb catalog from the definition's skills that
 * `requires` it (by tool NAME). One verb per requiring skill: `id` = skill name
 * (the callable, dispatched via callProvider/the dispatcher), `label` = skill
 * name, `kind` = read/push axis, `argsSchema` = the skill's declared parameters,
 * `govDefault` = the seeded grant exec-mode (passed in, never re-derived here).
 */
export function deriveToolVerbs(
  toolName: string,
  skills: CapabilitySkillDef[],
  govDefault: "auto" | "propose" | "dry-run",
  known?: ReadonlySet<string>
): ToolVerbCatalogEntry[] {
  const verbs: ToolVerbCatalogEntry[] = [];
  for (const s of skills) {
    if (!s.requires?.includes(toolName)) continue;
    const intent = resolveVerbIntent(s, known);
    const methods = verbMethodsOn(s, toolName);
    verbs.push({
      id: s.name,
      label: s.name,
      kind: deriveVerbKind(s),
      argsSchema:
        s.parameters && typeof s.parameters === "object"
          ? s.parameters
          : undefined,
      govDefault,
      // Routing axis — DERIVED, NOT OWNED. The authority for this value is the
      // `skills.intent` column, which this same applier writes for EVERY skill
      // (including one that `requires` no tool at all, which is the shape that
      // was previously unreachable here). This mirror stays because the verb-list
      // door and the intent index both read a tool's catalog, and rewriting every
      // already-installed row's catalog is a migration with no behavioural gain
      // while the column is read as the preferred source.
      //
      // END OF THE MIGRATION PATH: once `capabilityVerbCatalogDrift` reads the
      // column for every installed row (the column backfill in 0292 covers rows
      // installed before it), this field can be dropped. It must not be removed
      // before that — a pod whose rows predate 0292 would lose every intent on
      // the catalog-shaped readers.
      //
      // Omitted entirely when the template declares none, so a legacy entry's
      // shape is unchanged.
      ...(intent ? { intent } : {}),
      // The ways to connect that may serve this verb (design 26e884d9), read
      // by the dispatcher's pick. Omitted when the verb declares none (every
      // way serves it), so a legacy entry's shape is unchanged.
      ...(methods ? { methods } : {}),
    });
  }
  return verbs;
}

/**
 * A verb's `methods`, on the ONE tool they name: its `providerSpec.tool`, else
 * its one required tool (the rule `capabilityAuthProblems` checks; a verb
 * whose tool cannot be told may not declare `methods`). On any other tool it
 * requires, the verb narrows nothing.
 */
function verbMethodsOn(
  s: CapabilitySkillDef,
  toolName: string
): string[] | null {
  if (!Array.isArray(s.methods)) return null;
  const spec = s.providerSpec as { tool?: unknown } | null | undefined;
  const told =
    typeof spec?.tool === "string"
      ? spec.tool
      : s.requires?.length === 1
        ? s.requires[0]
        : null;
  return told === toolName ? [...s.methods] : null;
}

// ── Capability-grant seeding (Wave 3b applier grant) ──────────────────────────
//
// Issue a `capability_grants` (vault_grants) row for a freshly-created tool/skill
// so that — once the born-draft capability is approved — an agent MAY USE it.
// Workspace-scoped when a workspace is present (grantedTo null, any agent in
// that workspace); otherwise pod-wide, bound to the acting user (grantedTo =
// userId) so the canonical wildcard firewall (`assertGrantScoped`: never both
// null) is satisfied. It writes no approval row: with none, a run asks first,
// the conservative default for a side-effecting tool/skill, until a person
// writes an "auto" approval row (decision D2: the grant's exec_mode, always
// "propose" here, is no longer read or written since 0435).
export async function issueCapabilityGrant(
  grantableType: "tool" | "skill",
  grantableId: string,
  userId: string,
  workspaceId: string | null
): Promise<void> {
  // Workspace grant → grantedTo null (any agent in the ws); pod-wide → bind to
  // the owner so the grant is never fully-wildcard.
  const grantedTo = workspaceId ? null : userId;
  assertGrantScoped({ grantedTo, workspaceId });
  // A grant is a credential: from a Synap app, only shortly after a real
  // sign-in (utils/device-session.ts) — asked here, where one is written.
  assertFreshAuthentication();
  await db.insert(vaultGrants).values({
    grantableType,
    grantableId,
    grantedTo,
    workspaceId,
    // `permanent` (not `session`): a seeded capability grant persists beyond any
    // single focus-session window — the scope enum is once|session|permanent.
    scope: "permanent",
    createdBy: userId,
  });
}

/**
 * A required PROVIDER (OAuth) connection must actually be connected before the
 * template is applied.
 *
 * ── WHY THIS IS NOT A SECOND DERIVATION ────────────────────────────────────
 * `deriveConnection` + `loadConnState` are the SAME pair the catalog card and
 * the read-side `setup` call. So "the review screen says Connect Google" and
 * "the approval refuses with no_connection" are one rule seen twice, not two
 * rules that will drift.
 *
 * ── IT ONLY BLOCKS ON A PROVIDER ───────────────────────────────────────────
 * A `vault` connection is the params' business and is already guarded above:
 * the template's `vault[].value` is `{{param}}`, so a satisfied param IS a
 * satisfied vault connection. Failing here on `kind:"vault"` would refuse every
 * fresh install, because the secret is created two dozen lines later.
 *
 * ── AND IT NEVER BLOCKS ON AN UNREAD BROKER ────────────────────────────────
 * `deriveConnection` stamps `unverified` when the Nango list FAILED rather than
 * answered. An unread list is not "not connected", and refusing an install
 * because the broker was briefly down would be the "empty ≠ failed" defect in
 * its most expensive form. Unverified ⇒ proceed.
 */
async function assertProviderConnected(
  rawDef: CapabilityDefinitionWithPlaybooks,
  userId: string
): Promise<void> {
  // A tool that declares its WAYS to connect (`methods[]`, design 26e884d9)
  // installs before any way is connected: install, then connect, is its order
  // (a GitHub App is installed on GitHub THROUGH the connect, from the
  // installed capability's page). A call made before then is refused by the
  // dispatcher's way pick (424 no_connection, `connectWith` naming the ways
  // that would serve it), so nothing 401s silently. Founder dogfood of B1,
  // 10 Dec 2026: this check refused the github install with a 412.
  const tools = (rawDef.tools ?? []).filter((t) => t.methods === undefined);
  const methodRefs = tools.map((t) =>
    toolAuthMethods(t).map((m) => m.credentialRef)
  );
  if (
    !methodRefs
      .flat()
      .some((r) => typeof r === "string" && r.startsWith("nango://"))
  ) {
    return;
  }
  const { deriveConnection, loadConnState, connectionRefOf } =
    await import("./capability-catalog.js");
  const conn = await loadConnState(userId, []);
  // A tool with several ways to connect is judged by the way that can work:
  // one already connected, else a key (the params carry it), else its
  // preferred provider (`connectionRefOf`, the catalog card's rule).
  const refs = methodRefs.map((r) => connectionRefOf(r, conn));
  const connection = deriveConnection(refs, false, conn);
  if (connection.kind !== "provider" || !connection.required) return;
  if (connection.state === "connected") return;
  if ("unverified" in connection && connection.unverified) return;
  throw new SetupRequiredError({
    failureClass: "no_connection",
    missingFields: [],
    connection: {
      ...(connection.provider ? { provider: connection.provider } : {}),
      state: connection.state,
    },
  });
}

/** The params an install runs with: its own name and key, the defaults, `params`. */
function withDeclaredDefaults(
  rawDef: CapabilityDefinitionWithPlaybooks,
  params: Record<string, unknown>
): Record<string, unknown> {
  const effectiveParams: Record<string, unknown> = {
    name: rawDef.name,
    key: rawDef.key,
    ...params,
  };
  // Seed declared defaults so a Hub-direct caller that omits an optional param
  // with a `default` still gets it. Explicit params (already spread above) win.
  for (const p of rawDef.params ?? []) {
    if (p.default !== undefined && !(p.name in params)) {
      effectiveParams[p.name] = p.default;
    }
  }
  return effectiveParams;
}

/** The refusal for the params a person has yet to give; null = none missing. */
async function missingParams(
  rawDef: CapabilityDefinitionWithPlaybooks,
  effectiveParams: Record<string, unknown>,
  userId: string,
  connWorkspaceId: string | undefined
): Promise<SetupRequiredError | null> {
  const missingRequired: string[] = [];
  const missingLabels: string[] = [];
  for (const p of rawDef.params ?? []) {
    const required = (p as { required?: boolean }).required;
    if (required && isBlankParamValue(effectiveParams[p.name])) {
      const established = await requiredParamSecretsExist(
        p.name,
        rawDef,
        effectiveParams,
        userId,
        connWorkspaceId
      );
      if (established) continue;
      missingRequired.push(p.name);
      missingLabels.push((p as { label?: string }).label ?? p.name);
    }
  }

  // An UNRESOLVED `{{token}}` on a CREDENTIAL-carrying field is a silent ""
  // waiting to happen: `interpolateString` maps an unknown token to the empty
  // string with no signal at all (`_shared/interpolate.ts`), so a typo'd or
  // renamed token in `vault[].value` used to install a blank key. Only the
  // credential surface is scanned — a `{{token}}` in a description degrading to
  // "" is cosmetic; one in a secret's value is a dead capability nobody can
  // diagnose. Skill `providerSpec` is deliberately NOT scanned: its
  // placeholders are RUNTIME verb arguments and are restored raw below.
  const credentialTemplates = [
    ...(rawDef.vault ?? []).map((v) => v.value),
    ...(rawDef.tools ?? []).flatMap((t) => [
      t.credentialRef,
      ...(Array.isArray(t.methods)
        ? t.methods.map((m) => m?.credentialRef)
        : []),
    ]),
  ];
  for (const template of credentialTemplates) {
    if (typeof template !== "string") continue;
    for (const m of template.matchAll(/\{\{(\w+)\}\}/g)) {
      const token = m[1]!;
      if (!isBlankParamValue(effectiveParams[token])) continue;
      if (missingRequired.includes(token)) continue;
      const established = await requiredParamSecretsExist(
        token,
        rawDef,
        effectiveParams,
        userId,
        connWorkspaceId
      );
      if (established) continue;
      missingRequired.push(token);
      missingLabels.push(
        (rawDef.params ?? []).find((p) => p.name === token)?.label ?? token
      );
    }
  }

  return missingRequired.length > 0
    ? new SetupRequiredError({
        failureClass: "missing_field",
        missingFields: missingRequired,
        labels: missingLabels,
      })
    : null;
}

/**
 * Would installing it now wait for the person's key or account? Asked by a
 * preview, by the very checks the install refuses on; writes nothing.
 */
export async function wouldWaitForSetup(
  rawDef: CapabilityDefinitionWithPlaybooks,
  params: Record<string, unknown>,
  at: { userId: string; workspaceId?: string }
): Promise<boolean> {
  const home = await capabilityHome(db, {
    key: rawDef.key,
    skills: rawDef.skills ?? [],
    workspaceId: at.workspaceId ?? null,
    source: SYNAP_CATALOG,
  });
  // The install is refused here, so there is nothing to say about its setup.
  if (home.elsewhere !== undefined || home.otherCatalog) {
    throw await notInstalledTwiceError(db, home, {
      name: rawDef.name,
      userId: at.userId,
    });
  }
  const missing = await missingParams(
    rawDef,
    withDeclaredDefaults(rawDef, params),
    at.userId,
    home.workspaceId ?? undefined
  );
  if (missing) return true;
  try {
    await assertProviderConnected(rawDef, at.userId);
    return false;
  } catch (err) {
    if (err instanceof SetupRequiredError) return true;
    throw err;
  }
}

// ── Re-apply guard helper — is a required param's secret already established? ──
//
// A credentialed template declares a `required` param whose ONLY job is to feed a
// vault secret's `value` (`value: "{{apiKey}}"`) the first time it is installed. On
// a boot-time RECONCILE the template is re-applied with `{}` params to converge
// drifted verb specs — the param is absent, but the secret it feeds already exists,
// so re-establishing it is neither needed nor possible. This returns TRUE when every
// vault secret this param feeds already exists in the target scope (guard skips it),
// and FALSE when the param feeds no secret OR any fed secret is missing (guard throws
// — preserving fresh-install behaviour exactly). Existence is checked the SAME way
// createVaultSecret keys a secret: userId + name + scope + not-deleted.
async function requiredParamSecretsExist(
  paramName: string,
  rawDef: CapabilityDefinitionWithPlaybooks,
  effectiveParams: Record<string, unknown>,
  userId: string,
  workspaceId: string | undefined
): Promise<boolean> {
  const token = `{{${paramName}}}`;
  // The vault defs whose (raw, pre-interpolation) value is fed by THIS param.
  const fed = (rawDef.vault ?? []).filter(
    (v) => typeof v.value === "string" && v.value.includes(token)
  );
  // Param feeds no vault secret → its target isn't cleanly determinable → throw.
  if (fed.length === 0) return false;
  for (const v of fed) {
    // A secret's stored `name` may carry OTHER (present) params — interpolate it
    // with what we have; the missing required param never appears in a name.
    const name = interpolateString(v.name, effectiveParams);
    const [existing] = await db
      .select({ id: secrets.id })
      .from(secrets)
      .where(
        and(
          eq(secrets.userId, userId),
          eq(secrets.name, name),
          workspaceId
            ? eq(secrets.workspaceId, workspaceId)
            : isNull(secrets.workspaceId),
          isNull(secrets.deletedAt)
        )
      )
      .limit(1);
    // A fed secret is missing → genuine fresh install → let the guard throw.
    if (!existing) return false;
  }
  return true;
}

// ── `{{vault:<ref>}}` — a template's skill code / tool config names its OWN secret

/** The two fields that may carry `{{vault:<ref>}}`. `credentialRef` / MCP
 *  `auth.credentialRef` already name a ref directly, and a skill `providerSpec`
 *  is restored raw (runtime placeholders), so neither is scanned. */
type VaultPlaceholderCarrier = {
  key: string;
  vault?: ReadonlyArray<{ ref: string }>;
  tools: Array<{
    name: string;
    config?: unknown;
    methods?: Array<{ key?: unknown; config?: unknown }>;
  }>;
  skills: Array<{ name: string; code?: string | null }>;
};

/**
 * Refuse a `{{vault:<ref>}}` whose ref is not one of THIS definition's own
 * `vault[]` entries (a typo, or another template's ref). Called before the
 * applier writes anything, so the refusal never leaves a half-applied install
 * whose credential is silently never there.
 */
export function assertVaultPlaceholdersDeclared(
  def: VaultPlaceholderCarrier
): void {
  const declared = new Set((def.vault ?? []).map((v) => v.ref));
  for (const [where, value] of [
    ...def.tools.flatMap((t) => [
      [`tool "${t.name}" config`, t.config] as const,
      ...(Array.isArray(t.methods) ? t.methods : []).map(
        (m) =>
          [
            `tool "${t.name}" method "${String(m?.key)}" config`,
            m?.config,
          ] as const
      ),
    ]),
    ...def.skills.map((s) => [`skill "${s.name}" code`, s.code] as const),
  ]) {
    const unknown = vaultPlaceholderRefs(value).filter(
      (ref) => !declared.has(ref)
    );
    if (unknown.length > 0) {
      throw new Error(
        `Capability "${def.key}" ${where}: {{vault:${unknown.join("}}, {{vault:")}}} matches no vault[] entry in this template.`
      );
    }
  }
}

/**
 * Refuse a definition whose auth declarations cannot work
 * (`capabilityAuthProblems`, @synap-core/types/capability-manifest), naming
 * every problem at once. BAD_REQUEST: the caller's manifest is wrong, so the
 * Hub door answers 400 with the message, never a retryable 500.
 */
export function assertCapabilityAuth(
  def: Pick<CapabilityDefinitionWithPlaybooks, "key" | "vault" | "tools"> & {
    mcpServers?: CapabilityMcpServerDef[];
  }
): void {
  const problems = capabilityAuthProblems(def);
  if (problems.length === 0) return;
  throw new TRPCError({
    code: "BAD_REQUEST",
    message: `Capability "${def.key}" cannot be installed: ${problems
      .map((p) => `${p.message} (at ${p.path})`)
      .join(" ")} Nothing was installed.`,
  });
}

/**
 * Rewrite `{{vault:<ref>}}` in every skill's code and tool's config (in place)
 * to the `vault://<id>` the applier created for that ref. A code skill can only
 * redeem through `secrets.get('vault://<id>')` and the id is minted at install,
 * so the template names the entry by ref and this writes the id in.
 * `vaultByRef` holds only this definition's entries — never another template's
 * secret. It GRANTS NOTHING: `secrets.get` still redeems under the existing
 * per-agent / per-user grant rules. Idempotent: a re-apply reuses the same
 * secret row (`createVaultSecret`), so the rewritten code is byte-identical and
 * does not demote an approved skill (`skillExecFieldsChanged`).
 */
export function resolveVaultPlaceholders(
  def: VaultPlaceholderCarrier,
  vaultByRef: ReadonlyMap<string, string>
): void {
  for (const t of def.tools) {
    if (t.config !== undefined)
      t.config = interpolateVaultRefs(t.config, vaultByRef);
    for (const m of Array.isArray(t.methods) ? t.methods : []) {
      if (m && m.config !== undefined)
        m.config = interpolateVaultRefs(m.config, vaultByRef);
    }
  }
  for (const s of def.skills) {
    if (typeof s.code === "string")
      s.code = interpolateVaultRefs(s.code, vaultByRef);
  }
}

/**
 * Tag each secret the install wrote for a way to connect with that method's
 * key (`secrets.auth_method`, 0491): a `vault[]` entry a tool's `methods[]`
 * names by its ref. A secret already tagged keeps its tag (another
 * capability's method named it first); a secret no method names stays
 * untagged.
 */
async function tagMethodSecrets(
  def: Pick<CapabilityDefinitionWithPlaybooks, "tools">,
  created: ReadonlyArray<{ ref: string; secretId: string }>
): Promise<void> {
  const keyByRef = new Map<string, string>();
  for (const t of def.tools ?? []) {
    if (t.methods === undefined) continue;
    for (const m of toolAuthMethods(t)) {
      if (m.credentialRef && !keyByRef.has(m.credentialRef))
        keyByRef.set(m.credentialRef, m.key);
    }
  }
  for (const v of created) {
    const key = keyByRef.get(v.ref);
    if (!key) continue;
    await db
      .update(secrets)
      .set({ authMethod: key })
      .where(and(eq(secrets.id, v.secretId), isNull(secrets.authMethod)));
  }
}

// ── Vault helper — mirrors POST /vault/secrets server-encryption path ─────────

/**
 * EXPORTED for the real-door test (`create-from-definition.vault-ref-link
 * .pglite.test.ts`), which drives the ACTUAL writer against real Postgres —
 * the only way to prove that a `vault://<id>` param links the existing secret
 * instead of encrypting the pointer's text as a new one. Not a public API:
 * every production caller is inside this module.
 */
export async function createVaultSecret(
  v: CapabilityVaultDef,
  userId: string,
  workspaceId: string | null
): Promise<{ vaultRef: string; secretId: string }> {
  // Governance: gate the vault write on the TARGET workspaceId (never a
  // request-supplied one — here it is the same id the row is written with).
  // For a pod-wide secret (workspaceId null) the acting user is the owner, so
  // pass ownerId:userId to satisfy the pod-wide owner branch.
  await assertWorkspaceWrite(db, userId, { workspaceId, ownerId: userId });

  // ── LINK, don't re-encrypt ────────────────────────────────────────────────
  // The review form lets a human EITHER type a new key OR pick one already in
  // the vault. Picking one sends `params[apiKey] = "vault://<id>"`, which
  // interpolates into this `v.value`. Encrypting that would store the literal
  // string "vault://<id>" AS the credential — a capability that authenticates
  // with the text of a pointer, failing at the provider with no clue why.
  //
  // So a `vault://<id>` value means LINK: resolve the existing secret and
  // return its ref. The caller pushes it onto `createdVault`, which is what
  // stamps `capability_id`/`isDefault` — so a linked secret becomes this
  // capability's connection exactly like a freshly created one, with no second
  // code path and no duplicate row.
  //
  // Scoped to secrets the CALLER can actually resolve (own, or pod-wide), which
  // is the same floor `loadConnState` uses for `vaultExists` — so a ref the
  // form showed as `satisfied` is exactly a ref that links here. A ref that
  // resolves to nothing is a missing field, NOT a silent new secret.
  const linkedId = parseVaultReference(v.value);
  if (linkedId) {
    // A pointer whose id is not a uuid can never resolve — refuse it here, with
    // the same typed error as any other unusable ref. Left to the query below
    // it would throw a raw Postgres cast error instead.
    if (!vaultSecretIdOf(v.value)) {
      throw new SetupRequiredError({
        failureClass: "missing_field",
        missingFields: [v.ref],
        labels: [v.name],
        message: `Needs setup: ${v.name} points at a vault reference that is not valid.`,
      });
    }
    const [existingLinked] = await db
      .select({ id: secrets.id })
      .from(secrets)
      .where(
        and(
          eq(secrets.id, linkedId),
          drizzleSql`(${secrets.userId} = ${userId} OR ${secrets.isPodWide} = true)`,
          isNull(secrets.deletedAt)
        )
      )
      .limit(1);
    if (!existingLinked) {
      throw new SetupRequiredError({
        failureClass: "missing_field",
        missingFields: [v.ref],
        labels: [v.name],
        message: `Needs setup: ${v.name} points at a vault secret you cannot use (or that no longer exists).`,
      });
    }
    await db.insert(secretAuditLog).values({
      secretId: existingLinked.id,
      userId,
      action: "linked",
      metadata: { via: "capability-template", service: v.service ?? null },
    });
    return {
      vaultRef: makeVaultReference(existingLinked.id),
      secretId: existingLinked.id,
    };
  }

  // Idempotent: reuse an existing secret with the same name in scope, updating
  // its encrypted value (re-apply rotates the credential instead of duplicating).
  const [existing] = await db
    .select({ id: secrets.id })
    .from(secrets)
    .where(
      and(
        eq(secrets.userId, userId),
        eq(secrets.name, v.name),
        workspaceId
          ? eq(secrets.workspaceId, workspaceId)
          : isNull(secrets.workspaceId),
        isNull(secrets.deletedAt)
      )
    )
    .limit(1);
  // The row id is the AAD, so it is fixed before encrypting.
  const secretId = existing?.id ?? randomUUID();
  const blob = encryptServerSide(v.value, {
    column: "secrets.encrypted_data",
    rowId: secretId,
  });
  if (existing) {
    // BUG-2 guard: NEVER overwrite a live credential with a blank value. A re-apply
    // that couldn't interpolate this secret's param yields `value === ""`; writing
    // it would encrypt-and-store an empty string, WIPING the real credential. When
    // the interpolated value is empty/blank AND a secret already exists, keep the
    // existing credential untouched. (Bug-1's guard already prevents the common
    // path; this is the defensive floor.)
    if (typeof v.value !== "string" || v.value.trim() === "") {
      return {
        vaultRef: makeVaultReference(existing.id),
        secretId: existing.id,
      };
    }
    await db
      .update(secrets)
      .set({
        type: v.type ?? "api_key",
        description: v.description ?? null,
        serviceId: v.service ?? null,
        encryptedData: blob.encryptedData,
        iv: blob.iv,
        authTag: blob.authTag,
        encryptionVersion: 1,
        encryptionMode: "server",
        updatedAt: new Date(),
      })
      .where(eq(secrets.id, existing.id));
    return { vaultRef: makeVaultReference(existing.id), secretId: existing.id };
  }

  const [secret] = await db
    .insert(secrets)
    .values({
      id: secretId,
      userId,
      workspaceId,
      // Shared pod key only on a POD-WIDE install; a workspace-scoped secret stays
      // per-user no matter what the template asks for.
      isPodWide: v.podWide === true && workspaceId === null,
      name: v.name,
      type: v.type ?? "api_key",
      url: null,
      description: v.description ?? null,
      serviceId: v.service ?? null,
      encryptedData: blob.encryptedData,
      iv: blob.iv,
      authTag: blob.authTag,
      encryptionVersion: 1,
      encryptionMode: "server",
    })
    .returning();

  await db.insert(secretAuditLog).values({
    secretId: secret.id,
    userId,
    action: "created",
    metadata: { via: "capability-template", service: v.service ?? null },
  });

  return { vaultRef: makeVaultReference(secret.id), secretId: secret.id };
}
