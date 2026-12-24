/**
 * Model overrides: which model a SPACE's AI, or one PERSON's AI, runs on,
 * stored in `agent_configs` (the one store for per-agent configuration) and
 * applied on every turn by `loadAgentTurnOverrides` (person > space > pod
 * default, see `agent-turn-overrides.ts`). Pod admin's Intelligence page
 * (Models › Overrides) reads and writes them through `agentConfigs.*ModelOverride`.
 *
 * Shapes (never a preset: `preset_key` stays NULL):
 *   - a space:  user `*` (EVERY_MEMBER), the space's id, agent type `*`;
 *   - a person: the person's id, workspace NULL, agent type `*`.
 * Older per-agent rows (a person, a space, one agent type) carry a model too:
 * they are listed as `agentChoices`, and clearing one clears only its model.
 *
 * A model id is `<providerId>/<model id>`, as `aiProviders.selectable` lists
 * it; the caller checks it is enabled before writing.
 */

import { and, desc, eq, isNotNull, isNull, ne, sql } from "drizzle-orm";
import { db } from "../client-pg.js";
import { agentConfigs } from "../schema/agent-configs.js";
import { ANY_AGENT_TYPE, EVERY_MEMBER } from "./agent-turn-overrides.js";

type Database = Pick<typeof db, "select" | "transaction">;

export type ModelOverrideTarget =
  { kind: "space"; workspaceId: string } | { kind: "person"; userId: string };

export interface StoredModelOverrides {
  spaces: Array<{ workspaceId: string; modelId: string; updatedAt: Date }>;
  people: Array<{ userId: string; modelId: string; updatedAt: Date }>;
  /** A person's model for one agent type in one space (set before pod admin had overrides). */
  agentChoices: Array<{
    id: string;
    userId: string;
    workspaceId: string;
    agentType: string;
    modelId: string;
    updatedAt: Date;
  }>;
}

/** Every stored model override, newest first. Throws when the read fails. */
export async function listModelOverrides(
  database: Pick<typeof db, "select"> = db
): Promise<StoredModelOverrides> {
  const rows = await database
    .select({
      id: agentConfigs.id,
      userId: agentConfigs.userId,
      workspaceId: agentConfigs.workspaceId,
      agentType: agentConfigs.agentType,
      modelOverride: agentConfigs.modelOverride,
      updatedAt: agentConfigs.updatedAt,
    })
    .from(agentConfigs)
    .where(
      and(isNull(agentConfigs.presetKey), isNotNull(agentConfigs.modelOverride))
    )
    .orderBy(desc(agentConfigs.updatedAt));

  const out: StoredModelOverrides = {
    spaces: [],
    people: [],
    agentChoices: [],
  };
  const seenPeople = new Set<string>();
  for (const r of rows) {
    const modelId = r.modelOverride;
    if (!modelId) continue;
    if (r.agentType === ANY_AGENT_TYPE) {
      if (r.userId === EVERY_MEMBER && r.workspaceId) {
        out.spaces.push({
          workspaceId: r.workspaceId,
          modelId,
          updatedAt: r.updatedAt,
        });
      } else if (r.userId !== EVERY_MEMBER && r.workspaceId === null) {
        // Newest first: a twin (should one exist) is the one turns ignore.
        if (seenPeople.has(r.userId)) continue;
        seenPeople.add(r.userId);
        out.people.push({ userId: r.userId, modelId, updatedAt: r.updatedAt });
      }
    } else if (r.workspaceId && r.userId !== EVERY_MEMBER) {
      out.agentChoices.push({
        id: r.id,
        userId: r.userId,
        workspaceId: r.workspaceId,
        agentType: r.agentType,
        modelId,
        updatedAt: r.updatedAt,
      });
    }
  }
  return out;
}

function targetWhere(target: ModelOverrideTarget) {
  return target.kind === "space"
    ? and(
        eq(agentConfigs.userId, EVERY_MEMBER),
        eq(agentConfigs.workspaceId, target.workspaceId),
        eq(agentConfigs.agentType, ANY_AGENT_TYPE),
        isNull(agentConfigs.presetKey)
      )
    : and(
        eq(agentConfigs.userId, target.userId),
        isNull(agentConfigs.workspaceId),
        eq(agentConfigs.agentType, ANY_AGENT_TYPE),
        isNull(agentConfigs.presetKey)
      );
}

/**
 * Set the model a space or a person runs on. One row per target: a person's
 * row has no unique index (its workspace is NULL), so the write takes a
 * transaction lock on the target before it updates or inserts.
 */
export async function setModelOverride(
  target: ModelOverrideTarget,
  modelId: string,
  database: Database = db
): Promise<void> {
  const key =
    target.kind === "space"
      ? `model-override:space:${target.workspaceId}`
      : `model-override:person:${target.userId}`;
  await database.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${key}))`);
    const updated = await tx
      .update(agentConfigs)
      .set({ modelOverride: modelId, updatedAt: new Date() })
      .where(targetWhere(target))
      .returning({ id: agentConfigs.id });
    if (updated.length > 0) return;
    await tx.insert(agentConfigs).values({
      userId: target.kind === "space" ? EVERY_MEMBER : target.userId,
      workspaceId: target.kind === "space" ? target.workspaceId : null,
      agentType: ANY_AGENT_TYPE,
      modelOverride: modelId,
    });
  });
}

/** Remove a space's or a person's model override (back to the next level). */
export async function clearModelOverride(
  target: ModelOverrideTarget,
  database: Pick<typeof db, "delete"> = db
): Promise<number> {
  const deleted = await database
    .delete(agentConfigs)
    .where(targetWhere(target))
    .returning({ id: agentConfigs.id });
  return deleted.length;
}

/**
 * Clear the model of an older per-agent row, keeping what else it sets
 * (prompt append, tools, steps). Only such a row: never a preset or an
 * override row of the two shapes above.
 */
export async function clearAgentChoiceModel(
  id: string,
  database: Pick<typeof db, "update"> = db
): Promise<number> {
  const updated = await database
    .update(agentConfigs)
    .set({ modelOverride: null, updatedAt: new Date() })
    .where(
      and(
        eq(agentConfigs.id, id),
        isNull(agentConfigs.presetKey),
        ne(agentConfigs.agentType, ANY_AGENT_TYPE),
        isNotNull(agentConfigs.workspaceId)
      )
    )
    .returning({ id: agentConfigs.id });
  return updated.length;
}
