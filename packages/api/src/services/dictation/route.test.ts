/**
 * Which engine writes down a clip, and what happens when one fails
 * (`transcribeSpeech`): the pod's order, the cloud switch, the fallback, and
 * the engine named in the answer.
 *
 * The derivation and the pod engine's client are the REAL ones, over a
 * stubbed `fetch`; the stored settings and the AI service are stood in. So
 * the pod engine's HTTP contract is pinned as the client reads it.
 *
 * NOT covered: a real speech engine, or the AI service's own answers
 * (`routers/media-transcribe.test.ts`).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  settings: vi.fn(),
  status: vi.fn(),
  cloud: vi.fn(),
}));
vi.mock("./settings.js", () => ({
  readTranscriptionSettingsState: h.settings,
}));
vi.mock("../../utils/intelligence-routing.js", () => ({
  resolveIntelligenceService: async () => ({
    client: { transcriptionStatus: h.status, transcribe: h.cloud },
  }),
}));

import { transcribeSpeech } from "./route.js";
import { SPEECH_WAIT_MS } from "./speech-queue.js";

const POD = "service:transcription";
const CLIP = {
  content: Buffer.from("opus").toString("base64"),
  mimeType: "audio/webm",
  language: "fr",
};
const fetchMock = vi.fn();
const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status });

/** The pod's engine: its health, then its answer to a clip. */
function podEngine(
  transcribe: () => Response | Promise<Response>,
  health: () => Response = () => json(200, { ok: true, model: "small" })
) {
  vi.stubEnv("TRANSCRIPTION_URL", "http://speech.test/");
  fetchMock.mockImplementation(async (url: string) =>
    url === "http://speech.test/health" ? health() : transcribe()
  );
}
const heard = () =>
  json(200, {
    text: "bonjour",
    language: "fr",
    durationMs: 900,
    model: "small",
  });
const clipsToPod = () =>
  fetchMock.mock.calls.filter(([url]) => String(url).endsWith("/transcribe"));
const settings = (order: string[], allowCloud = true) =>
  h.settings.mockResolvedValue({ order, allowCloud });
const run = (options?: { signal?: AbortSignal }) =>
  transcribeSpeech({ userId: "u1" }, CLIP, options);

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  vi.stubEnv("TRANSCRIPTION_URL", "");
  settings([]);
  h.status.mockResolvedValue({ available: true, model: "w", provider: "groq" });
  h.cloud.mockResolvedValue({
    ok: true,
    text: "hello",
    model: "w",
    provider: "groq",
  });
});
afterEach(() => {
  vi.resetAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("the pod's engine off", () => {
  it("the cloud writes it down, and nothing else is asked", async () => {
    expect(await run()).toMatchObject({
      text: "hello",
      engineId: "provider:groq",
    });
    expect(h.status).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("cloud off: refused by name, the AI service never called", async () => {
    settings([], false);
    expect(await run()).toMatchObject({ ok: false, code: "cloud_off" });
    expect(h.cloud).not.toHaveBeenCalled();
  });
});

describe("the order", () => {
  it("no order: the pod's engine first, sent as the contract says", async () => {
    podEngine(heard);
    expect(await run()).toEqual({
      ok: true,
      text: "bonjour",
      language: "fr",
      durationMs: 900,
      model: "small",
      provider: null,
      engineId: POD,
    });
    expect(h.cloud).not.toHaveBeenCalled();
    const [url, init] = clipsToPod()[0]!;
    expect(url).toBe("http://speech.test/transcribe");
    const form = init.body as FormData;
    const file = form.get("file") as File;
    expect(file.type).toBe("audio/webm");
    expect(await file.text()).toBe("opus");
    expect(form.get("language")).toBe("fr");
    expect(form.get("mode")).toBe("fast"); // the default lane is instant
  });

  it("the pack lane asks for the accurate mode, the instant lane for the fast one", async () => {
    podEngine(heard);
    await transcribeSpeech({ userId: "u1" }, CLIP, { lane: "pack" });
    await transcribeSpeech({ userId: "u1" }, CLIP, { lane: "instant" });
    const modes = clipsToPod().map(([, init]) =>
      (init.body as FormData).get("mode")
    );
    expect(modes).toEqual(["best", "fast"]);
  });

  it("an engine answer with mode and timingsMs still parses, and they are not handed on", async () => {
    podEngine(() =>
      json(200, {
        text: "bonjour",
        language: "fr",
        durationMs: 900,
        model: "small",
        mode: "fast",
        timingsMs: { decode: 10, voice: 20, language: 30, transcribe: 40 },
      })
    );
    const outcome = await run();
    expect(outcome).toMatchObject({ ok: true, text: "bonjour", engineId: POD });
    expect(outcome).not.toHaveProperty("timingsMs");
    expect(outcome).not.toHaveProperty("mode");
  });

  it("the cloud ahead of it: the cloud first, the pod's engine when it fails", async () => {
    podEngine(heard);
    settings(["provider:groq", POD]);
    expect(await run()).toMatchObject({ engineId: "provider:groq" });
    expect(clipsToPod()).toHaveLength(0);

    h.cloud.mockRejectedValueOnce(new Error("ECONNREFUSED"));
    expect(await run()).toMatchObject({ text: "bonjour", engineId: POD });
  });

  it("the AI service down: the pod's engine serves, wherever it is in the order", async () => {
    podEngine(heard);
    settings(["provider:groq", POD]);
    h.status.mockRejectedValue(new Error("ECONNREFUSED"));
    expect(await run()).toMatchObject({ engineId: POD });
    expect(h.cloud).not.toHaveBeenCalled();
  });
});

describe("the pod's engine failing", () => {
  it.each([
    ["not healthy", heard, () => json(500, {})],
    ["refusing the clip", () => json(500, {}), undefined],
    ["busy", () => json(503, { code: "busy" }), undefined],
    [
      "gone mid-call",
      () => Promise.reject(new TypeError("fetch failed")),
      undefined,
    ],
    ["answering no text", () => json(200, { nope: 1 }), undefined],
  ])("%s: the cloud takes the clip and is named", async (_, clip, health) => {
    podEngine(clip, health);
    expect(await run()).toMatchObject({
      text: "hello",
      engineId: "provider:groq",
    });
  });

  it.each([
    ["down", heard, () => json(500, {}), "engine_down"],
    ["busy", () => json(503, { code: "busy" }), undefined, "engine_busy"],
    [
      "unable to decode",
      () => json(415, {}),
      undefined,
      "unsupported_audio_type",
    ],
  ])(
    "%s with cloud off: says why, the AI service never called",
    async (_, clip, health, code) => {
      podEngine(clip, health);
      settings([], false);
      expect(await run()).toMatchObject({ ok: false, code });
      expect(h.status).not.toHaveBeenCalled();
      expect(h.cloud).not.toHaveBeenCalled();
    }
  );

  it("every engine failing: the preferred one's reason", async () => {
    podEngine(() => json(503, { code: "busy" }));
    h.cloud.mockResolvedValue({
      ok: false,
      status: 429,
      code: "llm_budget_exceeded",
      error: "x",
    });
    expect(await run()).toMatchObject({ ok: false, code: "engine_busy" });
  });

  it("a cancelled clip is not handed to the cloud", async () => {
    const cancel = new AbortController();
    podEngine(() => {
      cancel.abort();
      throw new DOMException("aborted", "AbortError");
    });
    await expect(run({ signal: cancel.signal })).rejects.toThrow();
    expect(h.cloud).not.toHaveBeenCalled();
  });
});

describe("the line in front of the pod's engine", () => {
  /** An engine whose clip answers are held open until released, in order. */
  function slowEngine() {
    const release: Array<() => void> = [];
    podEngine(
      () => new Promise<Response>((r) => release.push(() => r(heard())))
    );
    return release;
  }
  const settle = () => new Promise((r) => setTimeout(r, 0));

  it("a second dictation waits for the first instead of failing as busy", async () => {
    const release = slowEngine();
    const a = run();
    await vi.waitFor(() => expect(clipsToPod()).toHaveLength(1));
    const b = run();
    await settle();
    expect(clipsToPod()).toHaveLength(1); // one at a time: b is in line
    release[0]!();
    expect(await a).toMatchObject({ engineId: POD });
    await vi.waitFor(() => expect(clipsToPod()).toHaveLength(2));
    release[1]!();
    expect(await b).toMatchObject({ engineId: POD });
    expect(h.cloud).not.toHaveBeenCalled();
  });

  it("the default lane is instant: a dictation passes a waiting pack", async () => {
    const release = slowEngine();
    const running = transcribeSpeech({ userId: "u1" }, CLIP, { lane: "pack" });
    await vi.waitFor(() => expect(clipsToPod()).toHaveLength(1));
    const done: string[] = [];
    const pack = transcribeSpeech({ userId: "u1" }, CLIP, {
      lane: "pack",
    }).then(() => done.push("pack"));
    await settle();
    const dictation = run().then(() => done.push("dictation"));
    await settle();
    release[0]!();
    await running;
    await vi.waitFor(() => expect(clipsToPod()).toHaveLength(2));
    release[1]!();
    await dictation;
    await vi.waitFor(() => expect(clipsToPod()).toHaveLength(3));
    release[2]!();
    await pack;
    expect(done).toEqual(["dictation", "pack"]);
  });

  it("a clip that waits past its bound answers busy, and falls back as before", async () => {
    const release = slowEngine();
    const first = run();
    await vi.waitFor(() => expect(clipsToPod()).toHaveLength(1));
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      settings([], false);
      const waiting = run();
      await vi.advanceTimersByTimeAsync(SPEECH_WAIT_MS.instant);
      expect(await waiting).toMatchObject({ ok: false, code: "engine_busy" });
      settings([]); // cloud allowed: the cloud takes it
      const viaCloud = run();
      await vi.advanceTimersByTimeAsync(SPEECH_WAIT_MS.instant);
      expect(await viaCloud).toMatchObject({ engineId: "provider:groq" });
    } finally {
      vi.useRealTimers();
      release[0]!(); // the running clip ends: the slot is free for the next test
      await first;
    }
  });
});

it("settings that cannot be read throw: never sent to the cloud on a guess", async () => {
  h.settings.mockRejectedValue(new Error("db down"));
  await expect(run()).rejects.toThrow("db down");
  expect(h.cloud).not.toHaveBeenCalled();
});
