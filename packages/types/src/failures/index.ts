/**
 * `@synap-core/types/failures` — the ONE list of failure classes a failed
 * dispatch or a failed proposal-apply can carry.
 *
 * `data.failure.errorClass` is ONE field persisted by the pod and read by every
 * client, so it gets ONE table. It used to be written out four times: the union
 * in `connectors/external-dispatch.ts`, a hand-written `DUCK_CLASSES` Set in
 * `routers/proposals/failure-classification.ts`, the union + list in
 * `@synap-core/proposal-types/failureAction`, and the generated api-types. Each
 * copy could fall behind independently, and one did: relay's set held six
 * members while the pod wrote ten, so a `missing_field` row — the sharpest
 * class there is, the only one carrying a repair affordance — validated as
 * UNKNOWN on the phone and degraded to a regex over prose.
 *
 * Zero imports, so the pod, the api, the clients and relay can all reach it.
 *
 * Adding a class: add it HERE. The union derives; `DUCK_CLASSES` derives; the
 * client's `isFailureErrorClass` derives; and the coverage floor in
 * `resolveFailureAction.ts` fails the BUILD until the new class is classified
 * as actioned or deliberately un-actioned.
 */

/**
 * Every failure class, in the order the two classifiers reach for them.
 *
 * The first six, `rate_limited` and `provider_setup` are DISPATCH outcomes
 * (`classifyDispatchFailure`); the rest classify a proposal APPLY, or are the
 * send door's own refusal before it sends (`not_connected`); dispatch never
 * returns them. They share
 * one union deliberately — a second parallel enum would be a fork of the one
 * table both sides read.
 *
 *   auth           — the connection's credentials were refused    → RECONNECT
 *   no_connection  — nothing is connected for this yet            → CONNECT
 *   transient      — a temporary problem                          → RETRY
 *   permission     — needs a permission the actor does not hold
 *   target_missing — what it points at no longer exists
 *   kind_missing   — the kind it names is not available in the space it
 *                    was filed in (it may exist in another space)
 *   provider       — the other service refused it
 *   not_connected  — the person is not connected to the recipient on that
 *                    network (LinkedIn messages only 1st-degree connections)
 *                                                               → CONNECT FIRST
 *   do_not_contact — the recipient person is marked do not contact: the send
 *                    door refuses every message to them (founder, 2026-11-09)
 *                                                               → no action
 *   rate_limited   — the other service asked to wait (an HTTP 429): a retry
 *                    clears it, after the time it named        → WAIT, RETRY
 *   provider_setup — the other service refuses because something is not
 *                    switched on ON ITS SIDE (Google's "API has not been used
 *                    in project … enable it by visiting …"): whoever owns
 *                    that account turns it on                  → PROVIDER SETUP
 *   missing_field  — the request declared a parameter it never supplied → FILL
 *   validation     — the supplied values are not valid for the target
 *   conflict       — the target changed under the proposal (stale/duplicate)
 *   space_choice   — a connected service's records fit several spaces and the
 *                    person has not chosen one                  → CHOOSE A SPACE
 *   unknown        — classified by nobody. The honest answer, never a guess.
 */
export const FAILURE_ERROR_CLASSES = [
  "auth",
  "no_connection",
  "transient",
  "permission",
  "target_missing",
  "provider",
  "missing_field",
  "validation",
  "conflict",
  // Added 2026-11-02. A client built before it reads the value as unknown
  // (`isFailureErrorClass` → false) and falls back to its generic wording,
  // which stays true.
  "kind_missing",
  // Added 2026-11-03 (the channels send door), same rule as kind_missing.
  "not_connected",
  // Added 2026-11-09 (do-not-contact at the send door), same rule as
  // kind_missing: an older client reads it as unknown and says so.
  "do_not_contact",
  // Added 2026-12-18 (Sources wave 9783abbc, defect 5), same rule as
  // kind_missing. Both are DISPATCH outcomes: a 429 was `transient` before,
  // a provider-side setup refusal was `provider`.
  "rate_limited",
  "provider_setup",
  // Added 2026-12-24: a declared record kind fits several spaces and none is
  // chosen. Same rule as kind_missing; it was `conflict` before.
  "space_choice",
  "unknown",
] as const;

export type FailureErrorClass = (typeof FAILURE_ERROR_CLASSES)[number];

/** Is this raw JSONB string a `FailureErrorClass` this build knows? */
export function isFailureErrorClass(
  value: unknown
): value is FailureErrorClass {
  return (
    typeof value === "string" &&
    (FAILURE_ERROR_CLASSES as ReadonlyArray<string>).includes(value)
  );
}

/**
 * What a person does about a failed SOURCE (a connection that brings records
 * in: a sync run, a read): ONE remedy from this closed set, never a raw
 * error string (Sources wave 9783abbc, defect 5). Each remedy has at most one
 * action, drawn by the client:
 *
 *   reconnect      — the account is dead or absent: connect it again.
 *   provider_setup — something must be turned on on the provider's side (the
 *                    link to do it, when the provider named one).
 *   permission     — a permission the person can grant: its request is open.
 *   choose_space   — the records fit several spaces: the person picks one.
 *   rate_limit     — the provider asked to wait; the pod retries after it.
 *   temporary      — a temporary problem; the pod retries on its own.
 *   our_bug        — nothing the person does fixes it: the fault is Synap's
 *                    (founder default 1: a failure nobody classified is ours).
 */
export const SOURCE_REMEDIES = [
  "reconnect",
  "provider_setup",
  "permission",
  "choose_space",
  "rate_limit",
  "temporary",
  "our_bug",
] as const;

export type SourceRemedy = (typeof SOURCE_REMEDIES)[number];

/** Is this raw value a `SourceRemedy` this build knows? */
export function isSourceRemedy(value: unknown): value is SourceRemedy {
  return (
    typeof value === "string" &&
    (SOURCE_REMEDIES as ReadonlyArray<string>).includes(value)
  );
}

/**
 * class → remedy, TOTAL over `FailureErrorClass`: a class added above and not
 * placed here stops the build. `permission` is the one class whose remedy
 * depends on the failure itself (see {@link remedyOf}); it is listed here as
 * its remedy WITH a door.
 */
const REMEDY_OF_CLASS: Readonly<Record<FailureErrorClass, SourceRemedy>> = {
  auth: "reconnect",
  no_connection: "reconnect",
  not_connected: "reconnect",
  provider_setup: "provider_setup",
  permission: "permission",
  space_choice: "choose_space",
  rate_limited: "rate_limit",
  transient: "temporary",
  // Nothing the person can do: a wrong target, a refused value, a provider
  // refusal no setting explains, a class nobody could name. Ours to fix.
  target_missing: "our_bug",
  kind_missing: "our_bug",
  provider: "our_bug",
  do_not_contact: "our_bug",
  missing_field: "our_bug",
  validation: "our_bug",
  conflict: "our_bug",
  unknown: "our_bug",
};

/**
 * The ONE remedy of a source failure. `hasDoor` = the failure carries a fix the
 * person can perform (an enable link or an open enable request): a
 * `permission` refusal without one (a code skill the gate refuses, a
 * capability nobody can turn on from here) is ours, never "ask for a
 * permission" with nothing to ask.
 */
export function remedyOf(
  errorClass: FailureErrorClass,
  opts: { hasDoor: boolean }
): SourceRemedy {
  if (errorClass === "permission" && !opts.hasDoor) return "our_bug";
  return REMEDY_OF_CLASS[errorClass];
}

/**
 * remedy → whether it clears by itself, TOTAL over `SourceRemedy`: a remedy
 * added above and not placed here stops the build.
 */
const REMEDY_WAITS: Readonly<Record<SourceRemedy, boolean>> = {
  // The provider asked to wait; the pod retries after it.
  rate_limit: true,
  // A temporary problem; the pod retries on its own.
  temporary: true,
  // A person must act, or the fault is ours to fix: it is a failure.
  reconnect: false,
  provider_setup: false,
  permission: false,
  choose_space: false,
  our_bug: false,
};

/**
 * Whether a source failing with this remedy is WAITING rather than failed:
 * the failure clears by itself (a rate limit, a temporary problem) while the
 * source keeps progressing. The ONE derivation of the source's state word
 * ("Waiting", neutral) against "Failed" (Sources dogfood round 3, 19 Dec 2026:
 * a rate-limited source that was still bringing records in showed a red
 * "Failed"). Read by the Source page's state and the Sources grid alike.
 */
export function remedyWaits(remedy: SourceRemedy): boolean {
  return REMEDY_WAITS[remedy];
}
