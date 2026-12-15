/**
 * NEAR-TWINS — the same claim filed again in other words (founder decision
 * a74280cf, "refuse twins": the retrospective counted 7-10 twins of one
 * gotcha; the exact-name leg of the duplicate door never saw them, because a
 * twin finding rarely repeats its title).
 *
 * One read, asked by THE duplicate door (`duplicates/find-duplicate-candidates.ts`)
 * for a create of a kind with a near-twin policy (`policy.ts`, today
 * `finding`): embed the new item's title and the start of its body with the
 * pod's own embedding model (`embedQuery`, the retrieval engine's door) and
 * find the visible records of the same kind whose stored embedding
 * (`entity_vectors`) is close: from `refuseAt` a TWIN, from `adviseAt` a
 * POSSIBLE twin (scores from `logFrom` are logged for recalibration). What a
 * door does with the answer is the door's: an agent's capture of a twin of an
 * OPEN finding is refused onto it (`refusable`), anything else is advice.
 *
 * Never throws. A provider that is down, or a read that fails, answers
 * `unchecked` with why: a twin check that could not run is never "no twin".
 * A legitimate empty embedding (nothing to embed) is `checked` with none.
 */

import { createLogger } from "@synap-core/core";
import {
  and,
  drizzleSql,
  entities,
  entityVectors,
  eq,
  isNull,
  type db as Database,
} from "@synap/database";
import type { SQL } from "drizzle-orm";
import { embedQuery } from "../retrieval/hybrid-recall.js";
import { nearTwinPolicyFor, type NearTwinPolicy } from "./policy.js";

const logger = createLogger({ module: "finding-loop/near-twin" });

type Db = typeof Database;

/** At most this many twins are named (the closest first). */
export const NEAR_TWIN_MAX = 3;

export interface NearTwin {
  id: string;
  title: string | null;
  kind: string;
  status: string | null;
  statusCategory: string | null;
  /** Cosine similarity, 0-1. */
  similarity: number;
  /** `twin` from the policy's `refuseAt`, `possible` from its `adviseAt`. */
  band: "twin" | "possible";
  /** A twin in a category the policy refuses onto (an open one): the door refuses an agent's create. */
  refusable: boolean;
  /** The record's current `evidence` (what an appended line goes after). */
  evidence: string | null;
}

export type NearTwinAnswer =
  | { status: "checked"; twins: NearTwin[] }
  | { status: "unchecked"; reason: "embedding_unavailable" | "read_failed" };

/** The text a near-twin is judged on: the title, then the start of the body. */
export function nearTwinText(
  policy: NearTwinPolicy,
  item: { title?: string | null; body?: string | null }
): string {
  const title = (item.title ?? "").trim();
  const body = (item.body ?? "").trim().slice(0, policy.bodyChars);
  return body ? `${title}\n${body}` : title;
}

/**
 * The body a near-twin is judged on, from what a create carries: its
 * description, else its `summary` / `description` / `evidence` properties.
 */
export function nearTwinBody(item: {
  description?: string | null;
  properties?: Record<string, unknown> | null;
}): string {
  const props = item.properties ?? {};
  const pick = (v: unknown) => (typeof v === "string" ? v.trim() : "");
  return (
    pick(item.description) ||
    pick(props.description) ||
    pick(props.summary) ||
    pick(props.evidence)
  );
}

/**
 * The near-twins of a new item of `kind`, among the records `recordScope`
 * lets the caller see. `null` when the kind has no near-twin policy (the
 * door asks nothing).
 */
export async function findNearTwins(
  database: Db,
  query: {
    kind: string | null | undefined;
    title?: string | null;
    body?: string | null;
    /** The visibility floor of the record leg (the door's `recordScope`). */
    recordScope?: SQL;
  }
): Promise<NearTwinAnswer | null> {
  const policy = nearTwinPolicyFor(query.kind);
  if (!policy || !query.kind) return null;
  const text = nearTwinText(policy, query);
  if (!text) return { status: "checked", twins: [] };
  const { embedding, degraded } = await embedQuery(text);
  if (!embedding) {
    return degraded
      ? { status: "unchecked", reason: "embedding_unavailable" }
      : { status: "checked", twins: [] };
  }
  const vec = `[${embedding.join(",")}]`;
  const distance = drizzleSql<number>`${entityVectors.embedding} <=> ${vec}::vector`;
  try {
    const rows = await database
      .select({
        id: entities.id,
        title: entities.title,
        kind: entities.type,
        status: entities.status,
        statusCategory: entities.statusCategory,
        evidence: drizzleSql<
          string | null
        >`${entities.properties}->>'evidence'`,
        distance,
      })
      .from(entityVectors)
      .innerJoin(entities, eq(entities.id, entityVectors.entityId))
      .where(
        and(
          eq(entities.type, query.kind),
          isNull(entities.deletedAt),
          drizzleSql`${distance} <= ${1 - policy.logFrom}`,
          ...(query.recordScope ? [query.recordScope] : [])
        )
      )
      .orderBy(distance)
      .limit(NEAR_TWIN_MAX);
    const scored = rows.map((r) => ({
      ...r,
      similarity: Math.round((1 - Number(r.distance)) * 1000) / 1000,
    }));
    // Every score from `logFrom` up, kept or not: the recalibration data.
    if (scored.length > 0) {
      logger.info(
        {
          kind: query.kind,
          title: query.title ?? null,
          scores: scored.map((r) => ({
            id: r.id,
            similarity: r.similarity,
            statusCategory: r.statusCategory ?? null,
          })),
          refuseAt: policy.refuseAt,
          adviseAt: policy.adviseAt,
        },
        "near-twin scores"
      );
    }
    const twins: NearTwin[] = [];
    for (const r of scored) {
      if (r.similarity < policy.adviseAt) continue;
      const band = r.similarity >= policy.refuseAt ? "twin" : "possible";
      twins.push({
        id: r.id,
        title: r.title ?? null,
        kind: r.kind,
        status: r.status ?? null,
        statusCategory: r.statusCategory ?? null,
        similarity: r.similarity,
        band,
        refusable:
          band === "twin" &&
          r.statusCategory !== null &&
          policy.refuseOntoCategories.includes(r.statusCategory),
        evidence: r.evidence ?? null,
      });
    }
    return { status: "checked", twins };
  } catch (err) {
    logger.warn({ err, kind: query.kind }, "near-twin read failed");
    return { status: "unchecked", reason: "read_failed" };
  }
}

/** The near-twins a create may NOT be filed beside: refusable ones the caller did not declare distinct. */
export function refusingTwins(
  twins: readonly NearTwin[],
  distinctFrom: readonly string[] | null | undefined
): NearTwin[] {
  const distinct = new Set((distinctFrom ?? []).map((id) => id.toLowerCase()));
  return twins.filter((t) => t.refusable && !distinct.has(t.id.toLowerCase()));
}
