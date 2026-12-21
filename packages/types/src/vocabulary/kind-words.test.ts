/**
 * The kind-word parser. Each row rules out a wrong outcome:
 *  - a plural and a declared synonym name the kind (rules out "only the
 *    singular slug matches");
 *  - "prevent" names no `event` (rules out a substring match);
 *  - "whiteboards road" is a view type plus "road" (rules out "the view
 *    word stays in the search words");
 *  - "list of tasks" names no list view, "lists" does (rules out a common
 *    word taken for a view type);
 *  - a word naming a kind and a view type is the kind;
 *  - a phrase of two words ("action items") is one kind word.
 */
import { describe, expect, it } from "vitest";
import { parseKindWords, type KindWordEntry } from "./kind-words.js";

const CATALOG: KindWordEntry[] = [
  {
    slug: "person",
    displayName: "Person",
    plural: "People",
    synonyms: ["contact"],
  },
  { slug: "event", displayName: "Event" },
  { slug: "finding", displayName: "Finding", plural: "Findings" },
  { slug: "task", displayName: "Task", synonyms: ["action item"] },
  { slug: "table", displayName: "Table" },
];

describe("parseKindWords", () => {
  it("names a kind by its plural and by a declared synonym", () => {
    expect(parseKindWords("people acme", CATALOG)).toMatchObject({
      kinds: ["person"],
      rest: "acme",
    });
    expect(parseKindWords("contacts", CATALOG)).toMatchObject({
      kinds: ["person"],
      rest: "",
    });
  });

  it("matches whole words only", () => {
    expect(parseKindWords("prevent fraud", CATALOG)).toMatchObject({
      kinds: [],
      rest: "prevent fraud",
    });
  });

  it("names a view type and leaves the other words, in their spelling", () => {
    expect(parseKindWords("Whiteboards Road", CATALOG)).toMatchObject({
      viewTypes: ["whiteboard"],
      kinds: [],
      rest: "Road",
    });
  });

  it("takes a common word for a view only in its plural", () => {
    expect(parseKindWords("list of tasks", CATALOG)).toMatchObject({
      viewTypes: [],
      kinds: ["task"],
      rest: "list of",
    });
    expect(parseKindWords("lists", CATALOG).viewTypes).toEqual(["list"]);
  });

  it("gives a word that is both a kind and a view type to the kind", () => {
    expect(parseKindWords("tables", CATALOG)).toMatchObject({
      kinds: ["table"],
      viewTypes: [],
    });
  });

  it("reads a two-word phrase as one kind word", () => {
    expect(parseKindWords("action items due", CATALOG)).toMatchObject({
      kinds: ["task"],
      rest: "due",
    });
  });

  it("still finds view types with an empty catalog", () => {
    expect(parseKindWords("kanban", []).viewTypes).toEqual(["kanban"]);
  });
});
