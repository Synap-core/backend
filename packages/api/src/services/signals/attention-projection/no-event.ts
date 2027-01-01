/**
 * What moves in the needs-you list with NO event to miss: time passes, or the
 * act that moves it records no fact a reaction hears. The tick brings these
 * right and counts them apart (`timed`), so `differences` is only what an
 * event should have moved. Whatever the cause, a badge that was wrong is still
 * counted (`wrongBadges`). Pure.
 *
 * An act listed here that gains a fact leaves this file with it.
 */

/** Folds a row enters and leaves as an agent works or falls quiet, or days pass. */
const TIMED_FOLDS: ReadonlySet<string> = new Set([
  "working",
  "stopped",
  "review_later",
]);

/** The parts of the access family by id (`access:<part>:...`) that open unheard. */
const OPENS_UNHEARD = [
  "issuer",
  "application",
  "key",
  "widen",
  "connection",
  "held-agent",
  "guides",
  "decisions",
  "landed:decision",
];
/** The parts that close unheard: no fact says it was approved or repaired. */
const CLOSES_UNHEARD = [
  "issuer",
  "application",
  "connection",
  "held-agent",
  "guides",
  "landed:automation",
  "landed:playbook",
];

const isPart = (key: string, parts: readonly string[]) =>
  parts.some((part) => key.startsWith(`access:${part}:`));

/** The fold a sessionless request's id names (`reviewLaterSuffix`). */
const withoutFold = (key: string) => key.replace("@review-later", "");

export function movesWithNoEvent(
  row: { kind: string; attentionKey: string },
  how: "missing" | "extra" | "moved",
  context: {
    /** `moved`: the fold it left and the fold it is in. */
    folds?: readonly [string, string];
    /** Keys of the rows that went the other way in the same comparison. */
    opposite?: ReadonlySet<string>;
    /** It was in the list before and had been settled. */
    settledBefore?: boolean;
  } = {}
): boolean {
  if (how === "moved")
    return (context.folds ?? []).some((f) => TIMED_FOLDS.has(f));
  switch (row.kind) {
    // An invite sent, accepted or expired is a log line only; an entity of a
    // retired goal kind appears or is converted; a runner stops to ask, or
    // nobody has run the session for a while.
    case "space-invite":
    case "convertible-goals":
    case "session-permission":
      return true;
    // Read, answered, or put off until later. A new one has its fact.
    case "notification":
      return how === "extra" || context.settledBefore === true;
    case "access-request":
      return isPart(
        row.attentionKey,
        how === "missing" ? OPENS_UNHEARD : CLOSES_UNHEARD
      );
    // The same request, seven days older: its id names its fold.
    case "proposal-cluster":
      return [...(context.opposite ?? [])].some(
        (key) =>
          key !== row.attentionKey &&
          withoutFold(key) === withoutFold(row.attentionKey)
      );
    default:
      return false;
  }
}
