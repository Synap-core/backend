/**
 * A LARGE approval, applied in the background — with progress that survives.
 *
 * THE DEFECT (founder, 2026-10-23, proposal abc79426): approving an import of
 * 1,476 people, 1,327 companies, 1,407 relations and 12 updates ran the whole
 * materialize inside the HTTP request at ~5 creates per second. The button
 * spun for ~15 minutes, and a proxy or browser timeout could cut the request
 * and leave the import half applied with nothing on screen to say so.
 *
 * THE SHAPE:
 *   1. The approve door runs EVERY gate in the request, exactly as before:
 *      the agent refusal, the key grant, the app sign-in policy, review
 *      authority, the reviewed revision (`applyProposalApproval`).
 *   2. A composite proposal of at least BACKGROUND_APPROVAL_MIN_OPERATIONS
 *      operations is then recorded as a `proposal_apply_runs` row and sent to
 *      the `proposal-approve` queue. The request returns at once with the run.
 *   3. The job (`runApprovalJob`) applies it through the SAME door
 *      (`completeProposalApproval` — the approval after its gates), with a
 *      progress callback the materializer awaits after every record and every
 *      connection. Progress lands on the run row at most once a second.
 *   4. Readers poll `proposals.approvalProgress` (the proposal's own read
 *      floor). A running row whose heartbeat stopped reads `stalled`: the
 *      worker died (a redeploy) and the person may resume.
 *
 * RESUME is approving again. The approval's idempotency is keyed by
 * approver + proposal (`approval-idempotency.ts`), so the same person's retry
 * LINKS every record and connection the failed attempt created and creates
 * only the rest. Another reviewer's retry would be a different key and would
 * create them a second time, so it is refused while a partial attempt by
 * someone else stands (`assertMayResume`).
 *
 * A STOP ON A TWIN (founder, 2026-10-28, proposal 00082bc3): an import that
 * meets a record which already exists by name stops there, and resuming hits
 * the same refusal. The failed run therefore keeps WHICH records stopped it
 * (`twins`), so the reviewer answers once for every twin
 * (`identityResolutionForTwins`: use the existing records, or keep both) and
 * the approval goes on instead of stopping again.
 *
 * Small approvals never come here: they keep today's synchronous apply.
 *
 * A REMOVAL of at least as many records (`entity/delete_pack`) comes here too
 * (`kind: "removal"`). It creates nothing, so anybody who may approve it may
 * finish one that stopped: what is already removed is on the request
 * (`services/entities/delete-pack.ts`).
 *
 * AN APPROVED RUN OF AN ASYNC VERB comes here too (agent report 48dbf93b,
 * 18 Nov 2026): approving `fal_generate_image` ran the billed generation inside
 * the approve request, the request outlived the client's wait, and the person
 * saw an error for a run that had succeeded. A `capability.run` proposal whose
 * verb DECLARES `executionMode: "async"` (the catalog's word for "this takes a
 * while") is applied by the same job: the approve returns at once with the
 * run (`kind: "run"`, one step), the job runs it through the same executor, and
 * the proposal then carries the run's real result (`data.runResult`) or the
 * run row its failure.
 */

import { TRPCError } from "@trpc/server";
import {
  and,
  db,
  desc,
  drizzleSql,
  eq,
  inArray,
  lt,
  proposalApplyRuns,
  proposals,
  skills,
  type ProposalApplyRunRow,
} from "@synap/database";
import { config, createLogger } from "@synap-core/core";
import { getBoss } from "@synap/events";
import type { StoredProposalData } from "@synap-core/types";
import { isCompositeProposalData } from "@synap-core/types/proposals";
import {
  DELETE_PACK_PROPOSAL_TYPE,
  readDeletePack,
} from "@synap-core/types/proposals/item-pack";
import { isProposalUndecided } from "@synap-core/types/proposals/attention";
import {
  PROPOSAL_APPROVE_EXPIRE_SECONDS,
  PROPOSAL_APPROVE_QUEUE,
  type ProposalApproveOutcome,
  type ProposalApprovePayload,
} from "@synap/jobs/workers/proposal-approve-worker.js";
import { runForPerson } from "../../access/person-grant.js";
import type { Context } from "../../context.js";
import type { MaterializeProgress } from "../../utils/materialize-composite.js";
import { readWeakDedupWire } from "../../utils/weak-dedup-wire.js";
import { notifyUnseenApprovalFailure } from "./unseen-approval-failure.js";
import { CAPABILITY_RUN_PROPOSAL_TYPE } from "./proposal-class.js";
import {
  classifyThrownFailure,
  safeFailureSentence,
} from "../../routers/proposals/failure-classification.js";

const logger = createLogger({ module: "approval-runs" });

/**
 * A composite proposal of at least this many operations is applied in the
 * background. Measured live: ~5 operations per second through the entity and
 * relation doors (2026-10-23), so 100 operations is ~20 s — the longest a
 * click should hold a request, and well inside the 60–100 s cut of common
 * proxies. Captures and agent graphs are a handful of operations; imports are
 * what cross it.
 */
export const BACKGROUND_APPROVAL_MIN_OPERATIONS = 100;

/** A running attempt whose heartbeat is older than this has stopped. */
export const APPROVAL_RUN_STALE_AFTER_MS = 5 * 60_000;

/**
 * A running job beats at least this often even when it reports no progress: a
 * verb's run makes no progress writes, and a run longer than the stale window
 * would otherwise read `stalled` while it works.
 */
export const APPROVAL_RUN_HEARTBEAT_MS = 60_000;

/** At most one progress write per this interval (plus every phase change). */
export const APPROVAL_PROGRESS_WRITE_INTERVAL_MS = 1_000;

const ACTIVE_STATUSES = ["queued", "running"] as const;

/** What a stalled attempt records when it is retired. */
export const STALLED_RUN_SENTENCE =
  "The approval stopped before it finished (the pod restarted or the worker stopped). What was created is kept; approve again to finish the rest.";
/** The same, of a removal: nothing was created. */
export const STALLED_REMOVAL_SENTENCE =
  "The approval stopped before it finished (the pod restarted or the worker stopped). What was removed stays removed; approve again to finish the rest.";

/** The approve input the job replays — the approve door's input, verbatim. */
export type BackgroundApprovalInput = Parameters<
  typeof import("../../routers/proposals/apply-approval.js").completeProposalApproval
>[0]["input"];

/** The app an approval was made in (the "approved in <app>" stamp). */
export interface ApprovalViaApp {
  publicId: string;
  name: string;
}

/**
 * What the background applies: a large graph's `records`, one approved verb's
 * `run` (its copy says "running", never "creating records"), or a `removal`
 * of many records (`entity/delete_pack`: `done` records checked, `failed`
 * those kept, nothing created or linked).
 */
export type ApprovalRunKind = "records" | "run" | "removal";

/** One attempt, as every reader sees it. */
export interface ApprovalRunView {
  runId: string;
  proposalId: string;
  kind: ApprovalRunKind;
  /** `stalled` = stored `running`, but its heartbeat stopped. */
  state: "queued" | "running" | "succeeded" | "failed" | "stalled";
  phase: "entities" | "relations" | "finishing" | null;
  total: number;
  done: number;
  created: number;
  linked: number;
  failed: number;
  /** A safe sentence (failed / stalled), never raw thrown text. */
  error: string | null;
  /** The failure's class (`conflict`, `validation`…); null while it runs. */
  errorClass: string | null;
  /**
   * The existing records a stopped run met: the same-name gate refused a
   * record because these already exist. The reviewer can then use them, or
   * keep both, for every twin and approve again. Null for any other stop.
   */
  twins: ApprovalRunTwin[] | null;
  /** Records a finished run left out (several twins shared the name). */
  skipped: number;
  /** Who approved — the only person who may resume a partial attempt. */
  approverId: string;
  /** Doors to what was created, once it succeeded. */
  primaryId: string | null;
  sessionId: string | null;
  /** Connections that did not land, from the finished approval. */
  relationsFailed: number;
  startedAt: string | null;
  finishedAt: string | null;
  updatedAt: string;
}

/** An existing record a stopped run met — a door, never a sentence. */
export interface ApprovalRunTwin {
  id: string;
  title: string | null;
  /** The record's kind (profile slug). */
  kind: string;
}

/**
 * Operations a proposal would materialize, or records a removal checks; 0 for
 * anything else.
 */
export function countApprovalOperations(data: unknown): number {
  const removal = readDeletePack(data);
  if (removal) return removal.items.length;
  return isCompositeProposalData(data as StoredProposalData)
    ? (data as { operations: unknown[] }).operations.length
    : 0;
}

/** Is this proposal large enough to apply in the background? */
export function shouldApplyInBackground(data: unknown): boolean {
  return countApprovalOperations(data) >= BACKGROUND_APPROVAL_MIN_OPERATIONS;
}

/** The kind a proposal's background attempt reads as, from its type alone. */
function runKindOf(proposalType: string | null | undefined): ApprovalRunKind {
  if (proposalType === CAPABILITY_RUN_PROPOSAL_TYPE) return "run";
  return proposalType === DELETE_PACK_PROPOSAL_TYPE ? "removal" : "records";
}

/**
 * Does this proposal apply in the background, and as what? A large graph
 * (`records`), or a `capability.run` of a verb that declares itself async
 * (`run`, read from the verb's own row: the catalog decides, never a verb
 * name here). Null: it applies in the request, as before.
 */
export async function backgroundApprovalKind(proposal: {
  proposalType?: string | null;
  data: unknown;
}): Promise<ApprovalRunKind | null> {
  if (shouldApplyInBackground(proposal.data)) {
    return runKindOf(proposal.proposalType);
  }
  if (proposal.proposalType !== CAPABILITY_RUN_PROPOSAL_TYPE) return null;
  const skillId = (proposal.data as { skillId?: unknown } | null)?.skillId;
  if (typeof skillId !== "string" || !skillId) return null;
  const [verb] = await db
    .select({ executionMode: skills.executionMode })
    .from(skills)
    .where(eq(skills.id, skillId))
    .limit(1);
  return verb?.executionMode === "async" ? "run" : null;
}

function isStale(row: ProposalApplyRunRow, now: number): boolean {
  return (
    row.status === "running" &&
    now - row.heartbeatAt.getTime() > APPROVAL_RUN_STALE_AFTER_MS
  );
}

const stalledSentence = (kind: ApprovalRunKind): string =>
  kind === "removal" ? STALLED_REMOVAL_SENTENCE : STALLED_RUN_SENTENCE;

/** The projection every reader gets. */
export function toApprovalRunView(
  row: ProposalApplyRunRow,
  kind: ApprovalRunKind,
  now: number = Date.now()
): ApprovalRunView {
  const stalled = isStale(row, now);
  const result = (row.result ?? {}) as {
    primaryId?: unknown;
    sessionId?: unknown;
    relationsFailed?: unknown;
    skipped?: unknown;
    twins?: unknown;
  };
  return {
    runId: row.id,
    proposalId: row.proposalId,
    kind,
    state: stalled ? "stalled" : row.status,
    phase: row.phase ?? null,
    total: row.total,
    done: row.done,
    created: row.created,
    linked: row.linked,
    failed: row.failed,
    error: stalled ? stalledSentence(kind) : (row.error ?? null),
    errorClass: stalled ? "interrupted" : (row.errorClass ?? null),
    twins:
      !stalled && row.status === "failed" && Array.isArray(result.twins)
        ? (result.twins as ApprovalRunTwin[])
        : null,
    skipped: typeof result.skipped === "number" ? result.skipped : 0,
    approverId: row.userId,
    primaryId: typeof result.primaryId === "string" ? result.primaryId : null,
    sessionId: typeof result.sessionId === "string" ? result.sessionId : null,
    relationsFailed:
      typeof result.relationsFailed === "number" ? result.relationsFailed : 0,
    startedAt: row.startedAt?.toISOString() ?? null,
    finishedAt: row.finishedAt?.toISOString() ?? null,
    updatedAt: row.updatedAt.toISOString(),
  };
}

/** The latest attempt for a proposal, or null when it never ran in the background. */
export async function readLatestApprovalRun(
  proposalId: string
): Promise<ApprovalRunView | null> {
  const [found] = await db
    .select({ run: proposalApplyRuns, proposalType: proposals.proposalType })
    .from(proposalApplyRuns)
    .innerJoin(proposals, eq(proposals.id, proposalApplyRuns.proposalId))
    .where(eq(proposalApplyRuns.proposalId, proposalId))
    .orderBy(desc(proposalApplyRuns.createdAt))
    .limit(1);
  return found
    ? toApprovalRunView(found.run, runKindOf(found.proposalType))
    : null;
}

/**
 * The queued / running attempt for a proposal. A running attempt whose
 * heartbeat stopped is retired as failed first (so a resume can start), and
 * is not returned.
 */
async function activeApprovalRun(
  proposalId: string,
  kind: ApprovalRunKind
): Promise<ProposalApplyRunRow | null> {
  const [row] = await db
    .select()
    .from(proposalApplyRuns)
    .where(
      and(
        eq(proposalApplyRuns.proposalId, proposalId),
        inArray(proposalApplyRuns.status, [...ACTIVE_STATUSES])
      )
    )
    .limit(1);
  if (!row) return null;
  if (!isStale(row, Date.now())) return row;
  const now = new Date();
  await db
    .update(proposalApplyRuns)
    .set({
      status: "failed",
      error: stalledSentence(kind),
      errorClass: "interrupted",
      finishedAt: now,
      updatedAt: now,
    })
    .where(
      and(
        eq(proposalApplyRuns.id, row.id),
        eq(proposalApplyRuns.status, "running"),
        lt(
          proposalApplyRuns.heartbeatAt,
          new Date(now.getTime() - APPROVAL_RUN_STALE_AFTER_MS)
        )
      )
    );
  logger.warn(
    { runId: row.id, proposalId },
    "background approval stalled (no heartbeat) — retired as failed"
  );
  return null;
}

/**
 * A partial attempt by ANOTHER approver blocks this one: the approval's
 * idempotency is keyed by approver, so a second person's apply would create
 * every record the first attempt already created a second time.
 */
async function assertMayResume(
  proposalId: string,
  userId: string
): Promise<void> {
  const [last] = await db
    .select()
    .from(proposalApplyRuns)
    .where(eq(proposalApplyRuns.proposalId, proposalId))
    .orderBy(desc(proposalApplyRuns.createdAt))
    .limit(1);
  if (
    last &&
    last.status === "failed" &&
    last.created + last.linked > 0 &&
    last.userId !== userId
  ) {
    throw new TRPCError({
      code: "CONFLICT",
      message:
        "Part of this proposal was already applied by the person who approved it. Only they can finish it without creating duplicates.",
    });
  }
}

function queuedResult(
  row: ProposalApplyRunRow,
  joined: boolean,
  kind: ApprovalRunKind
): {
  success: true;
  queued: true;
  joined: boolean;
  approvalRun: ApprovalRunView;
} {
  return {
    success: true,
    queued: true,
    joined,
    approvalRun: toApprovalRunView(row, kind),
  };
}

/**
 * Called by `applyProposalApproval` AFTER its gates, for a composite
 * proposal or a capability run. Returns the queued result when the approval went to the
 * background (or joined one already running), null when it applies in this
 * request. Never runs for a caller that did not opt in (`background`), except
 * to refuse a second, synchronous apply of a proposal that is being applied.
 */
export async function handOffBackgroundApproval(args: {
  proposal: {
    id: string;
    data: unknown;
    proposalType?: string | null;
    revisionHistory?: unknown;
  };
  userId: string;
  input: BackgroundApprovalInput;
  ctx: Pick<Context, "workspaceId">;
  viaApp: ApprovalViaApp | null;
  background: boolean;
}): Promise<ReturnType<typeof queuedResult> | null> {
  // Below the threshold no run can exist (only large proposals and async
  // verbs get one), so a small approval keeps its synchronous apply unchanged.
  const kind = await backgroundApprovalKind(args.proposal);
  if (!kind) return null;
  const active = await activeApprovalRun(args.proposal.id, kind);
  if (active) {
    if (args.background) return queuedResult(active, true, kind);
    throw new TRPCError({
      code: "CONFLICT",
      message: `This proposal is being applied right now (${active.done} of ${active.total}). Wait for it to finish.`,
    });
  }
  if (!args.background) return null;
  await assertMayResume(args.proposal.id, args.userId);

  const revision = Array.isArray(args.proposal.revisionHistory)
    ? args.proposal.revisionHistory.length
    : 0;
  const [row] = await db
    .insert(proposalApplyRuns)
    .values({
      proposalId: args.proposal.id,
      userId: args.userId,
      status: "queued",
      // A run is one step: done when the verb has run.
      total: kind === "run" ? 1 : countApprovalOperations(args.proposal.data),
      input: JSON.parse(JSON.stringify(args.input ?? {})),
      viaApp: args.viaApp,
      requestWorkspaceId: args.ctx.workspaceId ?? null,
      revision,
    })
    // `uq_proposal_apply_runs_active`: a concurrent approve won the insert.
    .onConflictDoNothing()
    .returning();
  if (!row) {
    const winner = await activeApprovalRun(args.proposal.id, kind);
    if (winner) return queuedResult(winner, true, kind);
    throw new TRPCError({
      code: "CONFLICT",
      message: "This proposal was just being applied. Reload it and try again.",
    });
  }

  try {
    const jobId = await dispatchApprovalRun(row.id);
    if (jobId) {
      await db
        .update(proposalApplyRuns)
        .set({ jobId })
        .where(eq(proposalApplyRuns.id, row.id));
    }
  } catch (err) {
    const now = new Date();
    await db
      .update(proposalApplyRuns)
      .set({
        status: "failed",
        error:
          "The approval could not be started. Nothing was applied; try again.",
        errorClass: "transient",
        finishedAt: now,
        updatedAt: now,
      })
      .where(eq(proposalApplyRuns.id, row.id));
    logger.error({ err, runId: row.id }, "background approval: enqueue failed");
    throw new TRPCError({
      code: "INTERNAL_SERVER_ERROR",
      message:
        "The approval could not be started. Nothing was applied; try again.",
    });
  }
  logger.info(
    { runId: row.id, proposalId: args.proposal.id, total: row.total, kind },
    "approval handed to the background"
  );
  return queuedResult(row, false, kind);
}

/**
 * Send the run to the queue. Local mode (desktop, PGlite) runs no pg-boss, so
 * the same handler runs in this process, detached from the request.
 */
async function dispatchApprovalRun(runId: string): Promise<string | null> {
  if (config.server.localMode) {
    void runApprovalJob({ runId }).catch((err) =>
      logger.error({ err, runId }, "background approval (local) crashed")
    );
    return null;
  }
  const jobId = await getBoss().send(
    PROPOSAL_APPROVE_QUEUE,
    { runId },
    { retryLimit: 0, expireInSeconds: PROPOSAL_APPROVE_EXPIRE_SECONDS }
  );
  if (!jobId) throw new Error("pg-boss returned no job id");
  return jobId;
}

/**
 * The progress callback for one run: writes at most once per interval (and
 * on every phase change, and at the end). A failed write is logged, never
 * thrown — progress is a report, the apply is the work.
 */
export function approvalProgressWriter(runId: string): {
  write: (p: MaterializeProgress) => Promise<void>;
  flush: () => Promise<void>;
} {
  let lastWriteAt = 0;
  let lastPhase: string | null = null;
  let pending: MaterializeProgress | null = null;
  const flush = async () => {
    const p = pending;
    if (!p) return;
    pending = null;
    lastWriteAt = Date.now();
    lastPhase = p.phase;
    const now = new Date();
    try {
      await db
        .update(proposalApplyRuns)
        .set({
          phase: p.phase,
          total: p.total,
          done: p.done,
          created: p.created,
          linked: p.linked,
          failed: p.failed,
          heartbeatAt: now,
          updatedAt: now,
        })
        .where(
          and(
            eq(proposalApplyRuns.id, runId),
            eq(proposalApplyRuns.status, "running")
          )
        );
    } catch (err) {
      logger.warn({ err, runId }, "background approval: progress write failed");
    }
  };
  const write = async (p: MaterializeProgress) => {
    pending = p;
    const due =
      p.phase !== lastPhase ||
      p.done >= p.total ||
      Date.now() - lastWriteAt >= APPROVAL_PROGRESS_WRITE_INTERVAL_MS;
    if (due) await flush();
  };
  return { write, flush };
}

/** A failure a person can read, from whatever the apply threw. */
function failureOf(err: unknown): {
  sentence: string;
  errorClass: string | null;
} {
  const meta = classifyThrownFailure(err);
  return {
    sentence: safeFailureSentence(err, meta),
    errorClass: meta.errorClass ?? null,
  };
}

/** The records a same-name refusal named, when that is what stopped the run. */
function twinsOf(err: unknown): ApprovalRunTwin[] | null {
  if (!(err instanceof TRPCError) || err.code !== "CONFLICT") return null;
  const wire = readWeakDedupWire(err.cause);
  if (!wire || wire.candidates.length === 0) return null;
  return wire.candidates
    .slice(0, 5)
    .map((c) => ({ id: c.id, title: c.title, kind: c.type }));
}

/**
 * The job: claim the run, re-read the proposal, apply it through the approval
 * door after its gates, and record how it ended. Registered as the
 * `proposal-approve` handler at api boot. The same queue carries a failed
 * request the pod applies again by itself (`auto-apply-failed.ts`).
 */
export async function runApprovalJob(
  payload: ProposalApprovePayload
): Promise<ProposalApproveOutcome> {
  if ("autoApply" in payload) {
    const { runAutoApplyJob } = await import("./auto-apply-failed.js");
    return runAutoApplyJob(payload.autoApply);
  }
  const startedAt = new Date();
  const [run] = await db
    .update(proposalApplyRuns)
    .set({
      status: "running",
      startedAt,
      heartbeatAt: startedAt,
      updatedAt: startedAt,
    })
    .where(
      and(
        eq(proposalApplyRuns.id, payload.runId),
        eq(proposalApplyRuns.status, "queued")
      )
    )
    .returning();
  if (!run) {
    // Already claimed (a redelivery) or retired: nothing to apply twice.
    logger.warn(
      { runId: payload.runId },
      "background approval: run not queued"
    );
    return { status: "skipped" };
  }

  const progress = approvalProgressWriter(run.id);
  // A verb's run reports no progress: beat anyway, so a run longer than the
  // stale window is not read as stopped while it works.
  const beat = setInterval(() => {
    const at = new Date();
    void db
      .update(proposalApplyRuns)
      .set({ heartbeatAt: at, updatedAt: at })
      .where(
        and(
          eq(proposalApplyRuns.id, run.id),
          eq(proposalApplyRuns.status, "running")
        )
      )
      .catch((err: unknown) =>
        logger.warn({ err, runId: run.id }, "background approval: beat failed")
      );
  }, APPROVAL_RUN_HEARTBEAT_MS);
  beat.unref?.();
  try {
    const proposal = await db.query.proposals.findFirst({
      where: eq(proposals.id, run.proposalId),
    });
    if (!proposal) {
      throw new TRPCError({
        code: "NOT_FOUND",
        message: "This proposal no longer exists, so nothing was applied.",
      });
    }
    if (!isProposalUndecided(proposal.status)) {
      throw new TRPCError({
        code: "CONFLICT",
        message:
          "This proposal was decided while the approval waited, so it was not applied again.",
      });
    }
    const revision = Array.isArray(proposal.revisionHistory)
      ? proposal.revisionHistory.length
      : 0;
    if (revision !== run.revision) {
      throw new TRPCError({
        code: "CONFLICT",
        message:
          "The proposal was revised after you approved it. Review the new version and approve again.",
      });
    }

    const { completeProposalApproval } =
      await import("../../routers/proposals/apply-approval.js");
    // The request's context, rebuilt: the approver as the human user, the
    // workspace header the request carried. Every gate already ran in the
    // request (`applyProposalApproval`); no agent can reach this point. The
    // approver's team roles bound what it reads, as they did the request.
    const ctx = {
      db,
      authenticated: true,
      userId: run.userId,
      workspaceId: run.requestWorkspaceId ?? null,
    } as unknown as Context;
    const result = await runForPerson(run.userId, null, () =>
      completeProposalApproval(
        {
          proposal,
          userId: run.userId,
          input: {
            ...(run.input as BackgroundApprovalInput),
            proposalId: proposal.id,
          },
          ctx,
        },
        (run.viaApp as ApprovalViaApp | null) ?? null,
        { onProgress: progress.write }
      )
    );
    await progress.flush();
    if (!result.success) {
      throw new TRPCError({
        code: "PRECONDITION_FAILED",
        // A capture that applied part of itself says so: what landed stays,
        // and its request names what needs a fix (`member-fixes.ts`).
        message: result.partial
          ? `${result.partial.filed} of ${result.partial.total} items were filed. The rest needs a fix: open the request.`
          : "The approval did not apply.",
      });
    }
    const finishedAt = new Date();
    await db
      .update(proposalApplyRuns)
      .set({
        status: "succeeded",
        phase: "finishing",
        done: drizzleSql`${proposalApplyRuns.total}`,
        result: {
          primaryId: result.primaryId ?? null,
          sessionId: proposal.sessionId ?? null,
          created: result.created ?? null,
          linked: result.linked ?? null,
          relationsFailed: result.relationsFailed?.length ?? 0,
          skipped: result.entitiesSkipped?.length ?? 0,
        },
        heartbeatAt: finishedAt,
        finishedAt,
        updatedAt: finishedAt,
      })
      .where(eq(proposalApplyRuns.id, run.id));
    return { status: "succeeded" };
  } catch (err) {
    await progress.flush();
    const { sentence, errorClass } = failureOf(err);
    const twins = twinsOf(err);
    const finishedAt = new Date();
    await db
      .update(proposalApplyRuns)
      .set({
        status: "failed",
        error: sentence,
        errorClass,
        ...(twins ? { result: { twins } } : {}),
        heartbeatAt: finishedAt,
        finishedAt,
        updatedAt: finishedAt,
      })
      .where(eq(proposalApplyRuns.id, run.id));
    logger.error(
      { err, runId: run.id, proposalId: run.proposalId },
      "background approval failed"
    );
    // The request returned long ago: nobody saw this fail. Tell the owner
    // while the proposal is still undecided (plan 8032a127 D6).
    await notifyUnseenApprovalFailure(run.proposalId, { sentence });
    return { status: "failed" };
  } finally {
    clearInterval(beat);
  }
}
