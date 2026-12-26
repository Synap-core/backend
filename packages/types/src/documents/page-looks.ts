/**
 * The looks "Make a page" draws a document in: THE one list. The pod's door
 * (`documents.makePage`) accepts these and its template fill draws them; pod
 * admin's sheet offers them.
 */
export const PAGE_LOOKS = ["page", "slides", "report"] as const;
export type PageLook = (typeof PAGE_LOOKS)[number];

export function isPageLook(value: unknown): value is PageLook {
  return (
    typeof value === "string" &&
    (PAGE_LOOKS as readonly string[]).includes(value)
  );
}
