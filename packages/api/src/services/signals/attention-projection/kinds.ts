/**
 * Which stored kinds belong to a SESSION and which to a PERSON, and the key a
 * person's row is stored under.
 */
import type { SignalKind } from "../needs-you-union.js";

/** The kinds one session's recompute owns, and alone settles. */
export const SESSION_KINDS = [
  "owed-slot",
  "session-permission",
  "session-review",
] as const satisfies readonly SignalKind[];

/** Family → the one signal kind it owns (and alone settles). */
export const PERSON_FAMILIES = {
  proposal: "proposal-cluster",
  notification: "notification",
  access: "access-request",
  invite: "space-invite",
  convertible: "convertible-goals",
  capture: "capture",
} as const satisfies Record<string, SignalKind>;

export type PersonFamily = keyof typeof PERSON_FAMILIES;

export const isPersonFamily = (family: string): family is PersonFamily =>
  Object.hasOwn(PERSON_FAMILIES, family);

export const PERSON_KINDS: readonly SignalKind[] =
  Object.values(PERSON_FAMILIES);

/**
 * Two people can owe the same signal id (a pod admin's access request, the one
 * convertible-goals card), and the primary key is the attention key alone.
 */
export const personKey = (userId: string, signalId: string) =>
  `${signalId}|${userId}`;

export const signalIdOfPersonKey = (key: string) =>
  key.slice(0, key.lastIndexOf("|"));
