/**
 * The turn's preparation reads start TOGETHER (the gate, the enabled-models check, the person's overrides, the
 * personality, the AI service's address) and are read in the order the steps used to run. What is asserted, with
 * promises the test settles by hand (no timers):
 *  - they overlap: every read has started before ANY has answered;
 *  - when two refuse, the person gets the one that came first before (gate, then model, then overrides, then
 *    personality);
 *  - no write (the new chat, the reserved turn) happens after a refusal, nor before the reads answered;
 *  - a read that fails with nobody awaiting it is not an unhandled rejection.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { Hono } from "hono";

const spies = vi.hoisted(() => {
  process.env.DATABASE_URL ??= "postgresql://test:test@localhost:5432/test";
  return {
    gate: vi.fn(),
    models: vi.fn(),
    overrides: vi.fn(),
    personality: vi.fn(),
    intelligence: vi.fn(),
    target: vi.fn(),
    createThread: vi.fn(),
    begin: vi.fn(),
  };
});

vi.mock("../synap-ai-ceiling.js", () => ({
  synapAiGate: (...a: unknown[]) => spies.gate(...a),
}));
vi.mock("../../utils/resolve-chat-target.js", () => ({
  chatThreadTitle: (q: string) => q.slice(0, 20),
  resolveChatTarget: (...a: unknown[]) => spies.target(...a),
  createChatThread: (...a: unknown[]) => spies.createThread(...a),
}));
vi.mock("../../utils/intelligence-routing.js", () => ({
  resolveIntelligenceService: (...a: unknown[]) => spies.intelligence(...a),
}));
vi.mock("../../utils/pod-callback.js", () => ({ getPodCallback: () => ({}) }));
vi.mock("../../utils/personal-agent-user.js", () => ({
  ensurePersonalAgentUser: async () => "synap-ai",
}));
vi.mock("../personalities/personalities.js", () => ({
  resolveTurnPersonalityForDoor: (...a: unknown[]) => spies.personality(...a),
}));
vi.mock("./enabled-models.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  listEnabledModels: (...a: unknown[]) => spies.models(...a),
}));
vi.mock("@synap/database", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@synap/database")>()),
  agentOverridesForTurn: (...a: unknown[]) => spies.overrides(...a),
}));
vi.mock("./external-durable-turn.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  beginExternalDurableTurn: (...a: unknown[]) => spies.begin(...a),
  safeFinishExternalTurn: vi.fn(async () => undefined),
}));

const { handleChatStream } = await import("./stream-chat-request.js");

/** A promise the test settles itself. */
function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const tick = () => new Promise<void>((r) => setImmediate(r));

function post(
  body: Record<string, unknown> = {},
  opts: { appTurn?: boolean } = { appTurn: true }
) {
  const app = new Hono();
  app.post("/chat/stream", (c) =>
    handleChatStream(c, { userId: "person", ...opts })
  );
  return app.request("https://pod.test/chat/stream", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ query: "hello", ...body }),
  });
}

type Reads = ReturnType<typeof arm>;
/** Every read answers when the test says so. */
function arm() {
  const d = {
    gate: deferred<unknown>(),
    models: deferred<Array<{ id: string }>>(),
    overrides: deferred<unknown>(),
    personality: deferred<unknown>(),
    intelligence: deferred<unknown>(),
  };
  spies.gate.mockReturnValue(d.gate.promise);
  spies.models.mockReturnValue(d.models.promise);
  spies.overrides.mockReturnValue(d.overrides.promise);
  spies.personality.mockReturnValue(d.personality.promise);
  spies.intelligence.mockReturnValue(d.intelligence.promise);
  return d;
}
const answerAll = (d: Reads) => {
  d.gate.resolve({ open: true });
  d.models.resolve([{ id: "m1" }]);
  d.overrides.resolve({});
  d.personality.resolve({ ok: true, personality: null });
  d.intelligence.resolve({ endpoint: "https://is.test", serviceApiKey: "k" });
};

beforeEach(() => {
  for (const spy of Object.values(spies)) spy.mockReset();
  spies.target.mockResolvedValue({
    ok: true,
    workspaceId: "ws",
    channelId: "ch",
    create: true,
  });
  spies.createThread.mockResolvedValue(true);
  spies.begin.mockRejectedValue(new Error("reserve reached"));
});

describe("the turn's preparation reads", () => {
  it("overlap: all five have started before any has answered", async () => {
    const d = arm();
    const res = post({ model: "m1" });
    await tick();
    expect(spies.gate).toHaveBeenCalledTimes(1);
    expect(spies.models).toHaveBeenCalledTimes(1);
    expect(spies.overrides).toHaveBeenCalledTimes(1);
    expect(spies.personality).toHaveBeenCalledTimes(1);
    expect(spies.intelligence).toHaveBeenCalledTimes(1);
    // ... and nothing is written while they are out.
    expect(spies.createThread).not.toHaveBeenCalled();
    expect(spies.begin).not.toHaveBeenCalled();
    answerAll(d);
    await res;
    expect(spies.createThread).toHaveBeenCalledTimes(1);
    expect(spies.begin).toHaveBeenCalledTimes(1);
  });

  it("the writes wait for the slowest of the four refusal reads, whatever order they answer in; the AI-service lookup is awaited after the turn is reserved", async () => {
    const d = arm();
    const res = post();
    await tick();
    d.personality.resolve({ ok: true, personality: null });
    d.overrides.resolve({});
    await tick();
    expect(spies.createThread).not.toHaveBeenCalled(); // the gate is still out
    d.gate.resolve({ open: true });
    await res;
    expect(spies.createThread).toHaveBeenCalledTimes(1);
    expect(spies.begin).toHaveBeenCalledTimes(1);
    // the lookup never answered, and the turn was still reserved: it is not on the way to the writes
    expect(spies.intelligence).toHaveBeenCalledTimes(1);
  });

  it("two refusals: the gate's comes first, as before", async () => {
    const d = arm();
    const res = post({ model: "m1" });
    await tick();
    d.personality.resolve({ ok: false, status: 400, error: "bad personality" });
    d.models.resolve([]); // would be a 400
    d.overrides.resolve(undefined); // would be a 503
    d.gate.resolve({ open: false, status: 409, body: { error: "Connect AI" } });
    const out = await res;
    expect(out.status).toBe(409);
    expect(await out.json()).toEqual({ error: "Connect AI" });
    expect(spies.createThread).not.toHaveBeenCalled();
    expect(spies.begin).not.toHaveBeenCalled();
  });

  it("two refusals: the model's comes before the overrides' and the personality's", async () => {
    const d = arm();
    const res = post({ model: "m1" });
    await tick();
    d.gate.resolve({ open: true });
    d.personality.resolve({ ok: false, status: 400, error: "bad personality" });
    d.overrides.resolve(undefined);
    d.models.resolve([]);
    const out = await res;
    expect(out.status).toBe(400);
    expect((await out.json()).error).toMatch(/not enabled/);
    expect(spies.begin).not.toHaveBeenCalled();
  });

  it("two refusals: the overrides' (model chosen) come before the personality's", async () => {
    const d = arm();
    const res = post({ model: "m1" });
    await tick();
    d.gate.resolve({ open: true });
    d.models.resolve([{ id: "m1" }]);
    d.personality.resolve({ ok: false, status: 400, error: "bad personality" });
    d.overrides.resolve(undefined);
    const out = await res;
    expect(out.status).toBe(503);
    expect((await out.json()).error).toMatch(/agent's settings/);
    expect(spies.createThread).not.toHaveBeenCalled();
    expect(spies.begin).not.toHaveBeenCalled();
  });

  it("a personality refusal leaves no new chat and no turn", async () => {
    const d = arm();
    const res = post();
    await tick();
    d.gate.resolve({ open: true });
    d.overrides.resolve({});
    d.personality.resolve({ ok: false, status: 400, error: "bad personality" });
    const out = await res;
    expect(out.status).toBe(400);
    expect(spies.createThread).not.toHaveBeenCalled();
    expect(spies.begin).not.toHaveBeenCalled();
  });

  it("no model chosen: the model check never runs, a failed overrides read does not refuse", async () => {
    const d = arm();
    const res = post();
    await tick();
    expect(spies.models).not.toHaveBeenCalled();
    d.gate.resolve({ open: true });
    d.overrides.resolve(undefined);
    d.personality.resolve({ ok: true, personality: null });
    d.intelligence.resolve({ endpoint: "https://is.test", serviceApiKey: "k" });
    await res;
    expect(spies.begin).toHaveBeenCalledTimes(1);
  });

  it("a refused target starts none of them", async () => {
    arm();
    spies.target.mockResolvedValue({
      ok: false,
      reason: "channel_not_found",
      status: 404,
      error: "Channel not found",
    });
    const out = await post();
    expect(out.status).toBe(404);
    for (const spy of [
      spies.gate,
      spies.models,
      spies.overrides,
      spies.personality,
      spies.intelligence,
    ]) {
      expect(spy).not.toHaveBeenCalled();
    }
  });

  it("an AI-service lookup that fails while an earlier refusal wins is not an unhandled rejection", async () => {
    const unhandled = vi.fn();
    process.on("unhandledRejection", unhandled);
    try {
      const d = arm();
      const res = post();
      await tick();
      d.intelligence.reject(new Error("no service"));
      d.gate.resolve({
        open: false,
        status: 409,
        body: { error: "Connect AI" },
      });
      expect((await res).status).toBe(409);
      await tick();
      await tick();
      expect(unhandled).not.toHaveBeenCalled();
    } finally {
      process.off("unhandledRejection", unhandled);
    }
  });

  it("a gate that throws still throws (as before), with the other reads left to settle quietly", async () => {
    const d = arm();
    const res = post({ model: "m1" });
    await tick();
    d.models.reject(new Error("late"));
    d.gate.reject(new Error("gate broke"));
    const out = await res;
    expect(out.status).toBe(500);
    expect(spies.begin).not.toHaveBeenCalled();
  });
});
