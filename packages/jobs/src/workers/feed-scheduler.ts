/**
 * Feed Scheduler Worker
 *
 * Cron job that runs every minute.
 * Schedules feed fetch execution jobs from active source subscriptions that
 * are due: the next slot of their own cron (`scheduleCron`, read in
 * `timezone`, UTC when absent) after their last turn has passed, or 15 minutes
 * have when they name no cron that can be read.
 *
 * Source: source_subscriptions joined to source_configs (pluggable source
 * system, Phase 1 + 2).
 *
 * The legacy channel-based scheduling (channelType=FEED channels) has been
 * removed. channelType=FEED channels are still used by the UI to render
 * feed items — only feed creation/scheduling is no longer driven by the
 * channels table.
 *
 * A source is read with its owner's vault, so one whose owner holds no access to
 * the pod is left out of this tick, and stays as it is.
 *
 * Priority:
 *   - Default poll cadence: priority 5
 *
 */

import {
  db,
  eq,
  and,
  drizzleSql,
  principalHoldsPodAccess,
} from "@synap/database";
import { sourceSubscriptions, sourceConfigs } from "@synap/database/schema";
import { createLogger } from "@synap-core/core";
const logger = createLogger({ module: "feed-scheduler" });
import { getBoss } from "@synap/events";
import { randomUUID } from "crypto";
import { nextCronRunAtFor } from "@synap/shared-utils";
import { FEED_SOURCE_EXECUTE_QUEUE } from "./feed-source-executor.js";
import { readProgress } from "../utils/feed-progress.js";

// ── Constants ────────────────────────────────────────────────────────────────

/** Cron schedule for this worker (every minute) */
export const FEED_SCHEDULER_CRON = "* * * * *";

/** Default poll cadence when a subscription has no explicit cron. */
const DEFAULT_POLL_INTERVAL_MS = 15 * 60 * 1000; // 15 minutes

/** Job priority */
const PRIORITY = 5;

// ── When ─────────────────────────────────────────────────────────────────────

/**
 * When a subscription's next fetch is due, or null for "now": it had no turn
 * yet. A failed fetch was a turn too, though it moved no `lastFetchedAt`.
 */
export function nextFetchAt(sub: {
  lastFetchedAt: Date | null;
  params: unknown;
  config: unknown;
}): Date | null {
  const failedAt = readProgress(sub.params).fetchFailures?.at;
  const last = Math.max(
    sub.lastFetchedAt?.getTime() ?? 0,
    failedAt ? Date.parse(failedAt) : 0
  );
  if (!last) return null;
  const from = new Date(last);
  // The subscription's own schedule, else its source's.
  const schedule = [sub.params, sub.config]
    .map((s) => (s ?? {}) as Record<string, unknown>)
    .find((s) => s.scheduleCron);
  return (
    nextCronRunAtFor(
      { expression: schedule?.scheduleCron, timezone: schedule?.timezone },
      from
    ) ?? new Date(last + DEFAULT_POLL_INTERVAL_MS)
  );
}

// ── Main Handler ─────────────────────────────────────────────────────────────

export async function handleFeedScheduler(): Promise<void> {
  logger.info("Starting feed scheduler check");

  const now = Date.now();
  let scheduledCount = 0;
  let skippedCount = 0;

  try {
    // Inner join — only subscriptions whose source_config is enabled and
    // whose subscription status is active.
    const rows = await db
      .select({
        subscriptionId: sourceSubscriptions.id,
        lastFetchedAt: sourceSubscriptions.lastFetchedAt,
        // Only what the schedule reads: `params` also holds thousands of URLs.
        params: drizzleSql`jsonb_build_object(
          'scheduleCron', ${sourceSubscriptions.params}->'scheduleCron',
          'timezone', ${sourceSubscriptions.params}->'timezone',
          'fetchFailures', ${sourceSubscriptions.params}->'fetchFailures')`.mapWith(
          sourceSubscriptions.params
        ),
        ownerId: sourceConfigs.userId,
        config: drizzleSql`jsonb_build_object(
          'scheduleCron', ${sourceConfigs.config}->'scheduleCron',
          'timezone', ${sourceConfigs.config}->'timezone')`.mapWith(
          sourceConfigs.config
        ),
      })
      .from(sourceSubscriptions)
      .innerJoin(
        sourceConfigs,
        eq(sourceSubscriptions.sourceConfigId, sourceConfigs.id)
      )
      .where(
        and(
          eq(sourceSubscriptions.status, "active"),
          eq(sourceConfigs.enabled, true)
        )
      );

    const boss = getBoss();
    /** One question per owner and tick. Not answered: in, the read asks again. */
    const asked = new Map<string, Promise<boolean>>();
    const ownerIsIn = (ownerId: string): Promise<boolean> => {
      let answer = asked.get(ownerId);
      if (!answer) {
        answer = principalHoldsPodAccess(ownerId, db).catch((err) => {
          logger.warn(
            { err, ownerId },
            "Source owner's access could not be read"
          );
          return true;
        });
        asked.set(ownerId, answer);
      }
      return answer;
    };

    for (const row of rows) {
      try {
        const dueAt = nextFetchAt(row);
        if (dueAt && dueAt.getTime() > now) {
          skippedCount++;
          continue;
        }
        if (!(await ownerIsIn(row.ownerId))) {
          skippedCount++;
          continue;
        }

        await boss.send(
          FEED_SOURCE_EXECUTE_QUEUE,
          {
            subscriptionId: row.subscriptionId,
            runId: randomUUID(),
          },
          { priority: PRIORITY }
        );

        scheduledCount++;
      } catch (err) {
        logger.error(
          { err, subscriptionId: row.subscriptionId },
          "Failed to schedule source subscription"
        );
        skippedCount++;
      }
    }

    logger.info(
      {
        scheduled: scheduledCount,
        skipped: skippedCount,
        totalActive: rows.length,
      },
      "Feed scheduler complete"
    );
  } catch (err) {
    logger.error({ err }, "Feed scheduler failed");
    throw err;
  }
}
