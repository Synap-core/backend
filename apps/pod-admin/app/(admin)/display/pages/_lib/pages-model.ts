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

/**
 * A page's source document (reports/markdown-first: "link both ways,
 * document to document"). The pod records the link only in the two bodies:
 * the HTML names its source as `/open/<markdownDocumentId>`, and the
 * Markdown carries `HTML view: /open/<htmlDocumentId>`. There is no relation
 * or field for it, so the page's source is a document the page links AND
 * that links the page back; a one-way link is not a source.
 */

/** The most linked documents read to find the source (one read each). */
export const SOURCE_CANDIDATES_MAX = 6;

const OPEN_LINK =
  /\/open\/(?:document\/)?([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/gi;

/** The ids a body links as `/open/<id>` or `/open/document/<id>`, in order. */
export function openLinkIds(content: string): string[] {
  const out: string[] = [];
  for (const m of content.matchAll(OPEN_LINK)) {
    const id = m[1]!.toLowerCase();
    if (!out.includes(id)) out.push(id);
  }
  return out;
}

/**
 * The documents a page links that may be its source (never itself), at most
 * `max`; `more` says the page links more than were taken, so "none" cannot
 * be said.
 */
export function sourceCandidates(
  html: string,
  pageId: string,
  max: number = SOURCE_CANDIDATES_MAX
): { ids: string[]; more: boolean } {
  const self = pageId.toLowerCase();
  const all = openLinkIds(html).filter((id) => id !== self);
  return { ids: all.slice(0, max), more: all.length > max };
}

/** One candidate's read: its body when it is a document the viewer can read. */
export type SourceCandidateRead =
  | { id: string; state: "loading" }
  | { id: string; state: "failed" }
  /** Not a document (a session, a record): not a source. */
  | { id: string; state: "absent" }
  /** A document the viewer may not read: it may be the source. */
  | { id: string; state: "hidden" }
  | { id: string; state: "ok"; title: string | null; content: string };

export type SourceDocument =
  | { state: "loading" }
  | { state: "failed" }
  | { state: "found"; id: string; title: string | null }
  /** Not found among what could be checked: hidden ones, or more links. */
  | { state: "unknown"; why: "hidden" | "more" }
  | { state: "none" };

/**
 * The page's source, PURE: the first linked document whose body links the
 * page back. While a candidate is read it is loading; a candidate whose read
 * failed (not a "not found") makes the answer failed, never "none"; a linked
 * document the viewer may not read, or more links than were read, make it
 * unknown, never "none".
 */
export function sourceDocumentOf(
  candidates: readonly SourceCandidateRead[],
  pageId: string,
  { more = false }: { more?: boolean } = {}
): SourceDocument {
  const self = pageId.toLowerCase();
  for (const c of candidates) {
    if (c.state === "ok" && openLinkIds(c.content).includes(self)) {
      return { state: "found", id: c.id, title: c.title };
    }
  }
  if (candidates.some((c) => c.state === "loading"))
    return { state: "loading" };
  if (candidates.some((c) => c.state === "failed")) return { state: "failed" };
  if (candidates.some((c) => c.state === "hidden"))
    return { state: "unknown", why: "hidden" };
  if (more) return { state: "unknown", why: "more" };
  return { state: "none" };
}
