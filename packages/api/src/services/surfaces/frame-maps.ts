/**
 * The pod's MAPS as a frame reads them (frame contract 17, graph
 * consolidation step 7): `kinds.map` and `engine.map`, each composed from the
 * procedures (or, for the engine's lists, the floors) its rows already come
 * from, with the VIEWER's own context (`runFrameReadOp` hands it in with the
 * door's lens). The answer is
 * folded by its allowlist in `@synap-core/types/cell-bridge` (`graph-maps.ts`).
 *
 * Reads that do not wait on each other run together; a read that waits on
 * ids runs once, bounded by those ids (no read per row). A failed read
 * throws: the frame gets an error, never an empty map. Every row joined here
 * is bounded by ids the viewer's own reads returned, so nothing widens what
 * the viewer sees: a grant to a tool the viewer does not read is dropped by
 * the fold, its edge with it.
 */

import {
  and,
  asc,
  desc,
  drizzleSql,
  eq,
  getDb,
  inArray,
  isNull,
  or,
  usableInSpaceWhere,
} from "@synap/database";
import {
  automations,
  capabilities,
  links,
  playbookAutomations,
  playbooks,
  profileRelations,
  tools,
} from "@synap/database/schema";
import {
  ENGINE_MAP_MAX_PER_TYPE,
  ENGINE_MAP_MAX_TOOLS,
  KINDS_MAP_MAX_KINDS,
  KINDS_MAP_MAX_LINKS,
  engineMapAnswer,
  kindsMapAnswer,
  type EngineMapAnswer,
  type KindsMapAnswer,
} from "@synap-core/types/cell-bridge";
import { TRPCError } from "@trpc/server";
import { AccessContext, scopedDb } from "../../access/index.js";
import { userVisibleWhere } from "../../utils/user-visible-where.js";
import type { Context } from "../../types/context.js";

/** The tool kinds a playbook's `grants` edge may name that the map draws. */
const GRANTED_TOOL_TYPES = ["tool", "capability"] as const;

function viewer(ctx: Context): string {
  if (!ctx.userId) {
    throw new TRPCError({ code: "UNAUTHORIZED", message: "Sign in." });
  }
  return ctx.userId;
}

/**
 * `kinds.map`: the kinds and roles the viewer reads (`profiles.list`), how
 * many things of each (`entities.countByProfileAll`, in the space when the
 * host names one) and the relation types (`relationDefs.list`), together;
 * then the `profile_relations` rows whose two kinds are among those read.
 */
export async function readKindsMap(
  ctx: Context,
  workspaceId: string | null
): Promise<KindsMapAnswer> {
  viewer(ctx);
  const [{ profilesRouter }, { entitiesRouter }, { relationDefsRouter }] =
    await Promise.all([
      import("../../routers/profiles.js"),
      import("../../routers/entities.js"),
      import("../../routers/relation-defs.js"),
    ]);
  const [profiles, counts, relationDefs] = await Promise.all([
    profilesRouter.createCaller(ctx).list(),
    entitiesRouter
      .createCaller(ctx)
      .countByProfileAll(workspaceId ? { workspaceId } : undefined),
    relationDefsRouter.createCaller(ctx).list(),
  ]);
  const ids = profiles.profiles.slice(0, KINDS_MAP_MAX_KINDS).map((p) => p.id);
  const db = await getDb();
  const relations =
    ids.length === 0
      ? []
      : await db
          .select({
            sourceProfileId: profileRelations.sourceProfileId,
            targetProfileId: profileRelations.targetProfileId,
            relationDefId: profileRelations.relationDefId,
          })
          .from(profileRelations)
          .where(
            and(
              inArray(profileRelations.sourceProfileId, ids),
              inArray(profileRelations.targetProfileId, ids)
            )
          )
          .orderBy(profileRelations.displayOrder)
          // One past the cap, so the fold can say the map was cut.
          .limit(KINDS_MAP_MAX_LINKS + 1);
  return kindsMapAnswer({ profiles, counts, relations, relationDefs });
}

/**
 * `engine.map`: the playbooks and automations the viewer reads (the floor
 * of `playbooks.listAllPage` and `automations.list`, read lean: a list
 * door's whole rows, goals and schedules are not needed), together, each up
 * to `ENGINE_MAP_MAX_PER_TYPE`; an automation's tools are the steps its flow
 * calls (`engineMapAnswer`); then, bounded by the
 * playbooks read, their `playbook_automations` rows and their `grants`
 * edges (through the `links` visibility rule), together; then the granted
 * tools and capabilities the viewer reads, together.
 */
export async function readEngineMap(
  ctx: Context,
  workspaceId: string | null
): Promise<EngineMapAnswer> {
  const userId = viewer(ctx);
  const db = await getDb();
  const access = scopedDb(AccessContext.from(ctx));
  // The playbooks and automations the viewer reads, with the floor and the
  // narrow-only space filter of `playbooks.listAllPage` and
  // `automations.list` (pod-wide rows stay in a space), projected to what
  // the map draws: no stage, trigger setting or flow payload is read but an
  // automation's steps that name a playbook or a tool, each projected to
  // its type and the keys naming what it calls. One past the cap, so the
  // fold can say the map was cut.
  const flowSteps = drizzleSql<unknown>`(
    select coalesce(jsonb_agg(jsonb_build_object(
      'type', step->>'type',
      'data', jsonb_build_object(
        'playbookId', step->'data'->>'playbookId',
        'verbId', step->'data'->>'verbId',
        'skillId', step->'data'->>'skillId',
        'skillName', step->'data'->>'skillName',
        'toolId', step->'data'->>'toolId',
        'toolName', step->'data'->>'toolName',
        'label', step->'data'->>'label'
      )
    )), '[]'::jsonb)
    from jsonb_array_elements(
      case when jsonb_typeof(${automations.flowDefinition}->'nodes') = 'array'
        then ${automations.flowDefinition}->'nodes' else '[]'::jsonb end
    ) as step
    where step->>'type' in ('playbook_run', 'capability', 'skill', 'tool')
  )`;
  const [playbookRows, automationRows] = await Promise.all([
    db
      .select({
        id: playbooks.id,
        name: playbooks.name,
        status: playbooks.status,
        workspaceId: playbooks.workspaceId,
        flowAutomationId: playbooks.flowAutomationId,
      })
      .from(playbooks)
      .where(
        and(
          access.predicate(playbooks),
          workspaceId
            ? usableInSpaceWhere(playbooks.workspaceId, workspaceId, {
                type: "playbook",
                id: playbooks.id,
              })
            : undefined
        )
      )
      .orderBy(desc(playbooks.createdAt), asc(playbooks.id))
      .limit(ENGINE_MAP_MAX_PER_TYPE + 1),
    db
      .select({
        id: automations.id,
        name: automations.name,
        status: automations.status,
        workspaceId: automations.workspaceId,
        steps: flowSteps,
      })
      .from(automations)
      .where(
        and(
          access.predicate(automations),
          workspaceId
            ? or(
                isNull(automations.workspaceId),
                eq(automations.workspaceId, workspaceId)
              )
            : undefined
        )
      )
      .orderBy(desc(automations.updatedAt), asc(automations.id))
      .limit(ENGINE_MAP_MAX_PER_TYPE + 1),
  ]);
  const playbookIds = playbookRows
    .slice(0, ENGINE_MAP_MAX_PER_TYPE)
    .map((p) => p.id);
  const [joins, grants] =
    playbookIds.length === 0
      ? [[], []]
      : await Promise.all([
          db
            .select({
              playbookId: playbookAutomations.playbookId,
              automationId: playbookAutomations.automationId,
            })
            .from(playbookAutomations)
            .where(inArray(playbookAutomations.playbookId, playbookIds)),
          access.findMany<typeof links.$inferSelect>(links, {
            where: and(
              eq(links.fromType, "playbook"),
              inArray(links.fromId, playbookIds),
              eq(links.linkType, "grants"),
              inArray(links.toType, [...GRANTED_TOOL_TYPES])
            ),
            columns: {
              fromType: true,
              fromId: true,
              toType: true,
              toId: true,
              linkType: true,
            },
          }),
        ]);
  const grantedIds = (type: (typeof GRANTED_TOOL_TYPES)[number]) =>
    [
      ...new Set(
        (grants as Array<{ toType: string; toId: string }>)
          .filter((g) => g.toType === type)
          .map((g) => g.toId)
      ),
    ].slice(0, ENGINE_MAP_MAX_TOOLS);
  const toolIds = grantedIds("tool");
  const capabilityIds = grantedIds("capability");
  const [toolRows, capabilityRows] = await Promise.all([
    toolIds.length === 0
      ? []
      : access.findMany<typeof tools.$inferSelect>(tools, {
          where: inArray(tools.id, toolIds),
          columns: {
            id: true,
            name: true,
            kind: true,
            status: true,
            workspaceId: true,
          },
        }),
    capabilityIds.length === 0
      ? []
      : db
          .select({
            id: capabilities.id,
            name: capabilities.name,
            workspaceId: capabilities.workspaceId,
          })
          .from(capabilities)
          .where(
            and(
              inArray(capabilities.id, capabilityIds),
              userVisibleWhere(capabilities.workspaceId, userId)
            )
          ),
  ]);
  return engineMapAnswer({
    playbooks: { playbooks: playbookRows, nextCursor: null },
    automations: automationRows.map(({ steps, ...a }) => ({
      ...a,
      flowDefinition: { nodes: Array.isArray(steps) ? steps : [] },
    })),
    joins,
    grants,
    tools: toolRows,
    capabilities: capabilityRows,
  });
}
