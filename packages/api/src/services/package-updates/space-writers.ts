/**
 * WHO CAN ACCEPT AN UPDATE OF A SPACE. The apply writes as a person of that
 * space (`resolveTarget`: owner, admin or editor), so a pod admin who is not
 * in a private one cannot, and its owner can. One answer, read by the notices
 * and by the owner's own door.
 */
import {
  and,
  db,
  eq,
  inArray,
  isNotNull,
  not,
  exists,
  personOfOwner,
  podMembers,
  users,
  workspaceMembers,
} from "@synap/database";
import type { PackageUpdateWaitsFor } from "@synap-core/types/package-updates";
import { resolvePodAdminUserIds } from "../capabilities/pod-owner.js";
import { ADOPT_WRITE_ROLES } from "../template-apply/resolve-target.js";

/** The space's owners who still are on this pod: a person, not removed. */
export async function presentOwners(
  workspaceIds: readonly string[]
): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>();
  if (workspaceIds.length === 0) return out;
  const rows = await db
    .select({
      workspaceId: workspaceMembers.workspaceId,
      userId: workspaceMembers.userId,
    })
    .from(workspaceMembers)
    .innerJoin(users, eq(users.id, workspaceMembers.userId))
    .where(
      and(
        inArray(workspaceMembers.workspaceId, [...workspaceIds]),
        eq(workspaceMembers.role, "owner"),
        eq(users.userType, "human"),
        not(
          exists(
            db
              .select({ id: podMembers.userId })
              .from(podMembers)
              .where(
                and(
                  eq(podMembers.userId, workspaceMembers.userId),
                  isNotNull(podMembers.removedAt)
                )
              )
          )
        )
      )
    );
  for (const r of rows)
    out.set(r.workspaceId, [...(out.get(r.workspaceId) ?? []), r.userId]);
  return out;
}

/** Of these ids, the people who still are on this pod; an agent's person. */
export async function presentPeople(ids: readonly string[]): Promise<string[]> {
  const out = new Set<string>();
  for (const id of ids) {
    const person = await personOfOwner(db, id);
    if (!person) continue;
    const [removed] = await db
      .select({ id: podMembers.userId })
      .from(podMembers)
      .where(
        and(eq(podMembers.userId, person), isNotNull(podMembers.removedAt))
      )
      .limit(1);
    if (!removed) out.add(person);
  }
  return [...out];
}

/**
 * Who may accept each space's update when no pod admin may: its present owner,
 * or nobody. A space an admin may write in is absent.
 */
export async function waitsForOf(
  workspaceIds: readonly string[]
): Promise<Map<string, PackageUpdateWaitsFor>> {
  const byAdmins = await spacesWritableBy(
    await resolvePodAdminUserIds(),
    workspaceIds
  );
  const rest = workspaceIds.filter((id) => !byAdmins.has(id));
  const owners = await presentOwners(rest);
  return new Map(rest.map((id) => [id, owners.has(id) ? "owner" : "nobody"]));
}

/** The spaces one of `userIds` may write in. */
export async function spacesWritableBy(
  userIds: readonly string[],
  workspaceIds: readonly string[]
): Promise<Set<string>> {
  if (userIds.length === 0 || workspaceIds.length === 0) return new Set();
  const rows = await db
    .select({
      workspaceId: workspaceMembers.workspaceId,
      role: workspaceMembers.role,
    })
    .from(workspaceMembers)
    .where(
      and(
        inArray(workspaceMembers.workspaceId, [...workspaceIds]),
        inArray(workspaceMembers.userId, [...userIds])
      )
    );
  return new Set(
    rows.filter((r) => ADOPT_WRITE_ROLES.has(r.role)).map((r) => r.workspaceId)
  );
}
