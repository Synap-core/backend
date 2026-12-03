/**
 * `@synap-core/types/document-template`: a template (Markdown with declared
 * fields and named blocks) and a record's data, rendered to an ORDINARY
 * Markdown document. Pure, deterministic and code-free, so an estimate or a
 * contract is generated with no AI and no new Markdown directive. The grammar
 * is stated ONCE, in `DOCUMENT_TEMPLATE_GRAMMAR` (`./grammar.ts`); in short:
 *
 *   {path}                         a declared field (dotted path), else literal
 *   :::rows{from="items"} … :::    a Markdown table; its LAST row is the row
 *                                  template ({row.<column>}, {row.amount})
 *   :::totals{from="items" vat_bp="vat_rate"} … :::
 *                                  {totals.subtotal|vat|total}
 *   :::clause{when="p"} / {when="p=v"} / {unless="…"} … :::
 *                                  include the body or not; clauses nest
 *
 * ONE of each, as pod convention c9b490da asks of every template grammar:
 * - parser: `parseDocumentTemplate` (`./parse.ts`), read by the validator and
 *   the renderer alike;
 * - validator: `validateDocumentTemplate` (`./validate.ts`), problems with
 *   their lines, as codes (no words); a render runs it first;
 * - statement of the grammar: `DOCUMENT_TEMPLATE_GRAMMAR`;
 * - miss policy (`./render.ts`): a required value missing (or any value of the
 *   wrong shape) blocks the render, naming every one; an optional one renders
 *   "" and is recorded with path and line; an undeclared `{name}` stays as
 *   written and is recorded; nothing is substituted silently.
 *
 * It is a SEPARATE grammar from the snippet grammar of `../text-template`
 * ("no logic, there never will be"), which it neither changes nor reuses; it
 * follows the same ideas: one pass (a value containing `{x}` is never
 * filled), declared names only, a required miss blocks.
 *
 * The computation (`./arithmetic.ts`) is the only one: amount = quantity x
 * unit_price, subtotal, VAT in basis points, total; integer minor units in
 * BigInt, rounding half up (away from zero).
 *
 * IMPORTS: nothing outside this folder. `@synap-core/types/value-format` (the
 * one door for how a value reads) is not used: it pulls `../i18n` and
 * `../dates`, and its date form depends on the clock and the host time zone
 * (`formatAbsoluteDate` drops this year's year), which a generated contract
 * must not.
 *
 * DELIBERATE GAPS (follow-ups, not oversights):
 * - numbering (E-2026-014) needs a stored sequence: it is a field the caller
 *   supplies;
 * - dates are written `YYYY-MM-DD` and money as a plain decimal with the
 *   currency code (`13060.00 EUR`), not in a locale's form: a deterministic
 *   locale form through value-format (with an explicit locale and no clock)
 *   is the follow-up;
 * - no inline `synap-field` Markdown directive, layout, issue/lock or export.
 *
 * This module writes no words of Synap's own: column headers and prose are
 * the template author's.
 */
export { DOCUMENT_TEMPLATE_GRAMMAR } from "./grammar.js";
export { parseDocumentTemplate } from "./parse.js";
export { renderDocumentTemplate } from "./render.js";
export { validateDocumentTemplate } from "./validate.js";
export * from "./types.js";
