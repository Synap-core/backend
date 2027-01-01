/**
 * Signal union + dedupe — the PURE core behind `signals.list` / `signals.count`.
 *
 * ONE signal door, two lenses. `needs-you` is the union of three
 * ALREADY-EXISTING reads: the pending proposal CLUSTERS (`proposals.groups`),
 * the UNREAD notifications (`notifCenter.list`) and the OWED SLOTS
 * (`focusSessions.owed`) — deliverables an agent handed back to the human and
 * nobody has closed. None is re-implemented here — the
 * router calls both doors through their own routers and hands the rows to this
 * file, which is DB-free by construction and unit-testable without a database.
 *
 * THE DEDUPE RULE, and why it exists. Approving a proposal produces BOTH a
 * pending `proposals` row AND a `proposal.created` notification addressed to
 * the reviewer. Counting both is how one decision becomes two badges that never
 * agree. So a proposal is represented by its CLUSTER and only by its cluster:
 *
 *   1. every notification with `sourceType === "proposal"` is dropped, and
 *   2. every notification whose `sourceId` matches a proposal id already
 *      sampled by a cluster is dropped (belt-and-braces: it catches a
 *      proposal-backed notification stamped with some other sourceType).
 *
 * Rule 2 is a subset-check, not a guarantee: `sampleProposalIds` is capped
 * (`DEFAULT_SAMPLE_CAP` = 20 in fingerprint.ts), so a cluster larger than the
 * cap cannot expose every member id. Rule 1 is the load-bearing one and does
 * not depend on the sample at all.
 *
 * TITLES ARE NEVER GENERATED HERE. A notification's title is the column the
 * registry template already evaluated. A cluster's title goes through
 * `buildObjectActionTitle` — the vocabulary SSOT (`@synap-core/types/vocabulary`),
 * the same door every other proposal surface uses — so a signal card and a
 * proposal card can never render the same change with two different verbs.
 */

import type { ConnectionEventLine } from "@synap-core/types/events";
import type { RuleRunFacts } from "./rule-runs.js";
import {
  buildObjectActionTitle,
  cannotRunDoor,
  resolveAccessWidenTitle,
  resolveActionLabel,
  heldCannotRunCode,
  resolveCannotRunLine,
  resolveNeedsYouItemCount,
  resolveObjectNoun,
  resolveRunnerStateLabel,
  resolveStatusLabel,
  resolveWaitKindLabel,
} from "@synap-core/types/vocabulary";
import { resolveSessionTitle } from "@synap-core/types/focus-sessions";
import { permissionLabel } from "@synap-core/types/grants";
import { releaseOnWords } from "@synap-core/types/connections";
import {
  ASK_COPY,
  askCardSlotOf,
  askCardView,
  askCauseKeyOf,
  isAskReviewLater,
  type AskCause,
  type SlotAnchor,
} from "@synap-core/types/ask";
import { blockOfCannotRun } from "@synap-core/types/blocked";
import { needsYouTotal } from "@synap-core/types/units";
import { windowMs } from "@synap-core/types/time";
import { REVIEW_SET_MAX_IDS } from "@synap-core/types/proposals";
import { REVIEW_LATER_AFTER_MS } from "@synap-core/types/proposals/fate";
import type { ClusterFoldCounts } from "../proposals/proposal-needs-you.js";
import {
  foldNeedsYouCounts,
  type NeedsYouClass,
  type NeedsYouFoldCounts,
  type NeedsYouSlotClass,
} from "@synap-core/types/needs-you/rule";
import {
  SUGGESTIONS_CAP,
  needsYouFoldOf,
  type GroupableSignal,
  convertibleGoalsTitle,
  type NeedsYouAccessRequest,
  type NeedsYouConvertibleGoal,
  type NeedsYouConvertibleGoals,
  type NeedsYouInvite,
  needsYouPriority,
  needsYouCard,
  type NeedsYouAction,
  type NeedsYouCard,
  type NeedsYouDoor,
  type NeedsYouStatus,
  type NeedsYouPriority,
  isSetAside,
  type NeedsYouBlocks,
} from "@synap-core/types/needs-you";
import {
  isObjectNavView,
  type ObjectNavView,
} from "@synap-core/types/navigation";
import type { ActivityRow } from "@synap-core/types/activity";
import type { LandedObjectRow } from "@synap-core/types/landed";
import type { SessionActivityLive } from "@synap-core/types/run-activity";
import { normalizeExpectedLabel } from "../focus-sessions/expected-label.js";
import type {
  ExpectedOutput,
  OutputRef,
  SlotAsk,
  SlotClearedBy,
  SlotPendingRelay,
} from "@synap/playbooks";
import type { OwedSlot } from "../focus-sessions/owed-outputs.js";
import type { ProposalCluster } from "../proposals/fingerprint.js";
import {
  reviewPackageOf,
  type ReviewPackage,
} from "@synap-core/types/proposals/review-package";
import type { ProposalClass } from "../proposals/proposal-class.js";
import { needsYouFoldBy, needsYouRole } from "../../notifications/registry.js";
import {
  RUNNER_STATE_WAIT_KIND,
  waitKindOf,
  type LiveRunnerState,
  type WaitKind,
} from "@synap-core/types/units";

/**
 * The target of the grouped decisions row: `id` is the decision ids, comma
 * separated, exactly what `/review?decisions=` reads.
 */
export const DECISION_SET_TARGET_KIND = "decision-set";

/** A package's guides that are off: `target.id` is its slug, what `/review?guides=` reads. */
export const GUIDE_SET_TARGET_KIND = "guide-set";

/** What a signal points AT — an object-nav address the browser can dispatch. */
export interface SignalTarget {
  /** An `objectNavTarget` kind: `proposal`, `channel`, `entity`, `automation`… */
  kind: string;
  id: string;
  /**
   * Optional view reading of that object (`'room'` = a session's Intake Room).
   * Only a member of `OBJECT_NAV_VIEWS` (`@synap-core/types/navigation`) — the
   * same allowlist the clients re-check with `isObjectNavView`.
   */
  view?: ObjectNavView;
}

export type SignalKind =
  /** A collapsed group of identical-shape pending proposals. */
  | "proposal-cluster"
  /** One unread, non-proposal notification. */
  | "notification"
  /** A past `events` row — a DATA change (history lens / Happened). */
  | "event"
  /**
   * One `activity.list` ledger row — a governed act, a decision, a run or a
   * session lifecycle (history lens / Happened). The ledger row itself rides
   * in `activity`, verbatim, so its actor / verb / outcome / Undo door are
   * never re-derived here. (Replaced `decided-proposal`: the ledger's
   * `decision` and `proposal` sources carry every decided proposal.)
   */
  | "activity"
  /**
   * A session an agent is working on RIGHT NOW (Happening) — the one rule,
   * `isSessionWorkingNow` over `loadSessionLiveness`. Its facts ride in `live`.
   */
  | "live-session"
  /**
   * A RULE whose runs opened no session, running inside the working window
   * (Happening) — one row per rule, its runs folded (`foldRuleRuns`,
   * `services/signals/rule-runs.ts`). Its facts ride in `ruleRun`.
   */
  | "rule-run"
  /**
   * One object a session PRODUCED (Produced) — an `outputs.landed` row,
   * verbatim, in `landed`.
   */
  | "output"
  /** One deliverable an agent handed to the human and nobody has closed. */
  | "owed-slot"
  /**
   * One undecided agent DRAFT that owes the person something — "<agent>
   * started <work>", the draft itself to accept or reject (PROPOSED). Since
   * the founder decision of 2026-10-22 its ASKS are Needs-you `owed-slot` rows
   * of their own (`listNeedsYouOwed`), so this row carries no ask count;
   * answering any of them still accepts the draft (`accept-on-engagement.ts`).
   * Proposals under a draft stay out of Needs you.
   */
  | "draft-asks"
  /**
   * One session whose next move is the person's ACCEPTANCE (`needsYouReason`
   * = `"review"`, THE needs-you rule's third population). Emitted under a
   * bare PROJECT scope only — the one scope that counts it — so the project
   * badge and the project list are one number over one predicate (W2 review).
   */
  | "session-review"
  /**
   * One session whose agent waits on the person AT THE TERMINAL — a live
   * runner says `needs_permission` (a permission dialog) or `needs_answer`
   * (a question, a plan to accept) (0384; decision D-R1, the rule's
   * `classifyRunnerWait`). ONE row per session, whatever its runners; the
   * door is the session. Its runner word rides in `why`, its wait kind in
   * `waitKind` (`approval` / `answer`, the one runner order). Also a session
   * handed to an agent that NOBODY RUNS (0497, `nobody-running.ts`): wait
   * kind `agent_not_running`, the person starts it or picks another runner.
   * Also an open session whose dependency was DROPPED, its PR closed without
   * merging (c556973e, `permission-sessions.ts`): wait kind `decide`, the
   * person re-plans.
   */
  | "session-permission"
  /**
   * One capture that still owes the person something (founder, 2026-10-12):
   * an OPEN question, or suggestions nobody filed or refused. The door opens
   * the capture thread (the session's `room` view); `captureStatus` says which.
   */
  | "capture"
  /**
   * One pod-level ACCESS REQUEST that is not a proposal (pod admins only,
   * `access-requests.ts`): a pending trusted issuer (`target.kind: "issuer"`)
   * or an app's pending connection request (`target.kind:
   * "connection-request"`); or the person's own pending KEY request
   * (`target.kind: "key-request"`, read for its person); or one of the
   * person's own tools whose connections all need a sign-in again
   * (`target.kind: "capability"`, `broken-connections.ts`). Who asks and from
   * where ride in `access`.
   */
  | "access-request"
  /**
   * One open INVITE to another space of this pod, addressed to the viewer's
   * email (`space-invites.ts`; founder, wave PQ 2026-10-22): joined in the
   * app — Accept on the row, Decline beside it. No door (not a member yet);
   * what the two verbs act on rides in `invite`.
   */
  | "space-invite"
  /**
   * The pod's ONE "Make them goals" card (`convertible-goals.ts`; founder
   * decision D-3, 2026-10-26): the viewer's readable `goal` / `objective` /
   * `okr` entities never made a goal. Its verb opens a review; each entity
   * converts through the one convert door, by the person's act only. The
   * entities ride in `convertible`.
   */
  | "convertible-goals";

/**
 * Every {@link SignalKind}, as a value — what `signals.list({ kinds })`
 * validates against. Held equal to the union below at compile time.
 */
export const SIGNAL_KINDS = [
  "proposal-cluster",
  "notification",
  "event",
  "activity",
  "live-session",
  "rule-run",
  "output",
  "owed-slot",
  "draft-asks",
  "session-review",
  "session-permission",
  "capture",
  "access-request",
  "space-invite",
  "convertible-goals",
] as const satisfies readonly SignalKind[];

type _SignalKindsListed =
  Exclude<SignalKind, (typeof SIGNAL_KINDS)[number]> extends never
    ? true
    : never;
const _signalKindsListed: _SignalKindsListed = true;
void _signalKindsListed;

/** One row in either lens. Deliberately identical in both, so the tray and the
 *  history feed render from ONE shape. */
export interface Signal {
  id: string;
  kind: SignalKind;
  /**
   * WHAT the person can do (decision ff90e1a7). Set on EVERY needs-you row
   * ({@link unionNeedsYou} returns cards only). A row built without one is a
   * status ({@link statusesOf}), never a card. Absent on the history lens.
   */
  action?: NeedsYouAction;
  /** Human title, taken from data on the row — never composed ad hoc. */
  title: string;
  /**
   * How many underlying things this row stands for: 1, unless a cluster, an
   * owed ask others were merged into, or the grouped decisions row.
   */
  count: number;
  occurredAt: Date;
  /** Object-nav address, or null when the source has no addressable target. */
  target: SignalTarget | null;
  /** A page of the pod it opens when it is about no object (`/open/…`). */
  link?: string;
  /** Notification category vocabulary: governance | data | ai | system | inbox. */
  category: string;
  /**
   * The CLASS of thing that would unblock an `owed-slot` — one of the closed
   * six (`credential | permission | capability | policy | decision | physical`).
   * Absent on every other kind, the same way `class` is cluster-only.
   *
   * Carried on the SIGNAL rather than re-fetched, deliberately. The owed door
   * is reached through `floorLens`, which maps an ABSENT workspace to `[]`
   * because `resolveScope` would otherwise fall back to the request header —
   * a rule whose own comment records that it "has shipped broken twice". A
   * surface that fetched the reason itself would have to reproduce that
   * mapping, which is the fork the lens helper exists to prevent.
   */
  blockedReason?: ExpectedOutput["blockedReason"];
  /**
   * What kind of wait this row is (`WAIT_KINDS`, `@synap-core/types/units`):
   * the ball a needs-you row wears (`resolveWaitKindState`). Set on the rows
   * that wait on the person (`owed-slot` by its blocked reason, a
   * `proposal-cluster`'s approval, a `draft-asks`' answer, a
   * `session-review`'s try-it), through THE map table (`waitKindOf`);
   * absent on every other kind.
   */
  waitKind?: WaitKind;
  /** One line naming WHICH thing is missing — the resumption cue. `owed-slot` only. */
  why?: string;
  /** The agent's own (unverified) claim it produced this after all. `owed-slot` only. */
  claimedDone?: boolean;
  /**
   * The session's declared goal — WHAT WORK this slot came from. Absent on
   * every other kind, the same way `why`/`blockedReason` are owed-slot-only.
   * Without it a blocked row can say a reason and an age but not the work it
   * blocks, which is the single most useful context for deciding whether to
   * act on it now.
   */
  sessionGoal?: string | null;
  /**
   * The session's DISPLAY NAME (`resolveSessionTitle`: its title, else the
   * goal's first line) — what a needs-you card names a session that owes
   * several things by. `owed-slot` / `draft-asks` / `session-review`, and a
   * `proposal-cluster` filed under a session the viewer can read, only;
   * absent on an older pod, where a reader falls back to `sessionGoal`.
   */
  sessionTitle?: string | null;
  /**
   * The owning session's project — the card's rail colour. `owed-slot` /
   * `draft-asks` / a session-filed `proposal-cluster` only; `null` when the session is in no project. Named
   * `sessionProjectId` because it is the SESSION's scope, not the signal's:
   * no other kind carries a scope, and a surface must guard it.
   */
  sessionProjectId?: string | null;
  /**
   * The owed slot's OWN `kind` (`ExpectedOutput.kind`) — NOT this signal's
   * `kind`, which is the union's discriminator and is already `"owed-slot"`.
   * Named `slotKind` for exactly that reason.
   *
   * It is here because one slot kind takes a DIFFERENT VERB: an escalated
   * criterion (`CRITERION_SLOT_KIND`) is a grade the human owes, so a tray
   * offering "I did this" / attest on it marks the slot done while the
   * criterion stays failing and the verdict never moves. Without this field a
   * tray cannot tell the two apart — and the previous classification withheld
   * `kind` on the reasoning that renderers draw icons from `category`, which
   * was true of ICONS and wrong about VERBS.
   */
  slotKind?: string;
  /**
   * For a criterion slot, the `SessionCriterion.key` it stands for — the exact
   * companion to `slotKind`, and it travels for the same reason: `slotKind`
   * tells a tray this row takes the GRADE verb, and this tells it WHICH
   * criterion to open the scorecard on.
   *
   * It is a key, never the prose label: the label is `Check: <statement>`
   * clipped at 120 chars, and matching it back in a UI would fork the
   * backend's label format into every surface. Absent on ordinary slots and on
   * criterion slots filed before the field existed — absence means "open the
   * scorecard without highlighting", never an error, and never a licence to
   * fall back to label matching.
   */
  criterionKey?: string;
  /**
   * WHERE the agent pointed the person for an `owed-slot` (its
   * `ExpectedOutput.ref`) — named `slotRef` because `target` is already this
   * signal's own door (the session). Carried so a tray row can open the thing
   * the blocker is about without re-reading the session. Absent when the slot
   * declared no pointer, and on every other kind.
   */
  slotRef?: OutputRef;
  /**
   * WHERE on that object the question was asked (`ExpectedOutput.anchor`: the
   * document and its nearest heading or quote), and the object's title. Both
   * present only when the READER can read the object (`withReadableAnchors`),
   * so a row never names a document its reader cannot open.
   */
  slotAnchor?: SlotAnchor;
  slotAnchorTitle?: string;
  /**
   * HOW the person can answer an `owed-slot` (its `ExpectedOutput.ask`) —
   * carried so the tray can quick-answer a confirm / choose in place instead of
   * opening the session. Absent ⇒ today's verbs (free text / I did this).
   */
  ask?: SlotAsk;
  /**
   * A relayed answer to an `owed-slot` waiting for the person's tap
   * (`ExpectedOutput.pendingRelay`) — the row's one-tap Confirm / "Not what I
   * said" (`focusSessions.answerOutput` `confirmRelayed` / `rejectRelayed`).
   * Absent when no relay waits, and on every other kind.
   */
  pendingRelay?: SlotPendingRelay;
  /**
   * An `owed-slot` the closing agent kept owed past its session
   * (`ExpectedOutput.keptOwedAt`) — its fate is no longer "ends with the
   * session". Absent otherwise, and on every other kind.
   */
  keptOwedAt?: string;
  /**
   * The person's Later on an `owed-slot` (`ExpectedOutput.laterUntil`, an ISO
   * instant), carried as it is stored: in the future, the ask is set aside
   * (its row is in Review later); past, it came BACK from Later and a surface
   * may mark it so (founder, 5 Nov 2026, D3). Absent when never set aside, and
   * on every other kind.
   */
  laterUntil?: string;
  /**
   * A param slot's param (`ExpectedOutput.paramName`) — carried so a surface
   * hands the whole row to the one card adapter (`askCardSlotOf`) and names
   * the cause the same way the session page does. Absent on every other slot
   * and kind.
   */
  paramName?: string;
  /**
   * The stored ask version of an `owed-slot` (`ExpectedOutput.askVersion`):
   * an answer sends it back, so a question revised since is refused
   * (`ask_revised`). Absent when the slot has none, and on every other kind.
   */
  askVersion?: number;
  /**
   * `owed-slot`: what the ask is CAUSED by (`askCauseKeyOf`): rows with one
   * cause are one thing for the person to do (`distinctKeyOf`). Its `count`
   * is then every ask this card stands for, itself and the ones merged into
   * it. Absent when the ask names no cause, and on every other kind.
   */
  causeKey?: string;
  /**
   * Decision CLASS of a `proposal-cluster` signal, carried straight off the
   * cluster (which derives it through `proposalClassFields`, the one door) —
   * and `access` on an `access-request`, which is the same decision (who may
   * act) reached without a proposal, so a surface filing decisions by class
   * files both in one lane. Absent on every other kind — a notification, an
   * event or an owed slot has no class. In particular an owed slot does NOT get a sixth `ProposalClass`
   * invented for it: `class` is a PROPOSAL's decision class, consumed as an
   * ordering over proposals, and an obligation is not a decision. Its absent
   * `lifetimeHours` already carries the only thing a surface needs to know —
   * that it never expires.
   *
   * (This paragraph sat above `blockedReason`, thirty lines up, where two
   * docblocks had been stacked back to back. Whoever edited `blockedReason`
   * read an argument about proposals; whoever edited `class` found it
   * undocumented.)
   */
  class?: ProposalClass;
  /**
   * Hours this class stays answerable; `null` when it never expires. Carried
   * WITH `class` and only with it, for the same reason `ProposalClassFields`
   * returns the pair: a surface that shows the ephemeral countdown must never
   * re-derive the lifetime from a table it does not own.
   */
  lifetimeHours?: number | null;
  /**
   * A `proposal-cluster` whose members all sat untouched for 7 days
   * (`ProposalCluster.reviewLater`, the ONE count predicate), or an
   * `owed-slot` owed for more than 7 days (`isAskReviewLater`, the same
   * clock — founder, 2026-10-26): drawn in the Review later fold, OUT of
   * the headline — `countNeedsYou` counts it as `reviewLater`, never in
   * `needsYou`. Absent on every other row.
   */
  reviewLater?: true;
  /**
   * An `owed-slot` or `proposal-cluster` on a session that holds an OPEN pull
   * request: what it asks blocks that PR (plan 2c8fca91 §4). The order puts it
   * first, oldest first ({@link orderNeedsYou}), and the rule never folds it by
   * age. Absent on every other row.
   */
  blocksOpenPr?: true;
  /**
   * THE needs-you rule's class (decision E, `@synap-core/types/needs-you/rule`)
   * on an `owed-slot` (`classifyOwedAsk`) or a `proposal-cluster`
   * (`classifyPendingProposal`). Every class but `needs_you` is OUT of the
   * headline and also carries `reviewLater`, so a client older than this
   * field still draws it in its one out-of-headline fold — and the count
   * still equals the rows. Absent where the read did not classify.
   */
  needsYouClass?: NeedsYouClass;
  /**
   * THE priority P0-P3 (`needsYouPriority`, `@synap-core/types/needs-you`),
   * DERIVED by the pod from the rule's class and, on an `owed-slot`, its ask's
   * `answerBy` (due within the hour = P0) and `urgency` (`whenever` only
   * lowers it). An agent never nominates it. On an `owed-slot` and on a
   * classified `proposal-cluster`; absent elsewhere.
   */
  priority?: NeedsYouPriority;
  /**
   * `proposal-cluster`: the kind of object the proposal acts on (the cluster's
   * `targetType`: "tool", a profile slug, ...), so the Inbox row wears that
   * kind's own icon instead of the same decision mark on every row. Absent when
   * the proposal names no target kind. A token, never a label: surfaces resolve
   * its glyph and noun through the vocabulary.
   */
  subjectKind?: string;
  /**
   * `owed-slot`: WHAT MOVES when the person answers — the card's "Unblocks"
   * line (decision E; `effectiveSlotUnblocks`). Absent when nothing says.
   */
  unblocks?: string;
  /**
   * `owed-slot`: the thing the ask's session is ABOUT (`focus_sessions.
   * subject_entity_id`) — what lets a card be placed on its thing (plan
   * e7f753db §9). An id only: its name travels in `blocks`, floored.
   */
  subjectEntityId?: string;
  /**
   * `owed-slot`: the THING the ask holds up, its status now and the status
   * it cannot reach until the person answers (plan e7f753db §9;
   * `OwedSlot.blockedThing`, resolved under the reader's entity floor).
   */
  blocks?: NeedsYouBlocks;
  /** `owed-slot`: the blocker's domain name (`not_connected`), as declared. */
  blockerKey?: string;
  /** `owed-slot`: what clears the blocker, as declared (`SlotClearedBy`). */
  clearedBy?: SlotClearedBy;
  /**
   * `session-permission` with wait kind `agent_not_running`: the agent the
   * session was handed to that nobody runs (`listSessionsNobodyRuns`), so a
   * card names it and offers the fix of why it cannot start (pod admin reads
   * that reason off the roster by this id). Absent on every other row.
   * `cannotRun` (0557): its newest run said, or the pod recorded, a HELD code
   * of the one cannot-run vocabulary (`CANNOT_RUN_REASONS`): the row's `why`
   * is that code's line, and `door` the key of what clears it (a surface maps
   * it to its own page). Absent = no such reason known.
   */
  notRunningAgent?: {
    agentUserId: string;
    name: string | null;
    cannotRun?: { code: string; door: string };
  };
  /**
   * WHERE the row came from — the small provenance door (lens grammar §5: a
   * source is shown only when it differs from the page's scope; the client
   * decides that with `visibleSource`, `@synap-core/types/lens`). The most
   * specific readable container: the SESSION a row belongs to, else the
   * PROJECT a session-row sits in. Absent when the row has no readable
   * container (a pod-level notification) — never a guessed one.
   */
  source?: SignalSource;
  /**
   * The GOAL (track) the row's session works toward (plan 25a50ba4 L2): what
   * the question is for. Read once per page (`readSessionGoals`) for the rows
   * a session holds; absent when the session serves no goal, or the row has
   * no session.
   */
  goal?: SignalGoal;
  /**
   * `owed-slot`: the picture its ask shows (`show[0]`, decision 79eb0b7b),
   * when the pod holds one to preview. Read once per page
   * (`readHeroMedia`); absent otherwise.
   */
  hero?: SignalHero;
  /**
   * WHO asked — the ONE agent that filed it, as a door to the agent's page
   * ("from Claude Code"). On a `proposal-cluster` only when EVERY member
   * came from that agent (`ProposalCluster.agent`); several agents, or a
   * member a person filed, sends none rather than a guessed one. On an
   * `owed-slot`, the agent that asked it (`ExpectedOutput.askedBy`), only
   * when the pod can name it.
   */
  by?: { kind: "agent"; id: string; label: string };
  /**
   * `owed-slot` only: WHAT raised the ask when no agent did (the decision
   * note, the run, the gate…) — the card names it as a door instead of
   * inventing "an agent" (`askCardView`, `@synap-core/types/ask`).
   */
  askCause?: AskCause;
  /** `live-session` only: the liveness facts the "working now" rule read. */
  live?: SessionActivityLive;
  /**
   * `live-session` only: the session's deliverables, counted
   * (`tallyDeliverables` over `expected_outputs`) — the Happening row's
   * progress rail. Absent when it declares none, or the column is unreadable:
   * not measurable, never "0 of N".
   */
  progress?: { done: number; total: number };
  /**
   * `rule-run` only: the rule's runs inside the window — how many, how many
   * failed, whether one is in flight. The row's door is the rule.
   */
  ruleRun?: RuleRunFacts;
  /** `output` only: the produced object, as `outputs.landed` returns it. */
  landed?: LandedObjectRow;
  /** `activity` only: the ledger row, as `activity.list` returns it. */
  activity?: ActivityRow;
  /**
   * `event` only, and only when the event is a Happened data line
   * (`happenedItemOfEvent`, `@synap-core/types/lens`): a RECORD CHANGE
   * (`{subject}.{crud}.completed`) or a connection LIFECYCLE event (an app
   * approved, a key revoked, a sync, a sign-in expiring), which carries its
   * own `line`. The act, the record's kind (its profile slug when the event
   * named one) and the writer when it is not the default API path. The lens
   * page draws it as a data line (`happenedItems`).
   */
  event?: {
    action: string;
    objectKind: string;
    origin: string | null;
    line?: ConnectionEventLine | null;
  };
  /**
   * `notification` only: the registry type (`notifications.type`) — what the
   * lens model classifies a row by (a work-broke failure is Blocking with an
   * Open verb and no "Asked by AI" mark; `FAILURE_NOTIFICATION_TYPES`,
   * `@synap-core/types/lens`). Absent on every other kind.
   */
  notificationType?: string;
  /**
   * `capture` only: what the capture owes — `needs_answer` (an open question)
   * or `suggested` (rows nobody filed or refused). The capture-list status
   * vocabulary (`deriveCaptureStatus`), so one word names it everywhere.
   */
  captureStatus?: "needs_answer" | "suggested";
  /**
   * `access-request` only: who asks for access and from where — two of the
   * trust signals a reviewer decides on, carried so a tray can say them
   * without a second read (`NeedsYouAccessRequest`).
   */
  access?: NeedsYouAccessRequest;
  /**
   * `space-invite` only: the invite Accept (`token`) and Decline (`id`) act
   * on, the role it grants and the space it opens (`NeedsYouInvite`).
   */
  invite?: NeedsYouInvite;
  /**
   * `convertible-goals` only: the entities the card reviews, newest first,
   * each with the projects its goal may land in (`NeedsYouConvertibleGoals`).
   */
  convertible?: NeedsYouConvertibleGoals;
  /**
   * `proposal-cluster` only: the member proposal ids the cluster sampled
   * (`sampleProposalIds`, capped at 20 — `count` may exceed it). What a batch
   * decision over the row acts on; a surface batches a cluster only when
   * `proposalIds.length === count`, never a sample standing for more.
   */
  proposalIds?: string[];
  /**
   * The REVIEW PACKAGE — the decision this row asks (`reviewPackageOf`,
   * `@synap-core/types/proposals/review-package`, founder B-1): what a Review
   * page groups by. Stamped on every NEEDS-YOU row ({@link unionNeedsYou}); a
   * cluster carries its members' highest-stakes package. Absent on the
   * history lens, which is not reviewed.
   */
  package?: ReviewPackage;
  /**
   * WHICH block this row belongs to on a needs-you page. `session:<id>` for
   * everything a session owes the person (its owed slots, its draft-asks row,
   * a cluster filed entirely under it), `proposal-cluster:<fingerprint>` for
   * any other cluster, else `null`. The union
   * emits rows sharing a key CONTIGUOUSLY ({@link orderNeedsYou}), so a
   * surface draws a group header exactly where the key changes and never
   * re-groups on its own.
   */
  groupKey: string | null;
  /**
   * `older` when `occurredAt` is more than {@link OLDER_AFTER_MS} ago, else
   * `recent`. Computed HERE, once, so every surface folds the same rows under
   * "Older" — a client that measured age itself would fold by its own clock.
   */
  ageBucket: SignalAgeBucket;
  /**
   * How many unread notifications this row folds — the same `(type, target)`
   * raised N times is ONE row with `repeatCount: N` ({@link foldNotifications}).
   * A `rule-run` row folds a rule's runs the same way (`repeatCount` = runs).
   * 1 on every other kind: a cluster says its size through `count`, and an
   * owed slot or a draft is never a repeat of anything.
   */
  repeatCount: number;
}

/**
 * FIELD CLASSIFICATION for {@link Signal} itself — the same compile-time floor
 * the owed-slot projection carries below. A new `Signal` field must be
 * classified as UNIVERSAL (every producer, every kind, sets it — a surface may
 * read it unguarded) or KIND-SPECIFIC (present on some kinds only — a surface
 * must guard it), or the build stops. `groupKey`, `ageBucket` and
 * `repeatCount` are universal because every surface folds and groups on them.
 */
const UNIVERSAL_SIGNAL_FIELDS = [
  "id",
  "kind",
  "title",
  "count",
  "occurredAt",
  "target",
  "category",
  "groupKey",
  "ageBucket",
  "repeatCount",
] as const satisfies ReadonlyArray<keyof Signal>;

const _KIND_SPECIFIC_SIGNAL_FIELDS = [
  "action",
  "blockedReason",
  "why",
  "claimedDone",
  "sessionGoal",
  "sessionTitle",
  "sessionProjectId",
  "slotKind",
  "criterionKey",
  "slotRef",
  "slotAnchor",
  "slotAnchorTitle",
  "ask",
  "pendingRelay",
  "keptOwedAt",
  "laterUntil",
  "paramName",
  "askVersion",
  "causeKey",
  "class",
  "lifetimeHours",
  "reviewLater",
  "blocksOpenPr",
  "needsYouClass",
  "priority",
  "subjectKind",
  "unblocks",
  "source",
  "by",
  "askCause",
  "live",
  "progress",
  "ruleRun",
  "landed",
  "activity",
  "event",
  "notificationType",
  "link",
  "captureStatus",
  "access",
  "invite",
  "proposalIds",
  "convertible",
  "package",
  "waitKind",
  "subjectEntityId",
  "blocks",
  "blockerKey",
  "clearedBy",
  "notRunningAgent",
  "goal",
  "hero",
] as const satisfies ReadonlyArray<keyof Signal>;

type _SignalFieldsClassified =
  Exclude<
    keyof Signal,
    (typeof UNIVERSAL_SIGNAL_FIELDS)[number]
  > extends (typeof _KIND_SPECIFIC_SIGNAL_FIELDS)[number]
    ? true
    : never;
const _signalFieldsClassified: _SignalFieldsClassified = true;
void _signalFieldsClassified;

/**
 * Every universal field is REQUIRED on the type — a universal field declared
 * optional would let a producer omit it while the classification claims every
 * producer sets it.
 */
type _UniversalAreRequired =
  Pick<Signal, (typeof UNIVERSAL_SIGNAL_FIELDS)[number]> extends Required<
    Pick<Signal, (typeof UNIVERSAL_SIGNAL_FIELDS)[number]>
  >
    ? true
    : never;
const _universalAreRequired: _UniversalAreRequired = true;
void _universalAreRequired;

/**
 * Every surface shapes this page through ONE leaf (`@synap-core/types/needs-you`,
 * `needsYouRows`). A `Signal` must stay assignable to what that leaf reads, so
 * renaming or retyping `groupKey` / `ageBucket` / `repeatCount` here stops the
 * build instead of silently un-grouping every surface.
 */
const _signalIsGroupable = (s: Signal): GroupableSignal => s;
void _signalIsGroupable;

/** The universal fields, exported for the tests that prove every producer sets them. */
export const SIGNAL_UNIVERSAL_FIELDS: readonly (keyof Signal)[] =
  UNIVERSAL_SIGNAL_FIELDS;

/** See {@link Signal.ageBucket}. */
export type SignalAgeBucket = "recent" | "older";

/**
 * A row's provenance door — the same shape as `LensSource`
 * (`@synap-core/types/lens`): an object-nav kind, an id, a short label.
 */
export interface SignalSource {
  kind: "workspace" | "project" | "track" | "session";
  id: string;
  label: string;
}

/** The goal (track) a row's session serves: its id and its name. */
export interface SignalGoal {
  id: string;
  name: string;
}

/**
 * The picture a row leads with: its ask's hand-back `show[0]` (a file entity
 * or a document), named for the reader, with the preview's two facts
 * (`SessionOutput.media`'s projection).
 */
export interface SignalHero {
  kind: "entity" | "document";
  id: string;
  title?: string;
  media: {
    mimeType: string | null;
    documentId: string | null;
    documentType?: string;
  };
}

/** The session source of a row, when its session is named. */
export function sessionSource(
  sessionId: string,
  title: string | null | undefined
): { source: SignalSource } | Record<string, never> {
  const label = title?.trim();
  return label ? { source: { kind: "session", id: sessionId, label } } : {};
}

/**
 * A needs-you row older than this folds under "Older" — the Review later
 * clock (`REVIEW_LATER_AFTER_MS`), so the two folds can never disagree on
 * what "a week" is.
 */
export const OLDER_AFTER_MS = REVIEW_LATER_AFTER_MS;

/** The age bucket of an instant, against `now`. Pure. */
export function ageBucketOf(occurredAt: Date, now: Date): SignalAgeBucket {
  return now.getTime() - occurredAt.getTime() > OLDER_AFTER_MS
    ? "older"
    : "recent";
}

// ─── What a row can do ─────────────────────────────────────────────────────

/**
 * What each kind may be in needs-you. A new {@link SignalKind} without a rule
 * is a BUILD error here (test files are not typechecked);
 * `__tripwires__/needs-you-action.tripwire.test.ts` runs one row of each.
 *  - `card`: always carries an action.
 *  - `card-or-status`: a row with nothing to do is a status.
 *  - `not-needs-you`: a history / proposed row, never in {@link unionNeedsYou}.
 */
export const NEEDS_YOU_ACTION_RULES = {
  "proposal-cluster": "card",
  notification: "card-or-status",
  event: "not-needs-you",
  activity: "not-needs-you",
  "live-session": "not-needs-you",
  "rule-run": "not-needs-you",
  output: "not-needs-you",
  "owed-slot": "card",
  "draft-asks": "not-needs-you",
  "session-review": "card",
  "session-permission": "card-or-status",
  capture: "card",
  "access-request": "card",
  "space-invite": "card",
  "convertible-goals": "card",
} as const satisfies Record<
  SignalKind,
  "card" | "card-or-status" | "not-needs-you"
>;

/**
 * THE ONE exit of every row builder below: a card when there is something to
 * do ({@link needsYouCard}, which refuses an unknown door), else the bare row,
 * which {@link unionNeedsYou} never lists ({@link statusesOf} does).
 */
function built(base: Signal, action: NeedsYouAction | null): Signal {
  return action ? needsYouCard(base, action) : base;
}

function isCard(signal: Signal): signal is NeedsYouCard<Signal> {
  return signal.action !== undefined;
}

function doorTo(
  door: NeedsYouDoor,
  label: string,
  secondary?: NeedsYouDoor,
  ref?: string
): NeedsYouAction {
  return {
    kind: "door",
    door,
    label,
    ...(secondary ? { secondary: [secondary] } : {}),
    ...(ref ? { ref } : {}),
  };
}

const HAND_OFF_LABEL = "Hand to another agent";

/**
 * Where a notification of one type leads:
 *  - `source`: its `sourceType` names the object (`NOTIFICATION_TARGET_KIND`);
 *  - `opens`: its `sourceId` is that object though its `sourceType` does not say
 *    so (the registry's own `navigate-object` kind);
 *  - `account`: the account it names, else the connections page;
 *  - `door`: a fixed page;
 *  - `link`: the page of the pod its own link names (`workspaceUrl`);
 *  - `status`: no fixed page, with why: a status when the row names no object,
 *    else a card on that object like any other.
 */
export type NotificationDoorRule =
  | "source"
  | "account"
  | { opens: string }
  | { door: NeedsYouDoor }
  | "link"
  | { status: string };

const NO_PRODUCER = { status: "No producer on the pod; nothing to open." };
const UPDATES = { door: "pod-admin:settings/updates" } as const;

/**
 * EVERY registry type that can reach needs-you (role item, from_system or
 * session-pointer), held exhaustive by
 * `__tripwires__/needs-you-action.tripwire.test.ts`: a real alert is never
 * dropped for want of an object to open.
 */
export const NOTIFICATION_DOOR_RULES: Readonly<
  Record<string, NotificationDoorRule>
> = {
  "entity.signal": "source",
  "track.signal": "source",
  "session.signal": "source",
  "track.kpi_reached": "source",
  "track.review_ready": "source",
  "track.criterion_claimed": "source",
  "track.close_proposed": "source",
  "track.report_unacknowledged": "source",
  "track.commitment_countered": "source",
  "track.commitment_asked": "source",
  "track.blocker_ended": { opens: "track" },
  "track.loop_stopped": "source",
  "track.recounted": "source",
  "proposal.created": "source",
  "proposal.approval_failed": "source",
  "governance.proposal_stale": "source",
  "ai_request.vault_access": "source",
  "ai_request.terminal_exec": NO_PRODUCER,
  "connector.sync.failed": "account",
  "connector.auth.expired": "account",
  "agent.task_failed": "source",
  "automation.notification": "source",
  "automation.conversation_left_out": "source",
  "automation.broken": "source",
  "pod.update_available": UPDATES,
  "pod.update_rollback_failed": UPDATES,
  "pod.service_heal_exhausted": { door: "pod-admin:health" },
  "space.update_waiting": "link",
  "roles.to_answer": "link",
  "ai.unavailable": { opens: "credits" },
  "workspace.invite": {
    status: "An invite is its own `space-invite` row, read from the table.",
  },
  "inbox.email": NO_PRODUCER,
  "inbox.mention": NO_PRODUCER,
  "inbox.priority_item": NO_PRODUCER,
  "chat.mention": { opens: "channel" },
  "comment.reply": { opens: "channel" },
  "session.unblocked": { opens: "session" },
  "session.answer_not_acted": "source",
  "session.blocker_goal_ended": { opens: "session" },
  "session.arm_unmatched": { opens: "session" },
  "session.criterion_escalated": "source",
  "session.needs_you": "source",
  "decision.decided_by_timeout": { opens: "entity" },
  "decision.overdue": { opens: "entity" },
  "handoff.continue": "source",
  "handoff.to_phone": "source",
};

/** The account key a notification names: a connection id's third part. */
function accountKeyOf(row: NotificationSignalInput): string | null {
  if (!row.sourceId) return null;
  const parts = row.sourceId.split(":");
  return parts.length > 1 ? (parts[2] ?? null) : row.sourceId;
}

/** What a notification points at, and what that lets the person do. */
function notificationDoor(
  row: NotificationSignalInput,
  sessionId: string | null
): {
  target: SignalTarget | null;
  link?: string | null;
  action: NeedsYouAction | null;
} {
  const rule = NOTIFICATION_DOOR_RULES[row.type ?? ""] ?? "source";
  if (rule === "link") {
    const link = podLinkOf(row.workspaceUrl);
    return {
      target: null,
      link,
      action: link ? doorTo("link:open", resolveActionLabel("open")) : null,
    };
  }
  const named =
    targetFromNotification(row.sourceType, row.sourceId, row.actions) ??
    (typeof rule === "object" && "opens" in rule && row.sourceId
      ? { kind: rule.opens, id: row.sourceId }
      : null) ??
    (sessionId ? { kind: "session", id: sessionId } : null);
  if (rule === "account") {
    const key = accountKeyOf(row);
    const target = key ? { kind: "account", id: key } : named;
    return {
      target,
      action:
        targetAction(target) ??
        doorTo("connections:open", resolveActionLabel("open")),
    };
  }
  if (typeof rule === "object" && "door" in rule) {
    return {
      target: named,
      action: doorTo(rule.door, resolveActionLabel("open")),
    };
  }
  return { target: named, action: targetAction(named) };
}

/** A link into this pod (`/open/…`), as a path; any other is not opened. */
export function podLinkOf(url: string | null | undefined): string | null {
  if (!url) return null;
  try {
    const { pathname, search } = new URL(url, "https://pod.invalid");
    return pathname.startsWith("/open/") ? `${pathname}${search}` : null;
  } catch {
    return null;
  }
}

/** The door to the object a row points at; no object, nothing to do. */
function targetAction(target: SignalTarget | null): NeedsYouAction | null {
  if (!target) return null;
  if (target.kind === "proposal") {
    return doorTo("proposal:review", resolveActionLabel("review"));
  }
  return doorTo(
    target.kind === "session" ? "session:open" : "target:open",
    resolveActionLabel("open")
  );
}

/** The access targets a person ALLOWS; any other is opened where it is done. */
const ALLOWED_TARGET_KINDS: ReadonlySet<string> = new Set([
  "issuer",
  "connection-request",
  "key-request",
  "access-request",
]);

/** `verb` is what the row's title says ("turn_on", "decide", "reconnect"). */
function accessAction(targetKind: string, verb: string): NeedsYouAction {
  return ALLOWED_TARGET_KINDS.has(targetKind)
    ? doorTo("access-request:allow", resolveActionLabel("allow"))
    : doorTo("target:open", resolveActionLabel(verb));
}

/**
 * An ask's own answers (the card's one derivation, `askCardView`) when it is a
 * typed confirm or choose; else the door to the session where it is answered.
 */
function owedSlotAction(signal: Signal, now: Date): NeedsYouAction {
  const view = askCardView(
    askCardSlotOf(signal as Parameters<typeof askCardSlotOf>[0]),
    { now }
  );
  return view.answers.length > 0
    ? {
        kind: "answer",
        question: view.heading,
        answers: view.answers.map((a) => ({
          key: a.key,
          label: a.label,
          recommended: a.recommended,
          tone: a.tone === "positive" ? "success" : "textSecondary",
        })),
      }
    : doorTo("session:open", resolveActionLabel("open"));
}

/**
 * A session nobody runs: the door of why it cannot start (a held cannot-run
 * code, else an open block's fix), with hand-off beside it. No known reason:
 * hand off or cancel (founder, decision ff90e1a7).
 */
function notRunningAction(
  code: ReturnType<typeof heldCannotRunCode>,
  blockFix: { door: NeedsYouDoor; label: string; ref?: string } | undefined
): NeedsYouAction {
  const fix = (code && blockOfCannotRun(code, "run_refused")?.fix) || blockFix;
  if (!fix) return doorTo("session:hand-off", HAND_OFF_LABEL, "session:cancel");
  return doorTo(
    fix.door,
    fix.label,
    fix.door === "session:hand-off" ? "session:cancel" : "session:hand-off",
    fix.ref
  );
}

/** See {@link signalFromPermissionSession}. */
function notRunningWhy(
  notRunning: PermissionSessionSignalInput["notRunning"],
  code: ReturnType<typeof heldCannotRunCode>
): string {
  if (notRunning?.blockWhy) return notRunning.blockWhy;
  if (code) return resolveCannotRunLine({ code });
  const last = notRunning?.lastLine;
  if (last) return `Last from ${last.from}: ${last.text}`;
  return resolveWaitKindLabel("agent_not_running");
}

/** The block key every row a session owes shares. */
export function sessionGroupKey(sessionId: string): string {
  return `session:${sessionId}`;
}

/**
 * The minimum a notification row must expose to become a signal. Mirrors the
 * `notifications` columns the reader already selects — no DB dependency.
 */
export interface NotificationSignalInput {
  id: string;
  title: string;
  category: string;
  sourceType: string;
  sourceId: string | null;
  createdAt: Date;
  /**
   * The registry type (`notifications.type`). Read ONLY for the type's
   * `needsYou` role (`needsYouRole`, registry.ts). Optional because this is a
   * DB-free mirror; every real row carries it, and a row without one is an
   * ordinary `"item"`.
   */
  type?: string;
  /**
   * The row's persisted registry actions (`notifications.actions`). Read ONLY
   * for a `navigate-object` action's `view`, so a notification that opens a
   * room from its banner also opens the room from the inbox — one source, the
   * registry row, never a per-type map here.
   */
  actions?: unknown;
  /** The row's own link (`notifications.workspace_url`): read for a `link` rule. */
  workspaceUrl?: string | null;
  /**
   * The producer's collapse key (`notifications.group_key`). Read ONLY for a
   * type whose registry `foldBy` is `"groupKey"` ({@link foldNotifications}).
   */
  groupKey?: string | null;
}

/**
 * The CONTAINER a notification resolves to, derived from what it points at
 * (`lens-containers.ts`: its session target, or the room its message was
 * posted in) — never a stored column. Only a session the VIEWER may read is
 * ever named, so a container never leaks a session the person cannot open.
 */
export interface NotificationContainer {
  sessionId: string | null;
  /** The session's display name (`resolveSessionTitle`), when it has one. */
  sessionTitle: string | null;
  projectId: string | null;
  trackId: string | null;
}

/**
 * `notifications.source_type` → object-nav kind.
 *
 * Only source types whose `sourceId` is provably an id of the mapped kind are
 * listed. Everything else resolves to `null` (no click-through) rather than
 * being guessed into a route that cannot load — the same graceful no-op
 * `objectNavTarget` already returns for unmapped kinds. `connector` is absent
 * on purpose: its `sourceId` is a CONNECTION id, which is not addressable by
 * any nav kind today.
 */
export const NOTIFICATION_TARGET_KIND: Readonly<Record<string, string>> = {
  proposal: "proposal",
  entity: "entity",
  automation: "automation",
  agent: "run",
  proactive_message: "channel",
  ai_proactive: "channel",
  // `handoff.continue` / `handoff.to_phone` (notif-center `handoff`) and the
  // session notices — sourceId is the session id.
  session: "session",
  // `track.kpi_reached` (services/tracks) — sourceId is the track id.
  track: "track",
  // `library.build_suggestion` / `library.resurface` naming a group — sourceId
  // is the `library_groups` id.
  library_group: "library_group",
  // `library.resurface` naming a project — sourceId is the PROJECT id; the
  // clients open the Library lensed to it.
  library: "library",
  // A handoff (`notifCenter.handoff`) names its object by its own kind, so
  // every `HANDOFF_KINDS` member maps to itself; these three have no other
  // producer (pinned by `notif-center.handoff.pglite.test.ts`).
  document: "document",
  project: "project",
  playbook: "playbook",
};

/**
 * Object-nav address for a notification, or null when it has none.
 *
 * `view` comes from the row's own `navigate-object` action, and only when that
 * action addresses the SAME kind with no literal id of its own (so it means
 * this row's `sourceId`) and names an allowlisted view. Anything else — no
 * action, another kind, another object, an unknown view — yields no view.
 */
export function targetFromNotification(
  sourceType: string,
  sourceId: string | null,
  actions?: unknown
): SignalTarget | null {
  if (!sourceId) return null;
  const kind = NOTIFICATION_TARGET_KIND[sourceType];
  if (!kind) return null;
  const view = viewFromActions(actions, kind);
  return view ? { kind, id: sourceId, view } : { kind, id: sourceId };
}

function viewFromActions(
  actions: unknown,
  kind: string
): ObjectNavView | undefined {
  if (!Array.isArray(actions)) return undefined;
  for (const action of actions) {
    const handler =
      typeof action === "object" && action !== null
        ? (action as { handler?: unknown }).handler
        : undefined;
    if (typeof handler !== "object" || handler === null) continue;
    const h = handler as Record<string, unknown>;
    if (h.type !== "navigate-object" || h.kind !== kind || h.id !== undefined)
      continue;
    if (isObjectNavView(h.view)) return h.view;
  }
  return undefined;
}

/**
 * The session a cluster was filed under, as the VIEWER may see it — read
 * through the session read floor (`readClusterSessions`). Present only for a
 * session the viewer can read.
 */
export interface ClusterSessionName {
  title: string | null;
  projectId: string | null;
}

/** The id / group-key suffix of a cluster's Review later part. Pure. */
function reviewLaterSuffix(
  cluster: Pick<ProposalCluster, "reviewLater">
): string {
  return cluster.reviewLater ? "@review-later" : "";
}

/**
 * A cluster row's title, imperative (what approving it WILL do). A deploy
 * approval's or a ship verb's label is already its whole heading, "Push
 * a524c103 to main in Synap-core/control-plane-api" or "Merge app-bases#12
 * into main at a524c103" (`describeDevDeployProposal`, `describeVerbRun`, the
 * doors every surface titles them through; `labelIsHeading`). The generic
 * sentence would wrap it as `Approve deploy Session "Push …"` or `Run Tool`.
 */
function clusterTitle(cluster: ProposalCluster): string {
  if (cluster.labelIsHeading && cluster.targetLabel) return cluster.targetLabel;
  return buildObjectActionTitle({
    action: cluster.proposalType,
    objectKind: cluster.targetKind ?? cluster.targetType,
    objectName: cluster.targetLabel,
    mood: "imperative",
  });
}

/** One cluster → one signal. Title via the vocabulary SSOT, imperative mood
 *  (the card describes what approving it WILL do, not what happened).
 *
 *  `session` is the viewer-readable name of `cluster.sessionId`. Without it
 *  (the viewer cannot read the session, or the caller did not look it up) the
 *  cluster gets NO session key — it stays its own row, so a session the viewer
 *  may not read is never named nor implied. Fail closed by default. */
export function signalFromCluster(
  cluster: ProposalCluster,
  now: Date = new Date(),
  session?: ClusterSessionName
): Signal {
  const readableSession =
    cluster.sessionId && session ? cluster.sessionId : null;
  // A Review later cluster never joins its session's block: the block is
  // lifted into Recent with its newest row (`liftSessionAgeBuckets`) and
  // counted as the session's, while this row is out of the headline. It is
  // its own row in the fold; the session stays its provenance door.
  const inSession = cluster.reviewLater ? null : readableSession;
  const sampleId = cluster.sampleProposalIds[0] ?? null;
  return built(
    {
      // A session PART of a split cluster (`splitBySession`) shares its
      // fingerprint with the other parts, so its newest member makes the id
      // unique. Never the session id: a session the viewer cannot read must not
      // leak through a row id (cluster-sessions.pglite.test.ts pins it). The
      // Review later part of a sessionless cluster shares it with the fresh part
      // the same way, and is told apart by its fold.
      id:
        cluster.sessionId && sampleId
          ? `cluster:${cluster.fingerprint}@${sampleId}`
          : `cluster:${cluster.fingerprint}${reviewLaterSuffix(cluster)}`,
      kind: "proposal-cluster",
      waitKind: waitKindOf({ kind: "pending_proposal" }),
      title: clusterTitle(cluster),
      count: cluster.count,
      occurredAt: cluster.latestAt,
      target: sampleId ? { kind: "proposal", id: sampleId } : null,
      // Clusters are always a governance decision — that is what a pending
      // proposal IS. Same category vocabulary the notifications table uses.
      category: "governance",
      // Forwarded, never re-derived: the cluster already carries the pair from
      // `proposalClassFields`, and every member shares it by construction
      // (proposalType + targetType are both fingerprint inputs).
      class: cluster.class,
      lifetimeHours: cluster.lifetimeHours,
      proposalIds: cluster.sampleProposalIds,
      package: cluster.package,
      ...(cluster.agent?.label
        ? {
            by: {
              kind: "agent" as const,
              id: cluster.agent.id,
              label: cluster.agent.label,
            },
          }
        : {}),
      // A cluster filed ENTIRELY under one session the viewer can read belongs
      // to that session's block, so a needs-you page shows the session ONCE (its card counts the
      // decision beside its owed slots). A cluster spanning sessions, or with a
      // member filed under none, stays its own row. Grouping only — `count` and
      // `signals.count` are untouched.
      ...(inSession && session?.title ? { sessionTitle: session.title } : {}),
      ...(inSession && session?.projectId
        ? { sessionProjectId: session.projectId }
        : {}),
      ...(readableSession
        ? sessionSource(readableSession, session?.title)
        : {}),
      groupKey: inSession
        ? sessionGroupKey(inSession)
        : `proposal-cluster:${cluster.fingerprint}${reviewLaterSuffix(cluster)}`,
      // Review later is 7+ days old by its own rule, so `older` — stamped, not
      // measured: the pod's SQL clock and this one may straddle the line, and a
      // client that predates `reviewLater` must fold it under Older, never Recent.
      ageBucket: cluster.reviewLater
        ? "older"
        : ageBucketOf(cluster.latestAt, now),
      ...(cluster.reviewLater ? { reviewLater: true as const } : {}),
      ...(cluster.targetType?.trim()
        ? { subjectKind: cluster.targetType.trim() }
        : {}),
      ...(cluster.needsYouClass
        ? {
            needsYouClass: cluster.needsYouClass,
            priority: needsYouPriority(
              { needsYouClass: cluster.needsYouClass },
              now
            ),
          }
        : {}),
      repeatCount: 1,
    },
    doorTo("proposal:review", resolveActionLabel("review"))
  );
}

/**
 * One unread notification → one signal. `repeatCount` is how many rows it
 * stands for (see {@link foldNotifications}); `count` says the same thing,
 * because "how many underlying things" is exactly the folded rows.
 */
export function signalFromNotification(
  row: NotificationSignalInput,
  now: Date = new Date(),
  repeatCount = 1,
  container?: NotificationContainer
): Signal {
  // A notification ABOUT a session the viewer can read joins that session's
  // block, like every other row the session owes — so a session never shows
  // as its card AND a loose notification row (needs-you duplicate cause 1).
  const sessionId = container?.sessionId ?? null;
  const { target, link, action } = notificationDoor(row, sessionId);
  const signal: Signal = {
    id: `notification:${row.id}`,
    kind: "notification",
    title: row.title,
    count: repeatCount,
    occurredAt: row.createdAt,
    target,
    category: row.category,
    ...(row.type ? { notificationType: row.type } : {}),
    ...(link ? { link } : {}),
    ...(sessionId && container?.sessionTitle
      ? { sessionTitle: container.sessionTitle }
      : {}),
    ...(sessionId && container?.projectId
      ? { sessionProjectId: container.projectId }
      : {}),
    ...(sessionId ? sessionSource(sessionId, container?.sessionTitle) : {}),
    groupKey: sessionId ? sessionGroupKey(sessionId) : null,
    ageBucket: ageBucketOf(row.createdAt, now),
    repeatCount,
  };
  return built(signal, action);
}

/**
 * Fold unread notifications per `(type, target)`: the same news about the
 * same object, raised N times, is ONE row carrying the NEWEST instance and
 * `repeatCount: N`. Pure; the list and the count both fold through here, so a
 * folded row counts once in the badge exactly as it lists once.
 *
 * A row with no `sourceId` folds on `(type, sourceType, title)` instead: the
 * registry evaluated the title from the row's data, so two targetless rows of
 * one type with the SAME rendered title say the same thing (needs-you
 * duplicate cause 2 — "Weekly digest ready" raised five times was five
 * rows). Two targetless rows whose titles differ stay apart: different news.
 *
 * Every `"session-pointer"` row of ONE session folds into one row, whatever
 * its type: each points at the same live need (the session's open question,
 * once no owed slot absorbs it), so the session counts once, as the registry
 * role promises. Folded per type, a session with an open question also showed
 * a "Needs your call" row about a criterion already graded.
 */
export function foldNotifications(
  rows: readonly NotificationSignalInput[]
): Array<{ row: NotificationSignalInput; repeatCount: number }> {
  const folds = new Map<
    string,
    { row: NotificationSignalInput; repeatCount: number }
  >();
  for (const r of rows) {
    // A session's pointer rows fold on the session, whatever their type. A
    // type whose registry `foldBy` is "groupKey" folds on the producer's
    // collapse key: one agent failing on nine runs is ONE row ×9.
    const key =
      r.sourceId && needsYouRole(r.type) === "session-pointer"
        ? `pointer\u0000${r.sourceType}\u0000${r.sourceId}`
        : r.groupKey && needsYouFoldBy(r.type) === "groupKey"
          ? `group\u0000${r.type}\u0000${r.groupKey}`
          : r.sourceId
            ? `${r.type ?? ""}\u0000${r.sourceType}\u0000${r.sourceId}`
            : `untargeted\u0000${r.type ?? ""}\u0000${r.sourceType}\u0000${r.title}`;
    const seen = folds.get(key);
    if (!seen) folds.set(key, { row: r, repeatCount: 1 });
    else {
      seen.repeatCount += 1;
      if (standsForFold(r, seen.row)) seen.row = r;
    }
  }
  return [...folds.values()];
}

/**
 * A session's pointer row SAYS the question it stands for (plan 25a50ba4 L2,
 * finding 49e4efca): a pointer row still counting means its session has an
 * open room question and no owed slot, so the row's title is that question's
 * words (`openQuestionsOfSessions`), never "Needs you: <session title>". The
 * session stays the row's source and door. Only on a row whose session the
 * reader can read (its container names it); any other row is returned as is.
 * Pure.
 */
export function withOpenQuestion(
  signal: Signal,
  row: NotificationSignalInput,
  container: NotificationContainer | undefined,
  questions: ReadonlyMap<string, { text: string }> | undefined
): Signal {
  const sessionId = container?.sessionId;
  if (!sessionId || row.sourceId !== sessionId) return signal;
  if (needsYouRole(row.type) !== "session-pointer") return signal;
  const text = questions?.get(sessionId)?.text?.trim();
  return text ? { ...signal, title: text } : signal;
}

/** The pointer type that names the session's need itself ("Needs you: …"). */
const SESSION_NEEDS_YOU_TYPE = "session.needs_you";

/**
 * Whether `r` replaces `current` as the row a fold shows: the newest, except
 * that a session's own `session.needs_you` row stands for its pointer fold.
 * A pointer row still counting means the session has an open question and no
 * owed slot, so a narrower pointer ("Needs your call: … mark it pass or fail")
 * names a slot that is already met; the session's row names the live need.
 */
function standsForFold(
  r: NotificationSignalInput,
  current: NotificationSignalInput
): boolean {
  const lead = (x: NotificationSignalInput) =>
    x.type === SESSION_NEEDS_YOU_TYPE ? 1 : 0;
  if (lead(r) !== lead(current)) return lead(r) > lead(current);
  return r.createdAt.getTime() > current.createdAt.getTime();
}

/**
 * The minimum an owed slot must expose to become a signal. A DB-free mirror of
 * the fields `listOwedSlots` (`focus-sessions/owed-outputs.ts`) already
 * projects — nothing is re-derived here.
 */
export interface OwedSlotSignalInput {
  sessionId: string;
  /** `OwedSlot.blocksOpenPr`: the session holds an open PR. */
  blocksOpenPr?: true;
  /** The DECLARED label. It is the title, verbatim — see below. */
  label: string;
  /** `OwedSlot.slotKey`: what the row is identified by. */
  slotKey?: string;
  /** ISO-8601, written by the block door. The ordering key. */
  owedSince: string;
  /**
   * The three disclosure fields, carried from `listOwedSlots` straight through.
   * Optional here because a slot blocked before these existed has none — and an
   * absent reason must render as "no reason recorded", never as a guessed one.
   */
  blockedReason?: ExpectedOutput["blockedReason"];
  why?: string;
  claimedDone?: boolean;
  /** The owning session's declared goal, straight from `listOwedSlots`. */
  sessionGoal?: string | null;
  /** The owning session's display name, straight from `listOwedSlots`. */
  sessionTitle?: string | null;
  /** The owning session's project, straight from `listOwedSlots`. */
  projectId?: string | null;
  /**
   * The slot's own `ExpectedOutput.kind`, straight from `listOwedSlots`.
   * Optional here only because this input is a DB-free mirror; every real slot
   * carries one.
   */
  kind?: string;
  /**
   * The criterion key of a criterion slot, straight from `listOwedSlots`.
   * Optional for the same reason as `kind`, plus back-compat: an older slot
   * carries none.
   */
  criterionKey?: string;
  /** The slot's pointer, straight from `listOwedSlots`. */
  ref?: OutputRef;
  /** Where it was asked and that object's title: reader-floored by `listOwedSlots`. */
  anchor?: SlotAnchor;
  anchorTitle?: string;
  /** The slot's ask, straight from `listOwedSlots`. */
  ask?: SlotAsk;
  /** A relay awaiting the tap, straight from `listOwedSlots`. */
  pendingRelay?: SlotPendingRelay;
  /** Kept owed past its session, straight from `listOwedSlots`. */
  keptOwedAt?: string;
  /** The person's Later on it, straight from `listOwedSlots` (the class reads it). */
  laterUntil?: string;
  /** A param slot's param, straight from `listOwedSlots`. */
  paramName?: string;
  /** The stored ask version, straight from `listOwedSlots`. */
  askVersion?: number;
  /** The ask's cause, straight from `listOwedSlots`. */
  causeKey?: string;
  /**
   * How many asks this one card stands for, itself included, when others were
   * merged into it; straight from `listOwedSlots` (`needsYouLens`).
   */
  askCount?: number;
  /** Who asked and their name, straight from `listOwedSlots`. */
  askedBy?: string;
  askedByName?: string;
  /** What raised it when no agent did, straight from `listOwedSlots`. */
  askCause?: AskCause;
  /** The rule's class, straight from `listOwedSlots` (`needsYouLens`). */
  needsYouClass?: NeedsYouSlotClass;
  /** What the answer unblocks, straight from `listOwedSlots`. */
  unblocks?: string;
  /** The session's subject, straight from `listOwedSlots`. */
  subjectEntityId?: string | null;
  /** The thing it holds up, resolved by `listOwedSlots` (`blockedThing`). */
  blockedThing?: NeedsYouBlocks;
  /** The declared blocker's name and door, straight from `listOwedSlots`. */
  blockerKey?: string;
  clearedBy?: SlotClearedBy;
}

/**
 * FIELD CLASSIFICATION for {@link OwedSlot} — every field is either PROJECTED
 * onto the signal or DELIBERATELY WITHHELD, and the compile-time check below
 * enforces that a new field can land in neither silently. This projection has
 * already dropped a field twice without a build error to say so: the three
 * disclosure fields (be0abb7d) and `sessionGoal` (this change).
 *
 * PROJECTED — reaches the signal, one way or another:
 *   sessionId                       → `target.id` (via `SignalTarget`, not a
 *                                      same-named field)
 *   label                           → `title`, verbatim
 *   owedSince                       → `occurredAt`, via `owedInstant`
 *   sessionGoal                     → `sessionGoal` — the work this slot came
 *                                      from, the context that decides whether
 *                                      to act now
 *   sessionTitle                    → `sessionTitle` — the session's name, what
 *                                      a card folding several of its asks says
 *   projectId                       → `sessionProjectId` — that card's rail
 *                                      colour (the session's scope, named so)
 *   blockedReason, why, claimedDone → carried straight through (be0abb7d)
 *   kind                            → `slotKind` (renamed: `Signal.kind` is
 *                                      the union discriminator). A criterion
 *                                      slot takes a different VERB from an
 *                                      ordinary deliverable, and a tray that
 *                                      cannot tell them apart offers attest on
 *                                      a grade — marking it done while the
 *                                      criterion stays failing.
 *   criterionKey                    → `criterionKey` — WHICH criterion that
 *                                      grade verb applies to, so a tray can
 *                                      open the scorecard ON it. A key, never
 *                                      the prose label, so no surface
 *                                      re-derives this file's label format.
 *   ref                             → `slotRef` (renamed: `target` is the
 *                                      signal's own door, the session) — so a
 *                                      tray row opens the thing the blocker
 *                                      is about without re-reading the session.
 *   anchor, anchorTitle             → `slotAnchor`, `slotAnchorTitle` — the
 *                                      document (or entity) and passage the
 *                                      question was asked on, already floored
 *                                      on the reader by the owed read.
 *   ask                             → `ask` — HOW to answer, so a tray can
 *                                      quick-answer a confirm / choose in place.
 *   pendingRelay                    → `pendingRelay` — a relayed answer
 *                                      awaiting the tap: the row's Confirm.
 *   keptOwedAt                      → `keptOwedAt` — kept past its session:
 *                                      the card's fate reads it.
 *   laterUntil                      → `laterUntil` — the person's Later: its
 *                                      class reads it, and a returned ask
 *                                      (past) wears a "Back" mark (D3).
 *   paramName                       → `paramName` — the param a param slot
 *                                      asks for; the card adapter reads it.
 *   askVersion                      → `askVersion` — the version the person
 *                                      is shown; their answer sends it back
 *   causeKey                        → `causeKey` — one cause, one thing
 *   askCount                        → `count` — the asks merged into this
 *                                      card, itself included
 *   askedBy, askedByName            → `by` — the asker as a named mark, only
 *                                      when the pod can name it
 *   askCause                        → `askCause` — what raised it when no
 *                                      agent did, the card's door
 *   blocksOpenPr                    → `blocksOpenPr` — the ask blocks an open
 *                                      PR: ordered first, never aged out
 *   subjectEntityId                 → `subjectEntityId` — the thing the
 *                                      session is about, so a card is placed
 *                                      on its thing (plan e7f753db §9). It
 *                                      was withheld while the session was the
 *                                      only door; an id the reader's own
 *                                      session already carries.
 *   blockedThing                    → `blocks` — the thing the ask holds up,
 *                                      its status now and after (plan §9),
 *                                      named under the reader's entity floor
 *   blockerKey, clearedBy           → carried straight through: the card
 *                                      says what clears it
 *
 * DELIBERATELY WITHHELD — a real field, not surfaced today, and here is why:
 *   sessionStatus  → no `owed-slot` surface renders a session-lifecycle chip;
 *                     `occurredAt`/age already answers "is this stale". Add it
 *                     if a surface ever needs to tell "still-open session" from
 *                     "obligation survived its session" apart — not before.
 *   workspaceId    → no `Signal` kind carries a space; nothing renders one.
 *                     (`projectId` was withheld here too until the one-list
 *                     card needed its rail colour — it travels as
 *                     `sessionProjectId`, the SESSION's scope, guarded.)
 *   icon           → would let a tray render a per-slot icon, but every
 *                     `Signal` renderer today draws its icon from `category`,
 *                     never from a kind string — undrawn context, not a hole.
 *                     (`kind` was withheld under this same reasoning until it
 *                     turned out to decide the VERB, not the icon.)
 *   blocks         → the blocker as declared; the card reads it RESOLVED,
 *                     as `blockedThing` (above): an id the reader may not
 *                     read must not reach it unnamed-but-present.
 */
const _PROJECTED_OWED_SLOT_FIELDS = [
  "sessionId",
  "label",
  "slotKey",
  "owedSince",
  "sessionGoal",
  "sessionTitle",
  "projectId",
  "blockedReason",
  "why",
  "claimedDone",
  "kind",
  "criterionKey",
  "ref",
  "anchor",
  "anchorTitle",
  "ask",
  "pendingRelay",
  "askedBy",
  "askedByName",
  "askCause",
  "needsYouClass",
  "unblocks",
  "keptOwedAt",
  "paramName",
  "askVersion",
  "causeKey",
  "askCount",
  "blocksOpenPr",
  // Read by the slot's class (`owedSlotClassOf`) AND carried: a returned ask
  // (the time is past) wears a "Back" mark on the phone (founder D3).
  "laterUntil",
  "subjectEntityId",
  "blockedThing",
  "blockerKey",
  "clearedBy",
] as const satisfies ReadonlyArray<keyof OwedSlot>;

const _WITHHELD_OWED_SLOT_FIELDS = [
  "sessionStatus",
  "workspaceId",
  "icon",
  "blocks",
] as const satisfies ReadonlyArray<keyof OwedSlot>;

/**
 * COMPILE-TIME coverage floor, the same shape as `update-session.ts`'s
 * `_ServerOwnedCoversEveryField`. A new `OwedSlot` field that is in neither
 * list above makes this alias resolve to `never` and stops the build — the
 * omission becomes a typecheck error instead of a silent, permanent drop.
 */
type _OwedSlotFieldsClassified =
  Exclude<
    keyof OwedSlot,
    (typeof _PROJECTED_OWED_SLOT_FIELDS)[number]
  > extends (typeof _WITHHELD_OWED_SLOT_FIELDS)[number]
    ? true
    : never;
const _owedSlotFieldsClassified: _OwedSlotFieldsClassified = true;
void _owedSlotFieldsClassified;

/**
 * The sentinel `projectOwedSlots` writes for a slot whose `owedSince` predates
 * the invariant: it must sort as the OLDEST thing there is, not as "now".
 * `new Date("0000-00-00")` is an Invalid Date whose `getTime()` is NaN, and NaN
 * silently loses every comparison in a sort — so the string sentinel is mapped
 * to the epoch rather than parsed.
 */
function owedInstant(owedSince: string): Date {
  const parsed = new Date(owedSince);
  return Number.isNaN(parsed.getTime()) ? new Date(0) : parsed;
}

/**
 * FIELD CLASSIFICATION for the DRAFT row — the same compile-time floor as the
 * owed-slot projection above, because the draft row is built from the SAME
 * `OwedSlot` rows (`listDraftAskSlots`), folded per session.
 *
 * PROJECTED:
 *   sessionId   → `target.id` and the fold key (one row per draft)
 *   sessionGoal → the work named in `title`, and `sessionGoal`
 *   sessionTitle, projectId → `sessionTitle` / `sessionProjectId`, as on the
 *                 owed-slot row (the draft is ONE session)
 *   owedSince   → `occurredAt` = the draft's NEWEST ask — its last activity,
 *                 the key the one newest-first order sorts on
 *   label       → counted (`count` = asks on the draft); each label is the
 *                 fold's unit, never shown on the row
 *
 * WITHHELD — the per-ask disclosure belongs to the ask's OWN row, which the
 * person sees the moment the draft is accepted (answering one accepts it):
 *   kind, icon, blockedReason, why, claimedDone, criterionKey, ref, ask,
 *   pendingRelay, askedBy, askedByName, askCause, keptOwedAt, paramName,
 *   askVersion, causeKey, askCount →
 *     one row stands for N asks, and any single ask's reason/pointer/answer
 *     region on it would misdescribe the other N-1. The row is a door to the
 *     session, where every ask renders in full.
 *   sessionStatus, workspaceId → withheld for the reasons the owed-slot
 *     classification gives.
 */
const _PROJECTED_DRAFT_ASK_FIELDS = [
  "sessionId",
  "sessionGoal",
  "sessionTitle",
  "projectId",
  "owedSince",
  "label",
] as const satisfies ReadonlyArray<keyof OwedSlot>;

const _WITHHELD_DRAFT_ASK_FIELDS = [
  "slotKey",
  "kind",
  "icon",
  "blockedReason",
  "why",
  "claimedDone",
  "criterionKey",
  "ref",
  "anchor",
  "anchorTitle",
  "ask",
  "pendingRelay",
  "askedBy",
  "askedByName",
  "askCause",
  "needsYouClass",
  "unblocks",
  "keptOwedAt",
  "paramName",
  "askVersion",
  "causeKey",
  "askCount",
  "sessionStatus",
  "workspaceId",
  "subjectEntityId",
  // A draft has no PR yet: its asks block nothing (`blocksOpenPr` is read only
  // on started sessions' owed slots).
  "blocksOpenPr",
  // The person's Later is read by a started session's slot class only
  // (`owedSlotClassOf`): a draft's ask reaches no class to fold it.
  "laterUntil",
  // The thing each ask holds up belongs to the ask's own row, like its why:
  // one draft row stands for N asks.
  "blocks",
  "blockedThing",
  "blockerKey",
  "clearedBy",
] as const satisfies ReadonlyArray<keyof OwedSlot>;

type _DraftAskFieldsClassified =
  Exclude<
    keyof OwedSlot,
    (typeof _PROJECTED_DRAFT_ASK_FIELDS)[number]
  > extends (typeof _WITHHELD_DRAFT_ASK_FIELDS)[number]
    ? true
    : never;
const _draftAskFieldsClassified: _DraftAskFieldsClassified = true;
void _draftAskFieldsClassified;

/** The draft half of the union: owed slots on pending drafts + who started each. */
export interface DraftAsksInput {
  /** Owed slots on undecided drafts (`listDraftAskSlots`), any order. */
  slots: OwedSlotSignalInput[];
  /** sessionId → the starting agent's display name, when the pod knows it. */
  starterNames: ReadonlyMap<string, string>;
}

/**
 * Pending drafts → one signal per draft that owes the person something: the
 * DRAFT, to accept or reject. A draft with no owed slot never appears: it has
 * no row in `slots` to fold.
 *
 * `count` is 1 — the row stands for one draft. It used to be the number of
 * asks; since the founder decision of 2026-10-22 those asks are Needs-you rows
 * of their own (`listNeedsYouOwed`, `needsYouLens`), and counting them here
 * too would put one number in two places. `id` keys on the session, so a
 * draft stays one row as asks come and go.
 */
export function signalsFromDraftAsks(
  input: DraftAsksInput,
  now: Date = new Date()
): Signal[] {
  const bySession = new Map<string, OwedSlotSignalInput[]>();
  for (const slot of input.slots) {
    const list = bySession.get(slot.sessionId);
    if (list) list.push(slot);
    else bySession.set(slot.sessionId, [slot]);
  }
  return [...bySession].map(([sessionId, slots]) => {
    const newest = slots
      .map((s) => owedInstant(s.owedSince))
      .reduce((a, b) => (b.getTime() > a.getTime() ? b : a));
    const goal = slots.find((s) => s.sessionGoal)?.sessionGoal ?? null;
    const name = slots.find((s) => s.sessionTitle)?.sessionTitle ?? null;
    const projectId = slots.find((s) => s.projectId)?.projectId ?? null;
    const signal: Signal = {
      id: `draft:${sessionId}`,
      kind: "draft-asks" as const,
      waitKind: waitKindOf({ kind: "owed_slot" }),
      title: ASK_COPY.draftStarted(
        input.starterNames.get(sessionId) ?? null,
        goal ?? "a session"
      ),
      count: 1,
      occurredAt: newest,
      target: { kind: "session", id: sessionId },
      // Agent-originated, like the owed slots it folds.
      category: "ai",
      ...(goal ? { sessionGoal: goal } : {}),
      ...(name ? { sessionTitle: name } : {}),
      ...(projectId ? { sessionProjectId: projectId } : {}),
      ...sessionSource(sessionId, name),
      groupKey: sessionGroupKey(sessionId),
      ageBucket: ageBucketOf(newest, now),
      repeatCount: 1,
    };
    return built(
      signal,
      doorTo("session:review", resolveActionLabel("review"))
    );
  });
}

/**
 * THE class of one owed slot — the one derivation the list and the count
 * read. The rule's class when the read stamped it (`listNeedsYouOwed`
 * classifies); else the older reading: Review later while the person set it
 * aside (`isSetAside`) or past 7 days
 * (`isAskReviewLater`), the headline otherwise.
 */
export function owedSlotClassOf(
  row: Pick<
    OwedSlotSignalInput,
    "needsYouClass" | "owedSince" | "blocksOpenPr" | "laterUntil"
  >,
  now: Date = new Date()
): NeedsYouSlotClass {
  if (row.needsYouClass) return row.needsYouClass;
  // The person's own Later wins until its time, as in the rule.
  if (isSetAside(row.laterUntil, now)) return "review_later";
  // An ask that blocks an open PR is never aged out, classified or not.
  if (row.blocksOpenPr) return "needs_you";
  return isAskReviewLater(row, now) ? "review_later" : "needs_you";
}

/**
 * One owed slot → one signal.
 *
 * ONE ROW PER SLOT, never a cluster: a session owing three deliverables owes
 * three separately actionable things, and collapsing them would hide two behind
 * a count nobody can act on. `count: 1` says exactly that; only asks MERGED
 * into this one (one cause, one card) raise it (`askCount`).
 *
 * The ID keys on {@link normalizeExpectedLabel} — the SAME casefold every slot
 * door matches on — so the id a surface round-trips into `attestOutput` can
 * never name a slot the matcher cannot find.
 *
 * TITLE IS THE LABEL, VERBATIM. It is the human string the agent declared, the
 * same way a notification's title is the column the registry already evaluated.
 * It is not a domain token, so it must not be run through the vocabulary — and
 * it must certainly not be `charAt(0).toUpperCase()`'d at this call site.
 */
export function signalFromOwedSlot(
  row: OwedSlotSignalInput,
  now: Date = new Date()
): Signal {
  const occurredAt = owedInstant(row.owedSince);
  const slotClass = owedSlotClassOf(row, now);
  // The read computes it over the whole slot (an `act` cause needs its
  // `subjectKey`); a row built without it still names a connection's.
  const causeKey = row.causeKey ?? askCauseKeyOf(row);
  const signal: Signal = {
    // The key, not the label: two asks may share a label, and are two rows.
    id: `slot:${row.sessionId}:${row.slotKey ?? normalizeExpectedLabel(row.label) ?? ""}`,
    kind: "owed-slot",
    waitKind: waitKindOf({
      kind: "owed_slot",
      blockedReason: row.blockedReason ?? null,
    }),
    title: row.label,
    count: row.askCount ?? 1,
    occurredAt,
    target: { kind: "session", id: row.sessionId },
    // Agent-originated work, so `ai` — the same category the registry gives
    // agent completions. Deliberately NOT `governance`: that category means a
    // pending permission DECISION, and an owed slot is an obligation, not a
    // decision. Miscategorising it would let a governance-only filter show a
    // number the governance queue cannot explain.
    category: "ai",
    // The three-layer disclosure a surface renders (chip, why-prose, the
    // agent's claim), plus the session goal that names the work this slot
    // came from, is carried HERE rather than re-fetched — see the field docs
    // on `Signal`. Spread-free and explicit so an added `OwedSlot` field is a
    // deliberate choice to project, never an accident — see the classification
    // above `OwedSlotSignalInput` for every field's disposition.
    ...(row.blockedReason ? { blockedReason: row.blockedReason } : {}),
    ...(row.why ? { why: row.why } : {}),
    ...(row.claimedDone !== undefined ? { claimedDone: row.claimedDone } : {}),
    ...(row.sessionGoal ? { sessionGoal: row.sessionGoal } : {}),
    ...(row.sessionTitle ? { sessionTitle: row.sessionTitle } : {}),
    ...(row.projectId ? { sessionProjectId: row.projectId } : {}),
    ...(row.kind ? { slotKind: row.kind } : {}),
    ...(row.criterionKey ? { criterionKey: row.criterionKey } : {}),
    ...(row.ref ? { slotRef: row.ref } : {}),
    ...(row.anchor ? { slotAnchor: row.anchor } : {}),
    ...(row.anchorTitle ? { slotAnchorTitle: row.anchorTitle } : {}),
    ...(row.ask ? { ask: row.ask } : {}),
    ...(row.pendingRelay ? { pendingRelay: row.pendingRelay } : {}),
    ...(row.keptOwedAt ? { keptOwedAt: row.keptOwedAt } : {}),
    ...(row.laterUntil ? { laterUntil: row.laterUntil } : {}),
    ...(row.paramName ? { paramName: row.paramName } : {}),
    ...(row.askVersion !== undefined ? { askVersion: row.askVersion } : {}),
    ...(causeKey ? { causeKey } : {}),
    ...(row.askedBy && row.askedByName
      ? {
          by: {
            kind: "agent" as const,
            id: row.askedBy,
            label: row.askedByName,
          },
        }
      : {}),
    ...(row.askCause ? { askCause: row.askCause } : {}),
    ...(row.unblocks ? { unblocks: row.unblocks } : {}),
    ...(row.subjectEntityId ? { subjectEntityId: row.subjectEntityId } : {}),
    ...(row.blockedThing ? { blocks: row.blockedThing } : {}),
    ...(row.blockerKey ? { blockerKey: row.blockerKey } : {}),
    ...(row.clearedBy ? { clearedBy: row.clearedBy } : {}),
    ...sessionSource(row.sessionId, row.sessionTitle),
    groupKey: sessionGroupKey(row.sessionId),
    // Review later wins over Older, like a cluster's: a client that predates
    // the flag still folds it under Older (owed > 7 days is older too). It
    // keeps its session key: a session is never split, so the slot folds with
    // its session's freshest row (`needsYouRows`).
    ageBucket: ageBucketOf(occurredAt, now),
    ...outOfHeadline(slotClass, !!row.needsYouClass),
    // The one derivation (`needsYouPriority`): the class this row lands in,
    // plus the two facts its ask carries.
    priority: needsYouPriority(
      {
        needsYouClass: slotClass,
        urgency: row.ask?.urgency,
        answerBy: row.ask?.answerBy,
      },
      now
    ),
    ...(row.blocksOpenPr ? { blocksOpenPr: true as const } : {}),
    repeatCount: 1,
  };
  return built(signal, owedSlotAction(signal, now));
}

/**
 * The two stamps a classified row carries: its class (only when the read
 * classified it), and `reviewLater` whenever it is out of the headline.
 */
function outOfHeadline(
  cls: NeedsYouClass,
  stamped: boolean
): { reviewLater?: true; needsYouClass?: NeedsYouClass } {
  return {
    ...(cls !== "needs_you" ? { reviewLater: true as const } : {}),
    ...(stamped ? { needsYouClass: cls } : {}),
  };
}

/**
 * What the union knows about each session's LIVE need. A `"session-pointer"`
 * notification (registry `needsYou`) is decided from this, never from the
 * notification row itself.
 */
export interface SessionLiveNeeds {
  /**
   * Sessions known to hold at least one owed slot: the scanned owed page's
   * sessions, PLUS the pointer sessions measured directly
   * (`sessionsWithOwedSlot`, uncapped) — so a pointer whose session's slots
   * fell past the owed page's cap still folds (needs-you duplicate cause 3).
   */
  owedSessionIds: ReadonlySet<string>;
  /**
   * Sessions whose room holds an agent question nobody has answered yet
   * (`sessionsWithOpenQuestion`). `undefined` means NOT MEASURED, which is a
   * different fact from "no open question": an unmeasured pointer row keeps
   * counting, so a caller that forgets this read over-reports a stale row
   * rather than hiding a live question.
   */
  openQuestionSessionIds?: ReadonlySet<string>;
}

/** One session awaiting the person's review/close (`listSessionsAwaitingReview`). */
export interface ReviewSessionSignalInput {
  id: string;
  title: string | null;
  goal: string | null;
  updatedAt: Date;
  /** The session's project — its rail colour and its provenance door. */
  projectId?: string | null;
}

/**
 * One review session → one signal. The title is the session's own title (the
 * ONE derivation, `resolveSessionTitle`), never composed here; the row is a
 * door to the session, grouped with anything else that session owes.
 */
export function signalFromReviewSession(
  row: ReviewSessionSignalInput,
  now: Date = new Date()
): Signal {
  const title = resolveSessionTitle(row);
  return built(
    {
      id: `review:${row.id}`,
      kind: "session-review",
      // A person grades it: the judgement a try-it is.
      waitKind: "try_it",
      title,
      count: 1,
      occurredAt: row.updatedAt,
      target: { kind: "session", id: row.id },
      category: "ai",
      ...(row.goal ? { sessionGoal: row.goal } : {}),
      ...(title ? { sessionTitle: title } : {}),
      ...(row.projectId ? { sessionProjectId: row.projectId } : {}),
      groupKey: sessionGroupKey(row.id),
      ageBucket: ageBucketOf(row.updatedAt, now),
      repeatCount: 1,
    },
    doorTo("session:review", resolveActionLabel("review"))
  );
}

/**
 * One session waiting for the person at the terminal
 * (`listSessionsWaitingForPermission`), handed to an agent nobody runs
 * (`listSessionsNobodyRuns`, then `runnerState: null` and `notRunning`), or
 * whose dependency was dropped (`listSessionsWithDroppedDependency`, then
 * `runnerState: null` and `droppedDependency`).
 */
export interface PermissionSessionSignalInput {
  id: string;
  title: string | null;
  goal: string | null;
  /** Its most urgent live runner word: `needs_permission` or `needs_answer`; `null` = nobody runs its agent. */
  runnerState: LiveRunnerState | null;
  /**
   * Nobody runs the agent it was handed to (0497): that agent, and the held
   * cannot-run code its newest run carries (0557, `cannotRunOfLastRun`).
   */
  notRunning?: {
    agentUserId: string;
    agentName: string | null;
    /** A held code of `CANNOT_RUN_REASONS`; read back through `heldCannotRunCode`. */
    cannotRun?: string;
    /** The fix of its newest open block that has one (`readOpenBlocks`). */
    blockFix?: { door: NeedsYouDoor; label: string; ref?: string };
    /** The plain sentence of its newest open block (`blockLine`). */
    blockWhy?: string;
    /** The last line an agent wrote in its room, when nothing else says why. */
    lastLine?: { from: string; text: string };
  };
  /**
   * That agent's run FINISHED since it was handed (`finishedSinceHanded`):
   * nobody runs it because the work is done. The row reads ready to review,
   * never "Agent not running" (plan 25a50ba4 L2, finding 78c71db2).
   */
  finished?: { agentUserId: string; agentName: string | null };
  /**
   * A dependency it waits on was DROPPED: that PR was closed without merging
   * (`listSessionsWithDroppedDependency`); the person re-plans.
   */
  droppedDependency?: { kind: string; id: string; releaseOn: string };
  /** When its longest-waiting live runner began to wait (a dropped dependency: when its PR closed). */
  since: Date;
  projectId?: string | null;
  /** The session's space (the per-space split reads it). */
  workspaceId?: string | null;
}

/**
 * One session waiting on the person at the terminal → one signal (decision
 * D-R1). Its title is the session's own (`resolveSessionTitle`); its words,
 * the runner state's (`resolveRunnerStateLabel`: "Waiting for your
 * permission" / "Waiting for your answer"); its wait kind, the runner word's
 * (`RUNNER_STATE_WAIT_KIND`); a door to the session, grouped with anything else
 * the session owes. In the headline always: only the person can answer the
 * dialog, and the agent stands still until they do.
 *
 * Why an agent is not running, the most specific first: its open block's
 * sentence, the held cannot-run code's, the agent's last room line, else
 * "Agent not running".
 */
export function signalFromPermissionSession(
  row: PermissionSessionSignalInput,
  now: Date = new Date()
): Signal {
  const title = resolveSessionTitle(row);
  // A finished run is a result to look at: the judgement a session review
  // waits on (`try_it`), in the status words "Ready to review".
  const finished = !row.runnerState && !!row.finished;
  // A dropped dependency is the person's call: re-plan (`decide`).
  const dropped = row.runnerState ? undefined : row.droppedDependency;
  // Why its agent's run cannot run (0557): a HELD code only, with its door.
  const held =
    !row.runnerState && !dropped && !finished
      ? heldCannotRunCode(row.notRunning?.cannotRun)
      : null;
  const door = held ? cannotRunDoor(held) : null;
  const cannotRun = held && door ? { code: held, door } : null;
  // A terminal wait is answered in the session; a dropped dependency has the
  // session's next move `blocker_dropped` (re-plan, on the session). A
  // finished run carries no next move here: a status. Else nobody runs it.
  const action = row.runnerState
    ? doorTo("session:open", resolveActionLabel("open"))
    : dropped
      ? doorTo("session:open", "Re-plan")
      : finished
        ? null
        : notRunningAction(held, row.notRunning?.blockFix);
  const signal: Signal = {
    id: `permission:${row.id}`,
    kind: "session-permission",
    waitKind: row.runnerState
      ? RUNNER_STATE_WAIT_KIND[row.runnerState]
      : dropped
        ? "decide"
        : finished
          ? "try_it"
          : "agent_not_running",
    title,
    count: 1,
    occurredAt: row.since,
    target: { kind: "session", id: row.id },
    category: "ai",
    why: row.runnerState
      ? resolveRunnerStateLabel(row.runnerState)
      : dropped
        ? `${releaseOnWords(dropped.releaseOn, true)}; re-plan`
        : finished
          ? resolveStatusLabel("review_ready")
          : notRunningWhy(row.notRunning, held),
    needsYouClass: "needs_you",
    ...(row.notRunning
      ? {
          notRunningAgent: {
            agentUserId: row.notRunning.agentUserId,
            name: row.notRunning.agentName,
            ...(cannotRun ? { cannotRun } : {}),
          },
        }
      : {}),
    ...(row.goal ? { sessionGoal: row.goal } : {}),
    ...(title ? { sessionTitle: title } : {}),
    ...(row.projectId ? { sessionProjectId: row.projectId } : {}),
    groupKey: sessionGroupKey(row.id),
    ageBucket: ageBucketOf(row.since, now),
    repeatCount: 1,
  };
  return built(signal, action);
}

/** One unfinished capture, as `listUnfinishedCaptures` reads it. */
export interface UnfinishedCaptureSignalInput {
  sessionId: string;
  title: string | null;
  goal: string | null;
  updatedAt: Date;
  projectId?: string | null;
  status: "needs_answer" | "suggested";
}

/**
 * The capture rows that are not already another row about the SAME session:
 * a session that owes a slot or awaits review is already drawn, and opening it
 * reaches the same room. ONE rule, read by the list AND the count.
 */
export function liveCaptureRows(args: {
  unfinishedCaptures?: readonly UnfinishedCaptureSignalInput[];
  owedSlots: readonly OwedSlotSignalInput[];
  reviewSessions?: readonly { id: string }[];
}): UnfinishedCaptureSignalInput[] {
  const drawn = owedSessionIdsOf(args.owedSlots);
  for (const r of args.reviewSessions ?? []) drawn.add(r.id);
  return (args.unfinishedCaptures ?? []).filter((c) => !drawn.has(c.sessionId));
}

/** One unfinished capture → one row whose door is the capture thread. */
export function signalFromUnfinishedCapture(
  row: UnfinishedCaptureSignalInput,
  now: Date = new Date()
): Signal {
  const title = resolveSessionTitle(row);
  return built(
    {
      id: `capture:${row.sessionId}`,
      kind: "capture",
      title,
      count: 1,
      occurredAt: row.updatedAt,
      target: { kind: "session", id: row.sessionId, view: "room" },
      category: "ai",
      captureStatus: row.status,
      ...(title ? { sessionTitle: title } : {}),
      ...(row.projectId ? { sessionProjectId: row.projectId } : {}),
      groupKey: sessionGroupKey(row.sessionId),
      ageBucket: ageBucketOf(row.updatedAt, now),
      repeatCount: 1,
    },
    doorTo("session:open", resolveActionLabel("open"))
  );
}

/** A pending trusted issuer, as `listPendingIssuers` reads it. */
export interface PendingIssuerSignalInput {
  id: string;
  displayName: string;
  issuerUrl: string;
  createdAt: Date;
}

/** An app connection request waiting on an owner, as `listPendingAppRequests` reads it. */
export interface PendingAppRequestSignalInput {
  id: string;
  displayName: string;
  requestedOrigin: string;
  createdAt: Date;
  /** The handoff lease: past it the request is expired, never decidable. */
  expiresAt: Date;
}

/** A key request waiting on its person, as `listPendingKeyRequests` reads it. */
export interface PendingKeyRequestSignalInput {
  id: string;
  /** The key's name as asked ("Dev loop poster"). */
  requestedName: string;
  /** Who asks: the computer's (or the person's own key's) user name. */
  requesterName: string | null;
  createdAt: Date;
  /** Past it the request is expired, never decidable (24 h after filing). */
  expiresAt: Date;
}

/**
 * An open request to widen an EXISTING key (Access P3), as
 * `listOpenAccessRequestRows` reads it: for the key's owner, or every one for
 * a pod admin.
 */
export interface OpenAccessWidenSignalInput {
  id: string;
  /** The key it widens ("Mac worker"). */
  keyName: string;
  /** Who was refused: the key's holder (the computer, the agent). */
  holderName: string | null;
  /** When it last changed (filed, or merged with a new refusal). */
  updatedAt: Date;
  /** The grant-grammar permissions it asks (`capability.run`); absent = unread. */
  permissions?: readonly string[];
  /**
   * What the refusal blocked, in the person's words: the title of the work
   * (run) it was refused in, newest first; null = no session on file.
   */
  blocked?: string | null;
}

/**
 * One of the person's tools whose connections ALL need a sign-in again, as
 * `listBrokenConnections` reads it (`broken-connections.ts`).
 */
export interface BrokenConnectionSignalInput {
  /** The capability (tool) id — the row's door. */
  capabilityId: string;
  /** The tool's name ("Gmail"); the connection's own label when unnamed. */
  name: string;
  /** When it broke: the newest auth failure, else the connection's last change. */
  brokenAt: Date;
}

/**
 * An object whose next step only the person takes, derived from its state:
 * what a recent approval landed, as `listLandedNeedsPerson` reads it
 * (`landed-needs.ts`), or an agent's decision still `proposed`, as
 * `listProposedDecisionsPerson` reads it (`proposed-decisions.ts`).
 */
export interface LandedNeedSignalInput {
  kind: "automation" | "playbook" | "decision";
  id: string;
  /** The object's own name; "" when it has none. */
  name: string;
  /**
   * Its next step: turn it on, or enable what it uses (`objectNextOf`); a
   * proposed decision is decided (accepted or rejected) on itself.
   */
  action: "turn_on" | "enable" | "decide";
  /** When the approval that landed it was applied; a decision's: when written. */
  landedAt: Date;
  /** A decision's: when its `answerBy` falls due. */
  dueAt?: Date;
  /** A decision's: an open session waits on it. */
  holdsLiveWork?: true;
  /** A decision's: what carries it out was seen (`decision-realised.ts`). */
  realised?: true;
}

/**
 * How near its due date a proposed decision comes back into the headline: the
 * decision sweep's own horizon.
 */
const DECISION_DUE_NEAR_MS = windowMs("decisionTimeoutHorizon");

/**
 * A proposed decision keeps a headline card of its own only when it is due
 * (past or near), holds up live work (plan 54c5b2d0 §5, option C), or is ready
 * to accept because what carries it out was seen. Pure.
 */
function decisionNeedsItsCard(row: LandedNeedSignalInput, now: Date): boolean {
  if (row.holdsLiveWork || row.realised) return true;
  return (
    !!row.dueAt && row.dueAt.getTime() - now.getTime() <= DECISION_DUE_NEAR_MS
  );
}

/**
 * Every other proposed decision, as ONE row out of the headline ("Changes to
 * review"): its door is the one-press set page, `/review?decisions=<target.id>`.
 * That page takes at most `REVIEW_SET_MAX_IDS`, so more decisions are more
 * rows, "(1/2)", newest first.
 */
function signalsFromDecisionsToReview(
  rows: readonly LandedNeedSignalInput[],
  now: Date
): Signal[] {
  const newest = [...rows].sort(
    (a, b) => b.landedAt.getTime() - a.landedAt.getTime()
  );
  const parts = Math.ceil(newest.length / REVIEW_SET_MAX_IDS);
  return Array.from({ length: parts }, (_, i) => {
    const set = newest.slice(
      i * REVIEW_SET_MAX_IDS,
      (i + 1) * REVIEW_SET_MAX_IDS
    );
    const occurredAt = set[0]!.landedAt;
    const part = parts > 1 ? ` (${i + 1}/${parts})` : "";
    return built(
      {
        id: `access:decisions:${i + 1}`,
        kind: "access-request",
        title: `${resolveNeedsYouItemCount("decision", set.length)} to review${part}`,
        count: set.length,
        occurredAt,
        target: {
          kind: DECISION_SET_TARGET_KIND,
          id: set.map((r) => r.id).join(","),
        },
        category: "governance",
        class: "access",
        lifetimeHours: null,
        access: { subject: "decision", name: "", from: "" },
        ...outOfHeadline("changes_to_review", true),
        priority: needsYouPriority({ needsYouClass: "changes_to_review" }, now),
        groupKey: null,
        ageBucket: ageBucketOf(occurredAt, now),
        repeatCount: 1,
      },
      doorTo("target:open", resolveActionLabel("review"))
    );
  });
}

/**
 * An AI the one-limit fold held on its old limit (its key reaches more than
 * that limit allowed; founder decision 5), as `listHeldAgents` reads it for
 * its owner or a pod admin.
 */
export interface HeldAgentSignalInput {
  agentUserId: string;
  /** The agent's name ("Claude Code"); "" when it has none. */
  name: string;
  /** When the fold held it. */
  heldSince: Date;
}

/** The access-request half of the union. Absent ⇒ none (not an admin, or a lens). */
export interface AccessRequestsInput {
  issuers: readonly PendingIssuerSignalInput[];
  applications: readonly PendingAppRequestSignalInput[];
  /** The viewer's own key requests (absent = none read). */
  keys?: readonly PendingKeyRequestSignalInput[];
  /** Open requests to widen a key the viewer decides (absent = none read). */
  widen?: readonly OpenAccessWidenSignalInput[];
  /** The viewer's own broken tool connections (absent = none read). */
  connections?: readonly BrokenConnectionSignalInput[];
  /** What the viewer's recent approvals landed that only they can take on (absent = none read). */
  landed?: readonly LandedNeedSignalInput[];
  /** AIs held on their old limit the viewer decides (absent = none read). */
  held?: readonly HeldAgentSignalInput[];
  /** Packages whose guides are off and wait for the viewer's switch (absent = none read). */
  guides?: readonly GuidesOffSignalInput[];
}

/** One package that brought guides which are off, as `listGuidesOff` reads it. */
export interface GuidesOffSignalInput {
  slug: string;
  name: string;
  at: Date;
  guides: ReadonlyArray<unknown>;
}

/**
 * The fields every access-request row shares. The title goes through the
 * vocabulary SSOT like a cluster's ("Connect "Acme CRM"") — what
 * approving it WILL do, imperative — and the class is `access` (who may act).
 */
function accessRequestSignal(args: {
  id: string;
  target: SignalTarget;
  access: NeedsYouAccessRequest;
  occurredAt: Date;
  lifetimeHours: number | null;
  now: Date;
  /** What approving it does (default `connect`; a key request CREATES a key). */
  action?: string;
  /** The card's own action, when the target and verb do not say it. */
  does?: NeedsYouAction;
}): Signal {
  const signal: Signal = {
    id: args.id,
    kind: "access-request",
    title: buildObjectActionTitle({
      action: args.action ?? "connect",
      // An outside app's name IS its identity: no noun in front of it
      // ('Connect "Acme CRM"', never 'Connect Connected app "Acme CRM"').
      objectKind:
        args.access.subject === "application" ? null : args.access.subject,
      objectName: args.access.name,
      mood: "imperative",
    }),
    count: 1,
    occurredAt: args.occurredAt,
    target: args.target,
    // A pending permission DECISION — exactly what `governance` means.
    category: "governance",
    class: "access",
    lifetimeHours: args.lifetimeHours,
    access: args.access,
    groupKey: null,
    ageBucket: ageBucketOf(args.occurredAt, args.now),
    repeatCount: 1,
  };
  return built(
    signal,
    args.does ?? accessAction(args.target.kind, args.action ?? "connect")
  );
}

/** A pending issuer → one row; it waits until someone decides (no lifetime). */
export function signalFromPendingIssuer(
  row: PendingIssuerSignalInput,
  now: Date = new Date()
): Signal {
  return accessRequestSignal({
    id: `access:issuer:${row.id}`,
    target: { kind: "issuer", id: row.id },
    access: { subject: "issuer", name: row.displayName, from: row.issuerUrl },
    occurredAt: row.createdAt,
    lifetimeHours: null,
    now,
  });
}

/**
 * An app's connection request → one row. Its door is the request (the
 * pod-admin review page is `/connection-requests/<id>`), never the app: no
 * app exists until it is approved. It stops being answerable at its lease,
 * stated as the lifetime from `occurredAt`, so a tray's countdown ends
 * exactly at `expiresAt`.
 */
export function signalFromAppRequest(
  row: PendingAppRequestSignalInput,
  now: Date = new Date()
): Signal {
  return accessRequestSignal({
    id: `access:application:${row.id}`,
    target: { kind: "connection-request", id: row.id },
    access: {
      subject: "application",
      name: row.displayName,
      from: row.requestedOrigin,
    },
    occurredAt: row.createdAt,
    lifetimeHours: Math.max(
      0,
      (row.expiresAt.getTime() - row.createdAt.getTime()) / 3_600_000
    ),
    now,
  });
}

/**
 * A key request → one row: "Create API key "Dev loop poster"", asked by the
 * computer named in `access.from`. Its door is the request's review page
 * (`/keys/requests/<id>`); it stops being answerable 24 h after filing, the
 * row's lifetime.
 */
export function signalFromKeyRequest(
  row: PendingKeyRequestSignalInput,
  now: Date = new Date()
): Signal {
  return accessRequestSignal({
    id: `access:key:${row.id}`,
    target: { kind: "key-request", id: row.id },
    access: {
      subject: "api_key",
      name: row.requestedName,
      from: row.requesterName?.trim() ?? "",
    },
    occurredAt: row.createdAt,
    lifetimeHours: Math.max(
      0,
      (row.expiresAt.getTime() - row.createdAt.getTime()) / 3_600_000
    ),
    now,
    action: "create",
  });
}

/**
 * An open request to widen an EXISTING key (Access P3) → one row: 'Widen
 * access for API key "Mac worker"', asked by the holder named in
 * `access.from`. Its door is the request's Review page
 * (`/access/requests/<id>`, `accessRequestConsoleTarget`); it waits until
 * someone decides it (no lifetime).
 */
export function signalFromAccessWiden(
  row: OpenAccessWidenSignalInput,
  now: Date = new Date()
): Signal {
  const signal = accessRequestSignal({
    id: `access:widen:${row.id}`,
    target: { kind: "access-request", id: row.id },
    access: {
      subject: "api_key",
      name: row.keyName,
      from: row.holderName?.trim() ?? "",
    },
    occurredAt: row.updatedAt,
    lifetimeHours: null,
    now,
    action: "widen_scopes",
  });
  // The ONE card for a missing permission (plan aad5dabc S1) says what was
  // blocked: 'For "<work>", API key "K" needs to run tools'.
  const needs = accessWidenTitle(row);
  if (!needs) return signal;
  const asks = [...new Set(row.permissions)];
  return {
    ...signal,
    title: needs,
    ...(asks.length <= ACCESS_WIDEN_TITLE_PERMISSIONS
      ? { access: { ...signal.access!, asks } }
      : {}),
  };
}

/** How many permissions the card names before "and N more". */
const ACCESS_WIDEN_TITLE_PERMISSIONS = 2;
/** The blocked work's title, clipped, on the card. */
const ACCESS_WIDEN_BLOCKED_MAX = 80;

/**
 * 'For "<blocked>", API key "<key>" needs: Run tools', or without the lead
 * when nothing blocked is on file (one message of the vocabulary door,
 * `resolveAccessWidenTitle`); null when the request's permissions were not
 * read (the "Widen access…" title stays). Each permission in its own
 * words (`permissionLabel`). Pure.
 */
export function accessWidenTitle(
  row: Pick<OpenAccessWidenSignalInput, "keyName" | "permissions" | "blocked">
): string | null {
  const permissions = [...new Set(row.permissions ?? [])];
  if (permissions.length === 0) return null;
  const needs = permissions
    .slice(0, ACCESS_WIDEN_TITLE_PERMISSIONS)
    .map(permissionLabel);
  const blocked = row.blocked?.trim();
  return resolveAccessWidenTitle({
    key: row.keyName,
    work:
      blocked && blocked.length > ACCESS_WIDEN_BLOCKED_MAX
        ? `${blocked.slice(0, ACCESS_WIDEN_BLOCKED_MAX - 1).trimEnd()}…`
        : blocked,
    needs,
    more: permissions.length - needs.length,
  });
}

/**
 * A broken tool connection → one row: "Reconnect Tool "Gmail"". Nothing to
 * decide, one act owed (wait kind `access`, the person's ball), so it stays
 * until the person signs in again — the pod clears `needs_reauth` on the next
 * call that succeeds (`external-dispatch.ts`) — never when a bell row is read.
 * Its door is the tool's page, where Reconnect lives; it has no lifetime.
 */
export function signalFromBrokenConnection(
  row: BrokenConnectionSignalInput,
  now: Date = new Date()
): Signal {
  return {
    ...accessRequestSignal({
      id: `access:connection:${row.capabilityId}`,
      target: { kind: "capability", id: row.capabilityId },
      access: { subject: "capability", name: row.name, from: "" },
      occurredAt: row.brokenAt,
      lifetimeHours: null,
      now,
      action: "reconnect",
    }),
    // A connection the person owns, not a permission decision.
    category: "data",
    waitKind: "access",
  };
}

/**
 * A landed object whose next step is the person's → one row: "Turn on
 * Automation "Weekly digest"", "Decide Decision "Pricing model"". Its door is
 * the object, where that step is taken; it stays while the step does (the
 * read derives it each time), with no lifetime. A decision whose work was seen
 * done is accepted from the card itself (never auto-accepted: e82f81f4).
 */
export function signalFromLandedNeed(
  row: LandedNeedSignalInput,
  now: Date = new Date()
): Signal {
  return accessRequestSignal({
    id: `access:landed:${row.kind}:${row.id}`,
    // A decision is an entity: its door is its own page, where Accept is.
    target: { kind: row.kind === "decision" ? "entity" : row.kind, id: row.id },
    access: { subject: row.kind, name: row.name, from: "" },
    occurredAt: row.landedAt,
    lifetimeHours: null,
    now,
    action: row.action,
    ...(row.realised
      ? {
          does: doorTo(
            "decision:accept",
            resolveActionLabel("accept"),
            "target:open"
          ),
        }
      : {}),
  });
}

/**
 * An AI held on its old limit → one row: 'Review AI agent "Claude Code"'. Its
 * door is the agent (its access page, where choosing a preset sets its key
 * grant and releases the hold); it stays until then (derived each read), with
 * no lifetime. Never widens anything by itself.
 */
export function signalFromHeldAgent(
  row: HeldAgentSignalInput,
  now: Date = new Date()
): Signal {
  return accessRequestSignal({
    id: `access:held-agent:${row.agentUserId}`,
    target: { kind: "agent", id: row.agentUserId },
    access: { subject: "agent", name: row.name, from: "" },
    occurredAt: row.heldSince,
    lifetimeHours: null,
    now,
    action: "review",
  });
}

/**
 * A package's guides that are off → ONE row: 'Read 3 guides that came with
 * "Club kit" and choose'. Its door is their list (`/review?guides=`),
 * where each opens on its page with the switch and "Leave them off" ends the
 * row. Derived each read, for the people the switch works for; no lifetime.
 */
export function signalFromGuidesOff(
  row: GuidesOffSignalInput,
  now: Date = new Date()
): Signal {
  const n = row.guides.length;
  return {
    ...accessRequestSignal({
      id: `access:guides:${row.slug}`,
      target: { kind: GUIDE_SET_TARGET_KIND, id: row.slug },
      access: { subject: "capability", name: row.name, from: "" },
      occurredAt: row.at,
      lifetimeHours: null,
      now,
      action: "review",
    }),
    title: `Read ${n === 1 ? "1 guide" : `${n} guides`} that came with "${row.name}" and choose`,
  };
}

/** Every access-request row, issuers, apps, keys, broken connections, landed objects, then held AIs (the union orders them). */
export function signalsFromAccessRequests(
  input: AccessRequestsInput | undefined,
  now: Date = new Date()
): Signal[] {
  if (!input) return [];
  const landed = input.landed ?? [];
  const toReview = landed.filter(
    (r) => r.kind === "decision" && !decisionNeedsItsCard(r, now)
  );
  return [
    ...input.issuers.map((r) => signalFromPendingIssuer(r, now)),
    ...input.applications.map((r) => signalFromAppRequest(r, now)),
    ...(input.keys ?? []).map((r) => signalFromKeyRequest(r, now)),
    ...(input.widen ?? []).map((r) => signalFromAccessWiden(r, now)),
    ...(input.connections ?? []).map((r) => signalFromBrokenConnection(r, now)),
    ...landed
      .filter((r) => !toReview.includes(r))
      .map((r) => signalFromLandedNeed(r, now)),
    ...signalsFromDecisionsToReview(toReview, now),
    ...(input.held ?? []).map((r) => signalFromHeldAgent(r, now)),
    ...(input.guides ?? []).map((r) => signalFromGuidesOff(r, now)),
  ];
}

/** An open invite to another space, as `listOpenSpaceInvites` reads it. */
export interface SpaceInviteSignalInput {
  id: string;
  token: string;
  type: "workspace" | "pod";
  role: string;
  workspaceId: string | null;
  /** The space's name (null: a pod-wide invite, or the space has none). */
  spaceName: string | null;
  createdAt: Date;
  /** Past it the pod refuses the invite: the row's countdown ends there. */
  expiresAt: Date;
}

/** A pod-wide invite's row title: what accepting it opens. */
export const POD_WIDE_INVITE_TITLE = "Every space on this pod";

/**
 * An open invite → one row. A decision only the person makes, so the
 * `governance` category, like an access request; it stops being answerable
 * at its expiry, stated as the lifetime from `occurredAt` (the tray's
 * countdown ends exactly at `expiresAt`).
 */
export function signalFromSpaceInvite(
  row: SpaceInviteSignalInput,
  now: Date = new Date()
): Signal {
  const spaceName = row.spaceName?.trim() || null;
  return built(
    {
      id: `invite:${row.id}`,
      kind: "space-invite",
      title:
        row.type === "pod"
          ? POD_WIDE_INVITE_TITLE
          : (spaceName ?? resolveObjectNoun("workspace")),
      count: 1,
      occurredAt: row.createdAt,
      target: null,
      category: "governance",
      lifetimeHours: Math.max(
        0,
        (row.expiresAt.getTime() - row.createdAt.getTime()) / 3_600_000
      ),
      invite: {
        id: row.id,
        token: row.token,
        role: row.role,
        scope: row.type,
        spaceName,
      },
      groupKey: null,
      ageBucket: ageBucketOf(row.createdAt, now),
      repeatCount: 1,
    },
    doorTo("invite:accept", resolveActionLabel("accept"))
  );
}

/** Every open invite as a row; an expired one is none (the pod refuses it). */
export function signalsFromSpaceInvites(
  input: readonly SpaceInviteSignalInput[] | undefined,
  now: Date = new Date()
): Signal[] {
  return (input ?? [])
    .filter((r) => r.expiresAt.getTime() > now.getTime())
    .map((r) => signalFromSpaceInvite(r, now));
}

/** The viewer's convertible entities, as `listConvertibleGoals` reads them. */
export interface ConvertibleGoalsSignalInput {
  rows: readonly NeedsYouConvertibleGoal[];
  /** The scan hit its cap: there are more entities than `rows`. */
  truncated: boolean;
  /** When the newest of them was created — the card's time. */
  newestAt: Date | null;
}

/**
 * The convertible entities → the pod's ONE card, or none when there is no
 * entity (OMIT). A decision only the person makes (D-3: never converted on
 * its own), so the `governance` category, like an invite. It never expires.
 *
 * Its time is the newest entity's, but it is never folded into "Older": the
 * card is a standing decision, not news — it stays in view until the person
 * acts on it (or every entity has become a goal).
 */
export function signalsFromConvertibleGoals(
  input: ConvertibleGoalsSignalInput | undefined,
  now: Date = new Date()
): Signal[] {
  if (!input || input.rows.length === 0) return [];
  const convertible: NeedsYouConvertibleGoals = {
    entities: [...input.rows],
    truncated: input.truncated,
  };
  const card = built(
    {
      id: "convertible-goals",
      kind: "convertible-goals",
      title: convertibleGoalsTitle(convertible),
      count: 1,
      occurredAt: input.newestAt ?? now,
      target: null,
      category: "governance",
      lifetimeHours: null,
      convertible,
      groupKey: null,
      ageBucket: "recent",
      repeatCount: 1,
    },
    doorTo("goals:convert", resolveActionLabel("review"))
  );
  return [card];
}

/** The session ids behind an owed page. */
export function owedSessionIdsOf(
  owedSlots: readonly OwedSlotSignalInput[]
): Set<string> {
  return new Set(owedSlots.map((s) => s.sessionId));
}

/**
 * The notifications that survive the dedupe. Exported separately from
 * {@link unionNeedsYou} because `signals.count` needs the SAME filtered set
 * without paying for the mapping. A row is dropped when:
 *
 *   - it is proposal-sourced, or points at a proposal a cluster already
 *     represents (the proposal dedupe, see the file docblock);
 *   - its type is `"informational"` in the registry. It is news, not an ask
 *     — or news about an ask another half already draws:
 *     `system.issuer_pending_approval` announces the pending issuer the
 *     access-request half reads from its table, so the notification stays in
 *     the bell and the TABLE row is the ask (one item, one row);
 *   - its type is a `"session-pointer"` (`session.needs_you`,
 *     `session.criterion_escalated`) and the session has an owed slot. The
 *     slot row IS that need, so the pointer folds into it: one entry per
 *     session, counted once;
 *   - its type is a `"session-pointer"` and the session has neither an owed
 *     slot nor an open question. Whatever it announced was met, so a row the
 *     person never opened must not keep the session in needs-you;
 *   - its type is `"from_system"` (`session.unblocked`): no real asker raised
 *     it. It is not dropped: {@link partitionNotifications} puts it in the
 *     `fromSystem` bucket, drawn and counted in the rule's `from_system` fold.
 *
 * A pointer row whose session has no owed slot but an open question stays, and
 * counts once: {@link foldNotifications} folds every pointer row of one session
 * into one. The question has no row of its own in the union.
 *
 * WHY STATE, NOT MARK-READ. The row does not persist WHY it was written (a slot
 * or a question; the registry's six-hour window merges both into one row), and
 * slots are resolved through many doors (attest, answer, return, retire, a
 * PATCH). Marking the row read at each door would be a list of doors that falls
 * behind. Reading the session's state here is correct whichever door met the
 * need. The cost: the row stays unread in the bell after the need is met. The
 * bell is a history of news, and the badge is not read from it.
 *
 * LIMIT, stated. `owedSessionIds` comes from a CAPPED owed page. A session
 * whose slots fell past the cap does not fold, and its pointer row counts on
 * its own. That only happens when the owed count is already a floor
 * (`owedTruncated`).
 */
export function dedupeNotifications(
  rows: NotificationSignalInput[],
  clusters: ProposalCluster[],
  live: SessionLiveNeeds = { owedSessionIds: new Set() }
): NotificationSignalInput[] {
  return partitionNotifications(rows, clusters, live).needsYou;
}

/**
 * THE one pass that sorts unread notifications into buckets. `needsYou` is
 * {@link dedupeNotifications}. `suggestions` is the sibling bucket: rows
 * whose registry role is `"suggestion"`, meaning something an AI offered on its
 * own initiative (`ai.proactive.*`, `agent.insight`). Both buckets come out of
 * the SAME pass, so the proposal dedupe applies to both and a row can never
 * land in both, or in neither by accident. A suggestion is never in needs-you.
 */
export function partitionNotifications(
  rows: NotificationSignalInput[],
  clusters: ProposalCluster[],
  live: SessionLiveNeeds = { owedSessionIds: new Set() }
): {
  needsYou: NotificationSignalInput[];
  suggestions: NotificationSignalInput[];
  /** SYSTEM HEALTH rows (registry role `"status"`) — the status banner. */
  status: NotificationSignalInput[];
  /**
   * Rows no real asker raised (registry role `"from_system"`): out of the
   * headline, in the needs-you rule's `from_system` fold.
   */
  fromSystem: NotificationSignalInput[];
} {
  const clusteredProposalIds = new Set<string>();
  for (const c of clusters) {
    for (const id of c.sampleProposalIds) clusteredProposalIds.add(id);
  }
  const needsYou: NotificationSignalInput[] = [];
  const suggestions: NotificationSignalInput[] = [];
  const status: NotificationSignalInput[] = [];
  const fromSystem: NotificationSignalInput[] = [];
  for (const r of rows) {
    if (r.sourceType === "proposal") continue;
    if (r.sourceId && clusteredProposalIds.has(r.sourceId)) continue;
    const role = needsYouRole(r.type);
    if (role === "suggestion") suggestions.push(r);
    else if (role === "status") status.push(r);
    else if (role === "from_system") fromSystem.push(r);
    else if (role === "item") needsYou.push(r);
    else if (role === "session-pointer" && pointerStillNeedsYou(r, live))
      needsYou.push(r);
    // "informational": in no bucket. It stays in the bell.
  }
  return { needsYou, suggestions, status, fromSystem };
}

/** A `"session-pointer"` row, decided from its session's live state. */
function pointerStillNeedsYou(
  r: NotificationSignalInput,
  live: SessionLiveNeeds
): boolean {
  if (!r.sourceId) return true;
  if (live.owedSessionIds.has(r.sourceId)) return false;
  if (live.openQuestionSessionIds === undefined) return true;
  return live.openQuestionSessionIds.has(r.sourceId);
}

/**
 * The `suggestions` lens: unread AI suggestions, newest first, CAPPED at
 * {@link SUGGESTIONS_CAP} ("possibilities", capped — V1 W7). The sibling of
 * {@link unionNeedsYou}, from the same partition. Unlike an owed slot, a
 * suggestion decays, so newest first is the right order — and the cap keeps
 * the newest. `countNeedsYou().suggestions` applies the same cap, so the
 * number equals the rows. A suggestion about a session the viewer can read
 * names it as its source (`containers`).
 */
export function unionSuggestions(
  notifications: NotificationSignalInput[],
  now: Date = new Date(),
  containers?: ReadonlyMap<string, NotificationContainer>
): Signal[] {
  return partitionNotifications(notifications, [])
    .suggestions.map((r) =>
      signalFromNotification(r, now, 1, containers?.get(r.id))
    )
    .sort((a, b) => b.occurredAt.getTime() - a.occurredAt.getTime())
    .slice(0, SUGGESTIONS_CAP);
}

/**
 * PROPOSED — what an AI offers that the person may take or leave (lens grammar,
 * founder-approved 2026-10-04): agent DRAFTS (one `draft-asks` row per
 * undecided draft, the draft itself) + AI SUGGESTIONS (capped, see
 * {@link unionSuggestions}). Ignoring any of it costs nothing, so none of it is
 * ever a needs-you row and none of it counts toward `needsYou`. A draft's ASKS
 * are not here: since 2026-10-22 (founder) they are Needs-you owed slots. Pending
 * approvals — a proposal an agent is paused on included — are BLOCKING
 * ({@link unionNeedsYou}), never here. Newest first.
 */
export function unionProposed(args: {
  draftAsks?: DraftAsksInput;
  notifications: NotificationSignalInput[];
  notificationContainers?: ReadonlyMap<string, NotificationContainer>;
  now?: Date;
}): Signal[] {
  const now = args.now ?? new Date();
  return [
    ...(args.draftAsks ? signalsFromDraftAsks(args.draftAsks, now) : []),
    ...unionSuggestions(args.notifications, now, args.notificationContainers),
  ].sort(newestFirst);
}

/** The sources' rows {@link unionNeedsYou} and {@link statusesOf} read. */
export interface NeedsYouUnionInput {
  clusters: ProposalCluster[];
  /**
   * sessionId → its name, for the clusters' sessions the VIEWER may read
   * (`readClusterSessions`). A cluster whose session is absent here stays its
   * own row. Absent ⇒ no cluster joins a session block (fail closed).
   */
  clusterSessions?: ReadonlyMap<string, ClusterSessionName>;
  notifications: NotificationSignalInput[];
  /**
   * notification id → the container it resolves to (`lens-containers.ts`).
   * A notification whose session is named here joins that session's block.
   * Absent ⇒ every notification is a row of its own (fail closed).
   */
  notificationContainers?: ReadonlyMap<string, NotificationContainer>;
  /** Required, not optional: a caller that forgets the third source ships a
   *  tray that silently under-reports, which is the defect, not a default. */
  owedSlots: OwedSlotSignalInput[];
  /** See {@link SessionLiveNeeds.openQuestionSessionIds}. Absent = unmeasured. */
  openQuestionSessionIds?: ReadonlySet<string>;
  /**
   * What each of those open questions asks (`openQuestionsOfSessions`): a
   * pointer row says its session's question ({@link withOpenQuestion}).
   * Absent = not read: the row keeps its stored title.
   */
  openQuestions?: ReadonlyMap<string, { text: string }>;
  /**
   * Pointer sessions measured to hold an owed slot, independent of the owed
   * page's cap (`sessionsWithOwedSlot`). See {@link SessionLiveNeeds}.
   */
  measuredOwedSessionIds?: ReadonlySet<string>;
  /**
   * Sessions that hold an open pull request (`sessionIdsBlockingOpenPr`): a
   * cluster filed in one blocks it, so it sorts first. Owed slots carry the
   * fact themselves. Absent = unmeasured: no cluster is stamped.
   */
  openPrSessionIds?: ReadonlySet<string>;
  /** Undecided drafts — read ONLY to fold their pointers (see above). */
  draftAsks?: DraftAsksInput;
  /** Sessions awaiting the person's review — at every scope. Absent ⇒ none. */
  reviewSessions?: readonly ReviewSessionSignalInput[];
  /** Sessions whose agent waits on the person's permission (D-R1). Absent ⇒ none. */
  permissionSessions?: readonly PermissionSessionSignalInput[];
  /** Captures that owe an answer or a filing decision. Absent ⇒ none. */
  unfinishedCaptures?: readonly UnfinishedCaptureSignalInput[];
  /** Pending issuers + app connection requests (pod admins). Absent ⇒ none. */
  accessRequests?: AccessRequestsInput;
  /** Open invites to other spaces of this pod (the viewer's). Absent ⇒ none. */
  spaceInvites?: readonly SpaceInviteSignalInput[];
  /** The viewer's convertible goal entities (one card). Absent ⇒ none. */
  convertibleGoals?: ConvertibleGoalsSignalInput;
  /** The clock `ageBucket` is measured against. Absent ⇒ now. */
  now?: Date;
}

/**
 * The `needs-you` union — BLOCKING: owed slots, sessions awaiting review,
 * captures, access requests (pod admins), pending proposal clusters and
 * deduped, folded unread notifications — ONE
 * list in ONE order ({@link orderNeedsYou}). Pure — feed it the doors' rows
 * and it decides membership and order.
 *
 * Agent DRAFTS are not here (founder, lens grammar 2026-10-04: drafts are
 * PROPOSED — {@link unionProposed}), but a draft's ASKS are: since the founder
 * decision of 2026-10-22 they arrive in `owedSlots` (`listNeedsYouOwed`) like
 * any owed slot. `draftAsks` is still read, for one thing only: a draft's `session.needs_you` pointer folds into the draft (its
 * session has an owed slot), so the pointer never resurfaces as a loose
 * needs-you row.
 *
 * ── OWED SLOTS FOLD ONLY A SESSION POINTER, NEVER "ANY ROW ABOUT THE SESSION" ─
 * Every door that hands a slot to the person writes `session.needs_you`
 * (`notify-needs-you.ts`), and that row announced the SAME need the owed-slot
 * row already shows. So the fold is keyed on the registry's
 * `needsYou: "session-pointer"` role, never on `sourceId` alone.
 * `session.unblocked` (`sourceType: "system"`, `sourceId` = the session
 * id) is separate news no one asked: registry role `"from_system"`, so it sits
 * in the rule's `from_system` fold, stamped `needsYouClass`, never in the
 * headline. See {@link dedupeNotifications}.
 *
 * ── ORDERING: NEWEST FIRST ACROSS EVERY KIND (W2 "calm", 2026-09-28) ─────────
 * One newest-first order across kinds, a session's rows kept together, and
 * anything older than a week folded under "Older" — see {@link orderNeedsYou}.
 */
export function unionNeedsYou(
  args: NeedsYouUnionInput
): NeedsYouCard<Signal>[] {
  // Statuses leave BEFORE the order: they hold and lift no card.
  const cards = needsYouRowsOf(args).filter(isCard);
  return orderNeedsYou(holdAsksWithTheirSession(cards))
    .map(withReviewPackage)
    .filter(isCard);
}

/**
 * The rows {@link unionNeedsYou} leaves out because nothing can be done about
 * them here: a session or board status, never a card, never counted.
 */
export function statusesOf(args: NeedsYouUnionInput): NeedsYouStatus[] {
  return needsYouRowsOf(args)
    .filter((s) => !isCard(s))
    .map((s) => ({
      id: s.id,
      kind: s.kind,
      title: s.title,
      why: s.why ?? "",
    }));
}

/** Every row the sources make, unordered, card or not. */
function needsYouRowsOf(args: NeedsYouUnionInput): Signal[] {
  const now = args.now ?? new Date();
  const buckets = partitionNotifications(
    args.notifications,
    args.clusters,
    liveNeedsOf(args)
  );
  const notifications = foldNotifications(buckets.needsYou);
  const fromSystem = foldNotifications(buckets.fromSystem);
  return [
    ...args.owedSlots.map((r) => signalFromOwedSlot(r, now)),
    ...(args.reviewSessions ?? []).map((r) => signalFromReviewSession(r, now)),
    ...(args.permissionSessions ?? []).map((r) =>
      signalFromPermissionSession(r, now)
    ),
    ...liveCaptureRows(args).map((r) => signalFromUnfinishedCapture(r, now)),
    ...signalsFromAccessRequests(args.accessRequests, now),
    ...signalsFromSpaceInvites(args.spaceInvites, now),
    ...signalsFromConvertibleGoals(args.convertibleGoals, now),
    ...args.clusters.map((c) => {
      const signal = signalFromCluster(
        c,
        now,
        c.sessionId ? args.clusterSessions?.get(c.sessionId) : undefined
      );
      return c.sessionId &&
        !signal.reviewLater &&
        args.openPrSessionIds?.has(c.sessionId)
        ? { ...signal, blocksOpenPr: true as const }
        : signal;
    }),
    ...notifications.map((f) => {
      const container = args.notificationContainers?.get(f.row.id);
      return withOpenQuestion(
        signalFromNotification(f.row, now, f.repeatCount, container),
        f.row,
        container,
        args.openQuestions
      );
    }),
    // No real asker: drawn in the rule's From the system fold.
    ...fromSystem.map((f) => ({
      ...signalFromNotification(
        f.row,
        now,
        f.repeatCount,
        args.notificationContainers?.get(f.row.id)
      ),
      ...outOfHeadline("from_system", true),
    })),
  ];
}

/**
 * Every needs-you row carries its review package. A cluster brought its own
 * (decided over its members); any other row is decided by its kind. A
 * notification no real asker raised (the From the system fold) asks nothing:
 * it is a heads-up, never a question (decision a93a7086 Q9).
 */
function withReviewPackage(signal: Signal): Signal {
  return signal.package
    ? signal
    : {
        ...signal,
        package: reviewPackageOf({
          kind: signal.kind,
          headsUp:
            signal.kind === "notification" &&
            signal.needsYouClass === "from_system",
        }),
      };
}

/** The live needs a pointer row is decided from — ONE derivation, list and count. */
function liveNeedsOf(args: {
  owedSlots: readonly OwedSlotSignalInput[];
  draftAsks?: DraftAsksInput;
  measuredOwedSessionIds?: ReadonlySet<string>;
  openQuestionSessionIds?: ReadonlySet<string>;
}): SessionLiveNeeds {
  const owed = owedSessionIdsOf([
    ...args.owedSlots,
    ...(args.draftAsks?.slots ?? []),
  ]);
  for (const id of args.measuredOwedSessionIds ?? []) owed.add(id);
  return {
    owedSessionIds: owed,
    openQuestionSessionIds: args.openQuestionSessionIds,
  };
}

/**
 * The STATUS BANNER — system health, never a needs-you row (lens grammar,
 * founder-approved 2026-10-04). ONE banner for the page, however many health
 * rows are unread: each issue is folded per `(type, source)` — "Intelligence
 * Hub degraded" raised nine times is ONE issue with `repeatCount: 9` — and the
 * banner leads with the NEWEST issue. `null` when nothing is wrong.
 */
export interface StatusBannerIssue {
  /** The registry type (`system.intelligence_degraded`, …). */
  type: string;
  /** The newest instance's evaluated title. */
  title: string;
  occurredAt: Date;
  /** How many unread rows this issue folds. */
  repeatCount: number;
  /** Every folded row — what "dismiss" marks read. */
  notificationIds: string[];
  target: SignalTarget | null;
}

export interface StatusBanner {
  /** The newest issue's title — what the banner says. */
  title: string;
  occurredAt: Date;
  /** Distinct issues, newest first. */
  issues: StatusBannerIssue[];
}

export function statusBanner(
  notifications: readonly NotificationSignalInput[],
  clusters: ProposalCluster[] = []
): StatusBanner | null {
  const rows = partitionNotifications([...notifications], clusters).status;
  const issues = new Map<string, StatusBannerIssue>();
  for (const r of rows) {
    const key = `${r.type ?? ""}\u0000${r.sourceId ?? ""}`;
    const seen = issues.get(key);
    if (!seen) {
      issues.set(key, {
        type: r.type ?? "",
        title: r.title,
        occurredAt: r.createdAt,
        repeatCount: 1,
        notificationIds: [r.id],
        target: targetFromNotification(r.sourceType, r.sourceId, r.actions),
      });
      continue;
    }
    seen.repeatCount += 1;
    seen.notificationIds.push(r.id);
    if (r.createdAt.getTime() > seen.occurredAt.getTime()) {
      seen.title = r.title;
      seen.occurredAt = r.createdAt;
    }
  }
  if (issues.size === 0) return null;
  const sorted = [...issues.values()].sort(
    (a, b) => b.occurredAt.getTime() - a.occurredAt.getTime()
  );
  return {
    title: sorted[0]!.title,
    occurredAt: sorted[0]!.occurredAt,
    issues: sorted,
  };
}

/**
 * Give a row whose OBJECT is a session (`session-review`, `live-session`) its
 * provenance door: the session's PROJECT, named. A row already carrying a
 * source, or whose project the viewer cannot see (absent from `projectNames`),
 * is returned unchanged. Pure.
 */
export function withProjectSource(
  signal: Signal,
  projectNames: ReadonlyMap<string, string>
): Signal {
  if (signal.source || !signal.sessionProjectId) return signal;
  const label = projectNames.get(signal.sessionProjectId)?.trim();
  return label
    ? {
        ...signal,
        source: { kind: "project", id: signal.sessionProjectId, label },
      }
    : signal;
}

/** Newest first; ties broken by id so the order is total and stable. */
function newestFirst(a: Signal, b: Signal): number {
  return (
    b.occurredAt.getTime() - a.occurredAt.getTime() ||
    (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
  );
}

/** A `session:` block's rows all take the bucket of its newest row. */
function liftSessionAgeBuckets(signals: readonly Signal[]): Signal[] {
  const newest = new Map<string, Signal>();
  for (const s of signals) {
    if (!s.groupKey?.startsWith("session:")) continue;
    const cur = newest.get(s.groupKey);
    if (!cur || s.occurredAt.getTime() > cur.occurredAt.getTime()) {
      newest.set(s.groupKey, s);
    }
  }
  return signals.map((s) => {
    const lead = s.groupKey ? newest.get(s.groupKey) : undefined;
    return lead && lead.ageBucket !== s.ageBucket
      ? { ...s, ageBucket: lead.ageBucket }
      : s;
  });
}

/**
 * An owed ask in Review later stays in the headline while its session still
 * has a row OUTSIDE Review later: a session is never split (`needsYouRows`),
 * so the ask rides in that session's card, where it is drawn — and counted.
 * After this, `reviewLater` on an owed-slot row means "folds into Review
 * later", the ONE predicate the list and the count read. Only an UNCLASSED
 * ask is held: a row the needs-you rule classed sits in its fold whatever its
 * session owes (decision E, `runsOf` in `@synap-core/types/needs-you`). Pure.
 */
function holdAsksWithTheirSession(signals: readonly Signal[]): Signal[] {
  const held = new Set<string>();
  for (const s of signals) {
    if (!s.reviewLater && s.groupKey?.startsWith("session:")) {
      held.add(s.groupKey);
    }
  }
  return signals.map((s) => {
    if (s.kind !== "owed-slot" || !s.reviewLater || s.needsYouClass) return s;
    if (!s.groupKey || !held.has(s.groupKey)) return s;
    const { reviewLater: _held, ...rest } = s;
    return rest;
  });
}

/**
 * A `session:` block (or a lone row) that holds a row blocking an open PR.
 * Its rows are lifted into `recent`: a blocker is never folded under Older.
 */
function liftBlockingAgeBuckets(signals: readonly Signal[]): Signal[] {
  const blocking = new Set<string>();
  for (const s of signals) {
    if (s.blocksOpenPr) blocking.add(s.groupKey ?? `row:${s.id}`);
  }
  if (blocking.size === 0) return [...signals];
  return signals.map((s) =>
    blocking.has(s.groupKey ?? `row:${s.id}`) && s.ageBucket !== "recent"
      ? { ...s, ageBucket: "recent" as const }
      : s
  );
}

/** Oldest first; ties broken by id, so the order is total and stable. */
function oldestFirst(a: Signal, b: Signal): number {
  return newestFirst(b, a);
}

/**
 * THE needs-you order. Pure.
 *
 *   0. Blocks that hold a row blocking an OPEN pull request
 *      (`blocksOpenPr`) come before everything, OLDEST first (the longest
 *      wait leads), whatever their age: they are never folded under Older.
 *      Inside such a block the blocking rows lead, oldest first.
 *   1. `recent` rows first, then every `older` row — the "Older" fold is a
 *      suffix, so a surface can cut it off without re-sorting.
 *   2. Inside each bucket, rows sharing a `groupKey` form ONE contiguous
 *      block, placed at its NEWEST row's position; rows inside a block are
 *      newest first. A row with no `groupKey` is a block of one.
 *   3. Blocks are ordered newest first across ALL kinds. A decision filed
 *      today outranks a slot owed for two weeks.
 *
 * A SESSION appears once (founder, 2026-09-28): every row of a `session:`
 * block takes the `ageBucket` of its NEWEST row, so a session whose rows
 * straddle the week boundary is ONE block — in `recent` if anything in it is
 * recent. Only `session:` blocks are lifted; a cluster or a notification is
 * one row anyway. Counts are unaffected (the rows are the same rows).
 */
export function orderNeedsYou(input: readonly Signal[]): Signal[] {
  const signals = liftBlockingAgeBuckets(liftSessionAgeBuckets(input));
  const out: Signal[] = [];
  const blockingKeys = new Set(
    signals
      .filter((s) => s.blocksOpenPr)
      .map((s) => s.groupKey ?? `row:${s.id}`)
  );
  const blockingBlocks = new Map<string, Signal[]>();
  for (const s of signals) {
    const key = s.groupKey ?? `row:${s.id}`;
    if (!blockingKeys.has(key)) continue;
    const block = blockingBlocks.get(key);
    if (block) block.push(s);
    else blockingBlocks.set(key, [s]);
  }
  const heads = [...blockingBlocks.values()].map((b) =>
    b.sort(
      (x, y) =>
        Number(!!y.blocksOpenPr) - Number(!!x.blocksOpenPr) ||
        (x.blocksOpenPr && y.blocksOpenPr
          ? oldestFirst(x, y)
          : newestFirst(x, y))
    )
  );
  const oldestBlocker = (b: Signal[]): Signal =>
    b.filter((r) => r.blocksOpenPr).sort(oldestFirst)[0]!;
  heads.sort((a, b) => oldestFirst(oldestBlocker(a), oldestBlocker(b)));
  for (const b of heads) out.push(...b);
  for (const bucket of ["recent", "older"] as const) {
    const blocks = new Map<string, Signal[]>();
    for (const s of signals) {
      if (s.ageBucket !== bucket) continue;
      const key = s.groupKey ?? `row:${s.id}`;
      if (blockingBlocks.has(key)) continue;
      const block = blocks.get(key);
      if (block) block.push(s);
      else blocks.set(key, [s]);
    }
    const sorted = [...blocks.values()].map((b) => b.sort(newestFirst));
    sorted.sort((a, b) => newestFirst(a[0]!, b[0]!));
    for (const b of sorted) out.push(...b);
  }
  return out;
}

/**
 * ONE number for both badges (tray and bell), plus the BREAKDOWN the badge
 * itself renders.
 *
 * `needsYou` is the full union total and is exactly `unionNeedsYou(...).length`
 * before any page slice — the count door and the list door must never disagree
 * about how many things need you.
 *
 * `blocked` is the owed-slot subset, carried separately because the badge shows
 * THAT number and not the total (founder-settled): a badge that added pending
 * proposals to blocked deliverables is textbook badge inflation — one number
 * standing for two populations with different urgencies and different verbs. A
 * client renders "Needs you (needsYou)" with a `blocked` badge from this ONE
 * query; nothing has to run a second count, and the counting rule is not forked
 * to produce the second number.
 *
 * `decisions` / `notifications` / `blocked` / `review` / `captures` /
 * `requests` are the PARTS the badge is made of, and `needsYou === decisions +
 * notifications + blocked + review + captures + requests` by construction
 * (asserted in `signals.union.test.ts`). `suggestions` and
 * `drafts` are shipped alongside and are deliberately NOT parts: both are
 * PROPOSED (lens grammar, founder-approved 2026-10-04 — "AI suggestions +
 * agent drafts = Proposed"), and ignoring them costs nothing. `review` —
 * sessions awaiting your review/close, THE needs-you rule's third population —
 * is counted at every scope (pod included). They exist so a surface
 * that states the number can also state what it is made of — Governance said
 * "16 decisions pending" beside a shell badge of 89 and nothing on screen could
 * reconcile the two. A client must READ each part; deriving one by subtracting
 * the others from `needsYou` is the drift this shape exists to prevent.
 *
 * `distinct` is the cluster count BEFORE any page slice — the same value as
 * `decisions`, kept under its original name for the clients that already read
 * it. (Until 2026-09-13 it silently carried the WHOLE total, so a reader of
 * "distinct clusters" got the union; no client rendered it, which is the only
 * reason that shipped unnoticed.) `proposals.groups`
 * computes it, and its `scanTruncated` flag says whether it is a total or a
 * FLOOR. That truncation is carried through here rather than being flattened
 * away, so a caller can never render a floor as if it were exact. The owed half
 * has the same hazard: `listOwedSlots` caps at `limit`, so a full page is a
 * floor too.
 */
export function countNeedsYou(args: {
  /** `proposals.groups`.distinct — distinct pending fingerprints. */
  distinctClusters: number;
  /**
   * `proposals.groups`.reviewLater — of `distinctClusters`, the ones in Review
   * later. Out of `decisions` and `needsYou`; reported as `reviewLater`.
   */
  reviewLaterClusters?: number;
  /**
   * `proposals.groups`.folds — of `reviewLaterClusters`, how many the rule
   * classed `working`, `review_later` and `changes_to_review` (decision E6,
   * F2). Absent ⇒ every out-of-headline cluster is Review later (an older
   * read).
   */
  clusterFolds?: ClusterFoldCounts;
  /** `proposals.groups`.scanTruncated. */
  clustersTruncated: boolean;
  /** Unread notifications, already page-limited by the caller. */
  notifications: NotificationSignalInput[];
  clusters: ProposalCluster[];
  /** The notification page hit its limit, so its count is a floor too. */
  notificationsTruncated: boolean;
  /** Owed slots, already page-limited by the caller. */
  owedSlots: OwedSlotSignalInput[];
  /** The owed page hit its limit, so its count is a floor too. */
  owedTruncated: boolean;
  /**
   * THE owed number by class, counted in SQL over every owed ask
   * (`countNeedsYouOwed`, decision a93a7086). When present it is the owed
   * half's count and `owedTruncated` no longer makes the number a floor: the
   * page is only what a list draws. Absent = count the page's rows (a narrowed
   * scope, an older caller).
   */
  owedCounts?: { folds: NeedsYouFoldCounts };
  /** See {@link SessionLiveNeeds.openQuestionSessionIds}. Absent = unmeasured. */
  openQuestionSessionIds?: ReadonlySet<string>;
  /** See {@link SessionLiveNeeds.owedSessionIds}. */
  measuredOwedSessionIds?: ReadonlySet<string>;
  /**
   * Sessions finished and awaiting the person's review/close — THE needs-you
   * rule's third population (`needsYouReason === "review"`,
   * `@synap-core/types/units`). Absent ⇒ the scope does not count it (0).
   */
  reviewSessions?: number;
  /** The review scan hit its cap, so its count is a floor. */
  reviewTruncated?: boolean;
  /**
   * The SAME input `unionNeedsYou` takes (D-R1) — one row per session waiting
   * on the person's permission. Absent ⇒ the scope does not count it (0).
   */
  permissionSessions?: readonly PermissionSessionSignalInput[];
  /** The permission scan hit its cap, so its count is a floor. */
  permissionTruncated?: boolean;
  /** Undecided drafts that ask something — the SAME input `unionNeedsYou` takes. */
  draftAsks?: DraftAsksInput;
  /** The draft-slot scan hit its cap, so `drafts` is a floor. */
  draftAsksTruncated?: boolean;
  /** The SAME input `unionNeedsYou` takes; counted through `liveCaptureRows`. */
  unfinishedCaptures?: readonly UnfinishedCaptureSignalInput[];
  /** Review session ids, so a capture already drawn as a review is not counted twice. */
  reviewSessionIds?: readonly string[];
  /** The capture scan hit its cap, so `captures` is a floor. */
  capturesTruncated?: boolean;
  /** The SAME input `unionNeedsYou` takes — one row per request. */
  accessRequests?: AccessRequestsInput;
  /** An access-request scan hit its cap, so `requests` is a floor. */
  accessRequestsTruncated?: boolean;
  /** The SAME input `unionNeedsYou` takes — one row per open invite. */
  spaceInvites?: readonly SpaceInviteSignalInput[];
  /** The invite scan hit its cap, so `invites` is a floor. */
  spaceInvitesTruncated?: boolean;
  /**
   * The SAME input `unionNeedsYou` takes — ONE card however many entities, so
   * a capped entity scan never makes the number a floor.
   */
  convertibleGoals?: ConvertibleGoalsSignalInput;
  /** The clock an invite's expiry is read against (the list's). Absent ⇒ now. */
  now?: Date;
  /** The SAME session names `unionNeedsYou` takes — which clusters join a session's card. */
  clusterSessions?: ReadonlyMap<string, ClusterSessionName>;
  /** The SAME containers `unionNeedsYou` takes — which notifications join a session's card. */
  notificationContainers?: ReadonlyMap<string, NotificationContainer>;
}): {
  needsYou: number;
  distinct: number;
  truncated: boolean;
  blocked: number;
  /** Distinct pending proposal clusters (after the dedupe), Review later excluded. */
  decisions: number;
  /**
   * Rows in Review later — untouched durable proposal clusters and owed asks
   * nobody answered, 7+ days (founder defaults 2 and 3, 2026-10-26). NOT a
   * part of `needsYou`: exactly the rows a needs-you list marks
   * `reviewLater` (the cluster flag, `isAskReviewLater` for an owed slot).
   * Since the needs-you rule (decision E): EVERY row out of the headline,
   * whatever its fold — the union {@link folds} splits.
   */
  reviewLater: number;
  /**
   * The rule's folds (decision E), over the SAME rows a list draws (each
   * row's fold read by `needsYouFoldOf`, the derivation every surface folds
   * its rows with): `needsYou` IS the headline total above (one number, one
   * source); Working, Stopped (+ its sessions), Review later, From the
   * system, Changes to review.
   */
  folds: NeedsYouFoldCounts;
  /** Unread notifications that survive the dedupe. */
  notifications: number;
  /** Sessions awaiting your review / close (every scope). */
  review: number;
  /**
   * Sessions whose agent waits on your permission (`session-permission` rows,
   * D-R1). Always set by this pod; OPTIONAL on the wire first, so a hand-built
   * count (a client's sample world, a mock) still type-checks.
   */
  permission?: number;
  /** Captures that owe an answer or a filing decision (`capture` rows). */
  captures: number;
  /**
   * Pending issuers + app connection requests (`access-request` rows) — 0 for
   * anyone but a pod admin, and under any lens (they live in no space). The
   * grouped decisions row is not here: it is in `folds.changesToReview`.
   */
  requests: number;
  /**
   * Open invites to other spaces of this pod (`space-invite` rows) — the
   * viewer's own; 0 under any lens (an invite lives in no space they are in).
   */
  invites: number;
  /**
   * The "Make them goals" card (`convertible-goals` row): 1 when the viewer
   * has an entity of a retired goal kind never made a goal, else 0; 0 under
   * any lens (the card is the pod's, like an invite).
   */
  convertible: number;
  /**
   * Undecided agent drafts that owe you something — ONE per draft, exactly
   * the `draft-asks` rows the `proposed` lens returns (the same fold,
   * `signalsFromDraftAsks`). PROPOSED, so NOT a part of `needsYou`. Their
   * ASKS are in `blocked` (founder decision 2026-10-22), counted once there.
   */
  drafts: number;
  /** The draft-slot scan hit its cap, so `drafts` is a floor. */
  draftsTruncated: boolean;
  /**
   * Unread AI suggestions: the sibling bucket. NOT part of `needsYou` and
   * not one of its parts. 0 under a container scope, like `notifications`.
   * Capped at `SUGGESTIONS_CAP`, exactly like the lens it counts.
   */
  suggestions: number;
} {
  // Review later leaves the headline: the SAME cluster flag the
  // list stamps on its rows (`signalFromCluster`), counted by the groups door
  // before its page slice.
  const reviewLaterClusters = args.reviewLaterClusters ?? 0;
  const decisions = args.distinctClusters - reviewLaterClusters;
  const buckets = partitionNotifications(
    args.notifications,
    args.clusters,
    liveNeedsOf(args)
  );
  // THE rows the list draws, classified and counted: the session grouping is
  // the list's own (`unionNeedsYou`, which holds an unclassed week-old ask in
  // its session's card), never re-derived here. A row the rule classed counts
  // in its class (decision E: the class is authoritative); an unclassed row
  // (an older read) counts in Review later when the list folds it there.
  const now = args.now ?? new Date();
  const drawn = unionNeedsYou({
    clusters: args.clusters,
    clusterSessions: args.clusterSessions,
    notifications: args.notifications,
    notificationContainers: args.notificationContainers,
    owedSlots: args.owedSlots,
    openQuestionSessionIds: args.openQuestionSessionIds,
    measuredOwedSessionIds: args.measuredOwedSessionIds,
    draftAsks: args.draftAsks,
    // A review row only groups here: its session is all the fold reads.
    reviewSessions: (args.reviewSessionIds ?? []).map((id) => ({
      id,
      title: null,
      goal: null,
      updatedAt: now,
    })),
    permissionSessions: args.permissionSessions,
    unfinishedCaptures: args.unfinishedCaptures,
    accessRequests: args.accessRequests,
    now,
  });
  const owedRows = drawn.filter((s) => s.kind === "owed-slot");
  // Counted as CARDS, the list's own predicate: a row with nothing to do is a
  // status, in neither. Folded like the list (N of one news is one row).
  const notificationRows = drawn.filter((s) => s.kind === "notification");
  // No real asker: the From the system fold, the rows the list stamps.
  const notificationsFromSystem = notificationRows.filter(
    (s) => s.needsYouClass === "from_system"
  ).length;
  const notifications = notificationRows.length - notificationsFromSystem;
  // Every owed row the list draws is classed by the read (`needsYouLens`),
  // so counting its rows by class IS counting its slots by class: the SQL
  // count (`owedCounts`) is that same tally over every owed ask, uncut.
  const owedFolds =
    args.owedCounts?.folds ??
    foldNeedsYouCounts(
      owedRows.map((s) => ({
        needsYouClass: needsYouFoldOf(s) ?? "needs_you",
        sessionId: s.target?.id ?? null,
      }))
    );
  const blocked = owedFolds.needsYou;
  const owedOut =
    owedFolds.working +
    owedFolds.stopped +
    owedFolds.reviewLater +
    owedFolds.fromSystem +
    owedFolds.changesToReview;
  // The SAME access rows the list draws: the headline's are `requests`; the
  // grouped decisions row is in Changes to review.
  const accessRows = drawn.filter((s) => s.kind === "access-request");
  const requests = accessRows.filter((s) => !needsYouFoldOf(s)).length;
  const requestsToReview = accessRows.length - requests;
  const reviewLater =
    reviewLaterClusters + owedOut + notificationsFromSystem + requestsToReview;
  const clusterFolds: ClusterFoldCounts = args.clusterFolds ?? {
    working: 0,
    reviewLater: reviewLaterClusters,
    changesToReview: 0,
  };
  const review = args.reviewSessions ?? 0;
  const permission = drawn.filter(
    (s) => s.kind === "session-permission"
  ).length;
  const captures = liveCaptureRows({
    unfinishedCaptures: args.unfinishedCaptures,
    owedSlots: args.owedSlots,
    reviewSessions: (args.reviewSessionIds ?? []).map((id) => ({ id })),
  }).length;
  // The SAME rows the list renders, counted — never a second rule.
  const invites = signalsFromSpaceInvites(args.spaceInvites, args.now).length;
  const convertible = signalsFromConvertibleGoals(args.convertibleGoals).length;
  const drafts = args.draftAsks
    ? signalsFromDraftAsks(args.draftAsks).length
    : 0;
  // THE item sum (`needsYouTotal`) over the rule's three populations, plus
  // the notification half. Drafts are PROPOSED (2026-10-04) and never count
  // as drafts; a draft's ASKS are owed slots, in `blocked` (2026-10-22).
  const needsYou =
    needsYouTotal({ owed: blocked, decisions, review, permission }) +
    notifications +
    captures +
    requests +
    invites +
    convertible;
  const folds: NeedsYouFoldCounts = {
    ...owedFolds,
    // ONE headline number: the folds never state a second one (M5).
    needsYou,
    working: owedFolds.working + clusterFolds.working,
    reviewLater: owedFolds.reviewLater + clusterFolds.reviewLater,
    fromSystem: owedFolds.fromSystem + notificationsFromSystem,
    changesToReview: clusterFolds.changesToReview + requestsToReview,
  };
  return {
    needsYou,
    distinct: decisions,
    decisions,
    reviewLater,
    folds,
    notifications,
    truncated:
      args.clustersTruncated ||
      args.notificationsTruncated ||
      (args.owedCounts ? false : args.owedTruncated) ||
      (args.reviewTruncated ?? false) ||
      (args.permissionTruncated ?? false) ||
      (args.capturesTruncated ?? false) ||
      (args.accessRequestsTruncated ?? false) ||
      (args.spaceInvitesTruncated ?? false),
    blocked,
    review,
    permission,
    captures,
    requests,
    invites,
    convertible,
    drafts,
    draftsTruncated: args.draftAsksTruncated ?? false,
    suggestions: Math.min(buckets.suggestions.length, SUGGESTIONS_CAP),
  };
}
