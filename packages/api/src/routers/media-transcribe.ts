/**
 * Media transcription REST door (Hono) — synchronous speech-to-text for client
 * dictation (desktop composer, relay).
 *
 * REST because tRPC doesn't carry multipart/form-data (same reason as
 * `file-upload.ts`). The client talks to the POD, which has the clip written
 * down by the first ready and allowed engine in its order
 * (`services/dictation/route.ts`): its own speech engine, or the AI service
 * (IS) over Hub Protocol. Clients never reach either directly.
 *
 *   GET  /api/media/transcribe
 *     200 { available: boolean, model: string|null, provider: string|null,
 *           reason?: "is_route_missing" | "cloud_off" | "engine_down",
 *           engines: DictationEngine[] | null, defaultEngineId: string|null }
 *     502 { code: "intelligence_unreachable" | "is_auth_error", error }
 *   `defaultEngineId`: the engine the next clip goes to; `available` is
 *   whether there is one; `model` and `provider` are that engine's (the pod's
 *   own engine has no provider). `reason` says why there is none, when known.
 *   `engines` (`@synap-core/types/dictation`): every engine, in the pod's
 *   order; null when it could not be read (never "none").
 *   502 only when the AI service's answer is what decides: it does not
 *   answer, cloud is allowed, and the pod's own engine is not ready.
 *
 *   POST /api/media/transcribe   multipart: file (audio/*), language? (ISO-639-1)
 *     200 { text, language?, durationMs?, model, provider, engineId }
 *         engineId: the engine that wrote it down (not always the default:
 *         the next one serves when it fails)
 *     400 { code: "invalid_request" }          — no `file` part
 *     413 { code: "audio_too_large", maxBytes } — above MAX_TRANSCRIBE_BYTES
 *     415 { code: "unsupported_audio_type" }  — not audio/*, or undecodable
 *     429 { code: "llm_budget_exceeded" }
 *     502 { code: "transcription_provider_failed" | "intelligence_unreachable"
 *                 | "is_auth_error" | "is_invalid_response" | "engine_down" }
 *     503 { code: "transcription_not_configured" | "cloud_off" | "engine_busy" }
 *
 * The answers themselves live in `services/dictation/transcribe-request.ts`,
 * shared with the Hub API key twin `/api/hub/media/transcribe`.
 *
 * Auth: Kratos session (cookie or X-Session-Token) — the same middleware as
 * `/api/chat/*` and `/api/files/*`; guests are refused.
 *
 * Stores nothing: dictation is ephemeral input. A voice memo meant to be KEPT
 * goes through capture (`file` → IS `/api/structure`), which transcribes in the
 * AI service: the pod's order and cloud switch do not reach it yet.
 */

import { Hono } from "hono";
import { appSessionMiddleware } from "../middleware/app-session.js";
import { refuseGuestSession } from "../access/guest-containment.js";
import {
  answerTranscription,
  answerTranscriptionStatus,
  transcribeBodyLimit,
} from "../services/dictation/transcribe-request.js";

export { MAX_TRANSCRIBE_BYTES } from "../services/dictation/transcribe-request.js";

export const mediaTranscribeApp = new Hono<{
  Variables: {
    userId: string;
    user: { id: string; email: string; name?: string };
    authenticated: boolean;
  };
}>();

mediaTranscribeApp.use("/*", appSessionMiddleware());
mediaTranscribeApp.use("/*", refuseGuestSession);

mediaTranscribeApp.get("/transcribe", async (c) => {
  const userId = c.get("userId");
  if (!userId) return c.json({ error: "Unauthorized" }, 401);
  return answerTranscriptionStatus(c, userId);
});

mediaTranscribeApp.post("/transcribe", transcribeBodyLimit, async (c) => {
  const userId = c.get("userId");
  if (!userId) return c.json({ error: "Unauthorized" }, 401);
  return answerTranscription(c, userId);
});
