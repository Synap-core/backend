/**
 * AI Analysis Worker
 *
 * Classifies entities that were created with profileSlug="capture" and
 * upgrades them to the correct typed profile (note, task, bookmark, etc.)
 * using the Intelligence Service via the Hub Protocol client.
 *
 * Triggered by: entities.create when profileSlug === "capture"
 * Queue name: "ai-analysis"
 */

import type PgBoss from "pg-boss";
import { randomUUID } from "node:crypto";
import { createLogger } from "@synap-core/core";
import { dispatchOwed, oweEvent } from "@synap/events";

const logger = createLogger({ module: "ai-workers" });

export async function handleAiAnalysis(
  job: PgBoss.Job<{
    entityId: string;
    workspaceId: string;
    userId: string;
  }>
): Promise<void> {
  const { entityId, userId, workspaceId } = job.data;

  logger.info({ entityId }, "AI entity classification job received");

  // 1. Fetch entity via Drizzle ORM
  const {
    db,
    entities,
    eq,
    and,
    getDb,
    EventRepository,
    EntityRepository,
    holdEchoes,
    holdNoticesUntilCommit,
  } = await import("@synap/database");
  const { sql: dbSql } = await import("@synap/database");

  const [entity] = await db
    .select({
      id: entities.id,
      title: entities.title,
      preview: entities.preview,
      properties: entities.properties,
      profileId: entities.profileId,
      type: entities.type,
      workspaceId: entities.workspaceId,
      homeWorkspaceId: entities.homeWorkspaceId,
    })
    .from(entities)
    .where(and(eq(entities.id, entityId), eq(entities.userId, userId)))
    .limit(1);

  if (!entity) {
    logger.warn({ entityId }, "Entity not found, skipping classification");
    return;
  }

  // Only enrich if still tagged as "capture" — avoids re-classifying
  if (entity.type !== "capture") {
    logger.debug(
      { entityId, type: entity.type },
      "Entity already classified, skipping"
    );
    return;
  }

  // 2. Build text for classification
  const props = (entity.properties ?? {}) as Record<string, unknown>;
  const url = typeof props.url === "string" ? props.url : undefined;
  const text = (entity.title || entity.preview || "").trim();

  if (!text && !url) {
    logger.warn({ entityId }, "Entity has no text or URL, skipping");
    return;
  }

  // 3. Call IS /api/structure via Hub Protocol client (not raw fetch)
  const { resolveIntelligenceService } =
    await import("@synap/intelligence-client");

  let structureResult: {
    entities: Array<{
      tempId: string;
      profileSlug: string;
      title: string;
      properties?: Record<string, unknown>;
      confidence: number;
    }>;
  } | null = null;

  try {
    const { client } = await resolveIntelligenceService({
      userId,
      workspaceId,
      capability: "default",
    });
    structureResult = await client.structure({ text: text || url!, url });
  } catch (err) {
    logger.warn({ err, entityId }, "IS structure call failed, skipping update");
    return;
  }

  const classified = structureResult?.entities?.[0];
  if (!classified || classified.profileSlug === "capture") {
    logger.debug(
      { entityId },
      "Classification unchanged or unavailable, skipping update"
    );
    return;
  }

  // 4. Update entity via EntityRepository (handles profile resolution + event chain)
  const mergedProperties = {
    ...props,
    ...(classified.properties ?? {}),
  };

  // The change, flat, under the catalog's filter keys (`changedKeys`,
  // `changed.<key>`, `previous.<key>` and the new values), as every
  // `entity.update` fact carries it.
  const changedProperties: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(classified.properties ?? {})) {
    if (JSON.stringify(props[key]) !== JSON.stringify(value)) {
      changedProperties[key] = value;
    }
  }
  const changedKeys = Object.keys(changedProperties);

  // The update and its `entity.update` fact commit together (durable events):
  // the automations, webhooks and the search index hear that an AI
  // reclassified the record. The echo is held to the commit and appended
  // under the fact's id and time, so the delivery adopts it (ONE events row).
  // No loop: this job starts only from `entities.create` of a "capture"
  // record, and runs only while the record is still one (it is not after).
  const database = await getDb();
  const echoes = holdEchoes(new EventRepository(dbSql));
  const fact = { id: randomUUID(), at: new Date() };
  const factWorkspaceId = entity.workspaceId ?? entity.homeWorkspaceId ?? null;
  const { result: owed, release } = await holdNoticesUntilCommit(() =>
    database.transaction(async (tx: unknown) => {
      await new EntityRepository(tx as typeof database, echoes.repo).update(
        entityId,
        {
          title: classified.title || undefined,
          properties: mergedProperties,
          profileSlug: classified.profileSlug,
          // Thread workspace lens so overlay props validate/index correctly
          workspaceId,
        },
        userId,
        {
          ...fact,
          workspaceId: factWorkspaceId,
          data: { profileSlug: classified.profileSlug },
        }
      );
      return oweEvent(tx as Parameters<typeof oweEvent>[0], {
        ...fact,
        subjectType: "entity",
        action: "update",
        subjectId: entityId,
        userId,
        workspaceId: factWorkspaceId,
        routeWorkspaceId: factWorkspaceId ?? workspaceId ?? null,
        source: "system",
        data: {
          profileSlug: classified.profileSlug,
          changedKeys,
          ...Object.fromEntries(changedKeys.map((k) => [`changed.${k}`, true])),
          ...Object.fromEntries(
            changedKeys.map((k) => [`previous.${k}`, props[k] ?? null])
          ),
          ...changedProperties,
        },
        delivery: "full",
      });
    })
  );
  try {
    await release();
  } catch (err) {
    logger.warn({ err, entityId }, "a held entity notice failed after commit");
  }
  await echoes.flush();
  await dispatchOwed(owed);

  logger.info(
    {
      entityId,
      profileSlug: classified.profileSlug,
      confidence: classified.confidence,
    },
    "Entity classified and profile upgraded"
  );
}
