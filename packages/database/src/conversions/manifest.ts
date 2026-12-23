/**
 * Conversion Manifest — Kind + Facets Wave 3A
 *
 * A versioned, typed list of DATA operations the conversion engine applies to a
 * pod, in order. This is the SSOT that replaces per-family migrations: instead
 * of hand-writing a numbered `.sql` for every kind/facet cutover, each cutover
 * is a declarative `ConversionOp` entry here, and `runConversions()`
 * (engine.ts) interprets it against the live DB.
 *
 * Every op carries a stable `opKey` — the engine records it in the
 * `_conversions` ledger so a real run is idempotent (an already-applied op is
 * skipped). Op keys are namespaced by wave (`w3a.*`, `w3c.*`, `w4.*`) so later
 * waves append to the manifest without renumbering.
 *
 * This module is intentionally free of any DB import: the types, the manifest,
 * and the validation/serialisation helpers are pure so they can be unit-tested
 * without a database.
 */

/** Discriminated union of every conversion operation the engine understands. */
export type ConversionOp =
  | DeclareKindOp
  | SeedKindProfileOp
  | ConvertToFacetOp
  | ConvertToKindOp
  | MergeIntoOp
  | KeepOp
  | ExtractNonEntityOp
  | DedupeProfileRowsOp
  | DedupeRelationDefsOp
  | ReconcileEntityScopeOp
  | ReconcileFacetScopeOp
  | RemapPropertyValuesOp
  | MoveBasePropertyToFacetOp
  | RenamePropertyKeyOp
  | RemapFacetPropertyValuesOp
  | FoldRoleIntoStatusOp
  | RenameProfileOp
  | ProjectLifecycleColumnsOp
  | FillFacetInitialStatusOp
  | DropStaleLifecycleListsOp
  | FoldBookingDealIntoLeadOp
  | RekindByStatusOp
  | RetireProjectTwinsOp
  | FoldAnchorsIntoAttachmentsOp
  | DeclareCellReadsOp;

interface BaseOp {
  /** Stable, globally-unique key. Recorded in `_conversions`; never reused. */
  opKey: string;
  /**
   * When true, this op is DEFERRED at automatic pod boot: `runConversions` with
   * `skipDeferred:true` (the boot caller) SKIPS it entirely (status "deferred",
   * NOT ledgered), so a later deliberate operator run (`run-conversions.ts
   * --apply`, which does NOT set `skipDeferred`) still applies it.
   *
   * This is the TYPED, ENFORCED form of "deferred, not auto-run" — use it for a
   * data cutover that must never be silently applied at deploy (the incident:
   * `crm.deal-stage.commercial-fold` was documented as deferred in prose but
   * boot's `runConversions(dryRun:false)` was actually APPLYING it). Orthogonal
   * to `opHasDestructiveTail` (which defers only the profile-deactivation tail
   * of mergeInto/dedupe under `deferDestructive`).
   */
  deferAtBoot?: boolean;
}

/**
 * Assert a profile is a base 'kind' (profiles.profile_kind = 'kind'). Usually a
 * no-op because 'kind' is the column default — its value is the recorded intent
 * that this slug is meant to stay a primary kind. `protected` stamps
 * `ui_hints.protected = true` so downstream UX can refuse to demote it.
 */
export interface DeclareKindOp extends BaseOp {
  op: "declareKind";
  slug: string;
  protected?: boolean;
}

/**
 * Create a SYSTEM 'kind' profile if it does not already exist. Used to
 * introduce a brand-new kind (e.g. the generic `item`). Create-if-missing:
 * an existing profile with this slug is left untouched.
 */
export interface SeedKindProfileOp extends BaseOp {
  op: "seedKindProfile";
  slug: string;
  displayName: string;
  entityScope: "pod" | "workspace";
  uiHints?: Record<string, unknown>;
}

/**
 * Turn a profile that is currently a primary 'kind' into an attachable 'role'
 * (facet), and re-home every live entity of that profile onto `targetKindSlug`.
 *
 * Default entity handling (never duplicates, never deletes, idempotent):
 *   (a) the profile row flips to profile_kind='role' with `applicableKinds`;
 *   (b) for every live entity currently on this profile, a facet row is
 *       attached (entity_facets, profile_id = this now-role profile) carrying
 *       the mapped `properties` / `status` / `context`; then
 *   (c) the entity row itself BECOMES the target — its profile_id/type are
 *       repointed to `targetKindSlug`'s profile.
 *
 * Idempotency is inherent: after (c) no entity remains on the source profile,
 * so a re-run selects an empty set. A NOT-EXISTS facet guard covers partial
 * states defensively.
 */
export interface ConvertToFacetOp extends BaseOp {
  op: "convertToFacet";
  /** Slug of the profile being converted from a kind into a role. */
  slug: string;
  /** Slug of the kind the entity row becomes. Must resolve to a live profile. */
  targetKindSlug: string;
  /** Kind slugs this role may attach to (profiles.applicable_kinds). */
  applicableKinds: string[];
  /** Map of source entity-property key → facet-property key. */
  propertyMapping?: Record<string, string>;
  /** Entity-property key whose value seeds facet.status. */
  statusFrom?: string;
  /** Entity-property key whose (uuid) value seeds facet.context_entity_id. */
  contextFromProperty?: string;
}

/**
 * The INVERSE of `convertToFacet`: promote a role back to a first-class kind and
 * re-home its facet-wearing entities off the `item` shell back onto it. Ships
 * the Decision-1 revert of the knowledge-workflow family (question / research /
 * decision / knowledge / user_observation) from `item` roles to KINDS.
 *
 * Retiring the forward op to a `keep` no-op only stops FRESH pods from
 * converting; the ledger makes a forward run one-way, so already-converted data
 * needs this NEW-opKey op to move back. Per active profile row for `slug`:
 *   (a) every entity currently on `fromKindSlug` (the shell `item`) that wears a
 *       live facet on this row — and is NOT wearing a facet of any OTHER
 *       `familySlugs` member (the multi-hat PARK guard) — has that facet's
 *       properties folded back onto the entity (facet-wins: `e.properties ||
 *       f.properties`), plus `statusInto`/`contextInto` restored from the facet
 *       columns, and is repointed `profile_id → this row`, `type = slug`;
 *   (b) the folded facet rows are SOFT-deleted (the `convertedFrom` audit
 *       breadcrumb survives);
 *   (c) the profile row flips `role → kind` (`applicable_kinds = NULL`) if it is
 *       still a role.
 *
 * Entity selection keys off the facet's profile slug, NOT `profile_kind`, so it
 * still moves the data even if a transient `declareKind` already flipped the
 * profile to a kind (leaving its entities stranded on `item`). Idempotent: after
 * a run the converted entities are off the shell and their facets deleted, so a
 * re-run selects an empty set. Multi-hat items are counted (`entitiesParked`),
 * never arbitrarily assigned. NOT destructive-tail (it PROMOTES a profile, never
 * deactivates one) — so it auto-applies at boot and pods self-heal to kinds.
 */
export interface ConvertToKindOp extends BaseOp {
  op: "convertToKind";
  /** Slug of the profile being promoted from a role back into a primary kind. */
  slug: string;
  /** Kind the facet-wearing entities currently sit on (the shell — `item`). */
  fromKindSlug: string;
  /**
   * All slugs in the revert family. An entity also wearing a facet of ANY OTHER
   * member is PARKED (left as-is, counted) — a multi-hat item has no single
   * correct kind.
   */
  familySlugs: string[];
  /** Facet.status → this entity-property key (inverse of `statusFrom`). */
  statusInto?: string;
  /** Facet.context_entity_id → this entity-property key (inverse of `contextFromProperty`). */
  contextInto?: string;
}

/**
 * Merge one or more profiles into a canonical one (the 0127 pattern). Entities
 * (including soft-deleted) are repointed to the canonical profile matched by
 * slug + same scope + workspace-aware (`IS NOT DISTINCT FROM`); entities.type is
 * updated; profile_properties / property_defs are repointed with collision-skip;
 * views.scope_profile_ids is array_replace'd. The source profiles are
 * deactivated ONLY when the runner is invoked with `destructiveTail` (default
 * off — the canary constraint).
 */
export interface MergeIntoOp extends BaseOp {
  op: "mergeInto";
  fromSlugs: string[];
  intoSlug: string;
  /**
   * CROSS-SCOPE merge. Absent (the default) = the same-scope behaviour above:
   * the canonical is matched at the SOURCE's own scope + workspace, so a
   * WORKSPACE-scoped source can only ever merge into a workspace-scoped target
   * in the SAME workspace.
   *
   * Set to `"shared"` to collapse a workspace-scoped (or system, or several
   * per-workspace) source slug into the ONE pod-wide `scope='shared'` row of
   * `intoSlug`, resolved by (slug, scope='shared', is_active) IGNORING
   * workspace_id. This is the shape a role collapse takes: `crm-client` was a
   * WORKSPACE-scope role row baked into a CRM workspace, and it is being retired
   * in favour of foundation's pod-wide `client` shared role.
   *
   * Cross-scope semantics that differ from the same-scope path (see
   * engine.ts applyMergeIntoCrossScope):
   *   - `entity_facets` rows are REPOINTED to the shared canonical. Only
   *     `profile_id` moves: each facet keeps its own `workspace_id` lens,
   *     `properties` (handoffStatus / becameClientAt / lifecycleStage / …),
   *     `status` and `context_entity_id` UNCHANGED. Collision-skipped against
   *     the live-facet unique key, exactly like dedupeProfileRows.
   *   - `property_defs` moving off a workspace-scoped source are re-stamped
   *     `workspace_id = COALESCE(pd.workspace_id, src.workspace_id)` so a BASE
   *     def on a workspace-only profile lands as a WORKSPACE OVERLAY on the
   *     pod-wide row — it must not become a pod-wide base def visible in every
   *     other workspace.
   *   - If the shared canonical does NOT exist but source rows DO, the op
   *     THROWS rather than ledgering a silent zero-count "applied".
   *
   * Set to `"system"` for the same collapse onto the ONE `scope='system'` row
   * of `intoSlug` (earliest active, workspace_id ignored) — e.g. a
   * workspace-scoped `devplane_decision_record` kind folding into the system
   * `decision` kind. Identical semantics (one resolver, parameterized by
   * scope): facets repointed with collision-skip, a workspace source's BASE
   * defs land as that workspace's OVERLAY on the system row, entities
   * repointed (profile_id + type), views rewritten, destructive-tail
   * deactivation, stranding refusal.
   *
   * NOT done by the merge: `entities.workspace_id` is never touched. If the
   * canonical is `entityScope: pod` and the source was workspace-scoped, the
   * repointed entities keep their workspace stamp — align them with a
   * separate, deliberate `reconcileEntityScope` op if pod-wide is intended.
   */
  intoScope?: MergeIntoScope;
}

/** The canonical scopes a cross-scope mergeInto may target (see MergeIntoOp.intoScope). */
export const MERGE_INTO_SCOPES = ["shared", "system"] as const;
export type MergeIntoScope = (typeof MERGE_INTO_SCOPES)[number];

/** Ledger-recorded no-op: this slug is intentionally kept as-is. Audit trail. */
export interface KeepOp extends BaseOp {
  op: "keep";
  slug: string;
  note: string;
}

/**
 * Ledger-recorded no-op: this slug's data is (or will be) extracted to a
 * non-entity home elsewhere; the engine takes no action. Audit trail.
 */
export interface ExtractNonEntityOp extends BaseOp {
  op: "extractNonEntity";
  slug: string;
  note: string;
}

/**
 * Collapse DUPLICATE profile rows for ONE slug into a single canonical row.
 * Distinct from `mergeInto` (which merges DIFFERENT slugs, matched within the
 * same scope+workspace): this merges SAME-slug rows ACROSS scope — the shape a
 * pod-scope kind ends up in when it has both a `scope='system'` row and a
 * `scope='workspace'` copy of the same slug (the live pod's two `knowledge`
 * rows). Every OTHER active same-slug row's entities / entity_facets /
 * property_defs / profile_properties / views are repointed to the canonical
 * row (each collision-skipped), then — under `destructiveTail` only — the
 * now-empty duplicates are deactivated.
 *
 * Targets a NAMED slug on purpose: legitimately-distinct per-workspace role
 * profiles (a `client` row per workspace) are NOT duplicates and must never be
 * collapsed — so this op is opt-in per slug, never a blanket same-slug sweep.
 * Idempotent: after the merge only the canonical row is active, so a re-run
 * finds no other rows and is a no-op.
 */
export interface DedupeProfileRowsOp extends BaseOp {
  op: "dedupeProfileRows";
  /** Slug whose duplicate rows collapse into one canonical row. */
  slug: string;
  /**
   * How the surviving canonical row is chosen among active same-slug rows:
   * `system` = prefer the `scope='system'` row (fallback: earliest created_at);
   * `earliest` = the earliest created_at outright. Default `system`.
   */
  canonical?: "system" | "earliest";
}

/**
 * Collapse REDUNDANT workspace copies of a relation def onto the pod-wide row
 * of the same slug. "Redundant" is `isRedundantRelationDefCopy`
 * (relation-def-repository.ts) — the ONE predicate the diagnose
 * `duplicateRelationDefs` counter also reads: collapsing the copy loses
 * nothing. A copy with its own meaning (label, description, inverse label,
 * stated directionality) is a workspace customization and is kept; a slug with
 * no pod-wide row is never touched.
 *
 * Every reference is repointed BEFORE the copy goes, because deleting a
 * relation_def CASCADES its `profile_relations` edges and SET-NULLs
 * `property_defs.relation_def_id`:
 *   - `property_defs.relation_def_id` → the pod-wide row;
 *   - `profile_relations.relation_def_id` → the pod-wide row, collision-skipped
 *     on the (source, target, relation_def) primary key.
 * (`relations.type` is the slug, so entity edges never split.)
 *
 * DESTRUCTIVE TAIL: the copies are then DELETED (relation_defs has no
 * is_active). An edge that collided (the same source→target already exists on
 * the pod-wide row) folds into that row — its `property_def_id` fills the
 * survivor's when absent — and is deleted. A copy still holding a
 * non-colliding edge after the repoint is a refusal, never a cascade. Like
 * dedupeProfileRows, boot defers the whole op (`deferDestructive`) and the
 * engine refuses an apply without `destructiveTail`.
 *
 * `slug` optional: omitted = every slug that has a pod-wide row. Idempotent: a
 * re-run finds no redundant copy.
 */
export interface DedupeRelationDefsOp extends BaseOp {
  op: "dedupeRelationDefs";
  slug?: string;
}

/**
 * Re-null the `workspace_id` of entities whose profile is now pod-scope
 * (`profiles.entity_scope = 'pod'`) but that still carry a stamped
 * `workspace_id` from before the scope changed — so an entity's stored scope
 * matches its profile's current `entityScope` and the pod-wide lens sees it
 * everywhere. Only the pod→NULL direction (the safe, unambiguous one): a
 * workspace-scope entity with a NULL `workspace_id` is left alone, since which
 * workspace to stamp is not derivable here.
 *
 * `slug` optional: omitted = every pod-scope kind; set = just that kind.
 * Idempotent: a second run finds no pod-scope entity with a non-null
 * `workspace_id`.
 */
export interface ReconcileEntityScopeOp extends BaseOp {
  op: "reconcileEntityScope";
  /** Restrict to one kind's entities; omit to reconcile all pod-scope kinds. */
  slug?: string;
  /**
   * Move ONLY a template's own seed records that nobody has touched, and move
   * them as the create door places a pod-wide record: `workspace_id` NULL and
   * `home_workspace_id` the space they sit in, so exactly the people who read
   * them before read them after. A seed counts as untouched when it carries the
   * onboarding scaffold marker, was made by the system, and has no edit event,
   * comment, proposal, role, or link that is not another untouched seed of the
   * same space written in the same install (`untouchedSeedWhere`, engine).
   * Anything else stays and is asked about by the plain op of the same kind.
   * Runs at boot: nothing to agree to.
   */
  seedsOnly?: boolean;
}

/**
 * W2b ROLE PRINCIPLE backfill — re-null the `workspace_id` LENS of live facets
 * whose role is one hat pod-wide (`profiles.scope` 'shared' or 'system',
 * `profile_kind = 'role'`), so a role worn in CRM is visible in Operations too.
 * The facet write door already stores such facets pod-wide
 * (`storedFacetWorkspaceId`); this aligns rows written before it.
 *
 * COLLISION-SAFE, never destructive: the live-facet unique key is
 * (entity, profile, ctx, COALESCE(workspace)), so per (entity, profile, ctx)
 * group only ONE row may become pod-wide — and only when the group has no
 * pod-wide row yet (the EARLIEST lensed row is chosen). Every other lensed row
 * of such a group is left exactly as-is and COUNTED (`facetsParked`) for a
 * human merge — never deleted, never property-merged by this op.
 *
 * A `workspace`-scoped role (one workspace's private hat) is never touched,
 * nor is a PER-WORKSPACE membership role (`role_category` =
 * WORKSPACE_MEMBERSHIP_ROLE_CATEGORY, e.g. system `team-member`): one facet per
 * workspace IS its data, and collapsing them would make a removed member keep
 * the hat. `slug` optional: omitted = every shared/system role; set = that role only.
 * Idempotent: a re-run finds no group with lensed rows and no pod-wide row.
 */
export interface ReconcileFacetScopeOp extends BaseOp {
  op: "reconcileFacetScope";
  /** Restrict to one role slug; omit to reconcile every shared/system role. */
  slug?: string;
}

/**
 * Remap an entity property's VALUES from a legacy key onto a target key via a
 * value map, then strip the legacy key. A DATA cutover for renaming/folding an
 * enum property (e.g. CRM `dealStage` → `commercialStage`) WITHOUT a schema
 * migration — the property_defs move separately; this op only moves the
 * per-entity stored values.
 *
 * Per matching live entity of `slug` (deleted rows skipped):
 *   (a) read `properties->>sourceKey`, look it up in `valueMap`;
 *   (b) write the mapped value into `properties.targetKey` — UNLESS `targetKey`
 *       is already set to one of `preferTargetValues` (a terminal/proposal value
 *       we must not clobber, e.g. a deal already marked won/lost), in which case
 *       the existing target value is KEPT;
 *   (c) strip `sourceKey`.
 *
 * Only entities whose source value HAS an entry in `valueMap` are touched — an
 * unmapped source value is left entirely alone (its source key retained) for
 * manual follow-up, never nulled.
 *
 * Idempotent two ways: (1) apply strips `sourceKey`, so a re-run's `properties ?
 * sourceKey` guard selects an empty set; (2) the ledgered `opKey` makes a second
 * real run skip the op outright. NOT destructive-tail (it deactivates no profile
 * rows), so `opHasDestructiveTail` is false — but it is DEFERRED: it never runs
 * at deploy, only when an operator invokes `runConversions()` with `--apply`.
 */
export interface RemapPropertyValuesOp extends BaseOp {
  op: "remapPropertyValues";
  /** Profile slug whose entities are remapped. */
  slug: string;
  /**
   * Legacy entity-property key the value is read from and then stripped. The
   * SAME key as `targetKey` = an in-place remap (one transaction; the
   * validator then requires it to be idempotent).
   */
  sourceKey: string;
  /** Entity-property key the mapped value is written into. */
  targetKey: string;
  /** Legacy source value → canonical target value. Unmapped source values are skipped. */
  valueMap: Record<string, string>;
  /**
   * Target values that, when already present in `properties.targetKey`, WIN over
   * the mapped source value (don't clobber a good `targetKey`). Omit/empty = the
   * mapped value always wins.
   */
  preferTargetValues?: string[];
  /** See {@link CanonicalPrecondition}. */
  requiresCanonical?: CanonicalPrecondition;
}

/**
 * A key move that only makes sense ONCE a later cross-scope `mergeInto` can
 * land. Without the canonical, that merge REFUSES (refuseStrandingNoop) — but
 * the key moves ahead of it would already have committed, leaving the source
 * kind's rows carrying keys their own profile does not declare (the W11
 * social-post defect). With this set, the op REFUSES the same way BEFORE any
 * write when the `scope` row of `slug` is missing and live `op.slug` entities
 * still carry `sourceKey`: nothing is written, nothing ledgered as applied, and
 * the run halts, so the whole chain retries once the template reconcile has
 * created the canonical. No live data to move → the op runs (a clean no-op).
 */
export interface CanonicalPrecondition {
  slug: string;
  scope: MergeIntoScope;
}

/**
 * Move a BASE entity property onto a currently-worn FACET's own properties,
 * then strip the base key — the shape a property takes when it was written to
 * a kind's `entities.properties` (ungoverned, no property_def) but semantically
 * belongs on one of the kind's role-facets (e.g. CRM's `driveLink`, captured on
 * `person` but scoped to the `client` relationship).
 *
 * Per live entity of `slug` that still carries `sourceKey` in its base
 * `properties` (empty means absent, JSON null or "", on both sides):
 *   (a) if the entity wears a LIVE facet whose profile slug is `facetSlug`, the
 *       value is copied verbatim onto that facet's `properties[targetKey]`
 *       where the facet's own value is empty — an existing facet value is
 *       never clobbered. When it differs from the base value, the base value
 *       is DROPPED, never silently: counted (`valuesDropped`), listed on the
 *       op's result (`dropped`) and kept on the entity under
 *       `system_data.droppedByConversion[<opKey>]`;
 *   (b) the base `properties[sourceKey]` is then stripped from the entity —
 *       but ONLY when the entity wears that facet. An entity WITHOUT the facet
 *       keeps its base value entirely untouched (never lost, left for a later
 *       decision);
 *   (c) entities left untouched by (b) are counted as `entitiesSkippedNoFacet`
 *       so the run surfaces how many still need a manual call.
 * `requireTargetDef`: with values to move and no `facetSlug` profile declaring
 * a `targetKey` field, the op WAITS: deferred (`target-def-missing`), nothing
 * written, not ledgered, the run goes on, and the next run retries it.
 *
 * Idempotent: (a) skips once the facet already carries `targetKey`, (b) strips
 * `sourceKey` so a re-run's `properties ? sourceKey` guard selects nothing for
 * already-moved entities; the ledgered `opKey` makes a second real run skip the
 * op outright. NOT destructive (no profile row is deactivated) but IS a data
 * cutover — mark `deferAtBoot: true` so it never auto-applies at pod boot.
 */
export interface MoveBasePropertyToFacetOp extends BaseOp {
  op: "moveBasePropertyToFacet";
  /** Profile slug of the KIND whose base property is being moved. */
  slug: string;
  /** Base entity-property key read, then stripped once moved. */
  sourceKey: string;
  /** Role/facet slug the entity must currently wear for the value to move. */
  facetSlug: string;
  /** Facet-property key the value is written into. Defaults to `sourceKey`. */
  targetKey?: string;
  /** Refuse to move values onto a field the facet's role does not declare. */
  requireTargetDef?: boolean;
}

/**
 * Rename an entity property KEY (value carried verbatim, any JSON type) — the
 * data half of folding a kind whose keys differ from the canonical's (e.g.
 * `rationale` → `decisionRationale`). Property defs move separately.
 *
 * Scope mirrors `remapPropertyValues`: every entity whose profile row carries
 * `slug` (ALL rows of that slug pod-wide, any scope/workspace, active or not);
 * soft-deleted entities are skipped. Per matching entity that has `sourceKey`:
 *   - `targetKey` empty (absent, JSON null or "") → the value moves to `targetKey`;
 *   - both present → `onConflict` decides: `keepTarget` keeps the existing
 *     target value, `keepSource` overwrites it with the source value; the
 *     losing value is discarded and counted (`entitiesKeyConflicts`); when it
 *     differs from the kept one it is also counted (`valuesDropped`), listed on
 *     the op's result (`dropped`) and kept on the entity under
 *     `system_data.droppedByConversion[<opKey>]`;
 *     `prependSource` (text values) discards neither: the target becomes
 *     `<source>\n\n<target>`, unless it already opens with the source;
 *   - `sourceKey` is ALWAYS stripped.
 *
 * Idempotent: after a run no matching entity carries `sourceKey`, so a re-run
 * selects nothing. NOT destructive-tail (no profile row is deactivated), so
 * `opHasDestructiveTail` is false; mark `deferAtBoot: true` for a cutover an
 * operator must run deliberately (same posture as `crm.deal-stage.commercial-fold`).
 */
export interface RenamePropertyKeyOp extends BaseOp {
  op: "renamePropertyKey";
  /** Profile slug whose entities are rewritten. */
  slug: string;
  /** Entity-property key read, then always stripped. */
  sourceKey: string;
  /** Entity-property key the value is written into. Must differ from sourceKey. */
  targetKey: string;
  /** Which value survives when an entity already carries BOTH keys. */
  onConflict: RenamePropertyKeyConflict;
  /**
   * Never move values onto a `targetKey` no `slug` profile declares: the op
   * waits instead (deferred `target-def-missing`, unledgered, retried on the
   * next run). Nothing to move: a clean no-op.
   */
  requireTargetDef?: boolean;
  /** See {@link CanonicalPrecondition}. */
  requiresCanonical?: CanonicalPrecondition;
}

/**
 * `remapPropertyValues` for a ROLE's facet instances: remap the VALUES of one
 * key in `entity_facets.properties` through a value map, writing them under
 * `targetKey` (which MAY equal `sourceKey` — an in-place value remap, e.g.
 * leadStage `prospect` → `new`). When the keys differ the source key is
 * stripped. Only live facets of a profile whose slug is `slug` and whose
 * source value HAS a mapping are touched; unmapped values keep their key.
 * `preferTargetValues`: an existing target value in this set wins over the
 * mapped source value (the source is still stripped).
 *
 * Idempotent: a moved key is stripped (keys differ), and an in-place remap's
 * output values are not map keys (validated), so a re-run selects nothing.
 * Not destructive-tail. Mark `deferAtBoot` for a cutover an operator runs.
 */
export interface RemapFacetPropertyValuesOp extends BaseOp {
  op: "remapFacetPropertyValues";
  /** Role slug whose facet instances are remapped. */
  slug: string;
  sourceKey: string;
  targetKey: string;
  valueMap: Record<string, string>;
  preferTargetValues?: string[];
}

/**
 * Fold a STATE that was modelled as a ROLE into a status value of another role
 * ("a state is never a role" — the `churned` role becomes `clientStatus:
 * churned`). Per live facet F of role `slug`, in one transaction:
 *   (a) the FIRST target role (in `targets` order) the entity already wears
 *       live receives `properties[statusKey] = value` on every live facet of
 *       that role on the entity, plus F's `propertyMapping` keys (collision-
 *       skipped: an existing value is never clobbered);
 *   (b) if the entity wears NO target role: `whenNoTarget: "attachFirst"`
 *       attaches `targets[0]` (same lens/user/context as F, carrying the status
 *       and mapped keys; `metadata.convertedFrom`); `"park"` leaves F alone and
 *       counts it (`facetsParked`) for a human call;
 *   (c) F is soft-deleted (its row and properties survive for audit).
 * DESTRUCTIVE TAIL (operator `--destructive-tail` only): the `slug` profile
 * rows left with no live facet are deactivated + tombstoned. Idempotent: a
 * re-run finds no live F (parked ones are re-parked, never duplicated).
 */
export interface FoldRoleIntoStatusOp extends BaseOp {
  op: "foldRoleIntoStatus";
  /** The role being retired into a status value. */
  slug: string;
  targets: Array<{ role: string; statusKey: string; value: string }>;
  /** F's property key → target facet property key. */
  propertyMapping?: Record<string, string>;
  whenNoTarget: "attachFirst" | "park";
}

/**
 * Rename a profile SLUG in place (the profile ROW keeps its id, so property
 * defs, profile links, views and relation edges — all keyed by id — follow for
 * free), and rewrite `entities.type` of its entities. Optional new
 * `displayName` (`semantic_slug` is left to the template reconcile). REFUSES (throws, nothing written) when an
 * active `toSlug` row already exists at the same scope + workspace as a row
 * being renamed — that is a merge, not a rename (use `mergeInto`). Slug-keyed
 * CONFIG elsewhere (automation/playbook JSON naming the old slug) is NOT
 * rewritten: the template that declares the new slug is the fix for those.
 * Idempotent: after a run no row carries `slug`. Not destructive-tail; its
 * boot severity is fatal (identity), so mark it `deferAtBoot`.
 *
 * `fromTemplate` narrows the rename to the rows ONE template installed, for a
 * slug two templates both declare with different meanings (research-base's
 * `finding` beside the pod-wide problem-report `finding`). A row is that
 * template's when its `workspace_id` names a space installed from it
 * (`package_slug`, else the older `settings.packageSlug` stamp); a row with no
 * space is never matched. Filtered, a matched row that already has a `toSlug`
 * twin at its scope + workspace is LEFT (counted `profilesKeptTwin`) instead
 * of refusing the run: a filtered rename runs at boot, before the template
 * that declares `toSlug` reaches the pod, and a pod where the template got
 * there first needs a `mergeInto` (a person's call), never a boot that aborts.
 */
export interface RenameProfileOp extends BaseOp {
  op: "renameProfile";
  /** The slug being renamed. */
  slug: string;
  toSlug: string;
  displayName?: string;
  /** Rename only the rows of spaces installed from this template slug. */
  fromTemplate?: string;
}

/**
 * Turn a Cal.com booking that made a draft DEAL into what a booking makes now
 * (W15, decision D7): the person wears the lead role at `lead.status` through
 * the forward rule, the call (the event sharing the booking uid) is
 * `attended_by` the person, the person `works_at` the company the deal named.
 *
 * Only UNTOUCHED booking deals: `properties.source = source`, a
 * `calBookingUid`, no key outside `untouched.keys`, every status key at its
 * untouched value, and no edge but the booking's own `dealLink` from the
 * person / company. Anything else is an edited deal: KEPT and counted
 * (`dealsKeptEdited`), as is a deal with no linked person
 * (`dealsKeptNoPerson`). The forward rule reads the lead lifecycle's CATEGORY
 * (open < active < done; paused / lost never left); an existing lead whose
 * lifecycle is not declared is left as it is (`leadsUnjudged`).
 * DESTRUCTIVE TAIL (operator `--destructive-tail` only): each converted deal
 * is soft-deleted (its row survives). Idempotent: facets and edges are
 * created only when absent, and the forward rule never moves a lead twice.
 */
export interface FoldBookingDealIntoLeadOp extends BaseOp {
  op: "foldBookingDealIntoLead";
  /** The deal kind. */
  slug: string;
  /** `properties.source` a booking deal carries. */
  source: string;
  untouched: {
    /** Every key an untouched booking deal may carry. */
    keys: string[];
    /** Status key → its untouched value (at least one must be present). */
    status: Record<string, string>;
  };
  lead: {
    personSlug: string;
    role: string;
    statusKey: string;
    status: string;
  };
  companySlug: string;
  eventSlug: string;
  relations: { dealLink: string; attendedBy: string; worksAt: string };
}

/**
 * Move the things of one kind that sit at ONE lifecycle value onto another
 * kind, keeping the row: its id, title, document, relations and history follow
 * (decision b5c3f2f2, 4 Nov 2026: the posts at Idea become ideas). Per active
 * `slug` profile row, the target is the `toSlug` row of that row's workspace
 * (else the shared, else the system one). For every live entity on the row
 * whose `properties[status.key]` equals `status.value`:
 *   - KEPT and counted (`entitiesKeptByRule`) when any `skipWhenSet` key holds
 *     a value (not null, "", [] or {}): a dated or planned post stays a post;
 *   - otherwise re-profiled (`profile_id`, `type = toSlug`): its properties
 *     become the `propertyMapping` keys (source key → target key) plus
 *     `targetStatus`, and every other key it held (the source status
 *     included) moves to `system_data.convertedFrom.properties`, beside the
 *     source kind and the op key, so nothing is lost and the property editor
 *     shows only the new kind's fields.
 * A row with things to move but no target kind REFUSES the apply (nothing
 * written, nothing ledgered: install the template that declares `toSlug`
 * first); its dry run counts them as `entitiesKeptNoTarget`, a left-alone
 * count, so a template update that brings the target kind is not held by it.
 * Idempotent: a moved thing is no longer on `slug`. No destructive tail.
 */
export interface RekindByStatusOp extends BaseOp {
  op: "rekindByStatus";
  /** The kind the things leave. */
  slug: string;
  /** The kind they become. */
  toSlug: string;
  /** Only the things whose `properties[key]` equals `value` move. */
  status: { key: string; value: string };
  /** The lifecycle value each moved thing starts at on the new kind. */
  targetStatus: { key: string; value: string };
  /** Source property key → target property key, for the keys that carry over. */
  propertyMapping: Record<string, string>;
  /** Source keys: a thing holding a value under any of them stays where it is. */
  skipWhenSet?: string[];
}

export const FOLD_ROLE_NO_TARGET = ["attachFirst", "park"] as const;

export const RENAME_PROPERTY_KEY_CONFLICTS = [
  "keepTarget",
  "keepSource",
  "prependSource",
] as const;
export type RenamePropertyKeyConflict =
  (typeof RENAME_PROPERTY_KEY_CONFLICTS)[number];

/**
 * Work model L1/L2 (0319): FILL the lifecycle columns (`entities.status|
 * status_category`, `entity_facets.status|status_category`) from the read
 * projection `properties[<lifecycle slug>]` for every declared lifecycle —
 * DERIVATION, never a new value (an undeclared value keeps its status with no
 * category; nothing is guessed). Idempotent; the declare door fills a profile
 * at declaration time, so this is the boot safety net for rows written before
 * 0319 or by a path that bypassed the door.
 * (`services/lifecycle/project-lifecycle-columns.ts`)
 */
export interface ProjectLifecycleColumnsOp extends BaseOp {
  op: "projectLifecycleColumns";
}

/**
 * Status-first wave (doors audit 1bb7b083, bug 6): a role's facet born with NO
 * status gets its lifecycle's initial status — column, category and the
 * `properties[<slug>]` mirror together, as a facet birth now does. Only a
 * non-terminal, non-person-only initial status is filled (the birth rule);
 * a facet that holds a mirror value is `projectLifecycleColumns`' to fill.
 * Idempotent. (`services/lifecycle/heal-lifecycle-declarations.ts`)
 */
export interface FillFacetInitialStatusOp extends BaseOp {
  op: "fillFacetInitialStatus";
}

/**
 * Status-first wave (doors audit bug 5): ONE option list per lifecycle. The
 * stale `uiHints.enumValues` key of every lifecycle def is DELETED (nobody
 * writes it; `constraints.enumOptions` is the one list, never edited here) and
 * its stale `constraints.defaultValue` is aligned with the declaring link's
 * initial status. A def with no `enumOptions` is left alone. Idempotent.
 * (`services/lifecycle/heal-lifecycle-declarations.ts`)
 */
export interface DropStaleLifecycleListsOp extends BaseOp {
  op: "dropStaleLifecycleLists";
}

/**
 * Retire the project TWINS (ticket 8e2c7018, founder-approved repair
 * d95793d1). Projects live in the `projects` table since migration 0151,
 * which left each project's entity row behind under the SAME id; a reserved
 * `project` kind kept being written by templates the catalog now refuses.
 * Recall answered from those rows. Per pod, once (ledgered):
 *   (a) every live twin (`selectProjectTwins`: id is a `projects.id`, or its
 *       profile is on a reserved slug) is SOFT-deleted, with a
 *       `system_data.retiredByConversion` breadcrumb (op key + reasons) so a
 *       person can bring one back (`deleted_at = NULL`). Its RELATIONS are
 *       never touched: a `belongs_to_project` edge targets the project's id,
 *       so it is the project's membership, not the twin's;
 *   (b) their `entity_vectors` rows are dropped, and the pod's entities
 *       search stamp is cleared so the jobs boot runs the full reindex, the
 *       indexer's existing prune of rows that are no longer live (Typesense);
 *   (c) the reserved profile rows still active are deactivated. After (a) no
 *       live entity is on them (each was a `reserved_kind` twin).
 * Idempotent: a retired twin is no longer live. No destructive tail: a soft
 * delete is reversible and the founder asked for it at boot on every pod.
 */
export interface RetireProjectTwinsOp extends BaseOp {
  op: "retireProjectTwins";
}

/**
 * The stores that anchored UI to ONE object before the `attaches` link.
 * Each is copied onto `links <anchor> --attaches-->
 * <surface>`, the one store of the `attached` relation:
 *   - `entity-renderer`  `entities.system_data.renderer` (a `{kind:'cell'}`
 *                        override, `entities.setEntityRenderer`) → a new
 *                        `cell_instances` row in the entity's space, attached
 *                        in slot `detail`;
 *   - `renderer-binding` a per-OBJECT `renderer_bindings` row of a playbook
 *                        (`subject_id` set, not revoked) → a cell (a new
 *                        instance in the playbook's space) or the bound view,
 *                        attached in slot `detail`;
 *   - `entity-bento`     `entities.system_data.bentoViewId` → that view;
 *   - `cell-relation`    `relations` `cell --references--> entity`
 *                        (`cellInstances.link`) → that cell instance.
 *   - `scope-home`       a space's or a project's Home (lane H3, design
 *                        "Home: one door"): the scope's home binding row
 *                        (`renderer_bindings`, subject_kind workspace |
 *                        project), else the space's start page mirror
 *                        (`settings.layout.primarySurface`), unless a Home
 *                        is already attached in its `detail` slot → that
 *                        cell (a new instance) or view, attached in slot
 *                        `detail`. The one source that is not purely
 *                        additive: the home binding rows are REVOKED
 *                        (`revoked_at`, kept, never deleted) because no
 *                        reader may answer a Home from them any more, and
 *                        each scope gets a `home.migrated` event naming
 *                        every row dropped. The mirror stays.
 *   - `scope-home-link`  a space's start page that is a WEBSITE or an APP
 *                        (`settings.layout.primarySurface` kind url | app),
 *                        which `scope-home` counted and left, for a space
 *                        with no live Home attached, AND a project's `url`
 *                        or `external-app` home binding that `scope-home`
 *                        revoked without moving (read from that op's
 *                        `home.migrated` event, so a binding revoked by
 *                        anything else is never brought back), for a
 *                        project with no live Home → a LINK DOCUMENT (a
 *                        reference document: address in `storage_url`, no
 *                        bytes; a native app under `synap://app/<appId>`)
 *                        attached in slot `detail`, with `podAppClientId` /
 *                        `appId` / `rendererType` kept in its metadata, and
 *                        ONE `home.migrated` event per scope naming the
 *                        pointer it read. Only an http(s) address with no
 *                        credentials is moved (the rule of `webUrlSchema`);
 *                        anything else is counted as kept. The mirror stays
 *                        (no longer written by any door; the desktop app
 *                        reads the attached Home instead).
 */
export const ATTACHMENT_FOLD_SOURCES = [
  "entity-renderer",
  "renderer-binding",
  "entity-bento",
  "cell-relation",
  "scope-home",
  "scope-home-link",
] as const;
export type AttachmentFoldSource = (typeof ATTACHMENT_FOLD_SOURCES)[number];

/**
 * Copy one legacy anchor store onto `attaches` links (see
 * {@link ATTACHMENT_FOLD_SOURCES}). ADDITIVE and idempotent: the legacy value
 * stays where it is (clients that still read it keep drawing it until they
 * read `attached`), the edge is written on its unique index, and an anchor
 * that already carries an attachment from this source is skipped. A source
 * row that cannot become an attachment is left as it is and COUNTED, never
 * dropped: an override on an entity with no space (a cell lives in a space),
 * a per-object binding of a VIEW (a view is not an anchor kind), a pointer to
 * a view or cell that no longer exists.
 */
export interface FoldAnchorsIntoAttachmentsOp extends BaseOp {
  op: "foldAnchorsIntoAttachments";
  source: AttachmentFoldSource;
}

/**
 * Give every framed cell that declares no reads a declaration (finding
 * e8258461): the frame read door refuses every read of a cell that declares
 * nothing, so a row written before each cell write stored one would go
 * blank. Its declaration is the read ops its source names
 * (`readsNamedInSource`, what a cell write that states none stores) UNION
 * the ops its frame was answered while it declared nothing (`frame_read_log`
 * `allowed AND NOT declared`, the last 30 days the log keeps): no live cell
 * loses a read it makes. A `frame` or `iframe` row only; a row that already
 * declares (even `[]`) is left as it is. Idempotent: a filled row is no
 * longer NULL.
 */
export interface DeclareCellReadsOp extends BaseOp {
  op: "declareCellReads";
}

/** A versioned manifest — the ordered list the engine walks. */
export interface ConversionManifest {
  version: number;
  ops: ConversionOp[];
}

/**
 * The Wave 3A manifest.
 *
 * Wave 3A ships the ENGINE plus the `item` kind seed. The CRM (person/company)
 * and knowledge-family conversions are appended in W3C/W4 — here they appear
 * only as `keep` audit entries so the ledger records that they were considered
 * and deliberately deferred, not forgotten.
 */
export const CONVERSION_MANIFEST: ConversionManifest = {
  version: 1,
  ops: [
    // RESTORED 2026-09-15 (founder reverses the 2026-09-14 retirement): "item
    // should still exist" — `item` REMAINS a real kind, and `note` remains a
    // kind too (the note half is NOT reversed). The op body is restored to its
    // original `seedKindProfile` shape (same opKey — append-only discipline, the
    // key was never reused). This was briefly a `keep` for one day; the flip is
    // undone in place, so a pod that booted the keep re-seeds on its next boot
    // (the insert is create-if-missing) and a fresh pod seeds it outright.
    // The item→note fold is CANCELLED: w10.merge.item-capture-into-note is
    // flipped to a keep below. The note→item direction (w3c) stays a keep, so
    // neither direction can fire.
    {
      op: "seedKindProfile",
      opKey: "w3a.seed.item",
      slug: "item",
      displayName: "Item",
      entityScope: "pod",
      uiHints: {
        icon: "box",
        color: "#64748B",
        description: "A generic captured item — the default kind for capture",
        captureDefault: true,
      },
    },
    {
      op: "keep",
      opKey: "w3a.keep.person",
      slug: "person",
      note: "Person stays a primary kind; CRM facet conversions land in W3C.",
    },
    {
      op: "keep",
      opKey: "w3a.keep.company",
      slug: "company",
      note: "Company stays a primary kind; CRM facet conversions land in W3C.",
    },
    {
      op: "keep",
      opKey: "w3a.keep.note",
      slug: "note",
      note: "Note is a PRIMARY kind (founder, 2026-09-14 — reverses D2). The w3c.merge.note-capture-into-item fold into 'item' is retired to a keep, and the proposed item→note fold was ALSO cancelled 2026-09-15 — BOTH `item` and `note` are primary kinds. No fold runs in either direction (entry retained per append-only opKey discipline).",
    },

    // ─── Wave 3C: CRM-family conversions + merges ──────────────────────────
    //
    // `contact` is a SYSTEM profile (ensure-system-profiles.ts, parentSlug:
    // person) so resolveProfileId finds one canonical row pod-wide. `client`,
    // `partner`, `sponsor`, `competitor`, `lead` are NOT system profiles —
    // they only exist as WORKSPACE-scope profiles baked into workspace
    // templates (synap-app/packages/workspace-templates/src/templates.ts:
    // crm, content-os, radar, marketing). A pod with multiple workspaces
    // built from the same template can therefore have several profile rows
    // sharing one of these slugs. convertToFacet handles this: it iterates
    // EVERY active same-slug profile row (each flips to a role; each row's
    // entities repoint to a target resolved for that row's scope — see
    // applyConvertToFacet in engine.ts). Dry-run counts aggregate across
    // all rows.

    // contact → person: a contact IS a person wearing a business-contact
    // hat. Real property_defs on the system `contact` profile (title, email,
    // phone, role, companyId, tags, description) — title/email/phone/tags/
    // description are generic person fields already; only role and
    // companyId are contact-specific enough to carry onto the facet.
    {
      op: "convertToFacet",
      opKey: "w3c.convert.contact",
      slug: "contact",
      targetKindSlug: "person",
      applicableKinds: ["person"],
      propertyMapping: { role: "role", companyId: "companyId" },
    },

    // client → company: org-level relationship (deal won → active client).
    // applicableKinds includes 'person' for solo/freelance clients. All
    // client-specific property_defs from the CRM workspace template carried
    // 1:1 onto the facet; clientStatus is the only status-like field.
    {
      op: "convertToFacet",
      opKey: "w3c.convert.client",
      slug: "client",
      targetKindSlug: "company",
      applicableKinds: ["company", "person"],
      propertyMapping: {
        clientStatus: "clientStatus",
        accountManager: "accountManager",
        engagementStartDate: "engagementStartDate",
        satisfactionScore: "satisfactionScore",
        lifetimeValue: "lifetimeValue",
        notes: "notes",
        contractValue: "contractValue",
        renewalDate: "renewalDate",
        healthScore: "healthScore",
      },
      statusFrom: "clientStatus",
    },

    // partner → company: referral / co-delivery relationship. Same shape as
    // `client` plus `partnerType`; applicableKinds includes 'person' for
    // solo partners/affiliates.
    {
      op: "convertToFacet",
      opKey: "w3c.convert.partner",
      slug: "partner",
      targetKindSlug: "company",
      applicableKinds: ["company", "person"],
      propertyMapping: {
        partnerStatus: "partnerStatus",
        partnerType: "partnerType",
        accountManager: "accountManager",
        engagementStartDate: "engagementStartDate",
        satisfactionScore: "satisfactionScore",
        lifetimeValue: "lifetimeValue",
        notes: "notes",
        contractValue: "contractValue",
        renewalDate: "renewalDate",
        healthScore: "healthScore",
      },
      statusFrom: "partnerStatus",
    },

    // sponsor → company (Content OS): a brand deal from first contact to
    // paid. applicableKinds includes 'person' — sponsors can be an
    // individual creator/affiliate, not only a brand. deal-status is the
    // status-like field (Prospecting → Paid/Declined).
    {
      op: "convertToFacet",
      opKey: "w3c.convert.sponsor",
      slug: "sponsor",
      targetKindSlug: "company",
      applicableKinds: ["company", "person"],
      propertyMapping: {
        "deal-status": "deal-status",
        "sponsor-type": "sponsor-type",
        "contact-name": "contact-name",
        "contact-email": "contact-email",
        "deal-value": "deal-value",
        "payment-status": "payment-status",
        "contract-date": "contract-date",
        "deliverable-deadline": "deliverable-deadline",
        "exclusivity-end": "exclusivity-end",
        deliverables: "deliverables",
        "talking-points": "talking-points",
        "performance-notes": "performance-notes",
        "sponsor-tags": "sponsor-tags",
      },
      statusFrom: "deal-status",
    },

    // competitor → company (Radar): rivals are always orgs in this
    // template, so applicableKinds is company-only (no 'person'). `status`
    // (watching/active-threat/adjacent/archived) is the status-like field.
    {
      op: "convertToFacet",
      opKey: "w3c.convert.competitor",
      slug: "competitor",
      targetKindSlug: "company",
      applicableKinds: ["company"],
      propertyMapping: {
        positioning: "positioning",
        strengths: "strengths",
        weaknesses: "weaknesses",
        pricing: "pricing",
        url: "url",
      },
      statusFrom: "status",
    },

    // lead → person (Marketing): a lead is usually a person contact, but
    // applicableKinds keeps 'company' too since leads can represent an
    // account before a specific contact is identified. lead-stage is the
    // status-like field; lead-campaign is a UUID reference to a `campaign`
    // entity so it seeds contextFromProperty rather than being duplicated
    // into propertyMapping.
    {
      op: "convertToFacet",
      opKey: "w3c.convert.lead",
      slug: "lead",
      targetKindSlug: "person",
      applicableKinds: ["person", "company"],
      propertyMapping: {
        "lead-stage": "lead-stage",
        "lead-source": "lead-source",
        "lead-email": "lead-email",
        "lead-company": "lead-company",
        "lead-title": "lead-title",
        "lead-linkedin": "lead-linkedin",
        "lead-score": "lead-score",
        "lead-last-contacted": "lead-last-contacted",
        "lead-notes": "lead-notes",
        "lead-ai-summary": "lead-ai-summary",
      },
      statusFrom: "lead-stage",
      contextFromProperty: "lead-campaign",
    },

    // ── RETIRED 2026-09-14: note + capture → item. STAYS RETIRED (2026-09-15).
    //
    // DECISION D2 ("note is retired as a kind and folded into `item` — a note
    // IS an item with a prose doc", approved 2026-07) is REVERSED 2026-09-14 by
    // the founder: `note` is a first-class kind. This op was a live `mergeInto`
    // from 2026-07-09. Its entity repoint ran on pods that ledgered it (the live
    // pod did — its destructive tail never ran, so note/capture/item all stayed
    // active); on any pod where it is NOT yet ledgered, the next operator
    // `--destructive-tail` run would have merged today's notes INTO item — the
    // exact reverse of the decision.
    //
    // So the op body is flipped to a `keep` in place (same opKey — append-only
    // discipline, mirroring the w4.convert.* retirements). A keep has no
    // destructive tail, so boot ledgers it as a no-op and the hazard cannot fire.
    //
    // 2026-09-15 (founder): D2 stays reversed and this stays a keep. Re-enabling
    // it would swallow NOTES into item, which nobody wants. Note that `item`
    // IS once again a kind (see w3a.seed.item above) — so the 2026-09-14 reason
    // ("item is not a kind") no longer applies, but the conclusion does: the two
    // are SEPARATE kinds and neither folds into the other. The intended inverse
    // (item + capture → note, w10.merge.item-capture-into-note) was cancelled on
    // the same day, so no fold-back op exists or should exist.
    {
      op: "keep",
      opKey: "w3c.merge.note-capture-into-item",
      slug: "note",
      note: "RETIRED 2026-09-14 (founder reverses D2): note is a primary kind — and so is item (both remain kinds, 2026-09-15). This op stays retired; it never merges note/capture into item.",
    },

    // Primary kinds staying as-is (relationship-objects / time-bound /
    // actionable — not facets of person/company).
    {
      op: "keep",
      opKey: "w3c.keep.deal",
      slug: "deal",
      note: "Deal is a relationship-THING (buyer × seller × stage), stays a primary kind.",
    },
    {
      op: "keep",
      opKey: "w3c.keep.event",
      slug: "event",
      note: "Event stays a primary kind — time-bound container, not a role.",
    },
    {
      op: "keep",
      opKey: "w3c.keep.task",
      slug: "task",
      note: "Task stays a primary kind — actionable item, not a role.",
    },

    // Knowledge-family kinds — audited, deliberately deferred to W4 (mirrors
    // the w3a.keep.note precedent).
    {
      op: "keep",
      opKey: "w3c.keep.question",
      slug: "question",
      note: "Knowledge-family kind; stays a primary KIND (Decision 1 — research-base.yaml + research templates declare it as a kind). The W4 convert into an `item` role was withdrawn — see the retired w4.convert.question.",
    },
    {
      op: "keep",
      opKey: "w3c.keep.research",
      slug: "research",
      note: "Knowledge-family kind; stays a primary KIND (Decision 1 — research-base.yaml + research templates declare it as a kind). The W4 convert into an `item` role was withdrawn — see the retired w4.convert.research.",
    },
    {
      op: "keep",
      opKey: "w3c.keep.decision",
      slug: "decision",
      note: "Knowledge-family kind; stays a primary KIND (Decision 1 — research-base.yaml + research templates declare it as a kind). The W4 convert into an `item` role was withdrawn — see the retired w4.convert.decision.",
    },
    {
      op: "keep",
      opKey: "w3c.keep.knowledge",
      slug: "knowledge",
      note: "Knowledge-family kind; converted to an `item` role (carrying ek_* as facet properties) by w4.convert.knowledge.",
    },
    {
      op: "keep",
      opKey: "w3c.keep.user_observation",
      slug: "user_observation",
      note: "Knowledge-family kind; converted to an `item` role by w4.convert.user_observation.",
    },
    {
      op: "keep",
      opKey: "w3c.keep.signal_item",
      slug: "signal_item",
      note: "Child of `bookmark` with external-feed semantics (sourcePlatform/sourceRoute/topics/relevanceScore); kept as a primary kind, not converted, in W4 — see w4.keep.signal_item.",
    },

    // anchor: borderline (programmatically created, hideFromCreate — reads
    // config-ish) but kept as a first-class kind rather than extracted,
    // per explicit W3C direction — pinned-message entities are queried and
    // rendered as entities elsewhere in the codebase, not as config.
    {
      op: "keep",
      opKey: "w3c.keep.anchor",
      slug: "anchor",
      note: "Borderline (programmatic, hideFromCreate) but kept as a kind, not extracted — pinned-message entities are read/rendered as entities elsewhere.",
    },

    // ─── Wave 4: knowledge-family conversions ──────────────────────────────
    //
    // Turns the knowledge-family kinds that ARE roles-in-disguise into roles on
    // `item` (the universal capture kind seeded by w3a.seed.item, settled as the
    // capture home by w3c.merge.note-capture-into-item). Ordered AFTER that
    // merge — `item` must already be the canonical capture kind before anything
    // else converts onto it.
    //
    // Only `knowledge` and `user_observation` convert here. The original W4
    // intent also converted `question`, `research`, and `decision` onto `item`
    // roles — those three convert ops are now RETIRED (see the retire block
    // immediately below): Decision 1 keeps question/research/decision as primary
    // KINDS, since research-base.yaml + the research workspace templates declare
    // them as first-class kinds with their own lifecycle/graph. The convert
    // entries are retained as ledger no-ops per the append-only opKey discipline
    // (mirroring the w3a.keep.note supersession), not deleted.
    //
    // Common shape (for the two that DO convert): base fields already present on
    // every capture-ish profile (title, tags, description) are NOT remapped onto
    // the facet — they carry the same names on `item` already (item inherited
    // them via the note merge), so remapping would just duplicate them. Only the
    // fields distinctive to each role are mapped, mirroring the w3c CRM entries'
    // "role/companyId only, not title/email/phone" precedent.

    // ── RETIRED (Decision 1): question / research / decision stay primary KINDS.
    //
    // These three convert ops were authored in W4 to fold the question →
    // research → decision family into `item` roles. That intent is WITHDRAWN:
    // research-base.yaml + the research workspace templates now declare
    // question, research, and decision as first-class primary kinds, so
    // converting them into `item` roles would contradict the SSOT.
    //
    // The ops were NOT dormant. They were live `convertToFacet` ops from
    // 2026-07-09 (18f9ba3a) until retired here on 2026-07-22 (ede15f35), and
    // boot has auto-applied conversions since 2026-07-11 (df316301 — index.ts
    // runs runConversions with dryRun:false). A pod that booted inside that
    // window converted these kinds into `item` roles; `w6.revert.{question,
    // research,decision}` below move such pods back. Retiring an op to a `keep`
    // only stops FRESH pods converting. Per the append-only ledger discipline
    // the opKeys are NOT deleted; each is turned
    // into a `keep` ledger no-op (applyOp returns {} — engine.ts) recording that
    // the slug is deliberately kept as a primary kind. This mirrors how
    // w3a.keep.note was superseded in place rather than removed. The
    // corresponding `w3c.keep.{question,research,decision}` notes above are
    // updated to match (they no longer claim a w4 conversion).
    {
      op: "keep",
      opKey: "w4.convert.question",
      slug: "question",
      note: "RETIRED (Decision 1): question stays a primary kind — research-base.yaml + the research templates declare it as a kind. The earlier W4 intent to convert it into an `item` role is withdrawn; entry kept as a ledger no-op per append-only opKey discipline. Boot AUTO-APPLIES conversions, so pods that booted the live convert (2026-07-11..2026-07-22) carry question as a role — w6.revert.question below moves them back.",
    },
    {
      op: "keep",
      opKey: "w4.convert.research",
      slug: "research",
      note: "RETIRED (Decision 1): research stays a primary kind — research-base.yaml + the research templates declare it as a kind. The earlier W4 intent to convert it into an `item` role is withdrawn; entry kept as a ledger no-op per append-only opKey discipline. Boot AUTO-APPLIES conversions, so pods that booted the live convert (2026-07-11..2026-07-22) carry research as a role — w6.revert.research below moves them back.",
    },
    {
      op: "keep",
      opKey: "w4.convert.decision",
      slug: "decision",
      note: "RETIRED (Decision 1): decision stays a primary kind — research-base.yaml + the research templates declare it as a kind. The earlier W4 intent to convert it into an `item` role is withdrawn; entry kept as a ledger no-op per append-only opKey discipline. Boot AUTO-APPLIES conversions, so pods that booted the live convert (2026-07-11..2026-07-22) carry decision as a role — w6.revert.decision below moves them back.",
    },

    // user_observation → item: AI-inferred observations about the user.
    // No status-like field (uo_validated is a boolean confirm-flag, not a
    // lifecycle state) and no UUID cross-reference, so no statusFrom /
    // contextFromProperty here — all four uo_* properties map straight
    // through.
    {
      op: "keep",
      opKey: "w4.convert.user_observation",
      slug: "user_observation",
      note: "RETIRED (Decision 1): user_observation stays a primary KIND. The earlier W4 intent to convert it into an `item` role is withdrawn; kept as a ledger no-op per append-only opKey discipline. Boot AUTO-APPLIES conversions (index.ts runs runConversions with dryRun:false), so pods that already booted this convert carry it as a role — they are moved back by w6.revert.user_observation below; retiring this op to a keep only stops FRESH pods converting.",
    },

    // Knowledge stays a primary kind. It has one knowledgeForm
    // (insight/caution); historic ek_type values are compatibility data only.
    // This is deliberately not an additive facet or lifecycle status.
    {
      op: "keep",
      opKey: "w4.convert.knowledge",
      slug: "knowledge",
      note: "RETIRED (Decision 1): knowledge stays a primary KIND, with knowledgeForm as an ordinary exactly-one PROPERTY enum (insight/caution) — NOT sub-roles (facets are additive; the discriminator is mutually exclusive). Historic ek_type values remain as compatibility data until reviewed migration. The W4 convert into an `item` role is withdrawn; kept as a ledger no-op per append-only opKey discipline. Already-converted pods (boot auto-applies) are moved back by w6.revert.knowledge below.",
    },

    // Historic duplicate profile rows are reconciled separately. This retired
    // ledger entry must not reintroduce any kind→facet conversion.

    // signal_item: audited, NOT converted in W4. It is a child of `bookmark`
    // (parentSlug: bookmark in ensure-system-profiles.ts) with external-feed
    // semantics — sourcePlatform/sourceRoute/authorUsername/publishedAt/
    // topics/relevanceScore/sentiment/capturedFromFeed — that read as a
    // capture provenance record, not a knowledge role someone attaches to an
    // arbitrary item. It doesn't fit the knowledge-family shape (no
    // ek_type-like discriminator, no question/research/decision lifecycle)
    // and its bookmark parentage already gives it a capture-kind home once
    // bookmark itself is addressed. Converting it now would be scope creep
    // for this wave; W5 (radar/signal-feed work) is the natural place to
    // revisit whether it becomes an `item` role or stays a bookmark child.
    {
      op: "keep",
      opKey: "w4.keep.signal_item",
      slug: "signal_item",
      note: "Child of `bookmark`, external-feed provenance shape — not a knowledge-family role. Revisit in W5 (radar/signal-feed wave), not converted here.",
    },

    // ─── Wave 4: post-conversion data-quality cleanup ──────────────────────
    //
    // Ordered LAST — after every convert/merge — so it collapses whatever
    // duplicate rows the conversions left and reconciles scope on the final
    // entity set. Both are idempotent and dry-run-first (run-conversions.ts
    // defaults to dry run); they run only when a W4 operator passes --apply.

    // The live pod carries two `knowledge` profile rows (a system row + a
    // workspace-scope copy) — the duplicate `profileSlugScopeCondition` ORs
    // defensively. Collapse them into the canonical system row so entities /
    // facets / property_defs all point at ONE `knowledge` profile. Deactivation
    // of the drained duplicate is gated behind --destructive-tail.
    {
      op: "dedupeProfileRows",
      opKey: "w4.dedupe.knowledge",
      slug: "knowledge",
      canonical: "system",
    },

    // Align stored entity scope with profile scope across every pod-scope kind:
    // an entity on a pod-scope profile that still carries a stamped
    // workspace_id (from before its kind became pod-wide) gets workspace_id
    // re-nulled so the pod-wide lens sees it everywhere. Pod→NULL only.
    {
      op: "reconcileEntityScope",
      opKey: "w4.reconcile-entity-scope",
    },

    // ── W5: drift repair ─────────────────────────────────────────────────
    // Between the w4 conversions (2026-07-11 03:51) and the role-adapter
    // landing in EntityRepository.create, live doors (capture,
    // remember_fact) kept creating entities directly on the now-role
    // knowledge profile. Same op as w4 under a fresh opKey: convertToFacet is
    // idempotent, so each re-run sweeps whatever drifted since the last
    // recorded run and no-ops otherwise.
    {
      op: "keep",
      opKey: "w5.reconvert.knowledge-drift",
      slug: "knowledge",
      note: "RETIRED (Decision 1): the knowledge drift-reconvert onto an `item` role is withdrawn with w4.convert.knowledge — knowledge stays a primary kind. Kept as a ledger no-op per append-only opKey discipline. Any entities this op or w4.convert.knowledge moved to a role are reverted by w6.revert.knowledge below.",
    },
    // RETIRED (Decision 1): the research-drift reconvert is withdrawn alongside
    // w4.convert.research — research stays a primary kind, so there is no
    // now-role research profile to sweep drift onto. Kept as a ledger no-op per
    // the append-only opKey discipline. It was NOT dormant: a live
    // `convertToFacet` from 2026-07-11 (5bfa201f) to 2026-07-22 (ede15f35)
    // while boot auto-applied conversions, so a pod that booted in that window
    // may have moved research entities onto an `item` role —
    // w6.revert.research below moves them back.
    {
      op: "keep",
      opKey: "w5.reconvert.research-drift",
      slug: "research",
      note: "RETIRED (Decision 1): research stays a primary kind — the W5 drift-reconvert onto an `item` role is withdrawn with w4.convert.research. Entry kept as a ledger no-op per append-only opKey discipline. Boot AUTO-APPLIES conversions, so pods that booted the live reconvert (2026-07-11..2026-07-22) may carry research as a role — w6.revert.research below moves them back.",
    },

    // ─── Enterprise-OS Wave 1: campaign schema-drift repair ────────────────
    //
    // `campaign` drifted across THREE workspace templates, each declaring it as
    // its own WORKSPACE-scope `kind` with divergent property_defs:
    //   • content-os.yaml — 12 props, Title-case status enum
    //   • crm.yaml        — 6 props, camelCase (CRM is being de-scoped to
    //                        identity, so its campaign is retired here)
    //   • marketing.yaml  — 10 props, semanticSlug `marketing.campaign`, the
    //                        richest funnel props — the RATIFIED canonical
    // A pod built from several of these templates therefore carries multiple
    // WORKSPACE-scope `campaign` profile rows. Canonical: ONE pod-wide
    // `campaign` kind based on marketing's def (funnel props: campaign-status
    // [planning|active|paused|completed|cancelled], campaign-channel,
    // campaign-goal, campaign-target-audience, campaign-start-date,
    // campaign-end-date, campaign-budget, campaign-lead-count,
    // campaign-conversion-rate, campaign-notes). content-os's campaign folds in
    // as a superset; CRM's is removed.
    //
    // Same shape as the w4 knowledge cleanup (seed → dedupeProfileRows →
    // reconcileEntityScope): seed the canonical pod-scope row, collapse every
    // drifted same-slug workspace row onto it, then align entity scope. All
    // three are idempotent and dry-run-first; deactivation of the drained
    // duplicate rows is gated behind --destructive-tail.

    // (1) Seed the canonical pod-wide `campaign` kind. slug is `campaign` — the
    // shared slug EVERY template uses (marketing carries it plus a
    // semanticSlug) — so the dedupe below can collapse the drifted rows onto
    // it; the marketing semantic identity is recorded in uiHints.semanticSlug.
    // Create-if-missing (an existing system `campaign` row is left untouched).
    // The 10 funnel property_defs are NOT seeded here — SeedKindProfileOp seeds
    // only the profile row; property_defs arrive via template instantiation and
    // are repointed onto this canonical row by the dedupe.
    {
      op: "seedKindProfile",
      opKey: "w4.seed.campaign",
      slug: "campaign",
      displayName: "Campaign",
      entityScope: "pod",
      uiHints: {
        icon: "megaphone",
        color: "#EC4899",
        description:
          "A marketing campaign — email, social, event, content, or partnership",
        semanticSlug: "marketing.campaign",
      },
    },

    // (2) Collapse the drifted workspace-scope `campaign` rows (content-os,
    // crm, marketing) into the seeded pod-scope system row. canonical:'system'
    // makes resolveDedupTarget prefer the seeded system row; every other active
    // same-slug row's entities / entity_facets / property_defs /
    // profile_properties / views repoint onto it (each collision-skipped).
    // Idempotent; drained rows are deactivated only under --destructive-tail.
    {
      op: "dedupeProfileRows",
      opKey: "w4.dedupe.campaign",
      slug: "campaign",
      canonical: "system",
    },

    // (3) Align stored entity scope with the now pod-scope `campaign` profile:
    // an entity repointed in (2) still carries its old workspace_id, so re-null
    // it (pod→NULL only) so the pod-wide lens sees every campaign everywhere.
    // Scoped to `campaign` because the global w4.reconcile-entity-scope op runs
    // EARLIER in the manifest — before this seed exists — so it cannot catch
    // these rows.
    {
      op: "reconcileEntityScope",
      opKey: "w4.reconcile.campaign",
      slug: "campaign",
    },

    // ─── Wave 6: Decision 1 — revert the knowledge-workflow family to KINDS ────
    //
    // The knowledge-workflow family (question/research/decision/knowledge/
    // user_observation) are distinct entities related by EDGES, not co-occurring
    // identity hats — so they are first-class KINDS, not `item` facet-roles. The
    // forward w4/w5 `convertToFacet` ops (now retired to `keep` above) auto-ran
    // on boot (index.ts runs runConversions with dryRun:false) on any pod that
    // booted an earlier manifest, so those pods carry the family as ROLES with
    // real data. Retiring the forward op froze that state (a ledgered opKey never
    // re-runs); moving the data back needs these NEW-opKey `convertToKind` ops.
    //
    // convertToKind flips the profile role→kind AND re-homes its facet-wearing
    // entities off the `item` shell (folding facet props, restoring status/
    // context, soft-deleting the facet). Non-destructive → auto-applies on boot,
    // so converted pods SELF-HEAL to kinds; a fresh pod (already kinds) selects
    // empty and no-ops. `familySlugs` is the whole family so the multi-hat PARK
    // guard is symmetric — an `item` wearing two family facets is left as-is
    // (counted `entitiesParked`), never arbitrarily assigned to one kind.
    //
    // question/research/decision restore their forward statusFrom/
    // contextFromProperty (questionStatus/researchStatus/decisionStatus +
    // projectId) from the facet columns; knowledge/user_observation had neither.
    //
    // POST-MIGRATION: the repoint changes entities.type (item → the kind), so the
    // Typesense `entityType`/`facetSlugs` docs and `entity_vectors.entityType`
    // for the reverted entities are stale — a targeted reindex of the five kinds
    // must follow a real (non-dry) run (W3).
    {
      op: "convertToKind",
      opKey: "w6.revert.question",
      slug: "question",
      fromKindSlug: "item",
      familySlugs: [
        "question",
        "research",
        "decision",
        "knowledge",
        "user_observation",
      ],
      statusInto: "questionStatus",
      contextInto: "projectId",
    },
    {
      op: "convertToKind",
      opKey: "w6.revert.research",
      slug: "research",
      fromKindSlug: "item",
      familySlugs: [
        "question",
        "research",
        "decision",
        "knowledge",
        "user_observation",
      ],
      statusInto: "researchStatus",
      contextInto: "projectId",
    },
    {
      op: "convertToKind",
      opKey: "w6.revert.decision",
      slug: "decision",
      fromKindSlug: "item",
      familySlugs: [
        "question",
        "research",
        "decision",
        "knowledge",
        "user_observation",
      ],
      statusInto: "decisionStatus",
      contextInto: "projectId",
    },
    {
      op: "convertToKind",
      opKey: "w6.revert.knowledge",
      slug: "knowledge",
      fromKindSlug: "item",
      familySlugs: [
        "question",
        "research",
        "decision",
        "knowledge",
        "user_observation",
      ],
    },
    {
      op: "convertToKind",
      opKey: "w6.revert.user_observation",
      slug: "user_observation",
      fromKindSlug: "item",
      familySlugs: [
        "question",
        "research",
        "decision",
        "knowledge",
        "user_observation",
      ],
    },

    // ─── CRM: deal-stage unification ───────────────────────────────────────
    //
    // DEFERRED data cutover — NOT run at deploy, NOT auto-run. The operator
    // applies it explicitly with `run-conversions.ts --apply` (pnpm --filter
    // @synap/database conversions --apply) after the property-def cutover lands.
    // Dry-run by default (counts only); ledgered under
    // `crm.deal-stage.commercial-fold` so a second real run skips it.
    //
    // Existing deals stored their stage in the legacy `dealStage` property; we
    // standardize on `commercialStage`. Fold each legacy value onto the
    // canonical enum, then strip `dealStage`. A `commercialStage` already set to
    // a terminal/proposal value (proposed/negotiating/won/lost) WINS — the
    // coarser folded dealStage never clobbers a good commercialStage. Deals with
    // a dealStage value outside this map are left untouched (source key kept).
    {
      op: "remapPropertyValues",
      opKey: "crm.deal-stage.commercial-fold",
      // TYPED deferral: boot (runConversions with skipDeferred:true) NEVER
      // applies this — it is a data cutover an operator runs deliberately with
      // `run-conversions.ts --apply` after the property-def cutover lands. This
      // replaces the prose-only "deferred" promise the boot path silently broke.
      deferAtBoot: true,
      slug: "deal",
      sourceKey: "dealStage",
      targetKey: "commercialStage",
      valueMap: {
        lead: "draft",
        contacted: "draft",
        qualifying: "draft",
        proposal: "proposed",
        negotiating: "negotiating",
        won: "won",
        lost: "lost",
        inactive: "lost",
      },
      preferTargetValues: ["proposed", "negotiating", "won", "lost"],
    },

    // ─── CRM role collapse: crm-lead / crm-client → the pod-wide lead / client ─
    //
    // `crm-lead` and `crm-client` were WORKSPACE-scoped role profiles baked into
    // the CRM / business-developer workspace. The template and the app now read
    // foundation's pod-wide shared roles `lead` / `client` (`scope: shared`,
    // workspace_id NULL) — which is exactly what makes the CRM → Operations
    // handoff possible, since both workspaces read the SAME role row.
    //
    // Live pods still carry `entity_facets` rows pointing at the OLD
    // workspace-scoped profile rows, so a handed-off party resolves against a
    // role nothing reads any more and renders blank. These two ops repoint them.
    //
    // Why `intoScope: "shared"`: the default mergeInto matches its canonical at
    // the SOURCE's own scope+workspace, which can never reach a pod-wide row
    // from a workspace-scoped source. See MergeIntoOp / engine.ts
    // applyMergeIntoCrossScope.
    //
    // What moves and what does NOT: only the facet's `profile_id` pointer. Each
    // facet keeps its own `workspace_id` lens and its per-instance `properties`
    // (handoffStatus / handoffDestination / becameClientAt / lifecycleStage / …),
    // `status` and `context_entity_id` — the relationship's state survives
    // verbatim and simply resolves against the shared role's schema. The old
    // rows' property_defs land as that workspace's OVERLAY on the shared row
    // (never as pod-wide base defs). Deactivation of the drained `crm-lead` /
    // `crm-client` rows is gated behind --destructive-tail, so the legacy
    // profiles are retired only on a deliberate operator run.
    {
      op: "mergeInto",
      opKey: "w7.merge.crm-lead-into-shared-lead",
      fromSlugs: ["crm-lead"],
      intoSlug: "lead",
      intoScope: "shared",
    },
    {
      op: "mergeInto",
      opKey: "w7.merge.crm-client-into-shared-client",
      fromSlugs: ["crm-client"],
      intoSlug: "client",
      intoScope: "shared",
    },

    // ─── CRM: driveLink base property → client facet ──────────────────────────
    //
    // `driveLink` was written by the CRM contact page directly to `person`'s
    // base `entities.properties` — no property_def, ungoverned. It belongs on
    // the `client` role facet (see crm.yaml/foundation.yaml `client.driveLink`).
    // DEFERRED: an operator applies it with `run-conversions.ts --apply` after
    // the property-def cutover lands, same posture as `crm.deal-stage.commercial-fold`.
    {
      op: "moveBasePropertyToFacet",
      opKey: "crm.person.drive-link-to-client-facet",
      deferAtBoot: true,
      slug: "person",
      sourceKey: "driveLink",
      facetSlug: "client",
      targetKey: "driveLink",
    },

    // ─── Wave 8: company / person become pod-wide identity ─────────────────────
    //
    // `company` and `person` are the shared identity of the whole pod: ONE record
    // per real-world company/person, visible from EVERY workspace — auto-appearing
    // on the Ecosystem graph, and lensed onto a CRM only where the entity wears a
    // role facet (lead/client/partner). The templates now declare them
    // `entityScope: pod` (ecosystem/crm/life-os/project-management/agent-fleet),
    // and both profiles are already pod-scope SYSTEM kinds on every pod
    // (ensure-system-profiles.ts lists them in POD_WIDE_SLUGS and backfills
    // `entity_scope = 'pod'` on boot).
    //
    // But existing company/person ENTITY rows still carry a stamped `workspace_id`
    // (created before their kind was pod-wide, or after the global
    // `w4.reconcile-entity-scope` op was already ledgered — a ledgered opKey never
    // re-runs, so that global sweep cannot catch these). Re-null those rows so the
    // pod-wide lens sees the SAME company/person in every workspace. Exactly the
    // campaign precedent above (`w4.reconcile.campaign`): a slug-scoped reconcile
    // added because the global one ran earlier and could not reach these rows.
    //
    // Fresh unique opKeys so they run once on the next boot; scoped to the slug so
    // they only touch entities on the pod-scope company/person profiles. Pod→NULL
    // only (advisory severity → auto-applies on boot), idempotent (a second run
    // finds no pod-scope company/person entity with a non-null workspace_id), and
    // NON-DESTRUCTIVE (no profile-row deactivation, no data deleted). No schema
    // migration — the `entity_scope` column already exists.
    {
      op: "reconcileEntityScope",
      opKey: "w8.reconcile.company",
      slug: "company",
    },
    {
      op: "reconcileEntityScope",
      opKey: "w8.reconcile.person",
      slug: "person",
    },

    // ─── Wave 10: `note` is a protected primary kind (the fold is cancelled) ────
    //
    // Founder decision 2026-09-14 (reverses D2 — see the retired
    // w3c.merge.note-capture-into-item above): `note` is a first-class kind.
    // 2026-09-15 (founder): `item` ALSO remains a kind — "item should still
    // exist" — so the item+capture fold into `note` planned here is CANCELLED
    // (op (2) below is now a keep). What survives from this wave is op (1): the
    // protection stamp. Mistyped items (a person captured as an item, agent
    // lessons) are NOT re-typed anywhere — re-typing is a separate per-entity,
    // human-approved proposal. Never auto re-type in a conversion.

    // (1) Record `note` as a protected primary kind: ui_hints.protected = true so
    // hygiene/retire UX refuses to demote it again. Not destructive → auto-applies
    // at boot.
    {
      op: "declareKind",
      opKey: "w10.declare.note",
      slug: "note",
      protected: true,
    },

    // (2) CANCELLED 2026-09-15 (founder): `item` remains a kind, so the fold
    // into `note` is off. The op body is flipped to a `keep` in place (same
    // opKey — append-only discipline). This op is PENDING on the live pod and
    // was never applied, so there is no data to undo; it no longer appears in
    // /status/release pending and no operator run can fold item/capture.
    //
    // The 2026-09-14 rationale below is retained for the record.
    //
    // (was) Fold item + capture into note. SAME-SCOPE on purpose: on the live pod
    // all three rows are `scope=system` with the SAME workspace stamp, which is
    // exactly the same-scope pairing predicate (k.scope = src.scope AND
    // k.workspace_id IS NOT DISTINCT FROM src.workspace_id). A source row with no
    // such canonical and live data is REFUSED (stranding refusal), never ledgered.
    // Repoints entities (profile_id + type='note'), property defs/links
    // (collision-skipped) and views.scope_profile_ids; entity_facets are NOT
    // touched (a facet's profile is its role, not its kind).
    //
    // POST-MIGRATION (no longer reachable): entities.type would have changed
    // item→note, so the Typesense `entityType` docs and `entity_vectors.entity_type`
    // of folded entities would have been stale until reindexed (same gap as w6).
    {
      op: "keep",
      opKey: "w10.merge.item-capture-into-note",
      slug: "item",
      note: "RETIRED 2026-09-15 (founder): item remains a kind; the fold into note is cancelled.",
    },

    // No reconcileEntityScope: note is pod-scope and notes keep their home workspace; capture had no live entities (2026-09-14).

    // ─── W2b (2026-09-25): shared data stays shared — the ROLE principle ────
    // One role per name, pod-wide. The facet write door now stores a
    // shared/system role's facet pod-wide (storedFacetWorkspaceId); this
    // re-nulls the lens of facets written before it, so a client hat worn in
    // CRM is visible from Operations. Collision-safe (one row per (entity,
    // role, ctx) group, earliest wins; the rest parked + counted, never
    // deleted). DEFERRED AT BOOT: pod data moves only on a deliberate operator
    // run — dry run first:
    //   tsx src/scripts/run-conversions.ts --only w2b.reconcile-facet-scope.shared-roles
    //   tsx src/scripts/run-conversions.ts --apply --only w2b.reconcile-facet-scope.shared-roles
    // The one live role TWIN: CRM's workspace-scoped `partner` (13006be5…)
    // beside the shared `partner` (7c7679b7…, granted Foundation + Ecosystem).
    // Collapse it onto the shared row: facets repointed (collision-skipped),
    // CRM base defs land as CRM overlays, the twin deactivated (destructive
    // tail). MUST precede the facet re-null below so the repointed CRM facets
    // are re-lensed pod-wide in the same operator pass. DEFERRED AT BOOT:
    //   tsx src/scripts/run-conversions.ts --only w2b.merge.partner-twin-into-shared
    //   tsx src/scripts/run-conversions.ts --apply --destructive-tail --only w2b.merge.partner-twin-into-shared,w2b.reconcile-facet-scope.shared-roles
    {
      op: "mergeInto",
      opKey: "w2b.merge.partner-twin-into-shared",
      fromSlugs: ["partner"],
      intoSlug: "partner",
      intoScope: "shared",
      deferAtBoot: true,
    },
    {
      op: "reconcileFacetScope",
      opKey: "w2b.reconcile-facet-scope.shared-roles",
      deferAtBoot: true,
    },

    // W2b placement clean-up — PER KIND, never unscoped. Decided model
    // (FX-B1): pod-scope kinds are pod-wide — every create door now files a
    // NEW row of a pod-scope kind pod-wide (acceptEntityCreatePlacement). The
    // EXISTING stamped knowledge/notes/tasks/decisions are not re-nulled by
    // this manifest yet: that is a separate, per-kind founder call (volume:
    // Builder knowledge ≥396), not an oversight. Identity kinds first: the w8 person/company
    // re-nulls are ledgered, but the session-stamp rung re-stamped them until
    // the W2b ladder fix (live GET 2026-09-25: person 22 stamped — CRM 13,
    // Builder 7, Pod Admin 2; company 13 — CRM 7, Builder 6). DEFERRED AT BOOT:
    //   tsx src/scripts/run-conversions.ts --only w2b.reconcile.person,w2b.reconcile.company
    //   tsx src/scripts/run-conversions.ts --apply --only w2b.reconcile.person,w2b.reconcile.company
    {
      op: "reconcileEntityScope",
      opKey: "w2b.reconcile.person",
      slug: "person",
      deferAtBoot: true,
    },
    {
      op: "reconcileEntityScope",
      opKey: "w2b.reconcile.company",
      slug: "company",
      deferAtBoot: true,
    },
    // A template's own untouched seeds of a pod-wide kind (the Business Model
    // space's nine questions) were filed IN the space by the installer. They
    // move pod-wide, filed for that space, at boot; no one is asked. The
    // deferred op below still asks about any a person made or edited.
    {
      op: "reconcileEntityScope" as const,
      opKey: "seed.reconcile-scope.question",
      slug: "question",
      seedsOnly: true,
    },
    // W4b — the remaining pod-scope kinds W2b measured stamped (live GET
    // 2026-09-25: question 18 — Foundation 9, Builder 7, Research 2; bookmark 5;
    // document 4; file 2; event 1). Same shape: slug-scoped, DEFERRED,
    // operator-run (runbook scratch-W4b-pod-runbook-2026-09-25 step d). NEVER
    // knowledge / note / task / decision / finding / research — those are
    // deliberately homed in a lens (the guard in
    // reconcile-facet-scope.pglite.test.ts refuses them). NOT `item` either:
    // the w10 note/item fold keeps item entities on their home workspace
    // (pinned by note-fold.pglite.test.ts) — re-homing items is a founder call.
    ...(["question", "bookmark", "document", "file", "event"] as const).map(
      (slug) => ({
        op: "reconcileEntityScope" as const,
        opKey: `w2b.reconcile.${slug}`,
        slug,
        deferAtBoot: true,
      })
    ),

    // ─── W11 (2026-10-05): Content × Brand — ONE post kind, ONE template kind ──
    //
    // Plan "Content × Brand" W3 (founder D2, D6, D12). The workspace templates
    // now declare `post` (content-os.yaml) and `brand-template`
    // (brand-library.yaml) as `scope: shared`, and Social / Content Studio
    // RE-DECLARE them instead of owning the `social-post` / `content-template`
    // twins. Template reconcile is ADD-ONLY, so the twins and their data stay on
    // live pods until these ops fold them. All DEFERRED AT BOOT — pod data moves
    // only on a deliberate operator run, after the reconcile has promoted
    // `post` / `brand-template` to shared (a cross-scope merge REFUSES when the
    // shared canonical is missing but source rows exist — and every key move
    // ahead of a merge carries `requiresCanonical`, so it refuses the same way
    // BEFORE writing: no social-post row is ever left holding post's keys while
    // the merge cannot land). Dry run first:
    //   tsx src/scripts/run-conversions.ts --only w11.post.social-platform-to-account,w11.post.social-scheduled-to-publish-date,w11.post.social-status-aside,w11.post.social-status-fold,w11.merge.social-post-into-post
    //   …then --apply --destructive-tail with the same --only list.
    //
    // ORDER IS LOAD-BEARING (pinned by w11-content-fold.pglite.test.ts). A
    // `remapPropertyValues` needs sourceKey ≠ targetKey and strips the source of
    // MAPPED rows only, so the status fold is two steps: move `post-status` aside
    // into `publish-outcome`, then map the three LIFECYCLE values back into the
    // post vocabulary. `failed` is deliberately unmapped (D12: a publish OUTCOME,
    // not a lifecycle stage), so it stays exactly where step 3 put it —
    // `publish-outcome = "failed"` — with no lifecycle status claimed for it.
    //
    // (1) social-post's `post-platform` is an entity link to a `platform`
    // account; post's `post-platform` is a network LABEL (string select). Same
    // slug, different meaning — move the link to post's `post-account` BEFORE the
    // merge so it can never land in the label field.
    {
      op: "renamePropertyKey",
      opKey: "w11.post.social-platform-to-account",
      deferAtBoot: true,
      requiresCanonical: { slug: "post", scope: "shared" },
      slug: "social-post",
      sourceKey: "post-platform",
      targetKey: "post-account",
      onConflict: "keepTarget",
    },
    // (2) social-post's planned slot is post's `publish-date`.
    {
      op: "renamePropertyKey",
      opKey: "w11.post.social-scheduled-to-publish-date",
      deferAtBoot: true,
      requiresCanonical: { slug: "post", scope: "shared" },
      slug: "social-post",
      sourceKey: "scheduled-at",
      targetKey: "publish-date",
      onConflict: "keepTarget",
    },
    // (3) status aside → publish-outcome (every value, verbatim).
    {
      op: "renamePropertyKey",
      opKey: "w11.post.social-status-aside",
      deferAtBoot: true,
      requiresCanonical: { slug: "post", scope: "shared" },
      slug: "social-post",
      sourceKey: "post-status",
      targetKey: "publish-outcome",
      onConflict: "keepTarget",
    },
    // (4) lifecycle values back onto post's `post-status` vocabulary. Unmapped
    // `failed` keeps `publish-outcome = "failed"`.
    {
      op: "remapPropertyValues",
      opKey: "w11.post.social-status-fold",
      deferAtBoot: true,
      requiresCanonical: { slug: "post", scope: "shared" },
      slug: "social-post",
      sourceKey: "publish-outcome",
      targetKey: "post-status",
      valueMap: {
        draft: "In Draft",
        scheduled: "Scheduled",
        published: "Published",
      },
    },
    // (5) Fold the twin onto the ONE pod-wide `post`. Entities + views repoint;
    // social-post's extra defs (post-content, post-notes, published-at) land as
    // the Social workspace's OVERLAYS on the shared row; colliding defs
    // (post-status, post-platform, post-url) are skipped. Drained row retired
    // under --destructive-tail.
    {
      op: "mergeInto",
      opKey: "w11.merge.social-post-into-post",
      deferAtBoot: true,
      fromSlugs: ["social-post"],
      intoSlug: "post",
      intoScope: "shared",
    },

    // D6 — `content-template` folds into the shared `brand-template`. Its
    // `template-kind` (hyperframes/remotion/hybrid = a video ENGINE) collides
    // with brand-template's `template-kind` (artboard/deck/…/video = an OUTPUT
    // kind), so: set it aside BEFORE the merge, merge, then map every engine
    // value to the output kind `video`. Same two-step reason as the status fold.
    // `aspect-ratio` has no brand-template twin and lands as a Content Studio
    // overlay. Verified 2026-10-05: no content-template entities on the
    // antoinesrvt (profile absent) or thearch (0 rows) pods.
    {
      op: "renamePropertyKey",
      opKey: "w11.content.template-kind-aside",
      deferAtBoot: true,
      requiresCanonical: { slug: "brand-template", scope: "shared" },
      slug: "content-template",
      sourceKey: "template-kind",
      targetKey: "template-engine",
      onConflict: "keepTarget",
    },
    {
      op: "mergeInto",
      opKey: "w11.merge.content-template-into-brand-template",
      deferAtBoot: true,
      fromSlugs: ["content-template"],
      intoSlug: "brand-template",
      intoScope: "shared",
    },
    {
      op: "remapPropertyValues",
      opKey: "w11.content.template-engine-to-kind",
      deferAtBoot: true,
      slug: "brand-template",
      sourceKey: "template-engine",
      targetKey: "template-kind",
      valueMap: { hyperframes: "video", remotion: "video", hybrid: "video" },
    },
    // NOT here: retiring content-composition's `remotion-composition` def and
    // the `remotion` / `hybrid` render-engine options. No ConversionOp retires a
    // property_def or an enum option (reconcile only ADDS them), so live pods
    // keep both until the governed retire-field door
    // (`synap_retire_field` → proposePropertyDefRetire) is used per pod.

    // ─── Schema convergence D5: relation types defined more than once ──────
    //
    // 22 default slugs carried 15 rows each on the founder pod: the pod-wide
    // base row plus 14 workspace copies from the per-workspace seeder that
    // predates the 0118 base layer, and the template reconciler's entityLinks
    // step kept minting bare copies (fixed in the same change). Collapse every
    // copy that says nothing the base does not; customizations stay. Destructive
    // (deletes the drained copies) ⇒ boot defers it; an operator applies it with
    // `--apply --only d5.dedupe.relation-defs --destructive-tail` after a dry run.
    {
      op: "dedupeRelationDefs",
      opKey: "d5.dedupe.relation-defs",
    },

    // ─── Work model wave 0: "pipeline" names only the view ─────────────────────
    //
    // The catalog renamed content-composition's free-text `pipeline-ref` to
    // `recipe-ref` (content-os + content-studio, 2026-10-11): a pipeline is now
    // the computed view over a kind's lifecycle, never a stored field or kind.
    // Value carried verbatim. DEFERRED: run it only after the content template
    // re-apply has added the `recipe-ref` def, or the moved value has no def.
    // NOT expressible here (see the wave-0 report): renaming content-studio's
    // stored `content-pipeline` KIND to `production-recipe` — a same-scope
    // mergeInto needs the canonical row, which nothing creates on a pod since
    // content-studio is superseded, so it would halt every later run.
    {
      op: "renamePropertyKey",
      opKey: "w12.content.pipeline-ref-to-recipe-ref",
      deferAtBoot: true,
      slug: "content-composition",
      sourceKey: "pipeline-ref",
      targetKey: "recipe-ref",
      onConflict: "keepTarget",
    },

    // ─── Work model wave 0: a deal has ONE lifecycle, `commercialStage` ───────
    //
    // `crm.deal-stage.commercial-fold` (above) folds the CRM's legacy
    // `dealStage`. This folds the third fork: the SYSTEM seed's `stage`
    // (lead/qualified/proposal/negotiation/closed-won/closed-lost), now unlinked
    // from `deal` (ensure-system-profiles RETIRED_PROFILE_PROPERTIES). Same
    // posture: a terminal/proposal commercialStage already set wins; an
    // unmapped value keeps its key for a manual call; operator-run.
    {
      op: "remapPropertyValues",
      opKey: "w12.deal.system-stage-commercial-fold",
      deferAtBoot: true,
      slug: "deal",
      sourceKey: "stage",
      targetKey: "commercialStage",
      valueMap: {
        lead: "draft",
        qualified: "draft",
        proposal: "proposed",
        negotiation: "negotiating",
        "closed-won": "won",
        "closed-lost": "lost",
      },
      preferTargetValues: ["proposed", "negotiating", "won", "lost"],
    },

    // ─── Work model wave 0: a state is never a role ───────────────────────────
    //
    // The `churned` role duplicated `clientStatus: churned` (catalog retired it
    // 2026-10-11). Each live churned facet sets `churned` on the client facet
    // the entity wears, else its partner facet; a churned party wearing
    // neither gets a client facet at `churned` (an ended relationship was a
    // client relationship — the catalog's own `churned` description). Its
    // churnedDate / churnReason / notes move along, never clobbering. The
    // drained `churned` rows retire only under --destructive-tail.
    {
      op: "foldRoleIntoStatus",
      opKey: "w12.role.churned-into-status",
      deferAtBoot: true,
      slug: "churned",
      targets: [
        { role: "client", statusKey: "clientStatus", value: "churned" },
        { role: "partner", statusKey: "partnerStatus", value: "churned" },
      ],
      propertyMapping: {
        churnedDate: "churnedDate",
        churnReason: "churnReason",
        notes: "notes",
      },
      whenNoTarget: "attachFirst",
    },

    // ─── Work model wave 0: a lead has ONE lifecycle, `leadStage` ─────────────
    //
    // (1) Business Developer's `lifecycleStage` overlay folds onto leadStage.
    // An explicit leadStage wins (any value but the old untouched default
    // `prospect`), exactly as the CRM app's resolveLeadStage reads it. (2) the
    // old base values move onto the qualification vocabulary.
    {
      op: "remapFacetPropertyValues",
      opKey: "w12.lead.lifecycle-stage-fold",
      deferAtBoot: true,
      slug: "lead",
      sourceKey: "lifecycleStage",
      targetKey: "leadStage",
      valueMap: {
        new: "new",
        researching: "researching",
        outreach: "outreach",
        engaged: "engaged",
        qualified: "qualified",
        nurturing: "nurturing",
        converted: "converted",
        disqualified: "disqualified",
      },
      preferTargetValues: [
        "new",
        "researching",
        "outreach",
        "engaged",
        "qualified",
        "nurturing",
        "converted",
        "disqualified",
        "lost",
      ],
    },
    {
      op: "remapFacetPropertyValues",
      opKey: "w12.lead.legacy-stage-values",
      deferAtBoot: true,
      slug: "lead",
      sourceKey: "leadStage",
      targetKey: "leadStage",
      valueMap: { prospect: "new", lost: "disqualified" },
    },

    // ─── Work model wave 0: "pipeline" names only the view (kinds) ────────────
    //
    // content-studio's stored `content-pipeline` kind is `production-recipe` in
    // the catalog; rename the row in place (id kept), then its keys. A pod that
    // somehow already holds a `production-recipe` row beside it is refused
    // (that is a merge), never twinned.
    // ─── Work model L1/L2: lifecycle columns (0319) ───────────────────────────
    // Fill status/status_category from the read projection for every declared
    // lifecycle (derivation only; see ProjectLifecycleColumnsOp).
    {
      op: "projectLifecycleColumns",
      opKey: "w12.lifecycle.project-columns",
    },
    // ─── Status-first wave: facets born without a status, one option list ────
    // After the column fill, so a facet whose mirror holds a value is projected
    // first and only a truly status-less facet gets the initial status.
    {
      op: "fillFacetInitialStatus",
      opKey: "sf1.lifecycle.fill-facet-initial-status",
    },
    {
      op: "dropStaleLifecycleLists",
      opKey: "sf1.lifecycle.drop-stale-option-lists",
    },

    {
      op: "renameProfile",
      opKey: "w12.content.pipeline-kind-to-production-recipe",
      deferAtBoot: true,
      slug: "content-pipeline",
      toSlug: "production-recipe",
      displayName: "Production recipe",
    },
    {
      op: "renamePropertyKey",
      opKey: "w12.content.recipe-key.pipeline-kind",
      deferAtBoot: true,
      slug: "production-recipe",
      sourceKey: "pipeline-kind",
      targetKey: "recipe-kind",
      onConflict: "keepTarget",
    },
    {
      op: "renamePropertyKey",
      opKey: "w12.content.recipe-key.pipeline-platform",
      deferAtBoot: true,
      slug: "production-recipe",
      sourceKey: "pipeline-platform",
      targetKey: "recipe-platform",
      onConflict: "keepTarget",
    },
    {
      op: "renamePropertyKey",
      opKey: "w12.content.recipe-key.pipeline-mode",
      deferAtBoot: true,
      slug: "production-recipe",
      sourceKey: "pipeline-mode",
      targetKey: "recipe-mode",
      onConflict: "keepTarget",
    },
    {
      op: "renamePropertyKey",
      opKey: "w12.content.recipe-key.pipeline-script",
      deferAtBoot: true,
      slug: "production-recipe",
      sourceKey: "pipeline-script",
      targetKey: "recipe-script",
      onConflict: "keepTarget",
    },
    {
      op: "renamePropertyKey",
      opKey: "w12.content.recipe-key.pipeline-stages",
      deferAtBoot: true,
      slug: "production-recipe",
      sourceKey: "pipeline-stages",
      targetKey: "recipe-stages",
      onConflict: "keepTarget",
    },
    // A POD-ONLY CRM kind named `pipeline` ("Named pipelines and their stage
    // configurations for different sales motions") exists on both live pods
    // and in no catalog file. MCP reads saw 0 entities on either pod, but a
    // scoped read is not proof, so it is RENAMED (safe whether empty or not)
    // rather than retired: `sales-motion` is what it describes.
    {
      op: "renameProfile",
      opKey: "w12.crm.pipeline-kind-to-sales-motion",
      deferAtBoot: true,
      slug: "pipeline",
      toSlug: "sales-motion",
      displayName: "Sales motion",
    },

    // ─── D7 (founder 10-12): booking-made draft deals become leads (W15) ──────
    //
    // Before W15 a Cal.com booking created `deal` "Intro call — {name}" at
    // `dealStage: lead` (shape A) or `commercialStage: draft` (shape B), with
    // `source: cal.com` + `calBookingUid`, the person and company
    // `linked_to_deal` to it. Now a booking makes the person a lead at
    // `engaged`. Untouched booking deals only; an edited deal is kept and
    // counted for a person to decide. The deal is archived only on the
    // destructive tail. Operator-run.
    {
      op: "foldBookingDealIntoLead",
      opKey: "w12.calcom.booking-deal-into-lead",
      deferAtBoot: true,
      slug: "deal",
      source: "cal.com",
      untouched: {
        keys: [
          "commercialStage",
          "dealStage",
          "stage",
          "source",
          "calBookingUid",
        ],
        status: { commercialStage: "draft", dealStage: "lead", stage: "lead" },
      },
      lead: {
        personSlug: "person",
        role: "lead",
        statusKey: "leadStage",
        status: "engaged",
      },
      companySlug: "company",
      eventSlug: "event",
      relations: {
        dealLink: "linked_to_deal",
        attendedBy: "attended_by",
        worksAt: "works_at",
      },
    },

    // ─── Object-first homes H0 (founder 10-13): the dev lifecycles ────────────
    //
    // builder-workspace declares `featureStatus` / `storyStatus` as the
    // feature's and story's ONE lifecycle, keeping the keys live pods already
    // hold. Older features and stories were written with a stray, undeclared
    // `status` key instead (todo / building / shipped / stable / …), so a home
    // counting by lifecycle sees them as having no status. Fold it onto the
    // lifecycle property; a lifecycle value already set wins (the stray key is
    // then just stripped). Unmapped values keep their key. Operator-run.
    {
      op: "remapPropertyValues",
      opKey: "h0.devplane-feature.status-into-lifecycle",
      deferAtBoot: true,
      slug: "devplane_feature",
      sourceKey: "status",
      targetKey: "featureStatus",
      valueMap: {
        todo: "backlog",
        exploring: "backlog",
        building: "in_progress",
        "in-progress": "in_progress",
        shipped: "done",
        stable: "done",
        done: "done",
      },
      preferTargetValues: [
        "backlog",
        "spec",
        "in_progress",
        "in_review",
        "done",
        "cancelled",
      ],
    },
    {
      op: "remapPropertyValues",
      opKey: "h0.devplane-story.status-into-lifecycle",
      deferAtBoot: true,
      slug: "devplane_story",
      sourceKey: "status",
      targetKey: "storyStatus",
      valueMap: {
        "not-started": "backlog",
        exploring: "backlog",
        building: "in-progress",
        shipped: "done",
        done: "done",
      },
      preferTargetValues: [
        "backlog",
        "ready",
        "in-progress",
        "done",
        "dropped",
      ],
    },
    // Story `in-review` left the lifecycle (the feature carries the review):
    // a story there is "In feature" (`in-progress`). remapPropertyValues needs
    // sourceKey ≠ targetKey, so the in-place remap is two steps through an
    // aside key — and each step touches ONLY rows whose value it maps, so no
    // other story is moved aside (unlike a renamePropertyKey of the whole key).
    // (1) in-review stories: storyStatus → aside, as in-progress.
    {
      op: "remapPropertyValues",
      opKey: "h0.devplane-story.in-review-aside",
      deferAtBoot: true,
      slug: "devplane_story",
      sourceKey: "storyStatus",
      targetKey: "storyStatus-h0-in-review",
      valueMap: { "in-review": "in-progress" },
    },
    // (2) back onto storyStatus (only the rows step 1 wrote).
    {
      op: "remapPropertyValues",
      opKey: "h0.devplane-story.in-review-into-lifecycle",
      deferAtBoot: true,
      slug: "devplane_story",
      sourceKey: "storyStatus-h0-in-review",
      targetKey: "storyStatus",
      valueMap: { "in-progress": "in-progress" },
    },
    // The legacy VALUES of the dev lifecycle properties (homes A5): the old
    // `ensureDevplaneProfiles` declared featureStatus `planned | in-progress |
    // done | error` (default `planned`) and seeded stories at `planned` — keys
    // no declared lifecycle knows, so a board counts those rows "unclassified".
    // Mapping, by meaning:
    //   feature planned     → backlog      (Idea: not started)
    //   feature in-progress → in_progress  (Building: the same state, the
    //                                       declared spelling)
    //   feature error       → in_progress  (Building: a build that broke is
    //                                       unfinished work someone picks up —
    //                                       not Review, nothing awaits approval;
    //                                       not Dropped, that is a person's call)
    //   story   planned     → backlog      (Draft)
    // ONE in-place op per property (sourceKey === targetKey), so each fold is
    // ONE transaction: there is no step boundary a halted or `--only` run can
    // stop at, leaving rows parked on an aside key with no status (final
    // review #18). Touches ONLY the rows whose value it maps.
    {
      op: "remapPropertyValues",
      opKey: "h0.devplane-feature.legacy-values",
      deferAtBoot: true,
      slug: "devplane_feature",
      sourceKey: "featureStatus",
      targetKey: "featureStatus",
      valueMap: {
        planned: "backlog",
        "in-progress": "in_progress",
        error: "in_progress",
      },
    },
    {
      op: "remapPropertyValues",
      opKey: "h0.devplane-story.planned",
      deferAtBoot: true,
      slug: "devplane_story",
      sourceKey: "storyStatus",
      targetKey: "storyStatus",
      valueMap: { planned: "backlog" },
    },
    // Homes X2 (live 10-13: 15 decisions carry `status: "accepted"` and no
    // `decisionStatus`). decision's ONE lifecycle is `decisionStatus`
    // (proposed · accepted · superseded · rejected); the stray `status` key is
    // the retired TASK-enum fossil (RETIRED_PROFILE_PROPERTIES). Fold the
    // values that ARE decision states onto the lifecycle; a decisionStatus
    // already set wins (the stray key is then stripped). The TASK values
    // (todo / in-progress / shipped-uncommitted / active) say nothing about a
    // decision, so they are left unmapped (kept) — a founder data task, never
    // a guess. Operator-run.
    {
      op: "remapPropertyValues",
      opKey: "x2.decision.status-into-lifecycle",
      deferAtBoot: true,
      slug: "decision",
      sourceKey: "status",
      targetKey: "decisionStatus",
      valueMap: {
        proposed: "proposed",
        accepted: "accepted",
        superseded: "superseded",
        rejected: "rejected",
      },
      preferTargetValues: ["proposed", "accepted", "superseded", "rejected"],
    },
    // Status-flow W5: question's ONE lifecycle is `questionStatus` (open ·
    // exploring · answered · abandoned, ensure-system-lifecycles.ts). Life OS
    // gave the same kind a second select, `status` (open · exploring ·
    // answered): the same states under another key. Fold every lifecycle
    // state onto the lifecycle (x2's full coverage); a questionStatus already set
    // wins (the twin key is then stripped); an unmapped value keeps its key.
    // Operator-run.
    {
      op: "remapPropertyValues",
      opKey: "w5.question.status-into-lifecycle",
      deferAtBoot: true,
      slug: "question",
      sourceKey: "status",
      targetKey: "questionStatus",
      valueMap: {
        open: "open",
        exploring: "exploring",
        answered: "answered",
        abandoned: "abandoned",
      },
      preferTargetValues: ["open", "exploring", "answered", "abandoned"],
    },
    // Content OS, decision b5c3f2f2 (founder, 4 Nov 2026): an idea is its own
    // kind (decision B, review 22fec5ee), so the posts still at Idea become
    // ideas, keeping their id, words, pillar, stage and tags. A post that is
    // already planned (a publish date, a series or a campaign) stays a post:
    // on 4 Nov that kept 6 of 31 and moved 25. The rest of a moved post's
    // fields (hook, format, platform, goal) is kept in
    // system_data.convertedFrom. Operator-run, after the Content OS template
    // that declares `idea` is applied.
    {
      op: "rekindByStatus",
      opKey: "content-os.post-at-idea-into-idea",
      deferAtBoot: true,
      slug: "post",
      toSlug: "idea",
      status: { key: "post-status", value: "Idea" },
      targetStatus: { key: "idea-status", value: "New" },
      propertyMapping: {
        title: "title",
        content: "content",
        "post-pillar": "idea-pillar",
        "post-stage": "idea-stage",
        "post-tags": "idea-tags",
      },
      skipWhenSet: ["publish-date", "post-series", "post-campaign"],
    },
    // Plan b38e5e64 decision 5 (founder, 7 Nov 2026: "Convert first, then
    // land"): Builder now ships the pod-wide problem-report kind `finding`, so
    // research-base's own `finding` (a validated fact: claim, confidence,
    // validated · provisional · retracted) becomes `research-finding`. Only the
    // rows research-base installed move (`fromTemplate`); the problem findings
    // keep their slug. NOT deferAtBoot, on purpose: the catalog commit that
    // declares `research-finding` lands after this, and the boot reconcile
    // would create an empty `research-finding` beside the old row if the
    // rename waited for an operator. It is a noop on a pod with no research-base
    // space, and rows keep their ids (property defs, views, links follow).
    {
      op: "renameProfile",
      opKey: "research.finding-kind-to-research-finding",
      slug: "finding",
      toSlug: "research-finding",
      fromTemplate: "research-base",
    },

    // ─── Snippet: `devplane_prompt_snippet` folds into the pod-wide `snippet` ───
    //
    // The DevPlane-only prompt snippet is retired from `ensureDevplaneProfiles`.
    // Read on the one real pod (2026-11-09): ONE entity, `snippetCategory:
    // workflow`, a `snippetDescription`, no body, no `isExecutable`/`linkedApp`.
    //   - snippetBody -> body, then snippetDescription -> body as the FIRST
    //     paragraph (`prependSource`: nothing discarded, never doubled).
    //   - Known losses: `snippetCategory` has no field on `snippet` (every value
    //     becomes `use: prompt`); `isExecutable` / `linkedApp` have no field and
    //     stay only in the entity JSON. {{var}} / @{arg:x} bodies are not
    //     rewritten (no `variables` can be derived).
    //   - The merge repoints the entities; the scope reconcile makes the
    //     workspace-stamped rows pod-wide like the kind.
    // Operator-run (`deferAtBoot`), after the boot that seeds `snippet`; each
    // step refuses until that canonical exists (`requiresCanonical`).
    {
      op: "renamePropertyKey",
      opKey: "snippet.devplane-prompt-snippet.body",
      deferAtBoot: true,
      requiresCanonical: { slug: "snippet", scope: "system" },
      slug: "devplane_prompt_snippet",
      sourceKey: "snippetBody",
      targetKey: "body",
      onConflict: "keepTarget",
    },
    {
      op: "renamePropertyKey",
      opKey: "snippet.devplane-prompt-snippet.description-into-body",
      deferAtBoot: true,
      requiresCanonical: { slug: "snippet", scope: "system" },
      slug: "devplane_prompt_snippet",
      sourceKey: "snippetDescription",
      targetKey: "body",
      onConflict: "prependSource",
    },
    {
      op: "remapPropertyValues",
      opKey: "snippet.devplane-prompt-snippet.category-into-use",
      deferAtBoot: true,
      requiresCanonical: { slug: "snippet", scope: "system" },
      slug: "devplane_prompt_snippet",
      sourceKey: "snippetCategory",
      targetKey: "use",
      valueMap: {
        deploy: "prompt",
        debug: "prompt",
        test: "prompt",
        audit: "prompt",
        review: "prompt",
        workflow: "prompt",
        custom: "prompt",
      },
    },
    {
      op: "mergeInto",
      opKey: "snippet.merge.devplane-prompt-snippet-into-snippet",
      deferAtBoot: true,
      fromSlugs: ["devplane_prompt_snippet"],
      intoSlug: "snippet",
      intoScope: "system",
    },
    {
      op: "reconcileEntityScope",
      opKey: "snippet.reconcile.entity-scope",
      deferAtBoot: true,
      slug: "snippet",
    },

    // ─── Status-first wave: "next step" lives on the WORK only ────────────────
    //
    // Founder, 2026-11-09 (proposal 24df5916): one pair `nextAction` +
    // `nextActionAt` on the lead ROLE and on the deal; person and company lose
    // `nextStep` / `nextFollowUpDate` (the catalog drops those fields). The
    // stored values follow: a person's or company's base next step moves onto
    // its `lead` facet where the facet's own field is empty. The facet's value
    // wins; a different base value is dropped ONLY on the record (the op's
    // `dropped`, the entity's `system_data.droppedByConversion`), never lost.
    // Base `nextAction` / `nextActionAt` (written to the kind by older drafts)
    // move first, so the newer vocabulary fills an empty facet before
    // `nextStep`. A person or company without a lead facet keeps its values
    // (`entitiesSkippedNoFacet`), for a person to decide. Order-safe: while the
    // target field is not declared yet (this release reached the pod before
    // the catalog that adds deal.nextAction), the op waits unledgered and the
    // run goes on; the first boot after the reconcile adds the field applies
    // it (`requireTargetDef`). Runs at boot: nothing is lost and nothing lands
    // outside a declared field.
    {
      op: "moveBasePropertyToFacet",
      opKey: "sf1.crm.next-step.person.nextAction-to-lead",
      requireTargetDef: true,
      slug: "person",
      sourceKey: "nextAction",
      facetSlug: "lead",
      targetKey: "nextAction",
    },
    {
      op: "moveBasePropertyToFacet",
      opKey: "sf1.crm.next-step.person.nextActionAt-to-lead",
      requireTargetDef: true,
      slug: "person",
      sourceKey: "nextActionAt",
      facetSlug: "lead",
      targetKey: "nextActionAt",
    },
    {
      op: "moveBasePropertyToFacet",
      opKey: "sf1.crm.next-step.person.nextStep-to-lead",
      requireTargetDef: true,
      slug: "person",
      sourceKey: "nextStep",
      facetSlug: "lead",
      targetKey: "nextAction",
    },
    {
      op: "moveBasePropertyToFacet",
      opKey: "sf1.crm.next-step.person.nextFollowUpDate-to-lead",
      requireTargetDef: true,
      slug: "person",
      sourceKey: "nextFollowUpDate",
      facetSlug: "lead",
      targetKey: "nextActionAt",
    },
    {
      op: "moveBasePropertyToFacet",
      opKey: "sf1.crm.next-step.company.nextAction-to-lead",
      requireTargetDef: true,
      slug: "company",
      sourceKey: "nextAction",
      facetSlug: "lead",
      targetKey: "nextAction",
    },
    {
      op: "moveBasePropertyToFacet",
      opKey: "sf1.crm.next-step.company.nextActionAt-to-lead",
      requireTargetDef: true,
      slug: "company",
      sourceKey: "nextActionAt",
      facetSlug: "lead",
      targetKey: "nextActionAt",
    },
    {
      op: "moveBasePropertyToFacet",
      opKey: "sf1.crm.next-step.company.nextStep-to-lead",
      requireTargetDef: true,
      slug: "company",
      sourceKey: "nextStep",
      facetSlug: "lead",
      targetKey: "nextAction",
    },
    {
      op: "moveBasePropertyToFacet",
      opKey: "sf1.crm.next-step.company.nextFollowUpDate-to-lead",
      requireTargetDef: true,
      slug: "company",
      sourceKey: "nextFollowUpDate",
      facetSlug: "lead",
      targetKey: "nextActionAt",
    },
    {
      op: "renamePropertyKey",
      opKey: "sf1.crm.next-step.deal.nextStep-to-nextAction",
      requireTargetDef: true,
      slug: "deal",
      sourceKey: "nextStep",
      targetKey: "nextAction",
      onConflict: "keepTarget",
    },
    // ─── Project twins (ticket 8e2c7018, founder approval d95793d1) ───────────
    // The entity rows migration 0151 left behind under each project's id, and
    // entities of the reserved `project` kind: retired once per pod, their
    // relations kept (see RetireProjectTwinsOp).
    {
      op: "retireProjectTwins",
      opKey: "pt1.projects.retire-project-twins",
    },
    // ─── Attached surfaces ──────────────────────────────────────────────────
    // Every legacy per-object UI anchor becomes an `attaches` link; the legacy
    // value stays readable (see FoldAnchorsIntoAttachmentsOp).
    {
      op: "foldAnchorsIntoAttachments",
      opKey: "p3.surfaces.entity-renderer",
      source: "entity-renderer",
    },
    {
      op: "foldAnchorsIntoAttachments",
      opKey: "p3.surfaces.renderer-binding",
      source: "renderer-binding",
    },
    {
      op: "foldAnchorsIntoAttachments",
      opKey: "p3.surfaces.entity-bento",
      source: "entity-bento",
    },
    {
      op: "foldAnchorsIntoAttachments",
      opKey: "p3.surfaces.cell-relation",
      source: "cell-relation",
    },
    // ONE Home store (lane H3, founder 8 Dec 2026, design "Home: one door"):
    // every space's and project's Home into its `detail` slot.
    {
      op: "foldAnchorsIntoAttachments",
      opKey: "h3.surfaces.scope-home",
      source: "scope-home",
    },
    // A website or app start page becomes a link-document Home (founder,
    // 9 Dec 2026): what `scope-home` counted and left.
    {
      op: "foldAnchorsIntoAttachments",
      opKey: "h3.surfaces.scope-home-link",
      source: "scope-home-link",
    },
    // A cell that declares nothing reads nothing (finding e8258461, lane
    // door-security, 17 Dec 2026): the cells written before declare what
    // their source names and what they were seen reading.
    {
      op: "declareCellReads",
      opKey: "d1.surfaces.cell-reads",
    },
  ],
};

// ─── Pure helpers (DB-less, unit-tested) ─────────────────────────────────────

/** Every op's discriminant, for exhaustive iteration/validation. */
export const CONVERSION_OP_TYPES = [
  "declareKind",
  "seedKindProfile",
  "convertToFacet",
  "convertToKind",
  "mergeInto",
  "keep",
  "extractNonEntity",
  "dedupeProfileRows",
  "dedupeRelationDefs",
  "reconcileEntityScope",
  "reconcileFacetScope",
  "remapPropertyValues",
  "moveBasePropertyToFacet",
  "renamePropertyKey",
  "remapFacetPropertyValues",
  "foldRoleIntoStatus",
  "renameProfile",
  "projectLifecycleColumns",
  "fillFacetInitialStatus",
  "dropStaleLifecycleLists",
  "foldBookingDealIntoLead",
  "rekindByStatus",
  "retireProjectTwins",
  "foldAnchorsIntoAttachments",
  "declareCellReads",
] as const satisfies ReadonlyArray<ConversionOp["op"]>;

export type ConversionOpType = (typeof CONVERSION_OP_TYPES)[number];

// Coverage floor: an op added to the `ConversionOp` union but not to
// CONVERSION_OP_TYPES makes this `never` and stops the build (validateManifest
// would otherwise reject the new op as "unknown type" at runtime).
type _OpTypesCoverUnion =
  Exclude<ConversionOp["op"], ConversionOpType> extends never ? true : never;
const _opTypesCoverUnion: _OpTypesCoverUnion = true;
void _opTypesCoverUnion;

/** Collect every opKey in the manifest, in order. */
export function collectOpKeys(manifest: ConversionManifest): string[] {
  return manifest.ops.map((o) => o.opKey);
}

/**
 * Serialise a convertToFacet propertyMapping into the `[[src, tgt], …]` JSON
 * the engine hands to Postgres (`jsonb_array_elements` builds the facet
 * properties from it). Deterministic ordering by source key. Pure — unit-tested.
 */
export function buildPropertyMappingJson(
  mapping: Record<string, string> | undefined
): string {
  if (!mapping) return "[]";
  const pairs = Object.entries(mapping)
    .filter(([src, tgt]) => src.length > 0 && tgt.length > 0)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return JSON.stringify(pairs);
}

/**
 * Serialise a remapPropertyValues `valueMap` into the JSON OBJECT the engine
 * casts to jsonb: `mapObj -> (props->>sourceKey)` supplies the mapped value and
 * `mapObj ? (props->>sourceKey)` gates the UPDATE to mapped-only rows. Empty
 * keys/values dropped; keys sorted for deterministic output. Pure — unit-tested.
 */
export function buildValueMapJson(
  valueMap: Record<string, string> | undefined
): string {
  if (!valueMap) return "{}";
  const entries = Object.entries(valueMap)
    .filter(([src, tgt]) => src.length > 0 && tgt.length > 0)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return JSON.stringify(Object.fromEntries(entries));
}

/**
 * Validate a manifest's structural invariants. Throws `Error` on the first
 * violation with a message naming the offending op. Pure — no DB access.
 *
 * Checks:
 *   - opKeys are present and globally unique
 *   - every op has a known discriminant
 *   - slugs are non-empty where required
 *   - convertToFacet has a targetKindSlug and ≥1 applicableKinds
 *   - mergeInto has ≥1 fromSlugs, an intoSlug, and never merges a slug into
 *     itself — except a cross-scope twin collapse (`intoScope` set)
 */
export function validateManifest(manifest: ConversionManifest): void {
  if (!Number.isInteger(manifest.version) || manifest.version < 1) {
    throw new Error(
      `Conversion manifest: version must be a positive integer (got ${manifest.version})`
    );
  }

  const seen = new Set<string>();
  for (const op of manifest.ops) {
    if (!op.opKey || op.opKey.trim().length === 0) {
      throw new Error(
        `Conversion manifest: op of type '${op.op}' is missing an opKey`
      );
    }
    if (seen.has(op.opKey)) {
      throw new Error(
        `Conversion manifest: duplicate opKey '${op.opKey}' — op keys must be globally unique`
      );
    }
    seen.add(op.opKey);

    if (!(CONVERSION_OP_TYPES as readonly string[]).includes(op.op)) {
      throw new Error(
        `Conversion manifest: op '${op.opKey}' has unknown type '${op.op}'`
      );
    }

    switch (op.op) {
      case "declareKind":
      case "keep":
      case "extractNonEntity":
        requireSlug(op.opKey, op.slug);
        break;
      case "seedKindProfile":
        requireSlug(op.opKey, op.slug);
        if (!op.displayName || op.displayName.trim().length === 0) {
          throw new Error(
            `Conversion manifest: seedKindProfile '${op.opKey}' is missing displayName`
          );
        }
        if (op.entityScope !== "pod" && op.entityScope !== "workspace") {
          throw new Error(
            `Conversion manifest: seedKindProfile '${op.opKey}' has invalid entityScope '${op.entityScope}'`
          );
        }
        break;
      case "convertToFacet":
        requireSlug(op.opKey, op.slug);
        requireSlug(op.opKey, op.targetKindSlug, "targetKindSlug");
        if (op.slug === op.targetKindSlug) {
          throw new Error(
            `Conversion manifest: convertToFacet '${op.opKey}' cannot target its own slug '${op.slug}'`
          );
        }
        if (
          !Array.isArray(op.applicableKinds) ||
          op.applicableKinds.length === 0
        ) {
          throw new Error(
            `Conversion manifest: convertToFacet '${op.opKey}' needs at least one applicableKind`
          );
        }
        break;
      case "convertToKind":
        requireSlug(op.opKey, op.slug);
        requireSlug(op.opKey, op.fromKindSlug, "fromKindSlug");
        if (op.slug === op.fromKindSlug) {
          throw new Error(
            `Conversion manifest: convertToKind '${op.opKey}' cannot promote from its own slug '${op.slug}'`
          );
        }
        if (!Array.isArray(op.familySlugs) || op.familySlugs.length === 0) {
          throw new Error(
            `Conversion manifest: convertToKind '${op.opKey}' needs a non-empty familySlugs (the park-guard set)`
          );
        }
        break;
      case "mergeInto":
        requireSlug(op.opKey, op.intoSlug, "intoSlug");
        if (!Array.isArray(op.fromSlugs) || op.fromSlugs.length === 0) {
          throw new Error(
            `Conversion manifest: mergeInto '${op.opKey}' needs at least one fromSlug`
          );
        }
        for (const from of op.fromSlugs) {
          requireSlug(op.opKey, from, "fromSlug");
          // A CROSS-SCOPE merge may name its own slug: that is the TWIN
          // collapse (a workspace-scoped `partner` row folding onto the ONE
          // pod-wide `partner`). The engine resolves the canonical by scope and
          // only ever moves rows `slug = from AND id <> canonical`, so it can
          // never merge the canonical into itself. Same-scope stays refused.
          if (from === op.intoSlug && op.intoScope === undefined) {
            throw new Error(
              `Conversion manifest: mergeInto '${op.opKey}' cannot merge slug '${from}' into itself`
            );
          }
        }
        if (
          op.intoScope !== undefined &&
          !(MERGE_INTO_SCOPES as readonly string[]).includes(op.intoScope)
        ) {
          throw new Error(
            `Conversion manifest: mergeInto '${op.opKey}' has invalid intoScope '${op.intoScope}' (supported: ${MERGE_INTO_SCOPES.join(", ")})`
          );
        }
        break;
      case "dedupeProfileRows":
        requireSlug(op.opKey, op.slug);
        if (
          op.canonical !== undefined &&
          op.canonical !== "system" &&
          op.canonical !== "earliest"
        ) {
          throw new Error(
            `Conversion manifest: dedupeProfileRows '${op.opKey}' has invalid canonical '${op.canonical}'`
          );
        }
        break;
      case "dedupeRelationDefs":
      case "reconcileEntityScope":
      case "reconcileFacetScope":
        // slug is OPTIONAL (omitted = all pod-scope kinds / shared roles);
        // when present it must be non-empty.
        if (op.slug !== undefined) requireSlug(op.opKey, op.slug);
        break;
      case "remapPropertyValues":
        requireSlug(op.opKey, op.slug);
        requireSlug(op.opKey, op.sourceKey, "sourceKey");
        requireSlug(op.opKey, op.targetKey, "targetKey");
        if (op.sourceKey === op.targetKey) {
          // In place: one UPDATE rewrites the key's own value. Safe only when a
          // re-run is a no-op — no mapped value is itself a source value (a
          // chain a→b, b→c would move b again on every run) — and nothing can
          // be "preferred" (source and target are the same value).
          const chained = Object.values(op.valueMap ?? {}).filter(
            (v) => v in (op.valueMap ?? {})
          );
          if (chained.length > 0 || (op.preferTargetValues ?? []).length > 0) {
            throw new Error(
              `Conversion manifest: remapPropertyValues '${op.opKey}' in place (sourceKey = targetKey '${op.sourceKey}') must be idempotent: no mapped value may be a source value (${chained.join(", ") || "none"}) and preferTargetValues must be empty`
            );
          }
        }
        if (
          !op.valueMap ||
          typeof op.valueMap !== "object" ||
          Object.keys(op.valueMap).length === 0
        ) {
          throw new Error(
            `Conversion manifest: remapPropertyValues '${op.opKey}' needs a non-empty valueMap`
          );
        }
        validateCanonicalPrecondition(op.opKey, op.requiresCanonical);
        break;
      case "moveBasePropertyToFacet":
        requireSlug(op.opKey, op.slug);
        requireSlug(op.opKey, op.sourceKey, "sourceKey");
        requireSlug(op.opKey, op.facetSlug, "facetSlug");
        break;
      case "renamePropertyKey":
        requireSlug(op.opKey, op.slug);
        requireSlug(op.opKey, op.sourceKey, "sourceKey");
        requireSlug(op.opKey, op.targetKey, "targetKey");
        if (op.sourceKey === op.targetKey) {
          throw new Error(
            `Conversion manifest: renamePropertyKey '${op.opKey}' sourceKey and targetKey must differ (both '${op.sourceKey}')`
          );
        }
        if (
          !(RENAME_PROPERTY_KEY_CONFLICTS as readonly string[]).includes(
            op.onConflict
          )
        ) {
          throw new Error(
            `Conversion manifest: renamePropertyKey '${op.opKey}' has invalid onConflict '${op.onConflict}' (supported: ${RENAME_PROPERTY_KEY_CONFLICTS.join(", ")})`
          );
        }
        validateCanonicalPrecondition(op.opKey, op.requiresCanonical);
        break;
      case "remapFacetPropertyValues": {
        requireSlug(op.opKey, op.slug);
        requireSlug(op.opKey, op.sourceKey, "sourceKey");
        requireSlug(op.opKey, op.targetKey, "targetKey");
        const keys = Object.keys(op.valueMap ?? {});
        if (keys.length === 0) {
          throw new Error(
            `Conversion manifest: remapFacetPropertyValues '${op.opKey}' needs a non-empty valueMap`
          );
        }
        // An IN-PLACE remap must not map onto another map key, or a re-run
        // would remap again (prospect→new, new→… would chain).
        if (op.sourceKey === op.targetKey) {
          const chained = Object.values(op.valueMap).filter((v) =>
            keys.includes(v)
          );
          if (chained.length > 0) {
            throw new Error(
              `Conversion manifest: remapFacetPropertyValues '${op.opKey}' remaps in place onto map key(s) ${chained.join(", ")} — not idempotent`
            );
          }
        }
        break;
      }
      case "foldRoleIntoStatus":
        requireSlug(op.opKey, op.slug);
        if (!Array.isArray(op.targets) || op.targets.length === 0) {
          throw new Error(
            `Conversion manifest: foldRoleIntoStatus '${op.opKey}' needs at least one target`
          );
        }
        for (const t of op.targets) {
          requireSlug(op.opKey, t.role, "targets.role");
          requireSlug(op.opKey, t.statusKey, "targets.statusKey");
          requireSlug(op.opKey, t.value, "targets.value");
          if (t.role === op.slug) {
            throw new Error(
              `Conversion manifest: foldRoleIntoStatus '${op.opKey}' cannot fold '${op.slug}' into itself`
            );
          }
        }
        if (
          !(FOLD_ROLE_NO_TARGET as readonly string[]).includes(op.whenNoTarget)
        ) {
          throw new Error(
            `Conversion manifest: foldRoleIntoStatus '${op.opKey}' has invalid whenNoTarget '${op.whenNoTarget}'`
          );
        }
        break;
      case "projectLifecycleColumns":
      case "fillFacetInitialStatus":
      case "dropStaleLifecycleLists":
        break; // no parameters: every declared lifecycle
      case "retireProjectTwins":
        break; // no parameters: the one twin predicate
      case "declareCellReads":
        break; // no parameters: every framed cell that declares nothing
      case "foldAnchorsIntoAttachments":
        if (
          !(ATTACHMENT_FOLD_SOURCES as readonly string[]).includes(op.source)
        ) {
          throw new Error(
            `Conversion manifest: foldAnchorsIntoAttachments '${op.opKey}' has invalid source '${op.source}' (supported: ${ATTACHMENT_FOLD_SOURCES.join(", ")})`
          );
        }
        break;
      case "renameProfile":
        requireSlug(op.opKey, op.slug);
        requireSlug(op.opKey, op.toSlug, "toSlug");
        if (op.fromTemplate !== undefined)
          requireSlug(op.opKey, op.fromTemplate, "fromTemplate");
        if (op.slug === op.toSlug) {
          throw new Error(
            `Conversion manifest: renameProfile '${op.opKey}' cannot rename '${op.slug}' to itself`
          );
        }
        break;
      case "rekindByStatus": {
        requireSlug(op.opKey, op.slug);
        requireSlug(op.opKey, op.toSlug, "toSlug");
        if (op.slug === op.toSlug) {
          throw new Error(
            `Conversion manifest: rekindByStatus '${op.opKey}' cannot move '${op.slug}' onto itself`
          );
        }
        requireSlug(op.opKey, op.status?.key, "status.key");
        requireSlug(op.opKey, op.status?.value, "status.value");
        requireSlug(op.opKey, op.targetStatus?.key, "targetStatus.key");
        requireSlug(op.opKey, op.targetStatus?.value, "targetStatus.value");
        const mapping = Object.entries(op.propertyMapping ?? {});
        for (const [from, to] of mapping) {
          requireSlug(op.opKey, from, "propertyMapping key");
          requireSlug(op.opKey, to, "propertyMapping value");
        }
        // The new status is written by targetStatus; a mapped key landing on
        // it would be silently overwritten.
        if (mapping.some(([, to]) => to === op.targetStatus.key)) {
          throw new Error(
            `Conversion manifest: rekindByStatus '${op.opKey}' maps a property onto its targetStatus key '${op.targetStatus.key}'`
          );
        }
        for (const k of op.skipWhenSet ?? []) {
          requireSlug(op.opKey, k, "skipWhenSet");
        }
        break;
      }
      case "foldBookingDealIntoLead":
        requireSlug(op.opKey, op.slug);
        requireSlug(op.opKey, op.source, "source");
        requireSlug(op.opKey, op.lead?.personSlug, "lead.personSlug");
        requireSlug(op.opKey, op.lead?.role, "lead.role");
        requireSlug(op.opKey, op.lead?.statusKey, "lead.statusKey");
        requireSlug(op.opKey, op.lead?.status, "lead.status");
        requireSlug(op.opKey, op.companySlug, "companySlug");
        requireSlug(op.opKey, op.eventSlug, "eventSlug");
        requireSlug(op.opKey, op.relations?.dealLink, "relations.dealLink");
        requireSlug(op.opKey, op.relations?.attendedBy, "relations.attendedBy");
        requireSlug(op.opKey, op.relations?.worksAt, "relations.worksAt");
        if (
          !Object.keys(op.untouched?.status ?? {}).length ||
          !Object.keys(op.untouched.status).every((k) =>
            op.untouched.keys.includes(k)
          )
        ) {
          throw new Error(
            `Conversion manifest: foldBookingDealIntoLead '${op.opKey}' needs untouched status keys that are among untouched.keys`
          );
        }
        break;
    }
  }
}

function validateCanonicalPrecondition(
  opKey: string,
  pre: CanonicalPrecondition | undefined
): void {
  if (pre === undefined) return;
  requireSlug(opKey, pre.slug, "requiresCanonical.slug");
  if (!(MERGE_INTO_SCOPES as readonly string[]).includes(pre.scope)) {
    throw new Error(
      `Conversion manifest: '${opKey}' has invalid requiresCanonical.scope '${pre.scope}' (supported: ${MERGE_INTO_SCOPES.join(", ")})`
    );
  }
}

function requireSlug(opKey: string, slug: string, field = "slug"): void {
  if (!slug || slug.trim().length === 0) {
    throw new Error(`Conversion manifest: op '${opKey}' is missing a ${field}`);
  }
}
