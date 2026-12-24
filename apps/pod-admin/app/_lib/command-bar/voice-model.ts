/**
 * Dictating into the pod's ONE input (Home's pill and the ⌘K bar), pure.
 *
 * The browser records; the pod's transcription door (`/api/media/transcribe`)
 * answers once, after the recording stops, and stores nothing. The text is
 * put in the input for the person to read and send: dictating never takes a
 * route by itself.
 *
 * The microphone is drawn only when it can work: the door says it is
 * configured (`GET` → `available: true`) AND this browser can record. A
 * status that is still loading, that failed or that says `available: false`
 * draws no control: never a dead one.
 */

import type { FrameDictatedReason } from "@synap-core/types/cell-bridge";
import type { DictationEngine } from "@synap-core/types/dictation";

import type { Words } from "./attach-model";

/** The door's ceiling for one recording (`MAX_TRANSCRIBE_BYTES`). */
export const VOICE_MAX_BYTES = 25 * 1024 * 1024;
export const VOICE_MAX_WORDS = "25 MB";

/**
 * What `GET /api/media/transcribe` answered, as the input reads it. The
 * engines (`@synap-core/types/dictation`), in the pod's order, are there
 * when the pod could read them; absent, they are unknown, never "none".
 */
export type VoiceDoorStatus =
  | { state: "loading" }
  | { state: "failed" }
  | {
      state: "answered";
      available: boolean;
      engines?: readonly DictationEngine[];
      /** The engine dictation uses now. */
      defaultEngineId?: string | null;
      /** There is no engine because cloud engines are off for this pod. */
      cloudOff?: true;
    };

function isEngine(value: unknown): value is DictationEngine {
  if (!value || typeof value !== "object") return false;
  const e = value as Partial<DictationEngine>;
  return (
    typeof e.id === "string" &&
    typeof e.label === "string" &&
    typeof e.state === "string" &&
    !!e.privacy &&
    typeof e.privacy === "object"
  );
}

/** Reads the status door's reply. Anything but a 200 body is a failed read. */
export function voiceDoorStatus(
  ok: boolean,
  body: unknown
): Exclude<VoiceDoorStatus, { state: "loading" }> {
  if (!ok || !body || typeof body !== "object") return { state: "failed" };
  const answer = body as {
    available?: unknown;
    engines?: unknown;
    defaultEngineId?: unknown;
    reason?: unknown;
  };
  if (typeof answer.available !== "boolean") return { state: "failed" };
  return {
    state: "answered",
    available: answer.available,
    ...(Array.isArray(answer.engines)
      ? { engines: answer.engines.filter(isEngine) }
      : {}),
    ...(typeof answer.defaultEngineId === "string"
      ? { defaultEngineId: answer.defaultEngineId }
      : {}),
    ...(answer.reason === "cloud_off" ? { cloudOff: true as const } : {}),
  };
}

/** Whether the microphone is drawn. */
export function micShown(
  status: VoiceDoorStatus,
  browserRecords: boolean
): boolean {
  return browserRecords && status.state === "answered" && status.available;
}

/** Why recording could not start, from the browser's own error. */
export function recordingProblem(error: unknown): Words {
  const name =
    error && typeof error === "object" && "name" in error
      ? String((error as { name: unknown }).name)
      : "";
  if (name === "NotAllowedError" || name === "SecurityError") {
    return { key: "voice.denied" };
  }
  if (name === "NotFoundError" || name === "OverconstrainedError") {
    return { key: "voice.noMicrophone" };
  }
  return { key: "voice.notStarted" };
}

/** Why the recording can't be sent, before it is; null = it can. */
export function recordingRefusal(recording: { size: number }): Words | null {
  if (recording.size === 0) return { key: "voice.nothingHeard" };
  if (recording.size > VOICE_MAX_BYTES) {
    return { key: "voice.tooLong", vars: { limit: VOICE_MAX_WORDS } };
  }
  return null;
}

/**
 * The transcription door's refusal, in words. The body's `code` first
 * (`media-transcribe.ts` lists them): one status covers several causes.
 */
export function transcribeRefusal(status: number, body?: unknown): Words {
  const code =
    body && typeof body === "object"
      ? (body as { code?: unknown }).code
      : undefined;
  switch (code) {
    case "transcription_not_configured":
      return { key: "voice.refused.notConfigured" };
    case "cloud_off":
      return { key: "voice.refused.cloudOff" };
    case "engine_busy":
      return { key: "voice.refused.engineBusy" };
    case "engine_down":
      return { key: "voice.refused.engineDown" };
  }
  switch (status) {
    case 401:
      return { key: "voice.refused.signIn" };
    case 413:
      return { key: "voice.tooLong", vars: { limit: VOICE_MAX_WORDS } };
    case 415:
      return { key: "voice.refused.type" };
    case 429:
      return { key: "voice.refused.budget" };
    default:
      return { key: "voice.refused.other" };
  }
}

/** Reads the door's transcript; null when it answered no text. */
export function transcriptOf(body: unknown): string | null {
  if (!body || typeof body !== "object") return null;
  const text = (body as { text?: unknown }).text;
  return typeof text === "string" && text.trim() ? text.trim() : null;
}

/** The input's words after dictation: what was there, then what was said. */
export function withDictation(words: string, said: string): string {
  const before = words.trimEnd();
  return before ? `${before} ${said}` : said;
}

/** A file name for the recording, from the type the browser recorded. */
export function recordingFileName(mimeType: string): string {
  const sub = mimeType.split(";")[0]?.split("/")[1]?.trim();
  return `dictation.${sub && /^[a-z0-9]+$/.test(sub) ? sub : "webm"}`;
}

/**
 * The short code a cell is told when dictation fails (it draws its own
 * words): the command bar's cell and any module frame that declares `dictate`.
 */
export function dictationReason(
  problem: { key: string } | null
): FrameDictatedReason {
  if (problem?.key === "voice.denied") return "denied";
  if (
    problem?.key === "voice.noMicrophone" ||
    problem?.key === "voice.refused.notConfigured"
  )
    return "unavailable";
  return "failed";
}
