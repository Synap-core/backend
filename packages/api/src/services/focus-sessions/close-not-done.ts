/**
 * "Done" is checked, not claimed (firewall F11, pod document 9ca0c96b §5,
 * founder-approved 29 Oct 2026).
 *
 * An AGENT's close with `terminalStatus: "closed"` is refused while the
 * session still owes required work (founder's rules, 29 Oct; overridable):
 *   - a required criterion that does not pass and is the agent's: one it can
 *     still check (`pendingCriteria`, `evaluations/evaluate.ts`), and one whose
 *     automatic checks are spent, which it closes only with a `reason` (founder
 *     decision 472bad3b, 24 Dec 2026: it is never handed to the person);
 *   - a required deliverable an agent owes that is still open (its own, or
 *     one delegated to another agent: `delegatedTo`);
 *   - a required deliverable the PERSON owes that is still open (`owner:
 *     "human"`), the slot an outcome-with-`verify` folds into included: the
 *     session waits for the person, or closes with a reason;
 *   - a `blocked_on_you` or `handoff` another session's agent sent this one
 *     that its agent never read (`session-inbox.ts`, finding cc65844a): the
 *     other session waits on an answer that closing would bury. Read it
 *     (the change-feed wait marks it read), answer it, or close with a reason.
 * The refusal names every one of them and only ways out that work: grade,
 * claim or withdraw the agent's items; wait for the person (leave the session
 * open or pause it); close `cancelled` / `failed` when that is true; or name
 * WHY it closes anyway (`reason`), posted as one line in the session room.
 *
 * WAITING ON THE PERSON'S REVIEW never blocks. It is listed (`waiting`), so
 * the close says what it leaves:
 *   - a criterion only the PERSON can grade (`check.kind: "human"`, one a
 *     person already graded, and the criterion folded from a person-owned
 *     outcome with `verify`, whose SLOT blocks instead);
 *   - a deliverable the agent CLAIMED (`claimedDone`) or whose proposal is
 *     pending (pack mode: a pending proposal of the session names the slot).
 * Optional and withdrawn slots are owed by nobody (`isDeliverableOutstanding`).
 *
 * Scope, in the one close door (`completeFocusSession`), by the same signal
 * the OPEN_QUESTIONS refusal uses, `params.agentUserId`:
 *   - an agent through MCP `synap_complete_session` or Hub REST (`/complete`,
 *     PATCH to `closed`) → checked;
 *   - the person (tRPC: keys never reach main /trpc), an approval of an
 *     agent's proposed close (`approvedCloseOf`, the person decided), and the
 *     automatic closes (jobs closer slot, reapers, triage, recap, reactors) →
 *     never checked: the person must always be able to close anything, and an
 *     automatic close is nobody's claim that the work is done.
 *
 * This supersedes, for agent closes only, the earlier rule "close never
 * blocks on criteria" (complete-session.ts); a person's close keeps it.
 */
import { readableOrFiledFor } from "../proposals/filer-view.js";
import {
  checkedOutputKeys,
  deriveSlotKeys,
  isDeliverableOutstanding,
} from "@synap-core/types/units";
import {
  isCriterionRequired,
  readCriteria,
  type ExpectedOutput,
} from "@synap/playbooks";
import {
  db,
  proposals,
  and,
  eq,
  ProposalStatus,
  type FocusSession,
} from "@synap/database";
import {
  listSessionEvaluations,
  summarizeEvaluations,
} from "./evaluations/record.js";
import { heldGradeKeys } from "@synap-core/types/focus-sessions";
import type { AgentClosedSession } from "./agent-close-grade.js";
import { readProposalExpectedKey } from "./slot-keys.js";

export const NOT_DONE_AT_CLOSE = "NOT_DONE" as const;

/** Longest `reason` kept; a longer one is clipped, never refused. */
export const NOT_DONE_REASON_MAX = 1000;

/** A required criterion that is the agent's, whose verdict is not `pass`. */
export interface UnmetCriterionAtClose {
  key: string;
  statement: string;
  /** `fail`, or `unmeasured` when it was never graded. */
  verdict: "fail" | "unmeasured";
  /** Its automatic checks are spent: only a `reason` closes over it. */
  checksSpent?: true;
  /** The name its evidence goes under, when that is not its key. */
  evidenceName?: string;
}

/** A required deliverable that is not done. */
export interface OpenOutcomeAtClose {
  key: string;
  label: string;
  /** Handed to another agent of this type: still agent work, still owed. */
  delegatedTo?: string;
}

/** A `blocked_on_you` / `handoff` addressed to the session, never read. */
export interface UnreadMessageAtClose {
  messageId: string;
  intent: string;
  fromSessionId: string | null;
  at: string;
  /** At most {@link QUOTE_MAX} characters. */
  text: string;
}

/** Why a required item that is not done does not hold the close. */
export type AwaitingPerson =
  | "person_check"
  | "person_graded"
  | "review"
  | "proposal"
  /** The AI judge could not run: the pod grades it again (`held-grade.ts`). */
  | "ai";

export interface WaitingAtClose {
  criteria: Array<{
    key: string;
    statement: string;
    waitingOn: AwaitingPerson;
  }>;
  outcomes: Array<{ key: string; label: string; waitingOn: AwaitingPerson }>;
}

export interface NotDoneAtClose {
  /** Blocking: criteria that are the agent's to prove. */
  criteria: UnmetCriterionAtClose[];
  /** Blocking: deliverables an agent owes (its own or a delegate's). */
  outcomes: OpenOutcomeAtClose[];
  /** Blocking: deliverables the person owes. */
  owedByPerson: OpenOutcomeAtClose[];
  /** Blocking: another session's blocked_on_you / handoff, never read. */
  unreadMessages: UnreadMessageAtClose[];
  /** Not blocking: awaiting the person's grade or review. */
  waiting: WaitingAtClose;
  /** What the pod grades once after an agent's close, optional ones too. */
  gradedAfterClose?: string[];
}

/** What is recorded when an agent closes `closed` anyway, with its reason. */
export interface ClosedNotDoneRecord {
  criteria: UnmetCriterionAtClose[];
  outcomes: OpenOutcomeAtClose[];
  owedByPerson: OpenOutcomeAtClose[];
  unreadMessages: UnreadMessageAtClose[];
  reason: string;
  by: string;
  at: string;
}

/** What a close-anyway left open, as one list for its room line and warning. */
export function closedNotDoneItems(
  r: Omit<ClosedNotDoneRecord, "reason" | "by" | "at">
): string {
  return [
    ...r.criteria.map((c) => c.key),
    ...r.outcomes.map((o) => o.key),
    ...r.owedByPerson.map((o) => o.key),
    ...r.unreadMessages.map((m) => `unread ${m.intent} ${m.messageId}`),
  ].join(", ");
}

/** A trimmed reason clipped to {@link NOT_DONE_REASON_MAX}; blank ⇒ none. */
export function boundReason(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const t = value.trim();
  if (!t) return undefined;
  return t.length > NOT_DONE_REASON_MAX ? t.slice(0, NOT_DONE_REASON_MAX) : t;
}

/**
 * One `reason` on a close door's wire, routed by the exit it explains:
 * `cancelReason` on `cancelled`, `notDoneReason` on `closed` (the default
 * exit), nothing on `failed`. Never both from one value.
 */
export function closeReasonFields(
  terminalStatus: "closed" | "cancelled" | "failed" | undefined,
  reason: string | undefined
): { cancelReason?: string; notDoneReason?: string } {
  if (!reason) return {};
  const exit = terminalStatus ?? "closed";
  if (exit === "cancelled") return { cancelReason: reason };
  if (exit === "closed") return { notDoneReason: reason };
  return {};
}

/** Longest statement / label quoted back in the refusal sentence. */
const QUOTE_MAX = 100;

function clip(s: string): string {
  const t = s.trim().replace(/\s+/g, " ");
  return t.length > QUOTE_MAX ? `${t.slice(0, QUOTE_MAX - 1)}…` : t;
}

type SlotLike = Partial<ExpectedOutput> & Record<string, unknown>;

/** A stored slot as an object, or null for a malformed entry (never throws). */
function asSlot(raw: unknown): SlotLike | null {
  return raw && typeof raw === "object" && !Array.isArray(raw)
    ? (raw as SlotLike)
    : null;
}

/**
 * Pure: what required work is still open, and whose move it is.
 *
 * `agentMovable` is the set of criterion keys the agent can still check: the
 * output of `pendingCriteria` (the loader computes it). One outside it waits on
 * the person when it is theirs to grade or already graded by them; else its
 * checks are spent and it stays the agent's.
 * `pendingClaims` are the slot keys and labels a pending proposal of this
 * session names (pack mode).
 */
export function openRequiredWork(args: {
  criteria: ReadonlyArray<{
    key: string;
    statement: string;
    required?: boolean;
    check?: { kind?: string; evidenceKey?: string };
    outputKey?: string;
  }>;
  latest: ReadonlyArray<{
    criterionKey: string;
    verdict: string;
    evaluatorKind?: string;
  }>;
  agentMovable: ReadonlySet<string>;
  /** Criteria the AI judge could not grade: nothing the agent can still do. */
  heldForAi?: ReadonlySet<string>;
  expectedOutputs: readonly unknown[];
  pendingClaims?: ReadonlySet<string>;
  /** Read by the loader (`readUnreadWakeWorthyPosts`); passed through. */
  unreadMessages?: readonly UnreadMessageAtClose[];
}): NotDoneAtClose {
  const slots = args.expectedOutputs;
  const keys = deriveSlotKeys(slots);
  const humanSlotKeys = new Set<string>();
  slots.forEach((raw, i) => {
    const s = asSlot(raw);
    const key = keys[i];
    if (s?.owner === "human" && key) humanSlotKeys.add(key);
  });

  const latestOf = new Map(
    args.latest.map((e) => [e.criterionKey, e] as const)
  );
  const waiting: WaitingAtClose = { criteria: [], outcomes: [] };
  const criteria: UnmetCriterionAtClose[] = [];
  for (const c of args.criteria) {
    if (!isCriterionRequired(c)) continue;
    const current = latestOf.get(c.key);
    if (current?.verdict === "pass") continue;
    // A check on the person's own slot is theirs to make.
    const onHumanSlot = !!c.outputKey && humanSlotKeys.has(c.outputKey);
    // A check that FAILED before is still the agent's to fix.
    const heldForAi =
      !!args.heldForAi?.has(c.key) && current?.verdict !== "fail";
    const waitingOn: AwaitingPerson | null = heldForAi
      ? "ai"
      : onHumanSlot
        ? "person_check"
        : args.agentMovable.has(c.key)
          ? null
          : c.check?.kind === "human"
            ? "person_check"
            : current?.evaluatorKind === "human"
              ? "person_graded"
              : null;
    if (waitingOn) {
      waiting.criteria.push({
        key: c.key,
        statement: c.statement,
        waitingOn,
      });
      continue;
    }
    criteria.push({
      key: c.key,
      statement: c.statement,
      verdict: current?.verdict === "fail" ? "fail" : "unmeasured",
      ...(!args.agentMovable.has(c.key)
        ? { checksSpent: true as const }
        : c.check?.kind === "evidence" &&
            c.check.evidenceKey &&
            c.check.evidenceKey !== c.key
          ? { evidenceName: c.check.evidenceKey }
          : {}),
    });
  }

  const checkedKeys = checkedOutputKeys(args.criteria);
  const outcomes: OpenOutcomeAtClose[] = [];
  const owedByPerson: OpenOutcomeAtClose[] = [];
  slots.forEach((raw, i) => {
    const s = asSlot(raw);
    if (!s) return;
    const key = keys[i] ?? "";
    const label = typeof s.label === "string" && s.label ? s.label : key;
    if (!key && !label) return;
    if (!isDeliverableOutstanding(s)) return;
    // A check's grade card IS that check, listed above: the person grades it
    // after the session as before it, so it never holds the close. Known by the
    // check it names (stamped by the pod), never by the kind an agent writes.
    if (s.criterionKey && args.criteria.some((c) => c.key === s.criterionKey)) {
      return;
    }
    // Owed by the person: holds an agent's close (founder, 29 Oct), the
    // person-owned slot an outcome-with-`verify` folds into included.
    if (s.owner === "human") {
      owedByPerson.push({ key, label });
      return;
    }
    // Checked by a REQUIRED criterion (`outputKey`): listed there.
    if (key && checkedKeys.has(key)) return;
    // Awaiting the person's review: the agent's claim, or its proposal in
    // pack mode. Listed, never refusing.
    const awaiting: AwaitingPerson | null =
      s.claimedDone === true
        ? "review"
        : args.pendingClaims?.has(key) || args.pendingClaims?.has(label)
          ? "proposal"
          : null;
    if (awaiting) {
      waiting.outcomes.push({ key, label, waitingOn: awaiting });
      return;
    }
    const delegatedTo =
      typeof s.delegatedTo === "string" && s.delegatedTo
        ? s.delegatedTo
        : undefined;
    outcomes.push({ key, label, ...(delegatedTo ? { delegatedTo } : {}) });
  });
  return {
    criteria,
    outcomes,
    owedByPerson,
    unreadMessages: [...(args.unreadMessages ?? [])],
    waiting,
  };
}

export function hasOpenRequiredWork(w: NotDoneAtClose): boolean {
  return (
    w.criteria.length > 0 ||
    w.outcomes.length > 0 ||
    w.owedByPerson.length > 0 ||
    w.unreadMessages.length > 0
  );
}

export function hasWaiting(w: NotDoneAtClose): boolean {
  return w.waiting.criteria.length > 0 || w.waiting.outcomes.length > 0;
}

const keyWithEvidenceName = (c: UnmetCriterionAtClose): string =>
  c.evidenceName ? `${c.key} (evidence: "${c.evidenceName}")` : c.key;

/**
 * What an agent that just had its work graded is told about the close. An
 * agent read "required unmet: 1", the person's own check, and left five
 * finished sessions open (25 Dec 2026): that check never holds the close.
 */
export function closeLine(w: NotDoneAtClose): string {
  const waiting = describeWaiting(w.waiting);
  const held = closedNotDoneItems({
    ...w,
    criteria: w.criteria.map((c) => ({ ...c, key: keyWithEvidenceName(c) })),
  });
  return (
    (held
      ? `Holds your close: ${held}.`
      : "No check or output holds your close any more: close it (synap_complete_session).") +
    (waiting ? ` ${waiting}` : "")
  );
}

/**
 * Read what the session still owes and whose move it is. The verdict comes
 * from the same rows every session door reads (`listSessionEvaluations` →
 * `summarizeEvaluations`), and "the agent can still move it" from the one
 * rule `pendingCriteria`. A failed read THROWS: an unreadable grade is not a
 * passing one.
 */
export async function loadOpenRequiredWork(
  session: Pick<
    FocusSession,
    "id" | "userId" | "criteria" | "expectedOutputs"
  > &
    // The room the session's mail lands in; absent or null = no mail to read.
    // `metadata`: which checks wait for the AI; absent = none known.
    // The rest: which checks the pod grades after the close.
    Partial<Pick<FocusSession, "channelId" | "metadata">> &
    Partial<AgentClosedSession>
): Promise<NotDoneAtClose> {
  // Loaded lazily: evaluate.ts pulls the capability runner and the stage
  // gates, which the close door must not load at import time.
  const { pendingCriteria } = await import("./evaluations/evaluate.js");
  // No criteria ⇒ no grades to read (the same skip `loadSessionEvaluationSummary` makes).
  const rows = readCriteria(session.criteria).length
    ? await listSessionEvaluations({
        sessionId: session.id,
        userId: session.userId,
      })
    : [];
  const summary = summarizeEvaluations(session.criteria, rows);
  const movable = new Set(
    pendingCriteria(summary.criteria, rows, summary.evaluations).map(
      (c) => c.key
    )
  );
  const slots = Array.isArray(session.expectedOutputs)
    ? (session.expectedOutputs as unknown[])
    : [];
  // Pack mode: a pending proposal of this session naming a slot. Read only
  // when there is a slot it could name.
  const pending = slots.length
    ? await db
        .select({ data: proposals.data })
        .from(proposals)
        .where(
          and(
            eq(proposals.sessionId, session.id),
            // A request waiting on another's account still holds its slot:
            // only which slot is read.
            readableOrFiledFor(session.userId),
            eq(proposals.status, ProposalStatus.PENDING)
          )
        )
    : [];
  const pendingClaims = new Set<string>();
  for (const p of pending) {
    const key = readProposalExpectedKey(p.data);
    if (key) pendingClaims.add(key);
    const label = (p.data as { expectedLabel?: unknown } | null)?.expectedLabel;
    if (typeof label === "string" && label.trim())
      pendingClaims.add(label.trim());
  }
  // Another session's blocked_on_you / handoff this one never read (every
  // post to a session lands in its room, so no room = no mail). Loaded
  // lazily for the same reason as evaluate.ts: the inbox pulls the
  // agent-dispatch fence, which the close door must not load at import time.
  const unread = session.channelId
    ? await (
        await import("./session-inbox.js")
      ).readUnreadWakeWorthyPosts(db, {
        channelId: session.channelId,
        sessionId: session.id,
      })
    : [];
  const work = openRequiredWork({
    criteria: summary.criteria,
    latest: summary.evaluations,
    agentMovable: movable,
    heldForAi: heldGradeKeys(session.metadata, summary.criteria),
    expectedOutputs: slots,
    pendingClaims,
    unreadMessages: unread.map((m) => ({
      messageId: m.messageId,
      intent: m.intent,
      fromSessionId: m.fromSessionId,
      at: m.at,
      text: clip(m.text),
    })),
  });
  const { judgedAtAgentClose } = await import("./agent-close-grade.js");
  const gradedAfterClose = await judgedAtAgentClose(
    {
      id: session.id,
      criteria: session.criteria,
      metadata: session.metadata ?? null,
      playbookId: session.playbookId ?? null,
      trackId: session.trackId ?? null,
      currentStage: session.currentStage ?? null,
      stages: session.stages ?? null,
    },
    new Set(rows.map((r) => r.criterionKey))
  );
  return gradedAfterClose.length > 0 ? { ...work, gradedAfterClose } : work;
}

const WAITING_WORDS: Record<AwaitingPerson, string> = {
  person_check: "the person checks it",
  person_graded: "graded by the person",
  review: "claimed, awaiting the person's review",
  proposal: "its proposal awaits the person's review",
  ai: "could not be graded: the AI judge was not available",
};

/** One line for what awaits the person's grade or review (never blocking). */
export function describeWaiting(w: WaitingAtClose): string | null {
  const parts = [
    ...w.criteria.map((c) => `${c.key} (${WAITING_WORDS[c.waitingOn]})`),
    ...w.outcomes.map(
      (o) => `${o.key || o.label} (${WAITING_WORDS[o.waitingOn]})`
    ),
  ];
  return parts.length > 0
    ? `Awaiting ${w.criteria.some((c) => c.waitingOn === "ai") ? "a" : "the person's"} grade or review, not holding the close: ${parts.join("; ")}.`
    : null;
}

/**
 * What becomes of the checks closed with no grade: all the pod grades (the
 * list its job works from), and the required ones nobody will (one whose tries
 * are spent is named as such, never as one the agent can still grade). An agent
 * closed five sessions saying "the remaining criteria are judged afterwards"
 * (25 Dec 2026) when nobody was going to: said for each check as it is.
 */
export function ungradedAtClose(
  work: Pick<NotDoneAtClose, "criteria" | "gradedAfterClose">
): { byPod: string[]; byNobody: string[] } {
  const byPod = work.gradedAfterClose ?? [];
  return {
    byPod,
    byNobody: work.criteria
      .filter(
        (c) =>
          c.verdict === "unmeasured" && !c.checksSpent && !byPod.includes(c.key)
      )
      .map((c) => c.key),
  };
}

/**
 * {@link ungradedAtClose} in words. `page`: where the closed session is seen;
 * `null` before the close (the refusal). Closed, the person is told the grades
 * are on their way, or an AI tells them that these checks stay unmeasured.
 */
export function ungradedLine(
  work: Pick<NotDoneAtClose, "criteria" | "gradedAfterClose">,
  page: string | null
): string | null {
  const { byPod, byNobody } = ungradedAtClose(work);
  const parts = [
    ...(byPod.length > 0
      ? [
          page !== null
            ? `The pod grades these now, once: ${byPod.join(", ")}. Tell the person that ${byPod.length === 1 ? "this check is" : `these ${byPod.length} checks are`} being graded right now and that the result will be on the session's page, ${page}; never call ${byPod.length === 1 ? "it" : "them"} open or unmeasured. A fail stays on the record, and nobody works on it unless the session is reopened.`
            : `Closed anyway, the pod grades these once: ${byPod.join(", ")}. A fail then stays on the record: grade them now if you want to act on it.`,
        ]
      : []),
    ...(byNobody.length > 0
      ? [
          `Not graded after the close: ${byNobody.join(", ")}. Only you (synap_evaluate_session) or the person can grade these; never say it will happen by itself.`,
        ]
      : []),
  ];
  return parts.length > 0 ? parts.join(" ") : null;
}

/**
 * The refusal. The sentence carries the whole list, so a door that only
 * forwards `message` still tells the agent exactly what is left and how out.
 * Every way out it names works on exactly the items it lists.
 */
export function notDoneAtCloseError(
  work: NotDoneAtClose
): Error & { code: typeof NOT_DONE_AT_CLOSE; notDone: NotDoneAtClose } {
  const parts: string[] = [];
  const ways: string[] = [];
  const listed = (items: UnmetCriterionAtClose[]) =>
    items
      .map(
        (c) =>
          `${keyWithEvidenceName(c)} (${c.verdict === "fail" ? "failed" : "not graded"}): "${clip(c.statement)}"`
      )
      .join("; ");
  const checkable = work.criteria.filter((c) => !c.checksSpent);
  const spent = work.criteria.filter((c) => c.checksSpent);
  if (checkable.length > 0) {
    parts.push(
      `required criteria you can still check, not passing: ${listed(checkable)}`
    );
    ways.push(
      "grade each criterion with synap_evaluate_session and its real evidence"
    );
  }
  if (spent.length > 0) {
    parts.push(
      `required criteria not passing with their automatic checks spent, yours to close with a reason (the person is not asked): ${listed(spent)}`
    );
  }
  if (work.outcomes.length > 0) {
    parts.push(
      `required outcomes an agent owes, still open: ${work.outcomes
        .map(
          (o) =>
            `${o.key}: "${clip(o.label)}"${o.delegatedTo ? ` (delegated to ${o.delegatedTo})` : ""}`
        )
        .join("; ")}`
    );
    ways.push(
      "claim each finished outcome (synap_update_session completeOutput) or withdraw one no longer wanted (retireOutput)"
    );
  }
  if (work.owedByPerson.length > 0) {
    parts.push(
      `required outcomes the person still owes: ${work.owedByPerson
        .map((o) => `${o.key}: "${clip(o.label)}"`)
        .join("; ")}`
    );
    ways.push(
      "wait for the person: leave the session open, or pause it (synap_update_session status 'paused'), until they answer"
    );
  }
  if (work.unreadMessages.length > 0) {
    parts.push(
      `messages another session sent this one, never read: ${work.unreadMessages
        .map(
          (m) =>
            `${m.messageId} (${m.intent}${m.fromSessionId ? ` from session ${m.fromSessionId}` : ""}): "${m.text}"`
        )
        .join("; ")}`
    );
    ways.push(
      "read them (synap_wait_for_answer with events: your read marks them read) and answer the sender (synap_post_message with toSessionId and cause)"
    );
  }
  ways.push(
    "close as cancelled or failed when that is what happened",
    "or close again with `reason` saying why it is done anyway (MCP synap_complete_session, or Hub POST /focus-sessions/:id/complete): the reason is posted in the session room"
  );
  const waiting = describeWaiting(work.waiting);
  const ungraded = ungradedLine(work, null);
  return Object.assign(
    new Error(
      `Not closed: the session still owes required work — ${parts.join(" — ")}. ` +
        `Ways out: ${ways.join("; ")}.` +
        (ungraded ? ` ${ungraded}` : "") +
        (waiting ? ` ${waiting}` : "")
    ),
    { code: NOT_DONE_AT_CLOSE, notDone: work }
  );
}

export function isNotDoneAtCloseError(
  err: unknown
): err is Error & { code: typeof NOT_DONE_AT_CLOSE; notDone: NotDoneAtClose } {
  return (
    err instanceof Error &&
    (err as { code?: unknown }).code === NOT_DONE_AT_CLOSE
  );
}

/** The refusal body every agent close door answers with (MCP, Hub REST). */
export function notDoneRefusal(
  err: Error & { code: typeof NOT_DONE_AT_CLOSE; notDone: NotDoneAtClose }
): {
  status: "refused";
  reasonCode: typeof NOT_DONE_AT_CLOSE;
  error: string;
  unmetCriteria: UnmetCriterionAtClose[];
  openOutcomes: OpenOutcomeAtClose[];
  owedByPerson: OpenOutcomeAtClose[];
  unreadMessages: UnreadMessageAtClose[];
  waiting: WaitingAtClose;
} {
  return {
    status: "refused",
    reasonCode: err.code,
    error: err.message,
    unmetCriteria: err.notDone.criteria,
    openOutcomes: err.notDone.outcomes,
    owedByPerson: err.notDone.owedByPerson,
    unreadMessages: err.notDone.unreadMessages,
    waiting: err.notDone.waiting,
  };
}
