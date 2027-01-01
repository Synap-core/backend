/**
 * Where a source may be fetched from: an outside address, on every hop, or the
 * exact service the operator configured (RSSHub, the control plane).
 *
 * The real guarded fetch runs against one local server. Only its resolver is
 * replaced: `public.test` and `other.test` stand for outside hosts (the
 * server), `inside.test` resolves to a private address. A name that reaches
 * the server was resolved by that table; no other name exists.
 */
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

// The pod's shared utilities load its config on import, which wants a
// database address; this suite never connects to it.
vi.hoisted(() => {
  process.env.DATABASE_URL ??= "postgresql://test:test@localhost:5432/test";
});
vi.mock("@synap/shared-utils", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@synap/shared-utils")>();
  const names: Record<string, string> = {
    "public.test": "127.0.0.1",
    "other.test": "127.0.0.1",
    "inside.test": "10.0.0.5",
  };
  const door: typeof actual.safePublicFetch = (url, init, hops, deps) =>
    actual.safePublicFetch(url, init, hops, {
      ...deps,
      resolve: async (host) =>
        names[host] ? [{ address: names[host], family: 4 }] : [],
      isAllowedAddress: (address) => address === "127.0.0.1",
      // The server listens on an ephemeral port, never 80 or 443.
      allowedPorts: "any",
    });
  return { ...actual, safePublicFetch: door };
});

import { CPRelayProvider } from "../CPRelayProvider.js";
import { HTTPAPIProvider } from "../HTTPAPIProvider.js";
import { RSSDirectProvider } from "../RSSDirectProvider.js";

const api = new HTTPAPIProvider();
const rss = new RSSDirectProvider();
const relay = new CPRelayProvider();

const ITEM = {
  externalId: "1",
  id: 1,
  title: "One",
  url: "https://x.test/1",
  publishedAt: "2026-12-01T00:00:00Z",
};
const FEED = `<rss version="2.0"><channel><item><title>One</title>
<link>https://x.test/1</link><guid>1</guid></item></channel></rss>`;

let server: Server;
let port = 0;
let seen: Array<{ host?: string; url?: string; agent?: string; key?: string }>;

beforeAll(async () => {
  server = createServer((req, res) => {
    seen.push({
      host: req.headers.host,
      url: req.url,
      agent: req.headers["user-agent"],
      key: req.headers["x-api-key"] as string | undefined,
    });
    const to = (location: string) => res.writeHead(302, { location }).end();
    if (req.url === "/to-inside") return to(`http://inside.test:${port}/api`);
    if (req.url === "/to-other") return to(`http://other.test:${port}/api`);
    if (req.url === "/to-same") return to("/api");
    if (req.url === "/to-hub") return to(`http://127.0.0.1:${port}/api`);
    if (req.url === "/feed") return res.end(FEED);
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ items: [ITEM] }));
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  port = (server.address() as AddressInfo).port;
});
afterAll(() => new Promise<void>((r) => server.close(() => r())));

beforeEach(() => {
  seen = [];
  vi.stubEnv("RSSHUB_URL", "");
  vi.stubEnv("CONTROL_PLANE_URL", "");
  vi.stubEnv("CP_URL", "");
});
afterEach(() => vi.unstubAllEnvs());

const at = (host: string, path = "/api") => `http://${host}:${port}${path}`;
const askApi = (endpoint: string, more: Record<string, unknown> = {}) =>
  api.fetch({ endpoint, ...more }, {});
const askRelay = (relayUrl: string) =>
  relay.fetch(
    { relayUrl, relayKey: "k", upstreamType: "hn", upstreamConfig: {} },
    {}
  );

describe("a source on the private network is refused, and never reached", () => {
  const inside = () => [
    at("127.0.0.1"),
    at("localhost"),
    at("rsshub"),
    at("inside.test"),
    "http://169.254.169.254/latest/meta-data/",
  ];

  it("http-api", async () => {
    for (const url of inside())
      await expect(askApi(url), url).rejects.toThrow(/Blocked outbound/);
    expect(seen).toEqual([]);
  });

  it("rss-direct", async () => {
    for (const url of inside())
      await expect(rss.fetch({ url }, {}), url).rejects.toThrow(
        /Blocked outbound/
      );
    expect(seen).toEqual([]);
  });

  it("cp-relay, its fetch and its connection test", async () => {
    for (const url of inside()) {
      await expect(askRelay(url), url).rejects.toThrow(/Blocked outbound/);
      expect(
        await relay.testConnection({
          relayUrl: url,
          relayKey: "k",
          upstreamType: "hn",
          upstreamConfig: {},
        }),
        url
      ).toMatchObject({ ok: false });
    }
    expect(seen).toEqual([]);
  });
});

describe("an outside source", () => {
  it("is fetched, by a named client", async () => {
    const { items } = await askApi(at("public.test"));
    expect(items).toHaveLength(1);
    expect(seen).toMatchObject([
      { host: `public.test:${port}`, agent: "SynapFeedService/1.0" },
    ]);
    expect(
      (await rss.fetch({ url: at("public.test", "/feed") }, {})).items
    ).toHaveLength(1);
    expect((await askRelay(at("public.test", ""))).items).toHaveLength(1);
  });

  it("is followed to another outside address, never to a private one", async () => {
    expect((await askApi(at("public.test", "/to-other"))).items).toHaveLength(
      1
    );
    seen = [];
    await expect(askApi(at("public.test", "/to-inside"))).rejects.toThrow(
      /Blocked outbound .*10\.0\.0\.5/
    );
    expect(seen.map((s) => s.url)).toEqual(["/to-inside"]);
  });

  it("with headers of its own is followed on its host only", async () => {
    const headers = { "X-Api-Key": "secret" };
    expect(
      (await askApi(at("public.test", "/to-same"), { headers })).items
    ).toHaveLength(1);
    seen = [];
    await expect(
      askApi(at("public.test", "/to-other"), { headers })
    ).rejects.toThrow(/'other\.test', which is not an allowed host/);
    expect(seen.map((s) => s.host)).toEqual([`public.test:${port}`]);
  });
});

describe("the operator's own services, on the local network", () => {
  it("the configured RSSHub answers a feed and a JSON API", async () => {
    vi.stubEnv("RSSHUB_URL", at("127.0.0.1", "/"));
    expect((await askApi(at("127.0.0.1"))).items).toHaveLength(1);
    expect(
      (await rss.fetch({ url: at("127.0.0.1", "/feed") }, {})).items
    ).toHaveLength(1);
  });

  it("the configured control plane answers a relay", async () => {
    vi.stubEnv("CONTROL_PLANE_URL", at("127.0.0.1", ""));
    expect((await askRelay(at("127.0.0.1", ""))).items).toHaveLength(1);
  });

  it("only the exact origin passes: not another port, name, or a longer host", async () => {
    vi.stubEnv("RSSHUB_URL", at("127.0.0.1", ""));
    for (const url of [
      "http://127.0.0.1:1/api",
      at("localhost"),
      `https://127.0.0.1:${port}/api`,
      `http://127.0.0.1:${port}@inside.test/api`,
    ])
      await expect(askApi(url), url).rejects.toThrow(/Blocked outbound/);
    expect(seen).toEqual([]);
  });

  it("each passes for its own kind of source alone", async () => {
    vi.stubEnv("CONTROL_PLANE_URL", at("127.0.0.1", ""));
    await expect(askApi(at("127.0.0.1"))).rejects.toThrow(/Blocked outbound/);
    vi.stubEnv("CONTROL_PLANE_URL", "");
    vi.stubEnv("RSSHUB_URL", at("127.0.0.1", ""));
    await expect(askRelay(at("127.0.0.1", ""))).rejects.toThrow(
      /Blocked outbound/
    );
    expect(seen).toEqual([]);
  });

  it("no redirect leads in, and none leads out", async () => {
    vi.stubEnv("RSSHUB_URL", at("127.0.0.1", ""));
    await expect(askApi(at("public.test", "/to-hub"))).rejects.toThrow(
      /Blocked outbound/
    );
    await expect(askApi(at("127.0.0.1", "/to-inside"))).rejects.toThrow(/302/);
    expect(seen.map((s) => s.url)).toEqual(["/to-hub", "/to-inside"]);
  });
});
