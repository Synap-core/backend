/**
 * The two feed-service types Add a source's From scratch answers create,
 * driven through the registry the router dispatches on, with `fetch`
 * stubbed by real-shaped bodies:
 *
 *   rss-direct  "A page or feed to follow": an RSS 2.0 or Atom address; a
 *               page that is not a feed is refused with a sentence.
 *   http-api    "An HTTP API" (key optional): a plain JSON URL with NO
 *               mapping, its items read off their own common names — a bare
 *               array (GitHub releases) or the first array of an object
 *               (CISA KEV), an item with no link of its own kept by its id.
 *
 * NOT COVERED: polling (a source config fetches only through a
 * `source_subscription`), the entity-extract worker.
 */
import { describe, it, expect, vi, afterEach } from "vitest";
import { sourceProviderRegistry, parseFeed } from "@synap/feed-service";

// A feed is read through the pod's guarded fetch (outside addresses only);
// here it answers from the same stand-in `fetch` as the other providers.
vi.mock("@synap/shared-utils", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  safePublicFetch: (url: string, init?: RequestInit) => fetch(url, init),
}));

const RSS = `<?xml version="1.0"?>
<rss version="2.0"><channel><title>Blog</title>
  <item><title>First</title><link>https://blog.test/1</link>
    <guid>post-1</guid><pubDate>Mon, 21 Dec 2026 10:00:00 GMT</pubDate></item>
  <item><title>Second</title><link>https://blog.test/2</link></item>
</channel></rss>`;

const ATOM = `<?xml version="1.0" encoding="utf-8"?>
<feed xmlns="http://www.w3.org/2005/Atom"><title>Notes</title>
  <entry><title>Only</title><id>urn:note:1</id>
    <link rel="alternate" href="https://notes.test/1"/>
    <updated>2026-12-20T08:00:00Z</updated><author><name>Ada</name></author>
  </entry>
</feed>`;

const GITHUB_RELEASES = [
  {
    id: 101,
    name: "v5.0.0",
    html_url: "https://github.com/OWASP/ASVS/releases/tag/v5.0.0",
    published_at: "2025-05-30T12:00:00Z",
    author: { login: "someone" },
  },
];

const KEV = {
  title: "CISA Catalog of Known Exploited Vulnerabilities",
  count: 1,
  vulnerabilities: [
    {
      cveID: "CVE-2026-0001",
      vulnerabilityName: "Example RCE",
      dateAdded: "2026-12-01",
      shortDescription: "A flaw.",
    },
  ],
};

function answer(body: string, type: string) {
  vi.stubGlobal(
    "fetch",
    vi.fn(
      async () =>
        new Response(body, { status: 200, headers: { "content-type": type } })
    )
  );
}

afterEach(() => vi.unstubAllGlobals());

describe("rss-direct", () => {
  const rss = sourceProviderRegistry.get("rss-direct")!;

  it("is registered", () => {
    expect(rss?.meta.type).toBe("rss-direct");
  });

  it("reads RSS 2.0 items (guid, else the link, as the id)", () => {
    const items = parseFeed(RSS)!;
    expect(items.map((i) => [i.externalId, i.title, i.url])).toEqual([
      ["post-1", "First", "https://blog.test/1"],
      ["https://blog.test/2", "Second", "https://blog.test/2"],
    ]);
    expect(items[0]!.publishedAt.toISOString()).toBe(
      "2026-12-21T10:00:00.000Z"
    );
  });

  it("reads Atom entries", () => {
    const [entry] = parseFeed(ATOM)!;
    expect(entry).toMatchObject({
      externalId: "urn:note:1",
      title: "Only",
      url: "https://notes.test/1",
      author: "Ada",
    });
  });

  it("test-connects a feed, and refuses a page that is not one", async () => {
    answer(RSS, "application/rss+xml");
    expect(await rss.testConnection({ url: "https://blog.test/feed" })).toEqual(
      { ok: true, sampleCount: 1 }
    );
    answer("<!doctype html><html><body>Hi</body></html>", "text/html");
    expect(
      await rss.testConnection({ url: "https://blog.test/" })
    ).toMatchObject({
      ok: false,
      error: "This address is not an RSS or Atom feed",
    });
  });
});

describe("http-api with no mapping (a plain JSON API URL)", () => {
  const api = sourceProviderRegistry.get("http-api")!;

  it("accepts a config that is only the address", () => {
    expect(
      api.meta.configSchema.safeParse({ endpoint: "https://api.test/x" })
        .success
    ).toBe(true);
  });

  it("reads a bare array off its items' own names (GitHub releases)", async () => {
    answer(JSON.stringify(GITHUB_RELEASES), "application/json");
    const { items } = await api.fetch(
      { endpoint: "https://api.github.com/repos/OWASP/ASVS/releases" },
      {}
    );
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      externalId: "101",
      title: "v5.0.0",
      url: "https://github.com/OWASP/ASVS/releases/tag/v5.0.0",
      author: undefined,
    });
    expect(items[0]!.publishedAt.toISOString()).toBe(
      "2025-05-30T12:00:00.000Z"
    );
  });

  it("reads the first array of an object, keeping a linkless item by id (CISA KEV)", async () => {
    answer(JSON.stringify(KEV), "application/json");
    const endpoint = "https://www.cisa.gov/kev.json";
    const { items } = await api.fetch({ endpoint }, {});
    expect(items).toEqual([
      expect.objectContaining({
        externalId: "CVE-2026-0001",
        title: "Example RCE",
        url: `${endpoint}#CVE-2026-0001`,
        excerpt: "A flaw.",
      }),
    ]);
  });

  it("keeps a declared mapping as before (an item with no link is dropped)", async () => {
    answer(JSON.stringify(KEV), "application/json");
    const { items } = await api.fetch(
      {
        endpoint: "https://www.cisa.gov/kev.json",
        itemsPath: "vulnerabilities",
        mapping: {
          externalId: "cveID",
          title: "vulnerabilityName",
          url: "url",
          publishedAt: "dateAdded",
        },
      },
      {}
    );
    expect(items).toEqual([]);
  });
});
