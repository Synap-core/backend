/**
 * A feed is fetched through the pod's guarded fetch for outside addresses,
 * and its size is capped.
 */
import { createServer } from "node:http";
import { describe, it, expect, vi } from "vitest";

// The pod's shared utilities load its config on import, which wants a
// database address; this suite never connects to it.
vi.hoisted(() => {
  process.env.DATABASE_URL ??= "postgresql://test:test@localhost:5432/test";
});
import {
  RSSDirectProvider,
  FEED_MAX_BYTES,
  readFeedText,
} from "../RSSDirectProvider.js";

const provider = new RSSDirectProvider();

describe("rss-direct fetches outside addresses only", () => {
  it("refuses an address on this machine, and never reaches it", async () => {
    let hits = 0;
    const server = createServer((_req, res) => {
      hits++;
      res.end("<rss/>");
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const { port } = server.address() as { port: number };
    const url = `http://127.0.0.1:${port}/feed.xml`;
    try {
      await expect(provider.fetch({ url }, {})).rejects.toThrow();
      expect(await provider.testConnection({ url })).toMatchObject({
        ok: false,
      });
      expect(hits).toBe(0);
    } finally {
      server.close();
    }
  });

  it("refuses the cloud metadata address", async () => {
    await expect(
      provider.fetch({ url: "http://169.254.169.254/latest/meta-data/" }, {})
    ).rejects.toThrow(/not allowed|blocked|private|internal|address/i);
  });
});

describe("rss-direct caps the size of a feed", () => {
  it("refuses a feed over the limit, by its length or as it streams", async () => {
    const big = "x".repeat(FEED_MAX_BYTES + 1);
    await expect(readFeedText(new Response(big))).rejects.toThrow(/too large/);
    const streamed = new Response(
      new ReadableStream({
        start(c) {
          c.enqueue(new TextEncoder().encode(big));
          c.close();
        },
      })
    );
    await expect(readFeedText(streamed)).rejects.toThrow(/too large/);
  });

  it("reads a feed under the limit", async () => {
    expect(await readFeedText(new Response("<rss/>"))).toBe("<rss/>");
  });

  it("drops a leading byte-order mark, as a plain read of the body does", async () => {
    const body = new Uint8Array([0xef, 0xbb, 0xbf, ...Buffer.from("<rss/>")]);
    expect(await readFeedText(new Response(body))).toBe("<rss/>");
  });
});
