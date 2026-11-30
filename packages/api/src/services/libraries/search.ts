/**
 * `search_library` — the ONE door that searches inside a library (Libraries
 * design b6ad886c, P2; MCP `synap_search_library`).
 *
 * A library names its storage (`read.ts`). This door searches the POD-stored
 * ones itself, and the Personal library through its own lane:
 *
 *   - POD storage: the items are the entities `part_of` the library, of its
 *     item kind. Typed FILTERS are the entity list's own grammar
 *     (`parseEntityListFiltersInput` → `entityListFiltersWhere`, the view
 *     compiler), checked against the item kind's declared fields: a wrong
 *     field is refused WITH the fields it could have named. A QUERY is
 *     answered by two legs over the filtered items, fused by RRF: the pod's
 *     own text + meaning recall (`hybridRecall`: Typesense and the entity
 *     vectors, constrained to the item ids at query time) and the ONE lexical
 *     ranker over each item's title, preview and values (`rankByTerms`). The
 *     lexical leg answers when the index or the embedding provider is down;
 *     the reply says when meaning was not searched (`meaning: "unavailable"`).
 *     No query = the filtered items, newest first.
 *   - The PERSONAL library (`library: "personal"`, founder D1): what the
 *     person kept, through the ask library lane (`searchLibraryForAsk`). It
 *     takes words only, no filters.
 *   - COMPUTER and PROVIDER storage: not searched here yet (P3: a read recipe
 *     on the computer that holds the files, waited for up to 10 s, D4). The
 *     reply names the library with `searched: false` and why, never an empty
 *     list that reads as "nothing matched".
 *
 * Every row has ONE shape whatever the library: `key`, `title`, `kind`,
 * `values`, `why` (what matched), `score`, `location` (where the item is),
 * `itemId` when the item is a pod entity, `licence` when the library has one.
 * An item outside the pod becomes an entity only when it is used or rated
 * (D3); nothing here writes.
 *
 * Reads only, through the entity floor of `read.ts` (owner or member, the
 * calling key's grant, no probe or demo rows); `hybridRecall` applies the same
 * floor to its own candidates.
 */
import {
  and,
  db,
  desc,
  entities,
  inArray,
  ProfileResolutionService,
  getDb,
  type SQL,
} from "@synap/database";
import { VIEW_FILTER_CORE_FIELDS, type ViewFilter } from "@synap-core/types";
import { parseEntityListFiltersInput } from "../../utils/entity-list-filters-input.js";
import {
  entityListFiltersWhere,
  filteredPropertySlugs,
} from "../../utils/entity-list-filters.js";
import {
  assertKnownProfileSlug,
  UnknownProfileSlugError,
} from "../../utils/assert-known-profile-slug.js";
import { rankByTerms } from "../../utils/term-match.js";
import { openLink } from "../../utils/deep-links.js";
import {
  countLibraryItems,
  libraryItemWhere,
  readableItemWhere,
  readLibraries,
  PERSONAL_LIBRARY_ID,
  PERSONAL_LIBRARY_TITLE,
  type LibraryRow,
} from "./read.js";

/** Rows one search returns by default, and at most. */
export const SEARCH_LIBRARY_DEFAULT_LIMIT = 10;
export const SEARCH_LIBRARY_MAX_LIMIT = 50;

/**
 * Items of one library read as candidates at most (design D4: a pod-stored
 * library holds about 5,000 items before it moves to a computer engine).
 */
export const LIBRARY_CANDIDATE_CAP = 5000;

/** Libraries one kind-wide search reads at most. */
const KIND_SEARCH_LIBRARIES_MAX = 10;

/** A value longer than this is cut in a row: a row points at the item. */
const VALUE_MAX = 200;

export interface SearchLibraryInput {
  userId: string;
  /** A library id, or `"personal"`. */
  library?: string;
  /** Every library whose items are this kind (when `library` is absent). */
  kind?: string;
  query?: string;
  /** The entity list's filter grammar (`{field, operator, value}`), raw. */
  filters?: unknown;
  limit?: number;
}

/** One found item, the same shape for every library. */
export interface LibraryResultRow {
  key: string;
  /** The pod entity, when the item is one. */
  itemId?: string;
  title: string;
  kind: string;
  /** The item's field values (secret fields never, long values cut). */
  values: Record<string, unknown>;
  /** What matched: `words: …`, `meaning`, `filters`. */
  why: string[];
  /** RRF score over this search's legs; relative, not a probability. */
  score: number;
  library: string;
  /** Where the item is: `/open/<id>` for a pod entity, or the URL it was kept from. */
  location: { open?: string; url?: string };
  licence?: string;
}

/** How each library in scope was treated. */
export interface SearchedLibrary {
  id: string;
  title: string;
  itemKind: string | null;
  storage: string;
  searched: boolean;
  /** Present when `searched` is false: why, and what to do instead. */
  reason?: string;
  /** Items that passed the filters (before the query ranked them). */
  matched?: number;
  /** True when more items passed than {@link LIBRARY_CANDIDATE_CAP}. */
  capped?: boolean;
  /** Items the viewer can read in it. */
  itemCount?: number | null;
}

export type SearchLibraryResult =
  | {
      ok: true;
      libraries: SearchedLibrary[];
      rows: LibraryResultRow[];
      count: number;
      /** `unavailable`: the query was matched by its words only. */
      meaning?: "searched" | "unavailable";
      note?: string;
    }
  | { ok: false; error: string; validFields?: string[] };

/**
 * Reciprocal Rank Fusion (k = 60) over ranked id lists: the same formula as
 * `rrf` in `retrieval/hybrid-recall.ts`, kept here so this module does not load
 * the recall stack (search index, AI client) until a query needs it.
 */
function fuse(lists: string[][], limit: number): string[] {
  const scores = new Map<string, number>();
  for (const list of lists) {
    list.forEach((id, rank) => {
      scores.set(id, (scores.get(id) ?? 0) + 1 / (60 + rank + 1));
    });
  }
  return [...scores.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, limit)
    .map(([id]) => id);
}

function clampLimit(limit: unknown): number {
  const n = Number(limit);
  if (!Number.isFinite(n) || n <= 0) return SEARCH_LIBRARY_DEFAULT_LIMIT;
  return Math.min(Math.floor(n), SEARCH_LIBRARY_MAX_LIMIT);
}

function cutValue(v: unknown): unknown {
  if (typeof v === "string" && v.length > VALUE_MAX) {
    return `${v.slice(0, VALUE_MAX - 1)}…`;
  }
  if (Array.isArray(v) && v.length > 20) return v.slice(0, 20);
  return v;
}

/** Flat words of an item's values, for the lexical leg. */
function valueWords(values: Record<string, unknown>): string[] {
  const out: string[] = [];
  for (const v of Object.values(values)) {
    if (typeof v === "string") out.push(v);
    else if (typeof v === "number" || typeof v === "boolean")
      out.push(String(v));
    else if (Array.isArray(v))
      for (const x of v) if (typeof x === "string") out.push(x);
  }
  return out;
}

interface KindSchema {
  profileIds: string[];
  /** Declared field slug → its value types. */
  fields: Map<string, Set<string>>;
}

/** The item kind's KIND profile rows and declared fields. */
async function kindSchema(itemKind: string): Promise<KindSchema | null> {
  const database = await getDb();
  let rows: Awaited<ReturnType<typeof assertKnownProfileSlug>>;
  try {
    rows = await assertKnownProfileSlug(database, itemKind);
  } catch (err) {
    if (err instanceof UnknownProfileSlugError) return null;
    throw err;
  }
  const profileIds = rows
    .filter((p) => p.profileKind !== "role")
    .map((p) => p.id);
  const resolver = new ProfileResolutionService(database);
  const fields = new Map<string, Set<string>>();
  for (const id of profileIds) {
    for (const prop of await resolver.getEffectiveProperties(id, null)) {
      const types = fields.get(prop.slug) ?? new Set<string>();
      types.add(prop.valueType);
      fields.set(prop.slug, types);
    }
  }
  return { profileIds, fields };
}

/** The fields a filter on this kind may name, the library's own first. */
function validFieldsOf(lib: LibraryRow, schema: KindSchema): string[] {
  const declared = [...schema.fields.entries()]
    .filter(([, types]) => !types.has("secret"))
    .map(([slug]) => slug);
  const first = lib.filterFields.filter((f) => declared.includes(f));
  return [
    ...first,
    ...declared.filter((f) => !first.includes(f)).sort(),
    ...VIEW_FILTER_CORE_FIELDS,
  ];
}

type Hybrid = (args: {
  query: string;
  userId: string;
  projectIds: Set<string>;
  limit: number;
}) => Promise<{ ids: string[]; usedVector: boolean }>;

/** The pod's own text + meaning recall, loaded lazily (it pulls the IS client). */
const defaultHybrid: Hybrid = async (args) => {
  const { hybridRecall } = await import("../retrieval/hybrid-recall.js");
  return hybridRecall(args);
};

interface PodSearch {
  rows: LibraryResultRow[];
  matched: number;
  capped: boolean;
  meaning?: "searched" | "unavailable";
}

/** Search ONE pod-stored library. Throws a `{validFields}` refusal on a bad field. */
async function searchPodLibrary(
  lib: LibraryRow,
  input: {
    userId: string;
    query: string | null;
    filters: ViewFilter[] | undefined;
    limit: number;
  },
  hybrid: Hybrid
): Promise<PodSearch | { error: string; validFields?: string[] }> {
  const schema = lib.itemKind ? await kindSchema(lib.itemKind) : null;
  if (lib.itemKind && !schema) {
    return {
      error: `"${lib.title}" holds ${lib.itemKind} items, but no kind ${lib.itemKind} exists on this pod. Fix itemKind on its library role (synap_list_profiles lists the kinds).`,
    };
  }
  const secret = new Set(
    schema
      ? [...schema.fields.entries()]
          .filter(([, t]) => t.has("secret"))
          .map(([s]) => s)
      : []
  );

  let filterWhere: SQL | null = null;
  if (input.filters && input.filters.length > 0) {
    const slugs = filteredPropertySlugs(input.filters);
    if (slugs.length > 0) {
      if (!lib.itemKind || !schema) {
        return {
          error: `"${lib.title}" declares no item kind (its library role has no itemKind), so its items have no fields to filter on. Search it by words, or set itemKind on its library role.`,
        };
      }
      const valid = validFieldsOf(lib, schema);
      const unknown = slugs.filter(
        (s) => !schema.fields.has(s) || schema.fields.get(s)!.has("secret")
      );
      if (unknown.length > 0) {
        return {
          error: `Unknown field${unknown.length > 1 ? "s" : ""} ${unknown.map((s) => `"${s}"`).join(", ")} on ${lib.itemKind}, the item kind of "${lib.title}". Filter on one of: ${valid.join(", ")}.`,
          validFields: valid,
        };
      }
    }
    try {
      filterWhere = await entityListFiltersWhere({
        filters: input.filters,
        profileSlug: lib.itemKind ?? undefined,
        kindProfileIds: schema?.profileIds,
        workspaceId: null,
      });
    } catch (err) {
      return {
        error: err instanceof Error ? err.message : "Invalid filter",
      };
    }
  }

  const candidates = await db
    .select({
      id: entities.id,
      title: entities.title,
      type: entities.type,
      preview: entities.preview,
      properties: entities.properties,
    })
    .from(entities)
    .where(
      and(
        readableItemWhere(input.userId),
        libraryItemWhere(lib.id),
        lib.itemKind ? inArray(entities.type, [lib.itemKind]) : undefined,
        filterWhere ?? undefined
      )
    )
    .orderBy(desc(entities.updatedAt), desc(entities.id))
    .limit(LIBRARY_CANDIDATE_CAP + 1);
  const capped = candidates.length > LIBRARY_CANDIDATE_CAP;
  const items = capped
    ? candidates.slice(0, LIBRARY_CANDIDATE_CAP)
    : candidates;

  const valuesOf = (props: unknown): Record<string, unknown> => {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries((props ?? {}) as object)) {
      if (secret.has(k) || v === null || v === undefined || v === "") continue;
      out[k] = cutValue(v);
    }
    return out;
  };
  const byId = new Map(items.map((i) => [i.id, i]));
  const filtered = input.filters && input.filters.length > 0;
  const toRow = (
    id: string,
    score: number,
    why: string[]
  ): LibraryResultRow => {
    const i = byId.get(id)!;
    return {
      key: id,
      itemId: id,
      title: i.title?.trim() || "Untitled",
      kind: i.type,
      values: valuesOf(i.properties),
      why: filtered ? [...why, "filters"] : why,
      score: Math.round(score * 10_000) / 10_000,
      library: lib.id,
      location: { open: openLink(id) },
      ...(lib.licence ? { licence: lib.licence } : {}),
    };
  };

  if (!input.query) {
    return {
      rows: items
        .slice(0, input.limit)
        .map((i) => toRow(i.id, 0, filtered ? [] : ["newest"])),
      matched: items.length,
      capped,
    };
  }
  if (items.length === 0) {
    return { rows: [], matched: 0, capped, meaning: "searched" };
  }

  // Leg 1: words, over title, preview and values (the one lexical ranker).
  const lexical = rankByTerms(
    input.query,
    items,
    (i) => ({
      primary: i.title ?? "",
      secondary: valueWords(valuesOf(i.properties)),
      tertiary: i.preview,
    }),
    { primary: "title", secondary: "values", tertiary: "preview" }
  );
  const wordsOf = new Map(lexical.map((r) => [r.item.id, r.match.terms]));

  // Leg 2: the pod's text + meaning recall, constrained to these items.
  let recalled: string[] = [];
  let meaning: "searched" | "unavailable" = "unavailable";
  try {
    const r = await hybrid({
      query: input.query,
      userId: input.userId,
      projectIds: new Set(items.map((i) => i.id)),
      limit: Math.max(input.limit * 3, 30),
    });
    recalled = r.ids.filter((id) => byId.has(id));
    meaning = r.usedVector ? "searched" : "unavailable";
  } catch (err) {
    console.error("[search_library] text + meaning recall failed:", err);
  }
  const recalledSet = new Set(recalled);

  const fused = fuse([lexical.map((r) => r.item.id), recalled], input.limit);
  const scoreOf = (id: string) => {
    const a = lexical.findIndex((r) => r.item.id === id);
    const b = recalled.indexOf(id);
    return (a >= 0 ? 1 / (60 + a + 1) : 0) + (b >= 0 ? 1 / (60 + b + 1) : 0);
  };
  return {
    rows: fused.map((id) => {
      const words = wordsOf.get(id) ?? [];
      const why = [
        ...(words.length ? [`words: ${words.join(", ")}`] : []),
        ...(recalledSet.has(id) && meaning === "searched" ? ["meaning"] : []),
        ...(recalledSet.has(id) && meaning !== "searched" ? ["text"] : []),
      ];
      return toRow(id, scoreOf(id), why);
    }),
    matched: items.length,
    capped,
    meaning,
  };
}

/** The Personal library through the ask library lane. */
async function searchPersonalLibrary(
  userId: string,
  query: string | null,
  filters: unknown,
  limit: number
): Promise<SearchLibraryResult> {
  if (filters !== undefined && filters !== null) {
    return {
      ok: false,
      error: `The ${PERSONAL_LIBRARY_TITLE} (what you kept) takes no filters: search it by words.`,
    };
  }
  if (!query) {
    return {
      ok: false,
      error: `Searching the ${PERSONAL_LIBRARY_TITLE} needs a query (its items are found by their words).`,
    };
  }
  const { searchLibraryForAsk } = await import("../library/ask-lane.js");
  const lane = await searchLibraryForAsk({ userId, query, limit });
  const rows: LibraryResultRow[] = lane.items.map((hit, i) => ({
    key: hit.id,
    title: hit.title,
    kind: "kept",
    values: {
      readStatus: hit.readStatus,
      keptAt: hit.keptAt,
      ...(hit.archived ? { archived: true } : {}),
    },
    why: hit.snippet ? [`${hit.snippetFrom ?? "text"}: ${hit.snippet}`] : [],
    score: Math.round((1 / (60 + i + 1)) * 10_000) / 10_000,
    library: PERSONAL_LIBRARY_ID,
    location: hit.sourceUrl ? { url: hit.sourceUrl } : {},
  }));
  return {
    ok: true,
    libraries: [
      {
        id: PERSONAL_LIBRARY_ID,
        title: PERSONAL_LIBRARY_TITLE,
        itemKind: null,
        storage: "pod",
        searched: true,
      },
    ],
    rows,
    count: rows.length,
    ...(lane.readTextSearch === "down"
      ? {
          note: "The index of what was read could not be asked: an item found only by its read text may be missing.",
        }
      : {}),
  };
}

/**
 * Search a library (or every library of a kind). Never throws for a caller
 * mistake: it answers `{ ok: false, error }` with what to do instead.
 */
export async function searchLibrary(
  input: SearchLibraryInput,
  deps: { hybrid?: Hybrid } = {}
): Promise<SearchLibraryResult> {
  const limit = clampLimit(input.limit);
  const query =
    typeof input.query === "string" && input.query.trim() !== ""
      ? input.query.trim()
      : null;
  const libraryArg =
    typeof input.library === "string" && input.library.trim() !== ""
      ? input.library.trim()
      : null;
  const kindArg =
    typeof input.kind === "string" && input.kind.trim() !== ""
      ? input.kind.trim()
      : null;

  if (libraryArg && libraryArg.toLowerCase() === PERSONAL_LIBRARY_ID) {
    return searchPersonalLibrary(input.userId, query, input.filters, limit);
  }
  if (!libraryArg && !kindArg) {
    return {
      ok: false,
      error:
        'Name a library (its id from synap_find with catalogs ["libraries"], or "personal" for what the person kept) or a kind (every library of that item kind).',
    };
  }

  let libraries: LibraryRow[];
  if (libraryArg) {
    libraries = await readLibraries({
      userId: input.userId,
      ids: [libraryArg],
    });
    if (libraries.length === 0) {
      return {
        ok: false,
        error: `No library ${libraryArg} that you can read: it is not an entity wearing the library role, or it is not visible to you. List libraries with synap_find({intent, catalogs: ["libraries"]}).`,
      };
    }
  } else {
    libraries = (
      await readLibraries({ userId: input.userId, itemKinds: [kindArg!] })
    ).slice(0, KIND_SEARCH_LIBRARIES_MAX);
    if (libraries.length === 0) {
      return {
        ok: true,
        libraries: [],
        rows: [],
        count: 0,
        note: `No library you can read holds ${kindArg} items. A library is any entity wearing the library role (itemKind: ${kindArg}).`,
      };
    }
  }

  // One parse of the filter grammar, for the kind the search is about.
  const filterKind = libraryArg
    ? (libraries[0]!.itemKind ?? undefined)
    : kindArg!;
  const parsed = parseEntityListFiltersInput(input.filters, filterKind);
  if (!parsed.ok) {
    return {
      ok: false,
      error: filterKind
        ? parsed.error
        : `"${libraries[0]!.title}" declares no item kind (its library role has no itemKind), so its items have no fields to filter on. Search it by words, or set itemKind on its library role.`,
    };
  }

  const hybrid = deps.hybrid ?? defaultHybrid;
  const searched: SearchedLibrary[] = [];
  const perLibrary: LibraryResultRow[][] = [];
  let meaning: "searched" | "unavailable" | undefined;
  const counts = await countLibraryItems(input.userId, libraries);
  for (const lib of libraries) {
    const base = {
      id: lib.id,
      title: lib.title,
      itemKind: lib.itemKind,
      storage: lib.storage,
      itemCount: counts.get(lib.id) ?? null,
    };
    if (lib.storage !== "pod") {
      searched.push({
        ...base,
        searched: false,
        reason: `Its items live on a ${lib.storage}${lib.location ? ` (${lib.location})` : ""}, searched by ${lib.searchVerb ?? lib.engine}. This door searches pod-held libraries today; the search that runs where the files are comes next. Read its card meanwhile: synap_get_entity("${lib.id}").`,
      });
      continue;
    }
    const r = await searchPodLibrary(
      lib,
      { userId: input.userId, query, filters: parsed.filters, limit },
      hybrid
    );
    if ("error" in r) {
      return {
        ok: false,
        error: r.error,
        ...(r.validFields ? { validFields: r.validFields } : {}),
      };
    }
    if (r.meaning === "searched" || (r.meaning && !meaning)) {
      meaning = r.meaning;
    }
    searched.push({
      ...base,
      searched: true,
      matched: r.matched,
      ...(r.capped ? { capped: true } : {}),
    });
    perLibrary.push(r.rows);
  }

  // One library: its own order. Several: RRF across them, one row per item.
  let rows: LibraryResultRow[];
  if (perLibrary.length <= 1) {
    rows = perLibrary[0] ?? [];
  } else {
    const byKey = new Map(perLibrary.flat().map((row) => [row.key, row]));
    rows = fuse(
      perLibrary.map((list) => list.map((row) => row.key)),
      limit
    ).map((key) => byKey.get(key)!);
  }
  return {
    ok: true,
    libraries: searched,
    rows,
    count: rows.length,
    ...(query && meaning ? { meaning } : {}),
  };
}
