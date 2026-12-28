/**
 * `/api/media/transcribe` — the pod's dictation door.
 *
 * Driven through the REAL Hono app and the REAL `IntelligenceHubClient`
 * (`transcribe` / `transcriptionStatus`); only session auth, the IS resolver's
 * DB ladder and the network (`fetch` to the IS) are stood in. So these assert
 * what the IS is SENT over Hub Protocol and what the client GETS back. The
 * pod's own engine is the REAL client over the same stubbed `fetch`; which
 * engine takes a clip when one fails is `services/dictation/route.test.ts`.
 *
 * Does NOT see: the IS side of `/api/transcribe` (tested in
 * synap-intelligence-service `transcription.test.ts`) or a live provider.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@synap/auth", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  authMiddleware: async (
    c: {
      req: { header: (k: string) => string | undefined };
      set: (k: string, v: unknown) => void;
      json: (b: unknown, s: number) => Response;
    },
    next: () => Promise<void>
  ) => {
    const userId = c.req.header("x-test-user");
    if (!userId) return c.json({ error: "Unauthorized" }, 401);
    c.set("userId", userId);
    c.set("authenticated", true);
    return next();
  },
}));

vi.mock("../access/guest-containment.js", () => ({
  refuseGuestSession: async (_c: unknown, next: () => Promise<void>) => next(),
}));

vi.mock("@synap/intelligence-client", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@synap/intelligence-client")>();
  return {
    ...actual,
    resolveIntelligenceService: vi.fn(async () => ({
      serviceId: "default",
      endpoint: "http://is.test",
      serviceApiKey: "is-key",
      client: new actual.IntelligenceHubClient("http://is.test", "is-key"),
    })),
  };
});

// The engines' DB reads are stood in; their derivation is the real one.
const sourcesMock = vi.hoisted(() => vi.fn());
vi.mock("../services/dictation/engines.js", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("../services/dictation/engines.js")
  >()),
  readDictationSources: sourcesMock,
}));

// The POST's read of the order and the switch.
const settingsMock = vi.hoisted(() => vi.fn());
vi.mock("../services/dictation/settings.js", () => ({
  readTranscriptionSettingsState: settingsMock,
}));

import {
  mediaTranscribeApp,
  MAX_TRANSCRIBE_BYTES,
} from "./media-transcribe.js";
import type { DictationSources } from "../services/dictation/engines.js";
import {
  podSpeechQueue,
  SPEECH_CALLER_DEPTH,
} from "../services/dictation/speech-queue.js";

const NO_SOURCES: DictationSources = {
  providers: [],
  settings: { order: [], allowCloud: true },
};

const fetchMock = vi.fn();

function isAnswer(status: number, body: unknown) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function postAudio(
  bytes: Uint8Array<ArrayBuffer>,
  type = "audio/webm",
  extra: Record<string, string> = {}
) {
  const form = new FormData();
  form.append("file", new File([bytes], "clip.webm", { type }));
  for (const [k, v] of Object.entries(extra)) form.append(k, v);
  return mediaTranscribeApp.request("/transcribe", {
    method: "POST",
    headers: { "x-test-user": "user-1" },
    body: form,
  });
}

/** Turn the pod's own engine on; anything not its URL is the IS. */
function podEngineOn(answers: {
  health: () => Response;
  transcribe?: () => Response;
  is?: () => Response;
}) {
  vi.stubEnv("TRANSCRIPTION_URL", "http://speech.test");
  fetchMock.mockImplementation(async (url: string) => {
    const answer =
      url === "http://speech.test/health"
        ? answers.health
        : url === "http://speech.test/transcribe"
          ? answers.transcribe
          : answers.is;
    if (!answer) throw new TypeError("fetch failed");
    return answer();
  });
}

beforeEach(() => {
  // The engine is off unless a test turns it on, whatever the shell says.
  vi.stubEnv("TRANSCRIPTION_URL", "");
  vi.stubGlobal("fetch", fetchMock);
  sourcesMock.mockResolvedValue(NO_SOURCES);
  settingsMock.mockResolvedValue({ order: [], allowCloud: true });
});
afterEach(() => {
  fetchMock.mockReset();
  sourcesMock.mockReset();
  settingsMock.mockReset();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("POST /api/media/transcribe", () => {
  it("forwards the audio to the IS as base64 and returns the transcript", async () => {
    fetchMock.mockResolvedValue(
      isAnswer(200, {
        text: "remind me to call Ana",
        language: "english",
        durationMs: 1800,
        model: "whisper-large-v3-turbo",
        provider: "groq",
      })
    );
    const res = await postAudio(
      new TextEncoder().encode("opus"),
      "audio/webm",
      {
        language: "en",
      }
    );

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      text: "remind me to call Ana",
      language: "english",
      durationMs: 1800,
      model: "whisper-large-v3-turbo",
      provider: "groq",
      engineId: "provider:groq",
    });

    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe("http://is.test/api/transcribe");
    expect(init.method).toBe("POST");
    expect(init.headers["X-API-Key"]).toBe("is-key");
    expect(JSON.parse(init.body)).toEqual({
      content: Buffer.from("opus").toString("base64"),
      mimeType: "audio/webm",
      language: "en",
    });
  });

  it.each([
    [503, "transcription_not_configured"],
    [502, "transcription_provider_failed"],
    [429, "llm_budget_exceeded"],
    [415, "unsupported_audio_type"],
  ])(
    "passes the IS's %i %s through with its own status",
    async (status, code) => {
      fetchMock.mockResolvedValue(isAnswer(status, { code, error: "x" }));
      const res = await postAudio(new Uint8Array([1]));
      expect(res.status).toBe(status);
      expect((await res.json()).code).toBe(code);
    }
  );

  it("an IS without the route (404) reads as not configured, cause named", async () => {
    fetchMock.mockResolvedValue(new Response("Not Found", { status: 404 }));
    const res = await postAudio(new Uint8Array([1]));
    expect(res.status).toBe(503);
    expect(await res.json()).toMatchObject({
      code: "transcription_not_configured",
      reason: "is_route_missing",
    });
  });

  it("an IS that cannot be reached is a 502, never an empty transcript", async () => {
    fetchMock.mockRejectedValue(new TypeError("fetch failed"));
    const res = await postAudio(new Uint8Array([1]));
    expect(res.status).toBe(502);
    expect((await res.json()).code).toBe("intelligence_unreachable");
  });

  it("cloud off and no engine on the pod: 503 cloud_off, the IS never called", async () => {
    settingsMock.mockResolvedValue({ order: [], allowCloud: false });
    const res = await postAudio(new Uint8Array([1]));
    expect(res.status).toBe(503);
    expect((await res.json()).code).toBe("cloud_off");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("the pod's engine busy, cloud off: 503 engine_busy", async () => {
    podEngineOn({
      health: () => isAnswer(200, { ok: true, model: "small" }),
      transcribe: () => isAnswer(503, { code: "busy" }),
    });
    settingsMock.mockResolvedValue({ order: [], allowCloud: false });
    const res = await postAudio(new Uint8Array([1]));
    expect(res.status).toBe(503);
    expect((await res.json()).code).toBe("engine_busy");
  });

  it("the lane field picks where the clip waits for the pod's engine: pack decodes carefully, instant and no lane decode fast", async () => {
    podEngineOn({
      health: () => isAnswer(200, { ok: true, model: "small" }),
      transcribe: () => isAnswer(200, { text: "piece", model: "small" }),
    });
    for (const extra of [{ lane: "pack" }, { lane: "instant" }, {}]) {
      const res = await postAudio(
        new Uint8Array([1]),
        "audio/webm",
        extra as Record<string, string>
      );
      expect(res.status).toBe(200);
    }
    const modes = fetchMock.mock.calls
      .filter(([url]) => url === "http://speech.test/transcribe")
      .map(([, init]) => (init.body as FormData).get("mode"));
    expect(modes).toEqual(["best", "fast", "fast"]);
  });

  it("one person's clips take only their share of the pack lane: the next is busy at once, another person's still waits its turn", async () => {
    const release: Array<() => void> = [];
    vi.stubEnv("TRANSCRIPTION_URL", "http://speech.test");
    fetchMock.mockImplementation(async (url: string) => {
      if (url === "http://speech.test/health")
        return isAnswer(200, { ok: true, model: "small" });
      if (url === "http://speech.test/transcribe")
        return new Promise<Response>((resolve) =>
          release.push(() =>
            resolve(isAnswer(200, { text: "piece", model: "small" }))
          )
        );
      throw new TypeError("fetch failed");
    });
    settingsMock.mockResolvedValue({ order: [], allowCloud: false });
    const postAs = (user: string) => {
      const form = new FormData();
      form.append(
        "file",
        new File([new Uint8Array([1])], "c.webm", { type: "audio/webm" })
      );
      form.append("lane", "pack");
      return mediaTranscribeApp.request("/transcribe", {
        method: "POST",
        headers: { "x-test-user": user },
        body: form,
      });
    };

    // One clip runs; the person's share of the line fills behind it.
    const sent = [postAs("user-1")];
    await vi.waitFor(() => expect(release).toHaveLength(1));
    for (let i = 0; i < SPEECH_CALLER_DEPTH.pack; i++)
      sent.push(postAs("user-1"));
    await vi.waitFor(() =>
      expect(podSpeechQueue.snapshot().pack).toBe(SPEECH_CALLER_DEPTH.pack)
    );

    const over = postAs("user-1");
    const answered = await Promise.race([
      over,
      new Promise<"still waiting">((r) =>
        setTimeout(() => r("still waiting"), 1_000)
      ),
    ]);
    expect(answered).not.toBe("still waiting");
    expect((answered as Response).status).toBe(503);
    expect(await (answered as Response).json()).toMatchObject({
      code: "engine_busy",
    });

    sent.push(postAs("user-2"));
    await vi.waitFor(() =>
      expect(podSpeechQueue.snapshot().pack).toBe(SPEECH_CALLER_DEPTH.pack + 1)
    );

    // Let every clip in line through.
    for (let done = 0; done < sent.length; done++) {
      await vi.waitFor(() => expect(release.length).toBeGreaterThan(done));
      release[done]!();
    }
    const statuses = (await Promise.all(sent)).map((r) => r.status);
    expect(statuses.every((s) => s === 200)).toBe(true);
    expect(podSpeechQueue.snapshot()).toEqual({
      running: false,
      instant: 0,
      pack: 0,
    });
  });

  it("a lane that is neither instant nor pack: 400 invalid_request, the clip goes nowhere", async () => {
    const res = await postAudio(new Uint8Array([1]), "audio/webm", {
      lane: "turbo",
    });
    expect(res.status).toBe(400);
    expect((await res.json()).code).toBe("invalid_request");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("settings that cannot be read: refused, the clip goes nowhere", async () => {
    settingsMock.mockRejectedValue(new Error("db down"));
    const res = await postAudio(new Uint8Array([1]));
    expect(res.status).toBe(502);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("an IS 200 without text is is_invalid_response, never an empty transcript", async () => {
    fetchMock.mockResolvedValue(isAnswer(200, { nope: true }));
    const res = await postAudio(new Uint8Array([1]));
    expect(res.status).toBe(502);
    expect((await res.json()).code).toBe("is_invalid_response");
  });

  it("refuses before calling the IS: no file 400, non-audio 415, too large 413", async () => {
    const noFile = await mediaTranscribeApp.request("/transcribe", {
      method: "POST",
      headers: { "x-test-user": "user-1" },
      body: new FormData(),
    });
    expect(noFile.status).toBe(400);

    const image = await postAudio(new Uint8Array([1]), "image/png");
    expect(image.status).toBe(415);

    const big = await postAudio(new Uint8Array(MAX_TRANSCRIBE_BYTES + 1));
    expect(big.status).toBe(413);

    expect(fetchMock).not.toHaveBeenCalled();
  });

  // The bodyLimit ceiling, observable only through a declared Content-Length:
  // a streamed oversize body is ALSO refused by the per-file check after
  // buffering, so from outside the two are indistinguishable (verified —
  // removing the bodyLimit leaves a streamed-oversize test green).
  it("a declared Content-Length above the ceiling is refused without reading", async () => {
    const res = await mediaTranscribeApp.request("/transcribe", {
      method: "POST",
      headers: {
        "x-test-user": "user-1",
        "content-type": "multipart/form-data; boundary=x",
        "content-length": String(MAX_TRANSCRIBE_BYTES + 2 * 1024 * 1024),
      },
      body: "--x--",
    });
    expect(res.status).toBe(413);
    expect((await res.json()).code).toBe("audio_too_large");
  });

  it("requires a session", async () => {
    const res = await mediaTranscribeApp.request("/transcribe", {
      method: "POST",
      body: new FormData(),
    });
    expect(res.status).toBe(401);
  });
});

describe("GET /api/media/transcribe", () => {
  const get = () =>
    mediaTranscribeApp.request("/transcribe", {
      headers: { "x-test-user": "user-1" },
    });

  it("reports the IS's availability", async () => {
    fetchMock.mockResolvedValue(
      isAnswer(200, {
        available: true,
        model: "whisper-large-v3-turbo",
        provider: "groq",
      })
    );
    const res = await get();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      available: true,
      model: "whisper-large-v3-turbo",
      provider: "groq",
      // The service's own provider (no pod row): an engine all the same.
      engines: [
        {
          id: "provider:groq",
          kind: "provider",
          label: "Groq",
          where: "cloud",
          privacy: {
            leavesPod: true,
            reachesThirdParty: true,
            allowedByPolicy: true,
          },
          state: "ready",
          setupHref: "/intelligence?section=service",
        },
      ],
      defaultEngineId: "provider:groq",
    });
    expect(fetchMock.mock.calls[0]![0]).toBe("http://is.test/api/transcribe");
  });

  it("an older IS (404) is unavailable with the reason", async () => {
    fetchMock.mockResolvedValue(new Response("", { status: 404 }));
    expect(await (await get()).json()).toEqual({
      available: false,
      model: null,
      provider: null,
      reason: "is_route_missing",
      engines: [],
      defaultEngineId: null,
    });
  });

  it("answers the engines in the pod's order, the switch applied, the existing fields kept", async () => {
    fetchMock.mockResolvedValue(
      isAnswer(200, { available: true, model: "whisper-1", provider: "openai" })
    );
    sourcesMock.mockResolvedValue({
      providers: [
        {
          providerId: "openai",
          name: "OpenAI",
          enabled: true,
          hasApiKey: true,
          priority: 10,
          transcriptionModel: null,
        },
        {
          providerId: "groq",
          name: "Groq",
          enabled: true,
          hasApiKey: false,
          priority: 20,
          transcriptionModel: null,
        },
      ],
      settings: {
        // A stored tool is skipped: a computer tool is not an engine.
        order: ["tool:media-transcribe", "provider:groq"],
        allowCloud: false,
      },
    } satisfies DictationSources);
    const body = await (await get()).json();
    // The service could, the switch says no: nothing to dictate with.
    expect(body).toMatchObject({
      available: false,
      model: null,
      provider: null,
      reason: "cloud_off",
      defaultEngineId: null,
    });
    expect(
      body.engines.map((e: { id: string; state: string }) => [e.id, e.state])
    ).toEqual([
      ["provider:groq", "not-ready"],
      ["provider:openai", "ready"],
    ]);
    expect(body.engines[1].privacy.allowedByPolicy).toBe(false);
  });

  it("the IS unreachable, the pod's engine ready: available, with that engine", async () => {
    podEngineOn({ health: () => isAnswer(200, { ok: true, model: "small" }) });
    const res = await get();
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      available: true,
      model: "small",
      provider: null,
      defaultEngineId: "service:transcription",
      engines: [{ id: "service:transcription", state: "ready" }],
    });
  });

  it("the pod's engine down: the cloud is the default; with cloud off, the reason is the engine", async () => {
    podEngineOn({
      health: () => isAnswer(500, {}),
      is: () =>
        isAnswer(200, { available: true, model: "m", provider: "groq" }),
    });
    expect(await (await get()).json()).toMatchObject({
      available: true,
      model: "m",
      provider: "groq",
      defaultEngineId: "provider:groq",
    });
    sourcesMock.mockResolvedValue({
      ...NO_SOURCES,
      settings: { order: [], allowCloud: false },
    });
    expect(await (await get()).json()).toMatchObject({
      available: false,
      reason: "engine_down",
      defaultEngineId: null,
    });
  });

  it("the IS unreachable and the pod's engine down: still a 502", async () => {
    podEngineOn({ health: () => isAnswer(500, {}) });
    expect((await get()).status).toBe(502);
  });

  it("engines that could not be read are null, never none; the status still answers", async () => {
    fetchMock.mockResolvedValue(
      isAnswer(200, { available: true, model: "m", provider: "groq" })
    );
    sourcesMock.mockRejectedValue(new Error("db down"));
    const res = await get();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      available: true,
      model: "m",
      provider: "groq",
      engines: null,
      defaultEngineId: "provider:groq",
    });
  });

  it("an unreachable IS is a 502 — not a calm `available: false`", async () => {
    fetchMock.mockRejectedValue(new TypeError("fetch failed"));
    const res = await get();
    expect(res.status).toBe(502);
    expect((await res.json()).code).toBe("intelligence_unreachable");
  });

  it("an IS 500 is a 502 too", async () => {
    fetchMock.mockResolvedValue(new Response("", { status: 500 }));
    expect((await get()).status).toBe(502);
  });
});
