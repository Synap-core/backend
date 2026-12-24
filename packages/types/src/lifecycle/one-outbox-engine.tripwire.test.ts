/**
 * TRIPWIRE — one outbox engine (durable-events plan 0cd0e3bc, E1).
 *
 * The claim, settle, backoff and due-list of an outbox existed twice (the
 * transition outbox and the inbound delivery outbox), each with its own copy
 * of a backoff formula that had already overflowed once (finding 5226a61b).
 * They are one engine now (`packages/database/src/services/outbox/engine.ts`);
 * this keeps them one:
 *
 *  1. No source file but the engine writes a lease or a backoff: the lease
 *     write (`claimedUntil: sql\`now() + make_interval…`) and the backoff
 *     formula (`power(2, …)`) appear in `engine.ts` only.
 *  2. Every table with a lease column (`claimed_until`) is a STORE of the
 *     engine: some `defineOutboxStore({ … table: <it> … })` names it.
 *
 * The scanned sets are DERIVED: every non-test `.ts` file under
 * `packages/<pkg>/src` and `apps/<app>/src` (1), every schema file under
 * `packages/database/src/schema` (2). Each scan asserts it found a plausible
 * number of things and can still see a literal sample of what it hunts.
 *
 * WHY IT LIVES HERE (a scan of the whole repo, so any package could hold
 * it): CI runs every tripwire in one shard of 360 s, and main sat at 360 s;
 * a tripwire costs its package's measured seconds per test file
 * (scripts/test-ratchet-shards.mjs), and this package's are among the
 * cheapest. In `@synap/database` (2.1 s a file) it split the shard in two.
 *
 * Does NOT cover: a lease written through raw SQL text with another column
 * name (`locked_until`); a lease written through a typed sql tag
 * (`claimedUntil: sql<Date>` then the template: LEASE_WRITE_RE wants `sql`
 * directly followed by the backtick); or a backoff written without
 * `power(2` (a lookup table, `2 ^ n`). It catches the copy-paste of today's two shapes, which is
 * how the second copy was born.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const REPO = path.resolve(__dirname, "../../../..");
const ENGINE = "packages/database/src/services/outbox/engine.ts";
const SCHEMA_DIR = "packages/database/src/schema";

/** A lease or backoff WRITE: the shapes the engine owns. */
const LEASE_WRITE_RE =
  /claimed_?until\W{0,4}:\s*sql`\s*now\(\)\s*\+\s*make_interval/i;
const BACKOFF_RE = /power\(\s*2\s*,/;
/** A table declaring a lease column, and the drizzle export that holds it. */
const TABLE_RE = /export const (\w+)\s*=\s*pgTable\(\s*["'](\w+)["']/g;
const LEASE_COLUMN_RE = /["']claimed_until["']/;
const STORE_RE = /defineOutboxStore\(\{[^}]*?\btable:\s*(\w+)/g;

function walk(dir: string): string[] {
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return [];
  }
  return names.flatMap((name) => {
    if (name === "node_modules" || name === "dist" || name.startsWith("."))
      return [];
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) return walk(full);
    return full.endsWith(".ts") &&
      !full.endsWith(".d.ts") &&
      !/\.(test|spec)\.ts$/.test(full)
      ? [full]
      : [];
  });
}

function sourceFiles(): string[] {
  return ["packages", "apps"].flatMap((top) =>
    readdirSync(path.join(REPO, top))
      .filter((d) => statSync(path.join(REPO, top, d)).isDirectory())
      .flatMap((d) => walk(path.join(REPO, top, d, "src")))
  );
}

const rel = (f: string) => path.relative(REPO, f).split(path.sep).join("/");

describe("one outbox engine", () => {
  const files = sourceFiles();

  it("the scans can still see what they hunt", () => {
    expect(
      LEASE_WRITE_RE.test(
        "claimedUntil: sql`now() + make_interval(secs => ${LEASE})`"
      )
    ).toBe(true);
    expect(
      LEASE_WRITE_RE.test(
        "[store.claimedUntil]: sql`now() + make_interval(secs => 1)`"
      )
    ).toBe(true);
    expect(BACKOFF_RE.test("least(power(2, least(attempts, 12)), 3600)")).toBe(
      true
    );
    const store = "defineOutboxStore({\n  name: 'x',\n  table: someTable,\n";
    expect([...store.matchAll(STORE_RE)].map((m) => m[1])).toEqual([
      "someTable",
    ]);
    // Non-vacuity: the derived set is the repo, not an empty glob.
    expect(files.length).toBeGreaterThan(500);
    expect(files.map(rel)).toContain(ENGINE);
  });

  it("only the engine writes a lease or a backoff", () => {
    const offenders = files
      .filter((f) => rel(f) !== ENGINE)
      .filter((f) => {
        const src = readFileSync(f, "utf8");
        return LEASE_WRITE_RE.test(src) || BACKOFF_RE.test(src);
      })
      .map(rel);
    expect(offenders).toEqual([]);
    // The engine itself still holds both (else the scan watches nothing).
    const engine = readFileSync(path.join(REPO, ENGINE), "utf8");
    expect(LEASE_WRITE_RE.test(engine)).toBe(true);
    expect(BACKOFF_RE.test(engine)).toBe(true);
  });

  it("every table with a lease column is a store of the engine", () => {
    const leased = walk(path.join(REPO, SCHEMA_DIR)).flatMap((f) => {
      const src = readFileSync(f, "utf8");
      // Each table's text runs to the next `pgTable(` declaration.
      const tables = [...src.matchAll(TABLE_RE)];
      return tables
        .map((m, i) => ({
          exportName: m[1],
          sqlName: m[2],
          body: src.slice(m.index, tables[i + 1]?.index ?? src.length),
        }))
        .filter((t) => LEASE_COLUMN_RE.test(t.body))
        .map((t) => t.exportName);
    });
    // Today: lifecycleTransitionOutbox and inboundDeliveries.
    expect(leased.length).toBeGreaterThanOrEqual(2);
    expect(leased).toContain("lifecycleTransitionOutbox");

    const stores = new Set(
      files.flatMap((f) =>
        [...readFileSync(f, "utf8").matchAll(STORE_RE)].map((m) => m[1])
      )
    );
    expect(leased.filter((t) => !stores.has(t))).toEqual([]);
  });
});
