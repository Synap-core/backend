/**
 * What a frame holds that the pod does not have yet (frame contract 66). An
 * editor in a frame saves by itself a moment after each change; only the host
 * can hold a person who leaves its page in that moment.
 *
 *   frame → host   `synap:unsaved`  { state }
 *
 * `saved`: nothing is held. `saving`: it is on its way, so waiting helps.
 * `stuck`: it was refused or keeps failing, so only the person can decide.
 * A frame that never says it holds nothing. An older host ignores it.
 */
export const FRAME_UNSAVED_TYPE = "synap:unsaved" as const;

export const FRAME_UNSAVED_STATES = ["saved", "saving", "stuck"] as const;
export type FrameUnsavedState = (typeof FRAME_UNSAVED_STATES)[number];

/** The state a frame said, or null for any other message. */
export function parseFrameUnsaved(data: unknown): FrameUnsavedState | null {
  if (!data || typeof data !== "object" || Array.isArray(data)) return null;
  const { type, state } = data as Record<string, unknown>;
  return type === FRAME_UNSAVED_TYPE
    ? (FRAME_UNSAVED_STATES.find((s) => s === state) ?? null)
    : null;
}
