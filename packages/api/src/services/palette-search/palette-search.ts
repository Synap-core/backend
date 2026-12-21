/**
 * `palette.search`: THE palette door (search plan f3ddf5ae, phase 1). One
 * read per keystroke for the command palette and Home.
 *
 * What it does, in order:
 *  1. reads the kind words out of the query (`parseKindWords`, the ONE
 *     parser) unless the caller already named `kinds` / `viewTypes`;
 *  2. runs three sources TOGETHER (`Promise.allSettled`): the kind catalog,
 *     the index (`searchService`: entities, documents, views, channels, in
 *     one multi-search), and the database finds that are not indexed yet
 *     (`findForCaller`: skills, automations, sessions, goals, projects);
 *  3. re-checks every index hit through the DATABASE floor (the access door:
 *     space, key grant, pod-wide rows; the listing rule; a project's scope),
 *     because the index's own floor is a copy;
 *  4. scores every row on one 0..1 scale (`score.ts`), drops what is under
 *     the floor, pins the best as `top`.
 *
 * A source that threw is `failed` in `sources[]`; it is never folded into
 * an empty answer, and `nothingMatched` is true only when every source read.
 *
 * The collections the door reads are the ones the database can re-check
 * (`entities`, `documents`, `views`, `channels`). `agents` has no database
 * floor in the access registry yet, so it is not read here.
 */
import {
  PALETTE_BROWSE_SCORE,
  PALETTE_DEFAULT_LIMIT,
  PALETTE_MAX_LIMIT,
  PALETTE_TOP_FLOOR,
  type PaletteKindRow,
  type PaletteRow,
  type PaletteSearchAnswer,
  type PaletteSourceStatus,
} from "@synap-core/types/cell-bridge";
import {
  parseKindWords,
  type KindWordEntry,
} from "@synap-core/types/vocabulary";
import { isUuid } from "@synap-core/types/property-render";
import { POD_WIDE_WORKSPACE_SCOPE } from "@synap/search";
import type { SearchResponse } from "@synap/search";
import type { Principal } from "../../access/door.js";
import type {
  FindByIntentInput,
  FindForCallerResult,
} from "../capabilities/find-intent.js";
import type { ObjectScope } from "../retrieval/object-scope.js";
import { passesFloor, rowScore, wordsOf } from "./score.js";

/** The lens the door reads in. A pod-wide read is the viewer's whole floor. */
export type PaletteScope =
  | { kind: "pod" }
  | { kind: "space"; workspaceId: string }
  | {
      kind: "project";
      projectId: string;
      /** The project's spaces the caller reads (the door's own resolution). */
      spaceIds: readonly string[];
      /** A key bound to a space or granted some: records of those spaces only. */
      limited: boolean;
      /** The space the runnables are read in (the page's, else the first). */
      lens: string | null;
    };

export interface PaletteSearchInput {
  query: string;
  scope: PaletteScope;
  kinds?: readonly string[];
  viewTypes?: readonly string[];
  limit?: number;
}

/** What the index answers for one hit, before the floor. */
export type IndexHit = SearchResponse["results"][number];

/** The reads the door makes; tests stand these in. */
export interface PaletteDeps {
  kindCatalog(
    principal: Principal,
    workspaceId: string | null
  ): Promise<Array<KindWordEntry & { displayName: string }>>;
  index(args: {
    query: string;
    userId: string;
    workspaceId?: string;
    workspaceIds?: string[];
    collections: string[];
    entityTypes?: string[];
    viewTypes?: string[];
    limit: number;
  }): Promise<SearchResponse>;
  find(args: FindByIntentInput): Promise<FindForCallerResult>;
  /** The database floor over index hits: what the caller may read, in scope. */
  floor(
    principal: Principal,
    hits: IndexHit[],
    scope: PaletteScope
  ): Promise<IndexHit[]>;
}

/** The database finds the index does not hold yet. */
export const PALETTE_FIND_CATALOGS = [
  "skills",
  "automations",
  "sessions",
  "goals",
  "projects",
] as const;

const INDEX_COLLECTIONS = ["entities", "documents", "views", "channels"];
const COLLECTION_KIND: Record<string, string> = {
  entities: "entity",
  documents: "document",
  views: "view",
  channels: "channel",
};
/** How many hits a project's read takes from the index before it narrows. */
const PROJECT_READ_MAX = 100;

/**
 * The space an index document sits in: its `workspaceId`, or null for a
 * pod-wide row. The index stores a pod-wide row under a sentinel string
 * (`POD_WIDE_WORKSPACE_SCOPE`), never null: that sentinel is no space, so
 * everything that judges a hit by its space reads it through here.
 */
export function hitWorkspaceId(document: unknown): string | null {
  const ws = (document as { workspaceId?: unknown } | null | undefined)
    ?.workspaceId;
  return typeof ws === "string" && ws !== POD_WIDE_WORKSPACE_SCOPE ? ws : null;
}

function errorText(err: unknown): string {
  const m = err instanceof Error ? err.message : String(err);
  return m.slice(0, 200);
}

function snippetOf(hit: IndexHit): string | null {
  if (!Array.isArray(hit.highlights)) return null;
  for (const h of hit.highlights) {
    const field = String(h?.field ?? "");
    if (field === "title" || field === "name") continue;
    const text =
      typeof h?.snippet === "string"
        ? h.snippet
        : Array.isArray(h?.snippets) && typeof h.snippets[0] === "string"
          ? h.snippets[0]
          : null;
    if (text) return text.replace(/<\/?mark>/g, "").slice(0, 200);
  }
  return null;
}

function indexRows(hits: IndexHit[], terms: string[], browse: boolean) {
  const best = Math.max(0, ...hits.map((h) => h.textMatch || 0));
  return hits.map((hit): PaletteRow => {
    const doc = (hit.document ?? {}) as Record<string, unknown>;
    const title =
      typeof doc.title === "string"
        ? doc.title
        : typeof doc.name === "string"
          ? doc.name
          : "";
    const snippet = snippetOf(hit);
    const ws = hitWorkspaceId(doc);
    return {
      id: typeof doc.id === "string" ? doc.id : hit.id,
      kind: COLLECTION_KIND[hit.collection] ?? hit.collection,
      title: title.slice(0, 200),
      profileSlug: typeof doc.entityType === "string" ? doc.entityType : null,
      viewType: typeof doc.viewType === "string" ? doc.viewType : null,
      workspaceId: ws,
      snippet,
      score: browse
        ? PALETTE_BROWSE_SCORE
        : rowScore({
            terms,
            title,
            snippet,
            signal: best > 0 ? (hit.textMatch || 0) / best : 0.5,
          }),
      from: "index",
    };
  });
}

/** The default reads: the real index, find door and database floor. */
export const defaultPaletteDeps: PaletteDeps = {
  async kindCatalog(principal, workspaceId) {
    const { resolveKnowledgeLens } =
      await import("../knowledge/resolve-lens.js");
    const lens = await resolveKnowledgeLens(principal.userId, workspaceId, {
      agentUserId: principal.agentUserId ?? null,
    });
    return lens.catalog;
  },
  async index(args) {
    const { searchService } = await import("@synap/search");
    return searchService.search({
      query: args.query,
      userId: args.userId,
      ...(args.workspaceId ? { workspaceId: args.workspaceId } : {}),
      ...(args.workspaceIds ? { workspaceIds: args.workspaceIds } : {}),
      collections: args.collections,
      ...(args.entityTypes ? { entityTypes: args.entityTypes } : {}),
      ...(args.viewTypes ? { viewTypes: args.viewTypes } : {}),
      limit: args.limit,
    });
  },
  async find(args) {
    const { findForCaller } = await import("../capabilities/find-intent.js");
    return findForCaller(args);
  },
  async floor(principal, hits, scope) {
    const [{ readableIds }, schema, { withoutUnlistableEntityHits }] =
      await Promise.all([
        import("../../access/door.js"),
        import("@synap/database/schema"),
        import("../retrieval/listable-search-hits.js"),
      ]);
    const tables = {
      entities: schema.entities,
      documents: schema.documents,
      views: schema.views,
      channels: schema.channels,
    } as const;
    const idOf = (h: IndexHit) =>
      typeof (h.document as { id?: unknown } | undefined)?.id === "string"
        ? (h.document as { id: string }).id
        : h.id;
    const readable = new Map<string, Set<string>>();
    await Promise.all(
      (Object.keys(tables) as Array<keyof typeof tables>).map(async (c) => {
        const ids = [
          ...new Set(
            hits
              .filter((h) => h.collection === c)
              .map(idOf)
              .filter((id) => isUuid(id))
          ),
        ];
        readable.set(c, await readableIds(principal, tables[c], ids));
      })
    );
    let kept = hits.filter((h) => readable.get(h.collection)?.has(idOf(h)));
    // The listing rule over records (probe and demo rows).
    kept = (await withoutUnlistableEntityHits({ results: kept, found: 0 }))
      .results;
    if (scope.kind === "project") {
      const { objectScopeOf } = await import("../retrieval/object-scope.js");
      const asItem = (h: IndexHit) => ({
        id: idOf(h),
        isRecord: h.collection === "entities",
        workspaceId: hitWorkspaceId(h.document),
      });
      const keep = await objectScopeOf(kept.map(asItem), {
        workspaceIds: scope.spaceIds,
        projectId: scope.projectId,
        recordsInSpacesOnly: scope.limited,
      });
      kept = kept.filter((h) => keep(asItem(h)));
    }
    return kept;
  },
};

function scopeParts(scope: PaletteScope): {
  workspaceId: string | null;
  objectScope?: ObjectScope;
} {
  switch (scope.kind) {
    case "pod":
      return { workspaceId: null };
    case "space":
      return {
        workspaceId: scope.workspaceId,
        objectScope: { workspaceIds: [scope.workspaceId] },
      };
    case "project":
      return {
        workspaceId: scope.lens,
        objectScope: {
          workspaceIds: scope.spaceIds,
          projectId: scope.projectId,
          recordsInSpacesOnly: scope.limited,
        },
      };
  }
}

export async function paletteSearch(
  principal: Principal,
  input: PaletteSearchInput,
  deps: PaletteDeps = defaultPaletteDeps
): Promise<PaletteSearchAnswer> {
  const query = input.query.trim();
  const limit = Math.min(
    PALETTE_MAX_LIMIT,
    Math.max(1, input.limit ?? PALETTE_DEFAULT_LIMIT)
  );
  const { workspaceId, objectScope } = scopeParts(input.scope);
  const sources: PaletteSourceStatus[] = [];

  // 1. The kinds: the catalog the words are read against.
  let catalog: Array<KindWordEntry & { displayName: string }> = [];
  let kindsStatus: PaletteSourceStatus = { source: "kinds", state: "ok" };
  try {
    catalog = await deps.kindCatalog(principal, workspaceId);
  } catch (err) {
    kindsStatus = { source: "kinds", state: "failed", error: errorText(err) };
  }
  sources.push(kindsStatus);

  const explicit = input.kinds !== undefined || input.viewTypes !== undefined;
  const parsed = explicit
    ? {
        kinds: [...(input.kinds ?? [])],
        viewTypes: [...(input.viewTypes ?? [])],
        rest: query === "*" ? "" : query,
        matched: [] as Array<{ kind?: string }>,
      }
    : parseKindWords(query, catalog);
  const terms = wordsOf(parsed.rest);
  const browse =
    terms.length === 0 &&
    (parsed.kinds.length > 0 || parsed.viewTypes.length > 0);

  // The kind rows: the words named them, or the one typed word starts a name.
  const kindRows: PaletteKindRow[] = [];
  const nameOf = (k: KindWordEntry & { displayName: string }) =>
    k.plural || k.displayName;
  for (const slug of parsed.kinds) {
    const k = catalog.find((c) => c.slug === slug);
    if (k) kindRows.push({ slug, name: nameOf(k), score: 1 });
  }
  const typed = wordsOf(query);
  if (
    !explicit &&
    parsed.kinds.length === 0 &&
    typed.length === 1 &&
    typed[0]!.length >= 2
  ) {
    for (const k of catalog) {
      const names = [k.slug, k.displayName, k.plural ?? ""].flatMap(wordsOf);
      if (names.some((w) => w.startsWith(typed[0]!))) {
        kindRows.push({ slug: k.slug, name: nameOf(k), score: 0.8 });
      }
    }
  }

  // 2. The index and the finds, together.
  const collections =
    parsed.kinds.length > 0 || parsed.viewTypes.length > 0
      ? [
          ...(parsed.kinds.length > 0 ? ["entities"] : []),
          ...(parsed.viewTypes.length > 0 ? ["views"] : []),
        ]
      : INDEX_COLLECTIONS;
  const runIndex = async (): Promise<{
    rows: PaletteRow[];
    status: PaletteSourceStatus;
  }> => {
    const res = await deps.index({
      query: browse ? "*" : parsed.rest,
      userId: principal.userId,
      ...(input.scope.kind === "space"
        ? { workspaceId: input.scope.workspaceId }
        : {}),
      ...(input.scope.kind === "project"
        ? { workspaceIds: [...input.scope.spaceIds] }
        : {}),
      collections,
      ...(parsed.kinds.length > 0 ? { entityTypes: parsed.kinds } : {}),
      ...(parsed.viewTypes.length > 0 ? { viewTypes: parsed.viewTypes } : {}),
      // Over-fetches (limit * 2) because the floor and the score floor drop
      // rows: a floored page can still come back shorter than `limit`.
      limit: input.scope.kind === "project" ? PROJECT_READ_MAX : limit * 2,
    });
    const failed = res.failedCollections ?? [];
    const status: PaletteSourceStatus =
      failed.length >= collections.length
        ? { source: "index", state: "failed", error: failed[0]?.error }
        : failed.length > 0
          ? {
              source: "index",
              state: "partial",
              error:
                `${failed.map((f) => f.collection).join(", ")}: ${failed[0]!.error}`.slice(
                  0,
                  200
                ),
            }
          : { source: "index", state: "ok" };
    const kept = await deps.floor(principal, res.results, input.scope);
    return { rows: indexRows(kept, terms, browse), status };
  };
  const runFind = async (): Promise<{
    rows: PaletteRow[];
    status: PaletteSourceStatus;
  }> => {
    const found = await deps.find({
      intent: parsed.rest,
      workspaceId,
      userId: principal.userId,
      ...(principal.agentUserId ? { agentUserId: principal.agentUserId } : {}),
      catalogs: [...PALETTE_FIND_CATALOGS],
      limit: 5,
      ...(objectScope ? { objectScope } : {}),
    });
    if (!found.ok) {
      return {
        rows: [],
        status: {
          source: "find",
          state: "failed",
          error: "No access to this space.",
        },
      };
    }
    const rows: PaletteRow[] = [];
    let errored = 0;
    let firstError: string | undefined;
    for (const catalogName of PALETTE_FIND_CATALOGS) {
      const block = found.result[catalogName];
      if (!block) continue;
      if ("error" in block) {
        errored += 1;
        firstError ??= block.error;
        continue;
      }
      for (const m of block.matches) {
        const coverage =
          m.termCoverage.of > 0 ? m.termCoverage.hit / m.termCoverage.of : 0;
        rows.push({
          id: m.id,
          kind: m.kind,
          title: m.title.slice(0, 200),
          profileSlug: m.profileSlug ?? null,
          viewType: null,
          workspaceId: m.workspaceId,
          snippet: m.why ? m.why.slice(0, 200) : null,
          score: rowScore({
            terms,
            title: m.title,
            snippet: m.why,
            signal: m.confidence * coverage,
          }),
          from: "find",
        });
      }
    }
    const status: PaletteSourceStatus =
      errored === 0
        ? { source: "find", state: "ok" }
        : errored >= PALETTE_FIND_CATALOGS.length
          ? {
              source: "find",
              state: "failed",
              error: firstError?.slice(0, 200),
            }
          : {
              source: "find",
              state: "partial",
              error: firstError?.slice(0, 200),
            };
    return { rows, status };
  };

  const skipFind =
    browse ||
    terms.length === 0 ||
    explicit ||
    parsed.kinds.length > 0 ||
    parsed.viewTypes.length > 0;
  const [indexed, found] = await Promise.allSettled([
    runIndex(),
    skipFind
      ? Promise.resolve({
          rows: [] as PaletteRow[],
          status: { source: "find", state: "skipped" } as PaletteSourceStatus,
        })
      : runFind(),
  ]);
  const fail = (
    source: "index" | "find",
    r: PromiseRejectedResult
  ): PaletteSourceStatus => ({
    source,
    state: "failed",
    error: errorText(r.reason),
  });
  const indexSide =
    indexed.status === "fulfilled"
      ? indexed.value
      : { rows: [] as PaletteRow[], status: fail("index", indexed) };
  const findSide =
    found.status === "fulfilled"
      ? found.value
      : { rows: [] as PaletteRow[], status: fail("find", found) };
  sources.push(indexSide.status, findSide.status);

  // 3. One list: dedupe by id (best score), drop under the floor, best first.
  const byId = new Map<string, PaletteRow>();
  for (const row of [...indexSide.rows, ...findSide.rows]) {
    if (!browse && !passesFloor(row.score)) continue;
    const had = byId.get(row.id);
    if (!had || row.score > had.score) byId.set(row.id, row);
  }
  const rows = [...byId.values()]
    .sort((a, b) => b.score - a.score)
    .slice(0, limit);
  const best = rows[0];
  return {
    kinds: kindRows,
    rows,
    top: best && best.score >= PALETTE_TOP_FLOOR ? best : null,
    nothingMatched:
      rows.length === 0 &&
      kindRows.length === 0 &&
      sources.every((s) => s.state === "ok" || s.state === "skipped"),
    sources,
    understood: {
      kinds: parsed.kinds,
      viewTypes: parsed.viewTypes,
      rest: parsed.rest,
    },
  };
}
