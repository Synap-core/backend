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
 * Does this web page run anything: a script of its own, or an `on…` handler?
 * Pod admin's page runs it, sandboxed; a showcase site draws it still, and a
 * PDF is made before it runs. Read loosely: a page that only looks like it runs
 * something is opened where it would. It is anybody's HTML, up to 2 MB: each tag
 * is read once, never the rest of the page from every `<`.
 */
export function pageRunsScripts(html: string): boolean {
  return (
    /<script[\s/>]/i.test(html) || /<[a-z][^<>]*\son[a-z]+\s*=/i.test(html)
  );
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
