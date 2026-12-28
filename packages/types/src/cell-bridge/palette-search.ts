/**
 * `palette.search` (frame contract 51, search plan f3ddf5ae, phase 1): ONE
 * read per keystroke for the command palette and Home. The pod runs the
 * index and the database finds in parallel, scores every hit on one 0..1
 * scale, re-checks each through the database floor, and answers:
 *  - `kinds`: the kind rows the words name ("Findings" opens the kind's page),
 *    a NAMED kind with how many of its records match (`count`);
 *  - `rows`: things, best first, each with one score and its kind;
 *  - `top`: the best row when it is good enough to pin above the sections;
 *  - `nothingMatched`: no row passed the score floor AND every source read
 *    (a failed engine is never an empty answer);
 *  - `sources`: each source's state;
 *  - `understood`: what the pod read in the words (the search grammar); a
 *    pod that reads the grammar (plan "one input, next" 336c184e, lane C2)
 *    also names the `status:` / `tag:` filters, the quoted phrases and the
 *    `-` exclusions it applied.
 */

/** A row scoring under this is not an answer (it is dropped, never shown). */
export const PALETTE_SCORE_FLOOR = 0.3;
/** The best row is pinned as `top` only from this score up. */
export const PALETTE_TOP_FLOOR = 0.5;
/** The score of every row of a browse ("whiteboards": a kind or type, no words). */
export const PALETTE_BROWSE_SCORE = 0.6;
/**
 * The score from which a row counts as a NAME match (founder, 28 Dec 2026,
 * decision 1e35edc4). `rowScore` is `0.8 * max(title, 0.6 * snippet) + 0.2 *
 * signal`: a row found only through its snippet or description scores at most
 * 0.8 * 0.6 + 0.2 = 0.68, and a full title match at least 0.8 (signal 0). 0.7
 * sits between the two bounds. A test in `score.test.ts` pins both bounds, so
 * a change of the weights cannot move a row across the line unseen.
 */
export const PALETTE_NAME_MATCH_FLOOR = 0.7;
/**
 * Bigger objects first, among the same kind of match (founder, 26 Dec 2026,
 * amended 28 Dec 2026 by decision 1e35edc4: a name match comes before a
 * description match, whatever the kind): rows are ordered by the NAME-MATCH
 * band, then by the TIER of their kind, then by score. Inside a band a project
 * comes before a space, a space before a goal, a goal before everything else
 * (playbooks, entities, documents, sessions, views... share the last tier and
 * keep their score order). ONE table: the pod sorts by it, and a surface that
 * draws more than the pod's order reads the same table, never its own.
 */
export const PALETTE_KIND_TIERS: Readonly<Record<string, number>> = {
  project: 0,
  space: 1,
  goal: 2,
};
/** The tier of every kind the table does not name. */
export const PALETTE_REST_TIER = 3;

/** A row's tier (0 = biggest): lower comes first. */
export function paletteRowTier(row: Pick<PaletteRow, "kind">): number {
  return PALETTE_KIND_TIERS[row.kind] ?? PALETTE_REST_TIER;
}

/** 0 for a name match (score from the floor up), 1 for anything weaker. */
function paletteNameBand(row: Pick<PaletteRow, "score">): number {
  return row.score >= PALETTE_NAME_MATCH_FLOOR ? 0 : 1;
}

/**
 * `Array.sort` order: name matches first, then bigger objects first, then best
 * score first. The best name match leads; the kind order breaks ties between
 * name matches.
 */
export function comparePaletteRows(
  a: Pick<PaletteRow, "kind" | "score">,
  b: Pick<PaletteRow, "kind" | "score">
): number {
  return (
    paletteNameBand(a) - paletteNameBand(b) ||
    paletteRowTier(a) - paletteRowTier(b) ||
    b.score - a.score
  );
}

export const PALETTE_DEFAULT_LIMIT = 20;
export const PALETTE_MAX_LIMIT = 50;

/** `counts`: the named kinds' match counts, listed only when a kind is named. */
export const PALETTE_SOURCES = ["index", "find", "kinds", "counts"] as const;
export type PaletteSourceName = (typeof PALETTE_SOURCES)[number];

/** `ok` read; `partial` some of its parts failed; `failed`; `skipped` not asked. */
export const PALETTE_SOURCE_STATES = [
  "ok",
  "partial",
  "failed",
  "skipped",
] as const;
export type PaletteSourceState = (typeof PALETTE_SOURCE_STATES)[number];

export interface PaletteSourceStatus {
  source: PaletteSourceName;
  state: PaletteSourceState;
  /** Why it failed (short, never a stack); absent when it did not. */
  error?: string;
}

export interface PaletteKindRow {
  slug: string;
  name: string;
  /** 1 = a word named it, 0.8 = the typed word starts its name. */
  score: number;
  /**
   * How many records of a NAMED kind match the search, among those the caller
   * may read in the lens. ABSENT when not counted (not a named kind, too many
   * matches, a failed read: see the `counts` source), never 0 standing in.
   */
  count?: number;
}

export interface PaletteRow {
  id: string;
  /** entity | document | view | channel | skill | rule | automation | session | goal | project (| space, tier 1, once spaces are searched) */
  kind: string;
  title: string;
  /** A record's kind slug. */
  profileSlug: string | null;
  /** A view's type. */
  viewType: string | null;
  workspaceId: string | null;
  snippet: string | null;
  /** 0..1, one scale for every source. */
  score: number;
  from: "index" | "find";
}

/** The `status:` and `tag:` values a query named (the search grammar's filters). */
export interface PaletteFilters {
  status: string[];
  tags: string[];
}

/**
 * What the pod read in the words (the search grammar, `parseSearchQuery`).
 * A pod that reads the grammar (lane C2) also carries the filters, phrases
 * and excluded words it applied. They are optional and ABSENT in an answer
 * from an older pod (which read none of them, and searched those tokens as
 * plain words), never an empty list standing in for "not read": a frame
 * tells the two pods apart by their presence.
 */
export interface PaletteUnderstood {
  /** The kinds and view types taken out of the search. */
  kinds: string[];
  viewTypes: string[];
  /** The plain words searched. */
  rest: string;
  /** `status:` / `tag:` values, narrowing the index inside its query. */
  filters?: PaletteFilters;
  /** `-status:` / `-tag:` values, left out inside the index query. */
  excludeFilters?: PaletteFilters;
  /** Quoted phrases, searched as phrases. */
  phrases?: string[];
  /** `-word` and `-"phrase"`: hits carrying them are left out. */
  exclude?: string[];
}

export interface PaletteSearchAnswer {
  kinds: PaletteKindRow[];
  rows: PaletteRow[];
  top: PaletteRow | null;
  nothingMatched: boolean;
  sources: PaletteSourceStatus[];
  understood: PaletteUnderstood;
}

function record(v: unknown): Record<string, unknown> {
  return v && typeof v === "object" ? (v as Record<string, unknown>) : {};
}
function text(v: unknown, max: number): string | null {
  return typeof v === "string" && v.length > 0 ? v.slice(0, max) : null;
}
function list(answer: unknown, key: string): unknown[] {
  const v = record(answer)[key];
  if (!Array.isArray(v))
    throw new Error("The palette search could not be read.");
  return v;
}
function score(v: unknown): number {
  return typeof v === "number" && Number.isFinite(v)
    ? Math.min(1, Math.max(0, Math.round(v * 100) / 100))
    : 0;
}

function rowOf(v: unknown): PaletteRow | null {
  const r = record(v);
  if (typeof r.id !== "string" || typeof r.kind !== "string") return null;
  return {
    id: r.id,
    kind: r.kind.slice(0, 32),
    title: text(r.title, 200) ?? "",
    profileSlug: text(r.profileSlug, 120),
    viewType: text(r.viewType, 64),
    workspaceId: text(r.workspaceId, 64),
    snippet: text(r.snippet, 240),
    score: score(r.score),
    from: r.from === "find" ? "find" : "index",
  };
}

/**
 * The lean `palette.search` answer for a frame: rows and kinds trimmed to
 * their fields and held to the door's cap. An answer with no `rows` or no
 * `sources` was not a search: it throws (a failed read is never "nothing
 * matched").
 */
export function paletteSearchAnswer(answer: unknown): PaletteSearchAnswer {
  const rows = list(answer, "rows")
    .map(rowOf)
    .filter((r): r is PaletteRow => r !== null)
    .slice(0, PALETTE_MAX_LIMIT);
  const kinds = list(answer, "kinds")
    .map(record)
    .filter((k) => typeof k.slug === "string")
    .slice(0, 8)
    .map((k) => ({
      slug: String(k.slug).slice(0, 120),
      name: text(k.name, 120) ?? String(k.slug),
      score: score(k.score),
      ...(Number.isInteger(k.count) && (k.count as number) >= 0
        ? { count: k.count as number }
        : {}),
    }));
  const sources = list(answer, "sources")
    .map(record)
    .filter(
      (s) =>
        (PALETTE_SOURCES as readonly unknown[]).includes(s.source) &&
        (PALETTE_SOURCE_STATES as readonly unknown[]).includes(s.state)
    )
    .map((s) => ({
      source: s.source as PaletteSourceName,
      state: s.state as PaletteSourceState,
      ...(text(s.error, 200) ? { error: text(s.error, 200)! } : {}),
    }));
  const understood = record(record(answer).understood);
  const strings = (v: unknown) =>
    Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
  // The grammar's parts: kept only when the pod sent them (absent = not read).
  const filtersOf = (v: unknown): PaletteFilters | undefined =>
    v && typeof v === "object"
      ? { status: strings(record(v).status), tags: strings(record(v).tags) }
      : undefined;
  const filters = filtersOf(understood.filters);
  const excludeFilters = filtersOf(understood.excludeFilters);
  return {
    kinds,
    rows,
    top: rowOf(record(answer).top),
    nothingMatched: record(answer).nothingMatched === true,
    sources,
    understood: {
      kinds: strings(understood.kinds),
      viewTypes: strings(understood.viewTypes),
      rest: text(understood.rest, 500) ?? "",
      ...(filters ? { filters } : {}),
      ...(excludeFilters ? { excludeFilters } : {}),
      ...(Array.isArray(understood.phrases)
        ? { phrases: strings(understood.phrases) }
        : {}),
      ...(Array.isArray(understood.exclude)
        ? { exclude: strings(understood.exclude) }
        : {}),
    },
  };
}
