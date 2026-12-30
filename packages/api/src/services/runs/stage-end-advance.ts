/** A stage-end ask's `advanceOn` answer moves the run (`stage-end-ask.ts`). */

import {
  and,
  db,
  desc,
  eq,
  focusSessions,
  liveRunStatusWhere,
  playbookRuns,
} from "@synap/database";
import { createLogger } from "@synap-core/core";
import { isTerminalSessionStatus } from "@synap-core/types/focus-sessions";
import type { SlotAnswerValue } from "@synap/playbooks";
import { advanceSessionStage } from "../focus-sessions/advance-stage.js";
import { readRunTurns } from "./run-turn-end.js";
import { findAnsweredStageAsk } from "./stage-end-ask.js";

const logger = createLogger({ module: "stage-end-advance" });

/** What an answer says as an `advanceOn` value; null when it can name none. */
function goValueOf(value: SlotAnswerValue | undefined): string | null {
  if (value?.type === "chip") return value.chip.value ?? value.chip.label;
  if (value?.type === "confirm" && value.confirmed) return "yes";
  return null;
}

/**
 * A committed answer that is a stage-end ask's `advanceOn` moves the run to the
 * stage after the one that asked, through `advanceSessionStage` (gates and the
 * subject's status included). Never backwards. Best effort: the answer has
 * committed, so a failure is logged and never thrown.
 */
export async function advanceOnStageAskAnswer(p: {
  sessionId: string;
  userId: string;
  slotLabel: string;
  value?: SlotAnswerValue;
}): Promise<void> {
  const go = goValueOf(p.value);
  if (go === null) return;
  try {
    const [run] = await db
      .select({ id: playbookRuns.id })
      .from(playbookRuns)
      .where(
        and(
          eq(playbookRuns.sessionId, p.sessionId),
          liveRunStatusWhere(playbookRuns.status)
        )
      )
      .orderBy(desc(playbookRuns.startedAt))
      .limit(1);
    if (!run) return;
    const session = await db.query.focusSessions.findFirst({
      where: eq(focusSessions.id, p.sessionId),
      columns: {
        id: true,
        status: true,
        metadata: true,
        stages: true,
        currentStage: true,
        workspaceId: true,
        projectId: true,
        channelId: true,
        playbookId: true,
        subjectEntityId: true,
      },
    });
    if (!session || isTerminalSessionStatus(session.status)) return;
    const found = await findAnsweredStageAsk({
      runId: run.id,
      sessionStages: session.stages,
      raised: readRunTurns(session.metadata, run.id).stageAsks ?? [],
      slotLabel: p.slotLabel,
    });
    if (!found || found.endAsk.advanceOn !== go) return;
    const next = found.stages[found.index + 1];
    const current = found.stages.findIndex(
      (s) => s.key === session.currentStage
    );
    if (!next || current > found.index) return;
    await advanceSessionStage({
      session,
      toStage: next.key,
      userId: p.userId,
      stageWrite: "door",
      expectedStage: session.currentStage ?? null,
    });
  } catch (err) {
    logger.error(
      { err, sessionId: p.sessionId },
      "stage-end-ask: the answer is recorded but the run could not move to its next stage"
    );
  }
}
