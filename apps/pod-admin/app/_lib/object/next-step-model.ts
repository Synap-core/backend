/**
 * An object's NEXT STEP as pod admin draws it: the step's mark (the pod's one
 * reading, `objectNextMark`) and at most one act. Pod admin runs the pod, so
 * the acts it takes in place are lifecycle ones: Turn on, and a thing's move
 * to a status only a person may give it (a design's approval, `moveTo`,
 * through the governed status door with the status it was read in); a request to
 * decide opens its review here; any other step (an answer, a failure to look
 * at) is one door to the page that holds it: its session's, or the object's
 * own. A door the place already offers (the object's own page) is not drawn
 * twice.
 *
 * Pure.
 */

import { objectNextMark, type ObjectNext } from "@synap-core/types/units";
import {
  resolveProcessHealthLabel,
  resolveStatusLabel,
} from "@synap-core/types/vocabulary";
import type { StatusKind } from "../../(admin)/components/status-pill";
import { unitTonePill } from "../../(admin)/components/status-tone";

export type NextStepAct =
  /** The governed status door, pressed in place. */
  | { kind: "turn_on"; objectKind: "automation" | "playbook"; id: string }
  /**
   * A thing's move to a status only a person may give it, pressed in place
   * through the governed status door; `from` is the status it was read in
   * (the move's `expectedStatus`), so a stale page moves nothing.
   */
  | {
      kind: "move";
      entityId: string;
      profileSlug: string;
      from: string;
      to: string;
    }
  /** The request that waits for a decision. */
  | { kind: "review"; proposalId: string }
  /** The page here that holds the work: a session's, or the object's own. */
  | { kind: "open"; objectKind: string; id: string };

export interface NextStep {
  pill: { kind: StatusKind; label: string };
  /** The status read's own sentence (a thing's next move), when it has one. */
  line: string | null;
  act: NextStepAct | null;
  /** False when the step was not read, or could not be: a mark, no act. */
  measured: boolean;
}

/**
 * The next step of `object`, drawn in a list `row` or on the object's own
 * page. `undefined` (not read) and an unreadable move are `unmeasured`;
 * `null` (it needs nothing) draws nothing.
 */
export function nextStepOf(
  object: ObjectOfStep,
  next: ObjectNext | null | undefined,
  where: "row" | "itsPage"
): NextStep | null {
  const mark = objectNextMark(next);
  if (!mark) return null;
  const pill = {
    kind: unitTonePill(mark.tone),
    label: mark.healthReason
      ? resolveProcessHealthLabel({ reason: mark.healthReason })
      : resolveStatusLabel(mark.state),
  };
  if (!next || mark.state === "unmeasured") {
    return { pill, line: null, act: null, measured: false };
  }
  return {
    pill,
    line: lineOf(next.label, where),
    act: actOf(object, next, where),
    measured: true,
  };
}

/**
 * The status read's own sentence ("Next: In progress"). On the object's own
 * page the block is already titled "Next step", so its "Next: " lead is
 * dropped there (never "Next step: Next: In progress"); a list row has no
 * title and keeps it.
 */
function lineOf(
  label: string | undefined,
  where: "row" | "itsPage"
): string | null {
  const text = label?.trim() ?? "";
  const line = where === "itsPage" ? text.replace(/^Next:\s+/, "") : text;
  return line || null;
}

/**
 * The object a step is read for. A thing names its kind (`profileSlug`) and
 * the status it was read in, so a move only a person takes is offered in
 * place; without them that move is not offered.
 */
export interface ObjectOfStep {
  kind: string;
  id: string;
  profileSlug?: string | null;
  status?: string | null;
}

function actOf(
  object: ObjectOfStep,
  next: ObjectNext,
  where: "row" | "itsPage"
): NextStepAct | null {
  if (
    next.moveTo &&
    object.kind === "entity" &&
    object.profileSlug &&
    object.status
  ) {
    return {
      kind: "move",
      entityId: object.id,
      profileSlug: object.profileSlug,
      from: object.status,
      to: next.moveTo,
    };
  }
  if (
    next.action === "turn_on" &&
    (object.kind === "automation" || object.kind === "playbook")
  ) {
    // On its own page the header holds Turn on.
    return where === "row"
      ? { kind: "turn_on", objectKind: object.kind, id: object.id }
      : null;
  }
  if (next.action === "review" && next.proposalId) {
    return { kind: "review", proposalId: next.proposalId };
  }
  if (next.sessionId) {
    return { kind: "open", objectKind: "session", id: next.sessionId };
  }
  return where === "row"
    ? { kind: "open", objectKind: object.kind, id: object.id }
    : null;
}

/** A lifecycle option as `lifecycle.get` serves it (the fields read here). */
interface StepOption {
  key: string;
  category: string;
  humanOnly?: boolean;
}

/**
 * The kinds whose person-only "no" is offered beside the "yes": a decision
 * only, in this slice (founder D1, 21 Dec 2026). Another kind (a deal lost, a
 * snippet or an app retired) is a follow-up: a terminal move there wants a
 * confirm first.
 */
const DECLINE_IN_PLACE_KINDS: ReadonlySet<string> = new Set(["decision"]);

/**
 * The person's "no" beside a move only they may take into `done` (a
 * decision's Accept): the kind's first person-only `lost` option, offered as
 * the quiet second answer to the same question (Reject). Null for a kind
 * outside {@link DECLINE_IN_PLACE_KINDS}, when the move is not a person-only
 * `done`, or when the kind declares no person-only way out: the move stays
 * the one act. Pure; the options read from the declared lifecycle.
 */
export function declineOptionOf(
  profileSlug: string,
  options: readonly StepOption[],
  to: string
): string | null {
  if (!DECLINE_IN_PLACE_KINDS.has(profileSlug)) return null;
  const into = options.find((o) => o.key === to);
  if (!into?.humanOnly || into.category !== "done") return null;
  return (
    options.find((o) => o.humanOnly === true && o.category === "lost")?.key ??
    null
  );
}
