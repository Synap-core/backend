/**
 * The transcription door's ONE core: the status read, the multipart upload,
 * and the mapping of every refusal. Two doors call it, so they answer alike:
 *  - `/api/media/transcribe` (`routers/media-transcribe.ts`): a person's session.
 *  - `/api/hub/media/transcribe` (`routers/hub-protocol/rest/media-transcribe.ts`):
 *    a Hub API key (an app's bar).
 * Each door does its OWN access checks before calling; nothing here does.
 * Stores nothing.
 */

import type { Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { createLogger } from "@synap-core/core";
import {
  IntelligenceAuthError,
  resolveIntelligenceService,
  type TranscriptionStatus,
} from "@synap/intelligence-client";
import {
  deriveDictationEngines,
  engineInUse,
  readDictationSources,
} from "./engines.js";

const logger = createLogger({ module: "media-transcribe" });

/** Matches the IS / Groq / OpenAI upload ceiling. */
export const MAX_TRANSCRIBE_BYTES = 25 * 1024 * 1024;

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

/** IS refusals passed through with their own status — each is a named state
 *  the client can act on. Anything else the IS says is a 502. */
const PASSTHROUGH_STATUS: Readonly<
  Record<string, 413 | 415 | 429 | 502 | 503>
> = {
  transcription_not_configured: 503,
  transcription_provider_failed: 502,
  llm_budget_exceeded: 429,
  audio_too_large: 413,
  unsupported_audio_type: 415,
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

/** `GET …/transcribe` for `userId`: can speech be written down, and by what. */
export async function answerTranscriptionStatus(c: Context, userId: string) {
  // The engines are read beside the service's answer, never after it.
  const sources = readDictationSources(userId).catch((err: unknown) => {
    logger.warn({ err }, "transcription: dictation engines unreadable");
    return null;
  });
  let status: TranscriptionStatus;
  try {
    const { client } = await resolveIntelligenceService({ userId });
    status = await client.transcriptionStatus();
  } catch (err) {
    return unreachable(c, err);
  }
  const read = await sources;
  const { engines, defaultEngineId } = read
    ? deriveDictationEngines(status, read)
    : { engines: null, defaultEngineId: engineInUse(status) };
  return c.json({ ...status, engines, defaultEngineId });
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

  const content = Buffer.from(await file.arrayBuffer()).toString("base64");

  let outcome;
  try {
    const { client } = await resolveIntelligenceService({ userId });
    outcome = await client.transcribe(
      { content, mimeType, ...(language ? { language } : {}) },
      { signal: c.req.raw.signal }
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
    "transcription refused by the Intelligence Service"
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
