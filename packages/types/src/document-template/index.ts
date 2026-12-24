/**
 * `@synap-core/types/document-template`: a template (Markdown with declared
 * fields and the named blocks `:::rows`, `:::totals`, `:::clause`) and a
 * record's data, rendered to an ordinary Markdown document. Pure,
 * deterministic, no AI and no code. One parser, one validator, one renderer
 * and one statement of the grammar (`DOCUMENT_TEMPLATE_GRAMMAR`), as pod
 * convention c9b490da asks; separate from `../text-template`, which it
 * neither changes nor reuses.
 * Leaf: imports nothing outside this folder.
 * Not here (follow-ups): numbering, locale formatting, the `synap-field`
 * directive, any tool, route or UI.
 */
export { DOCUMENT_TEMPLATE_GRAMMAR } from "./grammar.js";
export { parseDocumentTemplate } from "./parse.js";
export { renderDocumentTemplate } from "./render.js";
export { validateDocumentTemplate } from "./validate.js";
export * from "./types.js";
