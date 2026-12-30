/**
 * TRIPWIRE: every POST the grant fence classes a READ (`hubRouteClass` =
 * "read": `GRANT_REST_POST_READS`) is accounted for: it writes nothing, or it
 * is wrapped by the guarded-write wrapper, or it is listed here with the
 * reason it writes and is not wrapped. Finding 4d8b5f83 (three read-class POSTs
 * that write skipped the write wrapper, so a timed-out retry ran twice) and its
 * LONG-TERM SOLUTION paragraph: "let the tripwire derive the list instead of a
 * hand list".
 *
 * Why this is separate from `write-request-doors.tripwire.test.ts`: that one
 * judges only routes the fence classes WRITE. `unguardedHubRoute` answers
 * "not-a-write" for every read-class POST, so a read-class POST that writes
 * was invisible to every gate (the three of the finding).
 *
 * WHAT IS DERIVED (nothing here is a hand list of routes to scan):
 *  - the POST routes: every SERVED route (`hubProtocolRestApp.routes`) that is
 *    a POST and that `hubRouteClass` calls "read";
 *  - the write signal of each: its SERVED handler source (the validators and
 *    the route's own handler, as `grant-door-classification` reads them), and
 *    the source of the service functions it calls, two calls deep, read from
 *    the api and jobs packages' own files (an exported function found by the
 *    name the handler calls). A signal is (a) a Drizzle write in that code
 *    (`.insert(`, `db|tx.update(` / `.delete(`, `.onConflictDo`, raw
 *    INSERT/UPDATE/DELETE) or (b) the handler demanding the
 *    `hub-protocol.write` scope (a route that asks for the write scope says it
 *    writes, whatever the fence class).
 *
 * WHAT IS HAND-WRITTEN, AND WHY IT IS SAFE: the ledger below holds one row per
 * derived read POST, with a disposition and a reason. The ledger must equal
 * the derived set EXACTLY: a NEW read-class POST is red until someone looks at
 * it and writes its row (a new door can never be silently "a read"); a row for
 * a route that is gone or no longer read-class is red (no stale entry).
 *  - `reads`: the route writes nothing. The derived signal must find NOTHING
 *    in it: a row claimed `reads` whose handler writes is red.
 *  - `guarded`: it writes and the wrapper takes it (`GUARDED_FENCE_READ_ROUTES`
 *    AND the served handler carries the wrapper's marker).
 *  - `unwrapped-write`: it writes and is NOT wrapped, with the reason. The
 *    count is pinned to `UNWRAPPED_WRITE_CAP`, which may only go DOWN: wrap or
 *    reclassify a row, lower the cap in the same change.
 *
 * NOT COVERED (stated): the scan is a static signal, not an effect proof. A
 * write three calls deep, a helper whose name is not exported from api/jobs
 * source, or a write through a name the scan cannot see is not found: for
 * those the ledger row, written by whoever added the route, is the gate. The
 * scan exists to make the OBVIOUS lie (a `reads` row whose handler inserts or
 * asks the write scope) red, and the ledger to make the quiet one a decision.
 *
 * Negative control: add `app.post("/x", ...)` that inserts, with a read
 * pattern in `GRANT_REST_POST_READS` and no row here -> "every read-class POST
 * has a ledger row" goes red naming it; give it a `reads` row -> "a `reads` row
 * writes nothing" goes red with the signal. (Both proved on synthetic input by
 * the self-checks below, which run on every CI pass.)
 */
import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync } from "fs";
import { dirname, join } from "path";
import { fileURLToPath } from "url";
import { hubRouteClass } from "../access/grant-door-fence.js";
import { hubProtocolRestApp } from "../routers/hub-protocol-rest.js";
import {
  GUARDED_FENCE_READ_ROUTES,
  GUARDED_HUB_WRITE,
} from "../routers/hub-protocol/_middleware/guarded-write.js";

type Disposition = "reads" | "guarded" | "unwrapped-write";
interface Row {
  disposition: Disposition;
  reason: string;
}

/**
 * One row per read-class POST. Edit with the route; never to make a red green
 * without reading the handler.
 */
const LEDGER: Readonly<Record<string, Row>> = {
  // ── Writes nothing (the derived signal must stay empty) ──
  "POST /knowledge/search": {
    disposition: "reads",
    reason: "semantic and full-text retrieval",
  },
  "POST /knowledge/ask": {
    disposition: "reads",
    reason: "retrieval over the pod's knowledge stores",
  },
  "POST /knowledge/answer": {
    disposition: "reads",
    reason: "retrieval plus a synthesized answer",
  },
  "POST /entities/retrieve": {
    disposition: "reads",
    reason: "retrieval of entities, documents and relations",
  },
  "POST /entities/recall": {
    disposition: "reads",
    reason: "hybrid recall, rows read under the grant",
  },
  "POST /identity/resolve": {
    disposition: "reads",
    reason: "candidate lookup, writes nothing",
  },
  "POST /routing/resolve": {
    disposition: "reads",
    reason: "static routing rules over the text sent, no pod row",
  },
  "POST /rules/classify": {
    disposition: "reads",
    reason: "classifies a sentence against the rules",
  },
  "POST /capture/cluster-tabs": {
    disposition: "reads",
    reason: "clusters the tabs sent through the intelligence service",
  },
  "POST /files/:entityId/transcribe": {
    disposition: "reads",
    reason: "reads one file entity, calls the transcription provider",
  },
  "POST /media/transcribe": {
    disposition: "reads",
    reason:
      "calls the transcription provider on the bytes sent, stores nothing (the Synap AI gate makes the person's held AI key on first need, idempotent)",
  },
  "POST /packages/preflight": {
    disposition: "reads",
    reason: "the write-free preview of /packages/apply",
  },
  "POST /diagnose": {
    disposition: "reads",
    reason: "health read of a space",
  },
  "POST /capabilities/:capabilityId/credentials/:id/check": {
    disposition: "reads",
    reason:
      "runs the capability's declared read with one saved key and answers ok/failed/none; stores nothing",
  },
  // ── Writes, and the wrapper takes it ──
  "POST /capabilities/execute": {
    disposition: "guarded",
    reason: "runs a capability; wrapped (external route too)",
  },
  "POST /catalog/refresh": {
    disposition: "guarded",
    reason: "rewrites the cp_catalog_cache mirror (finding 4d8b5f83)",
  },
  "POST /channels/linkedin-reach/:personId": {
    disposition: "guarded",
    reason: "writes the measured reach (finding 4d8b5f83)",
  },
  "POST /commands/:id/run": {
    disposition: "guarded",
    reason:
      "runs an AI command: makes its thread and run and starts a Synap AI turn; a timed-out retry must not run it twice",
  },
  // ── Writes, not wrapped, with the reason (the cap only goes down) ──
  "POST /chat/turns": {
    disposition: "unwrapped-write",
    reason:
      "SSE stream; owns its retry key (clientRequestId): a retry reconnects to the SAME turn, the wrapper would answer duplicate-ignored JSON instead (finding 4d8b5f83, option 2 splits reserve from stream)",
  },
  "POST /chat/stream": {
    disposition: "unwrapped-write",
    reason:
      "deprecated twin of /chat/turns: same SSE stream, same retry contract",
  },
  "POST /chat/turns/:turnId/cancel": {
    disposition: "unwrapped-write",
    reason:
      "marks one turn, named by its turnId, cancelled; a repeat names the same turn (revisit with the chat split)",
  },
  "POST /realtime/room-ticket": {
    disposition: "unwrapped-write",
    reason:
      "mints a short-lived ticket row; each call is meant to mint a fresh one, a replayed stored ticket would be stale",
  },
  "POST /realtime/presence-ticket": {
    disposition: "unwrapped-write",
    reason:
      "mints a short-lived presence ticket row; each call is meant to mint a fresh one",
  },
  "POST /frame/read": {
    disposition: "unwrapped-write",
    reason:
      "writes only its frame_read_log line; a replayed stored answer would serve stale pod data to a read",
  },
  "POST /workspaces/ensure-template": {
    disposition: "unwrapped-write",
    reason:
      "ensure semantics: install is a governed write through the tRPC catalog router, a retry finds the standing and installs nothing twice",
  },
  "POST /focus-sessions/:id/recall": {
    disposition: "unwrapped-write",
    reason:
      "re-runs the session's recall and replaces its result; running again is the point of 'recall again'",
  },
  "POST /memory/search": {
    disposition: "unwrapped-write",
    reason:
      "semantic fact recall; fire-and-forget bump of access_count and last_accessed_at on the facts returned, a counter: a retry bumps twice, harmless",
  },
  "POST /skills/:id/dry-run": {
    disposition: "unwrapped-write",
    reason:
      "a preview run; external effects are recorded, never made; each call is a fresh preview",
  },
};

/** Rows that write and are not wrapped. May only go DOWN (wrap one, lower it). */
const UNWRAPPED_WRITE_CAP = 10;

// ── The derived write signal ────────────────────────────────────────────────

const HERE = dirname(fileURLToPath(import.meta.url));
const API_SRC = join(HERE, "..");
const JOBS_SRC = join(HERE, "..", "..", "..", "jobs", "src");

function walk(dir: string, out: string[] = []): string[] {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (
      e.name === "node_modules" ||
      e.name === "dist" ||
      e.name === "__tests__" ||
      e.name === "__tripwires__"
    )
      continue;
    const p = join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (
      e.name.endsWith(".ts") &&
      !e.name.endsWith(".test.ts") &&
      !e.name.endsWith(".d.ts")
    )
      out.push(p);
  }
  return out;
}

const DEF =
  /^export (?:async )?function (\w+)|^export const (\w+) *(?::[^=]+)?= *(?:async )?\(/gm;

/** Exported function name -> every body found under that name (superset). */
function buildDefs(
  files: ReadonlyArray<readonly [string, string]>
): Map<string, string[]> {
  const defs = new Map<string, string[]>();
  for (const [, text] of files) {
    for (const m of text.matchAll(DEF)) {
      const name = (m[1] ?? m[2])!;
      const start = m.index!;
      const ends = [text.indexOf("\n}", start), text.indexOf("\n};", start)]
        .filter((i) => i > 0)
        .sort((a, b) => a - b);
      const body = text.slice(start, ends[0] ?? text.length);
      defs.set(name, [...(defs.get(name) ?? []), body]);
    }
  }
  return defs;
}

const DB_WRITE =
  /\.insert\(|\b(?:db|tx|trx|\w+Db|\w+Tx|database)\.(?:update|delete)\(|\.onConflictDo|\bsql`\s*(?:INSERT|UPDATE|DELETE)/i;
const WRITE_SCOPE = /hub-protocol\.write/;
/** A call: `name(` or the test transform's `(0, __vi_import_n__.name)(`. */
const CALL = /(?<![.\w])(\w+)\s*\(|__vi_import_\d+__\.(\w+)\)?\s*\(/g;

/** What `source` shows of writing, following its calls `depth` levels deep. */
export function writeSignals(
  source: string,
  defs: ReadonlyMap<string, string[]>,
  depth: number,
  seen: Set<string> = new Set(),
  via = "handler"
): string[] {
  const hits: string[] = [];
  if (DB_WRITE.test(source)) hits.push(`${via}: a database write`);
  if (WRITE_SCOPE.test(source)) hits.push(`${via}: asks hub-protocol.write`);
  if (depth === 0) return hits;
  for (const m of source.matchAll(CALL)) {
    const name = (m[1] ?? m[2])!;
    if (seen.has(name) || !defs.has(name)) continue;
    seen.add(name);
    for (const body of defs.get(name)!)
      hits.push(
        ...writeSignals(body, defs, depth - 1, seen, `${via} > ${name}`)
      );
  }
  return hits;
}

// ── The served routes ───────────────────────────────────────────────────────

const ID = "3f2a1b4c-5d6e-4f70-8192-a3b4c5d6e7f8";
function concrete(path: string): string {
  return path.replace(/:[A-Za-z0-9_]+(\{[^}]*\})?\??/g, ID).replace(/\*/g, "x");
}

interface ReadPost {
  door: string;
  /** Every handler registered for the route, as served. */
  source: string;
  guarded: boolean;
}

function derivedReadPosts(): ReadPost[] {
  const byDoor = new Map<string, ReadPost>();
  for (const r of hubProtocolRestApp.routes as Array<{
    method: string;
    path: string;
    handler: unknown;
  }>) {
    if (r.method !== "POST") continue;
    if (hubRouteClass("POST", concrete(r.path)) !== "read") continue;
    const door = `POST ${r.path}`;
    const prev = byDoor.get(door);
    const marker = (r.handler as Record<symbol, unknown> | null)?.[
      GUARDED_HUB_WRITE
    ];
    byDoor.set(door, {
      door,
      source: `${prev?.source ?? ""}\n${String(r.handler)}`,
      guarded: prev?.guarded === true || typeof marker === "string",
    });
  }
  return [...byDoor.values()];
}

const DEFS = buildDefs(
  [...walk(API_SRC), ...walk(JOBS_SRC)].map(
    (p) => [p, readFileSync(p, "utf8")] as const
  )
);
const POSTS = derivedReadPosts();
const row = (door: string) => LEDGER[door];

describe("tripwire: every read-class POST is accounted for", () => {
  it("derives the routes and the corpus it scans (non-vacuity)", () => {
    expect(POSTS.length).toBeGreaterThanOrEqual(20);
    expect(POSTS.map((p) => p.door)).toEqual(
      expect.arrayContaining([
        "POST /knowledge/search",
        "POST /catalog/refresh",
        "POST /chat/turns",
      ])
    );
    expect(DEFS.size).toBeGreaterThan(500);
    expect(DEFS.has("frameRead")).toBe(true);
  });

  it("every read-class POST has a ledger row, and every row is a read-class POST", () => {
    const derived = POSTS.map((p) => p.door);
    expect(
      derived.filter((d) => !row(d)),
      "A POST the grant fence classes a READ (GRANT_REST_POST_READS in " +
        "access/grant-door-fence.ts) has no row in LEDGER. Decide: does it write? " +
        "If not, add a `reads` row (the scan then checks it). If it writes, wrap " +
        "it (GUARDED_FENCE_READ_ROUTES in guarded-write.ts, a `guarded` row) or, " +
        "when a retry must not be replayed, an `unwrapped-write` row with the " +
        "reason (and raise nothing: the cap only goes down, so split the route " +
        "or class it a write in the fence instead). Finding 4d8b5f83."
    ).toEqual([]);
    expect(
      Object.keys(LEDGER).filter((d) => !derived.includes(d)),
      "A LEDGER row names a route that is no longer a served read-class POST: remove it."
    ).toEqual([]);
  });

  it("a `reads` row writes nothing (the derived signal finds none)", () => {
    const lies = POSTS.filter((p) => row(p.door)?.disposition === "reads")
      .map((p) => [p.door, writeSignals(p.source, DEFS, 2)] as const)
      .filter(([, s]) => s.length > 0)
      .map(([d, s]) => `${d} => ${s.join("; ")}`);
    expect(
      lies,
      "A route declared `reads` writes (database write in its code, or it asks " +
        "the write scope). Wrap it (GUARDED_FENCE_READ_ROUTES), or class it a " +
        "write in the fence (remove it from GRANT_REST_POST_READS)."
    ).toEqual([]);
  });

  it("a `guarded` row is wrapped, and every wrapped fence-read POST has one", () => {
    const wrongGuard = POSTS.filter(
      (p) => row(p.door)?.disposition === "guarded"
    )
      .filter((p) => !p.guarded || !GUARDED_FENCE_READ_ROUTES.includes(p.door))
      .map((p) => p.door);
    expect(wrongGuard).toEqual([]);
    const unledgered = POSTS.filter(
      (p) =>
        (p.guarded || GUARDED_FENCE_READ_ROUTES.includes(p.door)) &&
        row(p.door)?.disposition !== "guarded"
    ).map((p) => p.door);
    expect(unledgered).toEqual([]);
  });

  it("the unwrapped writes are counted, justified, and only shrink", () => {
    const unwrapped = Object.entries(LEDGER).filter(
      ([, r]) => r.disposition === "unwrapped-write"
    );
    expect(
      unwrapped.length,
      "Wrapping or reclassifying one lowers UNWRAPPED_WRITE_CAP in the same change; it never goes up."
    ).toBe(UNWRAPPED_WRITE_CAP);
    expect(
      unwrapped
        .filter(([door]) => POSTS.find((p) => p.door === door)?.guarded)
        .map(([d]) => d),
      "A wrapped route is a `guarded` row"
    ).toEqual([]);
    expect(
      Object.entries(LEDGER)
        .filter(([, r]) => r.reason.trim().length < 20)
        .map(([d]) => d)
    ).toEqual([]);
  });

  it("the scan is not vacuous on the real tree (it sees known writers)", () => {
    const sig = (door: string) =>
      writeSignals(POSTS.find((p) => p.door === door)!.source, DEFS, 2);
    // Asks the write scope in its own handler.
    expect(sig("POST /skills/:id/dry-run").join()).toMatch(
      /hub-protocol\.write/
    );
    // A database write in the handler's own code (the access-count bump).
    expect(sig("POST /memory/search").join()).toMatch(/a database write/);
  });

  it("self-check: the scan goes red on a write it should see", () => {
    const defs = buildDefs([
      [
        "a.ts",
        "export async function saveThing(x) {\n  await db.insert(things).values(x);\n}\n" +
          "export async function viaHelper(x) {\n  await saveThing(x);\n}\n",
      ],
    ]);
    // a direct write
    expect(writeSignals("await tx.insert(t).values(1)", defs, 2)).toHaveLength(
      1
    );
    // a write the handler asks the write scope for
    expect(
      writeSignals('hasScope(s, "hub-protocol.write")', defs, 2)
    ).toHaveLength(1);
    // a write in a called service, the test transform's call shape
    expect(
      writeSignals("await (0, __vi_import_3__.saveThing)(x)", defs, 2).join()
    ).toMatch(/saveThing/);
    // two calls down
    expect(writeSignals("await viaHelper(x)", defs, 2).join()).toMatch(
      /viaHelper > saveThing/
    );
    // a pure read is clean
    expect(
      writeSignals(
        "const rows = await db.select().from(t); return c.json(rows)",
        defs,
        2
      )
    ).toEqual([]);
  });
});
