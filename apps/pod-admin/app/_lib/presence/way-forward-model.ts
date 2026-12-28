/**
 * The way on after a pod refuses for want of a credential presented AT the
 * pod (a password, an email code or a passkey; a Synap Cloud sign-in never
 * counts). "Sign in again" is only true for someone who holds one: a person
 * who joined with Synap Cloud and has neither would loop on it for ever
 * (founder, 28 Dec 2026), so the action is chosen from what they hold
 * (`presence.factors`).
 */

/** The part of `presence.factors` that decides it. */
export interface PodCredentialFacts {
  passkeys: number;
  /** null: the sign-in service could not be read. */
  hasPassword: boolean | null;
}

export type WayForward =
  /** They hold a pod credential: signing in again with it works. */
  | {
      kind: "sign-in";
      via: "passkey" | "password" | "either" | "password-or-code";
    }
  /** They hold none: a passkey is the way, then back here. */
  | { kind: "add-passkey" }
  /** Unknown: say so, offer Try again and the pod sign-in. */
  | { kind: "unreadable" };

/**
 * `facts` null = the read failed. `recovering`: the person is resetting
 * because a factor is lost, so a passkey is never offered or named (it is
 * what they lost) and the pod's sign-in page offers its password and email code.
 */
export function wayForward(
  facts: PodCredentialFacts | null,
  opts: { recovering?: boolean } = {}
): WayForward {
  if (opts.recovering) return { kind: "sign-in", via: "password-or-code" };
  if (!facts) return { kind: "unreadable" };
  const passkey = facts.passkeys > 0;
  if (passkey && facts.hasPassword) return { kind: "sign-in", via: "either" };
  if (passkey) return { kind: "sign-in", via: "passkey" };
  if (facts.hasPassword) return { kind: "sign-in", via: "password" };
  if (facts.hasPassword === null) return { kind: "unreadable" };
  return { kind: "add-passkey" };
}
