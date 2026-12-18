/**
 * Enhance the pod at a limit (founder, 17 Dec 2026, phase session 59201ff4:
 * "when using the pod, ANY AI gets that logic"). The sibling of the refusal
 * envelope (`refusal-envelope.ts`): a refusal of a missing PERMISSION carries
 * the access request it filed; a LIMIT carries the marketplace offer, so any
 * AI (the pod's own, Claude Code or ChatGPT over MCP, a script over Hub REST)
 * grows the pod instead of stopping:
 *
 *   enhance: {
 *     limit: "capability" | "domain",
 *     search:  { verbId: "market.search", query, kind },
 *     install: { verbId: "market.install", proposes: true },
 *     suggestion,
 *   }
 *
 * A limit is a missing capability (no verb or skill by that name here) or a
 * missing kind of space (no profile by that slug). A missing permission is
 * never one (it keeps its request), and neither is a person's Never.
 *
 * ONE door: every limit answer builds its block with {@link enhanceFor}; the
 * doors read it off a thrown error with {@link limitEnhanceOfError}. The
 * tripwire `limits-carry-enhance` holds every producer to it.
 */

import { AsyncLocalStorage } from "node:async_hooks";
import { isUuid } from "@synap-core/types/property-render";

export type LimitKind = "capability" | "domain";

export interface LimitEnhance {
  readonly limit: LimitKind;
  /** The first call: what the marketplace holds for it. */
  readonly search: {
    readonly verbId: "market.search";
    readonly query: string;
    /** `capability` for a tool, `template` for a space pack. */
    readonly kind: "capability" | "template";
  };
  /** The second call, on a fit. For an agent it always files a proposal. */
  readonly install: {
    readonly verbId: "market.install";
    readonly proposes: true;
  };
  /** What to do, in one paragraph an AI reads as its next step. */
  readonly suggestion: string;
}

/** A name as a marketplace query: words, not an id. null when there is none. */
function queryOf(name: string): string | null {
  const q = name
    .trim()
    .replace(/^(?:mcp|skill)_/, "")
    .replace(/[._-]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 80);
  if (!q || isUuid(name.trim())) return null;
  return q;
}

/** The suggestion every limit carries (and its refusal text ends with). */
export function limitSuggestion(
  limit: LimitKind,
  query: string,
  kind: "capability" | "template"
): string {
  const what = limit === "domain" ? "a space pack" : "a capability";
  return (
    `This is a limit the pod can grow past: search the marketplace for ${what} ` +
    `(run_capability verbId "market.search", parameters {"query":${JSON.stringify(query)},"kind":"${kind}"}). ` +
    `If a package fits, offer it with run_capability verbId "market.install" (parameters {slug, kind}) and a reasoning tied to the task: ` +
    `for an agent it is a proposal the person approves. Only if nothing fits, tell the person exactly what is missing.`
  );
}

/** The block for a limit on `name`; null when `name` gives no query (an id). */
export function enhanceFor(
  limit: LimitKind,
  name: string
): LimitEnhance | null {
  const query = queryOf(name);
  if (!query) return null;
  const kind = limit === "domain" ? "template" : "capability";
  return {
    limit,
    search: { verbId: "market.search", query, kind },
    install: { verbId: "market.install", proposes: true },
    suggestion: limitSuggestion(limit, query, kind),
  };
}

/**
 * The limit block a thrown error carries, walking its `cause` chain: an
 * error that already holds one (`enhance`, set by its producer), or the
 * `@synap/database` refusal "this pod has no such profile"
 * (`ProfileNotFoundError`, duck-typed on its name and `identifier`, the
 * bundle-safe reading the Hub doors already use). null for anything else.
 */
export function limitEnhanceOfError(err: unknown): LimitEnhance | null {
  let cursor: unknown = err;
  for (let depth = 0; cursor && depth < 5; depth++) {
    if (typeof cursor !== "object") return null;
    const c = cursor as {
      enhance?: unknown;
      name?: unknown;
      identifier?: unknown;
      cause?: unknown;
    };
    if (isLimitEnhance(c.enhance)) return c.enhance;
    if (c.name === "ProfileNotFoundError" && typeof c.identifier === "string")
      return enhanceFor("domain", c.identifier);
    cursor = c.cause;
  }
  return null;
}

function isLimitEnhance(v: unknown): v is LimitEnhance {
  return (
    !!v &&
    typeof v === "object" &&
    ((v as { limit?: unknown }).limit === "capability" ||
      (v as { limit?: unknown }).limit === "domain") &&
    typeof (v as { suggestion?: unknown }).suggestion === "string"
  );
}

// ── Carrying it to a Hub REST body ──────────────────────────────────────────

/** One limit answered during a request: its words and its block. */
export interface LimitRecord {
  readonly message: string;
  readonly enhance: LimitEnhance;
}

const limitSink = new AsyncLocalStorage<LimitRecord[]>();

/**
 * Run `fn` collecting every limit answered under it (`recordLimit`). Entered
 * once per Hub REST request by `limitEnhanceMiddleware`, so a door that turns
 * a thrown limit into `{ error: message }` carries the block without each of
 * its dozens of doors re-deriving it.
 */
export function runCollectingLimits<T>(sink: LimitRecord[], fn: () => T): T {
  return limitSink.run(sink, fn);
}

/**
 * Record a limit answered during this request (no-op outside one): its
 * producer calls it when it builds the refusal (`UnknownProfileSlugError`,
 * the database's profile refusal where the api maps it).
 */
export function recordLimit(message: string, enhance: LimitEnhance): void {
  limitSink.getStore()?.push({ message, enhance });
}
