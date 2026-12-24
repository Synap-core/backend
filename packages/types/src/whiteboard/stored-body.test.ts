import { describe, expect, it } from "vitest";
import { storedBoardRecords } from "./stored-body.js";

const shape = { typeName: "shape", id: "shape:a", type: "geo" };
const records = {
  "document:document": { typeName: "document", id: "document:document" },
  "page:page": { typeName: "page", id: "page:page" },
  "shape:a": shape,
};
const envelope = { version: 1, category: "canvas" };
const schema = { schemaVersion: 2, sequences: {} };

/** Every shape anything ever wrote, by what wrote it. */
describe("a board opens", () => {
  it.each<[string, unknown]>([
    ["an open board's save (since Feb 2026)", { store: records }],
    ["the place door's write to a closed board", { store: records }],
    [
      "a content save (since Dec 2025)",
      { ...envelope, store: records, embeddedEntities: [] },
    ],
    [
      "a content save while its list was required (Jan to Sep 2026)",
      { ...envelope, elements: [], store: records },
    ],
    [
      "a content save with a list nothing reads",
      { ...envelope, elements: [{ id: "e" }], store: records },
    ],
    ["tldraw's own snapshot", { store: records, schema }],
    [
      "tldraw's own snapshot, sent as the store",
      { ...envelope, store: { store: records, schema } },
    ],
    ["bare records, which every version could load", records],
    ["bare records beside an old list", { ...records, elements: [{}] }],
    [
      "a store with an old null in it",
      { store: { ...records, "shape:b": null } },
    ],
  ])("%s: its records", (_what, body) => {
    expect(storedBoardRecords(body)).toEqual(records);
  });

  it("an agent's seed, whose records nothing checked: as they are", () => {
    const store = { "shape:hero": { type: "geo", x: 1 }, "page:p": {} };
    expect(storedBoardRecords({ ...envelope, store })).toEqual(store);
  });

  it.each<[string, unknown]>([
    ["a new board (default, a space's or a project's, `views.create`)", {}],
    ["emptied by the place door", { store: {} }],
    ["a content save of no records", { ...envelope, store: {} }],
    ["a content save sent no store", envelope],
    ["the same with its list, once required", { ...envelope, elements: [] }],
    [
      "the same with the records it names",
      { ...envelope, elements: [], embeddedEntities: ["e1"] },
    ],
  ])("%s: empty", (_what, body) => {
    expect(storedBoardRecords(body)).toEqual({});
  });
});

describe("anything else is refused, and says why", () => {
  it.each<[string, unknown, RegExp]>([
    ["null", null, /not an object/],
    ["a number", 5, /not an object/],
    ["a list", [shape], /not an object/],
    ["no store in it", { store: null }, /store is not an object/],
    ["a list for a store", { store: [shape] }, /store is not an object/],
    ["an error, as text", { error: "NoSuchKey" }, /"error"/],
    ["an error, as an object", { error: { code: 500 } }, /"error"/],
    ["an error beside records", { ...records, error: {} }, /"error"/],
    ["an error in the store", { store: { error: {} } }, /"error"/],
    ["text among the records", { store: { ...records, x: "y" } }, /"x"/],
    ["a nested store that is none", { store: { store: null } }, /no record/],
    ["a nested store, empty", { store: { store: {} } }, /no record/],
    ["a nested store with more", { store: { store: {}, x: 1 } }, /"store"/],
    ["nested twice", { store: { store: { store: records } } }, /"store"/],
    ["nothing but nulls", { store: { "shape:a": null } }, /no record/],
    [
      "an old list and no records",
      { ...envelope, elements: [{ id: "e" }] },
      /old list of elements/,
    ],
    ["an unknown body", { version: 1 }, /"version"/],
  ])("%s", (_what, body, why) => {
    expect(() => storedBoardRecords(body)).toThrow(/not a board/);
    expect(() => storedBoardRecords(body)).toThrow(why);
  });
});
