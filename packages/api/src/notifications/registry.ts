/**
 * Notification Type Registry
 *
 * Maps notification type keys to their definition.
 * Adding a new notification type = add one entry here. Zero code.
 *
 * Templates support simple {{variable}} interpolation.
 * Variables come from the `data` object passed to NotificationService.create().
 * Interpolation covers `titleTemplate` and `bodyTemplate` ONLY — `actions` are
 * persisted and emitted verbatim.
 *
 * NOT unified here (deliberately, and still open): `notifications.workspaceUrl`
 * and `navigation/deep-links.ts` are two further address vocabularies for the
 * same destinations. Only the inline ACTION vocabulary is folded into the ONE
 * route table by `navigate-object` below.
 */

import { windowMs } from "@synap-core/types/time";
import type { ConnectionNoticeClass } from "./connection-prefs.js";

export type DeliveryChannel = "in_app" | "os" | "telegram" | "email_digest";

export interface NotificationActionDef {
  id: string;
  label: string;
  variant: "primary" | "secondary" | "destructive";
  handler:
    | NotificationNavigateHandler
    | NotificationNavigateObjectHandler
    | { type: "mutation"; procedure: string; inputKey?: string };
}

/**
 * A destination that is NOT an object — a settings tab, the vault, a listing.
 * These have no id and no route-table row, so they name an app directly.
 *
 * Anything whose destination IS an object must use `navigate-object` below;
 * an app+params pair for an object is a second, hand-rolled routing vocabulary
 * that drifts from the ONE route table the moment either side changes.
 */
export interface NotificationNavigateHandler {
  type: "navigate";
  app: string;
  params?: Record<string, unknown>;
}

/**
 * A destination that IS an object. The client resolves `{kind, id}` through the
 * ONE route table — `objectNavTarget()` in
 * `browser/electron/renderer/src/navigation/object-nav.ts` (its `fallbackNavTarget`
 * switch lists every routable kind) — so this registry never restates where a
 * kind lives.
 *
 * `kind` is typed as a plain string on purpose: the route table is a browser
 * module and the kind vocabulary (`OBJECT_KINDS` in
 * `@synap-core/types/vocabulary`) is an open `Record<string, …>`, not a union.
 *
 * `id` is OMITTED for the common case, and then means "this notification's own
 * `sourceId`" — which is the object id for every action migrated so far
 * (chat.mention → channelId, automation.broken → automationId, proposal.created
 * → proposalId). Nothing interpolates `{{tokens}}` inside a handler: `create()`
 * stores `def.actions` VERBATIM and the persisted row does not carry `data`, so
 * a templated id would reach the client as the literal `{{…}}` text. That was
 * already true of the `chat.mention` action this replaces.
 *
 * `kind` is OMITTED only by a type whose rows each point at a different KIND of
 * object (the handoff types: any `HANDOFF_KINDS` member). It then means "this
 * notification's own object" — the producer's `target`, else its
 * `sourceType` — and `create()` writes it in (`materializeActions`), so a
 * persisted row and the socket payload always carry a literal kind: no client
 * ever reads a handler without one.
 */
export interface NotificationNavigateObjectHandler {
  type: "navigate-object";
  /**
   * Object-nav kind — see `fallbackNavTarget` in object-nav.ts. Omit ⇒ the
   * row's own object, written in at create (see above).
   */
  kind?: string;
  /** Literal object id. Omit ⇒ the notification's own `sourceId`. */
  id?: string;
  /**
   * Optional object-nav VIEW reading (`OBJECT_NAV_VIEWS` in
   * `@synap-core/types/navigation` — `'room'` opens a session's Intake Room).
   * Literal, never templated; the client re-validates it with
   * `isObjectNavView` and drops an unknown one.
   */
  view?: string;
}

export interface NotificationDef {
  type: string;
  category: "governance" | "data" | "ai" | "system" | "inbox";
  label: string;
  icon: string; // lucide icon name
  priority: "low" | "normal" | "high" | "urgent";
  /** Mustache-style template: {{variable}} (an ICU message under `messageSyntax: "icu"`). */
  titleTemplate: string;
  bodyTemplate: string;
  /**
   * `"icu"`: `titleTemplate` and `bodyTemplate` are messages in the ICU subset
   * of `@synap-core/types/i18n` (`{name}`, `select`, `plural`; write ’, never
   * an ASCII apostrophe where ICU would quote), formatted in English with the
   * producer's `data` (`renderNotificationText`). Use it when the words depend
   * on a token the producer sends: the producer sends tokens, the registry owns
   * the words. Omit ⇒ mustache `{{variable}}` interpolation.
   */
  messageSyntax?: "icu";
  /** Default delivery channels (user prefs can override) */
  defaultChannels: DeliveryChannel[];
  /**
   * The channels this type may EVER go out on, whatever a routing rule says.
   * Omit ⇒ no ceiling. Exists for a type whose audience is fixed by what it IS:
   * a phone→desktop handoff pushed back to the phone that sent it is noise.
   */
  channelCeiling?: DeliveryChannel[];
  /** Inline action buttons */
  actions?: NotificationActionDef[];
  /** Auto-dismiss after ms. 0 = persistent. */
  ttl?: number;
  /**
   * SERVER expiry, in ms. Declared ⇒ `NotificationService.create()` stamps
   * `expiresAt = now + expiresAfterMs` (unless the producer passes its own),
   * and the daily `notification-cleanup` worker dismisses the row once it
   * passes — read or not. Omit ⇒ the row never expires.
   *
   * Not `ttl`: no server code reads `ttl` (its finite values are toast-length,
   * 4–6 s), so stamping it would expire those rows the next day. Declare this
   * on news that goes stale on its own — a failed update a week later, a
   * closed session's flag — never on an ask.
   */
  expiresAfterMs?: number;
  /** Group notifications sharing the same resolved groupBy field */
  groupBy?: string;
  /**
   * SUPPRESSION window, in ms. Declared ⇒ `NotificationService.create()` looks
   * for an existing row with the SAME `(userId, type, groupKey)` created within
   * this window and, finding one, writes NOTHING and interrupts nobody.
   *
   * This is not `groupBy`. `groupBy` is DISPLAY collapsing — N rows exist and
   * the bell stacks them, which is fine for a bell and wrong for a phone: N
   * rows means N pushes. A type that can be emitted repeatedly for the same
   * subject (a session that stops, then closes, on the same unmet criterion; a
   * redelivered close event) needs the row itself not to be written a second time.
   *
   * Opt-IN on purpose. Applying a window to every type would silently swallow
   * `proposal.created`, which groups by AGENT and legitimately fires once per
   * proposal — the second proposal from the same agent is real news, not a
   * duplicate. Only a type whose groupKey IS its identity may declare one.
   *
   * WHAT IT DOES NOT COVER, measured: it is keyed on the resolved `groupKey`,
   * so two notifications that differ in any way the groupKey does not encode
   * (a DIFFERENT criterion in the same session) are the same key and the second
   * is suppressed — that is the intent here, not a gap. Conversely it cannot
   * coalesce two events whose groupKeys differ, however similar they read. A
   * type with no resolvable groupKey is never deduped (and says so in the log).
   */
  dedupeWindowMs?: number;
  /**
   * How an UNREAD row of this type takes part in the needs-you union
   * (`services/signals/needs-you-union.ts`). Omit ⇒ `"from_system"` (founder
   * D3, 21 Dec 2026: a notice with nothing to answer leaves Needs you). A
   * HEADLINE item is opt-in, per type, and pinned by
   * `__tests__/headline-is-opt-in.tripwire.test.ts`.
   *
   * - `"item"` — OPT-IN. The row is its own needs-you entry until it is read:
   *   an ask or a problem only the person can settle.
   * - `"informational"` — the row NEVER counts as needing you. It stays in the
   *   bell; it is not an ask. Use it for news that does not wait on the person.
   * - `"session-pointer"` — the row POINTS AT a session's live need rather than
   *   being one. The union decides from the session's state, not from the row:
   *   the row folds into the session's owed-slot row when there is one, counts
   *   once when the session has an open room question, and counts ZERO when
   *   neither is true, because whatever it announced has been resolved. A
   *   pointer row's `sourceId` must be the session id.
   * - `"from_system"` — no real asker raised it: news the pod wrote on nobody's
   *   behalf (a blocker closed, a status signal, an automation that stopped or
   *   spoke). Never a headline row: it sits in the needs-you rule's
   *   `from_system` fold (`needsYouClass: "from_system"`), counted in
   *   `count.folds.fromSystem`, never dropped, and files under the `heads-up`
   *   review package, never `questions` (decision a93a7086 Q9: notifications
   *   leave Needs-you and the questions package for a Heads-up lane).
   * - `"suggestion"` — something an AI offered on its own initiative (a nudge,
   *   an insight, a briefing). It NEVER counts toward needs-you. It goes to
   *   its own sibling bucket instead: `signals.list({ lens: "suggestions" })`
   *   and `signals.count().suggestions`, shown as "Suggestions".
   * - `"status"` — SYSTEM HEALTH (an AI service degraded, storage running
   *   out). Never a needs-you row and never a suggestion (founder, lens grammar
   *   2026-10-04): every unread row of these types folds into ONE deduplicated
   *   status banner (`signals.list` lens page, `status`). Health is a condition
   *   of the pod, not an ask of the person.
   *
   * Data on the row, never a list of type strings in the union. A new
   * informational type is left out of needs-you because its own row says so.
   */
  needsYou?: NotificationNeedsYouRole;
  /**
   * Its producer closes it (`actioned`) once the person answered: until then
   * needs-you keeps it, read or cleared from the bell.
   */
  staysUntilAnswered?: true;
  /**
   * How unread rows of this type FOLD into one needs-you row. Omit ⇒ per
   * target (`(type, source)`, `foldNotifications`). `"groupKey"` ⇒ per the
   * producer's collapse key: the same agent failing on run after run is ONE
   * row ("and 8 more like it"), not nine rows each pointing at a different run (dogfood
   * 2026-10-05: "meta encountered an error" ×9 on the triage page). The row
   * carries the NEWEST instance, so its door is the latest failure.
   */
  foldBy?: "groupKey";
  /**
   * This type is news ABOUT ONE CONNECTION, and which kind: `"problem"` (it
   * stopped working / needs the person) or `"info"` (it worked). The producer
   * names the connection (`CreateNotificationInput.connection`) and
   * `NotificationService.create` gates the row on that connection's notify
   * level (`connection-prefs.ts`): `nothing` drops both, `problems` (default)
   * keeps `"problem"`, `everything` keeps both. Omit ⇒ not a connection notice,
   * never gated.
   */
  connectionNotice?: ConnectionNoticeClass;
}

export type NotificationNeedsYouRole =
  | "item"
  | "informational"
  | "session-pointer"
  | "from_system"
  | "suggestion"
  | "status";

/**
 * The suppression window both session-attention types use: one notification per
 * session per six hours.
 *
 * Six hours, not "forever": a redelivered event, a retried evaluation pass, and
 * a second ask in the same run all land inside one working
 * block and are one piece of news ("this session needs you"). A session that
 * asks again TOMORROW is genuinely news again, and a permanent key would
 * silence it forever with nothing to say so. Six hours is the smallest window
 * that covers a working block without making that claim.
 */
export const SESSION_ATTENTION_DEDUPE_WINDOW_MS = 6 * 60 * 60 * 1000;

/**
 * The window for types that fire once per RUN or per SYNC about the same
 * target — `automation.notification`, `connector.sync.failed` (W2 calm,
 * census §3c): one row per (user, type, target) per day. A step that runs
 * every five minutes, or a sync that fails every hour, is one piece of news
 * until the person reads it; once the day has passed and the row is still
 * unread, the next one REFRESHES that row rather than stacking a second
 * (`NotificationService.create`, the 0281 guard).
 */
export const NOTIFICATION_REPEAT_WINDOW_MS = 24 * 60 * 60 * 1000;

/**
 * How long informational news about a moment that has passed stays in the
 * bell (`expiresAfterMs`): a week — long enough to be seen after a weekend,
 * short enough that last month's failed update is not still news.
 */
export const STALE_NEWS_EXPIRY_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * The AI availability notices' suppression window: their groupKey is the
 * state, its mark and its reset (one credit period), so an unread notice of
 * the same state in the same period is the same news. A month and a few days
 * covers any period; a dismissed one never suppresses the next.
 */
export const AI_AVAILABILITY_DEDUPE_WINDOW_MS = 35 * 24 * 60 * 60 * 1000;

/**
 * A STATUS SIGNAL: the status watcher (`services/status/watcher.ts`) noticed
 * that a thing its owner owns is late, nearly due, stuck in its step, or
 * paused past its review date. One row per subject type, so the button opens
 * the right kind of object; the watcher writes the words. Raised once per
 * episode (no dedupe window), a heads-up in needs-you's From the system fold
 * (decision a93a7086 Q9) folded per signal and kind, stale after a week;
 * pushes under `late-or-stuck`, inside the cap.
 */
function statusSignalDef(
  type: string,
  objectKind: "entity" | "track" | "session"
): NotificationDef {
  return {
    type,
    category: "data",
    label: "Needs a look",
    icon: "alarm-clock",
    priority: "normal",
    titleTemplate: "{{headline}}",
    bodyTemplate: "{{detail}}",
    defaultChannels: ["in_app", "os"],
    ttl: 0,
    // A heads-up, never a headline item (decision a93a7086 Q9): live, 8 Dec
    // 2026, "paused longer than planned" ×15 and ×35 sat in the headline.
    needsYou: "from_system",
    foldBy: "groupKey",
    expiresAfterMs: STALE_NEWS_EXPIRY_MS,
    actions: [
      {
        id: "view",
        label: "Open",
        variant: "primary",
        handler: { type: "navigate-object", kind: objectKind },
      },
    ],
  };
}

// ---------------------------------------------------------------------------
// Registry
// ---------------------------------------------------------------------------

export const NOTIFICATION_REGISTRY: NotificationDef[] = [
  // ── Status signals (status-flow W6) ───────────────────────────────────────
  statusSignalDef("entity.signal", "entity"),
  statusSignalDef("track.signal", "track"),
  statusSignalDef("session.signal", "session"),
  // ── Tracks ────────────────────────────────────────────────────────────────
  {
    /**
     * A track's KPI just reached its target (0302). Producer:
     * `applyTrackDirection` (services/tracks), on the CROSSING only
     * (`trackKpiJustReached`) — a re-statement of a reached value never
     * re-nudges. `sourceId` is the track id.
     *
     * A NUDGE, never an act: reaching the target asks the person to re-aim
     * it (a new target) or to close the goal with a verdict if its criteria
     * are met (work model D1, 2026-10-23) — a number reached never closes it.
     * It is an ITEM in needs-you because the decision is theirs to make; the
     * door opens the track.
     * The KPI value is STATED, so the body says "stated", never "measured".
     */
    type: "track.kpi_reached",
    category: "data",
    label: "Goal target reached",
    icon: "target",
    priority: "normal",
    titleTemplate: "{{trackName}} reached its target",
    bodyTemplate:
      "{{kpiLabel}}: {{kpiValue}} (stated). Re-aim the target, or close the goal with a verdict if its criteria are met.",
    defaultChannels: ["in_app"],
    ttl: 0,
    groupBy: "trackId",
    dedupeWindowMs: NOTIFICATION_REPEAT_WINDOW_MS,
    actions: [
      {
        id: "view",
        label: "Open goal",
        variant: "primary",
        handler: { type: "navigate-object", kind: "track" },
      },
    ],
  },
  {
    /**
     * A goal is IN REVIEW (decision 2, W5 2026-10-23; F1 2026-10-24): every
     * required criterion is met or claimed and at least one claim waits on
     * the judge. Never for an operation (R6). Producer:
     * `refreshGoalJudgements` (services/tracks/goal-review-notice.ts), after
     * a grade on a run filed into the goal, a judge's decision, or a change
     * of judge. To the goal's JUDGE (the owner when none is named).
     * `sourceId` is the goal; `groupKey` one per goal, so a goal in review is
     * ONE open row however many claims land.
     *
     * A JUDGEMENT (`JUDGEMENT_NOTIFICATION_TYPES`, @synap-core/types/lens):
     * a `decision` in the Inbox, ranked first. Settled only when no claim is
     * left (never on a single decision while others wait), when the judge
     * changes, or when the goal leaves the active category.
     */
    type: "track.review_ready",
    category: "data",
    needsYou: "item",
    label: "Goal ready for your verdict",
    icon: "scale",
    priority: "high",
    titleTemplate: "{{trackName}} is ready for your verdict",
    bodyTemplate:
      "Every required criterion is met or claimed. Accept the claims, send one back, or close the goal with a verdict.",
    defaultChannels: ["in_app", "os"],
    ttl: 0,
    dedupeWindowMs: NOTIFICATION_REPEAT_WINDOW_MS,
    actions: [
      {
        id: "view",
        label: "Open goal",
        variant: "primary",
        handler: { type: "navigate-object", kind: "track" },
      },
    ],
  },
  {
    /**
     * ONE CLAIMED CRITERION waits on the goal's judge (2026-10-24): a run
     * passed it and nobody with the judge's seat accepted it yet — an item on
     * its own, whether or not the whole goal is in review. Producer:
     * `refreshGoalJudgements` (services/tracks/goal-review-notice.ts). To the
     * JUDGE; `sourceId` the goal; `groupKey` one per goal and criterion.
     * Settled when the criterion stops being claimed (accepted, sent back,
     * rejected, regressed), when the judge changes, or when the goal leaves
     * the active category. A JUDGEMENT, ranked first.
     */
    type: "track.criterion_claimed",
    category: "data",
    needsYou: "item",
    label: "Claim waiting on your decision",
    icon: "scale",
    priority: "high",
    titleTemplate: "{{claimedBy}} claims “{{criterionStatement}}”",
    bodyTemplate:
      "On {{trackName}}. Accept it, send it back with what to change, or reject it.",
    defaultChannels: ["in_app"],
    ttl: 0,
    dedupeWindowMs: NOTIFICATION_REPEAT_WINDOW_MS,
    actions: [
      {
        id: "view",
        label: "Open goal",
        variant: "primary",
        handler: { type: "navigate-object", kind: "track" },
      },
    ],
  },
  {
    /**
     * An AGENT proposed to END a goal (code-core F12, 2026-10-24): a close
     * applies only when the goal's JUDGE approves it, a drop only when its
     * owner or judge does (`assertGoalEnder`) — so the proposal is put in
     * THEIR Needs you, not only in every reviewer's queue. Producer:
     * `noticeGoalEndProposed` (services/tracks/goal-review-notice.ts), from
     * the status door (`setTrackStatus`) when governance filed the move.
     * `sourceType: "proposal"`, `sourceId` the proposal: approving, rejecting
     * or expiring it settles the row (`markProposalNotificationsActioned`).
     *
     * A JUDGEMENT (`JUDGEMENT_NOTIFICATION_TYPES`): the goal's ending is
     * theirs to decide.
     */
    type: "track.close_proposed",
    category: "governance",
    needsYou: "item",
    label: "Goal end proposed",
    icon: "scale",
    priority: "high",
    titleTemplate: "{{proposerName}} proposes to {{endingVerb}} {{trackName}}",
    bodyTemplate:
      "Verdict: {{verdictLabel}}. Only your approval applies — review the proposal.",
    defaultChannels: ["in_app", "os"],
    ttl: 0,
    dedupeWindowMs: NOTIFICATION_REPEAT_WINDOW_MS,
    actions: [
      {
        id: "review",
        label: "Review",
        variant: "primary",
        handler: { type: "navigate-object", kind: "proposal" },
      },
    ],
  },
  {
    /**
     * R10 (work model W3, 2026-10-23): a delegate reported their commitment
     * on a goal IMPOSSIBLE and neither the owner nor the judge acknowledged
     * it for 48 h. Producer: `escalateUnacknowledgedReports`
     * (jobs `workers/track-report-escalation.ts`, on the reaper's hourly
     * tick), ONCE per report (`track_participants.escalated_at`). `sourceId`
     * is the goal; `groupKey` the report (participant + when it reported).
     *
     * An ITEM in the owner's Needs you — the acknowledgement is theirs to
     * give; acknowledging the report marks the row actioned
     * (`services/tracks/track-participants.ts`). The report is never the
     * goal's verdict: the body says so.
     */
    type: "track.report_unacknowledged",
    category: "data",
    needsYou: "item",
    label: "Goal report waiting on you",
    icon: "alert-triangle",
    priority: "high",
    titleTemplate: "{{delegateName}} says part of {{trackName}} cannot be done",
    bodyTemplate:
      "“{{commitment}}” was reported impossible more than {{hours}} h ago: {{reason}}. Acknowledge it on the goal, ask again, or decide the goal.",
    defaultChannels: ["in_app", "os"],
    ttl: 0,
    dedupeWindowMs: NOTIFICATION_REPEAT_WINDOW_MS,
    actions: [
      {
        id: "view",
        label: "Open goal",
        variant: "primary",
        handler: { type: "navigate-object", kind: "track" },
      },
    ],
  },
  {
    /**
     * A delegate COUNTERED the commitment they were asked for (W3, review
     * fixes 2026-10-24): the goal's owner — and its judge, when that is
     * someone else — decides whether to ask again with the counter-offer or
     * keep the ask. Producer: `applyTrackParticipantChange`
     * (`services/tracks/track-participants.ts`), on the counter itself.
     * `sourceId` is the goal; `groupKey` the delegate on that goal
     * (`trackCounterGroupKey`). An ITEM in Needs you; settled when that
     * delegate's commitment changes again (asked again, answered, removed)
     * or the goal ends (`goal-end.ts`). Ranked with the JUDGEMENTS
     * (`JUDGEMENT_NOTIFICATION_TYPES`): that part of the goal waits on the
     * answer.
     */
    type: "track.commitment_countered",
    category: "data",
    needsYou: "item",
    label: "Counter-offer",
    icon: "message-square",
    priority: "normal",
    titleTemplate: "{{delegateName}} counters on {{trackName}}",
    bodyTemplate:
      "Asked for “{{commitment}}”, they would commit to: {{counterText}}. Ask again with it, or keep the ask.",
    defaultChannels: ["in_app"],
    ttl: 0,
    dedupeWindowMs: NOTIFICATION_REPEAT_WINDOW_MS,
    actions: [
      {
        id: "view",
        label: "Review",
        variant: "primary",
        handler: { type: "navigate-object", kind: "track" },
      },
    ],
  },
  {
    /**
     * A PERSON was ASKED to commit to part of a goal by someone else (its
     * owner or judge, or an agent's approved proposal) — the delegate's half
     * of the counter-offer above. Producer: `applyTrackParticipantChange`
     * (`services/tracks/track-participants.ts`), on the ask itself; an agent
     * principal is not told (it answers through its own doors). `sourceId`
     * is the goal; `groupKey` the person on that goal (`trackAskGroupKey`).
     * An ITEM in Needs you, ranked with the JUDGEMENTS: that part of the goal
     * waits on the answer. Settled when they answer (accept, counter,
     * decline), are asked again, are removed, or the goal ends.
     */
    type: "track.commitment_asked",
    category: "data",
    needsYou: "item",
    label: "Asked to commit",
    icon: "message-square",
    priority: "normal",
    titleTemplate: "{{askerName}} asks you to commit on {{trackName}}",
    bodyTemplate:
      "“{{commitment}}”. Accept it, counter with what you can commit to, or decline.",
    defaultChannels: ["in_app"],
    ttl: 0,
    dedupeWindowMs: NOTIFICATION_REPEAT_WINDOW_MS,
    actions: [
      {
        id: "view",
        label: "Review",
        variant: "primary",
        handler: { type: "navigate-object", kind: "track" },
      },
    ],
  },
  {
    /**
     * A goal this goal waited on (`blocked_by`) ENDED, and that is news:
     * closed and NOTHING else holds it now (the last-open-blocker rule), or
     * dropped (it did not deliver: the goal waits until its owner re-plans).
     * Producer: `builtin:ended-goal-tells-waiting`
     * (`notifications/session-unblock-reactor.ts`, code-core F6 — one rule
     * for "a blocker ended"), off the status door's `track.update` status
     * move; re-derived from the rows. `sourceId` is the WAITING goal — where
     * its owner acts.
     */
    type: "track.blocker_ended",
    category: "data",
    needsYou: "item",
    label: "Goal it waited on ended",
    icon: "unlink",
    priority: "normal",
    titleTemplate: "{{blockerTitle}} is {{endedWord}}",
    bodyTemplate: "{{dependentTitle}} was waiting on it — {{outcome}}",
    defaultChannels: ["in_app"],
    ttl: 0,
    dedupeWindowMs: NOTIFICATION_REPEAT_WINDOW_MS,
    actions: [
      {
        id: "view",
        label: "Open goal",
        variant: "primary",
        handler: { type: "navigate-object", kind: "track" },
      },
    ],
  },
  {
    /**
     * The goal's LOOP stopped (work model W4): a required criterion failed in
     * two runs of the goal since a person last graded it, so the goal stops
     * proposing its next run and asks its owner — grade it, change it, or
     * switch the loop on again to retry. Producer: `askOwnerLoopStopped`
     * (`services/tracks/goal-loop.ts`), ONCE per stop (its groupKey names the
     * goal, the criterion and the second failing run; the producer checks the
     * row exists — the hourly re-check re-reads a stopped goal). An ITEM in
     * the owner's Needs you: the loop waits on their call. `sourceId` is the
     * goal.
     */
    type: "track.loop_stopped",
    category: "ai",
    needsYou: "item",
    label: "Goal stopped proposing runs",
    icon: "user-check",
    priority: "high",
    titleTemplate: "Needs your call: {{trackName}}",
    bodyTemplate:
      "{{criterionStatement}} — failed in {{runs}} runs, so the goal stopped proposing new ones. Grade it, change it, or switch the loop on again to retry.",
    defaultChannels: ["in_app", "os"],
    ttl: 0,
    actions: [
      {
        id: "view",
        label: "Open goal",
        variant: "primary",
        handler: { type: "navigate-object", kind: "track" },
      },
    ],
  },
  {
    /**
     * A goal's counted check read as met while it was not: it had counted one
     * space, not the whole project. The pod counted again and the check no
     * longer passes. Or it was met, and is not any more (the hourly re-check,
     * `goal-recheck.ts`): once per change. `lines` hold both numbers. One a
     * person had accepted on a wrong count stays as they decided, and the
     * lines say so. The built-in
     * rule `builtin:recounted-goal-told` sends it, on the fact the recount
     * owes (`services/tracks/goal-recount.ts`); its words are
     * `goal-recount-notice.ts`. A goal already ended is NOT reopened:
     * reopening it is a person's act. `sourceId` is the goal.
     *
     * Also sent when somebody else reopens the person's goal
     * (`builtin:reopened-goal-told`): it is theirs again, and says by whom.
     */
    type: "track.recounted",
    category: "data",
    label: "Goal check no longer met, or goal reopened",
    icon: "target",
    priority: "high",
    titleTemplate: "{{trackName}}: {{headline}}",
    bodyTemplate: "{{lines}} {{next}}",
    // The rule's job may retry a move: one notice per fact.
    dedupeWindowMs: NOTIFICATION_REPEAT_WINDOW_MS,
    defaultChannels: ["in_app"],
    ttl: 0,
    actions: [
      {
        id: "view",
        label: "Open goal",
        variant: "primary",
        handler: { type: "navigate-object", kind: "track" },
      },
    ],
  },
  // ── Governance ────────────────────────────────────────────────────────────
  {
    type: "proposal.created",
    category: "governance",
    needsYou: "item",
    label: "AI Proposal",
    icon: "bot",
    priority: "high",
    titleTemplate: "Review: {{proposalType}}",
    bodyTemplate: "{{description}}",
    defaultChannels: ["in_app", "os"],
    actions: [
      {
        id: "approve",
        label: "Approve",
        variant: "primary",
        handler: {
          type: "mutation",
          procedure: "proposals.approve",
          inputKey: "proposalId",
        },
      },
      {
        id: "reject",
        label: "Reject",
        variant: "destructive",
        handler: {
          type: "mutation",
          procedure: "proposals.reject",
          inputKey: "proposalId",
        },
      },
      {
        id: "review",
        label: "Review",
        variant: "secondary",
        // Deciding without reading is the failure mode this row exists to
        // avoid. `sourceId` is the proposalId.
        handler: { type: "navigate-object", kind: "proposal" },
      },
    ],
    ttl: 0,
    groupBy: "agentUserId",
  },
  {
    type: "proposal.auto_approved",
    category: "governance",
    label: "Auto-Approved Action",
    icon: "check-circle",
    priority: "low",
    titleTemplate: "Auto-approved: {{proposalType}}",
    bodyTemplate: "{{description}}",
    defaultChannels: ["in_app"],
    ttl: 5_000,
    // The write already happened. News in the bell, not an ask.
    needsYou: "informational",
    expiresAfterMs: STALE_NEWS_EXPIRY_MS,
  },
  {
    /**
     * A change failed to apply where no one saw it fail (plan 8032a127 D6): an
     * agent's auto-applied receipt whose materialization threw (nobody
     * approved anything), or an approval the background job applied after the
     * request returned. A person who clicked Approve and read the failure in
     * their toast gets no row. So the words claim neither an approval nor a
     * watcher: they say whose change and why. Producer:
     * `notifyUnseenApprovalFailure` (`services/proposals/unseen-approval-failure.ts`),
     * to the proposal's human owner. One open row per proposal (its groupKey
     * is the proposal); every door that ends or approves the proposal settles
     * it (`markProposalNotificationsActioned`, sourceType `proposal`). Like
     * `proposal.created`, needs-you counts the proposal itself, never this row.
     * Tokens: `named` (yes | no) + `name`, the proposal's display name for
     * the owner; `reason` (yes | no) + `sentence`, the safe classified sentence;
     * `agent` (yes | no), an agent is behind the change. No verb list in the
     * body: what can be done (retry, repair, dismiss) depends on the failure,
     * and the "Review" action opens the proposal that offers it.
     */
    type: "proposal.approval_failed",
    category: "governance",
    needsYou: "item",
    label: "Change couldn’t apply",
    icon: "triangle-alert",
    priority: "high",
    messageSyntax: "icu",
    titleTemplate:
      "{named, select, yes {Couldn’t apply: {name}} other {A change couldn’t apply}}",
    bodyTemplate:
      "{reason, select, yes {{sentence}} other {{agent, select, yes {An agent’s change couldn’t be applied.} other {The change couldn’t be applied.}}}}",
    // In the bell. A phone push needs a `PUSH_TYPE_RULES` entry
    // (`@synap-core/types/push`): not decided yet.
    defaultChannels: ["in_app"],
    ttl: 0,
    dedupeWindowMs: NOTIFICATION_REPEAT_WINDOW_MS,
    actions: [
      {
        id: "review",
        label: "Review",
        variant: "primary",
        // `sourceId` is the proposalId.
        handler: { type: "navigate-object", kind: "proposal" },
      },
    ],
  },
  {
    // Proactive twin of the approve-time preflight: a pending proposal whose
    // target workspace the owner can no longer reach will FAIL on approve. Surface
    // it before they try. Hygiene, not blocking → `normal` (reserve high/urgent for
    // live approvals + auth-expired). Deduped per workspace+reason via groupBy.
    type: "governance.proposal_stale",
    category: "governance",
    needsYou: "item",
    label: "Stale Proposal",
    icon: "clock-alert",
    priority: "normal",
    titleTemplate: "Can't be approved: {{proposalType}}",
    bodyTemplate: "Its {{reason}} — withdraw it or re-run fresh.",
    defaultChannels: ["in_app"],
    actions: [
      {
        id: "withdraw",
        label: "Withdraw",
        variant: "destructive",
        handler: {
          type: "mutation",
          procedure: "proposals.reject",
          inputKey: "proposalId",
        },
      },
    ],
    ttl: 0,
    groupBy: "reason",
  },
  {
    // A newer intake prompt version is rejected clearly more often than the one
    // before it (same engine + model, minimum sample on both sides). Producer:
    // `services/intake/prompt-version-regression.ts` (daily cron), once per
    // regression per pod admin. No action: the prompt lives in the IS and no
    // pod write reverts it.
    type: "intake.prompt_version_regression",
    category: "ai",
    label: "Prompt quality regression",
    icon: "trending-down",
    priority: "normal",
    titleTemplate: "Prompt {{promptVersion}} is rejected more often",
    bodyTemplate:
      "{{newerRejectPct}}% of {{newerDecided}} reviewed proposals rejected vs {{previousRejectPct}}% of {{previousDecided}} for {{previousPromptVersion}} ({{engine}} / {{model}}).",
    defaultChannels: ["in_app"],
    ttl: 0,
    // No action: the prompt lives in the IS and no pod write reverts it.
    needsYou: "informational",
    expiresAfterMs: STALE_NEWS_EXPIRY_MS,
  },
  {
    type: "ai_request.vault_access",
    category: "governance",
    needsYou: "item",
    label: "Vault Access Request",
    icon: "shield",
    priority: "urgent",
    titleTemplate: "AI needs {{secretType}} for {{service}}",
    bodyTemplate: "{{purpose}}",
    defaultChannels: ["in_app", "os"],
    actions: [
      {
        id: "open_vault",
        label: "Open Vault",
        variant: "primary",
        handler: { type: "navigate", app: "vault" },
      },
      {
        id: "deny",
        label: "Deny",
        variant: "destructive",
        handler: {
          type: "mutation",
          procedure: "proposals.reject",
          inputKey: "proposalId",
        },
      },
    ],
    ttl: 0,
  },
  {
    type: "ai_request.terminal_exec",
    category: "governance",
    needsYou: "item",
    label: "Terminal Command Request",
    icon: "terminal",
    priority: "urgent",
    titleTemplate: "AI wants to run: {{command}}",
    bodyTemplate: "In: {{cwd}}",
    defaultChannels: ["in_app", "os"],
    actions: [
      {
        id: "allow",
        label: "Allow",
        variant: "primary",
        handler: {
          type: "mutation",
          procedure: "proposals.approve",
          inputKey: "proposalId",
        },
      },
      {
        id: "deny",
        label: "Deny",
        variant: "destructive",
        handler: {
          type: "mutation",
          procedure: "proposals.reject",
          inputKey: "proposalId",
        },
      },
    ],
    ttl: 0,
  },

  // ── Data ──────────────────────────────────────────────────────────────────
  {
    type: "connector.sync.complete",
    category: "data",
    connectionNotice: "info",
    label: "Connector Sync Complete",
    icon: "refresh-cw",
    priority: "normal",
    titleTemplate: "{{connectorName}} sync complete",
    bodyTemplate: "{{itemCount}} items imported",
    defaultChannels: ["in_app"],
    ttl: 6_000,
    // A finished sync asks for nothing. A failure stays an item below.
    needsYou: "informational",
    expiresAfterMs: STALE_NEWS_EXPIRY_MS,
  },
  {
    type: "connector.sync.failed",
    category: "data",
    needsYou: "item",
    connectionNotice: "problem",
    label: "Connector Sync Failed",
    icon: "alert-circle",
    priority: "high",
    titleTemplate: "{{connectorName}} sync failed",
    bodyTemplate: "{{errorMessage}}",
    defaultChannels: ["in_app", "os"],
    // The producer keys the group on the connector (its target); a failing
    // sync is one row a day, not one per attempt.
    dedupeWindowMs: NOTIFICATION_REPEAT_WINDOW_MS,
    actions: [
      {
        id: "settings",
        label: "Check Settings",
        variant: "primary",
        handler: {
          type: "navigate",
          app: "settings",
          params: { tab: "connectors" },
        },
      },
    ],
    ttl: 0,
  },
  {
    type: "connector.auth.expired",
    category: "data",
    needsYou: "item",
    connectionNotice: "problem",
    label: "Account needs sign-in",
    icon: "key",
    priority: "high",
    // "Re-authorization" / "reconnect" is jargon (`needs_reauth` in the
    // vocabulary reads "Needs sign-in"): say what the person does.
    titleTemplate: "Sign in to {{connectorName}} again",
    bodyTemplate: "{{connectorName}} stopped syncing. Sign in again to resume.",
    defaultChannels: ["in_app", "os"],
    // One account that stays signed out is ONE piece of news until the person
    // reads it, not one row per producer cooldown: the producer
    // (`notifyConnectorUnhealthy`) keys `groupKey` on the account and nudges
    // at most every 6 h; this window keeps the bell (and the phone, since a
    // suppressed row is never pushed) to one open row a day, and needs-you
    // folds what slips through into one row.
    dedupeWindowMs: NOTIFICATION_REPEAT_WINDOW_MS,
    foldBy: "groupKey",
    actions: [
      {
        id: "reconnect",
        label: "Sign in again",
        variant: "primary",
        // The ACCOUNT itself (`account:<provider>`, the Connected page's key):
        // the producer passes the provider as `sourceId`, so the button and
        // the push tap (`pushTarget`) both name it.
        handler: { type: "navigate-object", kind: "account" },
      },
    ],
    ttl: 0,
  },
  {
    type: "entity.created_by_ai",
    category: "data",
    label: "AI Created Entity",
    icon: "sparkles",
    priority: "low",
    titleTemplate: "{{agentName}} created {{entityType}}",
    bodyTemplate: "{{entityTitle}}",
    defaultChannels: ["in_app"],
    ttl: 5_000,
    needsYou: "informational",
    expiresAfterMs: STALE_NEWS_EXPIRY_MS,
  },

  // ── AI ────────────────────────────────────────────────────────────────────
  {
    type: "skill.triggered",
    category: "ai",
    label: "Skill Activated",
    icon: "zap",
    priority: "normal",
    titleTemplate: "Skill triggered: {{skillName}}",
    bodyTemplate: "{{description}}",
    defaultChannels: ["in_app"],
    ttl: 4_000,
    // fromSkillTrigger reports that a skill ran. Nothing waits on the person.
    needsYou: "informational",
    expiresAfterMs: STALE_NEWS_EXPIRY_MS,
  },
  {
    type: "agent.task_complete",
    category: "ai",
    label: "Agent Task Complete",
    icon: "check",
    priority: "normal",
    titleTemplate: "{{agentName}} finished a task",
    bodyTemplate: "{{summary}}",
    defaultChannels: ["in_app"],
    ttl: 6_000,
    // Finished work stays in the bell. A failure is the ask (agent.task_failed).
    needsYou: "informational",
    expiresAfterMs: STALE_NEWS_EXPIRY_MS,
    actions: [
      {
        id: "view",
        label: "View",
        variant: "primary",
        handler: { type: "navigate", app: "chat" },
      },
    ],
  },
  {
    type: "agent.task_failed",
    category: "ai",
    needsYou: "item",
    label: "Agent Task Failed",
    icon: "alert-triangle",
    priority: "high",
    titleTemplate: "{{agentName}} encountered an error",
    bodyTemplate: "{{errorMessage}}",
    defaultChannels: ["in_app", "os"],
    // Needs-you folds the same agent's failures into ONE row with a count.
    foldBy: "groupKey",
    // Group repeated failures of the same agent in the bell. Producers pass an
    // explicit agentUserId-keyed groupKey; this declares the fallback grouping
    // for any other caller.
    groupBy: "agentName",
    // ONE HOUR, and it is a CONSOLIDATION, not a new rule. This exact cooldown
    // was hand-rolled twice — `AGENT_FAILURE_RENOTIFY_COOLDOWN_MS`, once in the
    // headless A2AI response worker in @synap/jobs and again in
    // `routers/hub-protocol/rest/events.ts`, each with its own pre-insert
    // SELECT over the same `(type, groupKey, createdAt)`. Two copies of a
    // suppression rule is two places for it to drift; declaring it on the type
    // puts it where every producer reaching the one door inherits it.
    // (The worker is named in prose rather than by filename on purpose: the
    // `a2ai-one-door` tripwire scans api/src for the queue-name literal and
    // does NOT strip comments, so spelling the filename here trips it.)
    dedupeWindowMs: 60 * 60 * 1000,
    ttl: 0,
    actions: [
      {
        id: "view",
        label: "View",
        variant: "primary",
        handler: { type: "navigate", app: "chat" },
      },
    ],
  },
  {
    type: "agent.insight",
    category: "ai",
    label: "AI Insight",
    icon: "lightbulb",
    priority: "normal",
    titleTemplate: "{{agentName}}: {{title}}",
    bodyTemplate: "{{body}}",
    defaultChannels: ["in_app"],
    ttl: 0,
    needsYou: "suggestion",
  },
  {
    // The generic `notification` automation output node (see `case "notification"`
    // in `packages/jobs/src/workers/steps/output.ts`) — an automation AUTHOR wrote
    // this title/body, so it is templated verbatim rather than composed from a
    // fixed sentence. `category`/`priority` used to be per-call config (default
    // 'ai'/'normal'); the service resolves both from the TYPE, not the call, same
    // as every other producer migrated onto this door (`ai.proactive.*`,
    // `agent.task_failed`) — so this entry fixes them at their prior defaults
    // rather than special-casing a per-call override.
    type: "automation.notification",
    category: "ai",
    label: "Automation Notification",
    icon: "bell",
    priority: "normal",
    titleTemplate: "{{title}}",
    bodyTemplate: "{{body}}",
    defaultChannels: ["in_app"],
    ttl: 0,
    // The producer (`steps/output.ts`) always keys the group on the
    // automation + its target, so a step that fires every run is one row a
    // day per target, not one per run.
    dedupeWindowMs: NOTIFICATION_REPEAT_WINDOW_MS,
    // What an automation says (a digest, a form's new request) is a heads-up,
    // never a headline item (decision a93a7086 Q9).
    needsYou: "from_system",
  },
  {
    // An automation left out a conversation that not everybody who reads its
    // work may read, said to its person (`left-out-conversation-notice.ts`).
    type: "automation.conversation_left_out",
    category: "ai",
    label: "Automation left a conversation out",
    icon: "lock",
    priority: "normal",
    titleTemplate: "{{title}}",
    bodyTemplate: "{{body}}",
    defaultChannels: ["in_app"],
    ttl: 0,
    dedupeWindowMs: windowMs("leftOutConversationTold"),
    needsYou: "from_system",
  },
  {
    // An automation the system flipped to status='error' has silently stopped
    // running — surface it so the user can fix/re-enable it (absence-is-invisible
    // otherwise). High (a dead automation means work isn't happening). Deduped per
    // automation via groupBy so a persistently-broken one collapses to one row.
    type: "automation.broken",
    category: "system",
    label: "Automation Broken",
    icon: "alert-octagon",
    priority: "high",
    titleTemplate: "Automation stopped: {{automationName}}",
    bodyTemplate: "{{errorMessage}}",
    defaultChannels: ["in_app"],
    ttl: 0,
    groupBy: "automationId",
    // A heads-up, never a headline item (decision a93a7086 Q9).
    needsYou: "from_system",
    actions: [
      {
        id: "view",
        label: "View Automation",
        variant: "primary",
        // `sourceId` is the automation id (see `scan-broken-automations.ts`).
        handler: { type: "navigate-object", kind: "automation" },
      },
    ],
  },

  // ── Data: Entity Lifecycle ──────────────────────────────────────────────
  {
    type: "data.entity.deleted",
    category: "data",
    label: "Entity Deleted",
    icon: "trash-2",
    priority: "normal",
    titleTemplate: "Entity deleted: {{entityName}}",
    bodyTemplate: "{{entityType}} was removed",
    defaultChannels: ["in_app"],
    ttl: 6_000,
    needsYou: "informational",
    expiresAfterMs: STALE_NEWS_EXPIRY_MS,
  },
  {
    type: "data.document.created",
    category: "data",
    label: "Document Created",
    icon: "file-text",
    priority: "low",
    titleTemplate: "New document: {{title}}",
    bodyTemplate: "{{description}}",
    defaultChannels: ["in_app"],
    ttl: 5_000,
    needsYou: "informational",
    expiresAfterMs: STALE_NEWS_EXPIRY_MS,
  },
  {
    type: "data.view.created",
    category: "data",
    label: "View Created",
    icon: "layout-grid",
    priority: "low",
    titleTemplate: "New view: {{title}}",
    bodyTemplate: "{{viewType}} view created",
    defaultChannels: ["in_app"],
    ttl: 5_000,
    needsYou: "informational",
    expiresAfterMs: STALE_NEWS_EXPIRY_MS,
  },
  {
    type: "data.relation.created",
    category: "data",
    label: "Relation Created",
    icon: "link",
    priority: "low",
    titleTemplate: "New relation: {{sourceTitle}} → {{targetTitle}}",
    bodyTemplate: "{{relationType}}",
    defaultChannels: ["in_app"],
    ttl: 5_000,
    needsYou: "informational",
    expiresAfterMs: STALE_NEWS_EXPIRY_MS,
  },

  // ── AI: Proactive Messages ──────────────────────────────────────────────
  {
    type: "ai.proactive.morning_briefing",
    category: "ai",
    label: "Morning Briefing",
    icon: "sunrise",
    priority: "normal",
    titleTemplate: "{{title}}",
    bodyTemplate: "{{body}}",
    // `os` joined with its producer (`services/morning-brief/`): one PASSIVE
    // push a day under the `morning-brief` category (`@synap-core/types/push`),
    // silent, never breaking through. Still a suggestion, never counted.
    defaultChannels: ["in_app", "os"],
    ttl: 0,
    // One open brief per person-day: its producer's groupKey is the person's
    // local day (`morning-brief:<YYYY-MM-DD>`), so a racing second tick writes
    // nothing. A producer that passes no groupKey is not deduped.
    dedupeWindowMs: NOTIFICATION_REPEAT_WINDOW_MS,
    needsYou: "suggestion",
  },
  {
    // What agents delivered since the last digest (plan d679e92c C9), raised
    // by the morning brief's own pass (`services/morning-brief/
    // delivered-digest.ts`), only when something was delivered. One PASSIVE
    // push a day under `delivered-digest`, outside the daily cap. News, never
    // an ask: a suggestion like every `ai.proactive.*` type (founder D2,
    // 2026-09-26), so it never counts in needs-you, and it goes stale on its own.
    type: "ai.proactive.delivered_digest",
    category: "ai",
    label: "Delivered digest",
    icon: "package",
    priority: "low",
    titleTemplate: "{{title}}",
    bodyTemplate: "{{body}}",
    defaultChannels: ["in_app", "os"],
    ttl: 0,
    // One open digest per person-day (`delivered-digest:<YYYY-MM-DD>`).
    dedupeWindowMs: NOTIFICATION_REPEAT_WINDOW_MS,
    needsYou: "suggestion",
    expiresAfterMs: STALE_NEWS_EXPIRY_MS,
  },
  {
    type: "ai.proactive.weekly_digest",
    category: "ai",
    label: "Weekly Digest",
    icon: "calendar-range",
    priority: "normal",
    titleTemplate: "{{title}}",
    bodyTemplate: "{{body}}",
    defaultChannels: ["in_app"],
    ttl: 0,
    needsYou: "suggestion",
  },
  {
    type: "ai.proactive.health_check",
    category: "ai",
    label: "Health Check",
    icon: "heart-pulse",
    priority: "low",
    titleTemplate: "{{title}}",
    bodyTemplate: "{{body}}",
    defaultChannels: ["in_app"],
    ttl: 0,
    needsYou: "suggestion",
  },
  {
    type: "ai.proactive.insight",
    category: "ai",
    label: "AI Insight",
    icon: "lightbulb",
    priority: "normal",
    titleTemplate: "{{title}}",
    bodyTemplate: "{{body}}",
    defaultChannels: ["in_app"],
    ttl: 0,
    needsYou: "suggestion",
  },
  {
    type: "ai.proactive.nudge",
    category: "ai",
    label: "AI Nudge",
    icon: "sparkles",
    priority: "low",
    titleTemplate: "{{title}}",
    bodyTemplate: "{{body}}",
    defaultChannels: ["in_app"],
    ttl: 0,
    needsYou: "suggestion",
  },
  /*
   * `suggestion` and `alert` complete the set. `ProactiveMessageType`
   * (`jobs/src/utils/proactive-post.ts`) has always had SEVEN members while this
   * registry declared five, so routing that producer through
   * `NotificationService.create()` without these two would have made them hit
   * "Unknown notification type — skipping" and stop writing rows ALTOGETHER —
   * trading a silent governance gap for a silent data loss.
   *
   * Both follow their five siblings exactly: `in_app` only, no push. These are
   * AI-INITIATED posts — the agent volunteering something — not a decision owed
   * by the founder, and the two session types in this wave push precisely
   * because work is stopped until they answer. Nothing is stopped here. `alert`
   * is the one that invites a push default and still does not get one: its
   * "alert" is the AI's own word for its message, not a severity this registry
   * can vouch for, and a type whose urgency is decided by the caller must not
   * be allowed to ring a phone by default. A founder who wants either on their
   * phone turns it on per type — which is exactly what the catalogue and the
   * per-type routing rule are for.
   */
  {
    type: "ai.proactive.suggestion",
    category: "ai",
    label: "AI Suggestion",
    icon: "lightbulb",
    priority: "low",
    titleTemplate: "{{title}}",
    bodyTemplate: "{{body}}",
    defaultChannels: ["in_app"],
    ttl: 0,
    needsYou: "suggestion",
  },
  {
    type: "ai.proactive.alert",
    category: "ai",
    label: "AI Alert",
    icon: "bell-ring",
    priority: "normal",
    titleTemplate: "{{title}}",
    bodyTemplate: "{{body}}",
    defaultChannels: ["in_app"],
    ttl: 0,
    needsYou: "suggestion",
  },

  // ── Library: keep it alive (capture-vs-library decision, wave L5) ──────────────────────
  {
    /**
     * Weekly "Build one group" — the group that has waited longest, offered
     * ONCE a week (the 7-day window on `groupKey` = the person). Producer:
     * `runLibraryKeepAlive` (services/library/keep-alive.ts), daily; a pod
     * setting turns it off (`proactive.setLibraryKeepAlive`). A SUGGESTION,
     * never a pending proposal: a pending approval is Blocking, and nothing
     * here blocks anyone. `sourceId` is the `library_groups` id.
     */
    type: "library.build_suggestion",
    category: "data",
    label: "Build a Personal library group",
    icon: "library",
    priority: "low",
    titleTemplate: "Build {{groupName}}?",
    bodyTemplate:
      "{{waiting}} kept, the oldest {{waitDays}} days ago. Build it when you're ready.",
    defaultChannels: ["in_app"],
    ttl: 0,
    groupBy: "groupId",
    dedupeWindowMs: 7 * 24 * 60 * 60 * 1000,
    needsYou: "suggestion",
    actions: [
      {
        id: "open",
        label: "Open Library",
        variant: "primary",
        handler: { type: "navigate", app: "library" },
      },
    ],
  },
  {
    /**
     * "From your Library, for <project>" — kept items that match a project the
     * person is working in this week, resurfaced at most once a week per
     * project. Producer: `runLibraryKeepAlive`. A SUGGESTION (see above).
     * `sourceId` is the project id.
     */
    type: "library.resurface",
    category: "data",
    label: "From your Personal library",
    icon: "library",
    priority: "low",
    titleTemplate: "From your Personal library, for {{projectName}}",
    bodyTemplate: "{{count}} kept item(s) look related: {{titles}}",
    defaultChannels: ["in_app"],
    ttl: 0,
    groupBy: "projectId",
    dedupeWindowMs: 7 * 24 * 60 * 60 * 1000,
    needsYou: "suggestion",
    actions: [
      {
        id: "open",
        label: "Open Library",
        variant: "primary",
        handler: { type: "navigate", app: "library" },
      },
    ],
  },

  // ── System ────────────────────────────────────────────────────────────────
  {
    type: "pod.update_available",
    category: "system",
    needsYou: "item",
    label: "Update Available",
    icon: "download",
    priority: "normal",
    titleTemplate: "Synap {{version}} is available",
    bodyTemplate: "Update when you're ready.",
    defaultChannels: ["in_app"],
    ttl: 0,
    actions: [
      {
        id: "update",
        label: "Update Now",
        variant: "primary",
        handler: {
          type: "navigate",
          app: "settings",
          params: { tab: "updates" },
        },
      },
    ],
  },
  {
    // U4: an update the host engine (`synap update`) could not land — rolled
    // back, or worse. Produced once per update id per admin at backend boot
    // (`pod-update-outcome.ts`). `headline`/`detail` are composed there from the
    // engine's own outcome record so the bell says what state the pod is in.
    type: "pod.update_failed",
    category: "system",
    label: "Update Failed",
    icon: "alert-triangle",
    priority: "high",
    titleTemplate: "Update to {{version}} {{headline}}",
    bodyTemplate: "{{detail}}",
    defaultChannels: ["in_app"],
    ttl: 0,
    // News, not an ask: the engine rolled back (or the update failed before
    // changing anything) and nothing waits on the person — it never counts in
    // needs-you, and it goes stale (a later update supersedes it). A FAILED
    // ROLLBACK is the ask, and has its own type below.
    needsYou: "informational",
    expiresAfterMs: STALE_NEWS_EXPIRY_MS,
  },
  {
    // The ONE update outcome that is an ASK, not news: the update failed AND
    // the automatic rollback did not complete, so the pod may be half-upgraded
    // and only a person on the host can fix it ("Run `synap doctor`"). A
    // type of its own so the registry row can say so: the default needs-you
    // role (it counts until read) and no expiry — it is never stale while the
    // pod is broken. Same producer and copy as `pod.update_failed`.
    type: "pod.update_rollback_failed",
    category: "system",
    needsYou: "item",
    label: "Update Rollback Failed",
    icon: "alert-triangle",
    priority: "high",
    titleTemplate: "Update to {{version}} {{headline}}",
    bodyTemplate: "{{detail}}",
    defaultChannels: ["in_app"],
    ttl: 0,
  },
  {
    // Plan "Pod resilience" G7b: the host's self-heal (`synap heal`,
    // synap-heal.timer) restarted a service Docker marked unhealthy. Produced
    // by `pod-heal-notice.ts` from deploy/state/events.jsonl, to the pod owner
    // + admins; `detail` says why (stuck / not answering / unhealthy, and the
    // request the last stall named). NEWS: the restart already happened and
    // nothing waits on the person, so informational and stale after a week.
    // One per service per 30 min (the heal window): heal can restart the
    // same service three times in it.
    type: "pod.service_restarted",
    category: "system",
    label: "Service Restarted",
    icon: "rotate-ccw",
    priority: "normal",
    titleTemplate: "Your pod restarted {{service}}",
    bodyTemplate: "{{detail}}",
    defaultChannels: ["in_app"],
    ttl: 0,
    needsYou: "informational",
    expiresAfterMs: STALE_NEWS_EXPIRY_MS,
    dedupeWindowMs: 30 * 60 * 1000,
  },
  {
    // The ASK of the pair above: heal restarted the service as many times as
    // its budget allows (3 per 30 min), it is still unhealthy, and heal has
    // stopped restarting it until it is healthy again. Only a person on the
    // host can act ("Run `synap doctor`"), like a failed rollback: the
    // headline item (opt-in), no expiry. Once per service per 6 h.
    type: "pod.service_heal_exhausted",
    category: "system",
    needsYou: "item",
    label: "Service Keeps Failing",
    icon: "alert-triangle",
    priority: "high",
    titleTemplate: "Your pod stopped restarting {{service}}: it keeps failing",
    bodyTemplate: "{{detail}}",
    defaultChannels: ["in_app"],
    ttl: 0,
    dedupeWindowMs: 6 * 60 * 60 * 1000,
  },
  {
    // The invite was the consent: a member who joined by a Pod invite linked
    // their Synap account through a first-party app, and no owner was asked
    // (`services/application-connections/invite-consent.ts`). News for the
    // owners and admins, and a DOOR, never a button that acts from the bell:
    // the app's page in Pod Admin says what was approved and why, and holds
    // "Unlink {email}" (`applicationConnections.unlinkAccount`). `sourceId`
    // is the connection id. NB the browser and relay route tables have no
    // `application_connection` row yet, so the door resolves nowhere there
    // until one is added (it opens Pod Admin's `/applications/sign-in/<id>`).
    type: "application_connection.linked_by_invite",
    category: "governance",
    label: "Account Linked by Invite",
    icon: "user-check",
    priority: "normal",
    titleTemplate: "{{email}} can now sign in as {{memberName}}",
    bodyTemplate:
      "{{memberName}} joined this Pod by your invite, so {{appName}} linked their Synap account without asking you. If this wasn't them, unlink it from the app's page.",
    defaultChannels: ["in_app"],
    ttl: 0,
    needsYou: "informational",
    actions: [
      {
        id: "review",
        label: "Review",
        variant: "primary",
        handler: { type: "navigate-object", kind: "application_connection" },
      },
    ],
  },
  {
    // What a start did with the built-in tools of a pod that already had some,
    // once, to its admins (`services/capabilities/built-in-tools-notice.ts`).
    type: "system.built_in_tools",
    category: "system",
    needsYou: "informational",
    label: "Built-in tools changed",
    icon: "package",
    priority: "normal",
    titleTemplate: "Check this pod's built-in tools",
    bodyTemplate: "{{summary}}",
    defaultChannels: ["in_app"],
    ttl: 0,
  },
  {
    // The stored files of private conversations were moved, once, to who keeps
    // them. Written by migration 0605 in the same transaction (title and
    // body already filled in); nothing else sends it.
    type: "system.conversation_files_closed",
    category: "system",
    needsYou: "informational",
    label: "Files from conversations closed",
    icon: "lock",
    priority: "normal",
    titleTemplate: "Files from your conversations have left their spaces",
    bodyTemplate: "{{summary}}",
    defaultChannels: ["in_app"],
    ttl: 0,
  },
  {
    // People who joined before roles existed wait for their owner's answer
    // (`services/roles-to-answer/roles-to-answer-notice.ts`): once per owner,
    // in their language; closed once nobody is left. Opens People.
    type: "roles.to_answer",
    category: "system",
    label: "People waiting for a role",
    icon: "users",
    priority: "normal",
    needsYou: "item",
    staysUntilAnswered: true,
    titleTemplate: "{{title}}",
    bodyTemplate: "{{body}}",
    dedupeWindowMs: 60 * 60 * 1000,
    defaultChannels: ["in_app"],
    ttl: 0,
  },
  {
    // An update of a space waits, said to whoever can accept it
    // (`services/package-updates/space-update-notices.ts`): ONE open notice
    // per admin for the whole pod, and one per space to its owner where no
    // admin can. Refreshed while unread, dismissed once nothing waits. A
    // heads-up, not a headline ask: nothing is blocked.
    type: "space.update_waiting",
    category: "system",
    label: "Space updates waiting",
    icon: "package",
    priority: "normal",
    // It waits for the person's yes or no, so it stays in Needs you until then.
    needsYou: "item",
    staysUntilAnswered: true,
    titleTemplate: "{{title}}",
    bodyTemplate: "{{body}}",
    dedupeWindowMs: 60 * 60 * 1000,
    defaultChannels: ["in_app"],
    ttl: 0,
  },
  {
    // A resource on the pod's host or database crossed its alert threshold
    // (plan P3, G10; `services/pod-health/notify.ts`): memory, swap, memory
    // pressure, a disk, Postgres connections, or the host's readings stopped.
    // Generalises the never-sent `pod.storage_warning`. To the pod owner +
    // admins, once per metric and level; dismissed when it clears. One row
    // per metric (`groupBy`), the status banner (`needsYou: "status"`).
    type: "pod.resource_warning",
    category: "system",
    label: "Pod resource warning",
    icon: "gauge",
    priority: "high",
    titleTemplate: "{{headline}}",
    bodyTemplate: "{{detail}}",
    defaultChannels: ["in_app", "os"],
    ttl: 0,
    groupBy: "metric",
    needsYou: "status",
  },
  {
    // An intelligence service reporting degraded/unhealthy. NOT
    // `connector.auth.expired` — that template asserts an expired credential,
    // and an IS outage is usually something else entirely. The body carries
    // the health endpoint's own detail rather than a guessed cause.
    //
    // OPERATOR-ONLY (P4, founder 2026-10-06). Its one producer
    // (`notify-service-unhealthy.ts`) sends it to the pod OWNER — the pod's
    // admin — plus the operator's Discord notice channel; no other member
    // receives it. It is `informational`, not `status`: it stays in that
    // admin's bell and never becomes the lens STATUS BANNER, because what
    // users see about AI is the ONE availability model
    // (`@synap-core/types/ai-availability`: a calm "AI is offline" with no
    // CTA), not this operator diagnosis. The title never names the internal
    // service ("Intelligence Hub is degraded").
    type: "system.intelligence_degraded",
    category: "system",
    label: "AI Service Degraded",
    icon: "brain-circuit",
    priority: "high",
    titleTemplate: "Operator check: AI service {{healthStatus}}",
    bodyTemplate: "{{errorMessage}}",
    defaultChannels: ["in_app", "os"],
    ttl: 0,
    needsYou: "informational",
  },
  {
    // A durable event (event_outbox, durable-events plan E2) failed its 12th
    // delivery try and is PARKED: kept, no longer retried. Its one producer
    // (`services/event-outbox/parked-events-signal.ts`, from the per-minute
    // sweeper) raises ONE card per parked fact type per UTC day for the pod's
    // owner and admins, and BUMPS that card's count on each further park of
    // the type that day (`bumpOpenByDedupeKey`), never a card per row. The
    // dedupe window only arms the open-row key (0281): the key carries the
    // day. In-app only (no push rule needed): an operator notice, not an ask
    // (`informational`, as `system.intelligence_degraded`).
    type: "system.events_parked",
    category: "system",
    label: "Updates not delivered",
    icon: "alert-triangle",
    priority: "high",
    titleTemplate: "Updates not delivered: {{eventLabel}}",
    bodyTemplate: "{{summary}}",
    defaultChannels: ["in_app"],
    ttl: 0,
    dedupeWindowMs: 24 * 60 * 60 * 1000,
    needsYou: "informational",
  },
  {
    // AI AVAILABILITY (W3 C5): the pod's pull saw its credits cross a low
    // mark (`services/ai-availability/notify.ts`). To the pod's payers (owner
    // + admins), once per (kind, mark, reset) while unread; dismissed when
    // the state changes. Health of the pod, not an ask: the status banner.
    // Words from the ONE deck (`aiAvailabilityCopy`): title and CTA.
    type: "ai.credits_low",
    // `system`, as every status-role type: the narrow banner reads that category.
    category: "system",
    label: "AI credits running low",
    icon: "gauge",
    priority: "normal",
    titleTemplate: "{{title}}",
    bodyTemplate: "{{action}}",
    defaultChannels: ["in_app"],
    ttl: 0,
    dedupeWindowMs: AI_AVAILABILITY_DEDUPE_WINDOW_MS,
    needsYou: "status",
  },
  {
    // AI AVAILABILITY (founder decision 4): the payment failed and the plan
    // is in its grace period. AI still runs, the payer must fix the payment
    // before it stops. To the payers, once per period while unread; dismissed
    // when the state changes. The status banner, like low credits; words from
    // the ONE deck (`aiAvailabilityCopy`).
    type: "ai.payment_due",
    category: "system",
    label: "Payment needed for AI",
    icon: "gauge",
    priority: "normal",
    titleTemplate: "{{title}}",
    bodyTemplate: "{{action}}",
    defaultChannels: ["in_app"],
    ttl: 0,
    dedupeWindowMs: AI_AVAILABILITY_DEDUPE_WINDOW_MS,
    needsYou: "status",
  },
  {
    // AI AVAILABILITY (W3 C5): AI stopped on this pod for a reason only a
    // payer can change (out of credits, payment needed, no AI on the plan).
    // To the payers, once per (kind, mark, reset) while unread, pushed;
    // dismissed when the state changes. Its door is the pod's Credits page,
    // where the deck's one CTA and the payer's link are. Agents never file
    // this: they point the person at it.
    type: "ai.unavailable",
    category: "ai",
    needsYou: "item",
    label: "AI stopped on this pod",
    icon: "gauge",
    priority: "high",
    titleTemplate: "{{title}}",
    bodyTemplate: "{{action}}",
    defaultChannels: ["in_app", "os"],
    actions: [
      {
        id: "open-credits",
        label: "Open credits",
        variant: "primary",
        handler: { type: "navigate-object", kind: "credits" },
      },
    ],
    ttl: 0,
    dedupeWindowMs: AI_AVAILABILITY_DEDUPE_WINDOW_MS,
  },
  {
    type: "system.issuer_pending_approval",
    category: "system",
    label: "Issuer Pending Approval",
    icon: "shield-alert",
    priority: "high",
    titleTemplate: "New external issuer needs approval",
    bodyTemplate: "{{displayName}} ({{issuerUrl}}) requested pod access.",
    defaultChannels: ["in_app", "os"],
    ttl: 0,
    // News ABOUT an ask, not the ask: the pending issuer is read from
    // `trusted_issuers` as an `access-request` row (signals), which has a door
    // and leaves needs-you on the decision. Counting this row too drew the
    // same ask twice — and this one, with no door, never cleared (bug 1,
    // 2026-10-12). `TrustedIssuerService` actions it when the issuer is decided.
    needsYou: "informational",
  },
  {
    // Founder decision 2 of 4 Nov: a passkey or a Relay device key was
    // added to or removed from the person's account. Every device hears it, so
    // a factor an AI or a thief added does not go unseen.
    type: "security.factor_changed",
    category: "system",
    label: "Sign-in factor changed",
    icon: "shield-alert",
    priority: "high",
    // Tokens from `notifyFactorChanged`: `factor` (passkey | device_key |
    // totp: a 2FA app | recovery_codes), `change` (added | removed | changed:
    // added to or removed from), `named` (yes | no: whether `label`, the
    // factor's own name, is sent).
    messageSyntax: "icu",
    titleTemplate:
      "{factor, select, passkey {{change, select, added {A passkey was added to your account} removed {A passkey was removed from your account} other {A passkey was added to or removed from your account}}} totp {{change, select, added {An authenticator app was added to your account} removed {An authenticator app was removed from your account} other {An authenticator app was added to or removed from your account}}} recovery_codes {{change, select, added {New recovery codes were made for your account} removed {Your recovery codes were cleared} other {Your recovery codes changed}}} other {{change, select, added {A device key was added to your account} removed {A device key was removed from your account} other {A device key was added to or removed from your account}}}}",
    bodyTemplate:
      "{named, select, yes {{label}. } other {}}If it wasn’t you, remove it in pod admin, Security.",
    defaultChannels: ["in_app", "os"],
    ttl: 0,
    needsYou: "informational",
  },
  {
    // "Add this device" (founder decision of 9 Nov 2026, session 84c74a23): a
    // NEW device asks to be approved. Every device of the person hears it, so
    // the person approves it on one they already use, or declines a request
    // that is not theirs. Tokens from `requestDeviceLink`: `label` (what the
    // new device calls itself), `id` (the request).
    type: "security.device_link_requested",
    category: "system",
    label: "A new device asks to be approved",
    icon: "shield-alert",
    priority: "high",
    messageSyntax: "icu",
    titleTemplate: "A device asks to confirm it’s you",
    bodyTemplate:
      "{label} wants to approve requests for you. If it’s you, open this on a device you already use and pick the number it shows. If not, decline it.",
    defaultChannels: ["in_app", "os"],
    ttl: 0,
    needsYou: "informational",
  },
  {
    // The recovery ladder (founder, 6 Nov 2026): "I lost my passkey". Every
    // device of the person hears each step, so a recovery an AI or a thief
    // started is seen and cancelled within its 24 h.
    type: "security.presence_recovery",
    category: "system",
    label: "Passkey recovery",
    icon: "shield-alert",
    priority: "high",
    // Tokens from `notifyPresenceRecovery`: `stage` (requested | cancelled |
    // completed).
    messageSyntax: "icu",
    titleTemplate:
      "{stage, select, requested {Someone asked to reset how you confirm it is you} cancelled {The reset of how you confirm it is you was cancelled} other {How you confirm it is you was reset}}",
    bodyTemplate:
      "{stage, select, requested {In 24 hours your passkeys, Face ID keys, authenticator app and recovery codes stop working here. If it wasn’t you, cancel it now in pod admin, Security.} cancelled {Nothing changed.} other {Add a passkey or Face ID again in pod admin, Security. If it wasn’t you, sign in and secure your account now.}}",
    defaultChannels: ["in_app", "os"],
    ttl: 0,
    needsYou: "informational",
  },
  {
    // Contract b64cc9f4, Pod item 4: the provider this pod federates with
    // ("Synap Cloud", the pod's `cp` sign-in) asked for a one-time link to
    // set or reset the person's password (`POST /api/federation/account-
    // access`, allowed only while the owner's Cloud trust is "sign in and
    // recover"). Every device hears it, so a link nobody asked for is seen
    // while it works. Token from `notifyProviderAccountLink`: `intent`
    // (setup | recover). The link itself is never in a notification.
    type: "security.provider_link_issued",
    category: "system",
    label: "Password link from Synap Cloud",
    icon: "shield-alert",
    priority: "high",
    messageSyntax: "icu",
    titleTemplate:
      "{intent, select, setup {Synap Cloud sent you a link to set your password} other {Synap Cloud sent you a link to reset your password}}",
    bodyTemplate:
      "It works once, for 15 minutes. If it wasn’t you, turn off recovery by Synap Cloud in pod admin, Security.",
    defaultChannels: ["in_app", "os"],
    ttl: 0,
    needsYou: "informational",
  },
  {
    // A key for the pod was made or replaced: the owner hears it, whoever made
    // it (`pod-key-created-notice.ts`, the rule `builtin:pod-key-told`).
    // Token: `keyName`.
    type: "security.pod_key_created",
    category: "system",
    label: "Pod key created",
    icon: "shield-alert",
    priority: "high",
    titleTemplate: "A key for this pod was created",
    bodyTemplate:
      "{{keyName}}. If you did not expect it, revoke it in pod admin, Keys.",
    defaultChannels: ["in_app", "os"],
    ttl: 0,
    dedupeWindowMs: windowMs("podKeyNoticeOnce"),
    needsYou: "informational",
  },
  {
    // W3 slice 3: a pod admin switched the proof of presence OFF (back to
    // report mode, which needed their own proof). Every pod admin hears it.
    type: "security.presence_mode_changed",
    category: "system",
    label: "Approvals in person turned off",
    icon: "shield-alert",
    priority: "high",
    titleTemplate: "Approvals no longer need you in person",
    bodyTemplate:
      "A pod admin switched it off. Sensitive approvals now pass on a signed-in session. Turn it back on in pod admin, Security.",
    defaultChannels: ["in_app", "os"],
    ttl: 0,
    needsYou: "informational",
  },
  {
    // W5: a pod admin changed what asks for a passkey (switching a row off
    // needed their own proof). Every pod admin hears it.
    type: "security.presence_sensitivity_changed",
    category: "system",
    label: "What asks for your passkey changed",
    icon: "shield-alert",
    priority: "high",
    titleTemplate: "What asks for a passkey changed",
    bodyTemplate:
      "A pod admin changed which approvals and actions ask for a passkey. See them in pod admin, Security.",
    defaultChannels: ["in_app", "os"],
    ttl: 0,
    needsYou: "informational",
  },
  {
    // "Change the owner" (founder, 15 Dec 2026): the person the owner invited
    // accepted and now owns the pod; the old owner stays as an admin. Token
    // from `notifyPodOwnershipHandedOver`: `ownerName` (a person's name).
    type: "pod.ownership_transferred",
    category: "system",
    label: "Pod owner changed",
    icon: "shield-check",
    priority: "high",
    titleTemplate: "{{ownerName}} now owns this pod",
    bodyTemplate:
      "They accepted your invitation. You stay as an admin. See People in pod admin.",
    defaultChannels: ["in_app"],
    ttl: 0,
    needsYou: "informational",
  },
  {
    type: "workspace.invite",
    category: "system",
    needsYou: "item",
    label: "Workspace Invite",
    icon: "users",
    priority: "high",
    titleTemplate: "You've been invited to {{workspaceName}}",
    bodyTemplate: "by {{inviterName}}",
    defaultChannels: ["in_app", "os"],
    ttl: 0,
    actions: [
      {
        id: "accept",
        label: "Accept",
        variant: "primary",
        handler: {
          type: "navigate",
          app: "settings",
          params: { tab: "workspaces" },
        },
      },
    ],
  },

  // ── Inbox ─────────────────────────────────────────────────────────────────
  {
    type: "inbox.email",
    category: "inbox",
    needsYou: "item",
    label: "New Email",
    icon: "mail",
    priority: "normal",
    titleTemplate: "{{subject}}",
    bodyTemplate: "From: {{sender}}",
    defaultChannels: ["in_app"],
    ttl: 0,
  },
  {
    type: "inbox.mention",
    category: "inbox",
    needsYou: "item",
    label: "Mention",
    icon: "at-sign",
    priority: "high",
    titleTemplate: "{{sender}} mentioned you",
    bodyTemplate: "{{preview}}",
    defaultChannels: ["in_app", "os"],
    ttl: 0,
  },
  {
    type: "inbox.priority_item",
    category: "inbox",
    needsYou: "item",
    label: "Priority Item",
    icon: "star",
    priority: "high",
    titleTemplate: "{{subject}}",
    bodyTemplate: "AI scored this as high priority",
    defaultChannels: ["in_app"],
    ttl: 0,
  },
  {
    // A HUMAN @mentioned another human in a channel/room. Distinct from
    // `inbox.mention` (imported inbox items) and from agent @handles (which route
    // to an AI, never notify a person). Clicking opens the channel in chat.
    type: "chat.mention",
    category: "inbox",
    needsYou: "item",
    label: "Mention",
    icon: "at-sign",
    priority: "high",
    titleTemplate: "{{sender}} mentioned you",
    bodyTemplate: "{{preview}}",
    defaultChannels: ["in_app", "os"],
    ttl: 0,
    actions: [
      {
        id: "view",
        label: "View",
        variant: "primary",
        // The channel IS the destination — routed through the ONE route table,
        // not an app+params pair. `sourceId` on this notification is the
        // channelId (see `channels/send-message.ts`), so no explicit id is
        // needed — and the `{{channelId}}` template that stood here never
        // interpolated (handlers are stored verbatim), so this also fixes a
        // link that shipped the literal braces to the client.
        handler: { type: "navigate-object", kind: "channel" },
      },
    ],
  },
  {
    // Someone replied to a comment thread this person started (Documents v2:
    // a comment is a message in the object's room). `sourceId` is the object
    // room's channelId — the room shows the thread with its jump door. A
    // reply that @mentions the author is a `chat.mention` instead, never both.
    type: "comment.reply",
    category: "inbox",
    needsYou: "item",
    label: "Reply to your comment",
    icon: "message-square",
    priority: "normal",
    titleTemplate: "{{sender}} replied to your comment",
    bodyTemplate: "{{preview}}",
    defaultChannels: ["in_app"],
    ttl: 0,
    actions: [
      {
        id: "view",
        label: "View",
        variant: "primary",
        handler: { type: "navigate-object", kind: "channel" },
      },
    ],
  },
  {
    // The room's owner added this person to a SESSION room
    // (`chat.addRoomMember`). Session rooms are roster-only, so this is the
    // moment the room was shared with them — the notification is their door
    // into it. `sourceId` is the channelId. News, not an ask: it never counts
    // toward needs-you.
    type: "chat.room_member_added",
    category: "inbox",
    label: "Added to a room",
    icon: "user-plus",
    priority: "normal",
    titleTemplate: "{{inviterName}} added you to {{roomTitle}}",
    bodyTemplate: "Open the room to catch up on the work.",
    defaultChannels: ["in_app", "os"],
    ttl: 0,
    needsYou: "informational",
    actions: [
      {
        id: "view",
        label: "Open room",
        variant: "primary",
        handler: { type: "navigate-object", kind: "channel" },
      },
    ],
  },

  // ── Sessions ──────────────────────────────────────────────────────────────
  {
    /**
     * The LAST open blocker of a session closed, so the work can resume.
     *
     * Fires once per unblocking, not once per closed blocker — a session
     * waiting on three things is not "unblocked" twice while two remain
     * (Asana's rule, and the reason the reactor re-derives `openBlockerIds`
     * instead of reacting to the close alone). A blocker is a session that
     * closed or a GOAL that closed (code-core F6). Producer: the
     * unblock rules (`session-unblock-reactor.ts`).
     */
    type: "session.unblocked",
    category: "system",
    label: "Session Unblocked",
    icon: "circle-play",
    priority: "normal",
    titleTemplate: "{{sessionTitle}} is unblocked",
    bodyTemplate: "{{blockerTitle}} closed — nothing else is blocking it.",
    defaultChannels: ["in_app"],
    ttl: 0,
    // The pod writes it on nobody's behalf: no asker, so it is never a
    // headline row (31 Oct: 7 of the founder's 92 rows were these).
    needsYou: "from_system",
    actions: [
      {
        id: "view",
        label: "Open Session",
        variant: "primary",
        // `sourceId` is the UNBLOCKED session's id (see the reactor), so no
        // explicit id is needed — the route table resolves it.
        handler: { type: "navigate-object", kind: "session" },
      },
    ],
  },
  {
    /**
     * An ANSWER was stored but could not be fully acted on: the answer
     * router (`services/reactions/answer-router.ts`) hit a passing fault on
     * the reactions job's last try (pg-boss's own count), so it gave up. One
     * kind may have acted and another not: the words say "fully". Without
     * this the answer would sit on its card with nothing done and nobody
     * told (effect-contract plan, D6). Producer: `routeAnswerEffect`, once
     * per answer (`groupKey`: the session and the answer's time). `sourceId`
     * is the session. It promises no retry: the card's answer door refuses
     * a slot already answered (`requireOpenAsk`, `answer-slot.ts`), so the
     * person cannot answer it again from the card; it says what happened and
     * opens the session.
     */
    type: "session.answer_not_acted",
    category: "system",
    label: "Answer not fully acted on",
    icon: "alert-triangle",
    priority: "high",
    titleTemplate: 'Your answer to "{{expectedLabel}}" was not fully acted on',
    bodyTemplate:
      "Your answer is saved, but Synap could not fully act on it after {{tries}} tries, so some of what waited on it may not have moved. Open the session to see where it stands.",
    defaultChannels: ["in_app"],
    ttl: 0,
    dedupeWindowMs: NOTIFICATION_REPEAT_WINDOW_MS,
    // The pod writes it on nobody's behalf (as `session.unblocked`).
    needsYou: "from_system",
    actions: [
      {
        id: "view",
        label: "Open Session",
        variant: "primary",
        handler: { type: "navigate-object", kind: "session" },
      },
    ],
  },
  {
    /**
     * A GOAL this session waited on (`blocked_by`) was DROPPED: it did not
     * deliver, so the session waits until its owner re-plans. A goal that
     * closed is `session.unblocked` instead, once nothing else holds the
     * session (code-core F6). Producer: `builtin:ended-goal-tells-waiting`
     * (`notifications/session-unblock-reactor.ts`). `sourceId` is the
     * waiting session.
     */
    type: "session.blocker_goal_ended",
    category: "system",
    needsYou: "item",
    label: "Goal it waited on ended",
    icon: "unlink",
    priority: "normal",
    titleTemplate: "{{blockerTitle}} is {{endedWord}}",
    bodyTemplate: "{{dependentTitle}} was waiting on it — {{outcome}}",
    defaultChannels: ["in_app"],
    ttl: 0,
    dedupeWindowMs: NOTIFICATION_REPEAT_WINDOW_MS,
    actions: [
      {
        id: "view",
        label: "Open Session",
        variant: "primary",
        handler: { type: "navigate-object", kind: "session" },
      },
    ],
  },
  {
    /**
     * A decision was ACCEPTED with a choice that NO step names as its arm
     * (decision arms, P5): nothing was skipped, every arm waits, and the
     * owner re-plans (add a step for the choice, or change the choice) —
     * never a silent green. Producer: `resolveDecisionArms`
     * (`services/focus-sessions/decision-arms.ts`), once per owner per
     * choice (`groupKey`). `sourceId` is one of the waiting steps.
     */
    type: "session.arm_unmatched",
    category: "system",
    needsYou: "item",
    label: "No step for a choice",
    icon: "split",
    priority: "high",
    titleTemplate: 'No step for "{{chosenOption}}" on {{decisionTitle}}',
    bodyTemplate:
      "{{sessionTitle}} and the other branches wait: add a step for this choice, or change it.",
    defaultChannels: ["in_app"],
    ttl: 0,
    actions: [
      {
        id: "view",
        label: "Open Session",
        variant: "primary",
        handler: { type: "navigate-object", kind: "session" },
      },
    ],
  },
  {
    /**
     * A decision's answer-by date passed and the default the PERSON set was
     * applied (the timeout arm, P5): it is accepted with that option, so its
     * arms settle. Producer: `sweepDecisionTimeouts`
     * (`services/decisions/decision-timeout.ts`), once per due date.
     * `sourceId` is the decision.
     */
    type: "decision.decided_by_timeout",
    category: "system",
    label: "Decided by your default",
    icon: "clock",
    priority: "normal",
    titleTemplate: '"{{decisionTitle}}" took your default: {{chosenOption}}',
    bodyTemplate:
      "Nobody answered by the date you set. {{waitingSteps}} waiting steps follow this choice.",
    defaultChannels: ["in_app"],
    ttl: 0,
    actions: [
      {
        id: "view",
        label: "Open Decision",
        variant: "primary",
        handler: { type: "navigate-object", kind: "entity" },
      },
    ],
  },
  {
    /**
     * A decision's answer-by date passed with no default the person set
     * (none, an agent's, or one it does not list): nothing was decided, the
     * steps wait (the timeout arm, P5). Producer: `sweepDecisionTimeouts`
     * (`services/decisions/decision-timeout.ts`), once per due date.
     * `sourceId` is the decision.
     */
    type: "decision.overdue",
    category: "system",
    needsYou: "item",
    label: "Decision overdue",
    icon: "clock",
    priority: "high",
    titleTemplate: '"{{decisionTitle}}" is past its answer-by date',
    bodyTemplate:
      "{{waitingSteps}} steps wait on your answer. Decide it, or set a default.",
    defaultChannels: ["in_app"],
    ttl: 0,
    actions: [
      {
        id: "view",
        label: "Open Decision",
        variant: "primary",
        handler: { type: "navigate-object", kind: "entity" },
      },
    ],
  },
  {
    /**
     * "Continue on desktop" — the person asked, from another device, for their
     * own desktop to pick up an object (decision D5, be431bee). Producer: the
     * ONE handoff door, `notifCenter.handoff` (`to: "desktop"`; the older
     * `requestHandoff` is a wrapper over it). `sourceType` is the object's
     * kind (any `HANDOFF_KINDS` member), `sourceId` its id, and the action's
     * kind and view are the row's own (`materializeActions`): a session sent
     * to its room opens the room.
     *
     * In-app ONLY, and capped there (`channelCeiling`): the request came FROM
     * the phone, so pushing it back to the phone is noise, whatever a routing
     * rule says. A running desktop receives it over the user room; a closed
     * one finds it unread in the inbox later. Opening is a click — never
     * automatic.
     */
    type: "handoff.continue",
    category: "system",
    needsYou: "item",
    label: "Continue on desktop",
    icon: "monitor",
    priority: "normal",
    titleTemplate: "Continue on desktop: {{title}}",
    // "another device", not "your phone": the door refuses agents, but any
    // human client (relay, CLI, a second desktop) can call it.
    bodyTemplate:
      "Sent from another device. Open it to pick up where you were.",
    defaultChannels: ["in_app"],
    channelCeiling: ["in_app"],
    ttl: 0,
    actions: [
      {
        id: "open",
        label: "Open",
        variant: "primary",
        handler: { type: "navigate-object" },
      },
    ],
  },
  {
    /**
     * "Send to phone" — the person asked, from their desktop, for their phone
     * to pick up an object (decision D5; where the verb shows: plan call 11,
     * d28ab079). Producer: `notifCenter.handoff` with `to: "phone"`. Same
     * pointer as `handoff.continue`: `sourceType` = the object's kind,
     * `sourceId` its id, the tap opens relay's own route for it.
     *
     * In-app AND push: the phone is the device that was asked, so the push IS
     * the delivery (a phone that gets no pushes finds it in its inbox). Its
     * push category, `sent-by-you`, is cap-exempt: the person's own ask never
     * spends the daily interruption budget (`@synap-core/types/push`).
     */
    type: "handoff.to_phone",
    category: "system",
    label: "Sent to your phone",
    icon: "smartphone",
    priority: "normal",
    titleTemplate: "From your desktop: {{title}}",
    bodyTemplate:
      "Sent from another device. Open it to pick up where you were.",
    defaultChannels: ["in_app", "os"],
    channelCeiling: ["in_app", "os"],
    ttl: 0,
    actions: [
      {
        id: "open",
        label: "Open",
        variant: "primary",
        handler: { type: "navigate-object" },
      },
    ],
  },
  {
    /**
     * NO PRODUCER since 25 Dec 2026 (decision 472bad3b: a failed check stays
     * with the agent; `PRODUCERLESS_NOTIFICATION_TYPES`). Kept so the rows
     * already written still render. It said: an agent spent its allowed
     * automatic attempts on a REQUIRED criterion and still could not pass it,
     * so the grade was the founder's to make.
     *
     * Category `ai`, not `governance`: nothing is being APPROVED here. The
     * governance category is the proposal lane (approve/reject an AI's write);
     * this is an AI handing back a judgement it could not make. `system` would
     * be a lie too — no component is unhealthy. Priority `high`, and BOTH
     * channels: the work is stopped until the founder answers, which is the
     * definition of an interrupt.
     *
     * ONE per session, not one per criterion — `dedupeWindowMs` on a
     * session-keyed groupKey. A second criterion escalating in the same run is
     * the same news and must not be a second push.
     *
     * `spentBy` (from `criterionAttempts`) chooses the words: `clipped` = the
     * AI judge saw only part of the work each time, which is not a failed
     * check (finding d294ec18); any other value, or none, = the attempts were
     * spent and it still does not pass.
     */
    type: "session.criterion_escalated",
    category: "ai",
    label: "Criterion needs your call",
    icon: "user-check",
    priority: "high",
    messageSyntax: "icu",
    titleTemplate: "Needs your call: {sessionTitle}",
    bodyTemplate:
      "{spentBy, select, clipped {{criterionStatement} — the AI judge could see only part of the work, so it needs your call. Mark it pass or fail.} other {{criterionStatement} — checked {attempts} times and still not passing. Mark it pass or fail.}}",
    defaultChannels: ["in_app", "os"],
    ttl: 0,
    groupBy: "sessionId",
    dedupeWindowMs: SESSION_ATTENTION_DEDUPE_WINDOW_MS,
    // The push is the interrupt; the live need is the criterion's owed slot.
    // As an "item" the row kept the session in needs-you after the person
    // graded it, and after the session closed, until someone read the bell
    // (16 of 92 needs-you rows on 31 Oct 2026, every one already graded or
    // still double-counted beside its slot).
    needsYou: "session-pointer",
    actions: [
      {
        id: "view",
        label: "Open session",
        variant: "primary",
        // `sourceId` is the session id (see the producer), so the route table
        // resolves it — and `pushTarget()` reads THIS handler to give the push
        // its `{kind,id}`, so the tap and the button land on one screen.
        handler: { type: "navigate-object", kind: "session" },
      },
    ],
  },
  {
    /**
     * An AGENT handed the person work in a session, or asked them something in
     * its room — the work waits on them. Producer: `notifySessionNeedsYou`
     * (`services/focus-sessions/notify-needs-you.ts`), called by every door that
     * can newly hand a slot to the person (block_output, addOutput, a PATCH or
     * create declaring an `owner: 'human'` slot, a followed playbook's
     * unanswered param, a headless run's owed param) and by `post_message` with
     * `kind: 'question'` in a session room. The door set is pinned by
     * `__tripwires__/needs-you-every-handoff-door.test.ts`.
     *
     * Never for the person's OWN write (no acting agent ⇒ no row).
     *
     * `high` + BOTH channels: a hand-off is work that has stopped until they
     * answer — the same definition of an interrupt the escalation uses. ONE per
     * session per window (session-keyed `dedupeWindowMs`): three slots and a
     * question in one working block are one piece of news, one push.
     */
    type: "session.needs_you",
    category: "ai",
    label: "Session needs you",
    icon: "hand",
    priority: "high",
    titleTemplate: "Needs you: {{sessionTitle}}",
    bodyTemplate: "{{summary}}",
    defaultChannels: ["in_app", "os"],
    ttl: 0,
    groupBy: "sessionId",
    dedupeWindowMs: SESSION_ATTENTION_DEDUPE_WINDOW_MS,
    // The push is the interrupt; the live need is the owed slot or the open
    // question. Counting the row too would count one need twice, and would
    // keep counting it after the need was met.
    needsYou: "session-pointer",
    actions: [
      {
        id: "view",
        label: "Open session",
        variant: "primary",
        // `sourceId` is the session id (see the producer).
        handler: { type: "navigate-object", kind: "session" },
      },
    ],
  },
  {
    /**
     * A session closed with required criteria still unmet. Producer: the
     * built-in rule `builtin:ended-with-criteria-unmet-told` (its `notify`
     * effect), on the session's move into closed or failed, and into stale
     * when a check the AI failed twice is what is left (decision 472bad3b);
     * its words are `session-criteria-unmet-notice.ts`.
     *
     * PRIOR ART SAYS THIS SHOULD NOT PUSH, and the founder overrode it
     * knowingly. A finished-but-flagged result is not, by the usual rule, an
     * interrupt — the work is over; nothing is waiting on the person. The
     * founder's counter is that a session closing flagged is precisely the
     * moment a course correction is cheap, and that the override is safe
     * BECAUSE it is toggleable per type. That toggle is the load-bearing half:
     * do not remove the `os` default without also removing the setting, and do
     * not remove the setting while this default stands.
     *
     * Priority `normal`, not `high`: nothing is blocked. Category `ai` — same
     * lane as the escalation, and for the same reason (an AI's judgement about
     * work, not a governance approval).
     */
    type: "session.closed.criteria_unmet",
    category: "ai",
    label: "Closed with criteria unmet",
    icon: "flag",
    priority: "normal",
    // ICU: `status` picks the title's word, `stale` = it stopped, not closed.
    messageSyntax: "icu",
    titleTemplate:
      "{status, select, stale {Stopped and flagged} other {Closed and flagged}}: {sessionTitle}",
    bodyTemplate:
      "{statusLabel} with {unmetSummary} — open the session to decide what to do.",
    defaultChannels: ["in_app", "os"],
    ttl: 0,
    groupBy: "sessionId",
    dedupeWindowMs: SESSION_ATTENTION_DEDUPE_WINDOW_MS,
    // The push stays (above); the COUNT does not: the session is closed, so
    // nothing waits on the person — news about finished work, never an ask.
    // Its door still opens the session. It goes stale with the work.
    needsYou: "informational",
    expiresAfterMs: STALE_NEWS_EXPIRY_MS,
    actions: [
      {
        id: "view",
        label: "Open session",
        variant: "primary",
        handler: { type: "navigate-object", kind: "session" },
      },
    ],
  },
];

// Fast lookup map (built once at module init)
export const NOTIFICATION_REGISTRY_MAP = new Map<string, NotificationDef>(
  NOTIFICATION_REGISTRY.map((def) => [def.type, def])
);

export function getNotificationDef(type: string): NotificationDef | undefined {
  return NOTIFICATION_REGISTRY_MAP.get(type);
}

/**
 * Types whose producer was DELIBERATELY retired. Their legacy unread rows are
 * news nobody will ever act on, so they are `"informational"` — out of
 * needs-you, still in the bell's history. Named, never inferred: an unknown
 * type NOT on this list stays an `"item"` (below), because a type we cannot
 * classify might still be an ask.
 *
 * - `session.room_update` — an agent's plain room update produces no
 *   notification at all (founder decision F, 2026-09-25); migration 0281
 *   marks its open rows read.
 */
export const RETIRED_NOTIFICATION_TYPES: ReadonlySet<string> = new Set([
  "session.room_update",
]);

/** How unread rows of `type` fold in needs-you (see `NotificationDef.foldBy`). */
export function needsYouFoldBy(type: string | undefined): "groupKey" | null {
  if (!type) return null;
  return NOTIFICATION_REGISTRY_MAP.get(type)?.foldBy ?? null;
}

/** The types needs-you keeps after they are read (`staysUntilAnswered`). */
export const staysUntilAnsweredTypes = (): string[] =>
  NOTIFICATION_REGISTRY.filter((d) => d.staysUntilAnswered).map((d) => d.type);

/**
 * The needs-you role of a notification type — its registry row's `needsYou`,
 * `"from_system"` (the heads-up fold) when a registered row omits it: being a
 * headline `"item"` is opt-in. A RETIRED type
 * ({@link RETIRED_NOTIFICATION_TYPES}) is `"informational"`. A type that is
 * NOT in the registry is an `"item"`: an unread row nobody can classify stays
 * visible rather than silently dropping out of the count.
 */
export function needsYouRole(
  type: string | undefined
): NotificationNeedsYouRole {
  if (!type) return "item";
  const def = NOTIFICATION_REGISTRY_MAP.get(type);
  if (def) return def.needsYou ?? "from_system";
  return RETIRED_NOTIFICATION_TYPES.has(type) ? "informational" : "item";
}
