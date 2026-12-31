/**
 * reconcileWorkspaceFromDefinition
 *
 * Brings an EXISTING workspace's definition up to a template — NON-DESTRUCTIVELY
 * and idempotently. NINE sections, and their convergence semantics DIFFER; a
 * reader who assumes one rule for all of them will misdiagnose this file (that
 * has happened — an earlier version of this header listed only sections 1-3 and
 * a reviewer concluded the applier writes a strict subset of what the caller
 * stamps):
 *   1 settings · 2/2b profiles + property-defs · 3 views · 4 entity links ·
 *   5 home bento · 6 layout — all ADD-ONLY / additive-merge, except that an
 *   installed entity link's `required` mark is rewritten to the template's
 *   (`required-link-mark.ts`: compared and written key for key).
 *   7 automations — ONLY with `seedAutomations` (the `base` defaults; a space
 *     template's automations are layer 2). VERSION-AWARE: stamps `metadata.seedVersion = defHash`,
 *     hashing exactly the fields its update writes, and re-converges on drift.
 *     This is the correct marker pattern; copy it, not the ones below.
 *   8 commands · 9 relation-defs — CREATE-IF-MISSING, no version concept: seeded
 *     once, thereafter owned by the user. An edited command is never overwritten
 *     — and neither is an UNTOUCHED one, because there is no per-row marker to
 *     tell the two apart.
 *
 * NOT handled here: playbooks, stages and loops. Those live in
 * `packages/api/src/services/package-apply-post-workspace.ts`, which this
 * reconcile never calls — so they converge on install only.
 *
 * This is the counterpart to `createWorkspaceFromDefinition`: that one provisions
 * a fresh workspace; this one SYNCS a live one to a (possibly newer) template
 * without touching entity data. There was previously NO such path — all
 * provisioning was fresh-create or resume-a-failed-build — so an older workspace
 * could never be updated to the current template without hand edits.
 *
 * Guarantees (the whole point):
 *   • ADD-ONLY. Never deletes a profile, property-def, view, or entity.
 *   • Never MUTATES a property-def's value_type in place (changing a type does
 *     NOT migrate stored entity.properties, so an in-place change is silently
 *     read-lossy). A slug whose template type differs from the live type is
 *     reported as a CONFLICT and left untouched — the caller decides.
 *   • Profiles reuse the create-path resolution (reuse pod-wide system/shared +
 *     grant access; create workspace-scoped if absent). Fields on a reused
 *     pod-wide profile are added as WORKSPACE OVERLAYS (workspace_id = this ws)
 *     so they never leak to sibling workspaces.
 *   • Views are find-or-create-by-name (the create path blind-inserts → would
 *     duplicate every run); bento/flow views are skipped here (a bento comes
 *     only from the create path, when the template declares one).
 *   • Settings (capabilities/subtype) are merged additively. Who can see the
 *     space (`workspaceVisibility`) is never written: only its creation sets it.
 *
 * `dryRun: true` computes the full diff without writing — use it to preview.
 */

import { createHash } from "crypto";
import { startOfNewPath } from "../services/lifecycle/start-of-new-path.js";
import {
  accessKey,
  bringBackKey,
  carryFormerNames,
  countOfInstalled,
  fillTemplateGiven,
  givenBy,
  recordIsWhole,
  recordKnows,
  recordTemplateGiven,
  seenOfInstalled,
  TEMPLATE_RECORD_KINDS,
  templateItemChoiceId,
  templateItemKey,
  templateTextPrint,
  type TemplateItemLeft,
  type TemplateGiven,
  type TemplateItemsSeen,
} from "./template-given.js";
import { readEvents } from "../events/read-events.js";
import { stableStringify } from "./stable-stringify.js";
import { uuidFromTextSql } from "./uuid-from-text.js";
import { getDb, sql } from "../client-pg.js";
import {
  and,
  desc,
  eq,
  inArray,
  isNull,
  or,
  sql as drizzleSql,
} from "drizzle-orm";
import {
  entities,
  onboardingSeedSystemData,
  ONBOARDING_SCAFFOLD_SYSTEM_DATA_KEY,
  ONBOARDING_SEED_KEY_SYSTEM_DATA_KEY,
} from "../schema/entities.js";
import { automations, type FlowDefinition } from "../schema/automations.js";
import {
  intelligenceCommands,
  type DerivedInput,
} from "../schema/intelligence-commands.js";
import { EventRepository } from "../repositories/event-repository.js";
import { DocumentRevisionConflictError } from "./claim-document-revision.js";
import { WorkspaceRepository } from "../repositories/workspace-repository.js";
import {
  ProfileRepository,
  declaredProfilePresentation,
  setProfileDescription,
  setProfilePresentation,
} from "../repositories/profile-repository.js";
import { ProfileScope, type Profile } from "../schema/profiles.js";
import {
  leaveOutUnknownTypes,
  restorableType,
  restoreDeletedType,
  usesOfTypes,
} from "./leave-out-deleted-types.js";
import { resolveProfileForApply } from "./resolve-profile-for-apply.js";
import { ownerAndActor } from "./owner-person.js";
import { normalizeProfileScope } from "./normalize-profile-scope.js";
import {
  buildStoredConstraints,
  normalizeEnumOptions,
  readStoredEnum,
  readStoredEnumOptions,
  type StoredEnumOption,
} from "./property-enum.js";
import {
  declareLifecycle,
  withLifecycleOptions,
} from "../services/lifecycle/declare-lifecycle.js";
import { setLifecycleInitialStatus } from "../services/lifecycle/lifecycle-def-guard.js";
import {
  applyTemplatePropertyRoles,
  emptyTemplatePropertyRolesReport,
  type TemplatePropertyRolesReport,
} from "./apply-template-property-roles.js";
import type {
  PropertyDef,
  PropertyValueType,
} from "../schema/property-defs.js";
import { asPropertyInputType } from "../schema/property-defs.js";
import { PropertyDefRepository } from "../repositories/property-def-repository.js";
import { ProfilePropertyRepository } from "../repositories/profile-property-repository.js";
import { RelationDefRepository } from "../repositories/relation-def-repository.js";
import { ProfileRelationRepository } from "../repositories/profile-relation-repository.js";
import {
  ViewNotFoundError,
  ViewRepository,
  ViewShowsNothingError,
} from "../repositories/view-repository.js";
import { isForeignKeyViolation, isUniqueViolation } from "./pg-errors.js";
import { ProfileKindTwinError } from "./profile-slug-precedence.js";
import { views } from "../schema/views.js";
import { profileRelations } from "../schema/profile-relations.js";
import { workspaces } from "../schema/workspaces.js";
import {
  convergeSpaceBrief,
  projectTemplateBrief,
  seedRefResolver,
  type SpaceBriefConvergence,
} from "./space-brief-seed.js";
import type {
  WorkspaceLayoutDefinition,
  WorkspaceSettings,
  WorkspaceLayoutConfig,
} from "../schema/workspaces.js";
import type { WorkspaceDefinitionInput } from "./create-workspace-from-definition.js";
import {
  resolvePropertyTargetProfiles,
  ownPropertyDef,
  declaredTargetConstraints,
  declaredTargetSlugs,
  type PropertyTargetResolutionReport,
} from "./resolve-property-target-profiles.js";
import {
  resolvePropertyRelationDefs,
  type PropertyRelationResolutionReport,
} from "./resolve-property-relation-defs.js";
import { createLogger } from "@synap-core/core";
import { readTemplateState, writeTemplateState } from "./template-state.js";
import {
  KIND_PACKAGE_STAMP_KEY,
  VIEW_NAME_STAMP_KEY,
  pickTemplateItemRow,
  readFormerNames,
  sureFormerNames,
  viewNameStamp,
  type TemplateNameChange,
} from "./template-item-name.js";
import {
  decideFieldLabel,
  definitionInLanguage,
  readTemplateLabelsHere,
} from "./template-definition-labels.js";
import {
  kindNameStamps,
  readTemplateNames,
  recordTemplateLabels,
  stampTemplateNames,
} from "./template-names.js";
import {
  intentChangeLines,
  intentSlugs,
  projectTemplateIntent,
  readStoredIntent,
} from "./workspace-intent.js";
import { declaredLifecycleProfilesStatement } from "../services/lifecycle/project-lifecycle-columns.js";
import { insertAutomation } from "./insert-automation.js";
import { syncPlaybookRunStarters } from "./playbook-run-starters.js";
import {
  installTemplateDocuments,
  readTemplateDocumentBodies,
  resolveDocumentSidebarItem,
} from "./template-documents.js";
import {
  documentBodyPrint,
  templateDocumentBody,
} from "./template-document-body.js";
import { writeTemplateDocumentBody } from "./template-body-writer.js";
import {
  readRequiredLinkMark,
  withRequiredLinkMark,
} from "./required-link-mark.js";
import {
  bindWebhookSourceDeclaration,
  readWebhookSourceDeclaration,
  WebhookSourceDeclarationError,
} from "./webhook-source-declaration.js";
import { resolvePropertyLabel } from "./property-presentation.js";
import {
  mergeTemplateStates,
  requirementsGained,
  statePartValue,
  statePartsOf,
  type StatePart,
} from "./merge-template-states.js";
import { readLegacyBlock } from "@synap-core/types/blocks";
import { DAY_MS } from "@synap-core/types/time";
import {
  humanizeToken,
  resolvePackageFieldLabel,
} from "@synap-core/types/vocabulary";

const logger = createLogger({ module: "reconcile-workspace-from-definition" });

/** The `metadata.seedVersion` of a seeded automation: its flow + description. */
export function automationSeedHash(
  flowDefinition: unknown,
  description: string | null | undefined
): string {
  return createHash("sha256")
    .update(
      stableStringify({ flowDefinition, description: description ?? null })
    )
    .digest("hex");
}

export interface ReconcileOptions {
  workspaceId: string;
  /** Actor performing the sync (must be authorized to write the workspace). */
  userId: string;
  definition: WorkspaceDefinitionInput;
  /** Compute the diff without applying any write. */
  dryRun?: boolean;
  /**
   * Union new capabilities onto the live set instead of replacing wholesale.
   * TRUE only for additive compose-overlay applies — NEVER for boot/manual
   * "sync to canonical template" reconciles, or a capability removed from a
   * template could never be removed live.
   */
  mergeCapabilities?: boolean;
  /**
   * The profiles created so far by one pass over several spaces (a pod start).
   * This call adds what it creates; what is in it is shared with every space
   * of the pass that declares it.
   */
  createdInPass?: Set<string>;
  /**
   * The template IDENTITY to bind to the reconciled space (an explicit
   * install-onto-existing, the boot pass). Never the version: the stamp says
   * "converged", which this layer-1 pass alone cannot earn — it is written
   * only by the ONE finisher (`finishTemplateApply` / `finishBootConvergence`,
   * @synap/api). Set only when provided.
   */
  packageSlug?: string;
  /**
   * The package whose definition this is, stamped as
   * `metadata.installedByPackage` on each view and automation this pass
   * CREATES (never on one that exists: the first installer keeps it). Says who
   * installed the row, binds nothing. Defaults to `packageSlug`.
   */
  installedByPackage?: string;
  /**
   * What a person said yes to (founder, 23 Dec 2026, decision e88b9d40: "only
   * new types and new fields arrive alone. The rest waits for your yes").
   *
   *   absent    — nothing: a pod start. New types, their links and new fields
   *               are added; everything else is listed (`items.left`,
   *               `waiting`) and left as it is.
   *   "update"  — an update of what the space has. It brings the rest, except
   *               an item a person removed, one nobody can tell about, and a
   *               type of another space, which this one cannot use: each
   *               needs its own yes (`answerTemplateItems`). Such a type is
   *               left out with the views and the menu items on it, and said in
   *               `profiles.leftOut` too.
   *   "install" — the first time the template lands here: everything, and the
   *               types it declares are shared with this space.
   *
   * Absent unless a caller says so: a new start path cannot apply by accident.
   */
  accepted?: "update" | "install";
  /**
   * The space's owner accepts this, not a pod admin: nothing another space
   * reads is written (`ownKind`). What the template would change there is
   * listed in `report.heldForAdmin`, for a pod admin.
   */
  withinSpace?: boolean;
  /**
   * Flow-persist validator for seeded automations: returns an error message, or
   * null when the flow may be stored. INJECTED because this package has no
   * `@synap-core/types` dependency — callers in `@synap/api` pass
   * `unfilteredAiFanoutError` (the ONE AI fan-out filter rule every other flow
   * door runs). A flow that fails is skipped (never stored) and reported under
   * `automations.rejected`.
   */
  validateFlow?: (flow: unknown) => string | null;
  /**
   * The caller took out of `definition` the views that still sit in another
   * template (`withoutItemsElsewhere`, @synap/api), so a `movedFrom` view left
   * in it is nowhere and may be made. Unset (the start-up passes), none is.
   */
  movedViewsChecked?: boolean;
  /**
   * Create and refresh the definition's `flowAutomations` (step 7). TRUE only
   * for the pod's own `base` defaults (`template-apply/base-defaults.ts`). A
   * space template's automations are LAYER 2: written by an apply a person
   * accepted (`applyPackagePostWorkspace`), never here. This pass runs at
   * every pod start, and used to create a template's new automations active,
   * and to replace the flow of ones a person had edited, with nobody asked.
   *
   * `true` = the space is being BORN: create what is missing. `"untouched"` =
   * a pod start: create nothing, and refresh a row only when its stamp proves
   * nobody changed it since Synap wrote it.
   */
  seedAutomations?: true | "untouched";
  /**
   * What this space last received WHOLE from this package, when the caller has
   * proven it (`@synap/api` `installedTemplateOf`: the recorded version is the
   * hash of this very content, and that apply was finished). Read once, on a
   * space older than the record (`settings.templateGiven`): the record is then
   * written from it, instead of asking the person about everything.
   */
  installed?: {
    definition: WorkspaceDefinitionInput;
    /** Its automations, by `templateItemKey.automation`: with a row, or none. */
    automations: { here: readonly string[]; missing: readonly string[] };
    /** It is also what this pass applies: nothing newer was ever here. */
    current: boolean;
  };
  /**
   * What the space last received could not be read NOW (the catalog did not
   * answer): a start writes no record, so the next one tries again.
   */
  recordLater?: boolean;
  /**
   * Who reads the report, when not `userId`: a deleted type they could never
   * see is not in it.
   */
  reader?: string;
  /** Internal: read what `definition` gives, as on a space given nothing. */
  readsGiven?: true;
}

/**
 * INSTALL LAYER — one axis of "did this install fully land?".
 *
 * Prior art is K8s `status.conditions[]`: a LIST of typed axes, not a boolean,
 * so an object can honestly report "the workspace exists and is usable, but
 * this layer is degraded". dpkg's `iF` half-configured state and Terraform's
 * partially-updated state are the same idea — record the partial, name it, and
 * give the caller a read door, rather than rolling back or claiming success.
 *
 * WHY THIS EXISTS. A workspace install has two layers:
 *   1. `template-reconcile` — profiles / property-defs / views / entity links
 *      (`reconcileWorkspaceFromDefinition`).
 *   2. `post-workspace` — capabilities / playbooks / automations / loops / cells
 *      / action placements (`applyPackagePostWorkspace`).
 * Layer 2 failing does NOT make the workspace unusable, so `createFromDefinition`
 * deliberately does not throw — but it also had nowhere to SAY so, and therefore
 * returned a clean report for an install whose living layers all failed. The
 * applier already stamps the durable half of this truth into
 * `workspace.settings` (`provisioningStatus:"failed"`, `failedStep`,
 * `failedStepError`, projected by Hub `GET /workspaces`); this is the
 * response-shaped half, for the caller that is holding the install result right
 * now.
 *
 * OPTIONAL BY CONTRACT. Both UI consumers derive their type via
 * `RouterOutputs[...]`, so an optional field keeps them compiling and lets each
 * surface opt in to rendering it. ABSENT means "no layer reported a failure",
 * never "unknown".
 */
export interface InstallLayerReport {
  /** Which install layer this axis describes. */
  layer: "template-reconcile" | "post-workspace";
  /** `applied` = the layer ran to completion. `failed` = it threw; the workspace
   *  itself still exists and the install is resumable (re-run to resume). */
  status: "applied" | "failed";
  /** Operator-facing failure detail. Present only for `failed`. */
  message?: string;
}

/** Something other spaces read too, that a pass within one space left alone. */
export interface HeldForAdmin {
  what: "kind" | "field" | "value" | "choices" | "path" | "link";
  profile: string;
  /** The field (`field`, `choices`, `path`) or the other kind (`link`). */
  slug?: string;
  /** What would change, in words (`value`: its words, its look, a start…). */
  line?: string;
}

/**
 * Only this space reads this kind. A shared or system one is read by others,
 * and so is one of this space whose records are pod-wide.
 */
export const ownKind = (
  kind: {
    scope: string;
    workspaceId: string | null;
    entityScope: string | null;
  },
  workspaceId: string
): boolean =>
  kind.scope === "workspace" &&
  kind.workspaceId === workspaceId &&
  kind.entityScope === "workspace";

export interface ReconcileReport {
  workspaceId: string;
  dryRun: boolean;
  settings: { merged: string[] };
  /**
   * Names the template changed, for the person to take (`template-names.ts`).
   * This pass writes none of them, accepted or not.
   */
  names?: TemplateNameChange[];
  /** `withinSpace` only: what waits for a pod admin. Empty = nothing. */
  heldForAdmin?: HeldForAdmin[];
  /**
   * The space brief's three-way convergence (`settings.onboarding`). Absent
   * when this reconcile does not own the brief (no identity: a compose
   * overlay or the base-defaults pass). `conflicts` are fields the user edited
   * while the template moved too — left alone, reported here.
   */
  brief?: {
    outcomes: SpaceBriefConvergence["outcomes"];
    conflicts: SpaceBriefConvergence["conflicts"];
    /** A concurrent brief write won the compare-and-set; retried next pass. */
    raced?: true;
  };
  profiles: {
    added: string[];
    reused: string[];
    /** Existing workspace-scoped profiles promoted to shared to resolve-and-share. */
    promoted: string[];
    /**
     * Declared kinds and roles that exist on the pod and this space cannot
     * use, left that way (see `ReconcileOptions.accepted`). Absent = none.
     */
    leftOut?: Array<{
      slug: string;
      name: string;
      reason: "not-in-this-space" | "limited-to-a-space";
    }>;
    /**
     * Slugs where an existing same-slug profile was found but could NOT be
     * safely promoted (another user's private row, or the pod-wide slug seat is
     * held by a soft-deleted shared row), so a DUPLICATE workspace-scoped
     * profile was created instead. This is the one branch where the dedup
     * keystone knowingly fails to dedup — surfaced, never silent.
     */
    deferred: string[];
    /**
     * Declared slug matched an existing profile of a DIFFERENT profileKind
     * (kind vs role). The merge was SKIPPED and the existing row left untouched
     * — the caller decides (never a silent kind flip).
     */
    conflicts: Array<{
      slug: string;
      existingKind: string;
      declaredKind: string;
    }>;
    /**
     * Declared `scope`/`entityScope` on a REUSED slug diverged from the live
     * row. ADVISORY (unlike `conflicts`, which skips): the profile was still
     * reused and the live row left untouched — the declared scope was NOT
     * applied. Surfaced so `market install`/reconcile callers can decide whether
     * to escalate; the first creator owns placement/visibility.
     */
    scopeConflicts: Array<{
      slug: string;
      existingScope: string;
      declaredScope: string;
      existingEntityScope: string;
      declaredEntityScope: "pod" | "workspace" | null;
    }>;
    /**
     * Profiles whose `uiHints.presentation` this run wrote (new or changed),
     * through `setProfilePresentation`. Absent when none moved.
     */
    presentations?: string[];
  };
  properties: {
    /** New overlay/base property-defs added. */
    added: Array<{ profile: string; slug: string }>;
    /** Already present (same slug, same type) — left as-is. */
    skipped: Array<{ profile: string; slug: string }>;
    /**
     * Existing property whose enum options were synced to the template (values
     * added). `added` names each option the update brings: its key (what a
     * write carries) and its label.
     */
    enumsUpdated: Array<{
      profile: string;
      slug: string;
      added: Array<{ key: string; label: string }>;
      /**
       * States the field already had that gain a requirement
       * (`requirementsGained`): each `option` as it is after, with only what
       * it gains. Absent when none does.
       */
      requiresAdded?: Array<{
        key: string;
        option: StoredEnumOption;
        blockerKeys: string[];
      }>;
    }>;
    /**
     * Fields whose name the template changed (`decideFieldLabel`):
     * `follows` = this pass writes the template's name (it still held one the
     * template gave before), `kept` = the person's own name stays. Absent when
     * none.
     */
    labelsChanged?: Array<{
      profile: string;
      slug: string;
      from: string;
      to: string;
      outcome: "follows" | "kept";
    }>;
    /**
     * The profile already links a POD-WIDE GLOBAL def (profile_id + workspace_id
     * NULL) with this slug, so the template's declaration was NOT applied: a
     * global def is shared by every kind that links it, and one template's
     * enum/constraints must never narrow it for all of them (the 2026-10-12
     * `source` incident). Rename the template's property to claim it. Optional
     * so older report fixtures stay valid.
     */
    globalsKept?: Array<{ profile: string; slug: string }>;
    /**
     * Lifecycle declarations (0319, work model L1): `declared` = the profile's
     * lifecycle link was set (or already was — `unchanged` is not listed);
     * `refused` = the template's declaration could not be applied, with why.
     * Optional so pre-0319 report fixtures stay valid.
     */
    lifecycles?: {
      declared: Array<{ profile: string; property: string }>;
      refused: Array<{ profile: string; reason: string }>;
      /** The template's `initialStatus`, filled on a lifecycle that had none. */
      initial?: Array<{ profile: string; status: string }>;
      /**
       * A REUSED profile that already declares a DIFFERENT lifecycle keeps it
       * (`declareLifecycle` `keepExisting`): `property` is the template's,
       * `existing` the one the pod runs. Not a refusal (the stamp is not
       * withheld for it); template health reports the mismatch.
       */
      kept?: Array<{ profile: string; property: string; existing: string }>;
    };
    /**
     * The fields' property roles (founder decision D1,
     * `applyTemplatePropertyRoles`): declared, refused with why, or kept (a
     * reused profile's own). Absent when the definition declares none.
     */
    roles?: TemplatePropertyRolesReport;
    /** Template type differs from the live type — NOT changed; needs a decision. */
    conflicts: Array<{
      profile: string;
      slug: string;
      liveType: string;
      templateType: string;
    }>;
    /**
     * `entity_id` properties whose declared `targetProfileSlug` was resolved to
     * a live profile and written to `property_defs.target_profile_id` — the key
     * the entity picker constrains on. `set` covers defs this run created AND
     * pre-existing defs that were still NULL (the backfill); `unresolved` is
     * non-fatal, mirroring `entityLinks.unresolved`. See
     * `resolve-property-target-profiles.ts`.
     */
    targets: PropertyTargetResolutionReport;
    /**
     * `entity_id` properties whose declared `relation` (a relation_def slug)
     * was written to `property_defs.relation_def_id`, so their values link
     * through the property sync; `refused` says why a declaration was not
     * applied. Optional so older report fixtures stay valid. See
     * `resolve-property-relation-defs.ts`.
     */
    relations?: PropertyRelationResolutionReport;
  };
  views: {
    added: string[];
    skipped: string[];
    deferred: string[];
    /**
     * Views that come from another template (`movedFrom`), not made because
     * the caller did not say where they are (`movedViewsChecked`).
     */
    awaiting?: string[];
  };
  /**
   * Template documents (`utils/template-documents.ts`, the installer the create
   * door shares), keyed on `metadata.templateDocument.slug` in the space.
   * `added` = slug absent → created (a dry run: would be); `skipped` = the
   * space has it (live, or deleted by the person) → not created again.
   * `updated` = the titles of the live ones whose body nobody changed, which
   * this pass brings to the template's (a dry run: would); a body a person
   * changed is kept, and offered in `items.left` (`templateItemKey.body`).
   */
  documents: { added: string[]; skipped: string[]; updated?: string[] };
  /**
   * Schema-level links between entity types (relation_defs + profile_relations).
   * `added` = a (source, target, type) edge that did not exist and was created.
   * `updated` = already present, and its `required` mark was rewritten to
   * what the template declares now (`withRequiredLinkMark`).
   * `skipped` = already present (idempotent no-op).
   * `unresolved` = a source/target profile slug could not be resolved to a live
   * profile in this workspace — left untouched, non-fatal.
   */
  entityLinks: {
    added: string[];
    updated: string[];
    skipped: string[];
    unresolved: string[];
  };
  /**
   * Home bento dashboard merge (an overlay's `bentoLayout` widgets +
   * `bentoViewBlocks` views). ADDITIVE: an overlay never overwrites the base's
   * dashboard.
   *   `created`   = the workspace had no home view yet, so one was created from
   *                 the overlay's bento (mirrors the create path).
   *   `blocksAdded` = block ids appended below the base blocks (see the merge
   *                 semantics in the step-5 comment).
   *   `skipped`   = overlay declared no bento, or an existing home view already
   *                 rendered every declared view block (nothing to append).
   */
  home: { created: boolean; blocksAdded: string[]; skipped: boolean };
  /**
   * Sidebar layout merge (an overlay's `layoutConfig.sidebarItems`). Base items
   * kept, overlay items appended, deduped by a stable per-kind key. `added` =
   * the dedup keys of overlay items appended to the workspace's sidebar.
   *
   * `primarySurfaceChanged` is always false: `settings.layout.primarySurface`
   * is no longer written by a reconcile (a space's Home is its attached
   * surface). The field stays so readers of the report keep compiling.
   */
  layout: { sidebarItemsAdded: string[]; primarySurfaceChanged: boolean };
  /**
   * Flow automations reconciled version-aware (keyed on `(workspaceId, name)`).
   *   `created` = no row for that name → inserted.
   *   `updated` = a row existed but its stored `metadata.seedVersion` (content
   *               hash, or a legacy int) differed from the definition's hash →
   *               `flowDefinition`+`description` overwritten, hash re-stamped,
   *               `automations.version` bumped.
   *   `skipped` = stored hash equals the definition hash → no-op; and, at a
   *               pod start, a row that is missing or that a person changed.
   * Values are automation names.
   */
  automations: {
    created: string[];
    updated: string[];
    skipped: string[];
    /** Flows refused by `opts.validateFlow` — not stored; `error` says why. */
    rejected?: Array<{ name: string; error: string }>;
  };
  /**
   * Default intelligence commands seeded create-if-missing (keyed on `title`).
   * `created` = title absent → inserted; `skipped` = title already present
   * (left untouched — a seeded command is owned by the user after first seed).
   */
  commands: { created: string[]; skipped: string[] };
  /** Held before this pass, added by it, and left with why. */
  items: TemplateItemsSeen;
  /** Changes to what the space holds that wait for a yes, one line each. */
  waiting: string[];
  /**
   * What an accepted pass brings or changes that no other list of this report
   * names, one line each: a dry run's are shown to the person before their yes.
   */
  alsoChanged: string[];
  /** What the pass left out with no choice to make, and why, one line each. */
  notAdded: string[];
  /**
   * Items this pass tried to write and passed over, with why: something on
   * the space stands in the way (a name already taken, a row deleted
   * meanwhile). The rest arrived. Any other error stops the pass.
   */
  passedOver?: string[];
  /**
   * Relation defs seeded create-if-missing (keyed on `slug`), carrying full
   * metadata (description/isDirectional/uiHints). DISTINCT from `entityLinks`,
   * which reuses the def that resolves for a slug and creates one only when
   * nothing does.
   * `created` = slug absent → inserted; `skipped` = slug already present
   * (workspace-scoped or pod-wide) → left untouched.
   */
  relationDefs: { created: string[]; skipped: string[] };
  /**
   * PER-LAYER install health — see `InstallLayerReport`. OPTIONAL and additive:
   * absent means no layer reported a failure. Populated by the callers that own
   * the multi-layer install (`createFromDefinition`), not by this reconciler
   * itself — layer 2 is not the reconciler's business, but the report is the
   * only channel the caller has back to the installer.
   */
  layers?: InstallLayerReport[];
  /**
   * Set by the one pass that wrote the record of a space older than it
   * (`ReconcileOptions.installed`): how many items it says the person changed,
   * how many they removed, and how many nobody can tell about.
   */
  recorded?: { given: number; edited: number; removed: number; unsure: number };
}

type TemplateLink = NonNullable<
  WorkspaceDefinitionInput["entityLinks"]
>[number];
type TemplateNamesOf = Pick<
  WorkspaceDefinitionInput,
  "profiles" | "relationDefs"
>;
export const templateKindName = (
  definition: TemplateNamesOf,
  slug: string
): string =>
  definition.profiles?.find((p) => p.slug === slug)?.displayName ??
  humanizeToken(slug);
const templateRelationName = (
  definition: TemplateNamesOf,
  slug: string
): string =>
  definition.relationDefs?.find((d) => d.slug === slug)?.displayName ??
  humanizeToken(slug);

/** The key of a link on a report (`entityLinks`). */
export const templateLinkKey = (link: TemplateLink): string =>
  `${link.sourceProfileSlug}->${link.targetProfileSlug}:${link.type}`;

/**
 * Why the SPACE refuses a write, in a person's words: something they made,
 * renamed or deleted stands in the way. Null for every other error.
 */
export function refusedBySpace(err: unknown): string | null {
  if (isUniqueViolation(err) || err instanceof ProfileKindTwinError)
    return "something here already has this name";
  if (isForeignKeyViolation(err) || err instanceof ViewNotFoundError)
    return "what it belongs to was deleted";
  if (err instanceof ViewShowsNothingError)
    return "this space does not have the type it shows";
  return null;
}

/** A link between two types, by the names the template gives them. */
export const templateLinkWords = (
  definition: TemplateNamesOf,
  link: TemplateLink
): string =>
  `"${templateKindName(definition, link.sourceProfileSlug)}" to "${templateKindName(definition, link.targetProfileSlug)}" (${templateRelationName(definition, link.type)})`;

/** A live view row, narrowed to what definition view-reference resolution reads. */
export interface ViewRefCandidate {
  id: string;
  name: string | null;
  type: string | null;
  config: unknown;
}

export type ViewRefResolution =
  | { viewId: string }
  | { skip: "unknown" | "ambiguous"; candidateIds: string[] };

/**
 * A home cell tile's identity in either spelling (legacy `widgetType` +
 * `config`, the one Block's `cellKey` + `props`): the same tile matches. Read
 * by the home merge below and by the extension switch, which takes out what
 * this merge put in. The order of its settings says nothing: the database
 * stores them in its own.
 */
export function homeTileKey(
  b: Record<string, unknown>,
  print: (settings: unknown) => string = stableStringify
): string {
  const block = readLegacyBlock(b);
  return block?.kind === "cell"
    ? `${block.cellKey ?? block.instanceId}:${print(block.props ?? {})}`
    : `${String(b.widgetType ?? b.cellKey)}:${print(b.config ?? b.props ?? {})}`;
}

/** The template's tiles as the first records spelled them, and as now. */
const formerTileKeys = (definition: WorkspaceDefinitionInput) =>
  (definition.bentoLayout ?? []).map((widget) => {
    const tile = { ...widget, kind: "widget", config: widget.config ?? {} };
    return [
      templateItemKey.home(homeTileKey(tile, JSON.stringify)),
      templateItemKey.home(homeTileKey(tile)),
    ] as const;
  });

/**
 * The Home tiles of a template that take the place of one the space has: the
 * same cell, with other words or settings. A tile the template gave and no
 * longer declares is one; so is a tile nobody can tell about, in the very same
 * place, when the one the template gave is gone. Two that fit: no pair. Pure.
 */
export function pairChangedTiles(input: {
  live: ReadonlyArray<Record<string, unknown>>;
  template: ReadonlyArray<Record<string, unknown>>;
  /** The record; absent on a space older than it. */
  given: Record<string, string> | undefined;
  /** Tiles nobody could tell about on an earlier pass. */
  unsure?: readonly string[];
}): Array<{ was: Record<string, unknown>; now: Record<string, unknown> }> {
  const keyOf = (b: Record<string, unknown>) =>
    templateItemKey.home(homeTileKey(b));
  const cellOf = (b: Record<string, unknown>) => {
    const block = readLegacyBlock(b);
    return block?.kind === "cell" ? block.cellKey : undefined;
  };
  const placeOf = (b: Record<string, unknown>) => stableStringify(b.pos ?? {});
  const { given } = input;
  const declared = new Set(input.template.map(keyOf));
  const here = new Set(input.live.map(keyOf));
  const free = input.live.filter((b) => cellOf(b) && !declared.has(keyOf(b)));
  /** One the template gave is neither here nor declared: changed, or gone. */
  const lost =
    !given ||
    Object.keys(given).some(
      (k) =>
        k.startsWith("home:") &&
        !k.startsWith("home:view:") &&
        !here.has(k) &&
        !declared.has(k)
    );
  const taken = new Set<Record<string, unknown>>();
  return input.template.flatMap((now) => {
    // Here already, or listed with no answer: the person took it away.
    if (here.has(keyOf(now)) || given?.[keyOf(now)] === "") return [];
    const same = free.filter((b) => !taken.has(b) && cellOf(b) === cellOf(now));
    const inPlace = (list: typeof same) =>
      list.filter((b) => placeOf(b) === placeOf(now));
    const ours = same.filter((b) => !!given && keyOf(b) in given);
    const others =
      lost || input.unsure?.includes(keyOf(now))
        ? inPlace(same.filter((b) => !ours.includes(b)))
        : [];
    const fits =
      ours.length === 1 ? ours : ours.length > 1 ? inPlace(ours) : others;
    if (fits.length !== 1) return [];
    taken.add(fits[0]!);
    return [{ was: fits[0]!, now }];
  });
}

/** One changed Home tile, in the words it shows when they are what changed. */
function tileChangeWords(
  was: Record<string, unknown>,
  now: Record<string, unknown>
): string {
  const words = (b: Record<string, unknown>): unknown => {
    const c = (b.config ?? b.props ?? {}) as Record<string, unknown>;
    return c.title ?? c.label ?? c.text;
  };
  const [from, to] = [words(was), words(now)];
  return typeof from === "string" && typeof to === "string" && from !== to
    ? `Home block "${from}" becomes "${to}"`
    : `Home block "${String(to ?? now.widgetType)}" changes`;
}

/** Every key a type can have on the record, by what the template says of it. */
function templateTypeKeys(type: {
  slug: string;
  description?: string;
  presentation?: unknown;
  uiHints?: unknown;
  lifecycle?: { property: string; initialStatus?: string };
  properties?: ReadonlyArray<{
    slug: string;
    role?: unknown;
    relation?: string;
    targetProfileSlug?: string;
    targetProfileSlugs?: readonly string[];
    constraints?: unknown;
    enumOptions?: unknown;
    enumValues?: unknown;
  }>;
}): string[] {
  const { slug: kind, lifecycle } = type;
  return [
    templateItemKey.kind(kind),
    ...(type.description ? [templateItemKey.about(kind)] : []),
    ...(declaredProfilePresentation(type) ? [templateItemKey.look(kind)] : []),
    ...(lifecycle ? [templateItemKey.path(kind)] : []),
    ...(type.properties ?? []).flatMap((p) => [
      templateItemKey.field(kind, p.slug),
      ...((lifecycle?.property === p.slug
        ? lifecycle.initialStatus
        : (p.constraints as { defaultValue?: unknown } | undefined)
            ?.defaultValue) != null
        ? [templateItemKey.starts(kind, p.slug)]
        : []),
      ...(p.role ? [templateItemKey.role(kind, p.slug)] : []),
      ...(declaredTargetSlugs(p).length > 0
        ? [templateItemKey.points(kind, p.slug)]
        : []),
      ...(declaredTargetSlugs(p).length > 1
        ? [templateItemKey.alsoPoints(kind, p.slug)]
        : []),
      ...(p.relation ? [templateItemKey.links(kind, p.slug)] : []),
      ...(
        normalizeEnumOptions(p.enumOptions) ??
        (Array.isArray(p.enumValues) ? p.enumValues : []).map((key) => ({
          key: String(key),
        }))
      ).flatMap((state) => [
        templateItemKey.state(kind, p.slug, state.key),
        ...statePartsOf(state)
          .filter((part) => part !== "label")
          .map((part) =>
            templateItemKey.statePart(part, kind, p.slug, state.key)
          ),
      ]),
    ]),
  ];
}

/** The types a view of a template shows. One missing: the view is left out. */
export const typesOfView = (view: {
  scopeProfileSlug?: string;
  scopeProfileSlugs?: string[];
}): string[] =>
  view.scopeProfileSlugs ??
  (view.scopeProfileSlug ? [view.scopeProfileSlug] : []);

/** The type a menu item opens. Missing: the item is left out. */
export const menuItemType = (item: {
  kind?: string;
  profileSlug?: string;
}): string | undefined =>
  item.kind === "profile" ? item.profileSlug : undefined;

/** Where the record keeps a menu item of the template. */
export const templateMenuKey = (
  item: NonNullable<WorkspaceLayoutConfig["sidebarItems"]>[number]
): string =>
  item.kind === "view" && item.viewName
    ? templateItemKey.menuView(item.viewName)
    : templateItemKey.menu(sidebarItemKey(item));

/** A sidebar item's identity: what the additive sidebar union dedupes on. */
export function sidebarItemKey(
  item: NonNullable<WorkspaceLayoutConfig["sidebarItems"]>[number]
): string {
  if (item.profileSlug) return `profile:${item.profileSlug}`;
  if (item.viewId) return `view:${item.viewId}`;
  if (item.viewName) return `viewName:${item.viewName}`;
  // A template document by its SLUG first, its identity in the space:
  // keyed by id, the item stored when the document was live no longer
  // matched once the person deleted it, and every update appended it again.
  if (item.documentSlug) return `documentSlug:${item.documentSlug}`;
  if (item.documentId) return `document:${item.documentId}`;
  if (item.appId) return `app:${item.appId}`;
  if (item.url) return `url:${item.url}`;
  if (item.cellKey) return `cell:${item.cellKey}`;
  return `raw:${JSON.stringify(item)}`;
}

/**
 * Resolve a definition's `{ viewSlug?, viewName }` reference to exactly ONE live
 * view — or refuse.
 *
 * Replaces a `name → id` map built by iterating the workspace's views, where the
 * LAST row with a given name won. View names are not unique: a workspace home
 * bento named after the graph it embeds ("Ecosystem Map") shares that name with
 * the graph, so an overlay block naming the graph resolved to the home bento
 * itself and the reconcile appended a block that embeds its own dashboard.
 *
 * Rules, in order:
 *   • `excludeViewId` is never a candidate — a bento block must never resolve to
 *     the bento that contains it.
 *   • A slug matches a live row's `config.slug` (the create path stamps it); an
 *     unstamped slug falls through to the name its definition view declares.
 *   • Several rows share the name/slug → keep the one whose type the definition
 *     declares for that view; else the single non-bento row.
 *   • Still more than one → `ambiguous`. Never guess.
 */
export function resolveDefinitionViewRef(
  ref: { viewName?: string; viewSlug?: string },
  liveViews: ReadonlyArray<ViewRefCandidate>,
  definitionViews: ReadonlyArray<{
    name?: string;
    displayName?: string;
    slug?: string;
    type?: string;
  }>,
  excludeViewId?: string
): ViewRefResolution {
  const pool = liveViews.filter((v) => v.id !== excludeViewId);
  const slugOf = (v: ViewRefCandidate): string | undefined => {
    const slug = (v.config as Record<string, unknown> | null)?.slug;
    return typeof slug === "string" ? slug : undefined;
  };
  const pick = (
    matches: ViewRefCandidate[],
    declaredType: string | undefined
  ): ViewRefResolution | undefined => {
    if (matches.length === 0) return undefined;
    if (matches.length === 1) return { viewId: matches[0]!.id };
    const typed = declaredType
      ? matches.filter((v) => v.type === declaredType)
      : [];
    if (typed.length === 1) return { viewId: typed[0]!.id };
    const nonBento = matches.filter((v) => v.type !== "bento");
    if (nonBento.length === 1) return { viewId: nonBento[0]!.id };
    return { skip: "ambiguous", candidateIds: matches.map((v) => v.id) };
  };

  const declaredBySlug = ref.viewSlug
    ? definitionViews.find((dv) => dv.slug === ref.viewSlug)
    : undefined;
  if (ref.viewSlug) {
    const bySlug = pick(
      pool.filter((v) => slugOf(v) === ref.viewSlug),
      declaredBySlug?.type
    );
    if (bySlug) return bySlug;
  }

  const names = [
    declaredBySlug?.name ?? declaredBySlug?.displayName,
    ref.viewName,
  ].filter((n, i, all): n is string => !!n && all.indexOf(n) === i);
  for (const name of names) {
    const declared =
      declaredBySlug &&
      (declaredBySlug.name ?? declaredBySlug.displayName) === name
        ? declaredBySlug
        : definitionViews.find((dv) => (dv.name ?? dv.displayName) === name);
    const byName = pick(
      pool.filter((v) => v.name === name),
      declared?.type
    );
    if (byName) return byName;
  }
  return { skip: "unknown", candidateIds: [] };
}

/**
 * The space's capability list after a reconcile (section 1), and the live
 * capabilities it drops. `null` = the definition declares none: the live list
 * is left as it is. Replaced by the template's list, except on an additive
 * pass (`merge`: a compose overlay, an adopt), which unions it. Pure: the
 * reconcile writes `next`, and an update's preview reads `removed` from the
 * same rule (`services/package-updates/space-update-preview.ts`, @synap/api).
 */
export function nextWorkspaceCapabilities(
  live: readonly string[] | null | undefined,
  declared: readonly string[] | null | undefined,
  merge: boolean
): { next: string[]; removed: string[] } | null {
  if (!declared) return null;
  const current = live ?? [];
  const next = merge
    ? Array.from(new Set([...current, ...declared]))
    : [...declared];
  const kept = new Set(next);
  return { next, removed: current.filter((c) => !kept.has(c)) };
}

/**
 * A board the person renamed on a pod older than the name marks: the event log
 * says it was created here under the template's name, and it is still here. It
 * is marked as the template's, so it is known under its new name; unmarked,
 * its old name read as missing, and a yes added a second one.
 *
 * The former software left no mark on its boards, so a person's own board of
 * that name and type, renamed since, is taken for it too: then the template's
 * is not offered, and nothing of theirs changes.
 */
async function markRenamedBoards(
  dbConn: any,
  input: {
    workspaceId: string;
    packageSlug: string;
    declared: ReadonlyArray<{
      name?: string;
      displayName?: string;
      type: string;
    }>;
  }
): Promise<void> {
  const { workspaceId, packageSlug } = input;
  const live: Array<{
    id: string;
    name: string;
    type: string;
    stamp: string | null;
  }> = await dbConn
    .select({
      id: views.id,
      name: views.name,
      type: views.type,
      stamp: drizzleSql<
        string | null
      >`${views.metadata} ->> ${VIEW_NAME_STAMP_KEY}`,
    })
    .from(views)
    .where(eq(views.workspaceId, workspaceId));
  const known = new Set(live.flatMap((v) => [v.name, v.stamp]));
  const missing = input.declared.flatMap((v) => {
    const name = v.name ?? v.displayName;
    return name && !known.has(name) ? [{ name, type: v.type }] : [];
  });
  if (missing.length === 0) return;
  const born: Array<{ id: string; name: string; by: string | null }> =
    await readEvents(
      { types: ["view.create.completed"], since: eventsSince() },
      ({ from, c, where }) =>
        dbConn
          .select({
            id: c.subjectId,
            name: drizzleSql<string>`${c.data} ->> 'name'`,
            by: drizzleSql<
              string | null
            >`${c.data} #>> '{metadata,installedByPackage}'`,
          })
          .from(from)
          .where(
            and(
              where,
              drizzleSql`coalesce(${c.workspaceId}, ${c.data} ->> 'workspaceId') = ${workspaceId}`,
              inArray(
                drizzleSql`${c.data} ->> 'name'`,
                missing.map((v) => v.name)
              )
            )
          )
          // The last one made: a former start made it again after a rename.
          .orderBy(desc(c.timestamp))
    );
  for (const { name, type } of missing) {
    const row = born
      .filter((b) => b.name === name && (!b.by || b.by === packageSlug))
      .map((b) => live.find((v) => v.id === b.id))
      .find((v) => v && v.type === type && !v.stamp);
    if (!row) continue;
    await dbConn
      .update(views)
      .set({
        metadata: drizzleSql`coalesce(${views.metadata}, '{}'::jsonb) || jsonb_build_object(${VIEW_NAME_STAMP_KEY}::text, ${name}::text)`,
      })
      .where(eq(views.id, row.id));
    logger.info(
      { workspaceId, packageSlug, board: name, now: row.name },
      "a board of the template was renamed here: known under its new name"
    );
  }
}

/** How far back that is read. Older: it is asked about, like any other. */
const ONCE_HERE_DAYS = 180;
const eventsSince = () => new Date(Date.now() - ONCE_HERE_DAYS * DAY_MS);

/**
 * Which of these missing items were here once: the event log says a board or a
 * starting record of that name was created in this space BY THE TEMPLATE. A
 * person's own of the same name proves nothing, nor does a board that is still
 * here under another name. No other sort of item leaves such a trace.
 */
async function readOnceHere(
  dbConn: any,
  workspaceId: string,
  packageSlug: string,
  missing: Record<string, string>
): Promise<Set<string>> {
  const keys = Object.keys(missing).filter((k) => /^(view|seed):/.test(k));
  if (keys.length === 0) return new Set();
  const rows: Array<{ key: string }> = await readEvents(
    {
      types: ["view.create.completed", "entity.create.completed"],
      since: eventsSince(),
    },
    ({ from, c, where }) => {
      const key = drizzleSql<string>`case when ${c.subjectType} = 'view'
        then 'view:' || (${c.data} ->> 'name')
        else 'seed:' || (${c.data} ->> 'type') || ':' || (${c.data} ->> 'title') end`;
      return dbConn
        .select({ key })
        .from(from)
        .where(
          and(
            where,
            drizzleSql`coalesce(${c.workspaceId}, ${c.data} ->> 'workspaceId') = ${workspaceId}`,
            // The marks an install writes on a board, and on a starting record.
            drizzleSql`(${c.data} #>> '{metadata,installedByPackage}' = ${packageSlug}
              or (${c.data} ->> 'createdByKind' = 'system'
                and ${c.data} #>> array['systemData', ${ONBOARDING_SCAFFOLD_SYSTEM_DATA_KEY}::text] = 'true'))`,
            inArray(key, keys),
            drizzleSql`not exists (select 1 from ${views} where ${views.id} = ${uuidFromTextSql(drizzleSql`${c.subjectId}`)})`
          )
        );
    }
  );
  return new Set(rows.map((r) => r.key));
}

/**
 * Which starting records of an extension the space has, deleted ones included:
 * by the installer's mark (`seedKey`, which a rename leaves), else by title,
 * the applying person's own or one the installer made here. `mark`: one the
 * installer made and never marked is marked now, so a later rename is known.
 */
async function readStartingRecords(
  dbConn: any,
  input: {
    workspaceId: string;
    userId: string;
    seeds: ReadonlyArray<{ profileSlug: string; title: string }>;
    mark: boolean;
  }
): Promise<Set<string>> {
  const { workspaceId, userId, seeds } = input;
  const keyOf = (s: { profileSlug: string; title: string }) =>
    `${s.profileSlug}:${s.title}`;
  const seedKeyOf = drizzleSql<
    string | null
  >`${entities.systemData} ->> ${ONBOARDING_SEED_KEY_SYSTEM_DATA_KEY}`;
  const byInstaller = drizzleSql<boolean>`(${entities.createdByKind} = 'system' and ${entities.systemData} ->> ${ONBOARDING_SCAFFOLD_SYSTEM_DATA_KEY} = 'true')`;
  const rows: Array<{
    id: string;
    type: string;
    title: string | null;
    mark: string | null;
    byInstaller: boolean | null;
  }> = await dbConn
    .select({
      id: entities.id,
      type: entities.type,
      title: entities.title,
      mark: seedKeyOf,
      byInstaller,
    })
    .from(entities)
    .where(
      and(
        inArray(entities.type, [...new Set(seeds.map((s) => s.profileSlug))]),
        or(
          and(
            inArray(entities.title, [...new Set(seeds.map((s) => s.title))]),
            or(
              eq(entities.workspaceId, workspaceId),
              isNull(entities.workspaceId)
            ),
            or(
              eq(entities.userId, userId),
              and(eq(entities.workspaceId, workspaceId), byInstaller)
            )
          ),
          and(
            eq(entities.workspaceId, workspaceId),
            inArray(seedKeyOf, seeds.map(keyOf))
          )
        )
      )
    );
  const here = new Set<string>();
  const known = new Set(seeds.map(keyOf));
  for (const row of rows) {
    // A marked row answers to its mark alone: its title may be a person's now.
    const key = row.mark ?? `${row.type}:${row.title}`;
    if (!known.has(key)) continue;
    here.add(`seed:${key}`);
    if (input.mark && !row.mark && row.byInstaller)
      await dbConn
        .update(entities)
        .set({
          systemData: drizzleSql`${entities.systemData} || ${JSON.stringify(onboardingSeedSystemData(key))}::jsonb`,
        })
        .where(eq(entities.id, row.id));
  }
  return here;
}

/**
 * The record of a space older than it, written from what the space last
 * received whole. Read as this pass reads any definition, on a space given
 * nothing: what is here was given, what is not was removed by a person, and
 * what says something else was changed by them.
 */
async function recordInstalled(
  dbConn: unknown,
  opts: ReconcileOptions,
  packageSlug: string,
  installed: NonNullable<ReconcileOptions["installed"]>
): Promise<{
  record: TemplateGiven;
  recorded: NonNullable<ReconcileReport["recorded"]>;
}> {
  const { workspaceId } = opts;
  const read = async (definition: WorkspaceDefinitionInput) =>
    (
      await reconcileWorkspaceFromDefinition({
        workspaceId,
        userId: opts.userId,
        definition,
        mergeCapabilities: opts.mergeCapabilities,
        installedByPackage: packageSlug,
        accepted: "update",
        dryRun: true,
        // One that is nowhere is missing like any other, never left unsaid.
        movedViewsChecked: true,
        readsGiven: true,
      })
    ).items;
  const reading = await read(installed.definition);
  const onceHere = await readOnceHere(
    dbConn,
    workspaceId,
    packageSlug,
    reading.added
  );
  const seen = seenOfInstalled(
    reading,
    // Starts of the former software brought parts of a newer version without
    // moving the recorded one: what only that version has may have been here.
    installed.current ? undefined : await read(opts.definition),
    installed.automations,
    onceHere
  );
  // A name that is still the template's is known as the template's.
  await stampTemplateNames(
    dbConn,
    await readTemplateNames(dbConn, {
      workspaceId,
      packageSlug,
      template: installed.definition,
    })
  );
  // LAST: a space with a record is never read this way again, so a start that
  // stops before this line does it all again next time, to the same end.
  const record = (await fillTemplateGiven(dbConn, {
    workspaceId,
    packageSlug,
    seen,
    listed: installed.current,
  })) ?? { given: {}, unsure: [] };
  return {
    record,
    recorded: {
      ...countOfInstalled(reading, onceHere),
      given: Object.keys(record.given).length,
      unsure: record.unsure.length,
    },
  };
}

export async function reconcileWorkspaceFromDefinition(
  opts: ReconcileOptions
): Promise<ReconcileReport> {
  const { workspaceId, userId } = opts;
  const dryRun = !!opts.dryRun;

  const dbConn = await getDb();
  const eventRepo = new EventRepository(sql);
  const workspaceRepo = new WorkspaceRepository(dbConn, eventRepo);
  const profileRepo = new ProfileRepository(dbConn);
  const propDefRepo = new PropertyDefRepository(dbConn);
  const profilePropRepo = new ProfilePropertyRepository(dbConn);
  const viewRepo = new ViewRepository(dbConn, eventRepo);

  // The workspace MUST already exist — this path never creates one.
  const ws = await dbConn.query.workspaces.findFirst({
    where: eq(workspaces.id, workspaceId),
  });
  if (!ws) {
    throw new Error(
      `reconcileWorkspaceFromDefinition: workspace ${workspaceId} not found`
    );
  }

  // Before anything is read: what the reader may not know is not in the pass.
  const unknown = await leaveOutUnknownTypes(dbConn, {
    definition: opts.definition,
    workspaceId,
    userId: opts.reader ?? userId,
  });
  // In the pod's content language: its fields' and states' labels are what
  // the template gives them there (`template-definition-labels.ts`), so the
  // merge, the record and the lines below read the words the space shows.
  const podLabels = await readTemplateLabelsHere(dbConn, {
    workspaceId,
    packageSlug: opts.installedByPackage ?? opts.packageSlug,
    labels: unknown.definition.labels,
    definition: unknown.definition,
  });
  const { definition, fieldWords } = definitionInLanguage(
    unknown.definition,
    podLabels
  );

  const normalizedViews = (definition.views ?? [])
    .map((v) => ({ ...v, name: v.name ?? v.displayName ?? "" }))
    .filter((v) => v.name.length > 0);
  const formerViewNames = sureFormerNames(
    normalizedViews.map((v) => ({
      name: v.name,
      formerNames: readFormerNames(v.formerNames),
    }))
  );
  const formerKeys = formerTileKeys(definition);
  const templateViews = normalizedViews.flatMap((v, i) =>
    formerViewNames[i]!.length > 0
      ? [{ name: v.name, formerNames: formerViewNames[i]! }]
      : []
  );
  /** What the template calls the view a block or a menu item shows. */
  const viewNameOf = (ref: { viewSlug?: string; viewName?: string }): string =>
    normalizedViews.find((v) => !!ref.viewSlug && v.slug === ref.viewSlug)
      ?.name ??
    ref.viewName ??
    ref.viewSlug ??
    "";

  const report: ReconcileReport = {
    workspaceId,
    dryRun,
    settings: { merged: [] },
    profiles: {
      added: [],
      reused: [],
      promoted: [],
      deferred: [],
      conflicts: [],
      scopeConflicts: [],
    },
    properties: {
      added: [],
      skipped: [],
      enumsUpdated: [],
      lifecycles: { declared: [], refused: [] },
      conflicts: [],
      targets: { set: [], unresolved: [] },
    },
    views: { added: [], skipped: [], deferred: [] },
    documents: { added: [], skipped: [], updated: [] },
    entityLinks: { added: [], updated: [], skipped: [], unresolved: [] },
    home: { created: false, blocksAdded: [], skipped: true },
    layout: { sidebarItemsAdded: [], primarySurfaceChanged: false },
    automations: { created: [], updated: [], skipped: [] },
    commands: { created: [], skipped: [] },
    items: {
      held: {},
      added: {},
      left: {},
      views: templateViews,
      formerKeys,
    },
    waiting: [],
    alsoChanged: [],
    notAdded: [...unknown.lines],
    relationDefs: { created: [], skipped: [] },
  };

  const { accepted } = opts;
  const installer = opts.installedByPackage ?? opts.packageSlug;
  let stored: TemplateGiven | undefined = opts.readsGiven
    ? { given: {}, unsure: [], knows: [...TEMPLATE_RECORD_KINDS] }
    : installer
      ? (ws.settings as WorkspaceSettings | null)?.templateGiven?.[installer]
      : undefined;
  // None, or one an earlier software wrote with only some kinds of key.
  const partial = !!installer && !opts.readsGiven && !recordIsWhole(stored);
  if (partial && !dryRun && accepted !== "install")
    await markRenamedBoards(dbConn, {
      workspaceId,
      packageSlug: installer,
      declared: (opts.installed?.definition ?? definition).views ?? [],
    });
  if (partial && opts.installed && !dryRun) {
    const wrote = await recordInstalled(
      dbConn,
      opts,
      installer,
      opts.installed
    );
    stored = wrote.record;
    report.recorded = wrote.recorded;
  }
  const record = stored && carryFormerNames(stored, templateViews, formerKeys);
  const hold = (key: string, label = "") => {
    report.items.held[key] = label;
  };
  const leave = (
    key: string,
    why: TemplateItemLeft,
    label: string,
    now?: string,
    says?: string,
    plain?: string
  ): false => {
    report.items.left[key] = {
      why,
      label,
      ...(now ? { now } : {}),
      ...(says ? { says } : {}),
      ...(plain && plain !== label ? { plain } : {}),
    };
    return false;
  };
  /** An install, or a caller with no package: nothing is weighed. */
  const takesAll = accepted === "install" || (!!accepted && !installer);
  /** Only a person's own yes brings such an item back; null = it is new. */
  const whyLeft = (key: string): "removed" | "unsure" | null => {
    if (accepted === "install" || !installer) return null;
    if (!record || record.unsure.includes(key)) return "unsure";
    if (key in record.given) return "removed";
    return recordKnows(record, key) ? null : "unsure";
  };
  const forAdmin: HeldForAdmin[] = [];
  if (opts.withinSpace) report.heldForAdmin = forAdmin;
  const declaredKind = (slug: string) =>
    (definition.profiles ?? []).find((p) => p.slug === slug);
  const kindName = (slug: string) => templateKindName(definition, slug);
  /** `"Field" (Type)`, by the names the template gives them. */
  const fieldName = (kind: string, slug: string): string =>
    `"${
      declaredKind(kind)?.properties?.find((p) => p.slug === slug)?.label ??
      declaredKind(kind)?.propertyDefs?.find((p) => p.slug === slug)?.uiHints
        ?.label ??
      humanizeToken(slug)
    }" (${kindName(kind)})`;
  const relationName = (slug: string) => templateRelationName(definition, slug);
  /** May this pass add an item the space lacks? Lists it either way. */
  const mayAdd = (
    key: string,
    what: "type" | "other",
    label: string,
    /** No other list of the report names it: `alsoChanged` does. */
    unlisted = false,
    /** The item as the template declares it. */
    declared?: unknown
  ): boolean => {
    const why = whyLeft(key);
    if (why)
      return leave(
        key,
        why,
        label,
        undefined,
        declared ? templateTextPrint(stableStringify(declared)) : undefined
      );
    if (!accepted && what === "other") return leave(key, "waits", label);
    report.items.added[key] = "";
    if (accepted && unlisted) report.alsoChanged.push(label);
    return true;
  };
  /**
   * May this pass change what the space holds? Lists the change either way:
   * before a yes as waiting, with one as what the yes changes.
   */
  const mayChange = (line: string, listed = false): boolean => {
    if (!accepted) report.waiting.push(line);
    else if (!listed) report.alsoChanged.push(line);
    return !!accepted;
  };
  /**
   * One value the space and the template both hold, `here` and `says` as the
   * record keeps them ("" = none). It follows the template while it is still
   * what the template gave; a person's own stays, and is asked about. So does
   * one that says nothing here, unless the record proves the template never
   * gave it. True: this pass writes the template's; on a type other spaces
   * read, an owner's pass lists it for a pod admin instead.
   *
   * EVERY value a pass fills in because the space has none goes through here,
   * or it brings back what a person cleared. A part of a state has the same
   * rule in `mergeTemplateStates`.
   */
  const follow = (
    key: string,
    line: string,
    here: string,
    says: string,
    /** Other spaces read it and this pass may not write it: what to say. */
    onShared?: string | HeldForAdmin,
    /** Another list of the report names it once accepted. */
    listed = false
  ): boolean => {
    // With no package there is no record to miss: nothing was ever given.
    const given = installer ? givenBy(record, key) : undefined;
    // Not here, and never given: it is new, which "" would not say.
    if (here || given !== undefined) hold(key, here === says ? says : "");
    if (here === says || takesAll) return false;
    // The template says what it said before: the person's simply stays.
    if (given === says) return false;
    if (!here && given !== undefined)
      return leave(key, given ? "removed" : "unsure", line, undefined, says);
    if (here && given !== here)
      return leave(key, given ? "edited" : "maybe-edited", line, here, says);
    if (onShared) {
      forAdmin.push(
        typeof onShared === "string"
          ? { what: "value", profile: onShared, line }
          : onShared
      );
      return false;
    }
    if (!mayChange(line, listed)) return false;
    // Read for the record of an older space: the former software wrote these
    // when it made the type or the field, or only since v1.2.13. One that is
    // not here may never have come: not known, so it is asked.
    const mayNeverHaveCome =
      !!opts.readsGiven &&
      !here &&
      /^(about|starts|role|links|required):/.test(key);
    hold(key, mayNeverHaveCome ? "" : says);
    return true;
  };
  /** `follow` for a value that comes with something this pass just made. */
  const comesWith = (key: string, says: string): true => {
    report.items.added[key] = says;
    return true;
  };
  /** Is the space's own template the one of this pass? */
  const ownTemplate =
    !!installer && readTemplateState(ws.settings, ws)?.slug === installer;
  /** Did this template make this type, on this space? Then it may change it. */
  const madeHere = (type: Profile): boolean => {
    const madeBy = (type.uiHints as Record<string, unknown> | null)?.[
      KIND_PACKAGE_STAMP_KEY
    ];
    return (
      !!installer &&
      (type.workspaceId === workspaceId ||
        (type.ownerKind === "workspace" && type.ownerId === workspaceId)) &&
      // A type older than the stamp says only that a template made it.
      (madeBy
        ? madeBy === installer
        : ownTemplate && type.origin === "template")
    );
  };

  /**
   * Write one item. What the space itself refuses is named and passed over,
   * and is not on the record: the next update tries it again. An install, and
   * any other error, stop: the update then says it stopped half way.
   */
  const writeItem = async <T>(
    label: string,
    keys: readonly string[],
    write: () => Promise<T>
  ): Promise<T | undefined> => {
    try {
      return await write();
    } catch (err) {
      const why = accepted === "install" ? null : refusedBySpace(err);
      if (!why) throw err;
      logger.warn(
        { err, workspaceId, item: label },
        "re-sync: item passed over"
      );
      for (const key of keys) delete report.items.added[key];
      (report.passedOver ??= []).push(`${label}: ${why}`);
      // A start has nobody to tell: the update stays offered, and says it.
      if (!accepted) report.waiting.push(label);
      return undefined;
    }
  };

  // ── 1. Settings merge (capabilities / subtype) ─────────────────────────────
  // `workspaceVisibility` is not here on purpose: a template chooses it for the
  // space it CREATES (`createWorkspaceFromDefinition`). From then on it is the
  // people's setting, and no pass over an existing space writes it, not even
  // when none is stored (absent reads as "members").
  const settingsPatch: Partial<WorkspaceSettings> = {};
  if (definition.workspaceSubtype)
    settingsPatch.workspaceSubtype = definition.workspaceSubtype;
  const nextCapabilities = nextWorkspaceCapabilities(
    (ws.settings as WorkspaceSettings | null)?.workspaceCapabilities,
    definition.workspaceCapabilities,
    !!opts.mergeCapabilities
  );
  if (nextCapabilities)
    settingsPatch.workspaceCapabilities = nextCapabilities.next;
  // What the space produces (`settings.intent`). Converges to the template on
  // every pass the definition CARRIES one — written, never gated on a marker.
  //
  // An ABSENT intent proves nothing, so it never clears one (homes A-M1). The
  // field crosses transports that did not always carry it: a control plane
  // older than b3243b4d stripped `intent` at publish, so every definition it
  // serves arrives without one, and an overlay / the base-defaults pass carry
  // none by design. "Absent ⇒ retire" read those as "the template dropped its
  // intent" and wiped live intents on the next reconcile — a claim no
  // comparator checked. The ONE clear: an IDENTITY CHANGE — another template
  // now owns the space (`opts.packageSlug` ≠ the stored `settings.packageSlug`)
  // and declares none, so the old template's intent is no longer anyone's
  // (null → the read infers again).
  //
  // Classified per the convergence rules: a template that stops declaring an
  // intent under the SAME identity keeps the last one it declared — HONEST
  // UNDER-CONVERGENCE (the stored intent is still that template's, stamped
  // `source: "template"`), never a durable lie; the version stamp below is
  // unchanged by this field.
  const intent = projectTemplateIntent(definition.intent);
  const storedSettings = ws.settings as WorkspaceSettings | null;
  if (intent) {
    settingsPatch.intent = intent;
  } else if (
    storedSettings?.intent?.source === "template" &&
    opts.packageSlug &&
    typeof storedSettings.packageSlug === "string" &&
    storedSettings.packageSlug !== opts.packageSlug
  ) {
    settingsPatch.intent = null;
  }
  // Template identity — written through the ONE template-state writer, only
  // when provided, so a natural compose never clobbers the base's own slug.
  // The version stamp is NOT this pass's to write (see `packageSlug`).
  const identityKeys = opts.packageSlug ? ["packageSlug"] : [];
  const live = (ws.settings ?? {}) as Record<string, unknown>;
  const settingsMoved = Object.entries(settingsPatch).filter(
    ([key, value]) =>
      stableStringify(live[key] ?? null) !== stableStringify(value ?? null)
  );
  for (const [key, value] of settingsMoved) {
    let lines: string[];
    if (key === "intent") {
      const before = readStoredIntent(storedSettings);
      const after = readStoredIntent({ intent: value });
      // The type's own name here, which may be the person's, wins.
      const types = await profileRepo.getBySlugsForWorkspace(
        intentSlugs(before, after),
        workspaceId
      );
      const read = (await dbConn.execute(
        declaredLifecycleProfilesStatement()
      )) as unknown as
        Array<{ profile_id: string }> | { rows: Array<{ profile_id: string }> };
      const withPath = new Set(
        (Array.isArray(read) ? read : read.rows).map((r) => r.profile_id)
      );
      lines = intentChangeLines(
        before,
        after,
        (slug) => types.get(slug)?.displayName || kindName(slug),
        (slug) => {
          const type = types.get(slug);
          return type?.profileKind === "kind" && withPath.has(type.id);
        }
      );
    } else {
      const to = Array.isArray(value)
        ? value.join(", ")
        : typeof value === "string"
          ? value
          : "none";
      lines = [
        `Space setting "${resolvePackageFieldLabel(key)}": ${to || "none"}`,
      ];
    }
    for (const line of lines)
      if (!mayChange(line))
        for (const k of Object.keys(settingsPatch))
          delete (settingsPatch as Record<string, unknown>)[k];
  }
  if (Object.keys(settingsPatch).length > 0 || identityKeys.length > 0) {
    report.settings.merged = [...Object.keys(settingsPatch), ...identityKeys];
    if (!dryRun && Object.keys(settingsPatch).length > 0)
      await workspaceRepo.mergeSettings(workspaceId, settingsPatch, userId);
    if (!dryRun && opts.packageSlug)
      await writeTemplateState(
        dbConn,
        workspaceId,
        { slug: opts.packageSlug },
        { userId }
      );
  }

  // ── 1b. Space brief — THREE-WAY stamp (utils/space-brief-seed.ts) ─────────
  // Only the workspace's IDENTITY definition owns its brief. A compose overlay
  // arrives with its shell stripped (`overlayDefinitionForIdentifiedBase`
  // drops `workspaceSubtype`) and the base-defaults pass carries only
  // operational carriers, so "carries a subtype, or is stamped with the
  // package identity" is exactly "this is the space's own template" — two
  // templates never fight over one brief. Every template that declares
  // `onboarding` also declares a subtype (checked across the bundle).
  if (
    definition.onboarding &&
    (definition.workspaceSubtype !== undefined || opts.packageSlug)
  ) {
    const liveSettings = (ws.settings ?? {}) as WorkspaceSettings;
    const seeds = definition.suggestedEntities ?? definition.seedEntities ?? [];
    const needsSeedRefs = (definition.onboarding.anchors ?? []).some(
      (a) => a.seedRef && !a.entityId
    );
    let resolveSeedRef: ((ref: string) => string | undefined) | undefined;
    if (needsSeedRefs && seeds.length > 0) {
      const live = await dbConn
        .select({ id: entities.id, type: entities.type, title: entities.title })
        .from(entities)
        .where(eq(entities.workspaceId, workspaceId));
      resolveSeedRef = seedRefResolver(
        seeds,
        new Map(live.map((e) => [`${e.type}:${e.title}`, e.id]))
      );
    }
    const convergence = convergeSpaceBrief({
      stored: liveSettings.onboarding,
      seed: liveSettings.onboardingSeed,
      template: projectTemplateBrief(definition.onboarding, resolveSeedRef),
    });
    report.brief = {
      outcomes: convergence.outcomes,
      conflicts: convergence.conflicts,
    };
    if (convergence.conflicts.length > 0) {
      logger.info(
        { workspaceId, conflicts: convergence.conflicts },
        "reconcile: space brief fields the user owns differ from the template — left alone"
      );
    }
    const briefMoved = Object.entries(convergence.outcomes)
      .filter(([, o]) => o === "written" || o === "updated" || o === "removed")
      .map(([field]) => resolvePackageFieldLabel(field));
    if (
      (convergence.next || convergence.nextSeed) &&
      // Only a stamp moves: nobody would see a change.
      (!convergence.next ||
        mayChange(`The space's brief: ${briefMoved.join(", ")}`)) &&
      !dryRun
    ) {
      const wrote = await workspaceRepo.replaceSpaceBrief(
        workspaceId,
        {
          expected: liveSettings.onboarding,
          ...(convergence.next ? { brief: convergence.next } : {}),
          ...(convergence.nextSeed ? { seed: convergence.nextSeed } : {}),
        },
        userId
      );
      if (!wrote) report.brief.raced = true;
    }
  }

  // ── 2. Profiles + property-defs (mirrors the create-path additive pass) ─────
  // Same key as the API's automation stamp (`automations/server-metadata.ts`).
  // Not `marketSource`: the updates list would read each view as a package.
  const profileMap: Record<string, string> = {};
  const foreignProfileSlugs = new Set<string>();
  /** `withinSpace`: kinds other spaces read; only this space's fields on them. */
  const sharedProfileSlugs = new Set<string>();
  /** They were asked about it and said no: it stays listed, theirs to take back. */
  const nos = readTemplateState(ws.settings, ws)?.declinedItems ?? [];
  const refused = (key: string) =>
    nos.includes(templateItemChoiceId(workspaceId, key));
  const leftOutSlugs = new Set<string>();
  /** Those of them a person deleted on the pod. */
  const deletedTypes = new Set<string>();
  /** Types only this space reads, and this space's own fields on the others. */
  const ownTypes = new Set<string>();
  const ownFields = new Set<string>();
  /** Links of a kind of link other spaces use too. */
  const sharedLinks = new Set<string>();
  /**
   * Would a yes to this line change what another space reads? What is not
   * known to stay here is said to: a new kind of key is never this space's by
   * default.
   */
  const reachesOthers = (key: string): boolean => {
    const at = key.indexOf(":");
    const [of, rest] = [key.slice(0, at), key.slice(at + 1)];
    // A kind of link this pass makes is this space's own, and so is a starting
    // record: `applyDefinitionSeeds` stores it in this space, whatever its type.
    if (
      ["view", "document", "body", "relation", "home", "menu", "seed"].includes(
        of
      )
    )
      return false;
    // A type is this space's alone only when the template says both.
    if (of === "kind") {
      const type = declaredKind(rest);
      return !(type?.scope === "workspace" && type.entityScope === "workspace");
    }
    if (of === "link" || of === "required") return sharedLinks.has(rest);
    if ([...ownTypes].some((t) => rest === t || rest.startsWith(`${t}.`)))
      return false;
    // The type's own words, its path, and what a field is for it.
    if (["about", "look", "path", "role", "starts"].includes(of)) {
      const field = (definition.profiles ?? []).find(
        (p) => p.lifecycle && rest === `${p.slug}.${p.lifecycle.property}`
      );
      return of !== "starts" || !!field || !ownFields.has(rest);
    }
    return ![...ownFields].some((f) => rest === f || rest.startsWith(`${f}.`));
  };
  /** Every key the template declares, whether or not the pass reaches it. */
  const declaredKeys = new Set<string>([
    // A bento or a flow is not recorded (`template-given.ts`).
    ...normalizedViews
      .filter((v) => v.type !== "bento" && v.type !== "flow")
      .map((v) => templateItemKey.view(v.name)),
    ...(definition.documents ?? []).map((d) =>
      templateItemKey.document(d.slug)
    ),
    ...(definition.entityLinks ?? []).flatMap((l) => [
      templateItemKey.link(templateLinkKey(l)),
      ...(l.required ? [templateItemKey.required(templateLinkKey(l))] : []),
    ]),
    ...(definition.relationDefs ?? []).map((r) =>
      templateItemKey.relation(r.slug)
    ),
    ...(
      (definition.layoutConfig as WorkspaceLayoutDefinition | undefined)
        ?.sidebarItems ?? []
    ).map(templateMenuKey),
  ]);
  const createdInPass = opts.createdInPass ?? new Set<string>();
  for (const profile of definition.profiles ?? []) {
    // Same normalization as the create door — through the ONE shared, typed,
    // case-insensitive door. A local uppercase-keyed map here is what silently
    // demoted all pod-wide `shared` roles to workspace duplicates.
    const scope = normalizeProfileScope(profile.scope);
    const resolvedIcon = profile.icon ?? profile.uiHints?.icon;
    const resolvedColor = profile.color ?? profile.uiHints?.color;
    const resolvedDescription =
      profile.description ?? profile.uiHints?.description;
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

    // The lifecycle's options are authored ONCE, on the profile — fold them
    // onto the property (same door as create-from-definition). An authoring
    // error is REPORTED and the lifecycle skipped; the rest still converges.
    let lifecycleFolded = false;
    if (profile.lifecycle) {
      try {
        resolvedProperties = withLifecycleOptions(
          resolvedProperties,
          profile.lifecycle
        );
        lifecycleFolded = true;
      } catch (err) {
        report.properties.lifecycles!.refused.push({
          profile: profile.slug,
          reason: err instanceof Error ? err.message : String(err),
        });
      }
    }

    for (const key of templateTypeKeys({
      ...profile,
      description: resolvedDescription,
      properties: resolvedProperties,
    }))
      declaredKeys.add(key);

    // Resolve-or-create the profile via the ONE shared dedup door (same rule as
    // create-from-definition): resolve-and-share an existing profile (grant, or
    // promote a same-user workspace profile to shared) rather than mint a
    // duplicate; a profileKind mismatch is a CONFLICT that skips the merge.
    const kindKey = templateItemKey.kind(profile.slug);
    const lookup = {
      slug: profile.slug,
      declaredScope: scope,
      declaredScopeExplicit: profile.scope !== undefined,
      declaredEntityScope: profile.entityScope,
      declaredKind: profile.profileKind,
      workspaceId,
      actorUserId: userId,
      createdInPass,
      existing:
        !opts.withinSpace &&
        (accepted === "install" ||
          (accepted && accessKey(kindKey) in (record?.given ?? {})))
          ? ("share" as const)
          : ("leave" as const),
    };
    // They said yes to its return: it is back in the spaces that used it, and
    // what follows decides about this one as about any type of the pod.
    // Never in a pass its owner alone accepted: other spaces use the type.
    if (
      !dryRun &&
      accepted &&
      !opts.withinSpace &&
      bringBackKey(kindKey) in (record?.given ?? {})
    )
      await restoreDeletedType(dbConn, profile.slug, workspaceId, userId);
    // Read first: a row somebody deleted here is not revived unasked.
    let resolution = await resolveProfileForApply(profileRepo, {
      ...lookup,
      dryRun: true,
    });
    if (opts.withinSpace) {
      // A new kind is a role of this space, or says it stays in it; the
      // doctrine's default for a kind is the whole pod.
      const staysHere =
        resolution.createScope === "workspace" &&
        (profile.entityScope ??
          (profile.profileKind === "role" ? "workspace" : "pod")) ===
          "workspace";
      // One another space shares is only used where that was granted already.
      // Not recorded as given: it is still new here once a pod admin accepts.
      // One they removed here is theirs to answer, below.
      // Nor one it gave up, or may have: that has its own question too.
      if (
        (resolution.leftOut && !whyLeft(kindKey)) ||
        resolution.promoted ||
        (!resolution.conflict &&
          !resolution.leftOut &&
          !resolution.profile &&
          !staysHere &&
          !whyLeft(kindKey))
      ) {
        leftOutSlugs.add(profile.slug);
        forAdmin.push({ what: "kind", profile: profile.slug });
        continue;
      }
    }
    if (resolution.leftOut) {
      leftOutSlugs.add(profile.slug);
      // It lives in another space: this one was never given it, whatever the
      // number of starts. Its fields are that space's, and are not recorded.
      leave(
        kindKey,
        "access",
        `"${profile.displayName ?? profile.slug}" can be used in this space`,
        undefined,
        undefined,
        `"${profile.displayName ?? profile.slug}" can be used in one more space`
      );
      const was = whyLeft(kindKey);
      if (was) report.items.left[kindKey]!.was = was;
      (report.profiles.leftOut ??= []).push({
        slug: profile.slug,
        name: profile.displayName ?? profile.slug,
        reason: resolution.leftOut,
      });
      continue;
    }
    if (resolution.conflict) {
      report.profiles.conflicts.push(resolution.conflict);
      // A type somebody deleted: nothing is made to show it.
      if (resolution.conflict.retired) {
        leftOutSlugs.add(profile.slug);
        deletedTypes.add(profile.slug);
      }
      // Left out of the install because it was deleted: they may want it now.
      if (
        (record?.unsure.includes(kindKey) || refused(kindKey)) &&
        (await restorableType(
          dbConn,
          profile.slug,
          workspaceId,
          opts.reader ?? userId
        ))
      )
        leave(kindKey, "deleted", `Type "${kindName(profile.slug)}"`);
      // Never overlay onto (or mutate) a different-kind profile — skip entirely.
      continue;
    }
    // ADVISORY (unlike the kind conflict above, which skips): the reuse still
    // proceeds, we just record that the declared scope/entityScope was NOT
    // applied to the live row.
    if (resolution.scopeConflict)
      report.profiles.scopeConflicts.push(resolution.scopeConflict);
    if (resolution.profile && !resolution.revived) hold(kindKey);
    else if (!mayAdd(kindKey, "type", `Type "${profile.displayName}"`)) {
      leftOutSlugs.add(profile.slug);
      continue;
    }
    if (!dryRun) resolution = await resolveProfileForApply(profileRepo, lookup);
    let resolved = resolution.profile;
    /** This pass brings the type: it arrives whole. */
    const isNew = !resolved;
    const statesOf = (
      prop: NonNullable<typeof resolvedProperties>[number]
    ): StoredEnumOption[] =>
      normalizeEnumOptions(prop.enumOptions) ??
      (Array.isArray(prop.enumValues) ? prop.enumValues : []).map((key) => ({
        key: String(key),
      }));
    /** Where the record keeps a state, or one thing it says. */
    const stateKey = (
      field: string,
      state: string,
      part: StatePart = "label"
    ) =>
      part === "label"
        ? templateItemKey.state(profile.slug, field, state)
        : templateItemKey.statePart(part, profile.slug, field, state);
    const addState = (field: string, state: StoredEnumOption) => {
      report.items.added[stateKey(field, state.key)] = "";
      for (const part of statePartsOf(state))
        report.items.added[stateKey(field, state.key, part)] = statePartValue(
          state[part]
        );
    };
    /** A field this pass brings arrives with all its states. */
    const addStates = (
      prop: NonNullable<typeof resolvedProperties>[number]
    ) => {
      for (const state of statesOf(prop)) addState(prop.slug, state);
    };
    const liveStatesOf = (def: PropertyDef): StoredEnumOption[] => {
      const stored = {
        constraints: def.constraints as Record<string, unknown> | undefined,
        uiHints: def.uiHints as Record<string, unknown> | undefined,
      };
      return (
        readStoredEnumOptions(stored) ??
        (readStoredEnum(stored) ?? []).map((key) => ({ key }))
      );
    };
    /** States of the template that are on the space's copy of the field. */
    const holdStates = (
      prop: NonNullable<typeof resolvedProperties>[number],
      live: readonly StoredEnumOption[]
    ) => {
      for (const state of statesOf(prop)) {
        const has = live.find((o) => o.key === state.key);
        if (!has) continue;
        hold(stateKey(prop.slug, state.key));
        for (const part of statePartsOf(state)) {
          const says = statePartValue(state[part]);
          // Not here, and never given: it is new, which "" would not say.
          if (
            record &&
            has[part] === undefined &&
            givenBy(record, stateKey(prop.slug, state.key, part)) === undefined
          )
            continue;
          hold(
            stateKey(prop.slug, state.key, part),
            takesAll || statePartValue(has[part]) === says ? says : ""
          );
        }
      }
    };
    /** States the space does not have after this pass, by `field.state`. */
    const absentStates = new Set<string>();
    const profileIsReused = resolution.reused;
    if (resolution.reused) {
      report.profiles.reused.push(profile.slug);
      if (resolution.promoted) report.profiles.promoted.push(profile.slug);
      // A profile another space (or the pod) owns: its base defs are shared.
      if (resolution.profile && resolution.profile.workspaceId !== workspaceId)
        foreignProfileSlugs.add(profile.slug);
    }
    if (!resolved) {
      // Create the profile. A DEFERRED promotion lands here too — a same-slug
      // row exists but could not be safely promoted, so this create is a known
      // duplicate. Report it as such (`added` alone would hide it).
      report.profiles.added.push(profile.slug);
      if (resolution.promotionDeferred)
        report.profiles.deferred.push(profile.slug);
      if (!dryRun) {
        const created: Parameters<ProfileRepository["create"]>[0] = {
          slug: profile.slug,
          // Installed by a workspace definition; the workspace is the owner
          // whose removal should retire it.
          origin: "template",
          ownerKind: "workspace",
          ownerId: workspaceId,
          displayName: profile.displayName,
          uiHints: {
            icon: resolvedIcon,
            color: resolvedColor,
            description: resolvedDescription,
            ...kindNameStamps(profile.displayName, installer),
          },
          // NOT the raw declared `scope` — the resolver downgrades it to
          // `workspace` on a deferred promotion, where a `shared` create would
          // collide with the same-slug pod-wide row that blocked the promotion.
          scope: resolution.createScope as ProfileScope,
          // Template-declared entity visibility. `undefined` ⇒ the repository
          // resolves the DOCTRINE default from `profileKind`: a **kind** lands
          // pod-wide, a **role** lands workspace-scoped. (This used to fall back
          // to "workspace" for everything, which is why "kinds are pod-wide" was
          // never true for template-installed profiles.) A template that wants an
          // app-specific, workspace-scoped kind must now say so explicitly.
          entityScope: profile.entityScope,
          workspaceId,
          userId,
          semanticSlug: profile.semanticSlug,
          // Applied on CREATE only: reconcile never flips an existing
          // profile's kind↔role — that's a data conversion (repoint + facet
          // the entities), owned by the conversions manifest / convertToFacet,
          // not a template sync.
          profileKind: profile.profileKind,
          applicableKinds: profile.applicableKinds,
          // Role-category grouping (0222): a role tagged e.g.
          // `roleCategory: "provider"` joins that cohort for
          // `entity.query { roleCategory }`. Applied on CREATE (like profileKind
          // above) — a category change on an existing profile is a definition
          // edit that reconcile does not retro-apply.
          roleCategory: profile.roleCategory,
        };
        // Created and shared with its space in ONE transaction: a kind stored
        // without its share would read as "exists, not used here" to the next
        // pass, and be left out of the very space that made it.
        const row = await writeItem(
          `Type "${profile.displayName}"`,
          [kindKey],
          () =>
            dbConn.transaction(async (tx) => {
              const repo = new ProfileRepository(
                tx as unknown as typeof dbConn
              );
              const row = await repo.create(created);
              if (resolution.createScope === "shared")
                await repo.grantAccess(row.id, workspaceId, userId);
              return row;
            })
        );
        if (!row) {
          report.profiles.added.pop();
          leftOutSlugs.add(profile.slug);
          continue;
        }
        resolved = row;
        createdInPass.add(resolved.id);
      } else {
        // dry-run: we can't resolve an id; still report property diffs below as
        // "added" since the profile (and therefore all its props) would be new.
        for (let i = 0; i < (resolvedProperties ?? []).length; i++) {
          const prop = resolvedProperties![i];
          report.properties.added.push({
            profile: profile.slug,
            slug: prop.slug,
          });
          report.items.added[templateItemKey.field(profile.slug, prop.slug)] =
            "";
          addStates(prop);
        }
        continue;
      }
    }
    profileMap[profile.slug] = resolved.id;
    /** What this pass may write on the kind itself, not only on its fields here. */
    const mayWriteKind = !opts.withinSpace || ownKind(resolved, workspaceId);
    if (!mayWriteKind) sharedProfileSlugs.add(profile.slug);
    if (createdInPass.has(resolved.id) || ownKind(resolved, workspaceId))
      ownTypes.add(profile.slug);
    const sharedKind = mayWriteKind ? undefined : profile.slug;

    // Presentation (how the kind's entities are drawn). `ui_hints` is create-only on
    // this door, so an EXISTING profile only learns a presentation the catalog
    // added later through here: merged into the live ui_hints (icon/color/
    // description/retired survive), written only when it differs. No marker
    // gates it — this pass runs every boot and the comparator is the stored
    // value itself (IS DISTINCT FROM), so there is no stamp to outrun.
    const presentation = declaredProfilePresentation(profile);
    const lookKey = templateItemKey.look(profile.slug);
    const look =
      presentation && templateTextPrint(stableStringify(presentation));
    const lookHere = (resolved.uiHints as Record<string, unknown> | null)
      ?.presentation;
    if (presentation && !isNew && !lookHere && !takesAll) {
      if (
        follow(
          lookKey,
          `How "${profile.displayName}" looks`,
          "",
          look!,
          sharedKind
        )
      ) {
        if (!dryRun)
          await setProfilePresentation(dbConn, resolved.id, presentation);
        (report.profiles.presentations ??= []).push(profile.slug);
      }
    } else if (
      presentation &&
      (await setProfilePresentation(dbConn, resolved.id, presentation, {
        dryRun: dryRun || !mayWriteKind || !(accepted || isNew),
      })) &&
      (isNew ||
        (sharedKind
          ? (forAdmin.push({
              what: "value",
              profile: sharedKind,
              line: `How "${profile.displayName}" looks`,
            }),
            false)
          : mayChange(`How "${profile.displayName}" looks`)))
    )
      (report.profiles.presentations ??= []).push(profile.slug);
    if (look && (isNew || lookHere))
      hold(
        lookKey,
        isNew ||
          stableStringify(lookHere) === stableStringify(presentation) ||
          report.profiles.presentations?.includes(profile.slug)
          ? look
          : ""
      );

    const isOurs = madeHere(resolved);
    if (isOurs && resolvedDescription) {
      const key = templateItemKey.about(profile.slug);
      const says = templateTextPrint(resolvedDescription);
      const now = (resolved.uiHints as Record<string, unknown> | null)
        ?.description;
      if (isNew) report.items.added[key] = says;
      else if (
        follow(
          key,
          `Description of "${profile.displayName}" becomes "${resolvedDescription}"`,
          typeof now === "string" && now ? templateTextPrint(now) : "",
          says,
          sharedKind
        ) &&
        !dryRun
      )
        await setProfileDescription(dbConn, resolved.id, resolvedDescription);
    }

    // Property-defs. Reused profile → add as WORKSPACE OVERLAY; freshly created
    // one → base def (workspace_id null; profile row carries scope). A shared
    // type this template made here gets its new fields as when it was created:
    // on the type, for the spaces that already use it. Nobody gains the type.
    const overlayWorkspaceId =
      profileIsReused && !(isOurs && resolved.scope === ProfileScope.SHARED)
        ? workspaceId
        : null;
    /** What a new record says in a field, by the template. */
    const startOf = (
      prop: NonNullable<typeof resolvedProperties>[number]
    ): unknown =>
      // For a path, its first status alone: nothing reads the field's own copy.
      prop.slug === profile.lifecycle?.property
        ? profile.lifecycle.initialStatus
        : (prop.constraints as Record<string, unknown> | undefined)
            ?.defaultValue;
    /** The path's first status, when the space already had a starting value. */
    let pathStart: { take: boolean; value: unknown } | undefined;
    /** The states its field has after this pass, the person's own included. */
    let pathStates: readonly StoredEnumOption[] | undefined;
    // `getBySlug` FALLS BACK to a pod-wide GLOBAL def (`profile_id IS NULL`)
    // when the profile-scoped lookup misses. Accepting that hit as "the live
    // def" made the enum sync below UNION this template's enum INTO the global
    // def — narrowing the slug for every kind on the pod that links it. That is
    // how CRM's lead-source list became the enum of the global `source` def on
    // 2026-10-12 and every connector writing `source: '<provider>'` was refused
    // at approval. Only the profile's OWN defs count as live (the same guard
    // `resolve-property-target-profiles.ts` applies for targets).
    const ownDef = (def: PropertyDef | null): PropertyDef | null =>
      def && def.profileId === resolved.id ? def : null;
    // Global defs this profile already LINKS, by slug — read once, lazily. The
    // create door skips a slug the profile already links; so does this one.
    let linkedGlobalSlugs: Set<string> | null = null;
    const linksGlobal = async (slug: string): Promise<boolean> => {
      if (!linkedGlobalSlugs) {
        const links = await profilePropRepo.getByProfile(resolved.id);
        const defs = await propDefRepo.getManyByIds(
          links.map((l) => l.propertyDefId)
        );
        linkedGlobalSlugs = new Set(
          [...defs.values()]
            .filter((d) => d.profileId === null && d.workspaceId === null)
            .map((d) => d.slug)
        );
      }
      return linkedGlobalSlugs.has(slug);
    };
    // The LIFECYCLE property of a reused profile. A kind holds ONE lifecycle
    // designation pod-wide (`profile_properties` has no workspace; the
    // partial unique index allows one `is_lifecycle` link per profile), and a
    // template's lifecycle on a reused kind stays scoped to the space that
    // makes it: its def is that space's OVERLAY, never a pod-wide base def.
    // Per-space lifecycles are the deferred overlay-append lens (C9).
    // Order: (a) the def of that slug ALREADY declared the lifecycle, from
    // whichever space (so a second space reusing `campaign` never links a
    // second overlay of it, which `declareLifecycle` used to refuse, leaving
    // the kind with no lifecycle); (b) this space's own overlay; (c) the one
    // base def; (d) else this space's overlay is created, as before.
    const reusedLifecycleSlug =
      lifecycleFolded && profileIsReused && profile.lifecycle
        ? profile.lifecycle.property
        : null;
    const declaredLifecycleDef = async (
      slug: string
    ): Promise<PropertyDef | null> => {
      const links = await profilePropRepo.getByProfile(resolved.id);
      const declared = links.filter((l) => l.isLifecycle);
      if (declared.length === 0) return null;
      const defs = await propDefRepo.getManyByIds(
        declared.map((l) => l.propertyDefId)
      );
      return (
        [...defs.values()]
          .map((d) => ownDef(d))
          .find((d) => d !== null && d.slug === slug) ?? null
      );
    };
    for (let i = 0; i < (resolvedProperties ?? []).length; i++) {
      const prop = resolvedProperties![i];
      const declaredDef =
        prop.slug === reusedLifecycleSlug
          ? await declaredLifecycleDef(prop.slug)
          : null;
      // Is this slug already present in THIS workspace's lens (base or overlay)?
      const liveBase = ownDef(
        await propDefRepo.getBySlug(prop.slug, resolved.id, null)
      );
      const liveOverlay = profileIsReused
        ? ownDef(
            await propDefRepo.getBySlug(prop.slug, resolved.id, workspaceId)
          )
        : null;
      const live = declaredDef ?? liveOverlay ?? liveBase;
      const fieldKey = templateItemKey.field(profile.slug, prop.slug);
      if ((live ? live.workspaceId : overlayWorkspaceId) === workspaceId)
        ownFields.add(`${profile.slug}.${prop.slug}`);
      if (live) {
        hold(fieldKey);
        holdStates(prop, liveStatesOf(live));
      }
      // The kind's one lifecycle is declared on ANOTHER space's overlay: that
      // space owns its options. This space reuses it as is and never merges
      // its own template options in (two spaces would flip them on every sync).
      if (
        declaredDef &&
        declaredDef.workspaceId &&
        declaredDef.workspaceId !== workspaceId
      )
        continue;
      if (!live && (await linksGlobal(prop.slug))) {
        hold(fieldKey);
        // The field already exists on this profile through the shared global
        // def. Never write the global; never add a same-slug twin beside it.
        (report.properties.globalsKept ??= []).push({
          profile: profile.slug,
          slug: prop.slug,
        });
        continue;
      }
      if (live) {
        if (live.valueType !== prop.valueType) {
          // NEVER mutate a type in place (read-lossy). Report + leave it.
          report.properties.conflicts.push({
            profile: profile.slug,
            slug: prop.slug,
            liveType: String(live.valueType),
            templateType: String(prop.valueType),
          });
        } else {
          // Its name follows the template (`decideFieldLabel`): moved only
          // while it shows a word the template gives the field (its own
          // label, a label in any language, a former name) and, once the
          // record knows it, the very label the template last gave here
          // (`fieldLabel:`). A person's own name (`displayName`, or a label
          // that is neither) stays. Switching the pod's language moves it the
          // same way, back and forth.
          const labelKey = templateItemKey.fieldLabel(profile.slug, prop.slug);
          const declared = prop.label?.trim();
          const shown = resolvePropertyLabel(live);
          // What the template gives it is here: recorded, the install too.
          if (
            declared &&
            shown === declared &&
            (isOurs || live.workspaceId === workspaceId)
          )
            hold(labelKey, declared);
          if (!takesAll && (isOurs || live.workspaceId === workspaceId)) {
            const hints = (live.uiHints ?? {}) as Record<string, unknown>;
            const decision = declared
              ? decideFieldLabel({
                  shown,
                  declared,
                  given: installer ? givenBy(record, labelKey) : undefined,
                  words: [
                    ...(fieldWords.get(`${profile.slug}.${prop.slug}`) ?? []),
                    ...readFormerNames(prop.formerNames),
                  ],
                })
              : "same";
            const theirs =
              typeof hints.displayName === "string" &&
              !!hints.displayName.trim();
            const change = {
              profile: profile.slug,
              slug: prop.slug,
              from: shown,
              to: declared ?? shown,
            };
            if (decision === "yours" || (decision === "rename" && theirs))
              (report.properties.labelsChanged ??= []).push({
                ...change,
                outcome: "kept",
              });
            else if (decision === "rename") {
              const line = `Field "${shown}" (${profile.displayName}) becomes "${declared}"`;
              if (sharedKind && live.workspaceId !== workspaceId)
                forAdmin.push({ what: "value", profile: sharedKind, line });
              else if (mayChange(line, true)) {
                if (!dryRun)
                  await propDefRepo.update(live.id, {
                    uiHints: { ...(live.uiHints ?? {}), label: declared },
                  });
                // The record keeps what the template gave: the label it
                // writes now; read for an older space's record, the word
                // that is here (a dry pass writes nothing).
                hold(labelKey, opts.readsGiven ? shown : declared!);
                (report.properties.labelsChanged ??= []).push({
                  ...change,
                  outcome: "follows",
                });
              }
            }
          }
          // Same slug + same type → the property EXISTS. Its options take what
          // the template changed and keep what the person did
          // (`mergeTemplateStates`). An install takes a plain UNION: template
          // order first, then the values the template does not name. valueType /
          // constraints are never mutated here (that stays a reported conflict).
          let liveConstraints =
            (live.constraints as Record<string, unknown> | undefined) ??
            undefined;
          // Read through the ONE mapper: the canonical `constraints.enum`,
          // falling back to the legacy `uiHints.enumValues` for rows written
          // before migration 0247. Without the fallback the first reconcile
          // after the fix would read `undefined` on every un-migrated pod,
          // treat the template list as new, and report a change on every
          // property it has ever installed.
          const liveEnum = readStoredEnum({
            constraints: liveConstraints,
            uiHints: live.uiHints as Record<string, unknown> | undefined,
          });
          const tplEnum = Array.isArray(prop.enumValues)
            ? (prop.enumValues as string[])
            : undefined;
          // Option OBJECTS (lifecycle categories, labels) converge the same
          // non-destructive way: template options first, then any live option
          // the template does not name (kept as stored). `enum` stays the key
          // list DERIVED from them — the one mapper's invariant.
          const tplOptions = normalizeEnumOptions(prop.enumOptions);
          const liveOptions = readStoredEnumOptions({
            constraints: liveConstraints,
            uiHints: live.uiHints as Record<string, unknown> | undefined,
          });
          const weighed = takesAll
            ? null
            : mergeTemplateStates({
                live: liveStatesOf(live),
                template: statesOf(prop),
                given: (key, part) =>
                  givenBy(record, stateKey(prop.slug, key, part)),
                mayAdd: (o) => {
                  const itemKey = stateKey(prop.slug, o.key);
                  const line = `State "${o.label ?? o.key}" (${profile.displayName})`;
                  // Creating a space never adds to a type another one made.
                  if (opts.readsGiven && !isOurs) {
                    absentStates.add(`${prop.slug}.${o.key}`);
                    return leave(itemKey, "unsure", line);
                  }
                  if (mayAdd(itemKey, "other", line, false, o)) {
                    addState(prop.slug, o);
                    return true;
                  }
                  absentStates.add(`${prop.slug}.${o.key}`);
                  return false;
                },
              });
          for (const k of weighed?.kept ?? []) {
            const label =
              weighed!.states.find((o) => o.key === k.key)?.label ?? k.key;
            const state = `State "${label}" (${profile.displayName})`;
            const theirs = tplOptions?.find((o) => o.key === k.key)?.label;
            const plain =
              k.part === "label"
                ? `State "${k.next}" (${profile.displayName})`
                : `State "${theirs ?? k.key}" (${profile.displayName}), ${resolvePackageFieldLabel(k.part)}: "${k.next}"`;
            if (k.cleared) {
              leave(
                templateItemKey.statePart(
                  k.part,
                  profile.slug,
                  prop.slug,
                  k.key
                ),
                k.cleared === "sure" ? "removed" : "unsure",
                `${state}, ${resolvePackageFieldLabel(k.part)}: "${k.next}"`,
                undefined,
                k.next,
                plain
              );
              continue;
            }
            leave(
              templateItemKey.statePart(k.part, profile.slug, prop.slug, k.key),
              k.proven ? "edited" : "maybe-edited",
              k.part === "label"
                ? `${state} becomes "${k.next}"`
                : `${state}, ${resolvePackageFieldLabel(k.part)}: "${k.now}" becomes "${k.next}"`,
              k.now,
              k.next,
              plain
            );
          }
          const mergedOptions = weighed
            ? tplOptions || liveOptions
              ? weighed.states
              : undefined
            : tplOptions
              ? [
                  ...tplOptions,
                  ...(liveOptions ?? []).filter(
                    (o) => !tplOptions.some((t) => t.key === o.key)
                  ),
                ]
              : undefined;
          const optionsChanged =
            !!mergedOptions &&
            stableStringify(mergedOptions) !==
              // A plain list of keys reads as options that say nothing more.
              stableStringify(liveOptions ?? []);
          if (tplEnum && tplEnum.length) {
            const merged = (
              mergedOptions ??
              weighed?.states ?? [
                ...tplEnum.map((key) => ({ key })),
                ...(liveEnum ?? [])
                  .filter((v) => !tplEnum.includes(v))
                  .map((key) => ({ key })),
              ]
            ).map((o) => o.key);
            // Options and no closed list: the person lets any value in.
            const opened = !takesAll && !liveEnum && !!liveOptions?.length;
            const changed =
              optionsChanged ||
              (!opened &&
                // A list the person cleared stays absent: never an empty one.
                (merged.length !== (liveEnum?.length ?? 0) ||
                  merged.some((v, idx) => v !== liveEnum?.[idx])));
            // The options this pass brings: in the template's list, not in
            // the live one. The ONE place that says which states arrive.
            const added = merged
              .filter((k) => !(liveEnum ?? []).includes(k))
              .map((k) => ({
                key: k,
                label: mergedOptions?.find((o) => o.key === k)?.label ?? k,
              }));
            if (changed && sharedKind && live.workspaceId !== workspaceId) {
              forAdmin.push({
                what: "choices",
                profile: profile.slug,
                slug: prop.slug,
              });
              // Not given yet: still new here once a pod admin accepts.
              for (const state of statesOf(prop))
                if (!liveEnum?.includes(state.key)) {
                  delete report.items.added[stateKey(prop.slug, state.key)];
                  for (const part of statePartsOf(state))
                    delete report.items.added[
                      stateKey(prop.slug, state.key, part)
                    ];
                }
            } else if (
              changed &&
              mayChange(
                `States of "${prop.label}" (${profile.displayName})`,
                true
              )
            ) {
              if (!dryRun) {
                // Write the STORED TRUTH. This is the key
                // `property-validation-service` enforces and every picker
                // reads; writing `uiHints.enumValues` here produced a
                // property whose options no reader could see.
                liveConstraints = {
                  ...(liveConstraints ?? {}),
                  ...(opened ? {} : { enum: merged }),
                  ...(mergedOptions ? { enumOptions: mergedOptions } : {}),
                };
                await propDefRepo.update(live.id, {
                  constraints: liveConstraints,
                });
              }
              if (weighed) holdStates(prop, weighed.states);
              // What a state the records already stand in now requires: the
              // preview counts who it makes wait (`requirementsAdded`).
              const gained = requirementsGained(
                liveOptions ?? [],
                mergedOptions ?? []
              );
              report.properties.enumsUpdated.push({
                profile: profile.slug,
                slug: prop.slug,
                added,
                ...(gained.length > 0 ? { requiresAdded: gained } : {}),
              });
            } else {
              report.properties.skipped.push({
                profile: profile.slug,
                slug: prop.slug,
              });
            }
          } else {
            report.properties.skipped.push({
              profile: profile.slug,
              slug: prop.slug,
            });
          }
          // Its starting value: on the path's link alone for a path (every
          // space shares it, and nothing reads the field's own copy), else on
          // the field.
          const says = startOf(prop);
          const isPath = prop.slug === profile.lifecycle?.property;
          const onType = isPath
            ? (await profilePropRepo.getByProfile(resolved.id)).find(
                (l) => l.propertyDefId === live.id
              )
            : undefined;
          const link = onType?.isLifecycle ? onType : undefined;
          // A field that becomes the path keeps the start its link has, if any.
          const here = link
            ? link.defaultValue
            : (onType?.defaultValue ?? liveConstraints?.defaultValue);
          const startKey = templateItemKey.starts(profile.slug, prop.slug);
          /** The template said one before, or nobody can tell. */
          const saidBefore =
            !!installer && givenBy(record, startKey) !== undefined;
          /** The person took the path away: its start is no question either. */
          const pathTaken =
            isPath &&
            !link &&
            !!record?.given[templateItemKey.path(profile.slug)];
          if (isPath) pathStates = mergedOptions ?? liveOptions;
          // It becomes the path: the start it has goes with it.
          if (isPath && !link && !pathTaken && here != null)
            pathStart = { take: false, value: here };
          if (
            says != null &&
            !pathTaken &&
            (isOurs ||
              (!isPath && live.workspaceId === workspaceId) ||
              // Whoever made the type, one a person cleared is not filled in,
              // and one the field has is not replaced as it becomes the path:
              // asked then, and taken once they said yes.
              (isPath &&
                (here == null ||
                  !link ||
                  record?.given[startKey] === statePartValue(here)))) &&
            // A field that is no path yet, and never had a start, gets both
            // below.
            !(
              isPath &&
              here == null &&
              (takesAll || !installer || (!link && !saidBefore))
            ) &&
            !absentStates.has(`${prop.slug}.${String(says)}`)
          ) {
            const word =
              statesOf(prop).find((o) => o.key === says)?.label ??
              statePartValue(says);
            const take = follow(
              startKey,
              `Starting value of ${fieldName(profile.slug, prop.slug)} becomes "${word}"`,
              here == null ? "" : statePartValue(here),
              statePartValue(says),
              isPath || live.workspaceId !== workspaceId
                ? sharedKind
                : undefined
            );
            if (isPath)
              pathStart = { take, value: take ? says : (here ?? null) };
            // A path's start is on its link: the field follows only when it
            // says one of its own.
            if (
              take &&
              !dryRun &&
              (isOurs || live.workspaceId === workspaceId) &&
              (!link || liveConstraints?.defaultValue != null)
            )
              await propDefRepo.update(live.id, {
                constraints: { ...(liveConstraints ?? {}), defaultValue: says },
              });
          }
        }
        continue;
      }
      if (isNew) report.items.added[fieldKey] = "";
      else if (sharedKind && !overlayWorkspaceId && !whyLeft(fieldKey)) {
        // On the type itself, for every space that uses it: not this owner's.
        // A copy in this space alone would be a second field of that name.
        // Not recorded: it is still new here once a pod admin accepts.
        forAdmin.push({
          what: "field",
          profile: profile.slug,
          slug: prop.slug,
        });
        continue;
      } else if (
        !mayAdd(
          fieldKey,
          "type",
          `Field "${prop.label ?? prop.slug}" (${profile.displayName})`,
          false,
          prop
        )
      )
        continue;
      report.properties.added.push({ profile: profile.slug, slug: prop.slug });
      addStates(prop);
      if (startOf(prop) != null)
        report.items.added[templateItemKey.starts(profile.slug, prop.slug)] =
          statePartValue(startOf(prop));
      // Born with the template's label in the pod's language: recorded, so
      // it follows the template while it still holds it.
      if (prop.label?.trim())
        report.items.added[
          templateItemKey.fieldLabel(profile.slug, prop.slug)
        ] = prop.label.trim();
      if (!dryRun) {
        // Fold the template's `enumValues` AUTHORING spelling into the stored
        // truth `constraints.enum` through the ONE mapper. Writing it to
        // `uiHints.enumValues` (as this did) produced a property that was BORN
        // unreadable: no picker could list its options AND
        // `property-validation-service` accepted any string for it, because its
        // guard is `if (constraints.enum && …)` — the check did not fail, it
        // never ran.
        const propConstraints: Record<string, unknown> = buildStoredConstraints(
          prop,
          declaredTargetConstraints(prop)
        );
        const propDef = await writeItem(
          `Field ${fieldName(profile.slug, prop.slug)}`,
          [
            fieldKey,
            templateItemKey.starts(profile.slug, prop.slug),
            templateItemKey.fieldLabel(profile.slug, prop.slug),
            ...statesOf(prop).flatMap((state) => [
              stateKey(prop.slug, state.key),
              ...statePartsOf(state).map((part) =>
                stateKey(prop.slug, state.key, part)
              ),
            ]),
          ],
          () =>
            propDefRepo.create({
              slug: prop.slug,
              valueType: prop.valueType as PropertyValueType,
              uiHints: {
                label: prop.label,
                inputType: asPropertyInputType(prop.inputType),
                placeholder: prop.placeholder,
              },
              ...(Object.keys(propConstraints).length > 0
                ? { constraints: propConstraints }
                : {}),
              profileId: resolved.id,
              workspaceId: overlayWorkspaceId,
            })
        );
        if (!propDef) {
          report.properties.added.pop();
          continue;
        }
        await profilePropRepo.link({
          profileId: resolved.id,
          propertyDefId: propDef.id,
          required: false,
          displayOrder: i,
        });
      }
    }

    // Declare the lifecycle. A REUSED profile is every profile on a re-apply
    // (and a system kind like `deal` on a first one), so it is declared too —
    // but never replaces a lifecycle it already has (`keepExisting`: a reused
    // one keeps its own; appending to it is the overlay path, deferred C9).
    // On a type the space has, its path and its first status are a change a
    // person sees: a start lists them, an accepted update brings them.
    // A field left out has no path and no role: its own line says it, and a
    // refusal here would keep the accepted update unfinished.
    const leftOut = (slug: string) =>
      templateItemKey.field(profile.slug, slug) in report.items.left;
    if (profile.lifecycle && leftOut(profile.lifecycle.property))
      lifecycleFolded = false;
    // A state the person removed is not where new things start, and a start
    // they chose stays theirs, one of their own states included.
    const starts = profile.lifecycle
      ? startOfNewPath({
          type: profile.displayName,
          own: pathStart && !pathStart.take ? pathStart.value : undefined,
          // One they cleared stays so; a state they removed is no start.
          says:
            (pathStart && !pathStart.take) ||
            absentStates.has(
              `${profile.lifecycle.property}.${profile.lifecycle.initialStatus}`
            )
              ? undefined
              : profile.lifecycle.initialStatus,
          states: [
            ...(normalizeEnumOptions(profile.lifecycle.options) ?? []),
            ...(pathStates ?? []),
          ],
        })
      : undefined;
    // Nor has one the person took off the type.
    if (lifecycleFolded && profile.lifecycle && !isNew) {
      const { property } = profile.lifecycle;
      const links = await profilePropRepo.getByProfile(resolved.id);
      const defs = await propDefRepo.getManyByIds(
        links.map((l) => l.propertyDefId)
      );
      if (
        ![...defs.values()].some((d) => d.slug === property) &&
        !report.properties.added.some(
          (a) => a.profile === profile.slug && a.slug === property
        )
      )
        lifecycleFolded = false;
      else if (starts?.blocked && !links.some((l) => l.isLifecycle)) {
        lifecycleFolded = false;
        report.notAdded.push(starts.blocked);
      }
    }
    const firstStatus = starts?.start;
    let mayDeclare = isNew;
    if (lifecycleFolded && profile.lifecycle) {
      const { property } = profile.lifecycle;
      const initialStatus = firstStatus;
      const pathKey = templateItemKey.path(profile.slug);
      const line = `The path of "${profile.displayName}"`;
      const path = isNew
        ? undefined
        : (await profilePropRepo.getByProfile(resolved.id)).find(
            (l) => l.isLifecycle
          );
      const pathField =
        path &&
        (await propDefRepo.getManyByIds([path.propertyDefId])).get(
          path.propertyDefId
        )?.slug;
      const waiting = report.waiting.length;
      if (isNew) comesWith(pathKey, property);
      else if (path) {
        // Another path than the template's is kept, and said below.
        hold(pathKey, pathField === property ? property : "");
        mayDeclare = !!accepted && mayWriteKind;
      } else
        mayDeclare = takesAll
          ? mayChange(line, true)
          : follow(
              pathKey,
              line,
              "",
              property,
              sharedKind && {
                what: "path",
                profile: profile.slug,
                slug: property,
              },
              true
            );
      const offered = mayDeclare || report.waiting.length > waiting;
      if (
        !isNew &&
        mayWriteKind &&
        (dryRun || !accepted) &&
        initialStatus &&
        // Said above, with the starting value it replaces.
        !pathStart &&
        (path ? path.defaultValue == null && pathField === property : offered)
      )
        mayChange(
          `The first status of "${profile.displayName}": ${
            normalizeEnumOptions(
              resolvedProperties?.find((p) => p.slug === property)?.enumOptions
            )?.find((o) => o.key === initialStatus)?.label ?? initialStatus
          }`
        );
    }
    if (lifecycleFolded && profile.lifecycle && dryRun && mayDeclare) {
      const links = await profilePropRepo.getByProfile(resolved.id);
      if (!links.some((l) => l.isLifecycle))
        report.properties.lifecycles!.declared.push({
          profile: profile.slug,
          property: profile.lifecycle.property,
        });
    }
    if (lifecycleFolded && profile.lifecycle && !dryRun && mayDeclare) {
      const declared = await declareLifecycle(dbConn, {
        profileId: resolved.id,
        propertySlug: profile.lifecycle.property,
        keepExisting: profileIsReused,
        workspaceId,
      });
      if (declared.status === "refused") {
        // Not written, so not on the record.
        delete report.items.held[templateItemKey.path(profile.slug)];
        delete report.items.added[templateItemKey.path(profile.slug)];
        report.properties.lifecycles!.refused.push({
          profile: profile.slug,
          reason: declared.reason,
        });
      } else if (declared.status === "declared") {
        report.properties.lifecycles!.declared.push({
          profile: profile.slug,
          property: profile.lifecycle.property,
        });
      } else if (declared.status === "kept") {
        // The reused profile already declares ANOTHER lifecycle, which wins:
        // reported (the template's declaration is not what the pod runs),
        // never silent.
        (report.properties.lifecycles!.kept ??= []).push({
          profile: profile.slug,
          property: profile.lifecycle.property,
          existing: declared.existing,
        });
      }
      // The status new things start in, through the lifecycle door (the link
      // default every birth door reads). Fill-only: an initial a person set
      // since, or another door, is kept.
      const initialStatus = firstStatus;
      if (
        initialStatus &&
        (declared.status === "declared" || declared.status === "unchanged")
      ) {
        const initial = await setLifecycleInitialStatus(dbConn, {
          propertyDefId: declared.propertyDefId,
          initialStatus,
          onlyWhenUnset: !pathStart?.take,
        });
        if (initial.status === "refused") {
          report.properties.lifecycles!.refused.push({
            profile: profile.slug,
            reason: `initialStatus: ${initial.reason}`,
          });
        } else if (initial.status === "changed") {
          hold(
            templateItemKey.starts(profile.slug, profile.lifecycle.property),
            statePartValue(initialStatus)
          );
          (report.properties.lifecycles!.initial ??= []).push({
            profile: profile.slug,
            status: initialStatus,
          });
        }
      }
    }

    // The fields' ROLES (founder decision D1), after the lifecycle so a
    // `status` field is already it. Fill-only on a reused profile: a role a
    // person gave another field is kept and said. Reported, never fatal, and
    // never a reason to withhold the template stamp (a refusal is an
    // authoring error the next template version fixes).
    // A start gives a role to the fields it just added, and lists the others.
    const withRole = (resolvedProperties ?? []).filter(
      (p) => p.role && !leftOut(p.slug)
    );
    const justAdded = (p: { slug: string }) =>
      report.properties.added.some(
        (a) => a.profile === profile.slug && a.slug === p.slug
      );
    const giveRoles = (
      properties: typeof withRole,
      into: TemplatePropertyRolesReport,
      dry: boolean
    ) =>
      applyTemplatePropertyRoles(
        dbConn,
        {
          profileId: resolved.id,
          profileSlug: profile.slug,
          properties,
          lifecycleProperty: profile.lifecycle?.property ?? null,
          keepExisting: profileIsReused,
          dryRun: dry,
        },
        into
      );
    const existing = isNew ? [] : withRole.filter((p) => !justAdded(p));
    const would = emptyTemplatePropertyRolesReport();
    if (existing.length > 0) await giveRoles(existing, would, true);
    /** Fields that have no role here, and get none by this pass. */
    const without = new Set<string>();
    for (const p of existing) {
      const role = String(p.role);
      const key = templateItemKey.role(profile.slug, p.slug);
      const line = `${fieldName(profile.slug, p.slug)} is its ${humanizeToken(role).toLowerCase()}`;
      const of = (list: ReadonlyArray<{ property: string }>) =>
        list.some((r) => r.property === p.slug);
      if (of(would.refused) || role === "status") continue;
      if (!of(would.declared)) hold(key, of(would.kept) ? "" : role);
      else if (takesAll) mayChange(line);
      else if (!follow(key, line, "", role, sharedKind)) without.add(p.slug);
    }
    for (const p of withRole)
      if (isNew || justAdded(p))
        report.items.added[templateItemKey.role(profile.slug, p.slug)] = String(
          p.role
        );
    const now = (
      accepted || isNew ? withRole : withRole.filter((p) => justAdded(p))
    ).filter((p) => !without.has(p.slug));
    if (!dryRun && mayWriteKind && now.length > 0)
      await giveRoles(
        now,
        (report.properties.roles ??= emptyTemplatePropertyRolesReport()),
        false
      );
  }

  // A start completes the fields it just added, and no other.
  const addedFields = new Set(
    report.properties.added.map((p) => `${p.profile}.${p.slug}`)
  );
  const ofAdded =
    (profile: string) =>
    (p: { slug: string }): boolean =>
      addedFields.has(`${profile}.${p.slug}`);
  const reachable: WorkspaceDefinitionInput = accepted
    ? definition
    : {
        ...definition,
        profiles: (definition.profiles ?? []).map((p) => ({
          ...p,
          properties: p.properties?.filter(ofAdded(p.slug)),
          propertyDefs: p.propertyDefs?.filter(ofAdded(p.slug)),
        })),
      };

  // ── 2b. entity_id property targets — SECOND pass, after every profile above ─
  // A property may target a profile declared later in `definition.profiles`, and
  // an already-present property `continue`s out of the loop above before it can
  // be touched. Both are why this runs once, at the end, looking defs up by slug:
  // it fills newly-created AND pre-existing defs whose `target_profile_id` is
  // still NULL, so a live pod converges at boot instead of needing a migration.
  // Non-fatal + idempotent — see `resolve-property-target-profiles.ts`.
  // Under `dryRun` a profile this run WOULD create is absent from `profileMap`,
  // so its targets preview as `owner-profile-unresolved` rather than `set`.
  /** A kind other spaces read: a field on the kind itself is theirs too. */
  const sharedKindOf = (kind: string) =>
    sharedProfileSlugs.has(kind) ? kind : undefined;
  const mayPoint: NonNullable<
    Parameters<typeof resolvePropertyTargetProfiles>[0]["decide"]
  > = (t, now, onType) => {
    const key = templateItemKey.points(t.profile, t.slug);
    const line = `${fieldName(t.profile, t.slug)} points to "${kindName(t.targetProfileSlug)}"`;
    if (ofAdded(t.profile)(t)) return comesWith(key, t.targetProfileSlug);
    if (now !== "none") {
      // One that points elsewhere is never moved.
      hold(key, now === "same" ? t.targetProfileSlug : "");
      return false;
    }
    if (!takesAll)
      return follow(
        key,
        line,
        "",
        t.targetProfileSlug,
        onType ? sharedKindOf(t.profile) : undefined
      );
    hold(key, t.targetProfileSlug);
    return mayChange(line);
  };
  /**
   * The other kinds a field points to, beside its first: a value like any
   * other (`follow`), so kinds a person took off stay off, and an update adds
   * only what the template gives anew. Never a removal: the pass only adds.
   */
  const mayWiden: NonNullable<
    Parameters<typeof resolvePropertyTargetProfiles>[0]["widen"]
  > = (t, here, says, onType) => {
    const key = templateItemKey.alsoPoints(t.profile, t.slug);
    const line = `${fieldName(t.profile, t.slug)} also points to ${says
      .map((k) => `"${kindName(k)}"`)
      .join(", ")}`;
    if (ofAdded(t.profile)(t)) return comesWith(key, says.join(","));
    if (!takesAll)
      return follow(
        key,
        line,
        here.join(","),
        says.join(","),
        onType ? sharedKindOf(t.profile) : undefined
      );
    hold(key, says.join(","));
    return here.join(",") === says.join(",") ? false : mayChange(line);
  };
  /** A start says nothing of the fields it does not complete. */
  const completes = (p: { profile: string; slug: string }) =>
    !!accepted || ofAdded(p.profile)(p);
  const targets = await resolvePropertyTargetProfiles({
    definition,
    workspaceId,
    profileMap,
    profileRepo,
    propDefRepo,
    decide: mayPoint,
    widen: mayWiden,
    dryRun,
  });
  report.properties.targets = {
    set: targets.set,
    unresolved: targets.unresolved.filter(completes),
  };
  for (const u of targets.unresolved) {
    const key = templateItemKey.points(u.profile, u.slug);
    // Not written: it is not on the record, and the next update tries again.
    if (u.reason === "write-failed") {
      const also = templateItemKey.alsoPoints(u.profile, u.slug);
      for (const k of [key, also]) {
        delete report.items.held[k];
        delete report.items.added[k];
      }
    }
    // A type this dry run would create has no row to point to yet.
    if (
      u.reason === "target-profile-unresolved" &&
      report.profiles.added.includes(u.targetProfileSlug) &&
      !ofAdded(u.profile)(u)
    ) {
      const live = await ownPropertyDef(
        propDefRepo,
        u.slug,
        profileMap[u.profile]!,
        workspaceId
      );
      if (live)
        mayPoint(
          u,
          live.targetProfileId ? "other" : "none",
          live.workspaceId == null
        );
    }
  }

  const resolveProfileId = async (slug: string): Promise<string | null> => {
    if (profileMap[slug]) return profileMap[slug];
    const p = await profileRepo.getBySlugForWorkspace(slug, workspaceId);
    if (p) profileMap[slug] = p.id;
    return p?.id ?? null;
  };

  // ── 3. Views — find-or-create by name (bento/flow deferred) ─────────────────
  const installedBy = installer ? { installedByPackage: installer } : {};
  const spaceViews =
    normalizedViews.length > 0
      ? await dbConn.query.views.findMany({
          where: eq(views.workspaceId, workspaceId),
          columns: { id: true, name: true, metadata: true },
          orderBy: (v, { asc }) => [asc(v.createdAt), asc(v.id)],
        })
      : [];
  /** Not made: the space lacks `missing`, or the person deleted the view. */
  const notShown = (name: string, missing: readonly string[]) => {
    const key = templateItemKey.view(name);
    report.views.deferred.push(name);
    if (whyLeft(key) === "removed") leave(key, "removed", `View "${name}"`);
    else
      report.notAdded.push(
        `View "${name}": it shows ${missing.map((k) => `"${kindName(k)}"`).join(", ")}, which this space does not use`
      );
  };
  for (const [index, view] of normalizedViews.entries()) {
    const viewKinds = typesOfView(view);
    // By its stamp, its name, then a former name: a view the template
    // renamed, or the person did, is never made a second time.
    const existing = pickTemplateItemRow(
      spaceViews,
      { name: view.name, formerNames: formerViewNames[index]! },
      (v) => ({ name: v.name, stamp: viewNameStamp(v.metadata) })
    );
    // A view on a kind left out has no kind to show here: creating it is
    // refused (`ViewRepository.create`), and would stop the whole pass.
    const leftOut = viewKinds.filter((slug) => leftOutSlugs.has(slug));
    if (leftOut.length > 0 && !existing) {
      notShown(view.name, leftOut);
      continue;
    }
    if (view.type === "bento" || view.type === "flow") {
      // Bento dashboards have their own idempotent path; flow views are special.
      report.views.deferred.push(view.name);
      continue;
    }
    const viewKey = templateItemKey.view(view.name);
    if (existing) {
      hold(viewKey);
      report.views.skipped.push(view.name);
      continue;
    }
    if (
      (view as { movedFrom?: unknown }).movedFrom &&
      !opts.movedViewsChecked
    ) {
      (report.views.awaiting ??= []).push(view.name);
      continue;
    }
    // No type of the view is on this space: there is nothing for it to show,
    // and creating it would stop the pass half way.
    const kindsHere = await Promise.all(viewKinds.map(resolveProfileId));
    if (
      viewKinds.length > 0 &&
      !viewKinds.some(
        (slug, i) =>
          kindsHere[i] || (dryRun && report.profiles.added.includes(slug))
      )
    ) {
      notShown(view.name, viewKinds);
      continue;
    }
    if (!mayAdd(viewKey, "other", `View "${view.name}"`, false, view)) continue;
    report.views.added.push(view.name);
    if (!dryRun) {
      const scopeProfileIds = view.scopeProfileSlugs
        ? view.scopeProfileSlugs.map((s) => profileMap[s]).filter(Boolean)
        : view.scopeProfileSlug
          ? [profileMap[view.scopeProfileSlug]].filter(Boolean)
          : undefined;
      const viewConfigExtra: Record<string, unknown> = {};
      const viewRecord = view as Record<string, unknown>;
      for (const k of [
        "groupBy",
        "sortBy",
        "sortOrder",
        "filterBy",
        "description",
        "defaultView",
        "colorBy",
        "slug",
      ]) {
        if (viewRecord[k] !== undefined) viewConfigExtra[k] = viewRecord[k];
      }
      const mergedConfig =
        Object.keys(viewConfigExtra).length > 0
          ? { ...viewConfigExtra, ...(view.config ?? {}) }
          : view.config;
      const made = await writeItem(`View "${view.name}"`, [viewKey], () =>
        viewRepo.create(
          {
            name: view.name,
            type: view.type,
            scopeProfileIds: scopeProfileIds?.length
              ? scopeProfileIds
              : undefined,
            config: mergedConfig,
            metadata: installer
              ? { ...installedBy, [VIEW_NAME_STAMP_KEY]: view.name }
              : {},
            workspaceId,
            userId,
          },
          userId
        )
      );
      if (!made) report.views.added.pop();
    }
  }

  // ── 3b. Template documents — find-or-create by slug; a body follows ───────
  // The create door's installer (`utils/template-documents.ts`). A document
  // the space already has (or the person deleted) is not made again; the ids
  // it returns resolve the overlay's document sidebar items below. A live
  // one's body follows the template while it is still what the template gave
  // (`follow`, key `body:<slug>`): a person's own is kept and offered.
  const templateDocuments = await installTemplateDocuments({
    dbConn,
    eventRepo,
    workspaceId,
    userId,
    documents: definition.documents,
    sidebarItems: (
      definition.layoutConfig as WorkspaceLayoutDefinition | undefined
    )?.sidebarItems,
    dryRun: dryRun || !accepted,
  });
  // It lists only new ones: a document the person deleted is not brought back.
  if (!accepted)
    for (const slug of templateDocuments.added)
      leave(
        templateItemKey.document(slug),
        "waits",
        `Document "${definition.documents?.find((d) => d.slug === slug)?.title ?? slug}"`
      );
  report.documents.added = accepted ? templateDocuments.added : [];
  report.documents.skipped = templateDocuments.skipped;
  const declaredDocuments = (definition.documents ?? []).filter(
    (d) => !!d?.slug
  );
  // What a document this pass makes says: the record keeps it as given.
  if (accepted)
    for (const doc of declaredDocuments)
      if (templateDocuments.added.includes(doc.slug))
        report.items.added[templateItemKey.body(doc.slug)] = documentBodyPrint(
          templateDocumentBody(doc)
        );
  const liveSkipped = declaredDocuments.filter(
    (d) =>
      templateDocuments.skipped.includes(d.slug) &&
      !!templateDocuments.idBySlug[d.slug]
  );
  const storedBodies = await readTemplateDocumentBodies(
    dbConn,
    liveSkipped.map((d) => templateDocuments.idBySlug[d.slug]!)
  );
  for (const doc of liveSkipped) {
    const key = templateItemKey.body(doc.slug);
    const documentId = templateDocuments.idBySlug[doc.slug]!;
    const line = `Page "${doc.title}" updated`;
    const stored = storedBodies.get(documentId);
    // Not read: neither the person's nor the template's, so nothing moves and
    // the record says nothing new of it. Said, never read as empty.
    if (!stored?.ok) {
      (report.passedOver ??= []).push(
        `${line}: its body could not be read (${stored?.error ?? "not found"})`
      );
      continue;
    }
    const says = documentBodyPrint(templateDocumentBody(doc));
    if (!follow(key, line, stored.print, says, undefined, true)) continue;
    report.documents.updated!.push(doc.title);
    if (dryRun) continue;
    try {
      await writeTemplateDocumentBody({
        dbConn,
        documentId,
        baseRevision: stored.revision,
        userId,
        doc,
      });
    } catch (err) {
      // Saved by a person while this pass ran: theirs, kept and offered.
      if (!(err instanceof DocumentRevisionConflictError)) throw err;
      report.documents.updated!.pop();
      hold(key);
      leave(key, "edited", line, undefined, says);
    }
  }

  // ── 4. Entity links (schema relations) — add-only, `required` converges ─────
  // Each entityLink = a relation_def (find-or-create by slug=type) + a
  // profile_relation edge (source → target). Adding a link that already exists
  // is a no-op; a re-run adds only the NEW edges (e.g. CRM's client/partner
  // links appearing on an older workspace). Profile slugs are resolved from the
  // profileMap built above, falling back to the live workspace lens for slugs
  // not restated in definition.profiles (e.g. pod-wide system profiles).
  const relDefRepo = new RelationDefRepository(dbConn);
  const profileRelRepo = new ProfileRelationRepository(dbConn);
  // Who asks for a required link: the template this pass binds, else the one
  // the space is already stamped with.
  const requiredByTemplate = opts.packageSlug ?? ws.packageSlug ?? null;
  const isNewType = (slug: string, id: string) =>
    report.profiles.added.includes(slug) || createdInPass.has(id);
  const addedFieldRelations = new Set(
    (reachable.profiles ?? []).flatMap((p) =>
      (p.properties ?? [])
        .filter((f) => f.relation && ofAdded(p.slug)(f))
        .map((f) => `${p.slug}:${f.relation}`)
    )
  );
  /** Kinds of link this pass brings with a link. */
  const addedLinkTypes = new Set<string>();
  for (const link of definition.entityLinks ?? []) {
    const key = templateLinkKey(link);
    const sourceId = await resolveProfileId(link.sourceProfileSlug);
    const targetId = await resolveProfileId(link.targetProfileSlug);
    if (!sourceId || !targetId) {
      // A type this dry run would create has no row yet; its links come with it.
      if (
        dryRun &&
        [
          [link.sourceProfileSlug, sourceId],
          [link.targetProfileSlug, targetId],
        ].every(([slug, id]) => id || report.profiles.added.includes(slug!))
      ) {
        if (
          mayAdd(
            templateItemKey.link(key),
            "type",
            `Link ${templateLinkWords(definition, link)}`
          )
        ) {
          report.entityLinks.added.push(key);
          addedLinkTypes.add(link.type);
        }
      } else report.entityLinks.unresolved.push(key);
      continue;
    }

    // Does an edge for this (source, target, type) already exist? The relation
    // def is looked up by slug within this workspace lens; if it exists, check
    // for the profile_relation row before treating this as new.
    const existingDef = await relDefRepo.getBySlug(link.type, workspaceId);
    let existingEdge: { metadata: unknown } | undefined;
    if (existingDef) {
      existingEdge = await dbConn.query.profileRelations.findFirst({
        where: and(
          eq(profileRelations.sourceProfileId, sourceId),
          eq(profileRelations.targetProfileId, targetId),
          eq(profileRelations.relationDefId, existingDef.id)
        ),
        columns: { metadata: true },
      });
    }
    // The `required` mark is the one part of an installed link a template
    // changes later: compared and rewritten here, key for key
    // (`withRequiredLinkMark`), so a link marked required after install
    // reaches the pods that already hold it.
    const mark = withRequiredLinkMark(
      existingEdge?.metadata,
      link.required,
      requiredByTemplate
    );
    // A link of a pod-wide relation is read in every space.
    if (existingDef && existingDef.workspaceId !== workspaceId)
      sharedLinks.add(key);
    const linkIsShared =
      !!opts.withinSpace &&
      !!existingDef &&
      existingDef.workspaceId !== workspaceId;
    const requiredKey = templateItemKey.required(key);
    if (existingEdge) {
      hold(templateItemKey.link(key));
      const here = readRequiredLinkMark(existingEdge.metadata)
        ? "required"
        : "";
      const says = link.required ? "required" : "";
      const words = templateLinkWords(definition, link);
      const line = says
        ? `Required link ${words}`
        : `Link ${words} is no longer required`;
      const onShared: HeldForAdmin | undefined = linkIsShared
        ? {
            what: "link",
            profile: link.sourceProfileSlug,
            slug: link.targetProfileSlug,
          }
        : undefined;
      let marks = false;
      if (link.required !== undefined && here !== says && !takesAll)
        marks = follow(requiredKey, line, here, says, onShared);
      else if (link.required !== undefined) {
        hold(requiredKey, says);
        // The same mark may still change who asks for it.
        if (mark.changed && onShared) forAdmin.push(onShared);
        else marks = mark.changed && mayChange(line);
      }
      if (!marks) {
        report.entityLinks.skipped.push(key);
        continue;
      }
      report.entityLinks.updated.push(key);
      if (!dryRun) {
        await dbConn
          .update(profileRelations)
          .set({ metadata: mark.metadata })
          .where(
            and(
              eq(profileRelations.sourceProfileId, sourceId),
              eq(profileRelations.targetProfileId, targetId),
              eq(profileRelations.relationDefId, existingDef!.id)
            )
          );
      }
      continue;
    }

    if (linkIsShared) {
      const linkKey = templateItemKey.link(key);
      const why = whyLeft(linkKey);
      if (why)
        leave(linkKey, why, `Link ${templateLinkWords(definition, link)}`);
      else
        forAdmin.push({
          what: "link",
          profile: link.sourceProfileSlug,
          slug: link.targetProfileSlug,
        });
      continue;
    }
    // Between two types the space has, a link is a change: it waits, unless it
    // comes with a new type or is what a new field writes.
    const comesWithNew =
      isNewType(link.sourceProfileSlug, sourceId) ||
      isNewType(link.targetProfileSlug, targetId) ||
      addedFieldRelations.has(`${link.sourceProfileSlug}:${link.type}`);
    if (
      !mayAdd(
        templateItemKey.link(key),
        comesWithNew ? "type" : "other",
        `Link ${templateLinkWords(definition, link)}`
      )
    )
      continue;
    report.entityLinks.added.push(key);
    addedLinkTypes.add(link.type);
    if (!dryRun) {
      // REUSE the def that already resolves in this lens — never mint a
      // workspace copy that shadows a pod-wide slug (the one rule,
      // `resolveOrCreateForLink`, shared with createWorkspaceFromDefinition;
      // step 9 then skips a slug it created). profile_relation is idempotent
      // on (source,target,relationDef).
      if (link.required) comesWith(requiredKey, "required");
      await writeItem(
        `Link ${templateLinkWords(definition, link)}`,
        [templateItemKey.link(key), requiredKey],
        async () => {
          const relDef =
            existingDef ??
            (await relDefRepo.resolveOrCreateForLink({
              link,
              declared: definition.relationDefs,
              workspaceId,
              userId,
            }));
          await profileRelRepo.link({
            sourceProfileId: sourceId,
            targetProfileId: targetId,
            relationDefId: relDef.id,
            ...(mark.changed ? { metadata: mark.metadata } : {}),
          });
        }
      );
    }
  }

  /**
   * The view a block or a menu item shows. One the template or the person
   * renamed is still that view: found by its stamp, or a former name.
   */
  const viewOf = (
    ref: { viewName?: string; viewSlug?: string },
    live: ReadonlyArray<ViewRefCandidate & { metadata: unknown }>,
    excludeViewId?: string
  ): ViewRefResolution => {
    const found = resolveDefinitionViewRef(
      ref,
      live,
      definition.views ?? [],
      excludeViewId
    );
    if (!("skip" in found) || found.skip !== "unknown") return found;
    const at = normalizedViews.findIndex((v) => v.name === viewNameOf(ref));
    const row =
      at >= 0
        ? pickTemplateItemRow(
            live.filter((v) => v.id !== excludeViewId),
            {
              name: normalizedViews[at]!.name,
              formerNames: formerViewNames[at]!,
            },
            (v) => ({ name: v.name ?? "", stamp: viewNameStamp(v.metadata) })
          )
        : undefined;
    return row ? { viewId: row.id } : found;
  };

  // ── 5. Home bento dashboard — ADDITIVE merge (never overwrite) ──────────────
  //
  // The create path materializes a workspace's home dashboard from
  // `bentoLayout` (widget blocks) + `bentoViewBlocks` (view blocks) into ONE
  // bento view stamped `metadata.homeScope === "workspace"`. This pass never
  // did — so a compose-OVERLAY declaring its own dashboard silently lost it.
  //
  // MERGE SEMANTICS (deterministic, additive-only):
  //   • Base blocks are kept first, in place.
  //   • Overlay blocks are DEDUPED against the base — view blocks by `viewId`
  //     (a block is identified by the view it renders), widget blocks by a
  //     content signature `widgetType + config` (widgets carry no stable id,
  //     and this is what makes a repeated compose-overlay IDEMPOTENT instead of
  //     appending duplicates every apply).
  //   • Surviving overlay blocks are STACKED BELOW the base: each is shifted
  //     down by the base's bottom row (`max(y + h)`) so the two dashboards never
  //     visually overlap, and re-id'd to stay unique within the merged array.
  //   • If no home view exists yet, one is CREATED from the overlay's bento
  //     (mirrors the create path's `homeScope:"workspace"` view + settings
  //     `homeDashboardViewId`).
  //
  // FLAGGED FOR REVIEW: "stack the overlay dashboard below the base" is the
  // least-surprising rule for combining two full-grid layouts additively —
  // chosen over interleaving/positional-overwrite (which would drop data). If a
  // future overlay wants to weave blocks INTO the base grid, that needs an
  // explicit block-anchor contract, not this default.
  {
    const declaredBento =
      (definition.bentoLayout ?? []).length > 0 ||
      (definition.bentoViewBlocks ?? []).length > 0;
    if (declaredBento) {
      const wsViews = await dbConn.query.views.findMany({
        where: eq(views.workspaceId, workspaceId),
      });
      // Found BEFORE resolving view blocks: the home bento must be excluded as a
      // resolution target, or a block naming a same-named view embeds the home
      // dashboard inside itself.
      const home = wsViews.find(
        (v) =>
          (v.metadata as Record<string, unknown> | null)?.homeScope ===
          "workspace"
      );

      const overlayWidgetBlocks: Array<Record<string, unknown>> = (
        definition.bentoLayout ?? []
      ).map((widget, idx) => ({
        id: `overlay-widget-${idx}`,
        kind: "widget" as const,
        widgetType: widget.widgetType,
        pos: widget.pos,
        config: widget.config ?? {},
      }));
      const overlayViewBlocks: Array<Record<string, unknown>> = (
        definition.bentoViewBlocks ?? []
      )
        .map((vb, idx) => {
          const resolved = viewOf(vb, wsViews, home?.id);
          if ("skip" in resolved) {
            logger.warn(
              {
                viewName: vb.viewName,
                viewSlug: vb.viewSlug,
                workspaceId,
                candidateIds: resolved.candidateIds,
              },
              resolved.skip === "ambiguous"
                ? "reconcile: overlay bentoViewBlock names several views — skipping, never guessing"
                : "reconcile: overlay bentoViewBlock references unknown view — skipping"
            );
            return null;
          }
          return {
            id: `overlay-view-${idx}`,
            kind: "view" as const,
            viewId: resolved.viewId,
            pos: vb.pos,
            overrides: vb.overrides,
          };
        })
        .filter(Boolean) as Array<Record<string, unknown>>;

      /** What the template calls a block. */
      const tileOf = (b: Record<string, unknown>) => {
        const declared =
          b.kind === "view" &&
          definition.bentoViewBlocks?.[Number(String(b.id).split("-").pop())];
        const name = declared ? viewNameOf(declared) : String(b.widgetType);
        return {
          key: declared
            ? templateItemKey.homeView(name)
            : templateItemKey.home(homeTileKey(b)),
          label: `Home block "${name}"`,
        };
      };
      const mayAddTile = (b: Record<string, unknown>): boolean =>
        mayAdd(tileOf(b).key, "other", tileOf(b).label, true);
      // A block whose view is not here: said, unless this pass brought all it
      // may (then the view's own line says it).
      (definition.bentoViewBlocks ?? []).forEach((vb, idx) => {
        if (overlayViewBlocks.some((o) => o.id === `overlay-view-${idx}`))
          return;
        const name = viewNameOf(vb);
        const why = whyLeft(templateItemKey.homeView(name));
        if (why || !accepted)
          leave(
            templateItemKey.homeView(name),
            why ?? "waits",
            `Home block "${name}"`
          );
        // A dry run did not create the view the block shows.
        else if (dryRun && report.views.added.includes(name))
          mayAdd(
            templateItemKey.homeView(name),
            "other",
            `Home block "${name}"`,
            true
          );
      });

      const posBottom = (b: Record<string, unknown>): number => {
        const pos = b.pos as { y?: number; h?: number } | undefined;
        return (pos?.y ?? 0) + (pos?.h ?? 0);
      };
      const shiftDown = (
        b: Record<string, unknown>,
        dy: number,
        newId: string
      ): Record<string, unknown> => {
        const pos = (b.pos as Record<string, unknown>) ?? {};
        return {
          ...b,
          id: newId,
          pos: { ...pos, y: ((pos.y as number | undefined) ?? 0) + dy },
        };
      };

      if (!home) {
        // No dashboard yet → create one from the overlay bento (mirror create).
        const blocks = [...overlayWidgetBlocks, ...overlayViewBlocks].filter(
          mayAddTile
        );
        if (blocks.length > 0) {
          report.home.created = true;
          report.home.skipped = false;
          report.home.blocksAdded = blocks.map((b) => b.id as string);
          if (!dryRun) {
            const created = await writeItem(
              "Home",
              blocks.map((b) => tileOf(b).key),
              () =>
                viewRepo.create(
                  {
                    name: definition.bentoViewName ?? "Home",
                    type: "bento",
                    config: { layout: "bento", blocks },
                    metadata: { homeScope: "workspace" },
                    workspaceId,
                    userId,
                  },
                  userId
                )
            );
            if (created)
              await workspaceRepo.mergeSettings(
                workspaceId,
                { homeDashboardViewId: created.id },
                userId
              );
          }
        }
      } else {
        const homeConfig =
          (home.config as Record<string, unknown> | null) ?? {};
        const baseBlocks = Array.isArray(homeConfig.blocks)
          ? (homeConfig.blocks as Array<Record<string, unknown>>)
          : [];
        const baseViewIds = new Set(
          baseBlocks
            .filter((b) => b.kind === "view")
            .map((b) => b.viewId as string)
        );
        const baseWidgetSigs = new Set(
          baseBlocks
            .filter((b) => readLegacyBlock(b)?.kind === "cell")
            .map((b) => homeTileKey(b))
        );
        const dedupedWidgets = overlayWidgetBlocks.filter(
          (b) => !baseWidgetSigs.has(homeTileKey(b))
        );
        const dedupedViews = overlayViewBlocks.filter(
          (b) => !baseViewIds.has(b.viewId as string)
        );
        const missing = [...dedupedWidgets, ...dedupedViews];
        for (const b of [...overlayWidgetBlocks, ...overlayViewBlocks])
          if (!missing.includes(b)) hold(tileOf(b).key);
        const changed = new Map<
          Record<string, unknown>,
          Record<string, unknown>
        >();
        const weighed = new Set<Record<string, unknown>>();
        for (const { was, now } of pairChangedTiles({
          live: baseBlocks,
          template: overlayWidgetBlocks,
          given: record?.given,
          unsure: record?.unsure,
        })) {
          const key = templateItemKey.home(homeTileKey(now));
          const line = tileChangeWords(was, now);
          const print = templateTextPrint(homeTileKey(was));
          const ours = templateItemKey.home(homeTileKey(was));
          if (
            ours in (record?.given ?? {}) ||
            record?.given[key] === print // a person's own yes
          ) {
            weighed.add(now);
            if (!mayChange(line)) continue;
            hold(key);
            changed.set(was, now);
          } else if (!takesAll) {
            weighed.add(now);
            leave(key, "maybe-edited", line, print);
          }
        }
        const toAppendRaw = missing.filter(
          (b) => !weighed.has(b) && mayAddTile(b)
        );
        if (toAppendRaw.length > 0 || changed.size > 0) {
          const baseBottom = baseBlocks.reduce(
            (m, b) => Math.max(m, posBottom(b)),
            0
          );
          const appended = toAppendRaw.map((b, i) =>
            shiftDown(
              b,
              baseBottom,
              `${b.id as string}-a${baseBlocks.length + i}`
            )
          );
          report.home.skipped = false;
          report.home.blocksAdded = appended.map((b) => b.id as string);
          if (!dryRun) {
            await writeItem(
              "Home",
              toAppendRaw.map((b) => tileOf(b).key),
              () =>
                viewRepo.update(
                  home.id,
                  {
                    config: {
                      ...homeConfig,
                      blocks: [
                        ...baseBlocks.map((b) => {
                          const to = changed.get(b)?.config;
                          return !to
                            ? b
                            : "props" in b
                              ? { ...b, props: to }
                              : { ...b, config: to };
                        }),
                        ...appended,
                      ],
                    },
                  },
                  home.userId
                )
            );
          }
        }
      }
    }
  }

  // ── 6. Layout — additive sidebar union ─────────────────────────────────────
  // `primarySurface` is NOT written here any more (lane H3 follow-up, founder
  // 9 Dec 2026): a space's Home is its attached surface (`setScopeHome`), and
  // a template that DECLARES a start page is read from the package by the
  // picker (`services/workspace-declared-home.ts`), never copied into
  // `settings.layout`. `report.layout.primarySurfaceChanged` stays in the
  // report shape (readers), always false.
  //
  // Sidebar items remain additive: base first, overlay appended and deduped by
  // a stable per-kind key.
  {
    const authoredLayout = definition.layoutConfig as
      WorkspaceLayoutDefinition | undefined;
    const overlaySidebar = authoredLayout?.sidebarItems ?? [];
    const liveSettings = (ws.settings as WorkspaceSettings | null) ?? {};
    const liveLayout = liveSettings.layout ?? {};
    let nextLayout: WorkspaceLayoutConfig = liveLayout;
    let shouldPersistLayout = false;

    if (overlaySidebar.length > 0) {
      const baseItems = liveLayout.sidebarItems ?? [];
      const wsViews2 = await dbConn.query.views.findMany({
        where: eq(views.workspaceId, workspaceId),
      });

      type SidebarItem = NonNullable<
        WorkspaceLayoutConfig["sidebarItems"]
      >[number];
      const baseKeys = new Set(baseItems.map(sidebarItemKey));
      const appended: SidebarItem[] = [];
      for (const raw of overlaySidebar) {
        if (leftOutSlugs.has(menuItemType(raw) ?? "")) continue;
        // Resolve viewName → viewId (create-path parity) before keying/appending.
        // Same resolver as the bento pass: a name shared by several views picks
        // the declared/non-bento one, or stays unresolved rather than guessing.
        let item: SidebarItem = resolveDocumentSidebarItem(
          raw,
          templateDocuments.idBySlug
        );
        if (raw.kind === "view" && !raw.viewId && raw.viewName) {
          const resolved = viewOf({ viewName: raw.viewName }, wsViews2);
          if ("viewId" in resolved) item = { ...raw, viewId: resolved.viewId };
          else if (resolved.skip === "ambiguous")
            logger.warn(
              {
                viewName: raw.viewName,
                workspaceId,
                candidateIds: resolved.candidateIds,
              },
              "reconcile: sidebar item names several views — left unresolved, never guessing"
            );
        }
        // A document item that resolved to no live document (the person
        // deleted it) is never appended: it would pin nothing. A dry run
        // still reports the item of a document it WOULD create.
        if (
          item.kind === "document" &&
          !item.documentId &&
          !(
            dryRun &&
            item.documentSlug &&
            templateDocuments.added.includes(item.documentSlug)
          )
        )
          continue;
        const k = sidebarItemKey(item);
        const menuKey = templateMenuKey(raw);
        // A space is created before its boards: its item may only have the
        // board's name.
        if (baseKeys.has(k) || baseKeys.has(sidebarItemKey(raw))) {
          hold(menuKey);
          continue;
        }
        if (
          !mayAdd(
            menuKey,
            "other",
            `Menu item "${item.label ?? item.viewName ?? item.profileSlug ?? k}"`,
            true
          )
        )
          continue;
        baseKeys.add(k);
        appended.push(item);
        report.layout.sidebarItemsAdded.push(k);
      }
      if (appended.length > 0) {
        nextLayout = {
          ...nextLayout,
          sidebarItems: [...baseItems, ...appended],
        };
        shouldPersistLayout = true;
      }
    }

    if (shouldPersistLayout && !dryRun) {
      await workspaceRepo.mergeSettings(
        workspaceId,
        { layout: nextLayout },
        userId
      );
    }
  }

  // ── 7. Automations — version-aware reconcile (create / overwrite-on-drift) ──
  //
  // Generalizes the retired `ensureReportAutomation` seeder off the hardcoded
  // seed-int and onto a CONTENT HASH of the definition entry, keyed on
  // `(workspaceId, name)`. This is now the SOLE creation path for the report
  // automation ("Generate report"), sourced from base.yaml — there is no
  // hardcoded flow anymore. The int→hash comparison self-heals the old seed-int
  // freeze structurally: a stored `metadata.seedVersion: 5` (number) is `!==`
  // any hex hash string, so the first reconcile detects drift and overwrites.
  for (const auto of opts.seedAutomations
    ? (definition.flowAutomations ?? [])
    : []) {
    const flowDefinition = (auto.flowDefinition ?? {
      nodes: [],
      edges: [],
    }) as unknown as FlowDefinition;

    const flowError = opts.validateFlow?.(flowDefinition) ?? null;
    if (flowError) {
      logger.warn(
        { workspaceId, automation: auto.name, error: flowError },
        "Skipping seeded automation: its flow failed validation"
      );
      (report.automations.rejected ??= []).push({
        name: auto.name,
        error: flowError,
      });
      continue;
    }

    // A declared inbound webhook source (`triggerConfig.webhookSource.name`)
    // is read here like at the API's automation doors: a malformed one is
    // refused and reported, never stored (webhook-source-declaration.ts).
    try {
      readWebhookSourceDeclaration(auto.triggerType, auto.triggerConfig);
    } catch (e) {
      if (!(e instanceof WebhookSourceDeclarationError)) throw e;
      logger.warn(
        { workspaceId, automation: auto.name, error: e.message },
        "Skipping seeded automation: its webhook source declaration is malformed"
      );
      (report.automations.rejected ??= []).push({
        name: auto.name,
        error: e.message,
      });
      continue;
    }

    // Content key of the flow + description, key order left out: jsonb does
    // not keep it, and a pod start hashes the STORED row to tell whether a
    // person changed it.
    const defHash = automationSeedHash(flowDefinition, auto.description);

    // Match the 0230 unique index's CASE-FOLDING (`lower(name)`): an exact-case
    // lookup would miss a case-variant ("Generate Report" vs "generate report")
    // and then the insert below would hit the case-insensitive index and abort
    // the whole reconcile on an unhandled 23505.
    const existing = await dbConn.query.automations.findFirst({
      where: and(
        eq(automations.workspaceId, workspaceId),
        drizzleSql`lower(${automations.name}) = lower(${auto.name})`
      ),
      columns: {
        id: true,
        metadata: true,
        version: true,
        flowDefinition: true,
        description: true,
        status: true,
        triggerType: true,
        triggerConfig: true,
      },
    });

    // A pod start creates nothing: a row that is not there is new (nobody
    // accepted it), renamed or deleted, and none of the three is Synap's call.
    if (!existing && opts.seedAutomations === "untouched") {
      report.automations.skipped.push(auto.name);
      continue;
    }

    if (!existing) {
      if (!dryRun) {
        // The SAME binding as the API's automation insert door: a declared
        // source binds to the space's source of that name when a person has
        // created one (never created here); created later, it binds this row
        // then. The overwrite-on-drift branch below never touches
        // `triggerConfig`, so the insert is the only place it binds.
        const { triggerConfig } = await bindWebhookSourceDeclaration(dbConn, {
          workspaceId,
          triggerType: auto.triggerType,
          triggerConfig: auto.triggerConfig ?? {},
        });
        const inserted = await insertAutomation(dbConn, {
          values: {
            workspaceId,
            name: auto.name,
            description: auto.description,
            triggerType: auto.triggerType,
            triggerConfig,
            flowDefinition,
            metadata: {
              createdVia: "template",
              seedVersion: defHash,
              ...installedBy,
            },
          },
          requested: auto.status,
          // A template is installed by a person's approval (or the pod's own
          // boot convergence): its automations start as it declares, active
          // when it declares nothing.
          personApproved: true,
          owner: await ownerAndActor(dbConn, userId),
        });
        // A case-variant already exists (0230's index, a lost race): present.
        if (inserted && !inserted.created) {
          report.automations.skipped.push(auto.name);
          continue;
        }
        if (inserted) {
          await syncPlaybookRunStarters(
            dbConn,
            inserted.id,
            flowDefinition,
            "new"
          );
        }
      }
      report.automations.created.push(auto.name);
      continue;
    }

    const storedSeed = (existing.metadata as { seedVersion?: unknown } | null)
      ?.seedVersion;
    if (storedSeed === defHash) {
      report.automations.skipped.push(auto.name);
      continue;
    }

    if (opts.seedAutomations === "untouched") {
      const liveHash = automationSeedHash(
        existing.flowDefinition,
        existing.description
      );
      const asSeeded =
        existing.status === (auto.status ?? "active") &&
        existing.triggerType === auto.triggerType &&
        stableStringify(existing.triggerConfig ?? {}) ===
          stableStringify(auto.triggerConfig ?? {});
      if (!asSeeded || storedSeed !== liveHash) {
        // Changed by a person, or a stamp that proves nothing: left alone. A
        // row that already holds the definition only gets the current stamp
        // (rows stamped before the hash ignored key order), so that a later
        // definition can still reach it.
        if (asSeeded && liveHash === defHash && !dryRun) {
          await dbConn
            .update(automations)
            .set({
              metadata: {
                ...((existing.metadata as Record<string, unknown> | null) ??
                  {}),
                seedVersion: defHash,
              },
            })
            .where(eq(automations.id, existing.id));
        }
        report.automations.skipped.push(auto.name);
        continue;
      }
    }

    // Drift (or a legacy int `seedVersion`) → overwrite flow + description,
    // MERGE-stamp the new hash (NEVER clobber the rest of the metadata bag —
    // `tags`/`createdVia`/`averageExecutionTime` live there; see
    // the retired ensure-report-automation), and bump the monotonic `version` so a
    // run's `definitionSnapshot` reports the right number.
    report.automations.updated.push(auto.name);
    if (!dryRun) {
      await dbConn
        .update(automations)
        .set({
          description: auto.description,
          flowDefinition,
          metadata: {
            ...((existing.metadata as Record<string, unknown> | null) ?? {}),
            seedVersion: defHash,
          },
          version: (existing.version ?? 1) + 1,
          updatedAt: new Date(),
        })
        .where(eq(automations.id, existing.id));
      // The `starter` rows follow the overwritten flow (the one writer).
      await syncPlaybookRunStarters(
        dbConn,
        existing.id,
        flowDefinition,
        existing.flowDefinition
      );
    }
  }

  // ── 8. Commands — create-if-missing (keyed on title, no version) ────────────
  //
  // Mirrors `ensureDefaultCommands` (ensure-default-commands.ts:157-193): a
  // command is seeded once and thereafter owned by the user — its edits are
  // never overwritten (no drift/version concept here, unlike automations).
  // Synap's own defaults only (`accepted: "install"`): no template carries any.
  if (accepted && (definition.commands ?? []).length > 0) {
    const existingCmds = await dbConn.query.intelligenceCommands.findMany({
      where: eq(intelligenceCommands.workspaceId, workspaceId),
      columns: { title: true },
    });
    const existingTitles = new Set(existingCmds.map((c) => c.title));
    for (const cmd of definition.commands ?? []) {
      if (existingTitles.has(cmd.title)) {
        report.commands.skipped.push(cmd.title);
        continue;
      }
      report.commands.created.push(cmd.title);
      existingTitles.add(cmd.title); // guard against duplicate titles in one def
      if (!dryRun) {
        await dbConn.insert(intelligenceCommands).values({
          workspaceId,
          createdBy: userId,
          title: cmd.title,
          promptTemplate: cmd.promptTemplate,
          compiledTemplateAst: null,
          derivedInputs: (cmd.derivedInputs ?? []) as DerivedInput[],
          canCreateViews: cmd.canCreateViews ?? false,
          outputMode: (cmd.outputMode ?? "text") as
            "text" | "proposal" | "view",
          permissionsProfile: (cmd.permissionsProfile ?? "propose_writes") as
            "read_only" | "propose_writes",
          sharedScope: "workspace",
        });
      }
    }
  }

  // ── 9. Relation defs — create-if-missing (keyed on slug, no version) ────────
  //
  // DISTINCT from the entityLinks step (step 4), which reuses a def that
  // already resolves and only creates one for a slug nothing resolves (taking
  // this list's metadata for it when declared). This step creates the declared
  // defs no entityLink named, so description/isDirectional/uiHints survive.
  // Mirrors `ensureDefaultRelationDefs` (create-if-missing, no version — user-owned after first seed). `relDefRepo`
  // is the same instance step 4 uses; `.list()` returns workspace-scoped defs
  // AND pod-wide globals, so a slug already seeded pod-wide is a skip, not a dup.
  if ((definition.relationDefs ?? []).length > 0) {
    const existingDefs = await relDefRepo.list(workspaceId);
    const existingRelSlugs = new Set(existingDefs.map((d) => d.slug));
    for (const rd of definition.relationDefs ?? []) {
      const relationKey = templateItemKey.relation(rd.slug);
      if (existingRelSlugs.has(rd.slug)) {
        hold(relationKey);
        report.relationDefs.skipped.push(rd.slug);
        continue;
      }
      // Creating a space makes no kind of link that no link of it names.
      if (opts.readsGiven) {
        leave(relationKey, "unsure", `Kind of link "${rd.displayName}"`);
        continue;
      }
      const comesWithNew =
        addedLinkTypes.has(rd.slug) ||
        [...addedFieldRelations].some((r) => r.endsWith(`:${rd.slug}`));
      if (
        !mayAdd(
          relationKey,
          comesWithNew ? "type" : "other",
          `Kind of link "${rd.displayName}"`,
          true
        )
      )
        continue;
      report.relationDefs.created.push(rd.slug);
      existingRelSlugs.add(rd.slug); // guard against duplicate slugs in one def
      if (!dryRun) {
        await writeItem(`Kind of link "${rd.displayName}"`, [relationKey], () =>
          relDefRepo.create({
            slug: rd.slug,
            displayName: rd.displayName,
            description: rd.description,
            workspaceId,
            userId,
            uiHints: rd.uiHints,
            isDirectional: rd.isDirectional,
          })
        );
      }
    }
  }

  // ── 10. Property relations — after every relation-def step above ────────────
  // A property's declared `relation` becomes its `relation_def_id`, so the
  // property sync links each new value. A slug nothing resolves is refused
  // (reported, never set). Idempotent. See `resolve-property-relation-defs.ts`.
  const mayLink: NonNullable<
    Parameters<typeof resolvePropertyRelationDefs>[0]["decide"]
  > = (f, now, onType) => {
    const key = templateItemKey.links(f.profile, f.slug);
    const line = `${fieldName(f.profile, f.slug)} links records ("${relationName(f.relation)}")`;
    if (ofAdded(f.profile)(f)) return comesWith(key, f.relation);
    // An install takes the template's, except on a type of another space.
    if (takesAll && now && foreignProfileSlugs.has(f.profile)) {
      hold(key, now === f.relation ? now : "");
      return false;
    }
    if (!takesAll)
      return follow(
        key,
        line,
        now ?? "",
        f.relation,
        onType ? sharedKindOf(f.profile) : undefined
      );
    hold(key, f.relation);
    return now === f.relation || mayChange(line);
  };
  const relations = await resolvePropertyRelationDefs({
    definition,
    workspaceId,
    profileMap,
    foreignProfileSlugs,
    propDefRepo,
    relDefRepo,
    decide: mayLink,
    dryRun,
  });
  report.properties.relations = {
    set: relations.set,
    refused: relations.refused.filter(completes),
  };
  for (const r of relations.refused) {
    const key = templateItemKey.links(r.profile, r.slug);
    if (r.reason === "write-failed") {
      delete report.items.held[key];
      delete report.items.added[key];
    }
    // A kind of link this dry run would create is not there to use yet.
    if (
      r.reason === "relation-def-not-found" &&
      (report.relationDefs.created.includes(r.relation) ||
        addedLinkTypes.has(r.relation)) &&
      !ofAdded(r.profile)(r)
    ) {
      const live = await ownPropertyDef(
        propDefRepo,
        r.slug,
        profileMap[r.profile]!,
        workspaceId
      );
      if (live)
        mayLink(
          r,
          live.relationDefId
            ? ((await relDefRepo.getById(live.relationDefId))?.slug ?? null)
            : null,
          live.workspaceId == null
        );
    }
  }
  if (report.properties.relations.set.length > 0) {
    logger.info(
      {
        workspaceId,
        set: report.properties.relations.set.length,
        replaced: report.properties.relations.set.filter((e) => e.replaced)
          .length,
      },
      "property relations set"
    );
  }
  if (report.properties.relations.refused.length > 0) {
    logger.warn(
      { workspaceId, refused: report.properties.relations.refused },
      "property relations refused — those properties link nothing"
    );
  }
  // ── 11. An extension's starting records. Read here, created by the door that
  // applies it (`applyDefinitionSeeds`), which creates what `added` lists. One
  // the record has and the space lacks was renamed or deleted by a person: it
  // stays as they left it, and nothing is said about it.
  const seeds = (
    (definition.suggestedEntities ??
      (definition as { seedEntities?: unknown }).seedEntities ??
      []) as Array<{ profileSlug: string; title: string }>
  ).filter(() => installer && !ownTemplate);
  if (seeds.length > 0) {
    const here = await readStartingRecords(dbConn, {
      workspaceId,
      userId,
      seeds,
      mark: !dryRun,
    });
    for (const seed of seeds) {
      const key = templateItemKey.seed(seed);
      if (here.has(key)) hold(key);
      else if (whyLeft(key) !== "removed" || refused(key))
        mayAdd(key, "other", `Starting record "${seed.title}"`, true, seed);
    }
  }

  const names = await readTemplateNames(dbConn, {
    workspaceId,
    packageSlug: installer,
    template: definition,
  });
  report.names = names.changes;
  if (accepted && !dryRun)
    await stampTemplateNames(dbConn, {
      ...names,
      unstamped: opts.withinSpace
        ? names.unstamped.filter((s) => s.what !== "kind")
        : names.unstamped,
    });
  // The space's own template's labels, so an extension's pass knows the words
  // the base gives (`template-labels.ts`).
  if (accepted && !dryRun && ownTemplate)
    await recordTemplateLabels(dbConn, workspaceId, definition.labels);
  // What shows a deleted type is asked about once the type is back.
  const waitsForType = new Set(
    deletedTypes.size > 0 ? usesOfTypes(definition, deletedTypes).keys : []
  );
  for (const [key, { why }] of Object.entries(report.items.left))
    if (why === "unsure" && waitsForType.has(key)) {
      delete report.items.left[key];
      declaredKeys.add(key);
    }
  for (const [key, line] of Object.entries(report.items.left))
    if (reachesOthers(key) || line.why === "deleted") line.shared = true;
  report.items.passedOver = [...declaredKeys].filter(
    (key) =>
      !(key in report.items.held) &&
      !(key in report.items.added) &&
      !(key in report.items.left) &&
      // Read for an older space's record: nothing says these were ever here.
      // The first records (no `knows`) passed them over without a word, also
      // of a kind they kept: new, or removed before. In doubt, asked. With no
      // record at all `whyLeft` answers: at an install nothing was removed yet.
      (opts.readsGiven ||
        (!!stored && !stored.knows) ||
        whyLeft(key) === "unsure")
  );
  const later = !accepted && partial && !!opts.recordLater;
  if (installer && !dryRun && !later)
    await recordTemplateGiven(dbConn, {
      workspaceId,
      packageSlug: installer,
      // A starting record is recorded once it was created (`addTemplateGiven`).
      seen: {
        ...report.items,
        added: Object.fromEntries(
          Object.entries(report.items.added).filter(
            ([key]) => !key.startsWith("seed:")
          )
        ),
        passedOver: [...report.items.passedOver, ...unknown.keys],
      },
      install: accepted === "install",
    });

  const lifecycles = report.properties.lifecycles;
  if (lifecycles && lifecycles.refused.length > 0) {
    logger.warn(
      { workspaceId, refused: lifecycles.refused },
      "lifecycles refused — those kinds do not run the template's lifecycle"
    );
  }

  logger.info(
    {
      workspaceId,
      dryRun,
      automationsCreated: report.automations.created.length,
      automationsUpdated: report.automations.updated.length,
      commandsCreated: report.commands.created.length,
      relationDefsCreated: report.relationDefs.created.length,
      profilesAdded: report.profiles.added.length,
      profilesReused: report.profiles.reused.length,
      profilesPromoted: report.profiles.promoted.length,
      profileKindConflicts: report.profiles.conflicts.length,
      profileScopeConflicts: report.profiles.scopeConflicts.length,
      propsAdded: report.properties.added.length,
      propConflicts: report.properties.conflicts.length,
      lifecyclesDeclared: lifecycles?.declared.length ?? 0,
      lifecyclesRefused: lifecycles?.refused.length ?? 0,
      lifecyclesKept: lifecycles?.kept?.length ?? 0,
      viewsAdded: report.views.added.length,
      documentsAdded: report.documents.added.length,
      entityLinksAdded: report.entityLinks.added.length,
      homeCreated: report.home.created,
      homeBlocksAdded: report.home.blocksAdded.length,
      sidebarItemsAdded: report.layout.sidebarItemsAdded.length,
    },
    "Reconciled workspace from definition"
  );
  return report;
}
