import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { describe, expect, it } from "vitest";

/**
 * TRIPWIRE `search-hits-floor`: the hits of an index search reach a person,
 * an app or an AI only after the shared check, so a role's limit holds for
 * them the way it holds for a list.
 *
 * Over every non-test source file of the api (derived by walking the tree,
 * parsed with the TypeScript compiler, so a string or a comment never counts),
 * each call of `<x>.searchCollection(...)` or `<search service>.search(...)` either
 *   - is an argument of one of the shared checks (`CHECKS`), or
 *   - has its result held in a variable that the same function hands to one of
 *     them, or
 *   - is named in `ALLOWED` with the reason its hits are already bounded.
 * A new caller fails until it does one of the three; an allowance whose call
 * is gone (or changed in number) fails too, so the list is exactly the
 * unwrapped calls. It reads one call at a time: a variable handed to a check
 * counts when the same function does it, and the synthetic sources at the end
 * show a bare call, a wrapped one and a variable handed elsewhere.
 */
const HERE = dirname(fileURLToPath(import.meta.url));
const API_SRC = resolve(HERE, "..");
const ROOT = resolve(HERE, "../../../..");

/** The shared checks over raw hits (`services/retrieval/`). */
const CHECKS = new Set([
  "withoutUnlistableEntityHits",
  "withinReadFloor",
  "withinGrantSearchHits",
]);

/** The calls that need no check of their own, each with why. */
const ALLOWED: Record<string, { count: number; reason: string }> = {
  "packages/api/src/routers/channels/messaging.ts": {
    count: 1,
    reason:
      "messages of one channel: the channel is read first through the grant-aware channel floor",
  },
  "packages/api/src/services/library/read-text-search.ts": {
    count: 1,
    reason:
      "returns ids only; the library read floors them in SQL with the owner predicate",
  },
  "packages/api/src/routers/hub-protocol/rest/search.ts": {
    count: 2,
    reason:
      "calls the search router, whose own procedure passes its hits through the check",
  },
  "packages/api/src/routers/hub-protocol/rest/entities.ts": {
    count: 1,
    reason:
      "calls the search router, whose own procedure passes its hits through the check",
  },
  "packages/api/src/services/skills/run-skill-in-sandbox.ts": {
    count: 1,
    reason:
      "calls the search router, whose own procedure passes its hits through the check",
  },
  "packages/api/src/services/surfaces/frame-read-ops.ts": {
    count: 2,
    reason:
      "calls the search router, whose own procedure passes its hits through the check",
  },
  "packages/api/src/services/palette-search/palette-search.ts": {
    count: 1,
    reason:
      "its hits go through this module's floor step (readable ids, then the listing rule) before they leave",
  },
  "packages/api/src/services/retrieval/hybrid-recall.ts": {
    count: 1,
    reason:
      "its ids are intersected with the entity floor (the role's limit included) before they are fused",
  },
  "packages/api/src/import/import-deep.ts": {
    count: 1,
    reason:
      "an index id counts only after a database read of it under the person's scope, in the same branch",
  },
};

function walk(dir: string, out: string[] = []): string[] {
  if (!existsSync(dir)) return out;
  for (const name of readdirSync(dir)) {
    if (
      name === "node_modules" ||
      name === "dist" ||
      name === "__tests__" ||
      name === "__tripwires__"
    )
      continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (
      (p.endsWith(".ts") || p.endsWith(".tsx")) &&
      !/\.test\.tsx?$/.test(p) &&
      !p.endsWith(".d.ts")
    )
      out.push(p);
  }
  return out;
}

function visit(node: ts.Node, fn: (n: ts.Node) => void): void {
  fn(node);
  ts.forEachChild(node, (c) => visit(c, fn));
}

const calleeName = (call: ts.CallExpression): string | null => {
  const f = call.expression;
  if (ts.isIdentifier(f)) return f.text;
  if (ts.isPropertyAccessExpression(f)) return f.name.text;
  return null;
};

/**
 * A call that searches the index: `<x>.searchCollection(...)`, or
 * `<search service>.search(...)` (a receiver named like the service; a string
 * or a regular expression has a `search` of its own, which is not this).
 */
function searchesIndex(f: ts.PropertyAccessExpression): boolean {
  if (f.name.text === "searchCollection") return true;
  return f.name.text === "search" && /search/i.test(f.expression.getText());
}

/** How many `searchCollection` calls in this source reach no shared check. */
export function unwrappedSearchCalls(file: string, src: string): number {
  const sf = ts.createSourceFile(file, src, ts.ScriptTarget.Latest, true);
  let bare = 0;
  visit(sf, (node) => {
    if (
      !ts.isCallExpression(node) ||
      !ts.isPropertyAccessExpression(node.expression)
    )
      return;
    if (!searchesIndex(node.expression)) return;
    // Up through `await` and parentheses.
    let up: ts.Node = node;
    while (
      up.parent &&
      (ts.isAwaitExpression(up.parent) ||
        ts.isParenthesizedExpression(up.parent) ||
        ts.isAsExpression(up.parent))
    )
      up = up.parent;
    const parent = up.parent;
    // 1. An argument of a shared check.
    if (
      parent &&
      ts.isCallExpression(parent) &&
      parent.arguments.includes(up as ts.Expression) &&
      CHECKS.has(calleeName(parent) ?? "")
    )
      return;
    // 2. Held in a variable that the same function hands to a shared check.
    if (
      parent &&
      ts.isVariableDeclaration(parent) &&
      ts.isIdentifier(parent.name)
    ) {
      const held = parent.name.text;
      let scope: ts.Node = parent;
      while (scope.parent && !ts.isFunctionLike(scope)) scope = scope.parent;
      let handed = false;
      visit(scope, (n) => {
        if (
          ts.isCallExpression(n) &&
          CHECKS.has(calleeName(n) ?? "") &&
          n.arguments.some((a) => {
            let x: ts.Node = a;
            while (ts.isAwaitExpression(x) || ts.isParenthesizedExpression(x))
              x = (x as ts.AwaitExpression).expression;
            return ts.isIdentifier(x) && x.text === held;
          })
        )
          handed = true;
      });
      if (handed) return;
    }
    bare++;
  });
  return bare;
}

describe("search hits: every caller passes the shared check or is named", () => {
  const files = walk(API_SRC);
  const found = new Map<string, number>();
  for (const file of files) {
    const src = readFileSync(file, "utf8");
    if (!/searchCollection|\.search\(/.test(src)) continue;
    const n = unwrappedSearchCalls(file, src);
    if (n > 0) found.set(relative(ROOT, file), n);
  }

  it("the calls with no shared check are exactly the named ones", () => {
    const off = [...new Set([...found.keys(), ...Object.keys(ALLOWED)])].filter(
      (f) => (found.get(f) ?? 0) !== (ALLOWED[f]?.count ?? 0)
    );
    if (off.length > 0 && process.env.SCAN_NAMES && !process.env.CI)
      console.log(off.join("\n"));
    // A count, never names: the list is for one's own machine.
    expect(
      off.length,
      `${off.length} file(s) with a search call that reaches no shared check, or with a stale allowance. To list them, run this file on your machine with SCAN_NAMES=1.`
    ).toBe(0);
  });

  it("every allowance states its reason", () => {
    for (const [file, a] of Object.entries(ALLOWED))
      expect(a.reason.length, file).toBeGreaterThan(20);
  });

  it("the scan reaches the callers (it is not an empty walk)", () => {
    const callers = files.filter((f) =>
      readFileSync(f, "utf8").includes(".searchCollection(")
    );
    expect(callers.length).toBeGreaterThanOrEqual(6);
  });

  it("a new caller with no check is counted; a wrapped one is not", () => {
    const bare = `async function f(s){ const r = await s.searchCollection("entities","x",{}); return r.results; }`;
    const direct = `async function f(s){ return withoutUnlistableEntityHits(await s.searchCollection("entities","x",{}), p); }`;
    const held = `async function f(s){ const r = await s.searchCollection("entities","x",{}); return await withinReadFloor(r, p); }`;
    const heldOther = `async function f(s){ const r = await s.searchCollection("entities","x",{}); const q = 1; return withinReadFloor(q, p); }`;
    const unified = `async function f(searchService){ return searchService.search({ query: "x" }); }`;
    const text = `function f(s){ return s.search(/x/); }`;
    expect(unwrappedSearchCalls("synthetic.ts", unified)).toBe(1);
    expect(unwrappedSearchCalls("synthetic.ts", text)).toBe(0);
    expect(unwrappedSearchCalls("synthetic.ts", bare)).toBe(1);
    expect(unwrappedSearchCalls("synthetic.ts", direct)).toBe(0);
    expect(unwrappedSearchCalls("synthetic.ts", held)).toBe(0);
    expect(unwrappedSearchCalls("synthetic.ts", heldOther)).toBe(1);
  });
});
