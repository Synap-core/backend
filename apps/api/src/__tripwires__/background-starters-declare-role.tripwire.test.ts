/**
 * Tripwire (pod resilience plan P6): every background starter declares the
 * process roles it runs in.
 *
 * A split pod runs the same image twice (SYNAP_PROCESS_ROLE=api and =worker).
 * Something the entry point starts on its own (a timer, a LISTEN, a cron
 * registration, a boot backfill, a reactor) would run in BOTH processes: a
 * double notification, a second cron clock, a writer racing itself. So the
 * entry point starts nothing itself: every starter is a row of
 * `process-role/background-starters.ts`, which must name its roles.
 *
 * What it derives, from source (TypeScript's parser, not a regex):
 *  A. index.ts makes no STARTER-SHAPED call outside the table: a call to a
 *     function named start…, register…, warm…, backfill… or retire…, a `.start()`,
 *     `setInterval`/`setTimeout`, or a module-level `void <call>`. Allowed:
 *     a call whose first argument is the HTTP `app` (a route mount, e.g.
 *     registerInviteBounce(app)) and the runner `startBackground` itself.
 *  B. every side-effect reactor of every package is registered in EVERY
 *     process role (finding 89d03b7b). `fanOutSideEffects` runs only the
 *     reactors registered in the process that emits, and both processes of a
 *     split pod emit: the hold-resume and reactions reactors were registered
 *     with the pg-boss workers only, so an entity moved through the API woke
 *     no hold and fired no reaction. The set is DERIVED
 *     (`process-role/__tests__/reactor-registrations.ts`): every
 *     `registerReactor(<x>)` call in `packages/<any>/src`, resolved to its
 *     reactor id and the function that makes it. Each such function must be
 *     called by the side-effect-reactors starter, that starter must run in
 *     every role a starter names, and a call at module level may only sit
 *     in the module that defines `fanOutSideEffects` (loaded wherever a
 *     fan-out can run). Reachability at runtime is the
 *     `process-role/__tests__/split-reactors-*.test.ts` files: they boot each
 *     role and read the registry.
 * Non-vacuity: the scanner sees a literal sample of each starter shape and of
 * each reactor registration shape, and the scans found the runner call, the
 * route mounts, ≥ 20 reactors in ≥ 3 packages, hold-resume and reactions.
 *
 * NOT covered: a starter hidden in a module index.ts imports (module-level
 * code of an imported file runs in every role: e.g. the per-process cache GC
 * intervals of hub-protocol-rate-limit.ts, ai-rate-limit.ts, ws-auth.ts; they
 * are per-process state, harmless in two processes), a starter called through
 * a renamed alias, and whether a row's roles are RIGHT (the role switch test,
 * process-role/background-starters.test.ts, pins those).
 */
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { stripComments } from "../../../../scripts/strip-comments.mjs";
import {
  scanReactorRegistrations,
  scanSource,
} from "../process-role/__tests__/reactor-registrations.js";
import { BACKGROUND_STARTERS } from "../process-role/background-starters.js";

const SRC = resolve(__dirname, "..");
const INDEX = join(SRC, "index.ts");
const STARTERS = join(SRC, "process-role/background-starters.ts");

const STARTER_NAME = /^(start|register|warm|backfill|retire)[A-Z]\w*$/;
const TIMERS = new Set(["setInterval", "setTimeout"]);
const ALLOWED_CALLEES = new Set(["startBackground"]);

interface Hit {
  line: number;
  text: string;
}

function calleeName(
  expr: ts.Expression
): { name: string; member: boolean } | null {
  if (ts.isIdentifier(expr)) return { name: expr.text, member: false };
  if (ts.isPropertyAccessExpression(expr))
    return { name: expr.name.text, member: true };
  return null;
}

/** Every starter-shaped call in `source` that is not an allowed one. */
function starterCalls(source: string, file = "x.ts"): Hit[] {
  const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
  const hits: Hit[] = [];
  const at = (n: ts.Node) => ({
    line: sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1,
    text: n.getText(sf).split("\n")[0]!.slice(0, 120),
  });
  const visit = (n: ts.Node) => {
    if (ts.isCallExpression(n)) {
      const c = calleeName(n.expression);
      const firstArg = n.arguments[0];
      const mountsApp =
        !!firstArg && ts.isIdentifier(firstArg) && firstArg.text === "app";
      if (c && !ALLOWED_CALLEES.has(c.name) && !mountsApp) {
        const shaped =
          (!c.member && (STARTER_NAME.test(c.name) || TIMERS.has(c.name))) ||
          (c.member && (c.name === "start" || STARTER_NAME.test(c.name)));
        if (shaped) hits.push(at(n));
      }
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  // A module-level fire-and-forget: `void <call>` as a top-level statement.
  for (const st of sf.statements) {
    if (!ts.isExpressionStatement(st) || !ts.isVoidExpression(st.expression))
      continue;
    const inner = st.expression.expression;
    const c = ts.isCallExpression(inner) ? calleeName(inner.expression) : null;
    if (c && ALLOWED_CALLEES.has(c.name)) continue;
    hits.push(at(st));
  }
  return hits;
}

describe("background starters declare their process role", () => {
  it("the scanner sees each starter shape (non-vacuity)", () => {
    const sample = [
      "registerFooReactor();",
      "startThing().catch(() => undefined);",
      "void doLater();",
      "setInterval(() => undefined, 1000);",
      "watch.start();",
      "registerInviteBounce(app);",
      "void startBackground(ctx, 'boot');",
      "app.get('/health', () => undefined);",
    ].join("\n");
    const hits = starterCalls(sample).map((h) => h.text);
    expect(hits).toEqual([
      "registerFooReactor()",
      "startThing()",
      "setInterval(() => undefined, 1000)",
      "watch.start()",
      "void doLater();",
    ]);
  });

  it("A: index.ts starts nothing outside the starters table", () => {
    const src = readFileSync(INDEX, "utf8");
    expect(src).toMatch(/startBackground\(starterContext, "listening"\)/);
    expect(src).toMatch(/void startBackground\(starterContext, "boot"\)/);
    expect(src).toMatch(/registerInviteBounce\(app\)/); // a route mount the scan allows
    const hits = starterCalls(src, INDEX);
    expect(
      hits,
      "index.ts starts background work outside process-role/background-starters.ts — " +
        "add it to BACKGROUND_STARTERS with the roles it runs in:\n" +
        hits.map((h) => `  index.ts:${h.line} ${h.text}`).join("\n")
    ).toEqual([]);
  });

  it("B: the reactor scan sees each registration shape (non-vacuity)", () => {
    const sample = [
      'const a: Reactor = { id: "in-fn", handler: async () => undefined };',
      'const b = { id: "module-level", handler: async () => undefined } satisfies Reactor;',
      "export function registerAReactor(): void { registerReactor(a); }",
      "registerReactor(b);",
      "export const registerLater = () => events.registerReactor(a);",
      "registerReactor(makeReactor());",
      "// registerReactor(a); a comment never counts",
    ].join("\n");
    const r = scanSource(sample, "sample.ts");
    expect(r.registrations.map((x) => [x.id, x.registeredBy])).toEqual([
      ["in-fn", "registerAReactor"],
      ["module-level", null],
      ["in-fn", "registerLater"],
    ]);
    expect(r.unresolved.map((x) => x.text)).toEqual([
      "registerReactor(makeReactor())",
    ]);
  });

  it("B: the scan follows ONE relative named import to the reactor's own file (non-vacuity)", () => {
    const sample = [
      'import { matcher } from "./matcher-reactor.js";',
      'import { other as aliased } from "./other-reactor.js";',
      'import { fromPkg } from "@synap/elsewhere";',
      'import { missing } from "./gone.js";',
      "registerReactor(matcher);",
      "registerReactor(aliased);",
      "registerReactor(fromPkg);",
      "registerReactor(missing);",
    ].join("\n");
    const files: Record<string, string> = {
      "./matcher-reactor.js":
        'export const matcher: Reactor = { id: "imported", handler: async () => undefined };',
      "./other-reactor.js":
        'export const other = { id: "imported-aliased", handler: async () => undefined };',
    };
    const r = scanSource(sample, "sample.ts", (spec) => files[spec] ?? null);
    expect(r.registrations.map((x) => [x.id, x.registeredBy])).toEqual([
      ["imported", null],
      ["imported-aliased", null],
    ]);
    expect(r.unresolved.map((x) => x.text)).toEqual([
      "registerReactor(fromPkg)",
      "registerReactor(missing)",
    ]);
  });

  it("B: every reactor of every package is registered in every process role", () => {
    const scan = scanReactorRegistrations();
    expect(
      scan.unresolved,
      "a registerReactor call the scan cannot resolve (register a const with a literal id, in the same file or imported from a relative file, from a named function or the fan-out's module)"
    ).toEqual([]);
    const ids = scan.registrations.map((r) => r.id);
    // Low on purpose: each reactor that becomes a built-in rule takes one away.
    expect(ids.length).toBeGreaterThanOrEqual(10);
    expect(ids).toContain("hold-resume");
    expect(ids).toContain("reactions");
    const packages = new Set(
      scan.registrations.map((r) => r.file.split("/").slice(0, 2).join("/"))
    );
    expect(packages.size, [...packages].join(", ")).toBeGreaterThanOrEqual(3);

    // The starter that registers them runs in every role any starter names.
    const reactorsStarter = BACKGROUND_STARTERS.find(
      (s) => s.key === "side-effect-reactors"
    );
    expect(reactorsStarter).toBeDefined();
    const roles = new Set(BACKGROUND_STARTERS.flatMap((s) => [...s.runsIn]));
    expect(roles.size).toBeGreaterThanOrEqual(3);
    for (const role of roles) {
      expect(reactorsStarter!.runsIn, role).toContain(role);
    }

    // A module-level registration runs wherever its module loads: only the
    // fan-out's own module is loaded in every process that can fan out.
    expect(scan.fanOutHomes).toHaveLength(1);
    const moduleLevel = scan.registrations.filter((r) => !r.registeredBy);
    expect(moduleLevel.length).toBeGreaterThan(0);
    expect(
      moduleLevel
        .filter((r) => r.file !== scan.fanOutHomes[0])
        .map((r) => `${r.file}:${r.line} ${r.id}`),
      "a reactor registered at module level outside the fan-out's module: wrap it in a register function the side-effect-reactors starter calls"
    ).toEqual([]);

    // Every function that registers a reactor is called by that starter.
    // Comments stripped: a registrar named in prose is not a call.
    const starters = stripComments(readFileSync(STARTERS, "utf8"), "ts");
    const block = starters.slice(
      starters.indexOf('key: "side-effect-reactors"'),
      starters.indexOf('key: "local-sync-driver"')
    );
    expect(block.length).toBeGreaterThan(100);
    const missing = scan.registrations
      .filter(
        (r) =>
          r.registeredBy &&
          !new RegExp(`\\b${r.registeredBy}\\(\\)`).test(block)
      )
      .map((r) => `${r.registeredBy} (${r.file}:${r.line}, reactor ${r.id})`);
    expect(
      [...new Set(missing)],
      "reactors registered outside the side-effect-reactors starter: a process role that does not run their registrar never runs them"
    ).toEqual([]);
  });
});
