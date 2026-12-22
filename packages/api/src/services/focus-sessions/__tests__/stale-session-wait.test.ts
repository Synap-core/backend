/**
 * The reconciler's `stale_session` effect: off writes nothing, shadow records
 * and writes nothing, on goes through the one stale door. Each case rules a
 * wrong rule out (a stale call in off or shadow fails it).
 */
import { describe, expect, it, vi } from "vitest";

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const chain = {
    from: () => chain,
    where: () => chain,
    limit: async () => [{ id: "s1" }],
  };
  return { ...actual, db: { select: () => chain } };
});

import { makeStaleSessionWaitEffect } from "../stale-session-wait.js";

const input = {
  wait: { id: "w1" },
  target: { subjectType: "focus_session", subjectId: "s1" },
  now: new Date(),
} as never;

describe("stale_session", () => {
  it("off: nothing is marked, judged again later", async () => {
    const stale = vi.fn();
    const e = makeStaleSessionWaitEffect({ modeOf: () => "off", stale });
    await expect(e.run(input)).resolves.toMatchObject({ status: "again" });
    expect(stale).not.toHaveBeenCalled();
  });
  it("shadow: records, marks nothing", async () => {
    const stale = vi.fn();
    const e = makeStaleSessionWaitEffect({ modeOf: () => "shadow", stale });
    await expect(e.run(input)).resolves.toEqual({
      status: "applied",
      outcomeCode: "shadow_would_stale",
    });
    expect(stale).not.toHaveBeenCalled();
  });
  it("on: the one door marks it; a session no longer stopped is lost", async () => {
    const stale = vi.fn().mockResolvedValueOnce({ sessionId: "s1" });
    const e = makeStaleSessionWaitEffect({ modeOf: () => "on", stale });
    await expect(e.run(input)).resolves.toEqual({ status: "applied" });
    stale.mockResolvedValueOnce(null);
    await expect(e.run(input)).resolves.toEqual({
      status: "lost",
      outcomeCode: "not_stopped",
    });
    expect(stale).toHaveBeenCalledTimes(2);
  });
  it("a Wait on anything but a session is lost", async () => {
    const e = makeStaleSessionWaitEffect({
      modeOf: () => "on",
      stale: vi.fn(),
    });
    await expect(
      e.run({
        ...(input as object),
        target: { subjectType: "entity", subjectId: "x" },
      } as never)
    ).resolves.toMatchObject({ outcomeCode: "not_a_session" });
  });
});
