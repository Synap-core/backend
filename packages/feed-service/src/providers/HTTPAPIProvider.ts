/**
 * HTTPAPIProvider
 *
 * Generic provider for any JSON HTTP API. Caller supplies:
 *   - endpoint + method + headers + body (headers may include vault:// refs
 *     already resolved by the executor)
 *   - `itemsPath` — simple dot/bracket path into the response JSON to locate
 *     the array of items (e.g. "data.results", "items", "response[0].items")
 *   - `mapping` — property names to read off each item for the universal
 *     SourceItem shape; omitted, the item's common names are read
 *     (`inferMapping`) and, with no `itemsPath`, the items are the response
 *     itself or its first array property (`locateItems`)
 *
 * No third-party JSONPath lib — we keep the path grammar minimal and spelled
 * out in `readPath()` below.
 */

import { z } from "zod";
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
import { fetchSource, type SourceRequest } from "./source-fetch.js";

// ── Config Schema ────────────────────────────────────────────────────────────

const MappingSchema = z.object({
  title: z.string().min(1),
  url: z.string().min(1),
  externalId: z.string().min(1),
  publishedAt: z.string().min(1),
  excerpt: z.string().optional(),
  author: z.string().optional(),
  imageUrl: z.string().optional(),
});

export const HTTPAPIConfigSchema = z.object({
  endpoint: z.string().url(),
  method: z.enum(["GET", "POST"]).optional(),
  headers: z.record(z.string(), z.string()).optional(),
  /** JSON-serialisable body for POST requests. */
  body: z.unknown().optional(),
  /**
   * Path into the response JSON that points at the items array.
   * Dot-delimited with numeric brackets, e.g. "data.results", "items",
   * "response[0].items". If omitted the response itself must be an array.
   */
  itemsPath: z.string().optional(),
  /**
   * Which property of an item is which. Omitted: read from the item's own
   * common names ({@link inferMapping}), so a plain JSON API URL with no
   * setup (a list of releases, an advisories feed) is followed as is.
   */
  mapping: MappingSchema.optional(),
});
export type HTTPAPIConfig = z.infer<typeof HTTPAPIConfigSchema>;

// ── Path reader ──────────────────────────────────────────────────────────────

/**
 * Read a value from an object graph using a minimal path grammar:
 *   "foo.bar"      → obj.foo.bar
 *   "items[0].x"   → obj.items[0].x
 *   ""             → obj (identity)
 *
 * Returns `undefined` at any step that fails rather than throwing.
 */
export function readPath(obj: unknown, path: string): unknown {
  if (!path) return obj;
  let current: unknown = obj;

  // Tokenise into segments: either a plain key or "key[idx]" chunks.
  const segments = path.split(".").flatMap((part) => {
    const out: string[] = [];
    // pull "name" and "[N]" parts out of "name[1][2]"
    const match = part.match(/^([^[]*)(.*)$/);
    if (!match) return out;
    if (match[1]) out.push(match[1]);
    const bracketRegex = /\[(\d+)\]/g;
    let m: RegExpExecArray | null;
    while ((m = bracketRegex.exec(match[2])) !== null) {
      out.push(m[1]);
    }
    return out;
  });

  for (const seg of segments) {
    if (current == null) return undefined;
    if (Array.isArray(current)) {
      const idx = Number.parseInt(seg, 10);
      if (Number.isNaN(idx)) return undefined;
      current = current[idx];
    } else if (typeof current === "object") {
      current = (current as Record<string, unknown>)[seg];
    } else {
      return undefined;
    }
  }
  return current;
}

// ── Provider ─────────────────────────────────────────────────────────────────

export class HTTPAPIProvider implements ISourceProvider {
  readonly meta: SourceProviderMeta = {
    type: "http-api",
    displayName: "HTTP JSON API",
    description:
      "Call any JSON HTTP endpoint and map the response to feed items. Supports GET/POST and custom headers.",
    capabilities: {
      supportsCursor: false,
      supportsTesting: true,
      // Headers MAY contain auth, but the provider doesn't strictly require it.
      requiresAuth: false,
    },
    configSchema: HTTPAPIConfigSchema,
    followerSearches: null,
  };

  async fetch(
    config: ResolvedConfig,
    params: FetchParams
  ): Promise<FetchResult> {
    const cfg = HTTPAPIConfigSchema.parse(config);

    const method = cfg.method ?? "GET";
    const headers: Record<string, string> = {
      Accept: "application/json",
      ...(cfg.headers ?? {}),
    };

    const init: SourceRequest = {
      method,
      headers,
      signal: AbortSignal.timeout(30_000),
    };

    if (method === "POST" && cfg.body !== undefined) {
      headers["Content-Type"] = headers["Content-Type"] || "application/json";
      init.body =
        typeof cfg.body === "string" ? cfg.body : JSON.stringify(cfg.body);
    }

    // Its own headers and body may hold a credential: they stay on its host.
    const host = new URL(cfg.endpoint).hostname;
    const keepsHost =
      method === "POST" || Object.keys(cfg.headers ?? {}).length > 0;
    const response = await fetchSource(cfg.endpoint, init, {
      maxRedirects: PUBLIC_FETCH_REDIRECT_HOPS,
      deps: {
        allowedPorts: "any",
        ...(keepsHost ? { isAllowedHost: (h: string) => h === host } : {}),
      },
    });
    if (!response.ok) {
      throw sourceAnswerError("HTTP API fetch failed", response);
    }

    const json: unknown = await response.json();
    const itemsCandidate = locateItems(json, cfg.itemsPath);
    if (!Array.isArray(itemsCandidate)) {
      throw new SourceFetchError(
        `HTTP API response at path "${cfg.itemsPath ?? "<root>"}" is not an array`,
        true
      );
    }

    const limit = params.limit ?? itemsCandidate.length;
    const items: SourceItem[] = itemsCandidate
      .slice(0, limit)
      .map((rawItem) =>
        cfg.mapping
          ? mapItem(rawItem, cfg.mapping)
          : mapItem(rawItem, inferMapping(rawItem), cfg.endpoint)
      )
      .filter((it): it is SourceItem => it !== null);

    return { items };
  }

  async testConnection(config: ResolvedConfig): Promise<TestConnectionResult> {
    const parsed = HTTPAPIConfigSchema.safeParse(config);
    if (!parsed.success) {
      return { ok: false, error: parsed.error.message };
    }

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

// ── item mapping ─────────────────────────────────────────────────────────────

type Mapping = z.infer<typeof MappingSchema>;

/**
 * The items of a response: at `itemsPath` when given; else the response
 * itself when it is an array, else its first top-level array property
 * (`{ "vulnerabilities": [...] }`). `undefined` when there is none.
 */
export function locateItems(json: unknown, itemsPath?: string): unknown {
  if (itemsPath !== undefined) return readPath(json, itemsPath);
  if (Array.isArray(json) || !json || typeof json !== "object") return json;
  return Object.values(json as Record<string, unknown>).find(Array.isArray);
}

/** The common names each field goes by, first match wins. */
const INFERRED_NAMES: Record<keyof Mapping, readonly string[]> = {
  externalId: ["id", "guid", "uuid", "cveID", "cve_id", "key", "slug", "url"],
  title: ["title", "name", "headline", "vulnerabilityName", "subject"],
  url: ["html_url", "url", "link", "permalink", "web_url"],
  publishedAt: [
    "published_at",
    "publishedAt",
    "published",
    "created_at",
    "createdAt",
    "dateAdded",
    "date",
    "updated_at",
  ],
  excerpt: ["summary", "description", "shortDescription", "body", "excerpt"],
  author: ["author", "user", "by"],
  imageUrl: ["image", "imageUrl", "image_url", "thumbnail"],
};

/**
 * A mapping read off one item's own property names (no setup asked of the
 * person). A field whose names are all absent maps to a name the item does
 * not have, so it reads as missing.
 */
export function inferMapping(rawItem: unknown): Mapping {
  const has = (k: string) =>
    !!rawItem &&
    typeof rawItem === "object" &&
    (rawItem as Record<string, unknown>)[k] != null &&
    typeof (rawItem as Record<string, unknown>)[k] !== "object";
  const pick = (field: keyof Mapping) =>
    INFERRED_NAMES[field].find(has) ?? INFERRED_NAMES[field][0]!;
  return {
    externalId: pick("externalId"),
    title: pick("title"),
    url: pick("url"),
    publishedAt: pick("publishedAt"),
    excerpt: pick("excerpt"),
    author: pick("author"),
    imageUrl: pick("imageUrl"),
  };
}

/**
 * One item in the universal shape, or null without an id. With `endpoint`
 * (an inferred mapping), an item that names no link of its own gets the
 * API's address with its id as the fragment: unique per item (the URL is
 * what downstream dedup reads) and a page that holds it.
 */
function mapItem(
  rawItem: unknown,
  mapping: Mapping,
  endpoint?: string
): SourceItem | null {
  if (!rawItem || typeof rawItem !== "object") return null;

  const externalId = String(readPath(rawItem, mapping.externalId) ?? "");
  const title = String(readPath(rawItem, mapping.title) ?? "Untitled");
  const ownUrl = String(readPath(rawItem, mapping.url) ?? "");
  const url =
    ownUrl ||
    (endpoint && externalId
      ? `${endpoint.split("#")[0]}#${encodeURIComponent(externalId)}`
      : "");
  if (!externalId || !url) return null;

  const publishedRaw = readPath(rawItem, mapping.publishedAt);
  const publishedAt =
    publishedRaw != null ? new Date(String(publishedRaw)) : new Date();

  const excerpt = mapping.excerpt
    ? readPath(rawItem, mapping.excerpt)
    : undefined;
  const author = mapping.author ? readPath(rawItem, mapping.author) : undefined;
  const imageUrl = mapping.imageUrl
    ? readPath(rawItem, mapping.imageUrl)
    : undefined;

  return {
    externalId,
    title,
    url,
    excerpt: textOf(excerpt),
    publishedAt: Number.isNaN(publishedAt.getTime()) ? new Date() : publishedAt,
    author: textOf(author),
    imageUrl: textOf(imageUrl),
    raw: rawItem,
  };
}

/** A scalar as text; an object or a missing value is no text. */
function textOf(value: unknown): string | undefined {
  return value != null && typeof value !== "object" ? String(value) : undefined;
}
