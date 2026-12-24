/**
 * FIND WORK BY THE WORDS USED FOR IT — the resume read's window (finding
 * 94452a9c, 6 Dec 2026: "display page, timeline for docs and channels,
 * channel renderer" had to be matched to sessions by hand, one title at a
 * time).
 *
 * A query is up to {@link SESSION_TOPICS_MAX} TOPICS, split on commas,
 * semicolons or new lines. Each topic keeps its words of
 * {@link TOPIC_WORD_MIN} letters or more, minus a short stop list. A session
 * matches a topic when EVERY word of it is in its title or its goal
 * (case-insensitive); it is in the window when it matches ANY topic.
 *
 * ONE rule, two spellings held together by a test: {@link sessionTopicsWhere}
 * (the WHERE clause the list's conditions add, before the limit) and
 * {@link sessionMatchesTopic} (which topic a returned row answers). Words, not
 * meaning: "timeline" does not find a session titled "time-dimension". A
 * topic that matches nothing says so (`matched: 0`); it never says the work
 * was not started.
 */

import { and, ilike, inArray, or, focusSessions } from "@synap/database";
import type { SQL } from "@synap/database";
import { escapeLikePattern } from "../../utils/like-pattern.js";

/** At most this many topics in one query. */
export const SESSION_TOPICS_MAX = 5;
/** At most this many words kept per topic. */
export const TOPIC_WORDS_MAX = 6;
/** A word shorter than this is not matched ("a", "of", "ui" are noise in a title). */
export const TOPIC_WORD_MIN = 3;
/** The longest query a door takes. */
export const SESSION_QUERY_MAX_CHARS = 500;

/** Words that say nothing about which work is meant. */
const STOP_WORDS = new Set([
  "and",
  "the",
  "for",
  "with",
  "from",
  "into",
  "that",
  "this",
  "what",
  "was",
  "were",
  "are",
  "our",
  "your",
  "its",
  "not",
  "but",
  "all",
  "any",
  "about",
  "les",
  "des",
  "une",
  "pour",
  "avec",
  "dans",
]);

export interface SessionTopic {
  /** The topic as the person wrote it, trimmed. */
  topic: string;
  /** Its words, lower-cased, as matched. */
  words: string[];
}

export type ParsedSessionQuery =
  { ok: true; topics: SessionTopic[] } | { ok: false; error: string };

/** What a door answers for a query it cannot match. */
export const SESSION_QUERY_NO_WORDS_ERROR = `query has no word to match: give each topic at least one word of ${TOPIC_WORD_MIN}+ letters, topics separated by commas.`;
export const SESSION_QUERY_TOO_MANY_TOPICS_ERROR = `query names more than ${SESSION_TOPICS_MAX} topics: split it into several reads.`;

/** The words of one topic: letters and digits, lower-cased, deduplicated. */
export function topicWords(topic: string): string[] {
  const words = topic
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((w) => w.length >= TOPIC_WORD_MIN && !STOP_WORDS.has(w));
  return [...new Set(words)].slice(0, TOPIC_WORDS_MAX);
}

/**
 * Split a query into topics. A topic with no word left is dropped; a query
 * with none left, or with more than {@link SESSION_TOPICS_MAX} topics, is
 * refused (never read as "nothing matches").
 */
export function parseSessionQuery(query: string): ParsedSessionQuery {
  const parts = query
    .split(/[,;\n]+/)
    .map((p) => p.trim())
    .filter((p) => p.length > 0);
  const topics = parts
    .map((topic) => ({ topic, words: topicWords(topic) }))
    .filter((t) => t.words.length > 0);
  if (topics.length === 0) {
    return { ok: false, error: SESSION_QUERY_NO_WORDS_ERROR };
  }
  if (topics.length > SESSION_TOPICS_MAX) {
    return { ok: false, error: SESSION_QUERY_TOO_MANY_TOPICS_ERROR };
  }
  return { ok: true, topics };
}

/**
 * THE window clause: a session whose title or goal holds every word of at
 * least one topic, or one of `alsoIds` (the sessions a topic means,
 * `session-meaning.ts`). `topics` must be non-empty (a parsed query).
 */
export function sessionTopicsWhere(
  topics: ReadonlyArray<{ words: readonly string[] }>,
  alsoIds: readonly string[] = []
): SQL {
  return or(
    ...(alsoIds.length > 0 ? [inArray(focusSessions.id, [...alsoIds])] : []),
    ...topics.map((t) =>
      and(
        ...t.words.map((w) => {
          const pattern = `%${escapeLikePattern(w)}%`;
          return or(
            ilike(focusSessions.title, pattern),
            ilike(focusSessions.goal, pattern)
          );
        })
      )!
    )
  ) as SQL;
}

/** The TypeScript twin of one topic's clause: every word in the title or the goal. */
export function sessionMatchesTopic(
  row: { title?: string | null; goal?: string | null },
  words: readonly string[]
): boolean {
  const title = (row.title ?? "").toLowerCase();
  const goal = (row.goal ?? "").toLowerCase();
  return words.every((w) => title.includes(w) || goal.includes(w));
}
