import { describe, expect, it } from "vitest";
import { storedBoardRecords } from "./stored-body.js";

const shape = { typeName: "shape", id: "shape:a", type: "geo" };
const records = { "shape:a": shape };
const envelope = { version: 1, category: "canvas" };

describe("a board's stored body", () => {
  it.each<[string, unknown]>([
    ["saved", { store: records }],
    ["saved by the content door", { ...envelope, store: records }],
    ["tldraw's snapshot", { store: records, schema: { v: 1 } }],
    ["that snapshot, nested", { store: { store: records, schema: { v: 1 } } }],
    ["bare records", records],
    ["bare records beside an old list", { ...records, elements: [{}] }],
    ["an old null among them", { store: { ...records, "shape:gone": null } }],
  ])("%s: its records", (_what, body) => {
    expect(storedBoardRecords(body)).toEqual(records);
  });

  it.each<[string, unknown]>([
    ["a new board", {}],
    ["emptied by the place door", { store: {} }],
    ["the content door's body with no records", envelope],
    ["the same with an empty old list", { ...envelope, elements: [] }],
  ])("%s: empty", (_what, body) => {
    expect(storedBoardRecords(body)).toEqual({});
  });

  it.each<[string, unknown]>([
    ["null", null],
    ["a number", 5],
    ["a list", [shape]],
    ["no store in it", { store: null }],
    ["a list for a store", { store: [shape] }],
    ["an error, as text", { error: "NoSuchKey" }],
    ["an error, as an object", { error: { code: 500 } }],
    ["an error beside records", { ...records, error: { code: 500 } }],
    ["an error in the store", { store: { error: { code: 500 } } }],
    ["something else among the records", { store: { ...records, x: "y" } }],
    ["a nested store that is no board", { store: { store: null } }],
    ["a nested store with more in it", { store: { store: records, x: 1 } }],
    ["nested twice", { store: { store: { store: records } } }],
    ["nothing but nulls", { store: { "shape:a": null } }],
    ["an old list and no records", { ...envelope, elements: [{ id: "e" }] }],
    ["an unknown body", { version: 1 }],
  ])("%s: refused", (_what, body) => {
    expect(() => storedBoardRecords(body)).toThrow(/not a board/);
  });
});
