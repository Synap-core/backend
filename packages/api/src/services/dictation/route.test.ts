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
  vi.stubEnv("SYNAP_TRANSCRIPTION_ENGINE", "1");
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
  vi.stubEnv("SYNAP_TRANSCRIPTION_ENGINE", "");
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

  it("a URL without the switch is off too", async () => {
    vi.stubEnv("TRANSCRIPTION_URL", "http://speech.test");
    await run();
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

it("settings that cannot be read throw: never sent to the cloud on a guess", async () => {
  h.settings.mockRejectedValue(new Error("db down"));
  await expect(run()).rejects.toThrow("db down");
  expect(h.cloud).not.toHaveBeenCalled();
});
