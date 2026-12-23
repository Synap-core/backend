/**
 * MCP tool timings, kept (0570 `perf_tool_buckets`): the `mcp-tool-call` log
 * line's tool, time and outcome, summed per 10-minute bucket and tool.
 *
 * On 22 Dec 2026 which tools cost was found by grepping those lines from the
 * backend's stdout over SSH; the pod's agents could not. Each process counts
 * in memory (`PerfToolCounter`) and flushes once a minute in ONE additive
 * upsert, so a call never writes to the database and several processes serving
 * MCP add up in the same bucket. Only the tool's name is kept, and only a
 * name the tool registry knows (an alias is kept under its tool): the name
 * comes from the caller, and any string would otherwise become a row. Anything
 * else is counted under `(unknown)`. No arguments, no key. A process that
 * dies between flushes loses up to a minute (SIGTERM flushes first, apps/api
 * index.ts).
 */

import { createLogger } from "@synap-core/core";
import { toolDefinition } from "./define-tool.js";
import {
  db,
  flushPerfTools,
  PerfToolCounter,
  type PerfToolRow,
} from "@synap/database";

const logger = createLogger({ module: "mcp-tool-timings" });

export const TOOL_TIMINGS_FLUSH_INTERVAL_MS = 60_000;

/** Where a call to a name the registry does not know is counted. */
export const UNKNOWN_TOOL = "(unknown)";

/** The registry's name for `name` (an alias → its tool), else `(unknown)`. */
export function knownToolName(name: string): string {
  return toolDefinition(name)?.name ?? UNKNOWN_TOOL;
}

export interface ToolTimings {
  record: (tool: string, ms: number, failed: boolean) => void;
  /** Write what was counted, now (the timer and shutdown call it). */
  flushNow: () => Promise<number>;
  stop: () => void;
}

export function createToolTimings(
  opts: {
    counter?: PerfToolCounter;
    flush?: (rows: PerfToolRow[]) => Promise<unknown>;
    intervalMs?: number;
  } = {}
): ToolTimings {
  const counter = opts.counter ?? new PerfToolCounter();
  const flush =
    opts.flush ?? ((rows: PerfToolRow[]) => flushPerfTools(rows, db));
  let timer: ReturnType<typeof setInterval> | undefined;
  let flushing: Promise<number> | undefined;

  const flushNow = async (): Promise<number> => {
    // A flush in flight wrote only what it drained: wait for it, then write
    // what was recorded since (SIGTERM must not drop the last calls).
    while (flushing) await flushing;
    const rows = counter.drain();
    if (rows.length === 0) return 0;
    flushing = (async () => {
      try {
        await flush(rows);
        return rows.length;
      } catch (err) {
        // Kept for the next flush (bounded by the counter's cap), and said.
        for (const r of rows) counter.add(r);
        logger.error(
          { err, tuples: rows.length },
          "tool timings flush failed; counts kept for the next flush"
        );
        return 0;
      } finally {
        flushing = undefined;
      }
    })();
    return flushing;
  };

  return {
    record: (tool, ms, failed) => {
      counter.record(knownToolName(tool), ms, failed);
      if (timer) return;
      timer = setInterval(() => {
        void flushNow();
        if (counter.dropped > 0) {
          logger.error(
            { dropped: counter.dropped },
            "tool timings dropped calls: too many distinct tools since the last flush"
          );
          counter.dropped = 0;
        }
      }, opts.intervalMs ?? TOOL_TIMINGS_FLUSH_INTERVAL_MS);
      timer.unref?.();
    },
    flushNow,
    stop: () => {
      if (timer) clearInterval(timer);
      timer = undefined;
    },
  };
}

/** The process's one instance: fed by `withToolCallLog`, flushed on shutdown. */
export const mcpToolTimings = createToolTimings();
