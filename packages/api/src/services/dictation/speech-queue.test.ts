/**
 * The line in front of the pod's speech engine (`speech-queue.ts`): lanes,
 * order, bounds, and the slot's release. Pure: a fresh queue per test, fake
 * timers, jobs held open by hand.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createSpeechQueue,
  podSpeechQueue,
  SPEECH_CALLER_DEPTH,
  SPEECH_QUEUE_DEPTH,
  SPEECH_WAIT_MS,
} from "./speech-queue.js";

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

/** A job that ends when `end()` is called, and records when it started. */
function held(log: string[], name: string) {
  let end!: (v?: string) => void;
  const gate = new Promise<string>((r) => (end = (v = name) => r(v)));
  return {
    job: async () => {
      log.push(name);
      return gate;
    },
    end,
  };
}
const flush = () => vi.advanceTimersByTimeAsync(0);

describe("the line", () => {
  it("runs a job at once when the engine is free", async () => {
    const q = createSpeechQueue();
    expect(await q.run("instant", async () => 7)).toEqual({
      ran: true,
      value: 7,
    });
    expect(q.snapshot()).toEqual({ running: false, instant: 0, pack: 0 });
  });

  it("one at a time, and an instant jumps ahead of waiting packs", async () => {
    const q = createSpeechQueue();
    const log: string[] = [];
    const first = held(log, "pack1");
    const p1 = q.run("pack", first.job);
    const second = held(log, "pack2");
    const p2 = q.run("pack", second.job);
    const dictation = held(log, "dictation");
    const d = q.run("instant", dictation.job);
    await flush();
    expect(log).toEqual(["pack1"]); // the running one is not interrupted
    first.end();
    await flush();
    expect(log).toEqual(["pack1", "dictation"]);
    dictation.end();
    await flush();
    second.end();
    await Promise.all([p1, p2, d]);
    expect(log).toEqual(["pack1", "dictation", "pack2"]);
  });

  it("equals keep first-in-first-out", async () => {
    const q = createSpeechQueue();
    const log: string[] = [];
    const jobs = ["a", "b", "c", "d"].map((n) => held(log, n));
    const done = jobs.map((j) => q.run("pack", j.job));
    for (const j of jobs) {
      await flush();
      j.end();
    }
    await Promise.all(done);
    expect(log).toEqual(["a", "b", "c", "d"]);
  });

  it("a failed job releases the slot", async () => {
    const q = createSpeechQueue();
    const bad = q.run("instant", async () => {
      throw new Error("boom");
    });
    const after = q.run("instant", async () => "ok");
    await expect(bad).rejects.toThrow("boom");
    expect(await after).toEqual({ ran: true, value: "ok" });
    expect(q.snapshot().running).toBe(false);
  });
});

describe("the bounds", () => {
  it("a waiting instant ends as busy after its bound; the running job is untouched", async () => {
    const q = createSpeechQueue();
    const log: string[] = [];
    const running = held(log, "running");
    const p = q.run("pack", running.job);
    const waiter = q.run("instant", async () => "never");
    await vi.advanceTimersByTimeAsync(SPEECH_WAIT_MS.instant);
    expect(await waiter).toEqual({ ran: false });
    expect(q.snapshot().instant).toBe(0);
    running.end();
    expect(await p).toEqual({ ran: true, value: "running" });
  });

  it("a pack waits far longer than an instant", async () => {
    const q = createSpeechQueue();
    const running = held([], "r");
    const p = q.run("instant", running.job);
    const waiter = q.run("pack", async () => "late");
    await vi.advanceTimersByTimeAsync(SPEECH_WAIT_MS.instant + 1_000);
    expect(q.snapshot().pack).toBe(1);
    await vi.advanceTimersByTimeAsync(SPEECH_WAIT_MS.pack);
    expect(await waiter).toEqual({ ran: false });
    running.end();
    await p;
  });

  it("beyond the lane's depth, it is turned away at once", async () => {
    const q = createSpeechQueue();
    const running = held([], "r");
    const p = q.run("instant", running.job);
    const queued = Array.from({ length: SPEECH_QUEUE_DEPTH.instant }, () =>
      q.run("instant", async () => "x")
    );
    expect(await q.run("instant", async () => "over")).toEqual({ ran: false });
    // A full instant lane does not shut a pack out, nor the reverse.
    const pack = q.run("pack", async () => "pack");
    running.end();
    await p;
    expect((await Promise.all(queued)).every((r) => r.ran)).toBe(true);
    expect(await pack).toEqual({ ran: true, value: "pack" });
  });

  it("a caller that names itself holds only its share of a lane; others still join", async () => {
    const q = createSpeechQueue();
    const running = held([], "r");
    const p = q.run("pack", running.job);
    const mine = Array.from({ length: SPEECH_CALLER_DEPTH.pack }, () =>
      q.run("pack", async () => "mine", { caller: "person-a" })
    );
    expect(
      await q.run("pack", async () => "over", { caller: "person-a" })
    ).toEqual({ ran: false });
    // Another person, and the pod's own work (no caller), still wait in line.
    const theirs = q.run("pack", async () => "theirs", { caller: "person-b" });
    const pods = q.run("pack", async () => "pod");
    expect(q.snapshot().pack).toBe(SPEECH_CALLER_DEPTH.pack + 2);
    running.end();
    await p;
    expect((await Promise.all(mine)).every((r) => r.ran)).toBe(true);
    expect(await theirs).toEqual({ ran: true, value: "theirs" });
    expect(await pods).toEqual({ ran: true, value: "pod" });
  });

  it("a cancelled wait leaves the line and does not take the slot", async () => {
    const q = createSpeechQueue();
    const running = held([], "r");
    const p = q.run("instant", running.job);
    const cancel = new AbortController();
    const waiter = q.run("instant", async () => "x", {
      signal: cancel.signal,
    });
    cancel.abort(new Error("cancelled"));
    await expect(waiter).rejects.toThrow("cancelled");
    expect(q.snapshot().instant).toBe(0);
    running.end();
    await p;
    expect(q.snapshot().running).toBe(false);
  });
});

it("the process's line exists and starts empty", () => {
  expect(podSpeechQueue.snapshot()).toEqual({
    running: false,
    instant: 0,
    pack: 0,
  });
});
