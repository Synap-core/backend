/**
 * A pod that starts with no owner seeds what needs one as soon as it has one,
 * with no restart, and once.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { seedOnceOwned } from "./seed-once-owned.js";

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe("seedOnceOwned", () => {
  it("seeds within seconds of the owner, then never looks again", async () => {
    let owner: string | null = null;
    const look = vi.fn(async () => owner);
    const seed = vi.fn(async () => true);
    seedOnceOwned({ owner: look, seed });

    await vi.advanceTimersByTimeAsync(60_000);
    expect(look.mock.calls.length).toBeGreaterThan(5);
    expect(seed).not.toHaveBeenCalled();

    owner = "person";
    await vi.advanceTimersByTimeAsync(5_000);
    expect(seed).toHaveBeenCalledTimes(1);

    const looks = look.mock.calls.length;
    await vi.advanceTimersByTimeAsync(3_600_000);
    expect(seed).toHaveBeenCalledTimes(1);
    expect(look).toHaveBeenCalledTimes(looks);
  });

  it("tries again after a failure, less and less often", async () => {
    const seed = vi
      .fn<() => Promise<boolean>>()
      .mockResolvedValueOnce(false)
      .mockRejectedValueOnce(new Error("no connection"))
      .mockResolvedValue(true);
    seedOnceOwned({ owner: async () => "person", seed });
    await vi.advanceTimersByTimeAsync(4_000);
    expect(seed).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(600_000);
    expect(seed).toHaveBeenCalledTimes(3);
  });
});
