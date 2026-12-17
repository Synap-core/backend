"use client";

/**
 * WHO RUNS AN IMPORT RUN — the pod itself: the import door's own machine moves
 * the run through its stages (`run-stage.ts`), no agent is started for it. So
 * an open import run with no agent on it never offers "Hand it to an agent":
 * its run line says "Running on the pod · <the stage it stands on>" (the
 * stage's name as its session holds it, the same word the stage strip shows),
 * and while a background read moves, where it is (`metadata.run.progress`:
 * files read of the total, else the part it is on).
 *
 * Drawn by the session page in place of the agent run line, only for an open
 * session that is an import run and has no agent run to tell. Its data comes
 * from reads the page already holds (the session, its work read): no read of
 * its own. Why a QUEUED corpus job has not started is not readable here (the
 * poll door that says it is Hub REST only), so it is not guessed.
 */

import { resolveWaitKindState } from "@synap-core/types/units";
import { SectionCard } from "../../../(admin)/components/section-card";
import { RunMark } from "../views/session-run";
import { objectViewsT } from "../views/copy";
import { importRunT } from "./copy";
import { importRunMoving, type RunProgressLine } from "./import-run-model";

export function ImportRunLine({
  stage,
  progress,
}: {
  /** The stage it stands on; null = none the page could read. */
  stage: { key: string; name: string } | null;
  progress: RunProgressLine | null;
}) {
  const t = importRunT();
  const views = objectViewsT();
  const moving = importRunMoving(stage?.key);
  // Moving: the pod is at work. On Review or after: the next move is the
  // person's (the header leads with it), so the mark says whose turn it is.
  const tone = resolveWaitKindState(moving ? "agent_work" : "answer").tone;
  const detail = progress ? progressText(t, progress) : null;
  return (
    <SectionCard variant="flat" title={views("run.title")}>
      <div className="flex flex-col gap-1" data-run="pod">
        <p
          role={moving ? "status" : undefined}
          className="flex flex-wrap items-center gap-x-1.5 gap-y-1 text-[13px] text-foreground/80"
        >
          <RunMark tone={tone} label={t("run.onPod")} />
          {stage && (
            <>
              <span aria-hidden className="text-foreground/35">
                ·
              </span>
              <span>{stage.name}</span>
            </>
          )}
        </p>
        {detail && (
          <p
            className={
              progress?.kind === "failed"
                ? "text-[12.5px] text-status-down"
                : "text-[12.5px] tabular-nums text-foreground/65"
            }
          >
            {detail}
          </p>
        )}
      </div>
    </SectionCard>
  );
}

function progressText(
  t: ReturnType<typeof importRunT>,
  progress: RunProgressLine
): string {
  switch (progress.kind) {
    case "files":
      return t("run.filesRead", { n: progress.n, total: progress.total });
    case "part":
      return t("run.part", { chunk: progress.chunk, chunks: progress.chunks });
    case "reading":
      return t("run.reading", { total: progress.total });
    case "failed":
      return t("run.readFailed");
  }
}
