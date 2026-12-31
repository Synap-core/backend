/**
 * An import run reaches `commit` when its LAST import graph is decided and at
 * least one applied (`apply-approval.ts`; a rejection that settles the last
 * pending one, `close-declined-import-run-effect.ts`), and its criterion
 * `items-accounted` ("every item built or named as skipped", the Import
 * playbook's) is graded from the run's own counts, so the run does not stay
 * ungraded and its agent can close it.
 *
 * WHEN: never while an import graph of the run is pending, nor while a curate
 * run is still filing bundles (its phase is not `done`): a curate run with
 * three bundles commits after the third is decided, not after the first.
 * Stages only move forward (`moveImportRunStage`), so a later bundle never
 * sends a committed run back to review.
 *
 * The counts, across EVERY import graph of the session: an APPROVED graph's
 * `create_entity` operations are items; an item is BUILT when the approval
 * recorded a row for it (`data.materialized.byOp`, created or linked),
 * SKIPPED when the reviewer rejected it (the per-item dispositions persisted
 * on the proposal, and the approving call's own for the graph it approves).
 * A REJECTED graph's items are all skipped in review. A withdrawn, expired,
 * reverted or failed graph applied nothing and asked nobody: not counted.
 * Anything else is unaccounted and fails the criterion. Source files the
 * structurer could not read are named in the quality report
 * (`quality.counts.filesFailed`) and reported in the detail.
 *
 * Graded through the one grading door (`evaluateSession`), narrowed to this
 * evidence criterion. Never throws: the decision already landed.
 */

import { createLogger } from "@synap-core/core";
import { isImportLeftOutDrop, opRef } from "@synap-core/types/proposals";
import {
  db,
  focusSessions,
  proposals,
  and,
  eq,
  inArray,
  drizzleSql,
  isPersonalRequest,
  personalRequestDataSql,
} from "@synap/database";
import { othersMayOpenSession } from "../../access/session-visibility.js";
import { ITEMS_ACCOUNTED_KEY } from "./import-playbook.js";
import { IMPORT_GRAPH_PROPOSAL_TYPES } from "./import-graph-proposal-types.js";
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
  /** `data.quality`: which items are passages the import left out. */
  quality?: unknown;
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
    // A passage the import left out, never taken back: not an item of it.
    if (isImportLeftOutDrop(input, key)) continue;
    items++;
    if (byOp[key]?.op === "create_entity") built++;
    else if (input.dispositions?.[key]?.status === "reject") skipped++;
  }
  return describeAccount({
    items,
    built,
    skipped,
    filesFailed:
      typeof input.filesFailed === "number" && input.filesFailed >= 0
        ? input.filesFailed
        : null,
  });
}

/** The counts' verdict and words. Pure. */
function describeAccount(c: {
  items: number;
  built: number;
  skipped: number;
  filesFailed: number | null;
}): ImportItemAccount {
  const unaccounted = c.items - c.built - c.skipped;
  const parts = [
    `${c.built} of ${plural(c.items, "item")} built`,
    `${c.skipped} skipped in review`,
    ...(c.filesFailed
      ? [
          `${plural(c.filesFailed, "source file")} could not be read (named in the quality report)`,
        ]
      : []),
    ...(unaccounted > 0 ? [`${unaccounted} neither built nor skipped`] : []),
  ];
  return {
    ...c,
    unaccounted,
    passed: unaccounted === 0,
    detail: `${parts.join("; ")}.`,
  };
}

/** One import graph of a run, as the account reads it. */
export interface ImportRunGraph {
  status: string;
  operations: unknown;
  materialized: unknown;
  dispositions?: Record<string, { status?: string }> | null;
  quality?: unknown;
  filesFailed?: number | null;
}

const APPLIED_STATUSES: ReadonlySet<string> = new Set([
  "approved",
  "auto_approved",
]);

/** Account for every item of a run, across all its import graphs. Pure. */
export function accountImportRun(
  graphs: readonly ImportRunGraph[]
): ImportItemAccount {
  const sum = { items: 0, built: 0, skipped: 0, filesFailed: 0 };
  let sawFilesFailed = false;
  for (const g of graphs) {
    const applied = APPLIED_STATUSES.has(g.status);
    if (!applied && g.status !== "rejected") continue;
    const a = accountImportItems({
      operations: g.operations,
      materialized: applied ? g.materialized : null,
      dispositions: g.dispositions ?? null,
      quality: g.quality,
      filesFailed: g.filesFailed ?? null,
    });
    sum.items += a.items;
    sum.built += a.built;
    // A rejected graph: every one of its items was skipped in review.
    sum.skipped += applied ? a.skipped : a.items;
    if (a.filesFailed !== null) {
      sawFilesFailed = true;
      sum.filesFailed += a.filesFailed;
    }
  }
  return describeAccount({
    ...sum,
    filesFailed: sawFilesFailed ? sum.filesFailed : null,
  });
}

/** The most import graphs of one run the commit reads (a run past it says so in the log). */
export const IMPORT_RUN_COMMIT_GRAPHS_MAX = 500;

/**
 * Move a run whose import graphs are all decided, at least one applied, to
 * `commit`, and grade `items-accounted` across them. A session that is not an
 * import run following the Import playbook, or whose run is not done filing
 * or deciding, is left alone. `approved` names the graph the caller just
 * applied (its row may not read `approved` yet) and `dispositions` the
 * approving call's own per-item choices for it.
 */
export async function commitImportRun(args: {
  sessionId: string;
  approved?: {
    proposalId: string;
    dispositions?: Record<string, { status?: string }> | null;
  };
}): Promise<void> {
  try {
    const [[session], graphs] = await Promise.all([
      db
        .select({
          userId: focusSessions.userId,
          curationPhase: drizzleSql<
            string | null
          >`${focusSessions.metadata} #>> '{importCuration,phase}'`,
        })
        .from(focusSessions)
        .where(eq(focusSessions.id, args.sessionId))
        .limit(1),
      db
        .select({
          id: proposals.id,
          status: proposals.status,
          targetType: proposals.targetType,
          proposalType: proposals.proposalType,
          subjectUserId: proposals.subjectUserId,
          workspaceId: proposals.workspaceId,
          createdBy: proposals.createdBy,
          data: personalRequestDataSql(),
          // Only what the account reads: each operation's kind and ref.
          operations: drizzleSql<unknown>`(SELECT jsonb_agg(jsonb_build_object('op', o -> 'op', 'ref', o -> 'ref')) FROM jsonb_array_elements(CASE WHEN jsonb_typeof(${proposals.data} -> 'operations') = 'array' THEN ${proposals.data} -> 'operations' ELSE '[]'::jsonb END) AS o)`,
          materialized: drizzleSql<unknown>`jsonb_build_object('byOp', ${proposals.data} #> '{materialized,byOp}')`,
          dispositions: drizzleSql<Record<
            string,
            { status?: string }
          > | null>`${proposals.data} -> 'dispositions'`,
          filesFailed: drizzleSql<unknown>`${proposals.data} #> '{quality,counts,filesFailed}'`,
          quality: drizzleSql<unknown>`jsonb_build_object('foldedRecords', ${proposals.data} #> '{quality,foldedRecords}')`,
        })
        .from(proposals)
        .where(
          and(
            eq(proposals.sessionId, args.sessionId),
            inArray(proposals.proposalType, [...IMPORT_GRAPH_PROPOSAL_TYPES])
          )
        )
        .limit(IMPORT_RUN_COMMIT_GRAPHS_MAX + 1),
    ]);
    if (!session) return;
    if (graphs.length > IMPORT_RUN_COMMIT_GRAPHS_MAX) {
      logger.warn(
        { sessionId: args.sessionId, max: IMPORT_RUN_COMMIT_GRAPHS_MAX },
        "import run: too many import graphs to account for; not committed"
      );
      return;
    }
    const current = args.approved;
    // The grade is read by everybody in the session: what one person imported
    // from their own account is counted only where nobody else reads it.
    const personal = graphs.some(isPersonalRequest);
    const shared =
      personal && (await othersMayOpenSession(args.sessionId, session.userId));
    const counted = shared
      ? graphs.filter((g) => !isPersonalRequest(g))
      : graphs;
    const run: ImportRunGraph[] = counted.map((g) => {
      const isCurrent = g.id === current?.proposalId;
      return {
        status: isCurrent ? "approved" : g.status,
        operations: g.operations,
        materialized: g.materialized,
        dispositions:
          isCurrent && current?.dispositions
            ? { ...(g.dispositions ?? {}), ...current.dispositions }
            : g.dispositions,
        quality: g.quality,
        filesFailed: typeof g.filesFailed === "number" ? g.filesFailed : null,
      };
    });
    // Not done yet: a graph still waits for review, a curate run still files
    // bundles, or nothing was applied (an all-declined run closes instead).
    if (run.some((g) => g.status === "pending")) return;
    if (session.curationPhase !== null && session.curationPhase !== "done") {
      return;
    }
    if (!run.some((g) => APPLIED_STATUSES.has(g.status))) return;

    const moved = await moveImportRunStage({
      sessionId: args.sessionId,
      userId: null,
      toStage: "commit",
    });
    if (moved !== "moved" && moved !== "unchanged") return;
    const account = accountImportRun(run);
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
      {
        err,
        sessionId: args.sessionId,
        proposalId: args.approved?.proposalId,
      },
      "import run: commit stage or items-accounted grade not recorded"
    );
  }
}
