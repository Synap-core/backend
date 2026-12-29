/**
 * HANDS-OFF WINDOWS (0595): the person's doors (open, extend, end) and the one
 * answer a window gives, to a `dev.deploy_approval` as it is filed.
 *
 * A window's answer is NEVER the person's click, and says so everywhere it is
 * recorded: the proposal goes to `auto_approved` with NO reviewer
 * (`reviewedBy` null) and `data.handsOff` names the window; a stage it enters
 * is recorded `via: "hands_off_window"`. The approval receipt a person's click
 * stamps on the session's metadata is NOT written: it says who approved. So
 * every reader of a PERSON's approval (`gates.deploy`, `gates.ownerDeploys`,
 * `deploys`) keeps leaving it out; `windowDeploys` lists it apart.
 *
 * Like the approval itself, the answer RECORDS and never runs anything.
 *
 * The filing agent's gate report is not the proof: the pod reads the commit's
 * required checks from GitHub itself (`connectors/github-commit-proof.ts`),
 * once, as the approval is filed. Checks still running then = the person.
 *
 * Fail closed: a refusal, an unreadable row or a throw leaves the proposal
 * pending for the person, as if there were no window.
 */
import {
  and,
  appendSessionStageHistory,
  db,
  desc,
  drizzleSql,
  eq,
  focusSessions,
  handsOffWindows,
  inArray,
  isNull,
  ne,
  or,
  proposals,
  ProposalStatus,
  transitionProposal,
  users,
} from "@synap/database";
import {
  HANDS_OFF_MAX_DAYS,
  type HandsOffAction,
  type HandsOffWindow,
} from "@synap/database/schema";
import {
  AWAITED_GATE_PROPOSAL_TYPES,
  STAGE_GATE_PROPOSAL_TYPES,
  resolveStageGate,
} from "@synap/playbooks";
import { loadSessionProcess } from "@synap/jobs/utils/session-process.js";
import { DAY_MS } from "@synap-core/types/time";
import { createLogger } from "@synap-core/core";
import { TRPCError } from "@trpc/server";
import { proveCommitOnGithub } from "../../connectors/github-commit-proof.js";
import {
  DEV_DEPLOY_APPROVAL_TYPE,
  DevDeployApprovalPayloadSchema,
  type DevDeployApprovalPayload,
  stageAfterDevGate,
} from "./dev-approval.js";
import {
  ACTION_OF_STEP,
  changedFilesWaitReason,
  handsOffWaitReason,
  isHandsOffWindowActive,
} from "./hands-off-rules.js";

const logger = createLogger({ module: "hands-off-window" });

const MAX_MS = HANDS_OFF_MAX_DAYS * DAY_MS;

/** The marker the answer writes on the proposal (`data.handsOff`). */
export const HANDS_OFF_DATA_KEY = "handsOff";

// ── The person's doors ──────────────────────────────────────────────────────
// Callers must have checked `assertSignedInPerson` (the router does).

function assertEnd(expiresAt: Date, openedAt: Date, now: Date): void {
  if (!(expiresAt > now)) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "The window must end in the future.",
    });
  }
  if (expiresAt.getTime() - openedAt.getTime() > MAX_MS) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: `A window lasts at most ${HANDS_OFF_MAX_DAYS} days from when it was opened.`,
    });
  }
}

/** The person's running window, or null. */
export async function readHandsOffWindow(
  userId: string,
  now = new Date()
): Promise<HandsOffWindow | null> {
  const [row] = await db
    .select()
    .from(handsOffWindows)
    .where(
      and(eq(handsOffWindows.userId, userId), isNull(handsOffWindows.endedAt))
    )
    .limit(1);
  return row && isHandsOffWindowActive(row, now) ? row : null;
}

/** Open one; the one it replaces is ended in the same transaction. */
export async function openHandsOffWindow(p: {
  userId: string;
  actions: HandsOffAction[];
  repos: string[];
  expiresAt: Date;
}): Promise<HandsOffWindow> {
  const now = new Date();
  assertEnd(p.expiresAt, now, now);
  return db.transaction(async (tx) => {
    await tx
      .update(handsOffWindows)
      .set({ endedAt: now })
      .where(
        and(
          eq(handsOffWindows.userId, p.userId),
          isNull(handsOffWindows.endedAt)
        )
      );
    const [row] = await tx
      .insert(handsOffWindows)
      .values({
        userId: p.userId,
        actions: [...new Set(p.actions)],
        repos: [...new Set(p.repos.map((r) => r.trim().toLowerCase()))],
        openedAt: now,
        expiresAt: p.expiresAt,
      })
      .returning();
    return row!;
  });
}

/** Move the end of a RUNNING window. An ended or expired one stays over. */
export async function extendHandsOffWindow(p: {
  userId: string;
  id: string;
  expiresAt: Date;
}): Promise<HandsOffWindow> {
  return db.transaction(async (tx) => {
    const now = new Date();
    const mine = and(
      eq(handsOffWindows.id, p.id),
      eq(handsOffWindows.userId, p.userId)
    );
    const [row] = await tx
      .select()
      .from(handsOffWindows)
      .where(mine)
      .for("update");
    if (!row || !isHandsOffWindowActive(row, now)) {
      throw new TRPCError({
        code: "NOT_FOUND",
        message: "That window is over. Open a new one.",
      });
    }
    assertEnd(p.expiresAt, row.openedAt, now);
    const [updated] = await tx
      .update(handsOffWindows)
      .set({ expiresAt: p.expiresAt })
      .where(mine)
      .returning();
    return updated!;
  });
}

/**
 * End it now. Idempotent. What it answered stays on record, but `windowDeploys`
 * stops listing it, so an answer not shipped yet no longer opens a gate.
 */
export async function endHandsOffWindow(userId: string): Promise<void> {
  await db
    .update(handsOffWindows)
    .set({ endedAt: new Date() })
    .where(
      and(eq(handsOffWindows.userId, userId), isNull(handsOffWindows.endedAt))
    );
}

// ── The answer ──────────────────────────────────────────────────────────────

export type HandsOffOutcome =
  { answered: true; windowId: string } | { answered: false; reason: string };

/** Rolls the answer back; `message` is why the approval waits. */
class Waits extends Error {}

const GATE_TYPES: string[] = [
  ...STAGE_GATE_PROPOSAL_TYPES,
  ...AWAITED_GATE_PROPOSAL_TYPES,
];

/** The step that waits for a deploy approval, the one gate a window answers. */
function isDeployGate(stage: unknown): boolean {
  const gate = resolveStageGate(stage);
  return (
    gate?.kind === "awaits" && gate.proposalType === DEV_DEPLOY_APPROVAL_TYPE
  );
}

/**
 * The commit last approved for the same step, repository and target, by this
 * person or by a window of theirs. Everything up to it had a yes, so what a new
 * publish or deploy ships is what came after it. Null = none.
 */
async function lastApprovedCommit(p: {
  proposalId: string;
  userId: string;
  payload: DevDeployApprovalPayload;
}): Promise<string | null> {
  const field = (key: string) => drizzleSql`${proposals.data} ->> ${key}::text`;
  const [row] = await db
    .select({ commitSha: drizzleSql<string | null>`${field("commitSha")}` })
    .from(proposals)
    .leftJoin(users, eq(users.id, proposals.reviewedBy))
    .where(
      and(
        eq(proposals.targetType, "focus_session"),
        eq(proposals.proposalType, DEV_DEPLOY_APPROVAL_TYPE),
        eq(proposals.subjectUserId, p.userId),
        ne(proposals.id, p.proposalId),
        or(
          and(
            eq(proposals.status, ProposalStatus.APPROVED),
            eq(users.userType, "human")
          ),
          and(
            eq(proposals.status, ProposalStatus.AUTO_APPROVED),
            drizzleSql`${proposals.data} ? ${HANDS_OFF_DATA_KEY}::text`
          )
        ),
        drizzleSql`${field("step")} = ${p.payload.step ?? ""}`,
        drizzleSql`lower(trim(${field("repo")})) = ${p.payload.repo.trim().toLowerCase()}`,
        drizzleSql`${field("targetHost")} = ${p.payload.targetHost}`
      )
    )
    .orderBy(desc(proposals.reviewedAt))
    .limit(1);
  const sha = row?.commitSha ?? "";
  return /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i.test(sha) ? sha : null;
}

/**
 * Answer a deploy approval that was JUST filed, if the person's window covers
 * it. `null` = no window is running (nothing to tell the filer). Never throws.
 */
export async function answerByHandsOffWindow(p: {
  proposalId: string;
  userId: string;
}): Promise<HandsOffOutcome | null> {
  try {
    const window = await readHandsOffWindow(p.userId);
    if (!window) return null;
    return await answer(p, window);
  } catch (err) {
    if (err instanceof Waits) return { answered: false, reason: err.message };
    logger.warn(
      { err, proposalId: p.proposalId },
      "hands-off window: could not decide — the approval waits for the person"
    );
    return {
      answered: false,
      reason: "The window could not check this approval.",
    };
  }
}

async function answer(
  p: { proposalId: string; userId: string },
  running: HandsOffWindow
): Promise<HandsOffOutcome | null> {
  // The STORED row decides, never the caller's copy of it.
  const [proposal] = await db
    .select({
      proposalType: proposals.proposalType,
      targetId: proposals.targetId,
      subjectUserId: proposals.subjectUserId,
      agentUserId: proposals.agentUserId,
      data: proposals.data,
    })
    .from(proposals)
    .where(eq(proposals.id, p.proposalId))
    .limit(1);
  if (
    proposal?.proposalType !== DEV_DEPLOY_APPROVAL_TYPE ||
    proposal.subjectUserId !== p.userId
  ) {
    throw new Waits("Not a deploy approval of this person.");
  }
  const payload = DevDeployApprovalPayloadSchema.parse(proposal.data);

  const [session] = await db
    .select({
      id: focusSessions.id,
      userId: focusSessions.userId,
      playbookId: focusSessions.playbookId,
      currentStage: focusSessions.currentStage,
    })
    .from(focusSessions)
    .where(eq(focusSessions.id, proposal.targetId))
    .limit(1);
  if (!session || session.userId !== p.userId) {
    throw new Waits("The session is not this person's.");
  }

  // The filing's own words first (no call for one that waits anyway), then
  // GitHub, outside the transaction. That read takes seconds, so the session's
  // gates are read after it, and the words are judged again under the lock.
  const early = handsOffWaitReason(payload, running, new Date());
  if (early) throw new Waits(early);
  const action = ACTION_OF_STEP[payload.step!];
  const proof = await proveCommitOnGithub({
    userId: p.userId,
    repo: payload.repo.trim(),
    commitSha: payload.commitSha,
    action,
    command: payload.deployCommand,
    since:
      action === "merge" ? null : await lastApprovedCommit({ ...p, payload }),
  });
  if (!proof.ok) throw new Waits(proof.reason);
  // What GitHub says would ship, whatever the filing declared.
  const touched = changedFilesWaitReason(proof.files, action);
  if (touched) throw new Waits(touched);

  // Every OTHER human gate stays the person's: one still open on this session
  // is not walked past, and neither is one the stages declare.
  const [openGate] = await db
    .select({ id: proposals.id })
    .from(proposals)
    .where(
      and(
        eq(proposals.targetType, "focus_session"),
        eq(proposals.targetId, session.id),
        eq(proposals.status, ProposalStatus.PENDING),
        inArray(proposals.proposalType, GATE_TYPES),
        ne(proposals.proposalType, DEV_DEPLOY_APPROVAL_TYPE)
      )
    )
    .limit(1);
  if (openGate) {
    throw new Waits("Another approval on this session waits for the person.");
  }
  const stages =
    (
      await loadSessionProcess({
        sessionId: session.id,
        playbookId: session.playbookId,
      })
    )?.stages ?? [];
  // From where the session stands (an unknown stage reads as the start).
  const at = Math.max(
    0,
    stages.findIndex((s) => s?.key === session.currentStage)
  );
  if (stages.slice(at).some((s) => resolveStageGate(s) && !isDeployGate(s))) {
    throw new Waits("The session's steps still hold another gate.");
  }
  const atGate = isDeployGate(stages[at]);
  if (!atGate && stages.some(isDeployGate)) {
    throw new Waits("The session is not at its deploy step.");
  }
  const nextStage = atGate
    ? stageAfterDevGate(stages, DEV_DEPLOY_APPROVAL_TYPE)
    : null;

  return db.transaction(async (tx) => {
    // Locked: ending the window and answering under it cannot interleave.
    const [window] = await tx
      .select()
      .from(handsOffWindows)
      .where(
        and(
          eq(handsOffWindows.userId, p.userId),
          isNull(handsOffWindows.endedAt)
        )
      )
      .for("update");
    if (!window) throw new Waits("The window is over.");
    const now = new Date();
    const reason = handsOffWaitReason(payload, window, now);
    if (reason) throw new Waits(reason);

    const answeredAt = now.toISOString();
    const marker = JSON.stringify({
      [HANDS_OFF_DATA_KEY]: {
        windowId: window.id,
        answeredAt,
        // What GitHub said passed, not what the filing said.
        checksPassed: proof.checks,
      },
    });
    const claimed = await transitionProposal(tx, {
      to: ProposalStatus.AUTO_APPROVED,
      from: [ProposalStatus.PENDING],
      // Named, or the door would record the filing agent as who approved it.
      actor: { kind: "system" },
      reason: `Answered by hands-off window ${window.id}`,
      set: {
        // Nobody reviewed it: the window answered. `reviewedAt` = settled.
        reviewedBy: null,
        reviewedAt: now,
        updatedAt: now,
        data: drizzleSql`${proposals.data} || ${marker}::jsonb`,
      },
      where: and(
        eq(proposals.id, p.proposalId),
        // Still the payload that was judged (a revision in between waits).
        drizzleSql`${proposals.data} = ${JSON.stringify(proposal.data)}::jsonb`
      ),
    }).returning({ id: proposals.id });
    if (claimed.length === 0) {
      throw new Waits("The approval changed while the window checked it.");
    }

    // At its deploy step, the session goes on to the next one.
    if (nextStage !== null) {
      const moved = await tx
        .update(focusSessions)
        .set({
          currentStage: nextStage,
          stageHistory: appendSessionStageHistory({
            fromStage: session.currentStage,
            toStage: nextStage,
            userId: p.userId,
            agentUserId: proposal.agentUserId,
            via: "hands_off_window",
            at: now,
          }),
          updatedAt: now,
        })
        .where(
          and(
            eq(focusSessions.id, session.id),
            drizzleSql`${focusSessions.currentStage} IS NOT DISTINCT FROM ${session.currentStage}`
          )
        )
        .returning({ id: focusSessions.id });
      if (moved.length === 0) {
        throw new Waits("The session moved while the window checked it.");
      }
    }
    return { answered: true as const, windowId: window.id };
  });
}
