/**
 * The Marketplace modal's address (`?market=`) and a caller's filter: what a
 * reload reopens, what a malformed address does (nothing), and what a filter
 * the pod would refuse becomes (the whole catalog, never an error).
 */
import { describe, expect, it } from "vitest";
import {
  marketEntryKey,
  marketEntryOf,
  marketFilterOf,
  parseMarketParams,
  sameMarketView,
  withMarket,
  type MarketView,
} from "./market-address";

const params = (search: string) => {
  const p = new URLSearchParams(search);
  return (name: string) => p.get(name);
};

describe("parseMarketParams", () => {
  it("reads nothing when the address has no market", () => {
    expect(parseMarketParams(params(""))).toBeNull();
    expect(parseMarketParams(params("tab=all&market="))).toBeNull();
  });

  it("reads the catalog", () => {
    expect(parseMarketParams(params("market=catalog"))).toEqual({
      at: "catalog",
    });
  });

  it("reads one package, its source when it is not Synap's", () => {
    expect(parseMarketParams(params("market=capability:media-ffmpeg"))).toEqual(
      { at: "entry", entry: { kind: "capability", slug: "media-ffmpeg" } }
    );
    expect(
      parseMarketParams(params("market=template:crm&market-source=acme"))
    ).toEqual({
      at: "entry",
      entry: { kind: "template", slug: "crm", source: "acme" },
    });
    // Synap's own source is the default: never written, never kept.
    expect(
      parseMarketParams(params("market=skill:notes&market-source=synap"))
    ).toEqual({ at: "entry", entry: { kind: "skill", slug: "notes" } });
  });

  it("keeps a slug that holds a slash or a colon (a cell is `pack/cell`)", () => {
    expect(parseMarketParams(params("market=cell:charts%2Fbar"))).toEqual({
      at: "entry",
      entry: { kind: "cell", slug: "charts/bar" },
    });
    expect(parseMarketParams(params("market=view:a:b"))).toEqual({
      at: "entry",
      entry: { kind: "view", slug: "a:b" },
    });
  });

  it("refuses an unknown kind, a missing slug or one the pod would refuse", () => {
    expect(parseMarketParams(params("market=widget:x"))).toBeNull();
    expect(parseMarketParams(params("market=capability:"))).toBeNull();
    expect(parseMarketParams(params("market=:x"))).toBeNull();
    expect(parseMarketParams(params("market=capability"))).toBeNull();
    expect(
      parseMarketParams(params(`market=capability:${"x".repeat(201)}`))
    ).toBeNull();
  });
});

describe("withMarket", () => {
  it("writes the catalog and keeps the rest of the address", () => {
    expect(withMarket("/tools?type=code#top", { at: "catalog" })).toBe(
      "/tools?type=code&market=catalog#top"
    );
  });

  it("writes one package, with its source only when it is not Synap's", () => {
    const entry = (source?: string): MarketView => ({
      at: "entry",
      entry: { kind: "template", slug: "crm", source },
    });
    expect(withMarket("/tools", entry())).toBe("/tools?market=template%3Acrm");
    expect(withMarket("/tools", entry("synap"))).toBe(
      "/tools?market=template%3Acrm"
    );
    expect(withMarket("/tools", entry("acme"))).toBe(
      "/tools?market=template%3Acrm&market-source=acme"
    );
  });

  it("closing removes both parameters", () => {
    expect(
      withMarket(
        "/tools?type=code&market=template%3Acrm&market-source=acme",
        null
      )
    ).toBe("/tools?type=code");
  });

  it("moving from a package of another source to the catalog drops its source", () => {
    expect(
      withMarket("/x?market=template%3Acrm&market-source=acme", {
        at: "catalog",
      })
    ).toBe("/x?market=catalog");
  });

  it("an absolute address stays absolute", () => {
    expect(withMarket("https://pod.example/tools", { at: "catalog" })).toBe(
      "https://pod.example/tools?market=catalog"
    );
  });

  it("what it writes is what a reload reads", () => {
    const views: MarketView[] = [
      { at: "catalog" },
      { at: "entry", entry: { kind: "cell", slug: "charts/bar" } },
      { at: "entry", entry: { kind: "capability", slug: "x", source: "acme" } },
    ];
    for (const view of views) {
      const href = withMarket("/home?a=1", view);
      const back = parseMarketParams(params(new URL(href, "http://x").search));
      expect(sameMarketView(back, view)).toBe(true);
    }
  });
});

describe("marketFilterOf", () => {
  it("keeps what the pod accepts, trimmed", () => {
    expect(
      marketFilterOf({
        kind: "capability",
        source: " acme ",
        intent: " transcribe_media ",
      })
    ).toEqual({
      kind: "capability",
      source: "acme",
      intent: "transcribe_media",
    });
  });

  it("drops an unknown kind, an empty value and an over-long intent", () => {
    expect(
      marketFilterOf({ kind: "widget", source: "  ", intent: "x".repeat(101) })
    ).toEqual({});
    expect(marketFilterOf(null)).toEqual({});
    expect(marketFilterOf(undefined)).toEqual({});
  });
});

describe("one package, one name", () => {
  it("Synap's source is the unnamed default", () => {
    expect(
      marketEntryOf({ kind: "skill", slug: "a", source: "synap" })
    ).toEqual({ kind: "skill", slug: "a" });
    expect(marketEntryOf({ kind: "skill", slug: "a", source: "acme" })).toEqual(
      { kind: "skill", slug: "a", source: "acme" }
    );
  });

  it("the same package from two sources is two screens", () => {
    const a = { kind: "skill" as const, slug: "a" };
    const b = { ...a, source: "acme" };
    expect(
      sameMarketView({ at: "entry", entry: a }, { at: "entry", entry: b })
    ).toBe(false);
    expect(marketEntryKey(a)).not.toBe(marketEntryKey(b));
    expect(marketEntryKey(a)).toBe(marketEntryKey({ ...a, source: "synap" }));
  });

  it("closed is only the same as closed", () => {
    expect(sameMarketView(null, null)).toBe(true);
    expect(sameMarketView(null, { at: "catalog" })).toBe(false);
  });
});
