/**
 * Hybrid recall — the lexical+semantic floor of the Synap Retrieval Engine.
 *
 * pgvector (cosine over type+property-enriched embeddings) + Typesense (BM25),
 * merged via Reciprocal Rank Fusion (k=60). Optionally scoped to a single
 * profileSlug on BOTH halves. Extracted as one source of truth so the retrieval
 * engine and the legacy POST /entities/recall share identical mechanics instead
 * of drifting copies.
 */

import {
  db,
  entities,
  entityVectors,
  eq,
  and,
  inArray,
  drizzleSql,
  resolveSlugKind,
  loadFacetSlugsBatch,
  listableEntityWhere,
  readPodEmbeddingModel,
  type FacetVisibilityScope,
} from "@synap/database";
import { searchService } from "@synap/search";
import { createLogger } from "@synap-core/core";
import { getDefaultActiveService } from "../../utils/intelligence-routing.js";
import { resolveFacetVisibilityScope } from "../../utils/workspace-membership.js";
import { accessScopeWhere } from "../../utils/project-scope.js";
import { inSpaceEntityWhere } from "./space-lens.js";
import {
  recallWindowSeconds,
  recallWindowWhere,
  type RecallWindow,
} from "./recall-window.js";

// Degradation is graceful but not invisible: the `source` flag signals a
// vector-skip at the API boundary, and these debug logs let a pod operator see
// WHY a half dropped. Kept at debug (not error) — a missing half is recoverable.

const logger: any = createLogger({ module: "retrieval" });

/**
 * Conservative floor on pgvector cosine similarity. pgvector's `<=>` operator
 * (vector_cosine_ops) returns cosine DISTANCE = 1 - cosine_similarity, so a
 * candidate is kept only when `distance <= 1 - MIN_VECTOR_SIMILARITY`. Applied
 * IN the nearest-neighbour query (not post-filtered) so genuinely-unrelated
 * rows never occupy a `widen` slot ahead of real hits. 0.25 was chosen to trim
 * the long tail of near-orthogonal embeddings (the noise floor for our
 * text-embedding model) without cutting into legitimate paraphrase-level
 * matches, which typically score well above 0.4.
 */
export const MIN_VECTOR_SIMILARITY = 0.25;
export const MAX_VECTOR_DISTANCE = 1 - MIN_VECTOR_SIMILARITY;

/**
 * Result of a query embedding attempt. `embedding` is the vector or null;
 * `degraded` distinguishes a PROVIDER FAILURE (unreachable / non-200 / threw —
 * a vector was expected but couldn't be produced) from a legitimate null (the
 * provider answered but returned no usable vector). Callers that must report
 * "recall ran keyword-only because embeddings are DOWN" read `degraded`.
 */
export interface EmbedResult {
  embedding: number[] | null;
  degraded: boolean;
}

/**
 * Embed a query via the active Intelligence Service. Never throws — a failure
 * degrades to a keyword-only recall, but is reported (not swallowed): the
 * provider being DOWN returns `{ embedding: null, degraded: true }` and logs at
 * WARN with the cause, so an operator can see WHY the vector half dropped.
 *
 * The pod's embedding model, when set, rides as `model` (the IS runs it on the
 * pod's own provider, BYOK) — the same id the stored vectors were made with.
 */
export async function embedQuery(query: string): Promise<EmbedResult> {
  try {
    const { endpoint, apiKey } = await getDefaultActiveService();
    const model = await readPodEmbeddingModel();
    const res = await fetch(`${endpoint}/api/embeddings`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-API-Key": apiKey },
      body: JSON.stringify({ text: query, ...(model ? { model } : {}) }),
      signal: AbortSignal.timeout(5_000),
    });
    if (!res.ok) {
      logger.warn(
        { status: res.status },
        "query embedding provider returned non-OK — recall degrades to Typesense-only"
      );
      return { embedding: null, degraded: true };
    }
    const { embedding } = (await res.json()) as { embedding?: number[] };
    // A well-formed empty response is a LEGIT null (not a provider outage).
    return Array.isArray(embedding) && embedding.length > 0
      ? { embedding, degraded: false }
      : { embedding: null, degraded: false };
  } catch (err) {
    logger.warn(
      { err },
      "query embedding provider unreachable — recall degrades to Typesense-only"
    );
    return { embedding: null, degraded: true };
  }
}

/** The IS refuses a batch above this (`embeddings-router.ts`, `/embeddings/batch`). */
export const EMBED_QUERIES_MAX = 100;

/** Several texts embedded in one call: `null` with `degraded` when the provider failed. */
export interface EmbedManyResult {
  embeddings: number[][] | null;
  degraded: boolean;
}

/**
 * {@link embedQuery} for up to {@link EMBED_QUERIES_MAX} texts in ONE call to
 * the IS batch door (`/api/embeddings/batch`; the IS caches each text, so a
 * text it has seen costs nothing again). Same provider, same model as the
 * stored vectors. Never throws: a failure, or an answer that does not hold
 * one vector per text, is `{ embeddings: null, degraded: true }` and logged
 * (a vector must never land on the wrong text).
 */
export async function embedQueries(texts: string[]): Promise<EmbedManyResult> {
  if (texts.length === 0) return { embeddings: [], degraded: false };
  if (texts.length > EMBED_QUERIES_MAX) {
    logger.warn(
      { count: texts.length },
      "query embedding batch above the IS limit — not sent"
    );
    return { embeddings: null, degraded: true };
  }
  try {
    const { endpoint, apiKey } = await getDefaultActiveService();
    const model = await readPodEmbeddingModel();
    const res = await fetch(`${endpoint}/api/embeddings/batch`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-API-Key": apiKey },
      body: JSON.stringify({ texts, ...(model ? { model } : {}) }),
      signal: AbortSignal.timeout(8_000),
    });
    if (!res.ok) {
      logger.warn(
        { status: res.status },
        "query embedding batch returned non-OK"
      );
      return { embeddings: null, degraded: true };
    }
    const { embeddings } = (await res.json()) as { embeddings?: unknown };
    if (
      !Array.isArray(embeddings) ||
      embeddings.length !== texts.length ||
      !embeddings.every((e) => Array.isArray(e) && e.length > 0)
    ) {
      logger.warn(
        { expected: texts.length },
        "query embedding batch did not return one vector per text"
      );
      return { embeddings: null, degraded: true };
    }
    return { embeddings: embeddings as number[][], degraded: false };
  } catch (err) {
    logger.warn({ err }, "query embedding batch unreachable");
    return { embeddings: null, degraded: true };
  }
}

/** Reciprocal Rank Fusion over N ranked id-lists. */
export function rrf(lists: string[][], k = 60, limit?: number): string[] {
  const scores = new Map<string, number>();
  for (const list of lists) {
    list.forEach((id, rank) => {
      scores.set(id, (scores.get(id) ?? 0) + 1 / (k + rank + 1));
    });
  }
  const ranked = [...scores.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([id]) => id);
  return limit ? ranked.slice(0, limit) : ranked;
}

export interface HybridRecallParams {
  query: string;
  userId: string;
  workspaceId?: string | null;
  /** Scope BOTH halves to one profile type. */
  profileSlug?: string;
  /**
   * Project focus lens — the set of entity ids belonging to the active project
   * (the project entity + its `belongs_to_project` members), precomputed once by
   * the caller. When present, BOTH recall halves are constrained to this set at
   * QUERY time (not post-filtered) so the recall budget fills with project rows
   * instead of being starved by unscoped matches. Empty set → no project rows.
   */
  projectIds?: Set<string>;
  limit: number;
  /**
   * Precomputed query embedding. Pass it to reuse one embedding across several
   * fused passes (avoids N IS round-trips). `undefined` → embed here; `null` →
   * skip the vector half (Typesense-only).
   */
  embedding?: number[] | null;
  /** Pre-resolved once by composite retrieval to avoid repeated membership reads. */
  facetVisibilityScope?: FacetVisibilityScope;
  /**
   * A time window on `updatedAt` (`recall-window.ts`): BOTH halves draw only
   * rows inside it, at query time, so the budget is not spent outside it.
   */
  window?: RecallWindow | null;
}

export interface HybridRecallResult {
  ids: string[];
  usedVector: boolean;
  /** The vector half was expected and did not answer; not "nothing to embed". */
  vectorDown: boolean;
}

export async function hybridRecall(
  params: HybridRecallParams
): Promise<HybridRecallResult> {
  const { query, userId, workspaceId, profileSlug, projectIds, limit } = params;
  const inWindow = recallWindowWhere(entities.updatedAt, params.window);
  const facetVisibilityScope =
    params.facetVisibilityScope ??
    (await resolveFacetVisibilityScope(userId, workspaceId));
  // When a project lens is active, widen the recall budget so the project rows
  // aren't crowded out before the in-query filter applies (esp. the Typesense
  // half, which filters its hit list rather than constraining the index query).
  const widen = projectIds ? limit * 6 : limit * 2;
  // Empty project set = nothing belongs to the project → no rows, short-circuit.
  if (projectIds && projectIds.size === 0)
    return { ids: [], usedVector: false, vectorDown: false };

  // Kind+Facets: an entity wearing a ROLE keeps its KIND `entityType` (a
  // `company` faceted `client` is still entityType=company). So scoping either
  // recall half by `entityType === roleSlug` silently misses every facet-wearer
  // — the structural bypass. Resolve the slug once (cached): a ROLE slug matches
  // FACET MEMBERSHIP, so we widen both halves (drop the entityType constraint)
  // and post-filter the union to facet-wearers via ONE batched facet load. A
  // pure KIND (or unknown) slug keeps the byte-for-byte entityType constraint.
  // A slug is kind XOR role after conversion (convertToFacet flips the row in
  // place, no twin), so there is no mixed set to reconcile; the unscoped recall
  // pass in retrieve.ts covers any theoretical edge.
  const slugKind = profileSlug ? await resolveSlugKind(db, profileSlug) : null;
  const matchByFacet = slugKind?.hasRoleRow ?? false;
  const scopeByEntityType = profileSlug != null && !matchByFacet;

  // ── pgvector (semantic) ─────────────────────────────────────────────────
  let vectorIds: string[] = [];
  let usedVector = false;
  // A precomputed embedding (the retrieve.ts path) is reused as-is; only the
  // legacy standalone path embeds here.
  const { embedding, degraded } =
    params.embedding !== undefined
      ? { embedding: params.embedding, degraded: false }
      : await embedQuery(query);
  if (embedding) {
    try {
      const vecLiteral = `[${embedding.join(",")}]`;
      // AND the project lens onto the vector query so the nearest-neighbour scan
      // returns project rows directly (no post-filter starvation). inArray over
      // OUR table is bounded by the project size.
      // Visibility parity: the owner-only floor (`entityVectors.userId = userId`)
      // is RELAXED here so candidates aren't pre-limited to the owner — a
      // membership/role-lens/exposure-shared entity must be reachable. Access is
      // NOT dropped: the candidate union is INTERSECTED with the real DB entity
      // floor (`accessScopeWhere`) below, so no non-visible row survives fusion.
      const conds = [
        // Noise floor: drop candidates below MIN_VECTOR_SIMILARITY BEFORE they
        // can occupy a `widen` slot or reach fusion/slice.
        drizzleSql`${entityVectors.embedding} <=> ${vecLiteral}::vector <= ${MAX_VECTOR_DISTANCE}`,
      ];
      if (profileSlug && scopeByEntityType)
        conds.push(eq(entityVectors.entityType, profileSlug));
      if (projectIds)
        conds.push(inArray(entityVectors.entityId, [...projectIds]));
      // Workspace lens = what is IN the space (`space-lens.ts`): its rows, and
      // pod-wide rows wearing a facet in it or filed for it. Never the caller's
      // other pod-wide rows: this used to admit every `workspace_id IS NULL`
      // row, so a space-scoped ask cited pod-wide personal records (report
      // fd03bd6d). `entity_vectors` has no workspace column, so constrain by
      // the entity's own — at query time, so the `widen` budget isn't spent on
      // rows the floor below would drop.
      if (workspaceId)
        conds.push(
          inArray(
            entityVectors.entityId,
            db
              .select({ id: entities.id })
              .from(entities)
              .where(inSpaceEntityWhere(userId, workspaceId))
          )
        );
      if (inWindow)
        conds.push(
          inArray(
            entityVectors.entityId,
            db.select({ id: entities.id }).from(entities).where(inWindow)
          )
        );
      const where = conds.length > 1 ? and(...conds) : conds[0];
      const rows = await db
        .select({ entityId: entityVectors.entityId })
        .from(entityVectors)
        .where(where)
        .orderBy(
          drizzleSql`${entityVectors.embedding} <=> ${vecLiteral}::vector`
        )
        .limit(widen);
      vectorIds = rows.map((r) => r.entityId);
      usedVector = true;
    } catch (err) {
      logger.debug({ err }, "pgvector recall failed — falling through");
    }
  }

  // ── Typesense (lexical) ─────────────────────────────────────────────────
  let keywordIds: string[] = [];
  try {
    const resp = await searchService.search({
      query,
      userId,
      workspaceId: workspaceId || undefined,
      collections: ["entities"],
      limit: widen,
      page: 1,
      ...recallWindowSeconds(params.window),
    });
    let hits = resp.results.filter((r) => r.collection === "entities");
    if (profileSlug && scopeByEntityType) {
      hits = hits.filter((r) => {
        const d = r.document as Record<string, unknown>;
        return d.entityType === profileSlug || d.type === profileSlug;
      });
    }
    keywordIds = hits
      .map((r) => (r.document as Record<string, unknown>).id as string)
      .filter(Boolean);
    // Project lens — Typesense has no project field, so filter the (widened)
    // hit list to the project's id set. Non-facet path truncates to `limit` (its
    // pre-facets behavior); when a facet post-filter still has to run, keep the
    // widened candidates so it isn't starved before the filter applies.
    if (projectIds) {
      keywordIds = keywordIds
        .filter((id) => projectIds.has(id))
        .slice(0, matchByFacet ? widen : limit);
    }
  } catch (err) {
    logger.debug({ err }, "Typesense recall failed");
  }

  // ── Access-floor intersect (visibility parity) ──────────────────────────
  // The vector half is no longer owner-pre-limited, and the keyword half's index
  // floor omits the EXPOSURE axis — so intersect the candidate UNION with the
  // REAL DB entity floor: `accessScopeWhere` with `facetLens`, the SAME resolver
  // `entities.list` reads through (owner + workspace-membership + role-as-lens +
  // exposure via belongs_to_project/visible_to). EXACT floor reuse — no
  // `entity_vectors` schema change; RRF fuses only the visible survivors. This
  // also gives the keyword half exposure-axis coverage the index alone lacks.
  const floorUnion = [...new Set([...vectorIds, ...keywordIds])];
  if (floorUnion.length > 0) {
    const visibleRows = await db
      .select({ id: entities.id })
      .from(entities)
      .where(
        and(
          inArray(entities.id, floorUnion),
          accessScopeWhere({
            workspaceIdColumn: entities.workspaceId,
            entityIdColumn: entities.id,
            ownerColumn: entities.userId,
            userId,
            facetLens: true,
            // The space lens, exactly (`space-lens.ts`): the keyword half's
            // index filter admits pod-wide rows, so the narrow is applied
            // here, on the row, for both halves.
            workspaceLens: workspaceId || undefined,
          }),
          // THE listing rule, once for BOTH halves: no probe rows, no demo
          // (sample-project) rows — unless a project lens is set (the lens is
          // the demo toggle; `projectIds` is that lens, already resolved).
          listableEntityWhere({
            projectLens: projectIds ? [...projectIds] : undefined,
          }),
          // The window again, on the row itself: the index's `updatedAt` can
          // lag the database, and the database is the truth.
          inWindow
        )
      );
    const visible = new Set(visibleRows.map((r) => r.id));
    vectorIds = vectorIds.filter((id) => visible.has(id));
    keywordIds = keywordIds.filter((id) => visible.has(id));
  } else {
    vectorIds = [];
    keywordIds = [];
  }

  // ── Facet post-constraint (role scope) ──────────────────────────────────
  // The slug is a ROLE: both halves were widened (entityType constraint dropped),
  // so keep only the candidates that actually WEAR the role facet. ONE batched
  // facet load over the union of both halves — the canonical entity→facet-slug
  // join (same door the search indexer uses), never a per-id lookup.
  if (matchByFacet && profileSlug) {
    const union = [...new Set([...vectorIds, ...keywordIds])];
    if (union.length > 0) {
      const slugsById = await loadFacetSlugsBatch(
        db,
        union,
        facetVisibilityScope
      );
      const wears = (id: string): boolean =>
        slugsById.get(id)?.includes(profileSlug) ?? false;
      vectorIds = vectorIds.filter(wears);
      keywordIds = keywordIds.filter(wears);
      // T3b: the facet-widening path is subtle (both halves drop the entityType
      // constraint, then post-filter to role-wearers) — log its shape so a
      // "role recall returned nothing" report can tell an empty union from an
      // over-aggressive post-filter.
      logger.debug(
        {
          slug: profileSlug,
          unionSize: union.length,
          survivors: vectorIds.length + keywordIds.length,
        },
        "hybrid-recall facet-widening post-filter applied"
      );
    } else {
      vectorIds = [];
      keywordIds = [];
    }
  }

  return {
    ids: rrf([vectorIds, keywordIds], 60, limit),
    usedVector,
    vectorDown: degraded || (embedding !== null && !usedVector),
  };
}
