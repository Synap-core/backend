/**
 * THE WAIT (Waits plan W1, decision 8af27496 "Waits as one primitive"): one
 * row of the `waits` table — a SUBJECT (any status subject, plus a part: a
 * question's key, a stage) waits UNTIL one thing (the one `until` grammar,
 * `./until.ts`), THEN one effect runs through an existing door. It lapses at
 * `lapsesAt` (then `onLapse` runs), it remembers since when it waits, and it
 * ends ONCE in one of four states, each a compare-and-set from `waiting`
 * through the one write door (`waits-service`, `@synap/database`).
 *
 * Per object and one-shot = a Wait; a standing pattern = a Reaction (plan
 * decision W3). W1 ships the row, the grammar, the door and the evaluator:
 * nothing creates or fires a Wait yet.
 *
 * Pure: no run-time import.
 */
import type {
  TransitionCause,
  TransitionSubjectType,
} from "../lifecycle/index.js";

/** Where a Wait stands. `waiting` is the only state a Wait leaves. */
export const WAIT_STATES = [
  "waiting",
  "fired",
  "lapsed",
  "cancelled",
  "superseded",
] as const;
export type WaitState = (typeof WAIT_STATES)[number];

/**
 * How a Wait ended:
 *  - `fired`: what it waited for came, its `then` ran;
 *  - `lapsed`: `lapsesAt` came first, its `onLapse` ran;
 *  - `cancelled`: its owner, or the door that made it, stopped waiting;
 *  - `superseded`: a person moved the subject first (plan W9: a visible
 *    line, never a notification).
 */
export const WAIT_END_STATES = [
  "fired",
  "lapsed",
  "cancelled",
  "superseded",
] as const satisfies readonly WaitState[];
export type WaitEndState = (typeof WAIT_END_STATES)[number];

/** Is this state an end (every state but `waiting`)? */
export function isWaitEnded(state: string): state is WaitEndState {
  return (WAIT_END_STATES as readonly string[]).includes(state);
}

/**
 * What a Wait DOES when it fires or lapses: one effect, each through ONE
 * existing door (plan §2B, the 11 effects). W1 declares the names; the
 * effects themselves are written in W2 and later, beside R3's.
 */
export const WAIT_EFFECT_KINDS = [
  "resume",
  "close_ask",
  "release_link",
  "move_status",
  "advance_stage",
  "wake_session",
  "settle_stage_child",
  "settle_arms",
  "regrade_gate",
  // Criteria the AI judge could not grade, on a session that is not paused.
  "regrade_checks",
  "meet_outcome",
  "close_proposal",
  "stale_session",
  "notify",
  // A cron automation's slot came (S5b): its run starts through the run door
  // with the slot's claim, the poll's own (`schedule:<automationId>:<slotMs>`).
  "run_flow",
  // A record's declared date came: one `entity.date_reached` fact is owed.
  "record_date",
  // An unverified fact no verified copy settled in time: the person is asked.
  "ask_about_fact",
] as const;
export type WaitEffectKind = (typeof WAIT_EFFECT_KINDS)[number];

/**
 * One effect, as the row stores it (`then`, `on_lapse`): its kind, what it
 * acts on when that is not the Wait's own subject (`target`, R3: "effects take
 * an explicit target"), and its own parameters.
 */
export interface WaitEffect {
  kind: WaitEffectKind;
  target?: { subjectType: string; subjectId: string } | null;
  params?: Record<string, unknown> | null;
}

/** Is this a `WaitEffect` the door may store? */
export function isWaitEffect(v: unknown): v is WaitEffect {
  if (!v || typeof v !== "object" || Array.isArray(v)) return false;
  const e = v as Record<string, unknown>;
  if (
    typeof e.kind !== "string" ||
    !(WAIT_EFFECT_KINDS as readonly string[]).includes(e.kind)
  ) {
    return false;
  }
  const t = e.target;
  if (
    t != null &&
    (typeof t !== "object" ||
      typeof (t as Record<string, unknown>).subjectType !== "string" ||
      typeof (t as Record<string, unknown>).subjectId !== "string")
  ) {
    return false;
  }
  return (
    e.params == null ||
    (typeof e.params === "object" && !Array.isArray(e.params))
  );
}

/**
 * The `events.type` each Wait change appends, in the same transaction as the
 * change (`wait.created`, then one end): a Wait's history is durable.
 */
export const WAIT_EVENT_TYPES = {
  created: "wait.created",
  fired: "wait.fired",
  lapsed: "wait.lapsed",
  cancelled: "wait.cancelled",
  superseded: "wait.superseded",
} as const satisfies Record<"created" | WaitEndState, `wait.${string}`>;

/** The `events.subject_type` of a Wait's history rows. */
export const WAIT_EVENT_SUBJECT_TYPE = "wait";

/**
 * What may wait beyond the transition subjects: an `automation` waits for its
 * next cron slot (origin `schedule`, S5b). It is no transition subject (its
 * status moves leave no transition), so it is added HERE, for Waits only,
 * never to `TRANSITION_SUBJECT_TYPES`. The door's allowlist is both lists.
 * An `observation` waits for a verified copy of itself (origin
 * `unverified_fact`) before a person is asked about it.
 */
export const WAIT_ONLY_SUBJECT_TYPES = ["automation", "observation"] as const;
export type WaitOnlySubjectType = (typeof WAIT_ONLY_SUBJECT_TYPES)[number];
export type WaitSubjectType = TransitionSubjectType | WaitOnlySubjectType;

/** Does it only wait? Then it has no status, and is never paused on a hold. */
export function isWaitOnlySubjectType(
  subjectType: string
): subjectType is WaitOnlySubjectType {
  return (WAIT_ONLY_SUBJECT_TYPES as readonly string[]).includes(subjectType);
}

/** A Wait as the door reads and returns it (one `waits` row). */
export interface WaitRecord {
  id: string;
  /** The owner: the person the Wait acts for (its facts are read under them). */
  userId: string;
  workspaceId: string | null;
  subjectType: WaitSubjectType;
  subjectId: string;
  /** A part of the subject: a question's key, a stage; null = the subject itself. */
  subjectPart: string | null;
  /** The `until` ref in its one spelling (`waitUntilOf`). */
  untilRef: string;
  untilTo: string | null;
  /**
   * When the minute tick sends it: a `date:` Wait's due time; for any Wait,
   * a claim's or a deferred re-check's time (an effect that runs outside a
   * transaction); else null.
   */
  untilAt: Date | null;
  then: WaitEffect;
  lapsesAt: Date | null;
  onLapse: WaitEffect | null;
  /** Since when it waits: facts recorded before it are judged by the look-back table. */
  since: Date;
  state: WaitState;
  settledAt: Date | null;
  /** The recorded fact (an `events` row) that settled it, when one did. */
  settledEventId: string | null;
  /** Why it ended, a stable code (`met`, `lapsed`, `owner_stopped`...). */
  outcomeCode: string | null;
  /** The move or run that made the Wait, when one did (one cause record). */
  cause: TransitionCause | null;
  /** The door that made it (`hold`, `ask`, `link`...). */
  origin: string;
  createdAt: Date;
  updatedAt: Date;
}
