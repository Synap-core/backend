/**
 * THE one way the pod has speech written down: the first ready and allowed
 * engine in the pod's order (`deriveDictationEngines`), then the next if it
 * fails. The answer names the engine used. Every caller of the AI service's
 * transcription goes through here, so "cloud off" holds for all of them:
 * dictation (`routers/media-transcribe.ts`), a stored file
 * (`media-copy/transcribe-stored-media.ts`), the Library's light read.
 * NOT covered: an audio file sent to capture, which the AI service
 * transcribes inside `/api/structure`.
 *
 * Cloud off: the AI service is not called at all, not even for its status.
 * Settings that cannot be read THROW: a clip is never sent to the cloud on a
 * guess.
 */
import { createLogger } from "@synap-core/core";
import { providerEngineId } from "@synap-core/types/dictation";
import type { TranscribeOutcome } from "@synap/intelligence-client";
import {
  resolveIntelligenceService,
  type ServiceResolutionContext,
} from "../../utils/intelligence-routing.js";
import {
  deriveDictationEngines,
  POD_ENGINE_ID,
  type ServiceStatus,
} from "./engines.js";
import {
  engineBusy,
  probePodEngine,
  transcribeOnPod,
} from "./pod-engine-client.js";
import { readTranscriptionSettingsState } from "./settings.js";
import { podSpeechQueue, type SpeechLane } from "./speech-queue.js";

const logger = createLogger({ module: "dictation-route" });

/** Nothing the AI service could do: off by the switch, or not answering. */
export const NO_SERVICE: ServiceStatus = { available: false, provider: null };

export type RoutedTranscription =
  | (Extract<TranscribeOutcome, { ok: true }> & {
      /** The engine that wrote it down; null when the AI service did not name its provider. */
      engineId: string | null;
    })
  | Extract<TranscribeOutcome, { ok: false }>;

/**
 * Write down one clip. `lane` is its place in the line for the pod's own
 * engine (`speech-queue.ts`): `instant` (default) for a person waiting,
 * `pack` for stored media that may wait behind them. A clip turned away by the
 * line reads as the engine's own busy, so the fallback below is unchanged.
 * When every engine fails, the answer is the FIRST
 * failure, the preferred engine's: a refusal is returned with its code
 * (`engine_down`, `engine_busy`, `cloud_off`, or the AI service's own), an
 * unreachable AI service throws as it always did.
 */
export async function transcribeSpeech(
  context: ServiceResolutionContext,
  input: { content: string; mimeType: string; language?: string },
  options: { signal?: AbortSignal; lane?: SpeechLane; caller?: string } = {}
): Promise<RoutedTranscription> {
  const service = async () =>
    (await resolveIntelligenceService(context)).client;
  const [settings, pod] = await Promise.all([
    readTranscriptionSettingsState(),
    probePodEngine(),
  ]);

  let route: Array<"pod" | "cloud">;
  if (!pod) {
    // One engine at most: no order to settle, so its status is not asked.
    route = settings.allowCloud ? ["cloud"] : [];
  } else {
    // The order needs the provider the AI service uses. One that does not
    // answer is out of the route; the pod's engine still serves.
    const status = settings.allowCloud
      ? await service()
          .then((client) => client.transcriptionStatus())
          .catch(() => NO_SERVICE)
      : NO_SERVICE;
    route = deriveDictationEngines(
      status,
      { providers: [], settings },
      pod
    ).route.map((e) => (e.id === POD_ENGINE_ID ? "pod" : "cloud"));
  }

  let failure: (() => RoutedTranscription) | null = null;
  for (const engine of route) {
    // The person cancelled: do not hand the clip to another engine.
    options.signal?.throwIfAborted();
    try {
      const outcome =
        engine === "pod"
          ? await onPodInLine(input, options)
          : await (await service()).transcribe(input, options);
      if (outcome.ok)
        return {
          ...outcome,
          engineId:
            engine === "pod"
              ? POD_ENGINE_ID
              : outcome.provider
                ? providerEngineId(outcome.provider)
                : null,
        };
      logger.warn({ engine, code: outcome.code }, "engine refused the clip");
      failure ??= () => outcome;
    } catch (err) {
      logger.warn({ engine, err }, "engine could not be reached");
      failure ??= () => {
        throw err;
      };
    }
  }
  if (failure) return failure();
  return pod
    ? {
        ok: false,
        status: 502,
        code: "engine_down",
        error: settings.allowCloud
          ? "This pod's speech engine is not answering, and no cloud engine is ready"
          : "This pod's speech engine is not answering, and cloud engines are off for this pod",
      }
    : {
        ok: false,
        status: 503,
        code: "cloud_off",
        error:
          "Cloud engines are off for this pod, and it has no speech engine of its own",
      };
}

/** The pod's engine, once its turn comes; busy when the line turns the clip away. */
async function onPodInLine(
  input: { content: string; mimeType: string; language?: string },
  options: { signal?: AbortSignal; lane?: SpeechLane; caller?: string }
): Promise<TranscribeOutcome> {
  const lane = options.lane ?? "instant";
  const turn = await podSpeechQueue.run(
    lane,
    () =>
      transcribeOnPod(
        // The instant lane decodes greedily (fast); packs keep the beam search.
        { ...input, mode: lane === "pack" ? "best" : "fast" },
        { signal: options.signal }
      ),
    { signal: options.signal, caller: options.caller }
  );
  return turn.ran ? turn.value : engineBusy();
}
