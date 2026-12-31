/**
 * The ONE place an invite link's token meets the database (decision B2:
 * tokens hashed at rest, migration 0353). Every door that receives a token —
 * the console's accept and create-account, the preview, the Synap Cloud and
 * passkey sign-ups through the Kratos registration gate — finds the invite
 * here, and every door that mints one stores it through
 * {@link inviteTokenColumns}.
 *
 * The lookup key is the token's SHA-256. EXPAND phase: the plaintext is still
 * written (the previous release reads it after a rollback), and a row with no
 * digest — made by that release — is still found by its plaintext.
 *
 * A pod or space invite can have several live links (0612): "Copy a new link"
 * keeps the digests of the ones already sent ({@link newLinkColumns}).
 */
import { createHash, randomBytes } from "node:crypto";
import {
  and,
  arrayContains,
  db,
  eq,
  invites,
  isNull,
  or,
} from "@synap/database";

export type InviteRow = typeof invites.$inferSelect;

/** SHA-256 (hex) of a link token: equals the 0353 backfill's SQL. */
export function inviteTokenDigest(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

/** A fresh link token: 32 random bytes, hex (shown once, then only its digest is read). */
export function newInviteToken(): string {
  return randomBytes(32).toString("hex");
}

/** What an insert or a regenerate stores for `token`. */
export function inviteTokenColumns(token: string): {
  token: string;
  tokenDigest: string;
} {
  return { token, tokenDigest: inviteTokenDigest(token) };
}

/** How many earlier links of one invite still open it, beside its newest. */
export const MAX_EARLIER_LINKS = 5;

/**
 * What "Copy a new link" stores when the earlier links must keep working (a
 * pod or space invite): the new token's digest, and the digests of the links
 * already out. The FIRST link (the emailed one, whose token the row still
 * holds) is always kept, then the latest others, `MAX_EARLIER_LINKS` in all.
 *
 * `token` is left alone on purpose: it stays one of the live tokens, it is the
 * one the Control Plane knows the invite by, and the new token is stored
 * nowhere in plain text.
 */
export function newLinkColumns(
  invite: Pick<InviteRow, "token" | "tokenDigest" | "earlierTokenDigests">,
  newToken: string
): { tokenDigest: string; earlierTokenDigests: string[] } {
  const first = inviteTokenDigest(invite.token);
  const others = [
    ...(invite.earlierTokenDigests ?? []),
    ...(invite.tokenDigest ? [invite.tokenDigest] : []),
  ].filter((digest) => digest !== first);
  return {
    tokenDigest: inviteTokenDigest(newToken),
    earlierTokenDigests: [first, ...others.slice(1 - MAX_EARLIER_LINKS)],
  };
}

/** The invite this link token opens, or undefined. A failed read throws. */
export async function findInviteByToken(
  token: string
): Promise<InviteRow | undefined> {
  const digest = inviteTokenDigest(token);
  return db.query.invites.findFirst({
    where: or(
      eq(invites.tokenDigest, digest),
      arrayContains(invites.earlierTokenDigests, [digest]),
      and(isNull(invites.tokenDigest), eq(invites.token, token))
    ),
  });
}
