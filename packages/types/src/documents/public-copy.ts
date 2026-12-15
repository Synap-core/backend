/**
 * Which documents a PUBLIC COPY page draws: pod admin's `/d/<token>` page
 * shows a copy's text (markdown, through the console's one markdown
 * renderer); it shows a web page, a file (pdf, docx), a whiteboard or code as
 * "can't be shown here". ONE rule, read by both ends:
 *   - the pod (`sharePageUrl`, `packages/api/src/utils/deep-links.ts`): it
 *     hands out pod admin's page as a copy's link only for a body the page
 *     draws;
 *   - pod admin's Share popover (`public-section-model.ts`): it offers a
 *     public copy only for such a document.
 */

/** Does pod admin's public copy page draw a document of this type? */
export function isPublicCopyText(type: string | null | undefined): boolean {
  return type === "markdown" || type === "text";
}
