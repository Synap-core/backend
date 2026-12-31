import { createHash } from "node:crypto";
import {
  db,
  getDb,
  ProfileResolutionService,
  PropertyValidationService,
  KnowledgeFormConflictError,
  resolveKindWritePin,
  eq,
  entities,
  and,
  inArray,
  isNull,
  drizzleSql,
  profileSlugScopeCondition,
  entityIdentitySignals,
  withSpaceGrants,
} from "@synap/database";
import {
  workspaceLensWhere,
  ownerPrivateVisibleWhere,
} from "../../utils/user-visible-where.js";
import {
  normalizeLinkTargetName,
  toSlug,
  type ImportItem,
} from "../../import/import-items.js";
import { createLogger } from "@synap-core/core";
import {
  buildAvailableProfiles,
  withEffectiveProperties,
  type AccessibleProfileLike,
} from "../../routers/capture.js";
import {
  completeKnowledgeProperties,
  PROJECT_PLACEMENT_EXPLICIT_ONLY,
} from "@synap/database";
import {
  parseCsvTable,
  type CsvTablePlan,
} from "../../import/import-adapters.js";
import type { CsvProfileCatalogEntry } from "../../import/csv-table-refine.js";
import {
  fileLeftOutPassages,
  type LeftOutPassages,
} from "../../import/left-out-records.js";
import { resolveIntelligenceService } from "../../utils/intelligence-routing.js";
import type { CompositeProposalOperation } from "@synap-core/types/proposals";
import {
  computeImportGraphIdempotencyKey,
  findPriorCaptureGraphProposal,
} from "../../utils/pending-capture-dedup.js";
import type { OrchestratorContext } from "./types.js";
import type { ImportEngine } from "../../import/import-units.js";
import { majoritySpace } from "./item-homes.js";
import {
  identitySignalsOf,
  type PodIdentityCandidate,
} from "../../import/import-identities.js";
import { entityWriteVisibleWhere } from "../../routers/entities/helpers.js";
import type { ImportAnalysisPlan } from "@synap/intelligence-client";
import { buildImportTitle } from "../../import/import-title.js";
import { reachableImportWorkspaces } from "./item-homes.js";
import { relationTypesForStructurer } from "../../utils/relation-types.js";
import {
  kindsHomedElsewhere,
  kindsUsableInSpace,
} from "../../import/import-kinds-in-space.js";
import type { StructureRelationType } from "../../import/import-deep.js";
import {
  buildKindShapes,
  type KindShape,
} from "../../import/extracted-records.js";

const logger = createLogger({ module: "import-orchestrator/structuring" });

/**
 * The import proposal's title — what approving it creates, counted by kind,
 * and the file(s) it came from ("Import 1,489 people, 1,338 companies and
 * 1,462 links from Connections.csv"). One builder for every import writer
 * (analyze / analyzeLarge); the pure implementation is `buildImportTitle`.
 * The quality line is NOT part of it: it lives in `data.quality`.
 */
export const buildImportSummary = buildImportTitle;

/**
 * Per-op homes summary for an import graph — how create_entity ops are
 * distributed across workspaces / projects. Consumed by analyze/analyzeLarge
 * return payloads so the client can render multi-home placement before apply.
 */
export type ImportHomesSummary = {
  /** targetWorkspaceId → create_entity count */
  byWorkspace: Record<string, number>;
  /** create_entity ops with no targetWorkspaceId (pod-wide) */
  podWide: number;
  /** projectId → create_entity count */
  byProject: Record<string, number>;
  /**
   * True when the graph spans more than one home:
   * >1 distinct workspace pins, OR mix of pod-wide + at least one pin.
   */
  multiHome: boolean;
};

/**
 * Tally create_entity ops into a homes summary. Pure / side-effect free.
 */
export function computeImportHomes(
  operations: ReadonlyArray<CompositeProposalOperation>
): ImportHomesSummary {
  const byWorkspace: Record<string, number> = {};
  const byProject: Record<string, number> = {};
  let podWide = 0;
  for (const op of operations) {
    if (op.op !== "create_entity") continue;
    const ws = op.targetWorkspaceId;
    if (typeof ws === "string" && ws.length > 0) {
      byWorkspace[ws] = (byWorkspace[ws] ?? 0) + 1;
    } else {
      podWide++;
    }
    const projectId = op.projectId;
    if (typeof projectId === "string" && projectId.length > 0) {
      byProject[projectId] = (byProject[projectId] ?? 0) + 1;
    }
  }
  const workspaceKeys = Object.keys(byWorkspace);
  const multiHome =
    workspaceKeys.length > 1 || (podWide > 0 && workspaceKeys.length > 0);
  return { byWorkspace, podWide, byProject, multiHome };
}

/**
 * Majority targetWorkspaceId among create_entity pins (highest count wins;
 * ties break by first-seen insertion order of Object.keys). Null when no pins.
 */
export function majorityWorkspaceFromHomes(
  homes: ImportHomesSummary
): string | null {
  return majoritySpace(Object.entries(homes.byWorkspace)) ?? null;
}

/**
 * Stamp a graph's process home onto **workspace-scoped** create_entity ops only.
 *
 * THE one home-stamp for import + capture graphs (parity). Pod-scope kinds
 * (person, company, knowledge, …) stay unpinned so materialize leaves them
 * pod-wide; role facets carry domain visibility. Does NOT overwrite existing
 * per-op `targetWorkspaceId` pins (multi-home import paths).
 *
 * Uses {@link resolveKindWritePin} so create doors and graph stamps share ONE rule.
 */
export async function stampScopeAwareHomesOnOps(
  operations: CompositeProposalOperation[],
  graphWorkspaceId: string | null | undefined,
  getEntityScope: (profileSlug: string) => Promise<"pod" | "workspace">
): Promise<void> {
  if (!graphWorkspaceId) return;
  for (let i = 0; i < operations.length; i++) {
    const op = operations[i];
    if (op.op !== "create_entity") continue;
    if (op.targetWorkspaceId) continue;
    if (op.existingEntityId) continue;
    const entityScope = await getEntityScope(op.profileSlug);
    const pin = resolveKindWritePin({
      entityScope,
      routedWorkspaceId: graphWorkspaceId,
    });
    if (pin.targetWorkspaceId) {
      operations[i] = { ...op, targetWorkspaceId: pin.targetWorkspaceId };
    }
  }
}

/**
 * The `data` payload for an `import.graph` proposal. Centralised so the three
 * proposal-creation sites (analyze / analyzeLarge) cannot drift —
 * a new provenance field is added ONCE, here. These keys are read by
 * `buildRequestFromProposal` → the proposal review UI:
 *   source     — where it came from
 *   sourceId   — stable id of this import unit (batchId, else the proposal target)
 *   contentRef — object-storage location of the raw uploaded blob, when one exists
 *   reasoning  — human-readable justification, when a producer has one
 *   idempotencyKey — content hash of the graph, so a re-analyze of the SAME
 *                    corpus resolves to the prior proposal instead of filing a
 *                    duplicate. Derived HERE (not at the call sites) so no
 *                    import writer can forget it — the exact defect this closes:
 *                    3 of 4 `import.graph` writers stamped nothing, and
 *                    `data->>'idempotencyKey' = $key` never matches NULL, so a
 *                    keyless proposal was invisible to dedup forever.
 *                    Omitted (not null) when the graph is degenerate — see
 *                    `computeImportGraphIdempotencyKey`.
 */
export function buildImportGraphProposalData(input: {
  operations: CompositeProposalOperation[];
  source: string;
  sourceId: string;
  /** An AI-read run's input key (`importInputKey`): wins over the graph's. */
  inputKey?: string | null;
  /**
   * The source root the run read (`sourceRootId`), so a later run of the
   * same root finds this proposal while it waits and replaces it
   * (`findPendingImportsOfSourceRoot`, finding d7f3d867).
   */
  sourceRootId?: string | null;
  /** Scope folded into the idempotency key (parity with the capture lane). */
  workspaceId?: string | null;
  projectId?: string | null;
  /** See `importGraphIdempotencyKey` — a rerun session's own dedup namespace. */
  idempotencyNamespace?: string;
  contentRef?: { storageKey: string; mimeType?: string; size?: number };
  reasoning?: string;
  /** Continuous-improvement report (refuse → inspect → re-run → apply). */
  quality?: unknown;
  homes?: unknown;
  corpusMap?: unknown;
  /** Staged raw item documents (`recordImportIntake`). Empty ⇒ omitted. */
  sourceDocumentIds?: string[];
  /** Who each row is — linked, matched by name, kept separate (the review). */
  identities?: unknown;
  /**
   * A re-run of a source root (`import-stable-identity.ts`): what it updates,
   * leaves unchanged, and the files imported before and absent now (`missing`,
   * never deleted).
   */
  reimport?: unknown;
  /**
   * `separate` resolutions the approval applies by op ref (a same-name row
   * backed by a different strong signal). See `applyProposalApproval`.
   */
  proposedIdentityResolutionByRef?: Record<string, { verb: "separate" }>;
  /**
   * A vault import's projects and views (`planVaultStructure`), for the
   * review's Projects and Views steps.
   */
  vaultStructure?: unknown;
  /** What the import's rules changed on a record, by op ref (`ImportChangedBy`). */
  changedBy?: Record<string, unknown>;
  /**
   * What is filed UNTICKED (`not_confirmed`): the review ticks it with
   * `restoreItem`. Read by the approval like a reviewer's dispositions.
   */
  dispositions?: Record<string, unknown>;
  /**
   * The passages the run left out: each with its text is filed as a dropped
   * item (`fileLeftOutPassages`). Not part of the dedup key.
   */
  leftOut?: LeftOutPassages;
}): Record<string, unknown> {
  const idempotencyKey = importGraphIdempotencyKey(input);
  const filed = fileLeftOutPassages(input);
  return {
    operations: filed.operations,
    source: input.source,
    sourceId: input.sourceId,
    // An import files into a project only when its caller named one
    // (`projectId`), never into the project of the session that ran it.
    ...PROJECT_PLACEMENT_EXPLICIT_ONLY,
    ...(idempotencyKey ? { idempotencyKey } : {}),
    ...(input.sourceRootId ? { sourceRootId: input.sourceRootId } : {}),
    ...(input.sourceDocumentIds?.length
      ? { sourceDocumentIds: input.sourceDocumentIds }
      : {}),
    ...(input.contentRef ? { contentRef: input.contentRef } : {}),
    ...(input.reasoning ? { reasoning: input.reasoning } : {}),
    ...(filed.quality ? { quality: filed.quality } : {}),
    ...(input.homes ? { homes: input.homes } : {}),
    ...(input.corpusMap ? { corpusMap: input.corpusMap } : {}),
    ...(input.identities ? { identities: input.identities } : {}),
    ...(input.reimport ? { reimport: input.reimport } : {}),
    ...(input.proposedIdentityResolutionByRef
      ? {
          proposedIdentityResolutionByRef:
            input.proposedIdentityResolutionByRef,
        }
      : {}),
    ...(input.vaultStructure ? { vaultStructure: input.vaultStructure } : {}),
    ...(input.changedBy && Object.keys(input.changedBy).length > 0
      ? { changedBy: input.changedBy }
      : {}),
    ...(Object.keys(filed.dispositions).length > 0
      ? { dispositions: filed.dispositions }
      : {}),
  };
}

/**
 * The dedup LOOKUP for the import lane — the sibling of the stamp above, and the
 * half without which stamping is inert (the lane never called it: only
 * `submitCaptureGraph` did). Mirrors `submitCaptureGraph`'s handling exactly:
 * the caller's OWN prior pending / auto-approved `import.graph` proposal under
 * the SAME content key is RETURNED instead of filing a second row.
 *
 * Best-effort by design: a lookup hiccup must never block a real import, so any
 * throw falls through to `null` (= file normally), same as the capture lane.
 * A `null` key (degenerate graph) short-circuits — it must never be turned into
 * a `data->>'idempotencyKey' IS NULL` scan, which would make every keyless
 * historical proposal match everything.
 */
/**
 * THE import-graph dedup key — used by BOTH the stamp and the lookup above, so
 * the two can never disagree. Without a namespace it is exactly the content
 * key (every existing caller is unchanged). With one — a rerun session's
 * `rerun:<sessionId>` — the content key is prefixed, so re-structuring the SAME
 * corpus in a new session files its own proposal instead of handing back the
 * parent's, while a double submit inside that session still dedups. A
 * degenerate graph stays keyless either way.
 */
export function importGraphIdempotencyKey(input: {
  workspaceId?: string | null;
  projectId?: string | null;
  operations: ReadonlyArray<CompositeProposalOperation>;
  idempotencyNamespace?: string;
  /**
   * An AI-read run's key: what was READ (`importInputKey`), not what the model
   * made of it. The model's graph differs on every read, so a graph key never
   * matched and the same unchanged folder re-filed a second proposal while
   * the first still waited (dogfood, 15 Dec 2026).
   */
  inputKey?: string | null;
}): string | null {
  if (input.inputKey) {
    return input.idempotencyNamespace
      ? `${input.idempotencyNamespace}:${input.inputKey}`
      : input.inputKey;
  }
  const contentKey = computeImportGraphIdempotencyKey({
    workspaceId: input.workspaceId ?? null,
    projectId: input.projectId ?? null,
    operations: input.operations,
  });
  if (!contentKey) return null;
  return input.idempotencyNamespace
    ? `${input.idempotencyNamespace}:${contentKey}`
    : contentKey;
}

export async function findPriorImportGraphProposal(
  input: {
    userId: string;
    workspaceId: string | null;
    projectId?: string | null;
    operations: CompositeProposalOperation[];
    idempotencyNamespace?: string;
    inputKey?: string | null;
  },
  /** Test seam only — production always uses the module-level connection. */
  database: typeof db = db
): Promise<{ id: string; status: string; sessionId: string | null } | null> {
  const idempotencyKey = importGraphIdempotencyKey(input);
  if (!idempotencyKey) return null;
  try {
    const prior = await findPriorCaptureGraphProposal(database, {
      userId: input.userId,
      idempotencyKey,
    });
    // `sessionId` so a re-sent analyze lands in the PRIOR run's room — the
    // caller owner-checks it before reuse.
    return prior
      ? {
          id: prior.id,
          status: prior.status,
          sessionId: prior.sessionId ?? null,
        }
      : null;
  } catch (err) {
    logger.warn(
      { err, userId: input.userId },
      "import.graph: prior-proposal idempotency lookup failed (filing fresh)"
    );
    return null;
  }
}

/**
 * The target workspace's REAL profiles → typed hints for the structuring model +
 * the allow-list of slugs assignable as a type, plus the user's workspaces.
 */
export type ProfileHints = {
  availableProfiles: ReturnType<typeof buildAvailableProfiles>;
  validSlugs: Set<string>;
  availableWorkspaces: Array<{
    id: string;
    name: string;
    description?: string;
  }>;
  /**
   * Preflight against the REAL profile schema. Deep structuring calls this for
   * every entity it is about to emit as a `create_entity` op; an op that would
   * fail `EntityRepository.create`'s required-property validation at apply is
   * degraded to a `note` (title + body preserved) instead of being queued as a
   * hollow shell that hard-fails the whole proposal. Never a hardcoded list —
   * this is `getEffectiveProperties` through the same door the materializer uses.
   */
  validateEntity: EntitySchemaValidator;
  /**
   * The relation types offered to the structuring model
   * (`relationTypesForStructurer`); absent when the read failed.
   */
  availableRelationTypes?: StructureRelationType[];
  /**
   * The pod's kinds as they declare themselves (`buildKindShapes`): what the
   * deep import checks a drawn-out record against after the AI step.
   */
  kindShapes?: ReadonlyMap<string, KindShape>;
  /**
   * Every accessible profile with its kind/role nature, the kinds a role may
   * sit on, and its effective property slugs — what the deterministic CSV
   * post-plan step (`refineCsvTablePlan`) reads to map a planner's columns onto
   * EXISTING properties and turn a role pick into kind + facet.
   */
  profileCatalog: CsvProfileCatalogEntry[];
  /**
   * The profiles the CSV table planner is offered: every one in a space; at
   * pod altitude only what a pod-wide row can be (see `csvPlannerProfiles`).
   */
  csvPlannerProfiles: ReturnType<typeof buildAvailableProfiles>;
};

/**
 * What the CSV table planner may type a row as. In a space: every accessible
 * profile. Pod-wide (no space): only pod-scope kinds and roles — a pod-wide
 * import has no space to home a workspace-scoped kind in, and the union of
 * every space's kinds is what the planner was handed when it returned no plan
 * for a pod-wide contacts import (live dry run 2026-10-22: ~120 profiles
 * pod-wide vs ~32 in the CRM space; same file, a plan only in the space).
 * Pure.
 */
export function csvPlannerProfiles<P extends { slug: string }>(
  availableProfiles: P[],
  profiles: ReadonlyArray<{
    slug: string;
    profileKind?: string | null;
    entityScope?: string | null;
  }>,
  workspaceId: string | null | undefined
): P[] {
  if (workspaceId) return availableProfiles;
  const podWide = new Set(
    profiles
      .filter((p) => p.profileKind === "role" || p.entityScope === "pod")
      .map((p) => p.slug)
  );
  return availableProfiles.filter((p) => podWide.has(p.slug));
}

/** Project the accessible profiles (+ their effective properties) into the
 *  catalog `refineCsvTablePlan` reads. Pure. */
export function buildCsvProfileCatalog(
  profiles: ReadonlyArray<
    AccessibleProfileLike & {
      profileKind?: string | null;
      applicableKinds?: string[] | null;
    }
  >
): CsvProfileCatalogEntry[] {
  return profiles.map((p) => ({
    slug: p.slug,
    profileKind: p.profileKind === "role" ? "role" : "kind",
    applicableKinds: Array.isArray(p.applicableKinds) ? p.applicableKinds : [],
    propertySlugs: (p.effectiveProperties ?? []).map((prop) => prop.slug),
  }));
}

/**
 * Validate the properties an extracted entity would materialize with, against
 * the profile's effective schema in this workspace lens.
 * Returns `{ valid: true }` for an unknown slug (typing is gated separately by
 * `validSlugs`) and for any resolution failure — this gate must never REJECT
 * more than the materializer would.
 */
export type EntitySchemaValidator = (input: {
  profileSlug: string;
  title?: string;
  properties?: Record<string, unknown>;
  content?: string;
}) => Promise<{
  valid: boolean;
  errors: string[];
  /** The kind's status sent under another key, to file under its field. */
  moved?: ReadonlyArray<{ key: string; field: string }>;
}>;

/**
 * Build the preflight validator over a live `ProfileResolutionService`.
 * Mirrors `submit-capture-graph.ts`'s PREFLIGHT block (the capture-graph twin of
 * this gate): same `validateEntityCreateForProposal` door, same `content`
 * folding, same profile-defaults merge — so import and capture agree on what
 * "materializable" means. Per-profile resolution is memoized for the batch.
 */
export function makeEntitySchemaValidator(
  profileService: ProfileResolutionService,
  propertyValidation: PropertyValidationService,
  ctx: { userId: string; workspaceId: string | null }
): EntitySchemaValidator {
  const profileMemo = new Map<
    string,
    Promise<{ id: string; defaultValues: Record<string, unknown> } | null>
  >();
  const resolve = (slug: string) => {
    let hit = profileMemo.get(slug);
    if (!hit) {
      hit = profileService
        .resolveProfile(slug, ctx.userId, ctx.workspaceId)
        .then((p) =>
          p
            ? {
                id: p.id,
                defaultValues:
                  (p.defaultValues as Record<string, unknown>) ?? {},
              }
            : null
        )
        .catch(() => null);
      profileMemo.set(slug, hit);
    }
    return hit;
  };

  return async ({ profileSlug, title, properties, content }) => {
    const profile = await resolve(profileSlug);
    // Unknown profile ⇒ nothing to validate against. Slug typing is already
    // gated by `validSlugs`; failing open here keeps this gate no stricter than
    // the materializer.
    if (!profile) return { valid: true, errors: [] };
    let propsToCheck: Record<string, unknown> = { ...(properties ?? {}) };
    if (profileSlug === "knowledge") {
      try {
        // Use the canonical compatibility door — it carries the same inference
        // logic as the capture free-text lane, via inferKnowledgeForm from the
        // entity's own words. Previously the structured `entities[]` lane called the
        // bare `normalizeKnowledgeProperties` which silently dropped the required
        // `knowledgeForm` when there is no legacy `ek_type`. The wrapper carries the
        // fallback, and `completeKnowledgeProperties` is the existing write-time door
        // designed for exactly this case.
        //
        // Infer from BODY, not title. A title is a much weaker discriminator than
        // body text — "pod setup" contains no caution keywords and would default to
        // "fact" silently, which is a quiet wrong answer. The free-text lane uses
        // input.content.slice(0, 200); match it. Fall back to title only when the
        // entity has no body (a structured entity that is title-only is genuinely
        // ambiguous, and title is the best evidence we have).
        // The required claim comes from the TITLE first (a knowledge title is
        // the claim's short handle), never from the 200-char inference slice.
        propsToCheck = completeKnowledgeProperties(
          propsToCheck,
          (content ?? title ?? "").slice(0, 200),
          [title, content]
        );
      } catch (error) {
        if (error instanceof KnowledgeFormConflictError) {
          return { valid: false, errors: [error.message] };
        }
        throw error;
      }
    }
    // A body materializes as a linked document / inline `content` property —
    // fold it in exactly as the materializer does so a profile that REQUIRES
    // `content` isn't falsely flagged when prose was supplied.
    if (content) propsToCheck.content = content;
    try {
      return await propertyValidation.validateEntityCreateForProposal(
        propsToCheck,
        profile.id,
        ctx.workspaceId,
        {
          ...(title !== undefined ? { title } : {}),
          profileDefaults: profile.defaultValues,
        }
      );
    } catch (err) {
      logger.warn(
        { err, profileSlug },
        "import preflight: property validation threw — treating entity as valid (no stricter than materialize)"
      );
      return { valid: true, errors: [] };
    }
  };
}

/**
 * Resolve the target workspace's REAL profiles → typed hints for the
 * structuring model + the allow-list of slugs assignable as a type. Same
 * resolution rest/capture.ts uses for /import/analyze + /import/apply. The
 * caller (ImportOrchestrator) memoizes the result per-batch.
 */
export async function resolveProfileHints(
  ctx: OrchestratorContext
): Promise<ProfileHints> {
  const { workspaceId, userId } = ctx;
  const db2 = await getDb();
  const profileService = new ProfileResolutionService(db2);
  const visible = await profileService.getAccessibleProfiles(
    userId,
    workspaceId
  );
  // Only the kinds usable in the import's space, plus the pod-wide ones: the
  // person may SEE another space's kinds, but a record of this import lands
  // here (finding 6dfcf36d). Grants are read only for kinds homed elsewhere.
  const elsewhere = kindsHomedElsewhere(visible, workspaceId ?? null);
  const grants = elsewhere.length
    ? await withSpaceGrants(
        db2,
        "profile",
        elsewhere.map((p) => ({ id: p.id }))
      )
    : [];
  const accessible = kindsUsableInSpace(
    visible,
    workspaceId ?? null,
    new Map(grants.map((g) => [g.id, g.sharedWith]))
  );
  // The REAL property schema per profile — without this the structuring model
  // is told the slugs but not the properties, and returns titles with
  // `properties: {}` (hollow entities). See `withEffectiveProperties`.
  const withProps = await withEffectiveProperties(
    profileService,
    accessible as unknown as AccessibleProfileLike[],
    workspaceId
  );
  const availableProfiles = buildAvailableProfiles(withProps);
  // The spaces this import may place items in (`reachableImportWorkspaces`):
  // read by the structuring model (where notes belong), by path matching and
  // by an item's own `workspaceId`. Filtered by the calling key's grant, with
  // no cap: the old `limit(8)` dropped spaces silently and offered spaces
  // outside the grant, whose pick then refused the whole import.
  // The relation types a write in this space accepts, offered to the model so
  // a link names what it is (finding 122ebfc3 round: 87% of an import's links
  // were the generic `references`; the import sent no relation types, so the
  // model saw only the IS defaults). A failed read omits it (logged).
  const [wsRows, availableRelationTypes] = await Promise.all([
    reachableImportWorkspaces(db2, userId),
    relationTypesForStructurer(db2, workspaceId ?? null, "import"),
  ]);
  return {
    availableProfiles,
    validSlugs: new Set(availableProfiles.map((p) => p.slug)),
    kindShapes: buildKindShapes(withProps),
    availableWorkspaces: wsRows,
    ...(availableRelationTypes ? { availableRelationTypes } : {}),
    validateEntity: makeEntitySchemaValidator(
      profileService,
      new PropertyValidationService(profileService),
      { userId, workspaceId: workspaceId ?? null }
    ),
    // `withEffectiveProperties` spreads the bare profile rows, so `profileKind`
    // and `applicableKinds` ride along untyped.
    profileCatalog: buildCsvProfileCatalog(withProps),
    csvPlannerProfiles: csvPlannerProfiles(
      availableProfiles,
      withProps as unknown as Array<{
        slug: string;
        profileKind?: string | null;
        entityScope?: string | null;
      }>,
      workspaceId
    ),
  };
}

/**
 * Derive a TABLE-aware plan for a CSV import: ONE profile for the whole table
 * + a column→property routing plan, via the IS `analyze-bulk-mapping`
 * capability (the SAME endpoint capture.analyzeBulkMapping drives). The
 * inferred profile is gated against the workspace's real `validSlugs` so a
 * recognized profile (e.g. `person`) sticks and an unknown one falls back to
 * `note`. When the planner cannot answer, `buildCsvTablePlan` throws
 * `CsvTablePlanUnavailableError`; the caller keeps the rows (as notes) but
 * marks the import DEGRADED with that reason — never a silent fallback.
 */
/**
 * What the planner is asked. The role sentence matters: a contacts table is
 * people wearing the `contact` role, and the pod turns a role pick into its
 * kind + the role facet (`refineCsvTablePlan`) — never a role-typed entity.
 */
export const CSV_TABLE_INTENT =
  "Import this CSV table as typed entities (one row = one entity). " +
  "When every row is a person or an organisation playing a role listed in the " +
  "profiles (for example contact, client, lead), pick that role's slug: it is " +
  "stored as the matching kind with the role attached.";

/**
 * The planner could not produce a plan for a table that HAS rows. Not "this
 * table has no plan": the caller must say the import degraded and why, never
 * quietly fall back to one note per row (live dry run 2026-10-22: a pod-wide
 * contacts import silently became 1,603 notes).
 */
export class CsvTablePlanUnavailableError extends Error {
  constructor(readonly reason: string) {
    super(reason);
    this.name = "CsvTablePlanUnavailableError";
  }
}

/** The IS client's own abort for `analyzeBulkMapping` (intelligence-hub-client). */
const PLANNER_TIMEOUT_MS = 25_000;

/**
 * The table's plan, or `null` only when there is nothing to plan (no header or
 * no row). Every other miss THROWS `CsvTablePlanUnavailableError` with a
 * reason a person can act on.
 */
export async function buildCsvTablePlan(
  ctx: OrchestratorContext,
  rawCsv: string,
  validSlugs: Set<string>,
  availableProfiles: ReturnType<typeof buildAvailableProfiles>
): Promise<CsvTablePlan | null> {
  const { headers, sampleRows } = parseCsvTable(rawCsv);
  if (headers.length === 0 || sampleRows.length === 0) return null;
  if (availableProfiles.length === 0) {
    throw new CsvTablePlanUnavailableError(
      "no profile was available to type the rows"
    );
  }

  const { workspaceId, userId } = ctx;
  const wsId = workspaceId ?? undefined;
  const started = Date.now();
  let plan: ImportAnalysisPlan | null;
  try {
    const { client } = await resolveIntelligenceService({
      userId,
      workspaceId: wsId,
      capability: "default",
    });
    plan = await client.analyzeBulkMapping({
      headers,
      sampleRows,
      intent: CSV_TABLE_INTENT,
      availableProfiles,
    });
  } catch (e) {
    logger.warn(
      { e, userId, workspaceId },
      "import buildCsvTablePlan failed — the import is degraded"
    );
    throw new CsvTablePlanUnavailableError(
      `the table planner failed: ${e instanceof Error ? e.message : String(e)}`
    );
  }
  if (!plan) {
    // The client answers null for a non-2xx, a network error AND its own
    // 25 s abort; the elapsed time is the one fact that tells a timeout apart.
    const elapsed = Date.now() - started;
    const reason =
      elapsed >= PLANNER_TIMEOUT_MS - 1_000
        ? `the table planner gave no answer within ${Math.round(PLANNER_TIMEOUT_MS / 1000)} s (${availableProfiles.length} profiles offered)`
        : `the intelligence service returned no table plan (${availableProfiles.length} profiles offered; its status is in the pod log)`;
    logger.warn(
      { userId, workspaceId, elapsed, profiles: availableProfiles.length },
      `import buildCsvTablePlan: ${reason}`
    );
    throw new CsvTablePlanUnavailableError(reason);
  }

  // Gate the inferred profile against the workspace's real slugs — an
  // unknown slug would fail profile validation on create and dump the row
  // back to a bare note, dropping its properties. Fall back to `note`.
  const inferred = (plan.rowEntityType ?? "").trim().toLowerCase();
  const profileSlug = validSlugs.has(inferred) ? inferred : "note";

  return {
    profileSlug,
    titleColumn: plan.titleColumn ?? null,
    columns: plan.columnMappings.map((c) => ({
      header: c.header,
      slug: c.slug,
      valueType: c.valueType,
      scope: c.scope,
    })),
  };
}

/**
 * The pod side of `planImportIdentities`: for every row the import would
 * CREATE, the same-kind same-name entities and the strong-signal hits the
 * create door itself will see at apply — the weak-gate scope
 * (`ownerPrivateVisibleWhere`, exact case-insensitive title, plain `type`) and
 * the strong-merge scope (`entityWriteVisibleWhere`) of `entities.create`. Not
 * covered: the door's weak alias / `discord-handle` surface forms. A failed
 * lookup THROWS — "nothing found" and "could not look" are different answers.
 * One query per kind per chunk for names, one per signal type for signals.
 */
export async function lookupImportIdentityCandidates(
  ctx: Pick<OrchestratorContext, "userId">,
  operations: ReadonlyArray<CompositeProposalOperation>,
  database: typeof db = db
): Promise<{
  podCandidates: Map<string, PodIdentityCandidate[]>;
  signalHits: Map<string, PodIdentityCandidate>;
}> {
  const { userId } = ctx;
  const rows = operations.filter(
    (op): op is Extract<CompositeProposalOperation, { op: "create_entity" }> =>
      op.op === "create_entity" &&
      !op.existingEntityId &&
      !!op.title &&
      !!op.ref
  );
  const podCandidates = new Map<string, PodIdentityCandidate[]>();
  const signalHits = new Map<string, PodIdentityCandidate>();
  const select = {
    id: entities.id,
    type: entities.type,
    title: entities.title,
    properties: entities.properties,
  };
  const toCandidate = (r: {
    id: string;
    type: string;
    title: string | null;
    properties: unknown;
  }): PodIdentityCandidate => ({
    id: r.id,
    type: r.type,
    title: r.title,
    properties:
      r.properties && typeof r.properties === "object"
        ? (r.properties as Record<string, unknown>)
        : {},
  });

  // Names, per kind.
  const namesByKind = new Map<string, Set<string>>();
  for (const op of rows) {
    const set = namesByKind.get(op.profileSlug) ?? new Set<string>();
    set.add(normalizeLinkTargetName(op.title!));
    namesByKind.set(op.profileSlug, set);
  }
  const normalizedTitle = drizzleSql<string>`lower(btrim(regexp_replace(${entities.title}, '[[:space:]]+', ' ', 'g')))`;
  for (const [kind, set] of namesByKind) {
    const names = [...set];
    // The kind through THE polymorphic slug door (a primary kind is a plain
    // type match, as in the create door's weak gate).
    const kindMatch = await profileSlugScopeCondition(database, kind, {
      userId,
      workspaceId: null,
    });
    for (let i = 0; i < names.length; i += LINK_TARGET_LOOKUP_CHUNK) {
      const found = await database
        .select({ ...select, key: normalizedTitle })
        .from(entities)
        .where(
          and(
            kindMatch,
            isNull(entities.deletedAt),
            inArray(
              normalizedTitle,
              names.slice(i, i + LINK_TARGET_LOOKUP_CHUNK)
            ),
            ownerPrivateVisibleWhere(
              entities.workspaceId,
              entities.userId,
              userId
            )
          )
        )
        .orderBy(entities.createdAt);
      for (const r of found) {
        const k = `${kind}|${r.key}`;
        const list = podCandidates.get(k) ?? [];
        list.push(toCandidate(r));
        podCandidates.set(k, list);
      }
    }
  }

  // Strong signals, per type: the index the create door merges on.
  const refsBySignal = new Map<string, string[]>();
  const valuesByType = new Map<string, Set<string>>();
  for (const op of rows) {
    for (const [type, value] of identitySignalsOf(
      op.properties,
      op.profileSlug
    )) {
      const sk = `${type}|${value}`;
      refsBySignal.set(sk, [...(refsBySignal.get(sk) ?? []), op.ref!]);
      const set = valuesByType.get(type) ?? new Set<string>();
      set.add(value);
      valuesByType.set(type, set);
    }
  }
  const kindOf = new Map(rows.map((op) => [op.ref!, op.profileSlug]));
  for (const [type, set] of valuesByType) {
    const values = [...set];
    for (let i = 0; i < values.length; i += LINK_TARGET_LOOKUP_CHUNK) {
      const found = await database
        .select({
          ...select,
          value: entityIdentitySignals.signalValue,
          userId: entities.userId,
        })
        .from(entityIdentitySignals)
        .innerJoin(entities, eq(entities.id, entityIdentitySignals.entityId))
        .where(
          and(
            eq(entityIdentitySignals.signalType, type),
            inArray(
              entityIdentitySignals.signalValue,
              values.slice(i, i + LINK_TARGET_LOOKUP_CHUNK)
            ),
            isNull(entities.deletedAt),
            entityWriteVisibleWhere(userId)
          )
        );
      const holders = new Map<string, typeof found>();
      for (const r of found) {
        holders.set(r.value, [...(holders.get(r.value) ?? []), r]);
      }
      for (const [value, rows] of holders) {
        for (const ref of refsBySignal.get(`${type}|${value}`) ?? []) {
          if (signalHits.has(ref)) continue;
          // Several records hold it: the person's own when exactly one is.
          const sameKind = rows.filter((r) => kindOf.get(ref) === r.type);
          const own = sameKind.filter((r) => r.userId === userId);
          const one =
            sameKind.length === 1
              ? sameKind[0]
              : own.length === 1
                ? own[0]
                : undefined;
          if (one) signalHits.set(ref, toCandidate(one));
        }
      }
    }
  }
  return { podCandidates, signalHits };
}

/** Titles per lookup query (bounded IN list). */
const LINK_TARGET_LOOKUP_CHUNK = 500;

/**
 * Point each link-target item (an employer a CSV row names — see
 * `addLinkTargetItems`) at the pod entity that already IS it: same kind, same
 * title (case- and whitespace-insensitive), visible to the caller under the
 * same scope `makeGraphResolver` uses. Sets `existingEntityId` in place and
 * returns how many were linked.
 *
 * Why at analyze: an exact same-kind title is precisely what `entities.create`'s
 * weak same-name gate refuses at apply, so an import naming an employer the pod
 * already holds would otherwise fail on approval instead of linking. One query
 * per kind per chunk — a 1,500-row file naming 800 employers is two queries,
 * not 800. A failed lookup THROWS: it is not "nothing exists".
 */
export async function linkExistingImportTargets(
  ctx: Pick<OrchestratorContext, "userId" | "workspaceId">,
  targets: ImportItem[],
  database: typeof db = db
): Promise<number> {
  const { userId, workspaceId } = ctx;
  const scope = workspaceId
    ? workspaceLensWhere(entities.workspaceId, userId, workspaceId, {
        includeGlobals: true,
      })
    : ownerPrivateVisibleWhere(entities.workspaceId, entities.userId, userId);

  const byKind = new Map<string, ImportItem[]>();
  for (const item of targets) {
    if (!item.typeHint || item.existingEntityId) continue;
    const kind = toSlug(item.typeHint);
    const list = byKind.get(kind) ?? [];
    list.push(item);
    byKind.set(kind, list);
  }

  let linked = 0;
  for (const [kind, items] of byKind) {
    const names = [
      ...new Set(items.map((it) => normalizeLinkTargetName(it.title))),
    ];
    const found = new Map<string, string>();
    // The kind through THE polymorphic slug door: a role slug also matches the
    // entities wearing it, a primary kind resolves to the plain type match.
    const kindMatch = await profileSlugScopeCondition(database, kind, {
      userId,
      workspaceId: workspaceId ?? null,
    });
    for (let i = 0; i < names.length; i += LINK_TARGET_LOOKUP_CHUNK) {
      const chunk = names.slice(i, i + LINK_TARGET_LOOKUP_CHUNK);
      // Same normalisation as `normalizeLinkTargetName`: whitespace runs → one
      // space, trimmed, lower-cased.
      const normalizedTitle = drizzleSql<string>`lower(btrim(regexp_replace(${entities.title}, '[[:space:]]+', ' ', 'g')))`;
      const rows = await database
        .select({ id: entities.id, key: normalizedTitle })
        .from(entities)
        .where(
          and(
            kindMatch,
            isNull(entities.deletedAt),
            inArray(normalizedTitle, chunk),
            scope
          )
        )
        // Earliest-created wins, as in `resolveIdentity`'s weak path.
        .orderBy(entities.createdAt);
      for (const row of rows) {
        if (row.key && !found.has(row.key)) found.set(row.key, row.id);
      }
    }
    for (const item of items) {
      const id = found.get(normalizeLinkTargetName(item.title));
      if (id) {
        item.existingEntityId = id;
        linked++;
      }
    }
  }
  return linked;
}

/**
 * What an AI-read import READ, as one key: its space, project, source and
 * each file's path and content hash (sorted). Two runs that read the same
 * files the same way are the same import, whatever the model made of them.
 * The engine is part of the way they are read; the default (`draw`) adds
 * nothing, so its keys are the ones already filed.
 */
export function importInputKey(input: {
  workspaceId?: string | null;
  projectId?: string | null;
  source: string;
  items: ReadonlyArray<{ path?: string; content?: string }>;
  engine?: ImportEngine;
}): string {
  const files = input.items
    .map(
      (it) =>
        `${it.path ?? ""}\u0000${createHash("sha256")
          .update(it.content ?? "")
          .digest("hex")}`
    )
    .sort();
  const h = createHash("sha256")
    .update(
      JSON.stringify([
        input.workspaceId ?? null,
        input.projectId ?? null,
        input.source,
        files,
        ...(input.engine && input.engine !== "draw" ? [input.engine] : []),
      ])
    )
    .digest("hex");
  return `ai-input:${h}`;
}
