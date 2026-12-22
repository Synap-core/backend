/**
 * A module frame's DICTATION (frame contract 54; founder, Dec 2026: a
 * microphone in the room). A frame runs in a sandboxed iframe that cannot
 * record audio, so the HOST owns the microphone and the pod's one
 * transcription door, and only the transcript crosses to the frame. The
 * command bar's cell solved it first (frame contract 52, `command-bar.ts`);
 * this is the same vocabulary for ANY module frame that DECLARES it:
 *
 *   host → frame  `synap:dictation`  { state: "available" | "unavailable" }
 *   frame → host  `synap:dictate`    { action: "start" | "stop" | "cancel" }
 *   host → frame  `synap:dictated`   { state, text?, reason? }
 *
 * The capability is the live op `dictate` a cell lists in its declared
 * `writes` (as `document.room` or `chat.send`), stored only from a renderer
 * bundle from Synap. A frame whose cell does not declare it is never sent
 * `dictation` and its `dictate` is never answered.
 *
 * `dictation` is posted once the frame has started, and again when it
 * changes: it says whether the host takes a dictate request (a cell draws
 * its microphone only after an `available`). The host answers a `start` with
 * `listening`, then (after `stop`) `transcribing`, then `idle` with `text`
 * (the words to add at the cursor), or `error` with a short `reason` code
 * the cell draws its own words for. The host stops the recording when the
 * frame stops. Audio never leaves the host.
 *
 * The vocabulary (actions, states, reasons, the text's limit) is THIS file's
 * and the command bar's names re-export it: one list, two message families.
 *
 * Pure and dependency-free apart from the live-op name.
 */

import { FRAME_DICTATE_OP } from "./live-room.js";

export { FRAME_DICTATE_OP };

/** Host → frame: whether the host takes a dictate request. */
export const FRAME_DICTATION_TYPE = "synap:dictation" as const;
/** Frame → host: start, stop or cancel the host's dictation. */
export const FRAME_DICTATE_TYPE = "synap:dictate" as const;
/** Host → frame: where the dictation is. */
export const FRAME_DICTATED_TYPE = "synap:dictated" as const;

/**
 * Frame → host: "tell me whether you take a dictate request". A frame can
 * mount after the host's first `synap:dictation` (the room mounts once its
 * channel has loaded), so it asks; the host answers with `synap:dictation`
 * for that frame, only when its cell declares `dictate`.
 */
export const FRAME_DICTATION_ASK_TYPE = "synap:dictation:ask" as const;

/** The dictation messages, in the frame contract's shape. */
export const FRAME_DICTATION_MESSAGE_TYPES = [
  FRAME_DICTATION_TYPE,
  FRAME_DICTATION_ASK_TYPE,
  FRAME_DICTATE_TYPE,
  FRAME_DICTATED_TYPE,
] as const;

/** Most characters of dictated words one `dictated` carries. */
export const FRAME_DICTATED_MAX = 2000;

/** What the frame may ask of the host's dictation. */
export const FRAME_DICTATE_ACTIONS = ["start", "stop", "cancel"] as const;
export type FrameDictateAction = (typeof FRAME_DICTATE_ACTIONS)[number];

/** Whether the host can take a dictate request. */
export const FRAME_DICTATION_STATES = ["available", "unavailable"] as const;
export type FrameDictation = (typeof FRAME_DICTATION_STATES)[number];

/** Where the host's dictation is, as the frame is told. */
export const FRAME_DICTATED_STATES = [
  "idle",
  "listening",
  "transcribing",
  "error",
] as const;
export type FrameDictatedState = (typeof FRAME_DICTATED_STATES)[number];

/** Short reason codes of an `error` (the cell draws its own words). */
export const FRAME_DICTATED_REASONS = [
  "denied",
  "unavailable",
  "failed",
] as const;
export type FrameDictatedReason = (typeof FRAME_DICTATED_REASONS)[number];

/** Host → frame. */
export interface FrameDictationMessage {
  type: typeof FRAME_DICTATION_TYPE;
  state: FrameDictation;
}

/** Frame → host. */
export interface FrameDictationAskMessage {
  type: typeof FRAME_DICTATION_ASK_TYPE;
}

/** Frame → host. */
export interface FrameDictateMessage {
  type: typeof FRAME_DICTATE_TYPE;
  action: FrameDictateAction;
}

/** Host → frame. `text` only with `idle` (the words to add); `reason` only with `error`. */
export interface FrameDictatedMessage {
  type: typeof FRAME_DICTATED_TYPE;
  state: FrameDictatedState;
  text?: string;
  reason?: FrameDictatedReason;
}

const isRecord = (data: unknown): data is Record<string, unknown> =>
  !!data && typeof data === "object" && !Array.isArray(data);

/**
 * The action of a frame's dictate request (the `type` is the caller's): one
 * known `action`, else null. Shared by the command bar's parser.
 */
export function dictateActionOf(
  m: Record<string, unknown>
): FrameDictateAction | null {
  return FRAME_DICTATE_ACTIONS.find((a) => a === m.action) ?? null;
}

/** The `{ state, text?, reason? }` a dictated message carries, built to the rules. */
export function dictatedFields(
  state: FrameDictatedState,
  extra: { text?: string; reason?: FrameDictatedReason } = {}
): { state: FrameDictatedState; text?: string; reason?: FrameDictatedReason } {
  const text =
    state === "idle" && typeof extra.text === "string" && extra.text.length > 0
      ? extra.text.slice(0, FRAME_DICTATED_MAX)
      : null;
  const reason = state === "error" ? extra.reason : undefined;
  return {
    state,
    ...(text ? { text } : {}),
    ...(reason ? { reason } : {}),
  };
}

/**
 * The fields of a host's dictated message as the frame reads them, or null
 * when they are off-contract (the `type` is the caller's): a known `state`;
 * `text` (idle only) a non-empty string within `FRAME_DICTATED_MAX`;
 * `reason` (error only) a known code. Shared by the command bar's parser.
 */
export function dictatedFieldsOf(
  m: Record<string, unknown>
): ReturnType<typeof dictatedFields> | null {
  const state = FRAME_DICTATED_STATES.find((s) => s === m.state);
  if (!state) return null;
  if (
    m.text !== undefined &&
    (state !== "idle" ||
      typeof m.text !== "string" ||
      m.text.length === 0 ||
      m.text.length > FRAME_DICTATED_MAX)
  )
    return null;
  const reason = FRAME_DICTATED_REASONS.find((r) => r === m.reason);
  if (m.reason !== undefined && (state !== "error" || !reason)) return null;
  return dictatedFields(state, {
    text: m.text as string | undefined,
    reason,
  });
}

/** The message the host posts for whether it takes a dictate request. */
export function frameDictationMessage(
  state: FrameDictation
): FrameDictationMessage {
  return { type: FRAME_DICTATION_TYPE, state };
}

/** A host's `dictation` message as the frame reads it, or null when it is not one. */
export function parseFrameDictation(
  data: unknown
): FrameDictationMessage | null {
  if (!isRecord(data) || data.type !== FRAME_DICTATION_TYPE) return null;
  const state = FRAME_DICTATION_STATES.find((s) => s === data.state);
  return state ? frameDictationMessage(state) : null;
}

/** A frame's ask for the host's dictation state, or null: exactly the type (extra keys are dropped). */
export function parseFrameDictationAsk(
  data: unknown
): FrameDictationAskMessage | null {
  if (!isRecord(data) || data.type !== FRAME_DICTATION_ASK_TYPE) return null;
  return { type: FRAME_DICTATION_ASK_TYPE };
}

/**
 * A frame's dictate request, or null: exactly the type and one known
 * `action`. A frame is stored code the host does not trust; anything else
 * (an unknown action included) is dropped.
 */
export function parseFrameDictate(data: unknown): FrameDictateMessage | null {
  if (!isRecord(data) || data.type !== FRAME_DICTATE_TYPE) return null;
  const action = dictateActionOf(data);
  return action ? { type: FRAME_DICTATE_TYPE, action } : null;
}

/**
 * The message the host posts for the dictation's state. `text` is kept only
 * with `idle` and non-empty, cut at `FRAME_DICTATED_MAX`; `reason` only with
 * `error`.
 */
export function frameDictatedMessage(
  state: FrameDictatedState,
  extra: { text?: string; reason?: FrameDictatedReason } = {}
): FrameDictatedMessage {
  return { type: FRAME_DICTATED_TYPE, ...dictatedFields(state, extra) };
}

/** A host's `dictated` message as the frame reads it, or null when it is not one. */
export function parseFrameDictated(data: unknown): FrameDictatedMessage | null {
  if (!isRecord(data) || data.type !== FRAME_DICTATED_TYPE) return null;
  const fields = dictatedFieldsOf(data);
  return fields ? { type: FRAME_DICTATED_TYPE, ...fields } : null;
}

/** Whether a cell's declared writes ask for dictation (`dictate`). */
export function declaresFrameDictation(writes: unknown): boolean {
  return (
    Array.isArray(writes) &&
    writes.some(
      (w) =>
        !!w &&
        typeof w === "object" &&
        !Array.isArray(w) &&
        (w as { op?: unknown }).op === FRAME_DICTATE_OP
    )
  );
}

/**
 * May a host take this cell's dictate requests? Only when its stored row (as
 * `widgetDefinitions.get` answers it) declares `dictate` AND is still as a
 * person installed it (`trustLevel: "installed"`): only a renderer bundle
 * from Synap may store a live op, and any other write over that row demotes
 * it. The same rule as `cellMaySendChat`.
 */
export function cellMayDictate(row: unknown): boolean {
  if (!isRecord(row)) return false;
  return row.trustLevel === "installed" && declaresFrameDictation(row.writes);
}
