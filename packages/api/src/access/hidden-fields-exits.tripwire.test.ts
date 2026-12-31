/**
 * TRIPWIRE — a team role's hidden fields leave through NO exit unmasked
 * (team roles, 0597, step 5; `access/hidden-fields.ts`).
 *
 * The mask is applied where an answer LEAVES the pod for a person, never at
 * each of the hundreds of reads of a record's properties. So the set pinned
 * here is the set of EXITS, derived from the source, never hand-listed:
 *
 *  1. Every request door that enters the person grant (`runWithPersonGrantOf(`,
 *     `runPersonGrantIfServed(`, `personGrantHubMiddleware`) also enters the
 *     mask exit (`trpcMaskedExit(` / `runMaskedExit(` / `maskAnswer(`) in the
 *     same file, or is listed below with the door that does it for it.
 *  2. Every stream (`streamSSE`, `writeSSE`, an `text/event-stream` answer, a
 *     tRPC `.subscription(`), which no JSON exit reads, masks each message or
 *     refuses a masked person, or is listed with why it carries no record.
 *  3. Every MCP request handler masks (`tools/call`, `resources/read`) or is
 *     listed as answering no record.
 *  4. The search body and the vector leave hidden fields out: the indexer's
 *     entity reads go through `maskFields`, and so does every properties bag
 *     given to the embedding text builder (each call derived from source).
 *
 * A new door, stream or MCP handler goes red here until it masks or says why
 * it need not. The behaviour of each exit is driven in
 * `hidden-fields.pglite.test.ts` and `hidden-fields-index.pglite.test.ts`.
 */
import { expectNoneFound, offBy } from "../__tests__/scan-count.js";
import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";

const API_SRC = join(__dirname, "..");
const REPO = join(API_SRC, "..", "..", "..");

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((entry) => {
    const path = join(dir, entry);
    if (statSync(path).isDirectory())
      return entry === "node_modules" || entry === "dist"
        ? []
        : sourceFiles(path);
    return /\.ts$/.test(entry) && !/\.test\.ts$/.test(entry) ? [path] : [];
  });
}
const read = (f: string) => readFileSync(f, "utf8");
const rel = (f: string) => relative(REPO, f);

const MASKS = /trpcMaskedExit\(|runMaskedExit\(|maskAnswer\(|maskToolResult\(/;

/** 1. Person-grant entries that are not an answer's exit, with why. */
const ENTRY_NOT_AN_EXIT: Record<string, string> = {
  "packages/api/src/access/guest-containment.ts":
    "defines `runPersonGrantIfServed`, whose callers (trpc.ts, api-key-auth.ts) mask; the session doors' `refuseGuestSession` masks its JSON (`maskJsonResponse`)",
  "packages/api/src/access/door.ts":
    "realtime rooms: a masked person is refused the room (`personSeesWholeStream`)",
  "packages/api/src/routers/hub-protocol-rest.ts":
    "mounts `personGrantHubMiddleware`, which masks (access/person-grant.ts)",
  "packages/api/src/routers/mcp/http-handler.ts":
    "the MCP transport: `tools/call` and `resources/read` mask in routers/mcp/index.ts (3.)",
  "packages/api/src/routers/hub-protocol/_middleware/acting-person.ts":
    "names whose roles a key applies, ahead of `personGrantHubMiddleware`, which masks (access/person-grant.ts); it answers nothing itself",
  "packages/api/src/utils/document-edit-access.ts":
    "a document room's access verdict: a document body, no record's properties",
};

/** 2. Streams, with how each keeps hidden fields out. */
const STREAMS: Record<string, string> = {
  "packages/api/src/routers/hub-protocol/rest/events.ts":
    "MASKS: each event leaves through maskAnswer",
  "packages/api/src/routers/mcp/http-handler.ts":
    "the MCP transport: its answers are tools/call and resources/read (3.)",
  "packages/api/src/routers/chat-stream.ts":
    "AI prose: the model reads records only through Hub REST, which masks",
  "packages/api/src/routers/hub-protocol/rest/chat.ts":
    "AI prose: the model reads records only through Hub REST, which masks",
  "packages/api/src/routers/external/openai-compat.ts":
    "AI prose: the model reads records only through Hub REST, which masks",
  "packages/api/src/services/chat-turns/turn-door.ts":
    "AI prose of a turn (no record's properties enter its prompt here)",
  "packages/api/src/services/chat-turns/stream-chat-request.ts":
    "AI prose of a turn (no record's properties enter its prompt here)",
  "packages/api/src/routers/capture-progress-stream.ts":
    "a capture's progress steps, no record's properties",
  "packages/api/src/utils/structure-progress-bus.ts":
    "a structure run's progress steps, no record's properties",
  "apps/api/src/middleware/response-compression.ts":
    "names the stream content type to skip compressing it; streams nothing",
};

/** 3. MCP handlers that answer no record. */
const MCP_NO_RECORD = new Set([
  "ListToolsRequestSchema",
  "ListResourcesRequestSchema",
  "ListPromptsRequestSchema",
  "GetPromptRequestSchema",
]);
const MCP_MASKED: Record<string, RegExp> = {
  CallToolRequestSchema: /runMaskedExit\([\s\S]*maskToolResult\(/,
  ReadResourceRequestSchema: /runMaskedExit\([\s\S]*maskResourceResult/,
};

const apiFiles = sourceFiles(API_SRC);
const appFiles = sourceFiles(join(REPO, "apps", "api", "src"));

describe("1. every request door that enters the person grant masks its answer", () => {
  const entries = apiFiles
    .filter((f) =>
      /runWithPersonGrantOf\(|runPersonGrantIfServed\(|personGrantHubMiddleware/.test(
        read(f)
      )
    )
    .map(rel)
    .sort();

  it("finds the doors (non-vacuity)", () => {
    expect(entries).toEqual(
      expect.arrayContaining([
        "packages/api/src/trpc.ts",
        "packages/api/src/middleware/api-key-auth.ts",
        "packages/api/src/routers/external/middleware.ts",
        "packages/api/src/access/person-grant.ts",
      ])
    );
  });

  it("each masks, or is listed with the door that does", () => {
    const unmasked = entries.filter(
      (f) => !MASKS.test(read(join(REPO, f))) && !(f in ENTRY_NOT_AN_EXIT)
    );
    expectNoneFound(unmasked, "entry point(s) that do not enter the mask exit");
  });

  it("the tRPC doors mask a SERVED request, the outermost call only", () => {
    expect(read(join(API_SRC, "trpc.ts"))).toMatch(
      /runPersonGrantIfServed\([\s\S]{0,400}trpcMaskedExit\(isServedRequest\(opts\.ctx\.req\)/
    );
    expect(read(join(API_SRC, "middleware", "api-key-auth.ts"))).toMatch(
      /runPersonGrantIfServed\([\s\S]{0,400}trpcMaskedExit\(isServedRequest\(ctx\.req\)/
    );
  });

  it("the Hub REST middleware masks the JSON answer it wraps", () => {
    const src = read(join(API_SRC, "access", "person-grant.ts"));
    expect(src).toMatch(
      /export async function personGrantHubMiddleware[\s\S]{0,600}runMaskedExit\(next[\s\S]{0,120}maskJsonResponse\(c\)/
    );
  });
});

describe("2. every stream masks, refuses, or carries no record", () => {
  const streams = [...apiFiles, ...appFiles]
    .filter((f) =>
      /streamSSE|writeSSE|text\/event-stream|\.subscription\(/.test(read(f))
    )
    .map(rel)
    .sort();

  it("finds the streams (non-vacuity)", () => {
    expect(streams.length).toBeGreaterThanOrEqual(5);
  });

  it("each is listed with how it keeps hidden fields out", () => {
    expectNoneFound(
      offBy(streams, Object.keys(STREAMS)),
      "stream(s) not listed with how they keep hidden fields out, or listed and gone"
    );
  });

  it("a stream listed as masking or refusing does so", () => {
    for (const [f, why] of Object.entries(STREAMS)) {
      if (why.startsWith("MASKS")) expect(read(join(REPO, f))).toMatch(MASKS);
      if (why.startsWith("REFUSES"))
        expect(read(join(REPO, f))).toMatch(/viewerMaskOf\(/);
    }
  });
});

describe("3. every MCP handler masks or answers no record", () => {
  const src = read(join(API_SRC, "routers", "mcp", "index.ts"));
  const handlers = [...src.matchAll(/setRequestHandler\(\s*(\w+)/g)].map(
    (m) => m[1]!
  );

  it("finds the handlers (non-vacuity)", () => {
    expect(handlers).toEqual(
      expect.arrayContaining([
        "CallToolRequestSchema",
        "ReadResourceRequestSchema",
      ])
    );
  });

  it("each is masked or listed", () => {
    expectNoneFound(
      handlers.filter((h) => !(h in MCP_MASKED) && !MCP_NO_RECORD.has(h)),
      "handler(s) neither masked nor listed"
    );
  });

  it("tools/call and resources/read mask their answer", () => {
    for (const [schema, masked] of Object.entries(MCP_MASKED)) {
      const start = new RegExp(`setRequestHandler\\(\\s*${schema}`).exec(
        src
      )!.index;
      const next = src.indexOf("setRequestHandler(", start + 20);
      const body = src.slice(start, next === -1 ? undefined : next);
      expect(body, schema).toMatch(masked);
    }
  });
});

describe("4. search text and AI recall leave out what any role hides", () => {
  it("the search indexer's entity reads go through the one door", () => {
    const src = read(
      join(REPO, "packages", "search", "src", "services", "indexing-service.ts")
    );
    const reads = src.match(/this\.attachFacetSlugs\(/g) ?? [];
    const masked =
      src.match(
        /this\.attachFacetSlugs\(\s*db,\s*await this\.withoutHiddenFields\(/g
      ) ?? [];
    expect(reads.length).toBeGreaterThanOrEqual(2);
    expect(masked.length).toBe(reads.length);
    expect(src).toMatch(/maskFields\(row\.type, row\.properties, hidden\)/);
  });

  /**
   * Every call of the embedding text builder, derived from the source, with
   * every properties bag it is given. A bag fed in raw is a hidden value in
   * a vector every person's recall reads.
   */
  const EMBED_CALLERS: Record<string, string> = {
    // Its rows come through `withoutHiddenFields` (indexing-service.ts),
    // asserted by the test above.
    "packages/search/src/indexers/entity-indexer.ts":
      "masked before it: the indexer's entity reads",
  };
  const callArgs = (src: string, callee: string): string[] => {
    const out: string[] = [];
    let at = src.indexOf(`${callee}(`);
    while (at !== -1) {
      let i = at + callee.length + 1;
      let depth = 1;
      while (i < src.length && depth > 0) {
        if (src[i] === "(") depth++;
        else if (src[i] === ")") depth--;
        i++;
      }
      out.push(src.slice(at + callee.length + 1, i - 1));
      at = src.indexOf(`${callee}(`, i);
    }
    return out;
  };

  it("every properties bag the embedding text is built from goes through maskFields", () => {
    const roots = ["jobs", "search", "api"].map((p) =>
      join(REPO, "packages", p, "src")
    );
    const callers = roots
      .flatMap(sourceFiles)
      .filter((f) => read(f).includes("buildEntityEmbeddingText("))
      .map(rel)
      .sort();
    expect(callers).toContain("packages/jobs/src/workers/entity-embedding.ts");
    // A listed caller that no longer calls it is a stale reason.
    expectNoneFound(
      Object.keys(EMBED_CALLERS).filter((f) => !callers.includes(f)),
      "listed caller(s) that no longer call it"
    );
    let bags = 0;
    const raw: string[] = [];
    for (const f of callers) {
      if (f in EMBED_CALLERS) continue;
      for (const args of callArgs(
        read(join(REPO, f)),
        "buildEntityEmbeddingText"
      ))
        for (const m of args.matchAll(/\bproperties:\s*([^,\n]+)/g)) {
          bags++;
          if (!/^maskFields\(/.test(m[1]!.trim()))
            raw.push(`${f}: properties: ${m[1]!.trim()}`);
        }
    }
    // The record's own bag and each role's (facets): non-vacuity.
    expect(bags).toBeGreaterThanOrEqual(2);
    expectNoneFound(raw, "caller(s) that do not pass it through maskFields");
  });
});
