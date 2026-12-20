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
import { isUuid } from "@synap-core/types/property-render";
import { isSpaceWriteRole } from "@synap-core/types/workspaces";

/** Rows per page. */
export const DOCUMENTS_LIMIT = 25;

/** The address's names of the two filters (`FilterChip` `param`). */
export const SPACE_PARAM = "space";
export const TYPE_PARAM = "type";

/**
 * The two presets of the ONE collection (founder, 19-20 Dec 2026): Documents
 * lists text and files, Pages lists HTML pages. The preset fixes which
 * formats the list reads; the Type chip narrows inside it (Pages has none:
 * every row is one format).
 */
export type DocumentsPreset = "documents" | "pages";

/** The formats each kind of Documents row holds (`documents.type`). */
export const TEXT_FORMATS = ["markdown", "text"] as const;
export const FILE_FORMATS = ["code", "pdf", "docx"] as const;

/**
 * The Type chip's two options on Documents: Text (what you write and read)
 * and File (a PDF, a Word document, a source file). HTML is not among them:
 * it is the Pages list's.
 */
export const DOCUMENT_TYPE_FILTERS = ["text", "file"] as const;
export type DocumentTypeFilter = (typeof DOCUMENT_TYPE_FILTERS)[number];

/** The formats a Type option reads. */
const FORMATS_OF: Record<DocumentTypeFilter, readonly string[]> = {
  text: TEXT_FORMATS,
  file: FILE_FORMATS,
};

export interface DocumentsFilters {
  /** Words in the title, already debounced and trimmed. */
  search: string;
  /** A space id, or null for every space. */
  space: string | null;
  type: DocumentTypeFilter | null;
}

/**
 * The filters a link may open the list on: `?space=<id>` (a space's own
 * sidebar, `spaceFilter` in the nav) and `?type=` (Text or File, Documents
 * only; an old `?type=markdown` link is Text). Anything else is ignored
 * and the list opens unfiltered: the read takes only a uuid.
 */
export function documentsFiltersFrom(
  params: Pick<URLSearchParams, "get"> | null
): Pick<DocumentsFilters, "space" | "type"> {
  const space = params?.get(SPACE_PARAM) ?? "";
  const raw = params?.get(TYPE_PARAM) ?? "";
  const type = raw === "markdown" ? "text" : raw;
  return {
    space: isUuid(space) ? space : null,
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
 * count, which the door reads on the first page only. The next page is the
 * infinite list's cursor (`nextDocumentsCursor`), never part of it.
 */
export function documentsPageQuery(
  filters: DocumentsFilters,
  preset: DocumentsPreset = "documents"
): Omit<ListInput, "cursor" | "offset"> {
  return {
    limit: DOCUMENTS_LIMIT,
    withTotal: true,
    ...(filters.search ? { search: filters.search } : {}),
    ...(filters.space ? { workspaceId: filters.space } : {}),
    ...presetTypes(preset, filters.type),
  };
}

/**
 * What a preset reads: Pages, `type: "html"`; Documents, every format but
 * html (`types`), or the Text or File ones when the chip is set.
 */
export function presetTypes(
  preset: DocumentsPreset,
  chip: DocumentTypeFilter | null
): Pick<ListInput, "type" | "types"> {
  if (preset === "pages") return { type: "html" };
  const formats = chip ? FORMATS_OF[chip] : [...TEXT_FORMATS, ...FILE_FORMATS];
  return { types: [...formats] as NonNullable<ListInput["types"]> };
}

/**
 * The next page's cursor: the last row this page drew, as the door reads it
 * (`<updatedAt ISO>|<id>`, a keyset); none at the end. A row edited between
 * two pages then moves to the top instead of shifting the rest.
 */
export function nextDocumentsCursor(last: {
  pagination: { hasMore: boolean };
  documents: ReadonlyArray<{ id: string; updatedAt: Date | string }>;
}): string | undefined {
  const row = last.documents[last.documents.length - 1];
  if (!last.pagination.hasMore || !row) return undefined;
  return `${new Date(row.updatedAt).toISOString()}|${row.id}`;
}

/** The rows of every page drawn, each once (a key appears once in the list). */
export function distinctById<T extends { id: string }>(
  rows: readonly T[]
): T[] {
  const seen = new Set<string>();
  return rows.filter((r) => (seen.has(r.id) ? false : (seen.add(r.id), true)));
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

/** The spaces read (`workspaces.list`, the person's memberships). */
export type SpacesRead =
  | { state: "loading" }
  | { state: "failed" }
  | {
      state: "ready";
      names: ReadonlyMap<string, string>;
      /** The person's role in each space they are a member of. */
      roles: ReadonlyMap<string, string | null>;
    };

/**
 * Where a document lives, in words: its space's name, "Not in a space" for
 * none (a document outside every space is its owner's), and, when the name
 * is not known, why (the spaces read failed, or the space is one this
 * person does not belong to). Never a raw id.
 */
export function documentSpaceWord(
  workspaceId: string | null,
  spaces: SpacesRead,
  words: { noSpace: string; unknown: string; failed: string }
): string | null {
  if (!workspaceId) return words.noSpace;
  if (spaces.state === "loading") return null;
  if (spaces.state === "failed") return words.failed;
  return spaces.names.get(workspaceId) ?? words.unknown;
}

/**
 * Whether New document may write where it would: outside every space (the
 * person's own), or in the chosen space only when they may write there
 * (`isSpaceWriteRole`: owner, admin, editor). A viewer, a space they only
 * see, or roles not read yet: no button, never one that fails.
 */
export function canCreateDocumentIn(
  space: string | null,
  spaces: SpacesRead
): boolean {
  if (space === null) return true;
  if (spaces.state !== "ready") return false;
  return isSpaceWriteRole(spaces.roles.get(space) ?? null);
}
