/**
 * A run opened with `openRunSession` is born under the rule of the session it
 * comes from: a session that asks first is never left by opening a new one.
 *
 * Every file that calls `openRunSession` either asks `bornAsksFirst` (or hands
 * the answer on as `asksFirst`), or stands in NAMED with its call count and why
 * no session that asks first can reach it. The scan reads the code of the api,
 * database and jobs packages, so a new caller is red until it does one or the
 * other.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

/**
 * A failure says HOW MANY and how to list them, never which: the list prints
 * only with `LIST_DOORS=1`.
 */
function expectNone(found: string[]): void {
  const message = process.env.LIST_DOORS
    ? found.join("\n")
    : `${found.length} found. Run this test with LIST_DOORS=1 to list them.`;
  expect(found.length, message).toBe(0);
}

const PACKAGES = join(__dirname, "../../..");
const ROOTS = ["api", "database", "jobs"].map((p) => join(PACKAGES, p, "src"));

/** Files whose callers ask the rule: they name one of these. */
const ASKS = /\b(?:bornAsksFirst|asksFirst)\b/;

/** The definition itself is not a caller. */
const DEFINITION = "database/src/utils/open-run-session.ts";

const NAMED: Record<string, [calls: number, why: string]> = {
  "api/src/routers/capabilities.ts": [
    2,
    "enrichEntity and importContact are procedures only a signed-in person calls; the run is a receipt for that person's own act, and its write is filed as a proposal by itself",
  ],
  "jobs/src/workers/automation-executor.ts": [
    1,
    "an automation run is started by its trigger, never by an agent's request; the rule of a chain it comes from rides in `RunChainContext.asksFirstWrites`, which its governance reads for every write (not from the session row)",
  ],
};

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) {
      return name === "node_modules" || name === "dist" ? [] : files(full);
    }
    return /\.tsx?$/.test(name) &&
      !/\.(?:test|spec)\.tsx?$/.test(name) &&
      !name.endsWith(".d.ts")
      ? [full]
      : [];
  });
}

/** How many times `source` CALLS `openRunSession` (comments never count). */
export function callsOfOpenRunSession(source: string): number {
  const file = ts.createSourceFile(
    "f.ts",
    source,
    ts.ScriptTarget.Latest,
    true
  );
  let n = 0;
  const walk = (node: ts.Node): void => {
    if (
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === "openRunSession"
    ) {
      n += 1;
    }
    ts.forEachChild(node, walk);
  };
  walk(file);
  return n;
}

describe("a run opened with openRunSession keeps the rule of the session it comes from", () => {
  const callers = ROOTS.flatMap((root) => files(root))
    .map((path) => ({
      rel: relative(PACKAGES, path),
      source: readFileSync(path, "utf8"),
    }))
    .filter((f) => !f.rel.endsWith(DEFINITION))
    .map((f) => ({ ...f, calls: callsOfOpenRunSession(f.source) }))
    .filter((f) => f.calls > 0);

  it("finds the callers (the scan reaches them)", () => {
    expect(callers.length).toBeGreaterThanOrEqual(4);
  });

  it("each asks the rule, or is named with its reason", () => {
    const wrong = callers.flatMap((f) => {
      const named = NAMED[f.rel];
      if (named) {
        return named[0] === f.calls
          ? []
          : [`${f.rel}: ${f.calls} calls, ${named[0]} named`];
      }
      return ASKS.test(f.source)
        ? []
        : [`${f.rel}: ${f.calls} call(s), no bornAsksFirst, not named`];
    });
    expectNone(wrong);
  });

  it("a file that asks the rule is not also named (the list holds only the others)", () => {
    const stale = Object.keys(NAMED).filter((rel) => {
      const f = callers.find((c) => c.rel === rel);
      return !f || ASKS.test(f.source);
    });
    expectNone(stale);
  });

  it.each([
    ["a call", "await openRunSession({ userId });", 1],
    [
      "a mention in a comment",
      "// openRunSession({ userId })\nconst a = 1;",
      0,
    ],
    ["a string", 'const a = "openRunSession(";', 0],
  ])("counts %s", (_what, code, n) => {
    expect(callsOfOpenRunSession(code)).toBe(n);
  });
});
