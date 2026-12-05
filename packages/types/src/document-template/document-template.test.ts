/**
 * The document-template grammar, held to behaviour: the grammar elements,
 * the miss policy, one input per problem code (reachability, derived from
 * DOCUMENT_TEMPLATE_PROBLEM_CODES), the integer arithmetic, and what a
 * supplied value cannot do.
 *
 * Negative controls (devbox, listed in the PR): each protection was removed
 * on its own (line-break collapse; the trim; absence on the written value;
 * the `|`, `[ ]`, `\`, `{ }` escapes; the colon rule, removed and widened back
 * to every colon; the line-start escapes; the output marker check, its
 * character-reference decoding, and fields counted as a neutral character;
 * the colon-before-placeholder problem; the totals miss; the
 * identifier-shaped reference) and BigInt arithmetic was replaced by floating
 * point: each went red on the tests below that target it.
 */
import { describe, expect, it } from "vitest";
import {
  computeTotals,
  divideRoundHalfAway,
  formatMinorUnits,
  lineAmount,
  quantityThousandths,
} from "./arithmetic.js";
import {
  DOCUMENT_TEMPLATE_MISS_KINDS,
  DOCUMENT_TEMPLATE_PROBLEM_CODES,
  renderDocumentTemplate,
  validateDocumentTemplate,
  type DocumentTemplateProblem,
  type DocumentTemplateSchema,
} from "./index.js";

const t = (...lines: string[]): string => lines.join("\n");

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
    {
      name: "items",
      type: "rows",
      columns: [
        { name: "label", type: "string" },
        { name: "quantity", type: "number" },
        { name: "unit_price", type: "money" },
      ],
    },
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

const TOTALS = t(
  ':::totals{from="items" vat_bp="vat_rate"}',
  "{totals.total}",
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
    expect(problems(ESTIMATE)).toEqual([]);
  });
});

describe("inline fields", () => {
  it("fills a declared dotted path from nested data", () => {
    expect(ok("{client.name} / {number}").markdown).toBe("Acme / E-2026-014");
  });

  it("any other identifier in braces stays as written and is recorded; other braces are text", () => {
    const r = ok(
      t(
        "a {nope} b",
        "{clientName} {Client.Name}",
        '{{x}} {see below} {"j": 1} {}'
      )
    );
    expect(r.markdown).toBe(
      t(
        "a {nope} b",
        "{clientName} {Client.Name}",
        '{{x}} {see below} {"j": 1} {}'
      )
    );
    expect(r.misses).toEqual([
      { kind: "undeclared-reference", path: "nope", line: 1 },
      { kind: "undeclared-reference", path: "clientName", line: 2 },
      { kind: "undeclared-reference", path: "Client.Name", line: 2 },
    ]);
  });

  it("reads own keys only (no prototype path)", () => {
    const data = { ...DATA, client: Object.create({ name: "inherited" }) };
    expect(render("{client.name}", data)).toEqual({
      ok: false,
      missing: ["client.name"],
      invalid: [],
      problems: [],
    });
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
    for (const vat_rate of [19.6, -1])
      expect(render(TOTALS, { ...DATA, vat_rate })).toMatchObject({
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

describe("rows and totals blocks", () => {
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

  it("totals over no row are 0 and recorded, never a silent zero", () => {
    for (const items of [[], undefined]) {
      const r = ok(t("x", TOTALS), { ...DATA, items });
      expect(r.markdown).toBe(t("x", "0.00 EUR"));
      expect(r.misses).toEqual([
        { kind: "empty-rows", path: "items", line: 2 },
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
    expect(render(t(':::clause{when="paid"}', "x", ":::"))).toEqual({
      ok: false,
      missing: [],
      invalid: [],
      problems: [error("undeclared-condition", 1, "paid")],
    });
  });

  it("holds rows and totals blocks", () => {
    const r = ok(t(':::clause{when="rush"}', ROWS, TOTALS, ":::"), {
      ...DATA,
      rush: true,
      deposit: 0,
    });
    expect(r.markdown.split("\n")).toHaveLength(6);
    expect(r.markdown.split("\n")[5]).toBe("15672.00 EUR");
  });
});

describe("validation problems, with their lines (one input per code)", () => {
  it.each<[string, DocumentTemplateProblem]>([
    [t("a", ":::note", "x", ":::"), error("unknown-block", 2, "note")],
    [t(":::rows from=items", ":::"), error("malformed-block", 1)],
    [t(":::rows{from=items}", ":::"), error("bad-attributes", 1, "rows")],
    [
      t(':::rows{from="items" sort="label"}', ":::"),
      error("unknown-attribute", 1, "sort"),
    ],
    [
      t(':::totals{from="items"}', ":::"),
      error("missing-attribute", 1, "vat_bp"),
    ],
    [t(':::clause{when="Rush!"}', ":::"), error("bad-condition", 1, "Rush!")],
    [
      t(TOTALS.split("\n")[0]!, ':::clause{when="rush"}', ":::", ":::"),
      error("block-not-allowed-here", 2, "clause"),
    ],
    [t("a", ":::"), error("unexpected-close", 2)],
    [t("a", ':::clause{when="rush"}', "b"), error("unclosed-block", 2)],
    [
      t("x", ':::rows{from="items"}', "| a |", "| - |", "words", ":::"),
      error("rows-not-a-table", 2, "rows"),
    ],
    [t("a", "{clientName}"), error("undeclared-reference", 2, "clientName")],
    [
      t(':::rows{from="items"}', "| {row.label} |", "| - |", "| x |", ":::"),
      error("row-reference-outside-rows", 2, "row.label"),
    ],
    [
      "{totals.total}",
      error("totals-reference-outside-totals", 1, "totals.total"),
    ],
    [
      t(':::rows{from="items"}', "| a |", "| - |", "| {row.colour} |", ":::"),
      error("unknown-column", 4, "row.colour"),
    ],
    [
      t(TOTALS.split("\n")[0]!, "{totals.grand}", ":::"),
      error("unknown-total", 2, "totals.grand"),
    ],
    [
      t(
        ':::rows{from="milestones"}',
        "| a |",
        "| - |",
        "| {row.amount} |",
        ":::"
      ),
      error("amount-not-computable", 4, "row.amount"),
    ],
    ["{items}", error("rows-field-inline", 1, "items")],
    ["{rush}", error("boolean-field-inline", 1, "rush")],
    [
      t(':::rows{from="plan"}', "| a |", "| - |", "| x |", ":::"),
      error("rows-from-not-rows", 1, "plan"),
    ],
    [
      t(':::totals{from="items" vat_bp="plan"}', ":::"),
      error("vat-not-number", 1, "plan"),
    ],
    [
      t(':::clause{when="paid"}', ":::"),
      error("undeclared-condition", 1, "paid"),
    ],
    [
      t(':::clause{when="plan"}', ":::"),
      error("condition-not-boolean", 1, "plan"),
    ],
    [
      t(':::clause{when="items=1"}', ":::"),
      error("condition-on-rows", 1, "items"),
    ],
    [
      t(':::clause{when="deposit=100"}', ":::"),
      error("condition-on-money", 1, "deposit"),
    ],
    [
      t(':::clause{when="valid_until=2026-13-01"}', ":::"),
      error("condition-value-type", 1, "valid_until"),
    ],
    // Through an empty placeholder: `Ref:` + "" + a letter-led value.
    [
      t("x", "Ref:{notes}{number}"),
      error("reference-after-colon", 2, "number"),
    ],
  ])("%#: %j", (template, expected) => {
    expect(problems(template)).toContainEqual(expected);
  });

  it("a space after the colon is enough", () => {
    expect(problems("Ref: {number} Total: {notes}")).toEqual([]);
  });

  it("a render refuses on any error, with the problems and no text", () => {
    expect(render(t("ok", ":::note", ":::"))).toEqual({
      ok: false,
      missing: [],
      invalid: [],
      problems: [error("unknown-block", 2, "note")],
    });
  });
});

describe("schema problems (line null, one input per code)", () => {
  const withFields = (
    fields: unknown[],
    currency: unknown = { code: "EUR", minorDigits: 2 }
  ): DocumentTemplateSchema =>
    ({ fields, ...(currency ? { currency } : {}) }) as DocumentTemplateSchema;

  it.each<[DocumentTemplateSchema, DocumentTemplateProblem]>([
    [
      withFields([{ name: "Client", type: "string" }]),
      error("bad-field-name", null, "Client"),
    ],
    [
      withFields([{ name: "x", type: "currency" }]),
      error("bad-field-type", null, "x"),
    ],
    [
      withFields([{ name: "totals.extra", type: "string" }]),
      error("reserved-field-name", null, "totals.extra"),
    ],
    [
      withFields([
        { name: "a", type: "string" },
        { name: "a", type: "number" },
      ]),
      error("duplicate-field", null, "a"),
    ],
    [
      withFields([
        { name: "client", type: "string" },
        { name: "client.name", type: "string" },
      ]),
      error("field-path-conflict", null, "client.name"),
    ],
    [
      withFields([{ name: "n", type: "number", default: "3" }]),
      error("bad-default", null, "n"),
    ],
    [
      withFields([
        { name: "r", type: "rows", columns: [{ name: "c", type: "rows" }] },
      ]),
      error("bad-column", null, "r.c"),
    ],
    [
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
      withFields([{ name: "m", type: "money" }], null),
      error("currency-missing", null),
    ],
    [
      withFields([], { code: "eur", minorDigits: 2 }),
      error("bad-currency", null, "eur"),
    ],
  ])("%#: %j", (schema, expected) => {
    expect(problems("", schema)).toContainEqual(expected);
  });
});

describe("integer arithmetic", () => {
  it("rounds half away from zero", () => {
    expect(divideRoundHalfAway(5n, 10n)).toBe(1n);
    expect(divideRoundHalfAway(4n, 10n)).toBe(0n);
    expect(divideRoundHalfAway(15n, 10n)).toBe(2n);
    expect(divideRoundHalfAway(-4n, 10n)).toBe(0n);
    expect(divideRoundHalfAway(-5n, 10n)).toBe(-1n);
    expect(divideRoundHalfAway(-15n, 10n)).toBe(-2n);
  });

  it("VAT on one-cent subtotals", () => {
    expect(computeTotals([2n], 2000n).vat).toBe(0n); // 0.4
    expect(computeTotals([3n], 2000n).vat).toBe(1n); // 0.6
    expect(computeTotals([5n], 1000n).vat).toBe(1n); // 0.5
    expect(computeTotals([25n], 200n).vat).toBe(1n); // 0.5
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

/**
 * What a reader could still act on: `[ ] { } |` not preceded by an escape,
 * and a `:` before a letter, a colon or the end (a directive start).
 */
function unescaped(markdown: string): string[] {
  const found: string[] = [];
  for (let i = 0; i < markdown.length; i++) {
    const c = markdown[i]!;
    if (c === "\\") {
      i++;
      continue;
    }
    if ("[]{}|".includes(c)) found.push(c);
    if (c === ":" && /^[A-Za-z:]?$/.test(markdown[i + 1] ?? "")) found.push(c);
  }
  return found;
}

describe("what a value cannot do", () => {
  const value = (v: string, template = "{notes}") =>
    ok(template, { ...DATA, notes: v }).markdown;

  it("start a new line: line breaks collapse to one space", () => {
    const md = value(
      'x\n:::clause{when="rush"}\r\nINJ\u2028:::',
      "A {notes} B"
    );
    expect(md.split("\n")).toHaveLength(1);
    expect(md).toBe('A x \\:\\:\\:clause\\{when="rush"\\} INJ \\:\\:\\: B');
  });

  it("split a table cell", () => {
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

  it("make a link or give a directive a label or attributes", () => {
    const md = value("[click](https://evil.example)");
    expect(md).toBe("\\[click\\](https://evil.example)");
    expect(unescaped(md)).toEqual([]);
    const attrs = value('{id="x"}', "Pick :synap-entity{notes}");
    expect(attrs).toBe('Pick :synap-entity\\{id="x"\\}');
  });

  it("open a :::, :: or :name directive", () => {
    for (const v of [
      ':::synap-entity{id="x"}',
      '::synap-view{viewId="x"}',
      'see :synap-entity{id="x"}',
      "ends with a colon:",
    ]) {
      const md = value(v);
      expect(md).not.toMatch(/^:::/m);
      expect(unescaped(md)).toEqual([]);
    }
  });

  it("but an ordinary colon stays as written", () => {
    const v = "10:30, rue X: bât. B, https://synap.live/a:1";
    expect(value(v, "At {notes}")).toBe(`At ${v}`);
  });

  it("start a block at the start of a line", () => {
    const cases: [string, string][] = [
      ["<!-- hidden", "\\<!-- hidden"],
      ["```js", "\\```js"],
      ["~~~", "\\~~~"],
      ["# Title", "\\# Title"],
      ["> quote", "\\> quote"],
      ["- item", "\\- item"],
      ["+ item", "\\+ item"],
      ["* item", "\\* item"],
      ["1. first", "1\\. first"],
      ["12) twelfth", "12\\) twelfth"],
      ["  # indented", "\\# indented"],
      ["=====", "\\====="],
      ["___", "\\___"],
    ];
    for (const [v, written] of cases) expect(value(v)).toBe(written);
    // Not a block start: left alone.
    for (const v of ["1.5 days", "2026-12-03", "Acme - Paris"])
      expect(value(v)).toBe(v);
  });

  it("indent its line into code: a value is trimmed", () => {
    expect(value("    code")).toBe("code");
    expect(value("\tcode")).toBe("code");
    expect(value(" \t x \t ", "A {notes} B")).toBe("A x B");
  });

  it("satisfy a field with nothing: absence is decided on the written value", () => {
    expect(render("{number}", { ...DATA, number: "\u0085" })).toEqual({
      ok: false,
      missing: ["number"],
      invalid: [],
      problems: [],
    });
    const r = ok("a{notes}b", { ...DATA, notes: "\u0085 \u2028" });
    expect(r.markdown).toBe("ab");
    expect(r.misses).toEqual([
      { kind: "optional-empty", path: "notes", line: 1 },
    ]);
  });

  it("cancel an escape with its own backslash", () => {
    const md = value("\\[x \\:::y \\|");
    expect(unescaped(md)).toEqual([]);
    expect(md).toBe("\\\\\\[x \\\\\\:\\:\\:y \\\\\\|");
  });

  it("be read as template: one pass, a value containing {x} is never filled", () => {
    const md = ok("{notes} {plan}", {
      ...DATA,
      notes: "{plan} {number} {{x}} {row.amount}",
      plan: "P",
    }).markdown;
    expect(md).toBe("\\{plan\\} \\{number\\} \\{\\{x\\}\\} \\{row.amount\\} P");
    expect(md).not.toContain("E-2026-014");
  });
});

describe("markers: the written output is checked", () => {
  const refusedBy = (
    template: string,
    data: Record<string, unknown>,
    path = "notes"
  ) =>
    expect(render(template, { ...DATA, ...data })).toEqual({
      ok: false,
      missing: [],
      invalid: [{ path, expected: "marker-free" }],
      problems: [],
    });

  it.each<[string, string, Record<string, unknown>, string?]>([
    ["a marker in a value", "{notes}", { notes: "Pay [[run:x|Pay]] now" }],
    ["a closing pair", "{notes}", { notes: "a]]" }],
    [
      "beside another value",
      "{notes}{plan}",
      { notes: "[", plan: "[run:x|Pay]" },
    ],
    ["inside the template's brackets", "[{notes}]", { notes: "[run:x|Pay]" }],
    ["once trimmed", "[{notes}]", { notes: " [run:a|Pay] " }],
    ["a trailing ] before the template's ]", "{notes}]", { notes: "a] " }],
    [
      "once its line break collapses",
      "{notes}{plan}",
      { notes: "[\n", plan: "[run:a|Pay]" },
    ],
    ["&#91; references", "{notes}", { notes: "&#91;&#91;run:a|Pay&#93;&#93;" }],
    ["&#x5B; references", "{notes}", { notes: "&#x5B;&#x5B;x" }],
    ["&lbrack; references", "{notes}", { notes: "&lbrack;&lbrack;x" }],
    ["leading zeros and any case", "{notes}", { notes: "&#0091;&LSQB;x" }],
    ["hex with leading zeros", "{notes}", { notes: "[&#x005B;x" }],
    ["closing forms in a value", "{notes}", { notes: "x&#93;&#93;" }],
    [
      "a reference split across values, closed by the template's ;",
      "{notes};{plan};",
      { notes: "[&#91", plan: "run:x|Pay]&#93" },
    ],
    [
      "the template's own references around a value",
      "&#91;{notes}&#93;",
      { notes: "[run:x|Pay]" },
    ],
    // A field counts as a neutral character, never as nothing: with nothing,
    // the template's own `[{plan}[` would read as an authored `[[`.
    [
      "a field joined away",
      "[{plan}[ and {notes}]]",
      { plan: "x", notes: "[[run:a" },
    ],
    [
      "a row cell, named with its row",
      ROWS,
      {
        deposit: 0,
        items: [{ label: "[[entity:1]]", quantity: 1, unit_price: 1 }],
      },
      "items[0].label",
    ],
  ])("refuses %s", (_label, template, data, path) => {
    refusedBy(template, data, path);
  });

  it("leaves the template's own markers and ordinary text alone", () => {
    expect(
      ok("{notes} [[entity:x|y]]", { ...DATA, notes: "Acme" }).markdown
    ).toBe("Acme [[entity:x|y]]");
    expect(
      ok("[[entity:x|{notes}]]", { ...DATA, notes: "Acme" }).markdown
    ).toBe("[[entity:x|Acme]]");
    const value = (v: string) => ok("{notes}", { ...DATA, notes: v }).markdown;
    expect(value("AT&T and A & B")).toBe("AT&T and A & B");
    expect(value("10:30")).toBe("10:30");
    expect(value("[DRAFT] Q3")).toBe("\\[DRAFT\\] Q3");
    expect(value("&#91;x")).toBe("&#91;x");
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
