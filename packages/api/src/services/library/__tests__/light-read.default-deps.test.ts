/**
 * The light read's production deps hand the reader door the PERSON's context:
 * every space they can see (`allSpaces`), the item's own space as the lens.
 * A pod-wide kept post must reach a reader installed in a space (the door then
 * runs that verb in its own space — `url-readers.spaces.pglite.test.ts`).
 */
import { describe, expect, it, vi } from "vitest";

const calls = vi.hoisted(() => ({
  read: [] as unknown[],
  list: [] as unknown[],
  transcribe: vi.fn(),
}));

vi.mock("../../capabilities/url-readers.js", () => ({
  readUrl: async (ctx: unknown) => {
    calls.read.push(ctx);
    return { read: { status: "ok" }, offers: [] };
  },
  listReadersForUrl: async (ctx: unknown) => {
    calls.list.push(ctx);
    return [];
  },
}));

vi.mock("../../dictation/route.js", () => ({
  transcribeSpeech: calls.transcribe,
}));

import { defaultLightReadDeps } from "../light-read-deps.js";

describe("defaultLightReadDeps — the reader door context", () => {
  it("reads and lists with every space the person can see", async () => {
    const deps = defaultLightReadDeps({
      database: {} as never,
      userId: "u1",
      workspaceId: "ws-kept",
    });
    await deps.readUrl("https://www.instagram.com/p/a", { allowBilled: false });
    await deps.readers("https://www.instagram.com/p/a");
    const want = { userId: "u1", workspaceId: "ws-kept", allSpaces: true };
    expect(calls.read).toEqual([want]);
    expect(calls.list).toEqual([want]);
  });
});

describe("defaultLightReadDeps — speech", () => {
  it("goes through the pod's engine routing, a server failure retried, a refusal final", async () => {
    const deps = defaultLightReadDeps({
      database: {} as never,
      userId: "u1",
      workspaceId: null,
    });
    const clip = { content: "YQ==", mimeType: "audio/mpeg" };
    calls.transcribe.mockResolvedValueOnce({ ok: true, text: "hi" });
    expect(await deps.transcribe(clip)).toEqual({ ok: true, text: "hi" });
    // Background work: the pack lane, so it never waits ahead of a dictation.
    expect(calls.transcribe).toHaveBeenCalledWith(
      { userId: "u1", workspaceId: undefined, capability: "default" },
      clip,
      { lane: "pack" }
    );
    calls.transcribe.mockResolvedValueOnce({ ok: false, status: 503 });
    expect(await deps.transcribe(clip)).toBeNull();
    calls.transcribe.mockResolvedValueOnce({ ok: false, status: 415 });
    expect(await deps.transcribe(clip)).toEqual({ ok: false });
  });
});
