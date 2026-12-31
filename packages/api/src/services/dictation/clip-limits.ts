/**
 * THE ceiling of one clip sent to a speech engine: the pod engine's contract
 * (`pod-engine-client.ts`) and the IS / Groq / OpenAI upload limit. The
 * dictation door refuses above it; stored media keeps a lower one, below.
 */
export const SPEECH_CLIP_MAX_BYTES = 25 * 1024 * 1024;

/**
 * Stored media (`transcribeStoredMedia`, the Library light read): the same
 * ceiling less headroom, so a whole video upload stays under the provider's
 * limit once encoded. Kept at its historical 20 MB, which is why it is not
 * simply the constant above.
 */
export const SPEECH_STORED_MEDIA_MAX_BYTES =
  SPEECH_CLIP_MAX_BYTES - 5 * 1024 * 1024;
