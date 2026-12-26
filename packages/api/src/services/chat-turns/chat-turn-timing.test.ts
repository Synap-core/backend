import { beforeEach, describe, expect, it, vi } from "vitest";

const lines = vi.hoisted(() => [] as Array<[Record<string, unknown>, string]>);
vi.mock("@synap-core/core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@synap-core/core")>()),
  createLogger: () => ({
    info: (o: Record<string, unknown>, m: string) => lines.push([o, m]),
    warn: () => undefined,
    error: () => undefined,
  }),
}));

const { createTurnTimer, currentTurnTimer, runWithTurnTimer } =
  await import("./chat-turn-timing.js");

beforeEach(() => {
  lines.length = 0;
});

describe("the chat turn timing line", () => {
  it("counts marks from the handler's start, in one line written once", () => {
    let t = 1_000;
    const timer = createTurnTimer({ appTurn: true }, 1_000, () => t);
    timer.identify({ channelId: "chan", turnId: "turn" });
    t += 30;
    timer.mark("checks_done");
    t += 20;
    timer.mark("start_frame");
    t += 400;
    timer.mark("first_word");
    t += 50;
    timer.markLast("last_word");
    t += 50;
    timer.markLast("last_word");
    t += 100;
    timer.mark("first_word"); // a mark is kept the first time
    timer.finish("completed");
    timer.finish("failed"); // written once

    expect(lines).toHaveLength(1);
    const [fields, message] = lines[0]!;
    expect(message).toBe("chat turn timing");
    expect(fields).toEqual({
      channelId: "chan",
      turnId: "turn",
      door: "app",
      outcome: "completed",
      ms: {
        request_received: 0,
        checks_done: 30,
        start_frame: 50,
        first_word: 450,
        last_word: 550,
        stored: 650,
      },
    });
  });

  it("names the person's door, and leaves out marks the turn never reached", () => {
    const timer = createTurnTimer({ appTurn: false }, 0, () => 12);
    timer.finish("replayed");
    expect(lines[0]![0]).toEqual({
      door: "person",
      outcome: "replayed",
      ms: { request_received: 0, stored: 12 },
    });
  });

  it("carries codes, ids and milliseconds only", () => {
    const timer = createTurnTimer({ appTurn: true });
    timer.identify({ channelId: "c", turnId: "t" });
    timer.mark("start_frame");
    timer.finish("completed");
    expect(Object.keys(lines[0]![0]).sort()).toEqual(
      ["channelId", "door", "ms", "outcome", "turnId"].sort()
    );
  });

  it("is found from code below the door, and only there", async () => {
    const timer = createTurnTimer({ appTurn: true });
    expect(currentTurnTimer()).toBeUndefined();
    await runWithTurnTimer(timer, async () => {
      await Promise.resolve();
      expect(currentTurnTimer()).toBe(timer);
    });
    expect(currentTurnTimer()).toBeUndefined();
  });
});
