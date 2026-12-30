/**
 * The computed-field grammar (`@synap-core/types/derived`): the one parser,
 * the cycle and depth rule, and the hidden-input rule. Each case names the
 * wrong rule it rules out, with its control beside it.
 */
import { describe, expect, it } from "vitest";
import {
  derivedGraphProblem,
  derivedInputs,
  hiddenWithDerived,
  parseDerivedSpec,
  type DerivedField,
} from "./index.js";

const amountPaid: DerivedField = {
  kind: "invoice",
  field: "amount-paid",
  spec: {
    op: "sum",
    kind: "payment",
    link: "payment-invoice",
    field: "payment-amount",
    where: { "payment-status": ["received", null] },
  },
};
const balance: DerivedField = {
  kind: "invoice",
  field: "balance",
  spec: {
    op: "subtract",
    from: "amount",
    minus: ["amount-paid", { field: "holdback", until: "holdback-released" }],
  },
};

describe("parseDerivedSpec", () => {
  it("accepts the invoice declarations", () => {
    expect(parseDerivedSpec(amountPaid.spec).ok).toBe(true);
    expect(parseDerivedSpec(balance.spec).ok).toBe(true);
  });

  it("refuses a free formula, an unknown key, count with a field", () => {
    const formula = parseDerivedSpec({ op: "formula", expr: "amount - paid" });
    expect(formula.ok).toBe(false);
    const extra = parseDerivedSpec({ op: "add", of: ["a"], expr: "x" });
    expect(extra.ok).toBe(false);
    if (!extra.ok) expect(extra.problems[0].path).toBe("derived.expr");
    expect(
      parseDerivedSpec({ op: "count", kind: "payment", link: "l", field: "f" })
        .ok
    ).toBe(false);
    // control: the same count without the field parses
    expect(
      parseDerivedSpec({ op: "count", kind: "payment", link: "l" }).ok
    ).toBe(true);
  });

  it("refuses a sum with no field and a where value that is not a value", () => {
    expect(parseDerivedSpec({ op: "sum", kind: "payment", link: "l" }).ok).toBe(
      false
    );
    expect(
      parseDerivedSpec({
        op: "sum",
        kind: "payment",
        link: "l",
        field: "f",
        where: { s: [{ nested: 1 }] },
      }).ok
    ).toBe(false);
  });
});

describe("derivedGraphProblem (refused when declared)", () => {
  it("a cycle a → b → a is refused; the same pair without the loop passes", () => {
    const a: DerivedField = {
      kind: "deal",
      field: "a",
      spec: { op: "add", of: ["b", "x"] },
    };
    const b: DerivedField = {
      kind: "deal",
      field: "b",
      spec: { op: "add", of: ["a"] },
    };
    expect(derivedGraphProblem([a, b])).toMatch(/reads itself/);
    // control
    const bPlain: DerivedField = { ...b, spec: { op: "add", of: ["x"] } };
    expect(derivedGraphProblem([a, bPlain])).toBeNull();
  });

  it("a cycle ACROSS kinds is refused (an invoice sum reading a payment field that reads the invoice)", () => {
    const paymentShare: DerivedField = {
      kind: "payment",
      field: "payment-amount",
      spec: {
        op: "sum",
        kind: "invoice",
        link: "parent-payment",
        field: "amount-paid",
      },
    };
    expect(derivedGraphProblem([amountPaid, paymentShare])).toMatch(
      /reads itself/
    );
  });

  it("a field reading itself is refused", () => {
    expect(
      derivedGraphProblem([
        { kind: "k", field: "a", spec: { op: "add", of: ["a", "b"] } },
      ])
    ).toMatch(/reads itself/);
  });

  it("the invoice chain (balance reads amount-paid) passes; a fourth link is refused", () => {
    expect(derivedGraphProblem([amountPaid, balance])).toBeNull();
    const c3: DerivedField = {
      kind: "invoice",
      field: "c3",
      spec: { op: "add", of: ["balance"] },
    };
    expect(derivedGraphProblem([amountPaid, balance, c3])).toBeNull();
    const c4: DerivedField = {
      kind: "invoice",
      field: "c4",
      spec: { op: "add", of: ["c3"] },
    };
    expect(derivedGraphProblem([amountPaid, balance, c3, c4])).toMatch(
      /at most 3/
    );
  });
});

describe("hiddenWithDerived (a hidden input never leaks through a computed value)", () => {
  const fields = [amountPaid, balance];

  it("a role that cannot see invoice.amount cannot see invoice.balance", () => {
    const out = hiddenWithDerived(new Set(["invoice.amount"]), fields);
    expect(out.has("invoice.balance")).toBe(true);
    // control: amount-paid does not read amount
    expect(out.has("invoice.amount-paid")).toBe(false);
  });

  it("hiding a payment's amount hides amount-paid AND, through it, balance", () => {
    const out = hiddenWithDerived(new Set(["payment.payment-amount"]), fields);
    expect(out.has("invoice.amount-paid")).toBe(true);
    expect(out.has("invoice.balance")).toBe(true);
  });

  it("a hidden field no declaration reads hides nothing more", () => {
    const out = hiddenWithDerived(new Set(["invoice.notes"]), fields);
    expect([...out]).toEqual(["invoice.notes"]);
  });

  it("the inputs of a declaration are what it reads, link and filters included", () => {
    expect(derivedInputs("invoice", amountPaid.spec).sort()).toEqual([
      "payment.payment-amount",
      "payment.payment-invoice",
      "payment.payment-status",
    ]);
    expect(derivedInputs("invoice", balance.spec).sort()).toEqual([
      "invoice.amount",
      "invoice.amount-paid",
      "invoice.holdback",
      "invoice.holdback-released",
    ]);
  });
});
