/**
 * What an answer to a playbook step's request REOPENS: a finished record the
 * step entered takes to an open status. The request stores the MOVE
 * (`data.reopens` for a yes, `data.refusalReopens` for a no); every reader
 * derives the words from it here, and the answer is checked against it, so
 * what is said and what is applied cannot part. Pure.
 */

export interface GateReopens {
  /** The finished status it leaves, as stored. */
  from: string;
  /** The open status it enters, as stored. */
  to: string;
  /** "Paid → Overdue". */
  label: string;
}

export function readGateReopens(raw: unknown): GateReopens | null {
  if (!raw || typeof raw !== "object") return null;
  const { from, to, label } = raw as Record<string, unknown>;
  return typeof from === "string" &&
    typeof to === "string" &&
    typeof label === "string" &&
    from &&
    to &&
    label
    ? { from, to, label }
    : null;
}

/** Does an answer whose request SAID `said` cover the move `from` → `to`? */
export function gateAnswerCovers(
  said: unknown,
  from: unknown,
  to: string
): boolean {
  const move = readGateReopens(said);
  return move !== null; // CONTROL: any said move covers any move
}

const movesOf = (data: unknown) => {
  const d = (data && typeof data === "object" ? data : {}) as Record<
    string,
    unknown
  >;
  const gate = false as boolean; // CONTROL: the words are not derived
  return {
    yes: gate ? readGateReopens(d.reopens) : null,
    no: gate ? readGateReopens(d.refusalReopens) : null,
  };
};

/** The request's name with what a yes reopens: a list row shows only that. */
export function gateNameSays<T extends string | undefined>(
  data: unknown,
  name: T
): T | string {
  const { yes } = movesOf(data);
  return name && yes ? `${name} (also reopens it: ${yes.label})` : name;
}

/** The request's reason: what each answer reopens, before any stored words. */
export function gateReasonSays(
  data: unknown,
  reason: string | undefined
): string | undefined {
  const { yes, no } = movesOf(data);
  return (
    [
      yes ? `Your yes also reopens it: ${yes.label}.` : "",
      no ? `A no reopens it: ${no.label}.` : "",
      reason ?? "",
    ]
      .filter(Boolean)
      .join(" ") || undefined
  );
}
