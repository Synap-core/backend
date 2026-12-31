/**
 * Hub REST — Packages (unified template provisioning)
 *
 * ONE endpoint that provisions a complete workspace from a PackageDefinition:
 * workspace (Phase 1) + capabilities, automations, playbooks, loops (Phase 2).
 * Each layer delegates to its existing canonical service — pure composition.
 */

import { z } from "zod";
import {
  type HubHono,
  hasScope,
  httpStatusForTrpcError,
  readJsonBody,
  refuseStaleDeviceSession,
} from "./_shared.js";
import { hubValidationHook } from "./_validation-hook.js";
import { jsonGoverned } from "../proposal-response.js";
import {
  ComposeBaseUnavailableError,
  DependencyResolutionError,
  ComposeBaseNotFoundError,
  ComposeOverlayError,
} from "../../../services/workspace-materialization-service.js";
import type {
  ButtonLeftOut,
  PackagePostWorkspaceBody,
} from "../../../services/package-apply-post-workspace.js";
import {
  applyTemplate,
  previewTemplateApply,
  type TemplateApplyResult,
} from "../../../services/template-apply/index.js";
import {
  admitTemplateApply,
  expandCatalogReference,
  proposeTemplateApply,
  resolvePackageContents,
  resolveCatalogReference,
  routeNamedInstall,
  type NamedInstallRoute,
} from "../../../services/template-apply/propose.js";
import { isOutdatedCatalogCopy } from "../../../services/template-apply/catalog-copy.js";
import { packagePreflightReadable } from "../../../access/grant-door-fence.js";
import {
  packageObjectCount,
  summarizePackageContents,
} from "../../../services/package-contents-summary.js";
import { resolvePackageNoun } from "@synap-core/types/vocabulary";
import type { DependencySeedOutcome } from "../../../services/package-dependency-resolver.js";
import { resolvePreflightComposeTarget } from "../../../services/preflight-compose-target.js";
import { automationsRefusedLines } from "../../../services/automations/refused-in-package.js";
import { resolveDependencyProfiles } from "../../../services/dependency-profiles.js";
import {
  ProjectResolveError,
  resolveProjectForPackInstall,
} from "../../../services/resolve-project-for-pack-install.js";
import { kindsInTheWaySay } from "../../../services/template-apply/kinds-in-the-way.js";
import { linkProjectToWorkspace } from "../../../utils/project-workspace.js";
import { grantWriteDenial } from "../../../utils/grant-write-check.js";

import {
  getDb,
  sql,
  projects,
  eq,
  ProjectRepository,
  EventRepository,
  findWorkspaceIdentityConflict,
  getRequestGrant,
  FORMER_NAMES_MAX,
  pendingTemplateDataChanges,
  dataChangeConsent,
  runConsentedDataChanges,
  type TemplateDataChange,
} from "@synap/database";
import {
  preflightWorkspaceFromDefinition,
  workspaceIntentDefinitionSchema,
  type WorkspaceDefinitionInput,
} from "@synap/database";
import {
  CONTENT_KINDS,
  PACKAGE_CELL_RENDERER_TYPES,
} from "@synap/database/schema";
import { auditLog } from "../../../utils/audit-log.js";
import { CELL_PRESENTATIONS } from "@synap-core/types/cell-bridge";
import { workspacePrimarySurfaceSchema } from "../../../schemas/workspace-primary-surface.js";
import {
  kindPagesProblem,
  workspaceKindPagesSchema,
} from "../../../schemas/workspace-kind-pages.js";
import { packagePlaybookDefinitionSchema } from "../../../schemas/playbook-definition.js";
import { playbookPageProblems } from "../../../services/playbooks/playbook-page.js";
import { templateDocumentsSchema } from "../../../schemas/template-document.js";
import { appliedPackageVersion } from "../../../services/applied-package-version.js";
import { layerTwoFailedSentence } from "../../../services/template-health.js";
import { isPodAdmin } from "../../../utils/workspace-role.js";

/**
 * The key half of the engagement surface write (`projects.settings.layout`):
 * a direct write on the project row is `project.update` where the project
 * lives, under the calling key's grant (W1 review). null = allowed.
 */
function projectSurfaceGrantDenial(
  projectId: string,
  workspaceId: string | null
): Promise<string | null> {
  return grantWriteDenial({
    subjectType: "project",
    action: "update",
    workspaceId,
    data: { id: projectId },
  });
}

// ─── Zod schemas ──────────────────────────────────────────────────────────────

const CapabilitySchema = z.object({
  templateKey: z.string().optional(),
  definition: z.record(z.string(), z.unknown()).optional(),
  params: z.record(z.string(), z.unknown()).optional(),
});

const AutomationSchema = z.object({
  key: z.string().min(1).optional(),
  name: z.string().min(1),
  description: z.string().optional(),
  triggerType: z.enum(["event", "cron", "webhook", "manual"]),
  triggerConfig: z.record(z.string(), z.unknown()).default({}),
  flowDefinition: z
    .object({
      nodes: z.array(z.record(z.string(), z.unknown())),
      edges: z.array(z.record(z.string(), z.unknown())),
      precondition: z.string().optional(),
    })
    .optional(),
  status: z.enum(["draft", "active", "paused"]).default("active"),
  // Free-form authored automation metadata → `automations.metadata` (e.g.
  // `metadata.kind: "calibration-recommender"`, the marker the calibration UI
  // seam keys on instead of name/description matching). A plain z.object STRIPS
  // undeclared keys, so — like `subjectProfile` / `actionPlacements` above —
  // this MUST be declared or every Hub-REST install parses `body` (stored as
  // the proposal `definition`) with the marker already gone. Threaded into the
  // created row by `applyPackagePostWorkspace` (merged with `templateKey`).
  metadata: z.record(z.string(), z.unknown()).optional(),
});

// A playbook DEFINITION — the ONE wire schema, in its package form
// (schemas/playbook-definition.ts). Re-declaring the object here is what
// stripped `scope` / `stages` / `criteria` / `expectedOutputs` / `metadata`
// from every Hub, `market.install` and approve-executor install.
export const PackagePlaybookSchema = packagePlaybookDefinitionSchema;

const LoopSchema = z.object({
  templateKey: z.string().optional(),
  definition: z.record(z.string(), z.unknown()).optional(),
  params: z.record(z.string(), z.unknown()).optional(),
});

// Entity-detail action placement. Authored on a template as
// `settings.actionPlacements`, merged into `workspace.settings` by the shared
// `applyPackagePostWorkspace` door and read by the browser entity-detail cell.
// A plain z.object STRIPS undeclared keys, so — like `bentoViewBlocks` and
// `subjectProfile` above — this MUST be declared or every Hub / `synap launch`
// / packages-apply install silently dropped its authored placements while the
// tRPC createFromDefinition door (workspaces.ts:2904) kept them. Mirrors
// `TemplateActionPlacement` / the `ActionPlacement` applier type verbatim.
const ActionPlacementSchema = z.object({
  profileSlug: z.string(),
  surface: z.string(),
  kind: z.enum(["capability", "playbook", "automation"]),
  ref: z.string(),
  label: z.string(),
  when: z
    .object({
      requiredFacetSlugs: z.array(z.string().min(1)).min(1).optional(),
      propertyEquals: z.record(z.string(), z.unknown()).optional(),
      propertyAnyEquals: z
        .record(z.string(), z.array(z.unknown()).min(1))
        .optional(),
      propertyNotEquals: z.record(z.string(), z.unknown()).optional(),
    })
    .optional(),
  confirmation: z
    .object({
      title: z.string().min(1),
      description: z.string().optional(),
      confirmLabel: z.string().min(1).optional(),
    })
    .optional(),
});

/**
 * Exported so the OTHER layer-2 caller — `applyMarketInstall`'s `case "template"`
 * (services/capabilities/marketplace-install.ts) — parses the definition through
 * the SAME schema instead of casting it.
 *
 * This is not a shape concern; the shapes already match. It is a DEFAULTS
 * concern. This schema defaults `automations[].status` and `playbooks[].status`
 * to "active", while the appliers' own routers default them to "draft"
 * (routers/automations.ts, routers/playbooks.ts). A CP package definition
 * carries `defaultStatus` and leaves `status` absent, so a raw cast installs
 * every automation and playbook DRAFT — installed, inert, no error — while the
 * same package installed through this Hub door goes live. That is the
 * door-parity severance class, one door over.
 */
const PackageApplyShape = z.object({
  /**
   * Unified pod configuration (Phase 3): install this template ONTO an
   * existing workspace instead of creating a new one. Additive reconcile
   * only — never destructive, never a second workspace. When present,
   * `materializeWorkspaceCore` routes through the same `composeOntoBaseWorkspace`
   * door a declared `compose` dependency uses, targeting THIS workspace
   * regardless of what the template itself declares. Absent → behavior is
   * exactly as before (create-new, or compose onto a declared dependency).
   */
  targetWorkspaceId: z.string().uuid().optional(),
  /**
   * Acting AI-agent identity for a governed install. When an IS agent authors a
   * definition and submits it for install (the `propose_workspace_template`
   * tool), it passes its `agentUserId` HERE in the body — exactly as the sibling
   * governed Hub write doors accept it (cells: `parsed.data.agentUserId ??
   * c.get("agentUserId")`; entities/automations likewise). The route reads
   * `body.agentUserId ?? c.get("agentUserId")`, so a self-hosted IS whose
   * "system"-owned key can't stamp a context `agentUserId` still routes through
   * `checkPermissionOrPropose` as an AGENT write → a reviewable PROPOSAL, never
   * a silent auto-execute. A human CLI/browser install omits it → unchanged.
   */
  agentUserId: z.string().optional(),
  /**
   * RETIRED (0308, founder 2026-10-06): a template is installed once per pod,
   * so there are no named second instances. Still parsed so a caller that
   * sends it gets an explicit 400 instead of a silently dropped field.
   */
  instanceName: z.string().optional(),
  /**
   * Bypass ADVISORY preflight findings (e.g. the wave-2 pure `validateTemplate`
   * lint below). It MUST NOT bypass a LIVE structural failure — a profileKind
   * conflict or duplicate slug is a pod-integrity invariant, not advice — so the
   * live preflight gate below returns 422 regardless of this flag.
   */
  force: z.boolean().optional(),
  /**
   * TEMPLATE-LIFECYCLE Contract C: the person's consent to the data changes an
   * UPDATE of this template is waiting on (`dataChanges[].opKey` from
   * `/packages/preflight` or from the 409 `DATA_CHANGES_NEED_CONSENT`). Every
   * non-destructive pending change must be listed or the apply is refused
   * with nothing written; listed ones run through the conversion engine
   * BEFORE the template apply. Destructive changes are never consentable here:
   * they are operator steps, never block the update, and listing one runs
   * nothing (it is echoed back). Ignored on a fresh install.
   */
  acceptDataChanges: z.array(z.string().min(1)).optional(),
  _meta: z
    .object({
      slug: z.string().optional(),
      icon: z.string().optional(),
      color: z.string().optional(),
      tags: z.array(z.string()).optional(),
      version: z.string().optional(),
    })
    .optional(),
  // Workspace fields — passthrough to WorkspaceDefinitionInput
  workspaceName: z.string().optional(),
  formerWorkspaceNames: z.array(z.string()).max(FORMER_NAMES_MAX).optional(),
  // What an overlay sets differently from its base, each with why
  // (`template-overrides.ts`); an unknown key overrides nothing.
  overrides: z
    .array(z.object({ key: z.string().min(1).max(200), reason: z.string() }))
    .max(200)
    .optional(),
  // The template's items in other languages (contract "labels:",
  // `template-labels.ts`), within the contract's bounds: at most 10
  // languages, 2000 keys each, a key at most 300 characters, a label 1..200.
  labels: z
    .record(
      z.string().min(1).max(20),
      z
        .record(
          z.string().min(1).max(300),
          z.union([
            z.string().trim().min(1).max(200),
            z
              .object({
                one: z.string().trim().min(1).max(200),
                other: z.string().trim().min(1).max(200).optional(),
                gender: z.enum(["m", "f"]).optional(),
                elides: z.boolean().optional(),
              })
              .strict(),
          ])
        )
        .refine((keys) => Object.keys(keys).length <= 2000, {
          message: "at most 2000 label keys per language",
        })
    )
    .refine((languages) => Object.keys(languages).length <= 10, {
      message: "at most 10 label languages",
    })
    .optional(),
  // What this template no longer ships (`template-apply/template-items.ts`).
  removedItems: z
    .object({
      playbooks: z.array(z.string()).optional(),
      views: z.array(z.string()).optional(),
    })
    .optional(),
  description: z.string().optional(),
  workspaceType: z
    .enum(["personal", "agent", "project", "operational"])
    .optional(),
  workspaceSubtype: z.string().optional(),
  /**
   * Optional project to link this workspace's seed entities to. When provided,
   * every seed entity is stamped `belongs_to_project` so the project lens sees
   * the workspace's data. This is what unifies an Agent OS under one project.
   */
  projectId: z.string().uuid().optional(),
  /**
   * Mint (or reuse by exact name) an engagement Project for this install.
   * Humans only — agents must pass projectId after a gravity-gated create.
   * Stamps project --uses--> every materialized/reused domain workspace.
   */
  projectName: z.string().min(1).max(255).optional(),
  workspaceVisibility: z
    .enum(["private", "members", "pod_visible", "pod_joinable", "public_link"])
    .optional(),
  workspaceCapabilities: z.array(z.string()).optional(),
  /**
   * What the space produces → `settings.intent` (object-first homes). Declared:
   * this schema is a plain `z.object`, so an undeclared key is stripped.
   */
  intent: workspaceIntentDefinitionSchema.optional(),
  /**
   * @deprecated 0426: accepted so an older template still installs, and no
   * longer persisted (a space's needs are derived from the `need:` refs of
   * its processes, `services/needs`).
   */
  taskIntents: z.array(z.string()).optional(),
  sourceRoles: z
    .record(z.string(), z.enum(["provider", "consumer", "provider-consumer"]))
    .optional(),
  defaultSources: z
    .record(z.string(), z.record(z.string(), z.unknown()))
    .optional(),
  icon: z.string().optional(),
  color: z.string().optional(),
  profiles: z.array(z.record(z.string(), z.unknown())).optional(),
  views: z.array(z.record(z.string(), z.unknown())).optional(),
  // Template documents — created with the views, through the one installer
  // (`@synap/database` `utils/template-documents.ts`). Without this slot the
  // plain object strips them.
  documents: templateDocumentsSchema,
  suggestedEntities: z.array(z.record(z.string(), z.unknown())).optional(),
  suggestedRelations: z.array(z.record(z.string(), z.unknown())).optional(),
  displayTemplates: z.array(z.record(z.string(), z.unknown())).optional(),
  entityLinks: z.array(z.record(z.string(), z.unknown())).optional(),
  // Authored dashboard-view name for the bento. Emitted by BOTH converters
  // (define.ts toWorkspaceDefinition + toPackageDefinition) and consumed by the
  // pod (create-workspace-from-definition.ts: `name: definition.bentoViewName ??
  // "Home"`). A plain z.object STRIPS any undeclared key, so omitting this
  // silently renamed every Hub / `synap launch` / packages-apply install's bento
  // view to "Home" while the tRPC door (which declares it) kept the real name.
  // Sibling field of bentoViewBlocks, one drop away — parity guarded in
  // workspace-templates/scripts/check-converters.mjs (converter half).
  bentoViewName: z.string().optional(),
  // Names the template gave the Home bento before (a rename, README "Renaming").
  formerBentoNames: z.array(z.string()).max(FORMER_NAMES_MAX).optional(),
  bentoLayout: z.array(z.record(z.string(), z.unknown())).optional(),
  // The bento union splits into TWO wire fields (widgets → bentoLayout,
  // views → bentoViewBlocks). This is a plain z.object, so an undeclared field
  // is STRIPPED before the pod sees it. Declaring only bentoLayout silently
  // dropped every view bento-block on the Hub / `synap launch` / packages-apply
  // path (grants authors 2). The tRPC createFromDefinition door already declares
  // it (workspaces.ts:2456) and the pod consumes it
  // (create-workspace-from-definition.ts:1373) — this closes the inbound half of
  // the bento seam whose outbound half shipped in bfdf0700.
  bentoViewBlocks: z.array(z.record(z.string(), z.unknown())).optional(),
  profileEntityBentoTemplates: z
    .record(z.string(), z.record(z.string(), z.unknown()))
    .optional(),
  layoutConfig: z
    .object({
      primarySurface: workspacePrimarySurfaceSchema.nullish(),
      kindPages: workspaceKindPagesSchema.optional(),
    })
    .catchall(z.unknown())
    .optional(),
  /**
   * Engagement UI applied into `projects.settings.layout` when projectId /
   * projectName mints or reuses a Project. Same shape as layoutConfig.
   */
  projectSurface: z
    .object({
      primarySurface: workspacePrimarySurfaceSchema.nullish(),
    })
    .catchall(z.unknown())
    .optional(),
  onboarding: z.record(z.string(), z.unknown()).optional(),
  extends: z
    .array(
      z.object({
        source: z.string(),
        import: z
          .object({
            profiles: z.array(z.string()).optional(),
            views: z.array(z.string()).optional(),
          })
          .optional(),
      })
    )
    .optional(),
  // ─── CP-parity slots ──────────────────────────────────────────────────────
  //
  // Everything below is accepted by the CONTROL PLANE's `packageDefinitionSchema`
  // (`synap-control-plane-api/src/routes/packages.ts`) and was, until this
  // change, STRIPPED right here: this is a plain z.object, so an undeclared key
  // is deleted from `body` BEFORE preflight, `checkPermissionOrPropose` (which
  // stores `definition: body` for the approve executor to replay),
  // `materializeWorkspaceCore` and `applyPackagePostWorkspace` ever see it.
  // A published package therefore arrived thinner than the same template seeded
  // from a file — no error, no log. Parity is now guarded programmatically by
  // `__tripwires__/cp-pod-package-schema-parity.test.ts`, which derives BOTH key
  // sets from source; adding a field to CP without a slot here goes red.

  /**
   * Inline cell (view-renderer) definitions shipped by a workspace package.
   * Applied by `applyPackagePostWorkspace` through the shared
   * `installCellFromDefinition` → `defineCell` door. `viewTypes` is declared
   * because dropping it registers a renderer with no affinity, which the render
   * chokepoint can never select. Bounds mirror the CP slot and `rest/cells.ts`.
   */
  cells: z
    .array(
      z.object({
        key: z.string().min(1).max(100),
        name: z.string().min(1).max(128),
        code: z.string().min(1),
        /**
         * Rendering MECHANISM. Same nested-strip class as `viewTypes` /
         * `contentKind` / `externalHosts`: with no slot here zod drops it, the
         * pod's install path never passes it, and `defineCell` applies its
         * default `"frame"` — so an `iframe` HTML Card exports, publishes,
         * installs elsewhere as an ESM React cell and fails to mount, silently,
         * at every hop.
         *
         * `"builtin"` is not offered: a builtin renderer is HOST code, not
         * package payload. `"native"` is absent by construction everywhere
         * (NATIVE_RENDERER_REJECTED).
         */
        rendererType: z.enum(PACKAGE_CELL_RENDERER_TYPES).optional(),
        deps: z.record(z.string(), z.string()).optional(),
        previewCode: z.string().optional(),
        defaultSize: z
          .object({
            w: z.number().int().min(1).max(12),
            h: z.number().int().min(1),
          })
          .optional(),
        /**
         * Minimum grid footprint. Same nested-strip class as `viewTypes` /
         * `contentKind` / `rendererType`: with no slot here zod drops it and an
         * authored Card round-trips without its floor, landing in grids too
         * small to render it. Bounds mirror `defaultSize`.
         */
        minSize: z
          .object({
            w: z.number().int().min(1).max(12),
            h: z.number().int().min(1),
          })
          .optional(),
        configSchema: z.record(z.string(), z.unknown()).optional(),
        viewTypes: z.array(z.string().min(1).max(64)).max(32).optional(),
        /**
         * Declared frame egress. Same nested-strip class as `contentKind`
         * below, and the CP declares it too: without a slot here zod drops the
         * list one hop after publish, so a cell that a human approved WITH a
         * disclosed host list installs with none. Bounds mirror the CP slot.
         */
        externalHosts: z.array(z.string().min(1).max(253)).max(32).optional(),
        /**
         * Renderer SLOT. The CP's own `cells[]` slot declares this
         * (`synap-control-plane-api/src/routes/packages.ts`), and the pod
         * stripped it one hop later — the exact `relationDefs` shape of loss
         * this schema's header warns about, and invisible to the
         * `cp-pod-package-schema-parity` tripwire, which compares only
         * TOP-LEVEL keys. Without it `resolveCellContentKind` never sees an
         * explicit value and can only derive `collection` from `viewTypes`.
         * Enum from the `CONTENT_KINDS` runtime SSOT.
         */
        contentKind: z.enum(CONTENT_KINDS).optional(),
        /**
         * How a host presents the cell (`cell-presentation.ts`): a template
         * cell that is a kind's whole page declares `page`. Same nested-strip
         * class as `contentKind`: undeclared, zod drops it and the cell draws
         * as content, inside the host's chrome.
         */
        presentation: z.enum(CELL_PRESENTATIONS).optional(),
      })
    )
    .optional(),
  /**
   * Bento widget-type declarations (`{type,label,icon,defaultConfig,defaultSize}`).
   * APPLIER PENDING: unlike `cells`, these carry no renderer source, and every
   * existing pod write door for `widget_definitions` requires one
   * (`routers/widget-definitions.ts` rejects a create without
   * `rendererSource`/`source`). Declared so the field stops being silently
   * dropped and reaches the stored `definition` (the approve executor replays
   * it); inventing a speculative applier here is exactly what the CP header
   * warns against.
   */
  widgets: z.array(z.record(z.string(), z.unknown())).optional(),
  /**
   * Full relation-def metadata (slug/displayName/description/isDirectional/
   * uiHints). CONSUMER ALREADY EXISTS: `WorkspaceDefinitionInput.relationDefs`
   * (create-workspace-from-definition.ts:404), seeded create-if-slug-missing by
   * `reconcileWorkspaceFromDefinition` (:1123) — which `materializeWorkspaceCore`
   * reaches on the compose and reconcile-if-stale paths. Only the slot was
   * missing, so a republished workspace silently lost its relation graph one
   * layer AFTER the CP had widened its own schema to preserve it.
   */
  relationDefs: z.array(z.record(z.string(), z.unknown())).optional(),
  /**
   * Default intelligence commands. CONSUMER ALREADY EXISTS:
   * `WorkspaceDefinitionInput.commands` (create-workspace-from-definition.ts:393),
   * seeded create-if-title-missing by `reconcileWorkspaceFromDefinition` (:1081).
   * Slot-only fix, same as `relationDefs`.
   */
  commands: z.array(z.record(z.string(), z.unknown())).optional(),
  /**
   * Phased rollout definitions (each phase lists the profiles it activates).
   * APPLIER PENDING — no pod consumer reads `definition.phases` today. Declared
   * so it survives to the stored definition instead of vanishing at the door.
   */
  phases: z.array(z.unknown()).optional(),
  /**
   * Legacy composition list (bare pack slugs, no resolver — `dependencies` is
   * the resolved successor). APPLIER PENDING: the dependency resolver keys off
   * `dependencies`, not this. Declared for lossless carry only.
   */
  composesFrom: z.array(z.string().min(1).max(64)).optional(),
  /**
   * Free-form domain label for the package. APPLIER PENDING — catalog metadata
   * with no pod consumer; declared so it is not silently dropped.
   */
  domain: z.string().optional(),

  // Phase 2 layers
  capabilities: z.array(CapabilitySchema).optional(),
  automations: z.array(AutomationSchema).optional(),
  playbooks: z.array(PackagePlaybookSchema).optional(),
  loops: z.array(LoopSchema).optional(),
  // Entity-detail action placements — merged into `settings.actionPlacements`
  // by `applyPackagePostWorkspace` AFTER playbooks/loops so their refs resolve
  // to the rows this apply just created. Declared here (not stripped) so the
  // Hub install path carries them, at parity with the tRPC door.
  actionPlacements: z.array(ActionPlacementSchema).optional(),
  // Template rules (package `rules[]`) → `applyTemplateRules` via the shared
  // applier. Undeclared, zod STRIPPED them and a Hub install never got its
  // rules. Untrusted on purpose (same as the CP schema): `readTemplateRules`
  // is the one parser and drops malformed entries rather than 400 the install.
  rules: z.array(z.unknown()).optional(),
  // Declared skills (package `skills[]`) → `applyTemplateSkills`, which links
  // each to the space's brief. Undeclared, zod STRIPS them and a Hub install
  // never links a skill — the same failure `rules` had. Untrusted on purpose.
  skills: z.array(z.unknown()).optional(),
  // Ready-made team roles (package `teamRoles[]`) → `applyTemplateTeamRoles`.
  // Undeclared, zod STRIPS them and no install ever ships a role. Untrusted
  // on purpose: `readTemplateTeamRoles` is the one parser.
  teamRoles: z.array(z.unknown()).optional(),
  // Personalities a template brings (package `personalities[]`). Carried so a
  // marketplace install sees them (it parses its body through this schema);
  // written ONLY by that install, under a person's click or approval
  // (`services/personalities/personalities.ts`, founder 26 Dec 2026, option
  // A; tripwire `personality-writes-person-only`). This
  // door's layer 2 never writes one. Untrusted on purpose:
  // `readPackagePersonalities` is the one parser.
  personalities: z.array(z.unknown()).optional(),
  // Template-composition dependencies — resolved BEFORE the workspace step.
  // Mirrors TemplateDependency in @synap-core/workspace-templates verbatim.
  dependencies: z
    .array(
      z.object({
        slug: z.string().min(1),
        // Locked to the CP `dependencies[].kind` enum (7 literals). See
        // `PackageDependencyKind` in @synap/database for what the resolver does
        // with each — cell installs; skill/workflow/view/automation surface.
        kind: z
          .enum([
            "workspace",
            "capability",
            "skill",
            "workflow",
            "view",
            "cell",
            "automation",
          ])
          .default("workspace"),
        relation: z.enum(["compose", "require"]).default("require"),
        reason: z.string().optional(),
      })
    )
    .optional(),
});

export const PackageApplySchema = PackageApplyShape.superRefine((body, ctx) => {
  // A declared kind page points at a kind and a cell this package brings.
  const problem = kindPagesProblem(body);
  if (problem)
    ctx.addIssue({
      code: "custom",
      path: ["layoutConfig", "kindPages"],
      message: problem,
    });
  // So does a playbook's own page.
  for (const { at, message } of playbookPageProblems(body))
    ctx.addIssue({ code: "custom", path: ["playbooks", at, "page"], message });
});

// ─── Template data changes (TEMPLATE-LIFECYCLE Contract C) ──────────────────

/**
 * The pending data changes this apply is an UPDATE for, or `null` when it is a
 * fresh install (no space holds the template yet, no `targetWorkspaceId`):
 * conversions ride `synap templates update`, never a first install. Throws when
 * the pending set cannot be read — the caller refuses rather than guess "none".
 */
async function updateDataChanges(
  body: z.infer<typeof PackageApplySchema>
): Promise<TemplateDataChange[] | null> {
  const packageSlug = body._meta?.slug?.trim() || undefined;
  let isUpdate = !!body.targetWorkspaceId;
  if (!isUpdate && packageSlug) {
    isUpdate = !!(await findWorkspaceIdentityConflict(await getDb(), {
      packageSlug,
    }));
  }
  if (!isUpdate) return null;
  const profileSlugs = (body.profiles ?? [])
    .map((p) => p.slug)
    .filter((slug): slug is string => typeof slug === "string" && !!slug);
  return pendingTemplateDataChanges(sql, profileSlugs);
}

/**
 * Read and validate a package body for `/packages/preflight` and
 * `/packages/apply`. A body that does not fit `PackageApplySchema` is the
 * caller's fault: it gets the Hub's validation 400 (`{ error, fieldErrors }`,
 * naming each failing field, e.g. `playbooks.0.stages.2.goal`), never a 500.
 * A bare `.parse` threw a ZodError the app's error handler turned into an
 * opaque 500 (incident 2026-11-02: `synap market update` on Content OS, whose
 * Produce Content "draft" stage goal was 5,225 characters against the stage
 * schema's 5,000).
 */
async function readPackageBody(c: Parameters<typeof readJsonBody>[0]): Promise<
  | {
      ok: true;
      raw: Record<string, unknown>;
      body: z.infer<typeof PackageApplySchema>;
    }
  | { ok: false; res: Response }
> {
  const read = await readJsonBody(c);
  if (!read.ok) return read;
  const parsed = PackageApplySchema.safeParse(read.body);
  if (!parsed.success)
    return { ok: false, res: hubValidationHook(parsed, c) as Response };
  return {
    ok: true,
    raw: read.body as Record<string, unknown>,
    body: parsed.data,
  };
}

/** The version label a body came with: `body._meta.version` is the pod's own. */
function sentVersionLabel(raw: Record<string, unknown>): string | undefined {
  const label = (raw._meta as { version?: unknown } | undefined)?.version;
  return typeof label === "string" ? label : undefined;
}

/**
 * The body an install reached only through `package.install` works on: for a
 * `catalog` route, the catalog's own definition (`expandCatalogReference`),
 * parsed as any apply body; otherwise the request's own. null = the catalog
 * definition does not parse (a catalog fault, never the caller's).
 */
function namedInstallBody(
  read: {
    raw: Record<string, unknown>;
    body: z.infer<typeof PackageApplySchema>;
  },
  route: NamedInstallRoute
): {
  raw: Record<string, unknown>;
  body: z.infer<typeof PackageApplySchema>;
} | null {
  if (route.kind !== "catalog") return read;
  const raw = expandCatalogReference(read.raw, route);
  const parsed = PackageApplySchema.safeParse(raw);
  return parsed.success ? { raw, body: parsed.data } : null;
}

const CATALOG_DEFINITION_UNREADABLE = {
  code: "CATALOG_DEFINITION_UNREADABLE" as const,
  error:
    "The catalog's definition of this package could not be read, so nothing was installed.",
};

/** A request that only names a template this pod cannot get: why, and no write. */
function catalogReferenceRefused(
  c: Parameters<typeof readJsonBody>[0],
  refused: { kind: "missing" | "unreadable"; slug: string }
) {
  return refused.kind === "missing"
    ? c.json(
        {
          code: "TEMPLATE_NOT_IN_CATALOG",
          error: `The catalog has no "${refused.slug}" for this pod, so nothing was installed.`,
        },
        404
      )
    : c.json(
        {
          code: "CATALOG_UNREADABLE",
          error: `The catalog could not be read, so "${refused.slug}" was not installed. Try again in a moment.`,
        },
        503
      );
}

/** The wire shape of the 409 a refused apply answers. */
function dataChangesNeedConsentBody(
  pending: TemplateDataChange[],
  consent: ReturnType<typeof dataChangeConsent>,
  agent: boolean
) {
  return {
    code: "DATA_CHANGES_NEED_CONSENT" as const,
    error: agent
      ? "This template update changes existing data. Only a person can agree to that: run `synap templates update` and review the changes."
      : "This template update changes existing data. Review the changes and list each one in `acceptDataChanges` to go ahead.",
    dataChanges: pending,
    missing: consent.missing.map((c) => c.opKey),
    destructiveAccepted: consent.destructiveAccepted,
    /**
     * The caller is an agent: its agreement is never enough, whatever it
     * listed. A client says "a person must run this", never "you have not
     * agreed" (which sends the agent round the same command forever).
     */
    needsPerson: agent,
  };
}

/**
 * The kind of a package body that is NOT a workspace, or null.
 *
 * Read from the RAW body: `skill` and `capability` are the CP
 * `packageDefinitionSchema` slots that carry another kind's definition, and
 * `PackageApplySchema` has no slot for either, so zod deletes them before any
 * later check could see them. Neither is ever a workspace-definition field.
 */
export function nonWorkspacePackageKind(
  raw: Record<string, unknown>
): "skill" | "capability" | null {
  const isObject = (v: unknown) =>
    typeof v === "object" && v !== null && !Array.isArray(v);
  if (isObject(raw.skill)) return "skill";
  if (isObject(raw.capability)) return "capability";
  return null;
}

// ─── Route registration ──────────────────────────────────────────────────────

export function registerPackagesRoutes(app: HubHono): void {
  // The hub app is mounted at /api/hub, so routes are registered RELATIVE
  // (like every sibling: /workspaces, /capabilities). An absolute
  // "/api/hub/packages/apply" here double-prefixes to /api/hub/api/hub/... and 404s.
  // Write-free PREVIEW of the create path. A SEPARATE route (not `/apply?dryRun`)
  // on purpose: `/apply` runs `checkPermissionOrPropose` — which can create a
  // GOVERNANCE PROPOSAL and return 202 — plus dependency-resolve, compose, and
  // post-workspace seeding, none of which a read-only preview may trigger.
  // Overloading `/apply` with a flag would fork its whole body; a sibling that
  // just runs the resolver pass keeps both doors honest. Read-only, so no
  // permission gate (nothing is written) — matches the capabilities-reconcile
  // `dryRun` precedent. Covers the TOP-LEVEL definition's create-path resolution
  // (profiles / entityLinks / views); dependency-graph + compose-base preview
  // stay with reconcile's own `dryRun` (a follow-up can thread this through
  // `materializeWorkspaceCore` for full-fidelity dep/compose preview).
  app.post("/packages/preflight", async (c) => {
    if (!hasScope(c.get("scopes"), "hub-protocol.read")) {
      return c.json({ error: "Missing scope: hub-protocol.read" }, 403);
    }
    const userId = c.get("userId");
    const read = await readPackageBody(c);
    if (!read.ok) return read.res;
    let { raw, body } = read;
    // A key the fence admitted on `package.install` alone (an app asking to
    // "Add to my pod"): what the package itself brings (no pod read, no
    // connection state), and the pod's parts said withheld, never empty.
    if (!packagePreflightReadable(getRequestGrant())) {
      // A catalog reference previews the catalog's own definition, the one
      // `/apply` would install (`routeNamedInstall`).
      const namedRoute = await routeNamedInstall({ userId, raw, body });
      const named = namedInstallBody({ raw, body }, namedRoute);
      if (!named) return c.json(CATALOG_DEFINITION_UNREADABLE, 502);
      const contents = await resolvePackageContents(named.body);
      return c.json(
        {
          contents,
          noun: resolvePackageNoun(packageObjectCount(contents)),
          source: namedRoute.kind === "catalog" ? "catalog" : "request",
          pod: {
            status: "withheld",
            reason:
              "Shows what installing adds. You see the rest when you approve it.",
          },
        },
        200
      );
    }
    // A body that only names a template previews what `/apply` would install.
    const reference = await resolveCatalogReference(read);
    if (reference && reference.kind !== "catalog")
      return catalogReferenceRefused(c, reference);
    if (reference) {
      const named = namedInstallBody(read, reference);
      if (!named) return c.json(CATALOG_DEFINITION_UNREADABLE, 502);
      ({ raw, body } = named);
    }
    const composeTarget = await resolvePreflightComposeTarget({
      definition: body,
      userId,
      targetWorkspaceId: body.targetWorkspaceId,
    });
    const checked = await preflightWorkspaceFromDefinition({
      definition: body as unknown as WorkspaceDefinitionInput,
      userId,
      composeTarget,
      dependencyProfiles: await resolveDependencyProfiles(body),
    });
    const refused = await automationsRefusedLines({
      definition: body,
      userId,
      workspaceId: composeTarget?.workspaceId,
    });
    const report = refused.length
      ? { ...checked, notAdded: [...(checked.notAdded ?? []), ...refused] }
      : checked;
    // What an apply would DO — the same lookup and plan `/apply` runs
    // (`previewTemplateApply`), with no lock and no write.
    const packageSlug = body._meta?.slug?.trim() || undefined;
    const apply = await previewTemplateApply({
      userId,
      packageSlug,
      // The version `/apply` converges to: the hash of what was sent, never
      // the caller's label (`appliedPackageVersion`, the same rule).
      packageVersion: appliedPackageVersion(raw),
      proposalId: packageSlug,
      workspaceName: body.workspaceName,
      ...(composeTarget
        ? { compose: { workspaceId: composeTarget.workspaceId } }
        : {}),
    });
    // Template or pack, from what the package holds (`resolvePackageNoun`).
    const noun = resolvePackageNoun(
      packageObjectCount(summarizePackageContents(body))
    );
    // What stands in the way, in words, with what the change would touch.
    const inTheWay = await kindsInTheWaySay(report.profiles.conflicts, userId);
    // The update preview: what data this update would change, counted by the
    // conversion engine's dry run (`[]` for a fresh install). A failed read is
    // reported as such, never as "no changes".
    try {
      const dataChanges = (await updateDataChanges(body)) ?? [];
      return c.json({ ...report, inTheWay, apply, dataChanges, noun }, 200);
    } catch (err) {
      return c.json(
        {
          ...report,
          inTheWay,
          apply,
          noun,
          dataChanges: null,
          dataChangesError: err instanceof Error ? err.message : String(err),
        },
        200
      );
    }
  });

  app.post("/packages/apply", async (c) => {
    const stale = refuseStaleDeviceSession(c);
    if (stale) return stale;
    // A write (it creates/updates workspaces through the gate): a read-only key
    // reached it — no scope was checked here.
    if (!hasScope(c.get("scopes"), "hub-protocol.write")) {
      return c.json({ error: "Missing scope: hub-protocol.write" }, 403);
    }
    const userId = c.get("userId");
    const read = await readPackageBody(c);
    if (!read.ok) return read.res;
    // "Add to my pod" (L7): an install the key reaches only through
    // `package.install` applies a catalog package as the catalog fixes it, or
    // is reviewed (`routeNamedInstall`); every other install is unchanged.
    const namedRoute = await routeNamedInstall({
      userId,
      raw: read.raw,
      body: read.body,
    });
    // The same, asked by a person: the pod reads the template itself.
    const reference =
      namedRoute.kind === "unchanged"
        ? await resolveCatalogReference(read)
        : null;
    if (reference && reference.kind !== "catalog")
      return catalogReferenceRefused(c, reference);
    // An old page's copy of a template never replaces the newer one a space has.
    if (
      namedRoute.kind === "unchanged" &&
      !reference &&
      (await isOutdatedCatalogCopy({ userId, raw: read.raw }))
    )
      return c.json(
        {
          code: "OUTDATED_TEMPLATE_COPY",
          error:
            "This is a former version of the template, and the space already has another one, so nothing was changed. Reload the page you installed from and try again.",
        },
        409
      );
    const named = namedInstallBody(read, reference ?? namedRoute);
    if (!named) return c.json(CATALOG_DEFINITION_UNREADABLE, 502);
    const { raw, body } = named;
    // The pod never trusts a caller's version LABEL: a caller that asks for a
    // stamp gets the version of the definition it actually sent (the CP's own
    // rule, over the RAW body — zod would strip fields the CP hashed). Set on
    // `body` once, so the proposal payload, the create/compose stamp and the
    // post-workspace layers all record the same honest value.
    // See `services/applied-package-version.ts` (incident 2026-10-06).
    if (body._meta?.version !== undefined) {
      body._meta.version = appliedPackageVersion(raw);
    }
    // Honor a body-supplied `agentUserId` (the IS `propose_workspace_template`
    // seam) with the context one as fallback — the canonical governed-write
    // pattern every sibling Hub door already uses (cells/entities/automations).
    // Guarantees an AI-authored install is governed even on a self-hosted IS
    // whose service key can't stamp a context agentUserId. A human install
    // passes neither → behavior unchanged.
    const agentUserId = body.agentUserId ?? c.get("agentUserId") ?? undefined;
    const result: Record<string, unknown> = {};

    // ── Template identity (0308) ─────────────────────────────────────────
    // A template is installed ONCE per pod, keyed by its slug. A body with no
    // `_meta.slug` and no `targetWorkspaceId` has no identity: the approve
    // executor used to fall back to the proposal row id, matched nothing, and
    // minted a second, empty space beside the real one (incident 2026-10-06,
    // `synap market update content-os`). Refused here, before governance.
    if (body.instanceName !== undefined) {
      return c.json(
        {
          error:
            "instanceName is retired: a template is installed once per pod. To use it for a project, link the project to the existing space (`project_use_workspace`).",
        },
        400
      );
    }
    // ── Not a workspace package ──────────────────────────────────────────
    // This door provisions a WORKSPACE for any body with a `_meta.slug`. A
    // skill or capability package body (its definition nests under `skill` /
    // `capability`, slots zod strips below) used to sail through and mint an
    // empty "New Workspace" (incident 2026-10-12: `synap market update` sent
    // the `creative-director` skill here). Checked on `raw`, before governance.
    const otherKind = nonWorkspacePackageKind(raw);
    if (otherKind) {
      return c.json(
        {
          error: `This is a ${otherKind} package, not a workspace: /packages/apply only installs workspaces. Install it with the \`market.install\` verb (kind: "${otherKind}"); an installed one updates through its own reconcile, never here.`,
          reasonCode: "NOT_A_WORKSPACE_PACKAGE",
          kind: otherKind,
          door: "market.install",
        },
        400
      );
    }
    const packageSlug = body._meta?.slug?.trim() || undefined;
    if (!packageSlug && !body.targetWorkspaceId) {
      return c.json(
        {
          error:
            "This package has no `_meta.slug`, so it cannot be installed idempotently. Send the catalog slug in `_meta.slug`, or pass `targetWorkspaceId` to install onto an existing space.",
        },
        400
      );
    }
    const idempotencyKey = packageSlug;
    const workspaceName = body.workspaceName;

    // ── Refused BEFORE governance, for every caller ──────────────────────
    // One space per domain (a second space of a domain is a typed `exists`,
    // never a proposal), then the LIVE preflight against the pod catalog (a
    // structural conflict `force` never bypasses). The same checks every
    // filing door runs: `admitTemplateApply` (services/template-apply/propose).
    const admission = await admitTemplateApply({ userId, body });
    if (!admission.ok && admission.refusal === "one-space-per-domain") {
      // `error` too: every Hub client (IS, CLI) surfaces a 4xx through it.
      return c.json(
        { ...admission.reply, error: admission.reply.guidance },
        409
      );
    }
    if (!admission.ok) {
      const { preflight } = admission;
      const inTheWay = await kindsInTheWaySay(
        preflight.profiles.conflicts,
        userId
      );
      return c.json(
        {
          error: "Preflight validation failed",
          detail:
            preflight.validationErrors.length > 0
              ? preflight.validationErrors.join("; ")
              : preflight.profiles.conflicts.length > 0
                ? `profileKind conflict: ${preflight.profiles.conflicts
                    .map(
                      (cf) =>
                        `${cf.slug} (declared ${cf.declaredKind}, exists as ${cf.existingKind})`
                    )
                    .join(", ")}. ${inTheWay.join(" ")}`
                : "template would not resolve cleanly against the pod catalog",
          validationErrors: preflight.validationErrors,
          conflicts: preflight.profiles.conflicts,
          entityLinks: preflight.entityLinks,
          views: preflight.views,
        },
        422
      );
    }

    // ── Data changes need the person's consent (Contract C) ───────────────
    // BEFORE governance, so nothing is written or proposed while a data change
    // the update depends on is unagreed. An agent can never consent: it gets
    // the same 409 (a proposal would apply the template and leave the data
    // behind, which is exactly the silent path this closes).
    let consent: ReturnType<typeof dataChangeConsent> | null = null;
    let pendingDataChanges: TemplateDataChange[] | null;
    try {
      pendingDataChanges = await updateDataChanges(body);
    } catch (err) {
      return c.json(
        {
          code: "DATA_CHANGES_UNREADABLE",
          error:
            "Could not read the data changes this update depends on, so it was not applied.",
          detail: err instanceof Error ? err.message : String(err),
        },
        503
      );
    }
    if (pendingDataChanges && pendingDataChanges.length > 0) {
      consent = dataChangeConsent(pendingDataChanges, body.acceptDataChanges);
      // An install reached only through `package.install` never runs a data
      // change either: that is the person's call in their own pod.
      const agentMustAsk =
        (!!agentUserId || namedRoute.kind !== "unchanged") &&
        consent.toRun.length > 0;
      if (agentMustAsk || !consent.ok) {
        return c.json(
          dataChangesNeedConsentBody(pendingDataChanges, consent, agentMustAsk),
          409
        );
      }
      // An op rewrites every row of its kind pod-wide — a pod admin's call,
      // the same bar as approving a profile merge (retire-profile.ts).
      if (consent.toRun.length > 0 && !(await isPodAdmin(userId))) {
        return c.json(
          {
            code: "DATA_CHANGES_NEED_POD_ADMIN",
            error:
              "These data changes rewrite things across the whole pod, so only a pod owner or admin can agree to them.",
            dataChanges: pendingDataChanges,
          },
          403
        );
      }
    }

    // ── Permission check ──────────────────────────────────────────────────
    // The ONE filing door (`proposeTemplateApply`): the full body stored as
    // the proposal's `definition` (the approve executor re-applies it), a
    // slug already installed filed as a template UPDATE of that space, and
    // `targetWorkspaceId` as an update of THAT space so RBAC checks the
    // caller's role on it. `composeOntoBaseWorkspace` (reached below) still
    // re-gates via `assertWorkspaceWrite` as defense in depth.
    const filed = await proposeTemplateApply({
      userId,
      agentUserId,
      body,
      catalogFixed: namedRoute.kind === "catalog" || !!reference,
    });
    if (filed.kind === "denied") return c.json({ error: filed.reason }, 403);
    if (filed.kind === "proposed")
      return jsonGoverned(c, {
        status: "proposed",
        proposalId: filed.proposalId,
      });

    // ── Step 0: the consented data changes, BEFORE the template apply ──────
    // Through the conversion engine: one transaction per op, each ledgered,
    // halting at the first failure (nothing after it runs, the template is
    // not applied). Never the destructive tail. If the template apply below
    // fails afterwards, the ops stay applied and ledgered — idempotent, so a
    // retry of this update no longer lists them and only re-applies the template.
    if (consent && consent.toRun.length > 0) {
      const summary = await runConsentedDataChanges(
        sql,
        consent.toRun.map((ch) => ch.opKey)
      );
      const ran = summary.results.map((r) => ({
        opKey: r.opKey,
        status: r.status,
        counts: r.counts,
        ...(r.error ? { error: r.error } : {}),
      }));
      if (summary.hadError) {
        return c.json(
          {
            code: "DATA_CHANGES_FAILED",
            error:
              "A data change failed, so the template was not applied. The changes listed as applied are done and will not run again.",
            dataChanges: { ran, operatorSteps: consent.operatorSteps },
          },
          409
        );
      }
      result.dataChanges = {
        ran,
        operatorSteps: consent.operatorSteps,
        destructiveAccepted: consent.destructiveAccepted,
      };
    } else if (consent && consent.operatorSteps.length > 0) {
      result.dataChanges = {
        ran: [],
        operatorSteps: consent.operatorSteps,
        destructiveAccepted: consent.destructiveAccepted,
      };
    }

    // ── The ONE template apply ────────────────────────────────────────────
    // resolve deps / compose → resolveTarget → plan → layer 1 → layer 2 →
    // finish (`services/template-apply`). This door owns only its governance
    // (above), the engagement project, the audit stamp and the response.
    let applied: TemplateApplyResult;
    try {
      applied = await applyTemplate({
        definition: body as unknown as WorkspaceDefinitionInput,
        layerTwoBody: body as unknown as PackagePostWorkspaceBody &
          Record<string, unknown>,
        actor: { userId, agentUserId, scopes: c.get("scopes") ?? [] },
        source: "packages.apply",
        targetWorkspaceId: body.targetWorkspaceId,
        alwaysRunLayerTwo: true,
        // Hashed over the RAW body: zod would strip fields the CP hashed.
        sentDefinition: raw,
        // A body the pod read by name is the catalog's own; any other was sent.
        ...(namedRoute.kind === "catalog" || reference
          ? { fromCatalog: true }
          : { applySentBody: true, sentLabel: sentVersionLabel(read.raw) }),
        identity: {
          packageSlug: body._meta?.slug,
          packageVersion: body._meta?.version,
          proposalId: idempotencyKey,
          workspaceName,
          templateId: body._meta?.slug ?? undefined,
          workspaceType: body.workspaceType,
        },
        // Engagement project: reuse projectId, or mint/reuse by projectName
        // (human) — once the space exists, before layer 2 stamps onto it.
        beforeLayerTwo: async (homeWorkspaceId) => {
          if (!body.projectId && !body.projectName) return;
          const resolved = await resolveProjectForPackInstall({
            userId,
            agentUserId,
            projectId: body.projectId,
            projectName: body.projectName,
            packageSlug: body._meta?.slug,
            homeWorkspaceId,
          });
          if ("error" in resolved)
            throw new ProjectResolveError(resolved.error);
          result.project = {
            projectId: resolved.projectId,
            created: resolved.created,
            reused: resolved.reused,
          };
          // Apply engagement UI pack into projects.settings.layout (P2 surface).
          if (body.projectSurface && typeof body.projectSurface === "object") {
            const dbConn = await getDb();
            const [existing] = await dbConn
              .select({
                settings: projects.settings,
                workspaceId: projects.workspaceId,
              })
              .from(projects)
              .where(eq(projects.id, resolved.projectId))
              .limit(1);
            // A direct write on the project row: under a key's grant it is
            // `project.update` where the project lives (W1 review). Refused,
            // the install goes on without the surface and says so.
            const denied = await projectSurfaceGrantDenial(
              resolved.projectId,
              existing?.workspaceId ?? null
            );
            if (denied) {
              result.projectSurfaceApplied = false;
              result.projectSurfaceWithheld = denied;
            } else {
              const prev = (existing?.settings ?? {}) as Record<
                string,
                unknown
              >;
              const projectRepo = new ProjectRepository(
                dbConn,
                new EventRepository(sql)
              );
              await projectRepo.update(
                resolved.projectId,
                { settings: { ...prev, layout: body.projectSurface } },
                userId
              );
              result.projectSurfaceApplied = true;
            }
          }
          return { projectId: resolved.projectId };
        },
      });
    } catch (e) {
      if (e instanceof ComposeBaseUnavailableError) {
        // A compose was requested but its base could not be resolved (e.g. a
        // private CP-only base with no built-in template). Do NOT fall back to
        // creating a rogue overlay workspace — surface the reason instead.
        const unresolved = e.dependencies.find((d) => d.relation === "compose");
        return c.json(
          {
            error: "compose base not available",
            detail:
              unresolved?.message ??
              "the compose base template must be installed on the pod first",
            dependencies: e.dependencies,
          },
          422
        );
      }
      if (e instanceof DependencyResolutionError) {
        // Cycle, >1 compose dep, or wrong-kind compose → a clear 422.
        return c.json(
          { error: "Dependency resolution failed", detail: e.message },
          422
        );
      }
      if (
        e instanceof ComposeBaseNotFoundError ||
        e instanceof ComposeOverlayError
      ) {
        return c.json(
          { error: "Compose overlay failed", detail: (e as Error).message },
          httpStatusForTrpcError(e) as never
        );
      }
      // The remaining case is a layer-1 create / re-sync failure.
      return c.json(
        { error: "Workspace creation failed", detail: (e as Error).message },
        httpStatusForTrpcError(e) as never
      );
    }
    const workspaceId = applied.workspaceId;
    const engagementProjectId =
      (result.project as { projectId?: string } | undefined)?.projectId ??
      body.projectId;

    // Surface the resolved dependency graph only when deps were declared —
    // with a top-level rollup of `dependencies[].seedOutcome`, so a caller
    // need not scan the array to answer "did everything seed?". A dependency
    // with no layers to seed is not counted as attempted.
    if (body.dependencies?.length) {
      result.dependencies = applied.dependencies;
      const seedOutcomes = applied.dependencies
        .map((d) => d.seedOutcome)
        .filter((o): o is DependencySeedOutcome => !!o);
      result.seedSummary = {
        attempted: seedOutcomes.length,
        seeded: seedOutcomes.filter((o) => o.status === "seeded").length,
        failed: seedOutcomes
          .filter((o) => o.status === "failed")
          .map((o) => ({ slug: o.slug, error: o.error ?? "unknown error" })),
      };
    }
    if (applied.compose) {
      const report = applied.compose.report;
      result.workspace = {
        status: "composed",
        workspaceId,
        onto: applied.compose.onto,
        reconcile: {
          profilesAdded: report.profiles.added,
          propertiesAdded: report.properties.added.length,
          viewsAdded: report.views.added,
          entityLinksAdded: report.entityLinks.added,
          propertyConflicts: report.properties.conflicts,
          // W4b: the overlay's seeds, adopted by (kind, title) — reported,
          // never silent (created 0 + adopted N = nothing duplicated).
          ...(report.seeds
            ? {
                seeds: {
                  created: report.seeds.entitiesCreated,
                  adopted: report.seeds.entitiesAdopted,
                  relationsCreated: report.seeds.relationsCreated,
                  errors: report.seeds.errors,
                },
              }
            : {}),
        },
      };
    } else {
      result.workspace = {
        status: "created",
        workspaceId,
        // Read `outcome` to tell a new space from an idempotent re-hit that
        // was re-synced (`reconciled`, with its report) or left `unchanged`.
        outcome: applied.outcome,
        ...(applied.layerOne?.reconciled
          ? { reconciled: applied.layerOne.reconciled }
          : {}),
      };
    }
    // A space built just now is announced by the apply itself, log row included.
    if (applied.outcome !== "created")
      auditLog({
        subjectType: "workspace",
        subjectId: workspaceId,
        action: applied.compose ? "update" : "create",
        phase: "completed",
        userId,
        data: {
          templateSlug: body._meta?.slug,
          ...(applied.compose ? { composed: true } : {}),
        },
      });

    // Layer 2, as reported by the ONE apply: a failure is recorded on the
    // space (`failed`, layer 2) and answered — never a 500 once layer 1 exists.
    if (applied.layer2.status === "applied")
      Object.assign(result, applied.layer2.post);
    // A placement naming a playbook/automation that exists nowhere: the
    // template is INCOMPLETE, a typed 422 the CLI can print. The rest of it was
    // applied, and the space exists either way: every refusal names it.
    const incomplete = (result.buttons as ButtonLeftOut[] | undefined)?.find(
      (b) => b.reasonCode === "TEMPLATE_INCOMPLETE"
    );
    if (incomplete) {
      return c.json(
        {
          error: `This template is incomplete: ${incomplete.message}.`,
          reasonCode: incomplete.reasonCode,
          missing: incomplete.missing,
          workspaceId,
        },
        422
      );
    }
    if (applied.layer2.status === "failed") {
      const error = applied.layer2.error;
      // A fixed sentence: the raw cause (DB / connector internals) is in the
      // operator log (`applyTemplate`), never in the response.
      result.layer2 = {
        status: "failed",
        error: layerTwoFailedSentence(body._meta?.slug),
      };
      // The engagement project could not be resolved (the step before
      // layer 2): its message is written for the caller.
      if (error instanceof ProjectResolveError)
        result.projectError = error.message;
    }
    if (applied.finished) {
      if (applied.outcome !== "unchanged")
        result.versionStamped = applied.finished.versionStamped;
      if (applied.finished.templateApply)
        result.templateApply = applied.finished.templateApply;
    }
    // The pod's ONE sentence for why it is not finished (the CLI prints it).
    if (applied.warning) result.templateApplyWarning = applied.warning;
    if (applied.guidesOff) result.guidesOff = applied.guidesOff;

    // Stamp uses-edges onto every resolved require/compose workspace (shared
    // domains the engagement spans). Main workspace is stamped in post above;
    // deps may only have been "found" without a post-workspace call.
    if (engagementProjectId && Array.isArray(result.dependencies)) {
      const dbConn = await getDb();
      const depIds = (result.dependencies as Array<{ workspaceId?: string }>)
        .map((d) => d.workspaceId)
        .filter((id): id is string => typeof id === "string");
      for (const depWsId of depIds) {
        if (depWsId === workspaceId) continue;
        await linkProjectToWorkspace(dbConn, {
          projectId: engagementProjectId,
          workspaceId: depWsId,
          userId,
        });
      }
    }

    // Template or pack, from what the package holds (`resolvePackageNoun`).
    result.noun = resolvePackageNoun(
      packageObjectCount(summarizePackageContents(body))
    );
    return c.json(result, 201);
  });
}
