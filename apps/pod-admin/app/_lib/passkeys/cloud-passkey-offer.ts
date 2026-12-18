/**
 * "Add a passkey for this pod", right after a Synap Cloud sign-in (founder's
 * ask, managed-pods wave, 17 Dec 2026): an account whose ONLY way in is
 * Synap Cloud is offered one calm, skippable step while the sign-in is
 * still fresh. Kratos' privileged window (15 min) is still open then, so
 * adding the passkey needs no second sign-in, which is the re-auth that
 * looped (investigation R1).
 *
 * Pure, so each condition is tested. Every condition reads what the pod
 * itself decided (`/api/account-recovery/status`), never a rule of its own:
 *  - `account.podHeldFactor === false`: the one account rule
 *    (`accountHasPodHeldFactor`: a password someone set, a passkey, unused
 *    recovery codes). Absent (an older pod) or true: no offer;
 *  - `session.cloudOnly`: this sign-in was Synap Cloud's;
 *  - `session.privileged`: inside the window, so no refresh is needed;
 *  - `session.canManage`: the pod's settings guard will accept the first
 *    factor (`decideCredentialChange`, `first_factor`).
 * And, on this browser: it can create a passkey, and the person did not
 * already say "Not now" for this account.
 *
 * A failed status read offers nothing: the step is an offer, never a gate
 * on the way in, so the person goes on to where they were going.
 */
import type { AccountRecoveryStatus } from "@synap-core/types/account-recovery";
import type { RecoveryCall } from "../../../lib/account-recovery";

export type CloudPasskeyOffer = "offer" | "continue";

export function cloudPasskeyOffer(input: {
  status: RecoveryCall<AccountRecoveryStatus>;
  /** This browser can create a passkey (`isPasskeySupported`). */
  passkeySupported: boolean;
  /** The person said "Not now" for this account on this browser. */
  skipped: boolean;
}): CloudPasskeyOffer {
  if (!input.status.ok) return "continue";
  const { session, account } = input.status.data;
  if (account?.podHeldFactor !== false) return "continue";
  if (!session.cloudOnly || !session.privileged || !session.canManage) {
    return "continue";
  }
  if (!input.passkeySupported || input.skipped) return "continue";
  return "offer";
}

/** Where "Not now" is remembered: per account, on this browser. */
export function cloudPasskeySkipKey(identityId: string): string {
  return `synap.cloudPasskeyStep.skipped.${identityId}`;
}

/** Read "Not now" for this account; storage that cannot be read is "not said". */
export function readCloudPasskeySkip(
  storage: Pick<Storage, "getItem"> | null,
  identityId: string
): boolean {
  try {
    return storage?.getItem(cloudPasskeySkipKey(identityId)) === "1";
  } catch {
    return false;
  }
}

/** Remember "Not now" for this account. A refused write only means it may ask again. */
export function rememberCloudPasskeySkip(
  storage: Pick<Storage, "setItem"> | null,
  identityId: string
): void {
  try {
    storage?.setItem(cloudPasskeySkipKey(identityId), "1");
  } catch {
    /* private mode or full: the step may show again next time */
  }
}
