/**
 * W1 — the write half of grant enforcement.
 *
 * Called at the top of `checkPermissionOrPropose` (the one governed-write gate
 * every AI mutation already passes). When the request carries a grant
 * (`getRequestGrant`, entered by the three key-auth doors), the write must be
 * PERMITTED by it, or it is DENIED — never turned into a proposal: a reviewer
 * approving a write the key was never allowed to make would widen the grant.
 *
 * The request key is derived HERE, server-side, from the gate's own
 * subject/action plus the object's kind — a caller never names it:
 *   subject   = the gate subjectType, action = the gate action, both folded
 *               to the grant grammar's spelling by governance-policy
 *               `grantRequestKey` (focus_session → session, relationDef →
 *               relation_def, updateContent → update_content) — the same fold
 *               the read hook and the agent capability rung use; a door that
 *               folds (`transition` → update) is also permitted by a pattern
 *               naming it (`grantRequestKeys`)
 *   qualifier = for `entity`: the STORED kind of data.id / data.entityId
 *               (profiles.slug, then entities.type) whenever that row exists —
 *               never the caller's data.profileSlug, which on an update is the
 *               kind it converts TO (S7). A create (no row yet) uses
 *               data.profileSlug / data.type. A kind CONVERT (stored kind ≠
 *               data.profileSlug) must ALSO be permitted on the target kind.
 *               For a `capability` RUN: data.intent, the intent the DOOR
 *               read off the verb it resolved (`capability.publish_post.run`);
 *               a run with no intent (the raw provider proxy) has none, so
 *               only a grant on every intent permits it.
 *               For `event`: data.family, the observation namespace the
 *               door read off its type (`event.ci.create`).
 *   workspace = the gate's workspaceId on a create. On any other write,
 *               WHERE THE ROW SITS (`writeSpaceOf`), read from the stored
 *               row whatever space the door names, and where a move takes it
 *               (`movesTo`) besides. A key must be allowed in the space its
 *               door names as well. For a row in no space a key keeps the
 *               space its door names; a row it cannot read stays unknown
 *               (undefined) when none is named, which every pinned scope
 *               refuses. Since the POD PLACE (decision
 *               097415a5) a null space is a place a scope may hold
 *               (`[NO_SPACE_ID]`), so "unknown" is never folded into "none".
 *   entity    = data.id / data.entityId
 *   projects  = WHERE THE ROW LIVES NOW, never where a caller says it is or
 *               sends it (app-permission plan 8189ae7c, W1, "the filing
 *               rule"), first match wins:
 *                 1. a FILING (`filesIntoProject`, `project.file_entities`, a
 *                    `belongs_to_project` link or relation) carries no
 *                    project: a project write never covers the
 *                    `belongs_to_project` edge; filing needs a write on the
 *                    row where it lives now;
 *                 2. `storedProjectIds`, the row's projects as the DOOR read
 *                    them from the row itself (the gate's
 *                    `grantProjectIdIsStored`);
 *                 3. the stored row named by data.id / data.entityId, read
 *                    here: an entity's `belongs_to_project` edges, a
 *                    session's or a goal's `project_id`, a project itself;
 *                 4. a CREATE: where the new row lands (the gate's projectId,
 *                    else `data.projectId`).
 *               Anything else carries no project. The gate's projectId on a
 *               non-create write is the caller's LENS or a provenance tag
 *               (the X-Project-Id header, the agent's focus, a first-row
 *               fallback), never a place. No project → a project-restricted
 *               grant fails closed.
 */

import { isUuid } from "@synap-core/types/property-render";
import { packKinds } from "@synap-core/types/proposals/item-pack";
import { AsyncLocalStorage } from "node:async_hooks";
import {
  and,
  db,
  eq,
  getRequestGrant,
  isChange,
  type KeyGrant,
  runWithoutBoundingKey,
  storedSpaceOf,
  liveLinkWhere,
} from "@synap/database";
import {
  entities,
  focusSessions,
  links,
  profiles,
  liveRelationWhere,
  projects,
  projectTracks,
  relations,
} from "@synap/database/schema";
import { grantRequestKey, grantRequestKeys } from "@synap/governance-policy";
import {
  patternMatches,
  permits,
  type GrantRequest,
} from "@synap/governance-policy/grants";
import {
  covers,
  placeBeyondPodWideReads,
  spacesOfScopeRows,
} from "@synap-core/types/grants";
import { noteAccessRefusal } from "../services/access-requests/refusals.js";
import {
  filedRequestSentence,
  refusalRequestOf,
  type RefusalRequest,
} from "../services/access-requests/refusal-envelope.js";
import { isFencedGrant } from "../access/grant-door-fence.js";
import { sessionCountedSpaceIds } from "../access/session-counted-spaces.js";

export interface GrantWriteInput {
  subjectType: string;
  action: string;
  workspaceId?: string | null;
  projectId?: string | null;
  data?: Record<string, unknown> | null;
  /**
   * A NAMED permission that also permits this write (`namedPermissionPermits`):
   * the door's own act, asked for by name, when the gate's subject/action is
   * broader than what the person consented to. Set by the template-apply
   * filing (`package.install`, services/template-apply/propose.ts).
   */
  namedPermission?: NamedGrantPermission;
  /**
   * This write only STOPS something that runs (pausing an automation). It
   * files nothing, so {@link FENCED_KEY_NEVER_FILES} does not apply; the
   * grant still bounds it.
   */
  stopsOnly?: boolean;
  /**
   * This write FILES a row into a project, or takes it out of one (a
   * session's `projectId`, a record's `belongs_to_project` edge). It is
   * checked where the row lives now with NO project: a scope pinned to
   * projects never covers it, whatever it holds in them (the filing rule,
   * see the module doc).
   */
  filesIntoProject?: boolean;
  /**
   * The projects the row of this write is filed in, as the DOOR read them
   * from the stored row (a session's `project_id`, a proposal's target):
   * where it lives now. `null` = in none. Leave it out unless the door read
   * it from the row: a lens, a header or a provenance tag is never a place.
   */
  storedProjectIds?: readonly string[] | null;
  /**
   * Taking a project out of this PARENT, as somebody who edits the parent, is
   * judged where the parent sits: that act alone (`parentLeftBy`).
   */
  takesOutOfParent?: string;
  /**
   * Where this write MOVES the row: another space, or null for no space. Judged
   * besides where it sits now: both must allow.
   */
  movesTo?: string | null;
  /**
   * The door files THIS write as a proposal when the grant refuses it (an
   * agent on a `proposeBeyondGrant` door: a delete for good, a template
   * update, a history import). The proposal IS the ask, so no access
   * request is filed to widen the key: approving one would put the act
   * (a purge, `workspace.update`) into the AI's one limit for good.
   */
  proposedBeyondGrant?: boolean;
}

/** A door's named permission (`<subject>.<action>`) and the space it lands in. */
export interface NamedGrantPermission {
  subject: string;
  action: string;
  /** The space the write lands in; null = it makes a new one. */
  workspaceId: string | null;
}

/**
 * Does one scope hold the named permission for this write? Only a pattern
 * that NAMES the subject counts (`package.install`, `package.*`), never a bare
 * `*`: a key pinned to one space with `*` was never asked about this act. The
 * scope's space pin holds when the write lands in a space it names; a write
 * that makes a NEW space has none to check, so the pin cannot narrow it (the
 * person ticked the permission in the spaces they gave, and an app's grant is
 * always pinned). A scope pinned to projects or objects never holds it (fail
 * closed: a new space belongs to neither), nor does the pod place.
 */
export function namedPermissionPermits(
  grant: KeyGrant,
  named: NamedGrantPermission
): boolean {
  return grant.scopes.some((scope) => {
    if (scope.projectIds || scope.entityIds) return false;
    const holds = scope.permissions.some(
      (p) =>
        p.split(".")[0] === named.subject &&
        patternMatches(p, { subject: named.subject, action: named.action })
    );
    if (!holds) return false;
    // Where the scope reaches for a write, read through the ONE parse
    // (access model B, `packages/types/src/grants/reach.ts`).
    const place = placeBeyondPodWideReads(scope);
    if (!place) return false;
    // The pod place (decision 097415a5) never holds a named act: here null
    // means "makes a new space", and the pod place never makes a space nor
    // installs a package.
    if (place.kind === "podPlace") return false;
    if (place.kind === "unbounded" || named.workspaceId === null) return true;
    return place.ids.includes(named.workspaceId);
  });
}

/**
 * The machine-readable code of a write refused by the key's grant. A client
 * reads it (and `action`) instead of matching the sentence: Hub REST adds both
 * to every 403 that carries a denial this module produced
 * (`hub-protocol/_middleware/grant-denial-code.ts`).
 */
export const GRANT_DENIED = "GRANT_DENIED" as const;

/** One grant denial produced during a request: its words and the refused action. */
export interface GrantDenialRecord {
  /** The request key the grant did not allow, e.g. `workspace.update`, when named. */
  action?: string;
  /** The exact sentence `grantWriteDenial` returned. */
  message: string;
  /** The space the refused write was in, when the producer knows it. */
  workspaceId?: string | null;
  /** The app the refused key's grant names (`KeyGrant.clientId`), if any. */
  clientId?: string | null;
  /**
   * The access request this refusal filed (or merged into) for the key: the
   * refusal carries it (Approvals v2 wave 1, "every refusal carries the
   * request it filed"). Absent when nothing was filed (no key, an app's key,
   * a place refusal, "Not now") or the filing failed (logged).
   */
  request?: RefusalRequest | null;
}

const denialSink = new AsyncLocalStorage<GrantDenialRecord[]>();

/**
 * Run `fn` collecting every grant denial `grantWriteDenial` produces under it
 * into `sink`. Entered once per Hub REST request, so the door's 403 can carry
 * the structured code without any route re-deriving it from its words.
 */
export function runCollectingGrantDenials<T>(
  sink: GrantDenialRecord[],
  fn: () => T
): T {
  return denialSink.run(sink, fn);
}

/**
 * Record a grant denial worded outside `grantWriteDenial` (a door's own
 * sentence for the same refusal), so its 403 carries the code too.
 */
export function recordGrantDenial(
  message: string,
  action?: string,
  where?: {
    workspaceId?: string | null;
    clientId?: string | null;
    request?: RefusalRequest | null;
  }
): void {
  denialSink.getStore()?.push({
    message,
    ...(action ? { action } : {}),
    ...(where?.workspaceId ? { workspaceId: where.workspaceId } : {}),
    ...(where?.clientId ? { clientId: where.clientId } : {}),
    ...(where?.request ? { request: where.request } : {}),
  });
}

const str = (v: unknown): string | undefined =>
  typeof v === "string" && v.length > 0 ? v : undefined;

/** The project-membership edge (utils/project-scope.ts `BELONGS_TO_PROJECT`). */
const BELONGS_TO_PROJECT = "belongs_to_project";

/**
 * A stored entity's kind, its space (null = in no space) and the live
 * projects it is filed in; undefined = no row.
 */
async function storedEntity(
  entityId: string,
  withProjects: boolean
): Promise<
  | {
      kind: string | undefined;
      workspaceId: string | null;
      homeWorkspaceId: string | null;
      projectIds: string[];
    }
  | undefined
> {
  const [row] = await db
    .select({
      slug: profiles.slug,
      type: entities.type,
      workspaceId: entities.workspaceId,
      homeWorkspaceId: entities.homeWorkspaceId,
    })
    .from(entities)
    .leftJoin(profiles, eq(entities.profileId, profiles.id))
    .where(eq(entities.id, entityId))
    .limit(1);
  if (!row) return undefined;
  const kind = row.slug ?? row.type ?? undefined;
  const workspaceId = row.workspaceId ?? null;
  const homeWorkspaceId = row.homeWorkspaceId ?? null;
  if (!withProjects)
    return { kind, workspaceId, homeWorkspaceId, projectIds: [] };
  const filed = await db
    .select({ id: relations.targetEntityId })
    .from(relations)
    .innerJoin(projects, eq(projects.id, relations.targetEntityId))
    .where(
      and(
        eq(relations.type, BELONGS_TO_PROJECT),
        eq(relations.sourceEntityId, entityId),
        liveRelationWhere()
      )
    );
  return {
    kind,
    workspaceId,
    homeWorkspaceId,
    projectIds: [
      ...new Set(filed.map((f) => f.id).filter((id): id is string => !!id)),
    ],
  };
}

/**
 * The space a write's request is checked in. A create, and a run, land where the
 * gate says (null = in no space). A CHANGE of a stored row is judged where the row SITS (`stored`),
 * whatever space the door names; where a move takes it is a second request
 * (`GrantWriteInput.movesTo`).
 *
 * A row in NO space: a person's role is asked at the pod. A key keeps the space
 * its door names for one (a role that reaches it there, a session of a project),
 * and a door that names none means the pod place. No row read (`stored`
 * undefined): the space the gate names, else unknown, which every pinned scope
 * refuses.
 */
export function writeSpaceOf(
  action: string,
  gate: string | null | undefined,
  stored: string | null | undefined,
  forPerson = false
): string | null | undefined {
  if (action === "create") return gate ?? null;
  // A run of a playbook shared with a space happens in that space.
  if (!isChange(action)) return gate ?? stored;
  if (stored) return stored;
  if (stored === null && forPerson) return null;
  if (gate) return gate;
  return stored;
}

/** A stored goal's project; undefined = no row. */
async function storedTrackProject(
  trackId: string
): Promise<string | undefined> {
  if (!isUuid(trackId)) return undefined;
  const [row] = await db
    .select({ projectId: projectTracks.projectId })
    .from(projectTracks)
    .where(eq(projectTracks.id, trackId))
    .limit(1);
  return row?.projectId ?? undefined;
}

/** Is there a project with this id? */
async function projectExists(projectId: string): Promise<boolean> {
  if (!isUuid(projectId)) return false;
  const [row] = await db
    .select({ id: projects.id })
    .from(projects)
    .where(eq(projects.id, projectId))
    .limit(1);
  return !!row;
}

/**
 * The stored space of the parent this write takes a project out of; undefined
 * when it does anything else (another field, a new parent, no such link), which
 * is judged where the project itself sits.
 */
async function parentLeftBy(
  input: GrantWriteInput
): Promise<string | null | undefined> {
  const { id, parentProjectId, ...rest } = input.data ?? {};
  const parent = input.takesOutOfParent;
  if (
    !parent ||
    input.subjectType !== "project" ||
    input.action !== "update" ||
    input.movesTo !== undefined ||
    parentProjectId !== null ||
    typeof id !== "string" ||
    Object.values(rest).some((v) => v !== undefined)
  )
    return undefined;
  const [row] = await db
    .select({ workspaceId: projects.workspaceId })
    .from(links)
    .innerJoin(projects, eq(projects.id, parent))
    .where(
      and(
        liveLinkWhere(),
        eq(links.linkType, "serves"),
        eq(links.fromType, "project"),
        eq(links.fromId, id),
        eq(links.toType, "project"),
        eq(links.toId, parent)
      )
    )
    .limit(1);
  return row ? row.workspaceId : undefined;
}

/**
 * Does this stored session count in `spaceId` through its project
 * (`session-counted-spaces.ts`), beyond the space it sits in?
 */
async function sessionCountsIn(
  sessionId: string,
  spaceId: string
): Promise<boolean> {
  const [row] = await db
    .select({
      workspaceId: focusSessions.workspaceId,
      projectId: focusSessions.projectId,
      metadata: focusSessions.metadata,
    })
    .from(focusSessions)
    .where(eq(focusSessions.id, sessionId))
    .limit(1);
  return !!row && (await sessionCountedSpaceIds(row)).includes(spaceId);
}

/** A stored session's project (null = none); undefined = no row. */
async function storedSessionProject(
  sessionId: string
): Promise<string | null | undefined> {
  if (!isUuid(sessionId)) return undefined;
  const [row] = await db
    .select({ projectId: focusSessions.projectId })
    .from(focusSessions)
    .where(eq(focusSessions.id, sessionId))
    .limit(1);
  return row ? (row.projectId ?? null) : undefined;
}

/**
 * Does this write file a row into or out of a project? `filesIntoProject`
 * from the door, the filing door itself (`project/file_entities`), or a
 * `belongs_to_project` edge written or removed as a link or a relation.
 */
export function writeFilesIntoProject(input: GrantWriteInput): boolean {
  if (input.filesIntoProject) return true;
  const data = input.data ?? {};
  if (input.subjectType === "project" && input.action === "file_entities")
    return true;
  return (
    data.linkType === BELONGS_TO_PROJECT ||
    (input.subjectType === "relation" && data.type === BELONGS_TO_PROJECT)
  );
}

/**
 * Every server-derived request a grant must permit for this write: one, two
 * for a kind convert (the stored kind it leaves AND the kind it becomes), or
 * one per kind for a request over many records.
 */
export async function grantRequestsForWrite(
  input: GrantWriteInput,
  /**
   * The grant it is checked against, when known: the stored row's projects
   * are read only when one of its scopes is pinned to projects (no other
   * scope looks at them).
   */
  grant?: KeyGrant,
  opts: {
    /**
     * Asked of a PERSON's role, not of a key: a record in no space is its home
     * space's to answer, else the pod's (a home gives a key reading only).
     */
    forPerson?: boolean;
  } = {}
): Promise<GrantRequest[]> {
  const readsProjects =
    !grant || grant.scopes.some((scope) => !!scope.projectIds);
  const data = input.data ?? {};
  const { subject, action } = grantRequestKey(input.subjectType, input.action);
  const entityId = str(data.id) ?? str(data.entityId);
  const requestedKind = str(data.profileSlug) ?? str(data.type);
  let qualifier: string | undefined;
  let convertsTo: string | undefined;
  // Where the row lives now, read here (see the module doc): set for a
  // stored entity or session, else undefined (the door's own place).
  let storedProjectIds: string[] | null | undefined;
  // Where the row lives (its space), read for a write that is no create
  // (`writeSpaceOf`); undefined = not read or no row.
  let storedSpace: string | null | undefined;
  let roleRowSpace: string | null | undefined;
  if (subject === "entity") {
    const row = entityId
      ? await storedEntity(entityId, readsProjects)
      : undefined;
    const stored = row?.kind;
    qualifier = stored ?? requestedKind;
    if (stored && requestedKind && requestedKind !== stored)
      convertsTo = requestedKind;
    if (row && readsProjects)
      storedProjectIds = row.projectIds.length ? row.projectIds : null;
    storedSpace = row?.workspaceId;
    if (opts.forPerson) storedSpace = row?.workspaceId ?? row?.homeWorkspaceId;
    // A move of a ROLE's status changes the role's own row, not the record's.
    const roleRow =
      input.action === "transition" ? str(data.facetId) : undefined;
    if (roleRow) {
      roleRowSpace = await storedSpaceOf(db, "facet", roleRow);
      if (!opts.forPerson && roleRowSpace !== undefined)
        storedSpace = roleRowSpace;
    }
  } else if (subject === "session" && entityId && readsProjects) {
    const project = await storedSessionProject(entityId);
    if (project !== undefined) storedProjectIds = project ? [project] : null;
  } else if (subject === "track" && entityId && readsProjects) {
    const project = await storedTrackProject(entityId);
    if (project !== undefined) storedProjectIds = [project];
  } else if (
    subject === "project" &&
    entityId &&
    readsProjects &&
    (await projectExists(entityId))
  ) {
    storedProjectIds = [entityId];
  } else if (subject === "capability" && action === "run") {
    // Only a RUN is qualified by intent; a create/attach body's `intent` is
    // the caller's data, never the request key.
    qualifier = str(data.intent);
  } else if (subject === "event") {
    // The activity FAMILY the DOOR read off the observation's type
    // (`ci.workflow.completed` → `ci`); none → only an every-family grant.
    qualifier = str(data.family);
  }
  if (subject !== "entity" && isChange(action)) {
    // A role's row is named by `facetId`; `entityId` is the record wearing it.
    const rowId = subject === "facet" ? str(data.facetId) : str(data.id);
    if (rowId) storedSpace = await storedSpaceOf(db, subject, rowId);
    // A session filed in a project also counts in the project's spaces for a
    // key: the door names the one it found, kept only when it is one of them.
    if (
      subject === "session" &&
      rowId &&
      !opts.forPerson &&
      storedSpace &&
      input.workspaceId &&
      input.workspaceId !== storedSpace &&
      (await sessionCountsIn(rowId, input.workspaceId))
    )
      storedSpace = input.workspaceId;
  }
  // Where the row lives now (the module doc's order). The gate's projectId
  // and `data.projectId` say where a NEW row lands; on any other write they
  // are a lens or where the caller sends the row, never where it is.
  const createdIn =
    action === "create"
      ? (str(input.projectId) ?? str(data.projectId))
      : undefined;
  const projectIds: string[] | null = writeFilesIntoProject(input)
    ? null
    : input.storedProjectIds !== undefined
      ? input.storedProjectIds?.length
        ? [...input.storedProjectIds]
        : null
      : storedProjectIds !== undefined
        ? storedProjectIds
        : createdIn
          ? [createdIn]
          : null;
  const parentSpace = await parentLeftBy(input);
  const req: GrantRequest = {
    subject,
    qualifier: qualifier ?? null,
    action,
    workspaceId:
      parentSpace !== undefined
        ? (parentSpace ?? (opts.forPerson ? null : undefined))
        : writeSpaceOf(action, input.workspaceId, storedSpace, opts.forPerson),
    entityId: entityId ?? null,
    projectIds,
  };
  // Many records in one request: each of their kinds must be permitted.
  const kinds = subject === "entity" ? packKinds(input.action, data) : null;
  if (kinds) return kinds.map((kind) => ({ ...req, qualifier: kind }));
  const requests = convertsTo
    ? [req, { ...req, qualifier: convertsTo }]
    : [req];
  // A key: the space its door names must allow it too, not only the one the row
  // sits in. What a door does around the write (whose role it asks, where a
  // request is filed) happens in the space it names.
  const named = input.workspaceId;
  if (
    !opts.forPerson &&
    parentSpace === undefined &&
    isChange(action) &&
    storedSpace &&
    named &&
    named !== storedSpace
  )
    requests.push(...requests.map((r) => ({ ...r, workspaceId: named })));
  // The record AND the role's own row, each where it sits.
  if (opts.forPerson && roleRowSpace)
    requests.push({ ...req, workspaceId: roleRowSpace, projectIds: null });
  // Where a move takes the row must allow it too.
  // A project's new home travels in the write itself (`updateProjectCore`).
  const newHome = data.homeWorkspaceId;
  const movesTo =
    input.movesTo === undefined &&
    subject === "project" &&
    (newHome === null || typeof newHome === "string")
      ? newHome
      : input.movesTo;
  if (movesTo !== undefined)
    requests.push(...requests.map((r) => ({ ...r, workspaceId: movesTo })));
  return requests;
}

/** The server-derived request a grant is checked against (the stored kind's). */
export async function grantRequestForWrite(
  input: GrantWriteInput
): Promise<GrantRequest> {
  return (await grantRequestsForWrite(input))[0];
}

/**
 * The first request key the grant does not permit for this write, or null
 * when it permits every one (the named permission, then each request). Pure:
 * it records nothing, so a door may ASK before it decides (`grantWriteDenial`
 * is the one that refuses).
 */
export async function grantDeniedKey(
  input: GrantWriteInput,
  grant: KeyGrant
): Promise<{ key: string; workspaceId: string | null } | null> {
  if (
    input.namedPermission &&
    namedPermissionPermits(grant, input.namedPermission)
  )
    return null;
  // A door folded onto another action (`entity/transition` → update) is also
  // permitted by a pattern naming the door itself (`grantRequestKeys`).
  const actions = grantRequestKeys(input.subjectType, input.action).map(
    (k) => k.action
  );
  for (const req of await grantRequestsForWrite(input, grant)) {
    // ANY one scope must permit the WHOLE request on its own — scopes never
    // combine (one scope's kind with another's workspace is the cross product).
    if (
      grant.scopes.some((scope) =>
        actions.some((action) => permits(scope, { ...req, action }))
      )
    )
      continue;
    return {
      key: [req.subject, req.qualifier, req.action].filter(Boolean).join("."),
      workspaceId: req.workspaceId ?? null,
    };
  }
  return null;
}

/**
 * What a key limited to spaces may never file, whatever its grant holds
 * (decision 15d8816a): a skill, an automation or a playbook. Its
 * instructions, flow or stages run later AS the person, and what they do is
 * not checked against the key's spaces. Keyed by the grant grammar's subject;
 * the capture plan refuses the same steps in the same words, a playbook's
 * change included (`fenceCaptureGraphOperations`).
 */
export const FENCED_KEY_NEVER_FILES = {
  skill:
    "A key limited to spaces cannot file a skill: an agent would follow it as you, beyond those spaces.",
  automation:
    "A key limited to spaces cannot file an automation: it would run as you, beyond those spaces.",
  playbook:
    "A key limited to spaces cannot file a playbook: its steps would run as you, beyond those spaces.",
} as const;

/**
 * The acts that FILE one ({@link FENCED_KEY_NEVER_FILES}): a create, or a
 * change of a skill or an automation. A change of a playbook stays with the
 * grant: a pod app edits a step of a playbook in its own space with the
 * `playbook.update` the person gave it by name (site-crm, site-content-studio
 * "edit a step of one of your processes"), and a new playbook is refused.
 */
const FILING_ACTIONS: Readonly<
  Record<keyof typeof FENCED_KEY_NEVER_FILES, ReadonlySet<string>>
> = {
  skill: new Set(["create", "update"]),
  automation: new Set(["create", "update"]),
  playbook: new Set(["create"]),
};

/**
 * The refusal of a fenced key filing a skill, an automation or a playbook
 * ({@link FENCED_KEY_NEVER_FILES}), on every door that passes the gate's rung
 * 0; null otherwise (a key not limited to spaces included). Before the grant's own patterns and its named
 * permissions: no pattern a fenced key holds lets it through.
 */
function fencedFilingDenial(
  input: GrantWriteInput,
  grant: KeyGrant
): { key: string; message: string } | null {
  if (!isFencedGrant(grant) || input.stopsOnly) return null;
  // Limited to spaces only: a scope with no space, project or object pin (the
  // AI preset's shape) holds these inside the pod, where governance decides
  // apply or ask (founder, 17 Dec 2026; `ai-preset.tripwire`).
  if (grant.scopes.some((scope) => spacesOfScopeRows(scope) === "anywhere"))
    return null;
  const { subject, action } = grantRequestKey(input.subjectType, input.action);
  if (!Object.hasOwn(FENCED_KEY_NEVER_FILES, subject)) return null;
  const kind = subject as keyof typeof FENCED_KEY_NEVER_FILES;
  if (!FILING_ACTIONS[kind].has(action)) return null;
  return { key: `${subject}.${action}`, message: FENCED_KEY_NEVER_FILES[kind] };
}

/**
 * null when the write may proceed (no grant, or the grant permits it); a
 * denial reason otherwise. `grant` defaults to the request's ambient grant.
 */
export async function grantWriteDenial(
  input: GrantWriteInput,
  grant: KeyGrant | undefined = getRequestGrant()
): Promise<string | null> {
  if (!grant) return null;
  // Never widenable, so no access request is filed for it.
  const fenced = fencedFilingDenial(input, grant);
  if (fenced) {
    recordGrantDenial(fenced.message, fenced.key, {
      workspaceId: input.workspaceId ?? null,
      clientId: grant.clientId ?? null,
    });
    return fenced.message;
  }
  const denied = await grantDeniedKey(input, grant);
  if (!denied) return null;
  const heldElsewhere = grantHoldsAnywhere(grant, denied.key);
  const base = `This key's grant does not allow "${denied.key}"${
    denied.workspaceId
      ? ` in workspace ${denied.workspaceId}`
      : // The permission is there; the place is what refuses it.
        heldElsewhere
        ? " outside the spaces, projects or records it is limited to"
        : ""
  }.`;
  // Access P3 (founder decision 3): a permission this key holds NOWHERE is
  // recorded and files the key's ONE request to widen it. A key that holds it
  // in other places was refused where, not what: no request (places are the
  // key's page). The refusal AWAITS the filing, so it always CARRIES the
  // request when filing succeeds (Approvals v2 wave 1: the agent hands the
  // person a link instead of "I can't"; one shape, whatever the load, no
  // timer). A failed filing never fails the refusal: it resolves null (logged
  // in `noteAccessRefusal`), and the sentence still names the permission.
  // A write the door files as a proposal instead files no request: the
  // proposal is the ask (`proposedBeyondGrant`).
  const file = () =>
    noteAccessRefusal({
      // The calling key, read inside (`getRequestApiKeyId`).
      keyId: undefined,
      permissions: [denied.key],
      door: "write",
      app: !!grant.clientId,
    });
  // A READ check files nothing on a delegated turn's bounding key: a turn's
  // background reads are refused every turn (`GET /lifecycle`).
  const requestId =
    input.proposedBeyondGrant || heldElsewhere
      ? null
      : await (input.action === "read" ? runWithoutBoundingKey(file) : file());
  const request = requestId ? refusalRequestOf(requestId) : null;
  const message = request ? `${base} ${filedRequestSentence(request)}` : base;
  recordGrantDenial(message, denied.key, {
    workspaceId: denied.workspaceId,
    clientId: grant.clientId ?? null,
    request,
  });
  return message;
}

/** Does any scope of the grant hold this permission, in any place? */
function grantHoldsAnywhere(grant: KeyGrant, key: string): boolean {
  return grant.scopes.some((scope) =>
    scope.permissions.some((p) => {
      try {
        return covers(p, key);
      } catch {
        return false;
      }
    })
  );
}
