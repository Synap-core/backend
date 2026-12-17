/**
 * NEAR-TWINS — the same claim filed again in other words (founder decision
 * a74280cf, "refuse twins": the retrospective counted 7-10 twins of one
 * gotcha; the exact-name leg of the duplicate door never saw them, because a
 * twin rarely repeats its title).
 *
 * CONFIGURATION, NOT CODE: a kind opts in by declaring `aiPosture.nearTwin`
 * on its profile (`@synap-core/types/profiles/ai-posture`, read through
 * `getEffectiveAiPosture`); this module names no kind. A kind that declares
 * none is never asked.
 *
 * One read, asked by THE duplicate door (`find-duplicate-candidates.ts`):
 * embed the new item's title and the start of its body with the pod's own
 * embedding model (`embedQuery`, the retrieval engine's door) and find the
 * listable records of the same kind (`profileSlugScopeCondition`, the one
 * polymorphic kind read) whose stored embedding (`entity_vectors`) is close:
 * from `refuseAt` a TWIN, from `adviseAt` a POSSIBLE twin (scores from
 * `logFrom` are logged for recalibration). What a door does with the answer
 * is the door's: an agent's capture of a twin of a record in
 * `refuseOntoCategories` is refused onto it (`refusable`), anything else is
 * advice.
 *
 * Never throws. A posture that cannot be read, a provider that is down, or a
 * read that fails answers `unchecked` with why: a twin check that could not
 * run is never "no twin". A legitimate empty embedding (nothing to embed) is
 * `checked` with none.
 */

import { createLogger } from "@synap-core/core";
import {
  and,
  drizzleSql,
  entities,
  entityVectors,
  eq,
  isNull,
  listableEntityWhere,
  profileSlugScopeCondition,
  ProfileResolutionService,
  type db as Database,
} from "@synap/database";
import {
  readNearTwinPosture,
  type ResolvedNearTwinPosture,
} from "@synap-core/types/profiles/ai-posture";
import type { SQL } from "drizzle-orm";
import { embedQuery } from "../retrieval/hybrid-recall.js";
import { resolveFacetVisibilityScope } from "../../utils/workspace-membership.js";

const logger = createLogger({ module: "duplicates/near-twin" });

type Db = typeof Database;

/** At most this many near-matches are named (the closest first). */
export const NEAR_TWIN_MAX = 3;

export interface NearTwin {
  id: string;
  title: string | null;
  kind: string;
  status: string | null;
  statusCategory: string | null;
  /** Cosine similarity, 0-1. */
  similarity: number;
  /** `twin` from the posture's `refuseAt`, `possible` from its `adviseAt`. */
  band: "twin" | "possible";
  /** A twin in a category the posture refuses onto: the door refuses an agent's create. */
  refusable: boolean;
  /** The record's current value of the posture's `appendTo.property` (null without one). */
  appendValue: string | null;
}

export type NearTwinAnswer =
  | { status: "checked"; twins: NearTwin[]; posture: ResolvedNearTwinPosture }
  | {
      status: "unchecked";
      reason: "posture_unreadable" | "embedding_unavailable" | "read_failed";
    };

/** The text a near-twin is judged on: the title, then the start of the body. */
export function nearTwinText(
  posture: Pick<ResolvedNearTwinPosture, "bodyChars">,
  item: { title?: string | null; body?: string | null }
): string {
  const title = (item.title ?? "").trim();
  const body = (item.body ?? "").trim().slice(0, posture.bodyChars);
  return body ? `${title}\n${body}` : title;
}

/**
 * The body a near-twin is judged on, from what a create carries: its
 * description, else its `summary`, `description` or `evidence` property (the
 * generic text keys a capture sends).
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
 * The kind's near-twin posture: null when it declares none (nothing to ask),
 * `failed` when the profile could not be read (the door says `unchecked`).
 */
export async function nearTwinPostureFor(
  database: Db,
  kind: string
): Promise<ResolvedNearTwinPosture | null | "failed"> {
  try {
    const posture = await new ProfileResolutionService(
      database
    ).getEffectiveAiPosture(kind, null);
    return readNearTwinPosture(posture);
  } catch (err) {
    logger.warn({ err, kind }, "near-twin posture read failed");
    return "failed";
  }
}

/** Classify scored rows by the posture: below `adviseAt` is dropped (logged only). */
export function classifyNearTwins(
  posture: ResolvedNearTwinPosture,
  rows: ReadonlyArray<{
    id: string;
    title: string | null;
    kind: string;
    status: string | null;
    statusCategory: string | null;
    appendValue: string | null;
    similarity: number;
  }>
): NearTwin[] {
  const twins: NearTwin[] = [];
  for (const r of rows) {
    if (r.similarity < posture.adviseAt) continue;
    const band = r.similarity >= posture.refuseAt ? "twin" : "possible";
    twins.push({
      ...r,
      band,
      refusable:
        band === "twin" &&
        r.statusCategory !== null &&
        posture.refuseOntoCategories.includes(r.statusCategory),
    });
  }
  return twins;
}

/**
 * The near-twins of a new item of `kind`, among the listable records
 * `recordScope` lets the caller see. `null` when the kind declares no
 * near-twin posture (the door asks nothing).
 */
export async function findNearTwins(
  database: Db,
  query: {
    userId: string;
    kind: string | null | undefined;
    title?: string | null;
    body?: string | null;
    /** The visibility floor of the record leg (the door's `recordScope`). */
    recordScope: SQL;
  }
): Promise<NearTwinAnswer | null> {
  if (!query.kind) return null;
  const posture = await nearTwinPostureFor(database, query.kind);
  if (posture === null) return null;
  if (posture === "failed") {
    return { status: "unchecked", reason: "posture_unreadable" };
  }
  const text = nearTwinText(posture, query);
  if (!text) return { status: "checked", twins: [], posture };
  const { embedding, degraded } = await embedQuery(text);
  if (!embedding) {
    return degraded
      ? { status: "unchecked", reason: "embedding_unavailable" }
      : { status: "checked", twins: [], posture };
  }
  const vec = `[${embedding.join(",")}]`;
  const distance = drizzleSql<number>`${entityVectors.embedding} <=> ${vec}::vector`;
  const appendKey = posture.appendTo?.property ?? null;
  try {
    // Identity-wide: the read floor (`recordScope`) still decides visibility.
    const sameKind = await profileSlugScopeCondition(
      database,
      query.kind,
      await resolveFacetVisibilityScope(query.userId, undefined)
    );
    const rows = await database
      .select({
        id: entities.id,
        title: entities.title,
        kind: entities.type,
        status: entities.status,
        statusCategory: entities.statusCategory,
        appendValue: appendKey
          ? drizzleSql<string | null>`${entities.properties}->>${appendKey}`
          : drizzleSql<null>`NULL`,
        distance,
      })
      .from(entityVectors)
      .innerJoin(entities, eq(entities.id, entityVectors.entityId))
      .where(
        and(
          sameKind,
          isNull(entities.deletedAt),
          // A demo or probe record is never a twin to refuse onto.
          listableEntityWhere(),
          drizzleSql`${distance} <= ${1 - posture.logFrom}`,
          query.recordScope
        )
      )
      .orderBy(distance)
      .limit(NEAR_TWIN_MAX);
    const scored = rows.map((r) => ({
      id: r.id,
      title: r.title ?? null,
      kind: r.kind,
      status: r.status ?? null,
      statusCategory: r.statusCategory ?? null,
      appendValue: typeof r.appendValue === "string" ? r.appendValue : null,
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
            statusCategory: r.statusCategory,
          })),
          refuseAt: posture.refuseAt,
          adviseAt: posture.adviseAt,
        },
        "near-twin scores"
      );
    }
    return {
      status: "checked",
      twins: classifyNearTwins(posture, scored),
      posture,
    };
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
