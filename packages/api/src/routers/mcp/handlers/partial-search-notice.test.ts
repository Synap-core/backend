/**
 * Part of the search down, on every door of the ONE recall: the reply's FIRST
 * line says it in words and names the list call that does not depend on
 * search. An agent read `sources: []` with only the tag `semantic:vector-down`
 * near the end as "this pod has no ideal client", and told its owner so.
 *
 * REAL: the MCP handler, the Hub routes, `ask()`, the synthesis (its AI call
 * fails, or `detail: "sources"` asks for none). STUBBED: what the entity recall
 * returns, the other lanes' reads.
 */
import { OpenAPIHono } from "@hono/zod-openapi";
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  down: true,
  rows: [] as Array<Record<string, unknown>>,
  kinds: [] as string[],
  there: undefined as string | undefined,
  asked: [] as Array<Record<string, unknown>>,
}));
vi.mock("../../../services/knowledge/what-is-there.js", () => ({
  whatIsThere: async (asked: Record<string, unknown>) => {
    h.asked.push(asked);
    return h.there;
  },
}));
vi.mock("@synap/database", async (importOriginal) => {
  const rows = () => Promise.resolve(h.rows);
  return {
    ...(await importOriginal<Record<string, unknown>>()),
    db: { select: () => ({ from: () => ({ where: rows }) }) },
    knowledgeKeysRepository: { searchFullText: async () => [] },
    knowledgeRepository: { searchFacts: async () => [] },
  };
});
vi.mock("../../../services/knowledge/resolve-lens.js", () => ({
  resolveKnowledgeLens: async () => ({ workspaceId: null, catalog: [] }),
}));
vi.mock("../../../services/retrieval/retrieve.js", () => ({
  retrieve: async () => ({
    entities: h.rows,
    understanding: {
      profileTypes: h.kinds,
      propertyHints: [],
      temporal: false,
      confidence: 0,
      cleanedQuery: "",
    },
    source: h.down ? "typesense" : "hybrid",
    vectorDown: h.down,
    verdict: h.rows.length > 0 ? "ambiguous" : "empty",
  }),
}));
vi.mock(
  "../../../services/retrieval/hybrid-recall.js",
  async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    hybridRecall: async () => ({
      ids: h.rows.map((r) => r.id),
      usedVector: !h.down,
      vectorDown: h.down,
    }),
  })
);
vi.mock("../../../services/library/ask-lane.js", () => ({
  searchLibraryForAsk: async () => ({ items: [], readTextSearch: "ok" }),
}));
vi.mock("../../../utils/pending-capture-dedup.js", () => ({
  findPendingTextMatches: async () => [],
}));
vi.mock("../../../services/discover/space-catalog.js", () => ({
  suggestSpacesForKinds: async () => ({ matches: [] }),
}));
vi.mock("../../../utils/intelligence-routing.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getDefaultActiveService: async () => ({
    endpoint: "http://is.test",
    apiKey: "k",
  }),
}));

const { readHandlers } = await import("./read.js");
const { registerKnowledgeRoutes } =
  await import("../../hub-protocol/rest/knowledge.js");
const { registerEntitiesRoutes } =
  await import("../../hub-protocol/rest/entities.js");
import type { HubHono, HubVariables } from "../../hub-protocol/rest/_shared.js";

const USER = "33333333-3333-4333-8333-333333333333";
const QUERY = "who is our ideal client";

async function mcp(detail: string) {
  const res = (await readHandlers.synap_ask!({
    toolName: "synap_ask",
    args: { query: QUERY, detail },
    userId: USER,
    apiKeyScopes: ["mcp.read"],
    caller: {} as never,
  } as never)) as { content: Array<{ text: string }> };
  return res.content[0]!.text;
}
async function hub(path: string, more: Record<string, unknown> = {}) {
  const app: HubHono = new OpenAPIHono<{ Variables: HubVariables }>();
  app.use("*", async (c, next) => {
    c.set("scopes", ["hub-protocol.read"]);
    c.set("userId", USER);
    await next();
  });
  registerKnowledgeRoutes(app);
  registerEntitiesRoutes(app);
  const res = await app.request(path, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ query: QUERY, ...more }),
  });
  expect(res.status).toBe(200);
  return res.text();
}
const DOORS: Array<[string, "mcp" | "hub", () => Promise<string>]> = [
  ["synap_ask, sources only", "mcp", () => mcp("sources")],
  ["synap_ask, its AI answer failed", "mcp", () => mcp("full")],
  ["POST /knowledge/search", "hub", () => hub("/knowledge/search")],
  ["POST /knowledge/ask", "hub", () => hub("/knowledge/ask")],
  [
    "POST /knowledge/answer",
    "hub",
    () => hub("/knowledge/answer", { detail: "sources" }),
  ],
  ["POST /entities/recall", "hub", () => hub("/entities/recall")],
];
const ROW = {
  id: "44444444-4444-4444-8444-444444444444",
  title: "Workshops that sell online",
  profileSlug: "audience",
};

beforeEach(() => {
  h.down = true;
  h.rows = [];
  h.kinds = [];
  h.there = undefined;
  h.asked = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => Response.json({ error: "down" }, { status: 503 }))
  );
});

describe.each(DOORS)("%s", (_name, door, call) => {
  it.each([
    ["empty", []],
    ["not empty", [ROW]],
  ])("search by meaning down, %s: said first, in words", async (_how, rows) => {
    h.rows = rows;
    const text = await call();
    const reply = JSON.parse(text) as Record<string, unknown>;
    expect(Object.keys(reply)[0]).toBe("notice");
    expect(reply.notice).toMatch(
      /^Search by meaning is not available on this pod right now\. An empty or short answer does not mean there is nothing/
    );
    expect(reply.notice).toContain(
      door === "mcp" ? "synap_get_entities(" : "GET /api/hub/entities?"
    );
    expect(reply.notice).not.toMatch(/vector|semantic/);
    expect(reply.degraded).toContain("semantic:vector-down");
  });

  it("the whole search ran: no notice, empty or not", async () => {
    h.down = false;
    expect(JSON.parse(await call())).not.toHaveProperty("notice");
    h.rows = [ROW];
    expect(JSON.parse(await call())).not.toHaveProperty("notice");
  });
});

const THERE = 'There is to read in "Strategy": offer (2).';

it.each(DOORS)(
  "%s: names what is there, never a kind guessed from the question",
  async (_name, _door, call) => {
    h.kinds = ["client", "budget"];
    h.there = THERE;
    const { notice } = JSON.parse(await call()) as { notice: string };
    expect(notice).toContain(`before you say so, read it. ${THERE}`);
    expect(notice).not.toMatch(/client|budget/);
    expect(h.asked).toMatchObject([{ userId: USER, query: QUERY }]);
    // Counted only when part of the search did not run.
    h.down = false;
    await call();
    expect(h.asked).toHaveLength(1);
  }
);

it("a kind the caller named itself is the one to list", async () => {
  h.there = THERE;
  const { notice } = JSON.parse(
    await hub("/entities/recall", { profileSlug: "audience" })
  ) as { notice: string };
  expect(notice).toContain(
    "look with GET /api/hub/entities?profileSlug=audience."
  );
  expect(h.asked).toEqual([]);
});
