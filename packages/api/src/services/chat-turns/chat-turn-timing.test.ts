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

const { createTurnTimer } = await import("./chat-turn-timing.js");

beforeEach(() => {
  lines.length = 0;
});

describe("the chat turn timing line", () => {
  it("counts marks from the request and each step on its own, in one line", async () => {
    let t = 1_000;
    const timer = createTurnTimer({ appTurn: true }, () => t);
    timer.identify({ channelId: "chan", turnId: "turn" });
    await timer.step("gate", async () => {
      t += 30;
    });
    await timer.step("overrides", async () => {
      t += 20;
    });
    timer.mark("is_called");
    t += 400;
    timer.mark("first_token");
    t += 100;
    timer.finish("completed", 200);
    timer.finish("completed", 200); // written once

    expect(lines).toHaveLength(1);
    const [fields, message] = lines[0]!;
    expect(message).toBe("chat turn timing");
    expect(fields).toMatchObject({
      channelId: "chan",
      turnId: "turn",
      appTurn: true,
      outcome: "completed",
      status: 200,
      stepMs: { gate: 30, overrides: 20 },
      msSinceRequest: {
        request_received: 0,
        is_called: 50,
        first_token: 450,
        ended: 550,
      },
    });
  });

  it("times a step that throws and lets the error through", async () => {
    let t = 0;
    const timer = createTurnTimer({ appTurn: false }, () => t);
    await expect(
      timer.step("gate", async () => {
        t += 7;
        throw new Error("boom");
      })
    ).rejects.toThrow("boom");
    timer.finish("threw", null);
    expect(lines[0]![0]).toMatchObject({ stepMs: { gate: 7 }, status: null });
  });

  it("carries codes and milliseconds only", () => {
    const timer = createTurnTimer({ appTurn: false });
    timer.finish("refused", 403);
    expect(Object.keys(lines[0]![0]).sort()).toEqual(
      ["appTurn", "msSinceRequest", "outcome", "status", "stepMs"].sort()
    );
  });
});
