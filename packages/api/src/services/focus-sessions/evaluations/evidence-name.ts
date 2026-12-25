/**
 * THE NAME A CHECK'S EVIDENCE GOES UNDER. An evidence check may expect a name
 * other than its own key (a metric's: `payment-matched` expects
 * `payment-reference`). An agent reads the key everywhere, so evidence posted
 * under the key counts too, and the expected name is said where it is missed.
 */
import type { SessionCriterion } from "@synap/playbooks";

type Checked = Pick<SessionCriterion, "key" | "check">;

/** The name it expects; null for a check that takes no evidence. */
export const evidenceNameOf = (c: Checked): string | null =>
  c.check.kind === "evidence" ? c.check.evidenceKey || c.key : null;

/**
 * What was posted for `c`: under the name it expects, else under its own key.
 * Never under a key that is the expected name of another check of the session
 * (`all`, graded ones included): that evidence is the other check's.
 */
export function evidenceFor<T>(
  c: Checked,
  posted: Readonly<Record<string, T>> | undefined,
  all: readonly Checked[]
): T | undefined {
  const name = evidenceNameOf(c);
  if (name === null || !posted) return undefined;
  if (Object.hasOwn(posted, name)) return posted[name];
  const isAnothers = all.some(
    (o) => o.key !== c.key && evidenceNameOf(o) === c.key
  );
  return isAnothers && Object.hasOwn(posted, c.key)
    ? posted[c.key]
    : undefined;
}

/** The most posted names a reason lists. */
const NAMES_SAID = 5;

/**
 * Why nothing was graded: the name expected, the other checks one post under
 * it answers, and what came instead.
 */
export function noEvidenceReason(
  c: Checked,
  posted: Readonly<Record<string, unknown>> | undefined,
  all: readonly Checked[]
): string {
  if (c.key) return "No evidence posted yet.";
  const names = Object.keys(posted ?? {});
  const name = evidenceNameOf(c);
  const also = all
    .filter((o) => o.key !== c.key && evidenceNameOf(o) === name)
    .map((o) => o.key);
  const none = `No evidence posted under "${name}"${also.length > 0 ? ` (it answers ${also.join(", ")} too)` : ""}`;
  if (names.length === 0) return `${none} yet.`;
  const more = names.length - NAMES_SAID;
  return `${none}; you posted: ${names.slice(0, NAMES_SAID).join(", ")}${more > 0 ? ` and ${more} more` : ""}.`;
}
