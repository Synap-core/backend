/**
 * THE LENS ROW — one view-model for every row on every lens page, web and relay.
 *
 * `[state glyph][object icon] Title · reason · age        [one verb]`
 * `          source (small door — only when ≠ scope)`
 *
 * This module only SHAPES rows from the reads that already exist. It derives
 * nothing those reads' own rules already answer:
 *   - state      → a `UnitStateInput` for `resolveUnitState` (never a tone);
 *   - grouping   → `needsYouRows` (a session owing several things is ONE row);
 *   - repeat     → `repeatLabel` ("and N more like it"), or the asks merged
 *     into one owed card ("3 asks");
 *   - words      → the vocabulary door (verbs, counts, blocked reasons);
 *   - days       → `calendarDayIn` (the heat's day rule).
 */

import {
  isFailureSignal,
  needsYouCountsLabel,
  needsYouReasonOf,
  repeatLabel,
  STOPPED_SESSION_VERB,
  type GroupableSignal,
  type NeedsYouAccessRequest,
  type NeedsYouConvertibleGoals,
  type NeedsYouInvite,
  type NeedsYouRow,
} from "../needs-you/index.js";
import type { NeedsYouBlocks } from "../needs-you/context.js";
import type { NeedsYouAction, NeedsYouDoor } from "../needs-you/action.js";
import {
  resolveUnitState,
  unitStateInputOfWaitKind,
  type UnitStateInput,
  type UnitTone,
} from "../units/state.js";
import { isWaitKind } from "../units/wait-kind.js";
import {
  pathRowSessionFact,
  sessionRowInput,
  sessionUnitInput,
  type PathRowFacts,
} from "../units/session.js";
import type { NeedsYouFacts } from "../units/needs-you.js";
import type { SessionLiveFacts } from "../run-activity/live.js";
import { isTerminalSessionStatus } from "../focus-sessions/statuses.js";
import {
  FATE_COPY,
  agesOutUnanswered,
  isOutboundSendProposal,
  type ProposalFate,
} from "../proposals/fate.js";
import { ageSpan, shortDate } from "./age.js";
import {
  askCardSlotOf,
  askCardView,
  ASK_CONFIRM_KEYS,
  type Ask,
  type AskCardPendingRelay,
  type AskCardAsker,
  type AskCause,
} from "../ask/index.js";
import {
  humanizeToken,
  normalizeObjectKind,
  resolveActionLabel,
  resolveBlockedReasonLabel,
  resolveObjectNoun,
  resolveObjectNounPlural,
  resolveStatusLabel,
} from "../vocabulary/index.js";
import { parseRecordChange } from "../events/unified.js";
import {
  parseConnectionEvent,
  type ConnectionEventLine,
} from "../events/connection-lines.js";
import type { ActivityActor, ActivityRow } from "../activity/index.js";
import { calendarDayIn } from "../activity/heat.js";
import type { AttentionClass } from "./classes.js";
import type { LensSource } from "./scope.js";

/** An object-nav address (the `Signal.target` shape). The host routes it. */
export interface LensDoor {
  kind: string;
  id: string;
  /** Optional view reading (`room`), from `OBJECT_NAV_VIEWS`. */
  view?: string;
}

/** The ONE inline verb: an action token + its imperative words. */
export interface LensVerb {
  /** Vocabulary action token (`approve`, `answer`, `review`, `accept`…). */
  action: string;
  /** `resolveActionLabel(action, "imperative")`. */
  label: string;
  /**
   * The verb opens something outside the app (the Pod Console): the row draws
   * the ↗ mark beside the label, hidden from screen readers.
   */
  leavesApp?: boolean;
}

/** Who asked for a row (`LensRow.by`): an agent, with its page door. */
export interface LensRowBy {
  kind: "agent";
  id: string;
  /** Its display name. */
  label: string;
  /**
   * Where the mark opens, when not the agent's page: an owed ask's asker
   * opens the session it asked in, as the ask card's asker does.
   */
  door?: LensDoor;
}

/**
 * WHAT raised a row when no agent did (an owed ask's `askCause`): the card's
 * cause words ("From the run · 29 Sep") and the cause as a door.
 */
export interface LensRowCause {
  label: string;
  /** The cause object (the decision, the run); null = not addressable. */
  door: LensDoor | null;
}

/** The goal a row's session serves (`LensRow.goal`): its id and name. */
export interface LensRowGoal {
  id: string;
  name: string;
}

/**
 * The picture a row leads with (`LensRow.hero`, the pod's `Signal.hero`): an
 * ask's hand-back `show[0]`, named for the reader, with the preview's facts
 * (the stored media type, the document holding the bytes).
 */
export interface LensRowHero {
  kind: "entity" | "document";
  id: string;
  title?: string;
  media: {
    mimeType: string | null;
    documentId: string | null;
    documentType?: string;
  };
}

/** One answer of a confirm ask, as a row's button draws it. */
export interface LensRowAnswer {
  /** `yes` / `no` (`ASK_CONFIRM_KEYS`). */
  key: string;
  label: string;
  recommended: boolean;
  tone: "positive" | "neutral";
}

/**
 * The words of each door as a SECONDARY button (the primary wears the label the
 * pod sent, `NeedsYouAction.label`). A new door is a build error here.
 */
export const NEEDS_YOU_DOOR_LABELS: Readonly<Record<NeedsYouDoor, string>> = {
  "pod-admin:settings/review#github-push": "Open the setting",
  "pod-admin:code-host/connect": "Connect your code host",
  "pod-admin:settings/control-plane": "Open the setting",
  "pod-admin:settings/updates": "Update the pod",
  "cp:mint-enabled": "Open the setting",
  "session:hand-off": "Hand to another agent",
  "session:cancel": resolveActionLabel("cancel", "imperative"),
  "session:open": resolveActionLabel("open", "imperative"),
  "session:review": resolveActionLabel("review", "imperative"),
  "proposal:review": resolveActionLabel("review", "imperative"),
  "access-request:allow": resolveActionLabel("allow", "imperative"),
  "invite:accept": resolveActionLabel("accept", "imperative"),
  "goals:convert": resolveActionLabel("review", "imperative"),
  "target:open": resolveActionLabel("open", "imperative"),
  "link:open": resolveActionLabel("open", "imperative"),
  "decision:accept": resolveActionLabel("accept", "imperative"),
  "pod-admin:health": "Open Pod health",
  "connections:open": "Open connections",
  "capabilities:updates": "See updates",
};

/** A row whose action is a door (`NeedsYouAction`): its buttons, keys not URLs. */
export interface LensRowDoorAct {
  door: NeedsYouDoor;
  /** The primary button's words, as the pod sent them. */
  label: string;
  /** The smaller buttons beside it; empty = none. */
  secondary: { door: NeedsYouDoor; label: string }[];
  /** What the primary door opens when the row's target is not it (`NeedsYouAction.ref`). */
  ref?: string;
}

export interface LensRow {
  /** Stable React key. */
  key: string;
  cls: AttentionClass;
  /** Feed `resolveUnitState` — the mark is the shared state, never a hand-picked tone. */
  state: UnitStateInput;
  /** Object kind for the noun + icon (`proposal`, `session`, `owed`, an entity slug…). */
  objectKind: string;
  title: string;
  /** The EXACT ask ("Answer: backup target"), never a generic label. Null = none. */
  reason: string | null;
  /**
   * The ask's longer description (an owed slot's `why`) — disclosed on the
   * row on demand, never drawn as the reason chip (dogfood 2026-10-05: long
   * grey prose in the reason slot). Absent = none.
   */
  detail?: string | null;
  /**
   * The two answers of a CONFIRM ask, with the ask's own words ("Yes, ship
   * it" / "No, wait"): a row draws them as its yes / no buttons, so the
   * person answers without opening it. Absent = not a confirm ask (a choose,
   * a form, a secret and the rest answer on their own page).
   */
  answers?: LensRowAnswer[];
  /**
   * The row's action when it is a door (`Signal.action`): the primary button
   * and its smaller siblings. Each host maps a door to its own route. Not
   * `door` (where the row itself opens). Absent = an answer, or an older pod.
   */
  act?: LensRowDoorAct;
  /**
   * WHAT MOVES when the person answers — an owed slot's "Unblocks …" line
   * (decision E; the pod's `Signal.unblocks`, `effectiveSlotUnblocks`).
   * Absent = nothing says; draw nothing.
   */
  unblocks?: string;
  /**
   * The THING an owed ask holds up, with its status now and the status it
   * cannot reach until the person answers (the pod's `Signal.blocks`, named
   * under the reader's entity floor). Absent = the ask names no thing.
   */
  blocks?: NeedsYouBlocks;
  /**
   * The KIND of ask, as a glyph key (`needsYouReasonOf`: decision · ask ·
   * review · failure · an owed slot's blocker) — drawn as the row's reason
   * mark when the list mixes reasons (`lensRowsAnatomy(rows).reason`); the
   * state keeps the tone. Absent = not a needs-you item row.
   */
  reasonKind?: string;
  /**
   * The kind of object a decision acts on (`Signal.subjectKind`: "tool", a
   * profile slug), so a list of approvals tells its rows apart by the kind's
   * own icon. Absent = the pod does not say (an older pod, or not a proposal).
   */
  subjectKind?: string;
  /** "and N more like it" when the row stands for N+1 identical things ("ran N times" for a rule, `repeatLabel`), or "N asks" for an owed card that answers N asks of one cause; else null. */
  repeat: string | null;
  /** Provenance. Pass through `visibleSource(row, scope)` before drawing it. */
  source: LensSource | null;
  /**
   * The GOAL (track) the row's session serves (the pod's `Signal.goal`):
   * what the question is for, drawn as a door to the goal. Absent = none.
   */
  goal?: LensRowGoal | null;
  /** The picture the row leads with (the pod's `Signal.hero`). Absent = none. */
  hero?: LensRowHero | null;
  /**
   * WHO asked — the one agent that filed it ("from Scout"), drawn as a door
   * to the agent's page. Absent / null = unknown, several, or a person.
   */
  by?: LensRowBy | null;
  /**
   * WHAT raised it when no agent did — drawn as a door in the `by` slot.
   * Never both: a named asker wins (`askCardView`'s asker).
   */
  cause?: LensRowCause | null;
  /** When it happened (ISO), for the age. Null = unknown (no age is drawn). */
  occurredAt: string | null;
  /**
   * Its deliverables, counted — a Happening session's labelled rail
   * (`lensRowProgress`). Absent = nothing measurable (no rail, never 0%).
   */
  progress?: { done: number; total: number } | null;
  /** At most ONE inline verb. Null = the row itself is the door. */
  verb: LensVerb | null;
  /** Where the row opens. Null = nothing addressable (the row is plain). */
  door: LensDoor | null;
  /** Units this row stands for (a session card's items) — what caps count. */
  count: number;
  /**
   * An agent raised it and the row cannot NAME it (the signal's `ai`
   * category, no `by`): the unnamed AI provenance mark. Never on an owed ask
   * (its asker is named, its cause is named, or nothing is drawn), never
   * beside a `by` that already says it, never on a Proposed row, whose lane
   * heading already carries it. Same name and meaning as `LensOutput.byAgent`.
   */
  byAgent?: boolean;
  /**
   * When an ephemeral ask stops being answerable (ISO) — occurredAt + the
   * server's `lifetimeHours`, never a lifetime this module invented. Read
   * with `lensRowExpiry`. Absent / null = it never expires.
   */
  expiresAt?: string | null;
}

/**
 * A row's height step — the SAME three steps on web (`--synap-row-*`) and
 * relay (`synapNative.row`): `nav` 32 (sidebar), `index` 40 (a long list),
 * `lens` 48 (a lens section, the default). A `happened` row is compact at
 * every density.
 */
export type LensRowDensity = "nav" | "index" | "lens";

/** Density → the design-token row step (`synapNative.row[...]`, `--synap-row[-…]`). */
export const LENS_ROW_STEP: Record<
  LensRowDensity,
  "compact" | "default" | "roomy"
> = {
  nav: "compact",
  index: "default",
  lens: "roomy",
};

/** The step a row of `cls` takes at `density` (happened is always compact). */
export function lensRowStep(
  density: LensRowDensity,
  cls: AttentionClass
): "compact" | "default" | "roomy" {
  return cls === "happened" ? "compact" : LENS_ROW_STEP[density];
}

/**
 * An agent is working on this thing NOW — the ONE AI mark a thing row or card
 * wears (board C's "being worked"). `by` is the agent's display name.
 */
export interface LensBeingWorked {
  by?: string | null;
  /** The session doing it — the mark's door. Absent = not addressable. */
  sessionId?: string;
}

/** One open session on a thing, as `lifecycle.board` reports it (`workedBy`). */
export interface LensWorkedByEntry {
  sessionId: string;
  kind: "session" | "worker";
  /** Working RIGHT NOW (the "Working now" rule). */
  live: boolean;
}

/**
 * A board item's `workedBy` → the being-worked mark, or null. Only a LIVE
 * session marks the thing: an open session nobody is working right now is not
 * "being worked". `sessionId` is the mark's door (the live session, first).
 */
export function lensBeingWorkedOf(
  workedBy: readonly LensWorkedByEntry[] | null | undefined
): (LensBeingWorked & { sessionId: string }) | null {
  const live = workedBy?.find((w) => w.live);
  return live ? { sessionId: live.sessionId } : null;
}

/** The being-worked mark's spoken name — one phrase for web and relay. */
export function lensBeingWorkedLabel(worked: LensBeingWorked): string {
  return worked.by
    ? `${worked.by} is working on this`
    : "An agent is working on this";
}

function verb(action: string): LensVerb {
  return { action, label: resolveActionLabel(action, "imperative") };
}

function iso(at: string | Date | null | undefined): string | null {
  if (!at) return null;
  const d = at instanceof Date ? at : new Date(at);
  return Number.isFinite(d.getTime()) ? d.toISOString() : null;
}

/** The fields of a needs-you `Signal` a lens row reads (structural). */
export interface LensNeedsYouSignal extends GroupableSignal {
  /** `proposal-cluster`: the kind of object the proposal acts on (the pod's `Signal.subjectKind`). */
  subjectKind?: string | null;
  /** `owed-slot`: what the answer unblocks (`Signal.unblocks`). */
  unblocks?: string | null;
  /** The goal (track) the row's session serves (`Signal.goal`). */
  goal?: LensRowGoal | null;
  /** `owed-slot`: the picture its ask shows (`Signal.hero`). */
  hero?: LensRowHero | null;
  /** `owed-slot`: the thing the ask holds up (`Signal.blocks`). */
  blocks?: NeedsYouBlocks | null;
  title: string;
  category?: string | null;
  /** Notification registry type — `placeSignal` reads it for the banner rule. */
  notificationType?: string | null;
  target?: LensDoor | null;
  /** A page of the pod it opens when it is about no object (the pod's `Signal.link`). */
  link?: string | null;
  /**
   * The row's one line of reason: an `owed-slot`'s description of what is
   * missing, or why nobody runs a `session-permission` row.
   */
  why?: string | null;
  /** WHAT the person can do (`Signal.action`); absent on an older pod. */
  action?: NeedsYouAction | null;
  /** `session-permission` (`agent_not_running`): the agent nobody runs. */
  notRunningAgent?: { agentUserId: string; name: string | null } | null;
  /** `owed-slot`: the slot's own kind; a criterion slot takes the review verb. */
  slotKind?: string | null;
  /** Ephemeral lifetime the SERVER carries with the class; null = never expires. */
  lifetimeHours?: number | null;
  /** `capture`: what the capture owes — an answer, or a filing decision. */
  captureStatus?: "needs_answer" | "suggested" | null;
  /** `access-request`: who asks for access, and from where. */
  access?: NeedsYouAccessRequest | null;
  /** `space-invite`: the invite the row's Accept and Decline act on. */
  invite?: NeedsYouInvite | null;
  /** `convertible-goals`: the entities the card's "Make them goals" reviews. */
  convertible?: NeedsYouConvertibleGoals | null;
  /**
   * `proposal-cluster`: the ONE agent that filed every member; `owed-slot`:
   * the agent that asked it, when the pod can name it (the pod's `Signal.by`).
   */
  by?: LensRowBy | null;
  /** `owed-slot`: HOW the person answers — read for the card's heading. */
  ask?: Ask | null;
  /** `owed-slot`: what raised it when no agent did. */
  askCause?: AskCause | null;
  /** `owed-slot`: kept owed past its session — its fate reads it. */
  keptOwedAt?: string | null;
  /** `owed-slot`: a criterion slot's key — the card's cause when no agent asked. */
  criterionKey?: string | null;
  /** `owed-slot`: a param slot's param — the card's cause when no agent asked. */
  paramName?: string | null;
  /** `owed-slot`: a relayed answer waiting for the tap — its own clock. */
  pendingRelay?: AskCardPendingRelay | null;
  /**
   * What kind of wait the row is (`WAIT_KINDS`), stamped by the pod on the
   * rows that wait on the person (`owed-slot` by its blocked reason,
   * `proposal-cluster` `approval`, `draft-asks` `answer`, `session-review`
   * `try_it`). Its mark is THE wait-kind map's (`unitStateInputOfWaitKind`);
   * absent (an older pod, any other kind) or unknown, the row keeps its
   * kind's own state. A string, not `WaitKind`: a newer pod may name a kind
   * this build does not know.
   */
  waitKind?: string | null;
}

/** A work-broke notification: ONE rule, owned by the Inbox buckets (`needs-you/buckets.ts`). */
export { isFailureSignal };

/** The generic reason the lens rejects as a chip — the row's verb already says it. */
const GENERIC_BLOCKED_REASON = "decision";

/** The owed slot waits on a choice only the person can make. */
function isPersonDecision(reason: string | null | undefined): boolean {
  return reason?.trim().toLowerCase() === GENERIC_BLOCKED_REASON;
}

/** The notification category agent-originated work wears (`NOTIFICATION_CATEGORY_LABELS.ai`). */
const AGENT_CATEGORY = "ai";

function expiresAt(
  at: string | Date | null | undefined,
  lifetimeHours: number | null | undefined
): string | null {
  if (lifetimeHours == null || !Number.isFinite(lifetimeHours)) return null;
  const start = iso(at);
  return start
    ? new Date(Date.parse(start) + lifetimeHours * 3_600_000).toISOString()
    : null;
}

/** Inside this much time left, an expiring ask reads urgent (danger tone). */
export const LENS_EXPIRY_URGENT_MS = 60 * 60_000;

/** A row's expiry as its age slot reads it. */
export interface LensRowExpiry {
  /** "Expires in 2h" · "Expires in 22m" · "Expired". */
  label: string;
  /** ≤ `LENS_EXPIRY_URGENT_MS` left, or already expired — the danger tone. */
  urgent: boolean;
  expired: boolean;
}

/**
 * The age slot's EXPIRY variant — web and relay read this, never their own
 * countdown. Null when the row never expires (or its instant is unreadable).
 */
export function lensRowExpiry(
  row: Pick<LensRow, "expiresAt">,
  now: number = Date.now()
): LensRowExpiry | null {
  if (!row.expiresAt) return null;
  const end = Date.parse(row.expiresAt);
  if (!Number.isFinite(end)) return null;
  const left = end - now;
  if (left <= 0)
    return {
      label: resolveStatusLabel("expired"),
      urgent: true,
      expired: true,
    };
  return {
    label: `Expires in ${ageSpan(left)}`,
    urgent: left <= LENS_EXPIRY_URGENT_MS,
    expired: false,
  };
}

/**
 * A pending proposal's fate on silence as ONE sentence (`proposalFate`,
 * `../proposals/fate.ts`) — the "If you ignore it" line every surface draws.
 * An expiry reads exactly as the row's age slot does ({@link lensRowExpiry}),
 * so the two can never show different countdowns. Copy, not vocabulary: no
 * fate kind is a stored value; the words are `FATE_COPY`, shared with the
 * ask card.
 */
export function proposalFateLine(
  fate: ProposalFate,
  now: number = Date.now()
): string {
  switch (fate.kind) {
    case "expires": {
      const expiry = lensRowExpiry({ expiresAt: fate.expiresAt }, now);
      if (!expiry) return FATE_COPY.untilDecided;
      return fate.orSessionEnd && !expiry.expired
        ? FATE_COPY.orSessionEnd(expiry.label)
        : expiry.label;
    }
    case "dies_with_session":
      return FATE_COPY.endsWithSession;
    case "until_decided": {
      // An ageing request is never "until you decide": it ends on a date.
      const ends = fate.endsAt ? shortDate(fate.endsAt) : null;
      return ends ? FATE_COPY.endsOn(ends) : FATE_COPY.untilDecided;
    }
    case "review_later": {
      const since = shortDate(fate.since);
      return since ? FATE_COPY.reviewLaterSince(since) : FATE_COPY.reviewLater;
    }
  }
}

/**
 * The "If you ignore it" sentence: what silence DOES, where
 * {@link proposalFateLine} names where the item stands. Review later says
 * the row is out of the count and ends unanswered (or only that it is out of
 * the count, when nothing ends it); `objectWork` still waiting
 * says it leaves the count after the Review later clock and then ends
 * (`proposalClass` is the display row's, the class the fate rule reads), a
 * message to send outside says only that it ends (it never leaves the count),
 * and a gate keeps its line (it never ends unanswered: `agesOutUnanswered`).
 * Every other fate's line already is its consequence.
 */
export function proposalFateConsequence(
  fate: ProposalFate,
  opts: {
    proposalClass?: string | null;
    /** The display row's type: a message to send outside, or a gate. */
    proposalType?: string | null;
    /** Something waits on it: it never ends unanswered. */
    waits?: boolean | null;
    now?: number;
  } = {}
): string {
  // It ends when the server stamped its end (the end clock,
  // `unansweredEndsAt`), or, from a door that stamps none, when its class ages.
  const ends =
    (fate.kind === "review_later" || fate.kind === "until_decided") &&
    (fate.endsAt != null ||
      agesOutUnanswered({
        proposalClass: opts.proposalClass,
        proposalType: opts.proposalType,
        waits: opts.waits,
      }));
  if (fate.kind === "review_later")
    return ends
      ? FATE_COPY.reviewLaterIfIgnored
      : FATE_COPY.reviewLaterKeptIfIgnored;
  if (fate.kind === "until_decided" && ends) {
    return isOutboundSendProposal(opts.proposalType)
      ? FATE_COPY.endsIfIgnored
      : FATE_COPY.leavesCountIfIgnored;
  }
  return proposalFateLine(fate, opts.now);
}

/**
 * What a section's ONE polite live region says when rows come and go — COUNTS
 * only, never every row ("Needs you: 1 new, 2 cleared"). Web (`LensRowList`)
 * and relay (`LensSection`, `announceForAccessibility`) speak this one string.
 * Null when nothing changed (never announce a no-op).
 */
export function lensRowsChangeMessage(
  label: string,
  { added, removed }: { added: number; removed: number }
): string | null {
  const parts: string[] = [];
  if (added > 0) parts.push(`${added} new`);
  if (removed > 0) parts.push(`${removed} cleared`);
  return parts.length > 0 ? `${label}: ${parts.join(", ")}` : null;
}

/** The criterion slot kind (`CRITERION_SLOT_KIND`) — a grade owed, not an answer. */
const CRITERION_SLOT = "criterion";

/**
 * How many things ONE item row stands for: a proposal cluster's members (at
 * least one), one for every other kind. A session card sums the same count.
 */
function itemCount(s: LensNeedsYouSignal): number {
  return s.kind === "proposal-cluster" ? Math.max(1, s.count) : 1;
}

/**
 * "3 asks": the asks of one cause merged into this owed card (`Signal.count`),
 * this one included. Not `repeatLabel`: an owed slot is never a repeat, and the
 * request counts read `repeatOf`.
 */
function mergedAsksLabel(s: LensNeedsYouSignal): string | null {
  return s.kind === "owed-slot" && (s.count ?? 1) > 1
    ? `${s.count} asks`
    : null;
}

/**
 * An item row's state. A known `waitKind` wears THE wait-kind map's mark
 * (`unitStateInputOfWaitKind`), so an owed slot waiting on their reply reads
 * `with_them`, not your turn. The map says ONE of a thing; a row standing for
 * several ({@link itemCount}) scales the count the map already set, so no
 * second kind → state table says which field counts. Absent or unknown, the
 * kind's own state ({@link itemShape}) stays — never `unreadable`: an older
 * pod stamps no kind, and its rows were readable before.
 */
function itemState(
  s: LensNeedsYouSignal,
  ownState: UnitStateInput
): UnitStateInput {
  if (!isWaitKind(s.waitKind)) return ownState;
  const input = unitStateInputOfWaitKind(s.waitKind);
  const n = itemCount(s);
  const scaled = (v: number | null | undefined) => (v ? v * n : v);
  return {
    ...input,
    owedFromYou: scaled(input.owedFromYou),
    pendingDecisions: scaled(input.pendingDecisions),
  };
}

/**
 * Every kind the pod's `signals.list` names (`SignalKind`). The pod holds the
 * two equal at compile time (`signals/signal-kind-lens.ts`), so a new kind
 * fails that build until it is listed here, and {@link itemShape} then fails
 * this one until it has a case.
 */
export type LensSignalKind =
  | "proposal-cluster"
  | "notification"
  | "event"
  | "activity"
  | "live-session"
  | "rule-run"
  | "output"
  | "owed-slot"
  | "draft-asks"
  | "session-review"
  | "session-permission"
  | "capture"
  | "access-request"
  | "space-invite"
  | "convertible-goals";

type ItemShape = Pick<LensRow, "state" | "objectKind" | "reason" | "verb">;

/** A notification, or a row of a kind this build does not know. */
function noticeShape(s: LensNeedsYouSignal): ItemShape {
  if (isFailureSignal(s)) {
    // Work broke: the failed mark, and the verb that opens the run.
    return {
      state: { failed: true },
      objectKind: s.target?.kind ?? "run",
      reason: null,
      verb: verb("open"),
    };
  }
  // The row is the door; its verb comes from its action, never invented.
  return {
    state: { owedFromYou: 1 },
    objectKind: s.target?.kind ?? "notification",
    reason: null,
    verb: null,
  };
}

function itemShape(s: LensNeedsYouSignal): ItemShape {
  // A newer pod may name a kind this build lacks: it lands in `default`.
  const kind = s.kind as LensSignalKind;
  switch (kind) {
    case "owed-slot":
      return {
        state: { owedFromYou: 1 },
        objectKind: "owed",
        // The title IS the ask (the slot's label); the chip only names a
        // SPECIFIC obstacle ("Credential missing"). "Human decision" is the
        // generic chip the lens rejects — the verb already says "Decide" —
        // and the agent's `why` is a description, so it goes to `detail`.
        reason:
          s.blockedReason &&
          s.blockedReason.toLowerCase() !== GENERIC_BLOCKED_REASON
            ? resolveBlockedReasonLabel(s.blockedReason) || null
            : null,
        verb:
          s.slotKind === CRITERION_SLOT
            ? verb("review")
            : isPersonDecision(s.blockedReason)
              ? // Its reason mark says "Decision", so its button says Decide;
                // the act is still the answer's (relay routes on `answer`).
                {
                  action: "answer",
                  label: resolveActionLabel("decide", "imperative"),
                }
              : verb("answer"),
      };
    case "proposal-cluster":
      return {
        state: { pendingDecisions: itemCount(s) },
        objectKind: "proposal",
        reason: null,
        verb: verb("approve"),
      };
    case "session-review":
      // A review is a judgement: `needs_review` (scales), the state a pending
      // decision wears — the two share a tone and differ by glyph.
      return {
        state: { pendingDecisions: 1 },
        objectKind: "session",
        reason: null,
        verb: verb("review"),
      };
    case "capture":
      // A capture that owes the person something: the open question takes
      // the answer verb; unfiled suggestions take the file verb. The chip is
      // the capture-list status word ("Needs your answer" / "Suggested").
      return {
        state: { owedFromYou: 1 },
        objectKind: "capture",
        reason: s.captureStatus ? resolveStatusLabel(s.captureStatus) : null,
        verb: verb(s.captureStatus === "needs_answer" ? "answer" : "file"),
      };
    case "access-request":
      // A broken tool connection: nothing to decide, one act owed — sign in
      // again. The pod stamps its wait kind (`access`), so its state is the
      // wait-kind map's; this is the fallback for a row without one.
      if (s.access?.subject === "capability") {
        return {
          state: { owedFromYou: 1 },
          objectKind: "capability",
          reason: null,
          verb: verb("reconnect"),
        };
      }
      // Someone outside asks to be let in (an issuer, an app's origin): a
      // decision, worn like a pending proposal. The noun is WHAT would be
      // trusted, never the request record; the pod names the asker in the
      // title, so no chip repeats it.
      return {
        state: { pendingDecisions: 1 },
        objectKind: s.access?.subject ?? "application",
        reason: null,
        verb: verb("review"),
      };
    case "space-invite":
      // An invite to another space of this pod: a decision only the person
      // makes, worn like a pending proposal. The pod names the space in the
      // title; the chip says the role it grants. Accept is the row's verb
      // (Decline sits beside it, drawn by the host); no door — not a member
      // yet, there is no page to open before Accept.
      return {
        state: { pendingDecisions: 1 },
        objectKind: "workspace",
        reason: s.invite?.role
          ? `Invited as ${humanizeToken(s.invite.role)}`
          : null,
        verb: verb("accept"),
      };
    case "convertible-goals":
      // The pod's one "Make them goals" card (D-3): a decision only the person
      // makes. The title says how many and from where; the verb opens the
      // short review list the host draws (one row per entity, a door to each)
      // — it never converts on its own. No door: the card is not one page.
      return {
        state: { pendingDecisions: 1 },
        objectKind: "track",
        reason: null,
        verb: verb("track.make_goals"),
      };
    case "draft-asks":
      return {
        // Not accepted yet ⇒ nothing has happened in it: `not_started`, never
        // `working` (an agent drafted it; nobody is at it). A pod that stamps
        // its `answer` wait kind makes it your turn instead (`itemState`).
        state: { everStarted: false },
        objectKind: "session",
        // No ask count: since the founder decision of 2026-10-22 a draft's
        // asks are Needs-you rows of their own (blocking), and this row is the
        // draft to accept or reject. A chip here would count them twice.
        reason: null,
        verb: verb("accept"),
      };
    case "session-permission":
      // A session waiting on the person: its line is the row's `why`, its
      // button the row's action.
      return {
        state: { owedFromYou: 1 },
        objectKind: "session",
        reason: null,
        verb: null,
      };
    case "notification":
    case "event":
    case "activity":
    case "live-session":
    case "rule-run":
    case "output":
      return noticeShape(s);
    default: {
      // Compile-time: every known kind has a case above.
      const unknown: never = kind;
      void unknown;
      return noticeShape(s);
    }
  }
}

/** The row's door action as its buttons; null for an answer, or none. */
function doorActOf(s: LensNeedsYouSignal): LensRowDoorAct | null {
  const action = s.action;
  if (action?.kind !== "door") return null;
  return {
    door: action.door,
    label: action.label,
    secondary: (action.secondary ?? []).map((door) => ({
      door,
      label: NEEDS_YOU_DOOR_LABELS[door] ?? resolveActionLabel("open"),
    })),
    ...(action.ref ? { ref: action.ref } : {}),
  };
}

/**
 * The two buttons of a yes / no: the row's own action when it answers, else
 * (an older pod) the ask card's. A choose answers where the ask opens.
 */
function confirmAnswersOf(
  s: LensNeedsYouSignal,
  card: { answers: readonly LensRowAnswer[] } | null
): LensRowAnswer[] | null {
  const answers: LensRowAnswer[] =
    s.action?.kind === "answer"
      ? s.action.answers.map((a) => ({
          key: a.key,
          label: a.label,
          recommended: a.recommended,
          tone: a.tone === "success" ? "positive" : "neutral",
        }))
      : (card?.answers ?? []).map((a) => ({
          key: a.key,
          label: a.label,
          recommended: a.recommended,
          tone: a.tone,
        }));
  return isConfirmAnswers(answers) ? answers : null;
}

/** A row's goal, when the pod named one with an id and a name. */
function goalOf(s: LensNeedsYouSignal): LensRowGoal | null {
  const g = s.goal;
  return g?.id && g.name?.trim() ? { id: g.id, name: g.name.trim() } : null;
}

/** A session card's goal: the first of its items that names one. */
function sessionGoalOf(
  items: readonly LensNeedsYouSignal[]
): LensRowGoal | null {
  for (const s of items) {
    const g = goalOf(s);
    if (g) return g;
  }
  return null;
}

/**
 * The row's named asker. An owed ask's is the card's (`askCardView`), and it
 * opens the session it asked in; anything else keeps the agent's page.
 */
function rowAsker(
  s: LensNeedsYouSignal,
  asker: AskCardAsker | null
): LensRowBy | null {
  if (s.kind === "session-permission" && s.notRunningAgent?.name?.trim()) {
    // Who it was handed to and is not running it.
    return {
      kind: "agent",
      id: s.notRunningAgent.agentUserId,
      label: s.notRunningAgent.name.trim(),
    };
  }
  if (s.kind !== "owed-slot") {
    return s.by?.label
      ? { kind: "agent", id: s.by.id, label: s.by.label }
      : null;
  }
  if (asker?.kind !== "agent" || !s.by) return null;
  return {
    kind: "agent",
    id: s.by.id,
    label: asker.name,
    ...(asker.sessionId
      ? { door: { kind: "session", id: asker.sessionId } }
      : {}),
  };
}

/** A confirm ask's two answers (yes and no), never a choose's options. */
function isConfirmAnswers(answers: readonly { key: string }[]): boolean {
  return (
    answers.length === 2 &&
    answers[0]?.key === ASK_CONFIRM_KEYS.yes &&
    answers[1]?.key === ASK_CONFIRM_KEYS.no
  );
}

/**
 * A needs-you ROW (from `needsYouRows`) as a lens row of class `cls`
 * (`blocking`, or `proposed` for the drafts `partitionNeedsYou` set aside).
 *
 *   item    → the signal's own row; its session is the provenance source.
 *   session → ONE row naming the session, counting what it owes by kind
 *             (`needsYouCountsLabel`), opening the session.
 */
export function lensRowOfNeedsYou<T extends LensNeedsYouSignal>(
  row: NeedsYouRow<T>,
  cls: AttentionClass
): LensRow {
  if (row.kind === "item") {
    const s = row.signal;
    const shape = itemShape(s);
    const card =
      s.kind === "owed-slot"
        ? askCardView(askCardSlotOf(s), {
            sessionId: row.session?.id ?? null,
          })
        : null;
    const asker = card?.asker ?? null;
    const by = rowAsker(s, asker);
    const causeRef = asker?.kind === "cause" ? asker.cause.ref : undefined;
    const cause: LensRowCause | null =
      asker?.kind === "cause"
        ? {
            label: asker.label,
            door: causeRef ? { kind: causeRef.kind, id: causeRef.id } : null,
          }
        : null;
    const act = doorActOf(s);
    const answers = confirmAnswersOf(s, card);
    // An owed slot's `why` is a description: it stays the row's `detail`
    // (dogfood 2026-10-05: no long prose in the reason slot).
    const why = s.kind === "owed-slot" ? null : s.why?.trim() || null;
    return {
      key: row.key,
      cls,
      ...shape,
      reason: why ?? shape.reason,
      verb: shape.verb ?? (act ? { action: "open", label: act.label } : null),
      ...(act ? { act } : {}),
      // A draft's pod title is a sentence ("X started <goal>") whose
      // "started" contradicts its `not_started` mark: the row names the WORK
      // and the mark says where it stands. Its asks are their own Needs-you
      // rows (founder decision 2026-10-22).
      title:
        s.kind === "draft-asks"
          ? s.sessionTitle?.trim() || s.sessionGoal?.trim() || s.title
          : card
            ? card.heading
            : s.title,
      // The wait kind's mark when the pod stamped one (`itemState`).
      state: itemState(s, shape.state),
      // An owed slot's title and detail are the ask card's (`askCardView`):
      // the question once, and its `why` only when it adds.
      ...(card?.context ? { detail: card.context } : {}),
      ...(answers ? { answers } : {}),
      ...(s.kind === "owed-slot" && s.unblocks?.trim()
        ? { unblocks: s.unblocks.trim() }
        : {}),
      ...(s.kind === "owed-slot" && s.blocks ? { blocks: s.blocks } : {}),
      reasonKind: needsYouReasonOf(s),
      ...(s.subjectKind?.trim() ? { subjectKind: s.subjectKind.trim() } : {}),
      repeat: mergedAsksLabel(s) ?? repeatLabel(s),
      source: row.session
        ? {
            kind: "session",
            id: row.session.id,
            label: row.session.title ?? "",
          }
        : null,
      ...(goalOf(s) ? { goal: goalOf(s) } : {}),
      ...(s.hero?.id ? { hero: s.hero } : {}),
      ...(by ? { by } : {}),
      ...(cause ? { cause } : {}),
      occurredAt: iso(s.occurredAt),
      door: s.target ?? null,
      count: 1,
      // An agent ASKED — never a failure an agent merely suffered — and the
      // row cannot say which. An owed ask names its asker or cause, or nothing.
      byAgent:
        s.kind !== "owed-slot" &&
        !by &&
        s.category === AGENT_CATEGORY &&
        !isFailureSignal(s),
      expiresAt: expiresAt(s.occurredAt, s.lifetimeHours),
    };
  }
  // A STOPPED session (decision E1, `needsYouRows().folds.stopped`): no agent
  // moved it for 7 days. Its row is the SESSION, never one of its asks — the
  // quiet mark, and its one verb "Resume or close", which opens it.
  if (row.verbs?.length) {
    return {
      key: row.key,
      cls,
      state: { idle: true, everStarted: true },
      objectKind: "session",
      title: row.title ?? "",
      reason: needsYouCountsLabel(row.counts),
      repeat: null,
      source: null,
      occurredAt: iso(row.newestAt),
      verb: verb(STOPPED_SESSION_VERB),
      door: { kind: "session", id: row.sessionId },
      count: row.items.length,
    };
  }
  const owed = row.items.filter((s) => s.kind === "owed-slot").length;
  const decisions = row.items
    .filter((s) => s.kind === "proposal-cluster")
    .reduce((n, s) => n + itemCount(s), 0);
  return {
    key: row.key,
    cls,
    state:
      owed > 0
        ? { owedFromYou: owed }
        : decisions > 0
          ? { pendingDecisions: decisions }
          : { owedFromYou: row.items.length },
    objectKind: "session",
    title: row.title ?? "",
    reason: needsYouCountsLabel(row.counts),
    repeat: null,
    // The card IS the session: its own source would repeat its title.
    source: null,
    // Its items share its session, so its goal.
    ...(sessionGoalOf(row.items) ? { goal: sessionGoalOf(row.items) } : {}),
    // The picture of its first ask that shows one, as the session's card.
    ...(row.items.find((s) => s.hero?.id)?.hero
      ? { hero: row.items.find((s) => s.hero?.id)!.hero }
      : {}),
    occurredAt: iso(row.newestAt),
    // The card stands for several asks of one session and opens it: its one
    // verb is "Review N" — never a lead item's Approve / Answer, which the
    // card cannot perform in place.
    verb: {
      action: "review",
      label: `${resolveActionLabel("review", "imperative")} ${row.items.length}`,
    },
    door: { kind: "session", id: row.sessionId },
    count: row.items.length,
  };
}

/** A unit of work an agent is on right now (the shared "working now" rule decided that). */
export interface LensHappeningInput {
  id: string;
  title: string;
  objectKind: string;
  door: LensDoor | null;
  source: LensSource | null;
  /** When the work started — the age reads as elapsed. */
  startedAt: string | Date | null;
  /** The now-line (`deriveRunActivity(...).nowLine.text`), when known. */
  nowLine?: string | null;
  /**
   * Its deliverables, counted (`tallyDeliverables`) — the row's progress
   * rail. Absent / a zero total = nothing measurable: no rail, never 0%.
   */
  progress?: { done: number; total: number } | null;
}

/** A row's progress, ready to draw: the rail's fill and its words. */
export interface LensRowProgress {
  /** 0–100, through THE rail rule (`resolveUnitState`). */
  pct: number;
  /** "2 of 3 done" — every rail carries it (ui-composition §10: never a bare bar). */
  label: string;
}

/**
 * A row's deliverables as a labelled rail, or null when it has nothing
 * measurable. One rule for web and relay. Reads `row.progress` only — never
 * `row.state.progress`, which means other things on other rows (a session's
 * 0–100, a project's closed sessions).
 */
export function lensRowProgress(
  row: Pick<LensRow, "progress">
): LensRowProgress | null {
  const p = row.progress;
  if (!p || p.total <= 0) return null;
  const done = Math.max(0, Math.min(p.done, p.total));
  const rail = resolveUnitState({
    running: true,
    progress: { done, total: p.total },
  }).rail;
  return { pct: rail.pct ?? 0, label: `${done} of ${p.total} done` };
}

/** A Happening row: live state, the now-line as its reason, no verb (it opens). */
export function lensRowOfHappening(input: LensHappeningInput): LensRow {
  return {
    key: input.id,
    cls: "happening",
    state: { running: true },
    objectKind: input.objectKind,
    title: input.title,
    reason: input.nowLine?.trim() || null,
    repeat: null,
    source: input.source,
    occurredAt: iso(input.startedAt),
    verb: null,
    door: input.door,
    count: 1,
    ...(input.progress && input.progress.total > 0
      ? { progress: { done: input.progress.done, total: input.progress.total } }
      : {}),
  };
}

/** A session on a path (a `projects.path` row) — what its lens row reads. */
export interface LensPathSessionInput extends PathRowFacts {
  id: string;
  title: string;
  /** The row's ONE fact the mark cannot carry (the path's next move). */
  reason?: string | null;
  /** When it last moved — the quiet age. */
  occurredAt?: string | Date | null;
  /** Its project / track, a small door — hidden by the row's own scope. */
  source?: LensSource | null;
}

/**
 * A session on a project / track path as THE lens row (`AttentionRow`) — the
 * one session row of the track page, the project sidebar and Relay's path
 * rows. The mark is THE path-row door (`pathRowSessionFact` →
 * `sessionRowInput`), so a blocked session reads `blocked` and a draft never
 * reads "needs you" on any of them. The class follows the mark: working ⇒
 * Happening, your turn ⇒ Blocking, anything else ⇒ Happened.
 */
export function lensRowOfPathSession(input: LensPathSessionInput): LensRow {
  const state = sessionRowInput(pathRowSessionFact(input));
  const view = resolveUnitState(state);
  const cls: AttentionClass =
    view.state === "working"
      ? "happening"
      : view.state === "needs_you" || view.state === "needs_review"
        ? "blocking"
        : "happened";
  return {
    key: input.id,
    cls,
    state,
    objectKind: "session",
    title: input.title,
    reason: input.reason?.trim() || null,
    repeat: null,
    source: input.source ?? null,
    occurredAt: iso(input.occurredAt ?? null),
    verb: null,
    door: { kind: "session", id: input.id },
    count: 1,
  };
}

/** A session list row (`focusSessions.list` / `browse`) — what its lens row reads. */
export interface LensSessionInput {
  id: string;
  title: string;
  status?: string | null;
  /** THE needs-you facts; absent / null ⇒ the owed read is not claimed. */
  unitFacts?: NeedsYouFacts | null;
  progress?: number | null;
  /** D1 liveness — "working" only by the shared rule. Absent ⇒ an older pod. */
  live?: SessionLiveFacts | null;
  /** Title(s) of the session(s) this one waits on, joined. */
  blockedBy?: string | null;
  startedAt?: string | Date | null;
  updatedAt?: string | Date | null;
  closedAt?: string | Date | null;
  /** The row's ONE fact the mark cannot carry. Default: what blocks it. */
  reason?: string | null;
  /** Its project, a small door — hidden by the row's own scope. */
  source?: LensSource | null;
  now?: number;
}

/**
 * ONE session of a session list as THE lens row (`AttentionRow`) — the Work
 * index, a definition's runs, the phone's sessions list. The mark is THE
 * session state (`sessionUnitInput`, D1 included); the class follows it:
 * working ⇒ Happening, owes the person something ⇒ Blocking, anything else ⇒
 * Happened. The age is when it last moved (open) or settled (finished).
 */
export function lensRowOfSession(input: LensSessionInput): LensRow {
  const status = input.status ?? "active";
  const facts = input.unitFacts;
  const blockedBy = input.blockedBy?.trim() || null;
  const state = sessionUnitInput({
    status,
    // No facts on the row = the list did not read them (asked without
    // `nextMove`), not a failed read: `undefined`, never `null`.
    owedFromYou: facts?.owedFromYou,
    pendingDecisions: facts?.pendingDecisions,
    progress: input.progress ?? null,
    blockedBy,
    ...(input.live !== undefined ? { live: input.live } : {}),
    ...(input.now !== undefined ? { now: input.now } : {}),
  });
  const view = resolveUnitState(state);
  const owes =
    (facts?.owedFromYou ?? 0) > 0 || (facts?.pendingDecisions ?? 0) > 0;
  const cls: AttentionClass =
    view.state === "working" ? "happening" : owes ? "blocking" : "happened";
  const at = isTerminalSessionStatus(status)
    ? (input.closedAt ?? input.updatedAt ?? input.startedAt)
    : (input.updatedAt ?? input.startedAt);
  return {
    key: input.id,
    cls,
    state,
    objectKind: "session",
    title: input.title,
    reason:
      input.reason !== undefined
        ? input.reason?.trim() || null
        : blockedBy
          ? `Blocked by ${blockedBy}`
          : null,
    repeat: null,
    source: input.source ?? null,
    occurredAt: iso(at ?? null),
    verb: null,
    door: { kind: "session", id: input.id },
    count: 1,
  };
}

// ── Happened: day-grouped, batched per actor × act × kind ───────────────────

/** One line of the Happened section: one act, or a batch of identical ones. */
export interface HappenedLine {
  key: string;
  actor: ActivityActor;
  /** Vocabulary action token; words = `resolveActivityVerb(action)` (past). */
  action: string;
  /** The objects' kind — the batch's noun ("12 tasks"). */
  objectKind: string;
  /** The ledger rows this line stands for, newest first. ≥ 1. */
  rows: ActivityRow[];
  /** `rows.length`. */
  count: number;
  /** The newest row's instant. */
  occurredAt: string;
}

export interface HappenedDay<L = HappenedLine> {
  /** `YYYY-MM-DD` in the viewer's zone. */
  day: string;
  isToday: boolean;
  lines: L[];
}

// ── Happened: data events (work + data) ─────────────────────────────────────

/**
 * One DATA change — a record created / changed / removed (the `events` log's
 * completed mutation, `signals.list` kind `event`). Synap is work + data:
 * the ledger says what WORK did, this says what the DATA did — "Sync created
 * 101 contacts" is a Happened line like any other.
 */
export interface LensDataEvent {
  id: string;
  /** Vocabulary action token (`create` / `update` / `delete` / `archive` / `restore`). */
  action: string;
  /** The record's kind — an entity's profile slug when the pod named one. */
  objectKind: string;
  /** The record itself, when addressable. */
  door: LensDoor | null;
  /** ISO instant. */
  occurredAt: string;
  /**
   * WHO wrote it when the pod named a writer other than the default API path
   * (`sync`, `automation`, a connector id). A raw token — words through the
   * service-name door (`resolveServiceName`). Null = no distinct writer.
   */
  origin: string | null;
  /**
   * A connection LIFECYCLE event ("Revoked API key", "Synced Gmail · 42 new",
   * "Message from Ada on Telegram") — `parseConnectionEvent`'s line. Absent /
   * null for a record change. Such an event is its own fact: it never batches.
   * Words for either shape: {@link dataLineText}.
   */
  line?: ConnectionEventLine | null;
}

/** One data line: one change, or a batch of identical ones ("Created 101 contacts"). */
export interface HappenedDataLine {
  key: string;
  kind: "data";
  action: string;
  objectKind: string;
  origin: string | null;
  /** Newest first. ≥ 1. */
  events: LensDataEvent[];
  count: number;
  occurredAt: string;
}

/** A Happened line of either kind — what the lens page's Happened draws. */
export type HappenedEntry = HappenedLine | HappenedDataLine;

export function isHappenedDataLine(
  line: HappenedEntry
): line is HappenedDataLine {
  return (line as HappenedDataLine).kind === "data";
}

function actorKey(a: ActivityActor): string {
  if (a.kind === "human") return `human:${a.id}`;
  return `${a.kind}:${a.id ?? a.name ?? "?"}`;
}

/** One newest-first item of a Happened page: a ledger row or a data change. */
export type HappenedItem =
  { kind: "ledger"; row: ActivityRow } | { kind: "data"; event: LensDataEvent };

/**
 * Group a newest-first Happened page — ledger rows AND data changes — by
 * calendar day (viewer's zone) and batch CONSECUTIVE identical acts into one
 * line: same actor × act × kind for the ledger ("Agent updated 12 tasks"),
 * same writer × act × kind for data ("Sync created 101 contacts"). Never
 * re-sorts: a batch is a run, so an act in between splits it — merging across
 * it would move the act the page placed. A failed ledger row never batches
 * (its error is its own fact).
 */
export function batchHappenedItems(
  items: readonly HappenedItem[],
  opts: { timeZone: string; now?: Date }
): HappenedDay<HappenedEntry>[] {
  const today = calendarDayIn(
    (opts.now ?? new Date()).getTime(),
    opts.timeZone
  );
  const days: HappenedDay<HappenedEntry>[] = [];
  for (const item of items) {
    const at =
      item.kind === "ledger" ? item.row.occurredAt : item.event.occurredAt;
    const t = new Date(at).getTime();
    if (!Number.isFinite(t)) continue;
    const day = calendarDayIn(t, opts.timeZone);
    let bucket = days[days.length - 1];
    if (!bucket || bucket.day !== day) {
      bucket = { day, isToday: day === today, lines: [] };
      days.push(bucket);
    }
    const last = bucket.lines[bucket.lines.length - 1];
    if (item.kind === "data") {
      const e = item.event;
      if (
        !e.line &&
        last &&
        isHappenedDataLine(last) &&
        !last.events[0]!.line &&
        last.action === e.action &&
        last.objectKind === e.objectKind &&
        last.origin === e.origin
      ) {
        last.events.push(e);
        last.count += 1;
        continue;
      }
      bucket.lines.push({
        key: e.id,
        kind: "data",
        action: e.action,
        objectKind: e.objectKind,
        origin: e.origin,
        events: [e],
        count: 1,
        occurredAt: e.occurredAt,
      });
      continue;
    }
    const row = item.row;
    if (
      row.outcome !== "failed" &&
      last &&
      !isHappenedDataLine(last) &&
      last.rows[0]!.outcome !== "failed" &&
      actorKey(last.actor) === actorKey(row.actor) &&
      last.action === row.action &&
      last.objectKind === row.object.kind
    ) {
      last.rows.push(row);
      last.count += 1;
      continue;
    }
    bucket.lines.push({
      key: row.id,
      actor: row.actor,
      action: row.action,
      objectKind: row.object.kind,
      rows: [row],
      count: 1,
      occurredAt: row.occurredAt,
    });
  }
  return days;
}

/**
 * The words of a data line — the ONE place a Happened data line becomes text,
 * on every surface. A lifecycle event reads its own line ("Revoked API key",
 * "Synced Gmail · 42 new"); a record change reads `<Verb> <noun>` ("Created
 * person"), a batch `<Verb> <N> <nouns>` ("Created 101 people"). The noun keeps
 * deliberate casing ("API key"), never `toLowerCase()`d into "api key".
 */
export function dataLineText(line: HappenedDataLine): string {
  const lead = line.events[0]!;
  if (lead.line) return lead.line.text;
  const verb = resolveActionLabel(line.action, "past");
  return line.count > 1
    ? `${verb} ${line.count} ${inLineCase(resolveObjectNounPlural(line.objectKind))}`
    : `${verb} ${inLineCase(resolveObjectNoun(line.objectKind))}`;
}

/** A noun inside a sentence: "Person" → "person", "API key" stays. */
function inLineCase(noun: string): string {
  return /^[A-Z][a-z]/.test(noun)
    ? noun.charAt(0).toLowerCase() + noun.slice(1)
    : noun;
}

/** One `events` log row as a reader holds it (`events.read`, the signals read). */
export interface LoggedEvent {
  id: string;
  type: string;
  timestamp: string | Date;
  subjectType?: string | null;
  subjectId?: string | null;
  /** The writer column (`api` = the default path, never named). */
  source?: string | null;
  data?: unknown;
}

function dataRecord(data: unknown): Record<string, unknown> | null {
  return data && typeof data === "object" && !Array.isArray(data)
    ? (data as Record<string, unknown>)
    : null;
}

function strField(
  data: Record<string, unknown> | null,
  key: string
): string | null {
  const v = data?.[key];
  return typeof v === "string" && v.trim() ? v.trim() : null;
}

/**
 * THE door from an `events` log row to a Happened data item: a record change
 * (`parseRecordChange`) or a connection lifecycle event
 * (`parseConnectionEvent`). Null = neither (a governance phase, an in-flight
 * tick, an unknown family) — dropped, never drawn as a raw token.
 *
 * The record's kind is its profile slug when the payload named one. The writer
 * is named only when it is not the default path (`source !== "api"`). A
 * lifecycle line's door is its subject; an app opens by its public id, a
 * message by its channel.
 */
export function happenedItemOfEvent(e: LoggedEvent): HappenedItem | null {
  const at = new Date(e.timestamp);
  if (!Number.isFinite(at.getTime())) return null;
  const data = dataRecord(e.data);
  const source = e.source?.trim() || null;
  const origin = source && source !== "api" ? source : null;

  const change = parseRecordChange(e.type);
  if (change) {
    const objectKind =
      strField(data, "profileSlug") ??
      normalizeObjectKind(e.subjectType ?? change.subject);
    return {
      kind: "data",
      event: {
        id: e.id,
        action: change.action,
        objectKind,
        door: e.subjectId ? { kind: objectKind, id: e.subjectId } : null,
        occurredAt: at.toISOString(),
        origin,
      },
    };
  }

  const line = parseConnectionEvent(e.type, data);
  if (!line) return null;
  const subject = e.type.split(".")[0]!;
  let door: LensDoor | null = null;
  if (subject === "app") {
    const id = strField(data, "publicId") ?? e.subjectId ?? null;
    door = id ? { kind: "app", id } : null;
  } else if (subject === "external_message" || subject === "channel_message") {
    const id = strField(data, "channelId");
    door = id ? { kind: "channel", id } : null;
  } else if (e.subjectId && !subject.startsWith("webhook")) {
    // A sync / sign-in event's subject is the connection itself.
    const kind =
      line.objectKind === "connection"
        ? "connection"
        : normalizeObjectKind(e.subjectType ?? subject);
    door = { kind, id: e.subjectId };
  }
  return {
    kind: "data",
    event: {
      id: e.id,
      action: line.action,
      objectKind: line.objectKind,
      door,
      occurredAt: at.toISOString(),
      origin,
      line,
    },
  };
}

/**
 * The ledger alone, day-grouped and batched ({@link batchHappenedItems}) —
 * for a surface that reads only `activity.list` (Work › Activity, relay).
 */
export function batchHappened(
  rows: readonly ActivityRow[],
  opts: { timeZone: string; now?: Date }
): HappenedDay[] {
  // Ledger in ⇒ ledger lines out: no data item exists to batch.
  return batchHappenedItems(
    rows.map((row) => ({ kind: "ledger" as const, row })),
    opts
  ) as HappenedDay[];
}

/**
 * Happened AT REST: today only, at most `LENS_CAPS.happened` lines — the
 * pulse/heatmap is the overview, the Activity page the rest. `hiddenLines`
 * counts today's lines past the cap.
 */
export function happenedAtRest<L = HappenedLine>(
  days: readonly HappenedDay<L>[],
  cap: number
): { today: L[]; hiddenLines: number } {
  const today = days.find((d) => d.isToday)?.lines ?? [];
  return {
    today: today.slice(0, cap),
    hiddenLines: Math.max(0, today.length - cap),
  };
}

// ── Produced: one output card model ─────────────────────────────────────────

/**
 * One produced object (or a declared slot not yet produced) — what the ONE
 * output card draws on every lens. The noun + icon come from the host's
 * identity door (an entity reads as its kind), so they are not carried here.
 */
export interface LensOutput {
  key: string;
  /** Object kind (an entity's profile slug when the host resolved one). */
  objectKind: string;
  /** Empty ⇒ the card is led by its noun, never a blank title. */
  title: string;
  /** Null = nothing addressable yet (the card is plain, never a dead button). */
  door: LensDoor | null;
  /** The session that produced it. Pass through `visibleSource` before drawing. */
  source: LensSource | null;
  producedAt: string | null;
  /** An agent produced it — the one place the AI dot is earned. */
  byAgent: boolean;
  /** Declared, not produced yet: the dashed card. */
  expected: boolean;
  /**
   * Where the object stands in its kind's lifecycle, as a MARK (words + a
   * tone token — never a colour). Absent ⇒ no lifecycle, or not sent.
   */
  status?: LensOutputStatus;
}

/** A produced object's lifecycle status, ready to draw (`lensOutputOfSignal`). */
export interface LensOutputStatus {
  /** The option key — the badge's status token. */
  key: string;
  label: string;
  tone: UnitTone;
}
