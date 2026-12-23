/**
 * Conversion Engine — Kind + Facets Wave 3A
 *
 * Interprets a `ConversionManifest` (manifest.ts) against a live Postgres pod.
 * Mirrors the migration runner's contract, but for DATA rather than DDL:
 *
 *   - Ops run sequentially, each in its own transaction.
 *   - Each op is idempotent; the `_conversions` ledger records applied op keys
 *     (`error IS NULL AND dry_run = false`) and the engine skips them next time.
 *   - `dryRun` (the default at the CLI) computes per-op counts WITHOUT writing
 *     anything — not to the target tables and not to the ledger. For mergeInto
 *     and dedupeProfileRows the dry run IS the apply, run in a transaction that
 *     always rolls back (planByRollback), and it also returns the field plan.
 *   - A real run records one ledger row per op (with its counts). If an op
 *     throws, the failure is recorded (`error` set) in its own statement, the
 *     run stops at that op, and the summary flags it so the CLI exits non-zero.
 *
 * Uses the raw postgres.js client (like migrate.ts) — NOT drizzle — so it can be
 * driven from a script with a single dedicated connection.
 */

import type { Sql } from "postgres";
import type {
  ConversionManifest,
  ConversionOp,
  ConvertToFacetOp,
  ConvertToKindOp,
  MergeIntoOp,
  SeedKindProfileOp,
  DeclareKindOp,
  DedupeProfileRowsOp,
  DedupeRelationDefsOp,
  ReconcileEntityScopeOp,
  ReconcileFacetScopeOp,
  RemapPropertyValuesOp,
  MoveBasePropertyToFacetOp,
  RenamePropertyKeyOp,
  RemapFacetPropertyValuesOp,
  FoldRoleIntoStatusOp,
  RenameProfileOp,
  FoldBookingDealIntoLeadOp,
  RekindByStatusOp,
  FoldAnchorsIntoAttachmentsOp,
  MergeIntoScope,
} from "./manifest.js";
import {
  validateManifest,
  buildPropertyMappingJson,
  buildValueMapJson,
} from "./manifest.js";
import {
  assertProfileSlugNotReserved,
  reservedProfileSlugs,
} from "../utils/reserved-profile-slugs.js";
import { selectProjectTwins } from "../utils/project-twins.js";
import {
  CELL_BRIDGE_DECLARED_MAX,
  isCellBridgeReadOp,
  readsNamedInSource,
  type CellBridgeDeclaredReads,
} from "@synap-core/types/cell-bridge";
import {
  lifecycleProjectionQueries,
  type LifecycleProjectionScope,
} from "../services/lifecycle/project-lifecycle-columns.js";
import {
  dropStaleLifecycleLists,
  fillFacetInitialStatus,
} from "../services/lifecycle/heal-lifecycle-declarations.js";
import { EVERY_PROFILE, opProfileSlugs } from "./data-changes.js";
import {
  classifyRelationDefCopies,
  type RelationDefMeaning,
} from "../repositories/relation-def-repository.js";
import { foldPropertyKey } from "../services/did-you-mean.js";
import { WORKSPACE_MEMBERSHIP_ROLE_CATEGORY } from "../utils/facet-visibility.js";
import type { ProfileRetirement } from "../utils/resolve-profile-for-apply.js";
import {
  backfillConversionRetirements,
  type RetirementBackfillResult,
} from "./retirement-backfill.js";

/**
 * One FIELD-level line of what a repoint does (or did) to a property def or a
 * profile→def link. Produced by the SAME statements the apply runs (their
 * RETURNING rows + the decisions that feed them) — a dry run executes the apply
 * inside a transaction that always rolls back, so the plan cannot drift from
 * what `--apply` will do.
 *
 *   - `moved`             def/link now on the canonical row, lens unchanged.
 *   - `restamped`         a BASE def of a workspace-scoped source row, moved as
 *                         THAT workspace's overlay (otherwise it would go pod-wide).
 *   - `collision-skipped` a canonical field visible in the same lens folds to the
 *                         same key (`foldPropertyKey`) — NOT moved; stays on the
 *                         drained row, so values under this key lose their schema.
 *   - `ambiguous-skipped` two source defs fold to the same key in overlapping
 *                         lenses — neither moved (no winner is derivable).
 *   - `widen-skipped`     a workspace-scoped source row's link to a def that is
 *                         visible pod-wide — moving it would add the field to the
 *                         canonical row in EVERY workspace. NOT moved.
 */
export interface FieldPlanRow {
  table: "property_defs" | "profile_properties";
  slug: string;
  /** The source profile row the def/link sits on. */
  fromProfileId: string;
  /** The def's workspace lens before the op (NULL = base / pod-wide). */
  fromWorkspaceId: string | null;
  /** The def's workspace lens after the op (for skipped rows: unchanged). */
  toWorkspaceId: string | null;
  action:
    | "moved"
    | "restamped"
    | "collision-skipped"
    | "ambiguous-skipped"
    | "widen-skipped";
  /** The canonical (or sibling) slug a skipped row folds together with. */
  collidesWith?: string;
  /** Skipped rows only: live entities on the source row whose properties hold `slug`. */
  entitiesWithKey?: number;
}

/** Per-op tally. Every field optional — an op reports only what it touched. */
export interface OpCounts {
  profilesCreated?: number;
  profilesUpdated?: number;
  profilesDeactivated?: number;
  entitiesConverted?: number;
  entitiesRepointed?: number;
  facetsCreated?: number;
  facetsRepointed?: number;
  /** convertToKind: facet rows soft-deleted as their props folded back to the entity. */
  facetsDeactivated?: number;
  /** convertToKind: multi-hat entities left as-is (wear >1 family facet). */
  entitiesParked?: number;
  entitiesRescoped?: number;
  /** reconcileFacetScope: shared/system-role facets whose lens was re-nulled (pod-wide). */
  facetsRescoped?: number;
  /** reconcileFacetScope: lensed shared-role facets left as-is (a pod-wide twin exists) — merge by hand. */
  facetsParked?: number;
  viewsRewritten?: number;
  propertyDefsRepointed?: number;
  profilePropertiesRepointed?: number;
  /** remapPropertyValues: entities whose source value was folded onto the target key. */
  entitiesRemapped?: number;
  /** moveBasePropertyToFacet: facets that received the moved base value. */
  facetPropertiesMoved?: number;
  /** moveBasePropertyToFacet: base entities whose moved key was stripped. */
  entitiesBasePropertyStripped?: number;
  /** moveBasePropertyToFacet: entities with the source value but NO live target facet — left untouched, counted for follow-up. */
  entitiesSkippedNoFacet?: number;
  /** remapFacetPropertyValues: facet instances whose value was remapped. */
  facetsRemapped?: number;
  /** foldRoleIntoStatus: entities whose existing target-role facet(s) received the status. */
  facetsFolded?: number;
  /** foldBookingDealIntoLead: untouched booking deals turned into a lead. */
  dealsConverted?: number;
  /** foldBookingDealIntoLead: booking deals someone edited — kept for a person to decide. */
  dealsKeptEdited?: number;
  /** foldBookingDealIntoLead: untouched booking deals with no linked person — kept. */
  dealsKeptNoPerson?: number;
  /** foldBookingDealIntoLead: existing leads moved forward to the booking status. */
  leadsAdvanced?: number;
  /** foldBookingDealIntoLead: existing leads whose lifecycle is not declared — left as they are. */
  leadsUnjudged?: number;
  /** foldBookingDealIntoLead: attended_by / works_at edges created. */
  relationsCreated?: number;
  /** foldBookingDealIntoLead (destructive tail): converted deals soft-deleted. */
  entitiesArchived?: number;
  /** rekindByStatus: things moved onto the target kind. */
  entitiesRekinded?: number;
  /** rekindByStatus: things at the status that hold a `skipWhenSet` value — kept on their kind. */
  entitiesKeptByRule?: number;
  /** rekindByStatus (dry run only): things to move whose workspace has no target kind yet. */
  entitiesKeptNoTarget?: number;
  /** projectLifecycleColumns: rows whose lifecycle columns were filled from the projection. */
  lifecycleColumnsProjected?: number;
  /** projectLifecycleColumns: of those, rows whose value no option declares (status kept, no category). */
  lifecycleUncategorized?: number;
  /** fillFacetInitialStatus: facets given their lifecycle's initial status. */
  facetsInitialStatusFilled?: number;
  /** dropStaleLifecycleLists: lifecycle defs whose stored option list / default was rewritten. */
  lifecycleListsHealed?: number;
  /** renameProfile: entities whose `type` was rewritten to the new slug. */
  entitiesRetyped?: number;
  /** renameProfile (`fromTemplate`): rows left because a `toSlug` twin already sits beside them. */
  profilesKeptTwin?: number;
  /** renamePropertyKey: entities whose sourceKey was renamed/stripped. */
  entitiesKeyRenamed?: number;
  /** renamePropertyKey: of those, entities that carried BOTH keys — the losing value was discarded per onConflict. */
  entitiesKeyConflicts?: number;
  /**
   * moveBasePropertyToFacet / renamePropertyKey: values a move discarded
   * because the target already held a DIFFERENT value (the target wins). Each
   * is listed on the result's `dropped` and kept on its entity under
   * `system_data.droppedByConversion[<opKey>]`, never silently lost.
   */
  valuesDropped?: number;
  /** dedupeRelationDefs: redundant workspace copies drained onto the pod-wide row. */
  relationDefsCollapsed?: number;
  /** dedupeRelationDefs: workspace copies left alone — they carry their own meaning. */
  relationDefsKept?: number;
  /** dedupeRelationDefs: profile_relations edges moved onto the pod-wide row. */
  profileRelationsRepointed?: number;
  /** dedupeRelationDefs (tail): edges that duplicated a pod-wide edge, folded + deleted. */
  profileRelationsMerged?: number;
  /** dedupeRelationDefs: property_defs.relation_def_id moved onto the pod-wide row. */
  propertyDefRelationsRepointed?: number;
  /** dedupeRelationDefs (tail): drained copies deleted. */
  relationDefsDeleted?: number;
  /** retireProjectTwins: live project twins soft-deleted (relations kept). */
  projectTwinsRetired?: number;
  /** retireProjectTwins: their `entity_vectors` (semantic search) rows dropped. */
  entityVectorsDropped?: number;
  /** foldAnchorsIntoAttachments: `attaches` links written. */
  attachmentsCreated?: number;
  /** foldAnchorsIntoAttachments: cell instances made for a cell-by-key look. */
  cellInstancesCreated?: number;
  /** foldAnchorsIntoAttachments: legacy anchors left as they are (no space for a cell, a view's own binding, a dangling id). */
  anchorsKept?: number;
  /** declareCellReads: cells that declared nothing given a declaration. */
  cellReadsDeclared?: number;
}

export type OpStatus =
  "applied" | "skipped" | "dry-run" | "noop" | "deferred" | "error";

export interface OpResult {
  opKey: string;
  op: ConversionOp["op"];
  slug?: string;
  status: OpStatus;
  counts: OpCounts;
  error?: string;
  /**
   * Boot severity — set on `status:"error"` results so the boot caller can
   * decide fatal-vs-advisory without re-deriving it. See
   * `CONVERSION_BOOT_SEVERITY`.
   */
  severity?: "fatal" | "advisory";
  /**
   * Set on `status:"deferred"` results only — WHICH defer axis skipped the op.
   * Stamped here at the defer sites so a consumer (the boot caller's
   * `/status/release` pending list) never re-derives it from the op type.
   * `target-def-missing`: a `requireTargetDef` op has values to move and the
   * target field is not declared yet; it waits, unledgered, and the next run
   * retries it (no person needed: the template reconcile adds the field).
   */
  deferReason?: "destructive-tail" | "defer-at-boot" | "target-def-missing";
  /** `target-def-missing` only: what the op waits for, in words. */
  pending?: string;
  /**
   * mergeInto / dedupeProfileRows only: the field-level plan (dry run) or record
   * (apply) of every property def and link the op moves, restamps or leaves
   * behind. See `FieldPlanRow`. Not ledgered — the ledger stores counts only.
   */
  planDetail?: FieldPlanRow[];
  /**
   * moveBasePropertyToFacet / renamePropertyKey (real run): every value the op
   * discarded because the target kept a different one. Not ledgered (the
   * ledger stores counts; the entity keeps the value in `system_data`).
   */
  dropped?: DroppedValue[];
}

/** A value a key move discarded because its target kept a different one. */
export interface DroppedValue {
  entityId: string;
  /** Set when the kept value sits on a facet (moveBasePropertyToFacet). */
  facetId?: string;
  /** The key whose value was discarded (stripped from the entity). */
  key: string;
  value: unknown;
  /** The key that kept its own value. */
  keptKey: string;
  kept: unknown;
}

export interface RunOptions {
  /** When true (the safe default) compute counts but write nothing. */
  dryRun: boolean;
  /**
   * When true, mergeInto deactivates its source profiles. Requires a real
   * (non-dry) run. Default false — the canary constraint.
   */
  destructiveTail: boolean;
  /**
   * When true, ops that carry a destructive tail (see `opHasDestructiveTail`)
   * are SKIPPED entirely with status "deferred" — neither applied nor recorded
   * in the ledger — so a deliberate operator run can still complete them with
   * --destructive-tail. The automatic pod-startup caller sets this; the CLI
   * does not. Applying only the non-destructive half of such an op would ledger
   * its opKey and orphan the deactivation (a later operator run would skip it),
   * so those ops are deferred whole. Mutually exclusive with `destructiveTail`.
   */
  deferDestructive?: boolean;
  /**
   * When true, ops flagged `deferAtBoot` in the manifest are SKIPPED entirely
   * with status "deferred" — neither applied nor recorded in the ledger — so a
   * later deliberate operator run (which leaves `skipDeferred` unset) still
   * applies them. The automatic pod-boot caller (index.ts) sets this; the CLI
   * (`run-conversions.ts --apply`) does NOT, so an operator can run the deferred
   * cutover on purpose. Orthogonal to `deferDestructive` (which defers only the
   * destructive TAIL of mergeInto/dedupe): an op may be deferred by EITHER axis.
   */
  skipDeferred?: boolean;
}

/**
 * BOOT severity of a conversion op — how the AUTOMATIC pod-boot caller
 * (index.ts) should treat an APPLY failure of this op:
 *
 *   - "fatal": a half-applied failure leaves the ontology in a state that is
 *     unsafe to serve → boot exits non-zero (the pod refuses to start).
 *   - "advisory": a value-remap / scope-alignment whose data stays
 *     dual-readable → boot WARNs, records a degraded signal, and CONTINUES
 *     serving (a running-but-un-migrated pod, visible on /status/release).
 *
 * This is the ONE adjustable mapping keyed by op `type`. Flip an entry here to
 * change how boot treats that op's failure — nothing else reads severity. It
 * is a BOOT-only notion: the CLI runner always halts+exits non-zero on any
 * failure (canary posture) regardless of severity.
 */
export const CONVERSION_BOOT_SEVERITY: Record<
  ConversionOp["op"],
  "fatal" | "advisory"
> = {
  // FATAL — structural identity ops; a partial apply corrupts kind/facet state.
  declareKind: "fatal",
  seedKindProfile: "fatal",
  convertToFacet: "fatal",
  convertToKind: "fatal",
  mergeInto: "fatal",
  dedupeProfileRows: "fatal",
  // ADVISORY — per-entity value/scope remaps; data stays dual-readable.
  // dedupeRelationDefs: one transaction; until it lands, getBySlug resolves
  // either row, so a failed collapse leaves the pod exactly as readable.
  dedupeRelationDefs: "advisory",
  remapPropertyValues: "advisory",
  moveBasePropertyToFacet: "advisory",
  renamePropertyKey: "advisory",
  remapFacetPropertyValues: "advisory",
  // Identity ops: a half-applied fold or rename leaves a thing wearing a dead
  // role or a kind under two names.
  foldRoleIntoStatus: "fatal",
  renameProfile: "fatal",
  foldBookingDealIntoLead: "fatal",
  rekindByStatus: "fatal",
  // One transaction; until it lands the twins stay as readable as today.
  retireProjectTwins: "advisory",
  // Additive (links + cell instances); the legacy anchors stay readable.
  foldAnchorsIntoAttachments: "advisory",
  // Until it lands an unfilled cell reads nothing (the door refuses it);
  // the next boot runs it again.
  declareCellReads: "advisory",
  // Derivation only: an unfilled column reads as "no status yet"; the declare
  // door and the next boot fill it.
  projectLifecycleColumns: "advisory",
  fillFacetInitialStatus: "advisory",
  dropStaleLifecycleLists: "advisory",
  reconcileEntityScope: "advisory",
  reconcileFacetScope: "advisory",
  keep: "advisory",
  extractNonEntity: "advisory",
};

/** Boot severity for an op (see CONVERSION_BOOT_SEVERITY). */
export function conversionBootSeverity(op: ConversionOp): "fatal" | "advisory" {
  return CONVERSION_BOOT_SEVERITY[op.op];
}

/**
 * Does this op carry a DESTRUCTIVE tail — a step gated behind the
 * `destructiveTail` run flag that deactivates (retires) profile rows?
 *
 * Exactly the ops whose `applyOp` handler reads `destructiveTail`:
 * `mergeInto` (deactivates the merged-away source profiles),
 * `dedupeProfileRows` (deactivates the drained duplicate rows) and
 * `dedupeRelationDefs` (deletes the drained relation-def copies). This IS the
 * engine's existing classification — it just names the same `if
 * (destructiveTail)` branches those handlers already contain, so the
 * startup caller and the CLI share one definition of "destructive".
 */
export function opHasDestructiveTail(op: ConversionOp): boolean {
  return (
    op.op === "mergeInto" ||
    op.op === "dedupeProfileRows" ||
    op.op === "dedupeRelationDefs" ||
    op.op === "foldRoleIntoStatus" ||
    op.op === "foldBookingDealIntoLead"
  );
}

export interface RunSummary {
  dryRun: boolean;
  destructiveTail: boolean;
  results: OpResult[];
  /** True if any op ended in `error`. */
  hadError: boolean;
  /**
   * The pre-loop tombstone backfill for rows drained by an already-LEDGERED
   * destructive tail (see retirement-backfill.ts). Counts only in a dry run.
   */
  retirementBackfill?: RetirementBackfillResult;
}

/**
 * Ensure the `_conversions` ledger exists. Defensive: migration 0175 (and the
 * baseline) create it, but the engine may be driven in a context where those
 * have not run (e.g. an integration test against a bare schema).
 */
export async function ensureConversionsLedger(sql: Sql): Promise<void> {
  await sql`
    CREATE TABLE IF NOT EXISTS "_conversions" (
      "id"         serial      PRIMARY KEY,
      "op_key"     text        NOT NULL UNIQUE,
      "applied_at" timestamp with time zone NOT NULL DEFAULT now(),
      "dry_run"    boolean     NOT NULL DEFAULT false,
      "counts"     jsonb       NOT NULL DEFAULT '{}',
      "error"      text
    )
  `;
}

/**
 * Run a manifest. See module header for the contract.
 */
export async function runConversions(
  sql: Sql,
  manifest: ConversionManifest,
  options: RunOptions
): Promise<RunSummary> {
  validateManifest(manifest);
  await ensureConversionsLedger(sql);

  if (options.destructiveTail && options.dryRun) {
    // Harmless (dry-run writes nothing), but the intent is contradictory —
    // surface it rather than silently ignore.
    throw new Error(
      "runConversions: destructiveTail has no effect in a dry run (pass --apply)."
    );
  }

  if (options.deferDestructive && options.destructiveTail) {
    // Contradictory: defer SKIPS destructive-tail ops, destructiveTail APPLIES
    // their tail. A caller asking for both is confused — fail loudly.
    throw new Error(
      "runConversions: deferDestructive and destructiveTail are mutually exclusive."
    );
  }

  // Applied set = op keys that succeeded on a previous real run.
  const appliedRows = await sql<Array<{ op_key: string }>>`
    SELECT op_key FROM "_conversions" WHERE error IS NULL AND dry_run = false
  `;
  const applied = new Set(appliedRows.map((r) => r.op_key));

  // Tombstone rows an EARLIER run's destructive tail deactivated without one
  // (tails only started stamping on 2026-09-14). Runs on every real run — boot
  // included, which runs BEFORE runStartupHooks → reconcileWorkspacesToTemplates
  // (tripwire: api `conversions-before-template-reconcile`) — so the reconcile
  // can never revive such a row. Ledgered ops are skipped by the loop below,
  // which is exactly why this cannot live inside the tail. Dry run: counts only.
  const retirementBackfill = await backfillConversionRetirements(
    sql,
    manifest,
    { dryRun: options.dryRun }
  );

  const results: OpResult[] = [];
  let hadError = false;

  for (const op of manifest.ops) {
    const slug = "slug" in op ? op.slug : undefined;

    if (!options.dryRun && applied.has(op.opKey)) {
      results.push({
        opKey: op.opKey,
        op: op.op,
        slug,
        status: "skipped",
        counts: {},
      });
      continue;
    }

    // Not-yet-applied op with a destructive tail, and the caller asked to defer:
    // leave it for a deliberate operator run (neither apply nor ledger it).
    if (options.deferDestructive && opHasDestructiveTail(op)) {
      results.push({
        opKey: op.opKey,
        op: op.op,
        slug,
        status: "deferred",
        counts: {},
        deferReason: "destructive-tail",
      });
      continue;
    }

    // Manifest-flagged `deferAtBoot` op, and the caller asked to skip deferred
    // ops (the automatic pod-boot caller): leave it for a deliberate operator
    // run — same shape as the destructive-tail defer above (neither apply nor
    // ledger it), so `--apply` without `skipDeferred` still runs it.
    if (options.skipDeferred && op.deferAtBoot) {
      results.push({
        opKey: op.opKey,
        op: op.op,
        slug,
        status: "deferred",
        counts: {},
        deferReason: "defer-at-boot",
      });
      continue;
    }

    // THE LEDGER TRAP: a real run that reaches a destructive-tail op WITHOUT
    // `destructiveTail` would apply only the repoint and ledger the opKey — and
    // the ledger check above then skips that op on every later run, so the
    // deactivation can never run and the drained twin stays active. Refuse it
    // instead: neither applied nor ledgered, halting like any failure. Repoint
    // and retire are one atomic unit. Placed AFTER both defer checks, so the
    // boot caller (`deferDestructive`) still defers these ops and never meets
    // this refusal. A dry run writes nothing, so it is not refused.
    if (
      !options.dryRun &&
      !options.destructiveTail &&
      opHasDestructiveTail(op)
    ) {
      hadError = true;
      results.push({
        opKey: op.opKey,
        op: op.op,
        slug,
        status: "error",
        counts: {},
        error:
          `Refusing to apply '${op.opKey}' (${op.op}) without destructiveTail: ` +
          `its repoint would be ledgered and its profile deactivation orphaned ` +
          `forever. Dry-run it with \`--only ${op.opKey}\`, then re-run with ` +
          `\`--apply --only ${op.opKey} --destructive-tail\`.`,
        severity: conversionBootSeverity(op),
      });
      break; // Halt, as for any failure (canary posture).
    }

    try {
      // Refuses (throws) BEFORE any write — dry run included, so a dry run
      // reports exactly what a real run would refuse.
      await assertCanonicalPrecondition(sql, op);
      // Order-safe: a key move whose target field is not declared yet WAITS
      // (not applied, not ledgered) and the run goes on; the next run retries.
      const waitingFor = await missingTargetDef(sql, op);
      if (waitingFor) {
        results.push({
          opKey: op.opKey,
          op: op.op,
          slug,
          status: "deferred",
          counts: {},
          deferReason: "target-def-missing",
          pending: waitingFor,
        });
        continue;
      }
      if (options.dryRun) {
        if (opCarriesFieldPlan(op)) {
          const { counts, planDetail } = await planByRollback(sql, op, options);
          results.push({
            opKey: op.opKey,
            op: op.op,
            slug,
            status: "dry-run",
            counts,
            planDetail,
          });
        } else {
          const counts = await computeCounts(sql, op, options);
          results.push({
            opKey: op.opKey,
            op: op.op,
            slug,
            status: "dry-run",
            counts,
          });
        }
      } else {
        const plan: FieldPlanRow[] = [];
        const dropped: DroppedValue[] = [];
        const counts = await sql.begin(async (tx) => {
          const applied = await applyOp(
            tx as unknown as Sql,
            op,
            options,
            plan,
            dropped
          );
          const c = await reprojectAfterOp(tx as unknown as Sql, op, applied);
          await recordLedger(tx as unknown as Sql, op.opKey, c, null);
          return c;
        });
        const isNoop = Object.values(counts as OpCounts).every((v) => !v);
        results.push({
          opKey: op.opKey,
          op: op.op,
          slug,
          status: isNoop ? "noop" : "applied",
          counts: counts as OpCounts,
          ...(opCarriesFieldPlan(op) ? { planDetail: plan } : {}),
          ...(dropped.length > 0 ? { dropped } : {}),
        });
      }
    } catch (err: any) {
      const message = err?.message ?? String(err);
      hadError = true;
      if (!options.dryRun) {
        // Record the failure in its own statement (the op tx rolled back).
        try {
          await recordLedger(sql, op.opKey, {}, message);
        } catch {
          /* best-effort — never mask the original error */
        }
      }
      results.push({
        opKey: op.opKey,
        op: op.op,
        slug,
        status: "error",
        counts: {},
        error: message,
        severity: conversionBootSeverity(op),
      });
      break; // Halt at the first failure (canary posture).
    }
  }

  return {
    dryRun: options.dryRun,
    destructiveTail: options.destructiveTail,
    results,
    hadError,
    retirementBackfill,
  };
}

/**
 * `requiresCanonical` (see CanonicalPrecondition in manifest.ts): refuse a key
 * move while its canonical is missing AND live rows would move — the same
 * refusal the later cross-scope merge makes, moved ahead of the writes so the
 * chain is all-or-nothing instead of half-applied.
 */
async function assertCanonicalPrecondition(
  sql: Sql,
  op: ConversionOp
): Promise<void> {
  if (op.op !== "renamePropertyKey" && op.op !== "remapPropertyValues") return;
  const pre = op.requiresCanonical;
  if (!pre) return;
  if (await resolveScopedCanonicalId(sql, pre.slug, pre.scope)) return;
  const rows = await sql<Array<{ n: number }>>`
    SELECT COUNT(*)::int AS n
    FROM entities e
    JOIN profiles p ON p.id = e.profile_id AND p.slug = ${op.slug}
    WHERE e.deleted_at IS NULL
      AND e.properties ? ${op.sourceKey}::text
  `;
  const n = rows[0]?.n ?? 0;
  if (n === 0) return;
  throw new Error(
    `${op.op} '${op.opKey}': requires the '${pre.slug}' canonical (scope='${pre.scope}'), which is not found, and ${n} live '${op.slug}' entity row(s) still carry '${op.sourceKey}' — refusing to move keys a later merge cannot land. ` +
      `Fix: run the template reconcile that creates the shared '${pre.slug}' first, then re-run this chain.`
  );
}

async function recordLedger(
  sql: Sql,
  opKey: string,
  counts: OpCounts,
  error: string | null
): Promise<void> {
  // NEVER use sql.json()/tx.json() in this module: postgres.js 3.4.8 fails to
  // serialize the json Parameter on the pod's driver (Buffer.byteLength gets
  // the raw object at Bind → "string argument must be of type string" → boot
  // abort). Pass pre-stringified JSON with an explicit ::jsonb cast instead.
  await sql`
    INSERT INTO "_conversions" ("op_key", "dry_run", "counts", "error")
    VALUES (${opKey}, false, ${JSON.stringify(counts)}::jsonb, ${error})
    ON CONFLICT ("op_key") DO UPDATE SET
      "applied_at" = now(),
      "dry_run"    = EXCLUDED."dry_run",
      "counts"     = EXCLUDED."counts",
      "error"      = EXCLUDED."error"
  `;
}

// ─── Apply (real run) ────────────────────────────────────────────────────────

async function applyOp(
  tx: Sql,
  op: ConversionOp,
  options: RunOptions,
  plan: FieldPlanRow[] = [],
  dropped: DroppedValue[] = []
): Promise<OpCounts> {
  switch (op.op) {
    case "declareKind":
      return applyDeclareKind(tx, op);
    case "seedKindProfile":
      return applySeedKindProfile(tx, op);
    case "convertToFacet":
      return applyConvertToFacet(tx, op);
    case "convertToKind":
      return applyConvertToKind(tx, op);
    case "mergeInto":
      return applyMergeInto(tx, op, options.destructiveTail, plan);
    case "dedupeProfileRows":
      return applyDedupeProfileRows(tx, op, options.destructiveTail, plan);
    case "dedupeRelationDefs":
      return applyDedupeRelationDefs(tx, op, options.destructiveTail);
    case "reconcileEntityScope":
      return applyReconcileEntityScope(tx, op);
    case "reconcileFacetScope":
      return applyReconcileFacetScope(tx, op);
    case "remapPropertyValues":
      return applyRemapPropertyValues(tx, op);
    case "moveBasePropertyToFacet":
      return applyMoveBasePropertyToFacet(tx, op, dropped);
    case "renamePropertyKey":
      return applyRenamePropertyKey(tx, op, dropped);
    case "remapFacetPropertyValues":
      return applyRemapFacetPropertyValues(tx, op);
    case "foldRoleIntoStatus":
      return applyFoldRoleIntoStatus(tx, op, options.destructiveTail);
    case "renameProfile":
      return applyRenameProfile(tx, op);
    case "foldBookingDealIntoLead":
      return applyFoldBookingDealIntoLead(tx, op, options.destructiveTail);
    case "rekindByStatus":
      return applyRekindByStatus(tx, op);
    case "projectLifecycleColumns":
      return applyProjectLifecycleColumns(tx);
    case "fillFacetInitialStatus":
      return applyHeal(tx, "facetsInitialStatusFilled", fillFacetInitialStatus);
    case "dropStaleLifecycleLists":
      return applyHeal(tx, "lifecycleListsHealed", dropStaleLifecycleLists);
    case "retireProjectTwins":
      return applyRetireProjectTwins(tx, op.opKey);
    case "foldAnchorsIntoAttachments":
      return applyFoldAnchorsIntoAttachments(tx, op);
    case "declareCellReads":
      return applyDeclareCellReads(tx);
    case "keep":
    case "extractNonEntity":
      return {}; // Ledger-recorded no-op.
  }
}

async function applyDeclareKind(tx: Sql, op: DeclareKindOp): Promise<OpCounts> {
  const counts: OpCounts = {};
  const flip = await tx`
    UPDATE profiles
    SET profile_kind = 'kind', updated_at = now()
    WHERE slug = ${op.slug} AND profile_kind IS DISTINCT FROM 'kind'
  `;
  if (op.protected) {
    const mark = await tx`
      UPDATE profiles
      SET ui_hints = ui_hints || '{"protected": true}'::jsonb, updated_at = now()
      WHERE slug = ${op.slug}
        AND COALESCE((ui_hints->>'protected')::boolean, false) = false
    `;
    counts.profilesUpdated = (flip.count ?? 0) + (mark.count ?? 0);
  } else if (flip.count) {
    counts.profilesUpdated = flip.count;
  }
  return counts;
}

async function applySeedKindProfile(
  tx: Sql,
  op: SeedKindProfileOp
): Promise<OpCounts> {
  // A raw INSERT bypasses ProfileRepository.create(), so it restates the
  // reserved-slug refusal itself (utils/reserved-profile-slugs.ts). Throwing
  // here fails the op, which aborts boot — a manifest seeding `project` must
  // never serve.
  assertProfileSlugNotReserved(op.slug);
  const inserted = await tx`
    INSERT INTO profiles (slug, display_name, ui_hints, scope, entity_scope, profile_kind, origin)
    SELECT ${op.slug}, ${op.displayName}, ${JSON.stringify(op.uiHints ?? {})}::jsonb,
           'system', ${op.entityScope}, 'kind', 'core'
    WHERE NOT EXISTS (
      SELECT 1 FROM profiles WHERE slug = ${op.slug} AND scope = 'system'
    )
  `;
  return inserted.count ? { profilesCreated: inserted.count } : {};
}

/**
 * Convert EVERY same-slug source profile row into a role and re-home its
 * entities onto the target kind.
 *
 * A single source slug can be carried by several profile rows: `contact` is a
 * SYSTEM profile (one row pod-wide), but `client`/`partner`/`sponsor`/… only
 * exist as WORKSPACE-scope profiles baked into workspace templates, so a pod
 * with N workspaces built from the same template has N rows sharing the slug.
 * Likewise a slug can have both a system row and a workspace-scope duplicate
 * (e.g. the perso pod's two `knowledge` rows). We enumerate ALL active rows for
 * the slug and apply the flip + facet-attach + entity-repoint to each.
 *
 * Per-row semantics:
 *   (a) THIS source row flips to profile_kind='role' with `applicableKinds`
 *       (same values on every row).
 *   (b) each live entity on this row gets a facet whose profile_id = THIS source
 *       row — preserving the workspace-scoped role definition the entity was on.
 *   (c) the entity row is repointed to the target kind resolved for THIS row's
 *       scope (see resolveTargetProfileId): a workspace-scope target in the same
 *       workspace wins, else the system/global target.
 *
 * Transaction / retry: the whole op runs in ONE transaction (runConversions
 * wraps applyOp in `sql.begin`), so all rows commit together or roll back
 * together. A failure on any row aborts the op, the ledger row is never written,
 * and a re-run reprocesses every row from scratch — retry-safe. Idempotency
 * holds too: after (c) no entity remains on any source row, and re-flipping an
 * already-role profile is a no-op, so a second run selects empty sets → noop.
 */
export async function applyConvertToFacet(
  tx: Sql,
  op: ConvertToFacetOp
): Promise<OpCounts> {
  const sourceRows = await tx<
    Array<{ id: string; workspace_id: string | null; entity_scope: string }>
  >`
    SELECT id, workspace_id, entity_scope FROM profiles
    WHERE slug = ${op.slug} AND is_active = true
  `;
  if (sourceRows.length === 0) return {}; // Nothing on this pod to convert.

  // Parse back to a VALUE, then re-stringify at the call site with an
  // explicit ::jsonb cast (see recordLedger header: sql.json() is banned in
  // this module). The text param + server-side cast decodes exactly once —
  // verified live by the W5 drift repair (23 conversions, clean facet props).
  // buildPropertyMappingJson stays the tested SSOT for pair building/ordering.
  const mappingPairs = JSON.parse(
    buildPropertyMappingJson(op.propertyMapping)
  ) as Array<[string, string]>;
  // Scope-independent expressions — built once, reused for every source row.
  const statusExpr = op.statusFrom
    ? tx`e.properties->>${op.statusFrom}`
    : tx`NULL`;
  const contextExpr = op.contextFromProperty
    ? tx`(CASE WHEN e.properties->>${op.contextFromProperty} ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
           THEN (SELECT ce.id FROM entities ce WHERE ce.id = (e.properties->>${op.contextFromProperty})::uuid)
           ELSE NULL END)`
    : tx`NULL`;

  let facetsCreated = 0;
  let entitiesConverted = 0;

  for (const src of sourceRows) {
    // Resolve the target kind for THIS row's scope: prefer a workspace-scope
    // target in the same workspace, fall back to the system/global one.
    const tId = await resolveTargetProfileId(
      tx,
      op.targetKindSlug,
      src.workspace_id
    );
    if (!tId) {
      throw new Error(
        `convertToFacet '${op.opKey}': target kind profile '${op.targetKindSlug}' not found for source profile ${src.id}`
      );
    }

    // (a) flip THIS source row from kind → role.
    await tx`
      UPDATE profiles
      SET profile_kind = 'role',
          applicable_kinds = ${op.applicableKinds}::text[],
          updated_at = now()
      WHERE id = ${src.id}
    `;

    // (b) attach a facet (profile_id = this source row) for every live entity
    // still on it.
    //
    // Facet workspace lens must PRESERVE the entity's pre-conversion
    // visibility: a pod-scoped source profile made its entities visible in
    // every workspace, so the facet must be pod-wide too (workspace_id NULL +
    // owner floor) or the entity vanishes from every other workspace's
    // role-filtered reads (verified live: 393/400 converted facets were
    // workspace-stamped and lost cross-workspace visibility). A
    // workspace-scoped source profile keeps the entity's workspace lens.
    const facetWorkspaceExpr =
      src.entity_scope === "pod" ? tx`NULL` : tx`e.workspace_id`;
    const facets = await tx`
      INSERT INTO entity_facets
        (entity_id, profile_id, user_id, workspace_id, status, context_entity_id,
         properties, metadata, created_by_kind)
      SELECT
        e.id, ${src.id}, e.user_id, ${facetWorkspaceExpr},
        ${statusExpr},
        ${contextExpr},
        COALESCE((
          SELECT jsonb_strip_nulls(jsonb_object_agg(pair->>1, e.properties -> (pair->>0)))
          FROM jsonb_array_elements(${JSON.stringify(mappingPairs)}::jsonb) AS pair
          WHERE e.properties ? (pair->>0)
        ), '{}'::jsonb),
        jsonb_build_object('convertedFrom', ${op.slug}::text, 'convertedBy', ${op.opKey}::text),
        'system'
      FROM entities e
      WHERE e.profile_id = ${src.id} AND e.deleted_at IS NULL
        AND NOT EXISTS (
          SELECT 1 FROM entity_facets f
          WHERE f.entity_id = e.id AND f.profile_id = ${src.id} AND f.deleted_at IS NULL
        )
    `;
    facetsCreated += facets.count ?? 0;

    // (c) the entity rows on this source row become the target kind.
    const repoint = await tx`
      UPDATE entities e
      SET profile_id = ${tId}, type = ${op.targetKindSlug}, updated_at = now()
      WHERE e.profile_id = ${src.id} AND e.deleted_at IS NULL
    `;
    entitiesConverted += repoint.count ?? 0;
  }

  return { facetsCreated, entitiesConverted };
}

/**
 * The INVERSE of `applyConvertToFacet`: promote a role slug back to a KIND and
 * re-home its facet-wearing entities off the `item` shell back onto it. See
 * `ConvertToKindOp` for the contract. One transaction (runConversions wraps
 * applyOp in `sql.begin`), idempotent, retry-safe.
 *
 * Selection keys on the FACET's profile slug (not `profile_kind`), so it still
 * moves entities even if a transient `declareKind` already flipped the profile
 * to a kind (leaving its entities stranded on `item`). Facet-wins on property
 * collision; multi-hat entities (wearing >1 family facet) are PARKED, not moved.
 */
export async function applyConvertToKind(
  tx: Sql,
  op: ConvertToKindOp
): Promise<OpCounts> {
  // Every active profile row for the slug — the kind we promote back to. The
  // forward op flipped these IN PLACE (same id, kind→role) and never moved their
  // property_defs, so repointing an entity onto this row restores its full
  // schema. A slug may carry several rows (system + a workspace-scope duplicate).
  const targetRows = await tx<Array<{ id: string }>>`
    SELECT id FROM profiles WHERE slug = ${op.slug} AND is_active = true
  `;
  if (targetRows.length === 0) return {}; // Nothing on this pod.

  const familyOthers = op.familySlugs.filter((s) => s !== op.slug);

  // Restore facet.status / facet.context_entity_id back into entity.properties
  // (inverse of statusFrom / contextFromProperty). Empty fragment when unset.
  const statusFold = op.statusInto
    ? tx`|| (CASE WHEN f.status IS NOT NULL AND f.status <> ''
              THEN jsonb_build_object(${op.statusInto}::text, to_jsonb(f.status))
              ELSE '{}'::jsonb END)`
    : tx``;
  const contextFold = op.contextInto
    ? tx`|| (CASE WHEN f.context_entity_id IS NOT NULL
              THEN jsonb_build_object(${op.contextInto}::text, to_jsonb(f.context_entity_id::text))
              ELSE '{}'::jsonb END)`
    : tx``;

  let entitiesRepointed = 0;
  let facetsDeactivated = 0;
  let entitiesParked = 0;
  let profilesUpdated = 0;

  for (const tgt of targetRows) {
    // (a) fold facet props back (facet-wins) + restore status/context, and
    // repoint the entity off the shell onto this kind row (type = slug). Only
    // shell-kind entities wearing a live facet on this row, NOT wearing a facet
    // of any OTHER family slug (the multi-hat PARK guard).
    const repointed = await tx`
      UPDATE entities e
      SET properties =
            COALESCE(e.properties, '{}'::jsonb) || COALESCE(f.properties, '{}'::jsonb) ${statusFold} ${contextFold},
          profile_id = ${tgt.id},
          type = ${op.slug},
          updated_at = now()
      FROM entity_facets f, profiles shell
      WHERE f.entity_id = e.id AND f.profile_id = ${tgt.id} AND f.deleted_at IS NULL
        AND shell.slug = ${op.fromKindSlug} AND e.profile_id = shell.id
        AND e.deleted_at IS NULL
        AND NOT EXISTS (
          SELECT 1 FROM entity_facets f2
          JOIN profiles p2 ON p2.id = f2.profile_id
          WHERE f2.entity_id = e.id AND f2.deleted_at IS NULL
            AND p2.slug = ANY(${familyOthers}::text[])
        )
    `;
    entitiesRepointed += repointed.count ?? 0;

    // (b) soft-delete the facets we just folded — the entities now repointed
    // onto this row (audit breadcrumb `metadata.convertedFrom` preserved).
    const deactivated = await tx`
      UPDATE entity_facets f
      SET deleted_at = now()
      WHERE f.profile_id = ${tgt.id} AND f.deleted_at IS NULL
        AND EXISTS (
          SELECT 1 FROM entities e
          WHERE e.id = f.entity_id AND e.profile_id = ${tgt.id}
            AND e.type = ${op.slug} AND e.deleted_at IS NULL
        )
    `;
    facetsDeactivated += deactivated.count ?? 0;

    // (c) count PARKED entities: still on the shell, wearing this facet AND
    // another family facet — left as-is for manual follow-up (no single kind).
    const parked = await tx<Array<{ n: number }>>`
      SELECT COUNT(DISTINCT e.id)::int AS n FROM entities e
      JOIN entity_facets f ON f.entity_id = e.id AND f.profile_id = ${tgt.id} AND f.deleted_at IS NULL
      JOIN profiles shell ON shell.slug = ${op.fromKindSlug} AND e.profile_id = shell.id
      WHERE e.deleted_at IS NULL
        AND EXISTS (
          SELECT 1 FROM entity_facets f2
          JOIN profiles p2 ON p2.id = f2.profile_id
          WHERE f2.entity_id = e.id AND f2.deleted_at IS NULL
            AND p2.slug = ANY(${familyOthers}::text[])
        )
    `;
    entitiesParked += parked[0]?.n ?? 0;

    // (d) flip this profile row role→kind (no-op if already a kind).
    const flipped = await tx`
      UPDATE profiles
      SET profile_kind = 'kind', applicable_kinds = NULL, updated_at = now()
      WHERE id = ${tgt.id} AND profile_kind = 'role'
    `;
    profilesUpdated += flipped.count ?? 0;
  }

  const counts: OpCounts = {};
  if (entitiesRepointed) counts.entitiesRepointed = entitiesRepointed;
  if (facetsDeactivated) counts.facetsDeactivated = facetsDeactivated;
  if (entitiesParked) counts.entitiesParked = entitiesParked;
  if (profilesUpdated) counts.profilesUpdated = profilesUpdated;
  return counts;
}

/**
 * Resolve the ONE pod-wide canonical row for a slug at a cross-scope target
 * scope (`'shared'` or `'system'`): active, IGNORING workspace_id (both scopes
 * carry workspace_id NULL). Earliest-created wins if a pod somehow carries two.
 * Null when the pod has no such row for the slug (e.g. foundation never
 * installed, or the system kind was never seeded).
 */
export async function resolveScopedCanonicalId(
  sql: Sql,
  slug: string,
  scope: MergeIntoScope
): Promise<string | null> {
  const rows = await sql<Array<{ id: string }>>`
    SELECT id FROM profiles
    WHERE slug = ${slug} AND scope = ${scope} AND is_active = true
    ORDER BY created_at ASC
    LIMIT 1
  `;
  return rows[0]?.id ?? null;
}

/**
 * SAME-SCOPE mergeInto pairing: each `from`-slug source row with its canonical
 * — the earliest active `intoSlug` row at the source's own scope + workspace.
 * The ONE statement of the rule the same-scope tail and the retirement backfill
 * share. Two complete queries (active vs inactive sources) rather than an
 * interpolated predicate, like resolveDedupTarget.
 */
export async function sameScopeCanonicalPairs(
  sql: Sql,
  intoSlug: string,
  from: string,
  sourceActive: boolean
): Promise<Array<{ id: string; k_id: string }>> {
  return sourceActive
    ? sql<Array<{ id: string; k_id: string }>>`
        SELECT DISTINCT ON (src.id) src.id, k.id AS k_id
        FROM profiles src
        JOIN profiles k ON k.slug = ${intoSlug} AND k.scope = src.scope
          AND k.is_active = true AND k.workspace_id IS NOT DISTINCT FROM src.workspace_id
          AND k.id <> src.id
        WHERE src.slug = ${from} AND src.is_active = true
        ORDER BY src.id, k.created_at ASC
      `
    : sql<Array<{ id: string; k_id: string }>>`
        SELECT DISTINCT ON (src.id) src.id, k.id AS k_id
        FROM profiles src
        JOIN profiles k ON k.slug = ${intoSlug} AND k.scope = src.scope
          AND k.is_active = true AND k.workspace_id IS NOT DISTINCT FROM src.workspace_id
          AND k.id <> src.id
        WHERE src.slug = ${from} AND src.is_active = false
        ORDER BY src.id, k.created_at ASC
      `;
}

// ─── Retirement tombstone (raw-SQL twin of markProfileRetired) ───────────────
//
// A destructive tail's drained row is RETIRED ON PURPOSE, so it carries the
// same `ui_hints.retired` tombstone `markProfileRetired` (profile-repository.ts)
// writes — otherwise resolveProfileForApply revives it on the next template
// apply. The engine runs on raw postgres.js `tx`, and the `profiles` raw-write
// tripwire (api `project-is-not-an-entity-profile`) admits this file only, so
// the statements live HERE rather than in retirement-backfill.ts. The body is a
// typed ProfileRetirement and the jsonb expression is markProfileRetired's
// verbatim; `retirement-tombstone.pglite.test.ts` asserts both writers produce
// what readProfileRetirement reads identically.

/** The tombstone a conversion writes for a row drained into `mergedInto`. */
export function conversionRetirement(
  opKey: string,
  mergedInto: string,
  at: Date = new Date()
): ProfileRetirement {
  return { at: at.toISOString(), reason: `conversion:${opKey}`, mergedInto };
}

/** Destructive tail: deactivate ACTIVE drained rows AND stamp the tombstone, in the caller's tx. */
async function retireDrainedProfiles(
  tx: Sql,
  profileIds: string[],
  retired: ProfileRetirement
): Promise<number> {
  if (profileIds.length === 0) return 0;
  const res = await tx`
    UPDATE profiles
    SET is_active = false, ui_hints = coalesce(ui_hints, '{}'::jsonb) || jsonb_build_object('retired', ${JSON.stringify(retired)}::jsonb), updated_at = now()
    WHERE id = ANY(${profileIds}::uuid[]) AND is_active = true
  `;
  return res.count ?? 0;
}

/**
 * Backfill: stamp the tombstone on rows ALREADY inactive and not yet
 * tombstoned. Never touches an active row (a row revived since selection stays
 * active) and never overwrites an existing tombstone. `is_active` is not written.
 */
export async function tombstoneInactiveProfiles(
  sql: Sql,
  profileIds: string[],
  retired: ProfileRetirement
): Promise<number> {
  if (profileIds.length === 0) return 0;
  const res = await sql`
    UPDATE profiles
    SET ui_hints = coalesce(ui_hints, '{}'::jsonb) || jsonb_build_object('retired', ${JSON.stringify(retired)}::jsonb), updated_at = now()
    WHERE id = ANY(${profileIds}::uuid[]) AND is_active = false
      AND coalesce(jsonb_typeof(coalesce(ui_hints, '{}'::jsonb) -> 'retired'), 'null') NOT IN ('object', 'array')
  `;
  return res.count ?? 0;
}

/**
 * How much USER DATA is still parked on these source slugs — live entities plus
 * live facet instances. Counts rows that would be STRANDED (unreadable) if the
 * merge were recorded as done without a canonical to move them to. A bare
 * profile row carrying no entities and no facets strands nothing, so it is
 * deliberately NOT counted: a pod that merely declares the legacy slug (or an
 * empty test/plan database) must stay a clean no-op.
 */
async function countStrandedSourceRows(
  sql: Sql,
  sourceProfileIds: string[]
): Promise<{ entities: number; facets: number }> {
  // Keyed on source profile IDS (not slugs) so BOTH mergeInto paths share it:
  // cross-scope passes every row of its source slugs, same-scope passes only
  // the source rows that have no same-scope canonical to move onto.
  const rows = await sql<Array<{ entities: number; facets: number }>>`
    SELECT
      (SELECT COUNT(*) FROM entities e
        WHERE e.profile_id = ANY(${sourceProfileIds}::uuid[]) AND e.deleted_at IS NULL)::int AS entities,
      (SELECT COUNT(*) FROM entity_facets f
        WHERE f.profile_id = ANY(${sourceProfileIds}::uuid[]) AND f.deleted_at IS NULL)::int AS facets
  `;
  return { entities: rows[0]?.entities ?? 0, facets: rows[0]?.facets ?? 0 };
}

/**
 * THE stranding refusal, shared by both mergeInto paths. `sources` are source
 * profile rows the op has NO canonical for. If they carry live data (see
 * countStrandedSourceRows), throw: runConversions records the failure with
 * `error` set (never in the applied set), halts, and a later run retries the op
 * once the canonical exists. Ledgering instead would skip the opKey forever and
 * strand that data silently. Rows with no live data strand nothing → return, so
 * a pod that merely declares the legacy slug stays a clean no-op. Throwing
 * inside applyOp also makes the dry run (planByRollback) report it.
 */
async function refuseStrandingNoop(
  sql: Sql,
  op: MergeIntoOp,
  sources: Array<{
    id: string;
    slug: string;
    scope: string | null;
    workspace_id: string | null;
  }>,
  missing: string
): Promise<void> {
  if (sources.length === 0) return;
  const { entities, facets } = await countStrandedSourceRows(
    sql,
    sources.map((s) => s.id)
  );
  if (entities + facets === 0) return;
  const rows = sources
    .map(
      (s) =>
        `${s.slug} (scope=${s.scope ?? "NULL"}, workspace=${s.workspace_id ?? "NULL"})`
    )
    .join(", ");
  throw new Error(
    `mergeInto '${op.opKey}': ${missing}, but ${entities} live entity row(s) and ${facets} live facet row(s) still sit on source row(s) [${rows}] — refusing to record a no-op that would strand them. ` +
      `Fix: create the '${op.intoSlug}' canonical first (ship the template/seed that creates it BEFORE this op), or defer this op until it exists.`
  );
}

/**
 * CROSS-SCOPE mergeInto (`intoScope: 'shared'`) — see MergeIntoOp for the
 * contract. Collapses EVERY source row of each `fromSlug`, at any scope and in
 * any workspace, onto the ONE pod-wide `scope='shared'` row of `intoSlug`.
 *
 * The same-scope path (applyMergeInto below) matches its canonical with
 * `k.scope = src.scope AND k.workspace_id IS NOT DISTINCT FROM src.workspace_id`
 * — which structurally CANNOT reach a shared target from a workspace-scoped
 * source. That is the gap this branch closes; the same-scope SQL is untouched.
 *
 * Facet instances are the payload here: a live `crm-client` facet carries the
 * relationship's own per-instance state (handoffStatus, becameClientAt, …) and
 * its workspace lens. ONLY `profile_id` moves — workspace_id / properties /
 * status / context_entity_id are never written, so the instance survives intact
 * and simply starts resolving against the shared role's schema.
 *
 * Idempotent: after a run no row of a source slug is left pointing anywhere but
 * the canonical, so a re-run selects empty sets → noop. One transaction
 * (runConversions wraps applyOp in `sql.begin`), retry-safe.
 */
async function applyMergeIntoCrossScope(
  tx: Sql,
  op: MergeIntoOp,
  destructiveTail: boolean,
  plan: FieldPlanRow[]
): Promise<OpCounts> {
  const counts: OpCounts = {
    entitiesRepointed: 0,
    facetsRepointed: 0,
    propertyDefsRepointed: 0,
    profilePropertiesRepointed: 0,
    viewsRewritten: 0,
    profilesDeactivated: 0,
  };

  const intoScope: MergeIntoScope = op.intoScope ?? "shared";
  const canonicalId = await resolveScopedCanonicalId(
    tx,
    op.intoSlug,
    intoScope
  );
  if (!canonicalId) {
    // No pod-wide target. If no data sits on the legacy slugs either, this pod
    // has nothing to move → clean no-op (ledgered, correctly). If live entities
    // or facets DO sit there, ledgering a zero-count "applied" would strand them
    // forever (a later run skips the opKey) — fail loudly instead so the op is
    // retried once the shared role is installed.
    const sources = await tx<
      Array<{
        id: string;
        slug: string;
        scope: string | null;
        workspace_id: string | null;
      }>
    >`
      SELECT id, slug, scope, workspace_id FROM profiles
      WHERE slug = ANY(${op.fromSlugs}::text[])
    `;
    await refuseStrandingNoop(
      tx,
      op,
      sources,
      `cross-scope target '${op.intoSlug}' (scope='${intoScope}') not found`
    );
    return {};
  }

  for (const from of op.fromSlugs) {
    // property_defs + profile_properties (lens re-stamped, fold-aware collision
    // guard — see repointFieldsOntoCanonical), then entities, then facets, then
    // views.
    const sources = await tx<
      Array<{ id: string; workspace_id: string | null }>
    >`
      SELECT id, workspace_id FROM profiles
      WHERE slug = ${from} AND id <> ${canonicalId}
    `;
    const fields = await repointFieldsOntoCanonical(tx, {
      canonicalId,
      sources,
      restampBaseDefs: true,
      plan,
    });
    counts.propertyDefsRepointed! += fields.defsMoved;
    counts.profilePropertiesRepointed! += fields.linksMoved;

    const ent = await tx`
      UPDATE entities e
      SET profile_id = ${canonicalId}, type = ${op.intoSlug}, updated_at = now()
      FROM profiles src
      WHERE e.profile_id = src.id AND src.slug = ${from} AND src.id <> ${canonicalId}
    `;
    counts.entitiesRepointed! += ent.count ?? 0;

    // THE payload of a role collapse. Only `profile_id` is written: the facet's
    // own workspace_id lens, per-instance `properties`, `status` and
    // `context_entity_id` are preserved verbatim. Collision-skipped against the
    // live-facet unique key (entity_id, profile_id, COALESCE(context),
    // COALESCE(workspace)) — same predicate dedupeProfileRows uses. Colliding
    // leftovers (the entity already wears the shared role in that workspace)
    // stay on the drained row and vanish with its deactivation.
    const fac = await tx`
      UPDATE entity_facets f
      SET profile_id = ${canonicalId}, updated_at = now()
      FROM profiles src
      WHERE f.profile_id = src.id AND src.slug = ${from} AND src.id <> ${canonicalId}
        AND f.deleted_at IS NULL
        AND NOT EXISTS (
          SELECT 1 FROM entity_facets f2
          WHERE f2.entity_id = f.entity_id AND f2.profile_id = ${canonicalId}
            AND f2.deleted_at IS NULL
            AND COALESCE(f2.context_entity_id, '00000000-0000-0000-0000-000000000000'::uuid)
                = COALESCE(f.context_entity_id, '00000000-0000-0000-0000-000000000000'::uuid)
            AND COALESCE(f2.workspace_id, '00000000-0000-0000-0000-000000000000'::uuid)
                = COALESCE(f.workspace_id, '00000000-0000-0000-0000-000000000000'::uuid)
        )
    `;
    counts.facetsRepointed! += fac.count ?? 0;

    const vw = await tx`
      UPDATE views v
      SET scope_profile_ids = array_replace(v.scope_profile_ids, src.id, ${canonicalId})
      FROM profiles src
      WHERE src.slug = ${from} AND src.id <> ${canonicalId}
        AND v.scope_profile_ids @> ARRAY[src.id]
    `;
    counts.viewsRewritten! += vw.count ?? 0;

    if (destructiveTail) {
      const drained = await tx<Array<{ id: string }>>`
        SELECT id FROM profiles
        WHERE slug = ${from} AND is_active = true AND id <> ${canonicalId}
      `;
      counts.profilesDeactivated! += await retireDrainedProfiles(
        tx,
        drained.map((r) => r.id),
        conversionRetirement(op.opKey, canonicalId)
      );
    }
  }

  return counts;
}

async function applyMergeInto(
  tx: Sql,
  op: MergeIntoOp,
  destructiveTail: boolean,
  plan: FieldPlanRow[]
): Promise<OpCounts> {
  if (op.intoScope !== undefined) {
    return applyMergeIntoCrossScope(tx, op, destructiveTail, plan);
  }

  const counts: OpCounts = {
    entitiesRepointed: 0,
    propertyDefsRepointed: 0,
    profilePropertiesRepointed: 0,
    viewsRewritten: 0,
    profilesDeactivated: 0,
  };

  // Source rows with NO same-scope canonical (the pairing predicate below,
  // negated) are skipped by every UPDATE here. If they hold live data, ledgering
  // this op would strand it forever — refuse the WHOLE op before any write, the
  // same refusal the cross-scope path makes. A partial apply is refused too:
  // the ledger cannot record "done except these rows".
  const unpaired = await tx<
    Array<{
      id: string;
      slug: string;
      scope: string | null;
      workspace_id: string | null;
    }>
  >`
    SELECT src.id, src.slug, src.scope, src.workspace_id
    FROM profiles src
    WHERE src.slug = ANY(${op.fromSlugs}::text[])
      AND NOT EXISTS (
        SELECT 1 FROM profiles k
        WHERE k.slug = ${op.intoSlug} AND k.scope = src.scope
          AND k.is_active = true AND k.workspace_id IS NOT DISTINCT FROM src.workspace_id
          AND k.id <> src.id
      )
  `;
  await refuseStrandingNoop(
    tx,
    op,
    unpaired,
    `no active same-scope/same-workspace '${op.intoSlug}' canonical for some source row(s)`
  );

  for (const from of op.fromSlugs) {
    // property_defs + profile_properties first, then entities, then views.
    // Same-scope: the canonical `k` shares the source's scope AND workspace, so
    // a def keeps its own lens (no re-stamp) — the fold-aware guard still holds.
    const pairs = await tx<
      Array<{ id: string; workspace_id: string | null; k_id: string }>
    >`
      SELECT src.id, src.workspace_id, k.id AS k_id
      FROM profiles src
      JOIN profiles k ON k.slug = ${op.intoSlug} AND k.scope = src.scope
        AND k.is_active = true AND k.workspace_id IS NOT DISTINCT FROM src.workspace_id
      WHERE src.slug = ${from} AND src.id <> k.id
    `;
    const byCanonical = new Map<
      string,
      Array<{ id: string; workspace_id: string | null }>
    >();
    for (const p of pairs) {
      const list = byCanonical.get(p.k_id) ?? [];
      list.push({ id: p.id, workspace_id: p.workspace_id });
      byCanonical.set(p.k_id, list);
    }
    for (const [kId, sources] of byCanonical) {
      const fields = await repointFieldsOntoCanonical(tx, {
        canonicalId: kId,
        sources,
        restampBaseDefs: false,
        plan,
      });
      counts.propertyDefsRepointed! += fields.defsMoved;
      counts.profilePropertiesRepointed! += fields.linksMoved;
    }

    const ent = await tx`
      UPDATE entities e
      SET profile_id = k.id, type = ${op.intoSlug}, updated_at = now()
      FROM profiles src
      JOIN profiles k ON k.slug = ${op.intoSlug} AND k.scope = src.scope
        AND k.is_active = true AND k.workspace_id IS NOT DISTINCT FROM src.workspace_id
      WHERE e.profile_id = src.id AND src.slug = ${from} AND src.id <> k.id
    `;
    counts.entitiesRepointed! += ent.count ?? 0;

    const vw = await tx`
      UPDATE views v
      SET scope_profile_ids = array_replace(v.scope_profile_ids, src.id, k.id)
      FROM profiles src
      JOIN profiles k ON k.slug = ${op.intoSlug} AND k.scope = src.scope
        AND k.is_active = true AND k.workspace_id IS NOT DISTINCT FROM src.workspace_id
      WHERE src.slug = ${from} AND src.id <> k.id
        AND v.scope_profile_ids @> ARRAY[src.id]
    `;
    counts.viewsRewritten! += vw.count ?? 0;

    if (destructiveTail) {
      // Same row set as the old `EXISTS (canonical)` deactivation; each drained
      // row's tombstone names ITS canonical (earliest active same-scope row).
      const drained = await sameScopeCanonicalPairs(
        tx,
        op.intoSlug,
        from,
        true
      );
      const byK = new Map<string, string[]>();
      for (const d of drained)
        byK.set(d.k_id, [...(byK.get(d.k_id) ?? []), d.id]);
      for (const [kId, ids] of byK) {
        counts.profilesDeactivated! += await retireDrainedProfiles(
          tx,
          ids,
          conversionRetirement(op.opKey, kId)
        );
      }
    }
  }

  return counts;
}

/** Two lenses overlap unless both are workspace-stamped and differ (NULL = every workspace). */
function lensesOverlap(a: string | null, b: string | null): boolean {
  return a === null || b === null || a === b;
}

async function countEntitiesWithKey(
  tx: Sql,
  profileId: string,
  key: string
): Promise<number> {
  const r = await tx<Array<{ n: number }>>`
    SELECT COUNT(*)::int AS n FROM entities
    WHERE profile_id = ${profileId} AND deleted_at IS NULL
      AND properties ? ${key}::text
  `;
  return r[0]?.n ?? 0;
}

/**
 * THE field repoint shared by dedupeProfileRows and both mergeInto paths: move
 * the source rows' property_defs, then their profile→def links, onto ONE
 * canonical profile — without widening any field's lens and without creating a
 * second field that folds to a key the canonical already shows.
 *
 * Why decisions are made in JS: the collision rule is FOLD-equality
 * (`foldPropertyKey` — the one fold the seeder and did-you-mean share), and a
 * SQL re-spelling of it would be a second fold that can drift. The writes are
 * then `UPDATE … WHERE id = ANY(decided ids) RETURNING`, and the plan rows are
 * built from those RETURNING rows — so a rolled-back dry run reports exactly
 * what the apply does.
 *
 * Rules, in order:
 *   1. Post-move lens of a source def = `restampBaseDefs`
 *      ? COALESCE(def.workspace_id, source.workspace_id)   (canonical is wider:
 *        a workspace twin's BASE def becomes that workspace's OVERLAY)
 *      : def.workspace_id                                   (same-scope merge).
 *   2. collision-skipped — some field the canonical already shows (a def it owns
 *      OR a def it links) folds to the same key in an overlapping lens. A base
 *      def overlaps every lens. `knowledgeform` vs `knowledgeForm` collides; so
 *      does an exact `status` overlay over a canonical base `status`. The def is
 *      NOT moved: it stays on the drained row and the operator sees it.
 *   3. ambiguous-skipped — two remaining source defs fold together in
 *      overlapping post-move lenses (e.g. two system-scope twins both carrying a
 *      base `type`). No winner is derivable, so neither moves (and the unique
 *      index on (slug, profile_id[, workspace_id]) is never hit mid-op).
 *   4. Links: a link to a MOVED def moves; a link to a SKIPPED def stays with it.
 *      A link to a def the sources do not own (a global def, another profile's
 *      def) is itself checked: fold collision → collision-skipped; and when
 *      `restampBaseDefs` and the source row is workspace-stamped but the def is
 *      visible pod-wide → widen-skipped (a link has no lens of its own, so moving
 *      it would add the field to the canonical in EVERY workspace). A def linked
 *      by several sources moves once.
 *
 * Plan rows: one per source-OWNED def (its link rides with it), plus one per
 * link to a def the sources do not own. NOT covered: a moved link to a foreign
 * def folding together with a moved source-owned def of the same source row
 * (both were already visible side by side on that row, so no new pair is made).
 */
async function repointFieldsOntoCanonical(
  tx: Sql,
  args: {
    canonicalId: string;
    sources: Array<{ id: string; workspace_id: string | null }>;
    restampBaseDefs: boolean;
    plan: FieldPlanRow[];
  }
): Promise<{ defsMoved: number; linksMoved: number }> {
  const { canonicalId, sources, restampBaseDefs, plan } = args;
  const sourceIds = sources.map((s) => s.id);
  const sourceWs = new Map(sources.map((s) => [s.id, s.workspace_id]));

  // Every field the canonical already shows: defs it owns + defs it links.
  const canonicalFields = await tx<
    Array<{ id: string; slug: string; workspace_id: string | null }>
  >`
    SELECT pd.id, pd.slug, pd.workspace_id FROM property_defs pd
    WHERE pd.profile_id = ${canonicalId}
    UNION
    SELECT pd.id, pd.slug, pd.workspace_id FROM profile_properties pp
    JOIN property_defs pd ON pd.id = pp.property_def_id
    WHERE pp.profile_id = ${canonicalId}
  `;
  const canonicalHit = (
    fold: string,
    lens: string | null,
    exceptDefId?: string
  ) =>
    canonicalFields.find(
      (f) =>
        f.id !== exceptDefId &&
        foldPropertyKey(f.slug) === fold &&
        lensesOverlap(f.workspace_id, lens)
    );

  const sourceDefs = await tx<
    Array<{
      id: string;
      slug: string;
      workspace_id: string | null;
      profile_id: string;
    }>
  >`
    SELECT id, slug, workspace_id, profile_id FROM property_defs
    WHERE profile_id = ANY(${sourceIds}::uuid[])
    ORDER BY slug, id
  `;
  const candidates = sourceDefs.map((d) => ({
    ...d,
    fold: foldPropertyKey(d.slug),
    lens: restampBaseDefs
      ? (d.workspace_id ?? sourceWs.get(d.profile_id) ?? null)
      : d.workspace_id,
  }));

  const rows: FieldPlanRow[] = [];
  const skippedDefIds = new Set<string>();
  const skipDef = async (
    c: (typeof candidates)[number],
    action: "collision-skipped" | "ambiguous-skipped",
    collidesWith: string
  ) => {
    skippedDefIds.add(c.id);
    rows.push({
      table: "property_defs",
      slug: c.slug,
      fromProfileId: c.profile_id,
      fromWorkspaceId: c.workspace_id,
      toWorkspaceId: c.workspace_id,
      action,
      collidesWith,
      entitiesWithKey: await countEntitiesWithKey(tx, c.profile_id, c.slug),
    });
  };

  // (2) collision with a field the canonical already shows.
  const remaining: typeof candidates = [];
  for (const c of candidates) {
    const hit = canonicalHit(c.fold, c.lens);
    if (hit) await skipDef(c, "collision-skipped", hit.slug);
    else remaining.push(c);
  }
  // (3) ambiguity among the defs that would otherwise move.
  const moveIds: string[] = [];
  for (const c of remaining) {
    const sibling = remaining.find(
      (o) => o.id !== c.id && o.fold === c.fold && lensesOverlap(o.lens, c.lens)
    );
    if (sibling) await skipDef(c, "ambiguous-skipped", sibling.slug);
    else moveIds.push(c.id);
  }

  const lensExpr = restampBaseDefs
    ? tx`COALESCE(pd.workspace_id, src.workspace_id)`
    : tx`pd.workspace_id`;
  const movedDefs = await tx<
    Array<{ id: string; slug: string; workspace_id: string | null }>
  >`
    UPDATE property_defs pd
    SET profile_id = ${canonicalId}, workspace_id = ${lensExpr}
    FROM profiles src
    WHERE pd.profile_id = src.id AND pd.id = ANY(${moveIds}::uuid[])
    RETURNING pd.id, pd.slug, pd.workspace_id
  `;
  const before = new Map(sourceDefs.map((d) => [d.id, d]));
  for (const m of movedDefs) {
    const b = before.get(m.id);
    rows.push({
      table: "property_defs",
      slug: m.slug,
      fromProfileId: b?.profile_id ?? "",
      fromWorkspaceId: b?.workspace_id ?? null,
      toWorkspaceId: m.workspace_id,
      action:
        (b?.workspace_id ?? null) === null && m.workspace_id !== null
          ? "restamped"
          : "moved",
    });
  }

  // (4) links — read AFTER the def move, so workspace_id is the post-move lens.
  const links = await tx<
    Array<{
      profile_id: string;
      property_def_id: string;
      slug: string;
      workspace_id: string | null;
    }>
  >`
    SELECT pp.profile_id, pp.property_def_id, pd.slug, pd.workspace_id
    FROM profile_properties pp
    JOIN property_defs pd ON pd.id = pp.property_def_id
    WHERE pp.profile_id = ANY(${sourceIds}::uuid[])
      AND NOT EXISTS (
        SELECT 1 FROM profile_properties pp2
        WHERE pp2.profile_id = ${canonicalId}
          AND pp2.property_def_id = pp.property_def_id
      )
    ORDER BY pd.slug, pp.profile_id
  `;
  const linkProfileIds: string[] = [];
  const linkDefIds: string[] = [];
  const foreignMoves = new Map<string, (typeof links)[number]>();
  for (const l of links) {
    if (linkDefIds.includes(l.property_def_id)) continue; // moves once
    const owned = before.has(l.property_def_id);
    if (owned) {
      if (skippedDefIds.has(l.property_def_id)) continue; // stays with its def
      linkProfileIds.push(l.profile_id);
      linkDefIds.push(l.property_def_id);
      continue;
    }
    const srcWs = sourceWs.get(l.profile_id) ?? null;
    const hit = canonicalHit(
      foldPropertyKey(l.slug),
      l.workspace_id,
      l.property_def_id
    );
    const widens = restampBaseDefs && srcWs !== null && l.workspace_id === null;
    if (hit || widens) {
      rows.push({
        table: "profile_properties",
        slug: l.slug,
        fromProfileId: l.profile_id,
        fromWorkspaceId: l.workspace_id,
        toWorkspaceId: l.workspace_id,
        action: hit ? "collision-skipped" : "widen-skipped",
        ...(hit ? { collidesWith: hit.slug } : {}),
        entitiesWithKey: await countEntitiesWithKey(tx, l.profile_id, l.slug),
      });
      continue;
    }
    linkProfileIds.push(l.profile_id);
    linkDefIds.push(l.property_def_id);
    foreignMoves.set(l.property_def_id, l);
  }

  const movedLinks = await tx<Array<{ property_def_id: string }>>`
    UPDATE profile_properties pp
    SET profile_id = ${canonicalId}
    FROM unnest(${linkProfileIds}::uuid[], ${linkDefIds}::uuid[])
      AS m(profile_id, property_def_id)
    WHERE pp.profile_id = m.profile_id AND pp.property_def_id = m.property_def_id
    RETURNING pp.property_def_id
  `;
  for (const m of movedLinks) {
    const l = foreignMoves.get(m.property_def_id);
    if (!l) continue; // a source-owned def's link — its def row speaks for it
    rows.push({
      table: "profile_properties",
      slug: l.slug,
      fromProfileId: l.profile_id,
      fromWorkspaceId: l.workspace_id,
      toWorkspaceId: l.workspace_id,
      action: "moved",
    });
  }

  plan.push(...rows);
  return { defsMoved: movedDefs.length, linksMoved: movedLinks.length };
}

/** The ops whose dry run is the apply itself, rolled back (see planByRollback). */
function opCarriesFieldPlan(
  op: ConversionOp
): op is MergeIntoOp | DedupeProfileRowsOp {
  return op.op === "mergeInto" || op.op === "dedupeProfileRows";
}

class DryRunRollback extends Error {
  constructor(
    readonly counts: OpCounts,
    readonly planDetail: FieldPlanRow[]
  ) {
    super("conversion dry run: rolling back");
  }
}

/**
 * Dry run DERIVED from the apply: run the exact apply statements inside a
 * transaction that ALWAYS rolls back, and return their counts + field plan. A
 * separately hand-written count query is how the dedupe dry run came to report
 * entities/facets while silently omitting every def and link it moved.
 *
 * Cost of the choice: the dry run takes the apply's row locks for the life of
 * the transaction and needs write privileges; it still commits nothing.
 */
async function planByRollback(
  sql: Sql,
  op: ConversionOp,
  options: RunOptions
): Promise<{ counts: OpCounts; planDetail: FieldPlanRow[] }> {
  try {
    await sql.begin(async (tx) => {
      const plan: FieldPlanRow[] = [];
      const counts = await applyOp(tx as unknown as Sql, op, options, plan);
      throw new DryRunRollback(counts, plan);
    });
  } catch (err) {
    if (err instanceof DryRunRollback) {
      return { counts: err.counts, planDetail: err.planDetail };
    }
    throw err;
  }
  throw new Error(
    `planByRollback '${op.opKey}': the dry-run transaction completed without rolling back`
  );
}

/**
 * Resolve the canonical (surviving) profile id for a same-slug dedup, and the
 * ids of the active duplicates to drain into it. `system` prefers the
 * `scope='system'` row (fallback earliest `created_at`); `earliest` takes the
 * earliest outright. Returns null canonical when the slug has no active row.
 */
export async function resolveDedupTarget(
  tx: Sql,
  slug: string,
  canonical: "system" | "earliest"
): Promise<{ canonicalId: string | null; otherCount: number }> {
  // Two complete queries rather than an interpolated ORDER BY fragment — keeps
  // the ordering literal and avoids any dynamic-fragment surprises.
  const rows =
    canonical === "system"
      ? await tx<Array<{ id: string }>>`
          SELECT id FROM profiles
          WHERE slug = ${slug} AND is_active = true
          ORDER BY (scope = 'system') DESC, created_at ASC
        `
      : await tx<Array<{ id: string }>>`
          SELECT id FROM profiles
          WHERE slug = ${slug} AND is_active = true
          ORDER BY created_at ASC
        `;
  if (rows.length === 0) return { canonicalId: null, otherCount: 0 };
  return { canonicalId: rows[0].id, otherCount: rows.length - 1 };
}

async function applyDedupeProfileRows(
  tx: Sql,
  op: DedupeProfileRowsOp,
  destructiveTail: boolean,
  plan: FieldPlanRow[]
): Promise<OpCounts> {
  const counts: OpCounts = {
    entitiesRepointed: 0,
    facetsRepointed: 0,
    propertyDefsRepointed: 0,
    profilePropertiesRepointed: 0,
    viewsRewritten: 0,
    profilesDeactivated: 0,
  };

  const { canonicalId } = await resolveDedupTarget(
    tx,
    op.slug,
    op.canonical ?? "system"
  );
  if (!canonicalId) return {}; // no active row for the slug — nothing to dedupe.

  // property_defs + profile_properties first, then entities, then facets, then
  // views. The canonical is (usually) the pod-wide system row while a duplicate
  // may be a WORKSPACE twin: its base defs are re-stamped as that workspace's
  // overlays, exactly like the cross-scope merge — never landed pod-wide.
  const sources = await tx<Array<{ id: string; workspace_id: string | null }>>`
    SELECT id, workspace_id FROM profiles
    WHERE slug = ${op.slug} AND is_active = true AND id <> ${canonicalId}
  `;
  const fields = await repointFieldsOntoCanonical(tx, {
    canonicalId,
    sources,
    restampBaseDefs: true,
    plan,
  });
  counts.propertyDefsRepointed! += fields.defsMoved;
  counts.profilePropertiesRepointed! += fields.linksMoved;

  // entities.type already equals the (shared) slug — only the profile_id fk moves.
  const ent = await tx`
    UPDATE entities e
    SET profile_id = ${canonicalId}, updated_at = now()
    FROM profiles src
    WHERE e.profile_id = src.id AND src.slug = ${op.slug}
      AND src.is_active = true AND src.id <> ${canonicalId}
  `;
  counts.entitiesRepointed! += ent.count ?? 0;

  // Facets pointing at a duplicate row (only when the slug is a role) → repoint
  // to canonical, collision-skipping against the live-facet unique index
  // (entity_id, profile_id, COALESCE(context), COALESCE(workspace)). Colliding
  // leftovers stay on the drained row and vanish with its deactivation.
  const fac = await tx`
    UPDATE entity_facets f
    SET profile_id = ${canonicalId}, updated_at = now()
    FROM profiles src
    WHERE f.profile_id = src.id AND src.slug = ${op.slug}
      AND src.is_active = true AND src.id <> ${canonicalId}
      AND f.deleted_at IS NULL
      AND NOT EXISTS (
        SELECT 1 FROM entity_facets f2
        WHERE f2.entity_id = f.entity_id AND f2.profile_id = ${canonicalId}
          AND f2.deleted_at IS NULL
          AND COALESCE(f2.context_entity_id, '00000000-0000-0000-0000-000000000000'::uuid)
              = COALESCE(f.context_entity_id, '00000000-0000-0000-0000-000000000000'::uuid)
          AND COALESCE(f2.workspace_id, '00000000-0000-0000-0000-000000000000'::uuid)
              = COALESCE(f.workspace_id, '00000000-0000-0000-0000-000000000000'::uuid)
      )
  `;
  counts.facetsRepointed! += fac.count ?? 0;

  const vw = await tx`
    UPDATE views v
    SET scope_profile_ids = array_replace(v.scope_profile_ids, src.id, ${canonicalId})
    FROM profiles src
    WHERE src.slug = ${op.slug} AND src.is_active = true AND src.id <> ${canonicalId}
      AND v.scope_profile_ids @> ARRAY[src.id]
  `;
  counts.viewsRewritten! += vw.count ?? 0;

  if (destructiveTail) {
    const drained = await tx<Array<{ id: string }>>`
      SELECT id FROM profiles
      WHERE slug = ${op.slug} AND is_active = true AND id <> ${canonicalId}
    `;
    counts.profilesDeactivated! += await retireDrainedProfiles(
      tx,
      drained.map((r) => r.id),
      conversionRetirement(op.opKey, canonicalId)
    );
  }

  return counts;
}

/**
 * dedupeRelationDefs — see the op's docstring in manifest.ts. The redundancy
 * call is `classifyRelationDefCopies` (the diagnose counter's own predicate);
 * every statement below is keyed on ONE copy id at a time.
 */
async function applyDedupeRelationDefs(
  tx: Sql,
  op: DedupeRelationDefsOp,
  destructiveTail: boolean
): Promise<OpCounts> {
  const counts: OpCounts = {
    relationDefsCollapsed: 0,
    relationDefsKept: 0,
    profileRelationsRepointed: 0,
    propertyDefRelationsRepointed: 0,
    profileRelationsMerged: 0,
    relationDefsDeleted: 0,
  };
  const slug = op.slug ?? null;
  const rows = await tx<
    Array<{
      id: string;
      slug: string;
      workspace_id: string | null;
      display_name: string;
      description: string | null;
      ui_hints: unknown;
      is_directional: boolean;
    }>
  >`
    SELECT id, slug, workspace_id, display_name, description, ui_hints, is_directional
    FROM relation_defs
    WHERE slug IN (SELECT slug FROM relation_defs WHERE workspace_id IS NULL)
      AND (${slug}::text IS NULL OR slug = ${slug}::text)
    ORDER BY slug, created_at, id
  `;
  const defs: Array<RelationDefMeaning & { id: string }> = rows.map((r) => ({
    id: r.id,
    slug: r.slug,
    workspaceId: r.workspace_id,
    displayName: r.display_name,
    description: r.description,
    uiHints: r.ui_hints,
    isDirectional: r.is_directional,
  }));

  for (const { base, redundant, kept } of classifyRelationDefCopies(defs)) {
    counts.relationDefsKept! += kept.length;
    for (const copy of redundant) {
      counts.relationDefsCollapsed! += 1;

      const pd = await tx`
        UPDATE property_defs SET relation_def_id = ${base.id}
        WHERE relation_def_id = ${copy.id}
      `;
      counts.propertyDefRelationsRepointed! += pd.count ?? 0;

      // Collision-skipped on the (source, target, relation_def) primary key:
      // an edge the pod-wide row already has stays on the copy for the tail.
      const pr = await tx`
        UPDATE profile_relations c SET relation_def_id = ${base.id}
        WHERE c.relation_def_id = ${copy.id}
          AND NOT EXISTS (
            SELECT 1 FROM profile_relations b
            WHERE b.relation_def_id = ${base.id}
              AND b.source_profile_id = c.source_profile_id
              AND b.target_profile_id = c.target_profile_id
          )
      `;
      counts.profileRelationsRepointed! += pr.count ?? 0;

      if (!destructiveTail) continue;

      // Fold each colliding edge into its pod-wide twin (fill-if-absent of the
      // bound property def; the survivor's order + metadata win), then drop it.
      await tx`
        UPDATE profile_relations b SET property_def_id = c.property_def_id
        FROM profile_relations c
        WHERE c.relation_def_id = ${copy.id}
          AND b.relation_def_id = ${base.id}
          AND b.source_profile_id = c.source_profile_id
          AND b.target_profile_id = c.target_profile_id
          AND b.property_def_id IS NULL
          AND c.property_def_id IS NOT NULL
      `;
      const merged = await tx`
        DELETE FROM profile_relations c
        WHERE c.relation_def_id = ${copy.id}
          AND EXISTS (
            SELECT 1 FROM profile_relations b
            WHERE b.relation_def_id = ${base.id}
              AND b.source_profile_id = c.source_profile_id
              AND b.target_profile_id = c.target_profile_id
          )
      `;
      counts.profileRelationsMerged! += merged.count ?? 0;

      // Never let the delete cascade: anything still pointing at the copy here
      // is a reference the repoint did not cover — refuse, roll back.
      const left = await tx<Array<{ edges: number; props: number }>>`
        SELECT
          (SELECT COUNT(*)::int FROM profile_relations WHERE relation_def_id = ${copy.id}) AS edges,
          (SELECT COUNT(*)::int FROM property_defs WHERE relation_def_id = ${copy.id}) AS props
      `;
      const { edges = 0, props = 0 } = left[0] ?? {};
      if (edges > 0 || props > 0) {
        throw new Error(
          `dedupeRelationDefs '${op.opKey}': relation def ${copy.id} ('${copy.slug}', workspace ${copy.workspaceId}) still has ${edges} profile_relations and ${props} property_defs after the repoint — refusing to delete it (the delete would cascade them).`
        );
      }
      const del = await tx`DELETE FROM relation_defs WHERE id = ${copy.id}`;
      counts.relationDefsDeleted! += del.count ?? 0;
    }
  }
  return counts;
}

/**
 * The seeds a template wrote itself that nobody has touched since: the rows
 * `reconcileEntityScope` with `seedsOnly` may move without asking. ONE
 * predicate, read by the apply and by its dry run, so the count a person is
 * shown and the rows moved cannot differ. `e` is the entity, `p` its kind.
 *
 * Untouched means all of:
 *  - the onboarding scaffold marker and a system author (what the template
 *    installer stamps; a person's record never has both);
 *  - no fact about it but its creation (an edit, a status move, a delete leave
 *    an event), and `updated_at` still at its creation;
 *  - no comment (a message linked to it), no proposal naming it, no role on it;
 *  - every link on it is to another untouched seed of the same space, written
 *    within minutes of the seeds themselves (the installer's own edges): any
 *    other link, a project filing, a person's reference, is a thing that
 *    depends on where the record is, so the record stays and is asked about.
 */
function untouchedSeedWhere(s: Sql) {
  // read-guard: one indexed probe (idx_events_subject) per scaffold seed, only the few rows the cheap marker tests leave, in a boot conversion that is ledgered once; "never edited" is the absence of any event, so no time floor can apply
  return s`
    e.workspace_id IS NOT NULL
    AND e.deleted_at IS NULL
    AND e.system_data ->> 'onboardingScaffold' = 'true'
    AND e.created_by_kind = 'system'
    AND e.updated_at <= e.created_at + interval '5 seconds'
    AND NOT EXISTS (
      SELECT 1 FROM events ev
      WHERE ev.subject_id = e.id::text AND ev.type NOT LIKE '%.create.%'
    )
    AND NOT EXISTS (
      SELECT 1 FROM message_links ml
      WHERE ml.target_type = 'entity' AND ml.target_id = e.id
    )
    AND NOT EXISTS (
      SELECT 1 FROM proposals pr
      WHERE pr.target_type = 'entity' AND pr.target_id = e.id::text
    )
    AND NOT EXISTS (
      SELECT 1 FROM entity_facets f
      WHERE f.entity_id = e.id AND f.deleted_at IS NULL
    )
    AND NOT EXISTS (
      SELECT 1 FROM relations r
      LEFT JOIN entities o
        ON o.id = CASE WHEN r.source_entity_id = e.id
                       THEN r.target_entity_id ELSE r.source_entity_id END
      WHERE (r.source_entity_id = e.id OR r.target_entity_id = e.id)
        AND NOT (
          o.id IS NOT NULL
          AND o.system_data ->> 'onboardingScaffold' = 'true'
          AND (o.workspace_id = e.workspace_id OR o.home_workspace_id = e.workspace_id)
          AND r.created_at <= GREATEST(e.created_at, o.created_at) + interval '5 minutes'
        )
    )
  `;
}

async function applyReconcileEntityScope(
  tx: Sql,
  op: ReconcileEntityScopeOp
): Promise<OpCounts> {
  if (op.seedsOnly) {
    // The create door's placement for a pod-wide record filed from a space:
    // lens NULL, HOME the space it sits in, so the same people read it.
    const res = await tx`
      UPDATE entities e
      SET home_workspace_id = e.workspace_id, workspace_id = NULL, updated_at = now()
      FROM profiles p
      WHERE e.profile_id = p.id AND p.entity_scope = 'pod'
        AND (${op.slug ?? null}::text IS NULL OR p.slug = ${op.slug ?? null}::text)
        AND ${untouchedSeedWhere(tx)}
    `;
    const moved = res.count ?? 0;
    return moved > 0 ? { entitiesRescoped: moved } : {};
  }
  // Pod→NULL only: an entity on a pod-scope profile that still carries a stamped
  // workspace_id gets it re-nulled. Optional slug narrows to one kind.
  const res = op.slug
    ? await tx`
        UPDATE entities e
        SET workspace_id = NULL, updated_at = now()
        FROM profiles p
        WHERE e.profile_id = p.id AND p.entity_scope = 'pod'
          AND p.slug = ${op.slug}
          AND e.workspace_id IS NOT NULL AND e.deleted_at IS NULL
      `
    : await tx`
        UPDATE entities e
        SET workspace_id = NULL, updated_at = now()
        FROM profiles p
        WHERE e.profile_id = p.id AND p.entity_scope = 'pod'
          AND e.workspace_id IS NOT NULL AND e.deleted_at IS NULL
      `;
  const n = res.count ?? 0;
  return n > 0 ? { entitiesRescoped: n } : {};
}

/**
 * W2b role principle backfill. See ReconcileFacetScopeOp for the contract.
 * One statement picks, per (entity, profile, ctx) group of LENSED live facets
 * on a shared/system role that has NO pod-wide live row yet, the earliest row
 * and re-nulls its lens — so the live unique key can never be violated. The
 * remaining lensed rows of those roles are counted as parked (left as-is).
 */
async function applyReconcileFacetScope(
  tx: Sql,
  op: ReconcileFacetScopeOp
): Promise<OpCounts> {
  const slug = op.slug ?? null;
  const res = await tx`
    UPDATE entity_facets f
    SET workspace_id = NULL, updated_at = now()
    WHERE f.id IN (
      SELECT DISTINCT ON (
          lf.entity_id, lf.profile_id,
          COALESCE(lf.context_entity_id, '00000000-0000-0000-0000-000000000000'::uuid)
        ) lf.id
      FROM entity_facets lf
      JOIN profiles p ON p.id = lf.profile_id
      WHERE lf.deleted_at IS NULL
        AND lf.workspace_id IS NOT NULL
        AND p.profile_kind = 'role'
        AND p.scope IN ('shared', 'system')
        AND p.role_category IS DISTINCT FROM ${WORKSPACE_MEMBERSHIP_ROLE_CATEGORY}::text
        AND (${slug}::text IS NULL OR p.slug = ${slug}::text)
        AND NOT EXISTS (
          SELECT 1 FROM entity_facets pw
          WHERE pw.entity_id = lf.entity_id
            AND pw.profile_id = lf.profile_id
            AND pw.deleted_at IS NULL
            AND pw.workspace_id IS NULL
            AND COALESCE(pw.context_entity_id, '00000000-0000-0000-0000-000000000000'::uuid)
              = COALESCE(lf.context_entity_id, '00000000-0000-0000-0000-000000000000'::uuid)
        )
      ORDER BY
        lf.entity_id, lf.profile_id,
        COALESCE(lf.context_entity_id, '00000000-0000-0000-0000-000000000000'::uuid),
        lf.created_at ASC, lf.id ASC
    )
  `;
  const parked = await countLensedSharedRoleFacets(tx, slug);
  const n = res.count ?? 0;
  return {
    ...(n > 0 ? { facetsRescoped: n } : {}),
    ...(parked > 0 ? { facetsParked: parked } : {}),
  };
}

/** Live lensed facets still on a shared/system role (the parked remainder). */
async function countLensedSharedRoleFacets(
  sql: Sql,
  slug: string | null
): Promise<number> {
  const r = await sql<Array<{ n: number }>>`
    SELECT COUNT(*)::int AS n FROM entity_facets f
    JOIN profiles p ON p.id = f.profile_id
    WHERE f.deleted_at IS NULL AND f.workspace_id IS NOT NULL
      AND p.profile_kind = 'role' AND p.scope IN ('shared', 'system')
      AND p.role_category IS DISTINCT FROM ${WORKSPACE_MEMBERSHIP_ROLE_CATEGORY}::text
      AND (${slug}::text IS NULL OR p.slug = ${slug}::text)
  `;
  return r[0]?.n ?? 0;
}

/**
 * Remap a legacy property's VALUES onto a target key, then strip the legacy key.
 * See RemapPropertyValuesOp for the contract. One transaction (runConversions
 * wraps applyOp in `sql.begin`); idempotent (the `sourceKey` strip AND the
 * ledgered opKey each guard a re-run); non-destructive.
 *
 * The valueMap round-trips through a jsonb OBJECT (buildValueMapJson): the text
 * param + a server-side `::jsonb` cast decodes exactly once — NEVER sql.json()
 * (banned in this module; see recordLedger header). `mapObj ? value` gates the
 * UPDATE to source values that HAVE a mapping (unmapped rows are left alone);
 * `mapObj -> value` supplies the mapped result. The "prefer existing target"
 * rule keeps a terminal/proposal `targetKey` rather than clobbering it with the
 * coarser folded value.
 */
export async function applyRemapPropertyValues(
  tx: Sql,
  op: RemapPropertyValuesOp
): Promise<OpCounts> {
  const mapJson = buildValueMapJson(op.valueMap);
  const preferValues = op.preferTargetValues ?? [];

  const res = await tx`
    UPDATE entities e
    SET properties =
          (COALESCE(e.properties, '{}'::jsonb) - ${op.sourceKey})
          || jsonb_build_object(
               -- key is a variadic any-typed arg; a bare string bind is untyped
               -- at plan time (could not determine data type of parameter $N) —
               -- cast it, like the file's other jsonb_build_object calls.
               ${op.targetKey}::text,
               CASE
                 WHEN e.properties ? ${op.targetKey}::text
                   AND (e.properties->>${op.targetKey}) = ANY(${preferValues}::text[])
                 THEN e.properties -> ${op.targetKey}
                 ELSE ${mapJson}::jsonb -> (e.properties->>${op.sourceKey})
               END
             ),
        updated_at = now()
    FROM profiles p
    WHERE e.profile_id = p.id AND p.slug = ${op.slug}
      AND e.deleted_at IS NULL
      AND e.properties ? ${op.sourceKey}::text
      AND ${mapJson}::jsonb ? (e.properties->>${op.sourceKey})
  `;
  const n = res.count ?? 0;
  return n > 0 ? { entitiesRemapped: n } : {};
}

/**
 * `requireTargetDef`: a key move lands only on a field the target declares
 * (the property doors' rule). With values to move and no `targetKey` def linked
 * to the target profile (the facet's role, or the kind itself), the op must
 * WAIT: returns what it waits for ("target def missing: …"), and the run
 * defers it unledgered, so it applies on the first run after the template
 * reconcile adds the field. A backend release and a catalog publish land in
 * either order. Nothing to move, or the field exists: null (apply).
 */
async function missingTargetDef(
  sql: Sql,
  op: ConversionOp
): Promise<string | null> {
  if (op.op !== "moveBasePropertyToFacet" && op.op !== "renamePropertyKey")
    return null;
  if (!op.requireTargetDef) return null;
  const profileSlug =
    op.op === "moveBasePropertyToFacet" ? op.facetSlug : op.slug;
  const targetKey =
    op.op === "moveBasePropertyToFacet"
      ? (op.targetKey ?? op.sourceKey)
      : op.targetKey;
  const declared = await sql<Array<{ n: number }>>`
    SELECT COUNT(*)::int AS n
    FROM profile_properties pp
    JOIN profiles p ON p.id = pp.profile_id AND p.slug = ${profileSlug}
    JOIN property_defs d ON d.id = pp.property_def_id AND d.slug = ${targetKey}
  `;
  if ((declared[0]?.n ?? 0) > 0) return null;
  const toMove =
    op.op === "moveBasePropertyToFacet"
      ? await sql<Array<{ n: number }>>`
          SELECT COUNT(*)::int AS n FROM entities e
          JOIN profiles p ON p.id = e.profile_id AND p.slug = ${op.slug}
          WHERE e.deleted_at IS NULL
            AND COALESCE(e.properties->>${op.sourceKey}, '') <> ''
            AND EXISTS (
              SELECT 1 FROM entity_facets f
              JOIN profiles fp ON fp.id = f.profile_id
              WHERE f.entity_id = e.id AND fp.slug = ${op.facetSlug} AND f.deleted_at IS NULL
            )
        `
      : await sql<Array<{ n: number }>>`
          SELECT COUNT(*)::int AS n FROM entities e
          JOIN profiles p ON p.id = e.profile_id AND p.slug = ${op.slug}
          WHERE e.deleted_at IS NULL
            AND COALESCE(e.properties->>${op.sourceKey}, '') <> ''
        `;
  const n = toMove[0]?.n ?? 0;
  if (n === 0) return null;
  return (
    `target def missing: ${n} value(s) of '${op.sourceKey}' wait for '${profileSlug}.${targetKey}' ` +
    `to be declared (the template reconcile adds it); retried on the next run`
  );
}

/**
 * Keep each dropped value on its entity, `system_data.droppedByConversion
 * [<opKey>][<key>]`, and list it on the op's report: a move that keeps the
 * target's value never loses the other one silently.
 */
async function recordDropped(
  tx: Sql,
  opKey: string,
  rows: DroppedValue[],
  dropped: DroppedValue[]
): Promise<void> {
  for (const d of rows) {
    await tx`
      UPDATE entities e
      SET system_data = COALESCE(e.system_data, '{}'::jsonb)
        || jsonb_build_object('droppedByConversion',
             COALESCE(e.system_data->'droppedByConversion', '{}'::jsonb)
             || jsonb_build_object(${opKey}::text,
                  COALESCE(e.system_data->'droppedByConversion'->${opKey}::text, '{}'::jsonb)
                  || jsonb_build_object(${d.key}::text, ${JSON.stringify(d.value)}::jsonb)))
      WHERE e.id = ${d.entityId}
    `;
  }
  dropped.push(...rows);
}

/**
 * Move a BASE entity property onto a currently-worn facet's own properties,
 * then strip the base key. See MoveBasePropertyToFacetOp for the contract.
 * One transaction (runConversions wraps applyOp in `sql.begin`), idempotent,
 * retry-safe; never loses data: an entity without the target facet keeps its
 * base value untouched and is counted, and a base value the facet's own value
 * outranks is recorded (`recordDropped`), never silently dropped.
 *
 * "Empty" is one rule on both sides: a key that is absent, JSON null or "".
 * Every step selects the facet by its profile SLUG, so a facet on any row of
 * the role receives what the strip removes.
 */
export async function applyMoveBasePropertyToFacet(
  tx: Sql,
  op: MoveBasePropertyToFacetOp,
  dropped: DroppedValue[] = []
): Promise<OpCounts> {
  const targetKey = op.targetKey ?? op.sourceKey;
  const counts: OpCounts = {};

  // Conflicts, read before any write: the facet holds a DIFFERENT non-empty
  // value. The facet's value wins; the base value is recorded, then stripped.
  const conflicts = await tx<
    Array<{
      entity_id: string;
      facet_id: string;
      value: unknown;
      kept: unknown;
    }>
  >`
    SELECT e.id AS entity_id, f.id AS facet_id,
           e.properties->${op.sourceKey}::text AS value,
           f.properties->${targetKey}::text AS kept
    FROM entities e
    JOIN profiles p ON p.id = e.profile_id AND p.slug = ${op.slug}
    JOIN entity_facets f ON f.entity_id = e.id AND f.deleted_at IS NULL
    JOIN profiles fp ON fp.id = f.profile_id AND fp.slug = ${op.facetSlug}
    WHERE e.deleted_at IS NULL
      AND COALESCE(e.properties->>${op.sourceKey}, '') <> ''
      AND COALESCE(f.properties->>${targetKey}, '') <> ''
      AND (f.properties->${targetKey}::text) IS DISTINCT FROM (e.properties->${op.sourceKey}::text)
    ORDER BY e.id, f.id
  `;
  if (conflicts.length > 0) {
    await recordDropped(
      tx,
      op.opKey,
      conflicts.map((c) => ({
        entityId: c.entity_id,
        facetId: c.facet_id,
        key: op.sourceKey,
        value: c.value,
        keptKey: targetKey,
        kept: c.kept,
      })),
      dropped
    );
    counts.valuesDropped = conflicts.length;
  }

  // (a) copy the base value (verbatim JSON) onto every live facet of the role
  // whose own value is empty; a facet value is never clobbered.
  const moved = await tx`
    UPDATE entity_facets f
    SET properties = COALESCE(f.properties, '{}'::jsonb)
          || jsonb_build_object(${targetKey}::text, e.properties->${op.sourceKey}::text),
        updated_at = now()
    FROM entities e, profiles p, profiles fp
    WHERE f.entity_id = e.id
      AND p.id = e.profile_id AND p.slug = ${op.slug}
      AND fp.id = f.profile_id AND fp.slug = ${op.facetSlug}
      AND f.deleted_at IS NULL AND e.deleted_at IS NULL
      AND COALESCE(e.properties->>${op.sourceKey}, '') <> ''
      AND COALESCE(f.properties->>${targetKey}, '') = ''
  `;
  if (moved.count) counts.facetPropertiesMoved = moved.count;

  // (b) strip the base key from every entity wearing a LIVE facet of
  // facetSlug — regardless of whether (a) actually wrote (an existing facet
  // value already held it). Entities WITHOUT that facet are left untouched.
  const stripped = await tx`
    UPDATE entities e
    SET properties = properties - ${op.sourceKey}::text, updated_at = now()
    FROM profiles p
    WHERE e.profile_id = p.id AND p.slug = ${op.slug}
      AND e.deleted_at IS NULL
      AND e.properties ? ${op.sourceKey}::text
      AND (e.properties->>${op.sourceKey}) <> ''
      AND EXISTS (
        SELECT 1 FROM entity_facets f
        JOIN profiles fp ON fp.id = f.profile_id
        WHERE f.entity_id = e.id AND fp.slug = ${op.facetSlug} AND f.deleted_at IS NULL
      )
  `;
  if (stripped.count) counts.entitiesBasePropertyStripped = stripped.count;

  // (c) count entities left behind — source value present, no live target
  // facet — so the run surfaces how many still need a manual call.
  const skipped = await tx<Array<{ n: number }>>`
    SELECT COUNT(*)::int AS n FROM entities e
    JOIN profiles p ON p.id = e.profile_id AND p.slug = ${op.slug}
    WHERE e.deleted_at IS NULL
      AND e.properties ? ${op.sourceKey}::text
      AND (e.properties->>${op.sourceKey}) <> ''
      AND NOT EXISTS (
        SELECT 1 FROM entity_facets f
        JOIN profiles fp ON fp.id = f.profile_id
        WHERE f.entity_id = e.id AND fp.slug = ${op.facetSlug} AND f.deleted_at IS NULL
      )
  `;
  if (skipped[0]?.n) counts.entitiesSkippedNoFacet = skipped[0].n;

  return counts;
}

/**
 * Rename an entity property key. See RenamePropertyKeyOp for the contract.
 * ONE statement: the CTE picks the rows (same scoping as
 * applyRemapPropertyValues — every profile row of `slug`, live entities only,
 * carrying `sourceKey`) and records whether each already had a NON-EMPTY
 * `targetKey` (absent, JSON null and "" are empty: the source fills them); the
 * UPDATE rewrites them and RETURNs that flag, so both counts come from the
 * rows actually written. `->` carries the value verbatim (any JSON type).
 * A conflict whose losing value differs from the kept one is recorded
 * (`recordDropped`). Idempotent: the strip empties the selection for a re-run.
 */
export async function applyRenamePropertyKey(
  tx: Sql,
  op: RenamePropertyKeyOp,
  dropped: DroppedValue[] = []
): Promise<OpCounts> {
  const keepTarget = op.onConflict === "keepTarget";
  const prependSource = op.onConflict === "prependSource";
  const r = await tx<
    Array<{
      id: string;
      had_target: boolean;
      source: unknown;
      target: unknown;
    }>
  >`
    WITH picked AS (
      SELECT e.id,
             (COALESCE(e.properties->>${op.targetKey}, '') <> '') AS had_target,
             e.properties->${op.sourceKey}::text AS source,
             e.properties->${op.targetKey}::text AS target
      FROM entities e
      JOIN profiles p ON p.id = e.profile_id AND p.slug = ${op.slug}
      WHERE e.deleted_at IS NULL
        AND e.properties ? ${op.sourceKey}::text
    ),
    written AS (
      UPDATE entities e
      SET properties = CASE
            WHEN picked.had_target AND ${keepTarget}::boolean
              THEN e.properties - ${op.sourceKey}::text
            -- prependSource: the source text becomes the first paragraph of the
            -- target. Nothing is discarded; a target that already opens with
            -- the source (a re-run, or the same words) is not doubled.
            WHEN picked.had_target AND ${prependSource}::boolean
              THEN (e.properties - ${op.sourceKey}::text)
                || jsonb_build_object(${op.targetKey}::text,
                     CASE
                       WHEN (e.properties ->> ${op.targetKey}::text) = (e.properties ->> ${op.sourceKey}::text)
                         OR left(e.properties ->> ${op.targetKey}::text,
                                 length((e.properties ->> ${op.sourceKey}::text) || E'\n\n'))
                            = (e.properties ->> ${op.sourceKey}::text) || E'\n\n'
                         THEN e.properties -> ${op.targetKey}::text
                       ELSE to_jsonb((e.properties ->> ${op.sourceKey}::text) || E'\n\n'
                                     || (e.properties ->> ${op.targetKey}::text))
                     END)
            ELSE (e.properties - ${op.sourceKey}::text)
              || jsonb_build_object(${op.targetKey}::text, e.properties -> ${op.sourceKey}::text)
          END,
          updated_at = now()
      FROM picked
      WHERE e.id = picked.id
      RETURNING picked.id, picked.had_target, picked.source, picked.target
    )
    SELECT id, had_target, source, target FROM written ORDER BY id
  `;
  const counts: OpCounts = {};
  const renamed = r.length;
  const conflicts = r.filter((row) => row.had_target);
  if (renamed) counts.entitiesKeyRenamed = renamed;
  // A prepend discards nothing, so it is not a conflict.
  if (conflicts.length && !prependSource)
    counts.entitiesKeyConflicts = conflicts.length;
  if (!prependSource) {
    // The losing side of a conflict, when it differs from the kept value.
    const lost = conflicts
      .filter(
        (row) => JSON.stringify(row.source) !== JSON.stringify(row.target)
      )
      .map((row) =>
        keepTarget
          ? {
              entityId: row.id,
              key: op.sourceKey,
              value: row.source,
              keptKey: op.targetKey,
              kept: row.target,
            }
          : {
              entityId: row.id,
              key: op.targetKey,
              value: row.target,
              keptKey: op.sourceKey,
              kept: row.source,
            }
      );
    if (lost.length > 0) {
      await recordDropped(tx, op.opKey, lost, dropped);
      counts.valuesDropped = lost.length;
    }
  }
  return counts;
}

/**
 * remapPropertyValues for a role's facet instances. See
 * RemapFacetPropertyValuesOp. Two shapes: an IN-PLACE value remap (sourceKey
 * === targetKey) and a key MOVE (source stripped; a preferred existing target
 * value wins).
 */
export async function applyRemapFacetPropertyValues(
  tx: Sql,
  op: RemapFacetPropertyValuesOp
): Promise<OpCounts> {
  const mapJson = buildValueMapJson(op.valueMap);
  const preferValues = op.preferTargetValues ?? [];
  const res =
    op.sourceKey === op.targetKey
      ? await tx`
          UPDATE entity_facets f
          SET properties = f.properties || jsonb_build_object(
                ${op.targetKey}::text, ${mapJson}::jsonb -> (f.properties->>${op.sourceKey})
              ),
              updated_at = now()
          FROM profiles p
          WHERE f.profile_id = p.id AND p.slug = ${op.slug}
            AND f.deleted_at IS NULL
            AND f.properties ? ${op.sourceKey}::text
            AND ${mapJson}::jsonb ? (f.properties->>${op.sourceKey})
        `
      : await tx`
          UPDATE entity_facets f
          SET properties = (COALESCE(f.properties, '{}'::jsonb) - ${op.sourceKey}::text)
                || jsonb_build_object(
                     ${op.targetKey}::text,
                     CASE
                       WHEN f.properties ? ${op.targetKey}::text
                         AND (f.properties->>${op.targetKey}) = ANY(${preferValues}::text[])
                       THEN f.properties -> ${op.targetKey}::text
                       ELSE ${mapJson}::jsonb -> (f.properties->>${op.sourceKey})
                     END
                   ),
              updated_at = now()
          FROM profiles p
          WHERE f.profile_id = p.id AND p.slug = ${op.slug}
            AND f.deleted_at IS NULL
            AND f.properties ? ${op.sourceKey}::text
            AND ${mapJson}::jsonb ? (f.properties->>${op.sourceKey})
        `;
  const n = res.count ?? 0;
  return n > 0 ? { facetsRemapped: n } : {};
}

/**
 * Fold a state-as-role into a status value of another role. See
 * FoldRoleIntoStatusOp. One transaction (runConversions wraps applyOp); a
 * folded source facet is soft-deleted, never hard-deleted.
 */
export async function applyFoldRoleIntoStatus(
  tx: Sql,
  op: FoldRoleIntoStatusOp,
  destructiveTail: boolean
): Promise<OpCounts> {
  const counts: OpCounts = {};
  const mappingJson = buildValueMapJson(op.propertyMapping);
  const retire = async (entityIds: string[], into: string): Promise<number> => {
    if (entityIds.length === 0) return 0;
    const r = await tx`
      UPDATE entity_facets ff
      SET deleted_at = now(), updated_at = now(),
          metadata = COALESCE(ff.metadata, '{}'::jsonb)
            || jsonb_build_object('foldedInto', ${into}::text, 'conversion', ${op.opKey}::text)
      FROM profiles fp
      WHERE ff.profile_id = fp.id AND fp.slug = ${op.slug}
        AND ff.deleted_at IS NULL AND ff.entity_id = ANY(${entityIds}::uuid[])
    `;
    return r.count ?? 0;
  };
  let deactivated = 0;

  // (a) Targets in order: the first role the entity already wears takes it.
  for (const t of op.targets) {
    const rows = await tx<Array<{ entity_id: string }>>`
      WITH src AS (
        SELECT DISTINCT ON (ff.entity_id) ff.entity_id, ff.properties AS fprops
        FROM entity_facets ff
        JOIN profiles fp ON fp.id = ff.profile_id AND fp.slug = ${op.slug}
        WHERE ff.deleted_at IS NULL
          AND EXISTS (
            SELECT 1 FROM entity_facets tf
            JOIN profiles tp ON tp.id = tf.profile_id AND tp.slug = ${t.role}
            WHERE tf.entity_id = ff.entity_id AND tf.deleted_at IS NULL
          )
        ORDER BY ff.entity_id, ff.id
      ),
      mapped AS (
        SELECT src.entity_id,
               COALESCE((
                 SELECT jsonb_object_agg(m.value, src.fprops -> m.key)
                 FROM jsonb_each_text(${mappingJson}::jsonb) m
                 WHERE COALESCE(src.fprops, '{}'::jsonb) ? m.key
               ), '{}'::jsonb) AS extra
        FROM src
      )
      UPDATE entity_facets tf
      SET properties = mapped.extra || COALESCE(tf.properties, '{}'::jsonb)
            || jsonb_build_object(${t.statusKey}::text, ${t.value}::text),
          updated_at = now()
      FROM mapped, profiles tp
      WHERE tf.entity_id = mapped.entity_id AND tf.profile_id = tp.id
        AND tp.slug = ${t.role} AND tf.deleted_at IS NULL
      RETURNING tf.entity_id
    `;
    const ids = [...new Set(rows.map((r) => r.entity_id))];
    counts.facetsFolded = (counts.facetsFolded ?? 0) + ids.length;
    deactivated += await retire(ids, t.role);
  }

  // (b) No target worn: attach targets[0], or park.
  const left = await tx<
    Array<{
      id: string;
      entity_id: string;
      user_id: string;
      workspace_id: string | null;
      context_entity_id: string | null;
      properties: Record<string, unknown> | null;
    }>
  >`
    SELECT ff.id, ff.entity_id, ff.user_id, ff.workspace_id, ff.context_entity_id, ff.properties
    FROM entity_facets ff
    JOIN profiles fp ON fp.id = ff.profile_id AND fp.slug = ${op.slug}
    WHERE ff.deleted_at IS NULL
    ORDER BY ff.entity_id, ff.id
  `;
  if (left.length > 0 && op.whenNoTarget === "park") {
    counts.facetsParked = left.length;
  } else if (left.length > 0) {
    const first = op.targets[0]!;
    const attachedEntities: string[] = [];
    for (const f of left) {
      const targetId = await resolveTargetProfileId(
        tx,
        first.role,
        f.workspace_id
      );
      if (!targetId) {
        counts.facetsParked = (counts.facetsParked ?? 0) + 1;
        continue;
      }
      const props: Record<string, unknown> = {};
      for (const [from, to] of Object.entries(op.propertyMapping ?? {})) {
        if (f.properties && from in f.properties)
          props[to] = f.properties[from];
      }
      props[first.statusKey] = first.value;
      // The entity wears no target facet at all (set (a) took every one that
      // did), so this cannot collide with the live-facet unique key — except a
      // second source facet of the SAME entity in the SAME lens, guarded here.
      const ins = await tx`
        INSERT INTO entity_facets
          (entity_id, profile_id, user_id, workspace_id, context_entity_id, properties, metadata)
        SELECT ${f.entity_id}::uuid, ${targetId}::uuid, ${f.user_id}, ${f.workspace_id}::uuid,
               ${f.context_entity_id}::uuid, ${JSON.stringify(props)}::jsonb,
               jsonb_build_object('convertedFrom', ${op.slug}::text, 'conversion', ${op.opKey}::text)
        WHERE NOT EXISTS (
          SELECT 1 FROM entity_facets x
          WHERE x.entity_id = ${f.entity_id}::uuid AND x.profile_id = ${targetId}::uuid
            AND x.deleted_at IS NULL
            AND x.workspace_id IS NOT DISTINCT FROM ${f.workspace_id}::uuid
            AND x.context_entity_id IS NOT DISTINCT FROM ${f.context_entity_id}::uuid
        )
      `;
      counts.facetsCreated = (counts.facetsCreated ?? 0) + (ins.count ?? 0);
      attachedEntities.push(f.entity_id);
    }
    deactivated += await retire([...new Set(attachedEntities)], first.role);
  }
  if (deactivated > 0) counts.facetsDeactivated = deactivated;

  // Destructive tail: retire the drained role row(s).
  if (destructiveTail) {
    const drained = await tx<Array<{ id: string }>>`
      SELECT p.id FROM profiles p
      WHERE p.slug = ${op.slug} AND p.is_active = true
        AND NOT EXISTS (
          SELECT 1 FROM entity_facets f WHERE f.profile_id = p.id AND f.deleted_at IS NULL
        )
    `;
    const n = await retireDrainedProfiles(
      tx,
      drained.map((r) => r.id),
      { at: new Date().toISOString(), reason: `conversion:${op.opKey}` }
    );
    if (n > 0) counts.profilesDeactivated = n;
  }
  return counts;
}

/** Forward-only by CATEGORY (open < active < done; paused / lost never left). */
const BOOKING_FORWARD_RANK: Record<string, number> = {
  open: 0,
  active: 1,
  done: 2,
};

/**
 * Booking-made draft deals → leads. See FoldBookingDealIntoLeadOp. One
 * transaction (runConversions wraps applyOp); the lead facet's status columns
 * follow through the engine's re-projection of the touched profiles.
 */
export async function applyFoldBookingDealIntoLead(
  tx: Sql,
  op: FoldBookingDealIntoLeadOp,
  destructiveTail: boolean
): Promise<OpCounts> {
  const counts: OpCounts = {};
  const bump = (k: keyof OpCounts, n = 1) => {
    if (n) counts[k] = ((counts[k] as number | undefined) ?? 0) + n;
  };
  const deals = await tx<
    Array<{
      id: string;
      user_id: string;
      workspace_id: string | null;
      properties: Record<string, unknown>;
      foreign_edges: number;
    }>
  >`
    SELECT e.id, e.user_id, e.workspace_id, e.properties,
      (SELECT count(*)::int FROM relations r
        WHERE (r.source_entity_id = e.id OR r.target_entity_id = e.id)
          AND NOT (r.type = ${op.relations.dealLink} AND r.target_entity_id = e.id)
      ) AS foreign_edges
    FROM entities e
    JOIN profiles p ON p.id = e.profile_id AND p.slug = ${op.slug}
    WHERE e.deleted_at IS NULL
      AND e.properties->>'source' = ${op.source}
      AND COALESCE(e.properties->>'calBookingUid', '') <> ''
    ORDER BY e.id
  `;
  const allowed = new Set(op.untouched.keys);
  const archive: string[] = [];
  for (const d of deals) {
    const props = d.properties ?? {};
    const statusKeys = Object.keys(op.untouched.status).filter(
      (k) => props[k] !== undefined
    );
    const untouched =
      d.foreign_edges === 0 &&
      Object.keys(props).every((k) => allowed.has(k)) &&
      statusKeys.length > 0 &&
      statusKeys.every((k) => props[k] === op.untouched.status[k]);
    if (!untouched) {
      bump("dealsKeptEdited");
      continue;
    }
    const linked = await tx<Array<{ id: string; slug: string }>>`
      SELECT s.id, sp.slug FROM relations r
      JOIN entities s ON s.id = r.source_entity_id AND s.deleted_at IS NULL
      JOIN profiles sp ON sp.id = s.profile_id
      WHERE r.target_entity_id = ${d.id}::uuid AND r.type = ${op.relations.dealLink}
        AND sp.slug IN (${op.lead.personSlug}, ${op.companySlug})
      ORDER BY r.created_at, s.id
    `;
    const person = linked.find((l) => l.slug === op.lead.personSlug);
    if (!person) {
      bump("dealsKeptNoPerson");
      continue;
    }
    const company = linked.find((l) => l.slug === op.companySlug);

    // (1) The lead role at the booking status — attach, or forward only.
    const leadProfile = await resolveTargetProfileId(
      tx,
      op.lead.role,
      d.workspace_id
    );
    if (!leadProfile) {
      bump("dealsKeptNoPerson");
      continue;
    }
    const facets = await tx<Array<{ id: string; current: string | null }>>`
      SELECT f.id, f.properties->>${op.lead.statusKey} AS current
      FROM entity_facets f
      WHERE f.entity_id = ${person.id}::uuid AND f.profile_id = ${leadProfile}::uuid
        AND f.deleted_at IS NULL
    `;
    if (facets.length === 0) {
      const ins = await tx`
        INSERT INTO entity_facets (entity_id, profile_id, user_id, workspace_id, properties, metadata)
        VALUES (${person.id}::uuid, ${leadProfile}::uuid, ${d.user_id}, ${d.workspace_id}::uuid,
                jsonb_build_object(${op.lead.statusKey}::text, ${op.lead.status}::text),
                jsonb_build_object('convertedFrom', ${op.slug}::text, 'dealId', ${d.id}::text,
                                   'conversion', ${op.opKey}::text))
      `;
      bump("facetsCreated", ins.count ?? 0);
    } else {
      const categories = await leadCategories(
        tx,
        leadProfile,
        op.lead.statusKey
      );
      for (const f of facets) {
        if (!categories) {
          if (f.current !== op.lead.status) bump("leadsUnjudged");
          continue;
        }
        const to = BOOKING_FORWARD_RANK[categories[op.lead.status] ?? ""];
        const from =
          f.current == null || f.current === ""
            ? -1
            : BOOKING_FORWARD_RANK[categories[f.current] ?? ""];
        if (to === undefined || from === undefined || from >= to) continue;
        await tx`
          UPDATE entity_facets
          SET properties = COALESCE(properties, '{}'::jsonb)
                || jsonb_build_object(${op.lead.statusKey}::text, ${op.lead.status}::text),
              updated_at = now()
          WHERE id = ${f.id}::uuid
        `;
        bump("leadsAdvanced");
      }
    }

    // (2) The call is attended by the person; (3) the person works at the company.
    const edge = async (source: string, target: string, type: string) => {
      const r = await tx`
        INSERT INTO relations (user_id, workspace_id, source_entity_id, target_entity_id, type, metadata)
        SELECT ${d.user_id}, ${d.workspace_id}::uuid, ${source}::uuid, ${target}::uuid, ${type},
               jsonb_build_object('conversion', ${op.opKey}::text)
        WHERE NOT EXISTS (
          SELECT 1 FROM relations x
          WHERE x.source_entity_id = ${source}::uuid AND x.target_entity_id = ${target}::uuid
            AND x.type = ${type}
        )
      `;
      bump("relationsCreated", r.count ?? 0);
    };
    const events = await tx<Array<{ id: string }>>`
      SELECT e.id FROM entities e
      JOIN profiles p ON p.id = e.profile_id AND p.slug = ${op.eventSlug}
      WHERE e.deleted_at IS NULL
        AND e.properties->>'calBookingUid' = ${String(props.calBookingUid)}
    `;
    for (const ev of events)
      await edge(ev.id, person.id, op.relations.attendedBy);
    if (company) await edge(person.id, company.id, op.relations.worksAt);

    bump("dealsConverted");
    archive.push(d.id);
  }

  if (destructiveTail && archive.length > 0) {
    const r = await tx`
      UPDATE entities SET deleted_at = now(), updated_at = now()
      WHERE id = ANY(${archive}::uuid[]) AND deleted_at IS NULL
    `;
    bump("entitiesArchived", r.count ?? 0);
  }
  return counts;
}

/** The lead lifecycle's option → category, or null when it is not declared. */
async function leadCategories(
  tx: Sql,
  profileId: string,
  statusKey: string
): Promise<Record<string, string> | null> {
  const rows = await tx<Array<{ opts: unknown }>>`
    SELECT pd.constraints->'enumOptions' AS opts
    FROM profile_properties pp
    JOIN property_defs pd ON pd.id = pp.property_def_id
    WHERE pp.profile_id = ${profileId}::uuid AND pp.is_lifecycle AND pd.slug = ${statusKey}
    LIMIT 1
  `;
  const opts = rows[0]?.opts;
  if (!Array.isArray(opts)) return null;
  const out: Record<string, string> = {};
  for (const o of opts as Array<{ key?: unknown; category?: unknown }>) {
    if (typeof o.key === "string" && typeof o.category === "string")
      out[o.key] = o.category;
  }
  return Object.keys(out).length ? out : null;
}

/**
 * Rename a profile slug in place. See RenameProfileOp. Refuses (throws) when
 * an active `toSlug` row already holds the same scope + workspace as a row
 * being renamed — that is a merge, and renaming would mint a twin.
 */
export async function applyRenameProfile(
  tx: Sql,
  op: RenameProfileOp
): Promise<OpCounts> {
  assertProfileSlugNotReserved(op.toSlug);
  if (op.fromTemplate !== undefined)
    return applyRenameTemplateRows(tx, {
      ...op,
      fromTemplate: op.fromTemplate,
    });
  const clash = await tx<
    Array<{ scope: string | null; workspace_id: string | null }>
  >`
    SELECT src.scope, src.workspace_id FROM profiles src
    JOIN profiles k ON k.slug = ${op.toSlug} AND k.is_active = true
      AND k.scope IS NOT DISTINCT FROM src.scope
      AND k.workspace_id IS NOT DISTINCT FROM src.workspace_id
    WHERE src.slug = ${op.slug} AND src.is_active = true
  `;
  if (clash.length > 0) {
    const where = clash
      .map(
        (c) =>
          `scope=${c.scope ?? "NULL"}, workspace=${c.workspace_id ?? "NULL"}`
      )
      .join("; ");
    throw new Error(
      `renameProfile '${op.opKey}': an active '${op.toSlug}' row already exists beside '${op.slug}' (${where}) — that is a merge, not a rename. Fix: use mergeInto for that pair.`
    );
  }
  const rows = await tx<Array<{ id: string }>>`
    SELECT id FROM profiles WHERE slug = ${op.slug}
  `;
  if (rows.length === 0) return {};
  const ids = rows.map((r) => r.id);
  const ents = await tx`
    UPDATE entities SET type = ${op.toSlug}, updated_at = now()
    WHERE profile_id = ANY(${ids}::uuid[]) AND type IS DISTINCT FROM ${op.toSlug}
  `;
  const prof = op.displayName
    ? await tx`
        UPDATE profiles SET slug = ${op.toSlug}, display_name = ${op.displayName}, updated_at = now()
        WHERE id = ANY(${ids}::uuid[])
      `
    : await tx`
        UPDATE profiles SET slug = ${op.toSlug}, updated_at = now()
        WHERE id = ANY(${ids}::uuid[])
      `;
  const counts: OpCounts = {};
  if (prof.count) counts.profilesUpdated = prof.count;
  if (ents.count) counts.entitiesRetyped = ents.count;
  return counts;
}

/**
 * The profile rows a `fromTemplate` rename targets: rows of `op.slug` whose
 * space was installed from that template (the promoted `package_slug`, else the
 * older `settings.packageSlug` stamp — the same template identity the boot
 * reconcile reads). `twin` = an active `toSlug` row at the same scope + space.
 */
export function renameTemplateRows(
  sql: Sql,
  op: RenameProfileOp & { fromTemplate: string }
) {
  return sql<Array<{ id: string; twin: boolean }>>`
    SELECT p.id, EXISTS (
      SELECT 1 FROM profiles k
      WHERE k.slug = ${op.toSlug} AND k.is_active = true
        AND k.scope IS NOT DISTINCT FROM p.scope
        AND k.workspace_id IS NOT DISTINCT FROM p.workspace_id
    ) AS twin
    FROM profiles p
    JOIN workspaces w ON w.id = p.workspace_id
    WHERE p.slug = ${op.slug}
      AND coalesce(w.package_slug, w.settings->>'packageSlug') = ${op.fromTemplate}
  `;
}

/** renameProfile narrowed to one template's rows. See RenameProfileOp. */
async function applyRenameTemplateRows(
  tx: Sql,
  op: RenameProfileOp & { fromTemplate: string }
): Promise<OpCounts> {
  assertProfileSlugNotReserved(op.toSlug);
  const rows = await renameTemplateRows(tx, op);
  const ids = rows.filter((r) => !r.twin).map((r) => r.id);
  const kept = rows.length - ids.length;
  const counts: OpCounts = {};
  if (kept) counts.profilesKeptTwin = kept;
  if (ids.length === 0) return counts;
  const ents = await tx`
    UPDATE entities SET type = ${op.toSlug}, updated_at = now()
    WHERE profile_id = ANY(${ids}::uuid[]) AND type IS DISTINCT FROM ${op.toSlug}
  `;
  const prof = op.displayName
    ? await tx`
        UPDATE profiles SET slug = ${op.toSlug}, display_name = ${op.displayName}, updated_at = now()
        WHERE id = ANY(${ids}::uuid[])
      `
    : await tx`
        UPDATE profiles SET slug = ${op.toSlug}, updated_at = now()
        WHERE id = ANY(${ids}::uuid[])
      `;
  if (prof.count) counts.profilesUpdated = prof.count;
  if (ents.count) counts.entitiesRetyped = ents.count;
  return counts;
}

// ─── rekindByStatus ──────────────────────────────────────────────────────────

/** The things a rekindByStatus op selects: live, on the row, at the status. */
function rekindAtStatus(sql: Sql, op: RekindByStatusOp) {
  return sql`e.deleted_at IS NULL
    AND e.properties->>${op.status.key}::text = ${op.status.value}::text`;
}

/** True when the thing holds a value under any `skipWhenSet` key. */
function rekindHeld(sql: Sql, op: RekindByStatusOp) {
  return sql`EXISTS (
    SELECT 1 FROM unnest(${op.skipWhenSet ?? []}::text[]) AS k(key)
    WHERE jsonb_typeof(e.properties -> k.key) IS NOT NULL
      AND jsonb_typeof(e.properties -> k.key) <> 'null'
      AND (e.properties -> k.key) NOT IN ('""'::jsonb, '[]'::jsonb, '{}'::jsonb)
  )`;
}

interface RekindRow {
  sourceId: string;
  targetId: string | null;
  toMove: number;
  kept: number;
}

/** Per active source row: its target kind and how many things move or stay. */
async function rekindPlan(
  sql: Sql,
  op: RekindByStatusOp
): Promise<RekindRow[]> {
  const rows = await sql<Array<{ id: string; workspace_id: string | null }>>`
    SELECT id, workspace_id FROM profiles
    WHERE slug = ${op.slug} AND is_active = true
  `;
  const plan: RekindRow[] = [];
  for (const src of rows) {
    const [c] = await sql<Array<{ to_move: number; kept: number }>>`
      SELECT COUNT(*) FILTER (WHERE NOT ${rekindHeld(sql, op)})::int AS to_move,
             COUNT(*) FILTER (WHERE ${rekindHeld(sql, op)})::int AS kept
      FROM entities e
      WHERE e.profile_id = ${src.id} AND ${rekindAtStatus(sql, op)}
    `;
    plan.push({
      sourceId: src.id,
      targetId: await resolveTargetProfileId(sql, op.toSlug, src.workspace_id),
      toMove: c?.to_move ?? 0,
      kept: c?.kept ?? 0,
    });
  }
  return plan;
}

/**
 * Move the things of one kind at one lifecycle value onto another kind,
 * keeping each row. See RekindByStatusOp for the contract. One transaction
 * (runConversions wraps applyOp in `sql.begin`), idempotent.
 */
export async function applyRekindByStatus(
  tx: Sql,
  op: RekindByStatusOp
): Promise<OpCounts> {
  const plan = await rekindPlan(tx, op);
  const stranded = plan.filter((r) => r.targetId === null && r.toMove > 0);
  if (stranded.length > 0) {
    const n = stranded.reduce((sum, r) => sum + r.toMove, 0);
    throw new Error(
      `rekindByStatus '${op.opKey}': ${n} "${op.slug}" at "${op.status.value}" would move, but no "${op.toSlug}" kind exists where they are (source profile ${stranded
        .map((r) => r.sourceId)
        .join(
          ", "
        )}). Nothing was written. Fix: apply the template that declares "${op.toSlug}" first.`
    );
  }
  // Text param + server-side ::jsonb cast (sql.json() is banned in this module).
  const mappingPairs = JSON.parse(
    buildPropertyMappingJson(op.propertyMapping)
  ) as Array<[string, string]>;
  const mappedKeys = mappingPairs.map(([from]) => from);

  let moved = 0;
  let kept = 0;
  for (const r of plan) {
    kept += r.kept;
    if (r.toMove === 0 || r.targetId === null) continue;
    // Both SET expressions read the row as it was before this UPDATE.
    const res = await tx`
      UPDATE entities e
      SET profile_id = ${r.targetId},
          type = ${op.toSlug},
          properties =
            COALESCE((
              SELECT jsonb_object_agg(pair->>1, e.properties -> (pair->>0))
              FROM jsonb_array_elements(${JSON.stringify(mappingPairs)}::jsonb) AS pair
              WHERE e.properties ? (pair->>0)
            ), '{}'::jsonb)
            || jsonb_build_object(${op.targetStatus.key}::text, ${op.targetStatus.value}::text),
          system_data = COALESCE(e.system_data, '{}'::jsonb)
            || jsonb_build_object('convertedFrom', jsonb_build_object(
                 'kind', ${op.slug}::text,
                 'conversion', ${op.opKey}::text,
                 'properties', COALESCE((
                   SELECT jsonb_object_agg(kv.key, kv.value)
                   FROM jsonb_each(COALESCE(e.properties, '{}'::jsonb)) AS kv
                   WHERE NOT (kv.key = ANY(${mappedKeys}::text[]))
                 ), '{}'::jsonb)
               )),
          updated_at = now()
      WHERE e.profile_id = ${r.sourceId}
        AND ${rekindAtStatus(tx, op)}
        AND NOT ${rekindHeld(tx, op)}
    `;
    moved += res.count ?? 0;
  }
  const counts: OpCounts = {};
  if (moved) counts.entitiesRekinded = moved;
  if (kept) counts.entitiesKeptByRule = kept;
  return counts;
}

// ─── Dry-run counting (no writes) ────────────────────────────────────────────

export async function computeCounts(
  sql: Sql,
  op: ConversionOp,
  options: RunOptions
): Promise<OpCounts> {
  switch (op.op) {
    case "declareKind": {
      const r = await sql<Array<{ n: number }>>`
        SELECT COUNT(*)::int AS n FROM profiles
        WHERE slug = ${op.slug} AND profile_kind IS DISTINCT FROM 'kind'
      `;
      return r[0]?.n ? { profilesUpdated: r[0].n } : {};
    }
    case "seedKindProfile": {
      // Same refusal as applySeedKindProfile, so a dry run reports it too.
      assertProfileSlugNotReserved(op.slug);
      const r = await sql<Array<{ n: number }>>`
        SELECT COUNT(*)::int AS n FROM profiles
        WHERE slug = ${op.slug} AND scope = 'system'
      `;
      return (r[0]?.n ?? 0) === 0 ? { profilesCreated: 1 } : {};
    }
    case "convertToFacet": {
      // Aggregate across EVERY same-slug source profile row (see
      // applyConvertToFacet) — the facet guard keys off each entity's own
      // profile_id so per-row counts sum correctly.
      const r = await sql<Array<{ n: number }>>`
        SELECT COUNT(*)::int AS n FROM entities e
        JOIN profiles src ON src.id = e.profile_id
          AND src.slug = ${op.slug} AND src.is_active = true
        WHERE e.deleted_at IS NULL
          AND NOT EXISTS (
            SELECT 1 FROM entity_facets f
            WHERE f.entity_id = e.id AND f.profile_id = e.profile_id AND f.deleted_at IS NULL
          )
      `;
      const n = r[0]?.n ?? 0;
      return { entitiesConverted: n, facetsCreated: n };
    }
    case "convertToKind": {
      // Count entities that WOULD be repointed off the shell: on `fromKindSlug`,
      // wearing a live facet on this slug's profile, and NOT wearing a facet of
      // any OTHER family slug (the park guard) — mirrors applyConvertToKind's set.
      const familyOthers = op.familySlugs.filter((s) => s !== op.slug);
      const r = await sql<Array<{ n: number }>>`
        SELECT COUNT(DISTINCT e.id)::int AS n FROM entities e
        JOIN entity_facets f ON f.entity_id = e.id AND f.deleted_at IS NULL
        JOIN profiles src ON src.id = f.profile_id
          AND src.slug = ${op.slug} AND src.is_active = true
        JOIN profiles shell ON shell.slug = ${op.fromKindSlug}
          AND e.profile_id = shell.id
        WHERE e.deleted_at IS NULL
          AND NOT EXISTS (
            SELECT 1 FROM entity_facets f2
            JOIN profiles p2 ON p2.id = f2.profile_id
            WHERE f2.entity_id = e.id AND f2.deleted_at IS NULL
              AND p2.slug = ANY(${familyOthers}::text[])
          )
      `;
      const n = r[0]?.n ?? 0;
      return n > 0 ? { entitiesRepointed: n } : {};
    }
    case "mergeInto":
    case "dedupeProfileRows":
    case "dedupeRelationDefs":
    case "renamePropertyKey":
    case "remapFacetPropertyValues":
    case "foldRoleIntoStatus":
    case "renameProfile":
    case "foldBookingDealIntoLead":
      // Derived, not mirrored: the apply itself, rolled back. (renamePropertyKey
      // carries no field plan — opCarriesFieldPlan stays merge/dedupe only — but
      // its counts come from the same rolled-back apply, never a count query.)
      return (await planByRollback(sql, op, options)).counts;
    case "rekindByStatus": {
      // The apply refuses while a workspace has things to move and no target
      // kind; the dry run reports them as left alone instead, so a template
      // update that brings the target kind is not held by this op. Otherwise
      // derived from the apply itself, rolled back.
      const plan = await rekindPlan(sql, op);
      const noTarget = plan
        .filter((r) => r.targetId === null)
        .reduce((n, r) => n + r.toMove, 0);
      if (noTarget > 0) {
        const kept = plan.reduce((n, r) => n + r.kept, 0);
        return {
          entitiesKeptNoTarget: noTarget,
          ...(kept > 0 ? { entitiesKeptByRule: kept } : {}),
        };
      }
      return (await planByRollback(sql, op, options)).counts;
    }
    case "reconcileFacetScope": {
      // Would-rescope = the number of (entity, profile, ctx) groups the apply
      // picks one row from; parked = every other lensed row of those roles.
      const slug = op.slug ?? null;
      const r = await sql<Array<{ n: number }>>`
        SELECT COUNT(*)::int AS n FROM (
          SELECT DISTINCT lf.entity_id, lf.profile_id,
            COALESCE(lf.context_entity_id, '00000000-0000-0000-0000-000000000000'::uuid)
          FROM entity_facets lf
          JOIN profiles p ON p.id = lf.profile_id
          WHERE lf.deleted_at IS NULL AND lf.workspace_id IS NOT NULL
            AND p.profile_kind = 'role' AND p.scope IN ('shared', 'system')
            AND p.role_category IS DISTINCT FROM ${WORKSPACE_MEMBERSHIP_ROLE_CATEGORY}::text
            AND (${slug}::text IS NULL OR p.slug = ${slug}::text)
            AND NOT EXISTS (
              SELECT 1 FROM entity_facets pw
              WHERE pw.entity_id = lf.entity_id AND pw.profile_id = lf.profile_id
                AND pw.deleted_at IS NULL AND pw.workspace_id IS NULL
                AND COALESCE(pw.context_entity_id, '00000000-0000-0000-0000-000000000000'::uuid)
                  = COALESCE(lf.context_entity_id, '00000000-0000-0000-0000-000000000000'::uuid)
            )
        ) g
      `;
      const n = r[0]?.n ?? 0;
      const parked = (await countLensedSharedRoleFacets(sql, slug)) - n;
      return {
        ...(n > 0 ? { facetsRescoped: n } : {}),
        ...(parked > 0 ? { facetsParked: parked } : {}),
      };
    }
    case "reconcileEntityScope": {
      if (op.seedsOnly) {
        const seeds = await sql<Array<{ n: number }>>`
          SELECT COUNT(*)::int AS n FROM entities e
          JOIN profiles p ON p.id = e.profile_id AND p.entity_scope = 'pod'
          WHERE (${op.slug ?? null}::text IS NULL OR p.slug = ${op.slug ?? null}::text)
            AND ${untouchedSeedWhere(sql)}
        `;
        const moved = seeds[0]?.n ?? 0;
        return moved > 0 ? { entitiesRescoped: moved } : {};
      }
      const r = op.slug
        ? await sql<Array<{ n: number }>>`
            SELECT COUNT(*)::int AS n FROM entities e
            JOIN profiles p ON p.id = e.profile_id AND p.entity_scope = 'pod'
              AND p.slug = ${op.slug}
            WHERE e.workspace_id IS NOT NULL AND e.deleted_at IS NULL
          `
        : await sql<Array<{ n: number }>>`
            SELECT COUNT(*)::int AS n FROM entities e
            JOIN profiles p ON p.id = e.profile_id AND p.entity_scope = 'pod'
            WHERE e.workspace_id IS NOT NULL AND e.deleted_at IS NULL
          `;
      const n = r[0]?.n ?? 0;
      return n > 0 ? { entitiesRescoped: n } : {};
    }
    case "remapPropertyValues": {
      // Count rows the apply WOULD touch: this slug's live entities that still
      // carry `sourceKey` AND whose source value has a mapping. "Prefer existing
      // target" rows are counted too — they are still touched (source stripped).
      const mapJson = buildValueMapJson(op.valueMap);
      const r = await sql<Array<{ n: number }>>`
        SELECT COUNT(*)::int AS n FROM entities e
        JOIN profiles p ON p.id = e.profile_id AND p.slug = ${op.slug}
        WHERE e.deleted_at IS NULL
          AND e.properties ? ${op.sourceKey}::text
          AND ${mapJson}::jsonb ? (e.properties->>${op.sourceKey})
      `;
      const n = r[0]?.n ?? 0;
      return n > 0 ? { entitiesRemapped: n } : {};
    }
    case "moveBasePropertyToFacet":
      // Derived, not mirrored: the apply itself, rolled back (its conflict
      // record and target-def refusal included).
      return (await planByRollback(sql, op, options)).counts;
    case "projectLifecycleColumns": {
      // Dry run DERIVED from the apply: the same statements, rolled back.
      try {
        await sql.begin(async (tx) => {
          const counts = await applyProjectLifecycleColumns(
            tx as unknown as Sql
          );
          throw new DryRunRollback(counts, []);
        });
      } catch (e) {
        if (e instanceof DryRunRollback) return e.counts;
        throw e;
      }
      return {};
    }
    case "fillFacetInitialStatus":
    case "dropStaleLifecycleLists":
    case "retireProjectTwins":
    case "foldAnchorsIntoAttachments":
    case "declareCellReads": {
      // Dry run DERIVED from the apply: the same statements, rolled back.
      try {
        await sql.begin(async (tx) => {
          const counts = await applyOp(
            tx as unknown as Sql,
            op,
            {} as RunOptions
          );
          throw new DryRunRollback(counts, []);
        });
      } catch (e) {
        if (e instanceof DryRunRollback) return e.counts;
        throw e;
      }
      return {};
    }
    case "keep":
    case "extractNonEntity":
      return {};
  }
}

/**
 * retireProjectTwins (see RetireProjectTwinsOp). The twins are read by the one
 * predicate `selectProjectTwins`; nothing here reads or writes `relations`.
 */
async function applyRetireProjectTwins(
  tx: Sql,
  opKey: string
): Promise<OpCounts> {
  const counts: OpCounts = {};
  const twins = await selectProjectTwins(tx);
  let retired = 0;
  for (const t of twins) {
    const breadcrumb = JSON.stringify({
      retiredByConversion: { conversion: opKey, reasons: t.reasons },
    });
    const r = await tx`
      UPDATE entities
      SET deleted_at = now(), updated_at = now(),
          system_data = COALESCE(system_data, '{}'::jsonb) || ${breadcrumb}::jsonb
      WHERE id = ${t.entityId}::uuid AND deleted_at IS NULL
    `;
    retired += r.count ?? 0;
  }
  if (retired) counts.projectTwinsRetired = retired;
  if (twins.length > 0) {
    const ids = twins.map((t) => t.entityId);
    const v = await tx`
      DELETE FROM entity_vectors WHERE entity_id = ANY(${ids}::uuid[])
    `;
    if (v.count) counts.entityVectorsDropped = v.count;
    // Typesense: forget the entities stamp, so the jobs boot queues the full
    // reindex (`enqueueSearchReindexIfBehind`), whose prune drops every
    // document whose row is no longer live.
    await tx`
      UPDATE pod_settings
      SET settings = settings #- '{searchIndexVersions,entities}', updated_at = now()
      WHERE settings->'searchIndexVersions' ? 'entities'
    `;
  }
  const off = await tx`
    UPDATE profiles SET is_active = false, updated_at = now()
    WHERE lower(trim(slug)) = ANY(${[...reservedProfileSlugs()]}::text[])
      AND is_active = true
  `;
  if (off.count) counts.profilesDeactivated = off.count;
  return counts;
}

// ─── declareCellReads ────────────────────────────────────────────────────────

/**
 * declareCellReads (see DeclareCellReadsOp). One read of the rows, one
 * grouped read of the log for their keys, one write per row.
 */
async function applyDeclareCellReads(tx: Sql): Promise<OpCounts> {
  const rows = await tx<
    Array<{
      id: string;
      type_key: string;
      workspace_id: string | null;
      renderer_source: string | null;
    }>
  >`
    SELECT id, type_key, workspace_id, renderer_source
    FROM widget_definitions
    WHERE reads IS NULL AND renderer_type IN ('frame', 'iframe')
  `;
  if (rows.length === 0) return {};
  const keys = [...new Set(rows.map((r) => r.type_key))];
  // What each was answered while it declared nothing, per key and lens. The
  // log keeps 30 days (`frame-read-log-retention`).
  const seen = await tx<
    Array<{ surface_key: string; workspace_id: string | null; ops: string[] }>
  >`
    SELECT surface_key, workspace_id, array_agg(DISTINCT op) AS ops
    FROM frame_read_log
    WHERE surface_kind = 'cell'
      AND surface_key = ANY(${keys}::text[])
      AND allowed AND NOT declared
    GROUP BY surface_key, workspace_id
  `;
  let declared = 0;
  for (const row of rows) {
    const logged = seen
      .filter(
        (s) =>
          s.surface_key === row.type_key &&
          // A space's own row read in its space; a pod-wide one in any lens.
          (row.workspace_id === null || s.workspace_id === row.workspace_id)
      )
      .flatMap((s) => s.ops)
      .filter(isCellBridgeReadOp);
    const reads = cellReadsDeclaration(logged, row.renderer_source ?? "");
    const r = await tx`
      UPDATE widget_definitions
      SET reads = ${JSON.stringify(reads)}::jsonb
      WHERE id = ${row.id}::uuid AND reads IS NULL
    `;
    declared += r.count ?? 0;
  }
  return declared ? { cellReadsDeclared: declared } : {};
}

/**
 * The declaration a cell that declared nothing is given: the ops it was
 * answered (first: a read it makes is never the one cut) and the read ops
 * its source names, each once, at most `CELL_BRIDGE_DECLARED_MAX`, sorted.
 */
export function cellReadsDeclaration(
  logged: readonly string[],
  source: string
): CellBridgeDeclaredReads {
  const ops = [
    ...new Set([
      ...logged.filter(isCellBridgeReadOp),
      ...readsNamedInSource(source).map((entry) => entry.op),
    ]),
  ].slice(0, CELL_BRIDGE_DECLARED_MAX);
  return ops.sort().map((op) => ({ op }));
}

// ─── foldAnchorsIntoAttachments ──────────────────────────────────────────────

/**
 * Run one parameter-free statement through the TAGGED-template door every
 * `Sql` here supports (postgres.js and the PGlite shims alike), as
 * `applyProjectLifecycleColumns` does: never `sql.unsafe`.
 */
async function runStatement<T>(tx: Sql, text: string): Promise<T[]> {
  const strings = Object.assign([text], { raw: [text] });
  const rows = await tx(strings as unknown as TemplateStringsArray);
  return rows as unknown as T[];
}

/**
 * Where the next attachment on an anchor goes: after the ones it carries.
 * `n` = the rank of this row among the rows written for that anchor now.
 */
const NEXT_POSITION = (fromType: string, fromIdSql: string) =>
  `(SELECT count(*)::int FROM links lp WHERE lp.from_type = '${fromType}' AND lp.from_id = ${fromIdSql} AND lp.link_type = 'attaches')`;

/**
 * foldAnchorsIntoAttachments (see FoldAnchorsIntoAttachmentsOp). Each source
 * is one statement pair: what can move, written as `attaches` links (and, for
 * a cell-by-key look, a cell instance first); what cannot, counted.
 */
async function applyFoldAnchorsIntoAttachments(
  tx: Sql,
  op: FoldAnchorsIntoAttachmentsOp
): Promise<OpCounts> {
  const counts: OpCounts = {};
  // `slot` is a SQL expression (a literal `'detail'`, or a column).
  const meta = (slot: string | null, extra = "") =>
    `jsonb_build_object('position', ${NEXT_POSITION("__FROM__", "__ID__")} + s.rank${slot ? `, 'slot', ${slot}` : ""}, 'migratedFrom', '${op.source}'${extra})`;
  const tally = (created: number, cells: number, kept: number) => {
    if (created) counts.attachmentsCreated = created;
    if (cells) counts.cellInstancesCreated = cells;
    if (kept) counts.anchorsKept = kept;
  };
  switch (op.source) {
    case "entity-renderer": {
      // A `{kind:'cell'}` override on a live entity in a space, not yet moved.
      const src = `
        SELECT e.id::text AS anchor_id, e.workspace_id, e.user_id,
               e.system_data->'renderer' AS r, gen_random_uuid() AS cell_id,
               0 AS rank
        FROM entities e
        WHERE e.deleted_at IS NULL
          AND e.system_data->'renderer'->>'kind' = 'cell'
          AND coalesce(e.system_data->'renderer'->>'cellKey', '') <> ''
          AND e.workspace_id IS NOT NULL
          AND NOT EXISTS (
            SELECT 1 FROM links l
            WHERE l.from_type = 'entity' AND l.from_id = e.id::text
              AND l.link_type = 'attaches' AND l.metadata->>'migratedFrom' = '${op.source}')`;
      const rows = await runStatement<{ cells: number; edges: number }>(
        tx,
        `
        WITH s AS MATERIALIZED (${src}),
        cells AS (
          INSERT INTO cell_instances (id, workspace_id, user_id, cell_type, config, created_by_kind, trust_level)
          SELECT s.cell_id, s.workspace_id, s.user_id, s.r->>'cellKey',
                 CASE WHEN jsonb_typeof(s.r->'props') = 'object' THEN s.r->'props' ELSE '{}'::jsonb END,
                 'system', 'trusted'
          FROM s
          RETURNING id
        ),
        edges AS (
          INSERT INTO links (workspace_id, from_type, from_id, to_type, to_id, link_type, metadata, created_by)
          SELECT s.workspace_id, 'entity', s.anchor_id, 'cell_instance', s.cell_id::text, 'attaches',
                 ${meta("'detail'").replace("__FROM__", "entity").replace("__ID__", "s.anchor_id")}, s.user_id
          FROM s JOIN cells c ON c.id = s.cell_id
          ON CONFLICT DO NOTHING
          RETURNING id
        )
        SELECT (SELECT count(*)::int FROM cells) AS cells,
               (SELECT count(*)::int FROM edges) AS edges
      `
      );
      const kept = await runStatement<{ n: number }>(
        tx,
        `
        SELECT count(*)::int AS n FROM entities e
        WHERE e.deleted_at IS NULL
          AND e.system_data->'renderer'->>'kind' = 'cell'
          AND coalesce(e.system_data->'renderer'->>'cellKey', '') <> ''
          AND e.workspace_id IS NULL
      `
      );
      tally(rows[0]?.edges ?? 0, rows[0]?.cells ?? 0, kept[0]?.n ?? 0);
      return counts;
    }
    case "renderer-binding": {
      // A playbook's own look (per-object binding). A cell needs a space: the
      // binding's, else the playbook's.
      const src = `
        SELECT b.id::text AS binding_id, b.subject_id AS anchor_id,
               CASE b.content_kind WHEN 'entity-card' THEN 'card'
                 WHEN 'entity-profile' THEN 'dashboard'
                 WHEN 'collection' THEN 'list' ELSE 'detail' END AS slot,
               coalesce(b.workspace_id, p.workspace_id) AS workspace_id,
               b.created_by AS user_id, b.ref AS r,
               gen_random_uuid() AS cell_id, 0 AS rank
        FROM renderer_bindings b
        JOIN playbooks p ON p.id::text = b.subject_id
        WHERE b.subject_kind = 'playbook' AND b.subject_id IS NOT NULL
          AND b.revoked_at IS NULL AND b.surface = 'app'
          AND NOT EXISTS (
            SELECT 1 FROM links l
            WHERE l.from_type = 'playbook' AND l.from_id = b.subject_id
              AND l.link_type = 'attaches' AND l.metadata->>'bindingId' = b.id::text)`;
      const cellRows = await runStatement<{ cells: number; edges: number }>(
        tx,
        `
        WITH s AS MATERIALIZED (
          SELECT * FROM (${src}) x
          WHERE x.r->>'kind' = 'cell' AND coalesce(x.r->>'cellKey', '') <> ''
            AND x.workspace_id IS NOT NULL
        ),
        cells AS (
          INSERT INTO cell_instances (id, workspace_id, user_id, cell_type, config, created_by_kind, trust_level)
          SELECT s.cell_id, s.workspace_id, s.user_id, s.r->>'cellKey',
                 CASE WHEN jsonb_typeof(s.r->'props') = 'object' THEN s.r->'props' ELSE '{}'::jsonb END,
                 'system', 'trusted'
          FROM s
          RETURNING id
        ),
        edges AS (
          INSERT INTO links (workspace_id, from_type, from_id, to_type, to_id, link_type, metadata, created_by)
          SELECT s.workspace_id, 'playbook', s.anchor_id, 'cell_instance', s.cell_id::text, 'attaches',
                 ${meta("s.slot", ", 'bindingId', s.binding_id").replace("__FROM__", "playbook").replace("__ID__", "s.anchor_id")}, s.user_id
          FROM s JOIN cells c ON c.id = s.cell_id
          ON CONFLICT DO NOTHING
          RETURNING id
        )
        SELECT (SELECT count(*)::int FROM cells) AS cells,
               (SELECT count(*)::int FROM edges) AS edges
      `
      );
      const viewRows = await runStatement<{ edges: number }>(
        tx,
        `
        WITH s AS MATERIALIZED (
          SELECT x.*, x.r->>'viewId' AS view_id FROM (${src}) x
          WHERE x.r->>'kind' = 'view'
            AND EXISTS (SELECT 1 FROM views v WHERE v.id::text = x.r->>'viewId')
        ),
        edges AS (
          INSERT INTO links (workspace_id, from_type, from_id, to_type, to_id, link_type, metadata, created_by)
          SELECT s.workspace_id, 'playbook', s.anchor_id, 'view', s.view_id, 'attaches',
                 ${meta("s.slot", ", 'bindingId', s.binding_id").replace("__FROM__", "playbook").replace("__ID__", "s.anchor_id")}, s.user_id
          FROM s
          ON CONFLICT DO NOTHING
          RETURNING id
        )
        SELECT count(*)::int AS edges FROM edges
      `
      );
      // Left as they are, counted: a VIEW's own binding (a view is not an
      // anchor kind), a cell look with no space, any other ref kind.
      const kept = await runStatement<{ n: number }>(
        tx,
        `
        SELECT count(*)::int AS n FROM renderer_bindings b
        LEFT JOIN playbooks p ON p.id::text = b.subject_id
        WHERE b.subject_id IS NOT NULL AND b.revoked_at IS NULL
          AND b.subject_kind IN ('playbook', 'view')
          AND NOT (
            b.subject_kind = 'playbook' AND p.id IS NOT NULL AND b.surface = 'app' AND (
              (b.ref->>'kind' = 'cell' AND coalesce(b.ref->>'cellKey', '') <> ''
                AND coalesce(b.workspace_id, p.workspace_id) IS NOT NULL)
              OR (b.ref->>'kind' = 'view'
                AND EXISTS (SELECT 1 FROM views v WHERE v.id::text = b.ref->>'viewId'))
            )
          )
      `
      );
      tally(
        (cellRows[0]?.edges ?? 0) + (viewRows[0]?.edges ?? 0),
        cellRows[0]?.cells ?? 0,
        kept[0]?.n ?? 0
      );
      return counts;
    }
    case "entity-bento": {
      const rows = await runStatement<{ edges: number }>(
        tx,
        `
        WITH s AS MATERIALIZED (
          SELECT e.id::text AS anchor_id, e.workspace_id, e.user_id,
                 v.id::text AS view_id, 0 AS rank
          FROM entities e
          JOIN views v ON v.id::text = e.system_data->>'bentoViewId'
          WHERE e.deleted_at IS NULL
        ),
        edges AS (
          INSERT INTO links (workspace_id, from_type, from_id, to_type, to_id, link_type, metadata, created_by)
          SELECT s.workspace_id, 'entity', s.anchor_id, 'view', s.view_id, 'attaches',
                 ${meta(null).replace("__FROM__", "entity").replace("__ID__", "s.anchor_id")}, s.user_id
          FROM s
          ON CONFLICT DO NOTHING
          RETURNING id
        )
        SELECT count(*)::int AS edges FROM edges
      `
      );
      const kept = await runStatement<{ n: number }>(
        tx,
        `
        SELECT count(*)::int AS n FROM entities e
        WHERE e.deleted_at IS NULL
          AND coalesce(e.system_data->>'bentoViewId', '') <> ''
          AND NOT EXISTS (SELECT 1 FROM views v WHERE v.id::text = e.system_data->>'bentoViewId')
      `
      );
      tally(rows[0]?.edges ?? 0, 0, kept[0]?.n ?? 0);
      return counts;
    }
    case "scope-home": {
      // A space's or a project's Home into its ONE store, the surface
      // attached in its `detail` slot (lane H3, design "Home: one door").
      // Precedence, per scope: a LIVE attached Home already there wins
      // (nothing is written); else the scope's own home binding (a shared
      // scope: workspace, then project, then pod; newest first); else the
      // space's start page mirror (`settings.layout.primarySurface`). Only a
      // USABLE pointer counts at every rung: an attachment whose view,
      // document or cell instance still exists; a binding or mirror naming a
      // view that exists or an active cell (`widget_definitions`) — a dangling
      // pointer never shadows a good one and is never "the Home". A cell
      // becomes a cell instance in the scope's space; a view is attached as
      // itself (an edge it already had on the scope, a pinned board, MOVES
      // into the slot). Every live home binding row is then REVOKED (kept,
      // never deleted: no resolution reads it), and each scope that had one
      // gets ONE `home.migrated` event naming what it kept and every row
      // dropped. Not moved, counted under `anchorsKept`: a website or app
      // pointer, a dangling one, a cell with no space, a kind-wide home row.
      // The mirror stays for the desktop app.
      // An attachment whose target still exists (alias `l`). A key compared
      // with another COLUMN is a join choice (rule read-performance).
      const LIVE_TARGET = `(
          (l.to_type = 'view' AND EXISTS (SELECT 1 FROM views v WHERE v.id::text = l.to_id))
          OR (l.to_type = 'document' AND EXISTS (SELECT 1 FROM documents d WHERE d.id::text = l.to_id AND d.deleted_at IS NULL))
          OR (l.to_type = 'cell_instance' AND EXISTS (SELECT 1 FROM cell_instances c WHERE c.id::text = l.to_id)))`;
      // The VALUE is cast, not the key, so the probe uses the primary key
      // (read-patterns: key-cast-to-text; the SQL form of uuidFromTextSql).
      const UUID_TEXT =
        "'^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'";
      const usable = (r: string) => `(
          (${r}->>'kind' = 'view' AND EXISTS (SELECT 1 FROM views v
            WHERE v.id = (CASE WHEN (${r}->>'viewId') ~ ${UUID_TEXT} THEN (${r}->>'viewId')::uuid END)))
          OR (${r}->>'kind' = 'cell' AND coalesce(${r}->>'cellKey', '') <> ''
              AND EXISTS (SELECT 1 FROM widget_definitions wd
                          WHERE wd.type_key = ${r}->>'cellKey' AND wd.is_active)))`;
      const perScopeBinding = (
        b: string
      ) => `${b}.subject_kind IN ('workspace', 'project')
            AND ${b}.subject_id IS NOT NULL AND ${b}.content_kind = 'entity-detail'
            AND ${b}.surface = 'app' AND ${b}.revoked_at IS NULL`;
      // The space a workspace row names, or NULL for an id that is no uuid
      // (never cast unguarded: one such row would abort the conversion).
      const subjectSpace = (b: string) =>
        `(CASE WHEN ${b}.subject_id ~ ${UUID_TEXT} THEN ${b}.subject_id::uuid END)`;
      // A row the reader READ as the space's Home: a space's Home resolved in
      // that space, so a workspace-scope row of another space never answered
      // (the retired `bindingLensFor`); a workspace row whose id is no uuid
      // names no space. Such a row is never promoted to a Home.
      const wasRead = (b: string) => `(${b}.subject_kind <> 'workspace'
            OR (${subjectSpace(b)} IS NOT NULL
                AND (${b}.scope_kind::text <> 'workspace'
                     OR ${b}.workspace_id = ${subjectSpace(b)})))`;
      await runStatement(
        tx,
        `
        CREATE TEMP TABLE _scope_home_pick ON COMMIT DROP AS
        WITH has_home AS (
          SELECT DISTINCT l.from_type AS anchor_kind, l.from_id AS anchor_id
          FROM links l
          WHERE l.link_type = 'attaches' AND l.from_type IN ('workspace', 'project')
            AND l.metadata->>'slot' = 'detail' AND ${LIVE_TARGET}
        ),
        bound AS (
          SELECT DISTINCT ON (b.subject_kind, b.subject_id)
                 b.subject_kind AS anchor_kind, b.subject_id AS anchor_id,
                 b.ref AS r, 'binding'::text AS src, b.id::text AS binding_id,
                 CASE WHEN b.subject_kind = 'workspace' THEN ${subjectSpace("b")}
                      ELSE coalesce(b.workspace_id, p.workspace_id) END AS workspace_id,
                 b.created_by AS user_id
          FROM renderer_bindings b
          LEFT JOIN projects p ON b.subject_kind = 'project' AND p.id::text = b.subject_id
          WHERE ${perScopeBinding("b")} AND b.scope_kind::text <> 'user'
            AND ${wasRead("b")} AND ${usable("b.ref")}
          ORDER BY b.subject_kind, b.subject_id,
                   CASE b.scope_kind::text WHEN 'workspace' THEN 0 WHEN 'project' THEN 1 ELSE 2 END,
                   b.created_at DESC
        ),
        mirror AS (
          SELECT 'workspace'::text AS anchor_kind, w.id::text AS anchor_id,
                 w.settings->'layout'->'primarySurface' AS r, 'start-page'::text AS src,
                 NULL::text AS binding_id, w.id AS workspace_id, w.owner_id AS user_id
          FROM workspaces w
          WHERE ${usable("w.settings->'layout'->'primarySurface'")}
        ),
        candidates AS (
          SELECT * FROM bound
          UNION ALL
          SELECT m.* FROM mirror m
          WHERE NOT EXISTS (
            SELECT 1 FROM bound b2
            WHERE b2.anchor_kind = m.anchor_kind AND b2.anchor_id = m.anchor_id)
        )
        SELECT c.*, gen_random_uuid() AS cell_id
        FROM candidates c
        WHERE NOT EXISTS (
          SELECT 1 FROM has_home h
          WHERE h.anchor_kind = c.anchor_kind AND h.anchor_id = c.anchor_id)
      `
      );
      // Counted BEFORE the bindings are revoked: what is not moved.
      const kept = await runStatement<{ n: number }>(
        tx,
        `
        SELECT
          (SELECT count(*)::int FROM _scope_home_pick x
           WHERE x.r->>'kind' = 'cell' AND x.workspace_id IS NULL)
          + (SELECT count(*)::int FROM renderer_bindings b
             WHERE ${perScopeBinding("b")} AND b.scope_kind::text <> 'user'
               AND (NOT ${wasRead("b")} OR NOT ${usable("b.ref")}))
          + (SELECT count(*)::int FROM workspaces w
             WHERE w.settings->'layout'->'primarySurface' IS NOT NULL
               AND jsonb_typeof(w.settings->'layout'->'primarySurface') = 'object'
               AND NOT ${usable("w.settings->'layout'->'primarySurface'")})
          + (SELECT count(*)::int FROM renderer_bindings b
             WHERE b.subject_kind IN ('workspace', 'project') AND b.subject_id IS NULL
               AND b.content_kind = 'entity-detail' AND b.revoked_at IS NULL) AS n
      `
      );
      const homeMeta = `jsonb_build_object(
          'position', (SELECT count(*)::int FROM links lp
                       WHERE lp.from_type = s.anchor_kind AND lp.from_id = s.anchor_id
                         AND lp.link_type = 'attaches'),
          'slot', 'detail', 'migratedFrom', '${op.source}', 'homeFrom', s.src)`;
      const cellRows = await runStatement<{ cells: number; edges: number }>(
        tx,
        `
        WITH s AS MATERIALIZED (
          SELECT * FROM _scope_home_pick x
          WHERE x.r->>'kind' = 'cell' AND x.workspace_id IS NOT NULL
        ),
        cells AS (
          INSERT INTO cell_instances (id, workspace_id, user_id, cell_type, config, created_by_kind, trust_level)
          SELECT s.cell_id, s.workspace_id, s.user_id, s.r->>'cellKey',
                 CASE WHEN jsonb_typeof(s.r->'props') = 'object' THEN s.r->'props' ELSE '{}'::jsonb END,
                 'system', 'trusted'
          FROM s
          RETURNING id
        ),
        edges AS (
          INSERT INTO links (workspace_id, from_type, from_id, to_type, to_id, link_type, metadata, created_by)
          SELECT s.workspace_id, s.anchor_kind, s.anchor_id, 'cell_instance', s.cell_id::text, 'attaches',
                 ${homeMeta}, s.user_id
          FROM s JOIN cells c ON c.id = s.cell_id
          ON CONFLICT DO NOTHING
          RETURNING id
        )
        SELECT (SELECT count(*)::int FROM cells) AS cells,
               (SELECT count(*)::int FROM edges) AS edges
      `
      );
      const viewRows = await runStatement<{ edges: number }>(
        tx,
        `
        WITH s AS MATERIALIZED (
          SELECT x.*, x.r->>'viewId' AS view_id FROM _scope_home_pick x
          WHERE x.r->>'kind' = 'view'
        ),
        edges AS (
          INSERT INTO links (workspace_id, from_type, from_id, to_type, to_id, link_type, metadata, created_by)
          SELECT s.workspace_id, s.anchor_kind, s.anchor_id, 'view', s.view_id, 'attaches',
                 ${homeMeta}, s.user_id
          FROM s
          ON CONFLICT (from_type, from_id, to_type, to_id, link_type)
            WHERE state = 'active' DO UPDATE
            SET metadata = (links.metadata - 'slot') || jsonb_build_object(
              'slot', 'detail', 'migratedFrom', '${op.source}',
              'homeFrom', EXCLUDED.metadata->>'homeFrom')
          RETURNING id
        )
        SELECT count(*)::int AS edges FROM edges
      `
      );
      // One event per scope whose home binding rows are dropped: what it
      // keeps as its Home now, and every pointer revoked (restorable by hand).
      await runStatement(
        tx,
        `
        INSERT INTO events (type, subject_id, subject_type, data, user_id, source)
        SELECT 'home.migrated', b.subject_id, b.subject_kind,
               jsonb_build_object(
                 'opKey', '${op.opKey}',
                 'kept', (SELECT jsonb_build_object('type', l.to_type, 'id', l.to_id,
                                                    'from', coalesce(l.metadata->>'homeFrom', 'attached'))
                          FROM links l
                          WHERE l.link_type = 'attaches' AND l.from_type = b.subject_kind
                            AND l.from_id = b.subject_id AND l.metadata->>'slot' = 'detail'
                            AND ${LIVE_TARGET}
                          ORDER BY l.created_at LIMIT 1),
                 'dropped', jsonb_agg(jsonb_build_object(
                   'source', 'binding', 'bindingId', b.id::text,
                   'scope', b.scope_kind::text, 'ref', b.ref) ORDER BY b.created_at)),
               'system', 'conversion'
        FROM renderer_bindings b
        WHERE ${perScopeBinding("b")}
        GROUP BY b.subject_kind, b.subject_id
      `
      );
      await runStatement(
        tx,
        `UPDATE renderer_bindings b SET revoked_at = now() WHERE ${perScopeBinding("b")}`
      );
      await runStatement(tx, `DROP TABLE IF EXISTS _scope_home_pick`);
      tally(
        (cellRows[0]?.edges ?? 0) + (viewRows[0]?.edges ?? 0),
        cellRows[0]?.cells ?? 0,
        kept[0]?.n ?? 0
      );
      return counts;
    }
    case "scope-home-link": {
      // A space's or a project's start page that is a WEBSITE or an APP, into
      // its ONE Home store as a LINK DOCUMENT (founder, 9 Dec 2026; the pair of
      // `scope-home`, which counted these and left them). Only a scope with NO
      // live Home attached (an attachment in its `detail` slot whose target
      // still exists: the same existence check as `scope-home`) is touched, so
      // a Home someone chose is never replaced, and a second run finds the
      // Home it wrote and does nothing. The mirror is read, never changed.
      //   SPACE, the mirror `settings.layout.primarySurface`:
      //     url             -> the address is the url;
      //     app, external   -> the app's url, with appId and rendererType;
      //     app, native     -> `synap://app/<appId>`, with appId and rendererType.
      //   PROJECT, what `scope-home` REVOKED without moving (a `url` or
      //   `external-app` home binding, named in that op's `home.migrated`
      //   event): the newest such pointer by scope (workspace, project, pod),
      //   as the url or the external app it was. Read from the event, so a
      //   binding a person revoked by hand is never brought back.
      // An address must be an http(s) URL with no credentials (the rule of
      // `webUrlSchema`, which every write door applies); a pointer with no
      // usable address (a url with none or a bad one, an app with no id, an
      // external app with no good url) is not moved and is COUNTED.
      const LIVE_HOME_TARGET = `(
          (l.to_type = 'view' AND EXISTS (SELECT 1 FROM views v WHERE v.id::text = l.to_id))
          OR (l.to_type = 'document' AND EXISTS (SELECT 1 FROM documents d WHERE d.id::text = l.to_id AND d.deleted_at IS NULL))
          OR (l.to_type = 'cell_instance' AND EXISTS (SELECT 1 FROM cell_instances c WHERE c.id::text = l.to_id)))`;
      const MIRROR = "w.settings->'layout'->'primarySurface'";
      // An http(s) URL with no `user:pass@` in its authority and no blank.
      const goodUrl = (
        u: string
      ) => `(coalesce(${u}, '') ~* '^https?://[^/?#[:space:]]'
          AND ${u} !~* '^https?://[^/?#]*@' AND ${u} !~ '[[:space:]]')`;
      // The shape of a movable website / app pointer, on `r` (a mirror, or a
      // binding normalised to the same shape).
      const movable = (r: string) => `(
          (${r}->>'kind' = 'url' AND ${goodUrl(`${r}->>'url'`)})
          OR (${r}->>'kind' = 'app' AND coalesce(${r}->>'appId', '') <> ''
              AND ((${r}->>'rendererType' = 'external' AND ${goodUrl(`${r}->>'url'`)})
                   OR coalesce(${r}->>'rendererType', 'native') <> 'external')))`;
      const UUID_TEXT =
        "'^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'";
      // A revoked project pointer, from `scope-home`'s own events, as the
      // mirror shape: a `url` binding is a url; an `external-app` an external app.
      const DROPPED_REF = `(CASE d.item->'ref'->>'kind'
            WHEN 'url' THEN jsonb_build_object('kind', 'url',
                 'url', d.item->'ref'->>'url', 'title', d.item->'ref'->>'title')
            WHEN 'external-app' THEN jsonb_build_object('kind', 'app',
                 'rendererType', 'external', 'appId', d.item->'ref'->>'appId',
                 'url', d.item->'ref'->>'url', 'title', d.item->'ref'->>'title')
          END)`;
      const DROPPED = `
        SELECT ev.subject_id AS project_id, d.ord, d.item->>'scope' AS scope, ${DROPPED_REF} AS r
        FROM events ev
        CROSS JOIN LATERAL jsonb_array_elements(
          CASE WHEN jsonb_typeof(ev.data->'dropped') = 'array' THEN ev.data->'dropped' ELSE '[]'::jsonb END
        ) WITH ORDINALITY AS d(item, ord)
        WHERE ev.type = 'home.migrated' AND ev.subject_type = 'project'
          AND ev.timestamp > timestamptz '2000-01-01'
          AND ev.data->>'opKey' = 'h3.surfaces.scope-home'
          AND d.item->>'source' = 'binding' AND d.item->>'scope' IS DISTINCT FROM 'user'
          AND d.item->'ref'->>'kind' IN ('url', 'external-app')`;
      await runStatement(
        tx,
        `
        CREATE TEMP TABLE _home_link_pick ON COMMIT DROP AS
        WITH has_home AS (
          SELECT DISTINCT l.from_type AS anchor_kind, l.from_id AS anchor_id
          FROM links l
          WHERE l.link_type = 'attaches' AND l.from_type IN ('workspace', 'project')
            AND l.metadata->>'slot' = 'detail' AND ${LIVE_HOME_TARGET}
        ),
        dropped AS (${DROPPED}),
        proj AS (
          SELECT DISTINCT ON (dr.project_id)
                 'project'::text AS anchor_kind, dr.project_id AS anchor_id,
                 p.workspace_id, p.user_id, dr.r, 'binding'::text AS src
          FROM dropped dr
          JOIN projects p ON p.id = (CASE WHEN dr.project_id ~ ${UUID_TEXT} THEN dr.project_id::uuid END)
          WHERE ${movable("dr.r")}
          ORDER BY dr.project_id,
                   CASE dr.scope WHEN 'workspace' THEN 0 WHEN 'project' THEN 1 ELSE 2 END,
                   dr.ord DESC
        ),
        space AS (
          SELECT 'workspace'::text AS anchor_kind, w.id::text AS anchor_id,
                 w.id AS workspace_id, w.owner_id AS user_id,
                 ${MIRROR} AS r, 'start-page'::text AS src
          FROM workspaces w
          WHERE jsonb_typeof(${MIRROR}) = 'object' AND ${movable(MIRROR)}
        ),
        candidates AS (SELECT * FROM space UNION ALL SELECT * FROM proj)
        SELECT c.*, gen_random_uuid() AS doc_id,
               CASE WHEN c.r->>'kind' = 'app'
                         AND coalesce(c.r->>'rendererType', 'native') <> 'external'
                    THEN 'synap://app/' || (c.r->>'appId')
                    ELSE c.r->>'url' END AS link_url
        FROM candidates c
        WHERE NOT EXISTS (SELECT 1 FROM has_home h
                          WHERE h.anchor_kind = c.anchor_kind AND h.anchor_id = c.anchor_id)
      `
      );
      // What is not moved, counted before anything is written: a space mirror
      // that is a url or an app and not movable, and a project with a revoked
      // url / external-app pointer, none of them movable, that has no live Home.
      const kept = await runStatement<{ n: number }>(
        tx,
        `
        SELECT
          (SELECT count(*)::int FROM workspaces w
           WHERE jsonb_typeof(${MIRROR}) = 'object'
             AND ${MIRROR}->>'kind' IN ('url', 'app')
             AND NOT ${movable(MIRROR)})
          + (SELECT count(DISTINCT dr.project_id)::int FROM (${DROPPED}) dr
             WHERE NOT ${movable("dr.r")}
               AND NOT EXISTS (SELECT 1 FROM _home_link_pick x
                               WHERE x.anchor_kind = 'project' AND x.anchor_id = dr.project_id)
               AND NOT EXISTS (SELECT 1 FROM links l
                               WHERE l.link_type = 'attaches' AND l.from_type = 'project'
                                 AND l.from_id = dr.project_id
                                 AND l.metadata->>'slot' = 'detail' AND ${LIVE_HOME_TARGET})) AS n
      `
      );
      const rows = await runStatement<{ edges: number }>(
        tx,
        `
        WITH s AS MATERIALIZED (SELECT * FROM _home_link_pick),
        docs AS (
          INSERT INTO documents (id, user_id, workspace_id, title, type, storage_url, storage_key, size, mime_type, metadata)
          SELECT s.doc_id, s.user_id, s.workspace_id,
                 coalesce(nullif(btrim(s.r->>'title'), ''), nullif(s.r->>'appId', ''), s.link_url),
                 'markdown', s.link_url, NULL, 0, NULL,
                 jsonb_strip_nulls(jsonb_build_object(
                   'external', true, 'homeLink', true,
                   'homeAnchor', jsonb_build_object('kind', s.anchor_kind, 'id', s.anchor_id),
                   'podAppClientId', nullif(s.r->'podApp'->>'clientId', ''),
                   'appId', nullif(s.r->>'appId', ''),
                   'rendererType', CASE WHEN s.r->>'kind' = 'app'
                     THEN CASE WHEN s.r->>'rendererType' = 'external' THEN 'external' ELSE 'native' END END))
          FROM s
          RETURNING id
        ),
        edges AS (
          INSERT INTO links (workspace_id, from_type, from_id, to_type, to_id, link_type, metadata, created_by)
          SELECT s.workspace_id, s.anchor_kind, s.anchor_id, 'document', s.doc_id::text, 'attaches',
                 jsonb_build_object(
                   'position', (SELECT count(*)::int FROM links lp
                                WHERE lp.from_type = s.anchor_kind AND lp.from_id = s.anchor_id
                                  AND lp.link_type = 'attaches'),
                   'slot', 'detail', 'migratedFrom', '${op.source}', 'homeFrom', s.src),
                 s.user_id
          FROM s JOIN docs d ON d.id = s.doc_id
          ON CONFLICT DO NOTHING
          RETURNING id
        )
        SELECT count(*)::int AS edges FROM edges
      `
      );
      // ONE event per moved scope, naming the pointer it read.
      await runStatement(
        tx,
        `
        INSERT INTO events (type, subject_id, subject_type, data, user_id, source)
        SELECT 'home.migrated', s.anchor_id, s.anchor_kind,
               jsonb_build_object(
                 'opKey', '${op.opKey}',
                 'kept', jsonb_build_object('type', 'document', 'id', s.doc_id::text, 'from', s.src),
                 'mirror', jsonb_build_object('source', s.src, 'ref', s.r)),
               'system', 'conversion'
        FROM _home_link_pick s
      `
      );
      await runStatement(tx, `DROP TABLE IF EXISTS _home_link_pick`);
      tally(rows[0]?.edges ?? 0, 0, kept[0]?.n ?? 0);
      return counts;
    }
    case "cell-relation": {
      const rows = await runStatement<{ edges: number }>(
        tx,
        `
        WITH s AS MATERIALIZED (
          SELECT DISTINCT ON (r.target_entity_id, r.source_cell_id)
                 r.target_entity_id::text AS anchor_id, e.workspace_id,
                 r.user_id, r.source_cell_id::text AS cell_id,
                 (row_number() OVER (PARTITION BY r.target_entity_id ORDER BY r.created_at, r.source_cell_id) - 1) AS rank
          FROM relations r
          JOIN entities e ON e.id = r.target_entity_id AND e.deleted_at IS NULL
          JOIN cell_instances c ON c.id = r.source_cell_id
          WHERE r.source_kind = 'cell' AND r.source_cell_id IS NOT NULL
            AND r.target_entity_id IS NOT NULL
          ORDER BY r.target_entity_id, r.source_cell_id, r.created_at
        ),
        edges AS (
          INSERT INTO links (workspace_id, from_type, from_id, to_type, to_id, link_type, metadata, created_by)
          SELECT s.workspace_id, 'entity', s.anchor_id, 'cell_instance', s.cell_id, 'attaches',
                 ${meta(null).replace("__FROM__", "entity").replace("__ID__", "s.anchor_id")}, s.user_id
          FROM s
          ON CONFLICT DO NOTHING
          RETURNING id
        )
        SELECT count(*)::int AS edges FROM edges
      `
      );
      const kept = await runStatement<{ n: number }>(
        tx,
        `
        SELECT count(*)::int AS n FROM relations r
        WHERE r.source_kind = 'cell' AND r.source_cell_id IS NOT NULL
          AND (
            NOT EXISTS (SELECT 1 FROM cell_instances c WHERE c.id = r.source_cell_id)
            OR NOT EXISTS (SELECT 1 FROM entities e WHERE e.id = r.target_entity_id AND e.deleted_at IS NULL)
          )
      `
      );
      tally(rows[0]?.edges ?? 0, 0, kept[0]?.n ?? 0);
      return counts;
    }
  }
}

/** Run one lifecycle heal and report its row count under `key`. */
async function applyHeal(
  tx: Sql,
  key: "facetsInitialStatusFilled" | "lifecycleListsHealed",
  heal: (tx: Sql) => Promise<number>
): Promise<OpCounts> {
  const n = await heal(tx);
  return n ? { [key]: n } : {};
}

/**
 * Keep the lifecycle COLUMNS (the truth) in step with an op that changed data
 * (backend review F12). An op writes `properties` — a value remap, a role
 * folded into a status, a profile merge — and only the projection builder
 * knows which of those keys is a declared lifecycle. So every op that changed
 * anything re-projects the profiles it touches (`opProfileSlugs`, derived per
 * op type), in the SAME transaction. The boot-time `projectLifecycleColumns`
 * op is ledgered once, so an operator running a deferred op later would
 * otherwise leave the columns stale for good. Idempotent: only rows whose
 * columns differ from the projection are touched.
 */
async function reprojectAfterOp(
  tx: Sql,
  op: ConversionOp,
  counts: OpCounts
): Promise<OpCounts> {
  if (op.op === "projectLifecycleColumns") return counts;
  if (Object.values(counts).every((v) => !v)) return counts;
  const slugs = opProfileSlugs(op);
  const re = await applyProjectLifecycleColumns(
    tx,
    slugs === EVERY_PROFILE ? null : { profileSlugs: slugs }
  );
  return { ...counts, ...re };
}

/** Fill the lifecycle columns from the read projection (one builder, see the op). */
async function applyProjectLifecycleColumns(
  tx: Sql,
  scope: LifecycleProjectionScope = null
): Promise<OpCounts> {
  let projected = 0;
  let uncategorized = 0;
  for (const q of lifecycleProjectionQueries(scope)) {
    // Re-enter the compiled statement through the TAGGED-template door every
    // `Sql` here supports (postgres.js and the PGlite shims alike): split on
    // its `$n` placeholders and pass the params in placeholder order.
    const parts = q.text.split(/\$\d+/);
    const strings = Object.assign([...parts], { raw: [...parts] });
    const values = [...q.text.matchAll(/\$(\d+)/g)].map(
      (m) => q.params[Number(m[1]) - 1]
    );
    const rows = (await tx(
      strings as unknown as TemplateStringsArray,
      ...(values as never[])
    )) as unknown as Array<{ uncategorized: boolean }>;
    projected += rows.length;
    uncategorized += rows.filter((r) => r.uncategorized).length;
  }
  const counts: OpCounts = {};
  if (projected) counts.lifecycleColumnsProjected = projected;
  if (uncategorized) counts.lifecycleUncategorized = uncategorized;
  return counts;
}

/**
 * Resolve the target KIND profile id for a source row of a given workspace
 * scope. Workspace-aware, mirroring ProfileResolutionService.resolveProfile /
 * ProfileRepository.getBySlugForWorkspace: a workspace-scope target in the
 * SAME workspace wins, then a shared target, then the system/global one. For a
 * system source (workspace_id NULL) no workspace-scope target matches, so it
 * resolves to the system row. Returns null when no active profile carries the
 * slug at all.
 */
async function resolveTargetProfileId(
  sql: Sql,
  slug: string,
  workspaceId: string | null
): Promise<string | null> {
  const rows = await sql<Array<{ id: string }>>`
    SELECT id FROM profiles
    WHERE slug = ${slug} AND is_active = true
      AND (
        scope = 'system'
        OR scope = 'shared'
        OR (scope = 'workspace' AND workspace_id IS NOT DISTINCT FROM ${workspaceId})
      )
    ORDER BY CASE
        WHEN scope = 'workspace' AND workspace_id IS NOT DISTINCT FROM ${workspaceId} THEN 0
        WHEN scope = 'shared' THEN 1
        WHEN scope = 'system' THEN 2
        ELSE 3 END,
      created_at ASC
    LIMIT 1
  `;
  return rows[0]?.id ?? null;
}
