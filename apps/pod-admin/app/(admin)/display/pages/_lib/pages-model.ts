/**
 * Display › Pages: a row of `documents.adminListPages` → what the row says.
 * Pure, so the words are tested without React.
 */

/** A row of `documents.adminListPages`. */
export interface AdminPageRow {
  id: string;
  title: string | null;
  type: string;
  workspaceId: string | null;
  workspaceName: string | null;
  updatedAt: Date | string | null;
  /** How many objects carry this document as a surface. */
  attachedCount: number;
}

/** The Type filter's values, as the door takes them. */
export type PageTypeFilter = "html" | "document";
/** The Attached filter's values. */
export type AttachedFilter = "yes" | "no";

/** The filters → the door's input fields. */
export function pagesFilterInput(input: {
  type: PageTypeFilter | null;
  attached: AttachedFilter | null;
}): { type?: PageTypeFilter; attached?: boolean } {
  return {
    ...(input.type ? { type: input.type } : {}),
    ...(input.attached ? { attached: input.attached === "yes" } : {}),
  };
}

export interface PageRowWords {
  html: string;
  document: string;
  podWide: string;
  attachedTo: (n: number) => string;
  notAttached: string;
  changed: (when: string) => string;
}

/** "HTML artifact · Sales · attached to 2 objects · changed 2h ago". */
export function pageSecondary(
  row: AdminPageRow,
  when: string,
  words: PageRowWords,
  /** A gallery card names the type in its chip, so its line leaves it out. */
  { withType = true }: { withType?: boolean } = {}
): string {
  return [
    withType ? (row.type === "html" ? words.html : words.document) : null,
    row.workspaceName ?? (row.workspaceId ? null : words.podWide),
    row.attachedCount > 0
      ? words.attachedTo(row.attachedCount)
      : words.notAttached,
    words.changed(when),
  ]
    .filter((part): part is string => !!part)
    .join(" · ");
}

export function pageTitle(row: AdminPageRow, untitled: string): string {
  return row.title?.trim() || untitled;
}

/**
 * The words for a page's space, PURE (code review U5): pod-wide only for a
 * page that lives in no space; else the list row's space name, the name
 * from the spaces list, or why it is not known: still reading ("…"), the
 * read failed, or a space the viewer cannot see. Never "pod-wide" for a page
 * that lives in a space.
 */
export function pageSpaceWord(
  workspaceId: string | null,
  known: {
    row: Pick<AdminPageRow, "workspaceId" | "workspaceName"> | null;
    spaces: {
      data?: readonly { id: string; name: string }[];
      isLoading: boolean;
      isError: boolean;
    };
  },
  words: { podWide: string; failed: string; unknown: string }
): string {
  if (workspaceId === null) return words.podWide;
  const { row, spaces } = known;
  if (row?.workspaceId === workspaceId && row.workspaceName) {
    return row.workspaceName;
  }
  const named = (spaces.data ?? []).find((s) => s.id === workspaceId);
  if (named) return named.name;
  if (spaces.isError) return words.failed;
  if (spaces.isLoading) return "…";
  return words.unknown;
}
