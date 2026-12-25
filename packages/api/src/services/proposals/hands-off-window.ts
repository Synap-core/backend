/**
 * HANDS-OFF WINDOWS (0582): the person's doors (open, extend, end) and the one
 * answer a window gives, to a `dev.deploy_approval` as it is filed.
 *
 * A window's answer is NEVER the person's click, and says so everywhere it is
 * recorded: the proposal goes to `auto_approved` with NO reviewer
 * (`reviewedBy` null) and `data.handsOff` names the window; the session's
 * `devLoop.deploy` stamp carries `answeredBy: "hands_off_window"` and no
 * `approvedBy`; a stage it enters is recorded `via: "hands_off_window"`. So
 * every reader of a PERSON's approval (`gates.deploy`, `gates.ownerDeploys`,
 * `deploys`) keeps leaving it out; `windowDeploys` lists it apart.
 *
 * Like the approval itself, the answer RECORDS and never runs anything.
 *
 * Fail closed: a refusal, an unreadable row or a throw leaves the proposal
 * pending for the person, as if there were no window.
 */
import {
  and,
  appendSessionStageHistory,
  db,
  drizzleSql,
  eq,
  focusSessions,
  handsOffWindows,
  inArray,
  isNull,
  ne,
  proposals,
  ProposalStatus,
  transitionProposal,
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
import { createLogger } from "@synap-core/core";
import { TRPCError } from "@trpc/server";
import {
  DEV_LOOP_METADATA_KEY,
  mergeSessionMetadata,
} from "../focus-sessions/session-metadata.js";
import {
  DEV_DEPLOY_APPROVAL_TYPE,
  DevDeployApprovalPayloadSchema,
  stageAfterDevGate,
} from "./dev-approval.js";
import {
  handsOffWaitReason,
  isHandsOffWindowActive,
} from "./hands-off-rules.js";

const logger = createLogger({ module: "hands-off-window" });

const MAX_MS = HANDS_OFF_MAX_DAYS * 24 * 60 * 60 * 1000;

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

/** End it now. Idempotent. What it already answered stays answered. */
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
 * Answer a deploy approval that was JUST filed, if the person's window covers
 * it. `null` = no window is running (nothing to tell the filer). Never throws.
 */
export async function answerByHandsOffWindow(p: {
  proposalId: string;
  userId: string;
}): Promise<HandsOffOutcome | null> {
  try {
    if (!(await readHandsOffWindow(p.userId))) return null;
    return await answer(p);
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

async function answer(p: {
  proposalId: string;
  userId: string;
}): Promise<HandsOffOutcome | null> {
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
      metadata: focusSessions.metadata,
    })
    .from(focusSessions)
    .where(eq(focusSessions.id, proposal.targetId))
    .limit(1);
  if (!session || session.userId !== p.userId) {
    throw new Waits("The session is not this person's.");
  }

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
      [HANDS_OFF_DATA_KEY]: { windowId: window.id, answeredAt },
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

    const devLoop = (session.metadata as Record<string, unknown> | null)?.[
      DEV_LOOP_METADATA_KEY
    ];
    const stamped = await tx
      .update(focusSessions)
      .set({
        metadata: mergeSessionMetadata({
          [DEV_LOOP_METADATA_KEY]: {
            ...(devLoop && typeof devLoop === "object" ? devLoop : {}),
            deploy: {
              approvedAt: answeredAt,
              answeredBy: "hands_off_window",
              handsOffWindowId: window.id,
              proposalId: p.proposalId,
              repo: payload.repo,
              branch: payload.branch,
              commitSha: payload.commitSha,
              targetHost: payload.targetHost,
              deployCommand: payload.deployCommand,
              gatePassed: true,
            },
          },
        }),
        ...(nextStage !== null
          ? {
              currentStage: nextStage,
              stageHistory: appendSessionStageHistory({
                fromStage: session.currentStage,
                toStage: nextStage,
                userId: p.userId,
                agentUserId: proposal.agentUserId,
                via: "hands_off_window",
                at: now,
              }),
            }
          : {}),
        updatedAt: now,
      })
      .where(
        and(
          eq(focusSessions.id, session.id),
          drizzleSql`${focusSessions.currentStage} IS NOT DISTINCT FROM ${session.currentStage}`
        )
      )
      .returning({ id: focusSessions.id });
    if (stamped.length === 0) {
      throw new Waits("The session moved while the window checked it.");
    }
    return { answered: true as const, windowId: window.id };
  });
}
