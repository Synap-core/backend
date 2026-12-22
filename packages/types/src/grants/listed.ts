/**
 * A LISTED grant (a key list's `grants[]`) back into the editor and the write
 * door, losing nothing: its narrowing, its label and its role lineage
 * (`roleId` for a stored role, `presetId` for a built-in one). Its lifetime
 * is the key's, so the draft carries none.
 */
import {
  toGrantMintInput,
  type GrantDraft,
  type GrantMintInput,
} from "./draft.js";
import type { KeyAccessGrant } from "./summary.js";

export interface ListedGrantDraft extends GrantDraft {
  readonly roleId?: string;
  readonly presetId?: string;
}

export function grantToDraft(g: KeyAccessGrant): ListedGrantDraft {
  return {
    permissions: [...g.permissions],
    workspaceIds: g.workspaceIds ?? undefined,
    projectIds: g.projectIds ?? undefined,
    entityIds: g.entityIds ?? undefined,
    label: g.label ?? undefined,
    ...(g.roleId ? { roleId: g.roleId } : {}),
    ...(g.presetId ? { presetId: g.presetId } : {}),
  };
}

/** A draft's `apiKeys.setGrants` entry, keeping its role lineage. */
export function draftToGrantInput(
  d: ListedGrantDraft
): GrantMintInput["grant"] {
  const { grant } = toGrantMintInput({ ...d, expiresInDays: undefined });
  return {
    ...grant,
    ...(d.roleId ? { roleId: d.roleId } : {}),
    ...(d.presetId ? { presetId: d.presetId } : {}),
  };
}
