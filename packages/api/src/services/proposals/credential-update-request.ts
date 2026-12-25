/**
 * A `capability/update_credential` request's payload (filed by the Hub
 * credential PATCH), read in ONE place by the hand-over row
 * (`repair-setup.ts`), the setup projection and the approve executor. It never
 * holds a key: `newKeySecretId` points at the vault secret a person added.
 */
import type { UpdateCredentialInput } from "../capabilities/capability-connections.js";

export interface CredentialUpdateRequest {
  capabilityId: string;
  credentialId: string;
  name: string | null;
  replacesKey: boolean;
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

export function isCredentialUpdate(p: {
  targetType?: unknown;
  proposalType?: unknown;
}): boolean {
  return (
    p.targetType === "capability" && p.proposalType === "update_credential"
  );
}

export function credentialUpdateRequest(
  data: unknown
): CredentialUpdateRequest | null {
  const outer = rec(data);
  const inner = rec(outer.data ?? outer);
  const { capabilityId, credentialId } = inner;
  if (typeof capabilityId !== "string" || typeof credentialId !== "string") {
    return null;
  }
  return {
    capabilityId,
    credentialId,
    name: typeof inner.name === "string" ? inner.name : null,
    replacesKey: inner.replacesKey === true,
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
