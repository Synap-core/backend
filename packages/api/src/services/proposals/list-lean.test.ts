/**
 * `leanListRow`'s summary walk, pure: a long text inside an array, and a row
 * whose texts are all short coming back as the same object.
 */
import { describe, it, expect } from "vitest";
import {
  LIST_LEAN_OPERATIONS_MAX,
  LIST_SUMMARY_TEXT_MAX,
  leanListRow,
} from "./list-lean.js";
import { withProposalClass } from "../../routers/hub-protocol/rest/_codecs/proposal.js";

const LONG = "x".repeat(LIST_SUMMARY_TEXT_MAX + 1);

describe("leanListRow — summary", () => {
  it("an array item holding a long text becomes null, the array keeps its order", () => {
    const row = { data: { parts: ["short", LONG, "end"] } };
    const out = leanListRow(row, { texts: true });
    expect(out.data).toEqual({ parts: ["short", null, "end"] });
    expect(out.listOmitted).toEqual({ texts: ["data.parts[1]"] });
    // The stored row is never changed.
    expect(row.data.parts[1]).toBe(LONG);
  });

  it("a text at the bound stays; a row with no long text is returned as it was", () => {
    const row = {
      data: { title: "x".repeat(LIST_SUMMARY_TEXT_MAX) },
      review: { changes: [{ field: "title", after: "Short" }] },
    };
    expect(leanListRow(row, { texts: true })).toBe(row);
  });

  it("without texts, a long text stays", () => {
    const row = { data: { content: LONG } };
    expect(leanListRow(row)).toBe(row);
  });
});

describe("leanListRow — the apply receipt", () => {
  const rowWith = (count: number) => {
    const data = {
      summary: "Import",
      materialized: {
        entityIds: ["e1"],
        receipt: Array.from({ length: count }, (_, opIndex) => ({
          key: `e${opIndex}`,
          opIndex,
          op: "create_entity",
          state: "landed",
        })),
      },
    };
    return { data, request: { data } };
  };

  it("past the bound it is left out of both payloads and counted, the rest of the record stays", () => {
    const count = LIST_LEAN_OPERATIONS_MAX + 1;
    const row = rowWith(count);
    const out = leanListRow(row);
    const lean = { summary: "Import", materialized: { entityIds: ["e1"] } };
    expect(out.data).toEqual(lean);
    expect(out.request).toEqual({ data: lean });
    expect(out.listOmitted).toEqual({ receipt: count });
    // The stored row is never changed.
    expect(row.data.materialized.receipt).toHaveLength(count);
  });

  it("at the bound it stays", () => {
    const row = rowWith(LIST_LEAN_OPERATIONS_MAX);
    expect(leanListRow(row)).toBe(row);
  });
});

describe("leanListRow: a removal of many records", () => {
  const rowWith = (count: number) => {
    const pack = {
      schema: "delete_pack/1",
      batchId: "b",
      total: count,
      kinds: [{ kind: "note", count }],
      items: Array.from({ length: count }, (_, i) => ({
        ref: `r${i}`,
        name: `Record ${i}`,
        kind: "note",
      })),
    };
    return {
      data: {
        summary: "Delete",
        data: pack,
        outcomes: { r0: { outcome: "applied", at: "2026-12-29" } },
      },
      request: { data: pack },
    };
  };

  it("past the bound, a list row says how many and never carries them", () => {
    const row = rowWith(LIST_LEAN_OPERATIONS_MAX + 1);
    const out = leanListRow(row);
    const sent = JSON.parse(JSON.stringify(out)) as Record<string, any>;
    expect(sent.listOmitted).toEqual({ items: LIST_LEAN_OPERATIONS_MAX + 1 });
    expect(JSON.stringify(sent)).not.toContain("Record 5");
    expect(sent.data.outcomes).toBeUndefined();
    expect(sent.data.data).toMatchObject({
      total: LIST_LEAN_OPERATIONS_MAX + 1,
      kinds: [{ kind: "note", count: LIST_LEAN_OPERATIONS_MAX + 1 }],
    });
    expect(row.data.data.items).toHaveLength(LIST_LEAN_OPERATIONS_MAX + 1);
  });

  it("a list of whole proposals leaves them out too, and nothing else", () => {
    const row = { ...rowWith(LIST_LEAN_OPERATIONS_MAX + 1), status: "pending" };
    const sent = JSON.stringify(withProposalClass(row));
    expect(sent).not.toContain("Record 5");
    expect(sent).toContain(`"total":${LIST_LEAN_OPERATIONS_MAX + 1}`);
    const operations = Array.from(
      { length: LIST_LEAN_OPERATIONS_MAX + 1 },
      (_, i) => ({ op: "create_entity", ref: `e${i}` })
    );
    expect(
      withProposalClass({ status: "pending", data: { operations } }).data
    ).toEqual({ operations });
  });

  it("the counts a list shows are its records', whatever the row says", () => {
    const row = rowWith(LIST_LEAN_OPERATIONS_MAX + 1);
    row.data.data.total = 1;
    row.data.data.kinds = [];
    expect(leanListRow(row).data.data).toMatchObject({
      total: LIST_LEAN_OPERATIONS_MAX + 1,
      kinds: [{ kind: "note", count: LIST_LEAN_OPERATIONS_MAX + 1 }],
    });
  });

  it("a small one is whole", () => {
    const row = rowWith(3);
    expect(leanListRow(row)).toBe(row);
  });
});
