/**
 * Data › Documents, its rules as pure functions so they run in a test: the
 * filters a link may open it on, the one read it asks (`documents.list`, an
 * infinite list), where its next page starts, and which state it is in.
 *
 * A failed read is never an empty list: `failed` draws the error with
 * Retry, a refresh that fails while rows are shown keeps them (`partial`),
 * and "Load more" that fails keeps the rows and says so (`moreFailed`). A
 * change of filters starts a new list: its rows are never the old filters'
 * (no placeholder), so it is `loading`, then answered or `failed`.
 */
import type { AppRouter } from "@synap-core/api-types";
import type { inferRouterInputs } from "@trpc/server";

/** Rows per page. */
export const DOCUMENTS_LIMIT = 25;

/** The address's names of the two filters (`FilterChip` `param`). */
export const SPACE_PARAM = "space";
export const TYPE_PARAM = "type";

/**
 * The formats the Type chip offers: text documents and HTML. The other
 * formats a document may have (plain text, code, PDF, Word) still list
 * under "All types".
 */
export const DOCUMENT_TYPE_FILTERS = ["markdown", "html"] as const;
export type DocumentTypeFilter = (typeof DOCUMENT_TYPE_FILTERS)[number];

export interface DocumentsFilters {
  /** Words in the title, already debounced and trimmed. */
  search: string;
  /** A space id, or null for every space. */
  space: string | null;
  type: DocumentTypeFilter | null;
}

const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * The filters a link may open the list on: `?space=<id>` (a space's own
 * sidebar, `spaceFilter` in the nav) and `?type=`. Anything else is ignored
 * and the list opens unfiltered: the read takes only a uuid.
 */
export function documentsFiltersFrom(
  params: Pick<URLSearchParams, "get"> | null
): Pick<DocumentsFilters, "space" | "type"> {
  const space = params?.get(SPACE_PARAM) ?? "";
  const type = params?.get(TYPE_PARAM) ?? "";
  return {
    space: UUID.test(space) ? space : null,
    type: (DOCUMENT_TYPE_FILTERS as readonly string[]).includes(type)
      ? (type as DocumentTypeFilter)
      : null,
  };
}

/** Whether any filter narrows the list (the "no match" state, Clear filters). */
export function hasDocumentsFilters(filters: DocumentsFilters): boolean {
  return (
    filters.search !== "" || filters.space !== null || filters.type !== null
  );
}

type ListInput = inferRouterInputs<AppRouter>["documents"]["list"];

/**
 * The one read of the page: `documents.list` with the filters set and the
 * count, which the door reads on the first page only. The page's offset is
 * the infinite list's cursor (`nextDocumentsCursor`), never part of it.
 */
export function documentsListInput(
  filters: DocumentsFilters
): Omit<ListInput, "cursor" | "offset"> {
  return {
    limit: DOCUMENTS_LIMIT,
    withTotal: true,
    ...(filters.search ? { search: filters.search } : {}),
    ...(filters.space ? { workspaceId: filters.space } : {}),
    ...(filters.type ? { type: filters.type } : {}),
  };
}

/** Where the next page starts, from the last page's `pagination`; none at the end. */
export function nextDocumentsCursor(last: {
  pagination: { hasMore: boolean; offset: number; limit: number };
}): number | undefined {
  const p = last.pagination;
  return p.hasMore ? p.offset + p.limit : undefined;
}

export type DocumentsListState =
  | "loading"
  | "failed"
  | "partial"
  | "moreFailed"
  | "noMatch"
  | "empty"
  | "rows";

/**
 * Which state the list draws. `hasData` = this list (these filters) was
 * answered at least once; `isError` = its latest read failed;
 * `nextPageFailed` = that read was "Load more".
 */
export function documentsListState(input: {
  isError: boolean;
  hasData: boolean;
  nextPageFailed: boolean;
  rowCount: number;
  filtered: boolean;
}): DocumentsListState {
  if (!input.hasData) return input.isError ? "failed" : "loading";
  if (input.isError) return input.nextPageFailed ? "moreFailed" : "partial";
  if (input.rowCount === 0) return input.filtered ? "noMatch" : "empty";
  return "rows";
}

/** The spaces read, as the row needs it. */
export type SpacesRead =
  | { state: "loading" }
  | { state: "failed" }
  | { state: "ready"; names: ReadonlyMap<string, string> };

/**
 * Where a document lives, in words: its space's name, "Pod-wide" for none,
 * and, when the name is not known, why (the spaces read failed, or the
 * space is one this person does not belong to). Never a raw id.
 */
export function documentSpaceWord(
  workspaceId: string | null,
  spaces: SpacesRead,
  words: { podWide: string; unknown: string; failed: string }
): string | null {
  if (!workspaceId) return words.podWide;
  if (spaces.state === "loading") return null;
  if (spaces.state === "failed") return words.failed;
  return spaces.names.get(workspaceId) ?? words.unknown;
}
