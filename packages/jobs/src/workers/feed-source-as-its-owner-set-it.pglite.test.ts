/**
 * A source is sent as its owner set it, whoever follows it.
 *
 * Two people: Anna owns the sources; Ben follows the relay, the one of hers that
 * is the pod's. Real: the executor, the providers and the rows, on PGlite.
 * Faked: the network (what is asserted is the request itself), the queue, the
 * relay credential, and the vault, which answers with the name of whose vault
 * was read.
 */
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: (sql: string, params?: unknown[]) => Promise<{ rows: unknown[] }>;
  },
  vaultReads: [] as string[],
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const schema = await import("@synap/database/schema");
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  return {
    ...actual,
    db: drizzle(client, { schema: schema as never }),
    podCpAuthHeaders: async () => ({ bearer: "relay-bearer" }),
  };
});
// A source goes through the pod's guarded fetch; here it answers from the
// stand-in `fetch`.
vi.mock("@synap/shared-utils", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  safePublicFetch: (url: string, init?: RequestInit) => fetch(url, init),
}));
vi.mock("@synap/events", () => ({
  getBoss: () => ({ send: async () => "job" }),
}));
vi.mock("../utils/vault-resolver.js", () => ({
  resolveVaultReferences: async (
    flat: Record<string, string>,
    userId: string
  ) =>
    Object.fromEntries(
      Object.entries(flat).map(([key, value]) => {
        if (!value.startsWith("vault://")) return [key, value];
        h.vaultReads.push(value);
        return [key, `${value.slice("vault://".length)} of ${userId}`];
      })
    ),
}));

import { sourceConfigs, sourceSubscriptions } from "@synap/database/schema";
import { pgliteTableDdl } from "@synap/database/testing/pglite-table-ddl";
import { handleFeedSourceExecute } from "./feed-source-executor.js";

const SOURCE = randomUUID();
const SUBSCRIPTION = randomUUID();

const HTTP = {
  type: "http-api",
  name: "News",
  config: {
    endpoint: "https://anna.test/api",
    headers: { "X-Api": "vault://anna-key" },
  },
  answer: [{ id: "1", title: "One", url: "https://anna.test/1" }] as unknown,
};
const RELAY = {
  type: "cp-relay",
  name: "Synap Relay (CP-managed)",
  config: {
    relayUrl: "https://relay.test",
    relayKey: "vault://old-copy",
    upstreamType: "serpapi",
    upstreamConfig: { query: "anna's search" },
  },
  answer: { items: [] } as unknown,
};

const requests: Array<{
  url: string;
  method: string | undefined;
  headers: Record<string, string>;
  body: Record<string, unknown> | undefined;
}> = [];

/** `follower` follows Anna's source with `params`; the requests it sends. */
async function follow(
  source: typeof HTTP | typeof RELAY,
  params: Record<string, unknown>,
  follower: "anna" | "ben",
  expected: Record<string, unknown> = { ok: true }
) {
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    requests.push({
      url: String(url),
      method: init.method,
      headers: init.headers as Record<string, string>,
      body: init.body ? JSON.parse(String(init.body)) : undefined,
    });
    return Response.json(source.answer);
  });
  await h.client!.query(
    `insert into source_configs (id, user_id, provider_type, name, config, enabled)
     values ($1, 'anna', $2, $3, $4::jsonb, true)`,
    [SOURCE, source.type, source.name, JSON.stringify(source.config)]
  );
  await h.client!.query(
    `insert into source_subscriptions (id, user_id, feed_id, source_config_id, params, status)
     values ($1, $2, $3, $4, $5::jsonb, 'active')`,
    [SUBSCRIPTION, follower, randomUUID(), SOURCE, JSON.stringify(params)]
  );
  expect(
    await handleFeedSourceExecute({ data: { subscriptionId: SUBSCRIPTION } })
  ).toMatchObject(expected);
  return requests;
}

beforeAll(async () => {
  await h.client!.exec(pgliteTableDdl(sourceConfigs));
  await h.client!.exec(pgliteTableDdl(sourceSubscriptions));
}, 60_000);

beforeEach(async () => {
  requests.length = 0;
  h.vaultReads.length = 0;
  await h.client!.exec(
    `delete from source_subscriptions; delete from source_configs`
  );
});
afterEach(() => {
  vi.unstubAllGlobals();
});

const ANNAS_REQUEST = {
  url: "https://anna.test/api",
  method: "GET",
  headers: {
    "User-Agent": "SynapFeedService/1.0",
    Accept: "application/json",
    "X-Api": "anna-key of anna",
  },
  body: undefined,
};

it("an address in the params: the request goes to the source's", async () => {
  expect(
    await follow(HTTP, { endpoint: "https://other.test/in" }, "anna")
  ).toEqual([ANNAS_REQUEST]);
});

it("a method, headers and body in the params: sent as the source sets them, their reference never read", async () => {
  expect(
    await follow(
      HTTP,
      {
        method: "POST",
        headers: { "X-Other": "vault://other-key" },
        body: { key: "vault://other-key" },
      },
      "anna"
    )
  ).toEqual([ANNAS_REQUEST]);
  expect(h.vaultReads).toEqual(["vault://anna-key"]);
});

it("Ben's relay address: the relay credential goes to the source's relay", async () => {
  const [request, ...others] = await follow(
    RELAY,
    {
      endpoint: "https://ben.test",
      headers: { "X-Ben": "vault://other-key" },
      relayUrl: "https://ben.test",
      relayKey: "vault://other-key",
      upstreamType: "rsshub",
      upstreamConfig: { rsshubBase: "https://ben.test" },
    },
    "ben"
  );
  expect(others).toEqual([]);
  expect(request).toEqual({
    url: "https://relay.test/api/sources/relay",
    method: "POST",
    headers: {
      "User-Agent": "SynapFeedService/1.0",
      Authorization: "Bearer relay-bearer",
      "Content-Type": "application/json",
      Accept: "application/json",
    },
    body: {
      upstreamType: "serpapi",
      config: { query: "anna's search" },
      limit: 50,
    },
  });
  expect(h.vaultReads).toEqual([]);
});

it("Ben's searches: his words, at the source's relay, without an address of his", async () => {
  const sent = await follow(
    RELAY,
    {
      relayUrl: "https://ben.test",
      derivedQueries: [
        {
          upstreamType: "google-news-rss",
          config: { query: "seed funding", language: "fr" },
          label: "News",
        },
        {
          upstreamType: "rsshub",
          config: { route: "/hn/best", rsshubBase: "https://ben.test" },
          label: "HN",
        },
        {
          upstreamType: "web-scraper",
          config: { url: "https://ben.test" },
          label: "Page",
        },
      ],
    },
    "ben"
  );
  expect(new Set(sent.map((r) => r.url))).toEqual(
    new Set(["https://relay.test/api/sources/relay"])
  );
  expect(
    sent.map((r) => [r.body!.upstreamType, r.body!.config] as const)
  ).toEqual([
    ["google-news-rss", { query: "seed funding", language: "fr" }],
    ["rsshub", { route: "/hn/best" }],
  ]);
});

it("Anna's planned searches on her own source are sent as written", async () => {
  const sent = await follow(
    RELAY,
    {
      derivedQueries: [
        {
          upstreamType: "web-scraper",
          config: { url: "https://page.test", feedType: "news" },
          label: "Page",
        },
      ],
    },
    "anna"
  );
  expect(sent.map((r) => r.body!.config)).toEqual([
    { url: "https://page.test", feedType: "news" },
  ]);
});

const said = async () =>
  (
    await h.client!.query(
      `select status, error_message, params from source_subscriptions`
    )
  ).rows;

it("Ben on Anna's own source: nothing is sent, his follow stays and says why", async () => {
  expect(
    await follow(HTTP, { feedType: "leads" }, "ben", { ok: false })
  ).toEqual([]);
  expect(h.vaultReads).toEqual([]);
  expect(await said()).toEqual([
    {
      status: "error",
      error_message:
        "This source is kept by its owner. Ask them if you need what it brings.",
      params: { feedType: "leads" },
    },
  ]);
});

it("Ben on Anna's own relay feed, under another name: nothing is sent", async () => {
  expect(
    await follow({ ...RELAY, name: "My feed" }, {}, "ben", { ok: false })
  ).toEqual([]);
});
