import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { NEEDS_YOU_POLL_MS } from "../app/(admin)/components/attention-live";

/**
 * No needs-you read in pod admin polls faster than every 5 minutes (decision
 * 9e1e17fb, founder "ok" 7 Dec 2026): `signals.count` and `signals.list`
 * refresh when the pod says what they count changed (`useAttentionLive`, one
 * socket per tab); the poll is only the fallback. Measured before: 209
 * `signals.count` calls in 4 h on the live pod, p50 ~0.6 s, from a 60 s poll.
 *
 * What this fails on, in every .ts / .tsx of the app (walked, never listed):
 * a `….signals.<read>.useQuery(input, { refetchInterval })` whose interval is
 * not `NEEDS_YOU_POLL_MS` or a number literal of at least 300 000, or whose
 * options are not an object literal this file can read (a shared options
 * const, a spread, a function interval: say so here before allowing one).
 * `NEEDS_YOU_POLL_MS` itself must be at least 300 000.
 *
 * NOT covered, measured: a needs-you read through another procedure (the
 * console reads needs-you only through `signals.*` today), `useQueries`, and
 * a `refetchInterval` set on the query client's defaults.
 */

const APP_ROOT = join(fileURLToPath(new URL(".", import.meta.url)), "..");
const SKIP_DIRS = new Set([
  "node_modules",
  ".next",
  "__tripwires__",
  ".turbo",
  "coverage",
]);
const FLOOR_MS = 300_000;

function sourceFiles(): string[] {
  const out: string[] = [];
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir)) {
      if (SKIP_DIRS.has(entry)) continue;
      const full = join(dir, entry);
      if (statSync(full).isDirectory()) walk(full);
      else if (/\.tsx?$/.test(entry) && !/\.test\.tsx?$/.test(entry))
        out.push(full);
    }
  };
  walk(APP_ROOT);
  return out;
}

interface SignalsRead {
  where: string;
  procedure: string;
  /** The `refetchInterval` text, or null when the read sets none. */
  interval: string | null;
  /** Why this read breaks the rule, or null. */
  problem: string | null;
}

/** Every `….signals.<procedure>.useQuery(…)` call of a source text. */
function signalsReads(file: string, text: string): SignalsRead[] {
  const sf = ts.createSourceFile(
    file,
    text,
    ts.ScriptTarget.Latest,
    true,
    file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS
  );
  const out: SignalsRead[] = [];
  const visit = (node: ts.Node) => {
    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      node.expression.name.text === "useQuery" &&
      ts.isPropertyAccessExpression(node.expression.expression) &&
      ts.isPropertyAccessExpression(node.expression.expression.expression) &&
      node.expression.expression.expression.name.text === "signals"
    ) {
      const procedure = node.expression.expression.name.text;
      const where = `${file}:${sf.getLineAndCharacterOfPosition(node.getStart()).line + 1}`;
      const options = node.arguments[1];
      let interval: string | null = null;
      let problem: string | null = null;
      if (options && !ts.isObjectLiteralExpression(options)) {
        problem =
          "options are not an object literal (cannot read the interval)";
      } else if (options) {
        for (const p of options.properties) {
          if (ts.isSpreadAssignment(p)) {
            problem =
              "options spread another object (cannot read the interval)";
            continue;
          }
          if (
            !ts.isPropertyAssignment(p) ||
            !p.name ||
            p.name.getText(sf) !== "refetchInterval"
          )
            continue;
          const init = p.initializer;
          interval = init.getText(sf);
          if (ts.isIdentifier(init) && init.text === "NEEDS_YOU_POLL_MS") {
            // the shared constant, held to the floor below
          } else if (ts.isNumericLiteral(init)) {
            if (Number(init.text.replace(/_/g, "")) < FLOOR_MS)
              problem = `polls every ${init.text} ms (< ${FLOOR_MS})`;
          } else {
            problem = `interval ${interval} is not NEEDS_YOU_POLL_MS or a number`;
          }
        }
      }
      out.push({ where, procedure, interval, problem });
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return out;
}

const reads = sourceFiles().flatMap((f) =>
  signalsReads(relative(APP_ROOT, f), readFileSync(f, "utf8"))
);

describe("tripwire: pod admin's needs-you reads poll at most every 5 minutes", () => {
  it("the shared fallback is at least 5 minutes", () => {
    expect(NEEDS_YOU_POLL_MS).toBeGreaterThanOrEqual(FLOOR_MS);
  });

  it("scans a plausible set (non-vacuous)", () => {
    // Measured 7 Dec 2026: the nav badge's count, Review's list, a session's
    // Needs you, each polling; more reads set no interval.
    const polling = reads.filter((r) => r.interval !== null);
    expect(polling.length).toBeGreaterThanOrEqual(3);
    expect(reads.some((r) => r.procedure === "count")).toBe(true);
    expect(
      reads.some(
        (r) =>
          r.where.startsWith("app/(admin)/components/side-nav-badges.ts") &&
          r.interval === "NEEDS_YOU_POLL_MS"
      )
    ).toBe(true);
  });

  it("the checker still sees the defect (self-check)", () => {
    const sample = `
      trpc.signals.count.useQuery(undefined, { staleTime: 15_000, refetchInterval: 60_000 });
      trpc.signals.list.useQuery({ lens: "needs-you" }, { refetchInterval: ONE_MINUTE });
      trpc.signals.list.useQuery({ lens: "needs-you" }, SHARED_OPTIONS);
      trpc.signals.count.useQuery(undefined, { refetchInterval: NEEDS_YOU_POLL_MS });
      trpc.signals.count.useQuery(undefined, { refetchInterval: 300_000 });
    `;
    const found = signalsReads("sample.ts", sample);
    expect(found.map((r) => r.problem !== null)).toEqual([
      true,
      true,
      true,
      false,
      false,
    ]);
  });

  it("no signals read polls faster than NEEDS_YOU_POLL_MS", () => {
    const offenders = reads
      .filter((r) => r.problem !== null)
      .map((r) => `${r.where} signals.${r.procedure}: ${r.problem}`);
    expect(offenders).toEqual([]);
  });
});
