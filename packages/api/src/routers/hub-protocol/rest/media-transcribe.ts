/**
 * Hub Protocol REST: dictation for a Hub API key (an app's ⌘K bar).
 *
 * GET / POST `/media/transcribe`: the answers and refusals of the person's
 * `/api/media/transcribe`, from the one core
 * (`services/dictation/transcribe-request.ts`). Stores nothing. ONE difference:
 * the GET drops `engines` and `defaultEngineId`, which name the person's
 * computers: an app's server must not learn them ({@link forApp}).
 *
 * ACCESS. A recording spends the person's AI and no object's read grant could
 * bound it, so a key needs what an app's chat turn and AI command run need:
 * `chat.stream` in at least one space it reaches, and the person's Synap AI
 * connected and not paused (`synapAiGate`). The POST also takes one unit of
 * the per-person AI limit a chat turn takes (`assertAiRateLimit`); the GET is
 * a status read and is not charged.
 */
import type { Context } from "hono";
import { z } from "@hono/zod-openapi";
import { getRequestGrant } from "@synap/database";
import { assertAiRateLimit } from "../../../middleware/ai-rate-limit.js";
import { synapAiGate } from "../../../services/synap-ai-ceiling.js";
import {
  answerTranscription,
  answerTranscriptionStatus,
  transcribeBodyLimit,
} from "../../../services/dictation/transcribe-request.js";
import { chatStreamPermittedSomewhere } from "./chat.js";
import { registerOpenApi } from "./_codecs/_register.js";
import { ErrorSchema } from "./_codecs/_openapi.js";
import {
  errCode,
  hasScope,
  type HubHono,
  type HubVariables,
} from "./_shared.js";

const StatusSchema = z.object({
  available: z.boolean(),
  model: z.string().nullable(),
  provider: z.string().nullable(),
  reason: z.string().optional(),
});

const TranscriptSchema = z.object({
  text: z.string(),
  language: z.string().optional(),
  durationMs: z.number().optional(),
  model: z.string(),
  // The pod's own speech engine has no provider.
  provider: z.string().nullable(),
  // The engine that wrote it down (the pod's order, not always the first).
  engineId: z.string().optional(),
});

/**
 * The status an app may read: what it needs to draw a mic, picked by name so a
 * field added to the person's answer never reaches an app unasked. A refusal or
 * failure passes as it is.
 */
async function forApp(c: Context, answer: Response): Promise<Response> {
  if (!answer.ok) return answer;
  const { available, model, provider, reason } =
    (await answer.json()) as z.infer<typeof StatusSchema>;
  return c.json({ available, model, provider, ...(reason ? { reason } : {}) });
}

/** The person to transcribe for, or the refusal. */
async function admit(
  c: Context<{ Variables: HubVariables }>
): Promise<{ userId: string } | Response> {
  if (!hasScope(c.get("scopes"), "hub-protocol.read")) {
    return c.json({ error: "Missing scope: hub-protocol.read" }, 403);
  }
  const userId = c.get("userId") as string | undefined;
  if (!userId) return c.json({ error: "Unauthorized" }, 401);
  // The fence refuses a limited key first, with this same code.
  if (!chatStreamPermittedSomewhere(getRequestGrant())) {
    return c.json(
      {
        error:
          "This key's grant does not let it dictate: it needs 'chat.stream'. Nothing was run: this is a refusal. The person can widen this access in pod admin.",
        code: "GRANT_PERMISSION_MISSING",
        missing: ["chat.stream"],
      },
      403
    );
  }
  const gate = await synapAiGate(
    userId,
    process.env.PUBLIC_URL || new URL(c.req.url).origin
  );
  if (!gate.open) return c.json(gate.body, gate.status);
  return { userId };
}

export function registerMediaTranscribeRoutes(app: HubHono): void {
  const refusals = {
    403: {
      description:
        "Missing scope, or the grant lacks chat.stream (`code: GRANT_PERMISSION_MISSING`)",
      schema: ErrorSchema,
    },
    409: {
      description: "Synap AI is not connected, or paused",
      schema: ErrorSchema,
    },
    502: {
      description: "The Intelligence Service or the provider failed",
      schema: ErrorSchema,
    },
  };

  registerOpenApi(app, {
    method: "get",
    path: "/media/transcribe",
    tags: ["Media"],
    summary: "Can speech be written down (dictation status)",
    description:
      "Requires hub-protocol.read and chat.stream. Not charged to the AI limit.",
    responses: {
      200: { description: "Status", schema: StatusSchema },
      ...refusals,
    },
  });
  app.get("/media/transcribe", async (c) => {
    const admitted = await admit(c);
    if (admitted instanceof Response) return admitted;
    return forApp(c, await answerTranscriptionStatus(c, admitted.userId));
  });

  registerOpenApi(app, {
    method: "post",
    path: "/media/transcribe",
    tags: ["Media"],
    summary: "Transcribe one recording (dictation)",
    description:
      "multipart/form-data: `file` (audio/*, at most 25 MB), `language?` (ISO-639-1), `lane?` (`instant`, the default, for words a person waits on; `pack` for one piece of a long recording: it may wait up to five minutes in the pod's engine line and is decoded more carefully). Stores nothing. " +
      "Requires hub-protocol.read and chat.stream; takes one unit of the person's AI limit.",
    responses: {
      200: { description: "Transcript", schema: TranscriptSchema },
      400: {
        description:
          "No `file` part, or a `lane` that is not `instant` or `pack`",
        schema: ErrorSchema,
      },
      413: { description: "Audio too large", schema: ErrorSchema },
      415: { description: "Not audio", schema: ErrorSchema },
      429: {
        description:
          "AI limit or budget reached; `code` is `rate_limited` and `retryAfterSeconds` the wait when the person's limit refused",
        schema: ErrorSchema.extend({
          code: z.string().optional(),
          retryAfterSeconds: z.number().optional(),
        }),
      },
      503: { description: "Transcription not configured", schema: ErrorSchema },
      ...refusals,
    },
  });
  app.post("/media/transcribe", transcribeBodyLimit, async (c) => {
    const admitted = await admit(c);
    if (admitted instanceof Response) return admitted;
    try {
      assertAiRateLimit(admitted.userId);
    } catch (err) {
      // `httpStatusForTrpcError` has no 429: it would answer a 500.
      if (errCode(err) !== "TOO_MANY_REQUESTS") throw err;
      // The same words a turn's error frame uses: `code` and the seconds to wait.
      const wait = (err as { retryAfterSeconds?: number }).retryAfterSeconds;
      if (wait !== undefined) c.header("Retry-After", String(wait));
      return c.json(
        {
          error: (err as Error).message,
          code: "rate_limited",
          ...(wait !== undefined ? { retryAfterSeconds: wait } : {}),
        },
        429
      );
    }
    return answerTranscription(c, admitted.userId);
  });
}
