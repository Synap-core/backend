/**
 * What a source subscription remembers between jobs, in its `params`: the ONE
 * place its workers (the executor, the extract worker, the scheduler) read and
 * write it. A caller cannot set these keys (`SUBSCRIPTION_PROGRESS_KEYS`).
 */
import { db, eq, drizzleSql } from "@synap/database";
import {
  sourceSubscriptions,
  type SUBSCRIPTION_PROGRESS_KEYS,
} from "@synap/database/schema";

export type ProgressTx = Parameters<
  Parameters<(typeof db)["transaction"]>[0]
>[0];

export interface FeedHighlight {
  title: string;
  url: string;
  summary?: string;
  topics: string[];
}

export interface FeedProgress {
  /** URLs done with: created, filtered out, or given up on. */
  seenUrls: string[];
  /** Highlights whose entity is committed and that no digest has shown yet. */
  pendingHighlights: FeedHighlight[];
  /** How many times each URL could not be handled. */
  failedAttempts: Record<string, number>;
  /** Items given up on, until a person resumes the subscription. */
  givenUpItems: Array<{ title: string; url: string; reason: string }>;
  /** Fetches failed in a row, and when the last one did; null = none. */
  fetchFailures: { count: number; at: string } | null;
  /** What the last items job read, kept by the write that owes its fact. */
  lastRead: Record<string, unknown> | null;
}

// A key added to one list and not the other stops the build.
type Key = (typeof SUBSCRIPTION_PROGRESS_KEYS)[number];
const _sameKeys: [
  Exclude<Key, keyof FeedProgress>,
  Exclude<keyof FeedProgress, Key>,
] extends [never, never]
  ? true
  : never = true;
void _sameKeys;

const MAX_SEEN_URLS = 5000;
const MAX_GIVEN_UP_ITEMS = 50;

export function readProgress(params: unknown): FeedProgress {
  const p = (params ?? {}) as Partial<FeedProgress>;
  return {
    seenUrls: p.seenUrls ?? [],
    pendingHighlights: p.pendingHighlights ?? [],
    failedAttempts: p.failedAttempts ?? {},
    givenUpItems: p.givenUpItems ?? [],
    fetchFailures: p.fetchFailures ?? null,
    lastRead: p.lastRead ?? null,
  };
}

/** What `error_message` says about the items given up on; null when none. */
export function givenUpNotice(progress: FeedProgress): string | null {
  const items = progress.givenUpItems;
  const last = items[items.length - 1];
  if (!last) return null;
  const others = items.length > 1 ? ` (and ${items.length - 1} more)` : "";
  return `Skipped "${last.title.slice(0, 200)}" (${last.url.slice(0, 500)}): ${last.reason}${others}`;
}

/**
 * Change a subscription's progress in `tx`, under its row lock: two deliveries
 * of one item cannot both find it new. Only the progress keys of `params` are
 * written, so a concurrent change to another key is kept. `columns` is what
 * the same write sets on the row itself.
 */
export async function changeProgress<T>(
  tx: ProgressTx,
  subscriptionId: string,
  change: (
    progress: FeedProgress,
    columns: Partial<
      Pick<typeof sourceSubscriptions.$inferInsert, "status" | "errorMessage">
    >
  ) => T | Promise<T>
): Promise<T> {
  const [row] = await tx
    .select({ params: sourceSubscriptions.params })
    .from(sourceSubscriptions)
    .where(eq(sourceSubscriptions.id, subscriptionId))
    .for("update");
  if (!row) throw new Error("subscription not found");
  const progress = readProgress(row.params);
  const columns = {};
  const out = await change(progress, columns);
  const next: FeedProgress = {
    ...progress,
    seenUrls: progress.seenUrls.slice(-MAX_SEEN_URLS),
    givenUpItems: progress.givenUpItems.slice(-MAX_GIVEN_UP_ITEMS),
  };
  await tx
    .update(sourceSubscriptions)
    .set({
      ...columns,
      params: drizzleSql`COALESCE(${sourceSubscriptions.params}, '{}'::jsonb) || ${JSON.stringify(next)}::jsonb`,
      updatedAt: new Date(),
    })
    .where(eq(sourceSubscriptions.id, subscriptionId));
  return out;
}
