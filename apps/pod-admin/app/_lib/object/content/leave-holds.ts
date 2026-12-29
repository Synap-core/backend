/**
 * Leaving by code. A link, Back and closing are heard where they happen
 * (`frame-unsaved.tsx`); a page opened with the router is not, so whoever
 * opens one over somebody's work asks here first; so does whoever draws
 * something else in the place of a frame on the same page.
 */

/** Takes the way out and answers true, or lets it be. */
export type LeaveHold = (go: () => void) => boolean;

const holds = new Set<LeaveHold>();

/** Hold who leaves, until the answer is called. */
export function addLeaveHold(hold: LeaveHold): () => void {
  holds.add(hold);
  return () => void holds.delete(hold);
}

/** Go, now or once whoever holds the person lets them. */
export function leaveBy(go: () => void): void {
  for (const hold of holds) if (hold(go)) return;
  go();
}
