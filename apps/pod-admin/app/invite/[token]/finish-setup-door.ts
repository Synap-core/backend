/**
 * The ONE primary door of the invite's Done screen: "Finish setting up",
 * into `/welcome` (the member's setup). Signed out, the sign-in leads there.
 * An ownership invite has none: the new owner is an admin, whose setup is
 * `/start`, not the member's.
 */
import { signInHref } from "../../../lib/sign-in-href";

export function finishSetupHref({
  ownership,
  signedIn,
}: {
  ownership: boolean;
  signedIn: boolean;
}): string | null {
  if (ownership) return null;
  return signedIn ? "/welcome" : signInHref("/welcome");
}
