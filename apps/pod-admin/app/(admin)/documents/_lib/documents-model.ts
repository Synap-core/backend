/**
 * Data › Documents, its rules as pure functions so they run in a test: the
 * filters a link may open it on, the one read it asks (`documents.list`),
 * which state the list is in, and the words of a row.
 *
 * A failed read is never an empty list: `failed` draws the error with Retry,
 * and a refresh that fails while rows are shown keeps them (`partial`).
 */

/** Rows per page. */
export const DOCUMENTS_LIMIT = 25;

/** The address's names of the two filters (`FilterChip` `param`). */
export const SPACE_PARAM = "space";
export const TYPE_PARAM = "type";

/**
 * The formats the Type chip offers: text documents and web pages (HTML).
 * The other formats a document may have (plain text, code, PDF, Word)
 * still list under "All types".
 */
export const DOCUMENT_TYPE_FILTERS = ["markdown", "html"] as const;
export type DocumentTypeFilter = (typeof DOCUMENT_TYPE_FILTERS)[number];

/** Every format `documents.type` holds, each with its word in the catalog. */
const DOCUMENT_TYPES = [
  "markdown",
  "text",
  "code",
  "html",
  "pdf",
  "docx",
] as const;
export type DocumentTypeKey =
  | `type.${(typeof DOCUMENT_TYPES)[number]}`
  | "type.other";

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
  return filters.search !== "" || filters.space !== null || filters.type !== null;
}

/** The one read of the page: `documents.list`, with its count. */
export function documentsListInput(
  filters: DocumentsFilters,
  offset: number
): {
  limit: number;
  offset: number;
  withTotal: true;
  search?: string;
  workspaceId?: string;
  type?: DocumentTypeFilter;
} {
  return {
    limit: DOCUMENTS_LIMIT,
    offset,
    withTotal: true,
    ...(filters.search ? { search: filters.search } : {}),
    ...(filters.space ? { workspaceId: filters.space } : {}),
    ...(filters.type ? { type: filters.type } : {}),
  };
}

export type DocumentsListState =
  | "loading"
  | "failed"
  | "partial"
  | "noMatch"
  | "empty"
  | "rows";

/**
 * Which state the list draws. `hasData` = the pod answered this list at
 * least once (its rows are on screen); `isError` = its latest read failed.
 */
export function documentsListState(input: {
  isLoading: boolean;
  isError: boolean;
  hasData: boolean;
  rowCount: number;
  filtered: boolean;
}): DocumentsListState {
  if (!input.hasData) {
    if (input.isError) return "failed";
    return "loading";
  }
  if (input.isError) return "partial";
  if (input.rowCount === 0) return input.filtered ? "noMatch" : "empty";
  return "rows";
}

/** The catalog key of a document's format. */
export function documentTypeKey(type: string): DocumentTypeKey {
  return (DOCUMENT_TYPES as readonly string[]).includes(type)
    ? (`type.${type}` as DocumentTypeKey)
    : "type.other";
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
