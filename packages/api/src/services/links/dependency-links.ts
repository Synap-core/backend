/**
 * THE dependency door — `X --blocked_by--> Y` and `A --replaces--> B` across
 * unit-of-work kinds (session · entity · track) — and THE door for the other
 * work edge, `X --serves--> G` (session | track → track): the work X is done
 * FOR goal G. `serves` is not a dependency (no blocker reader follows it); it
 * shares this door's floor, governance, store write and events, plus its own
 * checks ({@link validateServesEdge}). A sub-project's edge to its parent
 * (project → project) uses the same floor and store write, but only the
 * governed project create and update write it
 * (`services/projects/project-parent.ts`): the governed link doors here
 * refuse it ({@link PROJECT_PARENT_DOOR_ERROR}).
 *
 * ONE edge for "this waits on that": a task blocked by a task, an entity by a
 * session, a session by a track, a track by a track. Entity relations `blocks`
 * / `depends_on` are the same fact under other names; the relation create doors
 * map them here ({@link normaliseDependencyRelation}) and migration 0301 moved
 * the stored rows. The RULE (which blockers still hold a unit up, `replaces`
 * following) is pure and lives once in `@synap-core/types/connections`
 * (`deriveOpenBlockers`); this file only reads the facts it needs.
 *
 * THREE layers, each the only one of its kind:
 *
 *   1. {@link insertDependencyEdge} / {@link dropDependencyEdge} — THE store
 *      write (the one `blocked_by` / `replaces` producer; the
 *      `blocked-by-one-producer` tripwire pins it), through THE link write
 *      door (`links-service.ts`): every write owes
 *      `link.create.completed` / `link.release.completed` (a `blocked_by` or
 *      `replaces` edge is released, never deleted: L5) in its transaction,
 *      so automations can trigger on a dependency being declared or dropped. Session↔session callers
 *      (`session-blocked-by.ts`) floor ownership THEN call this.
 *   2. {@link validateDependencyEdge} — the endpoint floor: both kinds allowed,
 *      no self edge, BOTH endpoints visible to the caller through the canonical
 *      per-table read rule (`checkLinkEndpointsVisible`; a session is
 *      owner-only there, so every session end of these edges is the caller's
 *      own — the property the owner-blind session readers rely on). Also names
 *      the edge's workspace: the BLOCKED (FROM) end's own workspace, so the
 *      stamp never depends on which door wrote it.
 *   3. {@link governedDependencyLink} / {@link governedRemoveDependencyLink} —
 *      validate → `checkPermissionOrPropose` (`link/create` | `link/delete`,
 *      judged in the edge's workspace; an agent write files a proposal) → write
 *      → undo receipt. Approval of a filed proposal re-enters at
 *      {@link applyApprovedDependencyLink}, re-floored on the proposal's owner.
 *
 * WHAT IS DERIVED AT READ TIME, precisely. Nothing stores blocked-ness.
 * {@link readDependencyState} answers "is this unit blocked, and by what" for
 * any kind — by OPEN blockers, and by DROPPED ones (ended without delivering:
 * cancelled, failed, archived, lost), which hold their dependent until it
 * re-plans. Only a DELIVERED blocker clears (`classifyDependencyBlocker`).
 * Who is TOLD (`session-unblock-reactor.ts`, the one producer), each time
 * by the same "nothing else holds it" rule over every blocker kind: a
 * session close tells its SESSION dependents (`session.unblocked`); a goal
 * ending tells the sessions and goals waiting on it (`session.unblocked`
 * when it delivered, else `session.blocker_goal_ended` /
 * `track.blocker_ended`); an entity's own move into a done category (a
 * decision accepted) tells the SESSIONS waiting on it (`session.unblocked`).
 * Not told yet: an entity that ends lost, and a goal or entity waiting on an
 * entity; they read as still blocked (or unblocked) the next time they are
 * read. Telling never moves anything: no status change, no wake.
 */

import {
  db,
  and,
  eq,
  users,
  or,
  inArray,
  links,
  liveLinkWhere,
  entities,
  focusSessions,
  projectTracks,
  projects,
  drizzleSql,
  isLifecycleCategory,
} from "@synap/database";
import {
  resolveSessionTitle,
  sessionClosedAs,
} from "@synap-core/types/focus-sessions";
import {
  ADVANCES_LINK_TYPE,
  DECISION_ARM_OPTION_KEY,
  DEPENDENCY_LINK_TYPE,
  armOptionOf,
  LINK_PRIMARY_KEY,
  PROJECT_TREE_MAX_LEVELS,
  REPLACES_LINK_TYPE,
  SERVES_LINK_TYPE,
  deriveOpenBlockers,
  isAdvancesPair,
  isDependencyEndpointKind,
  isDependencyEnded,
  isProjectParentPair,
  isServesPair,
  isWorkLinkType,
  normaliseDependencyRelation,
  RELEASE_ON_KEY,
  releaseOnOf,
  type DependencyEdge,
  type DependencyNodeRef,
  type DependencyNodeState,
  type OpenBlocker,
  type WorkLinkType,
} from "@synap-core/types/connections";
import { readCriteria } from "@synap/playbooks";
import { AccessContext, scopedDb } from "../../access/index.js";
import { sessionReadableWhere } from "../../access/session-visibility.js";
import {
  checkLinkEndpointVisible,
  checkLinkEndpointsVisible,
} from "../../routers/hub-protocol/rest/link-endpoint-visibility.js";
import { assertWorkspaceWrite } from "../../utils/workspace-write-access.js";
import { sessionGrantWorkspaceId } from "../../access/session-counted-spaces.js";
import { isOwnSessionBookkeeping } from "@synap/database/agent-governance";
import { readEvents } from "@synap/database/read-events";
import {
  checkPermissionOrPropose,
  type IssuerTrust,
  type SessionBlockerRelease,
} from "../../utils/permission-check.js";
import {
  commitLinkWrite,
  deleteLinks,
  insertLinks,
  mergeLinkWrites,
  releaseLinks,
  type LinkActor,
  type LinkTransaction,
  type LinkWrite,
} from "./links-service.js";
import {
  bindBlockedByWait,
  endBlockedByWaits,
  markClosedReleases,
} from "./blocked-by-waits.js";
import { wakeWaits } from "@synap/jobs/workers/waits-wake.js";
import { stampAutoApprovedCreate } from "../proposals/stamp-materialized.js";
import { linkProposalTitle } from "./link-proposal-title.js";
import { ARM_NOT_A_DECISION, armOptionProblem } from "./arm-option.js";
import {
  closedNotDoneRecordedSql,
  notTakenRecordedSql,
} from "../focus-sessions/session-closed-as.js";

export interface DependencyEdgeInput {
  fromType: string;
  fromId: string;
  toType: string;
  toId: string;
  linkType: WorkLinkType;
}

/** Who/what the write is attributed to, for the event spine (the door's actor, less the person). */
export type LinkAttribution = Omit<LinkActor, "userId">;

/**
 * THE store write for a dependency / replacement edge. Callers have ALREADY
 * floored both endpoints (this does no authorization). Idempotent on
 * `idx_links_unique_edge`; emits `link.create.completed` only when a row was
 * actually inserted.
 */
export async function insertDependencyEdge(input: {
  edge: DependencyEdgeInput;
  workspaceId: string | null;
  createdBy: string;
  metadata?: Record<string, unknown>;
  attribution?: LinkAttribution;
}): Promise<{ inserted: number; linkId?: string }> {
  const { edge } = input;
  // THE door: the row and its `link.create.completed` commit together, and
  // a `blocked_by` row's Wait with them (R3b: it releases itself when its
  // blocker delivers).
  const written = await commitLinkWrite((tx) => insertEdgeIn(tx, input));
  const linkId = written.rows[0]?.id;
  if (!linkId) {
    await restampPrimaryMark(edge, input.metadata);
    await restampArmOption(edge, input.metadata);
  } else if (releaseOnOf(input.metadata)) {
    // Its BIRTH CHECK: a PR that merged (or closed) before the link was
    // made is judged now, not at the 5-minute safety net (best-effort,
    // never throws: the net finds it anyway).
    await wakeWaits(
      { subjects: [{ subjectType: "link", subjectId: linkId }] },
      { eventId: null }
    );
  }
  return { inserted: written.rows.length, ...(linkId ? { linkId } : {}) };
}

/** The insert of {@link insertDependencyEdge}, in the caller's transaction. */
async function insertEdgeIn(
  tx: LinkTransaction,
  input: Parameters<typeof insertDependencyEdge>[0]
): Promise<LinkWrite> {
  const { edge } = input;
  const write = await insertLinks(
    tx,
    [
      {
        workspaceId: input.workspaceId,
        fromType: edge.fromType as never,
        fromId: edge.fromId,
        toType: edge.toType as never,
        toId: edge.toId,
        linkType: edge.linkType,
        metadata: input.metadata ?? {},
        createdBy: input.createdBy,
      },
    ],
    { ...input.attribution, userId: input.createdBy }
  );
  for (const row of write.rows) {
    await bindBlockedByWait(tx, row, input.createdBy);
  }
  return write;
}

/** The edges whose `metadata.primary` names a goal's primary parent or pillar. */
function carriesPrimaryMark(linkType: string): boolean {
  return linkType === SERVES_LINK_TYPE || linkType === ADVANCES_LINK_TYPE;
}

/**
 * Re-linking an EXISTING goal edge (`serves` goal → goal, `advances`) with an
 * explicit `primary` boolean sets that one key on the stored row — how a
 * person moves a goal's primary parent or pillar (demote one, promote
 * another). The insert above is a no-op on an existing edge, so without this
 * a re-link carrying `primary` would report success and change nothing. Only
 * `primary` is merged: every other stored key (a criterion) is left as is.
 * The at-most-one rule was checked before this write (`validateServesEdge`,
 * `validateAdvancesEdge`), excluding this very pair.
 */
async function restampPrimaryMark(
  edge: DependencyEdgeInput,
  metadata: Record<string, unknown> | undefined
): Promise<void> {
  const primary = metadata?.[LINK_PRIMARY_KEY];
  if (typeof primary !== "boolean" || !carriesPrimaryMark(edge.linkType)) {
    return;
  }
  await db
    .update(links)
    .set({
      metadata: drizzleSql`${links.metadata} || jsonb_build_object(${LINK_PRIMARY_KEY}::text, ${primary}::boolean)`,
    })
    .where(
      and(
        eq(links.fromType, edge.fromType as never),
        eq(links.fromId, edge.fromId),
        eq(links.toType, edge.toType as never),
        eq(links.toId, edge.toId),
        eq(links.linkType, edge.linkType),
        liveLinkWhere()
      )
    );
}

/**
 * Re-linking an EXISTING `blocked_by` edge with an arm option (P5) sets that
 * one key on the stored row: a step re-planned onto another arm of the same
 * decision keeps its edge (and the decision its id). The option was checked
 * against the decision before this write ({@link validateArmEdge}).
 */
async function restampArmOption(
  edge: DependencyEdgeInput,
  metadata: Record<string, unknown> | undefined
): Promise<void> {
  const option = armOptionOf(metadata);
  if (!option || edge.linkType !== DEPENDENCY_LINK_TYPE) return;
  await db
    .update(links)
    .set({
      metadata: drizzleSql`${links.metadata} || jsonb_build_object(${DECISION_ARM_OPTION_KEY}::text, ${option}::text)`,
    })
    .where(
      and(
        eq(links.fromType, edge.fromType as never),
        eq(links.fromId, edge.fromId),
        eq(links.toType, edge.toType as never),
        eq(links.toId, edge.toId),
        eq(links.linkType, edge.linkType),
        liveLinkWhere()
      )
    );
}

/**
 * An arm (P5) is a `blocked_by` edge to a DECISION naming one of the options
 * it lists: the rule is {@link armOptionProblem} (`arm-option.ts`), read here
 * on the stored row. Anything else is refused in words.
 */
async function validateArmEdge(
  edge: DependencyEdgeInput,
  option: string
): Promise<DependencyRefusal | null> {
  const refuse = (error: string): DependencyRefusal => ({
    reason: "invalid_pair",
    httpStatus: 400,
    error,
  });
  if (edge.linkType !== DEPENDENCY_LINK_TYPE || edge.toType !== "entity") {
    return refuse(ARM_NOT_A_DECISION);
  }
  const [row] = await db
    .select({ type: entities.type, properties: entities.properties })
    .from(entities)
    .where(eq(entities.id, edge.toId))
    .limit(1);
  const problem = armOptionProblem(row, option);
  return problem ? refuse(problem) : null;
}

/**
 * A goal's `advances` edge (`links`, the outer row) is a pillar only while
 * the goal's project still `uses` that space. Read by both pillar readers
 * (`readGoalPrimary`, `readGoalPlacements`).
 */
export const pillarStillUsedSql = () =>
  drizzleSql`EXISTS (SELECT 1 FROM links u JOIN ${projectTracks} t ON t.project_id::text = u.from_id WHERE t.id::text = ${links.fromId} AND u.link_type = 'uses' AND u.from_type = 'project' AND u.to_type = 'workspace' AND u.to_id = ${links.toId} AND u.state = 'active' AND u.replaced_by_link_id IS NULL)`;

/**
 * THE primary reader: the end of goal `goalId`'s PRIMARY `linkType` edge
 * (`metadata.primary`), or `null` when it has none. For `advances`, only an
 * edge to a space the goal's project still `uses` counts (a pillar the
 * project dropped is no pillar). `except` leaves one end out (a re-link of
 * that very pair). Read by the one-primary rule here and by goal placement
 * (`services/tracks/goal-placement.ts`), so both mean the same edge.
 */
export async function readGoalPrimary(
  goalId: string,
  linkType: typeof SERVES_LINK_TYPE | typeof ADVANCES_LINK_TYPE,
  except?: { toType: string; toId: string }
): Promise<{ toType: string; toId: string } | null> {
  const [row] = await db
    .select({ toType: links.toType, toId: links.toId })
    .from(links)
    .where(
      and(
        liveLinkWhere(),
        eq(links.linkType, linkType),
        eq(links.fromType, "track"),
        eq(links.fromId, goalId),
        drizzleSql`(${links.metadata} ->> ${LINK_PRIMARY_KEY}) = 'true'`,
        except
          ? drizzleSql`NOT (${links.toType} = ${except.toType} AND ${links.toId} = ${except.toId})`
          : undefined,
        linkType === ADVANCES_LINK_TYPE ? pillarStillUsedSql() : undefined
      )
    )
    .limit(1);
  return row ?? null;
}

/**
 * Does project `projectId` have a parent other than `exceptId`? Every
 * project → project edge is its child's one parent, so any live one counts.
 */
async function hasOtherParentProject(
  projectId: string,
  exceptId: string
): Promise<boolean> {
  const parents = await neighbourProjects([projectId], "up");
  return parents.some((id) => id !== exceptId);
}

/** Does goal `edge.fromId` have a primary `linkType` edge to another end? */
async function hasOtherPrimary(
  edge: DependencyEdgeInput,
  linkType: typeof SERVES_LINK_TYPE | typeof ADVANCES_LINK_TYPE
): Promise<boolean> {
  return (
    (await readGoalPrimary(edge.fromId, linkType, {
      toType: edge.toType,
      toId: edge.toId,
    })) !== null
  );
}

/**
 * The link types that END by a RELEASE, never a delete (links plan L5,
 * decision 0180ee35): a dependency or a replacement that stops holding keeps
 * its row, with who, when and why (`releaseLinks`), and the pair can be
 * linked again. The other dependency types (`serves`, `advances`) still end
 * by a delete until their own PR (L7b).
 */
export const RELEASED_LINK_TYPES: ReadonlySet<string> = new Set([
  DEPENDENCY_LINK_TYPE,
  REPLACES_LINK_TYPE,
]);

/**
 * THE drop: a dependency edge stops holding. A `blocked_by` or `replaces`
 * edge is RELEASED (the row stays, `link.release.completed` owed in its
 * transaction, with `reason`); any other type is deleted (reason
 * `expresses_change`, owed `link.delete.completed`) until it converts.
 * `removed` counts the rows that stopped holding.
 */
export async function dropDependencyEdge(input: {
  edge: DependencyEdgeInput;
  userId: string;
  /** Why it stopped holding, in words (kept on a released row). */
  reason: string;
  attribution?: LinkAttribution;
}): Promise<{ removed: number }> {
  const written = await commitLinkWrite((tx) => dropEdgeIn(tx, input));
  return { removed: written.rows.length };
}

/** The drop of {@link dropDependencyEdge}, in the caller's transaction. */
async function dropEdgeIn(
  tx: LinkTransaction,
  input: Parameters<typeof dropDependencyEdge>[0]
): Promise<LinkWrite> {
  const actor = { ...input.attribution, userId: input.userId };
  const write = RELEASED_LINK_TYPES.has(input.edge.linkType)
    ? await releaseLinks(
        tx,
        { edge: input.edge },
        { actor, reason: input.reason.trim() || DROPPED_WITHOUT_REASON }
      )
    : await deleteLinks(
        tx,
        { edge: input.edge },
        { actor, reason: "expresses_change" }
      );
  // The dependent let it go first: its own release Wait (R3b) stops.
  await endBlockedByWaits(
    tx,
    write.rows.map((r) => r.id)
  );
  return write;
}

/**
 * Put `edge` in the place of `drop`, in ONE transaction: either the old edges
 * are gone and the new one stands, or nothing changed. The caller has ALREADY
 * validated `edge` ({@link validateDependencyEdge}); no authorization here.
 */
export async function replaceDependencyEdges(input: {
  drop: readonly DependencyEdgeInput[];
  edge: DependencyEdgeInput;
  workspaceId: string | null;
  userId: string;
  metadata?: Record<string, unknown>;
  /** Why the old edges stopped holding. */
  reason: string;
  attribution?: LinkAttribution;
}): Promise<void> {
  const { userId, attribution, reason } = input;
  await commitLinkWrite(async (tx) => {
    const writes: LinkWrite[] = [];
    for (const edge of input.drop) {
      writes.push(await dropEdgeIn(tx, { edge, userId, reason, attribution }));
    }
    writes.push(
      await insertEdgeIn(tx, {
        edge: input.edge,
        workspaceId: input.workspaceId,
        createdBy: userId,
        metadata: input.metadata,
        attribution,
      })
    );
    return mergeLinkWrites(...writes);
  });
}

/**
 * The reason a release records when its caller gave none: the older remove
 * argument (`removeBlockedBy*`, D6), accepted as a release with a warning
 * ({@link DROPPED_WITHOUT_REASON_WARNING}, on the governed door's `removed`
 * answer and on each per-id report built from it).
 */
export const DROPPED_WITHOUT_REASON = "Removed (no reason given)";

/** The warning a release with no reason answers with (see above). */
export const DROPPED_WITHOUT_REASON_WARNING = `Released with no reason given: the link keeps "${DROPPED_WITHOUT_REASON}" as its reason.`;

/** The existing row's id, for an idempotent re-link. */
async function existingLinkId(
  edge: DependencyEdgeInput
): Promise<string | null> {
  const [row] = await db
    .select({ id: links.id })
    .from(links)
    .where(
      and(
        liveLinkWhere(),
        eq(links.fromType, edge.fromType as never),
        eq(links.fromId, edge.fromId),
        eq(links.toType, edge.toType as never),
        eq(links.toId, edge.toId),
        eq(links.linkType, edge.linkType)
      )
    )
    .limit(1);
  return row?.id ?? null;
}

export type DependencyRefusal =
  | { reason: "invalid_pair"; httpStatus: 400; error: string }
  | { reason: "self_edge"; httpStatus: 400; error: string }
  | { reason: "cycle"; httpStatus: 400; error: string }
  | { reason: "not_found"; httpStatus: 403 | 404; error: string }
  | { reason: "forbidden"; httpStatus: 403; error: string };

/** The FROM (blocked / replacing) end's own workspace and owner. */
async function endpointHome(
  kind: string,
  id: string
): Promise<{ workspaceId: string | null; ownerId: string | null } | null> {
  if (kind === "entity") {
    const [r] = await db
      .select({ w: entities.workspaceId, o: entities.userId })
      .from(entities)
      .where(eq(entities.id, id))
      .limit(1);
    return r ? { workspaceId: r.w ?? null, ownerId: r.o ?? null } : null;
  }
  if (kind === "session") {
    const [r] = await db
      .select({ w: focusSessions.workspaceId, o: focusSessions.userId })
      .from(focusSessions)
      .where(eq(focusSessions.id, id))
      .limit(1);
    return r ? { workspaceId: r.w ?? null, ownerId: r.o ?? null } : null;
  }
  if (kind === "track") {
    const [r] = await db
      .select({ w: projects.workspaceId, o: projectTracks.userId })
      .from(projectTracks)
      .innerJoin(projects, eq(projects.id, projectTracks.projectId))
      .where(eq(projectTracks.id, id))
      .limit(1);
    return r ? { workspaceId: r.w ?? null, ownerId: r.o ?? null } : null;
  }
  if (kind === "project") {
    const [r] = await db
      .select({ w: projects.workspaceId, o: projects.userId })
      .from(projects)
      .where(eq(projects.id, id))
      .limit(1);
    return r ? { workspaceId: r.w ?? null, ownerId: r.o ?? null } : null;
  }
  return null;
}

/** How deep the cycle walk follows `blocked_by` (or `serves`) before giving up. */
const MAX_CYCLE_HOPS = 32;

/**
 * Would `from --blocked_by--> to` close a CYCLE — does `to` already wait,
 * through `blocked_by` edges of any kinds, on `from`? A cycle is a deadlock:
 * every unit in it waits on another that can never deliver first, so the edge
 * that closes one is refused at every door (the generic floor below and the
 * session door's `validateSessionBlocker`).
 *
 * The same walk answers it for `serves` (`walk: "serves"`): does goal `to`
 * already serve, through `serves` edges, goal `from`? A goal tree with a loop
 * would roll a goal up into itself.
 *
 * Walks `to`'s outgoing `walk` edges breadth-first, bounded by
 * {@link MAX_CYCLE_HOPS}. Measured limits: `replaces` edges are not walked (a
 * cycle closed only through a replacement is not seen), and a chain deeper
 * than the bound is not called a cycle. No authorization here — callers floor
 * both ends first, so the answer is a yes/no about units the caller may see.
 */
export async function closesDependencyCycle(
  edge: {
    fromType: string;
    fromId: string;
    toType: string;
    toId: string;
  },
  walk:
    typeof DEPENDENCY_LINK_TYPE | typeof SERVES_LINK_TYPE = DEPENDENCY_LINK_TYPE
): Promise<boolean> {
  const target = refKey({ kind: edge.fromType, id: edge.fromId });
  const start = { kind: edge.toType, id: edge.toId };
  const seen = new Set([refKey(start)]);
  let frontier: DependencyNodeRef[] = [start];
  for (let hop = 0; hop < MAX_CYCLE_HOPS && frontier.length; hop++) {
    const rows = await db
      .select({ toType: links.toType, toId: links.toId })
      .from(links)
      .where(
        and(
          liveLinkWhere(),
          eq(links.linkType, walk),
          or(
            ...frontier.map((r) =>
              and(eq(links.fromType, r.kind as never), eq(links.fromId, r.id))
            )
          )
        )
      );
    const next: DependencyNodeRef[] = [];
    for (const r of rows) {
      const ref = { kind: r.toType as string, id: r.toId };
      const k = refKey(ref);
      if (k === target) return true;
      if (seen.has(k)) continue;
      seen.add(k);
      next.push(ref);
    }
    frontier = next;
  }
  return false;
}

/** The refusal every door gives for a cycle — one sentence, one place. */
export const DEPENDENCY_CYCLE_ERROR =
  "This would make the two wait on each other: the blocker already waits, directly or through others, on the work you want to block. Remove one of those dependencies first.";

/** The refusal for a `serves` edge that would loop a goal into itself. */
export const SERVES_CYCLE_ERROR =
  "This goal cannot serve that one, because that goal already serves it, directly or through other goals.";

/** The refusal for a project placed under itself. */
export const PROJECT_SELF_PARENT_ERROR = "A project cannot be its own parent.";

/** The refusal for a project placed under one of its own sub-projects. */
export const PROJECT_CYCLE_ERROR =
  "This project cannot sit inside that one, because that one already sits inside it, directly or through other projects.";

/** The refusal for a project tree that would grow too deep. */
export const PROJECT_DEPTH_ERROR = `Projects nest at most ${PROJECT_TREE_MAX_LEVELS} levels deep, and this would go deeper. Pick a parent nearer the top.`;

/** The refusal for a second parent project. */
export const PROJECT_PARENT_TAKEN_ERROR =
  "A project has one parent. Change it with parentProjectId on the project.";

/** The governed link doors never write a project's parent. */
export const PROJECT_PARENT_DOOR_ERROR =
  "A project's parent is set on the project: pass parentProjectId when you create or update it (null clears it).";

/** The parents (`up`) or the sub-projects (`down`) of these projects. */
async function neighbourProjects(
  ids: string[],
  way: "up" | "down"
): Promise<string[]> {
  const rows = await db
    .select({ fromId: links.fromId, toId: links.toId })
    .from(links)
    .where(
      and(
        liveLinkWhere(),
        eq(links.linkType, SERVES_LINK_TYPE),
        eq(links.fromType, "project"),
        eq(links.toType, "project"),
        inArray(way === "up" ? links.fromId : links.toId, ids)
      )
    );
  return rows.map((r) => (way === "up" ? r.toId : r.fromId));
}

/** Levels from `id` (counted) to the end of its tree, one way; bounded. */
async function projectLevels(id: string, way: "up" | "down"): Promise<number> {
  let levels = 0;
  let frontier = [id];
  while (frontier.length > 0 && levels <= PROJECT_TREE_MAX_LEVELS) {
    levels++;
    frontier = [...new Set(await neighbourProjects(frontier, way))];
  }
  return levels;
}

/**
 * Would placing `childId` (with everything under it; `null` = a project not
 * created yet) under `parentId` make a tree deeper than
 * {@link PROJECT_TREE_MAX_LEVELS}? Counts every ancestor, also one the caller
 * cannot see: the limit is the tree's, and the refusal names no project.
 */
export async function projectTreeTooDeep(
  parentId: string,
  childId: string | null
): Promise<boolean> {
  const [above, below] = await Promise.all([
    projectLevels(parentId, "up"),
    childId ? projectLevels(childId, "down") : Promise.resolve(1),
  ]);
  return above + below > PROJECT_TREE_MAX_LEVELS;
}

/**
 * The `serves` checks the generic floor does not make, on CREATE, after the
 * endpoint floor (so nothing is read about a goal the caller cannot see):
 *
 *   - `metadata.criterionKey`, when given, is allowed only on a session →
 *     goal edge and must name one of the goal's criteria (`readCriteria`
 *     over `project_tracks.criteria`, the reader every goal surface uses);
 *   - a goal → goal edge must not close a loop of `serves` edges;
 *   - a project → project edge must not either, nor nest deeper than
 *     {@link PROJECT_TREE_MAX_LEVELS}, nor (when primary, as the project door
 *     always writes it) give the project a second parent.
 *
 * `null` = fine; otherwise the refusal.
 */
async function validateServesEdge(
  edge: DependencyEdgeInput,
  metadata: Record<string, unknown> | undefined
): Promise<DependencyRefusal | null> {
  const criterionKey = metadata?.criterionKey;
  if (criterionKey !== undefined) {
    if (edge.fromType !== "session") {
      return {
        reason: "invalid_pair",
        httpStatus: 400,
        error: "Only a session can name a criterion of the goal it serves.",
      };
    }
    if (typeof criterionKey !== "string" || criterionKey.trim() === "") {
      return {
        reason: "invalid_pair",
        httpStatus: 400,
        error: "The criterion must be named by its key.",
      };
    }
    const [goal] = await db
      .select({ criteria: projectTracks.criteria })
      .from(projectTracks)
      .where(eq(projectTracks.id, edge.toId))
      .limit(1);
    if (!readCriteria(goal?.criteria).some((c) => c.key === criterionKey)) {
      return {
        reason: "invalid_pair",
        httpStatus: 400,
        error: `The goal has no criterion with the key "${criterionKey}".`,
      };
    }
  }
  const primary = metadata?.[LINK_PRIMARY_KEY];
  if (primary !== undefined) {
    if (edge.fromType !== "track" && edge.fromType !== "project") {
      return {
        reason: "invalid_pair",
        httpStatus: 400,
        error:
          "Only a goal names a primary parent goal; a session serves without one.",
      };
    }
    if (typeof primary !== "boolean") {
      return {
        reason: "invalid_pair",
        httpStatus: 400,
        error: "primary is true or false.",
      };
    }
  }
  if (edge.fromType === "project") {
    if (await closesDependencyCycle(edge, SERVES_LINK_TYPE)) {
      return { reason: "cycle", httpStatus: 400, error: PROJECT_CYCLE_ERROR };
    }
    if (await projectTreeTooDeep(edge.toId, edge.fromId)) {
      return {
        reason: "invalid_pair",
        httpStatus: 400,
        error: PROJECT_DEPTH_ERROR,
      };
    }
    if (
      primary === true &&
      (await hasOtherParentProject(edge.fromId, edge.toId))
    ) {
      return {
        reason: "invalid_pair",
        httpStatus: 400,
        error: PROJECT_PARENT_TAKEN_ERROR,
      };
    }
    return null;
  }
  if (
    edge.fromType === "track" &&
    (await closesDependencyCycle(edge, SERVES_LINK_TYPE))
  ) {
    return { reason: "cycle", httpStatus: 400, error: SERVES_CYCLE_ERROR };
  }
  if (primary === true && (await hasOtherPrimary(edge, SERVES_LINK_TYPE))) {
    return {
      reason: "invalid_pair",
      httpStatus: 400,
      error: PRIMARY_PARENT_TAKEN_ERROR,
    };
  }
  return null;
}

/** The refusal for a second primary parent goal. */
export const PRIMARY_PARENT_TAKEN_ERROR =
  "This goal already has a primary parent goal. Make that link non-primary first (primary: false), or link this parent as non-primary.";

/** The refusal for a second primary pillar. */
export const PRIMARY_PILLAR_TAKEN_ERROR =
  "This goal already has a primary pillar. Make that one non-primary first (primary: false), or add this space as a non-primary pillar.";

/** The refusal for a pillar its goal's project does not use. */
export const PILLAR_NOT_USED_ERROR =
  "That space is not a pillar of the goal's project: link the project to the space first (synap_project_use_workspace), then say which goals advance it.";

/**
 * The `advances` checks, on CREATE, after the endpoint floor (the goal and
 * the space are both visible to the caller):
 *
 *   - the goal's PROJECT must `uses` that space — only a space linked to the
 *     project can be one of its pillars (founder decision 6, 2026-11-12);
 *   - `metadata.primary`, when given, is a boolean, and at most ONE of a
 *     goal's `advances` edges is primary.
 *
 * No same-space-as-home rule: the project's home space is one of its `uses`
 * edges like any other (`stampProjectHomeUse`).
 */
async function validateAdvancesEdge(
  edge: DependencyEdgeInput,
  metadata: Record<string, unknown> | undefined
): Promise<DependencyRefusal | null> {
  const primary = metadata?.[LINK_PRIMARY_KEY];
  if (primary !== undefined && typeof primary !== "boolean") {
    return {
      reason: "invalid_pair",
      httpStatus: 400,
      error: "primary is true or false.",
    };
  }
  const [used] = await db
    .select({ id: links.id })
    .from(links)
    .innerJoin(
      projectTracks,
      drizzleSql`${projectTracks.projectId}::text = ${links.fromId}`
    )
    .where(
      and(
        liveLinkWhere(),
        eq(projectTracks.id, edge.fromId),
        eq(links.linkType, "uses"),
        eq(links.fromType, "project"),
        eq(links.toType, "workspace"),
        eq(links.toId, edge.toId)
      )
    )
    .limit(1);
  if (!used) {
    return {
      reason: "invalid_pair",
      httpStatus: 400,
      error: PILLAR_NOT_USED_ERROR,
    };
  }
  if (primary === true && (await hasOtherPrimary(edge, ADVANCES_LINK_TYPE))) {
    return {
      reason: "invalid_pair",
      httpStatus: 400,
      error: PRIMARY_PILLAR_TAKEN_ERROR,
    };
  }
  return null;
}

/**
 * The endpoint floor. Returns the edge's workspace (the FROM end's) on
 * success. An invisible and a nonexistent endpoint get the identical refusal.
 *
 * WHO MAY WRITE THE EDGE: the edge changes the BLOCKED (FROM) end's derived
 * state — whether it is blocked, and so the next-hour picks of whoever works
 * on it — so the caller must be able to WRITE that end
 * (`assertWorkspaceWrite`: a write role in its workspace, or its owner when it
 * is pod-personal), not merely see it.
 *
 * CREATE floors BOTH ends on visibility: you cannot declare a dependency on
 * something you cannot see — and, once the caller may write it, refuses a
 * `blocked_by` that would close a cycle ({@link closesDependencyCycle}), and
 * makes the `serves` checks ({@link validateServesEdge}: the named criterion,
 * the goal loop) with the edge's `metadata`.
 * DELETE floors only the BLOCKED end: a blocker the
 * reader cannot see (`hidden` in the neighbourhood, its status never
 * revealed) would otherwise hold their unit forever with no way out — the
 * owner of the blocked end may always drop the edge.
 */
export async function validateDependencyEdge(
  edge: DependencyEdgeInput,
  userId: string,
  requestWorkspaceId: string | null = null,
  action: "create" | "delete" = "create",
  metadata?: Record<string, unknown>
): Promise<
  { ok: true; workspaceId: string | null } | ({ ok: false } & DependencyRefusal)
> {
  if (edge.linkType === SERVES_LINK_TYPE) {
    if (!isServesPair(edge.fromType, edge.toType)) {
      return {
        ok: false,
        reason: "invalid_pair",
        httpStatus: 400,
        error:
          "Only a session or a goal can serve a goal, and only a project can sit inside a project.",
      };
    }
  } else if (edge.linkType === ADVANCES_LINK_TYPE) {
    if (!isAdvancesPair(edge.fromType, edge.toType)) {
      return {
        ok: false,
        reason: "invalid_pair",
        httpStatus: 400,
        error: "Only a goal advances a space (goal --advances--> space).",
      };
    }
  } else if (
    !isWorkLinkType(edge.linkType) ||
    !isDependencyEndpointKind(edge.fromType) ||
    !isDependencyEndpointKind(edge.toType)
  ) {
    return {
      ok: false,
      reason: "invalid_pair",
      httpStatus: 400,
      error: `${edge.linkType} links connect two units of work (session, entity or track)`,
    };
  }
  // A PR release is the SESSION door's (`addSessionBlocker`): the owner
  // session of the PR is the blocker. Never stored here unchecked.
  if (action === "create" && metadata && RELEASE_ON_KEY in metadata) {
    return {
      ok: false,
      reason: "invalid_pair",
      httpStatus: 400,
      error:
        "releaseOn is set only on a session waiting on a session (synap_update_session addBlockedBySessionIds, or POST /links session → session).",
    };
  }
  if (edge.fromType === edge.toType && edge.fromId === edge.toId) {
    return {
      ok: false,
      reason: "self_edge",
      httpStatus: 400,
      error:
        edge.linkType === DEPENDENCY_LINK_TYPE
          ? "A unit of work cannot be blocked by itself"
          : edge.linkType === SERVES_LINK_TYPE
            ? edge.fromType === "project"
              ? PROJECT_SELF_PARENT_ERROR
              : "A goal cannot serve itself."
            : "A unit of work cannot replace itself",
    };
  }
  const refusal =
    action === "delete"
      ? await checkLinkEndpointVisible(
          edge.fromType,
          edge.fromId,
          userId,
          requestWorkspaceId
        )
      : await checkLinkEndpointsVisible(edge, userId, requestWorkspaceId);
  if (refusal) {
    return {
      ok: false,
      reason: "not_found",
      httpStatus: refusal.status,
      error: refusal.error,
    };
  }
  const home = await endpointHome(edge.fromType, edge.fromId);
  try {
    await assertWorkspaceWrite(db, userId, {
      workspaceId: home?.workspaceId ?? null,
      ownerId: home?.ownerId ?? null,
    });
  } catch (err) {
    return {
      ok: false,
      reason: "forbidden",
      httpStatus: 403,
      error:
        err instanceof Error
          ? err.message
          : "You cannot change what this waits on.",
    };
  }
  if (
    action === "create" &&
    edge.linkType === DEPENDENCY_LINK_TYPE &&
    (await closesDependencyCycle(edge))
  ) {
    return {
      ok: false,
      reason: "cycle",
      httpStatus: 400,
      error: DEPENDENCY_CYCLE_ERROR,
    };
  }
  const arm = action === "create" ? armOptionOf(metadata) : null;
  if (arm) {
    const armRefusal = await validateArmEdge(edge, arm);
    if (armRefusal) return { ok: false, ...armRefusal };
  }
  if (action === "create" && edge.linkType === SERVES_LINK_TYPE) {
    const servesRefusal = await validateServesEdge(edge, metadata);
    if (servesRefusal) return { ok: false, ...servesRefusal };
  }
  if (action === "create" && edge.linkType === ADVANCES_LINK_TYPE) {
    const advancesRefusal = await validateAdvancesEdge(edge, metadata);
    if (advancesRefusal) return { ok: false, ...advancesRefusal };
  }
  return {
    ok: true,
    // A project's parent edge carries NO space: its row and its events name
    // the parent, and a member of the child's space may not see that one. A
    // space-less event is read by its author only; the row is shown only to
    // a reader of both ends (`dropHiddenProjectEnds`).
    workspaceId: isProjectParentPair(edge.fromType, edge.toType)
      ? null
      : (home?.workspaceId ?? null),
  };
}

/** Validate + write, ungoverned — for doors whose write is already authorized. */
export async function writeDependencyLink(input: {
  edge: DependencyEdgeInput;
  userId: string;
  metadata?: Record<string, unknown>;
  attribution?: LinkAttribution;
}): Promise<
  | {
      ok: true;
      inserted: number;
      linkId: string | null;
      workspaceId: string | null;
    }
  | ({ ok: false } & DependencyRefusal)
> {
  const valid = await validateDependencyEdge(
    input.edge,
    input.userId,
    null,
    "create",
    input.metadata
  );
  if (!valid.ok) return valid;
  const written = await insertDependencyEdge({
    edge: input.edge,
    workspaceId: valid.workspaceId,
    createdBy: input.userId,
    metadata: input.metadata,
    attribution: input.attribution,
  });
  return {
    ok: true,
    inserted: written.inserted,
    linkId: written.linkId ?? (await existingLinkId(input.edge)),
    workspaceId: valid.workspaceId,
  };
}

/**
 * A project's parent is a change of the PROJECT, governed as `project/update`
 * (or `project/create`). A second way in through `link/create` would let an
 * agent's link rule place a project without the project's own review, and its
 * "already has a parent" answer would tell of a parent the caller cannot see.
 */
const PROJECT_PARENT_DOOR_REFUSAL: DependencyRefusal = {
  reason: "invalid_pair",
  httpStatus: 400,
  error: PROJECT_PARENT_DOOR_ERROR,
};

export type GovernedLinkResult =
  | {
      status: "created" | "exists";
      linkId: string | null;
      inserted: number;
    }
  | { status: "removed" | "absent"; removed: number; warning?: string }
  | {
      status: "proposed";
      proposalId: string;
      reviewPath?: string;
      reviewUrl?: string;
    }
  | { status: "denied"; reason: string }
  | ({ status: "refused" } & DependencyRefusal);

interface GovernedInput {
  edge: DependencyEdgeInput;
  /** The acting HUMAN (the agent's linked user on an agent door). */
  userId: string;
  /** Set on an agent door — the write is governed as that agent. */
  agentUserId?: string | null;
  /**
   * The write is ALREADY approved (a composite approval re-entering a door):
   * skip the gate, stamp the event with this proposal.
   */
  approvedProposalId?: string | null;
  requestWorkspaceId?: string | null;
  reasoning?: string;
  sessionId?: string | null;
  metadata?: Record<string, unknown>;
  /**
   * A removal: why the edge stops holding, kept on the released row (and on
   * the proposal, so its approval releases with the same words).
   */
  reason?: string;
  /** The door, for the undo receipt's log line. */
  door: string;
  /**
   * A framed view's server-resolved trust (`resolveViewTrust`), when the
   * write comes from one. An untrusted view's link proposes (clients F2).
   */
  issuer?: IssuerTrust;
}

/**
 * THE predicate: is this removal a RELEASE of a waiting session's blocker?
 * Yes when a SESSION's edge of a released type (`RELEASED_LINK_TYPES`:
 * `blocked_by`, `replaces`) stops holding. Such a removal keeps its row,
 * with who, when and why (L5), and changes only what that session waits on,
 * so it is a write of the session (founder, round 2, 18 Dec 2026: an agent
 * re-plans its own blockers): `checkPermissionOrPropose`
 * `releasesSessionBlocker` reads it at every rung (the key's grant, the
 * workspace role, the agent's capability limit and ladder). Any other type
 * (`serves`, `advances`), or a non-session waiting end, is still a
 * `link.delete` at every rung. The waiting end was already floored writable
 * by the caller (`validateDependencyEdge`). Pure: {@link releaseCoverOf}
 * reads what the cover needs.
 */
export function sessionBlockerRelease(
  edge: Pick<DependencyEdgeInput, "fromType" | "fromId" | "linkType">,
  action: "create" | "delete"
): { sessionId: string } | null {
  return action === "delete" &&
    edge.fromType === "session" &&
    RELEASED_LINK_TYPES.has(edge.linkType)
    ? { sessionId: edge.fromId }
    : null;
}

/** How far a link's create fact is looked for around the link's own birth. */
const CREATE_FACT_WINDOW_MS = 60 * 60 * 1000;

/**
 * Was this live edge set by an AGENT of `userId` (the acting one, or another
 * agent the same person made), and is it NOT armed to release on a pull
 * request? Read from the pod's records, never the caller: the agent is the
 * one its `link.create.completed` fact names (the link row's `created_by` is
 * the person an agent acts for), looked for around the link's own birth. A
 * person's edge, a PR-armed one, or one whose fact is not found reads as not
 * the agent's (fail closed: the release asks). No live edge: nothing to
 * release, so nothing to ask (the door answers `absent`).
 */
async function blockerSetByOwnAgent(
  edge: DependencyEdgeInput,
  userId: string,
  agentUserId: string
): Promise<boolean> {
  const [row] = await db
    .select({
      id: links.id,
      createdAt: links.createdAt,
      metadata: links.metadata,
    })
    .from(links)
    .where(
      and(
        liveLinkWhere(),
        eq(links.fromType, edge.fromType as never),
        eq(links.fromId, edge.fromId),
        eq(links.toType, edge.toType as never),
        eq(links.toId, edge.toId),
        eq(links.linkType, edge.linkType as never)
      )
    )
    .limit(1);
  if (!row) return true;
  if (releaseOnOf(row.metadata)) return false;
  const born = new Date(row.createdAt).getTime();
  // THE events read door: its window is the link's own birth.
  const [fact] = await readEvents(
    {
      types: ["link.create.completed"],
      since: new Date(born - CREATE_FACT_WINDOW_MS),
      until: new Date(born + CREATE_FACT_WINDOW_MS),
    },
    (ev) =>
      db
        .select({ agentUserId: ev.c.agentUserId })
        .from(ev.from)
        .where(
          and(
            ev.where,
            eq(ev.c.subjectType, "link"),
            eq(ev.c.subjectId, row.id)
          )
        )
        .limit(1)
  );
  const setter = fact?.agentUserId ?? null;
  if (!setter) return false;
  if (setter === agentUserId) return true;
  const [agent] = await db
    .select({ createdBy: users.createdByUserId, userType: users.userType })
    .from(users)
    .where(eq(users.id, setter))
    .limit(1);
  return agent?.userType === "agent" && agent.createdBy === userId;
}

/**
 * The release's cover for `checkPermissionOrPropose`, and whether an agent's
 * release must ASK. The key's grant is checked where the session update door
 * checks it (`sessionGrantWorkspaceId`: a project-only session counts in its
 * project's spaces, else its own space, null, which a pinned key never
 * covers). An agent applies a release on its own only when it re-plans ITS
 * OWN blockers (founder, round 2; the lead's default, overridable): it is on
 * the session's roster and the session is its person's
 * (`isOwnSessionBookkeeping`), and the edge was set by an agent of that
 * person, not by a person and not armed on a pull request
 * ({@link blockerSetByOwnAgent}). Any other agent release is a proposal
 * (`RELEASES_BLOCKER_NOT_ITS_OWN`), filed as `link/delete` with its reason,
 * so its approval releases.
 */
async function releaseCoverOf(
  input: GovernedInput,
  sessionId: string
): Promise<{ cover: SessionBlockerRelease; notItsOwn: boolean }> {
  const [session] = await db
    .select({
      workspaceId: focusSessions.workspaceId,
      projectId: focusSessions.projectId,
      metadata: focusSessions.metadata,
    })
    .from(focusSessions)
    .where(eq(focusSessions.id, sessionId))
    .limit(1);
  const grantWorkspaceId = session
    ? await sessionGrantWorkspaceId(session, {
        subjectType: "focus_session",
        action: "update",
        data: { id: sessionId },
      })
    : null;
  const cover = { sessionId, grantWorkspaceId };
  const agentUserId = input.agentUserId;
  if (!agentUserId) return { cover, notItsOwn: false };
  const own =
    (await isOwnSessionBookkeeping(db, {
      userId: input.userId,
      agentUserId,
      subjectType: "focus_session",
      action: "update",
      subjectId: sessionId,
    })) && (await blockerSetByOwnAgent(input.edge, input.userId, agentUserId));
  return { cover, notItsOwn: !own };
}

async function gate(
  input: GovernedInput,
  action: "create" | "delete",
  workspaceId: string | null
): Promise<
  { go: true; receiptId?: string } | { go: false; result: GovernedLinkResult }
> {
  if (input.approvedProposalId) return { go: true };
  // A removal of a session's RELEASED link type is a release of that
  // session's blocker: every rung judges it as the session's update (the one
  // predicate). Any other removal is judged as the delete it is.
  const release = sessionBlockerRelease(input.edge, action);
  const covered = release
    ? await releaseCoverOf(input, release.sessionId)
    : null;
  const perm = await checkPermissionOrPropose({
    userId: input.userId,
    agentUserId: input.agentUserId ?? undefined,
    workspaceId,
    subjectType: "link",
    action,
    ...(covered ? { releasesSessionBlocker: covered.cover } : {}),
    // An agent's release of a blocker that is not its own asks (rung 2.1,
    // its own reason); a person's `deny` rule still refuses it first.
    ...(covered?.notItsOwn
      ? {
          forcePropose: true,
          forcedForMemberReason: "RELEASES_BLOCKER_NOT_ITS_OWN",
        }
      : {}),
    ...(input.issuer ? { issuer: input.issuer } : {}),
    ...(input.sessionId ? { sessionId: input.sessionId } : {}),
    ...(input.reasoning?.trim() ? { reasoning: input.reasoning.trim() } : {}),
    data: {
      title: linkProposalTitle(input.edge),
      fromType: input.edge.fromType,
      fromId: input.edge.fromId,
      toType: input.edge.toType,
      toId: input.edge.toId,
      linkType: input.edge.linkType,
      ...(input.metadata ? { metadata: input.metadata } : {}),
      ...(action === "delete" && input.reason?.trim()
        ? { reason: input.reason.trim() }
        : {}),
    },
  });
  if ("denied" in perm && perm.denied) {
    return { go: false, result: { status: "denied", reason: perm.reason } };
  }
  if ("proposalId" in perm) {
    return {
      go: false,
      result: {
        status: "proposed",
        proposalId: perm.proposalId,
        ...(perm.reviewPath ? { reviewPath: perm.reviewPath } : {}),
        ...(perm.reviewUrl ? { reviewUrl: perm.reviewUrl } : {}),
      },
    };
  }
  return {
    go: true,
    receiptId: "granted" in perm ? perm.autoApprovedProposalId : undefined,
  };
}

/**
 * THE governed create: floor → `checkPermissionOrPropose` (`link/create`, in
 * the edge's workspace) → write → undo receipt. An agent write either applies
 * (auto-approved, with a receipt) or files a `link/create` proposal whose
 * approval is applied by {@link applyApprovedDependencyLink}.
 */
export async function governedDependencyLink(
  input: GovernedInput
): Promise<GovernedLinkResult> {
  if (isProjectParentPair(input.edge.fromType, input.edge.toType)) {
    return { status: "refused", ...PROJECT_PARENT_DOOR_REFUSAL };
  }
  const valid = await validateDependencyEdge(
    input.edge,
    input.userId,
    input.requestWorkspaceId ?? null,
    "create",
    input.metadata
  );
  if (!valid.ok) {
    const { ok: _ok, ...refusal } = valid;
    return { status: "refused", ...refusal };
  }
  const g = await gate(input, "create", valid.workspaceId);
  if (!g.go) return g.result;
  const attribution: LinkAttribution = {
    agentUserId: input.agentUserId,
    proposalId: input.approvedProposalId ?? g.receiptId,
    sessionId: input.sessionId,
  };
  const written = await insertDependencyEdge({
    edge: input.edge,
    workspaceId: valid.workspaceId,
    createdBy: input.userId,
    metadata: input.metadata,
    attribution,
  });
  await stampAutoApprovedCreate({
    receiptId: g.receiptId,
    record: written.linkId ? { linkIds: [written.linkId] } : {},
    door: input.door,
  });
  return written.linkId
    ? { status: "created", linkId: written.linkId, inserted: written.inserted }
    : {
        status: "exists",
        linkId: await existingLinkId(input.edge),
        inserted: 0,
      };
}

/**
 * THE governed removal (`link/delete`): a `blocked_by` / `replaces` edge is
 * RELEASED with `reason` (L5), another type deleted. Same floor; reports
 * absence honestly.
 */
export async function governedRemoveDependencyLink(
  input: GovernedInput
): Promise<GovernedLinkResult> {
  if (isProjectParentPair(input.edge.fromType, input.edge.toType)) {
    return { status: "refused", ...PROJECT_PARENT_DOOR_REFUSAL };
  }
  const valid = await validateDependencyEdge(
    input.edge,
    input.userId,
    input.requestWorkspaceId ?? null,
    "delete"
  );
  if (!valid.ok) {
    const { ok: _ok, ...refusal } = valid;
    return { status: "refused", ...refusal };
  }
  const g = await gate(input, "delete", valid.workspaceId);
  if (!g.go) return g.result;
  const { removed } = await dropDependencyEdge({
    edge: input.edge,
    userId: input.userId,
    reason: input.reason ?? DROPPED_WITHOUT_REASON,
    attribution: {
      agentUserId: input.agentUserId,
      proposalId: input.approvedProposalId ?? g.receiptId,
      sessionId: input.sessionId,
    },
  });
  // A release without words is accepted, and said so (D6).
  const noReason = !input.reason?.trim();
  return removed > 0
    ? {
        status: "removed",
        removed,
        ...(noReason ? { warning: DROPPED_WITHOUT_REASON_WARNING } : {}),
      }
    : { status: "absent", removed: 0 };
}

/**
 * Apply an APPROVED `link/create` | `link/delete` dependency proposal, floored
 * on the proposal's OWNER (`proposals.subjectUserId` — never the approver,
 * never the payload; see `applyApprovedBlockedBy` for why) against TODAY's
 * rows. Throws a reason string on refusal; nothing is written.
 */
export async function applyApprovedDependencyLink(input: {
  action: "create" | "delete";
  data: Record<string, unknown>;
  ownerUserId: string | null | undefined;
  proposalId: string;
}): Promise<{ ok: true; rows: number } | { ok: false; why: string }> {
  const d = input.data;
  if (
    typeof d.fromType !== "string" ||
    typeof d.fromId !== "string" ||
    typeof d.toType !== "string" ||
    typeof d.toId !== "string" ||
    !isWorkLinkType(d.linkType as string)
  ) {
    return { ok: false, why: "the proposal does not name a dependency edge." };
  }
  if (!input.ownerUserId) {
    return {
      ok: false,
      why: "the proposal records no owner (subject_user_id), so whose endpoints these are cannot be established.",
    };
  }
  const edge: DependencyEdgeInput = {
    fromType: d.fromType,
    fromId: d.fromId,
    toType: d.toType,
    toId: d.toId,
    linkType: d.linkType as WorkLinkType,
  };
  if (isProjectParentPair(edge.fromType, edge.toType)) {
    return { ok: false, why: PROJECT_PARENT_DOOR_ERROR };
  }
  const metadata =
    d.metadata && typeof d.metadata === "object" && !Array.isArray(d.metadata)
      ? (d.metadata as Record<string, unknown>)
      : undefined;
  const valid = await validateDependencyEdge(
    edge,
    input.ownerUserId,
    null,
    input.action,
    metadata
  );
  if (!valid.ok) {
    return {
      ok: false,
      why:
        input.action === "delete"
          ? `${valid.error}. The waiting end must still exist and be writable by the proposal's owner.`
          : `${valid.error}. Both ends must still exist and be visible to the proposal's owner, who must be able to write the waiting end.`,
    };
  }
  const attribution = { proposalId: input.proposalId };
  if (input.action === "delete") {
    const { removed } = await dropDependencyEdge({
      edge,
      userId: input.ownerUserId,
      // The words the removal was proposed with, else the approval itself.
      reason:
        typeof d.reason === "string" && d.reason.trim()
          ? d.reason
          : "Removal approved",
      attribution,
    });
    return { ok: true, rows: removed };
  }
  const written = await insertDependencyEdge({
    edge,
    workspaceId: valid.workspaceId,
    createdBy: input.ownerUserId,
    metadata,
    attribution,
  });
  return { ok: true, rows: written.inserted };
}

// ── The read side: derived blocked-ness for ANY kind ────────────────────────

/** How far `replaces` chains are followed (a chain longer than this is data rot). */
const MAX_REPLACEMENT_HOPS = 8;

export interface DependencyState {
  blocked: boolean;
  /**
   * The blockers still holding it up, after `replaces` following — open ones
   * and dropped ones (`dropped: true`, ended without delivering).
   */
  openBlockers: OpenBlocker[];
  /** Every declared blocker (outgoing `blocked_by`), open or cleared. */
  declared: DependencyNodeRef[];
}

const refKey = (r: DependencyNodeRef) => `${r.kind}:${r.id}`;

/**
 * A stored `blocked_by` row as THE rule reads it: its arm option and the PR
 * that releases it ({@link releaseOnOf}), no metadata.
 */
function asRuleEdge<T extends { metadata: unknown }>(
  row: T
): Omit<T, "metadata"> & { option?: string; releaseOn?: string } {
  const { metadata, ...edge } = row;
  const option = armOptionOf(metadata);
  const releaseOn = releaseOnOf(metadata);
  return {
    ...edge,
    ...(option ? { option } : {}),
    ...(releaseOn ? { releaseOn } : {}),
  };
}

/**
 * Follow `replaces` INTO `start` (`X --replaces--> blocker`), bounded by
 * {@link MAX_REPLACEMENT_HOPS}. Returns every `replaces` edge walked and adds
 * each replacement it reaches to `seen` (cycle-safe). THE one walk — the
 * one-node and the many-node readers both call it, so they cannot drift.
 */
export async function followReplacements(
  start: readonly DependencyNodeRef[],
  seen: Set<string>,
  reader: DependencyReader = db
): Promise<DependencyEdge[]> {
  const walked: DependencyEdge[] = [];
  let frontier: DependencyNodeRef[] = [...start];
  for (let hop = 0; hop < MAX_REPLACEMENT_HOPS && frontier.length; hop++) {
    const rows = await reader
      .select({
        fromType: links.fromType,
        fromId: links.fromId,
        toType: links.toType,
        toId: links.toId,
        linkType: links.linkType,
      })
      .from(links)
      .where(
        and(
          liveLinkWhere(),
          eq(links.linkType, REPLACES_LINK_TYPE),
          or(
            ...frontier.map((r) =>
              and(eq(links.toType, r.kind as never), eq(links.toId, r.id))
            )
          )
        )
      );
    walked.push(...rows);
    frontier = rows
      .map((r) => ({ kind: r.fromType as string, id: r.fromId }))
      .filter((r) => {
        const k = refKey(r);
        if (seen.has(k)) return false;
        seen.add(k);
        return true;
      });
  }
  return walked;
}

/**
 * How a dependency read sees SESSION endpoints: owner-only by default; a door
 * that reads a session through its human roster (the continuation packet)
 * passes `roster: true`, so a blocker it may see there keeps its name.
 */
export interface DependencyReadOptions {
  roster?: boolean;
  /**
   * Where the reads run: a caller inside a transaction (the `release_link`
   * effect, in its Wait's) passes its executor, so the read sees that
   * transaction and never waits on it. Default: the pod's `db`.
   */
  executor?: DependencyReader;
}

/** The one thing a dependency read needs of its executor. */
export type DependencyReader = Pick<typeof db, "select">;

async function readStates(
  refs: readonly DependencyNodeRef[],
  userId: string,
  opts: DependencyReadOptions = {}
): Promise<Map<string, DependencyNodeState>> {
  const reader = opts.executor ?? db;
  const out = new Map<string, DependencyNodeState>();
  const idsOf = (kind: string) => [
    ...new Set(refs.filter((r) => r.kind === kind).map((r) => r.id)),
  ];
  const access = scopedDb(AccessContext.operator({ userId }));

  const sessionIds = idsOf("session");
  if (sessionIds.length) {
    const visible = new Set(
      (
        await reader
          .select({ id: focusSessions.id })
          .from(focusSessions)
          .where(
            and(
              inArray(focusSessions.id, sessionIds),
              sessionReadableWhere({ userId, roster: opts.roster === true })
            )
          )
      ).map((r) => r.id)
    );
    const rows = await reader
      .select({
        id: focusSessions.id,
        status: focusSessions.status,
        title: focusSessions.title,
        goal: focusSessions.goal,
        closedNotDone: closedNotDoneRecordedSql(),
        skipped: notTakenRecordedSql(),
      })
      .from(focusSessions)
      .where(inArray(focusSessions.id, sessionIds));
    const found = new Map(rows.map((r) => [r.id, r]));
    for (const id of sessionIds) {
      const row = found.get(id);
      out.set(
        `session:${id}`,
        !row
          ? { missing: true }
          : {
              status: row.status ?? null,
              // "Delivered" = closed with the work done (`sessionClosedAs`).
              closedAs: sessionClosedAs(row.status, row.closedNotDone),
              // An arm not taken (P5): it holds none of its dependents.
              ...(row.skipped ? { skipped: true } : {}),
              title: resolveSessionTitle(row),
              hidden: !visible.has(id),
            }
      );
    }
  }

  const entityIds = idsOf("entity");
  if (entityIds.length) {
    const visible = new Set(
      (
        await reader
          .select({ id: entities.id })
          .from(entities)
          .where(
            and(inArray(entities.id, entityIds), access.predicate(entities))
          )
      ).map((r) => r.id)
    );
    const rows = await reader
      .select({
        id: entities.id,
        title: entities.title,
        status: entities.status,
        statusCategory: entities.statusCategory,
        properties: entities.properties,
        deletedAt: entities.deletedAt,
      })
      .from(entities)
      .where(inArray(entities.id, entityIds));
    const found = new Map(rows.map((r) => [r.id, r]));
    for (const id of entityIds) {
      const row = found.get(id);
      if (!row || row.deletedAt) {
        out.set(`entity:${id}`, { missing: true });
        continue;
      }
      // The kind's lifecycle COLUMNS are the truth (0319): the status and its
      // fixed category. A kind that declares no lifecycle has neither; its
      // free `status` property is then the only status there is.
      const propStatus = (row.properties as Record<string, unknown> | null)
        ?.status;
      const chosen = (row.properties as Record<string, unknown> | null)
        ?.chosenOption;
      out.set(`entity:${id}`, {
        status:
          row.status ?? (typeof propStatus === "string" ? propStatus : null),
        category: isLifecycleCategory(row.statusCategory)
          ? row.statusCategory
          : null,
        // A decision's pick, for an edge waiting on one of its arms (P5).
        ...(typeof chosen === "string" ? { chosenOption: chosen } : {}),
        title: row.title ?? null,
        hidden: !visible.has(id),
      });
    }
  }

  const trackIds = idsOf("track");
  if (trackIds.length) {
    const visible = new Set(
      (
        await reader
          .select({ id: projectTracks.id })
          .from(projectTracks)
          .where(
            and(
              inArray(projectTracks.id, trackIds),
              access.predicate(projectTracks)
            )
          )
      ).map((r) => r.id)
    );
    const rows = await reader
      .select({
        id: projectTracks.id,
        status: projectTracks.status,
        name: projectTracks.name,
      })
      .from(projectTracks)
      .where(inArray(projectTracks.id, trackIds));
    const found = new Map(rows.map((r) => [r.id, r]));
    for (const id of trackIds) {
      const row = found.get(id);
      out.set(
        `track:${id}`,
        !row
          ? { missing: true }
          : {
              status: row.status ?? null,
              title: row.name,
              hidden: !visible.has(id),
            }
      );
    }
  }
  return out;
}

/**
 * Is `node` blocked right now, and by what — for ANY dependency kind. Reads
 * the node's outgoing `blocked_by` edges, follows `replaces` into them
 * (bounded), batch-reads every far end's status, and hands the facts to the
 * ONE rule (`deriveOpenBlockers`). A blocker the reader cannot see is still a
 * blocker (`hidden`), never dropped; a failed read THROWS — it is never
 * folded into "not blocked".
 */
export async function readDependencyState(
  node: DependencyNodeRef,
  userId: string,
  opts: DependencyReadOptions = {}
): Promise<DependencyState> {
  const reader = opts.executor ?? db;
  const declaredRows = (
    await reader
      .select({
        id: links.id,
        fromType: links.fromType,
        fromId: links.fromId,
        toType: links.toType,
        toId: links.toId,
        linkType: links.linkType,
        metadata: links.metadata,
      })
      .from(links)
      .where(
        and(
          liveLinkWhere(),
          eq(links.fromType, node.kind as never),
          eq(links.fromId, node.id),
          eq(links.linkType, DEPENDENCY_LINK_TYPE)
        )
      )
  ).map(asRuleEdge);
  const edges: DependencyEdge[] = await markClosedReleases(
    declaredRows,
    reader
  );
  const declared: DependencyNodeRef[] = declaredRows.map((r) => ({
    kind: r.toType as string,
    id: r.toId,
  }));

  // Follow `replaces` INTO the frontier: `X --replaces--> blocker`.
  const seen = new Set(declared.map(refKey));
  edges.push(...(await followReplacements(declared, seen, opts.executor)));

  const refs = [...seen].map((k) => {
    const i = k.indexOf(":");
    return { kind: k.slice(0, i), id: k.slice(i + 1) };
  });
  const states = await readStates(refs, userId, opts);
  const openBlockers = deriveOpenBlockers(node, edges, (r) =>
    states.get(`${r.kind}:${r.id}`)
  );
  return { blocked: openBlockers.length > 0, openBlockers, declared };
}

/** Per node: is it blocked, and how many open units of work wait on it. */
export interface DependencyFacts {
  /**
   * Blockers still holding it up after `replaces` following
   * (`deriveOpenBlockers`) — open AND dropped.
   */
  openBlockers: number;
  /** The same blockers, each with its `dropped` mark and (when visible) name. */
  blockers: OpenBlocker[];
  /**
   * Dependents still OPEN by their own kind's rule that declare
   * `blocked_by` this node — "Unblocks N". A deleted dependent does not
   * count; one the reader cannot see still does (a number, never a name).
   */
  unblocks: number;
  /**
   * Every DECLARED blocker (its outgoing `blocked_by` edges, before
   * `replaces` following), open or cleared, whatever its kind:
   * {@link DependencyState.declared}, batched. The work graph draws its
   * cross-kind edges from it (a step waiting on a decision or a goal), with
   * the arm `option` an edge to a decision names (P5).
   */
  declared: Array<DependencyNodeRef & { option?: string }>;
}

/**
 * {@link readDependencyState} for MANY nodes at once — the same edges, the
 * same `replaces` following, the same batch state read and the ONE rule
 * (`deriveOpenBlockers`) — plus each node's open dependents. A bounded number
 * of queries whatever the node count (a list read, e.g. the lens page's
 * next-hour picks). A failed read THROWS; it is never folded into "free".
 */
export async function readDependencyFacts(
  nodes: readonly DependencyNodeRef[],
  userId: string
): Promise<Map<string, DependencyFacts>> {
  const out = new Map<string, DependencyFacts>();
  if (nodes.length === 0) return out;
  const nodeKey = (r: DependencyNodeRef) => `${r.kind}:${r.id}`;
  const byEnd = (end: "from" | "to") =>
    or(
      ...[...new Set(nodes.map((n) => n.kind))].map((kind) =>
        and(
          eq(end === "from" ? links.fromType : links.toType, kind as never),
          inArray(
            end === "from" ? links.fromId : links.toId,
            nodes.filter((n) => n.kind === kind).map((n) => n.id)
          )
        )
      )
    );
  const cols = {
    fromType: links.fromType,
    fromId: links.fromId,
    toType: links.toType,
    toId: links.toId,
    linkType: links.linkType,
  };
  const [declaredRows, dependentRows] = await Promise.all([
    db
      .select({ ...cols, id: links.id, metadata: links.metadata })
      .from(links)
      .where(
        and(
          liveLinkWhere(),
          byEnd("from"),
          eq(links.linkType, DEPENDENCY_LINK_TYPE)
        )
      )
      .then((rows) => rows.map(asRuleEdge)),
    db
      .select(cols)
      .from(links)
      .where(
        and(
          liveLinkWhere(),
          byEnd("to"),
          eq(links.linkType, DEPENDENCY_LINK_TYPE)
        )
      ),
  ]);
  const edges: DependencyEdge[] = await markClosedReleases(declaredRows, db);

  // Follow `replaces` INTO the blockers, bounded — the one-node read's helper.
  const blockers: DependencyNodeRef[] = declaredRows.map((r) => ({
    kind: r.toType as string,
    id: r.toId,
  }));
  const seen = new Set(blockers.map(nodeKey));
  edges.push(...(await followReplacements(blockers, seen)));
  const dependents = dependentRows.map((r) => ({
    kind: r.fromType as string,
    id: r.fromId,
  }));
  for (const d of dependents) seen.add(nodeKey(d));

  const refs = [...seen].map((k) => {
    const i = k.indexOf(":");
    return { kind: k.slice(0, i), id: k.slice(i + 1) };
  });
  const states = await readStates(refs, userId);
  const stateOf = (r: DependencyNodeRef) => states.get(nodeKey(r));

  for (const node of nodes) {
    const waiting = new Set<string>();
    for (const e of dependentRows) {
      if (e.toType !== node.kind || e.toId !== node.id) continue;
      const dep = { kind: e.fromType as string, id: e.fromId };
      const st = stateOf(dep);
      if (!st || st.missing) continue;
      if (isDependencyEnded(dep.kind, st.status, st.category)) continue;
      waiting.add(nodeKey(dep));
    }
    const blockers = deriveOpenBlockers(node, edges, stateOf);
    out.set(nodeKey(node), {
      openBlockers: blockers.length,
      blockers,
      unblocks: waiting.size,
      declared: declaredRows
        .filter((r) => r.fromType === node.kind && r.fromId === node.id)
        .map((r) => ({
          kind: r.toType as string,
          id: r.toId,
          ...(r.option ? { option: r.option } : {}),
        })),
    });
  }
  return out;
}

/**
 * For the relation doors that write WITHOUT a governance gate of their own
 * (capture's already-receipted materialize, `relations.batchCreate`): if
 * `type` is `blocks` / `depends_on`, write THE dependency edge instead and
 * return the relation-door-shaped result (`storedAs: "link"`); otherwise
 * `null` — the caller writes its relation as before. A refused endpoint
 * THROWS (the per-edge `try` of every caller reports it), never a silent skip.
 */
export async function writeRelationAsDependency(input: {
  type: string;
  sourceEntityId: string;
  targetEntityId: string;
  userId: string;
  metadata?: Record<string, unknown>;
  attribution?: LinkAttribution;
}): Promise<{
  id: string;
  status: "created" | "exists";
  storedAs: "link";
  inserted: number;
} | null> {
  const dependency = normaliseDependencyRelation(
    input.type,
    input.sourceEntityId,
    input.targetEntityId
  );
  if (!dependency) return null;
  const written = await writeDependencyLink({
    edge: {
      fromType: "entity",
      fromId: dependency.fromId,
      toType: "entity",
      toId: dependency.toId,
      linkType: dependency.linkType,
    },
    userId: input.userId,
    metadata: { ...(input.metadata ?? {}), relationType: input.type },
    attribution: input.attribution,
  });
  if (!written.ok) throw new Error(written.error);
  return {
    id: written.linkId ?? "",
    status: written.inserted > 0 ? "created" : "exists",
    storedAs: "link",
    inserted: written.inserted,
  };
}

/** The tRPC code for a dependency refusal — one mapping for every tRPC door. */
export function trpcCodeForDependencyRefusal(
  httpStatus: DependencyRefusal["httpStatus"]
): "BAD_REQUEST" | "FORBIDDEN" | "NOT_FOUND" {
  return httpStatus === 400
    ? "BAD_REQUEST"
    : httpStatus === 403
      ? "FORBIDDEN"
      : "NOT_FOUND";
}

/**
 * The dependency edge a relation reader's id names: the LINK id a relation
 * read returned (`storedAs: "link"`), or the relation id migration 0301 moved
 * (`metadata.migratedFromRelationId`). `null` when it names neither. No
 * authorization here — the caller hands the edge to a governed door, which
 * floors it.
 */
export async function findDependencyEdgeByRelationReadId(
  id: string
): Promise<DependencyEdgeInput | null> {
  const [row] = await db
    .select({
      fromType: links.fromType,
      fromId: links.fromId,
      toType: links.toType,
      toId: links.toId,
      linkType: links.linkType,
    })
    .from(links)
    .where(
      and(
        liveLinkWhere(),
        eq(links.linkType, DEPENDENCY_LINK_TYPE),
        or(
          eq(links.id, id),
          drizzleSql`${links.metadata}->>'migratedFromRelationId' = ${id}`
        )
      )
    )
    .limit(1);
  if (!row) return null;
  return {
    fromType: row.fromType as string,
    fromId: row.fromId,
    toType: row.toType as string,
    toId: row.toId,
    linkType: DEPENDENCY_LINK_TYPE,
  };
}
