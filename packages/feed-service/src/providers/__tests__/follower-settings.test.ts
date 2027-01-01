/**
 * A source is sent as its owner set it: what a follower's params may say, for
 * every registered provider.
 */
import { describe, expect, it } from "vitest";
import { readFollowerParams, sourceProviderRegistry } from "../../index.js";

const providers = sourceProviderRegistry.list();
const relay = sourceProviderRegistry.get("cp-relay")!.meta;

/** What says where a source is sent, or with what. */
const OWNERS =
  /url|base|host|endpoint|address|method|header|body|key|token|secret|auth|credential|cookie/i;

describe("every provider says what a follower may ask it", () => {
  it("sees the built-in providers", () => {
    expect(providers.map((p) => p.type).sort()).toEqual([
      "cp-relay",
      "http-api",
      "rss-direct",
    ]);
    expect("relayUrl").toMatch(OWNERS);
  });

  it.each(providers)("$type: a list, or null for nothing", (meta) => {
    expect(meta).toHaveProperty("followerSearches");
    expect(meta.followerSearches).not.toBeUndefined();
    for (const keys of Object.values(meta.followerSearches ?? {})) {
      expect(keys.length).toBeGreaterThan(0);
      expect(keys.filter((key) => OWNERS.test(key))).toEqual([]);
    }
  });

  it.each(providers)("$type: none of its own settings", (meta) => {
    const params = {
      endpoint: "https://a.test",
      url: "https://a.test",
      method: "POST",
      headers: { "X-Api": "vault://x" },
      body: "vault://x",
      relayUrl: "https://a.test",
      relayKey: "vault://x",
      upstreamType: "rsshub",
      upstreamConfig: { route: "/x" },
    };
    for (const own of [true, false]) {
      expect(readFollowerParams(meta, params, own)).toEqual({
        searches: [],
        ignored: Object.keys(params),
      });
    }
  });
});

it("a provider that says nothing takes nothing", () => {
  const params = {
    endpoint: "https://a.test",
    derivedQueries: [{ upstreamType: "rsshub", config: { route: "/x" } }],
  };
  for (const own of [true, false]) {
    expect(readFollowerParams({} as never, params, own)).toEqual({
      searches: [],
      ignored: ["endpoint", "derivedQueries"],
    });
  }
});

describe("a subscription's settings and searches", () => {
  it("its own settings are never named as ignored", () => {
    const params = {
      feedType: "leads",
      scheduleCron: "0 6 * * *",
      timezone: "Europe/Paris",
      agentConfig: { criteria: "seed" },
      targetProfileSlug: "company",
      urlAsWebsite: true,
      derivedQueries: [],
    };
    for (const meta of providers) {
      expect(readFollowerParams(meta, params, false).ignored).toEqual([]);
    }
  });

  it("a search keeps its search keys and loses the others", () => {
    const read = readFollowerParams(
      relay,
      {
        derivedQueries: [
          {
            upstreamType: "rsshub",
            config: { route: "/hn", rsshubBase: "https://a.test" },
            label: "HN",
          },
          { upstreamType: "web-scraper", config: { url: "https://a.test" } },
          { upstreamType: "constructor", config: { query: "x" } },
        ],
      },
      false
    );
    expect(read).toEqual({
      searches: [
        { upstreamType: "rsshub", config: { route: "/hn" }, label: "HN" },
      ],
      ignored: [
        "derivedQueries.rsshub.rsshubBase",
        "derivedQueries.web-scraper",
        "derivedQueries.constructor",
      ],
    });
  });

  it("on their own source, the planned searches stay as written", () => {
    const derivedQueries = [
      {
        upstreamType: "web-scraper",
        config: { url: "https://page.test", feedType: "news" },
        label: "Page",
      },
    ];
    expect(readFollowerParams(relay, { derivedQueries }, true)).toEqual({
      searches: derivedQueries,
      ignored: [],
    });
  });

  it("a provider that takes no search names it as ignored", () => {
    const http = sourceProviderRegistry.get("http-api")!.meta;
    const derivedQueries = [
      { upstreamType: "rsshub", config: { route: "/x" } },
    ];
    expect(readFollowerParams(http, { derivedQueries }, true)).toEqual({
      searches: [],
      ignored: ["derivedQueries"],
    });
  });
});
