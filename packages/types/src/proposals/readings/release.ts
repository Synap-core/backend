/**
 * The reading of an agent's ask that a document version become the
 * document's next RELEASE (`document/release`, filed by the pod's
 * `proposeDocumentRelease`; versions plan b24e4f1a: an agent proposes a
 * release, only a person promotes). What the person approves is that one
 * version: which one (its id, when it was saved) and the label the agent
 * suggests, read from the payload the pod stored (`data.release`), never
 * guessed. The release NUMBER is not part of it: the pod gives the next one
 * when the person approves. Pure.
 */

export interface ReleaseRequestView {
  /** The `document_versions` row asked to become the release. */
  versionId: string;
  /** When that version was saved (ISO), or null when the payload has none. */
  savedAt: string | null;
  /** The label the agent suggests ("Pricing agreed"), or null. */
  label: string | null;
}

const rec = (v: unknown): Record<string, unknown> | null =>
  v && typeof v === "object" && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : null;

const text = (v: unknown): string | null =>
  typeof v === "string" && v.trim() ? v.trim() : null;

/** The version asked to be released, or null when the payload names none. */
export function releaseRequestView(
  payload: unknown
): ReleaseRequestView | null {
  const top = rec(payload);
  const release = rec(top?.release) ?? rec(rec(top?.data)?.release);
  const versionId = text(release?.versionId);
  if (!release || !versionId) return null;
  const savedAt = text(release.savedAt);
  return {
    versionId,
    savedAt: savedAt && Number.isFinite(Date.parse(savedAt)) ? savedAt : null,
    label: text(release.label),
  };
}
