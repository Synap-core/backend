/**
 * `palette.search`: THE palette door (search plan f3ddf5ae, phase 1). One
 * read per keystroke for the command palette and Home.
 *
 * What it does, in order:
 *  1. reads the query ONCE through the search grammar (`parseSearchQuery`,
 *     plan "one input, next" 336c184e, lane C2): kind and view words (unless
 *     the caller already named `kinds` / `viewTypes`, which then replace
 *     them), a scope prefix, `status:` / `tag:` filters, quoted phrases and
 *     `-` exclusions;
 *  2. runs three sources TOGETHER (`Promise.allSettled`): the kind catalog,
 *     the index (`searchService`: entities, documents, views, channels, in
 *     one multi-search), and the database finds that are not indexed yet
 *     (`findForCaller`: skills, automations, sessions, goals, projects, and
 *     the spaces by NAME, told under the same `find` source);
 *  3. re-checks every index hit through the DATABASE floor (the access door:
 *     space, key grant, pod-wide rows; the listing rule; a project's scope),
 *     because the index's own floor is a copy;
 *  4. scores every row on one 0..1 scale (`score.ts`), drops what is under
 *     the floor, orders name matches first, then bigger objects (project,
 *     space, goal, the rest; score inside a tier), and pins the first as `top`.
 *
 * A kind the words (or the caller) NAMED carries `count`: its records among
 * the index's matches that pass the database floor and the score floor, so it
 * agrees with what the rows may show. No second read: the same index read
 * takes a wider page (`PALETTE_COUNT_PAGE`) and the rows are still drawn
 * from its first hits. The engine's own `found` is not used: it is one total
 * for all kinds and collections, floored by the index's copy only (no key
 * grant, no listing rule, no project scope). More matches than the page, or a
 * failed read, leaves `count` out and says so in the `counts` source.
 *
 * A source that threw is `failed` in `sources[]`; it is never folded into
 * an empty answer, and `nothingMatched` is true only when every source read.
 *
 * The grammar on the sources:
 *  - FILTERS (`status:`, `tag:` and their `-` form) narrow INSIDE the index
 *    query (`buildFilter`), before the database floor, so a page stays full;
 *    only the collections whose index holds the field are read (today
 *    `entities`, derived from the collection schemas). The database finds
 *    cannot apply them, nor a scope prefix: such a query does not ask them
 *    and says so (`find` is `skipped`), never unfiltered rows. The finds DO
 *    read phrases (as their words) and exclusions (their rows whose title
 *    carries an excluded word are dropped);
 *  - PHRASES and `-` EXCLUSIONS go to the index in `q` as typed (`"road
 *    map"`, `-draft`, `-"old plan"`; Typesense 0.25.2 reads both, probe
 *    789bf465); a row is scored on the WANTED words only (`wantedWords`);
 *  - an ALL-NEGATIVE query (only `-word`s or `-key:value`s: nothing wanted,
 *    nothing narrowing) searches nothing, as a query with no words does: no
 *    rows, the index and the finds `skipped`. The engine reads `-word` alone
 *    as "every row without it", so asking it would list the whole index.
 *
 * The collections the door reads are the ones the database can re-check
 * (`entities`, `documents`, `views`, `channels`). `agents` has no database
 * floor in the access registry yet, so it is not read here.
 */
import {
  comparePaletteRows,
  PALETTE_BROWSE_SCORE,
  PALETTE_DEFAULT_LIMIT,
  PALETTE_MAX_LIMIT,
  PALETTE_TOP_FLOOR,
  type PaletteKindRow,
  type PaletteRow,
  type PaletteSearchAnswer,
  type PaletteSourceStatus,
  PALETTE_NAME_MATCH_FLOOR,
  type PaletteSourceName,
} from "@synap-core/types/cell-bridge";
import {
  parseSearchQuery,
  SEARCH_SCOPES,
  searchWords,
  type KindWordEntry,
  type ParsedSearchQuery,
  type SearchFilters,
} from "@synap-core/types/vocabulary";
import { isUuid } from "@synap-core/types/property-render";
import {
  channelsCollectionSchema,
  documentsCollectionSchema,
  entitiesCollectionSchema,
  POD_WIDE_WORKSPACE_SCOPE,
  viewsCollectionSchema,
  typedHost,
} from "@synap/search";
import type { SearchResponse } from "@synap/search";
import type { Principal } from "../../access/door.js";
import type {
  FindByIntentInput,
  FindForCallerResult,
} from "../capabilities/find-intent.js";
import type { ObjectScope } from "../retrieval/object-scope.js";
import { passesFloor, rowScore, wantedWords } from "./score.js";

/** The lens the door reads in. A pod-wide read is the viewer's whole floor. */
export type PaletteScope =
  | { kind: "pod" }
  | {
      kind: "space";
      workspaceId: string;
      /**
       * Name the person's other spaces too. The command bar's alone (the frame
       * door decides): a space is a door there, and no other block in a space
       * learns a name but its own.
       */
      everySpace?: boolean;
    }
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

/** A space as the door names it. */
export interface PaletteSpace {
  id: string;
  name: string;
  /** Its one-line purpose, when it has one. */
  purpose?: string;
}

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
    status?: string[];
    tags?: string[];
    excludeStatus?: string[];
    excludeTags?: string[];
    limit: number;
  }): Promise<SearchResponse>;
  find(args: FindByIntentInput): Promise<FindForCallerResult>;
  /**
   * The spaces the caller may be shown by name: the `workspaces.list` rows,
   * narrowed to the key's grant and binding, system spaces left out.
   */
  spaces(principal: Principal): Promise<PaletteSpace[]>;
  /** Where a record the caller already read lives (`record-site.ts`). */
  site(principal: Principal, entityId: string): Promise<PaletteSite | null>;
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

/**
 * The collections whose index holds every field a query's filters name
 * (`status`, `tags`): a filter on a collection without the field is an engine
 * error, and a row without it can never match. Derived from the collection
 * schemas, so a collection that gains the field is read by existing.
 */
function collectionsHolding(fields: readonly string[]): string[] {
  if (fields.length === 0) return INDEX_COLLECTIONS;
  // Read here, not at module load: a test that stands in `@synap/search`
  // without the schemas still loads this module.
  const schemas: Record<string, { fields?: Array<{ name: string }> }> = {
    entities: entitiesCollectionSchema,
    documents: documentsCollectionSchema,
    views: viewsCollectionSchema,
    channels: channelsCollectionSchema,
  };
  return INDEX_COLLECTIONS.filter((c) =>
    fields.every((field) =>
      (schemas[c]?.fields ?? []).some((f) => f.name === field)
    )
  );
}

/** The index fields a query's filters name (`status`, `tags`). */
function filteredFields(parsed: ParsedSearchQuery): string[] {
  return (Object.keys(parsed.filters) as Array<keyof SearchFilters>).filter(
    (field) =>
      parsed.filters[field].length > 0 ||
      parsed.excludeFilters[field].length > 0
  );
}

/**
 * The index's `q`: the plain words, then each phrase and exclusion as typed
 * (`"road map"`, `-draft`, `-"old plan"`; a quote left open is closed).
 * A browse (no wanted word) asks `*`, or only its exclusions.
 */
function indexQueryOf(parsed: ParsedSearchQuery, browse: boolean): string {
  const quoted = (s: string) => (/\s/u.test(s) ? `"${s}"` : s);
  const parts = parsed.matched.flatMap((m) =>
    m.type === "phrase"
      ? [`${m.negated ? "-" : ""}"${m.phrase}"`]
      : m.type === "exclude"
        ? [`-${quoted(m.word)}`]
        : []
  );
  // A browse has no wanted word, so its parts are exclusions only.
  if (browse) return parts.length > 0 ? parts.join(" ") : "*";
  return [parsed.rest, ...parts].filter(Boolean).join(" ");
}
const COLLECTION_KIND: Record<string, string> = {
  entities: "entity",
  documents: "document",
  views: "view",
  channels: "channel",
};
/** How many hits a project's read takes from the index before it narrows. */
const PROJECT_READ_MAX = 100;
/** The page a read counting a named kind takes (the engine's largest). */
export const PALETTE_COUNT_PAGE = 250;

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

/**
 * The line under a row's title: a real excerpt of the matched text, or none.
 * An entity's stored preview can be a `key: value` dump ("title: Send pricing
 * deck · status: todo · dueDate: ..."), and an index highlight can repeat the
 * title: neither is an excerpt, so neither is shown (review 86f14e8d, K4).
 */
const FIELD_DUMP = /(^|\s·\s)[A-Za-z][A-Za-z0-9_]{1,40}:\s*\S/;
export function cleanSnippet(
  snippet: string | null | undefined,
  title: string
): string | null {
  const text = snippet?.replace(/\s+/g, " ").trim();
  if (!text || FIELD_DUMP.test(text)) return null;
  const norm = (v: string) =>
    v
      .toLowerCase()
      .replace(/[^\p{L}\p{N}]+/gu, " ")
      .trim();
  const t = norm(title);
  if (t && norm(text).startsWith(t) && norm(text).length <= t.length + 3)
    return null;
  return text.slice(0, 200);
}

/** A record whose own host is exactly what was typed is a name match. */
const OWN_HOST_SCORE = 0.95;
/** The link of the pinned record never delays the search past this. */
export const PALETTE_SITE_BUDGET_MS = 50;

/** Where the pinned record lives: an address the reader may click. */
export interface PaletteSite {
  url: string;
  provider?: string;
}

function indexRows(
  hits: IndexHit[],
  terms: string[],
  browse: boolean,
  host: string | null
) {
  const best = Math.max(0, ...hits.map((h) => h.textMatch || 0));
  return hits.map((hit): PaletteRow => {
    const doc = (hit.document ?? {}) as Record<string, unknown>;
    const title =
      typeof doc.title === "string"
        ? doc.title
        : typeof doc.name === "string"
          ? doc.name
          : "";
    const rawSnippet = snippetOf(hit);
    const snippet = cleanSnippet(rawSnippet, title);
    const ws = hitWorkspaceId(doc);
    const score = browse
      ? PALETTE_BROWSE_SCORE
      : rowScore({
          terms,
          title,
          snippet: rawSnippet,
          signal: best > 0 ? (hit.textMatch || 0) / best : 0.5,
        });
    const isOwnHost =
      host !== null &&
      hit.collection === "entities" &&
      Array.isArray(doc.searchAliases) &&
      doc.searchAliases.includes(host);
    return {
      id: typeof doc.id === "string" ? doc.id : hit.id,
      kind: COLLECTION_KIND[hit.collection] ?? hit.collection,
      title: title.slice(0, 200),
      profileSlug: typeof doc.entityType === "string" ? doc.entityType : null,
      viewType: typeof doc.viewType === "string" ? doc.viewType : null,
      workspaceId: ws,
      snippet,
      score: isOwnHost ? Math.max(score, OWN_HOST_SCORE) : score,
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
      ...(args.status ? { status: args.status } : {}),
      ...(args.tags ? { tags: args.tags } : {}),
      ...(args.excludeStatus ? { excludeStatus: args.excludeStatus } : {}),
      ...(args.excludeTags ? { excludeTags: args.excludeTags } : {}),
      limit: args.limit,
    });
  },
  async find(args) {
    const { findForCaller } = await import("../capabilities/find-intent.js");
    return findForCaller(args);
  },
  async spaces(principal) {
    const [{ listReadableWorkspaces }, { spacesWithinRequestGrant }, brief] =
      await Promise.all([
        import("../workspaces/readable-workspaces.js"),
        import("../../utils/grant-spaces.js"),
        import("../discover/space-brief.js"),
      ]);
    const listed = (await listReadableWorkspaces(principal.userId))
      .map((l) => l.workspace)
      // A system space ("Pod Admin") is reached by pod admin's own pages.
      .filter(
        (w) =>
          !w.systemSlug &&
          !(w.settings as { systemSlug?: unknown } | null)?.systemSlug
      );
    const granted = new Set(spacesWithinRequestGrant(listed.map((w) => w.id)));
    const bound = principal.key?.workspaceId ?? null;
    return listed
      .filter((w) => granted.has(w.id) && (!bound || bound === w.id))
      .map((w) => {
        const purpose = brief.spacePurposeLine(w.description, w.settings);
        return { id: w.id, name: w.name, ...(purpose ? { purpose } : {}) };
      });
  },
  async site(principal, entityId) {
    const { readRecordSite } = await import("./record-site.js");
    return readRecordSite(principal.userId, entityId);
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
    kept = (
      await withoutUnlistableEntityHits({ results: kept, found: 0 }, principal)
    ).results;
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

/** `work`, or a rejection once `ms` have passed. */
async function within<T>(ms: number, work: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`Not read in ${ms} ms.`)), ms);
  });
  try {
    return await Promise.race([work, late]);
  } finally {
    clearTimeout(timer);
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

  // The query, read once. Kinds a caller names replace the ones the words name.
  const explicit = input.kinds !== undefined || input.viewTypes !== undefined;
  const read = parseSearchQuery(query, catalog);
  const parsed: ParsedSearchQuery = explicit
    ? {
        ...read,
        kinds: [...(input.kinds ?? [])],
        viewTypes: [...(input.viewTypes ?? [])],
      }
    : read;
  const terms = wantedWords(parsed);
  const host = typedHost(query);
  const filtered = filteredFields(parsed);
  // What narrows a search without words: a kind, a view type, a filter kept.
  const narrows =
    parsed.kinds.length > 0 ||
    parsed.viewTypes.length > 0 ||
    parsed.filters.status.length > 0 ||
    parsed.filters.tags.length > 0;
  const browse = terms.length === 0 && narrows;
  // Nothing wanted and nothing narrowing (an all-negative query): no search.
  const nothingToSearch = terms.length === 0 && !narrows;

  // The kind rows: the words named them, or the one typed word starts a name.
  const kindRows: PaletteKindRow[] = [];
  const nameOf = (k: KindWordEntry & { displayName: string }) =>
    k.plural || k.displayName;
  for (const slug of parsed.kinds) {
    const k = catalog.find((c) => c.slug === slug);
    if (k) kindRows.push({ slug, name: nameOf(k), score: 1 });
  }
  const typed = parsed.terms;
  if (
    !explicit &&
    parsed.kinds.length === 0 &&
    typed.length === 1 &&
    typed[0]!.length >= 2
  ) {
    for (const k of catalog) {
      const names = [k.slug, k.displayName, k.plural ?? ""].flatMap(
        searchWords
      );
      if (names.some((w) => w.startsWith(typed[0]!))) {
        kindRows.push({ slug: k.slug, name: nameOf(k), score: 0.8 });
      }
    }
  }

  // 2. The index and the finds, together. The collections: what the kinds
  // name, within the scope typed (`e:`, `d:`…), within what holds the filters.
  const scoped = SEARCH_SCOPES.find((s) => s.id === parsed.scope)?.collections;
  const holding = collectionsHolding(filtered);
  const collections = (
    parsed.kinds.length > 0 || parsed.viewTypes.length > 0
      ? [
          ...(parsed.kinds.length > 0 ? ["entities"] : []),
          ...(parsed.viewTypes.length > 0 ? ["views"] : []),
        ]
      : INDEX_COLLECTIONS
  ).filter((c) => (!scoped || scoped.includes(c)) && holding.includes(c));
  // The named kinds to count: the kind rows the words name, if records are read.
  const counted = collections.includes("entities")
    ? kindRows.filter((k) => parsed.kinds.includes(k.slug))
    : [];
  const runIndex = async (): Promise<{
    rows: PaletteRow[];
    status: PaletteSourceStatus;
    /** Present when kinds are counted; `matches` only when all were read. */
    counts?: { status: PaletteSourceStatus; matches?: PaletteRow[] };
  }> => {
    // Over-fetches (limit * 2) because the floor and the score floor drop
    // rows: a floored page can still come back shorter than `limit`.
    const rowPage =
      input.scope.kind === "project" ? PROJECT_READ_MAX : limit * 2;
    const res = await deps.index({
      query: indexQueryOf(parsed, browse),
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
      // The filters narrow INSIDE the index query, before the floor.
      ...(parsed.filters.status.length > 0
        ? { status: parsed.filters.status }
        : {}),
      ...(parsed.filters.tags.length > 0 ? { tags: parsed.filters.tags } : {}),
      ...(parsed.excludeFilters.status.length > 0
        ? { excludeStatus: parsed.excludeFilters.status }
        : {}),
      ...(parsed.excludeFilters.tags.length > 0
        ? { excludeTags: parsed.excludeFilters.tags }
        : {}),
      limit: counted.length > 0 ? PALETTE_COUNT_PAGE : rowPage,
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
    // The rows come from the hits a read without counts would have taken.
    const keyOf = (h: IndexHit) => `${h.collection}:${h.id}`;
    const first = new Set(res.results.slice(0, rowPage).map(keyOf));
    const rows = indexRows(
      kept.filter((h) => first.has(keyOf(h))),
      terms,
      browse,
      host
    );
    if (counted.length === 0) return { rows, status };
    const refused = failed.find((f) => f.collection === "entities");
    const counts: {
      status: PaletteSourceStatus;
      matches?: PaletteRow[];
    } = refused
      ? {
          status: { source: "counts", state: "failed", error: refused.error },
        }
      : res.found > res.results.length
        ? { status: { source: "counts", state: "skipped" } }
        : {
            status: { source: "counts", state: "ok" },
            matches: indexRows(
              kept.filter((h) => h.collection === "entities"),
              terms,
              browse,
              host
            ).filter((r) => browse || passesFloor(r.score)),
          };
    return { rows, status, counts };
  };
  // The finds cannot leave out an excluded word: a row whose title carries
  // one (a whole word, or a phrase's words in a row) is dropped here.
  const excluded = parsed.exclude
    .map((e) => searchWords(e).join(" "))
    .filter(Boolean);
  const carriesExcluded = (title: string) => {
    const words = ` ${searchWords(title).join(" ")} `;
    return excluded.some((x) => words.includes(` ${x} `));
  };
  /** Is this space in the lens' reach? */
  const namedHere = (spaceId: string) => {
    switch (input.scope.kind) {
      case "pod":
        return true;
      case "space":
        return (
          input.scope.everySpace === true || spaceId === input.scope.workspaceId
        );
      case "project":
        return input.scope.spaceIds.includes(spaceId);
    }
  };
  const runSpaces = async (): Promise<PaletteRow[]> =>
    (await deps.spaces(principal))
      .filter((s) => namedHere(s.id) && !carriesExcluded(s.name))
      .map((s) => ({
        id: s.id,
        kind: "space",
        title: s.name.slice(0, 200),
        profileSlug: null,
        viewType: null,
        workspaceId: s.id,
        snippet: s.purpose ?? null,
        // By name only: the purpose line is shown, never matched.
        score: rowScore({ terms, title: s.name, signal: 1 }),
        from: "find" as const,
      }));
  const runFind = async (): Promise<{
    rows: PaletteRow[];
    status: PaletteSourceStatus;
  }> => {
    // A failed space read is said (`find` partial), never an empty list.
    const spaces = runSpaces().then(
      (rows) => ({ rows, error: undefined }),
      (err: unknown) => ({ rows: [] as PaletteRow[], error: errorText(err) })
    );
    const found = await deps.find({
      // A phrase is searched as its words (the finds' substring match already
      // reads them together); an excluded word is not asked, its rows are
      // dropped below.
      intent: [parsed.rest, ...parsed.phrases].filter(Boolean).join(" "),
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
    const named = await spaces;
    const rows: PaletteRow[] = [...named.rows];
    let errored = named.error === undefined ? 0 : 1;
    let firstError: string | undefined = named.error;
    for (const catalogName of PALETTE_FIND_CATALOGS) {
      const block = found.result[catalogName];
      if (!block) continue;
      if ("error" in block) {
        errored += 1;
        firstError ??= block.error;
        continue;
      }
      for (const m of block.matches) {
        if (carriesExcluded(m.title)) continue;
        const coverage =
          m.termCoverage.of > 0 ? m.termCoverage.hit / m.termCoverage.of : 0;
        rows.push({
          id: m.id,
          kind: m.kind,
          title: m.title.slice(0, 200),
          profileSlug: m.profileSlug ?? null,
          viewType: null,
          workspaceId: m.workspaceId,
          snippet: cleanSnippet(m.why, m.title),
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
        : errored > PALETTE_FIND_CATALOGS.length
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

  // The finds read words and phrases, and their rows lose an excluded word
  // (above). A filter or a scope they cannot apply skips them (said in
  // `sources`), never unfiltered rows.
  const skipFind =
    browse ||
    nothingToSearch ||
    explicit ||
    parsed.kinds.length > 0 ||
    parsed.viewTypes.length > 0 ||
    parsed.scope !== null ||
    filtered.length > 0;
  const skipped = (source: "index" | "find") =>
    Promise.resolve({
      rows: [] as PaletteRow[],
      status: { source, state: "skipped" } as PaletteSourceStatus,
    });
  const [indexed, found] = await Promise.allSettled([
    nothingToSearch || collections.length === 0 ? skipped("index") : runIndex(),
    skipFind ? skipped("find") : runFind(),
  ]);
  const fail = (
    source: "index" | "find",
    r: PromiseRejectedResult
  ): PaletteSourceStatus => ({
    source,
    state: "failed",
    error: errorText(r.reason),
  });
  const indexSide: Awaited<ReturnType<typeof runIndex>> =
    indexed.status === "fulfilled"
      ? indexed.value
      : { rows: [] as PaletteRow[], status: fail("index", indexed) };
  const findSide =
    found.status === "fulfilled"
      ? found.value
      : { rows: [] as PaletteRow[], status: fail("find", found) };
  sources.push(indexSide.status, findSide.status);
  if (counted.length > 0) {
    // An index side with no `counts` threw before it could count.
    const counts: { status: PaletteSourceStatus; matches?: PaletteRow[] } =
      indexSide.counts ?? {
        status: {
          source: "counts",
          state: "failed",
          error: indexSide.status.error,
        },
      };
    sources.push(counts.status);
    if (counts.matches) {
      for (const k of counted) {
        k.count = counts.matches.filter((r) => r.profileSlug === k.slug).length;
      }
    }
  }

  // 3. One list: dedupe by id (best score), drop under the floor, name
  // matches first (score from `PALETTE_NAME_MATCH_FLOOR`), then bigger objects
  // (project, space, goal, then the rest: `comparePaletteRows`), best score
  // first inside a tier. `top` is the first row of that order that
  // reaches `PALETTE_TOP_FLOOR`: a weak big object never cancels the pin. The
  // pinned row stays in `rows` too (as before; the frame draws it once).
  const byId = new Map<string, PaletteRow>();
  for (const row of [...indexSide.rows, ...findSide.rows]) {
    if (!browse && !passesFloor(row.score)) continue;
    const had = byId.get(row.id);
    if (!had || row.score > had.score) byId.set(row.id, row);
  }
  const rows = [...byId.values()].sort(comparePaletteRows).slice(0, limit);
  const pinned = rows.find((r) => r.score >= PALETTE_TOP_FLOOR);
  // Its link, for a record matched by its name or its own address only.
  if (pinned?.kind === "entity" && pinned.score >= PALETTE_NAME_MATCH_FLOOR) {
    try {
      const site = await within(
        PALETTE_SITE_BUDGET_MS,
        deps.site(principal, pinned.id)
      );
      // The same row object as in `rows`: `site` rides on both.
      if (site) Object.assign(pinned, { site });
    } catch (err) {
      sources.push({
        // Named in the shared contract (`PALETTE_SOURCES`) by the bar's owner.
        source: "site" as PaletteSourceName,
        state: "failed",
        error: errorText(err),
      });
    }
  }
  return {
    kinds: kindRows,
    rows,
    top: pinned ?? null,
    nothingMatched:
      rows.length === 0 &&
      kindRows.length === 0 &&
      sources.every((s) => s.state === "ok" || s.state === "skipped"),
    sources,
    understood: {
      kinds: parsed.kinds,
      viewTypes: parsed.viewTypes,
      rest: parsed.rest,
      filters: parsed.filters,
      excludeFilters: parsed.excludeFilters,
      phrases: parsed.phrases,
      exclude: parsed.exclude,
    },
  };
}
