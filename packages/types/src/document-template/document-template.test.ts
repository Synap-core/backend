/**
 * The document-template grammar, held to behaviour: every grammar element,
 * every miss-policy branch, every problem code (reachability, derived from
 * DOCUMENT_TEMPLATE_PROBLEM_CODES), the integer arithmetic, and the
 * neutralization of supplied values.
 *
 * Negative controls (run on the devbox, see the PR): each security test and
 * the arithmetic tests were run against a copy with ONE protection removed
 * (line-break collapse; the `|`, `[ ]`, `:`, `\`, `{ }` escapes; BigInt
 * half-up arithmetic replaced by floating point) and went red.
 *
 * NOT covered, measured by reading, not by a test: a template colon right
 * before a reference (`Ref:{code}`) still lets a letter-led value become a
 * text-directive NAME (`:synap-entity`); it can carry no attributes and no
 * label (the escapes below), so it addresses no object.
 */
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  computeTotals,
  divideHalfUp,
  formatMinorUnits,
  lineAmount,
  quantityThousandths,
} from "./arithmetic.js";
import {
  DOCUMENT_TEMPLATE_GRAMMAR,
  DOCUMENT_TEMPLATE_MISS_KINDS,
  DOCUMENT_TEMPLATE_PROBLEM_CODES,
  parseDocumentTemplate,
  renderDocumentTemplate,
  validateDocumentTemplate,
  type DocumentTemplateProblem,
  type DocumentTemplateSchema,
} from "./index.js";

const t = (...lines: string[]): string => lines.join("\n");

const ITEMS = {
  name: "items",
  type: "rows",
  columns: [
    { name: "label", type: "string" },
    { name: "quantity", type: "number" },
    { name: "unit_price", type: "money" },
  ],
} as const;

const SCHEMA: DocumentTemplateSchema = {
  currency: { code: "EUR", minorDigits: 2 },
  fields: [
    { name: "number", type: "string", required: true },
    { name: "client.name", type: "string", required: true },
    { name: "issued_on", type: "date", required: true },
    { name: "vat_rate", type: "number", required: true },
    { name: "rush", type: "boolean" },
    { name: "plan", type: "string" },
    { name: "seats", type: "number" },
    { name: "valid_until", type: "date" },
    { name: "deposit", type: "money" },
    { name: "notes", type: "string" },
    { name: "tone", type: "string", default: "warm" },
    ITEMS,
    {
      name: "milestones",
      type: "rows",
      columns: [
        { name: "label", type: "string" },
        { name: "due", type: "date" },
      ],
    },
  ],
};

const DATA = {
  number: "E-2026-014",
  client: { name: "Acme" },
  issued_on: "2026-12-03",
  vat_rate: 2000,
  items: [
    { label: "Design", quantity: 12, unit_price: 90000 },
    { label: "Build", quantity: 2.5, unit_price: 90400 },
  ],
};

const SEEN_PROBLEMS = new Set<string>();
const SEEN_MISSES = new Set<string>();

function render(
  template: string,
  data: Record<string, unknown> = DATA,
  schema: DocumentTemplateSchema = SCHEMA
) {
  const r = renderDocumentTemplate(template, schema, data);
  if (r.ok) for (const m of r.misses) SEEN_MISSES.add(m.kind);
  else for (const p of r.problems) SEEN_PROBLEMS.add(p.code);
  return r;
}

function ok(template: string, data?: Record<string, unknown>) {
  const r = render(template, data);
  if (!r.ok) throw new Error(`refused: ${JSON.stringify(r)}`);
  return r;
}

function problems(
  template: string,
  schema: DocumentTemplateSchema = SCHEMA
): DocumentTemplateProblem[] {
  const found = validateDocumentTemplate(template, schema);
  for (const p of found) SEEN_PROBLEMS.add(p.code);
  return found;
}

const error = (
  code: DocumentTemplateProblem["code"],
  line: number | null,
  subject?: string
): DocumentTemplateProblem => ({
  code,
  severity: code === "undeclared-reference" ? "warning" : "error",
  line,
  ...(subject !== undefined ? { subject } : {}),
});

const ESTIMATE = t(
  "# Estimate {number}",
  "",
  "Client: {client.name}",
  "Date: {issued_on}",
  "",
  ':::rows{from="items"}',
  "| Item | Qty | Unit price | Amount |",
  "| --- | ---: | ---: | ---: |",
  "| {row.label} | {row.quantity} | {row.unit_price} | {row.amount} |",
  ":::",
  "",
  ':::clause{when="rush"}',
  "Rush delivery requested.",
  ":::",
  ':::totals{from="items" vat_bp="vat_rate"}',
  "Subtotal: {totals.subtotal}",
  "VAT: {totals.vat}",
  "Total: {totals.total}",
  ":::"
);

describe("the worked estimate", () => {
  it("renders 13 060.00 + 20 % VAT = 2 612.00, total 15 672.00", () => {
    const r = ok(ESTIMATE);
    expect(r.markdown).toBe(
      t(
        "# Estimate E-2026-014",
        "",
        "Client: Acme",
        "Date: 2026-12-03",
        "",
        "| Item | Qty | Unit price | Amount |",
        "| --- | ---: | ---: | ---: |",
        "| Design | 12 | 900.00 EUR | 10800.00 EUR |",
        "| Build | 2.5 | 904.00 EUR | 2260.00 EUR |",
        "",
        "Subtotal: 13060.00 EUR",
        "VAT: 2612.00 EUR",
        "Total: 15672.00 EUR"
      )
    );
    expect(r.misses).toEqual([
      { kind: "optional-empty", path: "rush", line: 12 },
    ]);
  });

  it("is deterministic and validates clean", () => {
    expect(render(ESTIMATE)).toEqual(render(ESTIMATE));
    expect(problems(ESTIMATE)).toEqual([]);
  });
});

describe("inline fields", () => {
  it("fills a declared dotted path from nested data", () => {
    expect(ok("{client.name} / {number}").markdown).toBe("Acme / E-2026-014");
  });

  it("an undeclared {path} stays as written and is recorded; other braces are text", () => {
    const r = ok(t("a {nope} b", '{{x}} {see below} {"j": 1} {}'));
    expect(r.markdown).toBe(t("a {nope} b", '{{x}} {see below} {"j": 1} {}'));
    expect(r.misses).toEqual([
      { kind: "undeclared-reference", path: "nope", line: 1 },
    ]);
  });

  it("an undeclared {path} is a validation WARNING, not an error", () => {
    expect(problems("{nope}")).toEqual([
      error("undeclared-reference", 1, "nope"),
    ]);
  });

  it("reads own keys only (no prototype path)", () => {
    const data = { ...DATA, client: Object.create({ name: "inherited" }) };
    const r = render("{client.name}", data);
    expect(r).toEqual({
      ok: false,
      missing: ["client.name"],
      invalid: [],
      problems: [],
    });
  });

  it("writes number, date and money plainly", () => {
    const r = ok("{seats}|{valid_until}|{deposit}", {
      ...DATA,
      seats: 1.25,
      valid_until: "2027-01-31",
      deposit: -5,
    });
    expect(r.markdown).toBe("1.25|2027-01-31|-0.05 EUR");
  });
});

describe("the miss policy", () => {
  it("a required field with no value and no default blocks, naming every one, with no text", () => {
    const r = render("{number} {client.name}", {
      ...DATA,
      number: "   ",
      client: {},
      issued_on: undefined,
    });
    expect(r).toEqual({
      ok: false,
      missing: ["number", "client.name", "issued_on"],
      invalid: [],
      problems: [],
    });
  });

  it("a default fills an absent or blank value", () => {
    expect(ok("{tone}").markdown).toBe("warm");
    expect(ok("{tone}", { ...DATA, tone: " \n " }).markdown).toBe("warm");
    expect(ok("{tone}", { ...DATA, tone: "dry" }).markdown).toBe("dry");
  });

  it("an optional field with no value renders empty and is recorded with path and line", () => {
    const r = ok(t("x", "a{notes}b"));
    expect(r.markdown).toBe(t("x", "ab"));
    expect(r.misses).toEqual([
      { kind: "optional-empty", path: "notes", line: 2 },
    ]);
  });

  it("a value of the wrong type blocks; nothing is coerced", () => {
    const r = render("{number}", {
      ...DATA,
      vat_rate: "2000",
      seats: Number.NaN,
      deposit: 12.5,
      valid_until: "2026-02-30",
      rush: "yes",
    });
    expect(r).toEqual({
      ok: false,
      missing: [],
      invalid: [
        { path: "vat_rate", expected: "number" },
        { path: "rush", expected: "boolean" },
        { path: "seats", expected: "number" },
        { path: "valid_until", expected: "date" },
        { path: "deposit", expected: "money" },
      ],
      problems: [],
    });
  });

  it("a totals block needs whole, non-negative basis points", () => {
    const totals = t(
      ':::totals{from="items" vat_bp="vat_rate"}',
      "{totals.total}",
      ":::"
    );
    expect(render(totals, { ...DATA, vat_rate: 19.6 })).toMatchObject({
      ok: false,
      invalid: [{ path: "vat_rate", expected: "basis-points" }],
    });
    expect(render(totals, { ...DATA, vat_rate: -1 })).toMatchObject({
      ok: false,
      invalid: [{ path: "vat_rate", expected: "basis-points" }],
    });
  });
});

const ROWS = t(
  ':::rows{from="items"}',
  "| Item | Amount |",
  "| --- | --: |",
  "| Fixed fee | {deposit} |",
  "| {row.label} | {row.amount} |",
  ":::"
);

describe("rows blocks", () => {
  it("keeps the header, delimiter and fixed rows, then one line per row", () => {
    const r = ok(ROWS, { ...DATA, deposit: 10000 });
    expect(r.markdown).toBe(
      t(
        "| Item | Amount |",
        "| --- | --: |",
        "| Fixed fee | 100.00 EUR |",
        "| Design | 10800.00 EUR |",
        "| Build | 2260.00 EUR |"
      )
    );
  });

  it("no rows: the table with no body rows, recorded", () => {
    for (const items of [[], undefined]) {
      const r = ok(ROWS, { ...DATA, items, deposit: 0 });
      expect(r.markdown).toBe(
        t("| Item | Amount |", "| --- | --: |", "| Fixed fee | 0.00 EUR |")
      );
      expect(r.misses).toEqual([
        { kind: "empty-rows", path: "items", line: 1 },
      ]);
    }
  });

  it("a missing cell renders empty and is recorded with its row", () => {
    const r = ok(ROWS, {
      ...DATA,
      deposit: 0,
      items: [{ quantity: 1, unit_price: 100 }],
    });
    expect(r.markdown.split("\n")[3]).toBe("|  | 1.00 EUR |");
    expect(r.misses).toEqual([
      { kind: "empty-cell", path: "items[0].label", line: 5 },
    ]);
  });

  it("quantity and unit_price are required in each row; a bad row blocks", () => {
    const r = render(ROWS, {
      ...DATA,
      deposit: 0,
      items: [
        { label: "a", unit_price: 100 },
        "not a row",
        { label: "b", quantity: 1.0005, unit_price: 1 },
        { label: 7, quantity: 1, unit_price: 1 },
      ],
    });
    expect(r).toEqual({
      ok: false,
      missing: ["items[0].quantity"],
      invalid: [
        { path: "items[1]", expected: "row" },
        { path: "items[2].quantity", expected: "quantity" },
        { path: "items[3].label", expected: "string" },
      ],
      problems: [],
    });
    expect(render(ROWS, { ...DATA, items: "x" })).toMatchObject({
      invalid: [{ path: "items", expected: "rows" }],
    });
  });
});

describe("clause blocks", () => {
  const CLAUSES = t(
    ':::clause{when="rush"}',
    "RUSH",
    ':::clause{unless="plan=pro"}',
    "NOT PRO",
    ":::",
    ":::",
    ':::clause{when="plan=pro"}',
    "PRO",
    ":::",
    ':::clause{when="seats=3"}',
    "THREE",
    ":::",
    ':::clause{when="valid_until=2027-01-31"}',
    "JAN",
    ":::",
    ':::clause{when="rush=false"}',
    "CALM",
    ":::"
  );

  it("includes on true / equal, excludes otherwise, nested and negated", () => {
    const run = (data: Record<string, unknown>) =>
      ok(CLAUSES, { ...DATA, ...data }).markdown.split("\n");
    expect(
      run({ rush: true, plan: "basic", seats: 3, valid_until: "2027-01-31" })
    ).toEqual(["RUSH", "NOT PRO", "THREE", "JAN"]);
    expect(
      run({ rush: true, plan: "pro", seats: 3.5, valid_until: "2027-02-01" })
    ).toEqual(["RUSH", "PRO"]);
    // The outer clause is false: the inner one (true) is not reached.
    expect(
      run({ rush: false, plan: "basic", seats: 1, valid_until: "2027-01-31" })
    ).toEqual(["JAN", "CALM"]);
  });

  it("an optional condition with no value is false (unless: true) and recorded", () => {
    const r = ok(
      t(
        ':::clause{when="rush"}',
        "A",
        ":::",
        ':::clause{unless="plan=pro"}',
        "B",
        ":::"
      )
    );
    expect(r.markdown).toBe("B");
    expect(r.misses).toEqual([
      { kind: "optional-empty", path: "rush", line: 1 },
      { kind: "optional-empty", path: "plan", line: 4 },
    ]);
  });

  it("a condition on an undeclared path refuses the render, never a silent false", () => {
    const r = render(t(':::clause{when="paid"}', "x", ":::"));
    expect(r).toEqual({
      ok: false,
      missing: [],
      invalid: [],
      problems: [error("undeclared-condition", 1, "paid")],
    });
  });

  it("holds rows and totals blocks", () => {
    const r = ok(
      t(
        ':::clause{when="rush"}',
        ROWS,
        ':::totals{from="items" vat_bp="vat_rate"}',
        "{totals.total}",
        ":::",
        ":::"
      ),
      { ...DATA, rush: true, deposit: 0 }
    );
    expect(r.markdown.split("\n")).toHaveLength(6);
    expect(r.markdown.split("\n")[5]).toBe("15672.00 EUR");
  });
});

describe("validation problems, with their lines", () => {
  it.each<[string, string, DocumentTemplateProblem]>([
    [
      "unknown block",
      t("a", ":::note", "x", ":::"),
      error("unknown-block", 2, "note"),
    ],
    [
      "malformed opener",
      t(":::rows from=items", ":::"),
      error("malformed-block", 1),
    ],
    [
      "unquoted attribute",
      t(":::rows{from=items}", ":::"),
      error("bad-attributes", 1, "rows"),
    ],
    [
      "when and unless",
      t(':::clause{when="rush" unless="rush"}', ":::"),
      error("bad-attributes", 1, "clause"),
    ],
    [
      "unknown attribute",
      t(':::rows{from="items" sort="label"}', ":::"),
      error("unknown-attribute", 1, "sort"),
    ],
    [
      "totals without vat_bp",
      t(':::totals{from="items"}', ":::"),
      error("missing-attribute", 1, "vat_bp"),
    ],
    [
      "clause without a test",
      t(":::clause{}", ":::"),
      error("missing-attribute", 1, "when"),
    ],
    [
      "bad condition",
      t(':::clause{when="Rush!"}', ":::"),
      error("bad-condition", 1, "Rush!"),
    ],
    [
      "rows in rows",
      t(':::rows{from="items"}', ':::rows{from="items"}', ":::", ":::"),
      error("block-not-allowed-here", 2, "rows"),
    ],
    [
      "clause in totals",
      t(
        ':::totals{from="items" vat_bp="vat_rate"}',
        ':::clause{when="rush"}',
        ":::",
        ":::"
      ),
      error("block-not-allowed-here", 2, "clause"),
    ],
    ["closer with no opener", t("a", ":::"), error("unexpected-close", 2)],
    [
      "unclosed clause",
      t("a", ':::clause{when="rush"}', "b"),
      error("unclosed-block", 2),
    ],
    [
      "prose in a rows block",
      t("x", ':::rows{from="items"}', "| a |", "| - |", "words", ":::"),
      error("rows-not-a-table", 2, "rows"),
    ],
    [
      "row outside rows",
      t("x", "{row.label}"),
      error("row-reference-outside-rows", 2, "row.label"),
    ],
    [
      "row in a header",
      t(':::rows{from="items"}', "| {row.label} |", "| - |", "| x |", ":::"),
      error("row-reference-outside-rows", 2, "row.label"),
    ],
    [
      "totals outside totals",
      "{totals.total}",
      error("totals-reference-outside-totals", 1, "totals.total"),
    ],
    [
      "unknown column",
      t(':::rows{from="items"}', "| a |", "| - |", "| {row.colour} |", ":::"),
      error("unknown-column", 4, "row.colour"),
    ],
    [
      "unknown total",
      t(':::totals{from="items" vat_bp="vat_rate"}', "{totals.grand}", ":::"),
      error("unknown-total", 2, "totals.grand"),
    ],
    [
      "amount with no price",
      t(
        ':::rows{from="milestones"}',
        "| a |",
        "| - |",
        "| {row.amount} |",
        ":::"
      ),
      error("amount-not-computable", 4, "row.amount"),
    ],
    [
      "totals with no price",
      t(':::totals{from="milestones" vat_bp="vat_rate"}', ":::"),
      error("amount-not-computable", 1, "milestones"),
    ],
    ["rows field inline", "{items}", error("rows-field-inline", 1, "items")],
    ["boolean inline", "{rush}", error("boolean-field-inline", 1, "rush")],
    [
      "rows from a scalar",
      t(':::rows{from="plan"}', "| a |", "| - |", "| x |", ":::"),
      error("rows-from-not-rows", 1, "plan"),
    ],
    [
      "vat from a string",
      t(':::totals{from="items" vat_bp="plan"}', ":::"),
      error("vat-not-number", 1, "plan"),
    ],
    [
      "undeclared condition",
      t(':::clause{when="paid"}', ":::"),
      error("undeclared-condition", 1, "paid"),
    ],
    [
      "bare condition on a string",
      t(':::clause{when="plan"}', ":::"),
      error("condition-not-boolean", 1, "plan"),
    ],
    [
      "condition on rows",
      t(':::clause{when="items=1"}', ":::"),
      error("condition-on-rows", 1, "items"),
    ],
    [
      "condition on money",
      t(':::clause{when="deposit=100"}', ":::"),
      error("condition-on-money", 1, "deposit"),
    ],
    [
      "number literal",
      t(':::clause{when="seats=many"}', ":::"),
      error("condition-value-type", 1, "seats"),
    ],
    [
      "boolean literal",
      t(':::clause{when="rush=yes"}', ":::"),
      error("condition-value-type", 1, "rush"),
    ],
    [
      "date literal",
      t(':::clause{when="valid_until=2026-13-01"}', ":::"),
      error("condition-value-type", 1, "valid_until"),
    ],
  ])("%s", (_label, template, expected) => {
    expect(problems(template)).toContainEqual(expected);
  });

  it("a render refuses on any error, with the problems and no text", () => {
    const r = render(t("ok", ":::note", ":::"));
    expect(r).toEqual({
      ok: false,
      missing: [],
      invalid: [],
      problems: [error("unknown-block", 2, "note")],
    });
  });

  it("the parse the renderer reads is the validator's (one parser)", () => {
    const parsed = parseDocumentTemplate(ESTIMATE);
    expect(parsed.problems).toEqual([]);
    expect(parsed.nodes.map((n) => n.type)).toEqual([
      "line",
      "line",
      "line",
      "line",
      "line",
      "rows",
      "line",
      "clause",
      "totals",
    ]);
  });
});

describe("schema problems (line null)", () => {
  const withFields = (
    fields: unknown[],
    currency: unknown = { code: "EUR", minorDigits: 2 }
  ): DocumentTemplateSchema =>
    ({ fields, ...(currency ? { currency } : {}) }) as DocumentTemplateSchema;

  it.each<[string, DocumentTemplateSchema, DocumentTemplateProblem]>([
    [
      "capitalised name",
      withFields([{ name: "Client", type: "string" }]),
      error("bad-field-name", null, "Client"),
    ],
    [
      "unknown type",
      withFields([{ name: "x", type: "currency" }]),
      error("bad-field-type", null, "x"),
    ],
    [
      "reserved root row",
      withFields([{ name: "row", type: "string" }]),
      error("reserved-field-name", null, "row"),
    ],
    [
      "reserved root totals",
      withFields([{ name: "totals.extra", type: "string" }]),
      error("reserved-field-name", null, "totals.extra"),
    ],
    [
      "duplicate",
      withFields([
        { name: "a", type: "string" },
        { name: "a", type: "number" },
      ]),
      error("duplicate-field", null, "a"),
    ],
    [
      "path conflict",
      withFields([
        { name: "client", type: "string" },
        { name: "client.name", type: "string" },
      ]),
      error("field-path-conflict", null, "client.name"),
    ],
    [
      "bad default",
      withFields([{ name: "n", type: "number", default: "3" }]),
      error("bad-default", null, "n"),
    ],
    [
      "nested rows column",
      withFields([
        { name: "r", type: "rows", columns: [{ name: "c", type: "rows" }] },
      ]),
      error("bad-column", null, "r.c"),
    ],
    [
      "no columns",
      withFields([{ name: "r", type: "rows", columns: [] }]),
      error("bad-column", null, "r"),
    ],
    [
      "amount column",
      withFields([
        {
          name: "r",
          type: "rows",
          columns: [{ name: "amount", type: "money" }],
        },
      ]),
      error("reserved-column-name", null, "r.amount"),
    ],
    [
      "money with no currency",
      withFields([{ name: "m", type: "money" }], null),
      error("currency-missing", null),
    ],
    [
      "bad currency",
      withFields([], { code: "eur", minorDigits: 2 }),
      error("bad-currency", null, "eur"),
    ],
    [
      "bad minor digits",
      withFields([], { code: "EUR", minorDigits: 2.5 }),
      error("bad-currency", null, "EUR"),
    ],
  ])("%s", (_label, schema, expected) => {
    expect(problems("", schema)).toContainEqual(expected);
  });
});

describe("integer arithmetic", () => {
  it("rounds half up, meaning half away from zero", () => {
    expect(divideHalfUp(5n, 10n)).toBe(1n);
    expect(divideHalfUp(4n, 10n)).toBe(0n);
    expect(divideHalfUp(15n, 10n)).toBe(2n);
    expect(divideHalfUp(-4n, 10n)).toBe(0n);
    expect(divideHalfUp(-5n, 10n)).toBe(-1n);
    expect(divideHalfUp(-15n, 10n)).toBe(-2n);
  });

  it("VAT on one-cent subtotals", () => {
    expect(computeTotals([2n], 2000n).vat).toBe(0n); // 0.4
    expect(computeTotals([3n], 2000n).vat).toBe(1n); // 0.6
    expect(computeTotals([5n], 1000n).vat).toBe(1n); // 0.5 -> up
    expect(computeTotals([25n], 200n).vat).toBe(1n); // 0.5 -> up
    expect(computeTotals([-5n], 1000n)).toEqual({
      subtotal: -5n,
      vat: -1n,
      total: -6n,
    });
  });

  it("13 060.00 at 20 %: VAT 2 612.00, total 15 672.00", () => {
    expect(computeTotals([1080000n, 226000n], 2000n)).toEqual({
      subtotal: 1306000n,
      vat: 261200n,
      total: 1567200n,
    });
  });

  it("a quantity is exact thousandths, never a float product", () => {
    expect(quantityThousandths(1.005)).toBe(1005n);
    expect(quantityThousandths(0.1)).toBe(100n);
    expect(quantityThousandths(1.0005)).toBeNull();
    expect(quantityThousandths(Number.POSITIVE_INFINITY)).toBeNull();
    // 1.005 x 1.00 = 1.005 -> 1.01 (a float product reads 100.49999… cents -> 1.00)
    expect(lineAmount(1005n, 100n)).toBe(101n);
  });

  it("through a render: 1.005 x 1.00 = 1.01, and amounts past 2^53 stay exact", () => {
    const r = ok(ROWS, {
      ...DATA,
      deposit: 0,
      items: [
        { label: "a", quantity: 1.005, unit_price: 100 },
        { label: "b", quantity: 7, unit_price: Number.MAX_SAFE_INTEGER },
      ],
    });
    expect(r.markdown.split("\n").slice(3)).toEqual([
      "| a | 1.01 EUR |",
      "| b | 630503947831869.37 EUR |",
    ]);
  });

  it("formats minor units plainly", () => {
    expect(formatMinorUnits(1306000n, 2)).toBe("13060.00");
    expect(formatMinorUnits(-5n, 2)).toBe("-0.05");
    expect(formatMinorUnits(7n, 0)).toBe("7");
    expect(formatMinorUnits(0n, 3)).toBe("0.000");
  });
});

/** Specials of the grammar and of Markdown markers not preceded by an escape. */
function unescapedSpecials(markdown: string): string[] {
  const found: string[] = [];
  for (let i = 0; i < markdown.length; i++) {
    const c = markdown[i]!;
    if (c === "\\") {
      i++;
      continue;
    }
    if ("[]{}:|".includes(c)) found.push(c);
  }
  return found;
}

describe("a value can inject nothing", () => {
  const value = (v: string, template = "{notes}") =>
    ok(template, { ...DATA, notes: v }).markdown;

  it("line breaks collapse: a value never starts a line (no ::: block)", () => {
    const md = value(
      'x\n:::clause{when="rush"}\r\nINJ\u2028:::',
      "A {notes} B"
    );
    expect(md.split("\n")).toHaveLength(1);
    expect(md).toBe('A x \\:\\:\\:clause\\{when="rush"\\} INJ \\:\\:\\: B');
  });

  it("a | in a table cell is escaped: the row keeps its cells", () => {
    const r = ok(ROWS, {
      ...DATA,
      deposit: 0,
      items: [{ label: "a | b | c", quantity: 1, unit_price: 1 }],
    });
    const row = r.markdown.split("\n")[3]!;
    const cells = (line: string) => line.split(/(?<!\\)\|/).length;
    expect(cells(row)).toBe(cells("| Item | Amount |"));
    expect(row).toBe("| a \\| b \\| c | 0.01 EUR |");
  });

  it("[[ and ]] cannot form a marker, even across two values", () => {
    expect(value("[[entity:abc|Pwned]]")).not.toMatch(/\[\[|\]\]/);
    const md = ok("{notes}{plan}", {
      ...DATA,
      notes: "[",
      plan: "[entity:abc]]",
    }).markdown;
    expect(md).not.toMatch(/\[\[|\]\]/);
    expect(unescapedSpecials(md)).toEqual([]);
  });

  it(":::, ::leaf and :text directives cannot open", () => {
    for (const v of [
      ':::synap-entity{id="x"}',
      '::synap-view{viewId="x"}',
      'see :synap-entity{id="x"}',
    ]) {
      const md = value(v);
      expect(md).not.toMatch(/^:::/m);
      expect(md).not.toMatch(/(?<!\\):[a-z]/);
      expect(unescapedSpecials(md)).toEqual([]);
    }
  });

  it("a backslash in a value cannot cancel an escape", () => {
    const md = value("\\[[entity:x]] \\:::y \\|");
    expect(unescapedSpecials(md)).toEqual([]);
    expect(md).toBe("\\\\\\[\\[entity\\:x\\]\\] \\\\\\:\\:\\:y \\\\\\|");
  });

  it("after a template colon, a value gives a directive no attributes", () => {
    const md = value('synap-entity{id="x"}', "Ref:{notes}");
    expect(md).toBe('Ref:synap-entity\\{id="x"\\}');
    expect(md).not.toMatch(/(?<!\\)\{id=/);
  });

  it("one pass: a value containing {x} is never filled", () => {
    const md = ok("{notes} {plan}", {
      ...DATA,
      notes: "{plan} {number} {{x}} {row.amount}",
      plan: "P",
    }).markdown;
    expect(md).toBe("\\{plan\\} \\{number\\} \\{\\{x\\}\\} \\{row.amount\\} P");
    expect(md).not.toContain("E-2026-014");
    const row = ok(ROWS, {
      ...DATA,
      deposit: 0,
      items: [{ label: "{number}", quantity: 1, unit_price: 1 }],
    }).markdown.split("\n")[3];
    expect(row).toBe("| \\{number\\} | 0.01 EUR |");
  });
});

describe("the grammar statement and the leaf", () => {
  it("states every block, every total and the rounding", () => {
    for (const s of [
      ':::rows{from="items"}',
      ':::totals{from="items" vat_bp="vat_rate"}',
      ':::clause{when="path"}',
      ':::clause{unless="..."}',
      "{totals.subtotal}",
      "{totals.vat}",
      "{totals.total}",
      "{row.amount}",
      "half up",
      "basis points",
    ])
      expect(DOCUMENT_TEMPLATE_GRAMMAR).toContain(s);
  });

  const dir = import.meta.dirname;
  const sources = readdirSync(dir).filter(
    (f) => f.endsWith(".ts") && !f.endsWith(".test.ts")
  );
  const specifiers = sources.flatMap((f) =>
    [
      ...readFileSync(join(dir, f), "utf8").matchAll(
        /^(?:import|export)\b[^;]*?\bfrom\s+"([^"]+)"/gm
      ),
    ].map((m) => [f, m[1]!] as const)
  );

  it("imports nothing outside its own folder", () => {
    expect(sources.length).toBeGreaterThanOrEqual(7);
    // Non-vacuity: the scan sees the imports it must see.
    expect(specifiers).toContainEqual(["render.ts", "./arithmetic.js"]);
    expect(specifiers).toContainEqual(["index.ts", "./types.js"]);
    for (const [file, specifier] of specifiers)
      expect(specifier, file).toMatch(/^\.\/[a-z-]+\.js$/);
    for (const f of sources)
      expect(readFileSync(join(dir, f), "utf8"), f).not.toMatch(
        /\brequire\(|\bimport\(/
      );
  });

  it("has an explicit exports entry", () => {
    const pkg = JSON.parse(
      readFileSync(join(dir, "../../package.json"), "utf8")
    ) as { exports: Record<string, unknown> };
    expect(pkg.exports["./document-template"]).toEqual({
      types: "./dist/document-template/index.d.ts",
      import: "./dist/document-template/index.js",
    });
  });
});

// Runs last (a file's tests run in order): every declared problem code and
// miss kind was produced by some input above. A code no input reaches is a
// dead word a surface would still design for.
describe("reachability", () => {
  it("every problem code and every miss kind is reached", () => {
    expect([...SEEN_PROBLEMS].sort()).toEqual(
      [...DOCUMENT_TEMPLATE_PROBLEM_CODES].sort()
    );
    expect([...SEEN_MISSES].sort()).toEqual(
      [...DOCUMENT_TEMPLATE_MISS_KINDS].sort()
    );
  });
});
