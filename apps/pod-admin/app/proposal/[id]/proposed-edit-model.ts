/**
 * A waiting text edit of a document, as the document's own editor draws it
 * (frame contract 54, plan 8516bc85 slice 2). Pure.
 *
 * The editor is handed the stored body (`before`), the body once approved
 * (`after`) and, when the change can be decided part by part, its hunks. All
 * of them come from the ONE hunk model the diff page decides with
 * (`hunkReviewOf`, `placeRegions`): this file computes nothing the diff page
 * does not, so what the editor marks is what the bar sends.
 *
 *   hunks     the change splits into hunks that are exact: the editor marks
 *             each, the person stages them, the bar sends them.
 *   whole     one change (`one-change`): the editor draws it as one
 *             suggestion and the bar decides it whole.
 *   null      anything else: the diff page draws it (the request is not a
 *             plain text edit, was drafted on another revision, a region does
 *             not place, a change is not exact). A change is never hidden.
 */

import type { CellFrameProposedHunk } from "@synap-core/types/cell-bridge";
import type { DocumentChange } from "../../_lib/object/content/document-changes-model";
import { hunkReviewOf, type HunkDecision } from "./document-hunks-model";
import { placeRegions } from "./place-regions";

export interface ProposedEdit {
  /** The stored body the change was computed on. */
  before: string;
  /** The body once approved. */
  after: string;
  /** The parts the person decides one by one; null: decided whole. */
  hunks: CellFrameProposedHunk[] | null;
}

export function proposedEditOf(args: {
  payload: unknown;
  status: string;
  live: { content: string; revision: number | null };
  regions: readonly DocumentChange[];
}): ProposedEdit | null {
  const review = hunkReviewOf(args);
  if (review.kind === "hunks") {
    // `hunkReviewOf` placed every region and applied every hunk to give the
    // proposed document: the same placement gives `after`.
    const placed = placeRegions({
      live: args.live.content,
      regions: args.regions,
      anchor: "before",
    });
    return {
      before: args.live.content,
      after: placed.whole.after,
      hunks: review.hunks.map((h) => ({ id: h.id, old: h.old, new: h.new })),
    };
  }
  if (review.why !== "one-change") return null;
  const placed = placeRegions({
    live: args.live.content,
    regions: args.regions,
    anchor: "before",
  });
  return {
    before: args.live.content,
    after: placed.whole.after,
    hunks: null,
  };
}

/**
 * The frame's staged map, kept to the hunks the host knows: an id the host
 * did not send is dropped (the frame cannot decide a change the bar would
 * not send).
 */
export function knownDecisions(
  staged: Readonly<Record<string, HunkDecision>>,
  hunks: readonly { id: string }[]
): Record<string, HunkDecision> {
  const known = new Set(hunks.map((h) => h.id));
  const out: Record<string, HunkDecision> = {};
  for (const [id, decision] of Object.entries(staged))
    if (known.has(id)) out[id] = decision;
  return out;
}

/**
 * What the frame's post means to the host: its staged map, kept to the known
 * hunks, and whether it reported any hunk it could not place (then the diff
 * page draws the change). Always the FULL state: the host replaces, never
 * merges (`parseProposedDecisions`).
 */
export function stagedReport(
  staged: {
    decisions: Readonly<Record<string, HunkDecision>>;
    unplaced: readonly string[];
  },
  hunks: readonly { id: string }[]
): { decisions: Record<string, HunkDecision>; unplaced: boolean } {
  return {
    decisions: knownDecisions(staged.decisions, hunks),
    unplaced: staged.unplaced.length > 0,
  };
}
