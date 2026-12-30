/**
 * Synap Retrieval Engine — the orchestrator (all five signals + correction).
 *
 *   understand(query) → embed once
 *   → recall passes:  semantic (pgvector) + lexical (Typesense), unscoped AND
 *                     type-scoped per inferred profile (the STRUCTURED signal)
 *   → GRAPH signal:   PPR-lite over native relations from the top recall hits,
 *                     fused into the candidate pool (multi-hop reach)
 *   → composite re-rank (ONE sort): fused position + bounded property-hint boost
 *                     + bounded temporal recency boost (when the query is temporal)
 *   → CRAG grade:     verdict for glass-box; re-key an EMPTY result set once
 *
 * Embeddings are one signal among five over the graph we already own. Each boost
 * is bounded (a nudge, never a partition) so RRF stays the primary ranking.
 * See team/platform/retrieval-architecture.mdx.
 */

import {
  db,
  entities,
  relations,
  and,
  eq,
  inArray,
  isNull,
  loadFacetSlugsBatch,
  type FacetVisibilityScope,
  listableEntityWhere,
  loadDocumentBodyTexts,
  type SQL,
  liveRelationWhere,
} from "@synap/database";
import {
  projectLensWhere,
  BELONGS_TO_PROJECT,
} from "../../utils/project-scope.js";
import { embedQuery, hybridRecall, rrf } from "./hybrid-recall.js";
import { inSpaceEntityWhere } from "./space-lens.js";
import { recallWindowWhere, type RecallWindow } from "./recall-window.js";
import { graphExpand, type Seed } from "./graph-signal.js";
import { latestEventTimestamps } from "./temporal-signal.js";
import { compositeRerank } from "./composite-rerank.js";
import { resolveRankStrategy } from "./rank-strategy.js";
import { viewCountsByEntity } from "./reinforcement-signal.js";
import { centralityByEntity } from "./centrality-signal.js";
import { horizonScore, type HorizonScored } from "./horizon-rerank.js";
import type { LensFocus } from "./lens-signal.js";
import { queryIsEnumerative } from "../knowledge/classify.js";
import { gradeResults, rekey, type RetrievalVerdict } from "./grade.js";
import {
  understandQuery,
  type ProfileCatalogEntry,
  type QueryUnderstanding,
} from "./understand-query.js";
import { createLogger } from "@synap-core/core";
import { resolveFacetVisibilityScope } from "../../utils/workspace-membership.js";

const logger: any = createLogger({ module: "retrieval" });

export interface RetrieveParams {
  query: string;
  userId: string;
  workspaceId?: string | null;
  /**
   * Project focus lens (entity id of a `project`). When set, results are
   * narrowed to that project (the project entity + everything `belongs_to` it).
   * PURE narrowing, ANDed onto the user floor — like the workspace lens, it can
   * only restrict, never widen. Orthogonal to workspaceId.
   */
  projectId?: string | null;
  /**
   * The caller's FOCUS (an agent's declared workspace / project, a session's
   * own). It only RE-ORDERS the pool (`lensAffinity`, lens-signal.ts) — every
   * recall pass runs exactly as without it, so nothing out of focus is hidden.
   * Never pass an explicit scope here: that is `workspaceId` / `projectId`.
   */
  focus?: { workspaceId?: string | null; projectId?: string | null } | null;
  limit?: number;
  /** The workspace's real profile catalog (drives type inference). */
  catalog: ProfileCatalogEntry[];
  /**
   * A/B diagnostic: run BOTH the `baseline` and `horizon` rankers on the SAME
   * fused pool and attach the comparison to the result. READ-ONLY — the normal
   * `entities` returned are STILL the active strategy's output; compare only
   * ADDS a `comparison` block. Defaults false.
   */
  compare?: boolean;
  /**
   * A time window on `updatedAt` (`recall-window.ts`): a FILTER on every
   * candidate source (both recall halves, the graph neighbours, the final
   * read), applied before ranking. Absent = no window.
   */
  window?: RecallWindow | null;
}

/** One ranked entry in an A/B comparison list (top-`limit`). */
export interface RankedItem {
  id: string;
  title: string;
  score: number;
  rank: number;
}

/** An entity that appears in BOTH top-`limit` lists at a different rank. */
export interface MovedItem {
  id: string;
  title: string;
  baselineRank: number;
  horizonRank: number;
}

/** The A/B comparison payload attached when `compare` is set. */
export interface RankComparison {
  baseline: RankedItem[];
  horizon: RankedItem[];
  diff: {
    /** How many ids are shared between the two top-`limit` lists. */
    overlapAtN: number;
    /** Shared ids whose rank differs between the two strategies. */
    moved: MovedItem[];
  };
}

export interface RetrieveResult {
  entities: Record<string, unknown>[];
  /** Why these results — surfaced for glass-box debugging + eval. */
  understanding: QueryUnderstanding;
  source: "hybrid" | "typesense";
  /**
   * True when the vector leg was EXPECTED but didn't contribute — the embedding
   * provider was down, or the pgvector query failed — so ranking ran keyword-only.
   * Distinct from a legit `source:"typesense"` (nothing to embed). Lets the
   * router flag `"semantic:vector-down"` honestly instead of a silent weak recall.
   */
  vectorDown: boolean;
  /** CRAG verdict on the result set. */
  verdict: RetrievalVerdict;
  /** A/B ranker comparison — present only when `compare` was requested. */
  comparison?: RankComparison;
}

const GRAPH_SEED_CAP = 10;

type EntityRow = typeof entities.$inferSelect & {
  /**
   * The linked document's CURRENT body (the stored markdown, up to the storage
   * layer's preview cap). Attached ADDITIVELY in `fetchOrdered` — entities
   * with no `documentId` (or whose document holds no text) simply don't get
   * this field. Synthesis (`synthesize.ts`) is the consumer.
   */
  content?: string;
  /**
   * Why the linked document's body could not be read — set instead of
   * `content`, never folded into "no body" (synthesis says so to the model).
   */
  contentReadError?: string;
  /**
   * Kind + Facets: role-profile slugs the entity wears ("hats"). Attached
   * ADDITIVELY in `fetchOrdered` via ONE batched facet load, so every retrieval
   * / `ask` semantic item is annotated with its roles. Absent when the entity
   * wears no role.
   */
  facetSlugs?: string[];
};

/** Exported for its pglite test (`retrieve.body.pglite.test.ts`). */
export async function fetchOrdered(
  ids: string[],
  userId: string,
  projectId: string | null | undefined,
  facetVisibilityScope: FacetVisibilityScope,
  window?: RecallWindow | null,
  /**
   * The caller's explicit space lens: only rows IN that space survive
   * (`space-lens.ts`). The last gate over every id source — recall, the graph
   * signal and the rekey pass — so a neighbour reached through a relation
   * from an in-space hit cannot carry an out-of-space row into the answer.
   */
  workspaceId?: string | null
): Promise<EntityRow[]> {
  if (ids.length === 0) return [];
  // Defense-in-depth: gate on the loaded row's userId even though every id
  // source upstream (recall + graph edges) is already user-scoped.
  // Project lens (when set) is ANDed on as a PURE narrowing predicate — it can
  // only drop rows outside the project, never reveal anything new.
  const rows = await db
    .select()
    .from(entities)
    .where(
      and(
        inArray(entities.id, ids),
        eq(entities.userId, userId),
        isNull(entities.deletedAt),
        // THE listing rule over every id source (recall, graph signal,
        // structured): no probe rows, no demo rows unless project-lensed.
        listableEntityWhere({ projectLens: projectId }),
        ...(projectId ? [projectLensWhere(entities.id, projectId)] : []),
        ...(workspaceId ? [inSpaceEntityWhere(userId, workspaceId)] : []),
        recallWindowWhere(entities.updatedAt, window)
      )
    );

  // Attach the entity BODY. `entities` has no content column — the body is
  // the linked document's STORED markdown (`loadDocumentBodyTexts`, the one
  // body reader search indexes with too). Never the `document_versions` row:
  // that is only the last checkpoint (a person's saves cut no row), so an
  // answer read from it misses every edit since. Markdown is kept as is, so
  // synthesis can cut a long body at its headings. Batch-loaded once per call,
  // purely additive: we only ADD `content` (or `contentReadError`).
  const docIds = rows
    .map((r) => r.documentId)
    .filter((id): id is string => id !== null && id !== undefined);
  const bodies = await loadDocumentBodyTexts(db, docIds, {
    markdownText: (markdown) => markdown,
  });

  // Kind + Facets: annotate each row with the role "hats" it wears. ONE batched
  // facet load for the whole page (the canonical entity→facet-slug join, same
  // door the search indexer uses) — never per-row. Purely additive: rows wearing
  // no role carry no `facetSlugs`.
  const facetSlugsById = await loadFacetSlugsBatch(
    db,
    rows.map((r) => r.id),
    facetVisibilityScope
  );

  const byId = new Map<string, EntityRow>(
    rows.map((r) => {
      const facetSlugs = facetSlugsById.get(r.id);
      const content = r.documentId ? bodies.texts.get(r.documentId) : undefined;
      const contentReadError = r.documentId
        ? bodies.failed.get(r.documentId)
        : undefined;
      return [
        r.id,
        content !== undefined ||
        contentReadError !== undefined ||
        (facetSlugs && facetSlugs.length > 0)
          ? {
              ...r,
              ...(content !== undefined ? { content } : {}),
              ...(contentReadError !== undefined ? { contentReadError } : {}),
              ...(facetSlugs && facetSlugs.length > 0 ? { facetSlugs } : {}),
            }
          : r,
      ];
    })
  );
  return ids
    .map((id) => byId.get(id))
    .filter((r): r is EntityRow => r !== undefined);
}

/**
 * Resolve a project's entity-id set — the project entity itself plus every
 * entity linked to it via `belongs_to_project`. Returned as a Set so recall
 * passes can constrain in-query. The recall halves already gate by userId, so
 * this only resolves membership. Empty set ⇒ nothing belongs to the project.
 * Also the membership half of a focus (`LensFocus.projectIds`).
 */
export async function resolveProjectIds(
  projectId: string
): Promise<Set<string>> {
  const memberRows = await db
    .select({ id: relations.sourceEntityId })
    .from(relations)
    .where(
      and(
        eq(relations.type, BELONGS_TO_PROJECT),
        eq(relations.targetEntityId, projectId),
        liveRelationWhere()
      )
    );
  const ids = new Set<string>(
    memberRows.map((r) => r.id).filter((id): id is string => id !== null)
  );
  ids.add(projectId); // the project entity itself is part of its own lens
  return ids;
}

const titleOf = (r: EntityRow): string => r.title ?? "";

/** `ids` in order, keeping those whose row is inside the window. */
async function keepMatching(ids: string[], where: SQL): Promise<string[]> {
  const rows = await db
    .select({ id: entities.id })
    .from(entities)
    .where(and(inArray(entities.id, ids), where));
  const kept = new Set(rows.map((r) => r.id));
  return ids.filter((id) => kept.has(id));
}

/**
 * Build the A/B comparison from the two rankings over the SAME pool. Baseline
 * scores are rank-normalized (the composite ranker exposes only an ordering, by
 * design); Horizon carries its real weighted score. Ranks are 1-based and
 * authoritative — `overlapAtN` + `moved` are computed from them.
 */
function buildComparison(
  baseRanked: EntityRow[],
  horizonScored: HorizonScored<EntityRow>[],
  limit: number
): RankComparison {
  const baseTop = baseRanked.slice(0, limit);
  const horizonTop = horizonScored.slice(0, limit);

  const baseline: RankedItem[] = baseTop.map((r, i) => ({
    id: r.id,
    title: titleOf(r),
    // Composite exposes order, not a score — represent it as normalized rank.
    score: Number(((baseTop.length - i) / baseTop.length).toFixed(4)),
    rank: i + 1,
  }));
  const horizon: RankedItem[] = horizonTop.map((x, i) => ({
    id: x.row.id,
    title: titleOf(x.row),
    score: Number(x.score.toFixed(4)),
    rank: i + 1,
  }));

  const horizonRankById = new Map(horizon.map((h) => [h.id, h.rank]));
  const baselineIds = new Set(baseline.map((b) => b.id));
  const overlapAtN = horizon.filter((h) => baselineIds.has(h.id)).length;
  const moved: MovedItem[] = baseline.flatMap((b) => {
    const hr = horizonRankById.get(b.id);
    return hr !== undefined && hr !== b.rank
      ? [
          {
            id: b.id,
            title: b.title,
            baselineRank: b.rank,
            horizonRank: hr,
          },
        ]
      : [];
  });

  return { baseline, horizon, diff: { overlapAtN, moved } };
}

export async function retrieve(
  params: RetrieveParams
): Promise<RetrieveResult> {
  const { query, userId, workspaceId, projectId, catalog, window } = params;
  const limit = params.limit ?? 20;
  const facetVisibilityScope = await resolveFacetVisibilityScope(
    userId,
    workspaceId
  );

  const understanding = understandQuery(query, catalog);
  const embed = await embedQuery(query); // once; reused across fused passes
  const embedding = embed.embedding;

  // Project focus lens — resolve the project's entity-id set ONCE (the project
  // entity + its belongs_to_project members), then constrain every recall pass
  // to it AT QUERY TIME. Without this the recall budget fills with non-project
  // rows and the project's matches never enter the pool (the post-filter alone
  // starves focus mode on a populated pod). Computed once, reused across passes.
  const projectIds = projectId ? await resolveProjectIds(projectId) : undefined;
  // The focus, resolved once for both rankers. Its project set is read only to
  // weigh rows, never to constrain a pass.
  const focusProjectId = params.focus?.projectId ?? null;
  const focusProjectIds = focusProjectId
    ? focusProjectId === projectId && projectIds
      ? projectIds
      : await resolveProjectIds(focusProjectId)
    : null;
  const focusWorkspaceId = params.focus?.workspaceId ?? null;
  const lensFocus: LensFocus | undefined =
    focusWorkspaceId || focusProjectIds
      ? { workspaceId: focusWorkspaceId, projectIds: focusProjectIds }
      : undefined;

  // 1. Recall passes — semantic + lexical, unscoped baseline + type-scoped.
  const passes = await Promise.all([
    hybridRecall({
      query,
      userId,
      workspaceId,
      projectIds,
      limit,
      embedding,
      facetVisibilityScope,
      window,
    }),
    // Type-scoped passes fuse at equal RRF weight, so they only run for a
    // list-shaped query ("show my events"); a technical query that merely
    // contains a kind word relies on the main pass.
    ...(queryIsEnumerative(query, catalog)
      ? understanding.profileTypes.slice(0, 2)
      : []
    ).map((slug) =>
      hybridRecall({
        query,
        userId,
        workspaceId,
        profileSlug: slug,
        projectIds,
        limit,
        embedding,
        facetVisibilityScope,
        window,
      })
    ),
  ]);
  const usedVector = passes.some((p) => p.usedVector);
  const source: "hybrid" | "typesense" = usedVector ? "hybrid" : "typesense";
  // Vector was expected but didn't land: the provider was down (embed.degraded)
  // OR we had an embedding yet every pgvector pass failed (usedVector false).
  // A legit null embedding (nothing to embed) is NOT down.
  const vectorDown = embed.degraded || (embedding !== null && !usedVector);
  const recallLists = passes.map((p) => p.ids);

  // 2. Graph signal — expand the top recall hits across the relation graph and
  //    fuse the connected entities into the candidate pool (multi-hop reach).
  const recallSeeds = rrf(recallLists, 60).slice(0, GRAPH_SEED_CAP);
  const seeds: Seed[] = recallSeeds.map((id, i) => ({
    id,
    weight: 1 / (i + 1),
  }));
  // hops:2 reaches deal→company→person (the motivating 2-hop query); damping
  // decays the 2-hop contribution to ≤0.125 so far neighbors stay quiet.
  const graphHits = await graphExpand(seeds, userId, {
    seedCap: GRAPH_SEED_CAP,
    hops: 2,
  });
  // A neighbour outside the window, or outside the caller's space lens, must
  // not take a pool slot from a recall hit inside it (the final read drops it,
  // leaving the pool short). The graph walks relations with no lens of its own,
  // so an in-space hit linked to a pod-wide note would otherwise pull it in.
  const inWindow = recallWindowWhere(entities.updatedAt, window);
  const inLens = workspaceId
    ? inSpaceEntityWhere(userId, workspaceId)
    : undefined;
  const graphKeep =
    inWindow && inLens ? and(inWindow, inLens) : (inWindow ?? inLens);
  const graphList =
    graphKeep && graphHits.length > 0
      ? await keepMatching(
          graphHits.map((h) => h.id),
          graphKeep
        )
      : graphHits.map((h) => h.id);

  // 3. Fuse recall + graph into a pool 2× the final limit (re-rank headroom).
  const fusedIds = rrf([...recallLists, graphList], 60, limit * 2);

  // 3b. CRAG correction: the grader is the SINGLE source of truth for "should we
  //     correct?". On an empty pool it returns correction "rekey" → re-query once
  //     with content keywords (strip question/stopwords) so a lexical re-query can
  //     hit where the full phrasing buried the signal.
  if (fusedIds.length === 0) {
    if (gradeResults(understanding, []).correction === "rekey") {
      const kw = rekey(query);
      if (kw && kw !== query.toLowerCase().trim()) {
        const r2 = await hybridRecall({
          query: kw,
          userId,
          workspaceId,
          limit,
          facetVisibilityScope,
          window,
        });
        if (r2.ids.length > 0) {
          const rows2 = await fetchOrdered(
            r2.ids,
            userId,
            projectId,
            facetVisibilityScope,
            window,
            workspaceId
          );
          return {
            entities: rows2.slice(0, limit) as Record<string, unknown>[],
            understanding,
            source: r2.usedVector ? "hybrid" : "typesense",
            vectorDown:
              embed.degraded || (embedding !== null && !r2.usedVector),
            verdict: gradeResults(
              understanding,
              rows2.map((r) => r.type)
            ).verdict,
          };
        }
      }
    }
    return {
      entities: [],
      understanding,
      source,
      vectorDown,
      verdict: "empty",
    };
  }

  const ordered = await fetchOrdered(
    fusedIds,
    userId,
    projectId,
    facetVisibilityScope,
    window,
    workspaceId
  );

  // 4. Rank — resolve the ACTIVE strategy (pod_settings JSONB; default 'baseline'
  //    so this changes nothing until a pod admin opts in) then rank + slice.
  //    `compare` runs BOTH strategies on the SAME pool for A/B; it only ADDS a
  //    `comparison` block — the returned entities stay the active strategy's.
  const now = Date.now();
  const strategy = await resolveRankStrategy();
  const compare = params.compare === true;

  // baseline = the EXISTING composite re-rank, byte-identical to pre-Horizon.
  const runBaseline = async (): Promise<EntityRow[]> => {
    const eventTs = understanding.temporal
      ? await latestEventTimestamps(
          ordered.map((r) => r.id),
          userId
        )
      : undefined;
    return compositeRerank(ordered, {
      propertyHints: understanding.propertyHints,
      temporal: understanding.temporal,
      now,
      eventTs,
      focus: lensFocus,
    });
  };

  // horizon = the lens-weighted scorer (recency + reinforcement + centrality +
  // query relevance + lens affinity L). Batches its signals over the pool ids.
  const runHorizon = async (): Promise<HorizonScored<EntityRow>[]> => {
    const ids = ordered.map((r) => r.id);
    // Each Horizon signal degrades independently: a failed fetch (e.g. the
    // `entity_centrality` table missing before the Phase-3 migration has run, or
    // any DB error) falls back to a degraded signal instead of rejecting the
    // whole rank, so Horizon still computes. (The signal modules already swallow
    // errors internally; these catches are belt-and-suspenders.)
    const [viewCounts, lastTouch, pageRank] = await Promise.all([
      viewCountsByEntity(ids, userId).catch((err) => {
        logger.warn(
          { err },
          "horizon reinforcement signal failed — degrading to empty"
        );
        return new Map<string, number>();
      }),
      latestEventTimestamps(ids, userId),
      centralityByEntity(ids, userId).catch((err) => {
        logger.warn(
          { err },
          "horizon centrality signal failed — degrading to graph proxy"
        );
        return new Map<string, number>();
      }),
    ]);
    // C = global PageRank from entity_centrality (Phase 3). Graceful fallback:
    // if the batch job hasn't populated any of the pool ids yet, drop back to the
    // graph-propagation-weight proxy (the pre-Phase-3 behavior) so Horizon still
    // ranks. horizonScore normalizes whichever map to [0,1] over the pool.
    const centrality =
      pageRank.size > 0
        ? pageRank
        : new Map(graphHits.map((h) => [h.id, h.score]));
    return horizonScore(ordered, {
      lens: projectId ? "project" : "workspace",
      now,
      viewCounts,
      lastTouch,
      centrality,
      focus: lensFocus,
    });
  };

  // Whole-Horizon guard: recall must NEVER error because the Horizon ranker
  // threw. If runHorizon rejects for ANY reason we fall back to baseline (normal
  // path) or omit the horizon side (compare path) — baseline stays intact.
  const runHorizonSafe = async (): Promise<HorizonScored<EntityRow>[] | null> =>
    runHorizon().catch((err) => {
      logger.warn({ err }, "horizon ranker failed — falling back to baseline");
      return null;
    });

  let finalRows: EntityRow[];
  let comparison: RankComparison | undefined;
  if (compare) {
    const [baseRanked, horizonScored] = await Promise.all([
      runBaseline(),
      runHorizonSafe(),
    ]);
    // On Horizon failure the comparison's horizon side is empty; baseline intact.
    comparison = buildComparison(baseRanked, horizonScored ?? [], limit);
    // The active strategy still decides the NORMAL (non-compare) return; if
    // Horizon failed, the active output falls back to baseline.
    const active =
      strategy === "horizon" && horizonScored
        ? horizonScored.map((x) => x.row)
        : baseRanked;
    finalRows = active.slice(0, limit);
  } else if (strategy === "horizon") {
    const horizonScored = await runHorizonSafe();
    finalRows = (
      horizonScored ? horizonScored.map((x) => x.row) : await runBaseline()
    ).slice(0, limit);
  } else {
    finalRows = (await runBaseline()).slice(0, limit);
  }

  const verdict = gradeResults(
    understanding,
    finalRows.map((r) => r.type)
  ).verdict;

  return {
    entities: finalRows as Record<string, unknown>[],
    understanding,
    source,
    vectorDown,
    verdict,
    ...(comparison ? { comparison } : {}),
  };
}
