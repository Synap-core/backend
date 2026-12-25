/**
 * The reading of an agent's ask to change a capability's credential
 * (`capability/update_credential`, filed by the Hub credential PATCH): which
 * credential, whether its key is to be replaced, and which other settings
 * change, read from the payload the pod stored. The payload never holds a key:
 * a person adds the new one on the request. Pure.
 */

export interface CredentialUpdateView {
  /** The credential's current name, or null when the payload has none. */
  name: string | null;
  /** The key is to be replaced: a person adds the new one on the request. */
  replacesKey: boolean;
  /** The other settings asked to change (their field names). */
  changes: string[];
}

const rec = (v: unknown): Record<string, unknown> | null =>
  v && typeof v === "object" && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : null;

/** The credential change asked for, or null when the payload names none. */
export function credentialUpdateView(
  payload: unknown
): CredentialUpdateView | null {
  const top = rec(payload);
  const inner = rec(top?.data) ?? top;
  if (typeof inner?.credentialId !== "string") return null;
  return {
    name:
      typeof inner.name === "string" && inner.name.trim()
        ? inner.name.trim()
        : null,
    replacesKey: inner.replacesKey === true,
    changes: Object.keys(rec(inner.changes) ?? {}),
  };
}
