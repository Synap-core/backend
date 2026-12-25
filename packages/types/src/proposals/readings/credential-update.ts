/**
 * The reading of an agent's ask to add or change a capability's credential
 * (`capability/add_credential` and `capability/update_credential`, filed by the
 * Hub credential POST and PATCH): which credential, whether a person is to add
 * a key, and which settings it carries, read from the payload the pod stored. The payload never holds a key:
 * a person adds the new one on the request. Pure.
 */

export interface CredentialUpdateView {
  /** A new credential, not a change to one. */
  adds: boolean;
  /** The credential's name (its current one for a change), or null. */
  name: string | null;
  /** A person adds the key on the request. */
  needsKey: boolean;
  /** The other settings asked for (their field names). */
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
  const adds = inner?.adds === true;
  if (!adds && typeof inner?.credentialId !== "string") return null;
  if (!inner) return null;
  return {
    adds,
    name:
      typeof inner.name === "string" && inner.name.trim()
        ? inner.name.trim()
        : null,
    needsKey: inner.needsKey === true,
    changes: Object.keys(rec(inner.changes) ?? {}),
  };
}
