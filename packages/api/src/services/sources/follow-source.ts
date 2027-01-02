/**
 * Following a source: the ONE door that makes a `source_subscription`.
 *
 * A source (`source_configs`) only fetches through a subscription: the cursor
 * is per subscription, and the items go from its fetch to the entity-extract
 * worker. `sourceSubscriptions.create` (a person subscribing a source they can
 * read) and `sourceConfigs.createAndFollow` (Add a source, from scratch) both
 * insert through {@link followSource}, never a second insert path.
 *
 * {@link startFirstSync} then queues the same job a scheduled fetch runs
 * (`feed-source-execute`, `feed-source-executor.ts`). The executor records the
 * outcome on the subscription (`last_fetched_at`, or `status = 'error'` and
 * `error_message`): the pod's one record of a source's checks. It fires no
 * automation of its own.
 */
import { randomUUID } from "node:crypto";
import { db, eq, and, followableSourcesWhere } from "@synap/database";
import {
  sourceConfigs,
  sourceSubscriptions,
  SUBSCRIPTION_PROGRESS_KEYS,
} from "@synap/database/schema";
import { getBoss } from "@synap/events";
import { TRPCError } from "@trpc/server";
import { createLogger } from "@synap-core/core";
import {
  readFollowerParams,
  sourceProviderRegistry,
} from "@synap/feed-service";
import { assertWorkspaceWrite } from "../../utils/workspace-write-access.js";

const logger = createLogger({ module: "follow-source" });

/** The queue a scheduled fetch is sent to (`FEED_SOURCE_EXECUTE_QUEUE`). */
export const FIRST_SYNC_QUEUE = "feed-source-execute";

/** A caller's `params`, without the keys only the feed workers write. */
export function callerParams(
  params: Record<string, unknown>
): Record<string, unknown> {
  const own: ReadonlySet<string> = new Set(SUBSCRIPTION_PROGRESS_KEYS);
  return Object.fromEntries(
    Object.entries(params).filter(([key]) => !own.has(key))
  );
}

/**
 * A source is sent as its owner set it: refuse a follower's param that is not
 * theirs to set (`readFollowerParams`), naming it.
 */
export function assertFollowerParams(
  source: { providerType: string; userId: string },
  followerId: string,
  params: Record<string, unknown>
): void {
  const { ignored } = readFollowerParams(
    sourceProviderRegistry.get(source.providerType)?.meta ?? {
      followerSearches: null,
    },
    params,
    source.userId === followerId
  );
  if (ignored.length === 0) return;
  throw new TRPCError({
    code: "BAD_REQUEST",
    message: `A source is sent as its owner set it. Whoever follows it cannot set: ${ignored.slice(0, 5).join(", ")}.`,
  });
}

export interface FollowSourceInput {
  userId: string;
  sourceConfigId: string;
  /** Opaque; a fresh one when the caller has no feed of its own. */
  feedId?: string;
  params?: Record<string, unknown>;
  /** The space its items land in: one the person may write in. */
  workspaceId?: string | null;
}

/**
 * Subscribe `userId` to a source they may follow (`mayFollowSource`: their
 * own, or the pod's relay), into a space they may write in. Refuses a source
 * that is missing or disabled; somebody else's reads as missing.
 */
export async function followSource(input: FollowSourceInput) {
  const sourceConfig = await db.query.sourceConfigs.findFirst({
    where: and(
      eq(sourceConfigs.id, input.sourceConfigId),
      followableSourcesWhere(input.userId)
    ),
  });
  if (!sourceConfig) {
    throw new TRPCError({
      code: "NOT_FOUND",
      message: "Source config not found or not accessible",
    });
  }
  if (!sourceConfig.enabled) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "Source config is disabled — enable it first",
    });
  }
  const params = callerParams(input.params ?? {});
  assertFollowerParams(sourceConfig, input.userId, params);
  if (input.workspaceId) {
    await assertWorkspaceWrite(db, input.userId, {
      workspaceId: input.workspaceId,
    });
  }
  const [row] = await db
    .insert(sourceSubscriptions)
    .values({
      userId: input.userId,
      workspaceId: input.workspaceId ?? null,
      feedId: input.feedId ?? randomUUID(),
      sourceConfigId: input.sourceConfigId,
      params,
    })
    .returning();
  logger.info(
    { subscriptionId: row.id, feedId: row.feedId },
    "Subscription created"
  );
  return row;
}

/**
 * Queue the first fetch of a subscription, the job a scheduled fetch runs.
 * `not_started` when the queue refused it: the subscription is kept and the
 * scheduler picks it up on its next minute (no `last_fetched_at` yet).
 */
export async function startFirstSync(
  subscriptionId: string
): Promise<"queued" | "not_started"> {
  try {
    await getBoss().send(
      FIRST_SYNC_QUEUE,
      { subscriptionId, runId: randomUUID() },
      { priority: 5 }
    );
    return "queued";
  } catch (err) {
    logger.warn({ err, subscriptionId }, "First sync could not be queued");
    return "not_started";
  }
}
