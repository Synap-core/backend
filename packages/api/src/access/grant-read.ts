/**
 * W1e — the READ half of grant enforcement.
 *
 * `scopedDb` ANDs `grantReadPredicate(table)` onto every scoped read. When the
 * request carries a grant (`getRequestGrant`, entered by the key-auth doors),
 * a row is visible only if the grant permits `<subject>[.<kind>].read` on it,
 * within its workspace / project / entity sets. Effective = grant ∩ the
 * visibility floor: this clause only ever NARROWS.
 *
 * Every table registered in the visibility registry needs a grant subject here
 * (`GRANT_READ_SPECS`); the tripwire `grant-read-coverage` derives the set from
 * the registry, so a newly scoped table cannot be read by a granted key until
 * someone names its subject. Until then it FAILS CLOSED (zero rows), unless
 * the grant is the explicit full-access `*`.
 *
 * Narrowing a table has no column for (a workspace-restricted grant on a
 * table with no workspace column, a project-restricted grant on a table with
 * no project path) also fails closed.
 *
 * PROJECT REACH (app-permission plan 8189ae7c, W1, 19 Nov 2026). A grant
 * restricted to projects P reads the rows IN P: an entity filed in P (its
 * `belongs_to_project` edge, `projectLensWhere`), a session, view or goal
 * whose `project_id` is P, the project row itself, a proposal whose TARGET
 * is in P (`proposal-target-place.ts`), and what follows them (a body
 * follows its entity, an edge both of its ends, a session's room its
 * session, who is on a goal the goal). A channel is in P only as the room of
 * a session of P. Each table says so
 * in `projectReach`; a table without one still fails closed. THE FILING
 * RULE keeps this safe: filing a row into a project needs a write on that row
 * where it lives now, and a project write never covers the
 * `belongs_to_project` edge (grant-write-check.ts reads a row's project where
 * it lives now; a filing carries no project, `filesIntoProject`).
 *
 * SPACE REACH (founder "option 1", 2026-10-23). A grant restricted to spaces
 * X reads what a MEMBER of X reads there, not only the rows stamped with X: a
 * pod-wide person or company with a live role in X is X's data too, and so is
 * a pod-wide record filed FOR X (`home_workspace_id`, decision e1b59d38 "A",
 * 2026-10-30). The
 * tables whose member rule reaches past `workspace_id` say so in `spaceReach`
 * (entities, their facets, their bodies), built from the SAME space-keyed
 * builders the member floor uses (utils/project-scope.ts,
 * @synap/database facet-visibility.ts). The write gate (grant-write-check.ts)
 * checks the stored row's own workspace, except a ROLE write
 * (utils/role-write-grant.ts, D1 + founder decision 812ee060): checked in the
 * role's space, a shared role in the spaces it is granted to.
 */

import {
  db,
  getRequestGrant,
  inArray,
  isNull,
  namesSubject,
  or,
  podSharedFacetForSpacesWhere,
  uuidFromTextSql,
  type KeyGrant,
  type PersonGrant,
} from "@synap/database";
// Its own subpath: a test that mocks the `@synap/database` barrel must still
// load the real hook (a module-load call into a mock export broke 6 suites).
import {
  getRequestPersonGrant,
  getTurnChannelId,
  registerGrantReadProvider,
} from "@synap/database/grant-read-hook";
import {
  agentConfigs,
  apiKeys,
  personalities,
  artifacts,
  automationRuns,
  automations,
  boxRuns,
  hostJobs,
  devices,
  installationBindings,
  installations,
  cellInstances,
  channels,
  documents,
  entities,
  entityFacets,
  events,
  feeds,
  focusSessions,
  inboundDeliveries,
  inboxItems,
  intelligenceCommands,
  libraryGroups,
  links,
  mcpServers,
  messagingAccounts,
  notifications,
  playbookRuns,
  playbooks,
  profiles,
  projectTracks,
  projects,
  proposals,
  proposalSnoozes,
  trackParticipants,
  relationDefs,
  relations,
  rendererBindings,
  resourceShares,
  roles,
  secrets,
  sessionEvaluations,
  sessionRunners,
  sourceConfigs,
  sourceSubscriptions,
  codeHostLandings,
  documentBlockNames,
  handsOffWindows,
  tools,
  userPreferences,
  userResourceState,
  views,
  waits,
  eventOutbox,
  widgetDefinitions,
} from "@synap/database/schema";
import { and, eq, exists, not, sql, type SQL } from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core";
import {
  allowedQualifiers,
  isNarrowedScope,
  isPodPlaceSpaceList,
  NO_SPACE_ID,
  patternMatches,
  QUALIFIED_GRANT_SUBJECTS,
  type GrantScope,
} from "@synap/governance-policy/grants";
import { grantRequestKey } from "@synap/governance-policy";
import { parsePlace, placeSpaceIds } from "@synap-core/types/grants";
import {
  accessScopeWhere,
  exposureMemberWhere,
  VISIBLE_TO,
  homeSpaceDocumentInSpacesWhere,
  homeSpaceInSpacesMemberWhere,
  podSharedDocumentInSpacesWhere,
  projectLensWhere,
  spaceEntityBodyInSpacesWhere,
  roleInSpacesWhere,
} from "../utils/project-scope.js";
import {
  sessionCountsInSpacesWhere,
  sessionRoomCountsInSpacesWhere,
  sessionRoomInProjectsWhere,
} from "./session-counted-spaces.js";
import { proposalTargetInProjectsWhere } from "./proposal-target-place.js";
import { entityReadFloorArgs } from "./entity-read-floor-args.js";

export interface GrantReadSpec {
  /** The grant subject (governance spelling): `entity`, `document`, … */
  subject: string;
  idColumn?: AnyPgColumn;
  workspaceColumn?: AnyPgColumn;
  /** Qualified subjects: the kind columns (profile slug wins over legacy type). */
  kind?: { typeColumn: AnyPgColumn; profileIdColumn: AnyPgColumn };
  /**
   * How a project-restricted grant narrows this table: the rows IN one of
   * `projects` (projects table ids). Unset = a project pin reads none of it
   * (fails closed). `scope` is the grant scope being read, for a row that
   * follows ANOTHER table's grant (a channel follows its person).
   */
  projectReach?: (projects: string[], scope: GrantScope) => SQL;
  /**
   * What a space-restricted grant reaches BEYOND `workspaceColumn ∈ spaces`:
   * the rows a member of those spaces sees through a role (ORed with the
   * workspace match). Unset = the workspace match alone. `scope` is the
   * grant scope being read, for a row that follows ANOTHER table's grant
   * (a channel follows its person).
   */
  spaceReach?: (spaces: string[], scope: GrantScope, userId?: string) => SQL;
  /**
   * The rows the person owns or was given by name: in no space, a role that
   * follows their other seats (`PersonGrant.podFollowsSeats`) does not limit them.
   */
  mine?: (userId: string) => SQL;
  /**
   * The projects a row is FILED in, where a write on it asks the person's role
   * on each of them (`grantRequestsForWrite`). A person's role on such a project
   * limits the row further than their role in its space.
   */
  filed?: {
    /** The space a row in NO space is homed in: a person's role there answers. */
    home?: AnyPgColumn;
    in: (projects: string[]) => SQL;
  };
}

/** `subject` is folded to the grammar spelling (`relationDef` → `relation_def`). */
const spec = (
  subject: string,
  t: { id?: AnyPgColumn; workspaceId?: AnyPgColumn },
  extra: Partial<GrantReadSpec> = {}
): GrantReadSpec => ({
  subject: grantRequestKey(subject, "read").subject,
  idColumn: t.id,
  workspaceColumn: t.workspaceId,
  ...extra,
});

/** Grant subject of every scoped table. Keep in step with access/registry.ts. */
export const GRANT_READ_SPECS = new Map<object, GrantReadSpec>([
  [
    entities,
    spec("entity", entities, {
      kind: { typeColumn: entities.type, profileIdColumn: entities.profileId },
      // Filed in the project (`belongs_to_project`).
      projectReach: (ids) => projectLensWhere(entities.id, ids),
      mine: (u) =>
        or(
          eq(entities.userId, u),
          exposureMemberWhere(entities.id, u, [VISIBLE_TO])
        )!,
      filed: {
        home: entities.homeWorkspaceId,
        in: (ids) => projectLensWhere(entities.id, ids),
      },
      // (a) a live facet stamped in a granted space, (b) a pod-wide entity
      // wearing a live pod-wide facet whose role is granted to one, or (c) a
      // pod-wide entity whose HOME is one (decision e1b59d38 "A").
      spaceReach: (spaces) =>
        or(
          roleInSpacesWhere(entities.workspaceId, entities.id, spaces),
          homeSpaceInSpacesMemberWhere(entities.workspaceId, spaces)
        )!,
    }),
  ],
  [
    documents,
    spec("document", documents, {
      // A document follows its entity, as for a member: the pod-wide body of
      // a pod-shared entity of the spaces (decision B only, rv-security B-4),
      // of an entity homed in one (decision e1b59d38 "A"), or of an entity
      // STORED in one (a part follows its whole, decision 22226da5).
      spaceReach: (spaces) =>
        or(
          podSharedDocumentInSpacesWhere(
            documents.workspaceId,
            documents.id,
            spaces
          ),
          homeSpaceDocumentInSpacesWhere(
            documents.workspaceId,
            documents.id,
            spaces
          ),
          spaceEntityBodyInSpacesWhere(
            documents.workspaceId,
            documents.id,
            spaces
          )
        )!,
      // A body follows its entity: the document of a live entity filed in
      // one of the projects.
      projectReach: (ids) =>
        inArray(
          documents.id,
          db
            .select({ id: entities.documentId })
            .from(entities)
            .where(
              and(
                isNull(entities.deletedAt),
                projectLensWhere(entities.id, ids)
              )
            )
        ),
    }),
  ],
  // The names of a document's paragraphs (0617): a grant on the DOCUMENT.
  [
    documentBlockNames,
    spec("document", {}, { idColumn: documentBlockNames.documentId }),
  ],
  // An edge between a space entity and a pod-wide one is stamped with that
  // space (lib/relation-workspace-inherit.ts). Beyond it, a pod-wide edge
  // (no space to stamp) of ANY type whose BOTH ends the same scope reads in
  // the same space (`podWideLinkWhere`: CRM G17's works_at, generalized by
  // founder decision D4).
  [
    relations,
    spec("relation", relations, {
      spaceReach: (spaces, scope, userId) =>
        podWideLinkWhere(spaces, scope, userId),
      // An edge follows its entities: BOTH ends in one of the projects (the
      // project itself is in it, so an entity's `belongs_to_project` edge to
      // P is read with P). One end outside would name a record the project
      // does not hold.
      // PER PROJECT (review of #1197, as works_at per space): both ends in
      // the SAME project. Read over the union of a scope's projects, an
      // edge from a record of P to a record of Q came back, which a scope
      // per project never reads.
      projectReach: (ids) =>
        or(
          ...ids.map((id) =>
            and(
              projectLensWhere(relations.sourceEntityId, [id]),
              projectLensWhere(relations.targetEntityId, [id])
            )
          )
        )!,
    }),
  ],
  [
    entityFacets,
    spec("facet", entityFacets, {
      spaceReach: (spaces) => sharedRoleRowsInSpacesWhere(spaces),
    }),
  ],
  // A view pinned to or shared with the project (`views.project_id`, 0276).
  [
    views,
    spec("view", views, {
      projectReach: (ids) => inArray(views.projectId, ids),
    }),
  ],
  [
    projects,
    spec("project", projects, {
      projectReach: (ids) => inArray(projects.id, ids),
      filed: { in: (ids) => inArray(projects.id, ids) },
    }),
  ],
  [
    projectTracks,
    spec("track", projectTracks, {
      projectReach: (ids) => inArray(projectTracks.projectId, ids),
      filed: { in: (ids) => inArray(projectTracks.projectId, ids) },
    }),
  ],
  // No workspace of its own: a grant on the GOAL reads who is on it.
  [
    trackParticipants,
    spec(
      "track",
      {},
      {
        idColumn: trackParticipants.trackId,
        projectReach: (ids) =>
          inArray(
            trackParticipants.trackId,
            db
              .select({ id: projectTracks.id })
              .from(projectTracks)
              .where(inArray(projectTracks.projectId, ids))
          ),
      }
    ),
  ],
  // In a project when what it is ABOUT is (its target row), never by its
  // `project_id`, a provenance tag (`proposal-target-place.ts`).
  [
    proposals,
    spec("proposal", proposals, {
      projectReach: (ids) => proposalTargetInProjectsWhere(ids),
    }),
  ],
  // "Later" (0381): one person's setting aside of a request. No workspace of
  // its own: a grant on the REQUEST reads it; a space grant reads none.
  [
    proposalSnoozes,
    spec("proposal", {}, { idColumn: proposalSnoozes.proposalId }),
  ],
  // A project-only session (no space of its own) counts in its project's
  // spaces (founder, 18 Nov 2026: `session-counted-spaces.ts`, the one rule
  // the write doors also check).
  [
    focusSessions,
    spec("session", focusSessions, {
      spaceReach: (spaces) => sessionCountsInSpacesWhere(spaces),
      projectReach: (ids) => inArray(focusSessions.projectId, ids),
      filed: { in: (ids) => inArray(focusSessions.projectId, ids) },
    }),
  ],
  [sessionEvaluations, spec("session", sessionEvaluations)],
  // No id column (PK session × client key): a grant on the SESSION reads its
  // runners — who is attached to it — and nothing else.
  [sessionRunners, spec("session", {}, { idColumn: sessionRunners.sessionId })],
  [
    channels,
    spec("channel", channels, {
      // Which of its PERSON'S channels a key reads. The person's own floor
      // (`channelVisibilityWhere`: an outside conversation is private to
      // whoever has it) is ANDed with this, which only ever narrows it.
      // A channel bound to a person FOLLOWS the person here (channels wave,
      // founder decision 3, 2026-11-02): a key granted `channel.read` in a
      // space reads the channel of every record that SAME scope reads there,
      // as a document follows its entity. The channel's own stamp is not
      // enough: a person's external channel is pod-wide (no space).
      // A project-only session's own room follows its session the same way
      // (`session-counted-spaces.ts`).
      spaceReach: (spaces, scope) =>
        or(
          channelFollowsEntityWhere(scope),
          sessionRoomCountsInSpacesWhere(spaces)
        )!,
      // DELIBERATE DEFAULT (W1 review, 19 Nov 2026, until the founder
      // decides otherwise): under a project pin, ONLY the room of a session
      // filed in the project. `channels.project_id` is set with no grant
      // check (channel create / resolve doors), and a channel following its
      // record would hand an app pinned to P a person's whole external
      // email or WhatsApp history once that person is filed in P. Both fail
      // closed for a project pin.
      projectReach: (ids) => sessionRoomInProjectsWhere(ids),
    }),
  ],
  [events, spec("event", events)],
  // A Wait (0499): its history IS the `wait.*` events, so a grant on EVENTS
  // reads it (space-restricted: the Waits of the granted spaces). Its own id is
  // not an event's, so an id-restricted grant reads none. Owner floor: registry.ts.
  [waits, spec("event", { workspaceId: waits.workspaceId })],
  // An owed event (0502): the fact before (and after) its events row, whose
  // id it shares, so a grant on EVENTS reads it, an id-restricted one the
  // same facts. Owner floor: registry.ts.
  [eventOutbox, spec("event", eventOutbox)],
  [automations, spec("automation", automations)],
  [automationRuns, spec("automation", automationRuns)],
  [playbooks, spec("playbook", playbooks)],
  [playbookRuns, spec("playbook", playbookRuns)],
  // A box run (0356) is a run of a box skill: a grant on SKILLS reads them,
  // as an automation's runs follow the automation.
  [boxRuns, spec("skill", boxRuns)],
  // An installation (0409): a grant on INSTALLATIONS reads it, its bindings
  // and its host jobs (a binding or a job follows its installation, as an
  // automation's runs follow the automation). No AI preset names the subject
  // yet (presets.ts), so an agent key reads none until it is granted.
  [installations, spec("installation", installations)],
  [
    installationBindings,
    spec("installation", installationBindings, {
      idColumn: installationBindings.installationId,
    }),
  ],
  [
    hostJobs,
    spec("installation", hostJobs, { idColumn: hostJobs.installationId }),
  ],
  // A device (0461): what the person's tools are installed ON. A grant on
  // INSTALLATIONS reads the devices too (no subject of its own yet); an
  // id-restricted grant names installations, so it reads none.
  [devices, spec("installation", { workspaceId: devices.workspaceId })],
  [links, spec("link", links)],
  [tools, spec("tool", tools)],
  [mcpServers, spec("tool", mcpServers)],
  [cellInstances, spec("cell", cellInstances)],
  [widgetDefinitions, spec("widget", widgetDefinitions)],
  [rendererBindings, spec("renderer", rendererBindings)],
  [relationDefs, spec("relationDef", relationDefs)],
  [roles, spec("role", roles)],
  [artifacts, spec("artifact", artifacts)],
  [resourceShares, spec("share", resourceShares)],
  [intelligenceCommands, spec("command", intelligenceCommands)],
  [notifications, spec("notification", notifications)],
  [feeds, spec("feed", feeds)],
  [inboxItems, spec("inbox", inboxItems)],
  // The Library's groups (0328): owner-floored; their nullable workspaceId is
  // where Build files, NOT a read lens (registry.ts) — so no workspace column:
  // a space-restricted grant reads none (fails closed).
  [libraryGroups, spec("library", { id: libraryGroups.id })],
  [messagingAccounts, spec("messaging", messagingAccounts)],
  [sourceConfigs, spec("source", sourceConfigs)],
  [sourceSubscriptions, spec("source", sourceSubscriptions)],
  // What an inbound source received (0372): a grant on SOURCES reads it, over
  // the owner floor (registry.ts); a space grant reads the deliveries of the
  // sources that fire into its spaces.
  [inboundDeliveries, spec("source", inboundDeliveries)],
  // Where a person's GitHub installation brings its facts (0574): read under
  // SOURCES like the sources it serves. No id column (the key is the person and
  // the installation): an id-restricted grant reads none; a space grant reads
  // the landings in its spaces.
  [
    codeHostLandings,
    spec("source", { workspaceId: codeHostLandings.workspaceId }),
  ],
  // A person's hands-off windows (0595): no column a grant narrows by, so an
  // id- or space-restricted grant reads none.
  [handsOffWindows, spec("preference", {})],
  [userPreferences, spec("preference", {})], // no id / workspace column
  [userResourceState, spec("preference", {})], // no id / workspace column
  [agentConfigs, spec("agent", agentConfigs)],
  // A personality (0471): the person's roster of ways Synap AI works, read
  // under `agent` like the agents themselves. No id or workspace column a
  // grant narrows by: an id- or space-restricted grant reads none.
  [personalities, spec("agent", {})],
  // Credentials: never readable through a grant unless named explicitly.
  [secrets, spec("vault", secrets)],
  [apiKeys, spec("apiKey", apiKeys)],
]);

/**
 * The SHARED-role rows a member of `spaces` reads: a pod-wide facet whose role
 * is granted to one of them (decision B, space-keyed), on a pod-wide entity
 * (branch (b) of the entity reach) or on one STORED in one of them. A member
 * reads the role on a record of their space; an entity stored in a space
 * outside `spaces` lends its role row (properties, status) to nobody there
 * (rv-security B-1), as a shared role's row is stored pod-wide whatever its
 * entity's space. The facets `spaceReach` (GRANT_READ_SPECS), and where a key
 * may change a shared role (utils/role-write-grant.ts).
 */
export function sharedRoleRowsInSpacesWhere(spaces: readonly string[]): SQL {
  return and(
    podSharedFacetForSpacesWhere(spaces),
    inArray(
      entityFacets.entityId,
      db
        .select({ id: entities.id })
        .from(entities)
        .where(
          or(
            isNull(entities.workspaceId),
            inArray(entities.workspaceId, [...spaces])
          )
        )
    )
  )!;
}

/**
 * The channels bound to a live entity this scope reads (`contextObjectType =
 * 'entity'`), through the entity's OWN grant clause for the same scope: the
 * kinds it names, the spaces and their reach (a pod-wide person roled in a
 * granted space), its project and object pins. A scope that reads no entity
 * reaches no channel this way.
 */
export function channelFollowsEntityWhere(scope: GrantScope): SQL {
  const entityClause = grantReadClause(entities, scope);
  return and(
    eq(channels.contextObjectType, "entity"),
    exists(
      db
        .select({ one: sql`1` })
        .from(entities)
        .where(
          and(
            eq(entities.id, channels.contextObjectId),
            isNull(entities.deletedAt),
            entityClause
          )
        )
    )
  )!;
}

/**
 * The POD-WIDE edges a scope limited to `spaces` reads (founder decision D4,
 * pod session 171ed5f8, generalizing CRM G17's `works_at` rule, b7b7b6d6cf):
 * an edge with no space (`workspace_id` NULL: two pod-wide records have none
 * to stamp it with) of ANY relation type, when BOTH its ends are live records
 * this same scope reads (`grantReadClause(entities, scope)`: its kinds, its
 * spaces and their reach: a role worn there, a record filed for it). The edge
 * tells the app nothing about a record it may not read: an end it does not
 * read (another kind, another space, no role and no home there, trashed)
 * keeps the edge out. An edge stamped in a space stays the stamped rule's; a
 * cell edge (no entity end) never matches.
 *
 * The owner floor is not touched (registry.ts: a pod-wide edge stays private
 * to its author): this clause only NARROWS what that floor already gives, so
 * an edge another person wrote never reaches the app either. Each end must
 * also be one the PERSON reads under their own floor (`entityReadVisibleWhere`,
 * security review N3): a grant naming a space they no longer belong to never
 * names a record through an edge. Without the person (`userId`: the seams
 * pass it, scopedDb and the owner floor) no pod-wide edge is read.
 *
 * Before D4 only `works_at`, and only with one end wearing a role in the
 * space: an app granted a space never saw how two of its records (a client
 * and their company, two people it reads) were linked.
 *
 * PER SPACE (W3d, review finding 3 of #1196, pod knowledge 0245b542): a scope
 * naming several spaces is read as one scope per space, so BOTH ends are read
 * in the SAME space. Read once over the merged list, an edge between a record
 * read only through A and one read only through B was revealed, which
 * per-space scopes (every app grant before W2) never did.
 */
export function podWideLinkWhere(
  spaces: string[],
  scope: GrantScope,
  userId?: string
): SQL {
  // No person to read the ends under: no pod-wide edge (fail closed).
  if (!userId) return NONE;
  if (spaces.length > 1) {
    return or(
      ...spaces.map((space) =>
        podWideLinkWhere([space], { ...scope, workspaceIds: [space] }, userId)
      )
    )!;
  }
  // The ends this scope reads in this space AND the person reads under their
  // own floor (N3: a grant never reads past its person, e.g. a record of a
  // space they left). ONE uncorrelated set per space, hashed once by the
  // planner (S2), never an EXISTS per edge.
  const ends = db
    .select({ id: entities.id })
    .from(entities)
    .where(
      and(
        isNull(entities.deletedAt),
        grantReadClause(entities, scope),
        // = entityReadVisibleWhere(userId), built without importing it (see
        // entity-read-floor-args.ts).
        accessScopeWhere(entityReadFloorArgs(userId))
      )
    );
  return and(
    isNull(relations.workspaceId),
    inArray(relations.sourceEntityId, ends),
    inArray(relations.targetEntityId, ends)
  )!;
}

const NONE = sql`false`;

function kindClause(
  kinds: "all" | string[],
  k: NonNullable<GrantReadSpec["kind"]>
): SQL | undefined {
  if (kinds === "all") return undefined;
  if (kinds.length === 0) return NONE;
  return or(
    inArray(
      k.profileIdColumn,
      db
        .select({ id: profiles.id })
        .from(profiles)
        .where(inArray(profiles.slug, kinds))
    ),
    inArray(k.typeColumn, kinds)
  );
}

/** The grant clause for one table, or undefined when it adds no restriction. */
export function grantReadClause(
  table: object,
  grant: GrantScope,
  userId?: string,
  /**
   * A PERSON's role in its spaces: beyond them it reaches only rows in no
   * space (`spaceReach`). A row that sits in a space is that space's role's.
   */
  forPerson = false
): SQL | undefined {
  const s = GRANT_READ_SPECS.get(table);
  // No spec → no column a space/project/object limit could narrow: only an
  // unlimited `*` reads such a table (S1).
  if (!s)
    return grant.permissions.includes("*") && !isNarrowedScope(grant)
      ? undefined
      : NONE;

  const parts: Array<SQL | undefined> = [];
  if ((QUALIFIED_GRANT_SUBJECTS as readonly string[]).includes(s.subject)) {
    const kinds = allowedQualifiers(grant, s.subject, "read");
    if (!s.kind) return kinds === "all" ? undefined : NONE;
    parts.push(kindClause(kinds, s.kind));
  } else {
    const allowed = grant.permissions.some((p) =>
      patternMatches(p, { subject: s.subject, action: "read" })
    );
    if (!allowed) return NONE;
  }

  if (grant.workspaceIds) {
    if (!s.workspaceColumn) return NONE;
    if (grant.workspaceIds.includes(NO_SPACE_ID)) {
      // The POD PLACE (`[NO_SPACE_ID]`, decision 097415a5): the rows in NO
      // space, and only those. Never handed to `spaceReach` (no space reaches
      // through it); the reserved id beside anything else reads nothing (fail
      // closed, as `permits`).
      if (!isPodPlaceSpaceList(grant.workspaceIds)) return NONE;
      parts.push(isNull(s.workspaceColumn));
    } else {
      const spaces = [...grant.workspaceIds];
      const stamped = inArray(s.workspaceColumn, spaces);
      const reach = s.spaceReach?.(spaces, grant, userId);
      parts.push(
        reach
          ? or(
              stamped,
              forPerson ? and(isNull(s.workspaceColumn), reach) : reach
            )
          : stamped
      );
    }
  }
  if (grant.entityIds) {
    if (!s.idColumn) return NONE;
    parts.push(inArray(s.idColumn, [...grant.entityIds]));
  }
  if (grant.projectIds) {
    if (!s.projectReach) return NONE;
    parts.push(s.projectReach([...grant.projectIds], grant));
  }

  const defined = parts.filter((p): p is SQL => p !== undefined);
  if (defined.length === 0) return undefined;
  return defined.length === 1 ? defined[0] : and(...defined);
}

/**
 * The clause for a whole key grant: a row is visible when ANY scope makes it
 * visible on its own (OR of the per-scope clauses). A scope with no
 * restriction on this table lifts the clause entirely.
 */
export function keyGrantReadClause(
  table: object,
  grant: KeyGrant,
  userId?: string
): SQL | undefined {
  const clauses: SQL[] = [];
  for (const scope of grant.scopes) {
    const clause = grantReadClause(table, scope, userId);
    if (clause === undefined) return undefined;
    clauses.push(clause);
  }
  if (clauses.length === 0) return NONE;
  return clauses.length === 1 ? clauses[0] : or(...clauses);
}

/**
 * The ambient request's grant clause for `table` (undefined = no grant).
 *
 * A bounded AI-service turn also reads the ONE channel the pod signed it for
 * (`getTurnChannelId`, entered only by `authenticateIsDelegation`): its grant
 * names what the AI may read of the pod, never the conversation it answers
 * in, so without this the turn's own thread read as "Thread not found" though
 * the fence admits it (`isDelegationDoorAllowed`). Only that channel's row is
 * added; every caller ANDs this with the person's own channel floor.
 */
export function grantReadPredicate(
  table: object,
  userId?: string
): SQL | undefined {
  const grant = getRequestGrant();
  const person = getRequestPersonGrant();
  if (!grant && !person) return undefined;
  const turnChannel = table === channels ? getTurnChannelId() : undefined;
  const withTurn = (clause: SQL | undefined) =>
    turnChannel && clause ? or(clause, eq(channels.id, turnChannel)) : clause;
  // The key's grant AND the person's (team roles, `access/person-grant.ts`):
  // an agent never reads past its person's role.
  const clauses = [
    grant ? withTurn(keyGrantReadClause(table, grant, userId)) : undefined,
    person ? withTurn(personGrantReadClause(table, person, userId)) : undefined,
  ].filter((c): c is SQL => c !== undefined);
  if (clauses.length === 0) return undefined;
  return clauses.length === 1 ? clauses[0] : and(...clauses);
}

/**
 * The request's PERSON grant alone (team roles, 0597), for a read that is
 * bounded by the key's grant elsewhere (a fenced door) but must still follow
 * the person's role. Undefined when no person grant is in force.
 */
export function personGrantReadPredicate(
  table: object,
  userId?: string
): SQL | undefined {
  const person = getRequestPersonGrant();
  return person ? personGrantReadClause(table, person, userId) : undefined;
}

/**
 * The clause for a person's grant (team roles, 0597): each of their roles at
 * its place (`personKeyReadClause`). A table with no place column (preferences,
 * personalities…) is no space's: the role held at the POD decides it, by its
 * permissions alone (a key's space-limited scope reads none of it; a person
 * must still read their own preferences).
 */
export function personGrantReadClause(
  table: object,
  person: PersonGrant,
  userId?: string
): SQL | undefined {
  const s = GRANT_READ_SPECS.get(table);
  if (s && !s.workspaceColumn)
    return personScopeReadClause(
      table,
      { permissions: person.podPermissions },
      userId
    );
  const clause = personKeyReadClause(table, person, userId);
  // An event about a record FOLLOWS the record: a role that does not read
  // deals reads no deal's history (its title and fields ride in the event).
  if (table === events)
    return and(clause, eventSubjectReadWhere(person, userId));
  // A record's body FOLLOWS the record: a deal's notes are the deal's.
  if (table === documents)
    return and(clause, documentBodyReadWhere(person, userId));
  return clause;
}

/**
 * A person's role narrows reads ONLY along what it names, as it does writes
 * (`namesSubject`, founder 29 Dec 2026): a table whose subject the scope's
 * permissions do not name adds no clause, and the person's floor and base
 * decide. A key's grant is not this: it reads only what it names
 * (`keyGrantReadClause`).
 */
function personScopeReadClause(
  table: object,
  scope: GrantScope,
  userId?: string
): SQL | undefined {
  const s = GRANT_READ_SPECS.get(table);
  if (s && !namesSubject(scope.permissions, s.subject)) return undefined;
  return grantReadClause(table, scope, userId);
}

/**
 * What a person's roles let them read of a table, each role at ITS PLACE, the
 * nearest place answering for a row exactly as it does for a write on it
 * (`teamRoleWriteRefusal`; one table of cases pins both,
 * `team-role-places.cases.ts`):
 *
 *  - no role of theirs that can limit names the subject: no clause, in any of
 *    their places;
 *  - a role that does not name it reads everything IN ITS PLACE, as a default
 *    role does, and says nothing about their other places;
 *  - a role on a project a row is filed in limits it further, each of them: it
 *    never gives what the role in the row's space does not;
 *  - every row: the role in its space (a role the record wears in another
 *    space changes nothing), its home space when it sits in none, else the one
 *    at the pod;
 *  - a GUEST seat on a project answers only for a row in a place where they
 *    hold no other seat;
 *  - what sits in a space they own is never limited.
 *
 * A table whose rows are not filed (`GrantReadSpec.filed`: a write on them asks
 * the space alone) reads what any of the places gives.
 */
function personKeyReadClause(
  table: object,
  person: PersonGrant,
  userId?: string
): SQL | undefined {
  const s = GRANT_READ_SPECS.get(table);
  const { scopes } = person.grant;
  const names = (scope: GrantScope) =>
    !s || namesSubject(scope.permissions, s.subject);
  // `*` names everything and limits nothing: a default role never adds a clause.
  const guests = person.guestScopes ?? [];
  if (
    ![...scopes, ...guests].some(
      (x) => names(x) && !x.permissions.includes("*")
    )
  )
    return undefined;
  /** What a role reads, wherever; undefined: everything. */
  const reads = (permissions: readonly string[]) =>
    s && !namesSubject(permissions, s.subject)
      ? undefined
      : grantReadClause(table, { permissions }, userId);
  /** A seat on a project that sets no limit here: it lifts none either. */
  const limitsReadsOf = (scope: GrantScope) =>
    names(scope) && !scope.permissions.includes("*");
  const filed = s?.filed;
  if (!filed) {
    // Everything in the scope's place, or what its role reads there. Its space
    // answers (else the pod): a role on a project adds nothing to it. Rows that
    // sit in no space of their own are reached through a project alone.
    const places = scopes.filter(
      (x) => !x.projectIds?.length || (!s?.workspaceColumn && limitsReadsOf(x))
    );
    const clauses = places.map((scope) =>
      grantReadClause(
        table,
        names(scope) ? scope : { ...scope, permissions: ["*"] },
        userId,
        true
      )
    );
    if (clauses.includes(undefined)) return undefined;
    return clauses.length === 0 ? NONE : or(...clauses);
  }

  // The row's own space, or its home when it sits in none, where a write on it asks: the role of the seat held
  // there, else the one at the pod (in another space, or in none).
  const inSpaces = (spaces: readonly string[]) => {
    const own = inArray(s!.workspaceColumn!, [...spaces]);
    return filed.home
      ? or(
          own,
          and(isNull(s!.workspaceColumn!), inArray(filed.home, [...spaces]))
        )!
      : own;
  };
  // The spaces a scope names, through the one parse of its reach.
  const spacesOf = (x: GrantScope) => placeSpaceIds(parsePlace(x, "key"));
  const spaceScopes = scopes.filter((x) => spacesOf(x).length > 0);
  const seatedSpaces =
    person.seatedSpaceIds ?? spaceScopes.flatMap((x) => [...spacesOf(x)]);
  /** The row sits in no space where they hold a seat. */
  const unseated =
    seatedSpaces.length > 0
      ? sql`(${inSpaces(seatedSpaces)}) IS NOT TRUE`
      : sql`true`;
  /**
   * What their pod place lets through: a space where they hold no seat reads
   * with their pod seat's role; a record in NO space with the narrowest of
   * their space roles when the pod seat chose none, their own and shared-by-name
   * records aside. Undefined: everything (a role that names no such record).
   */
  const podReads = () => {
    const pod = reads(person.podPermissions);
    if (!person.noSpacePermissions || !s?.workspaceColumn) return pod;
    const narrowed = reads(person.noSpacePermissions);
    if (narrowed === undefined) return pod;
    const inNoSpace = sql`${s.workspaceColumn} IS NULL`;
    const noSpace = userId && s.mine ? or(s.mine(userId), narrowed) : narrowed;
    return or(
      and(inNoSpace, noSpace),
      and(sql`${s.workspaceColumn} IS NOT NULL`, pod ?? sql`true`)
    );
  };
  const byPlace = [
    ...spaceScopes.flatMap((x) => {
      const spaces = spacesOf(x).filter((id) => seatedSpaces.includes(id));
      return spaces.length === 0
        ? []
        : [and(inSpaces(spaces), reads(x.permissions))];
    }),
    and(unseated, podReads()),
  ];
  const place = or(...byPlace);
  const seats = scopes.filter(
    (x) => !!x.projectIds?.length && limitsReadsOf(x)
  );
  const owned = person.ownedSpaceIds ?? [];
  const limits = [...seats, ...guests].filter(names).flatMap((seat) => {
    const read = reads(seat.permissions);
    if (!read) return [];
    return [
      // A row in no project answers NULL to "filed in": it is not limited here.
      sql`(${and(
        filed.in([...seat.projectIds!]),
        guests.includes(seat) ? unseated : undefined,
        sql`(${read}) IS NOT TRUE`,
        owned.length > 0 ? sql`(${inSpaces(owned)}) IS NOT TRUE` : undefined
      )}) IS NOT TRUE`,
    ];
  });
  return and(place, ...limits);
}

/**
 * A document that is the body of a record is read only when every record it
 * is the body of is, under the same grant. Any other document passes.
 */
function documentBodyReadWhere(
  person: PersonGrant,
  userId?: string
): SQL | undefined {
  const record = personKeyReadClause(entities, person, userId);
  if (record === undefined) return undefined;
  return not(
    exists(
      db
        .select({ one: sql`1` })
        .from(entities)
        .where(
          and(
            eq(entities.documentId, documents.id),
            sql`(${record}) IS NOT TRUE`
          )
        )
    )
  );
}

/**
 * An event whose subject is a record is read only when the record is, under
 * the same grant (its kinds, its places). Any other event passes. A record
 * that no longer exists hides its events (fail closed).
 */
function eventSubjectReadWhere(person: PersonGrant, userId?: string): SQL {
  return or(
    sql`${events.subjectType} IS DISTINCT FROM 'entity'`,
    exists(
      db
        .select({ one: sql`1` })
        .from(entities)
        .where(
          and(
            eq(entities.id, uuidFromTextSql(sql`${events.subjectId}`)),
            personKeyReadClause(entities, person, userId)
          )
        )
    )
  )!;
}

// Database-level visibility helpers (e.g. ownerPrivateVisibleWhere) cannot
// import this module; they reach the same clause through the hook.
registerGrantReadProvider(grantReadPredicate);
