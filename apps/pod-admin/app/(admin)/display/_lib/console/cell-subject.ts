/**
 * What a cell is made to draw, read from its `contentKind`
 * (`@synap-core/types/renderables`, `CONTENT_KINDS`). A cell made for a
 * subject (a record, a kind, a view, a document) draws nothing on its own:
 * Display's preview has no subject to give it, so it says "Nothing to show
 * here" (`PreviewState` empty) instead of running it bare, where the
 * renderer stops ("This renderer was opened without anything to show",
 * founder's screenshot, 7 Dec 2026). PURE.
 */

/** What a cell draws, by its content kind; null = no subject. */
export type CellSubject =
  "card" | "detail" | "profile" | "collection" | "document";

/**
 * The subject a cell draws (`contentKind`, `@synap-core/types/renderables`):
 * one record's card or page, a kind's home, a view of many records, a text
 * document. A `widget` (or no kind) draws on its own: null. PURE.
 */
export function cellSubjectOf(contentKind: unknown): CellSubject | null {
  switch (contentKind) {
    case "entity-card":
      return "card";
    case "entity-detail":
      return "detail";
    case "entity-profile":
      return "profile";
    case "collection":
      return "collection";
    case "document":
      return "document";
    default:
      return null;
  }
}
