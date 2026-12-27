/**
 * `sessions.openAsks` (frame contract 63): the questions waiting on the
 * viewer across a project's sessions (or a space's), LEAN. A list cell on a
 * project's Home reads it once and draws each row with the ask card's own
 * read (`sessions.ask {id, slot}`, the row's `sessionId` and `label`), so a
 * row carries only what names the question and finds it again: never the
 * ask's options, what the agent looked at or who asked.
 *
 * The pod reads `focusSessions.owed` (the owner floor: what the viewer owes,
 * on the sessions they own; drafts left out) and keeps only the slots that
 * carry an ask the person answers, in that read's order (oldest owed first).
 */

/** The most rows one `sessions.openAsks` answers (`limit`), and its default. */
export const SESSION_OPEN_ASKS_MAX_LIMIT = 50;
export const SESSION_OPEN_ASKS_DEFAULT_LIMIT = 20;
/**
 * The most owed slots the pod reads to find them: not every owed slot is an
 * ask, so it reads past `limit`. A read that comes back this full says its
 * `total` is a floor (`truncated`).
 */
export const SESSION_OPEN_ASKS_SCAN_MAX = 100;

/** One open question: the session it waits in and the slot that asks it. */
export interface SessionOpenAsk {
  sessionId: string;
  /** The session's display name; null when it has none. */
  sessionTitle: string | null;
  /** The slot's declared label: what `sessions.ask` names the slot by. */
  label: string;
  /**
   * The ask's stored version (an answer sends it back so a revised question
   * is refused); null when the slot has none, never defaulted.
   */
  askVersion: number | null;
}

export interface SessionOpenAsksAnswer {
  /** Oldest owed first, at most `limit`. */
  asks: SessionOpenAsk[];
  /** How many open asks the read found (`asks` may hold fewer). */
  total: number;
  /** `total` is a floor: the read hit `SESSION_OPEN_ASKS_SCAN_MAX`. */
  truncated?: true;
}

/** What the projection reads of one owed slot (`OwedSlot` in the pod). */
export interface OpenAskSlotRow {
  sessionId: string;
  sessionTitle?: string | null;
  label: string;
  /** How the person answers; absent on a slot that asks nothing. */
  ask?: unknown;
  askVersion?: number;
}

/**
 * The owed slots of one read → the lean answer: only a slot that carries an
 * ask (a deliverable with no question is not one the card can draw), in the
 * read's order, cut to `limit`. `scanned` is how many slots the read was
 * allowed: a read that full may have left asks out, so `truncated` says so.
 */
export function sessionOpenAsksAnswer(
  slots: readonly OpenAskSlotRow[],
  limit: number,
  scanned: number = SESSION_OPEN_ASKS_SCAN_MAX
): SessionOpenAsksAnswer {
  const asks: SessionOpenAsk[] = [];
  for (const slot of slots) {
    if (slot.ask == null || typeof slot.ask !== "object") continue;
    if (typeof slot.sessionId !== "string" || !slot.sessionId) continue;
    if (typeof slot.label !== "string" || !slot.label) continue;
    asks.push({
      sessionId: slot.sessionId,
      sessionTitle:
        typeof slot.sessionTitle === "string" ? slot.sessionTitle : null,
      label: slot.label,
      askVersion:
        typeof slot.askVersion === "number" && Number.isFinite(slot.askVersion)
          ? slot.askVersion
          : null,
    });
  }
  return {
    asks: asks.slice(0, Math.max(0, limit)),
    total: asks.length,
    ...(slots.length >= scanned ? { truncated: true as const } : {}),
  };
}
