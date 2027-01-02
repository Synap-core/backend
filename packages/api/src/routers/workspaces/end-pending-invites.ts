/**
 * A removal ends the invites still waiting for the person: removed from the
 * pod (or their account deleted), every one; removed from one space, the ones
 * to that space, and that space leaves the pod invites that name it
 * (`invites.spaces`): the rest of their list stands. An invite sent afterwards
 * is a new decision and works.
 *
 * `endPendingInvitesOf` deletes the rows in the removal's own transaction. The
 * pod's row is what an accept reads (`findInviteByToken`), so every link of an
 * ended invite is dead once the removal commits, whatever the Control Plane
 * knows. `tellCpInvitesEnded` then tells the Control Plane, as a withdrawal
 * does; its silence changes nothing here.
 *
 * A page sent to the person by name is its share's to end
 * (`revokePageSharesOf`), with its invite.
 */
import {
  and,
  db,
  eq,
  drizzleSql,
  inArray,
  inviteAcceptances,
  invites,
  isReadOnlyInviteType,
  ne,
  not,
  users,
} from "@synap/database";
import { notifyCpInviteLifecycle } from "./helpers.js";

type Conn = Pick<typeof db, "select" | "delete" | "update">;

export type EndedInvite = Pick<
  typeof invites.$inferSelect,
  "id" | "type" | "token"
>;

const lowered = (email: string) => email.trim().toLowerCase();

/**
 * Every address the pod knows as this person's: their account's, and those of
 * the invites they accepted. Never one that is another account's today.
 */
async function addressesOf(conn: Conn, userId: string): Promise<string[]> {
  const [me] = await conn
    .select({ email: users.email })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);
  const own = me?.email ? [lowered(me.email)] : [];
  const accepted = await conn
    .select({ email: inviteAcceptances.invitedEmail })
    .from(inviteAcceptances)
    .where(eq(inviteAcceptances.userId, userId));
  const earlier = [
    ...new Set(accepted.map((row) => lowered(row.email))),
  ].filter((email) => !own.includes(email));
  if (earlier.length === 0) return own;
  const others = new Set(
    (
      await conn
        .select({ email: users.email })
        .from(users)
        .where(
          and(
            inArray(drizzleSql`lower(${users.email})`, earlier),
            ne(users.id, userId)
          )
        )
    ).map((row) => lowered(row.email))
  );
  return [...own, ...earlier.filter((email) => !others.has(email))];
}

const sentTo = (addresses: string[]) =>
  inArray(drizzleSql`lower(trim(${invites.email}))`, addresses);

/**
 * Take one space off the lists of the pod invites sent to these addresses.
 * It only takes away: the list loses that seat, and `role` becomes the lowest.
 */
async function takeSpaceOffLists(
  conn: Conn,
  addresses: string[],
  workspaceId: string
): Promise<void> {
  await conn
    .update(invites)
    .set({
      spaces: drizzleSql`(
        select coalesce(jsonb_agg(seat), '[]'::jsonb)
        from jsonb_array_elements(${invites.spaces}) as seat
        where seat->>'id' <> ${workspaceId}
      )`,
      // What a release that reads no list would give: never more than before.
      role: "viewer",
    })
    .where(
      and(
        sentTo(addresses),
        eq(invites.type, "pod"),
        drizzleSql`${invites.spaces} @> ${JSON.stringify([
          { id: workspaceId },
        ])}::jsonb`
      )
    );
}

/**
 * End the person's pending invites, in the transaction that removes them.
 * `from`: one space, or the whole pod. An invite to OWN the pod ends with a
 * removal the pod's owner makes, and only then: it is the owner's alone to
 * withdraw (`assertCanManageInvite`).
 */
export async function endPendingInvitesOf(
  conn: Conn,
  input: {
    userId: string;
    from: { workspaceId: string } | { pod: true; byPodOwner: boolean };
  }
): Promise<EndedInvite[]> {
  const addresses = await addressesOf(conn, input.userId);
  if (addresses.length === 0) return [];
  const { from } = input;
  if ("workspaceId" in from) {
    await takeSpaceOffLists(conn, addresses, from.workspaceId);
  }
  return conn
    .delete(invites)
    .where(
      and(
        sentTo(addresses),
        "workspaceId" in from
          ? and(
              eq(invites.type, "workspace"),
              eq(invites.workspaceId, from.workspaceId)
            )
          : and(
              inArray(invites.type, ["workspace", "pod", "project"]),
              from.byPodOwner
                ? undefined
                : not(and(eq(invites.type, "pod"), eq(invites.role, "owner"))!)
            )
      )
    )
    .returning({ id: invites.id, type: invites.type, token: invites.token });
}

/** After the removal committed. A project invite is pod-local: not told. */
export function tellCpInvitesEnded(
  ended: readonly EndedInvite[],
  actorUserId: string
): void {
  for (const { type, token } of ended) {
    if (isReadOnlyInviteType(type)) continue;
    void notifyCpInviteLifecycle({
      inviteToken: token,
      event: "revoked",
      actorUserId,
    });
  }
}
