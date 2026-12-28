/**
 * The pod's client for its own speech engine: an optional service the pod
 * runs beside the API, so a clip is written down without leaving it. Modelled
 * on the PDF engine's client (`services/pdf/stirling-client.ts`).
 *
 * THE HTTP CONTRACT the engine's server must implement (no auth: only the
 * backend reaches it, on an internal network):
 *
 *   POST /transcribe    multipart/form-data
 *     file      the clip, with its content type and a file name. Audio as a
 *               browser records it (webm/opus, mp4/aac, ogg, wav, mp3), or a
 *               stored video (mp4, webm) whose audio track is written down.
 *               At most 25 MB (`SPEECH_CLIP_MAX_BYTES`, clip-limits.ts).
 *     language  optional ISO-639-1 ("fr"); absent = detect it.
 *     mode      optional "fast" (greedy decoding, the instant lane) or "best"
 *               (beam search, the pack lane); absent = "best". An unknown
 *               value is a 400.
 *     200 { text: string, language?: string, durationMs?: number, model: string,
 *           mode?: string, timingsMs?: { decode, voice, language, transcribe } }
 *         `text` is "" when nothing was said. `mode` and `timingsMs` are only
 *         logged here, never handed to callers.
 *     503 { code: "busy" }    another clip is being written down. Answered at
 *                             once: the server takes ONE clip at a time and
 *                             holds no queue the caller must wait in.
 *     413 / 415               optional: too large / cannot be decoded.
 *     Anything else, or no answer within {@link POD_TRANSCRIBE_TIMEOUT_MS},
 *     reads as "engine down". The client closes the connection at that limit:
 *     the server should stop working on the clip then.
 *
 *   GET /health
 *     200 { ok: true, model: string }    the model is loaded. Must answer
 *                                        within {@link PROBE_TIMEOUT_MS} even
 *                                        while a clip is being written down.
 *
 * ON only when `TRANSCRIPTION_URL` is in the backend's environment (compose
 * sets it from the operator's `SYNAP_TRANSCRIPTION_ENGINE=1` switch, the way
 * the PDF engine's URL follows its switch); otherwise the engine is not
 * listed at all. The backend reads the endpoint, never the switch.
 *
 * WHY PLAIN `fetch`: the engine IS a private address, which the public-fetch
 * door refuses by design. Its URL comes only from the operator's environment.
 */
import { createLogger } from "@synap-core/core";
import type { TranscribeOutcome } from "@synap/intelligence-client";

const logger = createLogger({ module: "pod-engine-client" });

/** One clip. Under the common 100 s proxy limit, with room for a fallback. */
export const POD_TRANSCRIBE_TIMEOUT_MS = 60_000;
/** The health probe. */
export const PROBE_TIMEOUT_MS = 3_000;

export type PodEngineStatus =
  { state: "ready"; model: string | null } | { state: "down" };

/** The engine's base URL without a trailing slash, or null when it is off. */
function podEngineBaseUrl(): string | null {
  return (
    process.env.TRANSCRIPTION_URL?.trim().replace(/(?<!\/)\/+$/, "") || null
  );
}

/** Is the engine there? null = off (not a fault). A failed probe IS "down". */
export async function probePodEngine(): Promise<PodEngineStatus | null> {
  const base = podEngineBaseUrl();
  if (!base) return null;
  try {
    const res = await fetch(`${base}/health`, {
      signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
      redirect: "error",
    });
    const body = res.ok
      ? ((await res.json()) as { ok?: unknown; model?: unknown } | null)
      : null;
    if (body?.ok !== true) return { state: "down" };
    return {
      state: "ready",
      model: typeof body.model === "string" ? body.model : null,
    };
  } catch {
    return { state: "down" };
  }
}

const refused = (
  status: number,
  code: string,
  error: string
): TranscribeOutcome => ({ ok: false, status, code, error });

/** Another clip is being written down (the engine's answer, or the line's: `speech-queue.ts`). */
export const engineBusy = () =>
  refused(
    503,
    "engine_busy",
    "This pod's speech engine is writing down another clip; try again"
  );

const down = () =>
  refused(502, "engine_down", "This pod's speech engine did not answer");

/**
 * Write down one clip. Every failure is a value, in the AI service's own
 * shape, so a caller reads one kind of answer. `provider` is null: no outside
 * company heard it.
 */
export async function transcribeOnPod(
  input: {
    content: string;
    mimeType: string;
    language?: string;
    mode?: "fast" | "best";
  },
  options: { signal?: AbortSignal } = {}
): Promise<TranscribeOutcome> {
  const base = podEngineBaseUrl();
  if (!base) return down();
  const form = new FormData();
  form.append(
    "file",
    new Blob([Buffer.from(input.content, "base64")], { type: input.mimeType }),
    "clip"
  );
  if (input.language) form.append("language", input.language);
  if (input.mode) form.append("mode", input.mode);
  const timeout = AbortSignal.timeout(POD_TRANSCRIBE_TIMEOUT_MS);
  try {
    const res = await fetch(`${base}/transcribe`, {
      method: "POST",
      body: form,
      signal: options.signal
        ? AbortSignal.any([timeout, options.signal])
        : timeout,
      redirect: "error",
    });
    const body = (await res.json().catch(() => null)) as Record<
      string,
      unknown
    > | null;
    if (res.ok && typeof body?.text === "string") {
      // Timings only (never the audio or the text): to measure the engine.
      logger.info(
        {
          mode: body.mode,
          durationMs: body.durationMs,
          timingsMs: body.timingsMs,
        },
        "pod engine timings"
      );
      return {
        ok: true,
        text: body.text,
        ...(typeof body.language === "string"
          ? { language: body.language }
          : {}),
        ...(typeof body.durationMs === "number"
          ? { durationMs: body.durationMs }
          : {}),
        model: typeof body.model === "string" ? body.model : null,
        provider: null,
      };
    }
    if (res.status === 503 && body?.code === "busy") return engineBusy();
    if (res.status === 413)
      return refused(413, "audio_too_large", "Audio is too large");
    if (res.status === 415)
      return refused(
        415,
        "unsupported_audio_type",
        "The audio could not be decoded"
      );
    return down();
  } catch {
    return down();
  }
}
