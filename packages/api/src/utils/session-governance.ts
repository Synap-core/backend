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

/**
 * Does any session with this id exist on this pod, whoever's it is? Any
 * status. Throws on a failed read.
 */
export async function readSessionExists(sessionId: string): Promise<boolean> {
  const [row] = await db
    .select({ id: focusSessions.id })
    .from(focusSessions)
    .where(eq(focusSessions.id, sessionId))
    .limit(1);
  return !!row;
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

/**
 * Whether a session born now asks first (tighten only): a session born under
 * one that asks first asks first too. It is a child of `parentSessionId`, or
 * an AGENT starts it while its request belongs to one (a run's own MCP
 * `start_session`, a playbook run it launches), or it was proposed from one
 * (`fromSessionIds`: the session a proposal to start it was filed in).
 * Otherwise a run escapes its rule by opening a session of its own. The ONE
 * derivation for every door that births a session: the direct start
 * (`create-session.ts`), a playbook run (`run-playbook.ts`) and an approved
 * start (`executors/focus-session.ts`).
 */
export async function bornAsksFirst(opts: {
  parentSessionId?: string | null;
  fromSessionIds?: ReadonlyArray<string | null | undefined>;
  agentUserId?: string | null;
}): Promise<boolean> {
  const ids = [opts.parentSessionId, ...(opts.fromSessionIds ?? [])].filter(
    (id): id is string => typeof id === "string" && id.length > 0
  );
  if (ids.length === 0 && !opts.agentUserId) return false;
  return (
    await readStrictestSessionRule(ids, { includeRequest: !!opts.agentUserId })
  ).forceProposeWrites;
}

/**
 * A run's OWN bookkeeping: a write to the row of a session the write's rule
 * comes from (its stage, progress, outputs, close). It is not an output of
 * the run, so neither rule holds it: a trial run goes on, and a run that
 * asks first does not freeze (its progress, stage and outputs would each
 * become a request). Room posts never reach the gate (they pass the grant
 * check only). What the session update floors on its own (criteria, a
 * person's ask withdrawn, letting a playbook go) still proposes: those force
 * the write themselves. The ONE exemption both rules read.
 */
export function isRunOwnBookkeeping(
  write: { subjectType: string; data?: unknown },
  ruleSessionIds: ReadonlyArray<string | null | undefined>
): boolean {
  if (write.subjectType !== "focus_session") return false;
  const id = (write.data as { id?: unknown } | undefined)?.id;
  return typeof id === "string" && ruleSessionIds.includes(id);
}
