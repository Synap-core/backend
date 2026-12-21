/**
 * TRIPWIRE `search-grammar-one-splitter`: a typed query is read by ONE module,
 * `@synap-core/types/vocabulary` `parseSearchQuery`
 * (`packages/types/src/vocabulary/search-grammar.ts`; plan "one input, next"
 * 336c184e, Track C). No other file of the types package or the api reads the
 * grammar's syntax itself. It lives in the api's tripwires because the api
 * suite runs on a change to either package (the api depends on types).
 *
 * THE SET IS DERIVED: every non-test `.ts`/`.tsx` under `packages/types/src`
 * and `packages/api/src` (walked, never listed), parsed with the TypeScript
 * compiler, so a comment never counts. What it hunts is DERIVED from the
 * grammar's own tables, so a new scope or filter key is hunted by existing:
 *
 *   1. GRAMMAR LITERAL: a string literal that is exactly a scope's sign
 *      (`SEARCH_SCOPES[i].prefixes[0]` ending in `:`: `e:`, `v:`, `cmd:`, `t:`,
 *      `d:`) or a filter key and its colon (`status:`, `tag:`, `tags:`); or a
 *      regex literal with one of those words right after `/`, `^`, `(` or `|`
 *      and before `:` (`/^status:(.+)/`, `/(status|tag):/`). Only the GRAMMAR
 *      module may hold them.
 *   2. KIND MATCHER: any identifier `parseKindWords` (a call, an import, an
 *      alias) outside its own module and the grammar, which is its one
 *      caller. `export *` names no identifier and is not counted.
 *
 * RATCHET: `KNOWN` lists the readers that are already there, each with the
 * lane that moves it onto the grammar. Each entry must still trip, so a fixed
 * one fails until it is taken off the list; the list only shrinks.
 *
 * WHAT IT DOES NOT SEE, stated:
 *   - a scope's ALIASES (`entity:`, `view:`, `thread:`, `doc:`): they are also
 *     the pod's object-ref markers (`ref.startsWith("entity:")`,
 *     `services/space-contract/space-health.ts`, measured 21 Dec 2026), so
 *     hunting them would flag refs, not queries;
 *   - a splitter under other words: a generic `/^(\w+):(.*)$/`, a key compared
 *     without its colon (`key === "status"`), a kind matcher of its own
 *     (`services/retrieval/understand-query.ts` `understandQuery` is one, on
 *     the plan's delete list, and is NOT seen: it names neither signature);
 *     a query split into words (`wordsOf(query)` in `palette-search.ts`, the
 *     score's splitter) is not a grammar reading and is not hunted;
 *   - template literals (`\`status:${v}\``): building a filter string is not
 *     reading one;
 *   - test files, `.d.ts`, `__fixtures__`, and code outside the two roots
 *     (the client's copy, app-bases `command-palette/types/scope.ts`, is held
 *     by lane C3, not here). Granularity is the file.
 */
import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import ts from "typescript";
import {
  SEARCH_FILTER_KEYS,
  SEARCH_SCOPES,
} from "@synap-core/types/vocabulary";

const BACKEND_ROOT = join(import.meta.dirname, "../../../..");
const ROOTS = ["packages/types/src", "packages/api/src"];
const GRAMMAR = "packages/types/src/vocabulary/search-grammar.ts";
const KIND_WORDS = "packages/types/src/vocabulary/kind-words.ts";
const SKIP_DIRS = new Set(["node_modules", "dist", "__fixtures__"]);

/** Readers already there (file → the lane that moves it onto the grammar). */
const KNOWN: Record<string, { signature: Signature; lane: string }> = {
  "packages/api/src/services/palette-search/palette-search.ts": {
    signature: "kind matcher",
    lane: "C2: palette.search reads parseSearchQuery",
  },
};

type Signature = "grammar literal" | "kind matcher";

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const SIGNS = SEARCH_SCOPES.map((s) => s.prefixes[0]!).filter((p) =>
  p.endsWith(":")
);
const KEY_WORDS = SEARCH_FILTER_KEYS.flatMap((k) => k.words);
const LITERALS = new Set([...SIGNS, ...KEY_WORDS.map((w) => `${w}:`)]);
const IN_REGEX = new RegExp(
  `[/^(|](?:${[...SIGNS.map((s) => s.slice(0, -1)), ...KEY_WORDS]
    .map(escape)
    .join("|")})\\)?:`
);

/** The signatures one source file trips. */
function signaturesOf(fileName: string, src: string): Set<Signature> {
  const found = new Set<Signature>();
  const sf = ts.createSourceFile(fileName, src, ts.ScriptTarget.Latest, true);
  const visit = (node: ts.Node) => {
    if (
      (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) &&
      LITERALS.has(node.text)
    ) {
      found.add("grammar literal");
    } else if (
      node.kind === ts.SyntaxKind.RegularExpressionLiteral &&
      IN_REGEX.test(node.getText(sf))
    ) {
      found.add("grammar literal");
    } else if (ts.isIdentifier(node) && node.text === "parseKindWords") {
      found.add("kind matcher");
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return found;
}

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((entry) => {
    if (SKIP_DIRS.has(entry)) return [];
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) return sourceFiles(full);
    return /\.tsx?$/.test(entry) &&
      !/\.(test|spec)\.tsx?$/.test(entry) &&
      !entry.endsWith(".d.ts")
      ? [full]
      : [];
  });
}

const FILES = ROOTS.flatMap((root) => sourceFiles(join(BACKEND_ROOT, root)));
const HITS = FILES.map((f) => ({
  path: relative(BACKEND_ROOT, f),
  signatures: signaturesOf(f, readFileSync(f, "utf8")),
})).filter((h) => h.signatures.size > 0);
const hitsOf = (signature: Signature) =>
  HITS.filter((h) => h.signatures.has(signature))
    .map((h) => h.path)
    .sort();

describe("search grammar: one splitter", () => {
  it("scans a plausible, derived set of files", () => {
    expect(FILES.length).toBeGreaterThan(1500);
    const paths = FILES.map((f) => relative(BACKEND_ROOT, f));
    expect(paths).toContain(GRAMMAR);
    expect(paths).toContain(
      "packages/api/src/services/palette-search/palette-search.ts"
    );
    expect(SIGNS.length).toBeGreaterThanOrEqual(5);
    expect(KEY_WORDS).toEqual(expect.arrayContaining(["status", "tag"]));
  });

  it.each([
    ['if (q.startsWith("e:")) scope = "entities";', "grammar literal"],
    ["const KEY = 'tag:';", "grammar literal"],
    ["const m = /^(status|tag):(\\S+)$/.exec(token);", "grammar literal"],
    ["const m = /^status:(.+)/.exec(token);", "grammar literal"],
    [
      'import { parseKindWords as kw } from "@synap-core/types/vocabulary";',
      "kind matcher",
    ],
    ["const p = parseKindWords(q, catalog);", "kind matcher"],
  ] as const)("self-check: sees a second splitter in %s", (sample, sig) => {
    expect([...signaturesOf("sample.ts", sample)]).toEqual([sig]);
  });

  it.each([
    'ref.startsWith("entity:")',
    'const row = { status: "open", tag: "q4" };',
    "function f(status: string, tag: string) {}",
    '// a comment about "e:" and parseKindWords(q)',
    "const s = `status:=${value}`;",
    'export * from "./kind-words.js";',
  ])("self-check: does not flag %s", (sample) => {
    expect([...signaturesOf("sample.ts", sample)]).toEqual([]);
  });

  it("the grammar's own tables are seen (the scan reaches the real splitter)", () => {
    expect(hitsOf("grammar literal")).toContain(GRAMMAR);
    expect(hitsOf("kind matcher")).toEqual(
      expect.arrayContaining([GRAMMAR, KIND_WORDS])
    );
  });

  it.each(["grammar literal", "kind matcher"] as const)(
    "no other file reads the grammar itself: %s",
    (signature) => {
      const others = hitsOf(signature).filter(
        (p) =>
          p !== GRAMMAR && p !== KIND_WORDS && KNOWN[p]?.signature !== signature
      );
      expect(others).toEqual([]);
    }
  );

  it("each known reader is still there (the ratchet only shrinks)", () => {
    for (const [path, { signature }] of Object.entries(KNOWN)) {
      expect(hitsOf(signature)).toContain(path);
    }
  });
});
