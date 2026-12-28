/**
 * The invite types THIS version can accept. `invites.type` is plain text: a row
 * written by a newer version (read after a rollback) may carry a type this one
 * has never heard of. Such an invite gives nothing: it is refused, and never
 * read as one of the types below.
 *
 * A door that makes an ACCOUNT for the invitee asks this before it makes one:
 * the accept door (`accept-invite-for.ts`) refuses too, but by then the account
 * would exist without a place in the pod.
 */
import type { InviteType } from "@synap/database/schema";
import { TRPCError } from "@trpc/server";

const KNOWN_INVITE_TYPES: Record<InviteType, true> = {
  workspace: true,
  pod: true,
  project: true,
  page: true,
};

export function isKnownInviteType(type: string): type is InviteType {
  return Object.hasOwn(KNOWN_INVITE_TYPES, type);
}

export const UNKNOWN_INVITE_TYPE_MESSAGE =
  "This pod cannot open this kind of invitation yet. Ask the person who sent it to update the pod or to send a new one.";

export function unknownInviteTypeError(): TRPCError {
  return new TRPCError({
    code: "PRECONDITION_FAILED",
    message: UNKNOWN_INVITE_TYPE_MESSAGE,
  });
}
