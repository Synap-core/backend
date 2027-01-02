/**
 * RSSDirectProvider (`rss-direct`)
 *
 * Follows one RSS 2.0 or Atom feed by its address: the pod fetches the feed
 * itself (no relay, no key) and reads each entry into the universal
 * `SourceItem`. The only setting is the feed's URL, so "a page or feed to
 * follow" needs nothing else from the person.
 *
 * Parsing is `fast-xml-parser` (already this package's dependency). An
 * address that answers with something that is not a feed (an HTML page, a
 * JSON body) is refused with a sentence saying so, at test and at fetch.
 */

import { z } from "zod";
import { XMLParser } from "fast-xml-parser";
import { PUBLIC_FETCH_REDIRECT_HOPS } from "@synap/shared-utils";
import type {
  ISourceProvider,
  ResolvedConfig,
  FetchParams,
  FetchResult,
  SourceItem,
  SourceProviderMeta,
  TestConnectionResult,
} from "./ISourceProvider.js";
import { SourceFetchError, sourceAnswerError } from "./ISourceProvider.js";
import { fetchSource } from "./source-fetch.js";

export const RSSDirectConfigSchema = z.object({
  /** The feed's address (RSS 2.0 or Atom). */
  url: z.string().url(),
});
export type RSSDirectConfig = z.infer<typeof RSSDirectConfigSchema>;

const parser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: "@_",
  textNodeName: "#text",
});

/** One value or many, as a list. */
function list<T>(value: T | T[] | undefined | null): T[] {
  if (value == null) return [];
  return Array.isArray(value) ? value : [value];
}

/** A node's text: a string, a number, or an element's own text. */
function text(node: unknown): string {
  if (node == null) return "";
  if (typeof node === "string" || typeof node === "number") {
    return String(node).trim();
  }
  if (typeof node === "object" && "#text" in (node as object)) {
    return String((node as Record<string, unknown>)["#text"] ?? "").trim();
  }
  return "";
}

function dateOf(raw: string): Date {
  const d = raw ? new Date(raw) : new Date();
  return Number.isNaN(d.getTime()) ? new Date() : d;
}

/** An Atom entry's link: the `alternate` one, else the first with an href. */
function atomLink(links: unknown): string {
  const all = list(links as Record<string, unknown>[]);
  const alt =
    all.find((l) => !l["@_rel"] || l["@_rel"] === "alternate") ?? all[0];
  return alt ? String(alt["@_href"] ?? "").trim() : "";
}

/**
 * The entries of a feed document, or null when it is not a feed. Pure: the
 * parse is exported for tests.
 */
export function parseFeed(xml: string): SourceItem[] | null {
  let doc: Record<string, unknown>;
  try {
    doc = parser.parse(xml) as Record<string, unknown>;
  } catch {
    return null;
  }
  const rss = doc.rss as Record<string, unknown> | undefined;
  const rdf = doc["rdf:RDF"] as Record<string, unknown> | undefined;
  const channel = (rss?.channel ?? rdf?.channel) as
    Record<string, unknown> | undefined;
  if (channel) {
    const items = list(
      (channel.item ?? rdf?.item) as Record<string, unknown>[]
    );
    return items.flatMap((it): SourceItem[] => {
      const url = text(it.link);
      const externalId = text(it.guid) || url;
      if (!externalId || !url) return [];
      return [
        {
          externalId,
          title: text(it.title) || url,
          url,
          excerpt: text(it.description) || undefined,
          publishedAt: dateOf(text(it.pubDate) || text(it["dc:date"])),
          author: text(it.author) || text(it["dc:creator"]) || undefined,
          raw: it,
        },
      ];
    });
  }
  const feed = doc.feed as Record<string, unknown> | undefined;
  if (feed) {
    return list(feed.entry as Record<string, unknown>[]).flatMap(
      (e): SourceItem[] => {
        const url = atomLink(e.link);
        const externalId = text(e.id) || url;
        if (!externalId || !url) return [];
        const author = e.author as Record<string, unknown> | undefined;
        return [
          {
            externalId,
            title: text(e.title) || url,
            url,
            excerpt: text(e.summary) || text(e.content) || undefined,
            publishedAt: dateOf(text(e.published) || text(e.updated)),
            author: text(author?.name) || undefined,
            raw: e,
          },
        ];
      }
    );
  }
  return null;
}

/** The most a feed may weigh (a feed is a few hundred KB; this is generous). */
export const FEED_MAX_BYTES = 5 * 1024 * 1024;

/** The body as text, refused as soon as it passes FEED_MAX_BYTES. */
export async function readFeedText(res: Response): Promise<string> {
  const tooBig = () =>
    new Error("This feed is too large to follow (the limit is 5 MB)");
  const declared = Number(res.headers.get("content-length"));
  if (declared > FEED_MAX_BYTES) throw tooBig();
  if (!res.body) return "";
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > FEED_MAX_BYTES) {
      await reader.cancel();
      throw tooBig();
    }
    chunks.push(value);
  }
  return new TextDecoder("utf-8").decode(Buffer.concat(chunks));
}

export class RSSDirectProvider implements ISourceProvider {
  readonly meta: SourceProviderMeta = {
    type: "rss-direct",
    displayName: "RSS or Atom feed",
    description: "Follow one RSS or Atom feed by its address.",
    capabilities: {
      supportsCursor: false,
      supportsTesting: true,
      requiresAuth: false,
    },
    configSchema: RSSDirectConfigSchema,
    followerSearches: null,
  };

  async fetch(
    config: ResolvedConfig,
    params: FetchParams
  ): Promise<FetchResult> {
    const cfg = RSSDirectConfigSchema.parse(config);
    // An outside address, or the operator's RSSHub (`source-fetch.ts`).
    const response = await fetchSource(
      cfg.url,
      {
        headers: {
          Accept:
            "application/rss+xml, application/atom+xml, application/xml;q=0.9, text/xml;q=0.8",
        },
        signal: AbortSignal.timeout(30_000),
      },
      { maxRedirects: PUBLIC_FETCH_REDIRECT_HOPS }
    );
    if (!response.ok) {
      throw sourceAnswerError("The feed answered", response);
    }
    const items = parseFeed(await readFeedText(response));
    if (items === null) {
      throw new SourceFetchError(
        "This address is not an RSS or Atom feed",
        true
      );
    }
    return { items: items.slice(0, params.limit ?? items.length) };
  }

  async testConnection(config: ResolvedConfig): Promise<TestConnectionResult> {
    const parsed = RSSDirectConfigSchema.safeParse(config);
    if (!parsed.success) return { ok: false, error: parsed.error.message };
    try {
      const result = await this.fetch(parsed.data, { limit: 1 });
      return { ok: true, sampleCount: result.items.length };
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }
}
