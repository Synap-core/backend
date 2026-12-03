/**
 * The shapes of `@synap-core/types/document-template`: the schema a template
 * is written against, the parsed template, and what validation and rendering
 * answer. The grammar itself is stated once, in `./grammar.ts`.
 */

/** The value types a field (or a rows column) may declare. */
export const DOCUMENT_VALUE_TYPES = [
  "string",
  "number",
  "date",
  "boolean",
  "money",
] as const;

export type DocumentValueType = (typeof DOCUMENT_VALUE_TYPES)[number];

/** A scalar field: `{name}` in the template, `name` a dotted path. */
export interface DocumentScalarField {
  name: string;
  type: DocumentValueType;
  required?: boolean;
  /** Used when the data holds no value (absent, null or blank text). */
  default?: string | number | boolean;
}

/** One typed column of a rows field. */
export interface DocumentRowsColumn {
  name: string;
  type: DocumentValueType;
}

/** A list of rows (line items), read by a `:::rows` / `:::totals` block. */
export interface DocumentRowsField {
  name: string;
  type: "rows";
  required?: boolean;
  columns: readonly DocumentRowsColumn[];
}

export type DocumentField = DocumentScalarField | DocumentRowsField;

/**
 * The currency every money value is in. `minorDigits` is the number of
 * minor-unit digits (2 for EUR: 1306000 minor units read "13060.00").
 */
export interface DocumentCurrency {
  code: string;
  minorDigits: number;
}

export interface DocumentTemplateSchema {
  fields: readonly DocumentField[];
  /** Required as soon as one field or column is `money`. */
  currency?: DocumentCurrency;
}

// ── The parse ───────────────────────────────────────────────────────────────

/** One template line kept as text (1-based `line`). */
export interface DocumentTemplateLine {
  type: "line";
  line: number;
  text: string;
}

/** `when="path"`, `when="path=value"`, `unless=…` (negate). */
export interface DocumentTemplateCondition {
  negate: boolean;
  path: string;
  /** The literal of `path=value`; absent for the boolean form. */
  equals?: string;
}

export interface DocumentTemplateRowsBlock {
  type: "rows";
  line: number;
  from: string;
  /** Header, delimiter, fixed rows, and LAST the row template. */
  table: DocumentTemplateLine[];
}

export interface DocumentTemplateTotalsBlock {
  type: "totals";
  line: number;
  from: string;
  vatBp: string;
  body: DocumentTemplateLine[];
}

export interface DocumentTemplateClauseBlock {
  type: "clause";
  line: number;
  condition: DocumentTemplateCondition;
  body: DocumentTemplateNode[];
}

export type DocumentTemplateNode =
  | DocumentTemplateLine
  | DocumentTemplateRowsBlock
  | DocumentTemplateTotalsBlock
  | DocumentTemplateClauseBlock;

export interface ParsedDocumentTemplate {
  nodes: DocumentTemplateNode[];
  /** Structural problems found while parsing (always severity "error"). */
  problems: DocumentTemplateProblem[];
}

// ── Problems, misses, results ──────────────────────────────────────────────

/**
 * Every problem the one validator reports. Codes, never sentences: this
 * module writes no words (a surface words a code through its catalog).
 */
export const DOCUMENT_TEMPLATE_PROBLEM_CODES = [
  // structure (parse)
  "unknown-block",
  "malformed-block",
  "bad-attributes",
  "unknown-attribute",
  "missing-attribute",
  "bad-condition",
  "block-not-allowed-here",
  "unexpected-close",
  "unclosed-block",
  "rows-not-a-table",
  // references (validate)
  "undeclared-reference",
  "row-reference-outside-rows",
  "totals-reference-outside-totals",
  "unknown-column",
  "unknown-total",
  "amount-not-computable",
  "rows-field-inline",
  "boolean-field-inline",
  "rows-from-not-rows",
  "vat-not-number",
  "undeclared-condition",
  "condition-not-boolean",
  "condition-on-rows",
  "condition-on-money",
  "condition-value-type",
  // the schema
  "bad-field-name",
  "bad-field-type",
  "reserved-field-name",
  "duplicate-field",
  "field-path-conflict",
  "bad-default",
  "bad-column",
  "reserved-column-name",
  "currency-missing",
  "bad-currency",
] as const;

export type DocumentTemplateProblemCode =
  (typeof DOCUMENT_TEMPLATE_PROBLEM_CODES)[number];

export interface DocumentTemplateProblem {
  code: DocumentTemplateProblemCode;
  /**
   * "error" blocks a render; "warning" does not (an undeclared `{name}` stays
   * literal and is recorded as a miss when rendered).
   */
  severity: "error" | "warning";
  /** 1-based template line; null for a problem of the schema itself. */
  line: number | null;
  /** The field path, block name or attribute involved, when there is one. */
  subject?: string;
}

export const DOCUMENT_TEMPLATE_MISS_KINDS = [
  /** An optional field (or condition path) with no value and no default. */
  "optional-empty",
  /** `{name}` that names no declared field: left exactly as written. */
  "undeclared-reference",
  /** A rows block whose field holds no row: the table has no body rows. */
  "empty-rows",
  /** A row with no value for a column the row template reads. */
  "empty-cell",
] as const;

export type DocumentTemplateMissKind =
  (typeof DOCUMENT_TEMPLATE_MISS_KINDS)[number];

export interface DocumentTemplateMiss {
  kind: DocumentTemplateMissKind;
  /** The field path; a cell is `items[2].label`. */
  path: string;
  /** 1-based template line. */
  line: number;
}

/** A supplied value of the wrong shape: it blocks the render, never coerced. */
export interface DocumentTemplateInvalidValue {
  path: string;
  expected: DocumentValueType | "rows" | "row" | "quantity" | "basis-points";
}

export type RenderDocumentTemplateResult =
  | { ok: true; markdown: string; misses: DocumentTemplateMiss[] }
  | {
      ok: false;
      /** Required values with no value and no default: every one of them. */
      missing: string[];
      invalid: DocumentTemplateInvalidValue[];
      /** The template's (or schema's) blocking problems. */
      problems: DocumentTemplateProblem[];
    };
