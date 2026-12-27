/**
 * A credential request's payload, `capability/add_credential` (Hub credential
 * POST) or `capability/update_credential` (PATCH), read in ONE place by the hand-over row
 * (`repair-setup.ts`), the setup projection and the approve executor. It never
 * holds a key: `newKeySecretId` points at the vault secret a person added.
 */
import type { UpdateCredentialInput } from "../capabilities/capability-connections.js";

export interface CredentialUpdateRequest {
  capabilityId: string;
  /** A new credential is asked for (`add_credential`): no `credentialId`. */
  adds: boolean;
  /** The credential to change; null when `adds`. */
  credentialId: string | null;
  name: string | null;
  /** A key was sent: the person adds it on the request. */
  needsKey: boolean;
  changes: Pick<
    UpdateCredentialInput,
    | "label"
    | "contextType"
    | "contextId"
    | "accountHint"
    | "isDefault"
    | "isPodWide"
  >;
  newKeySecretId: string | null;
  /** The secret was typed on this request, not picked from the vault. */
  newKeyIsNew: boolean;
}

const rec = (v: unknown): Record<string, unknown> =>
  v && typeof v === "object" && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : {};

export function isCredentialRequest(p: {
  targetType?: unknown;
  proposalType?: unknown;
}): boolean {
  return (
    p.targetType === "capability" &&
    (p.proposalType === "add_credential" ||
      p.proposalType === "update_credential")
  );
}

export function credentialUpdateRequest(
  data: unknown
): CredentialUpdateRequest | null {
  const outer = rec(data);
  const inner = rec(outer.data ?? outer);
  const { capabilityId } = inner;
  const adds = inner.adds === true;
  const credentialId =
    !adds && typeof inner.credentialId === "string" ? inner.credentialId : null;
  if (typeof capabilityId !== "string" || (!adds && !credentialId)) return null;
  return {
    capabilityId,
    adds,
    credentialId,
    name: typeof inner.name === "string" ? inner.name : null,
    needsKey: inner.needsKey === true,
    changes: rec(inner.changes) as CredentialUpdateRequest["changes"],
    newKeySecretId:
      typeof inner.newKeySecretId === "string" ? inner.newKeySecretId : null,
    newKeyIsNew: inner.newKeyIsNew === true,
  };
}

/**
 * Did `userId`, acting themselves, put this secret on the request? The last
 * revision that wrote the ref must be theirs and not an agent's.
 */
export function handedOverBy(
  revisionHistory: unknown,
  secretId: string,
  userId: string
): boolean {
  if (!Array.isArray(revisionHistory)) return false;
  for (let i = revisionHistory.length - 1; i >= 0; i--) {
    const entry = rec(revisionHistory[i]);
    const patch = rec(entry.patch);
    if (!("newKeySecretId" in patch)) continue;
    return (
      patch.newKeySecretId === secretId &&
      entry.by === userId &&
      !entry.actingAgentUserId
    );
  }
  return false;
}
