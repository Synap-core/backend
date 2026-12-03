/**
 * THE validator of a document template against its schema. Today
 * `renderDocumentTemplate` runs it before writing a line (a render refuses on
 * any "error"); the authoring tool, the save door and CI will run the same
 * one. It reads `parseDocumentTemplate`'s parse, never the text a second way.
 */
import { PATH_SOURCE, lineReferences, parseDocumentTemplate } from "./parse.js";
import {
  DOCUMENT_VALUE_TYPES,
  type DocumentField,
  type DocumentRowsField,
  type DocumentTemplateLine,
  type DocumentTemplateNode,
  type DocumentTemplateProblem,
  type DocumentTemplateProblemCode,
  type DocumentTemplateSchema,
  type DocumentValueType,
  type ParsedDocumentTemplate,
} from "./types.js";

const FIELD_NAME = new RegExp(`^${PATH_SOURCE}$`);
const COLUMN_NAME = /^[a-z][a-z0-9_]*$/;
const CURRENCY_CODE = /^[A-Z]{3}$/;
const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const NUMBER_LITERAL = /^-?\d+(?:\.\d+)?$/;

/** Roots the grammar owns: no field may be named under them. */
const RESERVED_ROOTS = ["row", "totals"] as const;
/** What `{totals.<name>}` may read inside a totals block. */
const TOTAL_NAMES = ["subtotal", "vat", "total"] as const;
/** The computed column of a rows block: quantity x unit_price. */
export const AMOUNT_COLUMN = "amount";

/** A calendar date written `YYYY-MM-DD` that exists. */
function isIsoDate(value: string): boolean {
  const m = ISO_DATE.exec(value);
  if (!m) return false;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const date = new Date(Date.UTC(y, mo - 1, d));
  return (
    date.getUTCFullYear() === y &&
    date.getUTCMonth() === mo - 1 &&
    date.getUTCDate() === d
  );
}

/** The ONE type check, for supplied values and for defaults. */
export function isValueOfType(
  value: unknown,
  type: DocumentValueType
): boolean {
  switch (type) {
    case "string":
      return typeof value === "string";
    case "number":
      return typeof value === "number" && Number.isFinite(value);
    case "boolean":
      return typeof value === "boolean";
    case "money":
      return typeof value === "number" && Number.isSafeInteger(value);
    case "date":
      return typeof value === "string" && isIsoDate(value);
  }
}

/** A rows field computes `amount` only with `quantity` and `unit_price`. */
export function isAmountComputable(field: DocumentRowsField): boolean {
  const has = (name: string, type: DocumentValueType): boolean =>
    field.columns.some((c) => c.name === name && c.type === type);
  return has("quantity", "number") && has("unit_price", "money");
}

/** The declared fields by name (the first of a duplicate wins). */
export function indexFields(
  schema: DocumentTemplateSchema
): Map<string, DocumentField> {
  const fields = new Map<string, DocumentField>();
  for (const f of Array.isArray(schema.fields) ? schema.fields : []) {
    if (!fields.has(f.name)) fields.set(f.name, f);
  }
  return fields;
}

const isValueType = (t: unknown): t is DocumentValueType =>
  (DOCUMENT_VALUE_TYPES as readonly unknown[]).includes(t);

function checkSchema(
  schema: DocumentTemplateSchema,
  problem: (code: DocumentTemplateProblemCode, subject?: string) => void
): void {
  const fields = Array.isArray(schema.fields) ? schema.fields : [];
  const seen = new Set<string>();
  let usesMoney = false;
  for (const f of fields) {
    const name = String(f?.name);
    if (!FIELD_NAME.test(name)) {
      problem("bad-field-name", name);
      continue;
    }
    if ((RESERVED_ROOTS as readonly string[]).includes(name.split(".")[0]!))
      problem("reserved-field-name", name);
    if (seen.has(name)) problem("duplicate-field", name);
    seen.add(name);

    if (f.type === "rows") {
      const columns = Array.isArray(f.columns) ? f.columns : null;
      if (!columns || columns.length === 0) {
        problem("bad-column", name);
        continue;
      }
      const names = new Set<string>();
      for (const c of columns) {
        const subject = `${name}.${String(c?.name)}`;
        if (!COLUMN_NAME.test(String(c?.name)) || !isValueType(c?.type)) {
          problem("bad-column", subject);
          continue;
        }
        if (c.name === AMOUNT_COLUMN) problem("reserved-column-name", subject);
        if (names.has(c.name)) problem("bad-column", subject);
        names.add(c.name);
        if (c.type === "money") usesMoney = true;
      }
      continue;
    }
    if (!isValueType(f.type)) {
      problem("bad-field-type", name);
      continue;
    }
    if (f.type === "money") usesMoney = true;
    if (f.default !== undefined && !isValueOfType(f.default, f.type))
      problem("bad-default", name);
  }

  for (const a of seen) {
    for (const b of seen) {
      if (b.startsWith(`${a}.`)) problem("field-path-conflict", b);
    }
  }

  const currency = schema.currency;
  if (currency === undefined) {
    if (usesMoney) problem("currency-missing");
  } else if (
    !CURRENCY_CODE.test(String(currency.code)) ||
    !Number.isInteger(currency.minorDigits) ||
    currency.minorDigits < 0 ||
    currency.minorDigits > 4
  ) {
    problem("bad-currency", String(currency.code));
  }
}

interface LineScope {
  /** The rows field whose row template this line is. */
  row?: DocumentRowsField;
  /** The line sits in a totals block. */
  totals?: boolean;
}

/** The problems of a parse against a schema: the parse's own, then the rest. */
export function checkParsedTemplate(
  parsed: ParsedDocumentTemplate,
  schema: DocumentTemplateSchema
): DocumentTemplateProblem[] {
  const problems: DocumentTemplateProblem[] = [...parsed.problems];
  const at =
    (line: number | null) =>
    (code: DocumentTemplateProblemCode, subject?: string): void => {
      problems.push({
        code,
        severity: code === "undeclared-reference" ? "warning" : "error",
        line,
        ...(subject !== undefined ? { subject } : {}),
      });
    };

  checkSchema(schema, at(null));
  const fields = indexFields(schema);
  const rowsField = (name: string): DocumentRowsField | undefined => {
    const f = fields.get(name);
    return f?.type === "rows" ? f : undefined;
  };

  const checkLine = (l: DocumentTemplateLine, scope: LineScope): void => {
    const problem = at(l.line);
    for (const { path, index } of lineReferences(l.text)) {
      // `Ref:{code}` (or `Ref:{a}{code}`, `{a}` empty): a value led by a
      // letter would start a text directive after the template's colon.
      const before = l.text
        .slice(0, index)
        .replace(/(?:\{[A-Za-z_][\w.]*\})+$/, "");
      if (before.endsWith(":")) problem("reference-after-colon", path);
      const [root, ...rest] = path.split(".");
      if (root === "row") {
        if (!scope.row) problem("row-reference-outside-rows", path);
        else if (rest.length !== 1) problem("unknown-column", path);
        else if (rest[0] === AMOUNT_COLUMN) {
          if (!isAmountComputable(scope.row))
            problem("amount-not-computable", path);
        } else if (!scope.row.columns.some((c) => c.name === rest[0]))
          problem("unknown-column", path);
      } else if (root === "totals") {
        if (!scope.totals) problem("totals-reference-outside-totals", path);
        else if (
          rest.length !== 1 ||
          !(TOTAL_NAMES as readonly string[]).includes(rest[0]!)
        )
          problem("unknown-total", path);
      } else {
        const f = fields.get(path);
        if (!f) problem("undeclared-reference", path);
        else if (f.type === "rows") problem("rows-field-inline", path);
        else if (f.type === "boolean") problem("boolean-field-inline", path);
      }
    }
  };

  const walk = (nodes: readonly DocumentTemplateNode[]): void => {
    for (const node of nodes) {
      const problem = at(node.line);
      switch (node.type) {
        case "line":
          checkLine(node, {});
          break;
        case "rows": {
          const f = rowsField(node.from);
          if (!f) problem("rows-from-not-rows", node.from);
          node.table.forEach((l, i) =>
            checkLine(l, i === node.table.length - 1 && f ? { row: f } : {})
          );
          break;
        }
        case "totals": {
          const f = rowsField(node.from);
          if (!f) problem("rows-from-not-rows", node.from);
          else if (!isAmountComputable(f))
            problem("amount-not-computable", node.from);
          if (fields.get(node.vatBp)?.type !== "number")
            problem("vat-not-number", node.vatBp);
          for (const l of node.body) checkLine(l, { totals: true });
          break;
        }
        case "clause": {
          const { path, equals } = node.condition;
          const f = fields.get(path);
          if (!f) problem("undeclared-condition", path);
          else if (f.type === "rows") problem("condition-on-rows", path);
          else if (equals === undefined) {
            if (f.type !== "boolean") problem("condition-not-boolean", path);
          } else if (f.type === "money") problem("condition-on-money", path);
          else if (
            (f.type === "number" && !NUMBER_LITERAL.test(equals)) ||
            (f.type === "boolean" && equals !== "true" && equals !== "false") ||
            (f.type === "date" && !isIsoDate(equals))
          )
            problem("condition-value-type", path);
          walk(node.body);
          break;
        }
      }
    }
  };
  walk(parsed.nodes);
  return problems;
}

/**
 * Every problem of `template` against `schema`, with its line (null for a
 * problem of the schema). Severity "error" blocks a render; "warning" is an
 * undeclared `{name}`, which renders literally and is recorded as a miss.
 */
export function validateDocumentTemplate(
  template: string,
  schema: DocumentTemplateSchema
): DocumentTemplateProblem[] {
  return checkParsedTemplate(parseDocumentTemplate(template), schema);
}
