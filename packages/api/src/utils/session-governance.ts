/**
 * The ONE read of a focus session's write governance: whether its AI writes
 * are proposals (`metadata.governance.forceProposeWrites`, stamped by a
 * propose-only playbook run, an asks-first automation's run, a first session),
 * whether it is a TRIAL run, and the deliverables it declared.
 *
 * Two doors read it, so they cannot disagree about one session:
 *   - the single-write gate (`checkPermissionOrPropose`, best-effort through
 *     `loadSessionGovernanceContext` in permission-check.ts);
 *   - the capture graph's member verdict (`captureGraphMemberVerdict`), so a
 *     run's whole capture follows the session's proposal rule as each single
 *     write already did.
 *
 * And who may name it (`readSessionAccess`): its owner, or a person who may
 * write in its ROOM (the session's channel: a second member's turn there names
 * the owner's session). The Hub door refuses anyone else, because the rule
 * rides the session a write names.
 *
 * THE STRICTEST RULE WINS (`readStrictestSessionRule`): a write is judged by
 * every session it belongs to — the one it names, the one the caller named at
 * the door, the run it comes from — and any that asks first makes it a
 * proposal; any trial refuses it. A session that cannot be read asks first
 * (fail closed). So a run's own session always counts, whatever else a call
 * names.
 *
 * `readSessionGovernanceContext` throws on a failed read: each caller says
 * what an unread session means for it.
 */
import {
  and,
  channelMembers,
  channels,
  db,
  drizzleSql,
  eq,
  focusSessions,
  getDerivedSessionId,
  getNamedSessionId,
  getRequestRunReport,
  isRunSession,
  workspaceMembers,
} from "@synap/database";
// The governance read keys on the schema table exactly as the gate always
// did (its suites stub `db.query.focusSessions` over it).
import { focusSessions as focusSessionsTable } from "@synap/database/schema";
import { trialStampOf } from "@synap/capability-gate";
import type { ExpectedOutput } from "@synap/playbooks";

/** What the ONE session read yields: the governance flags and the slots. */
export interface SessionGovernanceContext {
  /** Every AI write in this session is a proposal (decision rung 2.1). */
  forceProposeWrites: boolean;
  /**
   * A TRIAL run's session (the rule lab, design b199a3a4 slice 1b,
   * `metadata.trial`): every AI write in it is refused.
   */
  trial: boolean;
  expectedOutputs: ExpectedOutput[];
}

/** Read `sessionId`'s governance. An absent row governs nothing. */
export async function readSessionGovernanceContext(
  sessionId: string
): Promise<SessionGovernanceContext> {
  const session = await db.query.focusSessions.findFirst({
    where: eq(focusSessionsTable.id, sessionId),
    columns: { metadata: true, expectedOutputs: true },
  });
  const governance = (session?.metadata as Record<string, unknown> | undefined)
    ?.governance as { forceProposeWrites?: unknown } | undefined;
  return {
    forceProposeWrites: governance?.forceProposeWrites === true,
    trial: trialStampOf(session?.metadata) !== null,
    expectedOutputs: Array.isArray(session?.expectedOutputs)
      ? (session.expectedOutputs as ExpectedOutput[])
      : [],
  };
}

/**
 * May `userId` name `sessionId` on a request? `owned`: it is theirs. `room`:
 * they may write in its room (the session's channel: its owner, or a member
 * who is also in the channel's space). Any status: a closed one still is.
 * Throws on a failed read.
 */
export async function readSessionAccess(
  userId: string,
  sessionId: string
): Promise<"owned" | "room" | "none"> {
  const [owned] = await db
    .select({ id: focusSessions.id })
    .from(focusSessions)
    .where(
      and(eq(focusSessions.id, sessionId), eq(focusSessions.userId, userId))
    )
    .limit(1);
  if (owned) return "owned";
  const [room] = await db
    .select({ id: focusSessions.id })
    .from(focusSessions)
    .innerJoin(channels, eq(channels.id, focusSessions.channelId))
    .where(
      and(
        eq(focusSessions.id, sessionId),
        drizzleSql`(${channels.userId} = ${userId} or (exists (
          select 1 from ${channelMembers}
          where ${channelMembers.channelId} = ${channels.id}
            and ${channelMembers.memberId} = ${userId}
        ) and (${channels.workspaceId} is null or exists (
          select 1 from ${workspaceMembers}
          where ${workspaceMembers.workspaceId} = ${channels.workspaceId}
            and ${workspaceMembers.userId} = ${userId}
        ))))`
      )
    )
    .limit(1);
  return room ? "room" : "none";
}

/** Is `sessionId` a session of `userId`? Any status: a closed one still is. */
export async function readSessionOwnership(
  userId: string,
  sessionId: string
): Promise<"owned" | "not-owned"> {
  return (await readSessionAccess(userId, sessionId)) === "owned"
    ? "owned"
    : "not-owned";
}

/**
 * The sessions THIS request belongs to beyond the one a write names: the
 * session the caller named at the door (Hub `X-Session-Id`, MCP `sessionId`),
 * the run session the MCP door derived for a worker's run, and the session a
 * run's own config names (`X-Synap-Session`). Never a guess: a derived
 * session counts only when it is the run's own.
 */
export function requestRuleSessionIds(): string[] {
  const derived = getDerivedSessionId();
  return [
    getNamedSessionId(),
    derived && isRunSession(derived) ? derived : undefined,
    getRequestRunReport()?.sessionId,
  ].filter((id): id is string => typeof id === "string" && id.length > 0);
}

/** The rule a write follows: the strictest of every session it belongs to. */
export interface StrictestSessionRule {
  forceProposeWrites: boolean;
  trial: boolean;
}

/**
 * Read each distinct session of `ids` (and of the request,
 * {@link requestRuleSessionIds}) and keep the strictest rule. A session that
 * cannot be read asks first: an unread rule is never "no rule". A trial stamp
 * that cannot be read is not assumed (the write then proposes, never lands
 * unseen).
 */
export async function readStrictestSessionRule(
  ids: ReadonlyArray<string | null | undefined>,
  opts: {
    includeRequest?: boolean;
    /** Sessions the caller already read, not read again. */
    known?: ReadonlyMap<string, StrictestSessionRule>;
  } = {}
): Promise<StrictestSessionRule> {
  const all = new Set(
    [
      ...ids,
      ...(opts.includeRequest === false ? [] : requestRuleSessionIds()),
    ].filter((id): id is string => typeof id === "string" && id.length > 0)
  );
  const rule: StrictestSessionRule = {
    forceProposeWrites: false,
    trial: false,
  };
  for (const id of all) {
    const known = opts.known?.get(id);
    if (known) {
      rule.forceProposeWrites ||= known.forceProposeWrites;
      rule.trial ||= known.trial;
      continue;
    }
    try {
      const context = await readSessionGovernanceContext(id);
      rule.forceProposeWrites ||= context.forceProposeWrites;
      rule.trial ||= context.trial;
    } catch {
      rule.forceProposeWrites = true;
    }
  }
  return rule;
}
