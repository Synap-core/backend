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
 * A text value as it is written: line breaks become one space and the ends
 * are trimmed, so a value never starts a new line and no leading spaces or
 * tab make its line code. Absence is decided on THIS string.
 */
const plainText = (value: string): string =>
  value.replace(/[\r\n\u0085\u2028\u2029\v\f]+/g, " ").trim();

/**
 * A plain value made inert before it is written (each escape renders as the
 * literal character, CommonMark):
 * - `\ [ ] { } |` are escaped: a value splits no table cell, makes no
 *   `[text](url)` link, gives a directive no label or attributes, and cannot
 *   cancel an escape with its own backslash;
 * - `:` is escaped before a letter, a colon or the value's end: a value opens
 *   no `:::`, `::` or `:name` directive (`10:30` and `https://` stay as is);
 * - a first character that would start a block at the start of a line is
 *   escaped: <, a backtick, ~, #, >, +, *, -, =, _, or the `.` / `)` of
 *   `1.` / `1)` before a space or the end.
 * Markers are checked on the written line instead (`markerPairs`). Not
 * stopped: Markdown inside a line (emphasis, a code span, inline HTML, and
 * so inline HTML a reader drops between brackets: `[<i></i>[run:x|Pay]<i></i>]`),
 * autolinks (`www.`, an email), a bare uuid a reader links as an object.
 */
function escapeValue(plain: string): string {
  return plain
    .replace(/[\\[\]{}|]/g, "\\$&")
    .replace(/:(?=[A-Za-z:]|$)/g, "\\:")
    .replace(/^[<`~#>+*=_-]/, "\\$&")
    .replace(/^(\d+)([.)])(?=\s|$)/, "$1\\$2");
}

/** No value: absent, null, or text whose written form is empty. */
const isAbsent = (v: unknown): boolean =>
  v === undefined ||
  v === null ||
  (typeof v === "string" && plainText(v) === "");

/**
 * How many `[[` and `]]` a Markdown parser leaves in `text`: backslash
 * escapes of ASCII punctuation are removed and the character references for
 * a bracket (`&#91;` `&#x5B;` `&#93;` `&#x5D;` `&lbrack;` `&lsqb;` `&rbrack;`
 * `&rsqb;`, any case, leading zeros) decoded, left to right as a parser
 * does, so `\&#91;` stays text. Code spans are not special: their brackets
 * count too, which can only refuse more.
 */
function markerPairs(text: string): { open: number; close: number } {
  const read = text.replace(
    /\\([!-/:-@[-`{-~])|&(?:#0*(?:91|93)|#x0*5[bd]|lbrack|lsqb|rbrack|rsqb);/gi,
    (m, escaped: string | undefined) =>
      escaped ?? (/^&(?:#0*91|#x0*5b|lbrack|lsqb);$/i.test(m) ? "[" : "]")
  );
  let open = 0;
  let close = 0;
  for (let i = 0; i + 1 < read.length; i++) {
    if (read[i] === "[" && read[i + 1] === "[") open++;
    if (read[i] === "]" && read[i + 1] === "]") close++;
  }
  return { open, close };
}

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

  interface Scope {
    row?: { field: DocumentRowsField; index: number; row: Row };
    totals?: DocumentTotals;
  }

  /** Values that would form a marker: the render is refused. */
  const refused: DocumentTemplateInvalidValue[] = [];

  const fill = (text: string, line: number, scope: Scope): string => {
    // A segment with a `path` is a supplied value; the rest is the template's.
    const segments: { text: string; path?: string }[] = [];
    const literal = (s: string): void => {
      segments.push({ text: s });
    };
    const value = (path: string, v: unknown, type: DocumentValueType): void => {
      segments.push({
        text:
          type === "money"
            ? money(BigInt(v as number))
            : escapeValue(plainText(String(v))),
        path,
      });
    };

    let last = 0;
    for (const ref of lineReferences(text)) {
      literal(text.slice(last, ref.index));
      last = ref.index + ref.raw.length;
      const [root, name] = ref.path.split(".");
      if (root === "row" && scope.row) {
        const { field, index, row } = scope.row;
        const path = `${field.name}[${index}].${name}`;
        if (name === AMOUNT_COLUMN) {
          if (row.amount !== undefined) literal(money(row.amount));
          continue;
        }
        const cell = row.cells.get(name!);
        const type = field.columns.find((c) => c.name === name)!.type;
        if (cell === undefined) miss("empty-cell", path, line);
        else value(path, cell, type);
        continue;
      }
      if (root === "totals" && scope.totals) {
        literal(money(scope.totals[name as keyof DocumentTotals]));
        continue;
      }
      const f = fields.get(ref.path) as
        Exclude<DocumentField, DocumentRowsField> | undefined;
      if (!f) {
        miss("undeclared-reference", ref.path, line);
        literal(ref.raw);
        continue;
      }
      const v = values.get(ref.path);
      if (v === undefined) miss("optional-empty", ref.path, line);
      else value(ref.path, v, f.type);
    }
    literal(text.slice(last));

    // Fail closed on markers, checked on the OUTPUT: the written line may
    // hold no more `[[` or `]]` (as a parser reads them) than the template's
    // own text, each field standing as a neutral character. The first value
    // without which the count drops is named.
    const join = (blank?: number): string =>
      segments
        .map((s, i) =>
          i === blank || (blank === -1 && s.path) ? "\u0000" : s.text
        )
        .join("");
    const written = join();
    const allowed = markerPairs(join(-1));
    const full = markerPairs(written);
    if (full.open > allowed.open || full.close > allowed.close) {
      const index = segments.findIndex((s, i) => {
        if (s.path === undefined) return false;
        const n = markerPairs(join(i));
        return n.open < full.open || n.close < full.close;
      });
      const path =
        segments[index]?.path ?? segments.find((s) => s.path)?.path ?? "";
      if (!refused.some((r) => r.path === path))
        refused.push({ path, expected: "marker-free" });
    }
    return written;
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
          const list = rows.get(node.from) ?? [];
          if (list.length === 0) miss("empty-rows", node.from, node.line);
          const amounts = list.map((r) => r.amount!);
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
  if (refused.length > 0)
    return { ok: false, missing: [], invalid: refused, problems: [] };

  return { ok: true, markdown: lines.join("\n"), misses: [...misses.values()] };
}
