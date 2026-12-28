/**
 * A NEEDS-YOU CARD ALWAYS HAS SOMETHING TO DO (decision ff90e1a7: "a need you
 * card with nothing to do is not a need you card, it should not even be
 * creatable").
 *
 * A {@link NeedsYouCard} is branded: no object literal satisfies it, so the
 * ONLY way to make one is {@link needsYouCard}, which refuses a missing action
 * or an unknown door. A row that can carry no action is not a card: it is a
 * {@link NeedsYouStatus}, shown on the session or the board
 * ({@link actionOrStatus}).
 *
 * Pure; its only runtime import is the dependency-free cannot-run leaf.
 */

import type { UnitTone } from "../units/state.js";
import {
  CANNOT_RUN_CODES,
  CANNOT_RUN_REASONS,
  type CannotRunCode,
} from "../vocabulary/cannot-run-words.js";

/** The doors that clear a held cannot-run reason, as the reasons name them. */
type CannotRunReasonDoor = Exclude<
  (typeof CANNOT_RUN_REASONS)[CannotRunCode]["door"],
  null
>;

/** The doors a card may open beside the cannot-run ones (keys, never URLs). */
const CARD_DOORS = [
  "session:hand-off",
  "session:cancel",
  "session:open",
  "session:review",
  "proposal:review",
  "access-request:allow",
  "invite:accept",
  "goals:convert",
  /** The row's own `target` (an object-nav address), opened as it is. */
  "target:open",
  /** The row's own `link`: a page of the pod, for a row about no object. */
  "link:open",
  /** Accept the `target` decision (the person's own status move). */
  "decision:accept",
  /** Pod admin's Pod health page. */
  "pod-admin:health",
  /** The person's connections page (a named account is opened by `target`). */
  "connections:open",
  /** The capabilities page, where an update is applied. */
  "capabilities:updates",
] as const;

export type NeedsYouDoor = CannotRunReasonDoor | (typeof CARD_DOORS)[number];

/** Every door a card may open. The cannot-run ones are read off the reasons. */
export const NEEDS_YOU_DOORS: readonly NeedsYouDoor[] = [
  ...new Set<NeedsYouDoor>([
    ...CANNOT_RUN_CODES.map((code) => CANNOT_RUN_REASONS[code].door).filter(
      (door): door is CannotRunReasonDoor => door !== null
    ),
    ...CARD_DOORS,
  ]),
];

export function isNeedsYouDoor(door: unknown): door is NeedsYouDoor {
  return (NEEDS_YOU_DOORS as readonly unknown[]).includes(door);
}

/** One answer a person can give on the card itself. */
export interface NeedsYouAnswer {
  /** What the answer is matched by (`askOptionKey` for an ask's option). */
  key: string;
  label: string;
  recommended: boolean;
  tone: UnitTone;
}

export type NeedsYouAction =
  | { kind: "answer"; question: string; answers: NeedsYouAnswer[] }
  | {
      kind: "door";
      door: NeedsYouDoor;
      label: string;
      secondary?: NeedsYouDoor[];
      /**
       * What the PRIMARY door opens when the row's `target` is not it (an
       * access request's id on a session's row). Mirrors `SessionBlock.fix.ref`.
       */
      ref?: string;
    };

declare const needsYouCardBrand: unique symbol;

/** A row that carries something to do. Made only by {@link needsYouCard}. */
export type NeedsYouCard<T> = T & {
  readonly action: NeedsYouAction;
  readonly [needsYouCardBrand]: true;
};

/** A row nothing can be done about here: a session or board status, never a card. */
export interface NeedsYouStatus {
  id: string;
  kind: string;
  title: string;
  why: string;
}

/** Why this action cannot make a card, or null when it can. */
function refusal(action: NeedsYouAction | null | undefined): string | null {
  if (!action) return "no action";
  if (action.kind === "answer") {
    return action.answers.length > 0 ? null : "no answer to give";
  }
  if (action.kind === "door") {
    const unknown = [action.door, ...(action.secondary ?? [])].find(
      (door) => !isNeedsYouDoor(door)
    );
    return unknown === undefined ? null : `unknown door "${String(unknown)}"`;
  }
  return "unknown action kind";
}

/** THE only constructor of a card. Throws when there is nothing to do. */
export function needsYouCard<T extends object>(
  base: T,
  action: NeedsYouAction
): NeedsYouCard<T> {
  const why = refusal(action);
  if (why) throw new Error(`needs-you card refused: ${why}`);
  return { ...base, action } as unknown as NeedsYouCard<T>;
}

/**
 * The card when there is something to do, else the status the row becomes.
 * An action that is given but invalid is a bug and throws, as in
 * {@link needsYouCard}: it is never quietly turned into a status.
 */
export function actionOrStatus<T extends NeedsYouStatus>(
  base: T,
  action: NeedsYouAction | null
): { card: NeedsYouCard<T> } | { status: NeedsYouStatus } {
  if (action) return { card: needsYouCard(base, action) };
  const { id, kind, title, why } = base;
  return { status: { id, kind, title, why } };
}

/**
 * Compile-time guard, checked by `tsc` (test files are not typechecked): an
 * object literal carrying an action is NOT a card. Dropping the brand makes
 * this line an error.
 */
type AssertFalse<T extends false> = T;
export type NeedsYouCardIsBranded = AssertFalse<
  { action: NeedsYouAction } extends NeedsYouCard<object> ? true : false
>;
