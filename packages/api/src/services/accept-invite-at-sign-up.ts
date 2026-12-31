/**
 * The invite a person accepts BY SIGNING UP, through Synap Cloud (the pod's
 * registration hook) or with a password (`POST /setup/accept-invite`): the
 * identity exists, and with this the pod user row and the one accept door
 * (`acceptInviteFor`).
 *
 * All or nothing: an invite that gives nothing (spent, expired, or a role its
 * inviter can no longer give) is `gone`, and leaves no user row. The caller
 * then removes the identity, so the email is free for the next invite. An
 * email holds one user row: a row left behind would keep the person out.
 */
import { db, eq } from "@synap/database";
import { users } from "@synap/database/schema";
import { TRPCError } from "@trpc/server";
import { createLogger } from "@synap-core/core";
import { ensureUserRow } from "../scripts/create-admin-user.js";
import { acceptInviteFor } from "../routers/workspaces/accept-invite-for.js";
import { findInviteByToken } from "../routers/workspaces/invite-token.js";
import { assertInviteStillGives } from "./invite-team-role.js";

const logger = createLogger({ module: "accept-invite-at-sign-up" });

export async function acceptInviteAtSignUp(args: {
  token: string;
  kratosIdentityId: string;
  email: string;
  name?: string;
}): Promise<"accepted" | "gone"> {
  const { token, kratosIdentityId: id, email, name } = args;
  const invite = await findInviteByToken(token);
  if (!invite || invite.expiresAt < new Date()) return "gone";
  // A page's accept needs no user row and may find its share ended: it goes
  // first, so a failed one leaves no row behind.
  if (invite.type === "page") {
    await acceptInviteFor(invite, { id, email });
    await ensureUserRow(id, email, name);
    return "accepted";
  }
  try {
    await assertInviteStillGives(invite);
  } catch (err) {
    if (err instanceof TRPCError) return "gone";
    throw err;
  }
  const known = await db.query.users.findFirst({
    where: eq(users.id, id),
    columns: { id: true },
  });
  await ensureUserRow(id, email, name);
  try {
    await acceptInviteFor(invite, { id, email });
  } catch (err) {
    // The accept is one transaction that ends the invite. The invite is gone:
    // they have joined, and only what follows it (a notice, a log line) failed.
    if (!(await findInviteByToken(token))) {
      logger.error(
        { err, inviteId: invite.id, userId: id },
        "The invite was accepted, but a step after it failed"
      );
      return "accepted";
    }
    // The role changed since it was asked above, or the write failed: nothing of
    // it is kept. A row this call made goes too; an account that was already
    // here is left as it was.
    if (!known) await db.delete(users).where(eq(users.id, id));
    if (err instanceof TRPCError) return "gone";
    throw err;
  }
  return "accepted";
}
