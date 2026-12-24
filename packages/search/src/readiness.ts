/**
 * Is the search engine READY to answer? One derivation, read by `/health`
 * (`search`), the pod's resource alerts (`search` reading) and the search
 * catch-up cron (a missed write is reindexed only once search is ready).
 *
 * Typesense's `GET /health` answers `{"ok":true}` (200) only when its raft
 * node can serve reads; `{"ok":false}` (503) otherwise (v0.25.2: get_health →
 * is_alive() → read_caught_up). On 1 Dec 2026 a full disk failed a raft
 * snapshot and the node went to braft STATE_ERROR: the port kept accepting,
 * /health said `{"ok":false}`, every search answered 503 for two days, and
 * nothing that only opened the port could tell (finding 31554d20).
 *
 * `unknown` is "this pod has no search engine to ask" (no Typesense key in the
 * environment), never "the read failed": a failed or refused read is
 * `not_ready`. The `error` is a fixed public phrase; the caller logs `cause`.
 */

export type SearchReadinessStatus = "ready" | "not_ready" | "unknown";

export interface SearchReadiness {
  status: SearchReadinessStatus;
  checkedAt: string;
  /** A fixed public phrase (never a host, a key or a raw error). */
  error?: string;
  /** The raw reason, for the server log only. */
  cause?: string;
}

export interface SearchReadinessDeps {
  env?: Record<string, string | undefined>;
  fetch?: typeof fetch;
  timeoutMs?: number;
  now?: () => Date;
}

/** The base URL `getTypesenseClient` connects to, or null without a key. */
export function typesenseBaseUrl(
  env: Record<string, string | undefined> = process.env
): string | null {
  if (!env.TYPESENSE_API_KEY && !env.TYPESENSE_ADMIN_API_KEY) return null;
  const host = env.TYPESENSE_HOST || "localhost";
  const port = parseInt(env.TYPESENSE_PORT || "8108", 10);
  const protocol = env.TYPESENSE_PROTOCOL || "http";
  return `${protocol}://${host}:${port}`;
}

export async function checkSearchReadiness(
  deps: SearchReadinessDeps = {}
): Promise<SearchReadiness> {
  const checkedAt = (deps.now ?? (() => new Date()))().toISOString();
  const base = typesenseBaseUrl(deps.env ?? process.env);
  if (!base) {
    return {
      status: "unknown",
      checkedAt,
      error: "no search engine configured",
    };
  }
  try {
    const res = await (deps.fetch ?? fetch)(`${base}/health`, {
      signal: AbortSignal.timeout(deps.timeoutMs ?? 3000),
    });
    let ok = false;
    try {
      ok = ((await res.json()) as { ok?: unknown } | null)?.ok === true;
    } catch {
      ok = false;
    }
    if (res.ok && ok) return { status: "ready", checkedAt };
    return {
      status: "not_ready",
      checkedAt,
      error: "Search is not ready",
      cause: `GET /health answered ${res.status}${ok ? "" : " without ok:true"}`,
    };
  } catch (err) {
    return {
      status: "not_ready",
      checkedAt,
      error: "Search did not answer",
      cause: err instanceof Error ? err.message : String(err),
    };
  }
}

/** Memoize for `ttlMs`, so a 10 s probe of /health stays cheap. */
export function cachedSearchReadiness(
  deps: SearchReadinessDeps = {},
  ttlMs = 30_000
): () => Promise<SearchReadiness> {
  let last: { at: number; value: Promise<SearchReadiness> } | null = null;
  return () => {
    const t = Date.now();
    if (!last || t - last.at > ttlMs)
      last = { at: t, value: checkSearchReadiness(deps) };
    return last.value;
  };
}
