/**
 * The transcription door's ONE core: the status read, the multipart upload,
 * and the mapping of every refusal. Two doors call it, so they answer alike:
 *  - `/api/media/transcribe` (`routers/media-transcribe.ts`): a person's session.
 *  - `/api/hub/media/transcribe` (`routers/hub-protocol/rest/media-transcribe.ts`):
 *    a Hub API key (an app's bar).
 * Each door does its OWN access checks before calling; nothing here does.
 * Stores nothing. The clip is written down by the first ready and allowed
 * engine in the pod's order (`./route.ts`): its own speech engine, or the AI
 * service (IS). The answer names the engine that served it (`engineId`).
 */

import type { Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { createLogger } from "@synap-core/core";
import {
  DEFAULT_TRANSCRIPTION_SETTINGS,
  type DictationEngine,
} from "@synap-core/types/dictation";
import {
  IntelligenceAuthError,
  resolveIntelligenceService,
  type TranscriptionStatus,
} from "@synap/intelligence-client";
import { SPEECH_CLIP_MAX_BYTES } from "./clip-limits.js";
import { deriveDictationEngines, readDictationSources } from "./engines.js";
import { probePodEngine, type PodEngineStatus } from "./pod-engine-client.js";
import {
  NO_SERVICE,
  transcribeSpeech,
  type RoutedTranscription,
} from "./route.js";
import type { SpeechLane } from "./speech-queue.js";

const logger = createLogger({ module: "media-transcribe" });

/** Matches the IS / Groq / OpenAI upload ceiling. */
export const MAX_TRANSCRIBE_BYTES = SPEECH_CLIP_MAX_BYTES;

/** Whole-request ceiling, enforced BEFORE `parseBody` buffers anything: the
 *  audio cap plus room for the multipart envelope. The exact per-file check
 *  below still names the audio size. */
const MAX_REQUEST_BYTES = MAX_TRANSCRIBE_BYTES + 1024 * 1024;

function audioTooLarge(c: Context) {
  return c.json(
    {
      code: "audio_too_large",
      error: `Audio exceeds ${MAX_TRANSCRIBE_BYTES} bytes`,
      maxBytes: MAX_TRANSCRIBE_BYTES,
    },
    413
  );
}

/** Engine refusals passed through with their own status — each is a named state
 *  the client can act on. Anything else an engine says is a 502. */
const PASSTHROUGH_STATUS: Readonly<
  Record<string, 413 | 415 | 429 | 502 | 503>
> = {
  transcription_not_configured: 503,
  transcription_provider_failed: 502,
  llm_budget_exceeded: 429,
  audio_too_large: 413,
  unsupported_audio_type: 415,
  cloud_off: 503,
  engine_busy: 503,
  engine_down: 502,
};

/** The upload ceiling, as route middleware: mount it before the handler. */
export const transcribeBodyLimit = bodyLimit({
  maxSize: MAX_REQUEST_BYTES,
  onError: audioTooLarge,
});

function unreachable(c: Context, err: unknown) {
  if (err instanceof IntelligenceAuthError) {
    return c.json(
      {
        code: "is_auth_error",
        error: "The Intelligence Service rejected this pod's credentials",
      },
      502
    );
  }
  logger.warn({ err }, "transcription: Intelligence Service unreachable");
  return c.json(
    {
      code: "intelligence_unreachable",
      error: "The Intelligence Service could not be reached",
    },
    502
  );
}

/** The model and provider of the engine the next clip goes to. */
function engineModel(
  next: DictationEngine | undefined,
  pod: PodEngineStatus | null,
  status: TranscriptionStatus | null
): { model: string | null; provider: string | null } {
  if (next?.kind === "service" && pod?.state === "ready")
    return { model: pod.model, provider: null };
  if (next?.kind === "provider" && status)
    return { model: status.model, provider: status.provider };
  return { model: null, provider: null };
}

/** `GET …/transcribe` for `userId`: can speech be written down, and by what. */
export async function answerTranscriptionStatus(c: Context, userId: string) {
  // Read side by side: none waits for another.
  const [read, pod, service] = await Promise.all([
    readDictationSources().catch((err: unknown) => {
      logger.warn({ err }, "transcription: dictation engines unreadable");
      return null;
    }),
    probePodEngine(),
    resolveIntelligenceService({ userId })
      .then(({ client }) => client.transcriptionStatus())
      .then(
        (status) => ({ ok: true as const, status }),
        (err: unknown) => ({ ok: false as const, err })
      ),
  ]);
  const status = service.ok ? service.status : null;
  // Unreadable settings: the default ones say what is available. The POST
  // reads them again and refuses rather than guess.
  const settings = read?.settings ?? DEFAULT_TRANSCRIPTION_SETTINGS;
  const { engines, route } = deriveDictationEngines(
    status ?? NO_SERVICE,
    read ?? { providers: [], settings },
    pod
  );
  const next = route[0];
  if (!next && !service.ok && settings.allowCloud)
    return unreachable(c, service.err);
  const reason = next
    ? undefined
    : pod
      ? "engine_down"
      : settings.allowCloud
        ? status?.reason
        : "cloud_off";
  return c.json({
    available: !!next,
    ...engineModel(next, pod, status),
    ...(reason ? { reason } : {}),
    engines: read ? engines : null,
    defaultEngineId: next?.id ?? null,
  });
}

/** `POST …/transcribe` for `userId`: one multipart recording to text. */
export async function answerTranscription(c: Context, userId: string) {
  const body = await c.req.parseBody().catch(() => null);
  const file = body?.["file"];
  if (!(file instanceof File)) {
    return c.json(
      {
        code: "invalid_request",
        error: "file is required (multipart file field)",
      },
      400
    );
  }
  if (file.size > MAX_TRANSCRIBE_BYTES) return audioTooLarge(c);
  const mimeType = file.type || "";
  if (!mimeType.toLowerCase().startsWith("audio/")) {
    return c.json(
      {
        code: "unsupported_audio_type",
        error: `Expected audio/*, got ${mimeType || "no type"}`,
      },
      415
    );
  }
  const languageRaw = body?.["language"];
  const language =
    typeof languageRaw === "string" && languageRaw.trim()
      ? languageRaw.trim()
      : undefined;

  // Where the clip waits for the pod's engine: `instant` (the default: a short
  // wait, fast decoding, for words a person is waiting on) or `pack` (a long
  // wait in a deeper line, careful decoding, for a long recording cut in
  // pieces). Anything else is refused, never guessed.
  const laneRaw = body?.["lane"];
  const laneText =
    typeof laneRaw === "string" && laneRaw.trim() ? laneRaw.trim() : undefined;
  if (laneText !== undefined && laneText !== "instant" && laneText !== "pack") {
    return c.json(
      {
        code: "invalid_request",
        error: "lane must be `instant` or `pack`",
      },
      400
    );
  }
  const lane: SpeechLane | undefined = laneText;

  const content = Buffer.from(await file.arrayBuffer()).toString("base64");

  let outcome: RoutedTranscription;
  try {
    outcome = await transcribeSpeech(
      { userId },
      { content, mimeType, ...(language ? { language } : {}) },
      // The person's own share of the line (`SPEECH_CALLER_DEPTH`).
      { signal: c.req.raw.signal, caller: userId, ...(lane ? { lane } : {}) }
    );
  } catch (err) {
    return unreachable(c, err);
  }

  if (outcome.ok) {
    const { ok: _ok, ...result } = outcome;
    return c.json(result);
  }

  // An IS build without the route cannot transcribe: that is "not
  // configured" for the client, with the real cause named.
  const code =
    outcome.code === "is_route_missing"
      ? "transcription_not_configured"
      : outcome.code;
  const status = PASSTHROUGH_STATUS[code] ?? 502;
  logger.warn(
    { isStatus: outcome.status, isCode: outcome.code, status },
    "transcription refused"
  );
  return c.json(
    {
      code: PASSTHROUGH_STATUS[code] ? code : "is_invalid_response",
      error: outcome.error,
      ...(outcome.code === "is_route_missing"
        ? { reason: "is_route_missing" }
        : {}),
    },
    status
  );
}
