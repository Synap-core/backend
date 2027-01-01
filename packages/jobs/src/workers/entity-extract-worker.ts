/**
 * Entity Extract Worker
 *
 * Consumes items from FEED_SOURCE_ITEMS_QUEUE (published by feed-source-executor
 * after fetching via any provider — CPRelay/web-scraper, RSS, etc.).
 *
 * Pipeline:
 *   1. Skip the URLs already handled (subscription.params.seenUrls).
 *   2. Call IS `/v1/tools/classify_feed_items` for relevance scoring + topic extraction.
 *   3. Filter items below the relevance threshold from the feed config. With a
 *      threshold, an item that got no score is retried, never dropped.
 *   4. Create first-class Synap entities (bookmark) via EntityRepository.
 *   5. Post highlights to the user's proactive feed channel.
 *   6. Keep what the run read on the subscription, and owe its fact: once, by
 *      the try that finishes the job, with what all its tries did.
 *
 * A crash at any point is safe to repeat: a URL is marked handled in the
 * transaction that creates its entity, and its highlight waits in the same
 * row until the digest that shows it commits. What did not finish fails the
 * job, so pg-boss redelivers it (3 retries, spaced by the executor's send).
 *
 * Queue name: "feed-source-items"
 * Sent by: feed-source-executor, before it moves the subscription's cursor.
 */

import { randomUUID } from "crypto";
import {
  db,
  eq,
  and,
  materializeEntity,
  writerMatchGuard,
  resolveImportEntityPlacement,
  EventRepository,
  ChannelRepository,
} from "@synap/database";
import { sql as dbSql } from "@synap/database";
import { computeMessageHash } from "@synap/database";
import {
  messages,
  sourceSubscriptions,
  sourceConfigs,
} from "@synap/database/schema";
import { createLogger, ServiceUnavailableError } from "@synap-core/core";
import { oweEvent, type OwedEvent } from "@synap/events";
import { asDb, commitOwedWrite } from "../utils/owed-write.js";
import { deterministicUuidV5 } from "../utils/deterministic-uuid.js";
import { withRetry, FEED_RETRY_OPTIONS } from "@synap/shared-utils";
import {
  changeProgress,
  givenUpNotice,
  openRead,
  readProgress,
  type FeedHighlight,
  type ProgressTx,
} from "../utils/feed-progress.js";
import { getDefaultActiveService } from "@synap/intelligence-client";
import type { SourceItem } from "@synap/feed-service";
import { MessageRole, MessageAuthorType } from "@synap/database/schema";
import type { FeedMessageMetadata } from "@synap-core/types/feeds";
import { z } from "zod";

const FeedMessageMetadataSchema = z.object({
  feedItem: z.literal(true),
  feedType: z.enum(["rss", "proactive", "automation"]),
  source: z.object({ platform: z.string(), url: z.string() }),
  topics: z.array(z.string()),
  categories: z.array(z.string()),
  relevanceScore: z.number().min(0).max(1),
  aiClassified: z.boolean(),
  crossFeeds: z.array(z.any()).default([]),
  batched: z.boolean().optional(),
  batchId: z.string().uuid().optional(),
});

const logger = createLogger({ module: "entity-extract" });

// ── Types ────────────────────────────────────────────────────────────────────

/** Payload published by feed-source-executor. */
export interface EntityExtractJobPayload {
  subscriptionId: string;
  feedId: string;
  userId: string;
  workspaceId?: string;
  runId?: string;
  items: SourceItem[];
}

interface ClassificationResult {
  id: string;
  title: string;
  url: string;
  source?: string;
  topics: { name: string; confidence: number; source: string }[];
  relevanceScore: number;
  relevanceExplanation?: string;
  summary?: string;
}

// ── Progress ─────────────────────────────────────────────────────────────────

/**
 * Tries before an item is given up on: one job's deliveries (pg-boss: the
 * first, then 3 retries). A source lists the same item on every fetch, so an
 * item that can never be handled would otherwise come back for ever.
 */
const MAX_ITEM_ATTEMPTS = 4;

/** Another delivery handled this URL since this job read the seen list. */
class ItemAlreadyHandledError extends Error {}

const urlKey = (item: SourceItem): string => item.url.trim().toLowerCase();

/** The items not handled yet, one per URL. Marks nothing. */
function unseenItems(params: unknown, items: SourceItem[]): SourceItem[] {
  const seen = new Set(readProgress(params).seenUrls);
  return items.filter((item) => {
    const url = urlKey(item);
    if (seen.has(url)) return false;
    seen.add(url);
    return true;
  });
}

/**
 * Take an item in the transaction that creates its entity: both commit or
 * neither does. Its highlight is owed to the next digest.
 */
async function claimItem(
  tx: ProgressTx,
  subscriptionId: string,
  runId: string,
  item: SourceItem,
  classification: ClassificationResult | undefined
): Promise<void> {
  const url = urlKey(item);
  await changeProgress(tx, subscriptionId, (progress) => {
    if (progress.seenUrls.includes(url)) throw new ItemAlreadyHandledError(url);
    progress.seenUrls.push(url);
    delete progress.failedAttempts[url];
    openRead(progress, runId).itemsCreated++;
    if (classification) {
      progress.pendingHighlights.push({
        title: item.title,
        url: item.url,
        summary: classification.summary,
        topics: classification.topics.map((t) => t.name),
      });
    }
  });
}

/**
 * Count a failed try of each item. An item on its last try is given up on: it
 * is not tried again, and the subscription names it with the reason.
 * Returns how many are still to be retried.
 */
async function countFailedAttempts(
  subscriptionId: string,
  runId: string,
  items: SourceItem[],
  reason: string
): Promise<number> {
  const givenUp = await db.transaction((tx) =>
    changeProgress(tx, subscriptionId, (progress, columns) => {
      const last = items.filter((item) => {
        const url = urlKey(item);
        const attempts = (progress.failedAttempts[url] ?? 0) + 1;
        if (attempts < MAX_ITEM_ATTEMPTS) {
          progress.failedAttempts[url] = attempts;
          return false;
        }
        delete progress.failedAttempts[url];
        progress.seenUrls.push(url);
        progress.givenUpItems.push({
          title: item.title,
          url: item.url,
          reason,
        });
        return true;
      });
      if (last.length > 0) {
        columns.errorMessage = givenUpNotice(progress);
        openRead(progress, runId).itemsGivenUp += last.length;
      }
      return last;
    })
  );
  if (givenUp.length > 0) {
    logger.error(
      { subscriptionId, urls: givenUp.map((i) => i.url.slice(0, 80)), reason },
      "Feed items given up on"
    );
  }
  return items.length - givenUp.length;
}

// ── IS Classification ────────────────────────────────────────────────────────

/**
 * Classify items with the Intelligence Service.
 * Returns a map from lowercased URL → ClassificationResult.
 */
async function classifyWithIS(
  items: Array<{
    url: string;
    title: string;
    excerpt?: string;
    bodyText?: string;
  }>,
  _userId: string,
  _workspaceId: string | undefined,
  feedType: string
): Promise<Record<string, ClassificationResult>> {
  // Canonical IS credential resolution (decrypted DB key), not stale env — the
  // env key rotates dead on a CP→pod re-provision (is-credential-env-vs-db-drift).
  const { endpoint: isUrl, apiKey: isApiKey } = await getDefaultActiveService();

  if (!isUrl || !isApiKey) {
    logger.warn("IS not configured, skipping classification");
    return {};
  }

  // Batch items in groups of 20 (IS API limit)
  const batches: (typeof items)[] = [];
  for (let i = 0; i < items.length; i += 20) {
    batches.push(items.slice(i, i + 20));
  }

  const results: Record<string, ClassificationResult> = {};

  const personaMap: Record<string, string> = {
    "lead-tracking": "sales",
    "competitor-monitoring": "researcher",
    ecosystem: "product-manager",
    "project-mentions": "project-manager",
    tech: "cto",
    business: "founder",
    crypto: "founder",
    social: "marketing",
    news: "default",
  };

  const interestKeywords: Record<string, string[]> = {
    "lead-tracking": [
      "startup",
      "funding",
      "raise",
      "series a",
      "series b",
      "launch",
      "hiring",
      "acq",
    ],
    "competitor-monitoring": [
      "competitor",
      "alternative",
      "vs",
      "comparison",
      "pricing",
      "feature",
    ],
    ecosystem: [
      "open source",
      "api",
      "sdk",
      "platform",
      "infrastructure",
      "developer",
    ],
    "project-mentions": [
      "project",
      "repository",
      "github",
      "release",
      "update",
    ],
    tech: [
      "technology",
      "software",
      "engineering",
      "architecture",
      "devops",
      "ai",
      "ml",
    ],
    business: [
      "business",
      "market",
      "industry",
      "economy",
      "finance",
      "startup",
    ],
    crypto: ["crypto", "blockchain", "web3", "defi", "nft", "token", "chain"],
    social: ["social", "media", "community", "influencer", "viral"],
    news: ["news", "world", "current"],
  };

  for (const batch of batches) {
    const feedItems = batch.map((item, idx) => ({
      id: `item-${idx}`,
      title: item.title,
      description: item.excerpt,
      content: item.bodyText ?? item.excerpt ?? "",
      url: item.url,
      source: undefined,
      publishedAt: undefined,
    }));

    try {
      const response = await withRetry(
        async () => {
          const res = await fetch(
            `${isUrl.replace(/\/$/, "")}/v1/tools/classify_feed_items`,
            {
              method: "POST",
              headers: {
                "Content-Type": "application/json",
                "X-Internal-Key": isApiKey,
              },
              body: JSON.stringify({
                items: feedItems,
                options: {
                  mode: "detailed" as const,
                  extractTopics: true,
                  computeRelevance: true,
                  generateSummary: true,
                  explainRelevance: true,
                  relevanceThreshold: 0.1,
                },
                userContext: {
                  interests: interestKeywords[feedType] ?? [],
                  persona: personaMap[feedType] ?? "default",
                },
              }),
              signal: AbortSignal.timeout(30_000),
            }
          );

          if (!res.ok) {
            throw new ServiceUnavailableError(
              `IS classify returned ${res.status}`
            );
          }

          return res;
        },
        { ...FEED_RETRY_OPTIONS, maxRetries: 2 }
      );

      const json = (await response.json()) as { items: ClassificationResult[] };
      for (const r of json.items ?? []) {
        results[r.url.trim().toLowerCase()] = r;
      }
    } catch (error) {
      logger.warn(
        { error: error instanceof Error ? error.message : "unknown" },
        "IS classify batch failed (its items have no score)"
      );
    }
  }

  return results;
}

// ── Feed Config Resolution ───────────────────────────────────────────────────

interface FeedConfig {
  feedType: string;
  minRelevanceScore: number; // 0-1
  enrichmentEnabled: boolean;
  agentConfig: Record<string, unknown>;
  feedArchetype?: string; // archetype slug from source_config.metadata (e.g. "leads")
  /**
   * The entity KIND this feed materializes each item into. Defaults to
   * "bookmark" (the generic saved-item kind). A radar feed sets this to the kind
   * it grows — e.g. "competitor" — so the SAME fetch→classify→dedup→create
   * pipeline populates a domain knowledge base (self-generating KB) instead of
   * only bookmarks. Dedup already routes through identity signals (see
   * createEntityFromItem `dedup: "identity-signal"`), so a rediscovered company
   * resolves to its existing entity by `website` rather than duplicating.
   */
  targetProfileSlug: string;
  /**
   * When true, map each item's `url` onto the entity's `website` property so
   * identity-signal dedup can match a rediscovered site to its existing entity.
   * Opt-in and correct ONLY when the item URL IS the entity's canonical site
   * (e.g. an Exa company-search radar). A news/article/trend radar leaves this
   * false — an article URL is not a website identity, and treating it as one
   * would wrongly collapse two items from the same domain into one entity.
   */
  urlAsWebsite: boolean;
}

async function resolveFeedConfig(
  subscriptionId: string,
  userId: string
): Promise<FeedConfig & { channelId?: string }> {
  try {
    const subscription = await db.query.sourceSubscriptions.findFirst({
      where: and(
        eq(sourceSubscriptions.id, subscriptionId),
        eq(sourceSubscriptions.userId, userId)
      ),
    });

    if (!subscription) throw new Error("Subscription not found");

    const sourceConfig = await db.query.sourceConfigs.findFirst({
      where: eq(sourceConfigs.id, subscription.sourceConfigId),
    });

    const config = (sourceConfig?.config as Record<string, unknown>) ?? {};
    const params = (subscription.params as Record<string, unknown>) ?? {};
    const providerType = sourceConfig?.providerType as string;

    let agentConfig: Record<string, unknown> = {};

    const sourceAgentConfig =
      (config.agentConfig as Record<string, unknown>) ?? {};
    const paramAgentConfig =
      (params.agentConfig as Record<string, unknown>) ?? {};
    agentConfig = { ...sourceAgentConfig, ...paramAgentConfig };

    const feedTypeFromParams = params.feedType as string | undefined;
    const feedTypeFromConfig = config.feedType as string | undefined;
    const providerTypeAsFeed =
      providerType === "rss-direct" ? "rss" : providerType;
    const feedType =
      feedTypeFromParams ??
      feedTypeFromConfig ??
      (agentConfig.feedType as string) ??
      providerTypeAsFeed ??
      "rss";

    // The kind this feed grows. A radar subscription sets targetProfileSlug (e.g.
    // "competitor"); a plain researcher feed omits it and defaults to "bookmark".
    const targetProfileSlug =
      (params.targetProfileSlug as string | undefined) ??
      (config.targetProfileSlug as string | undefined) ??
      (agentConfig.targetProfileSlug as string | undefined) ??
      "bookmark";
    const urlAsWebsite =
      (params.urlAsWebsite ??
        config.urlAsWebsite ??
        agentConfig.urlAsWebsite) === true;

    let minRelevanceScore: number;
    const relevanceFromAgent = agentConfig.minRelevanceScore as
      number | undefined;
    const relevanceFromConfig = config.minRelevanceScore as number | undefined;

    if (typeof relevanceFromAgent === "number") {
      minRelevanceScore =
        relevanceFromAgent > 1 ? relevanceFromAgent / 100 : relevanceFromAgent;
    } else if (typeof relevanceFromConfig === "number") {
      minRelevanceScore =
        relevanceFromConfig > 1
          ? relevanceFromConfig / 100
          : relevanceFromConfig;
    } else {
      minRelevanceScore = 0;
    }

    const enrichmentFromAgent = agentConfig.enrichmentEnabled;
    if (typeof enrichmentFromAgent === "boolean") {
      // keep as-is
    } else if (typeof (config.enrichmentEnabled as boolean) === "boolean") {
      agentConfig.enrichmentEnabled = config.enrichmentEnabled as boolean;
    }

    const feedArchetype =
      ((sourceConfig?.metadata as Record<string, unknown>)?.archetype as
        string | undefined) ?? undefined;

    return {
      feedType,
      minRelevanceScore,
      enrichmentEnabled:
        (agentConfig.enrichmentEnabled ?? config.enrichmentEnabled ?? true) ===
        true,
      agentConfig,
      feedArchetype,
      targetProfileSlug,
      urlAsWebsite,
    };
  } catch (err) {
    logger.debug(
      { err: err instanceof Error ? err.message : "unknown", subscriptionId },
      "Failed to resolve feed config, using defaults"
    );
  }

  return {
    feedType: "rss",
    minRelevanceScore: 0,
    enrichmentEnabled: true,
    agentConfig: {},
    targetProfileSlug: "bookmark",
    urlAsWebsite: false,
  };
}

// ── Entity Creation ──────────────────────────────────────────────────────────

async function createEntityFromItem(
  item: SourceItem,
  feedType: string,
  userId: string,
  workspaceId: string | undefined,
  classification: ClassificationResult | undefined,
  sourceConfigId: string,
  database: typeof db,
  eventRepo: EventRepository,
  targetProfileSlug: string,
  urlAsWebsite: boolean
): Promise<{ id: string; owed: OwedEvent[] }> {
  const props: Record<string, unknown> = {
    url: item.url,
    source: sourceConfigId,
    feedType,
    topics: classification?.topics?.map((t) => t.name) ?? [],
    relevanceScore: classification?.relevanceScore ?? 1.0,
  };

  // For a company-style radar, the item URL IS the entity's canonical site —
  // surface it as `website` so identity-signal dedup resolves a rediscovered
  // company to its existing entity instead of duplicating it.
  if (urlAsWebsite && /^https?:\/\//.test(item.url)) props.website = item.url;

  if (item.excerpt) props.excerpt = item.excerpt;
  if (item.imageUrl) props.imageUrl = item.imageUrl;
  if (item.author) props.author = item.author;
  // A date is an ISO string here: the job's payload went through JSON.
  if (item.publishedAt) {
    props.publishedAt = new Date(item.publishedAt).toISOString();
  }
  if (classification?.summary) props.summary = classification.summary;

  // Extra body text from raw (if web-scraper upstream)
  const rawBody = (item.raw as Record<string, unknown>)?.bodyText;
  if (typeof rawBody === "string") props.bodyText = rawBody;

  // Provenance = system: an automated feed-ingestion pipeline created this
  // entity (no human clicked, no agent authored it). Funnel through the
  // governed materializer so provenance is stamped explicitly rather than
  // defaulting to "human".
  // D1: the feed's workspace is a CONTEXT signal, not a hard pin — route the
  // entity's placement through the one door so a pod-scope kind lands pod-wide
  // (NULL) while a workspace-scoped one stays in the feed's lens.
  // A pod-wide answer is HOMED in the feed's workspace (0355).
  const placement = await resolveImportEntityPlacement(database, {
    userId,
    profileSlug: targetProfileSlug,
    sourceWorkspaceId: workspaceId ?? null,
  });
  // Its `entity.create` fact, owed in the caller's transaction. `origin: "sync"`:
  // a feed brings many at once, so only an automation that asked for synced
  // things starts on them (the matcher's own rule). A reused row owes nothing.
  const factWorkspaceId =
    placement.workspaceId ?? placement.homeWorkspaceId ?? null;
  const echo = {
    id: randomUUID(),
    at: new Date(),
    workspaceId: factWorkspaceId,
  };
  const { entity, reused } = await materializeEntity(
    {
      profileSlug: targetProfileSlug,
      title: item.title.slice(0, 500),
      preview: item.excerpt?.slice(0, 1000),
      properties: props,
      userId,
      workspaceId: placement.workspaceId,
      homeWorkspaceId: placement.homeWorkspaceId,
    },
    {
      db: database,
      eventRepo,
      echo,
      provenance: { createdByKind: "system" },
      // Identity-signal dedup: reuse an existing entity when this item carries a
      // strong signal (author email, canonical website, …) that already resolves
      // to one, instead of silently creating a duplicate. Same-URL repeats
      // within a feed never reach here (claimItem).
      dedup: "identity-signal",
      // Their own record, or one they may write in a space: else a new one.
      matchGuard: writerMatchGuard(database, userId),
      // A busy contact fails the item, which the next poll takes again.
      whenIdentityBusy: "fail",
    }
  );
  if (reused) return { id: entity.id, owed: [] };
  const owed = await oweEvent(database, {
    id: echo.id,
    at: echo.at,
    subjectType: "entity",
    action: "create",
    subjectId: entity.id,
    userId,
    workspaceId: factWorkspaceId,
    data: { profileSlug: targetProfileSlug, title: item.title.slice(0, 500) },
    origin: "sync",
    source: "system",
    delivery: "full",
  });
  return { id: entity.id, owed: [owed] };
}

// ── Proactive Feed Posting ───────────────────────────────────────────────────

/**
 * Post the highlights no digest has shown yet, a crashed job's included. The
 * message and the emptied list commit together, so each is posted once.
 */
async function postPendingHighlights(
  subscriptionId: string,
  userId: string,
  runId: string
): Promise<void> {
  const subscription = await db.query.sourceSubscriptions.findFirst({
    where: eq(sourceSubscriptions.id, subscriptionId),
  });
  if (readProgress(subscription?.params).pendingHighlights.length === 0) return;

  // Resolve the user's feed channel through the canonical race-safe door — active
  // + oldest-wins, so a post-0182 'merged' duplicate is never targeted (a raw
  // findFirst without a status filter could resolve a dead feed → posts vanish).
  const feedChannel = await new ChannelRepository(
    db
  ).ensureProactiveFeedChannel(userId);

  const itemCount = await db.transaction((tx) =>
    changeProgress(tx, subscriptionId, async (progress) => {
      const highlights = progress.pendingHighlights;
      if (highlights.length === 0) return 0;
      await tx
        .insert(messages)
        .values(digestMessage(feedChannel.id, userId, highlights, runId));
      progress.pendingHighlights = [];
      return highlights.length;
    })
  );

  logger.info(
    { channelId: feedChannel.id, itemCount },
    "Posted proactive feed digest"
  );
}

function digestMessage(
  channelId: string,
  userId: string,
  highlightedItems: FeedHighlight[],
  runId: string
): typeof messages.$inferInsert {
  const lines = [`## New Items Discovered (${highlightedItems.length})`];
  lines.push("");
  for (const item of highlightedItems.slice(0, 10)) {
    lines.push(`- **[${item.title}](${item.url})**`);
    if (item.summary) {
      lines.push(`  _${item.summary.slice(0, 200)}_`);
    }
    if (item.topics.length > 0) {
      lines.push(`  Tags: ${item.topics.join(", ")}`);
    }
    lines.push("");
  }

  const content = lines.join("\n");
  const hash = computeMessageHash(runId, content);

  let metadata: FeedMessageMetadata;
  try {
    metadata = FeedMessageMetadataSchema.parse({
      feedItem: true,
      feedType: "proactive",
      source: { platform: "entity-extract", url: "" },
      topics: highlightedItems.flatMap((i) => i.topics),
      categories: [],
      relevanceScore: 0.7,
      aiClassified: true,
      crossFeeds: [],
      batched: highlightedItems.length > 1,
    });
  } catch {
    metadata = {
      feedItem: true,
      feedType: "proactive",
      source: { platform: "entity-extract", url: "" },
      topics: [],
      categories: [],
      relevanceScore: 0.5,
      aiClassified: true,
      crossFeeds: [],
      batched: highlightedItems.length > 1,
    };
  }

  return {
    channelId,
    userId,
    role: MessageRole.SYSTEM,
    authorType: MessageAuthorType.BOT,
    content,
    hash,
    previousHash: "",
    metadata: metadata as unknown as null,
  };
}

// ── The run's own record ─────────────────────────────────────────────────────

/**
 * Add this try to its run. The try that finishes the job closes it: what the
 * whole run read is kept on the subscription, with the fact that says so.
 * `onlyOpen`: nothing to say for a run no earlier try left open.
 */
async function recordTry(
  job: EntityExtractJobPayload,
  runId: string,
  tried: { itemsDeduped: number; itemsClassified: number; durationMs: number },
  how: { finished: boolean; onlyOpen?: boolean }
): Promise<void> {
  const { subscriptionId, feedId, userId, workspaceId, items } = job;
  await commitOwedWrite(async (tx) => {
    const read = await changeProgress(tx, subscriptionId, (progress) => {
      if (how.onlyOpen && !progress.openReads.some((r) => r.runId === runId))
        return null;
      const run = openRead(progress, runId);
      run.itemsClassified += tried.itemsClassified;
      run.durationMs += tried.durationMs;
      if (!how.finished) return null;
      progress.openReads = progress.openReads.filter((r) => r !== run);
      const total = {
        itemsReceived: items.length,
        itemsDeduped: tried.itemsDeduped,
        // An item tried again was scored again: it is one item.
        itemsClassified: Math.min(
          run.itemsClassified,
          items.length - tried.itemsDeduped
        ),
        itemsCreated: run.itemsCreated,
        itemsFiltered: run.itemsFiltered,
        durationMs: run.durationMs,
      };
      progress.lastRead = { runId, at: new Date().toISOString(), ...total };
      return total;
    });
    if (!read) return { result: undefined, owed: [] };
    const owed = await oweEvent(tx, {
      subjectType: "feed",
      action: "entity_extract",
      subjectId: runId,
      userId,
      workspaceId,
      data: { subscriptionId, feedId, ...read },
      source: "system",
      // A redelivered job is the same run.
      dedupeKey: `feed.entity_extract:${runId}`,
      delivery: "full",
    });
    return { result: undefined, owed: [owed] };
  });
}

// ── Main Handler ─────────────────────────────────────────────────────────────

type ExtractResult = {
  ok: boolean;
  itemsReceived: number;
  itemsDeduped: number;
  itemsClassified: number;
  itemsCreated: number;
  itemsFiltered: number;
  error?: string;
};

export async function handleEntityExtract(job: {
  data: EntityExtractJobPayload;
  /** pg-boss's own row (the worker asks for the metadata). */
  id?: string;
  retryCount?: number;
  retryLimit?: number;
}): Promise<ExtractResult> {
  const { subscriptionId, feedId, userId, workspaceId, runId, items } =
    job.data;

  const startTime = Date.now();
  const jobRunId = runId ?? job.id ?? randomUUID();
  const lastTry =
    job.retryCount !== undefined &&
    job.retryLimit !== undefined &&
    job.retryCount >= job.retryLimit;
  const result: ExtractResult = {
    ok: true,
    itemsReceived: items.length,
    itemsDeduped: 0,
    itemsClassified: 0,
    itemsCreated: 0,
    itemsFiltered: 0,
  };

  /** What the run's own earlier tries handled: not a duplicate of the run. */
  let handledBefore = 0;
  let recorded = false;
  const record = async (how: { finished: boolean; onlyOpen?: boolean }) => {
    await recordTry(
      job.data,
      jobRunId,
      {
        itemsDeduped: result.itemsDeduped - handledBefore,
        itemsClassified: result.itemsClassified,
        durationMs: Date.now() - startTime,
      },
      how
    );
    recorded = true;
  };

  try {
    // 0. Event repo (entity creation funnels through materializeEntity)
    const eventRepo = new EventRepository(dbSql);

    // 1. Resolve subscription and feed config
    const subscription = await db.query.sourceSubscriptions.findFirst({
      where: eq(sourceSubscriptions.id, subscriptionId),
    });
    if (!subscription) {
      return { ...result, ok: false, error: "subscription not found" };
    }

    const feedConfig = await resolveFeedConfig(subscriptionId, userId);

    // 2. Resolve source config for provenance
    const configId = subscription.sourceConfigId;

    // 3. Deduplicate
    const deduped = unseenItems(subscription.params, items);
    result.itemsDeduped = items.length - deduped.length;
    const before = readProgress(subscription.params).openReads.find(
      (r) => r.runId === jobRunId
    );
    if (before) {
      handledBefore =
        before.itemsCreated + before.itemsFiltered + before.itemsGivenUp;
    }

    if (deduped.length === 0) {
      // An earlier delivery may have died after the entities, before the digest.
      await postPendingHighlights(subscriptionId, userId, jobRunId);
      await record({ finished: true, onlyOpen: true });
      logger.info(
        { subscriptionId, runId: jobRunId },
        "All items deduplicated — nothing to process"
      );
      return result;
    }

    // 4. Classify with IS (if enrichment enabled)
    let classificationMap: Record<string, ClassificationResult> = {};

    if (feedConfig.enrichmentEnabled) {
      const classifiedItems = deduped.map((item) => ({
        url: item.url.trim().toLowerCase(),
        title: item.title,
        excerpt: item.excerpt,
        bodyText: (item.raw as Record<string, unknown>)?.bodyText as
          string | undefined,
      }));

      classificationMap = await classifyWithIS(
        classifiedItems,
        userId,
        workspaceId,
        feedConfig.feedType
      );
      result.itemsClassified = Object.keys(classificationMap).length;
    }

    // 5. Filter by relevance threshold
    const threshold = feedConfig.minRelevanceScore;
    const filteredItems: Array<{
      item: SourceItem;
      classification?: ClassificationResult;
    }> = [];
    const unscored: SourceItem[] = [];

    for (const item of deduped) {
      const cls = classificationMap[item.url.trim().toLowerCase()];
      if (!cls) {
        if (threshold <= 0) filteredItems.push({ item });
        else unscored.push(item);
        continue;
      }

      if (cls.relevanceScore >= threshold) {
        filteredItems.push({ item, classification: cls });
      } else {
        result.itemsFiltered++;
      }
    }

    const kept = new Set(filteredItems.map(({ item }) => item));
    const dropped = deduped
      .filter((item) => !kept.has(item) && !unscored.includes(item))
      .map(urlKey);
    if (dropped.length > 0) {
      await db.transaction((tx) =>
        changeProgress(tx, subscriptionId, (progress) => {
          progress.seenUrls.push(...dropped);
          openRead(progress, jobRunId).itemsFiltered += dropped.length;
        })
      );
    }

    /** What this delivery could not finish: it fails the job, to be retried. */
    const unfinished: unknown[] = [];
    if (unscored.length > 0) {
      const toRetry = await countFailedAttempts(
        subscriptionId,
        jobRunId,
        unscored,
        "its relevance could not be scored"
      );
      if (toRetry > 0) unfinished.push(new Error(`${toRetry} items unscored`));
    }

    // 6. Create entities
    for (const { item, classification } of filteredItems) {
      try {
        // The record and the fact that this feed brought it, together.
        const entityId = await commitOwedWrite(async (tx) => {
          await claimItem(tx, subscriptionId, jobRunId, item, classification);
          const { id, owed: created } = await createEntityFromItem(
            item,
            feedConfig.feedType,
            userId,
            workspaceId,
            classification,
            configId,
            asDb(tx),
            eventRepo,
            feedConfig.targetProfileSlug,
            feedConfig.urlAsWebsite
          );
          const owed = await oweEvent(tx, {
            subjectType: "feed",
            action: "new_item",
            subjectId: id,
            userId,
            source: "system",
            data: {
              entityId: id,
              feedId,
              subscriptionId,
              feedArchetype: feedConfig.feedArchetype,
              feedType: feedConfig.feedType,
              relevanceScore: classification?.relevanceScore ?? 1.0,
              title: item.title.slice(0, 500),
              url: item.url,
              topics: classification?.topics?.map((t) => t.name) ?? [],
            },
            // A redelivered job brings the same items: each is new once.
            dedupeKey: `feed.new_item:${deterministicUuidV5(
              `${subscriptionId}:${item.url.trim().toLowerCase()}`
            )}`,
            delivery: "log",
          });
          return { result: id, owed: [...created, owed] };
        });
        result.itemsCreated++;

        logger.debug(
          { entityId, title: item.title.slice(0, 60) },
          "Entity created from feed item"
        );
      } catch (err) {
        if (err instanceof ItemAlreadyHandledError) {
          result.itemsDeduped++;
          continue;
        }
        const reason = err instanceof Error ? err.message : String(err);
        logger.error(
          { err: reason, url: item.url.slice(0, 80) },
          "Failed to create entity from item"
        );
        const toRetry = await countFailedAttempts(
          subscriptionId,
          jobRunId,
          [item],
          `its record could not be saved (${reason.slice(0, 200)})`
        );
        if (toRetry > 0) unfinished.push(err);
      }
    }

    // 7. Post to proactive feed (highlights only)
    try {
      await postPendingHighlights(subscriptionId, userId, jobRunId);
    } catch (err) {
      unfinished.push(err);
      logger.warn(
        { err: err instanceof Error ? err.message : "unknown" },
        "Proactive feed post failed (the job retries it)"
      );
    }

    // 8. This try, added to its run; the fact is owed when the run is over. A
    // record that fails fails the job: the retry owes it.
    await record({ finished: unfinished.length === 0 || lastTry });

    logger.info(
      {
        subscriptionId,
        runId: jobRunId,
        ...result,
        durationMs: Date.now() - startTime,
      },
      "Entity extract complete"
    );

    if (unfinished.length > 0) {
      throw new Error(`${unfinished.length} feed step(s) did not finish`, {
        cause: unfinished[0],
      });
    }
  } catch (err) {
    logger.error(
      {
        err: err instanceof Error ? err.message : String(err),
        subscriptionId,
        feedId,
      },
      "Entity extract failed (pg-boss retries the job)"
    );
    // No try comes after this one: what the earlier ones did is said now.
    if (lastTry && !recorded) {
      await record({ finished: true, onlyOpen: true }).catch((lost: unknown) =>
        logger.error(
          { err: lost, subscriptionId, runId: jobRunId },
          "This feed run could not be recorded: its feed.entity_extract is lost"
        )
      );
    }
    throw err;
  }

  return result;
}
