/**
 * NotificationService
 *
 * Central service for creating and delivering notifications.
 *
 * Usage:
 *   await NotificationService.create({
 *     type: 'proposal.created',
 *     workspaceId, userId,
 *     sourceType: 'proposal', sourceId: proposalId,
 *     data: { proposalType: 'entity.create', description: '...' },
 *   });
 *
 * The service:
 * 1. Looks up the NotificationDef from registry
 * 2. Evaluates title/body templates with data
 * 3. Persists to notifications table
 * 4. Emits notification:new via Socket.IO (real-time bell update)
 * 5. Logs errors non-fatally (never throws)
 */

import {
  db,
  notifications,
  notificationPreferences,
  personTimeZone,
  workspaceMembers,
  and,
  eq,
  gte,
  isNull,
  drizzleSql,
  isUniqueViolation,
  CANONICAL_UUID_RE,
} from "@synap/database";
import { createLogger } from "@synap-core/core";
import { emitChatEvent } from "../utils/chat-realtime-broadcast.js";
import { SERVER_CONVERSATION_EVENTS } from "../realtime/socket-events.js";
import { dispatchOwed, oweEvent } from "@synap/events";
import { getNotificationDef } from "./registry.js";
import { noticeReach, unnamedWords } from "./subject-access.js";
import { formatMessage, type ParamValue } from "@synap-core/types/i18n";
import { sendExpoPush } from "./expo-push.js";
import { openLink, podPublicOrigin } from "../utils/deep-links.js";
import {
  classifyPush,
  pushEnvelope,
  type PushFacts,
  type PushPayloadExtras,
  type PushQuickAnswer,
} from "@synap-core/types/push";
import {
  agentPushLimitApplies,
  dueSoonBudgetApplies,
  dueSoonPushesToday,
  agentPushesCountedToday,
  decidePush,
  derivePushFacts,
  pushCapApplies,
  pushesCountedToday,
  readAgentPushDailyLimit,
  pushAboutMutedSession,
  withSessionMute,
  readPodPushSettings,
  recordPush,
  withinAgentPushLimit,
  withinDueSoonBudget,
  withinPushCap,
} from "./push-decision.js";
import type {
  DeliveryChannel,
  NotificationActionDef,
  NotificationDef,
} from "./registry.js";
import {
  CONNECTION_PREF_DEFAULTS,
  connectionNoticeDelivered,
  connectionPrefKey,
  readConnectionPrefs,
  type ConnectionNotifyLevel,
  type ConnectionRef,
} from "./connection-prefs.js";
import type {
  NotificationCategory,
  NotificationPriority,
} from "@synap/database";

const logger = createLogger({ module: "notification-service" });

// ---------------------------------------------------------------------------
// Template interpolation — simple {{variable}} replacement
// ---------------------------------------------------------------------------

function interpolate(template: string, data: Record<string, unknown>): string {
  return template.replace(/\{\{(\w+)\}\}/g, (_, key) => {
    const value = data[key];
    return value !== undefined && value !== null ? String(value) : "";
  });
}

/**
 * A notification's title and body from its registry row and the producer's
 * data: mustache `{{variable}}` by default, or, for a row declaring
 * `messageSyntax: "icu"`, ICU messages formatted in English (notifications are
 * not rendered per locale yet, rule i18n §8). Only string and number values
 * reach an ICU message; a missing one selects `other`. Pure.
 */
export function renderNotificationText(
  def: Pick<
    NotificationDef,
    "titleTemplate" | "bodyTemplate" | "messageSyntax"
  >,
  data: Record<string, unknown>
): { title: string; body: string } {
  if (def.messageSyntax === "icu") {
    const params: Record<string, ParamValue> = {};
    for (const [key, value] of Object.entries(data)) {
      if (typeof value === "string" || typeof value === "number") {
        params[key] = value;
      }
    }
    return {
      title: formatMessage(def.titleTemplate, params, "en"),
      body: formatMessage(def.bodyTemplate, params, "en"),
    };
  }
  return {
    title: interpolate(def.titleTemplate, data),
    body: interpolate(def.bodyTemplate, data),
  };
}

// ---------------------------------------------------------------------------
// Input type
// ---------------------------------------------------------------------------

export interface CreateNotificationInput {
  type: string;
  workspaceId?: string | null;
  userId: string;

  // Source traceability
  sourceType:
    | "proposal"
    | "connector"
    | "agent"
    | "system"
    | "inbox_item"
    | "proactive_message"
    | "session"
    | "automation"
    | "track"
    // A thing with a lifecycle (a status signal, status-flow W6).
    | "entity"
    // Library keep-alive: a group's id, or (resurfacing) the project's id.
    | "library_group"
    | "library"
    // A handoff (`notifCenter.handoff`): the object's own kind, any
    // `HANDOFF_KINDS` member — these three are named only by it.
    | "document"
    | "project"
    | "playbook";
  sourceId?: string;
  workspaceUrl?: string;

  // Template data (fills {{variables}} in title/body)
  data: Record<string, unknown>;

  /**
   * The ONE connection this notice is about (`<kind>:<id>`, the Connected
   * page's key). Set it on a type whose registry row declares
   * `connectionNotice`: the row is then gated on that connection's notify
   * level. Ignored on a type that declares none.
   */
  connection?: ConnectionRef;

  /**
   * The producer knows this is not worth an interruption (old news, e.g. a
   * status signal whose episode began long before it was raised): the row
   * lands in the bell and in needs-you, never on the phone.
   */
  inAppOnly?: boolean;

  // Override registry defaults (optional)
  groupKey?: string;
  /** Throw when the row cannot be written, so a retrying producer retries. */
  rethrowFailure?: boolean;
  expiresAt?: Date;
  /**
   * WHOSE ACTION RAISED THE NOTICE: the `notification.created` fact's actor
   * and the session it belongs to. The recipient (`userId`) owns the row and
   * the fact (its read floor) and is named in the fact's data
   * (`recipientUserId`); it is never the actor of an agent's notice. Absent:
   * the request's acting agent, no session.
   */
  cause?: { agentUserId?: string | null; sessionId?: string | null };

  /**
   * The row's level when the PRODUCER derived one (a needs-you ask's P-level,
   * `NEEDS_YOU_PRIORITY_NOTIFICATION_LEVEL`); else the registry's. Stored on
   * `notifications.priority` and sent to the bell; no push decision reads it.
   */
  priority?: NotificationPriority;

  /**
   * Where a TAP on this notification should land, as `{kind, id}` — the same
   * two-field vocabulary the clients' ONE route table already speaks
   * (`objectRouteFor` in relay, `objectNavTarget` in browser).
   *
   * Omit for the common case: `pushTarget()` derives it from the type's own
   * `navigate-object` action, so the push tap and the in-app action button
   * resolve through one declaration and cannot drift apart. Pass it only when
   * the destination is NOT what the registry action says.
   */
  target?: { kind: string; id: string; view?: string };

  /**
   * What only the PRODUCER knows about the push (`@synap-core/types/push`):
   * `facts` for `classifyPush` (omit ⇒ the pod derives them, see
   * `derivePushFacts`), the owed `slot` beside a `kind: "owed"` target, the
   * lock-screen `quickAnswer`, and the iOS `threadId` that stacks a session's
   * pushes. All optional; a type that sets none pushes exactly as before,
   * subject to its category.
   */
  push?: {
    facts?: PushFacts;
    slot?: string;
    quickAnswer?: PushQuickAnswer | null;
    threadId?: string;
    /**
     * The PUSH body, when it must differ from the row's: a quick-answerable
     * ask shows the question its lock-screen buttons answer
     * (`quickAnswerPushBody`). The bell row keeps the registry template.
     */
    body?: string;
  };
}

// ---------------------------------------------------------------------------
// The shape emitted over Socket.IO for the frontend bell
// ---------------------------------------------------------------------------

interface NotificationPayload {
  id: string;
  type: string;
  category: string;
  priority: string;
  title: string;
  body: string;
  icon: string | undefined;
  sourceType: string;
  sourceId: string | undefined;
  workspaceUrl: string | undefined;
  actions: unknown;
  status: "unread";
  createdAt: string;
}

// ---------------------------------------------------------------------------
// Channel resolution — the ONE place a notification's delivery channels are
// decided.
// ---------------------------------------------------------------------------

/**
 * Resolve which channels this notification actually goes out on.
 *
 * The vocabulary is NOT new: `notification_preferences.routingRules` has always
 * declared `"in_app" | "os" | "telegram" | "all" | "mute"`, and every registry
 * entry has always declared a `defaultChannels: DeliveryChannel[]`. Only two of
 * those five rule values were ever read (`"mute"`, `"os"`) and `defaultChannels`
 * had ZERO readers anywhere in the repo — so `"all"` and `"in_app"` behaved
 * identically, and the registry's own declared intent was ignored. This reads
 * all of it, and adds no sixth token of its own.
 *
 * `"mute"` is absent here on purpose: it is handled by the caller BEFORE the row
 * is written, because a muted notification is not persisted at all.
 *
 * QUIET HOURS apply to every INTERRUPTIVE channel, not just the socket. Quiet
 * hours mean "persist, don't interrupt" — a push transport that ignored them
 * would make the phone the single loudest channel at 3am, the exact inverse of
 * the setting. So `suppressRealtime` drops both `in_app` and `os`; the row is
 * still written above and is waiting in the bell in the morning.
 */
function resolveChannels(
  def: NotificationDef,
  categoryRule: string | undefined,
  suppressRealtime: boolean
): Set<DeliveryChannel> {
  let channels: Set<DeliveryChannel>;

  switch (categoryRule) {
    case "in_app":
      channels = new Set<DeliveryChannel>(["in_app"]);
      break;
    case "os":
      channels = new Set<DeliveryChannel>(["os"]);
      break;
    case "all":
      channels = new Set<DeliveryChannel>(["in_app", "os"]);
      break;
    case "telegram":
      // Declared in the routingRules vocabulary but NOT implemented. It used to
      // fall through to the ordinary socket emit with no log line at all, so a
      // user who picked Telegram silently got in-app instead and nothing
      // anywhere said so. Still unimplemented — but now it says so, and it
      // falls back to the type's declared defaults rather than pretending.
      logger.warn(
        { type: def.type, category: def.category },
        "routingRules value 'telegram' is not implemented — falling back to the " +
          "notification type's defaultChannels"
      );
      channels = new Set<DeliveryChannel>(def.defaultChannels);
      break;
    default:
      // No rule (or an unrecognized one) → the type's declared defaults.
      channels = new Set<DeliveryChannel>(def.defaultChannels);
      break;
  }

  if (suppressRealtime) {
    channels.delete("in_app");
    channels.delete("os");
  }

  // The type's own ceiling wins over any routing rule (registry `channelCeiling`).
  if (def.channelCeiling) {
    const allowed = new Set(def.channelCeiling);
    for (const channel of channels) {
      if (!allowed.has(channel)) channels.delete(channel);
    }
  }

  return channels;
}

// ---------------------------------------------------------------------------
// Quiet hours — the RECIPIENT's clock
// ---------------------------------------------------------------------------

/**
 * `HH:MM` for `at`, as read in `timeZone`.
 *
 * `Intl` is the one correct way to do this: it handles DST transitions and
 * half-hour offsets, which any `getTimezoneOffset()` arithmetic gets wrong
 * twice a year. An INVALID or unknown IANA name throws inside `Intl`, and a
 * throw here would abort the whole notification — so it falls back to UTC and
 * says so. Quiet hours computed in the wrong zone is a bad interruption; a
 * notification lost to a bad timezone string is a lost notification, and those
 * are not the same cost.
 */
export function localHourMinute(at: Date, timeZone: string): string {
  try {
    return new Intl.DateTimeFormat("en-GB", {
      timeZone,
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    }).format(at);
  } catch {
    logger.warn(
      { timeZone },
      "Unknown IANA timezone — quiet hours read in UTC"
    );
    return new Intl.DateTimeFormat("en-GB", {
      timeZone: "UTC",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    }).format(at);
  }
}

/**
 * The recipient's IANA timezone, for the quiet-hours window.
 *
 * A FAILED read degrades to "UTC" and LOGS, rather than propagating. This is a
 * deliberate exception to "empty ≠ failed, never swallow", and the reason is
 * the cost asymmetry: `create()` wraps everything in a non-fatal catch, so an
 * exception here does not surface an error anywhere — it silently drops the
 * WHOLE notification. That is strictly worse than computing one window in the
 * wrong zone, and it is not hypothetical: it happened the moment this read was
 * added, in a harness without the `users` table, and it cost every notification
 * rather than one quiet-hours decision. The log line is what keeps it honest;
 * nothing downstream reads this value as data.
 */
async function recipientTimezone(userId: string): Promise<string> {
  try {
    // A stored name Intl does not know reads as UTC (as `localHourMinute`
    // does), so no reader downstream — the push count's SQL — ever sees it.
    return await personTimeZone(db, userId);
  } catch (err) {
    logger.warn(
      { err, userId },
      "Could not read recipient timezone — quiet hours read in UTC"
    );
    return "UTC";
  }
}

// ---------------------------------------------------------------------------
// Per-connection notify level
// ---------------------------------------------------------------------------

/**
 * The person's notify level for one connection. A FAILED read degrades to the
 * default (`problems`) and LOGS — the same cost asymmetry as
 * `recipientTimezone`: a throw here would drop the whole notice inside
 * `create()`'s non-fatal catch, so a broken preference read would silence
 * exactly the "your connection stopped" news the default exists to deliver.
 */
async function connectionNotifyLevel(
  userId: string,
  connection: ConnectionRef
): Promise<ConnectionNotifyLevel> {
  try {
    const prefs = await readConnectionPrefs(userId);
    return (
      prefs[connectionPrefKey(connection)]?.notify ??
      CONNECTION_PREF_DEFAULTS.notify
    );
  } catch (err) {
    logger.warn(
      { err, userId, connection },
      "Could not read connection notify level — applying the default"
    );
    return CONNECTION_PREF_DEFAULTS.notify;
  }
}

// ---------------------------------------------------------------------------
// Push tap target — WHERE a tap on the phone lands.
// ---------------------------------------------------------------------------

/**
 * Resolve the `{kind, id, view?}` a push should carry so the device can route
 * the tap.
 *
 * THE DEFECT THIS CLOSES: the push payload carried `sourceType`/`sourceId` and
 * a `deepLink` minted for `sourceType === 'proposal'` ONLY. Relay's push router
 * (`routeForPushNotificationData`) reads, in order, an explicit link, then the
 * proposal special case, then `{kind, id}` — and NOTHING in the pod ever sent
 * the third. Its `session` and `room` routes were built with zero producers, so
 * a session push arrived, rendered correctly, and tapped to NOTHING. Silently:
 * no error, no log, no fallback screen. That is the worst shape a bug can take,
 * because it looks exactly like a feature that works.
 *
 * DERIVED, not re-declared. The registry already says where each type's object
 * lives — its `navigate-object` action, whose `kind`/`view` the in-app button
 * uses and whose omitted `id` means "this notification's `sourceId`". Reading
 * that same handler here means the tap target and the button target are ONE
 * declaration. A second hand-written kind-per-type table would be a fork the
 * moment either side changed, which is the exact mistake `navigate-object`
 * exists to prevent.
 *
 * Returns `undefined` when the type has no `navigate-object` action, or has one
 * with no literal id and no `sourceId` to stand in — a `{kind}` with no id is
 * not routable, and a dead link is worse than none (the same judgement the
 * proposal-only `deepLink` narrowing already made).
 */
export function pushTarget(
  def: NotificationDef,
  input: Pick<CreateNotificationInput, "sourceId" | "target"> &
    Partial<Pick<CreateNotificationInput, "sourceType">>
): { kind: string; id: string; view?: string } | undefined {
  if (input.target) return input.target;

  for (const action of materializeActions(def.actions, input)) {
    const handler = action.handler;
    if (handler.type !== "navigate-object" || !handler.kind) continue;
    const id = handler.id ?? input.sourceId;
    if (!id) continue;
    return {
      kind: handler.kind,
      id,
      ...(handler.view ? { view: handler.view } : {}),
    };
  }
  return undefined;
}

/**
 * The actions a row STORES: the registry's, verbatim, except a
 * `navigate-object` handler with no `kind` — "this row's own object", declared
 * by a type whose rows point at different kinds (the handoff types). Its kind
 * (and view, when the handler names none) are written in from the producer's
 * `target`, else the row's `sourceType`, so every persisted row and socket
 * payload carries a literal kind and no client ever reads one without.
 *
 * Returns the registry array itself when nothing needs writing in, so every
 * other type is stored exactly as before. Pure.
 */
export function materializeActions(
  actions: NotificationActionDef[] | undefined,
  input: Pick<CreateNotificationInput, "target"> &
    Partial<Pick<CreateNotificationInput, "sourceType">>
): NotificationActionDef[] {
  const list = actions ?? [];
  if (
    !list.some(
      (a) =>
        a.handler.type === "navigate-object" && a.handler.kind === undefined
    )
  ) {
    return list;
  }
  const own: { kind?: string; view?: string } = input.target ?? {
    kind: input.sourceType,
  };
  // No object to name: the handler stays kind-less and no reader routes it.
  if (!own.kind) return list;
  const kind = own.kind;
  return list.map((action) => {
    const handler = action.handler;
    if (handler.type !== "navigate-object" || handler.kind !== undefined) {
      return action;
    }
    const view = handler.view ?? own.view;
    return {
      ...action,
      handler: {
        ...handler,
        kind,
        ...(view ? { view } : {}),
      },
    };
  });
}

/**
 * The row's `groupKey`: the caller's, else `<scope>:<type>:<groupBy value>`
 * when the registry names a `groupBy` field the data carries. `<scope>` is the
 * workspace id, or `pod` for a POD-WIDE row — which until W2 got no key at
 * all, so a windowed type raised pod-wide was never deduped (census §3c).
 * Pure.
 */
export function resolveNotificationGroupKey(
  def: Pick<NotificationDef, "groupBy">,
  input: Pick<
    CreateNotificationInput,
    "groupKey" | "workspaceId" | "type" | "data"
  >
): string | undefined {
  if (input.groupKey) return input.groupKey;
  if (!def.groupBy) return undefined;
  const groupVal = input.data[def.groupBy];
  if (!groupVal) return undefined;
  return `${input.workspaceId ?? "pod"}:${input.type}:${groupVal}`;
}

/**
 * The OPEN-row dedupe key (`notifications.dedupe_key`, migration 0281): the
 * groupKey of a type that declares a dedupe window, else nothing. Only a type
 * whose groupKey IS its identity may be constrained — `proposal.created`
 * shares one key across an agent's whole run and must never be. Pure.
 */
export function resolveNotificationDedupeKey(
  def: Pick<NotificationDef, "dedupeWindowMs">,
  groupKey: string | undefined
): string | undefined {
  return def.dedupeWindowMs && groupKey ? groupKey : undefined;
}

// ---------------------------------------------------------------------------
// Service
// ---------------------------------------------------------------------------

export const NotificationService = {
  /**
   * Create a notification, persist it, and emit it over Socket.IO.
   * Non-fatal — logs errors but never throws.
   */
  async create(input: CreateNotificationInput): Promise<string | undefined> {
    const def = getNotificationDef(input.type);
    if (!def) {
      logger.warn({ type: input.type }, "Unknown notification type — skipping");
      return undefined;
    }

    const words = renderNotificationText(def, input.data);
    const actions = materializeActions(def.actions, input);

    const groupKey = resolveNotificationGroupKey(def, input);
    const dedupeKey = resolveNotificationDedupeKey(def, groupKey);

    try {
      // ── The reader ─────────────────────────────────────────────────────
      // A notice goes only to someone who may open what it is about, by their
      // own rights (`subject-access.ts`): else no row, no push, no socket.
      const reach = await noticeReach(input.userId, { ...input, groupKey });
      if (!reach.opens) {
        logger.debug(
          {
            type: input.type,
            userId: input.userId,
            sourceType: input.sourceType,
            sourceId: input.sourceId,
          },
          "The recipient may not open what this is about — skipping"
        );
        return undefined;
      }
      // What else its words name is named to who may open it.
      const { title, body } = reach.names
        ? words
        : { ...words, ...unnamedWords(input.type) };

      // ── Routing enforcement ────────────────────────────────────────────
      // Check user preferences: global kill switch, routing rules, quiet hours.
      // routingRules stores category-based rules: { "governance": "mute", "ai": "in_app", ... }
      // If a category is "mute", skip entirely (don't persist, don't emit).
      // Workspace row first, then the user's POD-LEVEL row (workspaceId IS
      // NULL) as the fallback. This used to read `input.workspaceId ? … : null`
      // — so a pod-wide notification (workspaceId === null) resolved NO
      // preferences at all and silently ignored the kill switch, every mute,
      // and quiet hours. That hole is load-bearing now that a channel can ring
      // a phone: `proposal.created` is the type most often raised pod-wide, and
      // it defaults to the `"os"` channel. Without this, the one notification
      // most likely to fire at 3am is the one that could not be quieted.
      const prefs =
        (input.workspaceId
          ? await db.query.notificationPreferences.findFirst({
              where: and(
                eq(notificationPreferences.userId, input.userId),
                eq(notificationPreferences.workspaceId, input.workspaceId)
              ),
            })
          : undefined) ??
        (await db.query.notificationPreferences.findFirst({
          where: and(
            eq(notificationPreferences.userId, input.userId),
            isNull(notificationPreferences.workspaceId)
          ),
        }));

      // Global kill switch — skip everything if notifications are disabled
      if (prefs?.enabled === false) {
        logger.debug(
          { type: input.type, userId: input.userId },
          "Notifications disabled for user — skipping"
        );
        return undefined;
      }

      // Per-category routing rule
      const rules = (prefs?.routingRules ?? {}) as Record<string, string>;
      // MORE SPECIFIC WINS. This used to read `rules[def.category] ?? rules[input.type]`,
      // which made every per-TYPE rule dead the moment its category carried one:
      // a user who muted `ai` could never re-enable `session.criterion_escalated`
      // alone, and one who set `ai: "in_app"` could never push that single type.
      // The per-type half of the vocabulary has existed in `routingRules` all
      // along, so the settings screen would have rendered a control that wrote a
      // real row and silently did nothing — a preference shipped without the half
      // that reads it, in its worst form (the half exists and is overruled).
      // Category stays the fallback, so a category rule still governs every type
      // that has not been named individually.
      const categoryRule = rules[input.type] ?? rules[def.category];
      if (categoryRule === "mute") {
        logger.debug(
          { type: input.type, category: def.category },
          "Notification muted by user preference — skipping"
        );
        return undefined;
      }

      // Per-connection level — the person said what they hear about THIS
      // connection. Not persisted when it says no: a notice they opted out of
      // is not waiting in the bell either (same as a mute).
      if (input.connection && def.connectionNotice) {
        const level = await connectionNotifyLevel(
          input.userId,
          input.connection
        );
        if (!connectionNoticeDelivered(level, def.connectionNotice)) {
          logger.debug(
            { type: input.type, connection: input.connection, level },
            "Connection notice off by the person's level for it — skipping"
          );
          return undefined;
        }
      }

      // Quiet hours — suppress real-time emission (still persist to DB for later viewing)
      let suppressRealtime = false;
      if (
        prefs?.quietHoursEnabled &&
        prefs.quietHoursStart &&
        prefs.quietHoursEnd
      ) {
        // THE RECIPIENT'S clock, not the server's. `notifications.ts:162`
        // documents this window as "(local time, user's timezone)" and the code
        // read `now.getHours()` — the SERVER's local time. A pod in UTC serving
        // a founder in UTC+2 applied a 22:00–08:00 window at 00:00–10:00 their
        // time: silent through their morning, and ringing at midnight. The
        // column this needs has existed all along (`users.timezone`, IANA,
        // default "UTC"), so this was a wrong read, not a missing feature.
        const hhmm = localHourMinute(
          new Date(),
          await recipientTimezone(input.userId)
        );
        const start = prefs.quietHoursStart;
        const end = prefs.quietHoursEnd;
        // Handle overnight ranges (e.g., 22:00 → 08:00)
        const inQuietHours =
          start <= end
            ? hhmm >= start && hhmm < end
            : hhmm >= start || hhmm < end;
        if (inQuietHours) {
          suppressRealtime = true;
        }
      }

      // ── Dedupe ─────────────────────────────────────────────────────────
      // A type that declares a suppression window is saying its `groupKey` IS
      // its identity, so a second event inside the window is the same news.
      // Checked HERE, before the insert, because the row is what a push is made
      // from: suppressing the interruption alone would still leave N identical
      // rows stacking up in the bell, and suppressing after the insert would
      // race with itself. `groupKey` itself is not unique (it must not be:
      // `proposal.created` shares one key across an agent's whole run), so
      // this read alone is a read-then-write two simultaneous events could
      // both pass. The insert below closes that race on `dedupe_key` — set
      // ONLY for windowed types — with a partial unique index (0281).
      //
      // OPEN rows only (W2 review): a row the person already READ (or
      // dismissed/actioned) is news they have seen; the next occurrence is
      // new news and must land, even inside the window. Only a repeat of
      // something still unread (or snoozed) is noise.
      if (def.dedupeWindowMs) {
        if (!groupKey) {
          logger.warn(
            { type: input.type },
            "Type declares dedupeWindowMs but no groupKey resolved — not deduped"
          );
        } else {
          const [existing] = await db
            .select({ id: notifications.id })
            .from(notifications)
            .where(
              and(
                eq(notifications.userId, input.userId),
                eq(notifications.type, input.type),
                eq(notifications.groupKey, groupKey),
                drizzleSql`${notifications.status} IN ('unread', 'snoozed')`,
                gte(
                  notifications.createdAt,
                  new Date(Date.now() - def.dedupeWindowMs)
                )
              )
            )
            .limit(1);
          if (existing) {
            logger.debug(
              { type: input.type, groupKey, existingId: existing.id },
              "Notification suppressed — same group already raised inside the dedupe window"
            );
            return undefined;
          }
        }
      }

      const values = {
        workspaceId: input.workspaceId,
        userId: input.userId,
        type: input.type,
        category: def.category as NotificationCategory,
        priority: input.priority ?? (def.priority as NotificationPriority),
        title,
        body,
        icon: def.icon ?? undefined,
        sourceType: input.sourceType,
        sourceId: input.sourceId ?? undefined,
        workspaceUrl: input.workspaceUrl ?? undefined,
        actions,
        groupKey: groupKey ?? undefined,
        dedupeKey: dedupeKey ?? undefined,
        expiresAt:
          input.expiresAt ??
          (def.expiresAfterMs
            ? new Date(Date.now() + def.expiresAfterMs)
            : undefined),
      };
      // THE RACE GUARD (migration 0281). The read above collapses a storm; the
      // partial unique index makes the collapse hold under concurrency — at
      // most one OPEN row per (user, dedupeKey). An insert that loses to an
      // open row (SQLSTATE 23505) becomes a REFRESH of that row, gated on the
      // window in SQL: a repeat whose window ELAPSED while the old row sat
      // unread re-raises it (content + created_at — it moves to the top, never
      // a second row); a repeat INSIDE the window (the racing twin that
      // slipped past the read) updates nothing and is suppressed exactly as
      // the read would have. A plain insert + catch rather than ON CONFLICT so
      // a database without the index (a harness, a pod mid-migration) still
      // writes the notification instead of failing every windowed type.
      // No Date bind — postgres.js 3.4.8 crashes on it on the pod image.
      //
      // THE FACT (durable events W-d, E-β2): `notification.created` is OWED
      // in the same transaction as the row (or its refresh), then delivered
      // after the commit: the row and its fact commit together. The insert
      // runs in a savepoint, so the 23505 it may lose with does not abort the
      // transaction the refresh and the owe run in. Before, the fact was a
      // fire-and-forget emit beside a second, bare `notification.created`
      // events row; the delivery now appends the ONE row.
      const created = await db.transaction(async (tx) => {
        let written: { id: string } | undefined;
        try {
          [written] = await tx.transaction((sp) =>
            sp
              .insert(notifications)
              .values(values)
              .returning({ id: notifications.id })
          );
        } catch (err) {
          if (!dedupeKey || !def.dedupeWindowMs || !isUniqueViolation(err))
            throw err;
          [written] = await tx
            .update(notifications)
            .set({
              title,
              body,
              icon: def.icon ?? null,
              sourceType: input.sourceType,
              sourceId: input.sourceId ?? null,
              workspaceUrl: input.workspaceUrl ?? null,
              actions,
              createdAt: drizzleSql`now()`,
              // Re-raised news expires from its new moment, not the old one.
              ...(def.expiresAfterMs
                ? {
                    expiresAt: drizzleSql`now() + (${def.expiresAfterMs}::bigint * interval '1 millisecond')`,
                  }
                : {}),
              // New news resurfaces: a snoozed row that is re-raised comes back
              // unread (the snooze deferred the OLD occurrence, not this one).
              status: "unread",
              snoozedUntil: null,
            })
            .where(
              and(
                eq(notifications.userId, input.userId),
                eq(notifications.dedupeKey, dedupeKey),
                drizzleSql`${notifications.status} IN ('unread', 'snoozed')`,
                drizzleSql`${notifications.createdAt} < now() - (${def.dedupeWindowMs}::bigint * interval '1 millisecond')`
              )
            )
            .returning({ id: notifications.id });
          if (!written) {
            logger.debug(
              { type: input.type, dedupeKey },
              "Notification suppressed — an open row holds this dedupe key inside the window"
            );
          }
        }
        if (!written) return null;
        return {
          row: written,
          owed: await oweEvent(tx, {
            subjectType: "notification",
            action: "created",
            subjectId: written.id,
            userId: input.userId,
            // The outbox keys a space by uuid (the canonical text, as the
            // review fact's `uuidFromTextSql` reads it): anything else is no
            // space, never a reason to lose the notification.
            workspaceId:
              input.workspaceId && CANONICAL_UUID_RE.test(input.workspaceId)
                ? input.workspaceId
                : null,
            data: {
              notificationId: written.id,
              notificationType: input.type,
              category: def.category,
              recipientUserId: input.userId,
            },
            // The cause's actor and session (`cause`), never the recipient:
            // an agent's proposal raised its notice inside the agent's
            // session, and the fact named the person told, with no session.
            ...(input.cause?.agentUserId
              ? { agentUserId: input.cause.agentUserId }
              : {}),
            sessionId: input.cause?.sessionId ?? null,
            source: "system",
            delivery: "full",
          }),
        };
      });

      if (!created) return undefined;
      const { row, owed } = created;

      // The automation fan-out and the fact's ONE events row (audit trail,
      // cross-pod sync): the owed fact's delivery (never throws).
      await dispatchOwed(owed);

      // Emit real-time event to the RECIPIENT's user room
      const payload: NotificationPayload = {
        id: row.id,
        type: input.type,
        category: def.category,
        priority: input.priority ?? def.priority,
        title,
        body,
        icon: def.icon ?? undefined,
        sourceType: input.sourceType,
        sourceId: input.sourceId ?? undefined,
        workspaceUrl: input.workspaceUrl ?? undefined,
        actions,
        status: "unread",
        createdAt: new Date().toISOString(),
      };

      // ── THE one channel-selection point ──────────────────────────────
      // Fire-and-forget — no channel ever blocks the caller, and the row above
      // is already persisted, so a channel that declines (or fails) only costs
      // the interruption, never the notification.
      const channels = resolveChannels(def, categoryRule, suppressRealtime);
      if (input.inAppOnly) channels.delete("os");

      if (channels.has("in_app")) {
        // Deliver to the RECIPIENT's user room — never the workspace room. The
        // bridge emits once per room key present, so passing `workspaceId` would
        // fan a private notification to every workspace member (disclosure), and
        // gating the emit on `!!input.workspaceId` dropped pod-wide
        // (null-workspace) notifications from realtime entirely — the W0 hole
        // that left pod-wide governance proposals silent in the bell.
        emitChatEvent({
          event: SERVER_CONVERSATION_EVENTS.NOTIFICATION_NEW,
          data: { notification: payload, userId: input.userId },
          userId: input.userId,
        });
      }

      const target = pushTarget(def, input);

      // ── Is the push EARNED? (`push-decision.ts`) ─────────────────────
      // The transport above says `os` may be used; the push contract says
      // whether this notification deserves it. Decided in its own try: the
      // row is already persisted and the bell already told, so a failed read
      // here costs the interruption (logged), never the notification.
      let pushCategory: PushPayloadExtras["pushCategory"] | null = null;
      let pushDueSoon = false;
      if (channels.has("os")) {
        try {
          const facts = await (input.push?.facts ?? derivePushFacts(input));
          let pod: Awaited<ReturnType<typeof readPodPushSettings>>;
          try {
            pod = await readPodPushSettings(input.userId);
          } catch (err) {
            // The person's settings could not be read. A BLOCKING ASK still
            // goes out on its category default (an agent is stopped until
            // they answer; silence is the costlier miss); anything else is
            // skipped. Logged either way — never read as "no settings".
            if (classifyPush(input.type, facts) !== "blocking-ask") throw err;
            logger.warn(
              { err, type: input.type, notificationId: row.id },
              "Push settings unreadable — blocking ask pushed on its category default"
            );
            pod = { prefs: {}, routingRules: {} };
          }
          let decision = decidePush({
            type: input.type,
            // A FORCED push reads the POD-WIDE rule only: a workspace
            // override row must never ring a phone the person silenced.
            typeRule: pod.routingRules[input.type],
            facts,
            prefs: pod.prefs,
          });
          // The person muted this notification's session (rule 5): held
          // back before the budget, so it is never counted. A failed lookup
          // keeps the push (logged): an unread mute must not silence a
          // blocking ask, and the person can mute again.
          try {
            decision = withSessionMute(
              decision,
              await pushAboutMutedSession(
                { ...input, target },
                pod.prefs.mutedSessions
              )
            );
          } catch (err) {
            logger.warn(
              { err, type: input.type, notificationId: row.id },
              "Session mute unreadable — push decided without it"
            );
          }
          // The interruption budget, counted in the person's own day — read
          // only when it applies, so an exempt or forced push never waits on
          // it. A failed count skips the push, except a blocking ask (as for
          // unreadable settings above).
          // The due-soon budget (rule 3b), BEFORE the cap: `answerBy` is the
          // asking agent's field, so each agent breaks Focus at most
          // PUSH_DUE_SOON_DAILY_PER_AGENT time(s) a day; past it the push is
          // a normal one the cap below may hold back. A failed count keeps
          // the push but drops its break-through (logged): never louder on
          // an unread budget.
          if (dueSoonBudgetApplies(decision)) {
            try {
              decision = withinDueSoonBudget(
                decision,
                await dueSoonPushesToday(
                  input.userId,
                  facts.agentUserId ?? null,
                  await recipientTimezone(input.userId)
                )
              );
            } catch (err) {
              decision = withinDueSoonBudget(
                decision,
                Number.POSITIVE_INFINITY
              );
              logger.warn(
                { err, type: input.type, notificationId: row.id },
                "Due-soon budget unreadable — pushed as a normal push"
              );
            }
          }
          if (pushCapApplies(decision)) {
            try {
              decision = withinPushCap(
                decision,
                await pushesCountedToday(
                  input.userId,
                  await recipientTimezone(input.userId)
                )
              );
            } catch (err) {
              if (decision.category !== "blocking-ask") throw err;
              logger.warn(
                { err, type: input.type, notificationId: row.id },
                "Push count unreadable — blocking ask pushed without the daily cap"
              );
            }
          }
          // The agent's OWN limit (rule 4b), when the person set one in that
          // agent's settings — none by default (decision 9bc9f75c). A failed
          // read skips the push, except a blocking ask (as above).
          const agentUserId = facts.agentUserId;
          if (decision.push && agentUserId) {
            try {
              const limit = await readAgentPushDailyLimit(agentUserId);
              if (agentPushLimitApplies(decision, agentUserId, limit)) {
                decision = withinAgentPushLimit(
                  decision,
                  limit,
                  await agentPushesCountedToday(
                    input.userId,
                    agentUserId,
                    await recipientTimezone(input.userId)
                  )
                );
              }
            } catch (err) {
              if (decision.category !== "blocking-ask") throw err;
              logger.warn(
                { err, type: input.type, notificationId: row.id },
                "Agent push limit unreadable — blocking ask pushed without it"
              );
            }
          }
          if (!decision.push) {
            channels.delete("os");
            logger.debug(
              { type: input.type, reason: decision.reason },
              "Push not earned — in-app only"
            );
          } else {
            pushCategory = decision.category;
            pushDueSoon = decision.dueSoon === true;
            // What the budget counts: recorded before the send, so a push is
            // never out without its record.
            await recordPush(row.id, agentUserId);
          }
        } catch (err) {
          channels.delete("os");
          logger.warn(
            { err, type: input.type, notificationId: row.id },
            "Push decision failed — push skipped (notification persisted)"
          );
        }
      }

      if (channels.has("os")) {
        // Native push. Deliberately NOT awaited — Expo is a third-party HTTP
        // hop and `create()` is called from write paths that must not wait on
        // it. `sendExpoPush` never throws; the `.catch` is belt-and-braces.
        const quickAnswer = input.push?.quickAnswer ?? undefined;
        void sendExpoPush({
          userId: input.userId,
          title,
          body: input.push?.body ?? body,
          // A FORCED push of an unclassified type (a per-type rule) keeps the
          // pre-W8 envelope: no level, default sound.
          ...(pushCategory
            ? pushEnvelope(pushCategory, {
                threadId: input.push?.threadId,
                quickAnswer,
                dueSoon: pushDueSoon,
              })
            : {}),
          data: {
            notificationId: row.id,
            type: input.type,
            category: def.category,
            sourceType: input.sourceType,
            ...(input.sourceId ? { sourceId: input.sourceId } : {}),
            // A push is addressed to a REGISTERED DEVICE, so the producer knows
            // its audience — this is exactly the case the mobile flavour exists
            // for. `?client=mobile` makes the pod's /open bounce hand the tap to
            // relay (`synap://open/proposal/<id>`) instead of 302-ing to the
            // desktop-only pod-admin review page.
            //
            // Narrowed to `proposal` deliberately: the bare-id `/open/:id` route
            // probes proposal → entity → view → document → channel, and
            // `proposal` is the ONLY `sourceType` in that set. Minting a link
            // for a connector/agent/system source id would bounce to a TYPELESS
            // `synap://open/<id>` no client can route — a dead link is worse
            // than none.
            ...(input.sourceType === "proposal" && input.sourceId
              ? { deepLink: openLink(input.sourceId, { client: "mobile" }) }
              : {}),
            // …and the ROUTE-TABLE shape, for every type that names an object.
            // `deepLink` above stays exactly as it was — relay reads a link
            // FIRST and the proposal path must not change — so this is purely
            // additive: the `{kind,id}` branch of the same router, which had no
            // producer until now. See `pushTarget()`.
            ...(target ?? {}),
            // W8 extras (`PushPayloadExtras`) — additive, an older relay
            // ignores them and keeps routing on `kind`/`id`.
            ...(pushCategory ? { pushCategory } : {}),
            // Which pod sent this, so relay refuses a queued quick answer
            // after a pod switch. Absent when PUBLIC_URL is unset.
            ...(podPublicOrigin() ? { podUrl: podPublicOrigin() } : {}),
            ...(input.push?.slot ? { slot: input.push.slot } : {}),
            ...(quickAnswer ? { quickAnswer } : {}),
          },
        }).catch((err) =>
          logger.warn({ err, notificationId: row.id }, "Push send failed")
        );
      }

      logger.debug(
        {
          notificationId: row.id,
          type: input.type,
          workspaceId: input.workspaceId,
        },
        "Notification created"
      );

      return row.id;
    } catch (err) {
      // Non-fatal — notifications must never break the main flow
      logger.error(
        { err, type: input.type, workspaceId: input.workspaceId },
        "Failed to create notification (non-fatal)"
      );
      if (input.rethrowFailure) throw err;
      return undefined;
    }
  },

  /**
   * BUMP the OPEN row of a windowed type: re-render its BODY from `data` (a
   * count that grew, a newer subject) and change nothing else. Not its
   * status, its time, its title, its push or its socket: nothing is raised
   * or sent again, so one card grows instead of a second card landing
   * ("never one card per failed run"). Only an UNREAD or SNOOZED row of this
   * user, type and dedupe key is touched; a row the person read, dismissed
   * or acted on is left as it is.
   *
   *   "bumped" — the open row now says `data`;
   *   "closed" — a row with this key exists but is not open: untouched (the
   *              producer raises nothing until its key changes);
   *   "none"   — no row with this key: the producer may `create()` it.
   *
   * `dedupeKey` is the row's `dedupe_key` (a windowed type's groupKey,
   * `resolveNotificationDedupeKey`); a type with no `dedupeWindowMs` has
   * none, so it is refused (it throws). Throws on a
   * database error: the producer decides (a "none" read off a failed query
   * would raise a second card).
   */
  async bumpOpenByDedupeKey(input: {
    userId: string;
    type: string;
    dedupeKey: string;
    data: Record<string, unknown>;
  }): Promise<"bumped" | "closed" | "none"> {
    const def = getNotificationDef(input.type);
    if (!def?.dedupeWindowMs) {
      throw new Error(
        `bumpOpenByDedupeKey: ${input.type} declares no dedupeWindowMs, so its rows carry no dedupe key`
      );
    }
    const { body } = renderNotificationText(def, input.data);
    const sameKey = and(
      eq(notifications.userId, input.userId),
      eq(notifications.type, input.type),
      eq(notifications.dedupeKey, input.dedupeKey)
    );
    const [bumped] = await db
      .update(notifications)
      .set({ body })
      .where(
        and(
          sameKey,
          drizzleSql`${notifications.status} IN ('unread', 'snoozed')`
        )
      )
      .returning({ id: notifications.id });
    if (bumped) return "bumped";
    const [closed] = await db
      .select({ id: notifications.id })
      .from(notifications)
      .where(sameKey)
      .limit(1);
    return closed ? "closed" : "none";
  },

  /**
   * Fan-out a workspace-scoped alert to EVERY member of `workspaceId` — N
   * per-recipient rows (the ratified fan-out shape). Reuses `create()` per
   * member, so per-user read/ack/snooze state, routing prefs, quiet hours, and
   * socket delivery all work unchanged (no shared-row rework). Per-member
   * best-effort: one member's failure never blocks the rest; with
   * `rethrowFailure` the first one is thrown once everyone else was told.
   * `skipUserIds`: members a retrying producer already told. `subjectUserId` (in
   * `data`, optional) is the person the alert is ABOUT — never a recipient
   * filter; every member is notified. `dataFor`: what one member is told, when
   * they are not all told the same. Returns the created notification ids.
   */
  async createForWorkspace({
    skipUserIds,
    dataFor,
    ...input
  }: Omit<CreateNotificationInput, "userId"> & {
    workspaceId: string;
    skipUserIds?: ReadonlySet<string>;
    dataFor?: (userId: string) => Record<string, unknown>;
  }): Promise<string[]> {
    const members = await db.query.workspaceMembers.findMany({
      where: eq(workspaceMembers.workspaceId, input.workspaceId),
      columns: { userId: true },
    });
    const ids: string[] = [];
    let failure: unknown = null;
    for (const member of members) {
      if (skipUserIds?.has(member.userId)) continue;
      const id = await NotificationService.create({
        ...input,
        ...(dataFor ? { data: dataFor(member.userId) } : {}),
        userId: member.userId,
      }).catch((err) => {
        logger.warn(
          { err, userId: member.userId, type: input.type },
          "createForWorkspace: per-member create failed (continuing)"
        );
        failure ??= err;
        return undefined;
      });
      if (id) ids.push(id);
    }
    if (failure && input.rethrowFailure) throw failure;
    return ids;
  },

  /**
   * Convenience wrapper for proposal-created notifications.
   * Called from permission-check.ts after every db.insert(proposals).
   */
  async fromProposal(opts: {
    proposalId: string;
    workspaceId: string;
    userId: string; // recipient (workspace members)
    proposalType: string;
    description?: string;
    agentUserId?: string;
    /** The session the proposal was filed in (its cause's). */
    sessionId?: string | null;
    workspaceUrl?: string;
  }): Promise<void> {
    await NotificationService.create({
      type: "proposal.created",
      workspaceId: opts.workspaceId,
      userId: opts.userId,
      sourceType: "proposal",
      sourceId: opts.proposalId,
      workspaceUrl: opts.workspaceUrl,
      data: {
        proposalType: opts.proposalType,
        description: opts.description ?? opts.proposalType,
        agentUserId: opts.agentUserId ?? "",
      },
      groupKey: opts.agentUserId
        ? `${opts.workspaceId}:proposal.created:${opts.agentUserId}`
        : undefined,
      cause: { agentUserId: opts.agentUserId, sessionId: opts.sessionId },
    });
  },

  /**
   * Proposal-created notification for a POD-WIDE proposal (workspaceId === null).
   * A pod-wide proposal has no workspace membership to notify, so its governance
   * attention is routed to the pod owner + pod admins (resolved by the caller).
   * Same type/shape/category ("proposal.created", governance) as
   * `fromProposal` — only the recipients and the null workspace differ. One
   * notification per recipient; the caller passes an already-deduped id list so
   * an owner who is also an admin is not notified twice. `create()` never throws
   * (logs non-fatally), so a per-recipient failure cannot abort the rest.
   */
  async fromPodWideProposal(opts: {
    proposalId: string;
    recipientUserIds: string[];
    proposalType: string;
    description?: string;
    agentUserId?: string;
    /** The session the proposal was filed in (its cause's). */
    sessionId?: string | null;
    /** Throw, once everyone else was told, when a row cannot be written. */
    rethrowFailure?: boolean;
  }): Promise<number> {
    let told = 0;
    let failure: unknown = null;
    for (const userId of opts.recipientUserIds) {
      try {
        const id = await NotificationService.create({
          type: "proposal.created",
          workspaceId: null,
          userId,
          sourceType: "proposal",
          sourceId: opts.proposalId,
          data: {
            proposalType: opts.proposalType,
            description: opts.description ?? opts.proposalType,
            agentUserId: opts.agentUserId ?? "",
          },
          // Collapse an agent's pod-wide proposals in the bell, mirroring the
          // workspace path's `${workspaceId}:proposal.created:${agentUserId}` key
          // (workspaceId is null here, so the pod is the collapse scope).
          groupKey: opts.agentUserId
            ? `pod:proposal.created:${opts.agentUserId}`
            : undefined,
          cause: { agentUserId: opts.agentUserId, sessionId: opts.sessionId },
          rethrowFailure: opts.rethrowFailure,
        });
        if (id) told++;
      } catch (err) {
        failure ??= err;
      }
    }
    if (failure) throw failure;
    return told;
  },

  /**
   * Convenience wrapper for skill trigger events.
   */
  async fromSkillTrigger(opts: {
    workspaceId: string;
    userId: string;
    skillName: string;
    description?: string;
  }): Promise<void> {
    await NotificationService.create({
      type: "skill.triggered",
      workspaceId: opts.workspaceId,
      userId: opts.userId,
      sourceType: "agent",
      data: {
        skillName: opts.skillName,
        description: opts.description ?? opts.skillName,
      },
    });
  },
};
