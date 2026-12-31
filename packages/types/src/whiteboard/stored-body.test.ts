import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { readStoredBoardBody } from "./stored-body.js";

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
    [
      "a content save (since Dec 2025)",
      { ...envelope, store: records, embeddedEntities: [] },
    ],
    [
      "a content save while its list was required (Jan to Sep 2026)",
      { ...envelope, elements: [], store: records },
    ],
    ["tldraw's own snapshot", { store: records, schema }],
    [
      "tldraw's own snapshot, sent as the store",
      { ...envelope, store: { store: records, schema } },
    ],
    ["bare records, which every version could load", records],
    ["an old null in its store", { store: { ...records, "shape:b": null } }],
  ])("%s: its records, nothing left out", (_what, body) => {
    expect(readStoredBoardBody(body)).toEqual({ records, ignored: [] });
  });

  it("an agent's seed, whose records nothing checked: as they are", () => {
    const store = { "shape:hero": { type: "geo", x: 1 }, "page:p": {} };
    expect(readStoredBoardBody({ ...envelope, store }).records).toEqual(store);
  });

  it.each<[string, unknown, string[]]>([
    [
      "an old list with items",
      { ...envelope, elements: [{}], store: records },
      ["elements"],
    ],
    ["an error", { ...records, error: { code: 500 } }, ["error"]],
    ["an unknown object", { store: { ...records, theme: {} } }, ["theme"]],
    ["text", { store: { ...records, note: "x" } }, ["note"]],
    ["a store that is none", { ...records, store: null }, ["store"]],
  ])("with %s beside its records: opens, and names it", (_w, body, ignored) => {
    expect(readStoredBoardBody(body)).toEqual({ records, ignored });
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
    expect(readStoredBoardBody(body)).toEqual({ records: {}, ignored: [] });
  });
});

/** Bodies written by running main's own load and save, before this rule. */
describe("a board a room opened, or drew on, before this rule", () => {
  const { bodies } = JSON.parse(
    readFileSync(new URL("./stored-body.main.json", import.meta.url), "utf8")
  ) as {
    bodies: Array<{ what: string; seed: object; drawn?: object; body: string }>;
  };

  it("there are bodies", () => expect(bodies.length).toBeGreaterThan(30));

  it.each(bodies.map((b) => [b.what, b] as const))("%s", (what, b) => {
    const read = () => readStoredBoardBody(JSON.parse(b.body));
    if (what === "the content door, a list with items: opened") {
      // Nothing on it but a list no board reads: drawing would lose the list.
      expect(read).toThrow(/"elements"/);
      return;
    }
    const seed = b.seed as { store?: { store?: object }; elements?: object[] };
    const seeded = Object.entries(seed.store?.store ?? seed.store ?? seed);
    expect(read().records).toEqual({
      ...Object.fromEntries(seeded.filter(([key]) => /:/.test(key))),
      ...b.drawn,
    });
    if (seed.elements?.length && !seed.store)
      expect(read().ignored).toContain("elements");
  });

  it("a snapshot drawn on: what the outer page replaces is named", () => {
    const b = bodies.find(
      (x) => x.what === "a snapshot in the store: drawn on"
    )!;
    const { records: read, ignored } = readStoredBoardBody(JSON.parse(b.body));
    expect(read["page:page"]).toMatchObject({ name: "Renamed" });
    expect(Object.keys(read)).toEqual(
      expect.arrayContaining(["shape:a", "shape:b"])
    );
    expect(ignored).toEqual(["page:page"]);
  });
});

describe("no record in it, and no empty board: refused, and says why", () => {
  it.each<[string, unknown, RegExp]>([
    ["null", null, /not an object/],
    ["a number", 5, /not an object/],
    ["a list", [shape], /not an object/],
    ["no store in it", { store: null }, /"store"/],
    ["a list for a store", { store: [shape] }, /"store"/],
    ["an error, as text", { error: "NoSuchKey" }, /"error"/],
    ["an error, as an object", { error: { code: 500 } }, /"error"/],
    ["an error in the store", { store: { error: {} } }, /"error"/],
    ["an error beside an empty store", { store: {}, error: {} }, /"error"/],
    ["a nested store that is none", { store: { store: null } }, /"store"/],
    ["a nested store, empty", { store: { store: {} } }, /no empty board/],
    ["an old list alone", { ...envelope, elements: [{ id: "e" }] }, /elements/],
    ["an unknown body", { version: 1 }, /no empty board/],
  ])("%s", (_what, body, why) => {
    expect(() => readStoredBoardBody(body)).toThrow(/not a board/);
    expect(() => readStoredBoardBody(body)).toThrow(why);
  });
});
