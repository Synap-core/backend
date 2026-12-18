/**
 * THE HAND-BACK a session leads with (decision 79eb0b7b, D1): when an agent
 * stops for the person, the question it files may carry `did` (what it did)
 * and `show` (1-3 objects to look at, the first is the picture). The session
 * page draws that question ONCE, as the card above everything, and Needs you
 * below leaves it out. Pure: the rows are Needs you's own (`reviewRows`, the
 * session's asks in the pod's order).
 */

import { askHandBack, type AskHandBack } from "@synap-core/types/ask";
import type { ReviewRow } from "../../(admin)/review/_lib/review-rows";

/** One `show` ref as the owed read hands it over: named for the reader. */
export interface HandBackRef {
  kind: "entity" | "document" | "view" | "automation" | "playbook";
  id: string;
  /** Server-resolved under the reader's floor; absent when it has none. */
  title?: string;
}

export interface SessionHandBack {
  /** The ask row it is: answered through that row's own `AskAnswer`. */
  row: ReviewRow;
  handBack: AskHandBack<HandBackRef>;
  /** `show[0]`, the picture the card leads with. */
  hero: HandBackRef | null;
  /** The other refs, drawn as doors. */
  others: HandBackRef[];
}

/**
 * The hand-back the page leads with: the FIRST of the session's owed asks (in
 * the pod's order) whose ask carries `did` or `show`. Null when none does:
 * the card is then omitted and Needs you is drawn as before.
 */
export function sessionHandBack(
  rows: readonly ReviewRow[]
): SessionHandBack | null {
  for (const row of rows) {
    if (row.detail?.kind !== "ask") continue;
    const ask = row.detail.slot.ask as {
      did?: string | null;
      show?: readonly HandBackRef[] | null;
    } | null;
    const handBack = askHandBack<HandBackRef>(ask);
    if (!handBack) continue;
    const [hero = null, ...others] = handBack.show;
    return { row, handBack, hero, others };
  }
  return null;
}
