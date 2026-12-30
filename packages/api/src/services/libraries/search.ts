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
 *     compiler), checked against the item kind's EFFECTIVE fields in the
 *     library's own space (pod-wide defs plus that space's overlays, the
 *     resolution `get_entity` reads as `effectiveProperties`; the caller's
 *     lens adds its overlays too): a wrong field is refused WITH the fields
 *     it could have named. A QUERY is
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
 *   - COMPUTER storage (P3, founder decision D4): the library's engine is a
 *     capability installed on the computer its `location` names
 *     (`studio-mac:/data/…`), and its READ recipe `library-search` (or the
 *     role's `searchVerb`) searches the files there and prints the rows. It
 *     runs through `computer.run_recipe`'s own gate (`executeCapability`,
 *     `suppressProposal`: a recipe that is not a trusted read is refused,
 *     never filed for review) and is waited for up to 10 s. Past that the
 *     library answers `searched: false` with its `hostJobId`: the same call
 *     with that `hostJobId` reads its rows.
 *   - PROVIDER storage: the role's `searchVerb` (a capability verb) is run the
 *     same way with `{query, limit}`, and its rows are read leniently.
 *   A library that could not be searched is named with `searched: false` and
 *   why, never an empty list that reads as "nothing matched".
 *
 * Every row has ONE shape whatever the library: `key`, `title`, `kind`,
 * `values`, `why` (what matched), `score`, `location` (where the item is: a
 * pod link, a kept URL, or a computer path `studio-mac:/…`, never the bytes),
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
  /** The agent asking (a computer search meets that agent's read rule). */
  agentUserId?: string | null;
  /** The session the search serves (a computer run is filed in it). */
  sessionId?: string | null;
  /** The space the run is asked in (none: pod-wide). */
  workspaceId?: string | null;
  /** A pending computer search's handle (`searched: false` gave it): read its rows. */
  hostJobId?: string;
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
  /**
   * Where the item is: `/open/<id>` for a pod entity, the URL it was kept
   * from, or its path on the computer that holds it (`studio-mac:/data/…`).
   */
  location: { open?: string; url?: string; path?: string };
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
  /**
   * A computer search still running when the wait ended: call again with
   * this `hostJobId` (and the same library) for its rows.
   */
  hostJobId?: string;
  /** A computer search: how long the computer took to take it, and to run it. */
  timing?: { pickupMs: number | null; runMs: number | null };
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
  /**
   * Declared field slug → the lens it was found in (a space id, `null` =
   * pod-wide only): a filter on it is compiled in that lens, where the
   * compiler sees its def.
   */
  lensOf: Map<string, string | null>;
}

/**
 * The lenses a library's fields are resolved in: the library's OWN space
 * first (its items' schema, as `get_entity` resolves `effectiveProperties`
 * for an entity of that space), then the caller's lens (a space the caller is
 * a member of: the MCP adapter drops any other). Neither = pod-wide only.
 */
function libraryFieldLenses(
  libraryWorkspaceId: string | null,
  callerWorkspaceId: string | null | undefined
): (string | null)[] {
  const out: (string | null)[] = [];
  for (const w of [libraryWorkspaceId, callerWorkspaceId ?? null]) {
    if (w && !out.includes(w)) out.push(w);
  }
  return out.length > 0 ? out : [null];
}

/**
 * The item kind's KIND profile rows and effective fields, merged over the
 * lenses: pod-wide defs plus each lens's workspace overlays (Synap report
 * 6a08a7e3: overlays were ignored, so a field added for one space only was
 * refused as unknown).
 */
async function kindSchema(
  itemKind: string,
  lenses: readonly (string | null)[]
): Promise<KindSchema | null> {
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
  const lensOf = new Map<string, string | null>();
  for (const lens of lenses) {
    for (const id of profileIds) {
      for (const prop of await resolver.getEffectiveProperties(id, lens)) {
        const types = fields.get(prop.slug) ?? new Set<string>();
        types.add(prop.valueType);
        fields.set(prop.slug, types);
        if (!lensOf.has(prop.slug)) lensOf.set(prop.slug, lens);
      }
    }
  }
  return { profileIds, fields, lensOf };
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
    /** The caller's lens (a space it is a member of), or none. */
    workspaceId: string | null;
    query: string | null;
    filters: ViewFilter[] | undefined;
    limit: number;
  },
  hybrid: Hybrid
): Promise<PodSearch | { error: string; validFields?: string[] }> {
  const lenses = libraryFieldLenses(lib.workspaceId, input.workspaceId);
  const schema = lib.itemKind ? await kindSchema(lib.itemKind, lenses) : null;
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
    // Each clause is compiled in the lens its field was found in (a core
    // field, or a pod-wide one, in the library's own): one lens may not see
    // an overlay of the other.
    const byLens = new Map<string | null, ViewFilter[]>();
    for (const f of input.filters) {
      const [slug] = filteredPropertySlugs([f]);
      const lens =
        slug !== undefined && schema?.lensOf.has(slug)
          ? schema.lensOf.get(slug)!
          : (lenses[0] ?? null);
      byLens.set(lens, [...(byLens.get(lens) ?? []), f]);
    }
    try {
      const parts: SQL[] = [];
      for (const [lens, group] of byLens) {
        const where = await entityListFiltersWhere({
          filters: group,
          profileSlug: lib.itemKind ?? undefined,
          kindProfileIds: schema?.profileIds,
          workspaceId: lens,
          readerUserId: input.userId,
        });
        if (where) parts.push(where);
      }
      filterWhere = parts.length > 0 ? (and(...parts) ?? null) : null;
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

// ── Libraries held elsewhere: a computer's read recipe, a provider's verb ────

/** The read recipe a computer library is searched by, unless its role names another. */
export const LIBRARY_SEARCH_RECIPE = "library-search";

/** Engines that are the pod's own: a computer library must name a capability instead. */
export const POD_ENGINES: ReadonlySet<string> = new Set(["text", "structured"]);

/** `studio-mac:/data/media-library/sfx` → the computer and the path on it. */
export function computerLocation(
  location: string | null
): { computer: string; path: string } | null {
  const m = /^([^:/\s][^:]*):(\/.*)$/.exec((location ?? "").trim());
  return m ? { computer: m[1]!.trim(), path: m[2]! } : null;
}

/** What one search elsewhere gave back. */
type ElsewhereSearch =
  | {
      searched: true;
      rows: LibraryResultRow[];
      matched?: number;
      note?: string;
      timing?: { pickupMs: number | null; runMs: number | null };
    }
  | { searched: false; reason: string; hostJobId?: string }
  | { refused: string; validFields?: string[] };

/** One recipe or verb run, as the capability door answered it. */
export type ElsewhereRun = (req: {
  userId: string;
  agentUserId: string | null;
  sessionId: string | null;
  workspaceId: string | null;
  verbId: string;
  parameters: Record<string, unknown>;
  reasoning: string;
}) => Promise<
  { kind: "run"; result: unknown } | { kind: "refused"; reason: string }
>;

/**
 * The ONE capability door (`executeCapability`), never a proposal: a search
 * that would need the person's review is refused with why
 * (`suppressProposal`), and it leaves no recall fact (`mirror`).
 */
const defaultElsewhereRun: ElsewhereRun = async (req) => {
  const { executeCapability } =
    await import("../capabilities/execute-capability.js");
  const out = await executeCapability({
    verbId: req.verbId,
    parameters: req.parameters,
    userId: req.userId,
    agentUserId: req.agentUserId,
    workspaceId: req.workspaceId,
    sessionId: req.sessionId,
    reasoning: req.reasoning,
    suppressProposal: true,
    observability: "mirror",
  });
  if (out.kind === "run") return { kind: "run", result: out.result };
  if (out.kind === "deny") return { kind: "refused", reason: out.reason };
  if (out.kind === "error" || out.kind === "not_found")
    return { kind: "refused", reason: out.message };
  return {
    kind: "refused",
    reason: "It would need the person's review, so it was not run.",
  };
};

/** Is this computer library's recipe a READ on the computer it names? Null = yes; else why not. */
export type ComputerReadCheck = (req: {
  userId: string;
  workspaceId: string | null;
  capabilityKey: string;
  recipe: string;
  computer: string;
  values: Record<string, unknown>;
}) => Promise<string | null>;

/**
 * The plan the run will make (`planRecipeRun`), read-only: the tool installed
 * and checked on that computer, the recipe in its APPROVED copy, the values
 * filling it, and the recipe declaring `effect: "read"`. A search door runs
 * reads only, whoever asks: a role pointing `searchVerb` at a write recipe is
 * refused here, never run.
 */
const defaultComputerReadCheck: ComputerReadCheck = async (req) => {
  const [{ planRecipeRun }, { recipeEffect }] = await Promise.all([
    import("../host-jobs/hosted-verbs.js"),
    import("@synap-core/types/capability-manifest"),
  ]);
  const plan = await planRecipeRun({
    userId: req.userId,
    workspaceId: req.workspaceId,
    capabilityKey: req.capabilityKey,
    recipe: req.recipe,
    values: req.values,
    computer: req.computer,
  });
  if (!plan.ok) return plan.error;
  if (recipeEffect(plan.plan.recipe) !== "read")
    return `“${req.recipe}” (${req.capabilityKey}) on ${req.computer} does not declare itself a read (effect: "read"), and a search runs reads only.`;
  return null;
};

function str(v: unknown): string | null {
  return typeof v === "string" && v.trim() !== "" ? v.trim() : null;
}

/**
 * The rows an engine printed, in the one row shape. Lenient on what it
 * reads, strict on what it lets out: a computer row's location is its PATH
 * only (never a URL or bytes, the licence of a computer library forbids it),
 * and the library's own licence wins over a row's.
 */
export function rowsFromEngine(
  lib: LibraryRow,
  raw: unknown[],
  limit: number,
  where: "computer" | "provider"
): LibraryResultRow[] {
  const rows: LibraryResultRow[] = [];
  for (const [i, item] of raw.entries()) {
    if (rows.length >= limit) break;
    if (!item || typeof item !== "object") continue;
    const r = item as Record<string, unknown>;
    const loc =
      r.location && typeof r.location === "object"
        ? (r.location as Record<string, unknown>)
        : {};
    const path = str(loc.path) ?? (where === "computer" ? str(r.path) : null);
    const url = where === "provider" ? (str(loc.url) ?? str(r.url)) : null;
    const key = str(r.key) ?? str(r.id) ?? str(r.sha256) ?? path ?? url ?? null;
    if (!key) continue;
    const valuesRaw =
      r.values && typeof r.values === "object" && !Array.isArray(r.values)
        ? (r.values as Record<string, unknown>)
        : {};
    const values: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(valuesRaw)) {
      if (v === null || v === undefined || v === "") continue;
      values[k] = cutValue(v);
    }
    const score = Number(r.score);
    const licence = lib.licence ?? str(r.licence);
    rows.push({
      key,
      title: str(r.title) ?? str(r.name) ?? "Untitled",
      kind: lib.itemKind ?? str(r.kind) ?? "item",
      values,
      why: Array.isArray(r.why)
        ? r.why.filter((w): w is string => typeof w === "string").slice(0, 10)
        : [],
      score: Number.isFinite(score)
        ? Math.round(score * 10_000) / 10_000
        : Math.round((1 / (60 + i + 1)) * 10_000) / 10_000,
      library: lib.id,
      location: path ? { path } : url ? { url } : {},
      ...(licence ? { licence } : {}),
    });
  }
  return rows;
}

/** A computer engine's printed answer → the search's outcome. */
function computerAnswer(
  lib: LibraryRow,
  output: unknown,
  limit: number,
  timing?: { pickupMs: number | null; runMs: number | null }
): ElsewhereSearch {
  if (!output || typeof output !== "object" || Array.isArray(output)) {
    return {
      searched: false,
      reason:
        typeof output === "string"
          ? `Its engine printed no JSON answer: ${output.slice(0, 200)}`
          : "Its engine printed no answer (the computer's runner may predate read answers: update synap-cli there).",
    };
  }
  const o = output as Record<string, unknown>;
  const error = str(o.error);
  if (error) {
    const validFields = Array.isArray(o.validFields)
      ? o.validFields.filter((f): f is string => typeof f === "string")
      : undefined;
    return validFields
      ? {
          refused: `${error}. Filter "${lib.title}" on one of: ${validFields.join(", ")}.`,
          validFields,
        }
      : { searched: false, reason: `Its engine refused: ${error}` };
  }
  const rows = rowsFromEngine(
    lib,
    Array.isArray(o.rows) ? o.rows : [],
    limit,
    "computer"
  );
  const matched = Number(o.matched);
  return {
    searched: true,
    rows,
    ...(Number.isFinite(matched) ? { matched } : {}),
    ...(str(o.note) ? { note: str(o.note)! } : {}),
    ...(timing ? { timing } : {}),
  };
}

/** A run the capability door answered → the search's outcome. */
async function computerOutcome(
  lib: LibraryRow,
  out: Awaited<ReturnType<ElsewhereRun>>,
  limit: number
): Promise<ElsewhereSearch> {
  if (out.kind === "refused") return { searched: false, reason: out.reason };
  const { isDoneHostVerbResult, isQueuedHostVerbResult } =
    await import("../host-jobs/hosted-verbs.js");
  if (isDoneHostVerbResult(out.result)) {
    return computerAnswer(
      lib,
      out.result.truncated ? String(out.result.output) : out.result.output,
      limit,
      out.result.timing
    );
  }
  if (isQueuedHostVerbResult(out.result)) {
    return {
      searched: false,
      hostJobId: out.result.hostJobId,
      reason: `Still searching on ${out.result.computer.name} after 10 s. Call again with hostJobId "${out.result.hostJobId}" (and this library) for its rows.`,
    };
  }
  return {
    searched: false,
    reason: "Its search answered nothing the door can read.",
  };
}

/** Search ONE computer-held library on its computer, or read a pending search. */
async function searchComputerLibrary(
  lib: LibraryRow,
  input: {
    userId: string;
    agentUserId: string | null;
    sessionId: string | null;
    workspaceId: string | null;
    query: string | null;
    filters: ViewFilter[] | undefined;
    limit: number;
    hostJobId: string | null;
  },
  run: ElsewhereRun,
  check: ComputerReadCheck
): Promise<ElsewhereSearch> {
  const capabilityKey =
    lib.engine && !POD_ENGINES.has(lib.engine) ? lib.engine : null;
  if (!capabilityKey) {
    return {
      searched: false,
      reason: `"${lib.title}" is on a computer but names no engine (its library role's engine is the capability that indexes the files there, e.g. soundlib).`,
    };
  }
  if (input.hostJobId) {
    const { readHostVerbAnswer } = await import("../host-jobs/hosted-verbs.js");
    const answer = await readHostVerbAnswer(input.userId, input.hostJobId);
    const spec = (
      answer && answer.state !== "done" ? answer.job.spec : null
    ) as { capabilityKey?: string } | null;
    if (
      !answer ||
      (answer.state === "done"
        ? answer.result.capabilityKey
        : spec?.capabilityKey) !== capabilityKey
    ) {
      return {
        searched: false,
        reason: `No search ${input.hostJobId} of "${lib.title}" that is yours.`,
      };
    }
    if (answer.state === "done")
      return computerAnswer(
        lib,
        answer.result.truncated
          ? String(answer.result.output)
          : answer.result.output,
        input.limit,
        answer.result.timing
      );
    if (answer.state === "failed")
      return { searched: false, reason: `Its search failed: ${answer.error}` };
    return {
      searched: false,
      hostJobId: input.hostJobId,
      reason: `Still searching. Call again with hostJobId "${input.hostJobId}" in a few seconds.`,
    };
  }
  const where = computerLocation(lib.location);
  if (!where) {
    return {
      searched: false,
      reason: `"${lib.title}" is on a computer, but its location (${lib.location ?? "empty"}) does not say which: write it <computer>:/path (studio-mac:/data/media-library/sfx).`,
    };
  }
  const recipe = lib.searchVerb ?? LIBRARY_SEARCH_RECIPE;
  const values = {
    location: lib.location!,
    query: input.query ?? "",
    // The engine's own field names: `properties.pack` is `pack` there.
    filters: JSON.stringify(
      (input.filters ?? []).map((f) => ({
        ...f,
        field: f.field.replace(/^properties\./, ""),
      }))
    ),
    limit: input.limit,
  };
  const notRead = await check({
    userId: input.userId,
    workspaceId: input.workspaceId,
    capabilityKey,
    recipe,
    computer: where.computer,
    values,
  });
  if (notRead) return { searched: false, reason: notRead };
  const out = await run({
    userId: input.userId,
    agentUserId: input.agentUserId,
    sessionId: input.sessionId,
    workspaceId: input.workspaceId,
    verbId: "computer.run_recipe",
    parameters: {
      capability: capabilityKey,
      recipe,
      computer: where.computer,
      params: values,
    },
    reasoning: `search_library: "${input.query ?? ""}" in ${lib.title}`,
  });
  return computerOutcome(lib, out, input.limit);
}

/** Search ONE provider-held library through its verb (`searchVerb`). */
async function searchProviderLibrary(
  lib: LibraryRow,
  input: {
    userId: string;
    agentUserId: string | null;
    sessionId: string | null;
    workspaceId: string | null;
    query: string | null;
    limit: number;
  },
  run: ElsewhereRun
): Promise<ElsewhereSearch> {
  if (!lib.searchVerb) {
    return {
      searched: false,
      reason: `"${lib.title}" is held by a provider but names no searchVerb (the verb that searches it, from synap_list_capabilities).`,
    };
  }
  if (!input.query) {
    return {
      searched: false,
      reason: `"${lib.title}" is held by a provider: search it by words (query).`,
    };
  }
  const out = await run({
    userId: input.userId,
    agentUserId: input.agentUserId,
    sessionId: input.sessionId,
    workspaceId: input.workspaceId,
    verbId: lib.searchVerb,
    parameters: { query: input.query, limit: input.limit },
    reasoning: `search_library: "${input.query}" in ${lib.title}`,
  });
  if (out.kind === "refused") return { searched: false, reason: out.reason };
  const r = out.result as Record<string, unknown> | unknown[] | null;
  const items = Array.isArray(r)
    ? r
    : r && typeof r === "object"
      ? ((Array.isArray(r.rows)
          ? r.rows
          : Array.isArray(r.results)
            ? r.results
            : Array.isArray(r.items)
              ? r.items
              : null) as unknown[] | null)
      : null;
  if (!items)
    return {
      searched: false,
      reason: `${lib.searchVerb} answered no list of items.`,
    };
  return {
    searched: true,
    rows: rowsFromEngine(lib, items, input.limit, "provider"),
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
  deps: {
    hybrid?: Hybrid;
    /** Runs a computer recipe or a provider verb (default: the capability door). */
    elsewhere?: ElsewhereRun;
    /** Checks a computer library's recipe is a read there (default: its plan). */
    computerRead?: ComputerReadCheck;
  } = {}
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
  const elsewhere = deps.elsewhere ?? defaultElsewhereRun;
  const computerRead = deps.computerRead ?? defaultComputerReadCheck;
  const hostJobId =
    typeof input.hostJobId === "string" && input.hostJobId.trim() !== ""
      ? input.hostJobId.trim()
      : null;
  if (hostJobId && !libraryArg) {
    return {
      ok: false,
      error:
        "A hostJobId reads a pending search of ONE library: name it with library too.",
    };
  }
  const who = {
    userId: input.userId,
    agentUserId: input.agentUserId ?? null,
    sessionId: input.sessionId ?? null,
    workspaceId: input.workspaceId ?? null,
  };
  const notes: string[] = [];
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
      const r =
        lib.storage === "computer"
          ? await searchComputerLibrary(
              lib,
              { ...who, query, filters: parsed.filters, limit, hostJobId },
              elsewhere,
              computerRead
            )
          : await searchProviderLibrary(
              lib,
              { ...who, query, limit },
              elsewhere
            );
      if ("refused" in r) {
        return {
          ok: false,
          error: r.refused,
          ...(r.validFields ? { validFields: r.validFields } : {}),
        };
      }
      if (!r.searched) {
        searched.push({
          ...base,
          searched: false,
          reason: r.reason,
          ...(r.hostJobId ? { hostJobId: r.hostJobId } : {}),
        });
        continue;
      }
      searched.push({
        ...base,
        // What the engine counted beats a count the pod cannot make.
        ...(r.matched !== undefined ? { matched: r.matched } : {}),
        searched: true,
        ...(r.timing ? { timing: r.timing } : {}),
      });
      if (r.note) notes.push(`${lib.title}: ${r.note}`);
      perLibrary.push(r.rows);
      continue;
    }
    if (hostJobId) {
      return {
        ok: false,
        error: `"${lib.title}" is held in the pod: its search answers at once, so it has no hostJobId to read.`,
      };
    }
    const r = await searchPodLibrary(
      lib,
      {
        userId: input.userId,
        workspaceId: input.workspaceId ?? null,
        query,
        filters: parsed.filters,
        limit,
      },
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
    ...(notes.length ? { note: notes.join(" ") } : {}),
  };
}
