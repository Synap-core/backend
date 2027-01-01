/**
 * createWorkspaceFromDefinition
 *
 * Server-side workspace creation from a PackageDefinition.
 * Mirrors the frontend's 9-step useCreateWorkspaceFromProposal flow
 * but runs entirely on the backend in a single call.
 *
 * Does NOT enqueue workspace-init — the caller (API layer) handles that
 * since the database package must not depend on @synap/jobs.
 */

import { getDb, sql } from "../client-pg.js";
import { eq, sql as drizzleSql } from "drizzle-orm";
import { EventRepository } from "../repositories/event-repository.js";
import { holdNoticesUntilCommit } from "./request-write-context.js";
import type { MessageFactTx } from "./emit-message-event.js";
import { WorkspaceRepository } from "../repositories/workspace-repository.js";
import { WorkspaceMemberRepository } from "../repositories/workspace-member-repository.js";
import { templateStateSettings, writeTemplateState } from "./template-state.js";
import { VIEW_NAME_STAMP_KEY } from "./template-item-name.js";
import { kindNameStamps } from "./template-names.js";
import {
  definitionInLanguage,
  readTemplateLabelsHere,
} from "./template-definition-labels.js";
import {
  ProfileRepository,
  declaredProfilePresentation,
  setProfilePresentation,
} from "../repositories/profile-repository.js";
import { ProfileScope } from "../schema/profiles.js";
import { resolveProfileForApply } from "./resolve-profile-for-apply.js";
import { SYSTEM_PROFILE_SLUGS } from "./ensure-system-profiles.js";
import {
  leaveOutDeletedTypes,
  leftOutItems,
  type LeftOutItems,
} from "./leave-out-deleted-types.js";
import {
  declaredTargetConstraints,
  resolvePropertyTargetProfiles,
} from "./resolve-property-target-profiles.js";
import { resolvePropertyRelationDefs } from "./resolve-property-relation-defs.js";
import {
  applyTemplatePropertyRoles,
  emptyTemplatePropertyRolesReport,
} from "./apply-template-property-roles.js";
import { normalizeProfileScope } from "./normalize-profile-scope.js";
import {
  declareLifecycle,
  withLifecycleOptions,
  LifecycleDeclarationError,
} from "../services/lifecycle/declare-lifecycle.js";
import {
  buildStoredConstraints,
  readStoredEnumOptions,
} from "./property-enum.js";
import type { PropertyValueType } from "../schema/property-defs.js";
import { asPropertyInputType } from "../schema/property-defs.js";
import { PropertyDefRepository } from "../repositories/property-def-repository.js";
import { ProfilePropertyRepository } from "../repositories/profile-property-repository.js";
import { ViewRepository } from "../repositories/view-repository.js";
import { views } from "../schema/views.js";
import { entities, onboardingSeedSystemData } from "../schema/entities.js";
import { EntityRepository } from "../repositories/entity-repository.js";
import { RelationRepository } from "../repositories/relation-repository.js";
import { startOfNewPath } from "../services/lifecycle/start-of-new-path.js";
import { setLifecycleInitialStatus } from "../services/lifecycle/lifecycle-def-guard.js";
import { withRequiredLinkMark } from "./required-link-mark.js";
import { RelationDefRepository } from "../repositories/relation-def-repository.js";
import { ProfileRelationRepository } from "../repositories/profile-relation-repository.js";
import { entityTemplates } from "../schema/entity-templates.js";
import type {
  WorkspaceLayoutConfig,
  WorkspaceSettings,
} from "../schema/workspaces.js";
import type { WorkspaceStartPage } from "@synap-core/types/workspaces/settings";
import { isHomeDocumentType } from "@synap-core/types/workspaces";
import { parseDeclaredReads } from "@synap-core/types/cell-bridge";
import { createLogger } from "@synap-core/core";
import { resolveWorkspacePrimarySurface } from "./workspace-primary-surface.js";
import { seedKindTitleKey, seedRefAliasIndex } from "./seed-refs.js";
import { projectTemplateIntent } from "./workspace-intent.js";
import {
  installTemplateDocuments,
  resolveDocumentSidebarItem,
} from "./template-documents.js";

const logger = createLogger({ module: "create-workspace-from-definition" });

/**
 * The definition shape (`WorkspaceDefinitionInput` and the automation / command
 * inputs it carries) is declared once in
 * `@synap-core/types/workspaces/definition` — the wire shape templates and
 * clients build — and re-exported here. The zod below is this door's validator.
 */
import type { WorkspaceDefinitionInput } from "@synap-core/types/workspaces/definition";

export type {
  WorkspaceAutomationInput,
  WorkspaceCommandInput,
  WorkspaceDefinitionInput,
} from "@synap-core/types/workspaces/definition";

/**
 * State required to resume a previously-failed workspace creation.
 * Obtained from `workspace.settings.completedSteps` + `workspace.id`.
 */
export interface ResumeState {
  /** ID of the existing workspace that failed mid-provisioning. */
  workspaceId: string;
  /** Steps that completed before the failure (from settings.completedSteps). */
  completedSteps: string[];
}

export interface CreateFromDefinitionOptions {
  definition: WorkspaceDefinitionInput;
  userId: string;
  packageSlug?: string;
  packageVersion?: string;
  workspaceName?: string;
  createdBy: "user" | "provisioning" | "plugin";
  /** Optional system slug written atomically into settings on creation (e.g. "pod-admin"). */
  systemSlug?: string;
  /** ID of the template from the control plane registry (for audit trail). */
  templateId?: string;
  /** Human-readable name of the template (stored in settings for workspace-init). */
  templateName?: string;
  /**
   * Semantic role of the workspace within the pod.
   * - "personal"     — user's curated space (default)
   * - "agent"        — AI staging area (no proposal flow required)
   * - "project"      — scoped project context
   * - "operational"  — system/admin workspace
   */
  workspaceType?: "personal" | "agent" | "project" | "operational";
  /**
   * For agent workspaces: the userId (userType="agent") that owns this workspace.
   */
  linkedAgentId?: string;
  /**
   * Optional progress callback. Called after each major step completes successfully.
   * @param step  - machine-readable step key
   * @param pct   - completion percentage (0–100)
   * @param label - human-readable label for display
   */
  onProgress?: (step: string, pct: number, label: string) => void;
  /**
   * When set, resumes a previously-failed workspace creation instead of creating
   * a new workspace. Steps listed in completedSteps are skipped (state is rebuilt
   * from the DB) and execution continues from the first incomplete step.
   */
  resumeFrom?: ResumeState;
  /**
   * Profiles the definition's workspace dependencies declare (transitively),
   * from their templates — see `withDependencyProfileReferences`. A slug the
   * definition references but does not declare resolves when one of them
   * declares it POD-WIDE (`scope: shared`): the publish rule for a `require`d
   * base (`collectBaseProfileSlugs`). Absent ⇒ declared + system slugs only.
   */
  dependencyProfiles?: ReadonlyArray<DependencyProfileDeclaration>;
  /**
   * Owe the new space's fact in the transaction that inserts its row, so the
   * space and its announcement commit together or not at all. Handed in by the
   * caller (this package cannot import the event door). Not called on a resume
   * past the "workspace" step: that row exists, and its fact was owed with it.
   */
  oweBirth?: (tx: MessageFactTx, workspaceId: string) => Promise<unknown>;
}

/** One profile as a dependency's template declares it. */
export type DependencyProfileDeclaration = NonNullable<
  WorkspaceDefinitionInput["profiles"]
>[number];

/**
 * Add a REFERENCE declaration for each slug the definition references (view
 * scope, seed, entityLink) without declaring it, when one of its dependencies
 * declares that slug pod-wide: `{ slug, displayName, scope, entityScope,
 * profileKind, properties: [] }`, the dependency's identity with no body. It
 * is exactly what a template author writes by hand for a kind it borrows
 * (crm's `audience`), so the create loop resolves it through the ONE dedup
 * door (`resolveProfileForApply`: the dependency's live row reused and granted
 * to the new space — shared kinds are grant-gated) and its links land in
 * `profileMap` like any declared slug. Widening the cross-reference check
 * alone would turn the 422 into a link step that cannot find the profile.
 *
 * Only a POD-WIDE declaration crosses: a `require`d base is its own workspace,
 * and a kind private to it (`scope: workspace`) is unreachable from another
 * space (the publish rule's `podWideOnly`). A slug no dependency declares
 * pod-wide is left alone, and still refused.
 */
export function withDependencyProfileReferences(
  def: WorkspaceDefinitionInput,
  dependencyProfiles: ReadonlyArray<DependencyProfileDeclaration> = []
): WorkspaceDefinitionInput {
  if (dependencyProfiles.length === 0) return def;
  const references: DependencyProfileDeclaration[] = [];
  for (const slug of unresolvedProfileReferences(def)) {
    const declared = dependencyProfiles.find(
      (p) =>
        p.slug === slug &&
        normalizeProfileScope(p.scope) === ProfileScope.SHARED
    );
    if (!declared) continue;
    references.push({
      slug,
      displayName: declared.displayName || slug,
      scope: declared.scope,
      ...(declared.entityScope ? { entityScope: declared.entityScope } : {}),
      ...(declared.profileKind ? { profileKind: declared.profileKind } : {}),
      properties: [],
    });
  }
  if (references.length === 0) return def;
  return { ...def, profiles: [...(def.profiles ?? []), ...references] };
}

/**
 * Slugs the definition references (view scopes, seeds, entityLinks) that are
 * neither declared in it nor system profiles — the ones the cross-reference
 * check would refuse unless something outside the definition resolves them.
 */
export function unresolvedProfileReferences(
  def: WorkspaceDefinitionInput
): string[] {
  // A definition the schema refuses borrows nothing: its arrays cannot be
  // read, and the schema check reports it (this runs before that check).
  if (!WorkspaceDefinitionSchema.safeParse(def).success) return [];
  const declared = new Set((def.profiles ?? []).map((p) => p.slug));
  return [...referencedProfileSlugs(withSeedAlias(def))].filter(
    (s) => !declared.has(s) && !SYSTEM_PROFILE_SLUGS.has(s)
  );
}

/**
 * The SYSTEM profiles the definition references (view scope, seed, entityLink)
 * without declaring them, resolved to their rows BEFORE the workspace row is
 * written (Synap report c2ba1917). The cross-reference check and the preflight
 * both treat a system slug as resolved ("every pod seeds it"), but the create
 * loop fills `profileMap` from the declared profiles only, so the official
 * `operations` (company, person, deal), `finance` (company, person) and
 * `content-os` (file) threw "Profile slug 'company' was not found in
 * profileMap after profile creation — this is a bug" at the relations step,
 * after writing an empty space. Read through the same lens the reconcile
 * resolves an undeclared slug with (`getBySlug(s)ForWorkspace`: a system row is
 * visible from every workspace). A system slug the pod does not carry is a
 * failure HERE, before any write — never a half-built space.
 */
async function resolveUndeclaredSystemProfiles(
  def: WorkspaceDefinitionInput,
  workspaceId: string,
  label: string
): Promise<Record<string, string>> {
  const declared = new Set((def.profiles ?? []).map((p) => p.slug));
  const slugs = [...referencedProfileSlugs(def)].filter(
    (s) => !declared.has(s) && SYSTEM_PROFILE_SLUGS.has(s)
  );
  if (slugs.length === 0) return {};
  const found = await new ProfileRepository(
    await getDb()
  ).getBySlugsForWorkspace(slugs, workspaceId);
  const missing = slugs.filter((s) => !found.has(s));
  if (missing.length > 0) {
    throw new Error(
      `Definition validation failed for '${label}': system profile${missing.length > 1 ? "s" : ""} ${missing
        .map((s) => `'${s}'`)
        .join(
          ", "
        )} not found on this pod (seeded at boot by ensureSystemProfiles)`
    );
  }
  return Object.fromEntries(slugs.map((s) => [s, found.get(s)!.id]));
}

// ─── Definition validation ────────────────────────────────────────────────────
import { z } from "zod";

const WorkspaceDefinitionSchema = z
  .object({
    workspaceName: z.string().optional(),
    description: z.string().optional(),
    profiles: z.array(z.record(z.string(), z.unknown())).optional(),
    suggestedEntities: z.array(z.record(z.string(), z.unknown())).optional(),
    seedEntities: z.array(z.record(z.string(), z.unknown())).optional(),
    bentoLayout: z.array(z.record(z.string(), z.unknown())).optional(),
    bentoViewBlocks: z.array(z.record(z.string(), z.unknown())).optional(),
    bentoViewName: z.string().optional(),
    views: z.array(z.record(z.string(), z.unknown())).optional(),
    documents: z.array(z.record(z.string(), z.unknown())).optional(),
    suggestedRelations: z.array(z.record(z.string(), z.unknown())).optional(),
    entityLinks: z.array(z.record(z.string(), z.unknown())).optional(),
    displayTemplates: z.array(z.record(z.string(), z.unknown())).optional(),
    profileEntityBentoTemplates: z.record(z.string(), z.unknown()).optional(),
    layoutConfig: z.record(z.string(), z.unknown()).optional(),
    onboarding: z.record(z.string(), z.unknown()).optional(),
    workspaceSubtype: z.string().optional(),
    workspaceVisibility: z.string().optional(),
    workspaceCapabilities: z.array(z.string()).optional(),
    // Transport for the declared-intent sink — see `WorkspaceDefinitionInput.taskIntents`.
    taskIntents: z.array(z.string()).optional(),
    crm: z
      .object({
        surface: z.enum(["pipeline", "full"]),
        postWin: z.enum(["handoff", "client"]),
      })
      .optional(),
    sourceRoles: z.record(z.string(), z.unknown()).optional(),
    defaultSources: z.record(z.string(), z.unknown()).optional(),
  })
  .catchall(z.unknown());

/**
 * Validate definition structure before touching the DB.
 * Catches cross-reference errors (unknown profile slugs in views/entities/links)
 * so we fail fast with a descriptive error instead of a cryptic DB failure mid-way.
 */
function validateDefinition(
  def: WorkspaceDefinitionInput,
  label: string
): void {
  const parsed = WorkspaceDefinitionSchema.safeParse(def);
  if (!parsed.success) {
    const errorMsg = parsed.error.issues
      .map((i) => `${i.path.join(".")}: ${i.message}`)
      .join(", ");
    throw new Error(
      `Definition validation failed for '${label}': Schema error: ${errorMsg}`
    );
  }

  const errors = collectCrossRefErrors(def);

  if (errors.length > 0) {
    throw new Error(
      `Definition validation failed for '${label}' (${errors.length} error${errors.length > 1 ? "s" : ""}):\n` +
        errors.map((e) => `  • ${e}`).join("\n")
    );
  }
}

/**
 * Collect the cross-reference errors validated AFTER the Zod schema passes —
 * unknown profile slugs referenced from views / entities / links, missing
 * required fields, duplicate slugs. Returns [] when structurally sound.
 *
 * Extracted so the write-free `preflightWorkspaceFromDefinition` door reports
 * the SAME structural failures the create door throws on — one source of truth,
 * never a second re-implementation that could drift.
 */
function collectCrossRefErrors(
  def: WorkspaceDefinitionInput,
  /**
   * Slugs the apply resolves OUTSIDE this definition — only ever non-empty on a
   * COMPOSE apply (see `PreflightComposeTarget`). The create door passes nothing:
   * its entityLink step reads `profileMap` only, so it genuinely cannot resolve
   * a slug it did not declare (beyond the system profiles).
   */
  externallyResolved: ReadonlySet<string> = new Set()
): string[] {
  const errors: string[] = [];
  const definedSlugs = new Set<string>();

  for (const p of def.profiles ?? []) {
    if (!p.slug) {
      errors.push(`A profile is missing the required 'slug' field`);
      continue;
    }
    if (!p.displayName)
      errors.push(`Profile '${p.slug}': missing required 'displayName'`);
    if (definedSlugs.has(p.slug))
      errors.push(`Profile slug '${p.slug}' is duplicated`);
    definedSlugs.add(p.slug);
  }

  // A referenced profile resolves if it is declared in THIS definition OR is a
  // pod-wide system profile every pod seeds (company/person/task/…). Matches the
  // PUBLISH-time allow-list (`@synap-core/workspace-templates` `SYSTEM_PROFILES`)
  // so a template that publishes green also applies green — a template legitimately
  // references system profiles without re-declaring them. Kept separate from
  // `definedSlugs` so a definition that DOES re-declare `person` (to overlay
  // props) is still allowed and not flagged as a duplicate.
  // A COMPOSE apply additionally resolves the slugs its base contributes
  // (`externallyResolved`) — the compose half of the publish rule.
  const known = (s: string) =>
    definedSlugs.has(s) ||
    SYSTEM_PROFILE_SLUGS.has(s) ||
    externallyResolved.has(s);

  for (const v of def.views ?? []) {
    const vname = v.name ?? v.displayName ?? "(unnamed)";
    for (const s of [v.scopeProfileSlug, ...(v.scopeProfileSlugs ?? [])].filter(
      Boolean
    ) as string[]) {
      if (!known(s)) {
        errors.push(
          `View '${vname}': scopeProfile '${s}' not in definition.profiles or system profiles`
        );
      }
    }
  }

  for (const e of def.suggestedEntities ?? []) {
    if (!e.profileSlug) {
      errors.push(`Entity '${e.title}': missing required 'profileSlug'`);
      continue;
    }
    if (!known(e.profileSlug)) {
      errors.push(
        `Entity '${e.title}': profileSlug '${e.profileSlug}' not in definition.profiles or system profiles`
      );
    }
  }

  for (const link of def.entityLinks ?? []) {
    if (!known(link.sourceProfileSlug)) {
      errors.push(
        `entityLink: sourceProfileSlug '${link.sourceProfileSlug}' not in definition.profiles or system profiles`
      );
    }
    if (!known(link.targetProfileSlug)) {
      errors.push(
        `entityLink: targetProfileSlug '${link.targetProfileSlug}' not in definition.profiles or system profiles`
      );
    }
  }

  // Template documents (`utils/template-documents.ts`): one per slug, each with
  // a name, and every document sidebar item naming one of them. A COMPOSE
  // apply may name a document its base carries, so that last check is the
  // create door's only.
  const documentSlugs = new Set<string>();
  for (const d of def.documents ?? []) {
    if (!d?.slug) {
      errors.push(`A document is missing the required 'slug' field`);
      continue;
    }
    if (!d.title?.trim())
      errors.push(`Document '${d.slug}': missing required 'title'`);
    if (documentSlugs.has(d.slug))
      errors.push(`Document slug '${d.slug}' is duplicated`);
    documentSlugs.add(d.slug);
    if (d.type !== undefined && !isHomeDocumentType(d.type))
      errors.push(
        `Document '${d.slug}': type '${String(d.type)}' is not 'markdown' or 'html'`
      );
    if (d.reads !== undefined) {
      if (d.type !== "html")
        errors.push(
          `Document '${d.slug}': only an html page declares reads (type: html)`
        );
      else {
        const parsed = parseDeclaredReads(d.reads);
        if (!parsed.ok) errors.push(`Document '${d.slug}': ${parsed.error}`);
      }
    }
  }
  if (externallyResolved.size === 0) {
    for (const item of def.layoutConfig?.sidebarItems ?? []) {
      if (item.kind !== "document" || item.documentId) continue;
      if (!item.documentSlug || !documentSlugs.has(item.documentSlug)) {
        errors.push(
          `sidebarItem '${item.label ?? item.documentSlug ?? "(document)"}': documentSlug '${item.documentSlug ?? ""}' not in definition.documents`
        );
      }
    }
    // A page Home (founder, 29 Dec 2026) names a page this template ships; an
    // HTML page Home declares what it reads.
    const home = def.layoutConfig?.primarySurface;
    if (home?.kind === "document") {
      const doc = (def.documents ?? []).find(
        (d) => d?.slug === home.documentSlug
      );
      if (!doc)
        errors.push(
          `layoutConfig.primarySurface: documentSlug '${home.documentSlug}' not in definition.documents`
        );
      else if (doc.type === "html" && doc.reads === undefined)
        errors.push(
          `layoutConfig.primarySurface: the page '${home.documentSlug}' is the Home and declares no reads`
        );
    }
  }

  return errors;
}

export interface CreateFromDefinitionResult {
  workspaceId: string;
  profileIds: string[];
  viewIds: string[];
  entityIds: string[];
  /** What the build left out, and why, one line each. */
  notAdded?: string[];
  /** The types deleted on this pod, and all that was left out with them. */
  leftOut?: LeftOutItems;
  /**
   * The template version this create materialized — NOT written. Layer 1 alone
   * never earns the stamp: the caller runs layer 2 and hands this to the ONE
   * finisher (`finishTemplateApply`, api), which stamps it and marks the space
   * "active" only when layer 2 converged. The space is left "pending" until then.
   */
  pendingVersionStamp?: string;
  /**
   * The start page the definition declares, resolved (a view name to its id),
   * or null when it declares none. NOT written to `settings.layout`: the api
   * caller makes it the space's Home through the one store (`setScopeHome`).
   * Absent when the definition has no `primarySurface` key.
   */
  startPage?: WorkspaceStartPage | null;
}

/**
 * Write-free preview of what `createWorkspaceFromDefinition` WOULD do to the pod
 * catalog — computed by running the REAL create-path resolver
 * (`resolveProfileForApply`) with `dryRun:true`, so a template author (notably
 * an AI that can't dogfood) sees profileKind conflicts and other resolution
 * failures at install time BEFORE anything is written.
 *
 * The shape mirrors `ReconcileReport` where the two overlap — the resolver is
 * the ONE shared door, so `create`/`reused`/`conflicts`/`deferred` mean exactly
 * what the create loop and the reconcile loop do with the same `resolution`.
 */
export interface WorkspacePreflightReport {
  dryRun: true;
  /**
   * `true` when the apply would complete with NO skips/orphans: no structural
   * validation errors, no profileKind conflicts, no unresolved entityLinks, no
   * scope-orphaned views. `deferred` and `scopeConflicts` are ADVISORY (the
   * apply still succeeds) and do NOT flip this false.
   */
  ok: boolean;
  /**
   * What the install will leave out because a person deleted a type on this
   * pod, one line each. The person reads it before they say yes; it does not
   * flip `ok`. Absent: nothing is.
   */
  notAdded?: string[];
  /** Structural / cross-reference errors (same set the create door throws on). */
  validationErrors: string[];
  profiles: {
    /** Slugs that don't exist pod-wide → a fresh profile would be CREATED. */
    create: string[];
    /** Slugs resolving to an existing pod profile (grant / promote-and-share). */
    reused: string[];
    /**
     * Declared slug matches an existing profile of a DIFFERENT profileKind
     * (kind vs role). The create door SKIPS these entirely — never overlaid,
     * never mutated. The load-bearing thing a template author must see.
     */
    conflicts: Array<{
      slug: string;
      existingKind: string;
      declaredKind: string;
    }>;
    /**
     * A same-slug profile exists but could not be safely promoted to shared
     * (another user's private row, or the pod-wide seat is held by a
     * soft-deleted shared row), so a DUPLICATE workspace-scoped profile would be
     * created. Advisory — the apply still succeeds.
     */
    deferred: Array<{ slug: string; reason: string }>;
    /**
     * Declared `scope`/`entityScope` on a REUSED slug diverges from the live
     * row. Advisory: the row is reused untouched, the declared scope NOT applied
     * (the first creator owns placement/visibility).
     */
    scopeConflicts: Array<{
      slug: string;
      existingScope: string;
      declaredScope: string;
      existingEntityScope: string;
      declaredEntityScope: "pod" | "workspace" | null;
    }>;
  };
  /**
   * entityLinks whose source or target profile would NOT resolve (because that
   * profile is a kind CONFLICT and gets skipped) — the relation would be
   * silently dropped at apply. `"source → target (type)"`.
   */
  entityLinks: { unresolved: string[] };
  /**
   * Structured views that declare a `scopeProfileSlug(s)` where NONE resolve
   * (the scoping profile is a skipped conflict) — the view would be created
   * scope-less (orphaned). View name.
   */
  views: { wouldOrphan: string[] };
}

/**
 * Run the create-path resolver against the live pod catalog WITHOUT writing —
 * validate structurally, then resolve every declared profile via the shared
 * `resolveProfileForApply({ dryRun:true })` door, and derive which entityLinks
 * and views would fail to resolve as a consequence.
 *
 * WRITE-FREE by construction: it creates no workspace/member/profile/view row.
 * `resolveProfileForApply` gates every grant/promote/reactivate write behind
 * `!opts.dryRun`, so with `dryRun:true` it issues reads only. To model a BRAND-
 * NEW empty workspace (which is what a create provisions), the resolver is given
 * a fresh random `workspaceId`: no grants and no workspace-scoped rows exist for
 * it, exactly the lens a just-created workspace has — so system/shared profiles
 * resolve pod-wide (reuse) precisely as they would on a real create.
 */
/**
 * Where a COMPOSE apply layers this definition, as far as profile-slug
 * resolution is concerned. Absent ⇒ the apply CREATES a workspace, and only
 * declared + system slugs resolve (the create door's entityLink step reads
 * `profileMap` only).
 *
 * A compose apply reconciles the definition ONTO a workspace
 * (`composeOntoBaseWorkspace` → `reconcileWorkspaceFromDefinition`), whose
 * entityLink step resolves a slug the definition does not declare through the
 * target's live lens (`profileRepo.getBySlugForWorkspace`). The preflight must
 * agree with that, or every overlay linking to its base's kinds is uninstallable
 * although it publishes green (business-model → foundation's offer/audience).
 *
 *   - `workspaceId`: the target already exists (`--onto`, or a declared compose
 *     base the user already has). Resolved through the SAME lens reconcile uses.
 *   - `baseProfileSlugs`: the compose base does not exist yet — the dependency
 *     step will install it from its template first. The caller passes that
 *     template's vocabulary (compose closure: every profile of the base and of
 *     ITS compose bases, which all land in the one workspace).
 */
export interface PreflightComposeTarget {
  workspaceId?: string;
  /**
   * A pack: its dependencies are installed before it lands, on `workspaceId` or
   * on the space one of them makes. What they bring to that space is in
   * `baseProfileSlugs`; what they declare pod-wide (`dependencyProfiles`)
   * resolves too.
   */
  dependenciesFirst?: true;
  baseProfileSlugs?: Iterable<string>;
  /**
   * The base the dependency step will CREATE from its template (not installed
   * yet: the bottom of the compose chain). The apply builds it through the
   * create door, whose cross-reference check refuses it with a 422; the
   * preflight runs that same check on it (with the base's own
   * `dependencyProfiles`), so an ok:true can no longer precede that refusal.
   */
  baseDefinition?: {
    label: string;
    definition: WorkspaceDefinitionInput;
    dependencyProfiles?: ReadonlyArray<DependencyProfileDeclaration>;
  };
}

/** Some templates use `seedEntities` instead of `suggestedEntities`. */
function withSeedAlias(
  def: WorkspaceDefinitionInput
): WorkspaceDefinitionInput {
  return {
    ...def,
    suggestedEntities: def.suggestedEntities ?? def.seedEntities,
  };
}

/** Every profile slug a definition REFERENCES (view scopes, seeds, entityLinks). */
function referencedProfileSlugs(def: WorkspaceDefinitionInput): Set<string> {
  const out = new Set<string>();
  for (const v of def.views ?? []) {
    for (const s of [v.scopeProfileSlug, ...(v.scopeProfileSlugs ?? [])])
      if (s) out.add(s);
  }
  for (const e of def.suggestedEntities ?? [])
    if (e.profileSlug) out.add(e.profileSlug);
  for (const l of def.entityLinks ?? []) {
    if (l.sourceProfileSlug) out.add(l.sourceProfileSlug);
    if (l.targetProfileSlug) out.add(l.targetProfileSlug);
  }
  return out;
}

export async function preflightWorkspaceFromDefinition(opts: {
  definition: WorkspaceDefinitionInput;
  userId: string;
  /** Set when the apply COMPOSES (see `PreflightComposeTarget`). */
  composeTarget?: PreflightComposeTarget;
  /**
   * The create door's `dependencyProfiles`. Ignored on a compose apply, except
   * a pack's (`dependenciesFirst`): it reconciles onto the base and resolves an
   * undeclared slug through that workspace's lens only.
   */
  dependencyProfiles?: ReadonlyArray<DependencyProfileDeclaration>;
}): Promise<WorkspacePreflightReport> {
  const { userId } = opts;
  const { randomUUID } = await import("crypto");

  // Same normalization the create door applies (aliases, then references).
  let definition = withDependencyProfileReferences(
    withSeedAlias(opts.definition),
    opts.composeTarget && !opts.composeTarget.dependenciesFirst
      ? []
      : opts.dependencyProfiles
  );

  const report: WorkspacePreflightReport = {
    dryRun: true,
    ok: false,
    validationErrors: [],
    profiles: {
      create: [],
      reused: [],
      conflicts: [],
      deferred: [],
      scopeConflicts: [],
    },
    entityLinks: { unresolved: [] },
    views: { wouldOrphan: [] },
  };

  // ── 1. Structural validation (same rules the create door throws on) ─────────
  const parsed = WorkspaceDefinitionSchema.safeParse(definition);
  if (!parsed.success) {
    report.validationErrors = [
      "Schema error: " +
        parsed.error.issues
          .map((i) => `${i.path.join(".")}: ${i.message}`)
          .join(", "),
    ];
    return report; // definition shape is unreliable — cannot safely resolve
  }
  // ── 1b. Compose apply: slugs the base contributes (see PreflightComposeTarget)
  const externallyResolved = new Set<string>(
    opts.composeTarget?.baseProfileSlugs ?? []
  );
  const lensWorkspaceId = opts.composeTarget?.workspaceId;
  let profileRepo: ProfileRepository | undefined;
  if (lensWorkspaceId) {
    profileRepo = new ProfileRepository(await getDb());
    const declared = new Set((definition.profiles ?? []).map((p) => p.slug));
    for (const slug of referencedProfileSlugs(definition)) {
      if (
        declared.has(slug) ||
        SYSTEM_PROFILE_SLUGS.has(slug) ||
        externallyResolved.has(slug)
      )
        continue;
      // The exact lookup reconcile's entityLink step falls back to.
      if (await profileRepo.getBySlugForWorkspace(slug, lensWorkspaceId))
        externallyResolved.add(slug);
    }
  }

  const base = opts.composeTarget?.baseDefinition;
  const crossRef = [
    ...collectCrossRefErrors(definition, externallyResolved),
    // The compose base's create, checked as the create door checks it.
    ...(base
      ? collectCrossRefErrors(
          withDependencyProfileReferences(
            withSeedAlias(base.definition),
            base.dependencyProfiles
          )
        ).map((e) => `Compose base '${base.label}': ${e}`)
      : []),
  ];
  if (crossRef.length > 0) {
    report.validationErrors = crossRef;
    return report; // slugs referenced don't exist — resolution would double-report
  }

  // ── 2. Resolve every profile write-free against the live pod catalog ────────
  profileRepo ??= new ProfileRepository(await getDb());
  // Fresh empty-workspace lens: models exactly what a create provisions.
  const workspaceId = randomUUID();
  const leftOut = await leaveOutDeletedTypes(await getDb(), {
    definition,
    workspaceId: lensWorkspaceId ?? workspaceId,
    userId,
  });
  definition = leftOut.definition;
  if (leftOut.lines.length > 0) report.notAdded = leftOut.lines;
  /**
   * Slugs that WOULD land in the create loop's profileMap (everything but a
   * conflict). Pre-seeded with the pod-wide system profiles: they always exist
   * pod-wide, so an entityLink or view that references `company`/`person`/… (and
   * never declares it) resolves at apply — without this seed the soft checks
   * below would wrongly flag those as unresolved and keep `ok:false` (422).
   */
  const resolvedSlugs = new Set<string>([
    ...SYSTEM_PROFILE_SLUGS,
    // A compose base's slugs resolve at apply exactly as the cross-ref check
    // above accepted them — never re-flag them as unresolved links/orphans.
    ...externallyResolved,
  ]);

  for (const profile of definition.profiles ?? []) {
    const scope = normalizeProfileScope(profile.scope);
    const resolution = await resolveProfileForApply(profileRepo, {
      slug: profile.slug,
      declaredScope: scope,
      declaredScopeExplicit: profile.scope !== undefined,
      declaredEntityScope: profile.entityScope,
      declaredKind: profile.profileKind,
      workspaceId,
      actorUserId: userId,
      dryRun: true,
    });

    if (resolution.conflict) {
      report.profiles.conflicts.push(resolution.conflict);
      continue; // create door skips it → slug never enters profileMap
    }
    resolvedSlugs.add(profile.slug);
    if (resolution.scopeConflict)
      report.profiles.scopeConflicts.push(resolution.scopeConflict);
    if (resolution.profile) {
      report.profiles.reused.push(profile.slug);
    } else if (resolution.promotionDeferred) {
      report.profiles.deferred.push({
        slug: profile.slug,
        reason: resolution.deferredReason ?? "not-promotable",
      });
    } else {
      report.profiles.create.push(profile.slug);
    }
  }

  // ── 3. entityLinks whose endpoints won't resolve (skipped-conflict profile) ─
  for (const link of definition.entityLinks ?? []) {
    if (
      !resolvedSlugs.has(link.sourceProfileSlug) ||
      !resolvedSlugs.has(link.targetProfileSlug)
    ) {
      report.entityLinks.unresolved.push(
        `${link.sourceProfileSlug} → ${link.targetProfileSlug} (${link.type})`
      );
    }
  }

  // ── 4. Views whose declared scope profile(s) won't resolve → scope-orphaned ─
  for (const view of definition.views ?? []) {
    const name = view.name ?? view.displayName ?? "(unnamed)";
    const declaredScopeSlugs = [
      view.scopeProfileSlug,
      ...(view.scopeProfileSlugs ?? []),
    ].filter(Boolean) as string[];
    if (
      declaredScopeSlugs.length > 0 &&
      !declaredScopeSlugs.some((s) => resolvedSlugs.has(s))
    ) {
      report.views.wouldOrphan.push(name);
    }
  }

  report.ok =
    report.validationErrors.length === 0 &&
    report.profiles.conflicts.length === 0 &&
    report.entityLinks.unresolved.length === 0 &&
    report.views.wouldOrphan.length === 0;

  return report;
}

export async function createWorkspaceFromDefinition(
  opts: CreateFromDefinitionOptions
): Promise<CreateFromDefinitionResult> {
  const {
    userId,
    packageSlug,
    packageVersion,
    workspaceName,
    createdBy,
    systemSlug,
    templateId,
    templateName,
    onProgress,
    resumeFrom,
  } = opts;
  const { randomUUID } = await import("crypto");

  // ── Normalize definition: resolve field aliases ───────────────────────────────
  // Some templates use `seedEntities` instead of `suggestedEntities` — merge
  // them. Then the kinds borrowed from dependencies become reference
  // declarations (`withDependencyProfileReferences`), before validation.
  const authored = withDependencyProfileReferences(
    withSeedAlias(opts.definition),
    opts.dependencyProfiles
  );

  // ── Validate before touching the DB ─────────────────────────────────────────
  const templateLabel = templateName ?? packageSlug ?? "unnamed";
  validateDefinition(authored, templateLabel);

  const dbConn = await getDb();
  const eventRepo = new EventRepository(sql);

  const isResume = !!resumeFrom;
  const workspaceId = isResume ? resumeFrom!.workspaceId : randomUUID();
  // A type a person deleted here stays deleted, and nothing is built on it.
  const leftOut = await leaveOutDeletedTypes(dbConn, {
    definition: authored,
    workspaceId,
    userId,
  });
  // Born in the pod's content language: its fields' and states' labels are
  // what the template gives them there (`template-definition-labels.ts`).
  const { definition } = definitionInLanguage(
    leftOut.definition,
    await readTemplateLabelsHere(dbConn, {
      workspaceId: isResume ? workspaceId : null,
      packageSlug,
      labels: leftOut.definition.labels,
    })
  );
  // Before the first write: the system kinds linked without being declared.
  const undeclaredSystemProfiles = await resolveUndeclaredSystemProfiles(
    definition,
    workspaceId,
    templateLabel
  );
  /** Steps that already completed in a previous run (resume only). */
  const priorSteps = new Set(isResume ? resumeFrom!.completedSteps : []);
  const stepDone = (step: string) => priorSteps.has(step);

  const profileIds: string[] = [];
  const viewIds: string[] = [];
  const entityIds: string[] = [];
  /** Steps completed in THIS run (accumulated; written to settings on finish/fail). */
  const completedSteps: string[] = isResume
    ? [...resumeFrom!.completedSteps]
    : [];

  const provisioningStartedAt = new Date().toISOString();

  // Build workspace settings with provenance
  // The template state (identity, "building", resume ledger) is NOT in this
  // blob: it goes through the ONE template-state writer (utils/template-state.ts)
  // — seeded into the INSERT, or written under the row lock on a resume. The
  // build starts "building" so a crash mid-way leaves an inspectable workspace
  // instead of silent data loss; "active" is the caller's finisher's to write
  // once layer 2 ran (`finishTemplateApply`, api).
  const settings: WorkspaceSettings = {
    provisioningStartedAt,
    createdBy,
  };

  if (definition.layoutConfig) {
    // An authored view reference cannot be persisted before its view exists.
    // Hold every primary-surface directive until the final settings write so
    // the workspace JSONB always contains the canonical persisted form.
    const { primarySurface: _primarySurface, ...initialLayout } =
      definition.layoutConfig;
    settings.layout = initialLayout;
  }
  if (definition.workspaceSubtype) {
    settings.workspaceSubtype = definition.workspaceSubtype;
  }
  if (definition.onboarding) {
    settings.onboarding =
      definition.onboarding as WorkspaceSettings["onboarding"];
  }
  // Only for the row this call inserts. A resume finds a space that exists: who
  // can see it is no longer the template's to say.
  if (definition.workspaceVisibility && !stepDone("workspace")) {
    settings.workspaceVisibility = definition.workspaceVisibility;
  }
  if (definition.workspaceCapabilities) {
    settings.workspaceCapabilities = definition.workspaceCapabilities;
  }
  // The DECLARED intents (Phase 3's read side). A declaration is not a snapshot:
  // stored as-authored, gaps are reported and can be proposed for, never
  // reconciled away here.
  if (definition.taskIntents) {
    // `settings.taskIntents` is retired (0426): a space's needs are derived
    // from the `need:` refs of its processes (`services/needs`), and no
    // runtime path read taskIntents since 0419. Not written any more.
  }
  const intent = projectTemplateIntent(definition.intent);
  if (intent) {
    settings.intent = intent;
  }
  if (definition.crm) {
    settings.crm = definition.crm;
  }
  if (definition.sourceRoles) {
    settings.sourceRoles = definition.sourceRoles;
  }
  if (definition.defaultSources) {
    settings.defaultSources = definition.defaultSources;
  }

  // Auto-generate sidebarItems from profiles when the template doesn't specify them.
  // Each profile gets one sidebar tab to its kind (`kind: "profile"`); no bento is
  // made for it (founder, 7 Dec 2026). Templates can override this by providing
  // sidebarItems.
  if (
    !(definition.layoutConfig as Record<string, unknown> | undefined)
      ?.sidebarItems &&
    (definition.profiles ?? []).length > 0
  ) {
    settings.layout = {
      ...(settings.layout ?? {}),
      sidebarItems: (definition.profiles ?? []).map((p) => ({
        kind: "profile" as const,
        profileSlug: p.slug,
        label: p.displayName,
        icon: p.icon ?? p.uiHints?.icon,
      })),
    };
  }
  // `packageSlug` is the state's `slug` (written with it, below).
  // `packageVersion` is NOT written here: it is handed back as
  // `pendingVersionStamp` (see `CreateFromDefinitionResult`).
  if (templateId) settings.templateId = templateId;
  if (templateName) settings.templateName = templateName;
  if (createdBy === "provisioning") {
    settings.provisionedAt = provisioningStartedAt;
  }
  if (systemSlug) settings.systemSlug = systemSlug;
  if (opts.workspaceType) settings.workspaceType = opts.workspaceType;
  if (opts.linkedAgentId) settings.linkedAgentId = opts.linkedAgentId;

  // 1. Create workspace
  const workspaceRepo = new WorkspaceRepository(dbConn, eventRepo);
  if (!stepDone("workspace")) {
    const row = {
      id: workspaceId,
      name: workspaceName ?? definition.workspaceName ?? "New Workspace",
      ownerId: userId,
      settings: {
        ...settings,
        ...templateStateSettings(
          {
            slug: packageSlug ?? null,
            state: "building",
            completedSteps: [],
            // Named by its template (not by the person installing it).
            ...(packageSlug &&
            definition.workspaceName &&
            (workspaceName ?? definition.workspaceName) ===
              definition.workspaceName
              ? {
                  nameFromTemplate: definition.workspaceName,
                  builtByTemplate: true as const,
                }
              : {}),
          },
          provisioningStartedAt
        ),
      } as Record<string, unknown>,
    };
    // The repository's own notice waits for the commit.
    const { release } = await holdNoticesUntilCommit(() =>
      dbConn.transaction(async (tx) => {
        await new WorkspaceRepository(tx, eventRepo).create(row, userId);
        await opts.oweBirth?.(tx, workspaceId);
      })
    );
    await release();
    completedSteps.push("workspace");
  } else if (isResume) {
    // When resuming (populating an existing workspace), update the workspace
    // name and settings from the definition so the AI-proposed name is applied.
    const resolvedName = workspaceName ?? definition.workspaceName ?? undefined;
    // Back to "building", the ledger of what already exists kept (a crash
    // mid-resume resumes from it again, never from step 1).
    await writeTemplateState(
      dbConn,
      workspaceId,
      {
        ...(packageSlug ? { slug: packageSlug } : {}),
        state: "building",
        completedSteps: [...completedSteps],
      },
      { userId }
    );
    if (resolvedName || Object.keys(settings).length > 0) {
      await workspaceRepo.mergeSettings(workspaceId, settings, userId);
      if (resolvedName) {
        // Update workspace name via direct DB update
        const { workspaces } = await import("../schema/workspaces.js");
        const { eq } = await import("drizzle-orm");
        const { assertWorkspaceIdentityFree, toWorkspaceIdentityError } =
          await import("./workspace-identity.js");
        // Identity (0308): the AI-proposed name must not be another active
        // space's name — refused as a typed conflict, never a raw 23505.
        await assertWorkspaceIdentityFree(dbConn, {
          name: resolvedName,
          excludeId: workspaceId,
        });
        await dbConn
          .update(workspaces)
          .set({ name: resolvedName })
          .where(eq(workspaces.id, workspaceId))
          .catch((err: unknown) => {
            throw toWorkspaceIdentityError(err, { name: resolvedName });
          });
      }
    }
  }
  onProgress?.(
    "workspace",
    10,
    isResume ? "Workspace restored" : "Workspace created"
  );

  /** What the build leaves out, said in the reply. */
  const notAdded: string[] = [...leftOut.lines];
  /**
   * Mark the workspace as failed in settings (for inspection / retry),
   * then throw a step-labeled error.
   *
   * Does NOT delete the workspace — callers can inspect the failed workspace
   * to understand what completed, then retry or clean up manually.
   * The idempotency check in the API layer handles re-creation of failed workspaces.
   */
  async function handleStepError(step: string, cause: unknown): Promise<never> {
    const message = cause instanceof Error ? cause.message : String(cause);
    logger.error(
      { workspaceId, step, cause, completedSteps },
      "createWorkspaceFromDefinition failed — marking workspace as failed"
    );
    // Best-effort: persist failure state so it can be inspected/retried
    try {
      await writeTemplateState(
        dbConn,
        workspaceId,
        {
          state: "failed",
          failedLayer: 1,
          failedStep: step,
          error: message.slice(0, 500),
          completedSteps: [...completedSteps],
        },
        { userId }
      );
    } catch (settingsErr) {
      logger.warn(
        { workspaceId, settingsErr },
        "Could not persist failure state to workspace settings"
      );
    }
    throw new Error(`Workspace creation failed at step '${step}': ${message}`, {
      cause,
    });
  }

  /**
   * Rebuild in-memory maps from the DB for a partial/resumed workspace.
   * Called once when resuming, before any step processing.
   */
  async function rebuildStateFromDb(): Promise<{
    profileMap: Record<string, string>;
    profileIds: string[];
    viewMap: Record<string, string>;
    viewIds: string[];
    profileBentoViewIds: Record<string, string>;
    entityIds: string[];
    entityRefMap: Record<string, string>;
  }> {
    const profileRepo_ = new ProfileRepository(dbConn);
    const existingProfiles = await profileRepo_.getAccessibleProfiles(
      userId,
      workspaceId
    );
    const profileMap_: Record<string, string> = {};
    const profileIds_: string[] = [];
    for (const p of existingProfiles) {
      profileMap_[p.slug] = p.id;
      profileIds_.push(p.id);
    }

    const existingViews = await dbConn.query.views.findMany({
      where: eq(views.workspaceId, workspaceId),
    });
    const viewMap_: Record<string, string> = {};
    const viewIds_: string[] = [];
    const profileBentoViewIds_: Record<string, string> = {};
    for (const v of existingViews) {
      if (v.name) viewMap_[v.name] = v.id;
      const defView = definition.views?.find(
        (dv) => dv.name === v.name || dv.displayName === v.name
      );
      if (defView?.slug) viewMap_[defView.slug] = v.id;
      viewIds_.push(v.id);
      const meta = v.metadata as Record<string, unknown> | null;
      if (meta?.isProfileBento && typeof meta?.profileSlug === "string") {
        profileBentoViewIds_[meta.profileSlug] = v.id;
      }
    }

    const existingEntities = await dbConn.query.entities.findMany({
      where: eq(entities.workspaceId, workspaceId),
    });
    const entityIds_: string[] = existingEntities.map((e) => e.id);
    const entityRefMap_: Record<string, string> = {};
    for (const e of existingEntities) {
      entityRefMap_[`${e.type}:${e.title}`] = e.id;
    }

    return {
      profileMap: profileMap_,
      profileIds: profileIds_,
      viewMap: viewMap_,
      viewIds: viewIds_,
      profileBentoViewIds: profileBentoViewIds_,
      entityIds: entityIds_,
      entityRefMap: entityRefMap_,
    };
  }

  // 2. Add creator as member.
  // In agent workspaces the human is "admin" (irreversibility guard) — the AI
  // agent will be added as "owner" (creative authority) on its first message.
  // In all other workspaces the creator is "owner" as usual.
  const memberRepo = new WorkspaceMemberRepository(dbConn, eventRepo);
  if (!stepDone("member")) {
    const creatorRole = opts.workspaceType === "agent" ? "admin" : "owner";
    try {
      await memberRepo.add(
        {
          workspaceId,
          userId,
          role: creatorRole as "owner" | "editor" | "viewer",
        },
        userId
      );
    } catch (err) {
      await handleStepError("member", err);
    }
    completedSteps.push("member");
  }
  onProgress?.("member", 15, "Member ready");

  // 3. Create profiles and collect slug → id mapping. The system kinds the
  // definition links without declaring are in it from the start (read above);
  // the loop below adds the declared ones.
  const profileMap: Record<string, string> = { ...undeclaredSystemProfiles };
  const profileRepo = new ProfileRepository(dbConn);
  const propDefRepo = new PropertyDefRepository(dbConn);
  const profilePropRepo = new ProfilePropertyRepository(dbConn);

  if (stepDone("profiles")) {
    // Resume path: rebuild profileMap from existing accessible profiles
    const rebuilt = await rebuildStateFromDb();
    Object.assign(profileMap, rebuilt.profileMap);
    profileIds.push(...rebuilt.profileIds);
    onProgress?.("profiles", 25, "Profiles restored");
  }
  // On a resume, a type this space does not have is decided again: one passed
  // over as deleted may have been restored since.
  const toDecide = (definition.profiles ?? []).filter(
    (p) => !stepDone("profiles") || !(p.slug in profileMap)
  );
  if (!stepDone("profiles") || toDecide.length > 0) {
    for (const profile of toDecide) {
      // Templates declare scope in MIXED case ("WORKSPACE" and "shared" both
      // ship today) — normalize through the ONE shared door, never a local
      // uppercase-keyed `Record<string, string>` (that map returned `undefined`
      // for "shared" and the `?? "workspace"` fallback silently demoted every
      // pod-wide shared role to a private per-workspace duplicate).
      const scope = normalizeProfileScope(profile.scope);

      // Normalize profile fields: support both formats
      //   • Control-plane registry: uiHints.icon/color/description + propertyDefs[]
      //   • Frontend proposal:      icon/color/description (direct) + properties[]
      const resolvedIcon = profile.icon ?? profile.uiHints?.icon;
      const resolvedColor = profile.color ?? profile.uiHints?.color;
      const resolvedDescription =
        profile.description ?? profile.uiHints?.description;

      // Normalize properties: prefer proposal format, fall back to CP registry format.
      let resolvedProperties: typeof profile.properties =
        profile.properties ??
        profile.propertyDefs?.map((pd) => ({
          slug: pd.slug,
          label: pd.uiHints?.label ?? pd.slug,
          valueType: pd.valueType,
          inputType: pd.uiHints?.inputType,
          placeholder: pd.uiHints?.placeholder,
          enumValues: pd.constraints?.enum,
          role: pd.role,
          constraints: pd.constraints,
        }));
      // The lifecycle's options are authored ONCE, on the profile; fold them
      // onto the property so its def is born with `constraints.enumOptions`.
      if (profile.lifecycle) {
        try {
          resolvedProperties = withLifecycleOptions(
            resolvedProperties,
            profile.lifecycle
          );
        } catch (err) {
          await handleStepError(`profiles[${profile.slug}].lifecycle`, err);
        }
      }

      // Resolution via the ONE shared dedup door (identical rule in
      // reconcileWorkspaceFromDefinition):
      //   1. Reuse-and-share an existing profile — grant access, or promote a
      //      same-user workspace-scoped profile to shared — instead of minting a
      //      duplicate. Kinds are pod-wide/shared; a declared slug that already
      //      exists RESOLVES to that row.
      //   2. A declared slug matching an existing profile of a DIFFERENT
      //      profileKind (kind vs role) is a CONFLICT: skip it, never mutate the
      //      existing row's kind.
      //   3. No match (or a cross-user match, deferred for multi-user safety)
      //      → create a workspace-scoped profile.
      let created;
      let profileIsReused = false;

      // The resolver PERFORMS WRITES (grants + the promote scope flip), so it can
      // throw — and a throw outside the step-error handler would bypass
      // `provisioningStatus:"failed"` / `failedStep` entirely and defeat the
      // resume machinery. It gets the same handler as the create/grant calls below.
      let resolution: Awaited<ReturnType<typeof resolveProfileForApply>>;
      try {
        resolution = await resolveProfileForApply(profileRepo, {
          slug: profile.slug,
          declaredScope: scope,
          declaredScopeExplicit: profile.scope !== undefined,
          declaredEntityScope: profile.entityScope,
          declaredKind: profile.profileKind,
          workspaceId,
          actorUserId: userId,
        });
      } catch (err) {
        await handleStepError(`profiles[${profile.slug}].resolve`, err);
      }
      if (resolution!.conflict) {
        logger.warn(
          { ...resolution!.conflict },
          "Skipping profile: profileKind conflict with an existing profile — not overlaying or mutating it"
        );
        continue;
      }
      if (resolution!.profile) {
        created = resolution!.profile;
        profileIsReused = true;
        logger.info(
          {
            slug: profile.slug,
            existingId: created.id,
            scope: created.scope,
            promoted: resolution!.promoted,
          },
          resolution!.promoted
            ? "Promoted + reused profile (resolve-and-share)"
            : "Reusing accessible / pod-wide profile (granting access)"
        );
        // ADVISORY: the template declared a scope/entityScope that diverges from
        // the reused live row. The row is owned by its first creator and is NOT
        // mutated — the declared scope is reported-and-ignored, not applied.
        if (resolution!.scopeConflict) {
          logger.warn(
            { ...resolution!.scopeConflict },
            "profile scope/entityScope divergence — reused existing row, declared scope NOT applied"
          );
        }
      } else {
        // Not found (or a match was deferred) → create it here.
        //
        // A DEFERRED promotion is the one case where the dedup keystone knowingly
        // mints a duplicate (a same-slug row exists but is not safely promotable),
        // so it must be visible rather than silently swallowed into "created".
        if (resolution!.promotionDeferred) {
          logger.warn(
            {
              slug: profile.slug,
              workspaceId,
              reason: resolution!.deferredReason,
              createScope: resolution!.createScope,
            },
            "Promotion DEFERRED — creating a duplicate workspace-scoped profile instead of resolving to the existing same-slug row"
          );
        }
        try {
          created = await profileRepo.create({
            slug: profile.slug,
            displayName: profile.displayName,
            // Installed by a workspace definition (0263); the workspace owns it.
            origin: "template",
            ownerKind: "workspace",
            ownerId: workspaceId,
            uiHints: {
              icon: resolvedIcon,
              color: resolvedColor,
              description: resolvedDescription,
              ...kindNameStamps(profile.displayName, packageSlug),
            },
            // NOT the raw declared `scope`: the resolver downgrades it to
            // `workspace` on a deferred promotion, because a `shared` create
            // would collide with the very same-slug pod-wide row that made the
            // promotion impossible in the first place.
            scope: resolution!.createScope as ProfileScope,
            // Template-declared entity visibility. `undefined` ⇒ repo default
            // (`resolveEntityScope`): `"pod"` for a kind, `"workspace"` for a role.
            entityScope: profile.entityScope,
            workspaceId,
            userId,
            // Pass explicit semanticSlug from template; auto-assignment for
            // standard slugs (task, project, person, etc.) happens in create().
            semanticSlug: profile.semanticSlug,
            profileKind: profile.profileKind,
            applicableKinds: profile.applicableKinds,
            // Role-category grouping (0222) — see the definition type. A role
            // tagged e.g. `roleCategory: "provider"` joins that cohort for
            // `entity.query { roleCategory }`.
            roleCategory: profile.roleCategory,
          });
        } catch (err) {
          await handleStepError(`profiles[${profile.slug}].create`, err);
        }

        // For newly created shared profiles, grant the creating workspace access
        if (resolution!.createScope === "shared") {
          try {
            await profileRepo.grantAccess(created!.id, workspaceId);
          } catch (err) {
            await handleStepError(`profiles[${profile.slug}].grantAccess`, err);
          }
        }
      }

      profileMap[profile.slug] = created!.id;
      profileIds.push(created!.id);

      // Presentation (how the kind's entities are drawn): converge
      // `uiHints.presentation` on the new OR reused row, BEFORE the property
      // pass below (which `continue`s early for a reused profile). Merged into
      // the live ui_hints — icon/color/description survive.
      const presentation = declaredProfilePresentation(profile);
      if (presentation) {
        try {
          await setProfilePresentation(dbConn, created!.id, presentation);
        } catch (err) {
          await handleStepError(`profiles[${profile.slug}].presentation`, err);
        }
      }

      // 4. Create property definitions.
      //
      // For reused profiles (system/shared), we only add properties that
      // aren't already visible in THIS workspace's lens (base + our own
      // overlays). Another workspace's overlay with the same slug is
      // invisible to us and will not block our create — `(slug, profile_id,
      // workspace_id)` is a valid second row under the new uniqueness rules.
      const existingPropSlugs = new Set<string>();
      if (profileIsReused && (resolvedProperties ?? []).length > 0) {
        try {
          const existingLinks = await profilePropRepo.getByProfile(created!.id);
          if (existingLinks.length > 0) {
            const pdMap = await propDefRepo.getManyByIds(
              existingLinks.map((l) => l.propertyDefId),
              workspaceId
            );
            for (const pd of pdMap.values()) existingPropSlugs.add(pd.slug);
          }
        } catch (err) {
          // Unreadable existing properties are a failed step, never "skip":
          // a `continue` here silently dropped this profile's properties AND
          // its lifecycle declaration while the space reported success.
          await handleStepError(
            `profiles[${profile.slug}].existingProperties`,
            err
          );
        }
      }
      if (profileIsReused && (resolvedProperties ?? []).length === 0) continue;

      // Workspace scope for the property defs we're about to create:
      //
      //   profileIsReused === true  → we're extending a profile we don't own
      //                               (e.g. adding a field to the pod-wide
      //                               `person` profile). Tag the new defs
      //                               with this workspace so they render as
      //                               overlays and don't leak to siblings.
      //   profileIsReused === false → we just created the profile ourselves;
      //                               its defs are "base" defs (workspace_id
      //                               = null) because the profile row itself
      //                               already carries workspace scope via
      //                               profile.workspace_id.
      const overlayWorkspaceId = profileIsReused ? workspaceId : null;
      // The lifecycle property of a reused profile follows the same rule as
      // the re-sync (`reconcileWorkspaceFromDefinition`): a kind holds ONE
      // lifecycle designation pod-wide, so when the profile ALREADY declares
      // a def of that slug as its lifecycle (another space's overlay), it is
      // reused and no second overlay is linked (two overlays of one slug is
      // what `declareLifecycle` refused, leaving the kind with no lifecycle).
      // Otherwise this space's overlay is created, as above; never a pod-wide
      // base def. Per-space lifecycles are the deferred C9 lens.
      const reusedLifecycleSlug =
        profileIsReused && profile.lifecycle
          ? profile.lifecycle.property
          : null;
      let reusedLifecycleDeclared = false;
      if (reusedLifecycleSlug && !existingPropSlugs.has(reusedLifecycleSlug)) {
        try {
          const declared = (
            await profilePropRepo.getByProfile(created!.id)
          ).filter((l) => l.isLifecycle);
          const defs = await propDefRepo.getManyByIds(
            declared.map((l) => l.propertyDefId)
          );
          reusedLifecycleDeclared = [...defs.values()].some(
            (d) => d.slug === reusedLifecycleSlug && d.profileId === created!.id
          );
        } catch (err) {
          await handleStepError(
            `profiles[${profile.slug}].existingProperties`,
            err
          );
        }
      }

      for (let i = 0; i < (resolvedProperties ?? []).length; i++) {
        const prop = resolvedProperties![i];
        // For reused profiles, skip properties that already exist
        if (profileIsReused && existingPropSlugs.has(prop.slug)) continue;
        if (prop.slug === reusedLifecycleSlug && reusedLifecycleDeclared)
          continue;
        try {
          // Merge targetProfileSlug into constraints for entity_id properties,
          // and fold the `enumValues` authoring spelling into `constraints.enum`.
          const propConstraints: Record<string, unknown> =
            buildStoredConstraints(prop, declaredTargetConstraints(prop));
          const propDef = await propDefRepo.create({
            slug: prop.slug,
            valueType: prop.valueType as PropertyValueType,
            // The template's `enumValues` AUTHORING spelling is folded into
            // `constraints.enum` above — the STORED TRUTH every picker reads
            // and `property-validation-service` enforces. Writing it here
            // instead produced a property BORN unreadable AND unvalidated.
            uiHints: {
              label: prop.label,
              inputType: asPropertyInputType(prop.inputType),
              placeholder: prop.placeholder,
            },
            ...(Object.keys(propConstraints).length > 0
              ? { constraints: propConstraints }
              : {}),
            profileId: created!.id,
            workspaceId: overlayWorkspaceId,
          });
          await profilePropRepo.link({
            profileId: created!.id,
            propertyDefId: propDef.id,
            required: false,
            displayOrder: i,
          });
        } catch (err) {
          await handleStepError(
            `profiles[${profile.slug}].properties[${prop.slug}]`,
            err
          );
        }
      }
      // Declare the lifecycle. A reused profile (a system kind like `deal`, a
      // shared role another template created) is declared too, but keeps a
      // lifecycle it already has (`keepExisting`) — appending options to it is
      // the overlay path (deferred, C9). Its existing property def was not
      // converged here, so a refusal on a reused profile is logged, never fatal:
      // the next reconcile converges the options and declares it.
      // Where new ones start: a birth writes it, since a start only asks. A
      // field a reused type has takes its own along as it becomes the path.
      let starts: ReturnType<typeof startOfNewPath> = {
        start: profile.lifecycle?.initialStatus,
      };
      if (profile.lifecycle && profileIsReused) {
        const { property } = profile.lifecycle;
        const links = await profilePropRepo.getByProfile(created!.id);
        const defs = await propDefRepo.getManyByIds(
          links.map((l) => l.propertyDefId),
          workspaceId
        );
        const field = links.find(
          (l) => defs.get(l.propertyDefId)?.slug === property
        );
        const constraints = field && defs.get(field.propertyDefId)?.constraints;
        if (field && !links.some((l) => l.isLifecycle))
          starts = startOfNewPath({
            type: profile.displayName,
            own:
              field.defaultValue ??
              (constraints as { defaultValue?: unknown } | null)?.defaultValue,
            says: profile.lifecycle.initialStatus,
            // As stored: this door does not add the template's to the field.
            states:
              readStoredEnumOptions({
                constraints: constraints as Record<string, unknown> | null,
              }) ?? [],
          });
      }
      if (starts.blocked) {
        notAdded.push(starts.blocked);
        logger.warn(
          { slug: profile.slug, reason: starts.blocked },
          "Path left out of a new space"
        );
      } else if (profile.lifecycle) {
        const declared = await declareLifecycle(dbConn, {
          profileId: created!.id,
          propertySlug: profile.lifecycle.property,
          keepExisting: profileIsReused,
          workspaceId,
        });
        if (declared.status === "refused" && profileIsReused) {
          logger.warn(
            { slug: profile.slug, reason: declared.reason },
            "Lifecycle not declared on a reused profile — reconcile will retry"
          );
        } else if (declared.status === "refused") {
          await handleStepError(
            `profiles[${profile.slug}].lifecycle`,
            new LifecycleDeclarationError(declared.reason)
          );
        } else if (
          // A path a reused type already had keeps its start, cleared or not.
          starts.start &&
          (declared.status === "declared" ||
            (declared.status === "unchanged" && !profileIsReused))
        ) {
          const initial = await setLifecycleInitialStatus(dbConn, {
            propertyDefId: declared.propertyDefId,
            initialStatus: starts.start,
            onlyWhenUnset: true,
          });
          if (initial.status === "refused")
            logger.warn(
              { slug: profile.slug, reason: initial.reason },
              "First status not set on a new path"
            );
        }
      }
      // The fields' ROLES (founder decision D1), after the lifecycle so a
      // `status` field is already it. Fill-only on a reused profile; a
      // refusal is logged, never fatal (the reconcile reports it).
      const roles = emptyTemplatePropertyRolesReport();
      try {
        await applyTemplatePropertyRoles(
          dbConn,
          {
            profileId: created!.id,
            profileSlug: profile.slug,
            properties: resolvedProperties ?? [],
            lifecycleProperty: profile.lifecycle?.property ?? null,
            keepExisting: profileIsReused,
          },
          roles
        );
      } catch (err) {
        logger.warn(
          { slug: profile.slug, err },
          "Property roles not applied — reconcile will retry"
        );
      }
      if (roles.refused.length > 0 || roles.kept.length > 0) {
        logger.warn(
          { slug: profile.slug, refused: roles.refused, kept: roles.kept },
          "Some template property roles were not applied"
        );
      }
    }
    if (!stepDone("profiles")) completedSteps.push("profiles");
    onProgress?.("profiles", 25, "Profiles ready");
  }

  // 4b. entity_id property targets — SECOND pass, after the whole profile loop.
  // `targetProfileSlug` is merged into the def's `constraints` above, but the
  // entity picker constrains on `uiHints.linkedProfileSlug`, which is derived
  // ONLY from `property_defs.target_profile_id` — so without this every
  // template-provisioned `entity_id` field renders an unconstrained picker.
  // Deliberately OUTSIDE the `stepDone("profiles")` branch: it must also run on
  // the resume path (where `profileMap` is rebuilt from the DB), and it is
  // idempotent — it only ever fills a NULL. Non-fatal: an unresolvable target
  // (sibling template not installed, or a `shared` profile with no grant for
  // this workspace) is logged and left NULL, exactly today's behaviour.
  // See `resolve-property-target-profiles.ts`.
  const propertyTargets = await resolvePropertyTargetProfiles({
    definition,
    workspaceId,
    profileMap,
    profileRepo,
    propDefRepo,
  });
  if (propertyTargets.unresolved.length > 0) {
    logger.warn(
      { workspaceId, unresolved: propertyTargets.unresolved },
      "entity_id property targets left unresolved — those pickers stay unconstrained"
    );
  }

  // 5. Create relation definitions and profile relations from entityLinks
  const relDefRepo = new RelationDefRepository(dbConn);
  const profileRelRepo = new ProfileRelationRepository(dbConn);

  if (!stepDone("relations")) {
    for (const link of definition.entityLinks ?? []) {
      const sourceProfileId = profileMap[link.sourceProfileSlug];
      const targetProfileId = profileMap[link.targetProfileSlug];
      if (!sourceProfileId || !targetProfileId) {
        // Validation caught unknown slugs and the undeclared system kinds were
        // resolved before the workspace row; a slug still missing here is a
        // declared profile the loop skipped (a profileKind conflict).
        await handleStepError(
          `relations[${link.sourceProfileSlug}->${link.targetProfileSlug}]`,
          new Error(
            `Profile slug '${!sourceProfileId ? link.sourceProfileSlug : link.targetProfileSlug}' ` +
              `was not found in profileMap after profile creation — this is a bug`
          )
        );
      }

      try {
        // Reuse the def that already resolves (a pod-wide default) — never a
        // workspace copy that shadows it. One rule with the reconciler.
        const relDef = await relDefRepo.resolveOrCreateForLink({
          link,
          declared: definition.relationDefs,
          workspaceId,
          userId,
        });
        // A link two shared types already have keeps its mark, or its absence.
        const linked =
          link.required &&
          (await dbConn.query.profileRelations.findFirst({
            where: (r, { and: all, eq: is }) =>
              all(
                is(r.sourceProfileId, sourceProfileId!),
                is(r.targetProfileId, targetProfileId!),
                is(r.relationDefId, relDef.id)
              ),
            columns: { sourceProfileId: true },
          }));
        await profileRelRepo.link({
          sourceProfileId: sourceProfileId!,
          targetProfileId: targetProfileId!,
          relationDefId: relDef.id,
          ...(link.required && !linked
            ? {
                metadata: withRequiredLinkMark(
                  undefined,
                  true,
                  packageSlug ?? null
                ).metadata,
              }
            : {}),
        });
      } catch (err) {
        await handleStepError(
          `relations[${link.sourceProfileSlug}->${link.targetProfileSlug}]`,
          err
        );
      }
    }
    // Those no link names, for the fields that write them.
    for (const rd of definition.relationDefs ?? []) {
      try {
        if (await relDefRepo.getBySlug(rd.slug, workspaceId)) continue;
        await relDefRepo.create({
          slug: rd.slug,
          displayName: rd.displayName,
          description: rd.description,
          workspaceId,
          userId,
          uiHints: rd.uiHints,
          isDirectional: rd.isDirectional,
        });
      } catch (err) {
        await handleStepError(`relationDefs[${rd.slug}]`, err);
      }
    }
    completedSteps.push("relations");
  }
  onProgress?.("relations", 35, "Relationships configured");

  // 5b. Property relations — after the relation defs above. A property's
  // declared `relation` becomes its `relation_def_id`, so the property sync
  // links each new value. OUTSIDE `stepDone` like 4b (idempotent, also on
  // resume).
  // See `resolve-property-relation-defs.ts`.
  const propertyRelations = await resolvePropertyRelationDefs({
    definition,
    workspaceId,
    profileMap,
    propDefRepo,
    relDefRepo,
  });
  if (propertyRelations.refused.length > 0) {
    logger.warn(
      { workspaceId, refused: propertyRelations.refused },
      "property relations refused — those properties link nothing"
    );
  }

  // 6. Create display templates
  if (!stepDone("templates")) {
    for (const tmpl of definition.displayTemplates ?? []) {
      try {
        await dbConn.insert(entityTemplates).values({
          id: randomUUID(),
          name: tmpl.name,
          description: tmpl.description,
          targetType: tmpl.targetType ?? "entity",
          entityType: tmpl.entityType,
          isDefault: tmpl.isDefault ?? false,
          workspaceId,
          config: tmpl.config,
        });
      } catch (err) {
        await handleStepError(`displayTemplates[${tmpl.name}]`, err);
      }
    }
    completedSteps.push("templates");
  }
  onProgress?.("templates", 45, "Display templates installed");

  // 7. Create non-bento, non-flow views first so viewMap is fully populated
  //    before bento views reference them by name.
  //
  // Normalize views: accept both 'name' (proposal format) and 'displayName'
  // (registry format returned by control plane API). Skip views with no name.
  const normalizedViews = (definition.views ?? [])
    .map((v) => ({ ...v, name: v.name ?? v.displayName ?? "" }))
    .filter((v) => v.name.length > 0);

  const viewRepo = new ViewRepository(dbConn, eventRepo);
  /** Who installed a view, and the name the template gave it. */
  const viewStamps = (name: string) =>
    packageSlug
      ? { installedByPackage: packageSlug, [VIEW_NAME_STAMP_KEY]: name }
      : {};
  const flowViews: Array<(typeof normalizedViews)[number]> = [];
  const bentoViews: Array<(typeof normalizedViews)[number]> = [];
  const viewMap: Record<string, string> = {};

  if (stepDone("views")) {
    // Resume path: rebuild viewMap and split flow/bento for later steps
    const rebuilt = await rebuildStateFromDb();
    Object.assign(viewMap, rebuilt.viewMap);
    viewIds.push(...rebuilt.viewIds);
    // Still need to classify views for bento/flow steps if those haven't completed
    for (const view of normalizedViews) {
      if (view.type === "flow") flowViews.push(view);
      else if (view.type === "bento") bentoViews.push(view);
    }
    onProgress?.("views", 55, "Views restored");
  } else {
    for (const view of normalizedViews) {
      if (view.type === "flow") {
        flowViews.push(view);
        continue;
      }
      if (view.type === "bento") {
        bentoViews.push(view);
        continue;
      }

      const scopeProfileIds = view.scopeProfileSlugs
        ? view.scopeProfileSlugs.map((s) => profileMap[s]).filter(Boolean)
        : view.scopeProfileSlug
          ? [profileMap[view.scopeProfileSlug]].filter(Boolean)
          : undefined;

      // Merge top-level view config fields into the config object.
      // These are stripped by older versions of the Zod schema but now pass through.
      // Priority: explicit config.* values override top-level fields (template can fine-tune).
      const viewConfigExtra: Record<string, unknown> = {};
      const viewRecord = view as Record<string, unknown>;
      for (const k of [
        "groupBy",
        "sortBy",
        "sortOrder",
        "filterBy",
        "description",
        "defaultView",
        "hierarchyEdges",
        "startField",
        "endField",
        "colorBy",
        "slug",
      ]) {
        if (viewRecord[k] !== undefined) viewConfigExtra[k] = viewRecord[k];
      }
      const mergedConfig =
        Object.keys(viewConfigExtra).length > 0
          ? { ...viewConfigExtra, ...(view.config ?? {}) }
          : view.config;

      let viewResult;
      try {
        viewResult = await viewRepo.create(
          {
            name: view.name,
            type: view.type,
            scopeProfileIds: scopeProfileIds?.length
              ? scopeProfileIds
              : undefined,
            config: mergedConfig,
            metadata: viewStamps(view.name),
            workspaceId,
            userId,
          },
          userId
        );
      } catch (err) {
        await handleStepError(`views[${view.name}]`, err);
      }

      viewMap[view.name] = viewResult!.id;
      if (view.slug) viewMap[view.slug] = viewResult!.id;
      viewIds.push(viewResult!.id);
    }
    completedSteps.push("views");
    onProgress?.("views", 55, "Views created");
  }

  // 6b. Create the bento views the template declares.
  //
  // Explicit bento views (from definition.views with type="bento") are processed first.
  // Their config.blocks may contain { kind:"view", viewName:"..." } entries — these are
  // resolved to viewId using viewMap. Profile-scoped bentos are stamped with
  // metadata.isProfileBento + profileSlug. All resulting viewIds are stored in
  // workspace.settings.profileBentoViewIds (not on the profile row) so system/shared
  // profiles can have different bento views per workspace.
  //
  // A profile the template gives no bento gets none (founder, 7 Dec 2026): its
  // look is made on purpose later, as a surface.
  const profileBentoViewIds: Record<string, string> = {};
  /** Resolve view-name references in a bento block list using the viewMap. */
  function resolveBentoBlocks(
    rawBlocks: Array<Record<string, unknown>>,
    slugPrefix: string
  ): Array<Record<string, unknown>> {
    return rawBlocks
      .map((block, idx) => {
        if (block.kind !== "view") return block;
        const viewName = block.viewName as string | undefined;
        if (!viewName) return null;
        const resolvedViewId = viewMap[viewName];
        if (!resolvedViewId) {
          logger.warn(
            { viewName, slugPrefix },
            "Bento block references unknown view — skipping"
          );
          return null;
        }
        return {
          ...block,
          viewId: resolvedViewId,
          viewName: undefined,
          id: block.id ?? `${slugPrefix}-v${idx}`,
        };
      })
      .filter(Boolean) as Array<Record<string, unknown>>;
  }

  if (stepDone("bento")) {
    // Resume path: rebuild profileBentoViewIds from existing views
    const rebuilt = await rebuildStateFromDb();
    Object.assign(profileBentoViewIds, rebuilt.profileBentoViewIds);
    // viewMap already populated by the views step rebuild above
    onProgress?.("bento", 65, "Dashboards restored");
  } else {
    // Process explicit bento views from the template
    for (const view of bentoViews) {
      const scopeProfileSlug =
        view.scopeProfileSlug ??
        (view.scopeProfileSlugs?.length === 1
          ? view.scopeProfileSlugs[0]
          : undefined);
      const scopeProfileIds = view.scopeProfileSlugs
        ? view.scopeProfileSlugs.map((s) => profileMap[s]).filter(Boolean)
        : scopeProfileSlug
          ? [profileMap[scopeProfileSlug]].filter(Boolean)
          : undefined;

      const rawBlocks =
        (view.config?.blocks as Array<Record<string, unknown>> | undefined) ??
        [];
      const resolvedBlocks =
        rawBlocks.length > 0
          ? resolveBentoBlocks(rawBlocks, scopeProfileSlug ?? view.name)
          : rawBlocks;
      const resolvedConfig =
        rawBlocks.length > 0
          ? {
              ...view.config,
              ...(view.slug ? { slug: view.slug } : {}),
              blocks: resolvedBlocks,
            }
          : {
              ...view.config,
              ...(view.slug ? { slug: view.slug } : {}),
            };

      const isProfileBento = !!scopeProfileSlug;
      const metadata = {
        ...(isProfileBento
          ? { isProfileBento: true, profileSlug: scopeProfileSlug }
          : {}),
        ...viewStamps(view.name),
      };

      let viewResult;
      try {
        viewResult = await viewRepo.create(
          {
            name: view.name,
            type: "bento",
            scopeProfileIds: scopeProfileIds?.length
              ? scopeProfileIds
              : undefined,
            config: resolvedConfig,
            metadata,
            workspaceId,
            userId,
          },
          userId
        );
      } catch (err) {
        await handleStepError(`bento[${view.name}]`, err);
      }

      viewMap[view.name] = viewResult!.id;
      if (view.slug) viewMap[view.slug] = viewResult!.id;
      viewIds.push(viewResult!.id);
      if (scopeProfileSlug) {
        profileBentoViewIds[scopeProfileSlug] = viewResult!.id;
      }
    }

    completedSteps.push("bento");
    onProgress?.("bento", 65, "Dashboards built");
  }

  // 8. Create bento home dashboard
  let homeView: { id: string } | undefined;
  if (stepDone("home")) {
    // Rebuild homeView id from existing views
    const existingHomeViews = await dbConn.query.views.findMany({
      where: eq(views.workspaceId, workspaceId),
    });
    const existing = existingHomeViews.find(
      (v) =>
        (v.metadata as Record<string, unknown> | null)?.homeScope ===
        "workspace"
    );
    if (!existing) {
      await handleStepError(
        "home",
        new Error("Resume: home dashboard view not found in DB")
      );
    }
    homeView = existing!;
    onProgress?.("home", 75, "Home dashboard restored");
  } else {
    const widgetBlocks = (definition.bentoLayout ?? []).map((widget, idx) => ({
      id: `widget-${idx}`,
      kind: "widget" as const,
      widgetType: widget.widgetType,
      pos: widget.pos,
      config: widget.config || {},
    }));

    const viewBlocks = (definition.bentoViewBlocks ?? [])
      .filter((vb) => {
        const mappedId = viewMap[vb.viewSlug ?? vb.viewName];
        if (!mappedId) {
          logger.warn(
            { viewName: vb.viewName, viewSlug: vb.viewSlug },
            "bentoViewBlock references unknown view — skipping"
          );
          return false;
        }
        return true;
      })
      .map((vb, idx) => ({
        id: `view-${idx}`,
        kind: "view" as const,
        viewId: viewMap[vb.viewSlug ?? vb.viewName],
        pos: vb.pos,
        overrides: vb.overrides,
      }));

    try {
      homeView = await viewRepo.create(
        {
          name: definition.bentoViewName ?? "Home",
          type: "bento",
          config: { layout: "bento", blocks: [...widgetBlocks, ...viewBlocks] },
          metadata: { homeScope: "workspace" },
          workspaceId,
          userId,
        },
        userId
      );
    } catch (err) {
      await handleStepError("home", err);
    }
    viewIds.push(homeView!.id);
    completedSteps.push("home");
    onProgress?.("home", 75, "Home dashboard created");
  }

  // 9. Create seed entities
  const entityRepo = new EntityRepository(dbConn, eventRepo);
  const entityRefMap: Record<string, string> = {};
  // The ONE ref ladder (refKey | kind:title | unique bare title) — shared with
  // `applyDefinitionSeeds`, so a template's bare-title edges land on a fresh
  // create exactly as they do on an overlay install.
  const seedAliasesFor = seedRefAliasIndex(definition.suggestedEntities ?? []);

  if (stepDone("entities")) {
    const rebuilt = await rebuildStateFromDb();
    entityIds.push(...rebuilt.entityIds);
    Object.assign(entityRefMap, rebuilt.entityRefMap);
    for (const seed of definition.suggestedEntities ?? []) {
      const id = rebuilt.entityRefMap[seedKindTitleKey(seed)];
      if (id) for (const k of seedAliasesFor(seed)) entityRefMap[k] = id;
    }
    onProgress?.("entities", 85, "Seed data restored");
  } else {
    // Resume idempotency: "entities" is pushed to completedSteps only AFTER the
    // whole loop finishes, so a mid-loop crash leaves it OUT — and a resume
    // (the apply plan's resume-layer1) re-runs this loop from the top. Blind create would
    // re-insert the seed entities that DID land last attempt. Seed entities are
    // keyed by (profileSlug=type, title) — the template's own entityRefMap key,
    // unique per seed set — so find-or-create on that key makes resume a no-op
    // for what already exists. A brand-new workspace has no entities yet, so
    // this never false-reuses on a first install.
    const existingSeed = await dbConn.query.entities.findMany({
      where: eq(entities.workspaceId, workspaceId),
    });
    const seedByKey: Record<
      string,
      { id: string; createdByKind: string | null }
    > = {};
    for (const e of existingSeed) {
      seedByKey[`${e.type}:${e.title}`] = {
        id: e.id,
        createdByKind: e.createdByKind,
      };
    }

    for (const entity of definition.suggestedEntities ?? []) {
      const refKey = `${entity.profileSlug}:${entity.title}`;
      const existing = seedByKey[refKey];
      let entityId = existing?.id;
      if (!entityId) {
        let result;
        try {
          result = await entityRepo.create(
            {
              profileSlug: entity.profileSlug,
              title: entity.title,
              properties: entity.properties,
              workspaceId,
              userId,
              // Template examples are scaffolding, not evidence that the user
              // reached value. A dedicated system-data marker distinguishes
              // them from real imports and automations that also run as system.
              createdByKind: "system",
              systemData: onboardingSeedSystemData(refKey),
              // Skip strict validation for template seed data — property slugs in the
              // template may differ from system profile property defs, and required
              // properties on system profiles (like 'title') are entity-level fields,
              // not property values.
              skipValidation: true,
            },
            userId
          );
        } catch (err) {
          await handleStepError(
            `entities[${entity.profileSlug}:${entity.title}]`,
            err
          );
        }
        entityId = result!.id;
        seedByKey[refKey] = { id: entityId, createdByKind: "system" };
      } else if (existing.createdByKind === "system") {
        // Heal resumptions created before the dedicated scaffold marker was
        // introduced. The exact template key plus system provenance keeps this
        // from relabelling a user's similarly named entity.
        await dbConn
          .update(entities)
          .set({
            systemData: drizzleSql`${entities.systemData} || ${JSON.stringify(
              onboardingSeedSystemData(refKey)
            )}::jsonb`,
          })
          .where(eq(entities.id, entityId));
      }
      entityIds.push(entityId);
      entityRefMap[refKey] = entityId;
      for (const k of seedAliasesFor(entity)) entityRefMap[k] = entityId;
    }

    // Resolve entity_id cross-references (ref:profileSlug:Title → real UUID)
    for (const entity of definition.suggestedEntities ?? []) {
      const entityId = entityRefMap[`${entity.profileSlug}:${entity.title}`];
      if (!entityId || !entity.properties) continue;

      const updates: Record<string, unknown> = {};
      for (const [key, val] of Object.entries(entity.properties)) {
        if (typeof val === "string" && val.startsWith("ref:")) {
          const refKey = val.slice(4);
          const resolvedId = entityRefMap[refKey];
          if (resolvedId) updates[key] = resolvedId;
        }
      }
      if (Object.keys(updates).length > 0) {
        try {
          await entityRepo.update(entityId, { properties: updates }, userId);
        } catch (err) {
          logger.warn(
            { err, entityId, updates },
            "Failed to resolve entity cross-references (non-fatal)"
          );
        }
      }
    }
    completedSteps.push("entities");
    onProgress?.("entities", 85, "Seed data added");
  }

  // 10. Create flow views (need entity IDs for node configs)
  if (!stepDone("flows")) {
    for (const view of flowViews) {
      const scopeProfileIds = view.scopeProfileSlugs
        ? view.scopeProfileSlugs.map((s) => profileMap[s]).filter(Boolean)
        : view.scopeProfileSlug
          ? [profileMap[view.scopeProfileSlug]].filter(Boolean)
          : undefined;

      const config: Record<string, unknown> = {
        ...(view.slug ? { slug: view.slug } : {}),
        ...(view.config || {}),
      };
      if (config.nodes && Array.isArray(config.nodes)) {
        config.nodes = (config.nodes as Array<Record<string, unknown>>).map(
          (node) => {
            const entityIndex = node.data
              ? (node.data as Record<string, unknown>).entityIndex
              : undefined;
            if (
              typeof entityIndex === "number" &&
              entityIndex >= 0 &&
              entityIndex < entityIds.length
            ) {
              return { ...node, entityId: entityIds[entityIndex] };
            }
            return node;
          }
        );
      }

      try {
        const flowViewResult = await viewRepo.create(
          {
            name: view.name,
            type: view.type,
            scopeProfileIds: scopeProfileIds?.length
              ? scopeProfileIds
              : undefined,
            config,
            metadata: viewStamps(view.name),
            workspaceId,
            userId,
          },
          userId
        );
        viewIds.push(flowViewResult.id);
      } catch (err) {
        await handleStepError(`flows[${view.name}]`, err);
      }
    }
    completedSteps.push("flows");
  }
  onProgress?.("flows", 90, "Flow views ready");

  // 11. Create relations between seed entities
  const relationRepo = new RelationRepository(dbConn, eventRepo);
  if (!stepDone("relations-seed")) {
    // Resume idempotency (same rationale as the seed-entities loop): a mid-loop
    // crash re-runs this from the top, and relationRepo.create is a blind
    // insert. Skip any (source, target, type) edge already present in the
    // workspace so a resume never duplicates seed relations.
    const relEdgeKey = (s: string, t: string, ty: string) => `${s} ${t} ${ty}`;
    const existingSeedRels = await dbConn.query.relations.findMany({
      where: (r, { eq: eqOp }) => eqOp(r.workspaceId, workspaceId),
    });
    const seenRelEdges = new Set(
      existingSeedRels.map((r) =>
        relEdgeKey(r.sourceEntityId ?? "", r.targetEntityId ?? "", r.type)
      )
    );
    for (const rel of definition.suggestedRelations ?? []) {
      const sourceId = entityRefMap[rel.sourceRef];
      const targetId = entityRefMap[rel.targetRef];
      if (!sourceId || !targetId) {
        logger.warn(
          { sourceRef: rel.sourceRef, targetRef: rel.targetRef },
          "suggestedRelation references unknown entity — skipping"
        );
        continue;
      }
      const edge = relEdgeKey(sourceId, targetId, rel.type);
      if (seenRelEdges.has(edge)) continue;
      try {
        await relationRepo.create(
          {
            sourceEntityId: sourceId,
            targetEntityId: targetId,
            type: rel.type,
            workspaceId,
            userId,
            metadata: rel.metadata,
          },
          userId
        );
        seenRelEdges.add(edge);
      } catch (err) {
        await handleStepError(
          `relations-seed[${rel.sourceRef}->${rel.targetRef}]`,
          err
        );
      }
    }
    completedSteps.push("relations-seed");
  }

  // 12. Template documents (`utils/template-documents.ts`, the one installer the
  //     reconcile shares). No ledger step of its own: it is idempotent by slug and
  //     runs on every pass (the sidebar pass below needs every document's id), and
  //     "relations-seed" stays the core's last step (`CREATE_CORE_LAST_STEP`), so a
  //     failure here re-syncs the space through the reconcile, which installs the
  //     documents still missing.
  let documentIdBySlug: Record<string, string> = {};
  try {
    const documentReport = await installTemplateDocuments({
      dbConn,
      eventRepo,
      workspaceId,
      userId,
      documents: definition.documents,
      sidebarItems: settings.layout?.sidebarItems,
    });
    documentIdBySlug = documentReport.idBySlug;
  } catch (err) {
    await handleStepError("documents", err);
  }

  // Resolve sidebarItems.viewName → viewId now that all views exist.
  // Definitions store human-readable viewName; the Browser sidebar expects viewId
  // to navigate. Without this patch, clicking a sidebar view does nothing.
  let resolvedLayout: WorkspaceLayoutConfig | undefined = settings.layout;
  // The start page the template DECLARES, resolved against the views that now
  // exist. It is NOT written into `settings.layout` (the retired mirror): it
  // is handed back as `startPage` and the api caller makes it the space's Home
  // through the one store (`setScopeHome`; this package cannot import the api).
  let startPage: WorkspaceStartPage | null | undefined;
  if (
    definition.layoutConfig &&
    Object.prototype.hasOwnProperty.call(
      definition.layoutConfig,
      "primarySurface"
    )
  ) {
    const workspaceViews = await dbConn.query.views.findMany({
      where: eq(views.workspaceId, workspaceId),
    });
    const candidates = workspaceViews.map((view) => {
      const config = (view.config as Record<string, unknown> | null) ?? {};
      return {
        id: view.id,
        name: view.name,
        ...(typeof config.slug === "string" ? { slug: config.slug } : {}),
      };
    });
    try {
      startPage = resolveWorkspacePrimarySurface(
        definition.layoutConfig.primarySurface ?? null,
        candidates,
        documentIdBySlug
      );
    } catch (err) {
      await handleStepError("layout.primarySurface", err);
    }
  }
  if (settings.layout?.sidebarItems?.length) {
    const patchedItems = settings.layout.sidebarItems.map((item) => {
      if (item.kind === "document") {
        const resolved = resolveDocumentSidebarItem(item, documentIdBySlug);
        if (!resolved.documentId) {
          logger.warn(
            { documentSlug: item.documentSlug, workspaceId },
            "sidebarItem references unknown document — keeping documentSlug for debug"
          );
        }
        return resolved;
      }
      if (item.kind !== "view" || item.viewId || !item.viewName) return item;
      const resolvedId = viewMap[item.viewName];
      if (!resolvedId) {
        logger.warn(
          { viewName: item.viewName, workspaceId },
          "sidebarItem references unknown view — keeping viewName for debug"
        );
        return item;
      }
      return { ...item, viewId: resolvedId };
    });
    resolvedLayout = {
      ...(resolvedLayout ?? settings.layout),
      sidebarItems: patchedItems,
    };
  }

  // Also resolve nested surface.viewName → surface.viewId for rich sidebar targets.
  const patchedSurfaceItems = (
    resolvedLayout ?? settings.layout
  )?.sidebarItems?.map((item) => {
    if (item.surface?.kind !== "view" || item.surface.viewId) return item;
    if (!item.surface.viewName) return item;
    const resolvedId = viewMap[item.surface.viewName];
    if (!resolvedId) {
      logger.warn(
        { viewName: item.surface.viewName, workspaceId },
        "sidebarItem surface references unknown view — keeping viewName for debug"
      );
      return item;
    }
    return { ...item, surface: { ...item.surface, viewId: resolvedId } };
  });
  if (patchedSurfaceItems) {
    resolvedLayout = {
      ...(resolvedLayout ?? settings.layout),
      sidebarItems: patchedSurfaceItems,
    };
  }

  // The full resume ledger, through the ONE template-state writer. The state
  // stays "building": "active" is the finisher's to write, once the caller's
  // layer 2 has run (`finishTemplateApply`, api) — a crash in between leaves
  // an honest "building", never an "active" space missing its living layers.
  // (Leaving "failed" behind also clears a prior attempt's failure fields.)
  await writeTemplateState(
    dbConn,
    workspaceId,
    { state: "building", completedSteps: [...completedSteps] },
    { userId }
  );
  // Atomically persist the accumulated view settings in ONE call:
  // profileBentoViewIds, profileEntityBentoTemplates, homeDashboardViewId.
  const finalSettingsPatch: Partial<WorkspaceSettings> = {};
  if (resolvedLayout) {
    finalSettingsPatch.layout = resolvedLayout;
  }
  if (Object.keys(profileBentoViewIds).length > 0) {
    finalSettingsPatch.profileBentoViewIds = profileBentoViewIds;
  }
  if (
    definition.profileEntityBentoTemplates &&
    Object.keys(definition.profileEntityBentoTemplates).length > 0
  ) {
    finalSettingsPatch.profileEntityBentoTemplates =
      definition.profileEntityBentoTemplates;
  }
  finalSettingsPatch.homeDashboardViewId = homeView!.id;

  await workspaceRepo.mergeSettings(workspaceId, finalSettingsPatch, userId);

  logger.info(
    {
      workspaceId,
      profileCount: profileIds.length,
      viewCount: viewIds.length,
      entityCount: entityIds.length,
      createdBy,
      packageSlug,
      templateId,
      templateName,
      completedSteps,
    },
    "Workspace created from definition"
  );

  onProgress?.("done", 100, "Complete");

  return {
    workspaceId,
    profileIds,
    viewIds,
    entityIds,
    ...(notAdded.length > 0 ? { notAdded } : {}),
    ...leftOutItems(leftOut),
    ...(packageVersion ? { pendingVersionStamp: packageVersion } : {}),
    ...(startPage !== undefined ? { startPage } : {}),
  };
}
