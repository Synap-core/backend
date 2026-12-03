/**
 * `renderDocumentTemplate` — a template, its schema and a record's data, to
 * an ORDINARY Markdown document. Pure and deterministic: no clock, no locale,
 * no randomness, no I/O. The grammar is `./grammar.ts`.
 *
 * Order: parse once, validate that parse (any "error" refuses the render),
 * resolve every declared value (a required one with nothing, or any value of
 * the wrong shape, refuses the render: nothing is coerced, no partial text),
 * then write the document in ONE pass: a value is written, never re-scanned.
 */
import {
  computeTotals,
  formatMinorUnits,
  lineAmount,
  quantityThousandths,
  type DocumentTotals,
} from "./arithmetic.js";
import { lineReferences, parseDocumentTemplate } from "./parse.js";
import type {
  DocumentField,
  DocumentRowsField,
  DocumentTemplateCondition,
  DocumentTemplateInvalidValue,
  DocumentTemplateMiss,
  DocumentTemplateMissKind,
  DocumentTemplateNode,
  DocumentTemplateSchema,
  DocumentValueType,
  RenderDocumentTemplateResult,
} from "./types.js";
import {
  AMOUNT_COLUMN,
  checkParsedTemplate,
  indexFields,
  isAmountComputable,
  isValueOfType,
} from "./validate.js";

/**
 * A supplied value made inert before it is written:
 * - every line break becomes one space, so a value never starts a line (no
 *   `:::` block, no table row, no new paragraph);
 * - `\ [ ] { } : |` are backslash-escaped, so a value can open no `[[marker]]`,
 *   no `:::directive` or `:text-directive`, gives a directive no attributes or
 *   label, splits no table cell, and cannot cancel an escape with its own
 *   backslash. Each renders as the literal character (CommonMark escapes).
 */
export function neutralizeValue(value: string): string {
  return value
    .replace(/[\r\n\u0085\u2028\u2029\v\f]+/g, " ")
    .replace(/[\\[\]{}:|]/g, "\\$&");
}

/** No value: absent, null, or text that is empty or only whitespace. */
const isAbsent = (v: unknown): boolean =>
  v === undefined || v === null || (typeof v === "string" && v.trim() === "");

const own = (bag: unknown, key: string): unknown =>
  typeof bag === "object" &&
  bag !== null &&
  Object.prototype.hasOwnProperty.call(bag, key)
    ? (bag as Record<string, unknown>)[key]
    : undefined;

/** `client.name` read from nested objects, own keys only. */
const readPath = (data: unknown, path: string): unknown =>
  path.split(".").reduce<unknown>((at, key) => own(at, key), data);

interface Row {
  cells: Map<string, unknown>;
  amount?: bigint;
}

export function renderDocumentTemplate(
  template: string,
  schema: DocumentTemplateSchema,
  data: Readonly<Record<string, unknown>>
): RenderDocumentTemplateResult {
  const parsed = parseDocumentTemplate(template);
  const problems = checkParsedTemplate(parsed, schema).filter(
    (p) => p.severity === "error"
  );
  if (problems.length > 0)
    return { ok: false, missing: [], invalid: [], problems };

  const fields = indexFields(schema);
  const currency = schema.currency;

  // 1. Resolve every declared value.
  const values = new Map<string, unknown>();
  const rows = new Map<string, Row[]>();
  const missing: string[] = [];
  const invalid: DocumentTemplateInvalidValue[] = [];

  const resolveRows = (f: DocumentRowsField, raw: unknown): void => {
    if (isAbsent(raw)) {
      if (f.required) missing.push(f.name);
      return;
    }
    if (!Array.isArray(raw)) {
      invalid.push({ path: f.name, expected: "rows" });
      return;
    }
    const computable = isAmountComputable(f);
    const list: Row[] = [];
    raw.forEach((item: unknown, i) => {
      if (typeof item !== "object" || item === null || Array.isArray(item)) {
        invalid.push({ path: `${f.name}[${i}]`, expected: "row" });
        return;
      }
      const cells = new Map<string, unknown>();
      for (const c of f.columns) {
        const v = own(item, c.name);
        const path = `${f.name}[${i}].${c.name}`;
        const priced = c.name === "quantity" || c.name === "unit_price";
        if (isAbsent(v)) {
          if (computable && priced) missing.push(path);
          continue;
        }
        if (!isValueOfType(v, c.type)) {
          invalid.push({ path, expected: c.type });
          continue;
        }
        if (
          computable &&
          c.name === "quantity" &&
          quantityThousandths(v as number) === null
        ) {
          invalid.push({ path, expected: "quantity" });
          continue;
        }
        cells.set(c.name, v);
      }
      const row: Row = { cells };
      if (computable && cells.has("quantity") && cells.has("unit_price")) {
        row.amount = lineAmount(
          quantityThousandths(cells.get("quantity") as number)!,
          BigInt(cells.get("unit_price") as number)
        );
      }
      list.push(row);
    });
    rows.set(f.name, list);
  };

  for (const f of fields.values()) {
    const raw = readPath(data, f.name);
    if (f.type === "rows") {
      resolveRows(f, raw);
      continue;
    }
    const v = !isAbsent(raw)
      ? raw
      : !isAbsent(f.default)
        ? f.default
        : undefined;
    if (v === undefined) {
      if (f.required) missing.push(f.name);
    } else if (!isValueOfType(v, f.type)) {
      invalid.push({ path: f.name, expected: f.type });
    } else {
      values.set(f.name, v);
    }
  }

  // A totals block needs its rate: whole, non-negative basis points.
  const vatPaths = new Set<string>();
  const collectVat = (nodes: readonly DocumentTemplateNode[]): void => {
    for (const n of nodes) {
      if (n.type === "totals") vatPaths.add(n.vatBp);
      if (n.type === "clause") collectVat(n.body);
    }
  };
  collectVat(parsed.nodes);
  for (const path of vatPaths) {
    const v = values.get(path);
    if (v === undefined) {
      if (!missing.includes(path) && !invalid.some((x) => x.path === path))
        missing.push(path);
    } else if (!Number.isSafeInteger(v) || (v as number) < 0) {
      invalid.push({ path, expected: "basis-points" });
    }
  }

  if (missing.length > 0 || invalid.length > 0)
    return { ok: false, missing, invalid, problems: [] };

  // 2. Write the document, one pass.
  const misses = new Map<string, DocumentTemplateMiss>();
  const miss = (
    kind: DocumentTemplateMissKind,
    path: string,
    line: number
  ): void => {
    const key = `${kind}\u0000${path}\u0000${line}`;
    if (!misses.has(key)) misses.set(key, { kind, path, line });
  };

  const money = (minor: bigint): string =>
    `${formatMinorUnits(minor, currency!.minorDigits)} ${currency!.code}`;

  const format = (v: unknown, type: DocumentValueType): string =>
    type === "money" ? money(BigInt(v as number)) : neutralizeValue(String(v));

  interface Scope {
    row?: { field: DocumentRowsField; index: number; row: Row };
    totals?: DocumentTotals;
  }

  const fill = (text: string, line: number, scope: Scope): string => {
    let out = "";
    let last = 0;
    for (const ref of lineReferences(text)) {
      out += text.slice(last, ref.index);
      last = ref.index + ref.raw.length;
      const [root, name] = ref.path.split(".");
      if (root === "row" && scope.row) {
        const { field, index, row } = scope.row;
        if (name === AMOUNT_COLUMN) {
          out += row.amount === undefined ? "" : money(row.amount);
          continue;
        }
        const cell = row.cells.get(name!);
        const type = field.columns.find((c) => c.name === name)!.type;
        if (cell === undefined)
          miss("empty-cell", `${field.name}[${index}].${name}`, line);
        else out += format(cell, type);
        continue;
      }
      if (root === "totals" && scope.totals) {
        out += money(scope.totals[name as keyof DocumentTotals]);
        continue;
      }
      const f = fields.get(ref.path) as
        Exclude<DocumentField, DocumentRowsField> | undefined;
      if (!f) {
        miss("undeclared-reference", ref.path, line);
        out += ref.raw;
        continue;
      }
      const v = values.get(ref.path);
      if (v === undefined) miss("optional-empty", ref.path, line);
      else out += format(v, f.type);
    }
    return out + text.slice(last);
  };

  const holds = (c: DocumentTemplateCondition, line: number): boolean => {
    const v = values.get(c.path);
    let result: boolean;
    if (v === undefined) {
      miss("optional-empty", c.path, line);
      result = false;
    } else if (c.equals === undefined) {
      result = v === true;
    } else if (typeof v === "number") {
      result = v === Number(c.equals);
    } else {
      result = String(v) === c.equals;
    }
    return c.negate ? !result : result;
  };

  const lines: string[] = [];
  const write = (nodes: readonly DocumentTemplateNode[]): void => {
    for (const node of nodes) {
      switch (node.type) {
        case "line":
          lines.push(fill(node.text, node.line, {}));
          break;
        case "clause":
          if (holds(node.condition, node.line)) write(node.body);
          break;
        case "rows": {
          const field = fields.get(node.from) as DocumentRowsField;
          const list = rows.get(node.from) ?? [];
          const template = node.table[node.table.length - 1]!;
          for (const l of node.table.slice(0, -1))
            lines.push(fill(l.text, l.line, {}));
          if (list.length === 0) miss("empty-rows", node.from, node.line);
          list.forEach((row, index) =>
            lines.push(
              fill(template.text, template.line, {
                row: { field, index, row },
              })
            )
          );
          break;
        }
        case "totals": {
          const amounts = (rows.get(node.from) ?? []).map((r) => r.amount!);
          const totals = computeTotals(
            amounts,
            BigInt(values.get(node.vatBp) as number)
          );
          for (const l of node.body)
            lines.push(fill(l.text, l.line, { totals }));
          break;
        }
      }
    }
  };
  write(parsed.nodes);

  return { ok: true, markdown: lines.join("\n"), misses: [...misses.values()] };
}
