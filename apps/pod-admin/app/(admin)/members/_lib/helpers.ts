/**
 * Pure helpers shared across the Members page.
 */

import { ambientCatalogLocale, createT } from "@synap-core/types/i18n";
import { formatRelative } from "../../../../lib/format";
import { en, fr } from "./copy";

export type MemberRole = "owner" | "admin" | "editor" | "viewer";

/** Highest role first — the order the members list groups in. */
export const MEMBER_ROLES: readonly MemberRole[] = [
  "owner",
  "admin",
  "editor",
  "viewer",
];

/** One row of `workspaces.listPodMembers`. */
export type PodMember = {
  id: string;
  email: string;
  name: string | null;
  avatarUrl: string | null;
  primaryRole: MemberRole;
  workspaceCount: number;
  workspaces: Array<{
    id: string;
    name: string;
    role: string;
    joinedAt: Date | string;
  }>;
};

/** The spaces the members hold a seat in, by name (the Space chip). */
export function memberSpaces(
  members: readonly PodMember[]
): { id: string; name: string }[] {
  const byId = new Map<string, string>();
  for (const m of members) for (const w of m.workspaces) byId.set(w.id, w.name);
  return [...byId]
    .map(([id, name]) => ({ id, name }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * The people of one space (`?space=`, a space's People door), each grouped
 * under the role held THERE, not their highest one. null = everyone.
 */
export function membersOfSpace(
  members: readonly PodMember[],
  spaceId: string | null
): PodMember[] {
  if (!spaceId) return [...members];
  return members.flatMap((m) => {
    const seat = m.workspaces.find((w) => w.id === spaceId);
    return seat ? [{ ...m, primaryRole: seat.role as MemberRole }] : [];
  });
}

/**
 * People under the role each holds, in `order`; a role nobody holds is
 * absent. Which role that is (the pod's, or the chosen space's) is the
 * caller's (D4: the pod role; the space role when a space is chosen).
 */
export function groupByRole<R extends string>(
  members: readonly PodMember[],
  order: readonly R[],
  roleOf: (member: PodMember) => string
): Array<{ role: R; members: PodMember[] }> {
  return order
    .map((role) => ({
      role,
      members: members.filter((m) => roleOf(m) === role),
    }))
    .filter((g) => g.members.length > 0);
}

/** "expires in 3d", or "expired" once the moment has passed. */
export function inviteExpiry(expiresAt: Date | string): string {
  const t = createT(ambientCatalogLocale(), { en, fr });
  const at = expiresAt instanceof Date ? expiresAt : new Date(expiresAt);
  if (Number.isNaN(at.getTime())) return t("invite.noExpiry");
  if (at.getTime() <= Date.now()) return t("invite.expired");
  return t("invite.expires", { when: formatRelative(at) });
}
