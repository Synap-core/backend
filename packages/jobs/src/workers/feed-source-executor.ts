/**
 * Feed Source Executor Worker
 *
 * New provider-based executor for the pluggable source system (Phase 1 + 2).
 * Runs one fetch against one `source_subscription`:
 *
 *   1. Load subscription + source_config from DB.
 *      A source its follower may not follow (`mayFollowSource`) stops here.
 *   2. Resolve vault:// references in `config` with the owner's userId. The
 *      follower's `params` only add searches (`readFollowerParams`).
 *   3. Dispatch to the provider registered under `source_config.provider_type`.
 *   4. Queue the returned items on `feed-source-items` (entity-extract-worker).
 *   5. Then persist the returned `nextToken` as the new cursor and update
 *      `last_fetched_at` / `last_item_at`.
 *
 * Failure handling:
 *   - A lasting failure (the source is gone, is not a feed, refuses the
 *     credentials; no relay key) → status 'error' and the reason: it stops.
 *   - A temporary one (network, 5xx, 429, vault or credential read) → status
 *     stays 'active' with the reason, tried again at the next turn; after
 *     MAX_FAILED_FETCHES in a row it stops.
 *   - Success → the failure's reason is cleared.
 *   - Items not queued, or the cursor not saved → the job throws and pg-boss
 *     retries it. The cursor has not moved, so the fetch returns the same
 *     items, and the consumer skips the URLs it has already handled.
 */

import {
  CpRelayVaultUnresolvedError,
  db,
  drizzleSql,
  eq,
  mayFollowSource,
  podCpAuthHeaders,
  SOURCE_KEPT_BY_ITS_OWNER,
} from "@synap/database";
import {
  sourceSubscriptions,
  sourceConfigs,
  SUBSCRIPTION_PROGRESS_KEYS,
} from "@synap/database/schema";
import { createLogger } from "@synap-core/core";
import {
  isLastingFetchFailure,
  readFollowerParams,
  sourceProviderRegistry,
  type SourceItem,
} from "@synap/feed-service";
import {
  changeProgress,
  givenUpNotice,
  readProgress,
} from "../utils/feed-progress.js";
import { resolveVaultReferences } from "../utils/vault-resolver.js";
import { getBoss } from "@synap/events";

const logger = createLogger({ module: "feed-source-executor" });

/** Queue name — register in workers/index.ts. */
export const FEED_SOURCE_EXECUTE_QUEUE = "feed-source-execute";

/** Downstream queue: items for classification and publishing (entity-extract-worker). */
export const FEED_SOURCE_ITEMS_QUEUE = "feed-source-items";

/** Failed fetches in a row before a source is stopped: a day of quarter hours. */
export const MAX_FAILED_FETCHES = 96;

/**
 * The items job's retries, spread over about an hour (with backoff), so a
 * short outage of the classifier does not use up an item's tries.
 */
const ITEMS_RETRY = { retryLimit: 3, retryDelay: 300, retryBackoff: true };

// ── Job payload ──────────────────────────────────────────────────────────────

export interface FeedSourceExecutePayload {
  subscriptionId: string;
  /** Optional: echoed back in the downstream event for tracing. */
  runId?: string;
}

// ── Vault-aware config resolver ──────────────────────────────────────────────

/**
 * Walk `config` and resolve any vault://... string at any depth.
 *
 * `resolveVaultReferences()` from the API package only handles flat string
 * maps (`Record<string, string>`). Source configs can nest — e.g. the HTTP
 * API provider has `headers: Record<string,string>`, which may contain
 * `vault://` refs. This helper flattens the config into a string map,
 * delegates to the vault resolver, then rebuilds the original shape.
 *
 * Non-string values pass through unchanged.
 */
async function resolveConfigVault(
  config: Record<string, unknown>,
  userId: string
): Promise<Record<string, unknown>> {
  // 1. Walk and collect all string leaves into a flat map keyed by JSON path.
  const flat: Record<string, string> = {};
  const paths: Array<[string[], string]> = [];

  function walk(node: unknown, path: string[]): void {
    if (typeof node === "string") {
      const key = path.join(".");
      flat[key] = node;
      paths.push([path, node]);
    } else if (Array.isArray(node)) {
      node.forEach((child, idx) => walk(child, [...path, String(idx)]));
    } else if (node && typeof node === "object") {
      for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
        walk(v, [...path, k]);
      }
    }
  }
  walk(config, []);

  // 2. Resolve via the server-vault-backed resolver.
  const resolved = await resolveVaultReferences(flat, userId);

  // 3. Rebuild the original structure with resolved strings swapped in.
  const out = structuredClone(config) as Record<string, unknown>;
  for (const [path] of paths) {
    const key = path.join(".");
    setByPath(out, path, resolved[key]);
  }
  return out;
}

function setByPath(
  root: Record<string, unknown>,
  path: string[],
  value: unknown
): void {
  if (path.length === 0) return;
  let node: unknown = root;
  for (let i = 0; i < path.length - 1; i++) {
    if (node == null) return;
    if (Array.isArray(node)) {
      const idx = Number.parseInt(path[i], 10);
      node = node[idx];
    } else if (typeof node === "object") {
      node = (node as Record<string, unknown>)[path[i]];
    }
  }
  const tail = path[path.length - 1];
  if (Array.isArray(node)) {
    const idx = Number.parseInt(tail, 10);
    node[idx] = value;
  } else if (node && typeof node === "object") {
    (node as Record<string, unknown>)[tail] = value;
  }
}

/**
 * The items as Postgres can store them: a NUL or half a surrogate pair is
 * valid JSON that `jsonb` refuses, and one such character in one item would
 * keep the whole batch from ever being queued. Escapes are read one at a time,
 * so a literal backslash before "u0000" is left alone.
 */
function storableItems(items: SourceItem[]): unknown[] {
  return JSON.parse(
    JSON.stringify(items).replace(
      /\\(u0000|ud[89a-f][0-9a-f]{2}|.)/g,
      (escape, code: string) => (code.length === 5 ? "" : escape)
    )
  );
}

/** The params without the workers' own progress (`utils/feed-progress.ts`). */
function withoutProgress(params: unknown): Record<string, unknown> {
  const own: ReadonlySet<string> = new Set(SUBSCRIPTION_PROGRESS_KEYS);
  return Object.fromEntries(
    Object.entries((params ?? {}) as Record<string, unknown>).filter(
      ([key]) => !own.has(key)
    )
  );
}

// ── Handler ──────────────────────────────────────────────────────────────────

export async function handleFeedSourceExecute(job: {
  data: FeedSourceExecutePayload;
}): Promise<{ ok: boolean; itemCount: number; error?: string }> {
  const { subscriptionId, runId } = job.data;

  const subscription = await db.query.sourceSubscriptions.findFirst({
    where: eq(sourceSubscriptions.id, subscriptionId),
  });
  if (!subscription) {
    logger.warn({ subscriptionId }, "Source subscription not found");
    return { ok: false, itemCount: 0, error: "subscription not found" };
  }
  if (subscription.status !== "active") {
    logger.debug(
      { subscriptionId, status: subscription.status },
      "Subscription not active — skipping"
    );
    return { ok: false, itemCount: 0, error: `status=${subscription.status}` };
  }

  const sourceConfig = await db.query.sourceConfigs.findFirst({
    where: eq(sourceConfigs.id, subscription.sourceConfigId),
  });
  if (!sourceConfig) {
    await markSubscriptionError(
      subscriptionId,
      "Source config not found — cascade expected to have removed this row"
    );
    return { ok: false, itemCount: 0, error: "source_config not found" };
  }
  // Asked at each fetch: the subscription stays, stopped, and says why.
  if (!mayFollowSource(sourceConfig, subscription.userId)) {
    await markSubscriptionError(subscriptionId, SOURCE_KEPT_BY_ITS_OWNER);
    return { ok: false, itemCount: 0, error: SOURCE_KEPT_BY_ITS_OWNER };
  }
  if (!sourceConfig.enabled) {
    logger.debug(
      { subscriptionId, sourceConfigId: sourceConfig.id },
      "Source config disabled — skipping"
    );
    return { ok: false, itemCount: 0, error: "source_config disabled" };
  }

  const provider = sourceProviderRegistry.get(sourceConfig.providerType);
  if (!provider) {
    await markSubscriptionError(
      subscriptionId,
      `No provider registered for type "${sourceConfig.providerType}"`
    );
    return {
      ok: false,
      itemCount: 0,
      error: `no provider for ${sourceConfig.providerType}`,
    };
  }

  // The source is sent as its owner set it: the follower's params add searches,
  // never an address, a header or a credential. Only the owner's own config is
  // read for vault references.
  const config = {
    ...(sourceConfig.config as Record<string, unknown>),
  };
  // A relay row's `relayKey` is a copy from delivery time; the CP rotates by
  // delivering a new row, so the key always comes from the ONE current reader.
  const isCpRelay = sourceConfig.providerType === "cp-relay";
  if (isCpRelay) delete config.relayKey;
  const { searches: derivedQueries, ignored } = readFollowerParams(
    provider.meta,
    withoutProgress(subscription.params),
    subscription.userId === sourceConfig.userId
  );
  if (ignored.length > 0) {
    logger.info(
      { subscriptionId, ignored },
      "Settings that are the source owner's were ignored"
    );
  }

  let resolved: Record<string, unknown>;
  try {
    resolved = await resolveConfigVault(config, sourceConfig.userId);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    await recordFailedFetch(subscriptionId, `Vault resolve: ${msg}`);
    return { ok: false, itemCount: 0, error: msg };
  }

  // The relay bearer comes from the pod's one pod→CP credential door, ONE per
  // relay request: a pod-signed JWT is single use (the legacy relay key is
  // simply read again).
  const relayBearer = async (): Promise<
    | { ok: true; bearer: string }
    | { ok: false; error: string; lasting: boolean }
  > => {
    let credential: Awaited<ReturnType<typeof podCpAuthHeaders>>;
    try {
      credential = await podCpAuthHeaders({
        purpose: "relay",
        legacy: "relay-key",
      });
    } catch (err) {
      const lasting = err instanceof CpRelayVaultUnresolvedError;
      return {
        ok: false,
        lasting,
        error: lasting
          ? "The relay key cannot be read from the vault; rotate it from the control plane so it re-delivers a readable key"
          : `Relay credential read: ${err instanceof Error ? err.message : String(err)}`,
      };
    }
    return credential
      ? { ok: true, bearer: credential.bearer }
      : {
          ok: false,
          lasting: true,
          error:
            "This pod holds no relay key from its control plane; rotate it from the control plane",
        };
  };

  if (isCpRelay) {
    const first = await relayBearer();
    if (!first.ok) {
      await (first.lasting ? markSubscriptionError : recordFailedFetch)(
        subscriptionId,
        first.error
      );
      return { ok: false, itemCount: 0, error: first.error };
    }
    resolved.relayKey = first.bearer;
  }

  // ── Fan-out over derivedQueries if available ─────────────────────────────
  // When the query planner has expanded the archetype into concrete targets,
  // run one fetch per derived query and merge results. Falls back to single
  // provider.fetch() when no derivedQueries are stored.

  let items: SourceItem[] = [];
  let nextToken: string | undefined;

  if (derivedQueries.length > 0) {
    // Fan-out: use the resolved relayUrl + relayKey but override upstreamType/config per query.
    const relayUrl = resolved.relayUrl as string | undefined;
    const relayKey = resolved.relayKey as string | undefined;

    if (!relayUrl || !relayKey) {
      await markSubscriptionError(
        subscriptionId,
        "derivedQueries present but relayUrl/relayKey could not be resolved"
      );
      return {
        ok: false,
        itemCount: 0,
        error: "missing relay credentials for derived query fan-out",
      };
    }

    logger.debug(
      { subscriptionId, queryCount: derivedQueries.length },
      "Fan-out fetch over derivedQueries"
    );

    const failures: Array<{ error: string; lasting: boolean }> = [];
    const seenIds = new Set<string>();
    let firstQuery = true;
    for (const dq of derivedQueries) {
      // A CP relay bearer serves ONE request (a pod JWT is single use).
      let queryRelayKey = relayKey;
      if (isCpRelay && !firstQuery) {
        const next = await relayBearer();
        if (!next.ok) {
          logger.warn(
            { subscriptionId, upstreamType: dq.upstreamType },
            `Derived query skipped: ${next.error}`
          );
          failures.push(next);
          continue;
        }
        queryRelayKey = next.bearer;
      }
      firstQuery = false;
      const queryConfig: Record<string, unknown> = {
        relayUrl,
        relayKey: queryRelayKey,
        upstreamType: dq.upstreamType,
        upstreamConfig: dq.config,
      };

      try {
        const result = await provider.fetch(queryConfig, {
          sinceToken: subscription.cursor ?? undefined,
          limit: Math.ceil(50 / derivedQueries.length),
        });
        // Deduplicate across queries by externalId
        for (const item of result.items) {
          if (!seenIds.has(item.externalId)) {
            seenIds.add(item.externalId);
            items.push(item);
          }
        }
        if (result.nextToken) nextToken = result.nextToken;
      } catch (err) {
        failures.push({
          error: `Fetch: ${err instanceof Error ? err.message : String(err)}`,
          lasting: isLastingFetchFailure(err),
        });
        logger.warn(
          {
            err,
            subscriptionId,
            upstreamType: dq.upstreamType,
            label: dq.label,
          },
          "Derived query fetch failed — continuing with remaining queries"
        );
      }
    }
    // Every query failed: a failed fetch, not an empty one.
    if (failures.length === derivedQueries.length) {
      const told = failures.find((f) => !f.lasting) ?? failures[0]!;
      await (told.lasting ? markSubscriptionError : recordFailedFetch)(
        subscriptionId,
        told.error
      );
      return { ok: false, itemCount: 0, error: told.error };
    }
  } else {
    // Default single-fetch path
    try {
      const result = await provider.fetch(resolved, {
        sinceToken: subscription.cursor ?? undefined,
        limit: 50,
      });
      items = result.items;
      nextToken = result.nextToken;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      logger.error(
        { err, subscriptionId, providerType: sourceConfig.providerType },
        "Provider fetch failed"
      );
      await (
        isLastingFetchFailure(err) ? markSubscriptionError : recordFailedFetch
      )(subscriptionId, `Fetch: ${msg}`);
      return { ok: false, itemCount: 0, error: msg };
    }
  }

  const latestItemAt = items.reduce<Date | null>((acc, it) => {
    if (!it.publishedAt) return acc;
    return acc == null || it.publishedAt > acc ? it.publishedAt : acc;
  }, null);

  // The items are queued BEFORE the cursor moves past them: a crash between
  // the two fetches them again, never skips them.
  if (items.length > 0) {
    const jobId = await getBoss().send(
      FEED_SOURCE_ITEMS_QUEUE,
      {
        subscriptionId,
        feedId: subscription.feedId,
        userId: subscription.userId,
        workspaceId: subscription.workspaceId,
        runId,
        items: storableItems(items),
      },
      ITEMS_RETRY
    );
    // pg-boss answers null, without throwing, when it inserted no job.
    if (!jobId) throw new Error("feed items were not queued");
  }

  // The reason of an earlier failed fetch goes; what the items worker said
  // about an item it gave up on stays, until a person resumes the source. The
  // status is left alone: it was active when read, and a person may have paused
  // the source since.
  const progress = readProgress(subscription.params);

  await db
    .update(sourceSubscriptions)
    .set({
      cursor: nextToken ?? subscription.cursor,
      lastFetchedAt: new Date(),
      lastItemAt: latestItemAt ?? subscription.lastItemAt,
      ...(progress.fetchFailures && {
        errorMessage: givenUpNotice(progress),
        params: drizzleSql`${sourceSubscriptions.params} - 'fetchFailures'`,
      }),
      updatedAt: new Date(),
    })
    .where(eq(sourceSubscriptions.id, subscriptionId));

  logger.info(
    {
      subscriptionId,
      providerType: sourceConfig.providerType,
      itemCount: items.length,
      derivedQueryCount: derivedQueries.length,
      cursorChanged: nextToken !== subscription.cursor,
    },
    "Source fetch complete"
  );

  return { ok: true, itemCount: items.length };
}

/**
 * A fetch that may work next time: the subscription stays active and says why,
 * and the scheduler counts its next turn from here. `last_fetched_at` is left
 * alone: nothing was fetched.
 */
async function recordFailedFetch(
  subscriptionId: string,
  message: string
): Promise<void> {
  await db.transaction((tx) =>
    changeProgress(tx, subscriptionId, (progress, columns) => {
      const count = (progress.fetchFailures?.count ?? 0) + 1;
      progress.fetchFailures = { count, at: new Date().toISOString() };
      columns.errorMessage = message.slice(0, 2000);
      if (count >= MAX_FAILED_FETCHES) columns.status = "error";
    })
  );
}

/** A failure that will not go away by itself: the source stops. */
async function markSubscriptionError(
  subscriptionId: string,
  message: string
): Promise<void> {
  try {
    await db
      .update(sourceSubscriptions)
      .set({
        status: "error",
        errorMessage: message.slice(0, 2000),
        updatedAt: new Date(),
      })
      .where(eq(sourceSubscriptions.id, subscriptionId));
  } catch (err) {
    logger.error(
      { err, subscriptionId },
      "Failed to persist subscription error (state may be stale)"
    );
  }
}
