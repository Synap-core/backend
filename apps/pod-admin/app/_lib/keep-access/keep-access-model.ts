/**
 * "Keep your access": the pure decisions behind the shared component
 * (`KeepYourAccess`) and the quiet pointers to it. The ways-in RULE itself is
 * not here: it stays in `_lib/presence/ways-in/ways-in-model.ts`
 * (`securityNudge`, `nudgeMarks`); this file only says where the pointer
 * leads and whether the password backup is offered.
 *
 * Password backup (founder-validated plan, 22 Dec 2026): a person who signs
 * in with Synap Cloud and holds no password of their own is offered one, so
 * they can still reach their pod if Synap Cloud has a problem. The two facts
 * come from the pod (`presence.factors`: `cloudLinked`, `hasPassword`, the
 * caller's own, null when unmeasured). A FAILED read, or a null, is its own
 * state: never "has a password" and never "has none".
 */
import type { ConsoleRole } from "../../../lib/route-policy";
import type { QueryLike } from "../../proposal/[id]/proposal-session-model";
import {
  WAYS_IN_HREF,
  type PresenceFactorsRead,
} from "../presence/ways-in/ways-in-model";

/** The last chapter of the admin's journey (revisitable once it is done). */
export const KEEP_ACCESS_ADMIN_HREF = "/start/access";

/** The anchor of the password card on the person's Security page. */
export const PASSWORD_ANCHOR = "password";

/** The one door to the password card. */
export const PASSWORD_HREF = `/settings/security#${PASSWORD_ANCHOR}`;

/** Where a quiet "Keep your access" pointer leads: the last chapter for an admin, the person's own Security page for a member. */
export function keepAccessHref(role: ConsoleRole): string {
  return role === "admin" ? KEEP_ACCESS_ADMIN_HREF : WAYS_IN_HREF;
}

export type PasswordOffer =
  | { kind: "loading" }
  | { kind: "failed" }
  /** Nothing to offer: a password is held, or no Synap Cloud sign-in. */
  | { kind: "none" }
  | { kind: "offer" };

export function passwordOffer(
  read: QueryLike<Pick<PresenceFactorsRead, "hasPassword" | "cloudLinked">>
): PasswordOffer {
  if (read.error != null) return { kind: "failed" };
  if (read.isLoading || !read.data) return { kind: "loading" };
  // null = the pod could not read the sign-in service: unmeasured, so a
  // failed read with a retry, never "has none".
  if (read.data.hasPassword === null || read.data.cloudLinked === null) {
    return { kind: "failed" };
  }
  return read.data.cloudLinked && !read.data.hasPassword
    ? { kind: "offer" }
    : { kind: "none" };
}
