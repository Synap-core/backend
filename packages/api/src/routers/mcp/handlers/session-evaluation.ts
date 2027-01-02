/**
 * MCP tool handlers — session EVALUATION (criteria graded against their work).
 *
 * `synap_evaluate_session { sessionId, evidence? }` runs the session's pending
 * criteria through `evaluateSession` (evidence → capability → judge; human
 * criteria wait for the owner) and returns the verdict. Reading the grade needs
 * no tool of its own: `synap_get_session` carries it on the continuation
 * packet's `evaluation` section.
 *
 * Kept in its own file so the session-domain handler (`session.ts`) and the
 * tool list stay single-owner; its tool definition is declared in
 * `tools/index.ts` `list()` like every other tool.
 */

import { z } from "zod";
import { sessionEvidenceSchema } from "../../../schemas/session-criteria.js";
import { ok, requireScope, type McpHandlerMap } from "./shared.js";
import { db, focusSessions, and, eq } from "@synap/database";
import { createLogger } from "@synap-core/core";
import { isTerminalSessionStatus } from "../../../services/focus-sessions/session-statuses.js";
import type { ExpectedOutput } from "@synap/playbooks";
import {
  questionCountsOf,
  type QuestionCounts,
} from "../../../services/focus-sessions/question-counts.js";

/** The session's questions, counted; null when it is not the caller's. */
async function readQuestionCounts(
  sessionId: string,
  userId: string
): Promise<QuestionCounts | null> {
  try {
    const [row] = await db
      .select({ outputs: focusSessions.expectedOutputs })
      .from(focusSessions)
      .where(
        and(eq(focusSessions.id, sessionId), eq(focusSessions.userId, userId))
      )
      .limit(1);
    if (!row) return null;
    return questionCountsOf(
      Array.isArray(row.outputs) ? (row.outputs as ExpectedOutput[]) : []
    );
  } catch (err) {
    // The grade stands without its count: said in the log, never failed.
    logger.warn({ err, sessionId }, "evaluate_session: questions not counted");
    return null;
  }
}

const logger = createLogger({ module: "mcp-session-evaluation" });

/** What still holds this open session's close; null once it ended, or unread. */
async function readClose(
  sessionId: string,
  userId: string
): Promise<{ holding: number; line: string } | null> {
  try {
    const [row] = await db
      .select()
      .from(focusSessions)
      .where(
        and(eq(focusSessions.id, sessionId), eq(focusSessions.userId, userId))
      )
      .limit(1);
    if (!row || isTerminalSessionStatus(row.status)) return null;
    const { closeLine, loadOpenRequiredWork } =
      await import("../../../services/focus-sessions/close-not-done.js");
    const work = await loadOpenRequiredWork(row);
    return { holding: work.criteria.length, line: closeLine(work) };
  } catch (err) {
    logger.warn({ err, sessionId }, "evaluate_session: the close was not read");
    return null;
  }
}

export const EvaluateSessionArgsSchema = z.object({
  sessionId: z.string().uuid(),
  evidence: sessionEvidenceSchema.optional(),
});

export const sessionEvaluationHandlers = {
  synap_evaluate_session: async (ctx) => {
    const { toolName, args, userId, apiKeyScopes, agentUserId } = ctx;
    requireScope(apiKeyScopes, "mcp.write", toolName);
    const parsed = EvaluateSessionArgsSchema.safeParse(args);
    if (!parsed.success) {
      return ok({
        error: parsed.error.issues
          .map((i) => `${i.path.join(".") || "args"}: ${i.message}`)
          .join("; "),
      });
    }
    const { evaluateSession } =
      await import("../../../services/focus-sessions/evaluations/evaluate.js");
    const result = await evaluateSession({
      sessionId: parsed.data.sessionId,
      userId,
      agentUserId: agentUserId ?? null,
      evidence: parsed.data.evidence,
    });
    if (result.status === "not_found") {
      return ok({ error: `Focus session ${parsed.data.sessionId} not found` });
    }
    // REPLY SHAPING (2026-11-05): the agent declared the criteria and sent the
    // evidence, so neither is echoed back (`criteria` ~112 tokens, the full
    // evaluation rows ~515, measured over 24 days). Each current evaluation
    // keeps what the agent acts on: which criterion, its verdict, who graded
    // it, on which attempt, and why. The Hub REST and tRPC doors keep the
    // whole read shape.
    const { criteria, evaluations: graded, ...rest } = result;
    const { gradesForReader } =
      await import("../../../services/tracks/goal-count-reader.js");
    const evaluations = await gradesForReader(graded, criteria, userId);
    // ITS QUESTIONS, counted (A5 friction): what this session asked the
    // person and where each went. Said only when it asked any.
    const questions = await readQuestionCounts(parsed.data.sessionId, userId);
    const close = await readClose(parsed.data.sessionId, userId);
    return ok({
      ...rest,
      // To the agent, "unmet" is what holds its close, never the person's check.
      ...(close
        ? {
            verdict: { ...rest.verdict, requiredUnmet: close.holding },
            close: close.line,
          }
        : {}),
      ...(questions && questions.asked > 0 ? { questions } : {}),
      evaluations: evaluations.map((e) => ({
        criterionKey: e.criterionKey,
        verdict: e.verdict,
        evaluatorKind: e.evaluatorKind,
        attempt: e.attempt,
        ...(e.rationale ? { rationale: e.rationale } : {}),
      })),
    });
  },
} satisfies McpHandlerMap;
