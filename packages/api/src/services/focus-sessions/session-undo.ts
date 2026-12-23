/**
 * UNDO FOR A SESSION UPDATE — which changes a revert can restore, decided ONCE.
 *
 * A session update is undoable only when every change it carries is one of
 * {@link SESSION_UNDO_COLUMNS}: plain columns whose earlier value can be put
 * back compare-and-set (`row_patch` in `safe-revert.ts`). Everything else a
 * session update can do has effects a column write cannot reverse — a stage
 * advance (gates, events), a status, the deliverables, the
 * roster, the subject, a playbook follow, a space move (moves the room and its
 * artifacts) — so such an update is never stamped and revert says it cannot be
 * undone.
 *
 * A GOAL (track) filing is undoable wherever the session sits. Its columns are
 * `trackId` / `trackStage` (and `projectId` when the session had none), which
 * the row patch restores. Filing a session that sits in a space other than the
 * goal's project home also stamps `project --uses--> space`
 * (`stampTrackFilingUses`): when THIS filing wrote that edge, the door records
 * its id on the same receipt ({@link recordTrackFilingLink},
 * `stamp-materialized.ts`) and the Undo takes it back, unless something else
 * needs it since (`safe-revert.ts`).
 *
 * ALLOWLIST, fail-closed: a key this file does not name makes the update
 * unundoable, so a field added to the session update later can never be
 * offered an Undo that would silently leave it in place.
 *
 * The SAME predicate decides at the two apply sites (the direct write in
 * `update-session.ts` and the `focus_session/update` executor) and predicts for
 * a pending row (`wouldBeRevertable` in `routers/proposals/revert.ts`).
 */

/** The plain columns an Undo restores, whatever the update. */
const PLAIN_UNDO_COLUMNS = [
  "title",
  "goal",
  "progress",
  "projectId",
  // The acceptance contract (plan d679e92c C6): an agent's change to its own
  // session's criteria applies directly and must be revertible. The column is
  // the whole contract — the grades live in `session_evaluations`, never on
  // the row — so the compare-and-set row patch restores it exactly, and
  // refuses once anything rewrote the list since.
  "criteria",
] as const;

/** A goal filing's columns. */
const TRACK_FILING_UNDO_COLUMNS = ["trackId", "trackStage"] as const;

/** The session columns an Undo restores (the `row_patch` allowlist). */
export const SESSION_UNDO_COLUMNS = [
  ...PLAIN_UNDO_COLUMNS,
  ...TRACK_FILING_UNDO_COLUMNS,
] as const;

export type SessionUndoColumn = (typeof SESSION_UNDO_COLUMNS)[number];

/**
 * Keys a session-update payload (or the door's params) may carry and stay
 * undoable: the columns, plus identity and display keys that change nothing.
 * `goal` rides the payload only when the caller changes it, and
 * `previousGoal` is the goal at filing time that the executor compares
 * against (`session-update-goal.ts`). The `...Name` keys are display-only. Neither
 * is written to the row. The stamp records only the columns that actually
 * changed.
 */
const UNDOABLE_KEYS: ReadonlySet<string> = new Set<string>([
  ...PLAIN_UNDO_COLUMNS,
  ...TRACK_FILING_UNDO_COLUMNS,
  "id",
  "sessionId",
  "userId",
  "agentUserId",
  "projectName",
  "trackName",
  "stageName",
  "trackProjectName",
  "sessionName",
  "previousGoal",
  // The open sub-sessions a filing carries (`session-tree-filing.ts`): each
  // one's filing columns are stamped as its own row patch on the same record.
  "subSessionIds",
  // Compare-and-set preconditions: they write nothing. The move or stage
  // they guard (`status`, `currentStage`) is not undoable on its own key.
  "expectedStatus",
  "expectedStage",
]);

/** True when every defined key of `patch` is one an Undo can restore or ignore. */
export function isUndoableSessionPatch(patch: object): boolean {
  return Object.entries(patch).every(
    ([key, value]) => value === undefined || UNDOABLE_KEYS.has(key)
  );
}

/**
 * Would filing a session in `sessionWorkspaceId` into this goal stamp
 * `project --uses--> space`? The ONE condition `stampTrackFilingUses` writes
 * under, and what decides whether an agent's own filing may be applied on a
 * receipt (`own-organise.ts`). An unfile stamps nothing.
 */
export function trackFilingStampsUses(
  filing: {
    set: { trackId: string | null };
    projectWorkspaceId: string | null;
  },
  sessionWorkspaceId: string | null
): boolean {
  return (
    !!filing.set.trackId &&
    !!sessionWorkspaceId &&
    sessionWorkspaceId !== filing.projectWorkspaceId
  );
}
