/**
 * Where does a renderer bundle install spend its time? One structured log
 * line per install (`renderer bundle install timing`) with each phase's
 * milliseconds and the event loop's longest stall while it ran
 * (`perf_hooks.monitorEventLoopDelay`, started and stopped around the
 * install), so a frozen pod can be read from its logs instead of guessed.
 *
 * Phases, in order: `fetch` (control plane answer headers), `parse` (its
 * JSON body), `admit` (identity, content hash, signed index), `requirements`
 * (what this pod must meet), `validate` (shape, sizes, kit imports, cell
 * sources, declared writes), `hashCheck` (re-hash every source), `writes`
 * (the transaction), `emit` (cell announcements). A phase that did not run
 * (the install failed before it, or a direct install has no fetch) is absent.
 */
import { monitorEventLoopDelay, performance } from "node:perf_hooks";
import { createLogger } from "@synap-core/core";

const logger = createLogger({ module: "renderer-bundle-install" });

export const RENDERER_INSTALL_TIMING_MESSAGE = "renderer bundle install timing";

export interface RendererInstallTimer {
  /** Time one phase (sync or async); a throw still records it. */
  time<T>(phase: string, fn: () => T | Promise<T>): Promise<T>;
  /** Stop the monitor and log the one line; safe to call twice. */
  finish(
    outcome: "installed" | "failed",
    extra?: Record<string, unknown>
  ): void;
}

export function startRendererInstallTimer(
  slug: string | null
): RendererInstallTimer {
  const startedAt = performance.now();
  const phases: Record<string, number> = {};
  const loop = monitorEventLoopDelay({ resolution: 10 });
  loop.enable();
  let done = false;
  return {
    async time(phase, fn) {
      const t0 = performance.now();
      try {
        return await fn();
      } finally {
        phases[phase] = Math.round(performance.now() - t0);
      }
    },
    finish(outcome, extra) {
      if (done) return;
      done = true;
      loop.disable();
      logger.info(
        {
          slug,
          outcome,
          phasesMs: phases,
          totalMs: Math.round(performance.now() - startedAt),
          // monitorEventLoopDelay reports nanoseconds.
          eventLoopMaxDelayMs: Math.round(loop.max / 1e6),
          eventLoopP99DelayMs: Math.round(loop.percentile(99) / 1e6),
          ...extra,
        },
        RENDERER_INSTALL_TIMING_MESSAGE
      );
    },
  };
}
