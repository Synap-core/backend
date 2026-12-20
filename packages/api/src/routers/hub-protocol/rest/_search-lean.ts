/**
 * Lean answer for Hub `GET /search` (finding 30a2d989, rule
 * `read-performance`: lean by default, full on request).
 *
 * An indexed `documents` / `entities` hit carries the item's whole text in
 * `document.content` (up to 64 KB): 19 hits measured 135 KB. The readers of
 * this door (IS `search_unified` and the turn context, the IS CLI, the
 * monitor) read identity and a short line (`title`, `name`, `type`,
 * `entityType`, `documentType`, `preview`, `description`, `summary`,
 * `agentType`, `createdAt`), never `content`; the whole text is one read away
 * (`GET /documents/:id`, `GET /entities/:id`). `detail=full` keeps the old
 * shape for a caller that wants it.
 */

export type SearchDetail = "lean" | "full";

/** `lean` unless the caller asked for `full`. Anything else is `lean`. */
export function parseSearchDetail(raw: string | undefined): SearchDetail {
  return raw === "full" ? "full" : "lean";
}

/** Drop each hit's `document.content`; every other field and hit is kept. */
export function leanSearchHits<R extends { results?: unknown }>(
  response: R
): R {
  if (!Array.isArray(response.results)) return response;
  return {
    ...response,
    results: response.results.map((hit: unknown) => {
      const doc = (hit as { document?: unknown } | null)?.document;
      if (!doc || typeof doc !== "object" || !("content" in doc)) return hit;
      const { content: _content, ...rest } = doc as Record<string, unknown>;
      return { ...(hit as object), document: rest };
    }),
  };
}
