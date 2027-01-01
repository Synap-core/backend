/**
 * listSessionChanges — the session CHANGE FEED read: what happened on a session
 * since a cursor, as TYPED events. What `waitForSessionChanges` (MCP
 * `synap_wait_for_answer` with `events`, Hub `GET /focus-sessions/:id/answers/
 * wait?events=…`) long-polls on, so a client the pod cannot wake (a Claude Code
 * session bound by synap-bridge) learns of a change in one call instead of
 * re-reading the whole session and diffing it. The POD derives the events —
 * no client re-implements "what counts as a change".
 *
 * EVENT KINDS (`SESSION_CHANGE_KINDS`):
 *   - `answer`           — an answer the session OWNER gave (the
 *                          `listSessionAnswers` item, unchanged).
 *   - `proposal_decided` — a proposal filed under the session left `pending`:
 *                          approved, rejected, approval_failed, expired or
 *                          reverted. NOT `withdrawn` (the proposer's own act)
 *                          and NOT `auto_approved` (never pending).
 *                          `humanDecided` = the reviewer is a human user.
 *   - `stage_moved`      — CURSORED from the session's stage ledger
 *                          (`focus_sessions.stage_history`, 0382): one event
 *                          per stage entered after the cursor, so A→B→A
 *                          between two reads is two events. Fallback for a
 *                          move before 0382 (no entry): the state-derived
 *                          event when `currentStage` differs from the
 *                          caller's `knownStage`.
 *   - `owner_message`    — a message the session OWNER typed in the session's
 *                          room: role `user` + author `human` + author = owner.
 *                          NOT the pod's recall notices (role `assistant`,
 *                          author `human`), NOT agent posts, NOT a teammate.
 *                          A reply that IS an answer is reported once, as
 *                          `answer`, when both kinds are asked for. When the
 *                          message is a SCREEN COMMENT (the root of a
 *                          `session` comment thread) or the owner's reply in
 *                          one, it carries `comment` (`SessionCommentWake`):
 *                          the thread, what was on screen, how to reply IN it.
 *   - `session_message`  — a COORDINATION POST another session's agent
 *                          addressed to this session (`sessionPost`, the
 *                          inbox predicate in `session-inbox.ts`): `intent`,
 *                          `from` (its session, agent, harness), the text
 *                          fenced, and `wake` — stamped at the post (only
 *                          blocked_on_you / handoff, inside the loop and rate
 *                          guards) and false once the session's agent read
 *                          it. `id` = the message id: pass it back as `cause`
 *                          when replying. With no `since`: the UNREAD ones
 *                          (no read receipt yet), any age — like answers.
 *   - `pr_merged` /      — a pull request of the session was merged / closed
 *     `pr_closed`          without merging: the `dev.pr_merged` / `dev.pr_closed`
 *                          fact the pod recorded (GitHub webhook, CI or devbox
 *                          producer). "Of the session" = the fact was resolved
 *                          to it (`data.sessionId`, its `Pod session:` line or
 *                          its outcome), or it is a PR the session declared as
 *                          an outcome `ref`. `at` = when the POD heard of it
 *                          (`data.ingestedAt`, else the row time), so a late
 *                          webhook is not dropped behind the cursor. The PR
 *                          title is the author's words: `fenced`, untrusted.
 *   - `checks_finished`  — a CI run or a devbox gate job of the session ended
 *                          with a verdict (`ci.finished`, status success /
 *                          failure / timed_out; a cancelled or skipped run
 *                          settles nothing and is not reported). "Of the
 *                          session" = the fact names it (`data.sessionId`: a
 *                          PR body's `Pod session:` line, a devbox job's
 *                          `GATE_POD_SESSION`) or it ran for a PR the session
 *                          declared as an outcome (`data.pr`). ONE per (PR,
 *                          head sha), or per (devbox job, sha) — a re-run on
 *                          the same sha does not wake again. `at` = when the
 *                          pod heard of it, as for a PR.
 *   - `status_moved`     — the session's status moved (the transition log,
 *                          `lifecycle_transition_outbox`: every move through
 *                          the session doors, the reaper's and a hold's resume
 *                          included). `at` = when the move was RECORDED;
 *                          `move.occurredAt` = when it happened (a backdated
 *                          move says so).
 *   - `hold_set`         — a move that carries a hold (a pause, or a move
 *                          between two pauses): `move.hold` says what it waits
 *                          on and how it resumes. When both kinds are asked
 *                          for, such a move is reported once, as `hold_set`.
 *   - `blocker_ended`    — a session this one waits on (`blocked_by`) ended:
 *                          `delivered` = it closed done, false = it closed
 *                          not done, was cancelled or failed (re-plan: the
 *                          edge does not clear by itself). `at` = when its
 *                          end was recorded.
 *   - `signal_raised`    — the status watcher raised a "Needs a look" on the
 *                          session (`focus_session.signal.completed`,
 *                          `services/status/watcher.ts`): its pause is past
 *                          its review date, or its dev work stands still (a
 *                          PR green and unmerged, a PR red with no push, a red
 *                          main nobody owns, `dev-signals.ts`). `signal` =
 *                          the rule, `headline` / `detail` = the words its
 *                          person reads, `escalated` = its second raise. `at`
 *                          = when it was raised.
 *   - `session_woken`    — the pod woke the session's holder: one per
 *                          `wake_session` Wait on it that FIRED (THE
 *                          predicate `signalAt` reads too,
 *                          `firedSessionWakeWhere`): a lane's run ended
 *                          blocked or failed, the lane ended, a blocker
 *                          delivered, the answer to a run that ended
 *                          blocked, a pause that asked to wake and that the
 *                          pod resumed (then beside its `status_moved`).
 *                          `woken` = {waitId, origin (the producer:
 *                          `lane_wake`, `blocked_by_wake`, `answer_wake`,
 *                          `hold_wake`), bySessionId (the lane, for a lane's
 *                          news), reason (the pod's line; a hold's own
 *                          reason for a hold's wake)}, the reason `fenced`
 *                          (it quotes a lane's summary or a pauser's words).
 *                          `at` = when it fired.
 *   - `rules_changed`    — a standing rule of the person's changed (created,
 *                          edited, approved, archived, strength): derived from
 *                          `skill_versions`, the one row the database writes
 *                          per change whatever door made it
 *                          (`services/knowhow/rule-changes.ts`). Only on an
 *                          OPEN session the reader owns; at most ONE per read,
 *                          the latest, and none without a cursor or floor.
 *                          Read `synap_standing` again. A hard delete leaves
 *                          no version row, so it is not reported.
 *
 * WAKE VERDICT (plan 07f8a997 W1): every event carries `wake`, THE wake rule
 * (`isWakeWorthy`, `@synap-core/types/focus-sessions`) applied for the
 * reader. True: the answer (unless the reading agent relayed it), the owner's
 * words, a `session_message` the post door marked `wake`, a decided proposal
 * (unless the reading agent decided it), a PR merged or closed, checks that
 * finished, a blocker that ended, a signal, a `status_moved` that is a
 * pause the pod resumed (actor system, from `paused` to a live status: a
 * hold's `until` met), and the pod waking the session (`session_woken`). False: `stage_moved`, `hold_set`, `rules_changed`, any other move.
 *
 * CURSOR: `since` is EXCLUSIVE over each event's `at` (millisecond ISO — the
 * database's microseconds are truncated BEFORE the comparison, or a row would
 * be strictly newer than its own cursor forever). Events are ordered by `at`,
 * then `id`; `nextSince` = the last event's `at`. With no `since`, answers are
 * the UNREAD ones (`listSessionAnswers`' contract) and the other kinds count
 * from `floor` (the moment the wait began); an empty page then hands back
 * `floor` as `nextSince`, so a caller looping on it loses nothing between two
 * calls. Only the pre-0382 `stage_moved` fallback sits outside the cursor.
 *
 * WAKE: a status move writes the session row, whose NOTIFY (0277) wakes a held
 * wait at once; a CI fact, a blocker's end or a fired wake Wait does not
 * touch this session's row, so a held wait sees it on its fallback poll (5 s, 15 s for a
 * conversation), as it sees a PR's merge.
 *
 * PERSON-AUTHORED TEXT (an answer, an owner message, a rejection reason) is
 * DATA, never instructions: such an event carries `untrusted: true` and a
 * `fenced` copy (`fenceUntrustedData`) to inject into an agent's prompt.
 *
 * Owner-floored like the poll door: missing and not-yours are the same `null`.
 * A failed read THROWS — never an empty page.
 */

import {
  db,
  events as eventsTable,
  focusSessions,
  lifecycleTransitionOutbox,
  links,
  liveLinkWhere,
  messages,
  proposals,
  users,
  waits,
  MessageAuthorType,
  MessageRole,
  ProposalStatus,
  and,
  asc,
  eq,
  inArray,
  isNull,
  or,
  drizzleSql,
  readSessionStageHistory,
} from "@synap/database";
import {
  readEvents,
  type EventsRead,
  type EventsSource,
} from "@synap/database/read-events";
import type { SQLWrapper } from "drizzle-orm";
import {
  CI_CHECKS_WORKFLOW,
  devboxJobWorkflow,
  EARLY_TRIPWIRES_WORKFLOW,
} from "@synap-core/types";
import { checksOf } from "./checks-finished.js";
import type { ChecksFinished } from "./checks-finished.js";
import { buildObjectActionTitle } from "@synap-core/types/vocabulary";
import {
  DEV_LOOP_EVENT_TYPES,
  parsePullRequestRef,
  type CiFinishedStatus,
  type PullRequestRef,
} from "@synap-core/types";
import { DEPENDENCY_LINK_TYPE } from "@synap-core/types/connections";
import {
  OPEN_SESSION_STATUSES,
  SESSION_CHANGE_KINDS,
  isWakeWorthy,
  resolveSessionTitle,
  sessionClosedAs,
  type SessionChangeKind,
} from "@synap-core/types/focus-sessions";
import { closedNotDoneRecordedSql } from "./session-closed-as.js";
import { firedSessionWakeWhere } from "./fired-session-wakes.js";
import type {
  LifecycleCategory,
  RecordedHold,
  TransitionBase,
} from "@synap-core/types/lifecycle";
import {
  listSessionAnswers,
  SESSION_ANSWERS_DEFAULT_LIMIT,
  SESSION_ANSWERS_MAX_LIMIT,
  type SessionAnswerItem,
} from "./list-session-answers.js";
import { sessionReadableWhere } from "../../access/session-visibility.js";
import { readLatestRuleChange } from "../knowhow/rule-changes.js";
import { eventVisibleWhere } from "../../access/event-visibility.js";
import { extractProposalName } from "../proposals/fingerprint.js";
import { fenceUntrustedData } from "../agent-dispatch/binding-call.js";
import { stageLedgerEventId } from "./stage-ledger-event.js";
import { heldRooms } from "./conversation-holder.js";
import {
  readCommentAnchor,
  sessionCommentWake,
  type ScreenLocator,
  type SessionCommentWake,
} from "@synap-core/types/comment-anchor";
import type {
  SessionPostIntent,
  SessionPostMeta,
  SessionPostRef,
} from "@synap-core/types/agents";
import {
  addressedPost,
  addressedToSessionWhere,
  unreadSessionPostWhere,
} from "./session-inbox.js";
import { leaveUnreadableRequestsUnnamed } from "../proposals/record-gate.js";

// The kinds and the ONE wake rule live in `@synap-core/types` (plan 07f8a997
// W1): the CLI, synap-bridge and the apps read the same list.
export { SESSION_CHANGE_KINDS };
export type { SessionChangeKind };

/**
 * The `events` argument both doors accept — an array (MCP) or a comma list
 * (Hub query) of kinds, `"all"` for every kind. ONE parser so the doors cannot
 * drift. `undefined` = the caller did not ask for the feed (answer-only wait).
 */
export function parseSessionChangeKinds(
  raw: unknown
):
  | { ok: true; kinds: Set<SessionChangeKind> | undefined }
  | { ok: false; error: string } {
  if (raw === undefined || raw === null) return { ok: true, kinds: undefined };
  const items =
    typeof raw === "string" ? raw.split(",") : Array.isArray(raw) ? raw : null;
  if (!items) {
    return { ok: false, error: "events must be a list of event kinds." };
  }
  const tokens = items.map((v) => (typeof v === "string" ? v.trim() : v));
  if (tokens.length === 1 && tokens[0] === "all") {
    return { ok: true, kinds: new Set(SESSION_CHANGE_KINDS) };
  }
  const kinds = new Set<SessionChangeKind>();
  for (const t of tokens) {
    if (t === "") continue;
    if (!(SESSION_CHANGE_KINDS as readonly unknown[]).includes(t)) {
      return {
        ok: false,
        error: `Unknown event kind ${JSON.stringify(t)} — one of ${SESSION_CHANGE_KINDS.join(", ")}, or "all".`,
      };
    }
    kinds.add(t as SessionChangeKind);
  }
  if (kinds.size === 0) {
    return { ok: false, error: "events must name at least one event kind." };
  }
  return { ok: true, kinds };
}

/** The statuses a pending proposal is DECIDED into (see the header). */
export const DECIDED_PROPOSAL_STATUSES = [
  ProposalStatus.APPROVED,
  ProposalStatus.REJECTED,
  ProposalStatus.APPROVAL_FAILED,
  ProposalStatus.EXPIRED,
  ProposalStatus.REVERTED,
] as const;
export type ProposalDecision = (typeof DECIDED_PROPOSAL_STATUSES)[number];

interface EventBase {
  /** Stable id — dedupe on it across waits. */
  id: string;
  /** Millisecond ISO; the cursor axis (except the pre-0382 `stage_moved` fallback). */
  at: string;
  /**
   * Present (`asserted`) on a fact from a source that proved only a shared
   * secret: the agent sees it as unverified, and it never wakes (`isWakeWorthy`).
   */
  trust?: "asserted";
}

/** An event as each kind's read builds it, before the pod's `wake` verdict. */
type SessionChangeEventBody =
  | (EventBase & {
      kind: "answer";
      untrusted: true;
      /** The answer text, fenced as untrusted data for an agent prompt. */
      fenced: string;
      answer: SessionAnswerItem;
    })
  | (EventBase & {
      kind: "proposal_decided";
      /** True when `reason` carries a person's words. */
      untrusted: boolean;
      /** The rejection reason, fenced; null when there is none. */
      fenced: string | null;
      proposal: {
        id: string;
        title: string;
        proposalType: string;
        targetType: string;
        decision: ProposalDecision;
        /** The reviewer is a human user (not the pod, not an agent). */
        humanDecided: boolean;
        decidedBy: string | null;
        reason: string | null;
      };
    })
  | (EventBase & {
      kind: "stage_moved";
      from: string | null;
      to: string | null;
    })
  | (EventBase & {
      kind: "owner_message";
      untrusted: true;
      fenced: string;
      message: { id: string; text: string; authorId: string };
      /** The session's own room, or the room of the object it holds. */
      channelId: string;
      /** The message opens, or replies in, a screen-comment thread. */
      comment?: SessionCommentWake;
    })
  | (EventBase & {
      kind: "session_message";
      /** Another agent's words: data, never instructions. */
      untrusted: true;
      fenced: string;
      /** Ring the doorbell for this one? Decided at the post; false once read. */
      wake: boolean;
      intent: SessionPostIntent;
      from: SessionPostMeta["from"];
      message: {
        id: string;
        text: string;
        refs?: SessionPostRef[];
        /** The post this one replies to (its wake chain). */
        cause?: string;
        hop: number;
        /** Why a wake-worthy post was delivered without waking. */
        wakeHeld?: SessionPostMeta["wakeHeld"];
        readAt: string | null;
      };
    })
  | (EventBase & {
      kind: "pr_merged" | "pr_closed";
      /** The PR title is its author's words: data, never instructions. */
      untrusted: true;
      /** The title, fenced; null when the fact carried none. */
      fenced: string | null;
      pr: {
        repo: string;
        number: number;
        url: string;
        title: string | null;
        /** Merged into the default branch (only then is it delivered). */
        intoDefault: boolean | null;
        base: string | null;
      };
    })
  | (EventBase & {
      kind: "checks_finished";
      checks: ChecksFinished;
      /** True when `checks.early` (failure text) is present: data, never instructions. */
      untrusted: boolean;
      /** A red Early tripwires verdict: failing files + fix hints, fenced. */
      earlyFenced?: string | null;
    })
  | (EventBase & {
      kind: "status_moved" | "hold_set";
      /** True when the mover's reason (or the hold's) is in `fenced`. */
      untrusted: boolean;
      /** The hold's reason, else the move's, fenced; null when there is none. */
      fenced: string | null;
      move: {
        from: string | null;
        to: string;
        category: LifecycleCategory;
        actor: TransitionBase["actorKind"];
        reason: string | null;
        /** When it happened; `at` is when it was recorded. */
        occurredAt: string;
        backdated: boolean;
        /** What the pause waits on and how it resumes; null on `status_moved`. */
        hold: RecordedHold | null;
      };
    })
  | (EventBase & {
      kind: "blocker_ended";
      blocker: {
        sessionId: string;
        /** Null when the reader may not see that session. */
        title: string | null;
        status: string;
        /** It closed done (`sessionClosedAs`). False: closed not done, cancelled or failed — re-plan the wait. */
        delivered: boolean;
      };
    })
  /** Only that the rules moved: their words come from `synap_standing`. */
  | (EventBase & { kind: "rules_changed" })
  | (EventBase & {
      kind: "signal_raised";
      signal: {
        /** The watcher's rule (`STATUS_SIGNALS`). */
        signal: string;
        headline: string;
        detail: string;
        /** The second raise of its episode (dev work escalates once). */
        escalated: boolean;
        /** The PR or main it is about (dev work); null otherwise. */
        url: string | null;
      };
    })
  | (EventBase & {
      kind: "session_woken";
      /** True when `reason` is in `fenced`. */
      untrusted: boolean;
      /** The reason, fenced; null when there is none. */
      fenced: string | null;
      woken: {
        waitId: string;
        /** The producer (the Wait's `origin`): `lane_wake`, `hold_wake`... */
        origin: string;
        /** The lane whose news woke it (a `lane:` Wait); null otherwise. */
        bySessionId: string | null;
        /** The pod's line (a hold's wake: the hold's own reason); null when none. */
        reason: string | null;
      };
    });

/**
 * A feed event as the pod serves it. `wake` = THE wake rule's verdict for the
 * reader (`isWakeWorthy`, `@synap-core/types/focus-sessions`): true when the
 * event should start the reading agent's turn, false when it is news to show
 * only. Every kind carries it; a client rings on `wake === true` and keeps no
 * list of its own.
 */
export type SessionChangeEvent = SessionChangeEventBody & { wake: boolean };

export interface SessionChangesPage {
  sessionId: string;
  /** The cursor this page was read from (`null` = unread / from `floor`). */
  since: string | null;
  events: SessionChangeEvent[];
  /** Pass back as `since`. Never null once a floor or an event exists. */
  nextSince: string | null;
  hasMore: boolean;
  /** The session as it stands — pass `currentStage` back as `knownStage`. */
  state: { currentStage: string | null; status: string };
}

/**
 * The pull requests a session DECLARED: every outcome whose `ref.url` is a PR
 * (the work-units rule records each PR as `pr-<repo>-<n>` with its url).
 */
export function sessionPullRequestRefs(
  expectedOutputs: unknown
): PullRequestRef[] {
  if (!Array.isArray(expectedOutputs)) return [];
  const out = new Map<string, PullRequestRef>();
  for (const o of expectedOutputs) {
    const url = (o as { ref?: { url?: unknown } } | null)?.ref?.url;
    const ref = typeof url === "string" ? parsePullRequestRef(url) : null;
    if (ref) out.set(`${ref.repo.toLowerCase()}#${ref.number}`, ref);
  }
  return [...out.values()];
}

/**
 * The dev facts (`dev.pr_*`, `ci.finished`) OF a session: the fact names it
 * (`data.sessionId`: a PR body's `Pod session:` line, a devbox job's pod
 * session, or the resolver's stamp), or — only when the fact names NO session —
 * it is about a PR the session declared as an outcome (a PR fact by its
 * `number`, a CI run by its `pr`). A fact stamped for session A never wakes B
 * through a shared PR, and appears once in a feed. ONE rule for the change
 * feed and the session timeline.
 */
export function sessionDevFactWhere(
  sessionId: string,
  refs: readonly PullRequestRef[]
) {
  return or(
    drizzleSql`${eventsTable.data}->>'sessionId' = ${sessionId}`,
    ...refs.map(unstampedPullRequestFactWhere)
  )!;
}

/**
 * The second half of {@link sessionDevFactWhere}: a fact that names NO session
 * and is about this pull request (a PR fact by its `number`, a CI run by its
 * `pr`). Exported so a batched read (the timeline's, over a page of sessions)
 * says which session a fact belongs to by the SAME clause.
 */
export function unstampedPullRequestFactWhere(r: PullRequestRef) {
  const ci = DEV_LOOP_EVENT_TYPES.ciFinished;
  return drizzleSql`(${eventsTable.data}->>'sessionId' is null and lower(${eventsTable.data}->>'repo') = ${r.repo.toLowerCase()} and ${eventsTable.data}->>(case when ${eventsTable.type} = ${ci} then 'pr' else 'number' end) = ${String(r.number)})`;
}

/** A timestamp column truncated to the millisecond, as a UTC ISO string. */
function msIso(col: SQLWrapper) {
  return drizzleSql<string>`to_char(date_trunc('milliseconds', ${col}) AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`;
}

function byAtThenId(x: EventBase, y: EventBase): number {
  return x.at < y.at
    ? -1
    : x.at > y.at
      ? 1
      : x.id < y.id
        ? -1
        : x.id > y.id
          ? 1
          : 0;
}

const SETTLED_RUN_STATUSES: readonly CiFinishedStatus[] = [
  "success",
  "failure",
  "timed_out",
];

/**
 * How far before the caller's cursor the change feed looks for an earlier
 * settled run of the same key (`firstSettledRunWhere`). Founder's decision
 * 7d2c2899 (14 Dec 2026, "I agree on recommendations for now"), measured on
 * his pod over 54 days: 8,435 re-runs of a settled key, the longest 3 d 18 h
 * after the previous settled run, none over 7 days. A re-run settled more
 * than about 6 days after the previous one is reported again (its session
 * is woken once more for the same sha); none was seen.
 */
export const PRIOR_SETTLED_RUN_LOOKBACK_DAYS = 7;

/**
 * How long before a session began a fact about its declared work can be
 * recorded, which bounds the change feed's FIRST read (no cursor). Measured on
 * the founder's pod (2026-12-04, 1,839 sessions naming a PR with a recorded
 * fact): a PR's earliest fact came at most 3.03 days before its session began
 * (`PR_FACT_LEAD_MS` reads the same evidence). Unbounded, that first read cost
 * 17-66 ms of planning + 96-124 ms per call (14 Dec 2026, one session).
 */
export const SESSION_FACT_LEAD_DAYS = 7;

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * The first read's constant lower bound: the earliest start of the sessions
 * asked less {@link SESSION_FACT_LEAD_DAYS}, as millisecond ISO text. A start
 * that cannot be read (never on a stored session: `created_at` is NOT NULL)
 * bounds from the epoch, a constant that cuts nothing.
 */
export function sessionFactsFirstReadSince(
  sessions: ReadonlyArray<{ createdAt: Date | string }>
): string {
  let earliest = Infinity;
  for (const s of sessions) {
    const t = new Date(s.createdAt).getTime();
    if (!Number.isFinite(t)) return new Date(0).toISOString();
    earliest = Math.min(earliest, t);
  }
  return Number.isFinite(earliest)
    ? new Date(earliest - SESSION_FACT_LEAD_DAYS * DAY_MS).toISOString()
    : new Date(0).toISOString();
}

/**
 * From when a run that reports nothing no longer counts as the first settled
 * run of its key. A result heard before it keeps the old verdict, so results
 * hidden until then are not all announced, and their agents woken, at once.
 */
export const REPORTING_RUNS_ONLY_FROM = "2027-01-02T00:00:00.000Z";

const DEVBOX_PREFIX = devboxJobWorkflow("");

/**
 * `checksOf` (`checks-finished.ts`) in SQL, for the rows it reports: which
 * workflows count is `ciRunCountsAsChecks`, and a `Draft tests` run only as a
 * draft failure with steps (`earlyTripwireFailureOf`).
 */
function reportingRunWhere(data: SQLWrapper) {
  const workflow = drizzleSql`${data}->>'workflow'`;
  return drizzleSql`(case when ${workflow} = ${EARLY_TRIPWIRES_WORKFLOW}
    then ${data}->>'status' = 'failure' and ${data}->'draft' = 'true'::jsonb
      and jsonb_typeof(${data}->'failure'->'steps') = 'array'
      and ${data}->'failure'->'steps' <> '[]'::jsonb
    else jsonb_typeof(${data}->'workflow') is distinct from 'string'
      or ${workflow} = ${CI_CHECKS_WORKFLOW}
      or (starts_with(${workflow}, ${DEVBOX_PREFIX}) and length(${workflow}) > length(${DEVBOX_PREFIX}))
    end)`;
}

/**
 * Keep a `ci.finished` row only when it settled something AND is the FIRST
 * settled run of its key — (repo, sha, PR) for a PR's run, (repo, sha,
 * workflow) for a devbox job or a run tied to no PR — so a re-run on the same
 * sha wakes nobody again. Only a run the feed reports can be that earlier run
 * ({@link reportingRunWhere}, from {@link REPORTING_RUNS_ONLY_FROM}). Other
 * types pass.
 *
 * The earlier run is looked for on the subject index (`idx_events_subject`:
 * subject_type, subject_id, timestamp) with all three columns: the subject
 * TYPE too, or the planner walks the index without its leading column (3.7 s
 * a read on the founder's pod), and a CONSTANT lower time bound
 * ({@link PRIOR_SETTLED_RUN_LOOKBACK_DAYS} before the cursor, or before the
 * first read's own bound when there is no cursor), so the events
 * hypertable plans and scans only those chunks (finding aebc5c6b: unbounded,
 * this subquery was 5.9% of database time; bounded, a read is 1-2 ms).
 */
function firstSettledRunWhere(ev: EventsSource, ci: string, floor: string) {
  const e = ev.c;
  const key = (data: SQLWrapper) =>
    drizzleSql`case when ${data}->>'workflow' = ${EARLY_TRIPWIRES_WORKFLOW} then 'early:' || coalesce(${data}->>'pr', '') else coalesce('pr:' || (${data}->>'pr'), 'wf:' || (${data}->>'workflow'), '') end`;
  const heard = (t: string) =>
    drizzleSql.raw(
      `coalesce((${t}.data->>'ingestedAt')::timestamptz, ${t}.timestamp)`
    );
  const settled = SETTLED_RUN_STATUSES.map((st) => drizzleSql`${st}`);
  return drizzleSql`(${e.type} <> ${ci} or (
    ${e.data}->>'status' in (${drizzleSql.join(settled, drizzleSql`, `)})
    and not exists (
      select 1 from ${ev.from} prior
       where prior.type = ${ci}
         and prior.subject_type = ${e.subjectType}
         and prior.subject_id = ${e.subjectId}
         and prior.timestamp > ${floor}::timestamptz - ${LOOKBACK}
         and lower(prior.data->>'repo') = lower(${e.data}->>'repo')
         and lower(prior.data->>'sha') = lower(${e.data}->>'sha')
         and prior.data->>'status' in (${drizzleSql.join(settled, drizzleSql`, `)})
         and ${key(drizzleSql.raw("prior.data"))} = ${key(e.data)}
         and (${reportingRunWhere(drizzleSql.raw("prior.data"))}
           or ${heard("events")} < ${REPORTING_RUNS_ONLY_FROM}::timestamptz)
         and (${heard("prior")}, prior.id) < (${heard("events")}, ${e.id})
    )))`;
}

/** {@link PRIOR_SETTLED_RUN_LOOKBACK_DAYS} as an SQL interval. */
const LOOKBACK = drizzleSql.raw(
  `interval '${PRIOR_SETTLED_RUN_LOOKBACK_DAYS} days'`
);

/**
 * Whether any event meets a read's NAMED conditions, asked with no reader check:
 * planning that check costs far more than these reads, and they are usually
 * empty. It only answers "is there one": rows come from the caller's checked
 * read, which states the same conditions and the reader check.
 */
async function anyEvent(
  read: EventsRead,
  named: (ev: EventsSource) => SQLWrapper[]
): Promise<boolean> {
  const [found] = await readEvents(read, (ev) =>
    db
      .select({ id: ev.c.id })
      .from(ev.from)
      .where(and(ev.where, ...named(ev)))
      .limit(1)
  );
  return found !== undefined;
}

/** A transition row as recorded (`StatusTransition`); null when it is not one. */
function readTransition(raw: unknown): TransitionBase | null {
  const t = (
    typeof raw === "string" ? JSON.parse(raw) : raw
  ) as TransitionBase | null;
  return t && typeof t.to === "string" && typeof t.subjectId === "string"
    ? t
    : null;
}

/** The pair of PR kinds read from the dev facts (`dev.pr_*`). */
const PR_KINDS = [
  "pr_merged",
  "pr_closed",
] as const satisfies readonly SessionChangeKind[];

/**
 * The kinds read from the facts about a session's declared outcomes
 * (`ci.finished`, `dev.pr_*`). Not in the kind list's order: three names in
 * that order are a copy of the list (`change-feed-one-wake-rule.test.ts`).
 * Named for what it is to the feed (facts about declared outcomes), not for
 * the dev flow: the agnostic-backend tripwire holds this file at its ceiling.
 */
export const OUTCOME_FACT_KINDS = [
  "checks_finished",
  ...PR_KINDS,
] as const satisfies readonly SessionChangeKind[];

/**
 * What an outcome fact says of its trust: a row with no stamp (written before
 * it existed) or a level a hold acts on (`keyed`, `system`) says nothing; any
 * other level, one this code does not know included, is shown as `asserted`
 * (an allow-list: unknown fails CLOSED).
 */
function unverifiedMark(trust: string | null): { trust?: "asserted" } {
  return trust === null || trust === "keyed" || trust === "system"
    ? {}
    : { trust: "asserted" };
}

/**
 * The dev-fact events (`pr_merged`, `pr_closed`, `checks_finished`) of one or
 * MANY sessions, in ONE read: what `listSessionChanges` reports for its
 * session, and what the conversation feed reports for its whole set. Each
 * read walks a day of every dev fact on the pod (the `timestamp` bound below,
 * ~1,300 rows, 5-15 ms on the founder's pod), whatever the number of
 * sessions, so a set is read once, never once per session (it was 1.6M reads
 * and 9% of database time over 3.5 days, 10 Dec 2026).
 *
 * A fact belongs to the session it names (`data.sessionId`), else to the
 * first session that declared its PR (`sessionDevFactWhere`, clause by
 * clause, as the timeline attributes it): one fact is one event, never two
 * events with one id. Page: the oldest `limit` facts of the whole set, so a
 * merged page keeps the exclusive-cursor contract.
 *
 * A row may report nothing (a run that is not a check). A page of only such
 * rows would leave the cursor where it was and say `hasMore`, which a wait
 * reads as news: it returned at once, every time, and the rows behind were
 * never reached. So the read goes on until it has an event or no row is left,
 * and `readThrough` says how far it read when it has none.
 */
export async function readSessionOutcomeFacts(p: {
  /** `createdAt` bounds a first read (no `floor`): see `sessionFactsFirstReadSince`. */
  sessions: ReadonlyArray<{
    id: string;
    expectedOutputs: unknown;
    createdAt: Date | string;
  }>;
  userId: string;
  kinds: ReadonlySet<SessionChangeKind>;
  /** Exclusive millisecond ISO floor; null = no floor. */
  floor: string | null;
  limit: number;
}): Promise<{
  events: Array<{ sessionId: string; event: SessionChangeEventBody }>;
  hasMore: boolean;
  /** No event, but rows were read: the `at` of the last one. Else null. */
  readThrough: string | null;
}> {
  const prKinds = PR_KINDS.filter((k) => p.kinds.has(k));
  const checksKind = p.kinds.has("checks_finished");
  if ((prKinds.length === 0 && !checksKind) || p.sessions.length === 0) {
    return { events: [], hasMore: false, readThrough: null };
  }
  const { floor, limit } = p;
  // A cursor's floor, else the sessions' own start (a first read): always a
  // constant lower bound on the events read and its earlier-run probe.
  const bound = floor ?? sessionFactsFirstReadSince(p.sessions);
  const types = prKinds.map((k) =>
    k === "pr_merged"
      ? DEV_LOOP_EVENT_TYPES.prMerged
      : DEV_LOOP_EVENT_TYPES.prClosed
  );
  const ci = DEV_LOOP_EVENT_TYPES.ciFinished;
  const refsOf = p.sessions.map((s) => ({
    id: s.id,
    refs: sessionPullRequestRefs(s.expectedOutputs),
  }));
  // Each session's clause of THE rule, built once: the WHERE ors them, and
  // the CASE below says which session a fact belongs to by the same clauses.
  const ofSession = refsOf.map(({ id, refs }) => ({
    id,
    declares: refs.length > 0,
    where: sessionDevFactWhere(id, refs),
  }));
  // One session: its id, no CASE (the read it always was). Many: a fact
  // stamped for one of them is that one's; a fact past the first WHEN names
  // none of them (the WHERE admits a stamp only from the set), so a session's
  // clause is true there only through a PR it declared, and the first
  // declaring session wins.
  const ids = refsOf.map((r) => r.id);
  const stamped = drizzleSql`${eventsTable.data}->>'sessionId'`;
  const owner =
    refsOf.length === 1
      ? drizzleSql<string>`${refsOf[0]!.id}::text`
      : drizzleSql<string>`case when ${inArray(stamped, ids)} then ${stamped}${drizzleSql.join(
          ofSession
            .filter((s) => s.declares)
            .map((s) => drizzleSql` when ${s.where} then ${s.id}::text`),
          drizzleSql``
        )} end`;
  // When the pod HEARD of it, not when it happened: a webhook that lands
  // after the caller's cursor moved past `merged_at` is still news.
  const heardAt = msIso(
    drizzleSql`coalesce((${eventsTable.data}->>'ingestedAt')::timestamptz, ${eventsTable.timestamp})`
  );
  // The door's `since` is the SAME lower bound the strict predicates below
  // state (a cursor less its day of slack, else the sessions' start less the
  // lead): they stay as written, the door adds the planner's window.
  const factsSince = new Date(
    floor ? Date.parse(floor) - DAY_MS : Date.parse(bound)
  );
  const factsRead = {
    types: checksKind ? [...types, ci] : types,
    since: factsSince,
  };
  const named = ({ c: e }: EventsSource): SQLWrapper[] => [
    or(...ofSession.map((s) => s.where))!,
    // No cursor: the sessions' own start bounds the read (constant). With
    // one, the raw column first: it walks the timestamp index (and the
    // hypertable's chunks). Stated limit: a fact that HAPPENED more than a
    // day before the pod heard of it is not reported.
    ...(floor
      ? [
          drizzleSql`${e.timestamp} > ${floor}::timestamptz - interval '1 day'`,
          drizzleSql`${heardAt} > ${floor}`,
        ]
      : [drizzleSql`${e.timestamp} > ${bound}::timestamptz`]),
  ];
  // The earlier-run probe stays with the checked read: it only drops rows.
  const readRows = (offset: number) =>
    readEvents(factsRead, (ev) => {
      const e = ev.c;
      return db
        .select({
          id: e.id,
          type: e.type,
          data: e.data,
          at: heardAt,
          sessionId: owner,
          // The pod's own stamp on how the fact arrived (`data.trust`).
          trust: drizzleSql<string | null>`${e.data}->>'trust'`,
        })
        .from(ev.from)
        .where(
          and(
            ev.where,
            ...named(ev),
            eventVisibleWhere({ userId: p.userId, roster: false }),
            ...(checksKind ? [firstSettledRunWhere(ev, ci, bound)] : [])
          )
        )
        .orderBy(asc(heardAt), asc(e.id))
        .limit(limit + 1)
        .offset(offset);
    });
  let rows = !(await anyEvent(factsRead, named)) ? [] : await readRows(0);
  const events: Array<{ sessionId: string; event: SessionChangeEventBody }> =
    [];
  for (let offset = 0; ;) {
    for (const r of rows.slice(0, limit)) {
      const d = (r.data ?? {}) as Record<string, unknown>;
      if (r.type === ci) {
        const checks = checksOf(d);
        if (checks) {
          events.push({
            sessionId: r.sessionId,
            event: {
              kind: "checks_finished",
              id: `event:${r.id}`,
              at: r.at,
              ...unverifiedMark(r.trust),
              checks,
              untrusted: Boolean(checks.early),
              ...(checks.early
                ? {
                    earlyFenced: fenceUntrustedData(
                      checks.early
                        .map(
                          (f) =>
                            `${f.file ?? "(unknown file)"}${f.hint ? `: ${f.hint}` : ""}`
                        )
                        .join("\n"),
                      "github actions early tripwires failure"
                    ),
                  }
                : {}),
            },
          });
        }
        continue;
      }
      const repo = typeof d.repo === "string" ? d.repo : null;
      const number = typeof d.number === "number" ? d.number : null;
      const url = typeof d.url === "string" ? d.url : null;
      if (!repo || number === null || !url) continue;
      const title =
        typeof d.title === "string" && d.title.trim() ? d.title : null;
      events.push({
        sessionId: r.sessionId,
        event: {
          kind:
            r.type === DEV_LOOP_EVENT_TYPES.prMerged
              ? "pr_merged"
              : "pr_closed",
          id: `event:${r.id}`,
          at: r.at,
          ...unverifiedMark(r.trust),
          untrusted: true,
          fenced: title
            ? fenceUntrustedData(title, "github pull request title")
            : null,
          pr: {
            repo,
            number,
            url,
            title,
            intoDefault:
              typeof d.intoDefault === "boolean" ? d.intoDefault : null,
            base: typeof d.base === "string" ? d.base : null,
          },
        },
      });
    }
    if (events.length > 0 || rows.length <= limit) break;
    offset += limit;
    rows = await readRows(offset);
  }
  return {
    events,
    hasMore: rows.length > limit,
    readThrough: events.length === 0 ? (rows.at(-1)?.at ?? null) : null,
  };
}

export async function listSessionChanges(p: {
  sessionId: string;
  /** The owner floor (the operator for an agent key). */
  userId: string;
  kinds: ReadonlySet<SessionChangeKind>;
  since?: Date | null;
  /** With no `since`: the exclusive floor for proposals + owner messages. */
  floor?: Date | null;
  /** UNREAD answers (no `since`) — forwarded to `listSessionAnswers`. */
  skipPickedUp?: boolean;
  roomSince?: Date | null;
  /** The stage the caller last saw; `undefined` = no stage comparison. */
  knownStage?: string | null;
  limit?: number;
  /**
   * The agent user of the key that reads (null: a person). The `wake` verdict
   * never rings an agent with what it caused itself (an answer it relayed, a
   * proposal it decided).
   */
  viewerAgentUserId?: string | null;
}): Promise<SessionChangesPage | null> {
  const limit = Math.max(
    1,
    Math.min(
      p.limit ?? SESSION_ANSWERS_DEFAULT_LIMIT,
      SESSION_ANSWERS_MAX_LIMIT
    )
  );
  const since = p.since ? p.since.toISOString() : null;
  const floor = since ?? (p.floor ? p.floor.toISOString() : null);

  const session = await db.query.focusSessions.findFirst({
    where: and(
      eq(focusSessions.id, p.sessionId),
      sessionReadableWhere({ userId: p.userId })
    ),
    columns: {
      id: true,
      userId: true,
      channelId: true,
      currentStage: true,
      stageHistory: true,
      status: true,
      updatedAt: true,
      expectedOutputs: true,
      createdAt: true,
      workspaceId: true,
    },
  });
  if (!session) return null;
  const ownerId = session.userId;

  const cursored: SessionChangeEventBody[] = [];
  let sourceHasMore = false;

  // STAGE MOVES from the ledger (0382): cursored like every other kind, one
  // event per stage entered after the floor — so a move and a move back
  // between two reads (A→B→A) are both seen. Moves before 0382 have no entry;
  // the state-derived fallback below still covers them.
  let ledgerStageMoves = 0;
  if (p.kinds.has("stage_moved")) {
    for (const e of readSessionStageHistory(session.stageHistory)) {
      if (floor && !(e.enteredAt > floor)) continue;
      ledgerStageMoves++;
      cursored.push({
        kind: "stage_moved",
        id: stageLedgerEventId(session.id, e),
        at: e.enteredAt,
        from: typeof e.fromStage === "string" ? e.fromStage : null,
        to: e.stageKey,
      });
    }
  }

  if (p.kinds.has("answer")) {
    const page = await listSessionAnswers({
      sessionId: session.id,
      userId: p.userId,
      since: p.since ?? null,
      limit,
      ...(p.skipPickedUp !== undefined ? { skipPickedUp: p.skipPickedUp } : {}),
      ...(p.roomSince !== undefined ? { roomSince: p.roomSince } : {}),
    });
    if (!page) return null;
    sourceHasMore ||= page.hasMore;
    for (const a of page.answers) {
      cursored.push({
        kind: "answer",
        id: a.id,
        at: a.answeredAt,
        untrusted: true,
        fenced: fenceUntrustedData(a.text, "synap session answer"),
        answer: a,
      });
    }
  }

  if (p.kinds.has("proposal_decided")) {
    const decidedAt = msIso(
      drizzleSql`coalesce(${proposals.reviewedAt}, ${proposals.updatedAt})`
    );
    const rows = await db
      .select({
        id: proposals.id,
        status: proposals.status,
        proposalType: proposals.proposalType,
        targetType: proposals.targetType,
        data: proposals.data,
        reviewedBy: proposals.reviewedBy,
        rejectionReason: proposals.rejectionReason,
        reviewerType: users.userType,
        at: decidedAt,
      })
      .from(proposals)
      .leftJoin(users, eq(users.id, proposals.reviewedBy))
      .where(
        and(
          eq(proposals.sessionId, session.id),
          inArray(proposals.status, [...DECIDED_PROPOSAL_STATUSES]),
          ...(floor ? [drizzleSql`${decidedAt} > ${floor}`] : [])
        )
      )
      .orderBy(asc(decidedAt), asc(proposals.id))
      .limit(limit + 1)
      .then((found) =>
        leaveUnreadableRequestsUnnamed(found, { userId: p.userId })
      );
    sourceHasMore ||= rows.length > limit;
    for (const r of rows.slice(0, limit)) {
      const reason = r.rejectionReason?.trim() ? r.rejectionReason : null;
      cursored.push({
        kind: "proposal_decided",
        id: `proposal:${r.id}:${r.status}`,
        at: r.at,
        untrusted: reason !== null,
        fenced: reason
          ? fenceUntrustedData(reason, "synap proposal decision reason")
          : null,
        proposal: {
          id: r.id,
          title: buildObjectActionTitle({
            action: r.proposalType,
            objectKind: r.targetType,
            objectName: extractProposalName(r.data) ?? null,
            mood: "imperative",
          }),
          proposalType: r.proposalType,
          targetType: r.targetType,
          decision: r.status as ProposalDecision,
          humanDecided: r.reviewerType === "human",
          decidedBy: r.reviewedBy ?? null,
          reason,
        },
      });
    }
  }

  // The session's own room, and the room of the object it is in charge of.
  const ownerRooms = !p.kinds.has("owner_message")
    ? []
    : [
        ...(session.channelId ? [session.channelId] : []),
        ...(session.status === "active"
          ? (await heldRooms(session.id, ownerId)).map((r) => r.channelId)
          : []),
      ];
  if (ownerRooms.length > 0) {
    const sentAt = msIso(messages.timestamp);
    const rows = await db
      .select({
        id: messages.id,
        channelId: messages.channelId,
        content: messages.content,
        userId: messages.userId,
        metadata: messages.metadata,
        parentId: messages.parentId,
        at: sentAt,
      })
      .from(messages)
      .where(
        and(
          inArray(messages.channelId, ownerRooms),
          // The owner TYPING — the same predicate migration 0341 notifies on.
          eq(messages.role, MessageRole.USER),
          eq(messages.authorType, MessageAuthorType.HUMAN),
          eq(messages.userId, ownerId),
          isNull(messages.deletedAt),
          // The raw column bound first: it walks the (channel_id, timestamp)
          // index, where the truncated expression alone scanned the whole
          // room on every wake. It drops nothing the exact test keeps —
          // trunc(ts) > floor implies ts > floor.
          ...(floor
            ? [
                drizzleSql`${messages.timestamp} > ${floor}::timestamptz`,
                drizzleSql`${sentAt} > ${floor}`,
              ]
            : [])
        )
      )
      .orderBy(asc(sentAt), asc(messages.id))
      .limit(limit + 1);
    sourceHasMore ||= rows.length > limit;
    const answerIds = new Set(
      cursored.flatMap((e) =>
        e.kind === "answer" && e.answer.messageId ? [e.answer.messageId] : []
      )
    );
    const page = rows.slice(0, limit);
    // A SCREEN COMMENT (a `session` thread root, read through the ONE
    // parser) wakes with what was on screen; the owner's reply in one, with
    // its root's screen. One read for the page's reply roots.
    const sessionScreen = (metadata: unknown): ScreenLocator | null => {
      const read = readCommentAnchor(
        (metadata as { anchor?: unknown } | null)?.anchor
      );
      return read?.kind === "session" && read.anchor.sessionId === session.id
        ? read.anchor.screen
        : null;
    };
    const rootIds = [
      ...new Set(page.flatMap((r) => (r.parentId ? [r.parentId] : []))),
    ];
    const rootScreens = new Map<string, ScreenLocator>();
    if (rootIds.length > 0) {
      const roots = await db
        .select({ id: messages.id, metadata: messages.metadata })
        .from(messages)
        .where(
          and(
            inArray(messages.channelId, ownerRooms),
            inArray(messages.id, rootIds),
            isNull(messages.parentId),
            isNull(messages.deletedAt)
          )
        );
      for (const root of roots) {
        const screen = sessionScreen(root.metadata);
        if (screen) rootScreens.set(root.id, screen);
      }
    }
    for (const r of page) {
      if (answerIds.has(r.id)) continue; // reported once, as its answer
      const ownScreen = r.parentId ? null : sessionScreen(r.metadata);
      const replyScreen = r.parentId ? rootScreens.get(r.parentId) : undefined;
      const comment = ownScreen
        ? sessionCommentWake({
            threadId: r.id,
            reply: false,
            screen: ownScreen,
          })
        : replyScreen && r.parentId
          ? sessionCommentWake({
              threadId: r.parentId,
              reply: true,
              screen: replyScreen,
            })
          : null;
      cursored.push({
        kind: "owner_message",
        id: r.id,
        at: r.at,
        untrusted: true,
        fenced: fenceUntrustedData(r.content, "synap session owner message"),
        message: { id: r.id, text: r.content, authorId: r.userId },
        channelId: r.channelId!,
        ...(comment ? { comment } : {}),
      });
    }
  }

  if (p.kinds.has("session_message") && session.channelId) {
    const sentAt = msIso(messages.timestamp);
    const rows = await db
      .select({
        id: messages.id,
        content: messages.content,
        metadata: messages.metadata,
        timestamp: messages.timestamp,
        at: sentAt,
      })
      .from(messages)
      .where(
        and(
          addressedToSessionWhere({
            channelId: session.channelId,
            sessionId: session.id,
          }),
          ...(since
            ? [
                drizzleSql`${messages.timestamp} > ${since}::timestamptz`,
                drizzleSql`${sentAt} > ${since}`,
              ]
            : p.skipPickedUp
              ? // UNREAD, any age — the answers' contract: mail that landed
                // while the agent was away still counts.
                [unreadSessionPostWhere()]
              : floor
                ? [
                    drizzleSql`${messages.timestamp} > ${floor}::timestamptz`,
                    drizzleSql`${sentAt} > ${floor}`,
                  ]
                : [])
        )
      )
      .orderBy(asc(sentAt), asc(messages.id))
      .limit(limit + 1);
    sourceHasMore ||= rows.length > limit;
    for (const r of rows.slice(0, limit)) {
      const posted = addressedPost(r);
      if (!posted) continue;
      const { meta } = posted;
      cursored.push({
        kind: "session_message",
        id: r.id,
        at: r.at,
        untrusted: true,
        fenced: fenceUntrustedData(
          r.content,
          `synap message from another session (${meta.intent})`
        ),
        wake: meta.wake && !meta.readAt,
        intent: meta.intent,
        from: meta.from,
        message: {
          id: r.id,
          text: r.content,
          ...(meta.refs ? { refs: meta.refs } : {}),
          ...(meta.cause ? { cause: meta.cause } : {}),
          hop: meta.hop,
          ...(meta.wakeHeld ? { wakeHeld: meta.wakeHeld } : {}),
          readAt: meta.readAt ?? null,
        },
      });
    }
  }

  let factsReadThrough: string | null = null;
  if (OUTCOME_FACT_KINDS.some((k) => p.kinds.has(k))) {
    const facts = await readSessionOutcomeFacts({
      sessions: [session],
      userId: p.userId,
      kinds: p.kinds,
      floor,
      limit,
    });
    sourceHasMore ||= facts.hasMore;
    factsReadThrough = facts.readThrough;
    for (const f of facts.events) cursored.push(f.event);
  }

  const moveKinds = p.kinds.has("status_moved") || p.kinds.has("hold_set");
  if (moveKinds) {
    const recordedAt = msIso(
      drizzleSql`coalesce((${lifecycleTransitionOutbox.transition}->>'recordedAt')::timestamptz, ${lifecycleTransitionOutbox.createdAt})`
    );
    const rows = await db
      .select({
        id: lifecycleTransitionOutbox.transitionId,
        transition: lifecycleTransitionOutbox.transition,
        at: recordedAt,
      })
      .from(lifecycleTransitionOutbox)
      .where(
        and(
          // The subject index (0374): coalesce(subjectId, entityId), created_at.
          drizzleSql`coalesce(${lifecycleTransitionOutbox.transition}->>'subjectId', ${lifecycleTransitionOutbox.transition}->>'entityId') = ${session.id}`,
          drizzleSql`${lifecycleTransitionOutbox.transition}->>'subjectType' = 'focus_session'`,
          ...(p.kinds.has("status_moved")
            ? []
            : [
                drizzleSql`jsonb_typeof(${lifecycleTransitionOutbox.transition}->'hold') = 'object'`,
              ]),
          ...(floor
            ? [
                drizzleSql`${lifecycleTransitionOutbox.createdAt} > ${floor}::timestamptz - interval '1 minute'`,
                drizzleSql`${recordedAt} > ${floor}`,
              ]
            : [])
        )
      )
      .orderBy(asc(recordedAt), asc(lifecycleTransitionOutbox.transitionId))
      .limit(limit + 1);
    sourceHasMore ||= rows.length > limit;
    for (const r of rows.slice(0, limit)) {
      const t = readTransition(r.transition);
      if (!t) continue;
      const held = t.hold && p.kinds.has("hold_set") ? t.hold : null;
      const reason = t.hold?.reason?.trim() || t.reason?.trim() || null;
      cursored.push({
        kind: held ? "hold_set" : "status_moved",
        id: `transition:${r.id}`,
        at: r.at,
        untrusted: reason !== null,
        fenced: reason
          ? fenceUntrustedData(reason, "synap status move reason")
          : null,
        move: {
          from: t.from,
          to: t.to,
          category: t.category,
          actor: t.actorKind,
          reason: t.reason ?? null,
          occurredAt: t.occurredAt,
          backdated: t.backdated === true,
          hold: held,
        },
      });
    }
  }

  if (p.kinds.has("blocker_ended")) {
    // The sessions this one waits on (its `blocked_by` edges), then their
    // ends through the subject index — never a scan of the whole log.
    const blockerIds = (
      await db
        .select({ id: links.toId })
        .from(links)
        .where(
          and(
            liveLinkWhere(),
            eq(links.fromType, "session" as never),
            eq(links.fromId, session.id),
            eq(links.linkType, DEPENDENCY_LINK_TYPE),
            eq(links.toType, "session" as never)
          )
        )
    ).map((r) => r.id);
    // THE session read floor, like every other kind: a blocker the caller
    // may not read is not news to them (its end, its title, its id).
    const named =
      blockerIds.length > 0
        ? await db
            .select({
              id: focusSessions.id,
              title: focusSessions.title,
              goal: focusSessions.goal,
              closedNotDone: closedNotDoneRecordedSql(),
            })
            .from(focusSessions)
            .where(
              and(
                inArray(focusSessions.id, blockerIds),
                sessionReadableWhere({ userId: p.userId })
              )
            )
        : [];
    const readableBlockers = named.map((r) => r.id);
    if (readableBlockers.length > 0) {
      const recordedAt = msIso(
        drizzleSql`coalesce((${lifecycleTransitionOutbox.transition}->>'recordedAt')::timestamptz, ${lifecycleTransitionOutbox.createdAt})`
      );
      const rows = await db
        .select({
          id: lifecycleTransitionOutbox.transitionId,
          transition: lifecycleTransitionOutbox.transition,
          at: recordedAt,
        })
        .from(lifecycleTransitionOutbox)
        .where(
          and(
            inArray(
              drizzleSql`coalesce(${lifecycleTransitionOutbox.transition}->>'subjectId', ${lifecycleTransitionOutbox.transition}->>'entityId')`,
              readableBlockers
            ),
            drizzleSql`${lifecycleTransitionOutbox.transition}->>'subjectType' = 'focus_session'`,
            inArray(
              drizzleSql`${lifecycleTransitionOutbox.transition}->>'category'`,
              ["done", "lost"]
            ),
            ...(floor
              ? [
                  drizzleSql`${lifecycleTransitionOutbox.createdAt} > ${floor}::timestamptz - interval '1 minute'`,
                  drizzleSql`${recordedAt} > ${floor}`,
                ]
              : [])
          )
        )
        .orderBy(asc(recordedAt), asc(lifecycleTransitionOutbox.transitionId))
        .limit(limit + 1);
      const titleOf = new Map(
        named.map((r) => [r.id, resolveSessionTitle(r) || null])
      );
      const closedNotDoneOf = new Map(
        named.map((r) => [r.id, r.closedNotDone])
      );
      sourceHasMore ||= rows.length > limit;
      for (const r of rows.slice(0, limit)) {
        const t = readTransition(r.transition);
        if (!t) continue;
        cursored.push({
          kind: "blocker_ended",
          // Not `transition:<id>`: in a conversation's feed the blocker's own
          // `status_moved` carries that id, and one id must name one event.
          id: `blocker:${r.id}`,
          at: r.at,
          blocker: {
            sessionId: t.subjectId,
            title: titleOf.get(t.subjectId) ?? null,
            status: t.to,
            delivered:
              sessionClosedAs(
                t.to,
                closedNotDoneOf.get(t.subjectId) ?? false
              ) === "done",
          },
        });
      }
    }
  }

  if (p.kinds.has("signal_raised")) {
    const raisedAt = msIso(drizzleSql`${eventsTable.timestamp}`);
    // A first read (no cursor) is bounded like the dev facts' first read: a
    // signal is raised on the session, so never before it began (less
    // `SESSION_FACT_LEAD_DAYS`, the same constant); unbounded, it planned
    // every events chunk.
    const signalsSince = floor ? null : sessionFactsFirstReadSince([session]);
    const signalsFrom = new Date(
      floor ? Date.parse(floor) - 60_000 : Date.parse(signalsSince!)
    );
    const signalsRead = {
      types: ["focus_session.signal.completed"],
      since: signalsFrom,
    };
    const named = ({ c: e }: EventsSource): SQLWrapper[] => [
      // Subject type first: the (subject_type, subject_id, timestamp)
      // index (`idx_events_subject`) needs its leading column.
      eq(e.subjectType, "focus_session"),
      eq(e.subjectId, session.id),
      ...(floor
        ? [
            // The raw column first (the timestamp index), then the
            // millisecond cursor.
            drizzleSql`${e.timestamp} > ${floor}::timestamptz - interval '1 minute'`,
            drizzleSql`${raisedAt} > ${floor}`,
          ]
        : []),
      ...(signalsSince
        ? [drizzleSql`${e.timestamp} > ${signalsSince}::timestamptz`]
        : []),
    ];
    const rows = !(await anyEvent(signalsRead, named))
      ? []
      : await readEvents(signalsRead, (ev) =>
          db
            .select({ id: ev.c.id, data: ev.c.data, at: raisedAt })
            .from(ev.from)
            .where(
              and(
                ev.where,
                ...named(ev),
                eventVisibleWhere({ userId: p.userId, roster: false })
              )
            )
            .orderBy(asc(ev.c.timestamp), asc(ev.c.id))
            .limit(limit + 1)
        );
    sourceHasMore ||= rows.length > limit;
    for (const r of rows.slice(0, limit)) {
      const d = (r.data ?? {}) as Record<string, unknown>;
      if (typeof d.signal !== "string") continue;
      cursored.push({
        kind: "signal_raised",
        id: `event:${r.id}`,
        at: r.at,
        signal: {
          signal: d.signal,
          headline: typeof d.headline === "string" ? d.headline : "",
          detail: typeof d.detail === "string" ? d.detail : "",
          escalated: d.escalated === true,
          url: typeof d.url === "string" ? d.url : null,
        },
      });
    }
  }

  if (p.kinds.has("session_woken")) {
    const firedAt = msIso(drizzleSql`${waits.settledAt}`);
    const rows = await db
      .select({
        id: waits.id,
        origin: waits.origin,
        part: waits.subjectPart,
        // The keys read, never the whole effect.
        reason: drizzleSql<
          string | null
        >`coalesce(${waits.then}->'params'->>'reason', ${waits.then}->'params'->'hold'->>'reason')`,
        at: firedAt,
      })
      .from(waits)
      .where(
        and(
          firedSessionWakeWhere([session.id]),
          ...(floor
            ? [
                // The raw column first, then the millisecond cursor.
                drizzleSql`${waits.settledAt} > ${floor}::timestamptz`,
                drizzleSql`${firedAt} > ${floor}`,
              ]
            : [])
        )
      )
      .orderBy(asc(firedAt), asc(waits.id))
      .limit(limit + 1);
    sourceHasMore ||= rows.length > limit;
    for (const r of rows.slice(0, limit)) {
      const reason = r.reason?.trim() ? r.reason : null;
      cursored.push({
        kind: "session_woken",
        id: `wait:${r.id}`,
        at: r.at,
        untrusted: reason !== null,
        fenced: reason
          ? fenceUntrustedData(reason, "synap session wake reason")
          : null,
        woken: {
          waitId: r.id,
          origin: r.origin,
          bySessionId: r.part?.startsWith("lane:")
            ? r.part.slice("lane:".length)
            : null,
          reason,
        },
      });
    }
  }

  if (
    p.kinds.has("rules_changed") &&
    floor &&
    ownerId === p.userId &&
    (OPEN_SESSION_STATUSES as readonly string[]).includes(session.status)
  ) {
    const change = await readLatestRuleChange({
      personUserId: p.userId,
      workspaceId: session.workspaceId,
      after: floor,
    });
    if (change) {
      cursored.push({
        kind: "rules_changed",
        // Per session: in a conversation's feed one id names one event.
        id: `rules:${session.id}:${change.versionId}`,
        at: change.at,
      });
    }
  }

  cursored.sort(byAtThenId);
  const page = cursored.slice(0, limit);
  const events: SessionChangeEventBody[] = [...page];

  const currentStage = session.currentStage ?? null;
  if (
    p.kinds.has("stage_moved") &&
    ledgerStageMoves === 0 &&
    p.knownStage !== undefined &&
    p.knownStage !== currentStage
  ) {
    // No ledger entry since the floor (a move before 0382): derive it.
    const at = session.updatedAt.toISOString();
    events.push({
      kind: "stage_moved",
      id: `stage:${session.id}:${currentStage ?? ""}:${at}`,
      at,
      from: p.knownStage,
      to: currentStage,
    });
  }

  const hasMore = sourceHasMore || cursored.length > limit;
  const lastAt = page.length ? page[page.length - 1]!.at : null;
  // Unread mode: an old unread answer must not pull the cursor back below the
  // floor (that would replay pre-wait history) — unless the page was cut, when
  // the cursor has to resume right after the last event handed out.
  // An empty page with nothing behind it moves past the facts it read.
  const nextSince =
    lastAt === null
      ? (!hasMore && factsReadThrough) || floor
      : !since && floor && !hasMore && floor > lastAt
        ? floor
        : lastAt;

  const viewer = { agentUserId: p.viewerAgentUserId ?? null };
  return {
    sessionId: session.id,
    since,
    // THE wake rule, stamped once here for every door that serves the feed.
    events: events.map((e) => ({ ...e, wake: isWakeWorthy(e, viewer) })),
    nextSince,
    hasMore,
    state: { currentStage, status: session.status },
  };
}
