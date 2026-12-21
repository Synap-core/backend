/**
 * TRIPWIRE — a route the Hub write wrapper leaves its key to OWNS a durable
 * one (#2196).
 *
 * `ROUTE_KEYED_HUB_WRITES` (`_middleware/guarded-write.ts`) tells the wrapper
 * not to take the `Idempotency-Key` header as its own key on a route: the
 * route reads it, bounds it and dedupes on it in its own write. A route
 * listed there WITHOUT such a key would lose every retry protection the
 * header bought (a timed-out keyed write would run twice).
 *
 * Checked, DERIVED from the list: each `METHOD /path` is registered by
 * exactly one Hub REST file (`app.<method>("<path>"`), and the handler's own
 * source (from its registration to the next `app.` registration) both READS
 * the `Idempotency-Key` header and owes its write with a `dedupeKey:` (the
 * `event_outbox_dedupe_uq` index, durable across processes). A grep, not a
 * proof: it catches a route listed by mistake or a refactor that drops the
 * key, not a key that is read and never used.
 */
import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { ROUTE_KEYED_HUB_WRITES } from "../routers/hub-protocol/_middleware/guarded-write.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const REST = join(HERE, "../routers/hub-protocol/rest");

const sources = readdirSync(REST)
  .filter((f) => f.endsWith(".ts") && !f.includes(".test."))
  .map((f) => ({ file: f, src: readFileSync(join(REST, f), "utf8") }));

/** The handler of `method path`: its registration to the next one. */
function handlerOf(method: string, path: string) {
  const open = `app.${method.toLowerCase()}("${path}"`;
  const hits = sources.filter((s) => s.src.includes(open));
  return hits.map(({ file, src }) => {
    const start = src.indexOf(open);
    const rest = src.slice(start + open.length);
    const next = rest.search(
      /\n\s*app\.(get|post|put|patch|delete|on|openapi)\(/
    );
    return { file, body: next === -1 ? rest : rest.slice(0, next) };
  });
}

describe("ROUTE_KEYED_HUB_WRITES: each route owns a durable key", () => {
  it("the list is not empty (the check is not vacuous)", () => {
    expect(ROUTE_KEYED_HUB_WRITES.length).toBeGreaterThan(0);
  });

  for (const route of ROUTE_KEYED_HUB_WRITES) {
    it(`${route}: registered once, reads the header, owes with a dedupe key`, () => {
      const [method, path] = route.split(" ") as [string, string];
      const handlers = handlerOf(method, path);
      expect(handlers.map((h) => h.file)).toHaveLength(1);
      const body = handlers[0]!.body;
      expect(body, "reads the Idempotency-Key header").toMatch(
        /header\(\s*["']idempotency-key["']\s*\)/i
      );
      expect(body, "owes its write with a durable dedupe key").toMatch(
        /dedupeKey:\s*\S/
      );
    });
  }

  it("CONTROL: a route that owns no key fails the same check", () => {
    // `GET /agent-runs` is the read beside it: no header, no dedupe key.
    const [read] = handlerOf("GET", "/agent-runs");
    expect(read).toBeDefined();
    expect(read!.body).not.toMatch(/dedupeKey:\s*\S/);
  });
});
