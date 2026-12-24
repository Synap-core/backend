/**
 * The coalesced refresh (`./index.ts`), on fake timers. Each row rules out a
 * looser implementation that a shape test would pass:
 *  - the first request fires at once (rules out "trailing only": a lone push
 *    waits a window);
 *  - a burst folds into ONE trailing fire per window (rules out "a refresh per
 *    push") and the last request is never dropped (rules out "leading only");
 *  - nothing fires while `busy()`; the folded request fires once the read
 *    ended (rules out the work-graph storm: an invalidation mid-read restarts
 *    the read, finding 4d658ace);
 *  - a quiet window calls `onIdle`; `dispose` stops everything.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  LIVE_REFRESH_WINDOW_MS,
  POD_WIDE_REFRESH_WINDOW_MS,
  createCoalescedRefresh,
} from "./index.js";

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe("createCoalescedRefresh", () => {
  it("fires the first request at once", () => {
    const fire = vi.fn();
    createCoalescedRefresh(fire, { windowMs: 1_000 }).request();
    expect(fire).toHaveBeenCalledTimes(1);
  });

  it("folds a burst into one trailing fire, and never drops the last", () => {
    const fire = vi.fn();
    const r = createCoalescedRefresh(fire, { windowMs: 1_000 });
    for (let i = 0; i < 20; i++) r.request();
    expect(fire).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(999);
    expect(fire).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(1);
    expect(fire).toHaveBeenCalledTimes(2);
    // Nothing more was asked: the next window is quiet.
    vi.advanceTimersByTime(10_000);
    expect(fire).toHaveBeenCalledTimes(2);
    // After the quiet window, a request fires at once again.
    r.request();
    expect(fire).toHaveBeenCalledTimes(3);
  });

  it("a steady stream fires once per window, not once per request", () => {
    const fire = vi.fn();
    const r = createCoalescedRefresh(fire, { windowMs: 1_000 });
    // A push every 100 ms for 10 s: 100 pushes.
    for (let t = 0; t < 10_000; t += 100) {
      r.request();
      vi.advanceTimersByTime(100);
    }
    expect(fire.mock.calls.length).toBeGreaterThanOrEqual(10);
    expect(fire.mock.calls.length).toBeLessThanOrEqual(11);
  });

  it("never fires while a read is in flight; fires once when it ends", () => {
    const fire = vi.fn();
    let reading = true;
    const r = createCoalescedRefresh(fire, {
      windowMs: 1_000,
      busy: () => reading,
    });
    r.request();
    r.request();
    expect(fire).not.toHaveBeenCalled();
    // A read slower than several windows: still nothing fires.
    vi.advanceTimersByTime(5_000);
    expect(fire).not.toHaveBeenCalled();
    reading = false;
    vi.advanceTimersByTime(1_000);
    expect(fire).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(10_000);
    expect(fire).toHaveBeenCalledTimes(1);
  });

  it("a read that starts after the leading fire holds the trailing one", () => {
    const fire = vi.fn();
    let reading = false;
    const r = createCoalescedRefresh(fire, {
      windowMs: 1_000,
      busy: () => reading,
    });
    r.request();
    expect(fire).toHaveBeenCalledTimes(1);
    reading = true; // the leading fire started the read
    r.request();
    vi.advanceTimersByTime(3_000);
    expect(fire).toHaveBeenCalledTimes(1);
    reading = false;
    vi.advanceTimersByTime(1_000);
    expect(fire).toHaveBeenCalledTimes(2);
  });

  it("calls onIdle when a window closes with nothing folded", () => {
    const onIdle = vi.fn();
    const r = createCoalescedRefresh(vi.fn(), { windowMs: 1_000, onIdle });
    r.request();
    vi.advanceTimersByTime(1_000);
    expect(onIdle).toHaveBeenCalledTimes(1);
  });

  it("fires nothing after dispose", () => {
    const fire = vi.fn();
    const r = createCoalescedRefresh(fire, { windowMs: 1_000 });
    r.request();
    r.request();
    r.dispose();
    vi.advanceTimersByTime(10_000);
    r.request();
    expect(fire).toHaveBeenCalledTimes(1);
  });

  it("names the two windows: a light read and a pod-wide one", () => {
    expect(LIVE_REFRESH_WINDOW_MS).toBe(1_000);
    expect(POD_WIDE_REFRESH_WINDOW_MS).toBeGreaterThanOrEqual(15_000);
  });
});
