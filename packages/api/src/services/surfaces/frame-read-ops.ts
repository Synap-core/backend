/**
 * Each read a frame may ask for (`CELL_BRIDGE_READ_OPS`,
 * `@synap-core/types/cell-bridge`) → the tRPC procedure its hosts map it to
 * today, called SERVER-SIDE with the VIEWER's own context. Every host's frame
 * reads come here (`surfaces.frameRead`, Hub `POST /frame/read`); the
 * desktop's Hub REST twins are thin callers of the same procedures: one read
 * per op, never a second predicate. The pod floors every answer to what this
 * viewer may see; nothing here widens it.
 *
 * The LENS is the door's, never the frame's: `workspaceId` is stamped here
 * (the frame's params never carry it, `pickBridgeParams` dropped it). With no
 * space the read is the viewer's whole floor; a read of ONE space's page with
 * no space is refused (`cellBridgeReadRefusal`).
 *
 * Each router is imported when its op is asked, like `measure-check-read.ts`
 * (which maps four of these ops for a criterion): the door does not load the
 * whole router tree.
 */

import {
  AUTOMATION_FRAME_RECENT_RUNS,
  automationGetAnswer,
  automationRunAnswer,
  automationRunsAnswer,
  automationsListAnswer,
  capabilityGetAnswer,
  playbookGetAnswer,
  sessionGetAnswer,
  capabilitiesListAnswer,
  dataKindsAnswer,
  dataMapAnswer,
  mergeEngineMaps,
  type DataKindsAnswer,
  type EngineMapAnswer,
  type GraphSkeletonRead,
  DATA_MAP_MAX_NODES,
  GRAPH_SKELETON_VERSION_MAX,
  RELATIONS_FROM_PAGE_MAX,
  RELATIONS_MEMBERS_PAGE_MAX,
  relationsFromAnswer,
  ENTITIES_WINDOW_FRAME_MAX_LIMIT,
  EVENTS_WINDOW_MAX_LIMIT,
  TIME_READ_CAPS,
  type EntityAggregateFn,
  entitiesWindowAnswer,
  eventsWindowAnswer,
  CELL_BRIDGE_BATCH_MAX,
  CELL_BRIDGE_PROJECT_FILTER_OPS,
  CHAT_MESSAGES_FRAME_MAX_LIMIT,
  CHAT_MENTIONABLES_DEFAULT_LIMIT,
  CHAT_MENTIONABLES_MAX_LIMIT,
  CHAT_MENTIONABLE_KINDS,
  CHAT_SEARCH_FRAME_MAX_LIMIT,
  CHAT_PROPOSALS_FRAME_MAX_LIMIT,
  CHAT_PROPOSALS_STATUSES,
  CHAT_SLASHABLES_MAX_LIMIT,
  usersMeAnswer,
  CELL_BRIDGE_PROJECT_MAX_SPACES,
  cellBridgeListKeys,
  cellBridgeReadRefusal,
  type CellBridgeBatchAnswer,
  type CellBridgeBatchItem,
  connectionsListAnswer,
  type CellBridgeProjectAnswer,
  type CellBridgeProjectSpaceAnswer,
  cellBridgeViewPage,
  narrowHomeToSpace,
  playbooksListAnswer,
  projectPillarsAnswer,
  commandsListAnswer,
  queryUnderstandAnswer,
  intelligenceCommandsAnswer,
  INTELLIGENCE_COMMANDS_FRAME_MAX,
  askAnswerAnswer,
  entitiesRecentAnswer,
  searchRecordsAnswer,
  COMMAND_BAR_MAX_ROWS,
  COMMANDS_FRAME_MAX,
  SEARCH_RECORDS_COLLECTIONS,
  PALETTE_MAX_LIMIT,
  paletteSearchAnswer,
  paletteRouteAnswer,
  SEND_LINE_TARGET_KINDS,
  spaceHealthAnswer,
  RECENT_OPENED_KINDS,
  RECENT_OPENED_MAX,
  podForecastsAnswer,
  podHealthAnswer,
  surfacesOfAnswer,
  cellInstanceAnswer,
  SESSION_OPEN_ASKS_DEFAULT_LIMIT,
  SESSION_OPEN_ASKS_MAX_LIMIT,
  SESSION_OPEN_ASKS_SCAN_MAX,
  sessionOpenAsksAnswer,
  type SessionOpenAsksAnswer,
  documentThreadsAnswer,
  documentThreadsAuthorIds,
  type DocumentThreadsAnswer,
  type CellBridgeParamValue,
  type CellBridgeReadOp,
} from "@synap-core/types/cell-bridge";
import { LENS_PAGE_READ_CAPS } from "@synap-core/types/lens";
import { isUuid } from "@synap-core/types/property-render";
import { createLogger } from "@synap-core/core";
import { TRPCError } from "@trpc/server";
import type { Context } from "../../types/context.js";
import type { ObjectScope } from "../retrieval/object-scope.js";
import { resolveProfileLifecycle } from "../lifecycle/board-lens.js";
import {
  askWithoutWords,
  leanWithoutWords,
  sessionRowWithoutWords,
  signalsWithoutWords,
} from "./frame-said.js";
import type { AskingCell } from "./frame-run-made.js";

type Params = Record<string, CellBridgeParamValue>;

const logger = createLogger({ module: "frame-read-ops" });

const str = (v: CellBridgeParamValue | undefined): string | undefined =>
  typeof v === "string" ? v : undefined;
/** The skeleton version a host holds (`graph.skeleton`), when it is one. */
const heldVersion = (
  v: CellBridgeParamValue | undefined
): string | undefined =>
  typeof v === "string" &&
  v.length > 0 &&
  v.length <= GRAPH_SKELETON_VERSION_MAX
    ? v
    : undefined;
const bool = (v: CellBridgeParamValue | undefined): boolean | undefined =>
  typeof v === "boolean" ? v : undefined;
/** An integer in [min, max], or undefined (the procedure's own default). */
function int(
  v: CellBridgeParamValue | undefined,
  min: number,
  max: number
): number | undefined {
  if (typeof v !== "number" || !Number.isFinite(v)) return undefined;
  return Math.min(max, Math.max(min, Math.trunc(v)));
}
/** Drops undefined keys, so a procedure's own default applies. */
function defined<T extends Record<string, unknown>>(input: T): T {
  return Object.fromEntries(
    Object.entries(input).filter(([, v]) => v !== undefined)
  ) as T;
}
/** A read the frame asked wrongly is the caller's error: 400, never a 500. */
function badRequest(message: string): TRPCError {
  return new TRPCError({ code: "BAD_REQUEST", message });
}
function required(op: string, name: string, v: string | undefined): string {
  if (!v) throw badRequest(`"${op}" needs ${name}.`);
  return v;
}
/**
 * A narrowing list param (`catalogs`, `collections`, `entityTypes`, frame
 * contract 22): its keys that `allowed` names (every key when it is absent),
 * or undefined when the frame named none of them (the door's own default).
 */
function listOfKnown(
  v: CellBridgeParamValue | undefined,
  allowed?: readonly string[]
): string[] | undefined {
  const keys = cellBridgeListKeys(v) ?? [];
  const known = allowed ? keys.filter((k) => allowed.includes(k)) : keys;
  return known.length > 0 ? known : undefined;
}

/**
 * `find.things`: THE find door (`findForCaller`, what tRPC `knowledge.find`
 * and MCP `synap_find` call: every catalog floored to the caller, an
 * agent's key to its grant; a space the caller cannot read is FORBIDDEN).
 * Unknown catalogs are dropped here (the door's enum would refuse the whole
 * read).
 *
 * `objectScope` (a space or a project lens; founder, 18 Dec 2026: "like
 * when on a space we show only for the space"): the object catalogs draw
 * their candidates FROM it, in their own WHERE (`find-objects.ts`, "THE
 * SCOPE"); the runnables and skills are the door's answer in the lens, as
 * before. None (a pod-wide page, the bar's pod lens): the caller's floor.
 */
async function readFindThings(
  ctx: Context,
  p: Params,
  workspaceId: string | null,
  objectScope: ObjectScope | null
): Promise<unknown> {
  const op = "find.things";
  const { FIND_CATALOGS, findForCaller } =
    await import("../capabilities/find-intent.js");
  const viewer = viewerOf(ctx);
  const catalogs = listOfKnown(p.catalogs, FIND_CATALOGS);
  const found = await findForCaller({
    intent: required(op, "a query", str(p.query)?.trim()),
    workspaceId,
    userId: viewer.userId,
    ...(viewer.agentUserId ? { agentUserId: viewer.agentUserId } : {}),
    ...(catalogs ? { catalogs } : {}),
    limit: int(p.limit, 1, 25),
    ...(objectScope ? { objectScope } : {}),
  });
  if (!found.ok) {
    throw new TRPCError({
      code: "FORBIDDEN",
      message: `No access to workspace ${found.forbidden}`,
    });
  }
  return found.result;
}

/** `typesense.search`'s input from a frame's params, without its lens. */
function searchRecordsParams(op: string, p: Params) {
  const known = listOfKnown(p.collections, SEARCH_RECORDS_COLLECTIONS);
  const collections = known ?? [...SEARCH_RECORDS_COLLECTIONS];
  return {
    query: required(op, "a query", str(p.query)?.trim()),
    collections: collections as never,
    entityTypes: listOfKnown(p.entityTypes),
    // The views a search reads, by type (frame contract 39): the
    // palette's view sub-filter, as the browser asks the same door.
    viewTypes: listOfKnown(p.viewTypes),
    limit: int(p.limit, 1, COMMAND_BAR_MAX_ROWS) ?? 20,
    prefix: bool(p.prefix),
  };
}

/**
 * `knowledge.answer`'s result as `ask.answer` sends it: `degraded[]` goes with
 * it and the bar draws the notice from that, so the prose does not repeat it.
 */
async function barAnswer(
  result: Parameters<typeof askAnswerAnswer>[0] & {
    answer?: string | null;
    degraded?: string[];
  }
) {
  const { withoutDegradedNotice } = await import("../knowledge/synthesize.js");
  return askAnswerAnswer(withoutDegradedNotice(result));
}

/** `knowledge.answer`'s input from a frame's params, without its lens: brief. */
function askAnswerParams(op: string, p: Params) {
  return {
    query: required(op, "a question", str(p.query)?.trim()),
    limit: int(p.limit, 1, 20),
    detail: "brief" as const,
  };
}

/**
 * `chat.listMentionables`' input from a frame's params, without its channel
 * or place. Unknown kinds are dropped (the procedure's enum would refuse the
 * whole read); kinds asked and none known is the frame's error, never
 * "every kind"; a limit past the cap is held to it.
 */
function mentionablesParams(op: string, p: Params) {
  const kinds = listOfKnown(p.kinds, CHAT_MENTIONABLE_KINDS);
  if (p.kinds !== undefined && !kinds)
    throw badRequest(
      `"${op}" knows no kind of these (${CHAT_MENTIONABLE_KINDS.join(", ")}).`
    );
  return defined({
    query: str(p.query),
    kinds: kinds as Array<(typeof CHAT_MENTIONABLE_KINDS)[number]> | undefined,
    limit:
      int(p.limit, 1, CHAT_MENTIONABLES_MAX_LIMIT) ??
      CHAT_MENTIONABLES_DEFAULT_LIMIT,
  });
}

/** The viewer a service read is called as (a door's caller always has one). */
function viewerOf(ctx: Context): {
  userId: string;
  agentUserId: string | null;
  isHubProtocol?: boolean;
} {
  if (!ctx.userId) {
    throw new TRPCError({ code: "UNAUTHORIZED", message: "No viewer." });
  }
  return {
    userId: ctx.userId,
    agentUserId: ctx.agentUserId ?? null,
    isHubProtocol: ctx.isHubProtocol,
  };
}

/** An ISO instant param, or none; a value that is not one is the frame's error. */
function isoInstant(
  op: string,
  name: string,
  v: CellBridgeParamValue | undefined
): Date | undefined {
  if (v === undefined) return undefined;
  const at = typeof v === "string" ? new Date(v) : null;
  if (!at || Number.isNaN(at.getTime())) {
    throw badRequest(`"${op}" ${name} is not an ISO instant.`);
  }
  return at;
}

/**
 * A frame's `statuses` list as the view-filter grammar's status filter (ONE
 * mapping: `entities.count` ANDs it into its list's WHERE, `views.execute`
 * ANDs it onto the saved view's own filters as a `narrow`).
 */
function statusesFilter(p: Params) {
  const statuses = listOfKnown(p.statuses);
  return statuses
    ? [{ field: "status", operator: "in" as const, value: statuses }]
    : [];
}

/** `views.execute`'s `narrow` from a frame's `search` and `statuses`. */
function viewNarrowOf(p: Params) {
  const search = str(p.search);
  const filters = statusesFilter(p);
  if (search === undefined && filters.length === 0) return undefined;
  return defined({
    search,
    filters: filters.length > 0 ? filters : undefined,
  });
}

/** `entities.count`'s input from a frame's params, without its lens. */
function entitiesCountParams(op: string, p: Params) {
  const categories = listOfKnown(p.statusCategories);
  const filters = [
    ...statusesFilter(p),
    ...(categories
      ? [
          {
            field: "statusCategory",
            operator: "in" as const,
            value: categories,
          },
        ]
      : []),
  ];
  return {
    profileSlug: str(p.profileSlug),
    facetSlug: str(p.facetSlug),
    includeDescendants: bool(p.includeDescendants),
    createdAfter: isoInstant(op, "createdAfter", p.createdAfter),
    filters: filters.length > 0 ? filters : undefined,
  };
}

/** `entities.aggregate`'s input from a frame's params, without its lens. */
function entitiesAggregateParams(op: string, p: Params) {
  return {
    profileSlug: required(op, "a profileSlug", str(p.profileSlug)),
    // `count` reads no number field; the procedure asks for one otherwise.
    field:
      str(p.fn) === "count"
        ? str(p.field)
        : required(op, "a field", str(p.field)),
    // The procedure validates it (`ENTITY_AGGREGATE_FNS`).
    fn: required(op, "a fn", str(p.fn)) as EntityAggregateFn,
    statuses: listOfKnown(p.statuses),
    dateField: str(p.dateField),
    windowDays: int(p.windowDays, 1, TIME_READ_CAPS.dated.narrowedDays),
    trackId: str(p.trackId),
  };
}

/**
 * `entities.aggregate` under a project LENS (`CELL_BRIDGE_PROJECT_MERGED_OPS`):
 * one number over what is filed in the project, over the caller's whole
 * floor, read ONCE (a sum of per-space means is no mean).
 */
export async function readProjectEntitiesAggregate(
  viewerCtx: Context,
  projectId: string,
  p: Params,
  inSpaces?: readonly string[]
): Promise<unknown> {
  const { aggregateEntities } = await import("../../routers/entities/read.js");
  const viewer = viewerOf(viewerCtx);
  return aggregateEntities(
    defined({ ...entitiesAggregateParams("entities.aggregate", p), projectId }),
    {
      userId: viewer.userId,
      agentUserId: viewer.agentUserId,
      workspaceId: null,
    },
    { inSpaces }
  );
}

/**
 * `entities.count` under a project LENS (`CELL_BRIDGE_PROJECT_MERGED_OPS`):
 * what is filed in the project, over the caller's whole floor, counted ONCE.
 * A sum of per-space counts would count a pod-wide thing once per space.
 */
export async function readProjectEntitiesCount(
  viewerCtx: Context,
  projectId: string,
  p: Params,
  inSpaces?: readonly string[]
): Promise<unknown> {
  const { countEntities, entityListCountInput } =
    await import("../../routers/entities/read.js");
  // Parsed as the procedure's input is, so its defaults are filled in.
  return countEntities(
    entityListCountInput.parse(
      defined({ ...entitiesCountParams("entities.count", p), projectId })
    ),
    { userId: viewerOf(viewerCtx).userId, workspaceId: null },
    inSpaces
  );
}

/**
 * A time read's window (frame contract 33): `from` and `to` are required ISO
 * instants. Their span is the procedure's to judge (`timeWindowProblem`).
 */
function windowParams(op: string, p: Params): { from: Date; to: Date } {
  const from = isoInstant(op, "from", p.from);
  const to = isoInstant(op, "to", p.to);
  if (!from || !to) throw badRequest(`"${op}" needs from and to.`);
  return { from, to };
}

/** `entities.window`'s input from a frame's params, without its lens. */
function entitiesWindowParams(op: string, p: Params) {
  return {
    ...windowParams(op, p),
    statusCategory: listOfKnown(p.statusCategories) as never,
    timeZone: str(p.timeZone),
    limit:
      int(p.limit, 1, ENTITIES_WINDOW_FRAME_MAX_LIMIT) ??
      ENTITIES_WINDOW_FRAME_MAX_LIMIT,
    // A frame gets identity, status and the dates, never the properties.
    detail: "lean" as const,
  };
}

/**
 * `entities.window` under a project LENS (`CELL_BRIDGE_PROJECT_MERGED_OPS`):
 * what is dated in the project, over the caller's whole floor, read ONCE.
 */
export async function readProjectEntitiesWindow(
  viewerCtx: Context,
  projectId: string,
  p: Params,
  inSpaces?: readonly string[]
): Promise<unknown> {
  const { readEntitiesWindow } =
    await import("../../routers/entities/window.js");
  return entitiesWindowAnswer(
    await readEntitiesWindow(
      defined({ ...entitiesWindowParams("entities.window", p), projectId }),
      { userId: viewerOf(viewerCtx).userId },
      inSpaces
    )
  );
}

/** `work.graph`'s `trackId`: one goal's id, or none; anything else is the frame's error. */
function goalParam(op: string, p: Params): string | undefined {
  const raw = p.trackId;
  if (raw === undefined) return undefined;
  if (typeof raw !== "string" || !isUuid(raw)) {
    throw badRequest(`"${op}" trackId is not a goal's id.`);
  }
  return raw;
}

/**
 * The keys of a batch read (frame contract 8): the list param `list`
 * (`profileSlugs`, `playbookIds`), or null when the frame asked for one key
 * with `single`. Both at once, or a list that holds no key or more than
 * `CELL_BRIDGE_BATCH_MAX`, is the frame's error.
 */
function batchKeys(
  op: string,
  p: Params,
  list: string,
  single: string
): string[] | null {
  const raw = str(p[list]);
  if (raw === undefined) return null;
  if (str(p[single]) !== undefined) {
    throw badRequest(`"${op}" takes ${single} or ${list}, not both.`);
  }
  const keys = cellBridgeListKeys(raw);
  if (!keys) {
    throw badRequest(
      `"${op}" ${list} holds 1 to ${CELL_BRIDGE_BATCH_MAX} keys.`
    );
  }
  return keys;
}

/** How many keys of one batch read run at once (in one space). */
export const FRAME_BATCH_CONCURRENCY = 4;

/**
 * Run one read per key, at most `FRAME_BATCH_CONCURRENCY` at once, and answer
 * a `CellBridgeBatchAnswer` in the order asked: each key its own outcome.
 * A key whose object is not there (or not the caller's to read) is
 * `not_found`; a key whose read failed is `unavailable` with its code and
 * reason, and the other keys still answer. Never thrown, never folded into
 * an empty answer. `run` reads one key; a parameter, so it is tested alone.
 */
export async function runFrameBatch(
  keys: readonly string[],
  run: (key: string) => Promise<unknown>
): Promise<CellBridgeBatchAnswer> {
  const items: CellBridgeBatchItem[] = new Array(keys.length);
  let next = 0;
  const worker = async () => {
    while (next < keys.length) {
      const i = next++;
      const key = keys[i]!;
      try {
        items[i] = { key, status: "ok", answer: await run(key) };
      } catch (err) {
        items[i] =
          err instanceof TRPCError && err.code === "NOT_FOUND"
            ? { key, status: "not_found" }
            : {
                key,
                status: "unavailable",
                code:
                  err instanceof TRPCError ? err.code : "INTERNAL_SERVER_ERROR",
                error: spaceErrorText(err),
              };
      }
    }
  };
  await Promise.all(
    Array.from(
      { length: Math.min(FRAME_BATCH_CONCURRENCY, keys.length) },
      worker
    )
  );
  return { items };
}

/**
 * The process a session's run follows (`sessions.get`, frame contract 43):
 * its playbook and its stages, as a person reads them. The session's OWN
 * stages first (`focus_sessions.stages`: seeded from the playbook at
 * instantiate, authorable after, the column the pod shows a session's phases
 * from, as the MCP lean header does); a session that declares none (every row
 * older than 0270, never backfilled) falls back to the pod's ONE reader of a
 * run's process (`loadSessionProcess`: the run's frozen `definitionSnapshot`
 * first, the live playbook second). Either way a run is drawn with the steps
 * it started with, never with a later edit of its playbook. Read only for a
 * session the caller has already been shown (its floor is the caller's): one
 * named-column read of the session row, then the process only when needed.
 * `stages: []` when it follows none.
 */
async function readSessionProcess(
  sessionId: string
): Promise<{ playbookId: string | null; stages: unknown }> {
  const { getDb, focusSessions, eq } = await import("@synap/database");
  const database = await getDb();
  const [row] = await database
    .select({
      playbookId: focusSessions.playbookId,
      stages: focusSessions.stages,
    })
    .from(focusSessions)
    .where(eq(focusSessions.id, sessionId))
    .limit(1);
  const playbookId = row?.playbookId ?? null;
  const own: unknown = row?.stages;
  if (Array.isArray(own) && own.length > 0) return { playbookId, stages: own };
  const { loadSessionProcess } =
    await import("@synap/jobs/utils/session-process.js");
  const process = await loadSessionProcess({ sessionId, playbookId });
  return { playbookId, stages: process?.stages ?? [] };
}

/** The most step rows read per recent run (`readRecentAutomationRuns`). */
const AUTOMATION_FRAME_STEPS_PER_RUN = 400;

/**
 * The last `AUTOMATION_FRAME_RECENT_RUNS` runs of an automation the caller
 * has already been shown (its floor is the caller's), newest first, each with
 * its step statuses: ONE bounded read of runs (named columns, never the
 * payload or the snapshot) and ONE `IN (...)` read of their steps (node id
 * and status only, never a step's inputs or output). Constant limits: the
 * runs, and their steps (`AUTOMATION_FRAME_STEPS_PER_RUN` each, a looping
 * flow's runaway run never reads unbounded).
 */
async function readRecentAutomationRuns(
  automationId: string
): Promise<Array<{ run: unknown; steps: unknown }>> {
  const { getDb, automationRuns, automationStepRuns, eq, desc, inArray } =
    await import("@synap/database");
  const database = await getDb();
  const runs = await database
    .select({
      id: automationRuns.id,
      status: automationRuns.status,
      startedAt: automationRuns.startedAt,
      completedAt: automationRuns.completedAt,
      subjectEntityId: automationRuns.subjectEntityId,
      triggeredBy: automationRuns.triggeredBy,
      stopReason: automationRuns.stopReason,
      errorMessage: automationRuns.errorMessage,
      stepsCompleted: automationRuns.stepsCompleted,
      stepsFailed: automationRuns.stepsFailed,
    })
    .from(automationRuns)
    .where(eq(automationRuns.automationId, automationId))
    .orderBy(desc(automationRuns.startedAt))
    .limit(AUTOMATION_FRAME_RECENT_RUNS);
  if (runs.length === 0) return [];
  const steps = await database
    .select({
      runId: automationStepRuns.runId,
      nodeId: automationStepRuns.nodeId,
      status: automationStepRuns.status,
    })
    .from(automationStepRuns)
    .where(
      inArray(
        automationStepRuns.runId,
        runs.map((r) => r.id)
      )
    )
    .limit(AUTOMATION_FRAME_RECENT_RUNS * AUTOMATION_FRAME_STEPS_PER_RUN);
  const { listedError } = await import("../runs/run-content.js");
  return runs.map((run) => ({
    run: { ...run, errorMessage: listedError(run.errorMessage) },
    steps: steps.filter((s) => s.runId === run.id),
  }));
}

/**
 * Run `op` as the viewer in `ctx`, in the space `workspaceId` (null: no
 * space). A refusal or a failed read THROWS: the frame gets an error, never
 * an empty answer.
 *
 * `projectFilter` (frame contract 18): "this space, only what is filed in
 * this project", already judged by the door (the caller sees the project and
 * it is homed in or used by the space). It needs a space; an op that
 * `CELL_BRIDGE_PROJECT_FILTER_OPS` says `filters` narrows to the INTERSECTION
 * of the space and the project; `unaffected` ignores it; `refused` throws.
 */
export async function runFrameReadOp(
  viewerCtx: Context,
  op: CellBridgeReadOp,
  p: Params,
  workspaceId: string | null,
  projectFilter?: string | null,
  surface?: {
    placedWholeGraph?: boolean;
    /**
     * `data.spaces` with no space (frame contract 40): the spaces a key
     * granted some reads, judged by the door as the caller; absent = the
     * person's whole floor.
     */
    inSpaces?: readonly string[];
    /** The reader is the command bar: `palette.search` names every space. */
    commandBar?: boolean;
    /**
     * The document the frame is drawn for (frame contract 68), as the door
     * took it from the surface (`frameSurfaceDocumentId`), never a param.
     */
    documentId?: string;
    /**
     * The surface is Synap's own (rule 14 of the door): it gets what was said too.
     * Absent = it does not (`frame-said.ts`).
     */
    synapOwn?: boolean;
    /** The stored cell the frame draws (`run.made` asks whose page it is). */
    cell?: AskingCell;
  }
): Promise<unknown> {
  const words = surface?.synapOwn === true;
  if (projectFilter) {
    if (!workspaceId) {
      throw badRequest(`"${op}": a project filter needs a space.`);
    }
    if (CELL_BRIDGE_PROJECT_FILTER_OPS[op] === "refused") {
      throw badRequest(`Project filter not supported for "${op}".`);
    }
  }
  /** The project the op narrows to (only an op that `filters`), else none. */
  const narrowTo =
    projectFilter && CELL_BRIDGE_PROJECT_FILTER_OPS[op] === "filters"
      ? projectFilter
      : undefined;
  // The space the procedures that read it from the context see (the console
  // sends it as a header per call): the door's lens, nothing else. A role
  // derived for another space does not follow the lens: cleared, so a
  // workspace procedure derives it again for this one.
  const ctx = {
    ...viewerCtx,
    workspaceId,
    workspaceRole:
      workspaceId === (viewerCtx.workspaceId ?? null)
        ? viewerCtx.workspaceRole
        : undefined,
  } as Context;
  const ws = workspaceId ?? undefined;
  switch (op) {
    case "entities.list": {
      const { entitiesRouter } = await import("../../routers/entities.js");
      return entitiesRouter.createCaller(ctx).list(
        defined({
          profileSlug: str(p.profileSlug),
          facetSlug: str(p.facetSlug),
          includeDescendants: bool(p.includeDescendants),
          limit: int(p.limit, 1, 100) ?? 50,
          offset: int(p.offset, 0, 100_000) ?? 0,
          workspaceId: ws,
          // Space x project: without `projectWithinWorkspace` the procedure
          // replaces the space with the caller's whole floor (the project
          // across every space). It MUST stay on with a project filter.
          ...(narrowTo
            ? { projectId: narrowTo, projectWithinWorkspace: true }
            : {}),
        })
      );
    }
    case "entities.count": {
      // THE count door (`entities.count`, Hub `GET /entities/counts`): the
      // list's own WHERE, counted, so a card's number is the number of
      // things the list pages through, never the length of one capped page.
      const { entitiesRouter } = await import("../../routers/entities.js");
      return entitiesRouter.createCaller(ctx).count(
        defined({
          ...entitiesCountParams(op, p),
          workspaceId: ws,
          // As `entities.list`: the project narrows THIS space.
          ...(narrowTo
            ? { projectId: narrowTo, projectWithinWorkspace: true }
            : {}),
        })
      );
    }
    case "entities.aggregate": {
      // One number under the count door's WHERE (frame contract 65).
      const { entitiesRouter } = await import("../../routers/entities.js");
      return entitiesRouter.createCaller(ctx).aggregate(
        defined({
          ...entitiesAggregateParams(op, p),
          workspaceId: ws,
          // As `entities.count`: the project narrows THIS space.
          ...(narrowTo
            ? { projectId: narrowTo, projectWithinWorkspace: true }
            : {}),
        })
      );
    }
    case "entities.get": {
      const { entitiesRouter } = await import("../../routers/entities.js");
      const caller = entitiesRouter.createCaller(ctx);
      const one = (id: string) => caller.get({ id });
      const keys = batchKeys(op, p, "ids", "id");
      return keys
        ? runFrameBatch(keys, one)
        : one(required(op, "an id", str(p.id)));
    }
    case "views.list": {
      const { viewsRouter } = await import("../../routers/views.js");
      return viewsRouter.createCaller(ctx).list(
        defined({
          // The procedure validates it.
          type: str(p.type) as never,
          profileSlug: str(p.profileSlug),
          limit: int(p.limit, 1, 100) ?? 50,
          offset: int(p.offset, 0, 100_000) ?? 0,
          workspaceId: ws,
        })
      );
    }
    case "profiles.list": {
      const { profilesRouter } = await import("../../routers/profiles.js");
      return profilesRouter
        .createCaller(ctx)
        .list(defined({ creatableOnly: bool(p.creatableOnly) }));
    }
    case "lifecycle.board": {
      const { lifecycleRouter } = await import("../../routers/lifecycle.js");
      const days = int(p.windowDays, 1, TIME_READ_CAPS.dated.narrowedDays);
      const boardSlug = required(op, "a profileSlug", str(p.profileSlug));
      if (narrowTo) {
        // A KIND's board reads the intersection of the explicit space and the
        // project (`kindVisibilityConditions`); a ROLE's board drops the space
        // lens under a project (`roleVisibilityConditions`: the project across
        // spaces), so it is refused, never answered wider.
        const resolved = await resolveProfileLifecycle(boardSlug, ws);
        if (resolved.profileKind === "role") {
          throw badRequest(
            `Project filter not supported for "${op}" of a role ("${boardSlug}").`
          );
        }
      }
      return lifecycleRouter.createCaller(ctx).board(
        defined({
          profileSlug: boardSlug,
          projectId: narrowTo,
          trackId: str(p.trackId),
          window: days ? { days } : undefined,
          firstN: int(p.firstN, 0, 50),
          column: str(p.column),
          cursor: str(p.cursor),
          limit: int(p.limit, 1, 100),
          workedBy: bool(p.workedBy),
          search: str(p.search),
          workspaceId: ws,
        })
      );
    }
    case "flow.of": {
      const { flowRouter } = await import("../../routers/flow.js");
      const caller = flowRouter.createCaller(ctx);
      const days = int(p.windowDays, 1, TIME_READ_CAPS.dated.narrowedDays);
      const one = (profileSlug: string) =>
        caller.of(
          defined({
            profileSlug,
            trackId: str(p.trackId),
            window: days ? { days } : undefined,
            firstN: int(p.firstN, 0, 50),
            properties: bool(p.properties),
            workspaceId: ws,
          })
        );
      const keys = batchKeys(op, p, "profileSlugs", "profileSlug");
      return keys
        ? runFrameBatch(keys, one)
        : one(required(op, "a profileSlug", str(p.profileSlug)));
    }
    case "lifecycle.throughput": {
      const { lifecycleRouter } = await import("../../routers/lifecycle.js");
      const bucket = str(p.bucket);
      const count = int(p.count, 1, 366);
      return lifecycleRouter.createCaller(ctx).throughput(
        defined({
          profileSlug: required(op, "a profileSlug", str(p.profileSlug)),
          trackId: str(p.trackId),
          period:
            bucket || count
              ? {
                  // The procedure validates it (day | week | month).
                  bucket: (bucket ?? "week") as "day" | "week" | "month",
                  count: count ?? 12,
                }
              : undefined,
          workspaceId: ws,
        })
      );
    }
    case "attention.needsYou": {
      const { signalsRouter } = await import("../../routers/signals.js");
      const caller = signalsRouter.createCaller(ctx);
      const one = async (profileSlug: string) => {
        const read = await caller.list(
          defined({
            lens: "needs-you" as const,
            profileSlug,
            trackId: str(p.trackId),
            limit: int(p.limit, 1, 100),
            workspaceId: ws,
          }) as never
        );
        return words ? read : signalsWithoutWords(read);
      };
      const keys = batchKeys(op, p, "profileSlugs", "profileSlug");
      return keys
        ? runFrameBatch(keys, one)
        : one(required(op, "a profileSlug", str(p.profileSlug)));
    }
    case "attention.count": {
      const { signalsRouter } = await import("../../routers/signals.js");
      return signalsRouter.createCaller(ctx).count(
        defined({
          profileSlug: required(op, "a profileSlug", str(p.profileSlug)),
          trackId: str(p.trackId),
          workspaceId: ws,
        })
      );
    }
    case "sessions.list": {
      const { focusSessionsRouter } =
        await import("../../routers/focus-sessions.js");
      const profileSlug = str(p.profileSlug);
      const entityId = str(p.entityId);
      const rows = await focusSessionsRouter.createCaller(ctx).list(
        defined({
          subject: profileSlug
            ? { profileSlug }
            : entityId
              ? { entityIds: [entityId] }
              : undefined,
          // The procedure validates both.
          status: str(p.status),
          kind: str(p.kind) ?? "work",
          limit: int(p.limit, 1, 50) ?? 20,
          workspaceId: ws,
        }) as never
      );
      return words ? rows : rows.map(sessionRowWithoutWords);
    }
    case "lifecycle.home": {
      const { lifecycleRouter } = await import("../../routers/lifecycle.js");
      // Lists every space the viewer sees: narrowed to the frame's own.
      return narrowHomeToSpace(
        await lifecycleRouter.createCaller(ctx).home({}),
        workspaceId
      );
    }
    case "lifecycle.moving": {
      const { lifecycleRouter } = await import("../../routers/lifecycle.js");
      return lifecycleRouter
        .createCaller(ctx)
        .moving(
          defined({ limit: int(p.limit, 1, 100) ?? 30, workspaceId: ws })
        );
    }
    case "lens.page": {
      // One space's own page: refused with no space to stamp.
      const refusal = cellBridgeReadRefusal(op, { workspaceId });
      if (refusal || !ws) throw badRequest(refusal ?? `"${op}" needs a space.`);
      const { signalsRouter } = await import("../../routers/signals.js");
      const page = await signalsRouter.createCaller(ctx).list(
        defined({
          lens: "page" as const,
          workspaceId: ws,
          caps: { ...LENS_PAGE_READ_CAPS },
          since: str(p.since),
        }) as never
      );
      return words ? page : signalsWithoutWords(page);
    }
    case "documents.get": {
      const { documentsRouter } = await import("../../routers/documents.js");
      // `owner` and `canShare` are the host's header facts, never a frame's:
      // a published page keeps its reads in a public snapshot, where the
      // owning entity's kind and the publisher's share right would outlive
      // the reader's floor.
      const {
        owner: _owner,
        canShare: _canShare,
        ...read
      } = await documentsRouter.createCaller(ctx).get({
        documentId: required(op, "a documentId", str(p.documentId)),
        format: str(p.format) === "readable" ? "readable" : "raw",
      });
      return read;
    }
    // The picture of an HTML page (frame contract 67): the procedure's own
    // floor, `documents.get`'s; a refused document answers as it does there.
    case "documents.picture": {
      const { documentsRouter } = await import("../../routers/documents.js");
      return documentsRouter.createCaller(ctx).picture({
        documentId: required(op, "a documentId", str(p.documentId)),
        theme: str(p.theme) === "light" ? "light" : "dark",
      });
    }
    // The comment threads of the document the frame is drawn for (frame
    // contract 68): the SURFACE's document, never a param (a frame does not
    // read another object's comments); a surface with none is refused.
    case "comments.threads": {
      if (!surface?.documentId) {
        throw badRequest(
          `"${op}" reads the comments of the document this frame is drawn for, and this frame is drawn for none.`
        );
      }
      return readDocumentThreads(
        ctx,
        surface.documentId,
        str(p.state) === "resolved" ? "resolved" : "open"
      );
    }
    // One image of a document (frame contract 75): the procedure judges the
    // image as the viewer, and fetches another site's only for a person.
    case "documents.image": {
      const documentId = str(p.documentId);
      if (documentId && !isUuid(documentId))
        throw badRequest(`"${op}" documentId is not a document's id.`);
      const { documentsRouter } = await import("../../routers/documents.js");
      return documentsRouter.createCaller(ctx).image({
        src: required(op, "an image address (src)", str(p.src)),
        ...(documentId ? { documentId } : {}),
        ...(p.load === true ? { load: true } : {}),
      });
    }
    // One object by its id: the procedure its own page reads, unlensed (the
    // pod floors it to the viewer).
    // The lean read, and the process its run follows (frame contract 43,
    // `sessionGetAnswer`): the floor first (`getLean` finds nothing the
    // viewer may not see), only then the process, by the id that floor
    // proved. A failed process read is `unavailable`, never an empty one.
    case "sessions.get": {
      const { focusSessionsRouter } =
        await import("../../routers/focus-sessions.js");
      const id = required(op, "an id", str(p.id));
      const lean = await focusSessionsRouter.createCaller(ctx).getLean({ id });
      return sessionGetAnswer(
        words ? lean : leanWithoutWords(lean),
        await readSessionProcess(id).catch((err: unknown) => {
          logger.warn(
            { err, sessionId: id },
            "sessions.get: the run's process could not be read"
          );
          return null;
        })
      );
    }
    // What a run made (frame contract 81), for its playbook's own page only.
    case "run.made": {
      const id = required(op, "an id", str(p.id));
      if (!isUuid(id)) throw badRequest(`"${op}" id is not a run's id.`);
      const { readRunMade } = await import("./frame-run-made.js");
      return readRunMade(viewerCtx, id, surface?.cell);
    }
    // One question of one session (frame contract 23): the read an ask card
    // draws from, on the viewer's floor; no slot is the procedure's
    // NOT_FOUND, never an empty question.
    case "sessions.ask": {
      const { focusSessionsRouter } =
        await import("../../routers/focus-sessions.js");
      const ask = await focusSessionsRouter.createCaller(ctx).askSlot({
        id: required(op, "an id", str(p.id)),
        slot: required(op, "a slot", str(p.slot)),
      });
      return words ? ask : askWithoutWords(ask);
    }
    // The questions waiting on the viewer (frame contract 63): the owed read
    // in the door's space, narrowed to the project under a filter (the space
    // AND the project, their intersection). A project LENS reads it once over
    // the project instead (`readProjectOpenAsks`).
    case "sessions.openAsks": {
      return readOpenAsks(
        ctx,
        p,
        defined({ workspaceId: ws, projectId: narrowTo })
      );
    }
    // One request (frame contract 36): the read a proposal card draws from,
    // the viewer's own `proposals.get` projected lean; a request the viewer
    // may not see is NOT_FOUND, never told apart from one that is not there.
    case "proposals.get": {
      const id = required(op, "an id", str(p.id));
      if (!isUuid(id)) throw badRequest(`"${op}" id is not a request's id.`);
      const { readProposalCard } = await import("../proposals/card-read.js");
      return readProposalCard(ctx, id);
    }
    case "playbook.process": {
      // By id, whatever the lens: the process reads the playbook on the
      // caller's floor and each part in the playbook's OWN space.
      const { playbooksRouter } = await import("../../routers/playbooks.js");
      const caller = playbooksRouter.createCaller(ctx);
      const one = (playbookId: string) => caller.process({ playbookId });
      const keys = batchKeys(op, p, "playbookIds", "playbookId");
      return keys
        ? runFrameBatch(keys, one)
        : one(required(op, "a playbookId", str(p.playbookId)));
    }
    case "playbook.scorecard": {
      const { playbooksRouter } = await import("../../routers/playbooks.js");
      return playbooksRouter.createCaller(ctx).scorecard({
        playbookId: required(op, "a playbookId", str(p.playbookId)),
      });
    }
    case "project.pillars": {
      const { projectsRouter } = await import("../../routers/projects.js");
      return projectPillarsAnswer(
        await projectsRouter.createCaller(ctx).get({
          id: required(op, "an id", str(p.id)),
          include: ["pillars"],
        })
      );
    }
    case "views.get": {
      const { viewsRouter } = await import("../../routers/views.js");
      return viewsRouter
        .createCaller(ctx)
        .get({ id: required(op, "an id", str(p.id)) });
    }
    case "views.execute": {
      const { viewsRouter } = await import("../../routers/views.js");
      // One page of the STORED query (`cellBridgeViewPage`, the one parser
      // every host uses); absent, the view's own stored pair.
      // Lean: a frame's tile draws the rows, never the relations between
      // them (`includeRelations: false`, report 1eb818d9 #13).
      return viewsRouter.createCaller(ctx).execute({
        id: required(op, "an id", str(p.id)),
        ...cellBridgeViewPage(p),
        includeRelations: false,
        // The host's search and stage filter NARROW the saved view (frame
        // contract 54): the pod ANDs them onto its stored filters, inside
        // the same access scope; the stored filters are never replaced.
        narrow: viewNarrowOf(p),
      });
    }
    case "profiles.get": {
      const { profilesRouter } = await import("../../routers/profiles.js");
      return profilesRouter.createCaller(ctx).get(
        defined({
          identifier: required(op, "an identifier", str(p.identifier)),
          fill: bool(p.fill),
        })
      );
    }
    case "propertyDefs.list": {
      // Fields are read in a space (the procedure needs one): a frame in no
      // space gets the pod's refusal as its error.
      const { propertyDefsRouter } =
        await import("../../routers/property-defs.js");
      const profileId = str(p.profileId);
      return propertyDefsRouter
        .createCaller(ctx)
        .list(profileId ? { profileIds: [profileId] } : undefined);
    }
    case "lifecycle.get": {
      const { lifecycleRouter } = await import("../../routers/lifecycle.js");
      return lifecycleRouter.createCaller(ctx).get({
        profileSlug: required(op, "a profileSlug", str(p.profileSlug)),
        workspaceId,
      });
    }
    case "graph.of": {
      // An entity's graph neighbours (`relations.get`, the same read the
      // desktop host and pod admin's HTML bridge make). The lens is the door's.
      // `relations.get` pages by `limit` alone (1 to 100): an `offset` is not
      // one of its inputs, so it is not forwarded.
      const { relationsRouter } = await import("../../routers/relations.js");
      const caller = relationsRouter.createCaller(ctx);
      const direction = str(p.direction);
      const one = (entityId: string) =>
        caller.get(
          defined({
            entityId,
            type: str(p.type),
            direction:
              direction === "source" || direction === "target"
                ? direction
                : ("both" as const),
            limit: int(p.limit, 1, 100),
          })
        );
      // `ids` (frame contract 30): several entities' neighbours in one read.
      const keys = batchKeys(op, p, "ids", "id");
      return keys
        ? runFrameBatch(keys, one)
        : one(required(op, "an id", str(p.id)));
    }
    case "relations.from": {
      // The links leaving some things (frame contract 32): a graph view's
      // frame asks the relations among its rows, a list of things at a time
      // (`relations.list` with `sourceIds`, the same floor the desktop's graph
      // view reads), never one read per row. The lens is the door's: an
      // omitted `workspaceId` reads the context's space, which is the door's.
      const sourceIds = batchKeys(op, p, "sourceIds", "id");
      if (!sourceIds) throw badRequest(`"${op}" needs sourceIds.`);
      const limit =
        int(p.limit, 1, RELATIONS_FROM_PAGE_MAX) ?? RELATIONS_FROM_PAGE_MAX;
      const { relationsRouter } = await import("../../routers/relations.js");
      return relationsFromAnswer(
        await relationsRouter.createCaller(ctx).list(
          defined({
            sourceIds,
            type: str(p.type),
            limit,
            offset: int(p.offset, 0, 100_000) ?? 0,
          })
        ),
        limit
      );
    }
    case "relations.types": {
      // The relation types a link may carry (frame contract 61): the
      // procedure the app's own picker reads, in the door's space (its
      // context), with its own floor.
      const { relationsRouter } = await import("../../routers/relations.js");
      return relationsRouter.createCaller(ctx).listTypes();
    }
    case "relations.members": {
      // One record's members in the service's order (frame contract 71):
      // `relations.members`, the one read (`readMembers`) the record's own page
      // makes, with its floors: an edge or a record the viewer may not read is
      // neither returned nor counted. A page at a time; a refused or failed
      // read is thrown, never an empty list. The lens is the door's.
      const { relationsRouter } = await import("../../routers/relations.js");
      return relationsRouter.createCaller(ctx).members(
        defined({
          entityId: required(op, "an id", str(p.id)),
          // Frame contract 74: the link type the page means, for a list made by hand.
          type: str(p.type),
          limit: int(p.limit, 1, RELATIONS_MEMBERS_PAGE_MAX),
          offset: int(p.offset, 0, 100_000) ?? 0,
        })
      );
    }
    case "events.window": {
      // What happened in a window (frame contract 33): THE events door
      // (`events.window`, the floored read `events.search` makes), lean and
      // keyset-paged, in the door's space. Events carry no project: refused
      // under one before this runs (`CELL_BRIDGE_PROJECT_REFUSED_OPS`).
      const list = (name: string) => {
        const raw = str(p[name]);
        if (raw === undefined) return undefined;
        const keys = cellBridgeListKeys(raw);
        if (!keys) {
          throw badRequest(
            `"${op}" ${name} holds 1 to ${CELL_BRIDGE_BATCH_MAX} keys.`
          );
        }
        return keys;
      };
      const { eventsRouter } = await import("../../routers/events.js");
      return eventsWindowAnswer(
        await eventsRouter.createCaller(ctx).window(
          defined({
            ...windowParams(op, p),
            workspaceId: ws,
            sessionId: str(p.sessionId),
            subjectIds: list("subjectIds"),
            types: list("types"),
            subjectTypes: list("subjectTypes"),
            cursor: str(p.cursor),
            limit: int(p.limit, 1, EVENTS_WINDOW_MAX_LIMIT),
          })
        )
      );
    }
    case "entities.window": {
      // What is dated in a window, across kinds (frame contract 33): THE
      // cross-kind window (`entities.window`, `readTimeWindow`), lean. In the
      // door's space; a project filter narrows to the project inside it.
      const { entitiesRouter } = await import("../../routers/entities.js");
      return entitiesWindowAnswer(
        await entitiesRouter.createCaller(ctx).window(
          defined({
            ...entitiesWindowParams(op, p),
            workspaceId: ws,
            ...(narrowTo ? { projectId: narrowTo } : {}),
          })
        )
      );
    }
    // ── What a space runs (the machinery reads, decision d2389fad). Each answer
    // goes through its allowlist in `@synap-core/types/cell-bridge`, so a
    // frame never receives a flow definition, a trigger's settings, a run's
    // payload or a surface's address.
    case "automations.list": {
      const status = str(p.status);
      // Inside a space: only what the space USES (`reactionUsedIn`), and how
      // many pod-level automations it does not (`hiddenPodLevel`, a door to
      // the pod view). Outside any space: the pod view, every automation.
      if (workspaceId) {
        const { listAutomationsUsedInSpace } =
          await import("../automations/space-relevance.js");
        if (!ctx.userId) {
          throw new TRPCError({ code: "UNAUTHORIZED", message: "Sign in." });
        }
        // The statuses `automations.list` accepts, refused the same way.
        if (
          status !== undefined &&
          !["draft", "active", "paused", "error"].includes(status)
        ) {
          throw badRequest(`"${status}" is not an automation status.`);
        }
        return automationsListAnswer(
          await listAutomationsUsedInSpace(
            {
              userId: ctx.userId,
              agentUserId: ctx.agentUserId ?? null,
              isHubProtocol: ctx.isHubProtocol,
            },
            defined({
              workspaceId,
              status: status as never,
              limit: int(p.limit, 1, 100) ?? 50,
              offset: int(p.offset, 0, 100_000),
            })
          )
        );
      }
      const { automationsRouter } =
        await import("../../routers/automations.js");
      return automationsListAnswer(
        await automationsRouter.createCaller(ctx).list(
          defined({
            workspaceId: workspaceId ?? undefined,
            // The procedure validates it (draft, active, paused, error).
            status: status as never,
            limit: int(p.limit, 1, 100) ?? 50,
            offset: int(p.offset, 0, 100_000),
          })
        )
      );
    }
    case "automations.runs": {
      const { automationsRouter } =
        await import("../../routers/automations.js");
      const caller = automationsRouter.createCaller(ctx);
      const one = async (automationId: string) =>
        automationRunsAnswer(
          await caller.listRuns(
            defined({
              automationId,
              workspaceId: workspaceId ?? undefined,
              limit: int(p.limit, 1, 100) ?? 20,
            })
          )
        );
      // `automationIds` (frame contract 30): several automations' runs in one
      // read, answered per automation.
      const keys = batchKeys(op, p, "automationIds", "automationId");
      return keys
        ? runFrameBatch(keys, one)
        : one(required(op, "an automationId", str(p.automationId)));
    }
    case "playbooks.list": {
      // `listAllPage` narrows to the playbooks usable in the space
      // (`usableInSpaceWhere`: its home, pod-wide, or shared with it).
      const { playbooksRouter } = await import("../../routers/playbooks.js");
      const status = str(p.status);
      return playbooksListAnswer(
        await playbooksRouter.createCaller(ctx).listAllPage(
          defined({
            workspaceId: workspaceId ?? undefined,
            status: status as never,
            limit: int(p.limit, 1, 100) ?? 50,
            cursor: str(p.cursor),
          })
        ),
        // Each playbook's declared params (frame contract 22), on request.
        { params: bool(p.params) === true }
      );
    }
    // ── What the COMMAND BAR reads (frame contract 22): the doors the
    // console's own bar and the desktop's palette already ask, as the viewer.
    case "find.things": {
      // THE find door, as `knowledge.find` calls it (`readFindThings`). In a
      // space, its objects are that space's only; with no space (a pod-wide
      // page, the bar's pod lens) the caller's whole floor.
      const scope = workspaceId ? { workspaceIds: [workspaceId] } : null;
      return readFindThings(ctx, p, workspaceId, scope);
    }
    case "search.records": {
      // The index the palette's instant hits read (`typesense.search`): the
      // search service floors each hit to the caller's spaces, and the door
      // drops what is never listed. Lean: one row per hit.
      const { typesenseRouter } = await import("../../routers/typesense.js");
      const search = typesenseRouter.createCaller(ctx);
      const input = { ...searchRecordsParams(op, p), workspaceId: ws };
      return searchRecordsAnswer(await search.search(defined(input)));
    }
    case "palette.search": {
      // THE palette door (frame contract 51): one read, the index and the
      // database finds together, floored in the database. The lens is the
      // door's: the page's space, else the viewer's whole floor.
      return paletteSearchAnswer(
        await runPaletteSearch(
          viewerCtx,
          workspaceId
            ? {
                kind: "space",
                workspaceId,
                everySpace: surface?.commandBar === true,
              }
            : { kind: "pod" },
          p
        )
      );
    }
    case "palette.route": {
      // WHERE a typed line could be sent (frame contract 69): at most three of
      // the viewer's live sessions, each with its reason. Same lens as
      // `palette.search`; it only suggests.
      return paletteRouteAnswer(
        await runPaletteRoute(
          viewerCtx,
          workspaceId ? { kind: "space", workspaceId } : { kind: "pod" },
          p
        )
      );
    }
    // WHO RUNS the conversation a typed line would go to (frame contract 72):
    // the viewer's own `sendLine.preview`, answered as the pod gives it. The
    // target is the frame's, but it is checked as one here (a kind of the
    // pod's own list, an id) and read on the VIEWER'S floor by the procedure:
    // a target they may not read is its NOT_FOUND. Unlensed like
    // `sessions.get`: the id names the object. Read only by Synap's own cells
    // (`CELL_BRIDGE_SYNAP_ONLY_READ_OPS`, judged by the door).
    case "sendLine.preview": {
      const kind = required(op, "a targetKind", str(p.targetKind));
      if (!(SEND_LINE_TARGET_KINDS as readonly string[]).includes(kind))
        throw badRequest(
          `"${op}" targetKind is none of ${SEND_LINE_TARGET_KINDS.join(", ")}.`
        );
      const id = required(op, "a targetId", str(p.targetId));
      if (!isUuid(id)) throw badRequest(`"${op}" targetId is not an id.`);
      const { sendLineRouter } = await import("../../routers/send-line.js");
      return sendLineRouter.createCaller(ctx).preview({
        target: { kind: kind as (typeof SEND_LINE_TARGET_KINDS)[number], id },
      });
    }
    case "entities.recent": {
      // What changed last on the viewer's floor in the lens: `entities.list`
      // (its floor, its lens and its project narrow), newest change first.
      const { entitiesRouter } = await import("../../routers/entities.js");
      return entitiesRecentAnswer(
        await entitiesRouter.createCaller(ctx).list(
          defined({
            profileSlug: str(p.profileSlug),
            limit: int(p.limit, 1, COMMAND_BAR_MAX_ROWS) ?? 20,
            offset: 0,
            orderBy: { field: "updatedAt" as const, dir: "desc" as const },
            workspaceId: ws,
            ...(narrowTo
              ? { projectId: narrowTo, projectWithinWorkspace: true }
              : {}),
          })
        )
      );
    }
    case "commands.list": {
      // The actions runnable here: the registry read as the viewer
      // (`listCapabilities`, its own floor) projected to what WILL run
      // (`projectRunnableActions`), as Hub `GET /capabilities/actions` and
      // the MCP door read it (`projectWithSource`: the same projection, with
      // the row each action came from). Unsliced before the projection (the registry
      // leads with rows the projection drops), capped after. With no space,
      // the pod-wide actions.
      const [
        { listCapabilities },
        { projectWithSource },
        { resolveRegistryLens },
      ] = await Promise.all([
        import("../capabilities/capability-registry.js"),
        import("../capabilities/action-projection.js"),
        import("../../routers/capabilities.js"),
      ]);
      const userId = ctx.userId;
      if (!userId) {
        throw new TRPCError({ code: "UNAUTHORIZED", message: "No viewer." });
      }
      // The registry trusts its lens: membership or ownership first, as the
      // registry's own door does (a space the person only sees is refused).
      const lens = await resolveRegistryLens(userId, workspaceId);
      const capabilities = await listCapabilities(
        { workspaceId: lens, userId },
        { limit: null }
      );
      // Each action with the page it opens on (frame contract 24): its skill,
      // else the tool row that owns its verb.
      const actions = projectWithSource(capabilities).map(
        ({ action, source }) => ({
          ...action,
          opens: action.skillId
            ? { kind: "skill", id: action.skillId }
            : source.kind === "tool" ||
                source.kind === "source-provider" ||
                source.kind === "builtin-tool"
              ? { kind: "tool", id: source.id }
              : undefined,
        })
      );
      return commandsListAnswer(
        actions,
        { workspaceId: lens },
        int(p.limit, 1, COMMANDS_FRAME_MAX) ?? COMMANDS_FRAME_MAX
      );
    }
    // ── What the pod understands of some words (frame contract 39): the
    // query-understanding brain the browser's palette routes "people at
    // acme" with (`knowledge.search` with `parseOnly`: no retrieval, the
    // caller's lens through `resolveKnowledgeLens`), lean.
    case "query.understand": {
      const { knowledgeRouter } = await import("../../routers/knowledge.js");
      return queryUnderstandAnswer(
        await knowledgeRouter.createCaller(ctx).search({
          query: required(op, "a query", str(p.query)?.trim()),
          workspaceId,
          parseOnly: true,
        })
      );
    }
    // ── The viewer's AI commands (frame contract 39): the browser palette's
    // own read (`intelligence.listCommands`, its floor: the lens's commands,
    // or with no space every command the viewer may see), lean.
    case "intelligence.commands": {
      const { intelligenceRouter } =
        await import("../../routers/intelligence.js");
      return intelligenceCommandsAnswer(
        await intelligenceRouter.createCaller(ctx).listCommands({
          limit:
            int(p.limit, 1, INTELLIGENCE_COMMANDS_FRAME_MAX) ??
            INTELLIGENCE_COMMANDS_FRAME_MAX,
        })
      );
    }
    // ── ONE ANSWER from the pod (frame contract 24): the recall door, brief.
    // Floored like every recall (`resolveKnowledgeLens`: the space must be the
    // caller's), lean through `askAnswerAnswer`.
    case "ask.answer": {
      const { knowledgeRouter } = await import("../../routers/knowledge.js");
      const knowledge = knowledgeRouter.createCaller(ctx);
      const input = { ...askAnswerParams(op, p), workspaceId };
      return barAnswer(await knowledge.answer(defined(input)));
    }
    // ── ONE object of the machinery, by its id (wave eb60e1fd). Unlensed like
    // `sessions.get`: the procedure's own floor decides, and an object the
    // viewer cannot read is that procedure's NOT_FOUND, whatever the space.
    case "playbooks.get": {
      const { playbooksRouter } = await import("../../routers/playbooks.js");
      return playbookGetAnswer(
        await playbooksRouter
          .createCaller(ctx)
          .get({ id: required(op, "an id", str(p.id)) })
      );
    }
    case "automations.get": {
      const { automationsRouter } =
        await import("../../routers/automations.js");
      // The floor first (`get` finds nothing the viewer may not see); only
      // then its recent runs, read by the id that floor proved.
      const automation = await automationsRouter
        .createCaller(ctx)
        .get({ id: required(op, "an id", str(p.id)) });
      return automationGetAnswer(
        automation,
        await readRecentAutomationRuns(automation.id)
      );
    }
    case "automations.run": {
      const { automationsRouter } =
        await import("../../routers/automations.js");
      return automationRunAnswer(
        await automationsRouter
          .createCaller(ctx)
          .getRun({ runId: required(op, "an id", str(p.id)) })
      );
    }
    case "capabilities.get": {
      const { capabilityContainersRouter } =
        await import("../../routers/capability-containers.js");
      return capabilityGetAnswer(
        await capabilityContainersRouter
          .createCaller(ctx)
          .get({ id: required(op, "an id", str(p.id)) })
      );
    }
    case "surfaces.of": {
      const { surfacesRouter } = await import("../../routers/surfaces.js");
      return surfacesOfAnswer(
        await surfacesRouter.createCaller(ctx).forObject({
          // The procedure validates the kind against its anchor kinds.
          kind: required(op, "a kind", str(p.kind)) as never,
          id: required(op, "an id", str(p.id)),
          workspaceId,
        })
      );
    }
    // ── What a space connects to (the outside layer of a space map). ──────
    case "connections.list": {
      // One space's own wiring: refused with no space to stamp.
      const refusal = cellBridgeReadRefusal(op, { workspaceId });
      if (refusal || !ws) throw badRequest(refusal ?? `"${op}" needs a space.`);
      const [{ workspacesRouter }, { webhooksRouter }] = await Promise.all([
        import("../../routers/workspaces.js"),
        import("../../routers/webhooks.js"),
      ]);
      // Two independent reads, together; one that fails is named in the
      // answer (`unavailable`), both failing is an error.
      const [workspace, webhooks] = await Promise.allSettled([
        workspacesRouter.createCaller(ctx).get({ id: ws }),
        webhooksRouter.createCaller(ctx).listForWorkspace(),
      ]);
      return connectionsListAnswer({ workspace, webhooks });
    }
    case "capabilities.list": {
      const { capabilitiesRouter } =
        await import("../../routers/capabilities.js");
      return capabilitiesListAnswer(
        await capabilitiesRouter.createCaller(ctx).registry.sections(
          defined({
            workspaceId: workspaceId ?? undefined,
            limit: int(p.limit, 1, 200) ?? 100,
          })
        )
      );
    }
    // ── A space's health (frame contract 10): the ONE judgement of a space,
    // the report `synap_diagnose` (workspace mode) carries. Read as the
    // viewer (the contract read floors the space to them and to their key's
    // grant); a space they cannot see, or a read that fails, throws: the frame
    // gets an error, never "no issues".
    case "space.health": {
      const refusal = cellBridgeReadRefusal(op, { workspaceId });
      if (refusal || !ws) throw badRequest(refusal ?? `"${op}" needs a space.`);
      if (!ctx.userId) {
        throw new TRPCError({ code: "UNAUTHORIZED", message: "Sign in." });
      }
      const [{ readSpaceHealth }, { SpaceContractNotFound }] =
        await Promise.all([
          import("../space-contract/space-health-sources.js"),
          import("../space-contract/space-contract.js"),
        ]);
      const health = await readSpaceHealth(
        {
          userId: ctx.userId,
          agentUserId: ctx.agentUserId ?? null,
          isHubProtocol: ctx.isHubProtocol,
        },
        ws
      ).catch((err: unknown) => {
        // Not there for this viewer: the caller's "not found", never a report.
        if (err instanceof SpaceContractNotFound) {
          throw new TRPCError({ code: "NOT_FOUND", message: err.message });
        }
        throw err;
      });
      return spaceHealthAnswer(health);
    }
    // ── What the pod forecasts (frame contract 14): its disks' trends, the
    // ONE fit the pod-health tick alerts on. Pod-wide: the lens is not read.
    // A pod admin's read (`podHealth.forecasts` is `podAdminProcedure`): any
    // other viewer gets its FORBIDDEN, a failed read an error, never an
    // empty forecast.
    case "pod.forecasts": {
      const { podHealthRouter } = await import("../../routers/pod-health.js");
      return podForecastsAnswer(
        await podHealthRouter.createCaller(ctx).forecasts()
      );
    }
    // ── The pod's health by section (frame contract 28): the index, or one
    // section through `readHealthSection`, the ONE read `synap_diagnose
    // type:<section>` and the verb `pod_health.read_section` make. Pod-wide:
    // the lens is not read. A pod admin's read: anyone else gets FORBIDDEN; a
    // key the grant fences gets `withheld`; a section the registry does not
    // list is BAD_REQUEST; a read that fails is an error, never "all good".
    case "pod.health": {
      if (!ctx.userId) {
        throw new TRPCError({ code: "UNAUTHORIZED", message: "Sign in." });
      }
      const { readPodHealthForFrame } =
        await import("../diagnose/health-section.js");
      return podHealthAnswer(
        await readPodHealthForFrame(ctx.userId, str(p.section))
      );
    }
    // ── The pod's maps (frame contract 17): lean networks a graph cell
    // draws. In the door's space when it names one, else the viewer's whole
    // floor; each folded by its allowlist (`graph-maps.ts`).
    case "kinds.map": {
      const { readKindsMap } = await import("./frame-maps.js");
      return readKindsMap(ctx, workspaceId);
    }
    case "data.map": {
      // The System Map's bounded entity graph, as Library's map reads it:
      // with no space, the viewer's whole floor (`allData`), never the
      // globals-only lens a null workspace means there.
      const { graphRouter } = await import("../../routers/graph.js");
      return dataMapAnswer(
        await graphRouter.createCaller(ctx).getSystemMapEntityGraph(
          defined({
            kind: str(p.kind),
            workspaceId: ws,
            allData: ws ? undefined : true,
            limit: int(p.limit, 1, DATA_MAP_MAX_NODES) ?? 150,
            offset: int(p.offset, 0, 100_000),
          })
        )
      );
    }
    case "engine.map": {
      const { readEngineMap } = await import("./frame-maps.js");
      return readEngineMap(ctx, workspaceId);
    }
    // What the pod holds BY KIND (frame contract 19): the System Map's
    // overview, the aggregate Library's map reads, in the same lens as
    // `data.map` (with no space, the viewer's whole floor), folded by
    // `dataKindsAnswer`: each kind's count and the links between kinds.
    case "data.kinds": {
      const { graphRouter } = await import("../../routers/graph.js");
      return dataKindsAnswer(
        await graphRouter.createCaller(ctx).getSystemMapOverview(
          defined({
            workspaceId: ws,
            allData: ws ? undefined : true,
          })
        )
      );
    }
    // What the pod holds BY SPACE (frame contract 40, the Data map's
    // bubbles): each space with its kinds, and the links between spaces, on
    // the whole graph's floor (`readDataSpaces`).
    case "data.spaces": {
      const { readDataSpaces } = await import("./frame-maps.js");
      return readDataSpaces(ctx, {
        workspaceId,
        ...(surface?.inSpaces ? { inSpaces: surface.inSpaces } : {}),
      });
    }
    // The WHOLE GRAPH (frame contract 20): every thing the viewer reads in
    // the lens as a columnar skeleton, in the same lens as `data.kinds`;
    // under a project filter, what the space holds of the project.
    case "graph.skeleton": {
      const { readGraphSkeleton } = await import("./frame-maps.js");
      return readGraphSkeleton(
        ctx,
        {
          workspaceId,
          projectId: narrowTo ?? null,
          placedWholeGraph: surface?.placedWholeGraph === true,
        },
        heldVersion(p.version)
      );
    }
    // The WORK GRAPH (frame contract 21): the pod's one work graph
    // read in the door's lens, folded for a map (`frame-work-graph.ts`).
    case "work.graph": {
      const { readFrameWorkGraph } = await import("./frame-work-graph.js");
      return readFrameWorkGraph(ctx, {
        workspaceId,
        projectId: null,
        trackId: goalParam(op, p),
      });
    }
    // A CHANNEL and its messages (frame contract 34): the procedures the
    // room's own page reads, as the viewer (the channel visibility rule
    // floors both), unlensed: one channel by its id. The answers are the
    // procedures' own, so the room (`RoomView`) runs in a frame on its own
    // hooks; a page is capped at `CHAT_MESSAGES_FRAME_MAX_LIMIT`.
    case "chat.channel": {
      const { channelsRouter } = await import("../../routers/channels.js");
      return channelsRouter.createCaller(ctx).getChannel({
        channelId: required(op, "a channelId", str(p.channelId)),
        includeContext: bool(p.includeContext) ?? false,
        // Frame contract 50: the room's threads, as its own page reads them.
        includeBranches: bool(p.includeBranches) ?? false,
        // Frame contract 37: where the room lives, for its header trail.
        includePlace: bool(p.includePlace) ?? false,
      });
    }
    case "chat.messages": {
      const { channelsRouter } = await import("../../routers/channels.js");
      return channelsRouter.createCaller(ctx).getMessages(
        defined({
          threadId: required(op, "a channelId", str(p.channelId)),
          cursor: str(p.cursor),
          limit:
            int(p.limit, 1, CHAT_MESSAGES_FRAME_MAX_LIMIT) ??
            CHAT_MESSAGES_FRAME_MAX_LIMIT,
        })
      );
    }
    case "chat.members": {
      const { channelsRouter } = await import("../../routers/channels.js");
      const answer = await channelsRouter.createCaller(ctx).listRoomMembers({
        channelId: required(op, "a channelId", str(p.channelId)),
      });
      // A key bounded by a grant (an app's room on `channel.read`) never
      // receives a member's email: no grant subject reaches a person's
      // address. A whole-floor caller (pod admin) reads it as before.
      const { getRequestGrant } = await import("@synap/database");
      const { frameReadsWhole } =
        await import("../../access/grant-door-fence.js");
      if (frameReadsWhole(getRequestGrant())) return answer;
      return {
        ...answer,
        members: answer.members.map(({ email: _email, ...rest }) => rest),
      };
    }
    // The room's composer `@` and `#`, and search in the room (frame
    // contract 37): the procedures the app's own room reads, as the viewer
    // (the channel visibility rule first, then each kind's own rule), scoped
    // by the ONE channel they name. Unknown kinds are dropped here (the
    // procedure's enum would refuse the whole read); a limit past the cap is
    // held to it.
    case "chat.mentionables": {
      const params = mentionablesParams(op, p);
      const channelId = str(p.channelId);
      if (channelId) {
        const { channelsRouter } = await import("../../routers/channels.js");
        // A key that does not read the whole floor (an app's room on
        // `channel.read`) gets the room's roster, never the space's people
        // and agents: no grant subject bounds who is in a space.
        const { getRequestGrant } = await import("@synap/database");
        const { frameReadsWhole } =
          await import("../../access/grant-door-fence.js");
        if (!frameReadsWhole(getRequestGrant())) {
          const { listMentionables } =
            await import("../../routers/channels/mentionables.js");
          return listMentionables(
            viewerOf(ctx),
            defined({ channelId, ...params, rosterOnly: true })
          );
        }
        const room = channelsRouter.createCaller(ctx);
        return room.listMentionables(defined({ channelId, ...params }));
      }
      // No channel (the command bar has no room, wave 6f5b924c): the place
      // is the door's lens, never the frame's: this space, or the viewer's
      // floor with none. A project lens reads across the project
      // (`readProjectMentionables`).
      const { listMentionables } =
        await import("../../routers/channels/mentionables.js");
      return listMentionables(viewerOf(ctx), {
        ...params,
        place: { kind: "space", workspaceId },
      });
    }
    case "chat.search": {
      const { channelsRouter } = await import("../../routers/channels.js");
      return channelsRouter.createCaller(ctx).searchMessages(
        defined({
          channelId: required(op, "a channelId", str(p.channelId)),
          query: required(op, "a query", str(p.query)?.trim()),
          limit: int(p.limit, 1, CHAT_SEARCH_FRAME_MAX_LIMIT),
        })
      );
    }
    // A session's room cards (frame contract 49): the procedure the app's
    // own room reads, as the viewer (the channel's rule, then the session's),
    // for the session of the ONE channel it names.
    case "sessions.room": {
      const channelId = required(op, "a channelId", str(p.channelId));
      if (!isUuid(channelId))
        throw badRequest(`"${op}" channelId is not a channel's id.`);
      const { focusSessionsRouter } =
        await import("../../routers/focus-sessions.js");
      return focusSessionsRouter.createCaller(ctx).room({ channelId });
    }
    // THE ROOM'S DOORS (frame contract 50, `room-doors.ts`): the reads the
    // app's own room makes, as the viewer, each scoped by the ONE channel,
    // message, file or viewer it names (`frame-room-reads.ts`).
    case "chat.reactions": {
      // A list param (at most `CELL_BRIDGE_BATCH_MAX` ids): the procedure
      // floors each to the channels the viewer reads.
      const ids = cellBridgeListKeys(p.messageIds);
      if (!ids || ids.some((id) => !isUuid(id)))
        throw badRequest(`"${op}" needs messageIds: a list of message ids.`);
      const { channelsRouter } = await import("../../routers/channels.js");
      return channelsRouter
        .createCaller(ctx)
        .getChannelReactions({ messageIds: ids });
    }
    case "chat.branches": {
      const channelId = required(op, "a channelId", str(p.channelId));
      if (!isUuid(channelId))
        throw badRequest(`"${op}" channelId is not a channel's id.`);
      const { channelsRouter } = await import("../../routers/channels.js");
      return channelsRouter
        .createCaller(ctx)
        .getBranchTree({ rootChannelId: channelId });
    }
    case "chat.pins": {
      const channelId = required(op, "a channelId", str(p.channelId));
      if (!isUuid(channelId))
        throw badRequest(`"${op}" channelId is not a channel's id.`);
      const { channelsRouter } = await import("../../routers/channels.js");
      return channelsRouter.createCaller(ctx).listPinnedMessages({ channelId });
    }
    case "chat.memberCandidates": {
      const channelId = required(op, "a channelId", str(p.channelId));
      if (!isUuid(channelId))
        throw badRequest(`"${op}" channelId is not a channel's id.`);
      const { channelsRouter } = await import("../../routers/channels.js");
      return channelsRouter
        .createCaller(ctx)
        .listRoomMemberCandidates({ channelId });
    }
    case "sessions.outputs": {
      const id = required(op, "an id", str(p.id));
      if (!isUuid(id)) throw badRequest(`"${op}" id is not a session's id.`);
      const { focusSessionsRouter } =
        await import("../../routers/focus-sessions.js");
      return focusSessionsRouter.createCaller(ctx).outputs({ sessionId: id });
    }
    case "chat.proposals": {
      const channelId = required(op, "a channelId", str(p.channelId));
      if (!isUuid(channelId))
        throw badRequest(`"${op}" channelId is not a channel's id.`);
      const status = str(p.status) ?? "pending";
      if (!(CHAT_PROPOSALS_STATUSES as readonly string[]).includes(status))
        throw badRequest(
          `"${op}" status is one of ${CHAT_PROPOSALS_STATUSES.join(", ")}.`
        );
      const { readChatProposals } = await import("./frame-room-reads.js");
      return readChatProposals(
        ctx,
        defined({
          channelId,
          status: status as (typeof CHAT_PROPOSALS_STATUSES)[number],
          limit: int(p.limit, 1, CHAT_PROPOSALS_FRAME_MAX_LIMIT),
        })
      );
    }
    case "chat.slashables": {
      const { readChatSlashables } = await import("./frame-room-reads.js");
      return readChatSlashables(
        ctx,
        workspaceId,
        int(p.limit, 1, CHAT_SLASHABLES_MAX_LIMIT)
      );
    }
    case "users.me": {
      const { usersRouter } = await import("../../routers/users.js");
      return usersMeAnswer(await usersRouter.createCaller(ctx).me());
    }
    case "files.image": {
      const id = required(op, "an id", str(p.id));
      if (!isUuid(id)) throw badRequest(`"${op}" id is not a file's id.`);
      const { readFrameImage } = await import("./frame-room-reads.js");
      return readFrameImage(ctx, id, bool(p.large) === true);
    }
    // The command bar at rest (frame contract 58): the person's own reads,
    // `frame-launcher-reads.ts` (their access rule is there).
    case "attention.needsYouCount": {
      const { readNeedsYouCount } = await import("./frame-launcher-reads.js");
      return readNeedsYouCount(ctx);
    }
    case "resources.recentOpened": {
      const { readRecentOpened } = await import("./frame-launcher-reads.js");
      return readRecentOpened(ctx, {
        limit: int(p.limit, 1, RECENT_OPENED_MAX),
        kinds: listOfKnown(p.kinds, RECENT_OPENED_KINDS) as
          Array<(typeof RECENT_OPENED_KINDS)[number]> | undefined,
      });
    }
    case "launcher.get": {
      const { readLauncher } = await import("./frame-launcher-reads.js");
      return readLauncher(ctx);
    }
    // One placed cell (frame contract 60): the read its own surface makes, on
    // the viewer's floor (their own, or their space's). Another person's is
    // the procedure's NOT_FOUND, never an empty cell.
    case "cellInstances.get": {
      const id = required(op, "an id", str(p.id));
      if (!isUuid(id))
        throw badRequest(`"${op}" id is not a placed cell's id.`);
      const { cellInstancesRouter } =
        await import("../../routers/cell-instances.js");
      const cell = await cellInstancesRouter.createCaller(ctx).get({ id });
      // The caller, not only the person: a key bound to one space reads a
      // cell of that space only. The same answer as a cell that is not there.
      const { callerPrincipal, keyBindingReaches } =
        await import("./frame-read.js");
      const userId = viewerCtx.userId;
      if (
        !userId ||
        !keyBindingReaches(
          callerPrincipal({ ...viewerCtx, userId }),
          cell.workspaceId
        )
      ) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "Cell instance not found",
        });
      }
      return cellInstanceAnswer(cell);
    }
    // One read of an HTML page drawn inside a Synap frame (frame contract
    // 60): THE door again, as that page. The page's floor, declaration,
    // space, budget and log are the door's; nothing of the outer frame's
    // reaches it. A page never asks as a page (the op is Synap-only).
    case "page.read": {
      const documentId = required(op, "a documentId", str(p.documentId));
      if (!isUuid(documentId))
        throw badRequest(`"${op}" documentId is not a page's id.`);
      const { readAsPage } = await import("./frame-read.js");
      return readAsPage(viewerCtx, {
        documentId,
        op: required(op, "an op", str(p.op)),
        params: pageReadParams(str(p.params)),
      });
    }
    // A deck edited by hand (frame contract 66): its own door, which answers
    // only who may edit the document.
    case "slides.get": {
      const { documentsRouter } = await import("../../routers/documents.js");
      return documentsRouter.createCaller(ctx).slides({
        documentId: required(op, "a documentId", str(p.documentId)),
      });
    }
    // A page edited by hand (frame contract 73): the same, for its layout.
    case "pageLayout.get": {
      const { documentsRouter } = await import("../../routers/documents.js");
      return documentsRouter.createCaller(ctx).pageLayout({
        documentId: required(op, "a documentId", str(p.documentId)),
      });
    }
    // The viewer's own live source (frame contract 62): the door let only a
    // signed-in person through.
    case "source.live":
    case "source.image": {
      const reads = await import("./frame-source-reads.js");
      const parentId = str(p.parentId);
      const at = {
        userId: viewerCtx.userId!,
        provider: required(op, "a provider", str(p.provider)),
        kind: required(op, "a kind", str(p.kind)),
        ...(parentId ? { parentId } : {}),
      };
      if (op === "source.image") {
        return reads.readSourceImage({
          ...at,
          id: required(op, "an id", str(p.id)),
        });
      }
      const cursor = str(p.cursor);
      return reads.readSourceLive({ ...at, ...(cursor ? { cursor } : {}) });
    }
    default: {
      // Every op of the one table has a case: a new op fails the build here.
      const unanswered: never = op;
      throw new Error(`"${String(unanswered)}" has no frame read.`);
    }
  }
}

/** A page's own params, from the JSON `page.read` carries. Absent or not an object: refused, never "none". */
function pageReadParams(json: string | undefined): Record<string, unknown> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(required("page.read", "its params", json));
  } catch (err) {
    if (err instanceof TRPCError) throw err;
    throw badRequest(`"page.read" params is not JSON.`);
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
    throw badRequest(`"page.read" params is not an object.`);
  return parsed as Record<string, unknown>;
}

/** The reason a space's read failed, as the frame may read it. */
function spaceErrorText(err: unknown): string {
  const text = err instanceof Error ? err.message : String(err);
  return text.slice(0, 280) || "This space could not be read.";
}

/**
 * Run a `CELL_BRIDGE_PROJECT_SPACE_OPS` op once per space of a project
 * (`spaces`: the project's spaces the caller can read, in the project's
 * order), together, and answer a `CellBridgeProjectAnswer`:
 *
 *   - a space that answered: `{status: "ok", answer}`, the op's own answer;
 *   - a space whose read failed: `{status: "unavailable", error}`, never an
 *     empty answer, and the other spaces still answer;
 *   - a space where the object an op names is not (`NOT_FOUND`: the
 *     automation of `automations.runs` lives in another space) is left out;
 *     when no space has it, the read throws NOT_FOUND;
 *   - a read the frame asked wrongly (`BAD_REQUEST`, a missing param) is the
 *     frame's error, the same in every space: it throws.
 *
 * At most `CELL_BRIDGE_PROJECT_MAX_SPACES` spaces are read; the rest are
 * counted in `omitted`. `run` reads one space (`runFrameReadOp` in the door);
 * it is a parameter so the fold is tested on its own. `names` names each
 * space (the door reads them once, `hydrateUsedWorkspaces`); a space it does
 * not name is `name: null`.
 */
export async function runAcrossProjectSpaces(
  projectId: string,
  spaces: readonly string[],
  run: (workspaceId: string) => Promise<unknown>,
  names: ReadonlyMap<string, string> = new Map()
): Promise<CellBridgeProjectAnswer> {
  const read = spaces.slice(0, CELL_BRIDGE_PROJECT_MAX_SPACES);
  const settled = await Promise.allSettled(read.map((ws) => run(ws)));
  const out: CellBridgeProjectSpaceAnswer[] = [];
  let notFound = 0;
  settled.forEach((result, i) => {
    const workspaceId = read[i]!;
    const name = names.get(workspaceId) ?? null;
    if (result.status === "fulfilled") {
      out.push({ workspaceId, name, status: "ok", answer: result.value });
      return;
    }
    const err: unknown = result.reason;
    if (err instanceof TRPCError && err.code === "BAD_REQUEST") throw err;
    if (err instanceof TRPCError && err.code === "NOT_FOUND") {
      notFound += 1;
      return;
    }
    out.push({
      workspaceId,
      name,
      status: "unavailable",
      error: spaceErrorText(err),
    });
  });
  if (read.length > 0 && notFound === read.length) {
    throw new TRPCError({
      code: "NOT_FOUND",
      message: "Not found in any space of this project.",
    });
  }
  return {
    projectId,
    spaces: out,
    omitted: Math.max(0, spaces.length - read.length),
  };
}

/**
 * Data's map of a project (decision 573c6a88): what is FILED in the
 * project (`getSystemMapOverview`'s project narrow, the cross-cutting data
 * lens), read ONCE over the viewer's whole floor. One read, not one per
 * space: a thing homed in one space that wears a role in another is
 * counted once, and a link between two of its spaces is kept. A caller
 * whose key is bound to a space or granted some reads only the project's
 * spaces it reads (`inSpaces`), as `graph.skeleton` does: never wider than
 * its single-space read.
 */
export async function readProjectDataKinds(
  ctx: Context,
  projectId: string,
  inSpaces?: readonly string[]
): Promise<DataKindsAnswer> {
  if (!ctx.userId) {
    throw new TRPCError({ code: "UNAUTHORIZED", message: "Sign in." });
  }
  const { readSystemMapOverview } = await import("../../routers/graph.js");
  return dataKindsAnswer(
    await readSystemMapOverview(
      {
        userId: ctx.userId,
        agentUserId: ctx.agentUserId ?? null,
        isHubProtocol: ctx.isHubProtocol,
      },
      { allData: true, includePodWide: false, projectId },
      inSpaces
    )
  );
}

/**
 * The Data map's bubbles of a project (frame contract 40): what is FILED in
 * the project, in the project's spaces the CALLER reads (`spaces`, judged by
 * the door: the key's binding and grant, then the person's membership), read
 * once; never wider than the caller's single-space read.
 */
export async function readProjectDataSpaces(
  ctx: Context,
  projectId: string,
  spaces: readonly string[]
) {
  const { readDataSpaces } = await import("./frame-maps.js");
  return readDataSpaces(ctx, {
    workspaceId: null,
    projectId,
    inSpaces: spaces,
  });
}

/**
 * The whole graph of a project (frame contract 20): what is FILED in the
 * project, read ONCE over the viewer's whole floor, as `data.kinds` is: a
 * thing homed in one space that wears a role in another is drawn once, a
 * relation between two of its spaces kept. A caller whose key is bound to a
 * space or granted some reads only the project's spaces it reads
 * (`inSpaces`): never wider than its single-space read.
 */
export async function readProjectGraphSkeleton(
  ctx: Context,
  projectId: string,
  p: Params,
  inSpaces?: readonly string[],
  placedWholeGraph = false
): Promise<GraphSkeletonRead> {
  const { readGraphSkeleton } = await import("./frame-maps.js");
  return readGraphSkeleton(
    ctx,
    {
      workspaceId: null,
      projectId,
      ...(inSpaces ? { inSpaces } : {}),
      placedWholeGraph,
    },
    heldVersion(p.version)
  );
}

/**
 * The work graph of a project (frame contract 21): the project's
 * sessions and every goal of it, read ONCE on the caller's floor (a key bound
 * to a space reads that space's part of it: `readFrameWorkGraph` clamps the
 * lens to the binding, as the Hub door does). `trackId` narrows it to one
 * goal's sessions.
 */
export async function readProjectWorkGraph(
  ctx: Context,
  projectId: string,
  p: Params
): Promise<unknown> {
  const { readFrameWorkGraph } = await import("./frame-work-graph.js");
  return readFrameWorkGraph(ctx, {
    workspaceId: null,
    projectId,
    trackId: goalParam("work.graph", p),
  });
}

/**
 * `sessions.openAsks` (frame contract 63): ONE owed read (`focusSessions.owed`,
 * the owner floor; drafts left out) in `scope`, projected to the lean rows a
 * list cell draws with `sessions.ask` (`sessionOpenAsksAnswer`). It reads up
 * to `SESSION_OPEN_ASKS_SCAN_MAX` slots: not every owed slot asks something.
 */
async function readOpenAsks(
  ctx: Context,
  p: Params,
  scope: { workspaceId?: string | string[]; projectId?: string }
): Promise<SessionOpenAsksAnswer> {
  const { focusSessionsRouter } =
    await import("../../routers/focus-sessions.js");
  const slots = await focusSessionsRouter.createCaller(ctx).owed({
    ...scope,
    excludeDrafts: true,
    limit: SESSION_OPEN_ASKS_SCAN_MAX,
  });
  return sessionOpenAsksAnswer(
    slots,
    int(p.limit, 1, SESSION_OPEN_ASKS_MAX_LIMIT) ??
      SESSION_OPEN_ASKS_DEFAULT_LIMIT,
    SESSION_OPEN_ASKS_SCAN_MAX
  );
}

/**
 * The document a frame is drawn for (frame contract 68), from its SURFACE
 * only: an html page (`{kind: "document", id}`) is its own; a cell or a
 * draft takes the host's `documentId` (the document page's own, whose room
 * it relays); any other surface has none. Never the frame's params. PURE.
 */
export function frameSurfaceDocumentId(
  surface: { kind: string; id?: string },
  hostDocumentId?: string | null
): string | null {
  if (surface.kind === "document") return surface.id || null;
  if (surface.kind === "cell" || surface.kind === "draft") {
    return hostDocumentId || null;
  }
  return null;
}

/**
 * `comments.threads` (frame contract 68): ONE document's threads in `state`,
 * through the viewer's own `comments.list` (`listObjectComments`: the
 * document's read floor and its room's visibility; a document the viewer
 * cannot read is its NOT_FOUND, never an empty list), each author named
 * (`resolveActorNames`), projected lean (`documentThreadsAnswer`).
 */
async function readDocumentThreads(
  ctx: Context,
  documentId: string,
  state: "open" | "resolved"
): Promise<DocumentThreadsAnswer> {
  const { commentsRouter } = await import("../../routers/comments.js");
  const listing = await commentsRouter.createCaller(ctx).list({
    object: { type: "document", id: documentId },
    state,
  });
  const { resolveActorNames } =
    await import("../../utils/resolve-actor-names.js");
  const names = await resolveActorNames(documentThreadsAuthorIds(listing));
  return documentThreadsAnswer(listing, state, names);
}

/**
 * The questions waiting on the viewer in a project's sessions (frame contract
 * 63, `CELL_BRIDGE_PROJECT_MERGED_OPS`): read ONCE by the sessions' own
 * project, never per space. No space lens (an absent one would fall back to
 * the context's space, so the context's is cleared). A key bound to a space
 * or granted some (`inSpaces`, the project's spaces it reads) keeps those
 * spaces' sessions: never wider than its one-space read, and none when it
 * reads none of them (an empty list would be no narrowing at all).
 */
export async function readProjectOpenAsks(
  viewerCtx: Context,
  projectId: string,
  p: Params,
  inSpaces?: readonly string[]
): Promise<SessionOpenAsksAnswer> {
  if (inSpaces && inSpaces.length === 0) return sessionOpenAsksAnswer([], 0);
  const ctx = {
    ...viewerCtx,
    workspaceId: null,
    workspaceRole: undefined,
  } as Context;
  return readOpenAsks(ctx, p, {
    projectId,
    ...(inSpaces ? { workspaceId: [...inSpaces] } : {}),
  });
}

/**
 * The most index hits a project's record search reads before it narrows
 * them to the project (`readProjectSearchRecords`): the index knows no
 * project, so it reads wider than the bar shows, once.
 */
export const PROJECT_SEARCH_READ_MAX = 100;

/**
 * `search.records` under a project LENS (`CELL_BRIDGE_PROJECT_MERGED_OPS`,
 * the command bar on a project's page): ONE index read on the caller's floor
 * (the index knows no project), narrowed to the project by
 * `withinProjectSearchHits`: a record filed in the project, any other hit
 * (a document, a view, a channel) of one of the project's spaces the caller
 * reads. A key bound to a space or granted some (`limited`) keeps only the
 * hits of those spaces, records included: never wider than its one-space
 * read. Answered in the op's own shape, never per space.
 */
export async function readProjectSearchRecords(
  viewerCtx: Context,
  projectId: string,
  spaces: readonly string[],
  limited: boolean,
  p: Params
): Promise<{ hits: unknown[]; found: number }> {
  const params = searchRecordsParams("search.records", p);
  const { typesenseRouter } = await import("../../routers/typesense.js");
  const { withinProjectSearchHits } =
    await import("../retrieval/project-search-hits.js");
  // The caller's floor: no space (the narrowing below is the project's).
  const floorCtx = { ...viewerCtx, workspaceId: null } as Context;
  const search = typesenseRouter.createCaller(floorCtx);
  const input = { ...params, limit: PROJECT_SEARCH_READ_MAX };
  const raw = await search.search(defined(input));
  const answer = searchRecordsAnswer(
    await withinProjectSearchHits(raw, {
      projectId,
      workspaceIds: spaces,
      recordsInSpacesOnly: limited,
    })
  );
  return { hits: answer.hits.slice(0, params.limit), found: answer.found };
}

/** `palette.search`'s read from a frame's params, in the lens given. */
async function runPaletteSearch(
  viewerCtx: Context,
  scope: import("../palette-search/palette-search.js").PaletteScope,
  p: Params
) {
  const [{ paletteSearch }, { callerPrincipal }] = await Promise.all([
    import("../palette-search/palette-search.js"),
    import("./frame-read.js"),
  ]);
  const viewer = viewerOf(viewerCtx);
  const kinds = listOfKnown(p.kinds);
  const viewTypes = listOfKnown(p.viewTypes);
  return paletteSearch(
    callerPrincipal({
      userId: viewer.userId,
      agentUserId: viewer.agentUserId,
      keyWorkspaceId: viewerCtx.keyWorkspaceId,
    }),
    {
      query: required("palette.search", "a query", str(p.query)?.trim()),
      scope,
      ...(kinds ? { kinds } : {}),
      ...(viewTypes ? { viewTypes } : {}),
      ...(int(p.limit, 1, PALETTE_MAX_LIMIT) !== undefined
        ? { limit: int(p.limit, 1, PALETTE_MAX_LIMIT) }
        : {}),
    }
  );
}

/** `palette.route`'s read from a frame's params, in the lens given. */
async function runPaletteRoute(
  viewerCtx: Context,
  scope: import("../palette-search/palette-search.js").PaletteScope,
  p: Params
) {
  const [{ paletteRoute }, { defaultPaletteRouteDeps }, { callerPrincipal }] =
    await Promise.all([
      import("../palette-route/palette-route.js"),
      import("../palette-route/palette-route.deps.js"),
      import("./frame-read.js"),
    ]);
  const viewer = viewerOf(viewerCtx);
  // The line may be empty when the page gives an anchor (both names, or none).
  const anchorKind = str(p.anchorKind);
  const anchorId = str(p.anchorId);
  return paletteRoute(
    callerPrincipal({
      userId: viewer.userId,
      agentUserId: viewer.agentUserId,
      keyWorkspaceId: viewerCtx.keyWorkspaceId,
    }),
    {
      query: str(p.query)?.trim() ?? "",
      scope,
      anchor:
        anchorKind && anchorId ? { kind: anchorKind, id: anchorId } : null,
    },
    defaultPaletteRouteDeps
  );
}

/**
 * `palette.route` under a project LENS (`CELL_BRIDGE_PROJECT_MERGED_OPS`):
 * ONE read over the sessions of the project's spaces the caller reads; the
 * project is the lens' too, so a session of it touched today may be offered.
 */
export async function readProjectPaletteRoute(
  viewerCtx: Context,
  projectId: string,
  spaces: readonly string[],
  limited: boolean,
  lens: string | null,
  p: Params
): Promise<unknown> {
  return paletteRouteAnswer(
    await runPaletteRoute(
      viewerCtx,
      { kind: "project", projectId, spaceIds: spaces, limited, lens },
      p
    )
  );
}

/**
 * `palette.search` under a project LENS (`CELL_BRIDGE_PROJECT_MERGED_OPS`):
 * ONE read; the index is narrowed to the project's spaces inside its query
 * and every hit is re-checked in the database against the project's scope
 * (a record filed in it, anything else of its spaces the caller reads). A
 * limited key keeps its spaces only.
 */
export async function readProjectPaletteSearch(
  viewerCtx: Context,
  projectId: string,
  spaces: readonly string[],
  limited: boolean,
  lens: string | null,
  p: Params
): Promise<unknown> {
  return paletteSearchAnswer(
    await runPaletteSearch(
      viewerCtx,
      { kind: "project", projectId, spaceIds: spaces, limited, lens },
      p
    )
  );
}

/**
 * `find.things` under a project LENS (`CELL_BRIDGE_PROJECT_MERGED_OPS`): the
 * runnables and skills of the page's space (`lens`: the project's home, or
 * with none the first of its spaces the caller reads, `frameRead`), and
 * its objects drawn from THE scope `search.records` keeps (`ObjectScope`): a
 * record filed in the project, any other object of one of the project's
 * spaces the caller reads (an object of no space is not the project's). A
 * limited caller keeps its spaces only.
 */
export async function readProjectFindThings(
  viewerCtx: Context,
  projectId: string,
  spaces: readonly string[],
  limited: boolean,
  lens: string,
  p: Params
): Promise<unknown> {
  const lensCtx = { ...viewerCtx, workspaceId: lens } as Context;
  return readFindThings(lensCtx, p, lens, {
    workspaceIds: spaces,
    projectId,
    recordsInSpacesOnly: limited,
  });
}

/**
 * `ask.answer` under a project LENS (`CELL_BRIDGE_PROJECT_MERGED_OPS`): ONE
 * answer from the recall door with its project lens (`projectId`, as Hub
 * `POST /knowledge/answer` and `synap_ask` take it: recall narrowed to the
 * project). A person asks on their own floor (`lens` null); a key bound to a
 * space or granted some asks in the page's space (`lens`), so the project
 * never reads past its binding.
 */
export async function readProjectAskAnswer(
  viewerCtx: Context,
  projectId: string,
  lens: string | null,
  p: Params
): Promise<unknown> {
  const { knowledgeRouter } = await import("../../routers/knowledge.js");
  const lensCtx = { ...viewerCtx, workspaceId: lens } as Context;
  const knowledge = knowledgeRouter.createCaller(lensCtx);
  const input = {
    ...askAnswerParams("ask.answer", p),
    workspaceId: lens,
    projectId,
  };
  return barAnswer(await knowledge.answer(defined(input)));
}

/**
 * `chat.mentionables` WITHOUT a channel under a project LENS (the command
 * bar on a project's page): the people and agents of the project's spaces
 * the caller reads (at most `CELL_BRIDGE_PROJECT_MAX_SPACES`), records filed
 * in the project, the views, documents and channels of those spaces
 * (`listMentionables` with a project place). A key bound to a space or
 * granted some (`limited`) keeps the records of its spaces only, as
 * `readProjectSearchRecords` and `readProjectFindThings`. With a channel the
 * room scopes it, project or not (`runFrameReadOp`).
 */
export async function readProjectMentionables(
  viewerCtx: Context,
  projectId: string,
  spaces: readonly string[],
  limited: boolean,
  p: Params
): Promise<unknown> {
  const { listMentionables } =
    await import("../../routers/channels/mentionables.js");
  return listMentionables(viewerOf(viewerCtx), {
    ...mentionablesParams("chat.mentionables", p),
    place: {
      kind: "project",
      projectId,
      workspaceIds: spaces.slice(0, CELL_BRIDGE_PROJECT_MAX_SPACES),
      recordsInSpacesOnly: limited,
    },
  });
}

/**
 * Engine's map of a project (decision 573c6a88): `engine.map` run in every
 * space of the project the caller reads (at most
 * `CELL_BRIDGE_PROJECT_MAX_SPACES`, together), answered as ONE map
 * (`mergeEngineMaps`: a pod-wide part kept once). A space whose read fails
 * fails the read: a merged map cannot say which part is missing, so it
 * never draws a partial project as the whole. Spaces past the cap make it
 * cut.
 */
export async function runEngineAcrossProjectSpaces(
  spaces: readonly string[],
  run: (workspaceId: string) => Promise<unknown>
): Promise<EngineMapAnswer> {
  const read = spaces.slice(0, CELL_BRIDGE_PROJECT_MAX_SPACES);
  const answers = await Promise.all(read.map((ws) => run(ws)));
  // Spaces past the cap cut it before the merge, so no process is claimed
  // "started by a person" that a space left out might start.
  return mergeEngineMaps(answers as EngineMapAnswer[], {
    cut: spaces.length > read.length,
  });
}
