/**
 * The spaces of a pod invitation that names them (`invites.spaces`, 0615): the
 * person who invites ticks spaces, each with "can edit" or "can view", and the
 * accept seats the invited person in those and no other.
 *
 * ONE rule, read three times: by the form (`workspaces.podInviteSpaces`), when
 * the invitation is sent (`assertMayInviteInto`) and when it is accepted or
 * previewed (`seatsStillGiven`). A space can be given by somebody who
 * could already bring a person into it by the older doors:
 *  - a space open to the pod: a pod owner or admin (the pod invitation's rule);
 *  - any space: one of its owners or admins (`mayAddPeople`, the rule of adding
 *    a member and of a one-space invitation).
 * Never a system space (pod-admin: a seat there is pod admin), never an
 * archived one.
 */
import {
  and,
  asc,
  db,
  inArray,
  isNull,
  isSystemWorkspace,
  listPodInviteSpaces,
  membershipHolderIds,
  workspaceMembers,
  workspaces,
} from "@synap/database";
import type { InviteSpaceSeat } from "@synap/database/schema";
import { TRPCError } from "@trpc/server";
import { isPodAdmin, mayAddPeople } from "../../utils/workspace-role.js";

export interface InviteSpace {
  id: string;
  name: string;
  description: string | null;
  /** Every member of the pod reads it, invited into it or not. */
  openToPod: boolean;
}

/** The spaces `inviterId` may bring a person into today, by name. */
export async function listInviteSpaces(
  inviterId: string
): Promise<InviteSpace[]> {
  const [podAdmin, open, seats] = await Promise.all([
    isPodAdmin(inviterId),
    listPodInviteSpaces(db),
    db
      .select({ id: workspaceMembers.workspaceId })
      .from(workspaceMembers)
      .where(inArray(workspaceMembers.userId, membershipHolderIds(inviterId))),
  ]);
  const openIds = new Set(open.map((space) => space.id));
  const ids = new Set([...openIds, ...seats.map((seat) => seat.id)]);
  if (ids.size === 0) return [];
  const rows = await db
    .select({
      id: workspaces.id,
      name: workspaces.name,
      description: workspaces.description,
      systemSlug: workspaces.systemSlug,
      settings: workspaces.settings,
    })
    .from(workspaces)
    .where(and(inArray(workspaces.id, [...ids]), isNull(workspaces.archivedAt)))
    .orderBy(asc(workspaces.name));
  const allowed = await Promise.all(
    rows.map(
      async (row) =>
        !isSystemWorkspace(row) &&
        ((podAdmin && openIds.has(row.id)) ||
          (await mayAddPeople({ actorId: inviterId, workspaceId: row.id })))
    )
  );
  return rows
    .filter((_, i) => allowed[i])
    .map(({ id, name, description }) => ({
      id,
      name,
      description,
      openToPod: openIds.has(id),
    }));
}

/** Refuses the whole invitation when one of its spaces is not theirs to give. */
export async function assertMayInviteInto(
  inviterId: string,
  seats: readonly InviteSpaceSeat[]
): Promise<void> {
  const given = new Set((await listInviteSpaces(inviterId)).map((s) => s.id));
  if (seats.every((seat) => given.has(seat.id))) return;
  throw new TRPCError({
    code: "FORBIDDEN",
    message:
      "You can’t invite people into one of these spaces. Nothing was sent.",
  });
}

/**
 * What a named list still gives: a space deleted or archived since, or one the
 * inviter may no longer invite into, is left out and the rest stands.
 */
export async function seatsStillGiven(invite: {
  invitedBy: string;
  spaces: readonly InviteSpaceSeat[];
}): Promise<Array<InviteSpaceSeat & { name: string }>> {
  const roles = new Map(invite.spaces.map((seat) => [seat.id, seat.role]));
  return (await listInviteSpaces(invite.invitedBy)).flatMap(({ id, name }) => {
    const role = roles.get(id);
    return role ? [{ id, name, role }] : [];
  });
}

/**
 * A new link for a named list asks the same of whoever asks for it: every space
 * in it must be theirs to give. A space deleted or archived since gives nobody
 * anything, so it is not asked about.
 */
export async function assertMayRenewInviteInto(
  userId: string,
  seats: readonly InviteSpaceSeat[]
): Promise<void> {
  if (seats.length === 0) return;
  const live = await db
    .select({ id: workspaces.id })
    .from(workspaces)
    .where(
      and(
        inArray(
          workspaces.id,
          seats.map((seat) => seat.id)
        ),
        isNull(workspaces.archivedAt)
      )
    );
  const liveIds = new Set(live.map((space) => space.id));
  await assertMayInviteInto(
    userId,
    seats.filter((seat) => liveIds.has(seat.id))
  );
}

/**
 * The invitation's one `role` when it names its spaces: what a release that does
 * not read the list would give, and it gives it in EVERY space open to the pod.
 * So "editor" only when each of those is in the list as editor, else "viewer".
 * It is also what the email says.
 */
export async function roleOfSeats(
  seats: readonly InviteSpaceSeat[]
): Promise<InviteSpaceSeat["role"]> {
  const editor = new Set(
    seats.filter((seat) => seat.role === "editor").map((seat) => seat.id)
  );
  const open = await listPodInviteSpaces(db);
  return seats.length > 0 && open.every((space) => editor.has(space.id))
    ? "editor"
    : "viewer";
}
