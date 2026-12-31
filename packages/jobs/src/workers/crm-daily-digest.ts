/**
 * CRM Daily Digest Worker
 *
 * Posts a morning summary of pending conversations and overdue follow-ups
 * to users who have connected messaging accounts with linked unread threads.
 *
 * Architecture:
 *   - Triggered by pg-boss cron at 08:55 UTC daily (fires before most users' workday)
 *   - "Overdue" is a follow-up dated before the RECIPIENT's today, in their
 *     zone (`users.timezone`), never the server's midnight
 *   - Queries channel metadata cache — no Unipile API calls (O(1) DB query)
 *   - Only posts if there is something actionable to report
 *   - Posts to the user's personal channel
 *   - Realtime broadcast so the message appears immediately if the user is online
 *
 * The unread flag in channel.metadata is set by webhooks-inbound.ts on every
 * inbound message and cleared by POST /messaging/channels/:id/mark-read.
 */

import type PgBoss from "pg-boss";
import { randomUUID } from "node:crypto";
import {
  db,
  eq,
  and,
  inArray,
  computeMessageHash,
  ChannelRepository,
  grantReadClauseFor,
  listableEntityWhere,
  withPersonGrantOf,
} from "@synap/database";
import {
  channels,
  messages,
  messagingAccounts,
  entities,
  ChannelType,
  MessageRole,
  MessageAuthorType,
  MessageCategory,
  users,
} from "@synap/database/schema";
import { sql as drizzleSql } from "drizzle-orm";
import { createLogger } from "@synap-core/core";
import {
  addCalendarDays,
  dayNumber,
  dueDayIn,
  timeZoneOr,
  todayInTimeZone,
} from "@synap-core/types/time";

const logger = createLogger({ module: "crm-daily-digest" });

export const CRM_DAILY_DIGEST_QUEUE = "crm-daily-digest";

// ── Types ─────────────────────────────────────────────────────────────────────

interface ChannelMetadata {
  participantName?: string;
  lastMessagePreview?: string;
  lastMessageAt?: string;
  unread?: boolean;
}

// ── Personal channel resolution ──────────────

async function resolvePersonalChannelId(userId: string): Promise<string> {
  // Canonical race-safe resolver (orchestrator-keyed, dedups against the 0182
  // unique index) — not a hand-rolled agent-less insert that duped.
  const channel = await new ChannelRepository(db).ensureUserPersonalChannel(
    userId
  );
  return channel.id;
}

// ── Realtime broadcast ────────────────────────────────────────────────────────

function broadcastMessageCreated(options: {
  channelId: string;
  messageId: string;
  userId: string;
}): void {
  const url = `${process.env.REALTIME_URL || "http://localhost:4001"}/bridge/emit`;
  fetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(process.env.BRIDGE_SECRET
        ? { "X-Bridge-Secret": process.env.BRIDGE_SECRET }
        : {}),
    },
    body: JSON.stringify({
      event: "message:created",
      data: {
        channelId: options.channelId,
        messageId: options.messageId,
        userId: options.userId,
      },
      channelId: options.channelId,
      userId: options.userId,
    }),
    signal: AbortSignal.timeout(3_000),
  }).catch(() => {});
}

// ── Briefing content ──────────────────────────────────────────────────────────

const PLATFORM_LABELS: Record<string, string> = {
  linkedin: "LinkedIn",
  whatsapp: "WhatsApp",
  telegram: "Telegram",
  gmail: "Gmail",
  instagram: "Instagram",
  messenger: "Messenger",
  twitter: "Twitter",
  slack: "Slack",
};

interface UnreadThread {
  participantName: string;
  provider: string;
  preview: string;
}

interface OverdueFollowUp {
  title: string;
  daysOverdue: number;
}

function buildDigestContent(
  unreadThreads: UnreadThread[],
  overdueFollowUps: OverdueFollowUp[]
): string | null {
  if (unreadThreads.length === 0 && overdueFollowUps.length === 0) return null;

  const lines: string[] = [
    "**Good morning. Here's what needs your attention today:**\n",
  ];

  if (unreadThreads.length > 0) {
    lines.push(
      `**${unreadThreads.length} message${unreadThreads.length === 1 ? "" : "s"} waiting:**`
    );
    for (const t of unreadThreads) {
      const platform = PLATFORM_LABELS[t.provider] ?? t.provider;
      const preview = t.preview ? ` — *${t.preview.slice(0, 80)}*` : "";
      lines.push(`• **${t.participantName}** (${platform})${preview}`);
    }
    lines.push("");
  }

  if (overdueFollowUps.length > 0) {
    lines.push(
      `**${overdueFollowUps.length} overdue follow-up${overdueFollowUps.length === 1 ? "" : "s"}:**`
    );
    for (const f of overdueFollowUps) {
      const label =
        f.daysOverdue === 1 ? "1 day overdue" : `${f.daysOverdue} days overdue`;
      lines.push(`• **${f.title}** — ${label}`);
    }
  }

  return lines.join("\n");
}

// ── Data fetchers ─────────────────────────────────────────────────────────────

/**
 * The person's OWN unread conversations: a conversation is private to whoever
 * has it (`channelVisibilityWhere`).
 */
export async function getUnreadThreadsForUser(
  userId: string
): Promise<UnreadThread[]> {
  const linked = await db.query.channels.findMany({
    where: and(
      eq(channels.userId, userId),
      eq(channels.channelType, ChannelType.EXTERNAL),
      eq(channels.contextObjectType, "entity"),
      drizzleSql`${channels.metadata}->>'unread' = 'true'`
    ),
    columns: { metadata: true, externalSource: true },
  });

  // Of those, only the tools they still have connected.
  const userAccounts = await db.query.messagingAccounts.findMany({
    where: and(
      eq(messagingAccounts.userId, userId),
      eq(messagingAccounts.status, "connected")
    ),
    columns: { provider: true, externalId: true },
  });
  const userProviders = new Set(userAccounts.map((a) => a.provider));

  return linked
    .filter((ch) => userProviders.has(ch.externalSource ?? ""))
    .map((ch) => {
      const meta = (ch.metadata ?? {}) as ChannelMetadata;
      return {
        participantName: meta.participantName ?? "Unknown",
        provider: ch.externalSource ?? "",
        preview: meta.lastMessagePreview ?? "",
      };
    });
}

/**
 * The overdue follow-ups among `rows` for a recipient in `timeZone`: a
 * follow-up whose day is before THEIR today (a date is its own day; a
 * timestamp falls on its local day there), never the server's midnight.
 * Oldest first, at most `limit`. Pure.
 */
export function overdueFollowUpsOf(
  rows: ReadonlyArray<{ title: string | null; properties: unknown }>,
  timeZone: string,
  now: Date,
  limit: number
): OverdueFollowUp[] {
  const zone = timeZoneOr(timeZone);
  const today = dayNumber(todayInTimeZone(zone, now));
  const out: Array<OverdueFollowUp & { day: number }> = [];
  for (const r of rows) {
    const due = dueDayIn(
      (r.properties as Record<string, unknown> | null)?.nextFollowUpDate,
      zone
    );
    if (!due) continue;
    const day = dayNumber(due);
    if (day >= today) continue;
    out.push({
      title: r.title ?? "Unnamed contact",
      daysOverdue: today - day,
      day,
    });
  }
  return out
    .sort((a, b) => a.day - b.day)
    .slice(0, limit)
    .map(({ title, daysOverdue }) => ({ title, daysOverdue }));
}

export async function getOverdueFollowUpsForUser(
  userId: string,
  timeZone: string,
  now: Date,
  limit = 5
): Promise<OverdueFollowUp[]> {
  // A superset in SQL, compared as text so a bad value is skipped, never
  // cast; the exact rule is `overdueFollowUpsOf`. A follow-up overdue in the
  // recipient's day (at most yesterday there) carries a date prefix at most
  // two days later (zone offsets span 26 hours), so up to tomorrow.
  const horizon = addCalendarDays(
    todayInTimeZone(timeZoneOr(timeZone), now),
    1
  );
  const followUp = drizzleSql`(${entities.properties}->>'nextFollowUpDate')`;
  const candidates = await withPersonGrantOf(db, userId, () =>
    db.query.entities.findMany({
      where: and(
        eq(entities.userId, userId),
        eq(entities.type, "person"),
        // Their own contacts, as their team role (0597) reads them.
        grantReadClauseFor(entities.id, userId),
        drizzleSql`left(${followUp}, 10) ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'`,
        drizzleSql`left(${followUp}, 10) <= ${horizon}`,
        // THE listing rule: a demo contact never reaches the morning digest.
        listableEntityWhere()
      ),
      columns: { title: true, properties: true },
      // Room for the borderline rows the exact rule drops.
      limit: limit * 4,
      orderBy: drizzleSql`left(${followUp}, 10) ASC`,
    })
  );
  return overdueFollowUpsOf(candidates, timeZone, now, limit);
}

/** Each recipient's zone (`users.timezone`, checked), in one read. */
async function timeZonesOf(userIds: string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  for (let i = 0; i < userIds.length; i += 1_000) {
    const rows = await db
      .select({ id: users.id, timezone: users.timezone })
      .from(users)
      .where(inArray(users.id, userIds.slice(i, i + 1_000)));
    for (const r of rows) out.set(r.id, timeZoneOr(r.timezone));
  }
  return out;
}

// ── Handler ───────────────────────────────────────────────────────────────────

export async function handleCrmDailyDigest(_job: PgBoss.Job): Promise<void> {
  // Get all users with at least one connected messaging account
  const activeAccounts = await db.query.messagingAccounts.findMany({
    where: eq(messagingAccounts.status, "connected"),
    columns: { userId: true },
  });

  const uniqueUserIds = [...new Set(activeAccounts.map((a) => a.userId))];
  logger.info(
    { count: uniqueUserIds.length },
    "CRM daily digest: processing users"
  );
  // "Overdue" is each recipient's own day (time plan T1).
  const now = new Date();
  const zones = await timeZonesOf(uniqueUserIds).catch((err) => {
    logger.warn(
      { err },
      "CRM daily digest: zones not read — overdue is cut in UTC this run"
    );
    return new Map<string, string>();
  });

  for (const userId of uniqueUserIds) {
    try {
      const [unreadThreads, overdueFollowUps] = await Promise.all([
        getUnreadThreadsForUser(userId),
        getOverdueFollowUpsForUser(userId, zones.get(userId) ?? "UTC", now),
      ]);

      const content = buildDigestContent(unreadThreads, overdueFollowUps);
      if (!content) continue; // Nothing to report for this user

      const channelId = await resolvePersonalChannelId(userId);
      const tempId = randomUUID();
      const hash = computeMessageHash(tempId, content);

      const [inserted] = await db
        .insert(messages)
        .values({
          channelId,
          userId,
          role: MessageRole.ASSISTANT,
          authorType: MessageAuthorType.AI_AGENT,
          messageCategory: MessageCategory.SYSTEM_NOTIFICATION,
          content,
          hash,
          metadata: {
            agentType: "orchestrator",
            source: "crm-daily-digest",
            unreadCount: unreadThreads.length,
            overdueCount: overdueFollowUps.length,
          } as any,
        })
        .returning({ id: messages.id });

      broadcastMessageCreated({ channelId, messageId: inserted.id, userId });

      logger.info(
        {
          userId,
          unread: unreadThreads.length,
          overdue: overdueFollowUps.length,
        },
        "CRM daily digest posted"
      );
    } catch (err) {
      logger.error(
        { err, userId },
        "CRM daily digest failed for user — skipping"
      );
    }
  }
}
