/**
 * The `write_closing_report` effect (`builtin:ended-session-gets-its-report`):
 * the session document gains its closing-report sections
 * (`session-document/closing-report.ts`). An act: the writer is idempotent by
 * section id, so a second delivery rewrites nothing.
 *
 * A FAILURE IS NEVER A SILENT SUCCESS: it is recorded on the session and
 * THROWN, so the rule's log says `failed` and the reactions job tries again.
 *
 * THE POD WRITES IT, NOT THE CLOSER (finding 39fee1e4): the write runs
 * outside any request (`runOutsideRequestContext`), so no acting agent and no
 * calling key's grant governs it. An agent calling the section door itself is
 * still in its own scope and still governed.
 */
import {
  targetedReactionEffect,
  type TargetedEffect,
} from "@synap/jobs/utils/reaction-effects.js";
import { createLogger } from "@synap-core/core";
import { runOutsideRequestContext } from "@synap/database";
import {
  recordClosingReportOutcome,
  writeClosingReport,
} from "../session-document/closing-report.js";
import { readEffectTarget } from "./effect-targets.js";

const logger = createLogger({ module: "closing-report" });

export const closingReportEffect: TargetedEffect<"write_closing_report"> = {
  key: "write_closing_report",
  async planFor(target) {
    if (target.subjectType !== "focus_session") return null;
    const facts = await readEffectTarget(target);
    if (!facts) return null;
    return {
      kind: "act",
      target,
      to: "write_closing_report",
      toCategory: "active",
      expectedFrom: null,
      ownerUserId: facts.ownerUserId,
      detail: {},
      say: {
        name: facts.name ?? "",
        applied: `Wrote the closing report of “${facts.name ?? "it"}”.`,
      },
    };
  },
  async apply(write) {
    const sessionId = write.target.subjectId;
    try {
      const result = await runOutsideRequestContext(() =>
        writeClosingReport(sessionId)
      );
      if (result.status === "skipped") return { status: "unchanged" };
      await recordClosingReportOutcome(sessionId, {
        status: "written",
        documentId: result.documentId,
        ...(result.keptHuman.length ? { keptHuman: result.keptHuman } : {}),
      });
      return result.written.length > 0
        ? { status: "applied", transitionIds: [] }
        : { status: "unchanged" };
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      logger.error(
        { error, sessionId },
        "closing-report: the session closed but its report could not be written"
      );
      await recordClosingReportOutcome(sessionId, {
        status: "failed",
        reason,
      }).catch((stampError) =>
        logger.error(
          { error: stampError, sessionId },
          "closing-report: could not record the failure on the session"
        )
      );
      throw error;
    }
  },
};

export const closingReportReactionEffect =
  targetedReactionEffect(closingReportEffect);
