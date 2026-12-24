/**
 * FIND WORK BY WHAT IT MEANS — the resume read's second half (finding
 * 94452a9c: "timeline for docs and channels" named the session titled
 * "time-dimension: proposed, pending and past, drawn inside every object",
 * and no word of one is in the other).
 *
 * The words half (`session-topics.ts`) stays first. Beside it, each topic is
 * compared by meaning with the person's own sessions:
 *   - CANDIDATES: the sessions the same window rule admits (the list's ONE
 *     WHERE, owner floor, population), open first then the newest moved, at
 *     most {@link SESSION_MEANING_CANDIDATES_MAX} (the IS batch takes 100
 *     texts, the topics included). A session older than that cut is found by
 *     its words only.
 *   - VECTORS: the topics and each candidate's title and goal, embedded in
 *     ONE call by the pod's own model (`embedQueries`; the IS caches a text it
 *     has seen). Nothing is stored: no schema, no index to keep fresh.
 *   - MATCH: per topic, the {@link SESSION_MEANING_PER_TOPIC} most similar
 *     candidates whose cosine similarity is at least the pod's recall floor
 *     (`MIN_VECTOR_SIMILARITY`) and within {@link SESSION_MEANING_BAND} of the
 *     best one. Each match carries its similarity: the reader judges a weak
 *     one, nothing is hidden behind a yes.
 *
 * When the embeddings cannot be made the answer is `unavailable` with its
 * reason, never "nothing matches by meaning".
 */

import {
  and,
  db,
  desc,
  focusSessions,
  inArray,
  type SQL,
} from "@synap/database";
import {
  embedQueries,
  EMBED_QUERIES_MAX,
  MIN_VECTOR_SIMILARITY,
} from "../retrieval/hybrid-recall.js";
import {
  sessionListConditions,
  type SessionListQuery,
} from "./session-list-conditions.js";
import { OPEN_SESSION_STATUSES } from "./session-statuses.js";
import { SESSION_TOPICS_MAX, type SessionTopic } from "./session-topics.js";

/** At most this many sessions are compared by meaning (one IS batch with the topics). */
export const SESSION_MEANING_CANDIDATES_MAX =
  EMBED_QUERIES_MAX - SESSION_TOPICS_MAX;
/** At most this many sessions found by meaning per topic. */
export const SESSION_MEANING_PER_TOPIC = 3;
/** A match must be this close to the topic's best one (cosine similarity). */
export const SESSION_MEANING_BAND = 0.08;
/** What of a session is compared: its title and the start of its goal. */
export const SESSION_MEANING_TEXT_MAX = 600;

export interface SessionMeaningMatch {
  sessionId: string;
  /** Cosine similarity with the topic, 0-1, rounded to 3 decimals. */
  similarity: number;
}

export type SessionMeaningRead =
  | { status: "ok"; byTopic: SessionMeaningMatch[][] }
  | { status: "unavailable"; reason: string };

export const SESSION_MEANING_UNAVAILABLE =
  "Sessions could not be compared by meaning: the embedding provider did not answer. Words still matched.";

/** The text of a session that is compared by meaning. */
export function sessionMeaningText(row: {
  title?: string | null;
  goal?: string | null;
}): string {
  const text = [row.title ?? "", row.goal ?? ""]
    .map((s) => s.trim())
    .filter(Boolean)
    .join("\n");
  return text.slice(0, SESSION_MEANING_TEXT_MAX);
}

/** Cosine similarity of two vectors of the same length; 0 when either is empty. */
export function cosineSimilarity(a: readonly number[], b: readonly number[]) {
  if (a.length === 0 || a.length !== b.length) return 0;
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i]! * b[i]!;
    na += a[i]! * a[i]!;
    nb += b[i]! * b[i]!;
  }
  return na === 0 || nb === 0 ? 0 : dot / Math.sqrt(na * nb);
}

/** Per topic, the sessions it means (pure: the rule above, over given vectors). */
export function matchSessionsByMeaning(
  topicVectors: readonly (readonly number[])[],
  candidates: ReadonlyArray<{ id: string; vector: readonly number[] }>
): SessionMeaningMatch[][] {
  return topicVectors.map((t) => {
    const ranked = candidates
      .map((c) => ({
        sessionId: c.id,
        similarity: cosineSimilarity(t, c.vector),
      }))
      .filter((m) => m.similarity >= MIN_VECTOR_SIMILARITY)
      .sort((x, y) => y.similarity - x.similarity);
    const best = ranked[0]?.similarity ?? 0;
    return ranked
      .filter((m) => m.similarity >= best - SESSION_MEANING_BAND)
      .slice(0, SESSION_MEANING_PER_TOPIC)
      .map((m) => ({
        sessionId: m.sessionId,
        similarity: Math.round(m.similarity * 1000) / 1000,
      }));
  });
}

/**
 * The sessions each topic means, among the candidates `base` admits (the
 * work graph's window query without its words clause or settle window).
 */
export async function readSessionsByMeaning(
  base: SessionListQuery,
  topics: readonly SessionTopic[],
  database: typeof db = db
): Promise<SessionMeaningRead> {
  const conditions: SQL[] = sessionListConditions(base);
  const candidates = await database
    .select({
      id: focusSessions.id,
      title: focusSessions.title,
      goal: focusSessions.goal,
    })
    .from(focusSessions)
    .where(and(...conditions))
    .orderBy(
      desc(inArray(focusSessions.status, [...OPEN_SESSION_STATUSES])),
      desc(focusSessions.updatedAt),
      desc(focusSessions.id)
    )
    .limit(SESSION_MEANING_CANDIDATES_MAX);
  const compared = candidates
    .map((c) => ({ id: c.id, text: sessionMeaningText(c) }))
    .filter((c) => c.text.length > 0);
  if (compared.length === 0) {
    return { status: "ok", byTopic: topics.map(() => []) };
  }
  const { embeddings } = await embedQueries([
    ...topics.map((t) => t.topic),
    ...compared.map((c) => c.text),
  ]);
  if (!embeddings) {
    return { status: "unavailable", reason: SESSION_MEANING_UNAVAILABLE };
  }
  return {
    status: "ok",
    byTopic: matchSessionsByMeaning(
      embeddings.slice(0, topics.length),
      compared.map((c, i) => ({
        id: c.id,
        vector: embeddings[topics.length + i]!,
      }))
    ),
  };
}
