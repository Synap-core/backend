/**
 * Search Service
 * Multi-search with union mode for unified results
 */

import { getTypesenseAdminClient } from "../client.js";
import type { SearchResult } from "../types/index.js";
import type { MultiSearchRequestSchema } from "../types/index.js";
import { POD_WIDE_WORKSPACE_SCOPE } from "../utils/workspace-scope.js";
import {
  getDb,
  eq,
  inArray,
  membershipHolderIds,
  podVisibleWorkspaceWhere,
  resolveViewerSharedRoleIds,
} from "@synap/database";
import * as schema from "@synap/database/schema";

/**
 * The agent owner types every caller may read: the agents catalog's shared
 * built-ins (`visibleAgentFilter`, packages/api routers/agents.ts).
 */
export const SHARED_AGENT_OWNER_TYPES = ["system", "provider"] as const;

/** What the entity floor admits beyond the caller's own rows. */
interface EntityFloor {
  visibleWorkspaceIds: string[];
  homeWorkspaceIds: string[];
  /**
   * The pod-wide roles shared with the caller, asked of the database at this
   * search. Null while the live collection has no field to match them on.
   */
  sharedRoleIds?: string[] | null;
}

/** The entity floor when the search reads no entity. */
const NO_FLOOR_SPACES: EntityFloor = {
  visibleWorkspaceIds: [],
  homeWorkspaceIds: [],
};

/** The entity field that holds a pod-wide row's live pod-wide roles. */
const SHARED_ROLE_FIELD = "podSharedRoleIds";
/** How long "the live collection lacks the field" is believed. */
const FIELD_MISSING_RECHECK_MS = 30_000;

export interface UnifiedSearchOptions {
  query: string;
  userId: string;
  workspaceId?: string;
  /**
   * Several spaces (a project's): the NON-entity collections keep only rows of
   * these spaces, inside the index query, so the page is drawn from them. An
   * entity is narrowed by the caller (a record is filed in a project by a
   * relation the index does not hold). Ignored when `workspaceId` is set.
   */
  workspaceIds?: string[];
  collections?: string[];
  limit?: number;
  page?: number;
  entityTypes?: string[];
  /** `entities` only: keep entities carrying ANY of these roles (facet slugs). */
  facetSlugs?: string[];
  documentTypes?: string[];
  viewTypes?: string[];
  tags?: string[];
  status?: string[];
  /**
   * Leave out hits carrying ANY of these statuses / tags (a typed
   * `-status:done`, `-tag:old`). A filter on the index query, like `status`
   * and `tags`, so the page is drawn from inside it.
   */
  excludeStatus?: string[];
  excludeTags?: string[];
  prefix?: boolean;
  facetBy?: string[];
  /**
   * A time window on `updatedAt` (epoch SECONDS, the index unit): keep hits
   * updated at or after `updatedSince` and before `updatedUntil`. A filter on
   * the index query, so the page is drawn from inside it (recall's `since` /
   * `until`, `services/retrieval/recall-window.ts`).
   */
  updatedSince?: number;
  updatedUntil?: number;
}

/** The typed Library marker of a hit (see `SearchResult.libraryItem`). */
export function libraryHitOf(
  collection: string | undefined,
  document: { libraryItem?: unknown; libraryGroupId?: unknown } | undefined
): Pick<SearchResult, "libraryItem"> {
  if (collection !== "documents" || document?.libraryItem !== true) return {};
  return {
    libraryItem:
      typeof document.libraryGroupId === "string"
        ? { groupId: document.libraryGroupId }
        : {},
  };
}

export interface SearchResponse {
  results: SearchResult[];
  found: number;
  searchTimeMs: number;
  /**
   * Collections the index refused to search (an `error` in its answer), so a
   * caller can tell "found nothing" from "could not search". Absent when all
   * were searched.
   */
  failedCollections?: Array<{ collection: string; error: string }>;
  facetCounts?: Record<string, Record<string, number>>;
}

/**
 * Thrown when a caller-supplied value cannot be placed in a Typesense
 * `filter_by` literal. Duck-types the api's SynapError (`code` + `statusCode`)
 * so a tRPC door answers 400, not 500.
 */
export class InvalidSearchFilterError extends Error {
  readonly code = "BAD_REQUEST";
  readonly statusCode = 400;
  constructor(field: string) {
    super(`Invalid search filter value for ${field}`);
    this.name = "InvalidSearchFilterError";
  }
}

/**
 * Quote one value as a Typesense backtick literal. A value containing a
 * backtick could close the literal and append its own clauses (`x\` || userId:!=\`z`
 * turns the per-user floor into "every row"), and a backslash is refused too so
 * no escape sequence can do the same. Such values are never legitimate ids,
 * types, tags or statuses, so they are REFUSED rather than stripped: a silently
 * rewritten filter would answer a different question.
 */
export function filterLiteral(value: string, field: string): string {
  if (typeof value !== "string" || /[`\\]/.test(value)) {
    throw new InvalidSearchFilterError(field);
  }
  return `\`${value}\``;
}

/**
 * What a collection is searched by: `query_by`, its `query_by_weights` (same
 * order), and the fields returned whole in highlights.
 *
 * An entity is found by its title first, then a handle/alias, then its summary
 * (`description`, the `preview` column) and last its text (`content`: the linked
 * document body + property values). Querying the title alone meant a note was
 * found only when the question repeated its title (ticket 75134529). `content`
 * can hold a 64k body, so it is searched but never returned whole.
 */
interface CollectionQuery {
  queryBy: string;
  weights?: string;
  highlightFull: string;
}

const COLLECTION_QUERIES: Record<string, CollectionQuery> = {
  entities: {
    queryBy: "title,searchAliases,description,content",
    weights: "4,3,2,1",
    highlightFull: "title,description",
  },
  documents: { queryBy: "title", highlightFull: "title" },
  views: { queryBy: "name", highlightFull: "name" },
  channels: { queryBy: "title", highlightFull: "title" },
  // An agent has a `name`, never a `title`: querying `title` made Typesense
  // refuse every agents search (the multi-search dropped it silently).
  agents: {
    queryBy: "name,description",
    weights: "2,1",
    highlightFull: "name",
  },
  messages: { queryBy: "content", highlightFull: "content" },
};

const TITLE_QUERY: CollectionQuery = {
  queryBy: "title",
  highlightFull: "title",
};

/**
 * The `query_by` / weights / highlight params for one collection's search.
 * `titleOnly` is for a title-dedup lookup, which asks "is there one NAMED this",
 * not "what is about this".
 */
export function collectionQueryParams(
  collection: string,
  opts: { titleOnly?: boolean } = {}
): {
  query_by: string;
  query_by_weights?: string;
  highlight_full_fields: string;
} {
  const q = opts.titleOnly
    ? TITLE_QUERY
    : (COLLECTION_QUERIES[collection] ?? TITLE_QUERY);
  return {
    query_by: q.queryBy,
    ...(q.weights ? { query_by_weights: q.weights } : {}),
    highlight_full_fields: q.highlightFull,
  };
}

/**
 * Fields an entity is MATCHED by and that never leave in a hit or a count: they
 * name roles and spaces of a record beyond the ones its reader may see.
 */
const MATCH_ONLY_FIELDS = ["facetSlugs", "visibleInWorkspaces"];

function hiddenFields(
  collection: string,
  floor: EntityFloor
): { exclude_fields?: string } {
  if (collection !== "entities") return {};
  return {
    exclude_fields: [
      ...MATCH_ONLY_FIELDS,
      // Named only once the live collection has it (`canMatchSharedRoles`).
      ...(floor.sharedRoleIds ? [SHARED_ROLE_FIELD] : []),
    ].join(","),
  };
}

/** The asked facet counts, without the match-only fields of an entity. */
function countableFields(collection: string, facetBy?: string[]): string[] {
  const asked = facetBy ?? [];
  return collection === "entities"
    ? asked.filter(
        (f) => ![...MATCH_ONLY_FIELDS, SHARED_ROLE_FIELD].includes(f.trim())
      )
    : asked;
}

export class SearchService {
  /** Once live, a field stays: a collection is never rebuilt without it. */
  private sharedRoleFieldLive = false;
  private sharedRoleFieldCheckedAt = 0;

  /**
   * Does the LIVE entities collection have {@link SHARED_ROLE_FIELD}? The jobs
   * worker adds it at its boot (`CollectionService.initializeCollections`),
   * which an api that started first cannot wait for: a filter that names a
   * field the collection does not know makes the engine refuse the WHOLE
   * search. So until it is there the search runs without that one branch,
   * finding what it found before. A failed read is "not there", never a throw:
   * it narrows, and the search itself says when the engine is down.
   */
  private async canMatchSharedRoles(): Promise<boolean> {
    if (this.sharedRoleFieldLive) return true;
    const now = Date.now();
    if (now - this.sharedRoleFieldCheckedAt < FIELD_MISSING_RECHECK_MS)
      return false;
    this.sharedRoleFieldCheckedAt = now;
    try {
      const live = await getTypesenseAdminClient()
        .collections("entities")
        .retrieve();
      this.sharedRoleFieldLive = (live.fields ?? []).some(
        (f) => f.name === SHARED_ROLE_FIELD
      );
    } catch (err) {
      console.warn("[search] could not read the entities collection:", err);
    }
    return this.sharedRoleFieldLive;
  }

  /**
   * Unified search across multiple collections
   * Uses multi_search for parallel queries
   */
  async search(options: UnifiedSearchOptions): Promise<SearchResponse> {
    const client = getTypesenseAdminClient();

    const collections = options.collections || [
      "entities",
      "documents",
      "views",
      "channels",
      "agents",
    ];

    // Resolve the caller's member-workspace floor once, only when the `entities`
    // collection is in play — the entity filter admits rows shared into a
    // workspace the caller belongs to (membership/role-lens), closing the gap
    // where a shared entity is in `entities.list` but not in Cmd-K / recall.
    const floorSpaces = collections.includes("entities")
      ? await this.resolveEntityFloorSpaces(options.userId)
      : NO_FLOOR_SPACES;

    // Build multi-search request
    const searches: MultiSearchRequestSchema["searches"] = collections.map(
      (collection) => {
        const searchParams: any = {
          collection,
          q: options.query,
          ...collectionQueryParams(collection),
          filter_by: this.buildFilter({
            ...options,
            collection,
            ...floorSpaces,
          }),
          sort_by: "_text_match:desc,updatedAt:desc",
          per_page: options.limit || 20,
          page: options.page || 1,
          ...hiddenFields(collection, floorSpaces),
          highlight_affix_num_tokens: 3,
          prioritize_exact_match: !options.prefix,
          prioritize_token_position: true,
        };

        if (options.prefix) {
          searchParams.infix = ["title", "content"];
        }

        const facetBy = countableFields(collection, options.facetBy);
        if (facetBy.length) {
          searchParams.facet_by = facetBy.join(",");
        }

        return searchParams;
      }
    );

    // Execute multi-search
    const response = (await client.multiSearch.perform(
      {
        searches,
      },
      {
        limit_multi_searches: 100,
      } as any
    )) as any;

    // Process results
    const allResults: SearchResult[] = [];
    let totalFound = 0;
    let totalSearchTime = 0;
    const failedCollections: Array<{ collection: string; error: string }> = [];

    response.results.forEach((result: any, index: number) => {
      // A collection Typesense refused to search (an unknown field, a missing
      // collection) answers with `error`, never a throw: say so, it was
      // dropped silently before (every agents search, finding 2d40acc3).
      if (result?.error) {
        console.warn(
          `[search] ${collections[index]} was not searched: ${result.error}`
        );
        failedCollections.push({
          collection: collections[index]!,
          error: String(result.error).slice(0, 200),
        });
      }
      if ("hits" in result && result.hits) {
        totalFound += result.found || 0;
        totalSearchTime += result.search_time_ms || 0;

        result.hits.forEach((hit: any) => {
          allResults.push({
            id: hit.document.id,
            collection: collections[index],
            document: hit.document,
            highlights: hit.highlights,
            textMatch: hit.text_match || 0,
            ...libraryHitOf(collections[index], hit.document),
          });
        });
      }
    });

    // Sort by text match score (unified ranking)
    allResults.sort((a, b) => b.textMatch - a.textMatch);

    // Extract facet counts
    const facetCounts: Record<string, Record<string, number>> = {};
    if (options.facetBy?.length) {
      response.results.forEach((result: any, index: number) => {
        if (result.facet_counts) {
          const collection = collections[index];
          facetCounts[collection] = {};
          result.facet_counts.forEach((fc: any) => {
            facetCounts[collection][fc.field_name] = fc.stats?.total || 0;
            fc.counts.forEach((c: any) => {
              facetCounts[collection][`${fc.field_name}.${c.value}`] = c.count;
            });
          });
        }
      });
    }

    return {
      results: allResults.slice(0, options.limit || 20),
      found: totalFound,
      searchTimeMs: totalSearchTime,
      ...(failedCollections.length > 0 ? { failedCollections } : {}),
      facetCounts:
        Object.keys(facetCounts).length > 0 ? facetCounts : undefined,
    };
  }

  /**
   * Search within a specific collection
   */
  async searchCollection(
    collection: string,
    query: string,
    options: {
      userId: string;
      workspaceId?: string;
      /**
       * Channel-scoped message search. When set, the filter is pinned to this
       * single channel and the generic `userId:=` visibility clause is SKIPPED —
       * channel access must already be proven by the DB gate in the caller.
       */
      channelId?: string;
      limit?: number;
      page?: number;
      entityTypes?: string[];
      /** `entities` only: keep entities carrying ANY of these roles (facet slugs). */
      facetSlugs?: string[];
      documentTypes?: string[];
      viewTypes?: string[];
      tags?: string[];
      status?: string[];
      /** `documents` only: keep Library items (`libraryItem:=true`) and nothing else. */
      libraryOnly?: boolean;
      /** Match titles only (a title-dedup lookup); see `collectionQueryParams`. */
      titleOnly?: boolean;
      prefix?: boolean;
      facetBy?: string[];
    }
  ): Promise<SearchResponse> {
    const client = getTypesenseAdminClient();

    // Entity floor parity (see `search`): resolve the caller's member workspaces
    // so a membership/role-lens-shared entity is found. Skipped for the channelId
    // short-circuit (its own multi-author gate) and non-entity collections.
    const floorSpaces =
      collection === "entities" && !options.channelId
        ? await this.resolveEntityFloorSpaces(options.userId)
        : NO_FLOOR_SPACES;

    const searchParams: any = {
      q: query,
      ...collectionQueryParams(collection, { titleOnly: options.titleOnly }),
      filter_by: this.buildFilter({
        ...options,
        collection,
        ...floorSpaces,
      }),
      sort_by: "_text_match:desc,updatedAt:desc",
      per_page: options.limit || 20,
      page: options.page || 1,
      ...hiddenFields(collection, floorSpaces),
      highlight_affix_num_tokens: 3,
      prioritize_exact_match: !options.prefix,
      prioritize_token_position: true,
    };

    if (options.prefix) {
      searchParams.infix = ["title", "content"];
    }

    const facetBy = countableFields(collection, options.facetBy);
    if (facetBy.length) {
      searchParams.facet_by = facetBy.join(",");
    }

    const result = await client
      .collections(collection)
      .documents()
      .search(searchParams);

    const results: SearchResult[] = (result.hits || []).map((hit: any) => ({
      id: hit.document.id,
      collection,
      document: hit.document,
      highlights: hit.highlights,
      textMatch: hit.text_match || 0,
      ...libraryHitOf(collection, hit.document),
    }));

    // Extract facet counts
    let facetCounts: Record<string, Record<string, number>> | undefined;
    if (options.facetBy?.length && (result as any).facet_counts) {
      facetCounts = {};
      facetCounts[collection] = {};
      (result as any).facet_counts.forEach((fc: any) => {
        facetCounts![collection][fc.field_name] = fc.stats?.total || 0;
        fc.counts.forEach((c: any) => {
          facetCounts![collection][`${fc.field_name}.${c.value}`] = c.count;
        });
      });
    }

    return {
      results,
      found: result.found || 0,
      searchTimeMs: result.search_time_ms || 0,
      facetCounts,
    };
  }

  /**
   * The caller's member-workspace floor for the ENTITY search filter — the set of
   * workspace ids whose membership (or pod-visibility) grants a NON-OWNER read.
   *
   * MIRRORS `getUserWorkspaceIds` (packages/api/src/utils/workspace-membership.ts):
   * the workspaces the user is a member of ∪ the pod-visible / pod-joinable
   * workspaces. It is duplicated here (not imported) because `@synap/api` depends
   * on `@synap/search` — importing upward would be circular. The search/DB parity
   * tripwire (`search-db-visibility-parity.test.ts`) guards this mirror against
   * drift with `getUserWorkspaceIds` + the DB `accessScopeWhere` floor.
   */
  private async resolveEntityFloorSpaces(userId: string): Promise<EntityFloor> {
    const db = await getDb();
    const [memberRows, podReadable, ownedRows, sharedRoles] = await Promise.all(
      [
        db.query.workspaceMembers.findMany({
          where: inArray(
            schema.workspaceMembers.userId,
            membershipHolderIds(userId)
          ),
          columns: { workspaceId: true },
        }),
        // Through the ONE pod-visible door (`podVisibleWorkspaceWhere`): a GUEST
        // (Sites W2) and an unknown principal get no pod-visible workspace, so
        // the keyword floor cannot widen a guest past the DB floor.
        db.query.workspaces.findMany({
          where: podVisibleWorkspaceWhere(userId),
          columns: { id: true },
        }),
        db.query.workspaces.findMany({
          where: eq(schema.workspaces.ownerId, userId),
          columns: { id: true },
        }),
        // THE predicate of the list (`podSharedFacetGrantWhere`), as role ids.
        this.canMatchSharedRoles().then((live) =>
          live
            ? resolveViewerSharedRoleIds(db, userId, { rolesOnly: true })
            : null
        ),
      ]
    );
    const members = memberRows.map((r) => r.workspaceId);
    return {
      visibleWorkspaceIds: [
        ...new Set([...members, ...podReadable.map((w) => w.id)]),
      ],
      // `homeSpaceSharedWhere` (packages/database home-space-visibility.ts):
      // a space the caller BELONGS to (member or owner), never a merely
      // pod-visible one.
      homeWorkspaceIds: [
        ...new Set([...members, ...ownedRows.map((w) => w.id)]),
      ],
      sharedRoleIds: sharedRoles ? [...sharedRoles] : null,
    };
  }

  /**
   * The per-collection visibility FLOOR clause.
   *
   * - `entities`: owner OR membership/role-lens share. Admits the caller's own
   *   rows (`userId:=caller`) UNION rows shared into a workspace the caller is a
   *   member of (`visibleInWorkspaces:=[...]` — the entity's own workspace + its
   *   active facets, denormalized at index time) UNION pod-wide rows wearing a
   *   pod-wide role shared with the caller (`podSharedRoleIds:=[...]`, always
   *   with the pod-wide scope beside it). Mirrors the DB `accessScopeWhere`
   *   floor's owner + workspace-membership + facetLens + pod-shared branches.
   *
   *   PHASE 2 (keyword half): this does NOT cover the EXPOSURE axis (project
   *   `belongs_to_project` / `visible_to` client-portal edges) — those are not
   *   denormalized into the index yet. The VECTOR half of recall post-filters with
   *   the real `accessScopeWhere` floor and DOES cover exposure; Cmd-K keyword
   *   results do not. Do not claim full parity here.
   *
   * - `agents`: the agents catalog's floor (`visibleAgentFilter`): the shared
   *   built-ins (`ownerType` system / provider) for every caller, and the
   *   caller's own adjuncts (`ownerUserId`, see AgentIndexer). Never
   *   `userId:=caller`: an agent's `userId` is its actor, so that matched no
   *   agent at all.
   *
   * - other collections: owner-only (`userId:=caller`) — their sharing model is
   *   not denormalized; behaviour-preserving. Empty `visibleWorkspaceIds` also
   *   falls back to owner-only (byte-for-byte the pre-parity filter).
   */
  private buildFloor(options: {
    userId: string;
    collection?: string;
    visibleWorkspaceIds?: string[];
    homeWorkspaceIds?: string[];
    sharedRoleIds?: string[] | null;
  }): string {
    if (options.collection === "agents") {
      return `(ownerType:=[${SHARED_AGENT_OWNER_TYPES.map((t) =>
        filterLiteral(t, "ownerType")
      ).join(
        ","
      )}] || ownerUserId:=${filterLiteral(options.userId, "userId")})`;
    }
    const owner = `userId:=${filterLiteral(options.userId, "userId")}`;
    if (options.collection !== "entities") return owner;
    const wsIds = options.visibleWorkspaceIds ?? [];
    const homeIds = options.homeWorkspaceIds ?? [];
    const branches = [owner];
    if (wsIds.length > 0) {
      branches.push(
        `visibleInWorkspaces:=[${wsIds
          .map((w) => filterLiteral(w, "visibleWorkspaceIds"))
          .join(",")}]`
      );
    }
    // A pod-wide entity homed in a space the caller belongs to. The field is
    // set only on pod-wide rows (EntityIndexer), so it never widens a
    // workspace row.
    if (homeIds.length > 0) {
      branches.push(
        `homeWorkspaceId:=[${homeIds
          .map((w) => filterLiteral(w, "homeWorkspaceIds"))
          .join(",")}]`
      );
    }
    // A pod-wide entity wearing a role shared with the caller. The scope is
    // named beside the role: such a role shares a pod-wide record only. (An
    // entry older than its row is dropped by the read floor over the hits.)
    const roleIds = options.sharedRoleIds ?? [];
    if (roleIds.length > 0) {
      branches.push(
        `(workspaceId:=${filterLiteral(POD_WIDE_WORKSPACE_SCOPE, "workspaceId")} && ${SHARED_ROLE_FIELD}:=[${roleIds
          .map((r) => filterLiteral(r, "sharedRoleIds"))
          .join(",")}])`
      );
    }
    return branches.length === 1 ? owner : `(${branches.join(" || ")})`;
  }

  /**
   * Build filter for multi-tenancy and optional filters
   */
  private buildFilter(options: {
    userId: string;
    workspaceId?: string;
    workspaceIds?: string[];
    channelId?: string;
    collection?: string;
    visibleWorkspaceIds?: string[];
    homeWorkspaceIds?: string[];
    sharedRoleIds?: string[] | null;
    entityTypes?: string[];
    facetSlugs?: string[];
    documentTypes?: string[];
    viewTypes?: string[];
    tags?: string[];
    status?: string[];
    excludeStatus?: string[];
    excludeTags?: string[];
    libraryOnly?: boolean;
    updatedSince?: number;
    updatedUntil?: number;
  }): string {
    // Channel-scoped message search: the caller has already proven channel
    // visibility via the DB channel-access gate, so we pin to the single channel
    // and do NOT add the generic `userId:=` clause (messages have many authors).
    if (options.channelId) {
      return `channelId:=${filterLiteral(options.channelId, "channelId")}`;
    }

    const filters: string[] = [this.buildFloor(options)];

    if (options.workspaceId) {
      filters.push(
        `(workspaceId:=${filterLiteral(options.workspaceId, "workspaceId")} || workspaceId:=${filterLiteral(POD_WIDE_WORKSPACE_SCOPE, "workspaceId")})`
      );
    }

    const collection = options.collection;
    // A project's spaces (never with a single space): non-entity rows of those
    // spaces only. A pod-wide row (its own scope value) is not a space's.
    if (
      !options.workspaceId &&
      options.workspaceIds &&
      collection !== "entities"
    ) {
      filters.push(
        options.workspaceIds.length > 0
          ? `workspaceId:=[${options.workspaceIds
              .map((w) => filterLiteral(w, "workspaceIds"))
              .join(",")}]`
          : "workspaceId:=`__no_space__`"
      );
    }
    // Typesense's "any of these values" is `field:=[a,b]` (the same list as
    // `noneOf` below). The old `field:=(a|b)` is not filter syntax: the engine
    // refused it ("unbalanced parentheses"), so every search narrowed by a kind
    // or a status failed (seen live on palette.search, 22 Dec 2026).
    const anyOf = (values: string[], field: string) =>
      `[${values.map((v) => filterLiteral(v, field)).join(",")}]`;

    if (collection === "entities" && options.entityTypes?.length) {
      filters.push(`entityType:=${anyOf(options.entityTypes, "entityTypes")}`);
    }

    // A role is a facet slug: `facetSlugs` is an array field, so `:=` matches
    // when ANY of the entity's roles is one of these.
    if (collection === "entities" && options.facetSlugs?.length) {
      filters.push(`facetSlugs:=${anyOf(options.facetSlugs, "facetSlugs")}`);
    }

    if (collection === "documents" && options.documentTypes?.length) {
      filters.push(
        `documentType:=${anyOf(options.documentTypes, "documentTypes")}`
      );
    }

    if (collection === "documents" && options.libraryOnly) {
      filters.push("libraryItem:=true");
    }

    if (collection === "views" && options.viewTypes?.length) {
      filters.push(`viewType:=${anyOf(options.viewTypes, "viewTypes")}`);
    }

    if (options.tags?.length) {
      for (const tag of options.tags) {
        filters.push(`tags:=${filterLiteral(tag, "tags")}`);
      }
    }

    if (options.status?.length) {
      filters.push(`status:=${anyOf(options.status, "status")}`);
    }

    // `:!=[a,b]`: none of these (Typesense's not-in form, values as literals).
    const noneOf = (values: string[], field: string) =>
      `[${values.map((v) => filterLiteral(v, field)).join(",")}]`;
    if (options.excludeStatus?.length) {
      filters.push(`status:!=${noneOf(options.excludeStatus, "status")}`);
    }
    if (options.excludeTags?.length) {
      filters.push(`tags:!=${noneOf(options.excludeTags, "tags")}`);
    }

    // Numbers only, never a caller string: a non-integer is not a window.
    if (Number.isInteger(options.updatedSince)) {
      filters.push(`updatedAt:>=${options.updatedSince}`);
    }
    if (Number.isInteger(options.updatedUntil)) {
      filters.push(`updatedAt:<${options.updatedUntil}`);
    }

    // Every clause parenthesised, so no clause's operators can bind across the
    // floor (the floor is always the first clause).
    return filters.map((f) => `(${f})`).join(" && ");
  }
}

export const searchService = new SearchService();
