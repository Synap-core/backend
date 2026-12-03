/**
 * THE statement of the document-template grammar, for the description of a
 * future AI tool that writes templates (it is not wired into any tool yet:
 * tool texts are pinned by the MCP manifest). The module doc (`./index.ts`)
 * and the code (`./parse.ts`, `./validate.ts`, `./render.ts`) implement
 * exactly this text; `document-template.test.ts` pins the rules it states.
 */
export const DOCUMENT_TEMPLATE_GRAMMAR = `A document template is Markdown with declared fields and three named blocks. It has no formulas, no expressions and no code.

SCHEMA. The template is written against a schema of fields. A field has a name (a dotted path such as client.name or vat_rate: lowercase segments of letters, digits and _, each starting with a letter), a type (string, number, date, boolean, money), required (true or false) and an optional default. A date is written YYYY-MM-DD. A money value is an integer count of minor units (1306000 = 13060.00 EUR); the schema declares the one currency (code, minorDigits). A rows field (type rows) holds a list of rows and declares typed columns, for example items with label (string), quantity (number, at most 3 decimals) and unit_price (money). No field may be named row or totals, or start with row. or totals.; no column may be named amount.

INLINE FIELD. {path} is replaced by the value of the declared field path. A boolean or rows field cannot be written inline. Any other braces, including {path} for an undeclared path and {{...}}, stay exactly as written; an undeclared {path} is recorded as a miss.

ROWS BLOCK. A line :::rows{from="items"} opens it and a line ::: closes it. Its body is one Markdown table and nothing else: a header row, a delimiter row, any fixed rows, and LAST the row template, written once per row with {row.<column>} and {row.amount} (= quantity x unit_price, computed when both columns are declared). {row.*} is valid only in that last row. A rows field with no row gives the table with no body rows, recorded as a miss. Rows blocks contain no other block.

TOTALS BLOCK. A line :::totals{from="items" vat_bp="vat_rate"} opens it and ::: closes it. Inside it, and only there, {totals.subtotal} (the sum of the row amounts), {totals.vat} (subtotal x vat_bp / 10000) and {totals.total} (subtotal + vat) are money. vat_bp names a declared number field holding whole basis points (2000 = 20 %). All arithmetic is in integer minor units; amount and vat round half up (half away from zero). There is no other computation. A totals block contains no other block.

CLAUSE BLOCK. :::clause{when="path"} includes its body when the declared boolean field is true. :::clause{when="path=value"} includes it when the field's value equals the literal (string, number, date or boolean field; not money). :::clause{unless="..."} takes the same two forms and includes the body when the test fails. A condition on an undeclared path is a validation error, never a silent false. Clauses may nest and may hold rows and totals blocks. There is no and, no or, no comparison other than equality.

BLOCK LINES. A line that starts with ::: is always a block line: an opener written exactly :::name{key="value" ...} or a closer ::: alone. An unknown block, an unknown or missing attribute, a closer with no opener and an unclosed block are validation errors.

MISSES. A required field with no value and no default blocks the render, which then names every missing field and writes no text. A supplied value of the wrong type blocks it too; nothing is coerced. An optional field with no value and no default renders as empty text and is recorded with its path and line.

VALUES ARE TEXT. A value is written once and never read as template: a value containing {x} is never filled, and reads {x} in the document. A value is written on one line (line breaks become spaces), and its characters \\ [ ] { } : | are escaped, so it can never open a block, a directive, a [[marker]] or a table cell.

NOT HERE. Numbers such as E-2026-014 are fields the caller supplies; dates and amounts are written plainly (2026-12-03, 13060.00 EUR), not in a locale's form.`;
