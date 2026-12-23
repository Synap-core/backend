/**
 * Media transcription REST door (Hono) — synchronous speech-to-text for client
 * dictation (desktop composer, relay).
 *
 * REST because tRPC doesn't carry multipart/form-data (same reason as
 * `file-upload.ts`). The client talks to the POD; the pod talks to the IS over
 * Hub Protocol (`IntelligenceHubClient.transcribe` → IS `POST /api/transcribe`).
 * Clients never reach the IS directly.
 *
 *   GET  /api/media/transcribe
 *     200 { available: boolean, model: string|null, provider: string|null,
 *           reason?: "is_route_missing",
 *           engines: DictationEngine[] | null, defaultEngineId: string|null }
 *     502 { code: "intelligence_unreachable" | "is_auth_error", error }
 *   `engines` (WP6 S1, `@synap-core/types/dictation`): what can write down
 *   speech for this viewer, in the pod's order (`services/dictation`); null
 *   when it could not be read (never "none"), the status still answered.
 *   `defaultEngineId`: the engine dictation uses now (the AI service's
 *   provider); null when it cannot transcribe. The first four fields are
 *   unchanged: clients that read only them keep working.
 *
 *   POST /api/media/transcribe   multipart: file (audio/*), language? (ISO-639-1)
 *     200 { text, language?, durationMs?, model, provider }
 *     400 { code: "invalid_request" }          — no `file` part
 *     413 { code: "audio_too_large", maxBytes } — above MAX_TRANSCRIBE_BYTES
 *     415 { code: "unsupported_audio_type" }  — not audio/*, or undecodable
 *     429 { code: "llm_budget_exceeded" }
 *     502 { code: "transcription_provider_failed" | "intelligence_unreachable"
 *                 | "is_auth_error" | "is_invalid_response" }
 *     503 { code: "transcription_not_configured" }
 *
 * The answers themselves live in `services/dictation/transcribe-request.ts`,
 * shared with the Hub API key twin `/api/hub/media/transcribe`.
 *
 * Auth: Kratos session (cookie or X-Session-Token) — the same middleware as
 * `/api/chat/*` and `/api/files/*`; guests are refused.
 *
 * Stores nothing: dictation is ephemeral input. A voice memo meant to be KEPT
 * goes through capture (`file` → IS `/api/structure`), which transcribes with
 * the same IS provider resolution.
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
