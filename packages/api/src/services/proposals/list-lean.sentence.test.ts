/**
 * What a request changes, said from a row a list CUT: the rows here are cut by
 * `leanListRow` itself, so the sentence is held to the shape the list really
 * sends. A text left out is never a field cleared, and a request whose
 * operations are left out is said to be large, never counted from what is left.
 */
import { describe, expect, it } from "vitest";
import {
  changeSentence,
  type ChangeSentenceRow,
} from "@synap-core/types/proposals";
import {
  LIST_LEAN_OPERATIONS_MAX,
  LIST_SUMMARY_TEXT_MAX,
  leanListRow,
} from "./list-lean.js";

const LONG = "x".repeat(LIST_SUMMARY_TEXT_MAX + 1);
const said = (row: ChangeSentenceRow) =>
  changeSentence([leanListRow(row, { texts: true })]);

const id = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

const update = (before: string, after: string): ChangeSentenceRow => {
  const data = { properties: { brief: after } };
  return {
    targetType: "entity",
    targetId: id(1),
    targetName: "Launch",
    targetProfileSlug: "task",
    proposalType: "update",
    data: { changeType: "update", data },
    request: { data },
    review: {
      changes: [
        { path: "properties.brief", operation: "update", before, after },
      ],
    },
  };
};

const pack = (briefs: string[]): ChangeSentenceRow => {
  const items = briefs.map((brief, i) => ({
    ref: id(i + 1),
    id: id(i + 1),
    subject: { kind: "task", name: null },
    patch: { properties: { brief } },
    before: { properties: { brief: "Old" } },
  }));
  const data = { schema: 1, batchId: id(9), items };
  return {
    targetType: "entity",
    targetId: id(9),
    proposalType: "update_pack",
    data: { data },
    request: { data },
    review: { changes: [] },
  };
};

const imported = (notes: number): ChangeSentenceRow => {
  const operations = Array.from({ length: notes }, (_, i) => ({
    op: "create_entity",
    ref: `n${i}`,
    profileSlug: "note",
    title: `Note ${i}`,
  }));
  const data = { operations, reimport: { files: 239 } };
  return {
    targetType: "entity",
    targetId: id(1),
    proposalType: "import.graph",
    data,
    request: { data },
    review: { changes: [], graph: { entities: [], relations: [] } },
  };
};

describe("a sentence from a row the list cut short", () => {
  it("a long new text left out is a change, never a field cleared", () => {
    expect(said(update("Old", LONG))).toBe(
      "Changes the brief of the task “Launch”"
    );
  });

  it("two long texts left out are not said to be the same", () => {
    expect(said(update(LONG, `${LONG}y`))).toBe(
      "Changes the brief of the task “Launch”"
    );
  });

  it("a pack still counts the items whose text was left out", () => {
    expect(said(pack(["New", LONG, LONG]))).toBe(
      "Changes the brief of 3 tasks"
    );
  });

  it("operations left out: large, with the pod's own count", () => {
    const n = LIST_LEAN_OPERATIONS_MAX + 2371;
    expect(said(imported(n))).toBe(
      "Import 239 files, a large request of 2,471 parts"
    );
  });

  it("in a group too, nothing is counted from the part that is left", () => {
    const cut = leanListRow(imported(LIST_LEAN_OPERATIONS_MAX + 1));
    const small = imported(2);
    expect(changeSentence([cut, small])).toBe(
      "Adds 2 notes; 1 request: Import 239 files, a large request of 101 parts"
    );
  });

  it("a text whose place cannot be found: said to be cut, no field named", () => {
    const row = {
      ...update("Old", "New"),
      listOmitted: { texts: ["data.data.properties.billing.city"] },
    };
    expect(changeSentence([row])).toMatch(
      /, with parts too long to show here$/
    );
  });

  it("many records to delete: the pod's counts, less those left out", () => {
    const items = Array.from({ length: 200 }, (_, i) => ({
      ref: id(i),
      name: null,
      kind: "note",
    }));
    const data = {
      schema: "delete_pack/1",
      batchId: id(9),
      total: 200,
      kinds: [{ kind: "note", count: 200 }],
      items,
    };
    const row: ChangeSentenceRow = {
      targetType: "entity",
      proposalType: "delete_pack",
      data: { data, dispositions: { [id(3)]: { status: "reject" } } },
      request: { data },
    };
    expect(said(row)).toBe("Deletes 199 notes");
  });
});
