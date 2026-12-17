/**
 * The pod's MAPS as a frame reads them (frame contract 17, graph
 * consolidation step 7): `kinds.map`, `engine.map` and the whole graph's
 * skeleton (`graph.skeleton`, frame contract 20), each composed from the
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
  getActingAgentUserId,
  getRequestGrant,
  inArray,
  isNotNull,
  isNull,
  or,
  listableEntityWhere,
  usableInSpaceWhere,
} from "@synap/database";
import {
  automations,
  capabilities,
  entities,
  entityPropertyIndex,
  links,
  playbookAutomations,
  playbooks,
  profileRelations,
  propertyDefs,
  relations,
  tools,
  workspaces,
} from "@synap/database/schema";
import {
  ENGINE_MAP_MAX_PER_TYPE,
  ENGINE_MAP_MAX_TOOLS,
  GRAPH_SKELETON_MAX_LINKS,
  GRAPH_SKELETON_MAX_NODES,
  GRAPH_SKELETON_TITLE_MAX,
  KINDS_MAP_MAX_KINDS,
  KINDS_MAP_MAX_LINKS,
  dataSpacesAnswer,
  engineMapAnswer,
  graphSkeletonAnswer,
  kindsMapAnswer,
  type DataSpacesAnswer,
  type EngineMapAnswer,
  type GraphSkeletonRead,
  type KindsMapAnswer,
} from "@synap-core/types/cell-bridge";
import { createHash } from "node:crypto";
import { TRPCError } from "@trpc/server";
import {
  filterUsedInSpace,
  reactionRuleTriggerSql,
  SPACE_AUTOMATION_SCAN_CAP,
  spaceAutomationCandidatesWhere,
} from "../automations/space-relevance.js";
import { AccessContext, scopedDb } from "../../access/index.js";
import { entityLensWhere } from "../../access/entity-read-floor.js";
import { projectLensWhere } from "../../utils/project-scope.js";
import { userVisibleWhere } from "../../utils/user-visible-where.js";
import { isPodAdmin } from "../../utils/workspace-role.js";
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
 * door's whole rows and goals are not needed), together, each up to
 * `ENGINE_MAP_MAX_PER_TYPE`; an automation's trigger, steps and run counts
 * and a process's stages are projected to the keys the map and
 * its panel read (frame contract 25: never a filter's whole object, a step's
 * parameters or a stage's goal); an automation's tools are the steps its
 * flow calls (`engineMapAnswer`); then, bounded by the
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
  // the map and its panel read: an automation's steps, each to its type,
  // its label, the keys naming what it calls and the kind an output writes;
  // its trigger to its event pattern, the filters a person reads, its
  // schedule and its webhook source; a process's stages to their name and
  // the kind of their gate (a process's schedule is an activator: the
  // automation that runs it is read with the others). No flow payload,
  // filter object, stage goal or secret is read. One past the cap, so the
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
        'label', step->'data'->>'label',
        'outputType', step->'data'->>'outputType',
        'config', jsonb_build_object(
          'profileSlug', step->'data'->'config'->>'profileSlug',
          'facetSlug', step->'data'->'config'->>'facetSlug'
        )
      )
    ) order by ord), '[]'::jsonb)
    from jsonb_array_elements(
      case when jsonb_typeof(${automations.flowDefinition}->'nodes') = 'array'
        then ${automations.flowDefinition}->'nodes' else '[]'::jsonb end
    ) with ordinality as t(step, ord)
    where jsonb_typeof(step) = 'object' and step->>'type' <> 'trigger'
  )`;
  // The words its author gave the trigger (its trigger step's label, frame
  // contract 27): a catalog's own name for its event.
  const triggerLabel = drizzleSql<string | null>`(
    select step->'data'->>'label'
    from jsonb_array_elements(
      case when jsonb_typeof(${automations.flowDefinition}->'nodes') = 'array'
        then ${automations.flowDefinition}->'nodes' else '[]'::jsonb end
    ) as step
    where jsonb_typeof(step) = 'object' and step->>'type' = 'trigger'
    limit 1
  )`;
  // The filters a person reads (`engineMapTriggerOf`): a literal or `$eq`.
  const filterKey = (
    key: "profileSlug" | "lifecycleProfile" | "to" | "toStatus" | "status"
  ) =>
    drizzleSql`${automations.triggerConfig}->'filters'->${drizzleSql.raw(`'${key}'`)}`;
  const triggerConfig = drizzleSql<unknown>`jsonb_build_object(
    'eventPattern', ${automations.triggerConfig}->>'eventPattern',
    'expression', ${automations.triggerConfig}->>'expression',
    'timezone', ${automations.triggerConfig}->>'timezone',
    'provider', ${automations.triggerConfig}->>'provider',
    'profileSlug', ${automations.triggerConfig}->>'profileSlug',
    'webhookSource', jsonb_build_object(
      'name', ${automations.triggerConfig}->'webhookSource'->>'name'
    ),
    'filters', jsonb_build_object(
      'profileSlug', ${filterKey("profileSlug")},
      'lifecycleProfile', ${filterKey("lifecycleProfile")},
      'to', ${filterKey("to")},
      'toStatus', ${filterKey("toStatus")},
      'status', ${filterKey("status")}
    )
  )`;
  // A stage's name and its gate's kind (a string gate, or a stored
  // `{ kind }`): who does it is `classifyStepRunner`'s, in the fold. Nothing
  // else of a stage is read.
  const stageRows = drizzleSql<unknown>`(
    select coalesce(jsonb_agg(jsonb_build_object(
      'name', stage->>'name',
      'gate', case jsonb_typeof(stage->'gate')
        when 'string' then stage->>'gate'
        when 'object' then stage->'gate'->>'kind'
        else null end
    ) order by ord), '[]'::jsonb)
    from jsonb_array_elements(
      case when jsonb_typeof(${playbooks.stages}) = 'array'
        then ${playbooks.stages} else '[]'::jsonb end
    ) with ordinality as s(stage, ord)
    where jsonb_typeof(stage) = 'object'
  )`;
  // Inside a space: only the automations it USES (`reactionUsedIn`, the one
  // rule, `filterUsedInSpace`). A lean read of the candidates (its own and the
  // pod-level ones the viewer reads) applies the rule; the projection below
  // then reads only the chosen ids. Outside any space: every automation.
  const usedAutomationIds: Promise<string[] | null> = workspaceId
    ? (async () => {
        const read = await db
          .select({
            id: automations.id,
            workspaceId: automations.workspaceId,
            status: automations.status,
            triggerType: automations.triggerType,
            ...reactionRuleTriggerSql(),
          })
          .from(automations)
          .where(
            and(
              access.predicate(automations),
              spaceAutomationCandidatesWhere(workspaceId)
            )
          )
          .orderBy(desc(automations.updatedAt), asc(automations.id))
          .limit(SPACE_AUTOMATION_SCAN_CAP + 1);
        const { used } = await filterUsedInSpace(
          {
            userId,
            agentUserId: ctx.agentUserId ?? null,
            isHubProtocol: ctx.isHubProtocol,
          },
          workspaceId,
          read.slice(0, SPACE_AUTOMATION_SCAN_CAP)
        );
        return used.slice(0, ENGINE_MAP_MAX_PER_TYPE + 1).map((a) => a.id);
      })()
    : Promise.resolve(null);
  const [playbookRows, automationRows] = await Promise.all([
    db
      .select({
        id: playbooks.id,
        name: playbooks.name,
        status: playbooks.status,
        workspaceId: playbooks.workspaceId,
        stages: stageRows,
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
    usedAutomationIds.then(async (ids) => {
      if (ids !== null && ids.length === 0) return [];
      return db
        .select({
          id: automations.id,
          name: automations.name,
          status: automations.status,
          workspaceId: automations.workspaceId,
          steps: flowSteps,
          triggerType: automations.triggerType,
          triggerConfig,
          triggerLabel,
          runCount: automations.runCount,
          failureCount: automations.failureCount,
          lastRunAt: automations.lastRunAt,
        })
        .from(automations)
        .where(
          and(
            access.predicate(automations),
            ids ? inArray(automations.id, ids) : undefined
          )
        )
        .orderBy(desc(automations.updatedAt), asc(automations.id))
        .limit(ENGINE_MAP_MAX_PER_TYPE + 1);
    }),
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
    space: workspaceId,
  });
}

/** Where the whole graph reads: the host's space, a project, or both (a filter). */
export interface GraphSkeletonLens {
  /** The host's space; null = the viewer's whole floor. */
  workspaceId: string | null;
  /** Only what is filed in this project (a project lens, or a filter in the space). */
  projectId?: string | null;
  /**
   * Only things and relations homed in these spaces: a project lens read by
   * a caller whose key is bound to a space or granted some (the project's
   * spaces that caller reads, `callerProjectSpaces`), so the read is never
   * wider than the caller's single-space read could be. Pod-wide rows are
   * then left out, as a space's lens leaves them out.
   */
  inSpaces?: readonly string[];
  /**
   * The read comes from the Entities page's own placed whole-graph cell
   * (`isWholeGraphCellKey` on a `cell` surface, judged by the door). Only
   * then may a pod admin read pod-wide; a cell under review, a cell
   * version, a draft, a page or any other cell reads the person's floor.
   */
  placedWholeGraph?: boolean;
}

/**
 * `graph.skeleton` (frame contract 20, decision 2329f2e0): every thing the
 * viewer reads in the lens and the relations between two of them, packed in
 * columns by `graphSkeletonAnswer`. Two lean reads, together, no JSONB:
 *
 *   - the things: id, kind, title cut in SQL, under the System Map's floor
 *     (`entityLensWhere`, the same resolver `getSystemMapOverview` reads
 *     with: role-as-lens, no pod-wide rows in a space) and its listing rule
 *     (`listableEntityWhere`: no probe, no sample unless in the project),
 *     narrowed to the project when one is named; most recently changed
 *     first, one past the ceiling so the fold can say it was cut;
 *   - the relations between two of those things (both ends semi-joined to
 *     the same floor), under the `relations` visibility rule (`scopedDb`
 *     predicate: a space's edges follow membership, a pod-wide edge stays
 *     its author's), in the same lens.
 *
 * A pod admin reading as themself, through the Entities page's own placed
 * whole-graph cell (`placedWholeGraph`), with no space lens, reads with the
 * Entities list's scope (`entities.adminList`): every thing of the pod and
 * the relations between them, the listing rule kept.
 *
 * The fold keeps a relation only when both its ends are things it kept, so
 * a relation to a thing the viewer does not read never crosses. `total`
 * is counted only when the ceiling was reached.
 *
 * `version` is a digest of the answer's content: exact whatever wrote the
 * change (no `updated_at` discipline needed) and whoever's floor moved. A
 * host that passes the current one gets `{ unchanged: true, version }`: the
 * pod still reads, but nothing is sent, parsed or laid out again.
 */
/**
 * Does this read take the Entities list's pod-admin scope? The person is a
 * pod admin (`isPodAdmin`, the check behind `podAdminProcedure`, which
 * `entities.adminList` is built on) and reads as themself: no acting agent,
 * no key bound to a space, no key grant (every API key and AI turn enters
 * one, even a full-access key: `*`). Stricter than the list on purpose: the
 * frame door is reachable by keys.
 */
async function readsAsPodAdmin(ctx: Context, userId: string): Promise<boolean> {
  if (
    ctx.agentUserId ||
    ctx.keyWorkspaceId ||
    getActingAgentUserId() ||
    getRequestGrant() != null
  ) {
    return false;
  }
  return isPodAdmin(userId);
}

export async function readGraphSkeleton(
  ctx: Context,
  lens: GraphSkeletonLens,
  held: string | undefined,
  ceilings: { maxNodes?: number; maxLinks?: number } = {}
): Promise<GraphSkeletonRead> {
  const userId = viewer(ctx);
  // A pod admin's map follows the Entities list (founder, 9 Dec 2026: "Map
  // follows the List"): `entities.adminList` reads every thing of the pod
  // for a pod admin (`podAdminProcedure`: `isPodAdmin`, no floor), so the
  // whole graph does too, pod-wide. Inside a space the floor stays (it
  // already holds the whole space for whoever the door lets read it, and
  // the things that carry a role there). Only for the person themself: an
  // agent, a key bound to a space or granted some keeps the person's floor.
  const asPodAdmin =
    lens.placedWholeGraph === true &&
    !lens.workspaceId &&
    (await readsAsPodAdmin(ctx, userId));
  const maxNodes = ceilings.maxNodes ?? GRAPH_SKELETON_MAX_NODES;
  const maxLinks = ceilings.maxLinks ?? GRAPH_SKELETON_MAX_LINKS;
  const workspaceLens = lens.workspaceId ?? undefined;
  const projectId = lens.projectId ?? undefined;
  const db = await getDb();
  const inSpaces = lens.inSpaces;
  const thingsWhere = and(
    isNull(entities.deletedAt),
    asPodAdmin ? undefined : entityLensWhere(userId, workspaceLens),
    inSpaces ? inArray(entities.workspaceId, [...inSpaces]) : undefined,
    projectId
      ? and(
          projectLensWhere(entities.id, projectId),
          listableEntityWhere({ projectLens: projectId })
        )
      : listableEntityWhere({})
  );
  const thingIds = db
    .select({ id: entities.id })
    .from(entities)
    .where(thingsWhere);
  const relationFloor = asPodAdmin
    ? undefined
    : scopedDb(AccessContext.from(ctx).withLens(workspaceLens)).predicate(
        relations
      );
  const [things, edges] = await Promise.all([
    db
      .select({
        id: entities.id,
        type: entities.type,
        title: drizzleSql<
          string | null
        >`left(${entities.title}, ${GRAPH_SKELETON_TITLE_MAX * 2})`,
      })
      .from(entities)
      .where(thingsWhere)
      .orderBy(desc(entities.updatedAt), asc(entities.id))
      .limit(maxNodes + 1),
    db
      .select({
        sourceEntityId: relations.sourceEntityId,
        targetEntityId: relations.targetEntityId,
        type: relations.type,
      })
      .from(relations)
      .where(
        and(
          eq(relations.sourceKind, "entity"),
          eq(relations.targetKind, "entity"),
          isNotNull(relations.sourceEntityId),
          isNotNull(relations.targetEntityId),
          relationFloor,
          inSpaces ? inArray(relations.workspaceId, [...inSpaces]) : undefined,
          // Only relations between two things of the lens: the read is
          // bounded by the answer's things (a project reads its own links,
          // not every link of the floor), and the ceiling counts them only.
          inArray(relations.sourceEntityId, thingIds),
          inArray(relations.targetEntityId, thingIds)
        )
      )
      .orderBy(desc(relations.createdAt), asc(relations.id))
      .limit(maxLinks + 1),
  ]);
  // Counted only past the ceiling: below it the things read ARE the total.
  const total =
    things.length > maxNodes
      ? ((
          await db
            .select({ count: drizzleSql<number>`count(*)::int` })
            .from(entities)
            .where(thingsWhere)
        )[0]?.count ?? things.length)
      : things.length;
  const body = graphSkeletonAnswer({
    entities: things,
    relations: edges,
    total,
    maxNodes,
    maxLinks,
  });
  const version = createHash("sha256")
    .update(JSON.stringify(body))
    .digest("base64url")
    .slice(0, 22);
  if (held === version) return { unchanged: true, version };
  return { ...body, version };
}

/** Where the Data map's bubbles read (`data.spaces`, frame contract 40). */
export interface DataSpacesLens {
  /** The host's space: that space alone; null = the viewer's whole floor. */
  workspaceId: string | null;
  /** Only what is filed in this project (a project lens). */
  projectId?: string | null;
  /**
   * Only things homed in these spaces, and only these spaces listed: a key
   * granted some spaces, or a project's spaces the caller reads (the door
   * judges them as the caller). Pod-wide things are then left out, as a
   * space's lens leaves them out.
   */
  inSpaces?: readonly string[];
}

/** The most links `data.spaces` reads to count the links between spaces. */
export const DATA_SPACES_MAX_PAIRS = GRAPH_SKELETON_MAX_LINKS;

/**
 * `data.spaces` (frame contract 40, the Data map's bubbles, founder 17 Dec
 * 2026): what the viewer reads BY SPACE and how the things of two spaces
 * link, on the SAME floor as `graph.skeleton` and `data.kinds` (never a pod
 * admin's pod-wide scope: this is a person's map):
 *
 *   - the things: under the System Map's floor (`entityLensWhere`) and its
 *     listing rule (`listableEntityWhere`), narrowed to the project or to
 *     `inSpaces`; COUNTED in SQL by home space and kind (no row read);
 *   - the spaces: every space the viewer reads (`userVisibleWhere`, the
 *     branch of the floor a space's things come through), the empty ones
 *     too, narrowed to `inSpaces` / the lens; named on that floor;
 *   - the links: each relation between two of those things (both ends
 *     semi-joined to the same floor, under the `relations` visibility rule)
 *     and each field that names one of them (`entity_property_index`, the
 *     base property defs, as `data.kinds` reads them pod-wide), as the pair
 *     of their ends' home spaces. Each thing's id and home space is read to
 *     place the ends (`GRAPH_SKELETON_MAX_NODES`, as the whole graph), the
 *     links up to `DATA_SPACES_MAX_PAIRS` (one past a ceiling says the read
 *     was cut); the answer carries counts only, never an id.
 *
 * Every read runs together. The fold (`dataSpacesAnswer`) keeps a link only
 * between two spaces it lists.
 */
export async function readDataSpaces(
  ctx: Context,
  lens: DataSpacesLens
): Promise<DataSpacesAnswer> {
  const userId = viewer(ctx);
  const workspaceLens = lens.workspaceId ?? undefined;
  const projectId = lens.projectId ?? undefined;
  const only = lens.workspaceId ? [lens.workspaceId] : lens.inSpaces;
  const db = await getDb();
  const thingsWhere = and(
    isNull(entities.deletedAt),
    entityLensWhere(userId, workspaceLens),
    only ? inArray(entities.workspaceId, [...only]) : undefined,
    projectId
      ? and(
          projectLensWhere(entities.id, projectId),
          listableEntityWhere({ projectLens: projectId })
        )
      : listableEntityWhere({})
  );
  const thingIds = db
    .select({ id: entities.id })
    .from(entities)
    .where(thingsWhere);
  const relationFloor = scopedDb(
    AccessContext.from(ctx).withLens(workspaceLens)
  ).predicate(relations);
  const count = drizzleSql<number>`count(*)::int`;
  const [counts, spaceRows, homes, relationPairs, fieldPairs] =
    await Promise.all([
      db
        .select({
          workspaceId: entities.workspaceId,
          kind: entities.type,
          count,
        })
        .from(entities)
        .where(thingsWhere)
        .groupBy(entities.workspaceId, entities.type),
      only && only.length === 0
        ? Promise.resolve([])
        : db
            .select({
              id: workspaces.id,
              name: workspaces.name,
              archivedAt: workspaces.archivedAt,
            })
            .from(workspaces)
            .where(
              and(
                userVisibleWhere(workspaces.id, userId),
                only ? inArray(workspaces.id, [...only]) : undefined
              )
            ),
      // Each thing's home space, to place each end of a link (two narrow
      // columns, as `graph.skeleton` reads its things; one past the ceiling
      // says it was cut).
      db
        .select({ id: entities.id, workspaceId: entities.workspaceId })
        .from(entities)
        .where(thingsWhere)
        .limit(GRAPH_SKELETON_MAX_NODES + 1),
      db
        .select({
          source: relations.sourceEntityId,
          target: relations.targetEntityId,
        })
        .from(relations)
        .where(
          and(
            eq(relations.sourceKind, "entity"),
            eq(relations.targetKind, "entity"),
            isNotNull(relations.sourceEntityId),
            isNotNull(relations.targetEntityId),
            relationFloor,
            only ? inArray(relations.workspaceId, [...only]) : undefined,
            inArray(relations.sourceEntityId, thingIds),
            inArray(relations.targetEntityId, thingIds)
          )
        )
        .limit(DATA_SPACES_MAX_PAIRS + 1),
      db
        .select({
          source: entityPropertyIndex.entityId,
          target: entityPropertyIndex.valueEntityId,
        })
        .from(entityPropertyIndex)
        .innerJoin(
          propertyDefs,
          eq(entityPropertyIndex.propertyDefId, propertyDefs.id)
        )
        .where(
          and(
            isNotNull(entityPropertyIndex.valueEntityId),
            // As `data.kinds` reads fields: the base defs, plus the space's
            // own overlay in a space's lens.
            workspaceLens
              ? or(
                  isNull(propertyDefs.workspaceId),
                  eq(propertyDefs.workspaceId, workspaceLens)
                )
              : isNull(propertyDefs.workspaceId),
            inArray(entityPropertyIndex.entityId, thingIds),
            inArray(entityPropertyIndex.valueEntityId, thingIds)
          )
        )
        .limit(DATA_SPACES_MAX_PAIRS + 1),
    ]);
  const home = new Map<string, string | null>();
  for (const h of homes) home.set(h.id, h.workspaceId ?? null);
  const pairs: Array<{ source: string | null; target: string | null }> = [];
  for (const p of [
    ...relationPairs.slice(0, DATA_SPACES_MAX_PAIRS),
    ...fieldPairs.slice(0, DATA_SPACES_MAX_PAIRS),
  ]) {
    if (!p.source || !p.target) continue;
    if (!home.has(p.source) || !home.has(p.target)) continue;
    pairs.push({ source: home.get(p.source)!, target: home.get(p.target)! });
  }
  return dataSpacesAnswer({
    counts: counts.map((c) => ({
      workspaceId: c.workspaceId ?? null,
      kind: c.kind,
      count: Number(c.count),
    })),
    spaces: spaceRows.map((w) => ({
      id: w.id,
      name: w.name,
      archived: w.archivedAt != null,
    })),
    pairs,
    pairsCut:
      homes.length > GRAPH_SKELETON_MAX_NODES ||
      relationPairs.length > DATA_SPACES_MAX_PAIRS ||
      fieldPairs.length > DATA_SPACES_MAX_PAIRS,
  });
}
