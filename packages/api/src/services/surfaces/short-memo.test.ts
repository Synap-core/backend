/**
 * `shortMemo`: the frame read door's few-seconds memo of a caller's project
 * spaces. Rows, each ruling out a wrong outcome:
 *  - asked again inside the window: one read (rules out "every op of a map
 *    re-reads the project's spaces");
 *  - asked at once: one read shared (rules out "a burst races N reads");
 *  - asked after the window: read again (rules out "a revoked membership is
 *    kept for good");
 *  - a failed read is not kept (rules out "one failure answers every later
 *    ask");
 *  - another key reads on its own, and past `max` the oldest is dropped.
 */
import { describe, expect, it } from "vitest";
import { shortMemo } from "./short-memo.js";

function counter<T>(value: T) {
  let calls = 0;
  return {
    read: async () => {
      calls += 1;
      return value;
    },
    get calls() {
      return calls;
    },
  };
}

describe("shortMemo", () => {
  it("answers the same key from one read inside the window, and reads again after it", async () => {
    let t = 1_000;
    const memo = shortMemo<string[]>(5_000, 10, () => t);
    const c = counter(["w1"]);
    expect(await memo.get("k", c.read)).toEqual(["w1"]);
    t += 4_999;
    expect(await memo.get("k", c.read)).toEqual(["w1"]);
    expect(c.calls).toBe(1);
    t += 1;
    await memo.get("k", c.read);
    expect(c.calls).toBe(2);
  });

  it("shares one read between asks made at once", async () => {
    const memo = shortMemo<number>(5_000, 10);
    const c = counter(7);
    const all = await Promise.all([1, 2, 3].map(() => memo.get("k", c.read)));
    expect(all).toEqual([7, 7, 7]);
    expect(c.calls).toBe(1);
  });

  it("does not keep a failed read", async () => {
    const memo = shortMemo<number>(5_000, 10);
    await expect(
      memo.get("k", () => Promise.reject(new Error("db down")))
    ).rejects.toThrow("db down");
    const c = counter(1);
    expect(await memo.get("k", c.read)).toBe(1);
    expect(c.calls).toBe(1);
  });

  it("reads each key on its own, and drops the oldest past max", async () => {
    const memo = shortMemo<string>(5_000, 2);
    const a = counter("a");
    const b = counter("b");
    const c = counter("c");
    await memo.get("a", a.read);
    await memo.get("b", b.read);
    expect(b.calls).toBe(1);
    await memo.get("c", c.read);
    await memo.get("a", a.read);
    expect(a.calls).toBe(2);
    await memo.get("c", c.read);
    expect(c.calls).toBe(1);
  });
});
