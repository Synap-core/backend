/**
 * THROUGHPUT's read: the things that entered a done / lost option, per
 * bucket, over the board's own lens (`resolveBoardLens`) and visible things
 * (`countTerminalEntriesByBucket`). `lifecycle.throughput` (the tRPC door, a
 * page's read) and a goal's counted check (`measure-check-read.ts`) both
 * read through here.
 *
 * THE ZONE the buckets are cut in: UTC for the door, as it always was; a
 * goal's check passes its owner's (`users.timezone`), so "this week" of a
 * streak is the owner's week, as every other goal count is.
 */

import { z } from "zod";
import type { ViewFilter } from "@synap-core/types";
import {
  DEFAULT_TIME_ZONE,
  periodStartIn,
  shiftPeriodIn,
} from "@synap-core/types/time";
import { entityListFiltersWhere } from "../../utils/entity-list-filters.js";
import { boardLensInput } from "./board.js";
import { resolveBoardLens } from "./board-lens.js";
import {
  countTerminalEntriesByBucket,
  type ThroughputBucket,
} from "./status-groups.js";

export const THROUGHPUT_BUCKETS = [
  "day",
  "week",
  "month",
] as const satisfies readonly ThroughputBucket[];

/** `lifecycle.throughput`'s input. */
export const throughputInput = z.object({
  ...boardLensInput,
  period: z
    .object({
      bucket: z.enum(THROUGHPUT_BUCKETS),
      count: z.number().int().min(1).max(366),
    })
    .default({ bucket: "week", count: 12 }),
});
export type ThroughputInput = z.output<typeof throughputInput>;

export interface ThroughputAnswer {
  bucket: ThroughputBucket;
  since: string;
  buckets: Array<{ bucketStart: string; done: number; lost: number }>;
}

/**
 * `period.count` buckets ending with the current one, zeros included, oldest
 * first. A failed read THROWS.
 */
export async function readThroughput(
  input: ThroughputInput,
  ctx: { userId: string; workspaceId?: string | null },
  opts: {
    /** The zone the buckets are cut in; default UTC. */
    timeZone?: string;
    /**
     * The entity list's filters (`entityListFiltersWhere`, the one door),
     * ANDed onto the lens. Only a goal's counted check passes them, never a
     * wire input.
     */
    filters?: readonly ViewFilter[];
  } = {}
): Promise<ThroughputAnswer> {
  const lens = await resolveBoardLens(input, ctx);
  const { subject } = lens;
  const filtersWhere =
    opts.filters && opts.filters.length > 0
      ? await entityListFiltersWhere({
          filters: opts.filters,
          profileSlug: input.profileSlug,
          readerUserId: ctx.userId,
          // A role's properties live on its facet: none to filter here.
          kindProfileIds: subject.kind === "kind" ? subject.profileIds : [],
          // As the board: every space's declarations when no space is named.
          workspaceId:
            input.workspaceId !== undefined
              ? input.workspaceId
              : (ctx.workspaceId ?? undefined),
        })
      : null;
  const tz = opts.timeZone ?? DEFAULT_TIME_ZONE;
  const { bucket, count } = input.period;
  const current = periodStartIn(new Date(), bucket, tz);
  const since = shiftPeriodIn(current, bucket, -(count - 1), tz);
  const rows = await countTerminalEntriesByBucket({
    subject,
    conditions: [...lens.conditions, ...(filtersWhere ? [filtersWhere] : [])],
    since,
    bucket,
    timeZone: tz,
  });
  const byStart = new Map(rows.map((r) => [r.bucketStart, r]));
  const buckets = Array.from({ length: count }, (_, i) => {
    const key = shiftPeriodIn(
      current,
      bucket,
      -(count - 1 - i),
      tz
    ).toISOString();
    const r = byStart.get(key);
    return { bucketStart: key, done: r?.done ?? 0, lost: r?.lost ?? 0 };
  });
  return { bucket, since: since.toISOString(), buckets };
}
