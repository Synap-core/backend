/**
 * THE search grammar: what a person types in the one input, read ONCE into a
 * parsed query (plan "one input, next" 336c184e, Track C, lane C1; research
 * 256cc9ba §5). The client runs it on every keystroke to draw what the bar
 * understood (chips); the pod runs the SAME function to build its filter. No
 * other module splits a typed query (`search-grammar-one-splitter.test.ts` in
 * `packages/api/src/__tripwires__`).
 *
 * Pure and dependency-free (the vocabulary contract). It reads, in this order:
 *
 *  1. a SCOPE prefix at the very start (`e:`, `v:`, `d:`, `t:`, `cmd:`, `/`,
 *     `>`; the table `SEARCH_SCOPES`, case-sensitive, as the palette's scope
 *     table has always read it), else a SIGN (`@` the place's people and
 *     things, `#` the scope chips, `?` alone the grammar itself;
 *     `SEARCH_SIGNS`). A sign, or a scope the client answers alone (commands,
 *     actions, run), owns the words after it: they are returned as typed in
 *     `rest`, never read as kinds or filters;
 *  2. QUOTED phrases (`"road map"`), protected first: a kind word inside
 *     quotes stays a phrase. A quote left open runs to the end (the person is
 *     still typing it);
 *  3. `key:value` FILTERS for the keys of `SEARCH_FILTER_KEYS` (`status:`,
 *     `tag:`; a quoted value is one value: `status:"in progress"`). An
 *     unknown key (`owner:me`, `https://…`) or a known key with no value
 *     (`status:`) is plain words, never an error;
 *  4. `-` NEGATION of a word, a phrase or a filter (`-draft`, `-"old plan"`,
 *     `-status:done`). A `-` alone, or inside a word (`e-mail`), negates
 *     nothing;
 *  5. KIND words and VIEW types on the plain words left, through
 *     `parseKindWords` (the one kind matcher; view types come from the
 *     renderables catalog there). A kind phrase never spans a phrase or a
 *     filter typed between its words;
 *  6. the plain words left: `rest` as typed (each token kept whole unless a
 *     kind word took part of it), `terms` lower-cased for scoring.
 *
 * What it does NOT read yet: DATES ("last week", `since:`, lane C4: they stay
 * plain words); `owner:`, `due:` and other properties (not indexed); the
 * declared lifecycle option a `status:` value names (the door resolves it).
 * One value per filter token: repeat the key for more (`tag:a tag:b`). Only
 * the ASCII double quote opens a phrase.
 */

import { parseKindWords, type KindWordEntry } from "./kind-words.js";

// ── Scopes and signs ────────────────────────────────────────────────────────

export type SearchScopeId =
  | "entities"
  | "views"
  | "commands"
  | "threads"
  | "documents"
  | "actions"
  | "run";

/** One scope: the prefixes that open it and what it narrows the search to. */
export interface SearchScope {
  id: SearchScopeId;
  /** Its sign first (`e:`), then aliases (`entity:`); matched at the very start, case-sensitive. */
  prefixes: readonly string[];
  /** The index collections it narrows to (absent when the client answers it alone). */
  collections?: readonly string[];
  /** The client answers it alone (commands, actions): the grammar reads none of its words. */
  clientOnly?: boolean;
}

/** THE scope table. Order decides which prefix is tried first. */
export const SEARCH_SCOPES: readonly SearchScope[] = [
  { id: "entities", prefixes: ["e:", "entity:"], collections: ["entities"] },
  { id: "views", prefixes: ["v:", "view:"], collections: ["views"] },
  { id: "commands", prefixes: ["cmd:", "c:"], clientOnly: true },
  // Every channel, DM and room is in `channels`: no per-thread collection.
  { id: "threads", prefixes: ["t:", "thread:"], collections: ["channels"] },
  { id: "documents", prefixes: ["d:", "doc:"], collections: ["documents"] },
  { id: "actions", prefixes: ["/"], clientOnly: true },
  { id: "run", prefixes: [">"], clientOnly: true },
];

export type SearchSign = "mention" | "chips" | "grammar";

/** THE signs: `@` and `#` lead the input; `?` is the whole input. */
export const SEARCH_SIGNS: Readonly<Record<SearchSign, string>> = {
  mention: "@",
  chips: "#",
  grammar: "?",
};

// ── Filters ─────────────────────────────────────────────────────────────────

/** The filter values a query names, by the search filter they feed. */
export interface SearchFilters {
  status: string[];
  tags: string[];
}

export type SearchFilterKey = "status" | "tag";

/** THE filter keys: the words that name each (before the `:`) and the field they fill. */
export const SEARCH_FILTER_KEYS: ReadonlyArray<{
  key: SearchFilterKey;
  words: readonly string[];
  field: keyof SearchFilters;
}> = [
  { key: "status", words: ["status"], field: "status" },
  { key: "tag", words: ["tag", "tags"], field: "tags" },
];

// ── The parsed query ────────────────────────────────────────────────────────

/** One piece the grammar understood, with the text typed for it (a chip). */
export type SearchMatch =
  | { type: "scope"; text: string; scope: SearchScopeId }
  | { type: "sign"; text: string; sign: SearchSign }
  | { type: "kind"; text: string; kind: string }
  | { type: "viewType"; text: string; viewType: string }
  | {
      type: "filter";
      text: string;
      key: SearchFilterKey;
      value: string;
      negated: boolean;
    }
  | { type: "phrase"; text: string; phrase: string; negated: boolean }
  | { type: "exclude"; text: string; word: string };

export interface ParsedSearchQuery {
  scope: SearchScopeId | null;
  sign: SearchSign | null;
  /** Kind slugs the words name, in typed order. */
  kinds: string[];
  /** View types the words name, in typed order. */
  viewTypes: string[];
  filters: SearchFilters;
  /** Filters typed with a `-` (`-status:done`). */
  excludeFilters: SearchFilters;
  /** Quoted phrases, without their quotes. */
  phrases: string[];
  /** Negated words and phrases, without the `-` and the quotes. */
  exclude: string[];
  /** The plain words left, lower-cased letters and digits (what a score reads). */
  terms: string[];
  /** The plain words left as typed, space-joined; "" when none. */
  rest: string;
  /** Every piece understood, in typed order. */
  matched: SearchMatch[];
}

// ── The reader ──────────────────────────────────────────────────────────────

const WORD_SPLIT = /[^\p{L}\p{N}]+/u;
const FILTER_TOKEN = /^(\p{L}+):(.*)$/su;
const NEGATABLE = /^["\p{L}\p{N}]/u;

/** THE word splitter of a typed query: lower-cased letters and digits. */
export function searchWords(text: string): string[] {
  return text.toLowerCase().split(WORD_SPLIT).filter(Boolean);
}

function emptyParse(): ParsedSearchQuery {
  return {
    scope: null,
    sign: null,
    kinds: [],
    viewTypes: [],
    filters: { status: [], tags: [] },
    excludeFilters: { status: [], tags: [] },
    phrases: [],
    exclude: [],
    terms: [],
    rest: "",
    matched: [],
  };
}

function pushNew(list: string[], value: string): void {
  if (!list.includes(value)) list.push(value);
}

/** Whitespace splits tokens, except inside double quotes (an open quote runs to the end). */
function tokensOf(text: string): string[] {
  const tokens: string[] = [];
  let current = "";
  let quoted = false;
  for (const ch of text) {
    if (ch === '"') quoted = !quoted;
    if (!quoted && /\s/u.test(ch)) {
      if (current) tokens.push(current);
      current = "";
    } else {
      current += ch;
    }
  }
  if (current) tokens.push(current);
  return tokens;
}

function unquote(text: string): string {
  return text.replace(/"/g, "").trim();
}

function filterOf(
  body: string
): { field: keyof SearchFilters; key: SearchFilterKey; value: string } | null {
  const m = FILTER_TOKEN.exec(body);
  if (!m) return null;
  const word = m[1]!.toLowerCase();
  const def = SEARCH_FILTER_KEYS.find((k) => k.words.includes(word));
  const value = unquote(m[2]!);
  return def && value ? { field: def.field, key: def.key, value } : null;
}

/**
 * Kind words and view types over one run of plain tokens (`parseKindWords`),
 * and the words it leaves: a token is kept as typed unless a kind word took
 * one of its words; a token with no letter or digit says nothing.
 */
function readPlainRun(
  tokens: string[],
  catalog: readonly KindWordEntry[],
  out: ParsedSearchQuery,
  kept: string[]
): void {
  const words = tokens.flatMap((token, t) =>
    token
      .split(WORD_SPLIT)
      .filter(Boolean)
      .map((word) => ({ word, t }))
  );
  const parsed = parseKindWords(tokens.join(" "), catalog);
  const taken = new Set<number>();
  let cursor = 0;
  for (const m of parsed.matched) {
    // The matcher reads left to right, so each group is the first one after the last.
    const group = m.words.split(" ");
    for (let at = cursor; at + group.length <= words.length; at++) {
      if (group.every((g, k) => words[at + k]!.word === g)) {
        for (let k = 0; k < group.length; k++) taken.add(at + k);
        cursor = at + group.length;
        break;
      }
    }
    if ("kind" in m) {
      pushNew(out.kinds, m.kind);
      out.matched.push({ type: "kind", text: m.words, kind: m.kind });
    } else {
      pushNew(out.viewTypes, m.viewType);
      out.matched.push({
        type: "viewType",
        text: m.words,
        viewType: m.viewType,
      });
    }
  }
  tokens.forEach((token, t) => {
    const own = words.map((w, i) => ({ ...w, i })).filter((w) => w.t === t);
    const left = own.filter((w) => !taken.has(w.i));
    if (own.length === 0 || left.length === 0) return;
    kept.push(
      left.length === own.length ? token : left.map((w) => w.word).join(" ")
    );
  });
}

/**
 * Read what a person typed. `catalog` is the kinds they may name (the lens's
 * profiles, as for `parseKindWords`); an empty catalog still reads view types.
 */
export function parseSearchQuery(
  input: string,
  catalog: readonly KindWordEntry[]
): ParsedSearchQuery {
  const out = emptyParse();
  let body = input;

  // 1. A scope at the very start, else a sign.
  const scope = SEARCH_SCOPES.flatMap((s) =>
    s.prefixes.map((prefix) => ({ s, prefix }))
  ).find(({ prefix }) => input.startsWith(prefix));
  if (scope) {
    out.scope = scope.s.id;
    out.matched.push({ type: "scope", text: scope.prefix, scope: scope.s.id });
    body = input.slice(scope.prefix.length).trimStart();
    if (scope.s.clientOnly) return ownedWords(out, body);
  } else if (input.trim() === SEARCH_SIGNS.grammar) {
    out.sign = "grammar";
    out.matched.push({
      type: "sign",
      text: SEARCH_SIGNS.grammar,
      sign: "grammar",
    });
    return out;
  } else {
    const lead = input.trimStart();
    const sign = (["mention", "chips"] as const).find((s) =>
      lead.startsWith(SEARCH_SIGNS[s])
    );
    if (sign) {
      out.sign = sign;
      out.matched.push({ type: "sign", text: SEARCH_SIGNS[sign], sign });
      return ownedWords(out, lead.slice(SEARCH_SIGNS[sign].length));
    }
  }

  // 2-5. Phrases, filters and negation per token; kind words per plain run.
  const kept: string[] = [];
  let run: string[] = [];
  const flush = () => {
    if (run.length > 0) readPlainRun(run, catalog, out, kept);
    run = [];
  };
  for (const token of tokensOf(body)) {
    const negated =
      token.length > 1 &&
      token.startsWith("-") &&
      NEGATABLE.test(token.slice(1));
    const rest = negated ? token.slice(1) : token;
    if (rest.startsWith('"')) {
      flush();
      const phrase = unquote(rest);
      if (!phrase) continue;
      pushNew(negated ? out.exclude : out.phrases, phrase);
      out.matched.push({ type: "phrase", text: token, phrase, negated });
      continue;
    }
    const filter = filterOf(rest);
    if (filter) {
      flush();
      pushNew(
        (negated ? out.excludeFilters : out.filters)[filter.field],
        filter.value
      );
      out.matched.push({
        type: "filter",
        text: token,
        key: filter.key,
        value: filter.value,
        negated,
      });
      continue;
    }
    if (negated) {
      flush();
      const word = unquote(rest);
      pushNew(out.exclude, word);
      out.matched.push({ type: "exclude", text: token, word });
      continue;
    }
    run.push(token);
  }
  flush();

  // 6. The plain words left.
  out.rest = kept.join(" ");
  out.terms = searchWords(out.rest);
  return out;
}

/** A sign or a client-only scope owns its words: returned as typed, unread. */
function ownedWords(out: ParsedSearchQuery, words: string): ParsedSearchQuery {
  out.rest = words.trim();
  out.terms = searchWords(out.rest);
  return out;
}
