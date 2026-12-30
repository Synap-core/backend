/**
 * Library DISCOVERY (Libraries design b6ad886c, P1): how an agent learns which
 * libraries exist before it searches one.
 *
 *   - `find` gains a `libraries` catalog (`searchLibrariesCatalog`): every
 *     library the viewer can read, ranked by the query's words like every other
 *     find catalog (`rankByTerms`, its own rarity pool), the Personal library
 *     among them (founder D1). Each row says the item kind, the count, where
 *     the items live and the door that searches it.
 *   - `ask` gains a POINTER (`suggestLibrariesForAsk`), built like its spaces
 *     hint: when a hit IS a library or one of its items, or the question names
 *     a library's item kind or its words, the answer says which library to
 *     search and with which door. `ask` never searches inside the libraries
 *     (D5): it runs before almost every task, and a library of 10,000 items
 *     would crowd every answer.
 *
 * Both read libraries through the ONE read (`read.ts`), so they list exactly
 * what `synap_search_library` can search.
 */
import {
  and,
  db,
  eq,
  inArray,
  relations,
  LIBRARY_ITEM_RELATION,
  type LibraryStorage,
  liveRelationWhere,
} from "@synap/database";
import {
  queryTerms,
  rankByTerms,
  type TermMatch,
} from "../../utils/term-match.js";
import {
  countLibraryItems,
  readLibraries,
  readPersonalLibrary,
  PERSONAL_LIBRARY_ID,
  SEARCH_LIBRARY_TOOL,
  type LibraryRow,
} from "./read.js";

/** The door a library row names: the tool and the arguments to start with. */
export interface LibraryDoor {
  tool: typeof SEARCH_LIBRARY_TOOL;
  args: { library: string };
}

function doorFor(id: string): LibraryDoor {
  return { tool: SEARCH_LIBRARY_TOOL, args: { library: id } };
}

/** One library the query's words landed on (find's `libraries` catalog). */
export interface FoundLibrary {
  /** The library entity's id, or `"personal"` for the Personal library. */
  id: string;
  title: string;
  /** Present on the Personal library only: the links, files and pages kept. */
  personal?: true;
  itemKind: string | null;
  /** Items the viewer can read (pod), or what the engine declared (elsewhere). */
  itemCount: number | null;
  storage: LibraryStorage;
  location?: string;
  engine: string;
  /** The item fields a search may filter on, when the role names them. */
  filterFields?: string[];
  licence?: string;
  /** One line: what it holds. */
  why: string | null;
  door: LibraryDoor;
  /** `/open/<id>`: the library and its card. Absent on the Personal library. */
  open?: string;
  score: number;
  confidence: number;
  match: TermMatch;
  termCoverage: { hit: number; of: number };
}

/** `matches` and `error` are mutually exclusive: a failed read is `error`. */
export type FindLibraries = { matches: FoundLibrary[] } | { error: string };

/** The words the Personal library answers to, beyond its name. */
const PERSONAL_LIBRARY_WORDS = [
  "personal",
  "kept",
  "keep",
  "saved",
  "links",
  "bookmarks",
  "files",
  "pages",
  "reading list",
];

type Candidate =
  | { personal: false; row: LibraryRow; itemCount: number | null }
  | { personal: true; title: string; itemCount: number };

function kindWords(kind: string | null): string[] {
  return kind ? [kind, kind.replace(/[-_]+/g, " ")] : [];
}

function whyOf(c: Candidate): string {
  if (c.personal) {
    return `What you kept: ${c.itemCount} links, files and pages. Organise it with synap_organize_library.`;
  }
  const what = c.row.itemKind ?? "items";
  const n = c.itemCount === null ? "" : `${c.itemCount} `;
  const where =
    c.row.storage === "pod"
      ? "in the pod"
      : `on a ${c.row.storage}${c.row.location ? ` (${c.row.location})` : ""}`;
  return `${n}${what} ${where}${c.row.preview ? `. ${c.row.preview}` : ""}`;
}

/**
 * The `libraries` catalog of `find`: rank every readable library (and the
 * Personal library) by the query's words. A failed read is `{ error }`, never
 * `matches: []`.
 */
export async function searchLibrariesCatalog(input: {
  query: string;
  userId: string;
  limit: number;
}): Promise<FindLibraries> {
  const terms = queryTerms(input.query);
  if (terms.length === 0) return { matches: [] };
  let candidates: Candidate[];
  try {
    const [rows, personal] = await Promise.all([
      readLibraries({ userId: input.userId }),
      readPersonalLibrary(input.userId),
    ]);
    const counts = await countLibraryItems(input.userId, rows);
    candidates = [
      ...(personal
        ? [
            {
              personal: true as const,
              title: personal.title,
              itemCount: personal.itemCount,
            },
          ]
        : []),
      ...rows.map((row) => ({
        personal: false as const,
        row,
        itemCount: counts.get(row.id) ?? null,
      })),
    ];
  } catch (err) {
    return {
      error:
        err instanceof Error && err.message.length > 0
          ? err.message
          : String(err),
    };
  }
  const ranked = rankByTerms(
    input.query,
    candidates,
    (c) =>
      c.personal
        ? {
            primary: c.title,
            secondary: [...PERSONAL_LIBRARY_WORDS, "library"],
            tertiary: whyOf(c),
          }
        : {
            primary: c.row.title,
            secondary: [
              ...kindWords(c.row.itemKind),
              "library",
              c.row.storage,
              ...c.row.filterFields,
            ],
            tertiary: c.row.preview,
          },
    { primary: "title", secondary: "item kind/fields", tertiary: "card" }
  );
  const best = ranked[0]?.score ?? 0;
  return {
    matches: ranked.slice(0, input.limit).map(({ item: c, score, match }) => {
      const scored = {
        score,
        confidence: best > 0 ? Math.round((score / best) * 100) / 100 : 0,
        match,
        termCoverage: { hit: match.terms.length, of: terms.length },
      };
      if (c.personal) {
        return {
          id: PERSONAL_LIBRARY_ID,
          title: c.title,
          personal: true as const,
          itemKind: null,
          itemCount: c.itemCount,
          storage: "pod" as const,
          engine: "text",
          why: whyOf(c),
          door: doorFor(PERSONAL_LIBRARY_ID),
          ...scored,
        };
      }
      const r = c.row;
      return {
        id: r.id,
        title: r.title,
        itemKind: r.itemKind,
        itemCount: c.itemCount,
        storage: r.storage,
        ...(r.location ? { location: r.location } : {}),
        engine: r.engine,
        ...(r.filterFields.length ? { filterFields: r.filterFields } : {}),
        ...(r.licence ? { licence: r.licence } : {}),
        why: whyOf(c),
        door: doorFor(r.id),
        open: r.open,
        ...scored,
      };
    }),
  };
}

// ── ask's pointer ────────────────────────────────────────────────────────────

/** Libraries an ask pointer names at most. */
export const ASK_LIBRARIES_HINT_LIMIT = 3;

/** Why the pointer names a library. */
export type AskLibraryReason =
  "is_a_match" | "holds_a_match" | "holds_the_kind" | "named_by_the_question";

export interface AskLibraryHint {
  id: string;
  title: string;
  itemKind: string | null;
  itemCount: number | null;
  storage: LibraryStorage;
  reason: AskLibraryReason;
  door: LibraryDoor;
}

/**
 * Libraries worth searching for this question. `matches` (never empty: no
 * library is ABSENT) or `{ status: "unavailable" }` when the read failed.
 */
export type AskLibrariesHint =
  { matches: AskLibraryHint[]; how: string } | { status: "unavailable" };

const ASK_HOW = `Search a library with ${SEARCH_LIBRARY_TOOL}({library, query, filters}); ask does not search inside libraries. Read a library's card (synap_get_entity) for its counts, fields and gaps.`;

/** The semantic hits `ask` hands over (only the id is read). */
export interface AskHit {
  id?: unknown;
}

const REASON_RANK: Record<AskLibraryReason, number> = {
  is_a_match: 0,
  holds_a_match: 1,
  holds_the_kind: 2,
  named_by_the_question: 3,
};

/**
 * `ask`'s pointer to the libraries a question is about. Returns `undefined`
 * when the pod has no library the viewer can read, or none relates to the
 * question (nothing to point at). Never throws: a failed read is
 * `{ status: "unavailable" }`.
 */
export async function suggestLibrariesForAsk(input: {
  userId: string;
  query: string;
  hits: readonly AskHit[];
  kinds: readonly string[];
}): Promise<AskLibrariesHint | undefined> {
  try {
    const libraries = await readLibraries({ userId: input.userId });
    if (libraries.length === 0) return undefined;
    const libIds = new Set(libraries.map((l) => l.id));
    const hitIds = input.hits
      .slice(0, 10)
      .map((h) => h.id)
      .filter((id): id is string => typeof id === "string");
    const reasons = new Map<string, AskLibraryReason>();
    const note = (id: string, reason: AskLibraryReason) => {
      const was = reasons.get(id);
      if (!was || REASON_RANK[reason] < REASON_RANK[was]) {
        reasons.set(id, reason);
      }
    };
    // A hit that IS a library (it wears the role, and the viewer reads it as one).
    for (const id of hitIds) if (libIds.has(id)) note(id, "is_a_match");
    if (hitIds.length > 0) {
      const parents = await db
        .select({ libraryId: relations.targetEntityId })
        .from(relations)
        .where(
          and(
            eq(relations.type, LIBRARY_ITEM_RELATION),
            inArray(relations.sourceEntityId, hitIds),
            inArray(relations.targetEntityId, [...libIds]),
            liveRelationWhere()
          )
        );
      for (const p of parents) {
        if (p.libraryId) note(p.libraryId, "holds_a_match");
      }
    }
    const kinds = new Set(input.kinds.filter(Boolean));
    for (const l of libraries) {
      if (l.itemKind && kinds.has(l.itemKind)) note(l.id, "holds_the_kind");
    }
    for (const r of rankByTerms(input.query, libraries, (l) => ({
      primary: l.title,
      secondary: kindWords(l.itemKind),
    }))) {
      note(r.item.id, "named_by_the_question");
    }
    if (reasons.size === 0) return undefined;
    const picked = libraries
      .filter((l) => reasons.has(l.id))
      .sort(
        (a, b) =>
          REASON_RANK[reasons.get(a.id)!] - REASON_RANK[reasons.get(b.id)!]
      )
      .slice(0, ASK_LIBRARIES_HINT_LIMIT);
    const counts = await countLibraryItems(input.userId, picked);
    return {
      matches: picked.map((l) => ({
        id: l.id,
        title: l.title,
        itemKind: l.itemKind,
        itemCount: counts.get(l.id) ?? null,
        storage: l.storage,
        reason: reasons.get(l.id)!,
        door: doorFor(l.id),
      })),
      how: ASK_HOW,
    };
  } catch (err) {
    console.error("[ask] libraries pointer read failed:", err);
    return { status: "unavailable" };
  }
}
