/**
 * Definition seeds — the ONE door that lands a template's seed entities and
 * seeded relations on an EXISTING workspace.
 * ==========================================================================
 *
 * Adopt, never duplicate. A seed is identified by `(kind, title)` — the key the
 * fresh-create path (`createWorkspaceFromDefinition`) and the `applyDefinition`
 * update path already used. If a row with that key already exists for the user,
 * it is ADOPTED (its id is reused for the relations below, nothing is written);
 * only a missing seed is created.
 *
 * Callers (all go through here — never a second seed loop):
 *   - `composeOntoBaseWorkspace` — every overlay install (Hub
 *     `/packages/apply`, `market.install`, browser `createFromDefinition`,
 *     devplane `applyDefinition` create-mode, the resolver's transitive compose).
 *     Before W4b those doors applied an overlay's schema only; its seeds never
 *     landed, so installing `business-model` onto Foundation never adopted the
 *     nine live GRP questions.
 *   - `applyDefinition` update mode.
 *
 * Where it looks for an existing row: the TARGET workspace AND the user's
 * pod-wide rows (`workspace_id IS NULL`). A pod-scope kind (`question`) is
 * moved pod-wide by `reconcileEntityScope`; a workspace-only lookup would then
 * miss it and seed a duplicate on the next install.
 *
 * A seed the user DELETED (soft) stays deleted: it is counted as adopted, not
 * re-created, and relations that name it are skipped.
 *
 * Relation refs: templates write `sourceRef` as the seed's bare TITLE (the WT
 * `seed-obligation` test enforces that); older callers key by
 * `refKey` or `${profileSlug}:${title}`. All three resolve here.
 *
 * NOT handled here (unchanged, per path): profile auto-create (applyDefinition
 * update mode does it before calling), long seed `content` bodies (only the
 * fresh-create door materialises those).
 */

import {
  and,
  eq,
  inArray,
  isNull,
  or,
  entities,
  relations,
  EntityRepository,
  RelationRepository,
  ProfileRepository,
  onboardingSeedSystemData,
  ONBOARDING_SCAFFOLD_SYSTEM_DATA_KEY,
  seedRefAliasIndex,
  liveRelationWhere,
} from "@synap/database";
import { sql as drizzleSql } from "drizzle-orm";
import { inheritRelationWorkspaceId } from "../lib/relation-workspace-inherit.js";

export interface DefinitionSeedEntity {
  profileSlug: string;
  title: string;
  properties?: Record<string, unknown>;
  refKey?: string;
}

export interface DefinitionSeedRelation {
  sourceRef: string;
  targetRef: string;
  type: string;
  metadata?: Record<string, unknown>;
}

export interface DefinitionSeedError {
  stage: "entities" | "relations";
  refKey?: string;
  error: string;
}

export interface DefinitionSeedResult {
  /** refKey (`refKey ?? profileSlug:title`) → live entity id (created or adopted). */
  entityIds: Record<string, string>;
  entitiesCreated: number;
  /** Existing rows reused (incl. user-deleted seeds, which stay deleted). */
  entitiesAdopted: number;
  relationsCreated: number;
  relationsSkipped: number;
  errors: DefinitionSeedError[];
}

/** The seed list a definition carries — both field names are in use. */
export function definitionSeedEntities(definition: {
  suggestedEntities?: unknown;
  seedEntities?: unknown;
}): DefinitionSeedEntity[] {
  const list = (definition.suggestedEntities ?? definition.seedEntities) as
    DefinitionSeedEntity[] | undefined;
  return Array.isArray(list) ? list : [];
}

export function seedKey(e: { profileSlug: string; title: string }): string {
  return `${e.profileSlug}:${e.title}`;
}

type Db = ConstructorParameters<typeof EntityRepository>[0];
type EventRepo = ConstructorParameters<typeof EntityRepository>[1];

export async function applyDefinitionSeeds(opts: {
  database: Db;
  eventRepo: EventRepo;
  userId: string;
  workspaceId: string;
  seeds: DefinitionSeedEntity[];
  relations?: DefinitionSeedRelation[];
  /** slug → profile id; loaded from the workspace's accessible profiles when absent. */
  profileIds?: Map<string, string>;
  /** May this one, not found here, be created? Absent: yes. */
  mayCreate?: (seed: DefinitionSeedEntity) => boolean;
}): Promise<DefinitionSeedResult> {
  const { database, eventRepo, userId, workspaceId, seeds } = opts;
  const result: DefinitionSeedResult = {
    entityIds: {},
    entitiesCreated: 0,
    entitiesAdopted: 0,
    relationsCreated: 0,
    relationsSkipped: 0,
    errors: [],
  };
  if (seeds.length === 0) return result;

  let profileIds = opts.profileIds;
  if (!profileIds) {
    const accessible = await new ProfileRepository(
      database as never
    ).getAccessibleProfiles(userId, workspaceId);
    profileIds = new Map(accessible.map((p) => [p.slug, p.id]));
  }

  // Existing rows of a seed: by the installer's own mark (the template's key,
  // which survives a rename and a delete), else by (kind, title) for rows made
  // before the mark. This workspace or pod-wide.
  const seedKeys = Array.from(new Set(seeds.map((s) => seedKey(s))));
  const kinds = Array.from(new Set(seeds.map((s) => s.profileSlug)));
  const existing = await database.query.entities.findMany({
    where: and(
      inArray(entities.type, kinds),
      or(
        // By title: the applying person's own records, here or pod-wide.
        and(
          eq(entities.userId, userId),
          or(
            eq(entities.workspaceId, workspaceId),
            isNull(entities.workspaceId)
          ),
          inArray(
            entities.title,
            Array.from(new Set(seeds.map((s) => s.title)))
          )
        ),
        // By the installer's mark: this space's seeds, whoever installed them
        // (another admin updating must not double them or bring a deleted one
        // back).
        and(
          eq(entities.workspaceId, workspaceId),
          inArray(
            drizzleSql<string>`${entities.systemData} ->> 'seedKey'`,
            seedKeys
          )
        )
      )
    ),
    columns: {
      id: true,
      type: true,
      title: true,
      workspaceId: true,
      deletedAt: true,
      systemData: true,
      createdByKind: true,
    },
  });
  // Prefer a live row over a deleted one, then this workspace over pod-wide.
  const rank = (r: (typeof existing)[number]) =>
    (r.deletedAt ? 2 : 0) + (r.workspaceId === workspaceId ? 0 : 1);
  // A row carrying the installer's mark answers to its mark alone (its title
  // may be a person's now); an unmarked row answers to its title.
  const markOf = (r: (typeof existing)[number]) =>
    (r.systemData as { seedKey?: unknown } | null)?.seedKey;
  const byKey = new Map<string, (typeof existing)[number]>();
  const byMark = new Map<string, (typeof existing)[number]>();
  for (const r of existing) {
    const mark = markOf(r);
    const map = typeof mark === "string" ? byMark : byKey;
    const k = typeof mark === "string" ? mark : `${r.type}:${r.title}`;
    const prev = map.get(k);
    if (!prev || rank(r) < rank(prev)) map.set(k, r);
  }

  // Ref resolution: the ONE ladder (refKey | kind:title | unique bare title),
  // shared with the fresh-create door (`seedRefAliasIndex`, @synap/database).
  const refToId = new Map<string, string>();
  const aliasesFor = seedRefAliasIndex(seeds);
  const endpointWs = new Map<string, string | null>();
  /** Refs naming a seed the user deleted — their edges are skipped, not errors. */
  const deletedRefs = new Set<string>();

  const entityRepo = new EntityRepository(database, eventRepo);
  for (const s of seeds) {
    const key = seedKey(s);
    const refKey = s.refKey ?? key;
    const found = byMark.get(key) ?? byKey.get(key);
    let id: string | undefined;
    if (found) {
      result.entitiesAdopted++;
      if (found.deletedAt) {
        // Deleted by the user: stays deleted, and so do its seeded edges.
        for (const k of aliasesFor(s)) deletedRefs.add(k);
        continue;
      }
      id = found.id;
      endpointWs.set(id, found.workspaceId);
      // An older seed found by its title only: mark it now, so a later rename
      // or another admin's update still recognises it. Only a row the
      // installer made (system author + scaffold marker), never a person's.
      const sd = (found.systemData ?? {}) as Record<string, unknown>;
      if (
        found.createdByKind === "system" &&
        sd[ONBOARDING_SCAFFOLD_SYSTEM_DATA_KEY] === true &&
        typeof sd.seedKey !== "string"
      ) {
        await database
          .update(entities)
          .set({
            systemData: drizzleSql`${entities.systemData} || ${JSON.stringify(
              onboardingSeedSystemData(key)
            )}::jsonb`,
          })
          .where(eq(entities.id, found.id));
      }
    } else if (opts.mayCreate && !opts.mayCreate(s)) {
      // Renamed or deleted by a person, or not chosen: neither it nor its edges.
      for (const k of aliasesFor(s)) deletedRefs.add(k);
      continue;
    } else {
      const profileId = profileIds.get(s.profileSlug);
      if (!profileId) {
        result.errors.push({
          stage: "entities",
          refKey,
          error: `Profile ${s.profileSlug} not found on workspace`,
        });
        continue;
      }
      try {
        const created = await entityRepo.create(
          {
            profileId,
            title: s.title,
            properties: s.properties,
            systemData: onboardingSeedSystemData(key),
            workspaceId,
            userId,
            createdByKind: "system",
            skipValidation: true,
          },
          userId
        );
        id = created.id;
        endpointWs.set(id, workspaceId);
        byKey.set(key, {
          id,
          type: s.profileSlug,
          title: s.title,
          workspaceId,
          deletedAt: null,
          systemData: null,
          createdByKind: "system",
        });
        result.entitiesCreated++;
      } catch (err) {
        result.errors.push({
          stage: "entities",
          refKey,
          error: err instanceof Error ? err.message : String(err),
        });
        continue;
      }
    }
    result.entityIds[refKey] = id;
    for (const k of aliasesFor(s)) refToId.set(k, id);
  }

  const rels = opts.relations ?? [];
  if (rels.length === 0) return result;

  const ids = Array.from(new Set(refToId.values()));
  const existingRels = ids.length
    ? await database.query.relations.findMany({
        where: and(
          inArray(relations.sourceEntityId, ids),
          liveRelationWhere()
        ),
        columns: { sourceEntityId: true, targetEntityId: true, type: true },
      })
    : [];
  const relKeys = new Set(
    existingRels.map((r) => `${r.sourceEntityId}:${r.targetEntityId}:${r.type}`)
  );
  const relationRepo = new RelationRepository(database, eventRepo);
  for (const rel of rels) {
    const sourceId = refToId.get(rel.sourceRef);
    const targetId = refToId.get(rel.targetRef);
    const ref = `${rel.sourceRef}->${rel.targetRef}`;
    if (!sourceId || !targetId) {
      if (deletedRefs.has(rel.sourceRef) || deletedRefs.has(rel.targetRef)) {
        result.relationsSkipped++;
      } else {
        result.errors.push({
          stage: "relations",
          refKey: ref,
          error: `Source or target seed not found: ${rel.sourceRef}=${sourceId}, ${rel.targetRef}=${targetId}`,
        });
      }
      continue;
    }
    const k = `${sourceId}:${targetId}:${rel.type}`;
    if (relKeys.has(k)) {
      result.relationsSkipped++;
      continue;
    }
    try {
      await relationRepo.create(
        {
          sourceEntityId: sourceId,
          targetEntityId: targetId,
          type: rel.type,
          workspaceId: inheritRelationWorkspaceId(
            [
              endpointWs.get(sourceId) ?? null,
              endpointWs.get(targetId) ?? null,
            ],
            workspaceId
          ),
          userId,
          metadata: rel.metadata,
        },
        userId
      );
      relKeys.add(k);
      result.relationsCreated++;
    } catch (err) {
      result.errors.push({
        stage: "relations",
        refKey: ref,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }
  return result;
}
