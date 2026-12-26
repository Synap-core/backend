/**
 * Which documents a PUBLIC COPY page draws: pod admin's `/d/<token>` page
 * shows a copy's text (markdown, through the console's one markdown
 * renderer) and runs a web page in its sandboxed frame; it only names a file
 * (pdf, docx) or a whiteboard. Read by the pod (`sharePageUrl`,
 * `packages/api/src/utils/deep-links.ts`): it hands out pod admin's page as a
 * copy's link only for a body the page draws.
 */
export function isPublicCopyDrawn(type: string | null | undefined): boolean {
  return isPublicCopyText(type) || type === "html";
}

/**
 * Is it a TEXT document? What pod admin's Share popover offers a public copy
 * for (`public-section-model.ts`). A web page is drawn too, but publishing
 * one freezes its live reads onto the public web, which the popover does not
 * say yet: it is published through the doors that do.
 */
export function isPublicCopyText(type: string | null | undefined): boolean {
  return type === "markdown" || type === "text";
}
