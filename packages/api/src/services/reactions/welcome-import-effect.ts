/**
 * The `welcome_import` effect (`builtin:reviewed-import-is-summed-up`): after an
 * import review, the assistant posts one short summary of what came in, in the
 * person's own chat. The rule waits a few seconds first (`afterSeconds`), so
 * the home page is there before the message.
 *
 * An act: the message's id comes from the fact, so a second delivery or a
 * retry posts nothing more (`insertChannelMessage`). A failure throws and the
 * job retries.
 */

import {
  ChannelRepository,
  computeMessageHash,
  db,
  insertChannelMessage,
} from "@synap/database";
import {
  MessageAuthorType,
  MessageCategory,
  MessageRole,
} from "@synap/database/schema";
import { EventNames } from "@synap-core/types/events";
import type { ReactionEffect } from "@synap/jobs/utils/reaction-effects.js";
import { emitChatEvent } from "../../utils/chat-realtime-broadcast.js";
import { factMessageId } from "./fact-message-id.js";

export interface HydrationSummaryData {
  /** Count of created entities grouped by profile slug: `{ person: 312 }`. */
  entitiesByProfile: Record<string, number>;
  /** Count of input entities grouped by source: `{ linkedin: 312 }`. */
  sourcesSummary: Record<string, number>;
  /** PropertyDefs created during the import. */
  propertiesCreated: number;
  /** Entities freshly created (excludes matched/linked). */
  totalCreated: number;
  /** Entities matched/linked to pre-existing records. */
  totalMatched: number;
}

// ── Message generation (pure) ────────────────────────────────────────────────

/**
 * Pluralise a profile slug for human-readable output.
 * Keeps the list small and conservative — unknown slugs fall through via
 * the generic `${slug}s` branch.
 */
function pluralizeProfile(slug: string, count: number): string {
  if (count === 1) {
    // Singular form
    if (slug === "person") return "person";
    if (slug === "company") return "company";
    return slug;
  }
  // Plural form
  if (slug === "person") return "people";
  if (slug === "company") return "companies";
  return `${slug}s`;
}

/**
 * Format a source key for display. Capitalises known sources.
 */
function formatSource(source: string): string {
  const known: Record<string, string> = {
    linkedin: "LinkedIn",
    claude: "Claude",
    notion: "Notion",
    telegram: "Telegram",
    gmail: "Gmail",
    github: "GitHub",
    twitter: "Twitter",
    csv: "CSV",
    import: "your import",
  };
  return known[source.toLowerCase()] ?? source;
}

/**
 * Get the profile with the highest count — "primary" profile for phrasing.
 * Returns null if the record is empty.
 */
function primaryEntry(
  record: Record<string, number>
): { key: string; count: number } | null {
  let best: { key: string; count: number } | null = null;
  for (const [key, count] of Object.entries(record)) {
    if (count <= 0) continue;
    if (!best || count > best.count) best = { key, count };
  }
  return best;
}

/**
 * Build a short, warm welcome message describing what was just imported.
 * Pure function: no DB, no IO.
 *
 * Target shape: 2-3 sentences, one specific observation, ends with an
 * open invitation.
 */
export function generateHydrationSummary(data: HydrationSummaryData): string {
  const {
    entitiesByProfile,
    sourcesSummary,
    propertiesCreated,
    totalCreated,
    totalMatched,
  } = data;

  const primaryProfile = primaryEntry(entitiesByProfile);
  const primarySource = primaryEntry(sourcesSummary);

  // Edge case — nothing substantial came through. Keep a friendly line so
  // the channel isn't silent.
  if (!primaryProfile || totalCreated + totalMatched === 0) {
    return "Just finished reading through your import — looks light, but I've got what you sent. Ready when you are.";
  }

  // Opening clause: "N new {profile}"
  const createdLabel = `**${totalCreated} new ${pluralizeProfile(primaryProfile.key, totalCreated)}**`;
  const matchedClause =
    totalMatched > 0
      ? ` and matched ${totalMatched} to ${pluralizeProfile(primaryProfile.key, totalMatched)} I already knew about`
      : "";

  // Source clause
  const sourceKeys = Object.keys(sourcesSummary).filter(
    (k) => sourcesSummary[k] > 0
  );
  let sourceClause = "";
  if (sourceKeys.length === 0) {
    sourceClause = "";
  } else if (sourceKeys.length === 1 && primarySource) {
    sourceClause = ` Mostly from ${formatSource(primarySource.key)}.`;
  } else {
    const formatted = sourceKeys.map(formatSource);
    const joined =
      formatted.length === 2
        ? `${formatted[0]} and ${formatted[1]}`
        : `${formatted.slice(0, -1).join(", ")}, and ${formatted[formatted.length - 1]}`;
    sourceClause = ` I combined data from ${joined}.`;
  }

  // Property clause
  const propertyClause =
    propertiesCreated > 0
      ? ` I also added ${propertiesCreated} new field${propertiesCreated === 1 ? "" : "s"} to your profiles based on what was in there.`
      : "";

  return `Just finished reading through your import — ${createdLabel}${matchedClause}.${sourceClause}${propertyClause} Ready when you are.`;
}

export const welcomeImportReactionEffect: ReactionEffect = {
  key: "welcome_import",
  // It reads what the import counted, which only the fact carries.
  async plan() {
    return [];
  },
  async planFact(fact) {
    if (fact.subjectType !== "hydration") return [];
    return [
      {
        kind: "act",
        target: { subjectType: "hydration", subjectId: fact.subjectId },
        to: "welcome_import",
        toCategory: "active",
        expectedFrom: null,
        ownerUserId: fact.userId,
        detail: { factId: fact.transitionId, summary: fact.data },
        say: {
          name: "your import",
          applied: "Told you in your chat what your import brought in.",
        },
      },
    ];
  },
  async apply(write) {
    const userId = write.ownerUserId;
    const data = write.detail.summary as unknown as HydrationSummaryData;
    const content = generateHydrationSummary(data);
    const channel = await new ChannelRepository(db).ensureUserPersonalChannel(
      userId
    );
    const id = factMessageId(String(write.detail.factId), channel.id);
    const role = MessageRole.ASSISTANT;
    const authorType = MessageAuthorType.AI_AGENT;
    const metadata = {
      agentType: "orchestrator",
      source: "hydration-welcome",
      summary: {
        totalCreated: data.totalCreated,
        totalMatched: data.totalMatched,
        propertiesCreated: data.propertiesCreated,
      },
    };
    const { inserted } = await insertChannelMessage({
      id,
      channelId: channel.id,
      userId,
      role,
      authorType,
      messageCategory: MessageCategory.CHAT,
      content,
      metadata,
    });
    if (!inserted) return { status: "unchanged" };
    emitChatEvent({
      event: EventNames.CHAT_MESSAGE,
      data: {
        threadId: channel.id,
        message: {
          id,
          threadId: channel.id,
          role,
          authorType,
          content,
          userId,
          timestamp: new Date(),
          previousHash: "",
          hash: computeMessageHash(id, content),
          metadata,
        },
        userId,
      },
      workspaceId: null,
      userId,
      channelId: channel.id,
    });
    return { status: "applied", transitionIds: [] };
  },
};
