/**
 * An import run reaches `commit` when its graph applies (`apply-approval.ts`),
 * and its criterion `items-accounted` ("every item built or named as
 * skipped", the Import playbook's) is graded from the run's own counts, so
 * the run does not stay ungraded and its agent can close it.
 *
 * The counts, read off the approved proposal: its `create_entity` operations
 * are the items; an item is BUILT when the approval recorded a row for it
 * (`data.materialized.byOp`, created or linked), SKIPPED when the reviewer
 * rejected it (the approval's per-item dispositions). Anything else is
 * unaccounted and fails the criterion. Source files the structurer could
 * not read are named in the quality report (`quality.counts.filesFailed`)
 * and reported in the detail.
 *
 * Graded through the one grading door (`evaluateSession`), narrowed to this
 * evidence criterion. Never throws: the approval already landed.
 */

import { createLogger } from "@synap-core/core";
import { opRef } from "@synap-core/types/proposals";
import { db, focusSessions, proposals, eq } from "@synap/database";
import { ITEMS_ACCOUNTED_KEY } from "./import-playbook.js";
import { moveImportRunStage } from "./run-stage.js";

const logger = createLogger({ module: "import/run-commit" });

export interface ImportItemAccount {
  items: number;
  built: number;
  skipped: number;
  unaccounted: number;
  filesFailed: number | null;
  passed: boolean;
  detail: string;
}

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;

/** Account for every item of an approved import graph. Pure. */
export function accountImportItems(input: {
  operations: unknown;
  materialized: unknown;
  dispositions?: Record<string, { status?: string }> | null;
  filesFailed?: number | null;
}): ImportItemAccount {
  const ops = Array.isArray(input.operations) ? input.operations : [];
  const byOp =
    ((input.materialized as { byOp?: unknown } | null)?.byOp as
      Record<string, { op?: string }> | undefined) ?? {};
  let items = 0;
  let built = 0;
  let skipped = 0;
  for (const op of ops) {
    if (!op || typeof op !== "object") continue;
    const o = op as { op?: unknown; ref?: unknown };
    if (o.op !== "create_entity") continue;
    const key = typeof o.ref === "string" && o.ref ? o.ref : opRef(items);
    items++;
    if (byOp[key]?.op === "create_entity") built++;
    else if (input.dispositions?.[key]?.status === "reject") skipped++;
  }
  const unaccounted = items - built - skipped;
  const filesFailed =
    typeof input.filesFailed === "number" && input.filesFailed >= 0
      ? input.filesFailed
      : null;
  const parts = [
    `${built} of ${plural(items, "item")} built`,
    `${skipped} skipped in review`,
    ...(filesFailed
      ? [
          `${plural(filesFailed, "source file")} could not be read (named in the quality report)`,
        ]
      : []),
    ...(unaccounted > 0 ? [`${unaccounted} neither built nor skipped`] : []),
  ];
  return {
    items,
    built,
    skipped,
    unaccounted,
    filesFailed,
    passed: unaccounted === 0,
    detail: `${parts.join("; ")}.`,
  };
}

/**
 * Move the run of an applied import proposal to `commit` and grade
 * `items-accounted`. A session that is not an import run following the
 * Import playbook is left alone.
 */
export async function commitImportRun(args: {
  sessionId: string;
  proposalId: string;
  dispositions?: Record<string, { status?: string }> | null;
}): Promise<void> {
  try {
    const moved = await moveImportRunStage({
      sessionId: args.sessionId,
      userId: null,
      toStage: "commit",
    });
    if (moved !== "moved" && moved !== "unchanged") return;
    const [[session], [proposal]] = await Promise.all([
      db
        .select({ userId: focusSessions.userId })
        .from(focusSessions)
        .where(eq(focusSessions.id, args.sessionId))
        .limit(1),
      db
        .select({ data: proposals.data })
        .from(proposals)
        .where(eq(proposals.id, args.proposalId))
        .limit(1),
    ]);
    if (!session || !proposal) return;
    const data = (proposal.data ?? {}) as {
      operations?: unknown;
      materialized?: unknown;
      quality?: { counts?: { filesFailed?: number } };
    };
    const account = accountImportItems({
      operations: data.operations,
      materialized: data.materialized,
      dispositions: args.dispositions ?? null,
      filesFailed: data.quality?.counts?.filesFailed ?? null,
    });
    // THE grading door, narrowed to this one evidence criterion: no judge,
    // no capability, nothing else on the session.
    const { evaluateSession } =
      await import("../focus-sessions/evaluations/evaluate.js");
    await evaluateSession({
      sessionId: args.sessionId,
      userId: session.userId,
      evidence: {
        [ITEMS_ACCOUNTED_KEY]: {
          passed: account.passed,
          detail: account.detail,
        },
      },
      kinds: ["evidence"],
      criterionKeys: [ITEMS_ACCOUNTED_KEY],
    });
  } catch (err) {
    logger.warn(
      { err, sessionId: args.sessionId, proposalId: args.proposalId },
      "import run: commit stage or items-accounted grade not recorded"
    );
  }
}
