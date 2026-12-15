/**
 * Where an import RUN stands, as its session's stage (intake plan waves 3+6).
 *
 * A run minted by the import door follows the pod's Import playbook
 * (`import-playbook.ts`), so its session carries the stages collect →
 * structure → review → commit. This module is the ONE place that says which
 * stage a real transition enters:
 *
 *   minted (staged)               collect    (the row writer's birth seed)
 *   the corpus job starts         structure  (import-corpus-job.ts)
 *   the import proposal is filed  review     (import-orchestrator.ts)
 *   the proposal is approved      commit     (apply-approval.ts)
 *
 * The curate path (Import → Curate → Build) keeps its own sub-state, the
 * phase on `metadata.importCuration` (collecting / curating / building /
 * done), which its pure machine derives from the groups (`deriveImportPhase`).
 * Moving that machine onto stages would mean rewriting every curate read; so
 * the phase stays the curate sub-state and the stage is DERIVED from it here
 * ({@link importStageForPhase}) and moved through the stage door once the
 * curate transaction committed ({@link followCurationPhase}). `done` means
 * every group's bundle was FILED (`builtAt`), not applied: it maps to
 * `review`; only an applied import proposal reaches `commit`.
 *
 * Stages only move FORWARD (collect → structure → review → commit): a move
 * to an earlier stage than the run stands at is `behind`, never applied.
 *
 * A session that does not declare the stage (a run minted before the Import
 * playbook existed, a run minted unbound, a person's own session that received
 * an import) is never moved: it reads as it always did.
 */

import { createLogger } from "@synap-core/core";
import type { ImportPhase } from "@synap-core/types/imports";
import { db, focusSessions, and, eq } from "@synap/database";
import { INTAKE_SESSION_METADATA_KEY } from "../intake/ensure-intake-session.js";
import { IMPORT_STAGE_KEYS, type ImportStageKey } from "./import-playbook.js";

const logger = createLogger({ module: "import/run-stage" });

/** THE mapping of a curate phase onto the Import playbook's stages. Pure. */
export function importStageForPhase(phase: ImportPhase): ImportStageKey {
  switch (phase) {
    case "collecting":
      return "collect";
    case "curating":
      return "structure";
    case "building":
    case "done":
      return "review";
  }
}

/** Does this session's own stage list declare `key`? Pure; any shape is read safely. */
export function sessionDeclaresStage(stages: unknown, key: string): boolean {
  return (
    Array.isArray(stages) &&
    stages.some(
      (s) =>
        !!s && typeof s === "object" && (s as { key?: unknown }).key === key
    )
  );
}

/** Was this session minted by the import door (`metadata.intake.door`)? Pure. */
export function isImportRunMetadata(metadata: unknown): boolean {
  const intake = (metadata as Record<string, unknown> | null)?.[
    INTAKE_SESSION_METADATA_KEY
  ] as { door?: unknown } | undefined;
  return intake?.door === "import";
}

export type MoveImportRunStageResult =
  | "moved"
  | "unchanged"
  /** The run already stands at a LATER stage: stages only move forward. */
  | "behind"
  | "not_import_run"
  | "undeclared"
  | "stale"
  | "refused"
  | "failed";

/**
 * Move an import run to `toStage` through THE stage door
 * (`advanceSessionStage`, `stageWrite: "door"`, compare-and-set on the stage
 * read here): the move is recorded in the stage ledger and `stage_changed` is
 * emitted. The run has no `playbook_runs` row, so the stage runner hands the
 * step to nobody. Never throws: a run whose stage could not be moved keeps its
 * room and its proposal, and the log says why.
 *
 * `userId` given: owner-floored on it (a door acting for its caller).
 * `userId` null: the session id came from the server's own record (an
 * approved proposal's `sessionId`), and the move is attributed to the
 * session's owner, whoever approved.
 */
export async function moveImportRunStage(args: {
  sessionId: string;
  userId: string | null;
  toStage: ImportStageKey;
  agentUserId?: string | null;
}): Promise<MoveImportRunStageResult> {
  try {
    const [row] = await db
      .select({
        id: focusSessions.id,
        userId: focusSessions.userId,
        currentStage: focusSessions.currentStage,
        workspaceId: focusSessions.workspaceId,
        projectId: focusSessions.projectId,
        channelId: focusSessions.channelId,
        playbookId: focusSessions.playbookId,
        subjectEntityId: focusSessions.subjectEntityId,
        stages: focusSessions.stages,
        metadata: focusSessions.metadata,
      })
      .from(focusSessions)
      .where(
        and(
          eq(focusSessions.id, args.sessionId),
          args.userId ? eq(focusSessions.userId, args.userId) : undefined
        )
      )
      .limit(1);
    if (!row || !isImportRunMetadata(row.metadata)) return "not_import_run";
    if (!sessionDeclaresStage(row.stages, args.toStage)) {
      // A run minted before the Import playbook, or unbound: said, not moved.
      logger.info(
        { sessionId: args.sessionId, toStage: args.toStage },
        "import run: stage not declared by the session, not moved"
      );
      return "undeclared";
    }
    if (row.currentStage === args.toStage) return "unchanged";
    // Forward only: a later bundle filed after the run committed, or a curate
    // phase that steps back, never sends the run to an earlier stage.
    const at = IMPORT_STAGE_KEYS.indexOf(row.currentStage as ImportStageKey);
    if (at > IMPORT_STAGE_KEYS.indexOf(args.toStage)) {
      logger.info(
        {
          sessionId: args.sessionId,
          currentStage: row.currentStage,
          toStage: args.toStage,
        },
        "import run: already at a later stage, not moved back"
      );
      return "behind";
    }
    const { advanceSessionStage } =
      await import("../focus-sessions/advance-stage.js");
    const result = await advanceSessionStage({
      session: {
        id: row.id,
        currentStage: row.currentStage,
        workspaceId: row.workspaceId,
        projectId: row.projectId,
        channelId: row.channelId,
        playbookId: row.playbookId,
        subjectEntityId: row.subjectEntityId,
      },
      toStage: args.toStage,
      userId: row.userId,
      agentUserId: args.agentUserId ?? null,
      stageWrite: "door",
      expectedStage: row.currentStage,
      // The run's own machine moved it: nobody decided anything.
      bySystem: {},
    });
    if (result.refused) return "refused";
    if (result.stale) return "stale";
    return result.changed ? "moved" : "unchanged";
  } catch (err) {
    logger.warn(
      { err, sessionId: args.sessionId, toStage: args.toStage },
      "import run: stage not moved (the run keeps its room)"
    );
    return "failed";
  }
}

/**
 * The curate path's stage, after its transaction committed: the stage its
 * phase maps to (`importStageForPhase`), through the stage door. Never throws.
 */
export function followCurationPhase(args: {
  sessionId: string;
  userId: string;
  phase: ImportPhase;
}): Promise<MoveImportRunStageResult> {
  return moveImportRunStage({
    sessionId: args.sessionId,
    userId: args.userId,
    toStage: importStageForPhase(args.phase),
  });
}
