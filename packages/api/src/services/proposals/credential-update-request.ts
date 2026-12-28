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
  };
}

/**
 * The revision entry by which `userId`, acting themselves, put this secret on
 * the request: the last entry that wrote the ref must be theirs and not an
 * agent's. Null when there is none.
 */
function handedOverEntry(
  revisionHistory: unknown,
  secretId: string,
  userId: string
): Record<string, unknown> | null {
  if (!Array.isArray(revisionHistory)) return null;
  for (let i = revisionHistory.length - 1; i >= 0; i--) {
    const entry = rec(revisionHistory[i]);
    const patch = rec(entry.patch);
    if (!("newKeySecretId" in patch)) continue;
    return patch.newKeySecretId === secretId &&
      entry.by === userId &&
      !entry.actingAgentUserId
      ? patch
      : null;
  }
  return null;
}

/** Did `userId`, acting themselves, put this secret on the request? */
export function handedOverBy(
  revisionHistory: unknown,
  secretId: string,
  userId: string
): boolean {
  return handedOverEntry(revisionHistory, secretId, userId) !== null;
}

/**
 * Did that same hand-over type the key new on this request? Read from the
 * person's own entry, never from the request's merged data, which the author
 * may revise.
 */
export function handedOverAsNew(
  revisionHistory: unknown,
  secretId: string,
  userId: string
): boolean {
  return (
    handedOverEntry(revisionHistory, secretId, userId)?.newKeyIsNew === true
  );
}
