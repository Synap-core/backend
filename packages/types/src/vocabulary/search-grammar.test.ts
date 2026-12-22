/**
 * The search grammar (`./search-grammar.ts`). Each fixture row names the
 * wrong reading it rules out; a row that rules out nothing is not here.
 * Each row was written from the rule first, then checked against one
 * evaluation of the module (21 Dec 2026).
 */
import { describe, expect, it } from "vitest";
import type { KindWordEntry } from "./kind-words.js";
import {
  parseSearchQuery,
  SEARCH_FILTER_KEYS,
  SEARCH_SCOPES,
  SEARCH_SIGNS,
  searchWords,
  type ParsedSearchQuery,
} from "./search-grammar.js";

const CATALOG: KindWordEntry[] = [
  {
    slug: "person",
    displayName: "Person",
    plural: "People",
    synonyms: ["contact"],
  },
  { slug: "event", displayName: "Event" },
  { slug: "task", displayName: "Task", synonyms: ["action item"] },
];

const NONE = { status: [], tags: [] };

type Row = [
  input: string,
  rulesOut: string,
  expected: Partial<ParsedSearchQuery>,
];

const ROWS: Row[] = [
  // ── Scopes and signs ──
  [
    "e: road",
    "a scope prefix left in the words",
    { scope: "entities", sign: null, rest: "road", terms: ["road"] },
  ],
  [
    "entity:road",
    "only the first prefix of a scope opening it",
    { scope: "entities", rest: "road" },
  ],
  [
    "E: road",
    "a case-insensitive prefix (the client's table is case-sensitive)",
    { scope: null, rest: "E: road", terms: ["e", "road"] },
  ],
  [
    "e:status:open",
    "a scope's words left unread",
    { scope: "entities", filters: { status: ["open"], tags: [] }, rest: "" },
  ],
  [
    "> summarize people",
    "a client-only scope's words read as kinds",
    { scope: "run", kinds: [], rest: "summarize people" },
  ],
  [
    "@ana people",
    "a mention's words read as kinds",
    { sign: "mention", kinds: [], rest: "ana people" },
  ],
  [
    "#doc",
    "`#` read as a word",
    { sign: "chips", rest: "doc", terms: ["doc"] },
  ],
  [" ? ", "`?` alone not the grammar sign", { sign: "grammar", rest: "" }],
  [
    "what is this?",
    "a trailing `?` taken for the grammar sign",
    { sign: null, rest: "what is this?" },
  ],
  // ── Filters ──
  [
    "status:open tasks",
    "a filter left in the words; kind words not read after a filter",
    {
      filters: { status: ["open"], tags: [] },
      kinds: ["task"],
      rest: "",
      terms: [],
    },
  ],
  [
    "tag:urgent tags:q4 tag:urgent",
    "the alias `tags:` unread; a repeated value counted twice",
    { filters: { status: [], tags: ["urgent", "q4"] } },
  ],
  [
    'status:"in progress" acme',
    "a quoted filter value cut at its space",
    { filters: { status: ["in progress"], tags: [] }, rest: "acme" },
  ],
  [
    "owner:me road",
    "an unknown key dropped or raised as an error",
    { filters: NONE, rest: "owner:me road", terms: ["owner", "me", "road"] },
  ],
  [
    "status:",
    "a key with no value taken for an empty filter",
    { filters: NONE, rest: "status:", terms: ["status"] },
  ],
  [
    "10:30 standup",
    "a time read as a filter",
    { filters: NONE, rest: "10:30 standup" },
  ],
  // ── Phrases ──
  [
    '"people" acme',
    "a kind word inside quotes taken for the kind",
    { phrases: ["people"], kinds: [], rest: "acme" },
  ],
  [
    '"road map',
    "an open quote read as plain words (it runs to the end)",
    { phrases: ["road map"], rest: "" },
  ],
  ['"', "a lone quote kept as a phrase or a word", { phrases: [], rest: "" }],
  [
    'action "x" items',
    "a kind phrase read across a phrase typed between its words",
    { kinds: [], phrases: ["x"], rest: "action items" },
  ],
  // ── Negation ──
  [
    "-draft road",
    "a negated word searched for",
    { exclude: ["draft"], rest: "road", terms: ["road"] },
  ],
  ["-", "a lone `-` kept as a word", { exclude: [], rest: "", terms: [] }],
  ["a - b", "a lone `-` mid-query kept", { exclude: [], rest: "a b" }],
  [
    "-people",
    "a negated kind word taken for the kind",
    { kinds: [], exclude: ["people"] },
  ],
  [
    '-"old plan"',
    "a negated phrase searched for",
    { phrases: [], exclude: ["old plan"] },
  ],
  [
    "-status:done",
    "a negated filter read as a positive one",
    { filters: NONE, excludeFilters: { status: ["done"], tags: [] } },
  ],
  [
    "e-mail people",
    "a hyphen inside a word read as negation",
    { exclude: [], kinds: ["person"], rest: "e-mail" },
  ],
  // ── Kind words and view types (through parseKindWords) ──
  [
    "action items",
    "a kind phrase of two words unread",
    { kinds: ["task"], rest: "" },
  ],
  [
    "whiteboards Road",
    "a view type left in the words; the spelling of the rest lost",
    { viewTypes: ["whiteboard"], rest: "Road", terms: ["road"] },
  ],
  [
    "people,acme",
    "a token a kind word took part of kept whole",
    { kinds: ["person"], rest: "acme" },
  ],
  [
    "ana@acme.com people",
    "the words left rebuilt from letters (an address broken up)",
    { kinds: ["person"], rest: "ana@acme.com", terms: ["ana", "acme", "com"] },
  ],
  [
    "last week",
    "dates read in this lane (C4)",
    { rest: "last week", filters: NONE },
  ],
  [
    "",
    "an empty input reading anything",
    { scope: null, sign: null, rest: "", matched: [] },
  ],
];

describe("parseSearchQuery: fixture table", () => {
  it.each(ROWS)("%s (rules out: %s)", (input, _rulesOut, expected) => {
    expect(parseSearchQuery(input, CATALOG)).toMatchObject(expected);
  });
});

describe("parseSearchQuery: a mixed query", () => {
  const parsed = parseSearchQuery(
    'v: kanban status:open -"old" "road map" tag:q4 contacts acme -draft',
    CATALOG
  );

  it("reads every syntax at once", () => {
    expect(parsed).toMatchObject({
      scope: "views",
      viewTypes: ["kanban"],
      kinds: ["person"],
      filters: { status: ["open"], tags: ["q4"] },
      phrases: ["road map"],
      exclude: ["old", "draft"],
      rest: "acme",
      terms: ["acme"],
    });
  });

  it("lists what it understood in typed order, with the text typed for each", () => {
    expect(parsed.matched.map((m) => `${m.type}:${m.text}`)).toEqual([
      "scope:v:",
      "viewType:kanban",
      "filter:status:open",
      'phrase:-"old"',
      'phrase:"road map"',
      "filter:tag:q4",
      "kind:contacts",
      "exclude:-draft",
    ]);
  });
});

describe("the grammar's tables", () => {
  const prefixes = SEARCH_SCOPES.flatMap((s) => s.prefixes);

  it("no scope prefix is shadowed by one tried before it", () => {
    prefixes.forEach((p, i) => {
      expect(prefixes.slice(0, i).filter((q) => p.startsWith(q))).toEqual([]);
    });
  });

  it("no filter key at the start of a query is read as a scope", () => {
    const keys = SEARCH_FILTER_KEYS.flatMap((k) =>
      k.words.map((w) => `${w}:x`)
    );
    for (const key of keys) {
      expect(parseSearchQuery(key, CATALOG).scope).toBeNull();
    }
  });

  it("no sign is a scope prefix", () => {
    for (const sign of Object.values(SEARCH_SIGNS)) {
      expect(prefixes.some((p) => p.startsWith(sign))).toBe(false);
    }
  });

  it("each scope prefix opens its scope", () => {
    for (const scope of SEARCH_SCOPES) {
      for (const prefix of scope.prefixes) {
        expect(parseSearchQuery(`${prefix}road`, CATALOG).scope).toBe(scope.id);
      }
    }
  });
});

describe("searchWords", () => {
  it("splits on anything but letters and digits, lower-cased", () => {
    expect(searchWords("Été, road-map 2027!")).toEqual([
      "été",
      "road",
      "map",
      "2027",
    ]);
  });
});
