/**
 * What a capture graph from a SPACE-LIMITED key may file (issue 314a6554
 * sibling, 2026-10-28).
 *
 * `submitCaptureGraph` files one composite proposal from caller data (Hub
 * `POST /capture/graph`, MCP `synap_capture`), and approval materializes every
 * op AS the person: entities, relations, role facets, channel binds, and plan
 * steps (skills, automations, rules, playbooks, views, sessions, documents,
 * projects, links, updates). No op passed the gate, so a pod app granted one
 * space could propose a skill, an automation, or records in a space it was
 * never granted.
 *
 * For a fenced key (`isFencedGrant`) the graph now files only what the key's
 * governed doors would file, checked with the gate's rung 0
 * (`grantWriteDenial`). ALLOWLIST, never a denylist:
 *
 *  - `create_entity`: lands in the graph's space. An op with no per-op pin is
 *    PINNED there (`targetWorkspaceId`, the materializer's existing per-op
 *    placement), since an unpinned pod-default kind would otherwise land
 *    pod-wide, outside every space grant. Checked as
 *    `entity.<kind>.create` in that space (and its project).
 *  - `create_entity` with `existingEntityId` links a record that already
 *    exists: the key must be able to update it (`entity.<stored kind>.update`
 *    in its stored space), as an edit through `PATCH /entities/:id` would.
 *  - `create_relation`: `relation.create` in the graph's space, between two
 *    records of this graph (each one checked above), never a raw record id.
 *
 *  - plan steps (sessions, documents, links, views, cells, kinds, lifecycles,
 *    renderers, rules), each checked on its own door's key in the space it
 *    lands in (an unpinned step is pinned to the graph's space), or refused
 *    with its reason (`fenceCaptureGraphOperations`'s arms).
 *
 * Refused for a fenced key: inline role `facets` (the attach door's shared-role
 * rules do not map here), channel `bindings`, a new space.
 * A new project or a goal is a pod-level row: refused for a key LIMITED TO
 * SPACES, and for any other key checked on its door's own key with no space
 * (`project.create`, `track.create`).
 * Refused for a key LIMITED TO SPACES (decision 15d8816a): every skill or
 * automation, created or changed, and every new playbook: its instructions,
 * flow or stages run later AS the person, and what they do is not checked
 * against the key's spaces. The refusal is the gate's own rung 0
 * (`FENCED_KEY_NEVER_FILES`, the one rule the direct doors read), so a key not
 * limited to spaces (the AI preset's shape) files them here exactly when its
 * direct door would (founder, 22 Dec 2026; the plan-only refusal of 14 Dec,
 * decision proposal 95ba16f9, is gone). A playbook's change is checked like its direct door:
 * `playbook.update` where the playbook lives. A graph with no space after
 * placement, from a key whose grant is not limited to spaces (the AI preset's
 * shape), lands in the person's default space (`fencedCaptureDefaultSpace`: on
 * a fresh pod, its general space). Otherwise it is refused: pod-wide is
 * outside every space grant, and a key limited to spaces names one of them.
 * Unfenced keys never reach this module.
 */

import { TRPCError } from "@trpc/server";
import {
  db,
  eq,
  findUserDefaultWorkspaceId,
  getRequestGrant,
  type KeyGrant,
} from "@synap/database";
import {
  entities,
  focusSessions,
  playbooks,
  profiles,
  views,
} from "@synap/database/schema";
import {
  updateOperationTargetId,
  type CompositeCreateEntityOp,
  type CompositeProposalOperation,
} from "@synap-core/types/proposals";
import type { FailureErrorClass } from "@synap-core/types/failures";
import { spacesOfScopeRows } from "@synap-core/types/grants";
import { compositeOpEventKeys } from "./capture-graph-policy.js";
import { isFencedGrant } from "../../access/grant-door-fence.js";
import {
  grantWriteDenial,
  recordGrantDenial,
  type GrantWriteInput,
} from "../../utils/grant-write-check.js";
import { isUuid } from "@synap-core/types/property-render";

/** A grant denial worded here, recorded so its 403 carries the code. */
const recordedGrantDenial = (message: string): string => {
  recordGrantDenial(message);
  return message;
};

const refuse = (message: string): never => {
  throw new TRPCError({ code: "FORBIDDEN", message });
};

/**
 * May the request's key link the graph to this existing record? Linking is
 * an edit through `PATCH /entities/:id` for the grant: `entity.<stored kind>.
 * update` in the record's stored space. Always true for an unfenced caller.
 * The capture's strong-identity link asks this too, so a fenced capture
 * creates a new record rather than wiring itself to one outside its grant.
 */
export async function grantMayLinkRecord(
  entityId: string,
  grant: KeyGrant | undefined = getRequestGrant()
): Promise<boolean> {
  if (!isFencedGrant(grant)) return true;
  const [row] = await db
    .select({ workspaceId: entities.workspaceId })
    .from(entities)
    .where(eq(entities.id, entityId))
    .limit(1);
  if (!row) return false;
  const denial = await grantWriteDenial(
    {
      subjectType: "entity",
      action: "update",
      workspaceId: row.workspaceId ?? null,
      data: { id: entityId },
    },
    grant
  );
  return denial === null;
}

/**
 * A plan step a space-limited key may not file, refused AT FILING. It names
 * the step (its position, op and ref) and carries the failure class a client
 * reads (`permission`, `@synap-core/types/failures`), so the agent learns at
 * once which step to drop or move, and nothing is filed.
 */
export class FencedPlanStepError extends TRPCError {
  readonly errorClass: FailureErrorClass = "permission";
  readonly step: { index: number; op: string; ref: string | null };
  constructor(
    step: { index: number; op: string; ref: string | null },
    reason: string,
    /** Is the key limited to spaces, projects or records? Else its permissions refused the step. */
    readonly limitedToSpaces: boolean
  ) {
    super({
      code: "FORBIDDEN",
      message: `Step ${step.index + 1} (${step.op}${step.ref ? ` "${step.ref}"` : ""}): ${reason} Nothing was filed.`,
    });
    this.step = step;
  }
}

/** Does no scope of the grant reach the whole pod? (`spacesOfScopeRows`) */
const isLimitedToSpaces = (grant: KeyGrant): boolean =>
  !grant.scopes.some((scope) => spacesOfScopeRows(scope) === "anywhere");

/** The space a stored session lives in; undefined = no such session. */
async function storedSessionSpace(
  sessionId: string
): Promise<string | null | undefined> {
  if (!isUuid(sessionId)) return undefined;
  const [row] = await db
    .select({ workspaceId: focusSessions.workspaceId })
    .from(focusSessions)
    .where(eq(focusSessions.id, sessionId))
    .limit(1);
  return row ? (row.workspaceId ?? null) : undefined;
}

/** The space a row an update step names lives in; undefined = no such row. */
async function storedRowSpace(
  table: "view" | "profile" | "playbook",
  id: string
): Promise<string | null | undefined> {
  if (!isUuid(id)) return undefined;
  const one = (rows: Array<{ workspaceId: string | null }>) =>
    rows[0] ? (rows[0].workspaceId ?? null) : undefined;
  switch (table) {
    case "view":
      return one(
        await db
          .select({ workspaceId: views.workspaceId })
          .from(views)
          .where(eq(views.id, id))
          .limit(1)
      );
    case "profile":
      return one(
        await db
          .select({ workspaceId: profiles.workspaceId })
          .from(profiles)
          .where(eq(profiles.id, id))
          .limit(1)
      );
    case "playbook":
      return one(
        await db
          .select({ workspaceId: playbooks.workspaceId })
          .from(playbooks)
          .where(eq(playbooks.id, id))
          .limit(1)
      );
  }
}

/**
 * Where a fenced key's graph lands when placement left it pod-wide: the
 * person's default space (`findUserDefaultWorkspaceId`, the ONE ordered
 * default: never a system space, never archived), which a fresh pod has from
 * install (its general space; finding 86b0b2c3). Before, every such capture
 * was refused ("captures into one of its spaces") on a pod that had no space
 * to name. Null for an unfenced caller (pod-wide is fine there), a person
 * with no space, and a key limited to spaces: no scope of its grant reaches
 * anywhere (`spacesOfScopeRows`), so it names one of ITS spaces and is told
 * to (the fence's `workspaceId` refusal), never sent to a default it may not
 * hold. The fence below still checks each step in the default space at rung
 * 0, so a key whose verbs do not reach it is refused as before.
 */
export async function fencedCaptureDefaultSpace(
  userId: string,
  grant: KeyGrant | undefined = getRequestGrant()
): Promise<string | null> {
  if (!isFencedGrant(grant)) return null;
  if (isLimitedToSpaces(grant!)) return null;
  return findUserDefaultWorkspaceId(db, userId);
}

/**
 * Throws when the request's key is limited to spaces and the graph reaches
 * outside its grant. A no-op for every other caller.
 *
 * A space-limited key files a whole PLAN as one request, like any key (W3,
 * report dab078): each step is checked with the gate's rung 0
 * (`grantWriteDenial`) on the door its arm performs (`compositeOpEventKeys`,
 * the one per-op derivation governance scores too), in the space the step
 * lands in. A step with no space of its own is PINNED to the graph's space
 * (mutates `operations`), exactly where approval would put it, so nothing
 * lands pod-wide. A step that lands outside every space, or names a row
 * outside the key's grant, is refused AT FILING with its position and the
 * `permission` failure class (`FencedPlanStepError`); nothing is filed.
 *
 * Outside every space, so refused for a key limited to spaces: a new project
 * or a goal (pod-level rows) and a step naming one (an existing project the
 * call files into is checked as where the row is created, as before). A key
 * with no such limit files them when its grant holds the scope. Refused for
 * every fenced key: a new space, a skill / rule for the whole
 * pod or for a person, a kind read in every space (`entityScope: "pod"`), a
 * renderer bound for the whole pod, inline role facets, and a rule update.
 * Rows a step names by id (sessions, records, kinds, views) are checked
 * where they are stored, a playbook's change included; a skill or
 * automation step and a new playbook are refused.
 */
export async function fenceCaptureGraphOperations(
  operations: CompositeProposalOperation[],
  input: { workspaceId: string | null; bindingCount: number },
  grant: KeyGrant | undefined = getRequestGrant()
): Promise<void> {
  if (!isFencedGrant(grant)) return;
  const { workspaceId } = input;
  const limited = isLimitedToSpaces(grant!);
  /** The key, by the limit it really has. */
  const aKey = limited
    ? "A key limited to spaces"
    : "A key without full access";
  if (input.bindingCount > 0)
    refuse(`${aKey} cannot bind channels through a capture.`);
  if (!workspaceId)
    refuse(
      limited
        ? "A key limited to spaces captures into one of its spaces: name the workspaceId."
        : `${aKey} captures into a space: name the workspaceId.`
    );
  const space = workspaceId!;

  // Refs of THIS graph, by what they name: a step may point at a record, a
  // session or a kind of the same plan (each checked as its own step).
  const refsOf = (kinds: readonly string[]) =>
    new Set(
      operations.flatMap((op, i) =>
        kinds.includes(op.op)
          ? [
              `$op${i}`,
              ...("ref" in op && typeof op.ref === "string" ? [op.ref] : []),
            ]
          : []
      )
    );
  const recordRefs = refsOf(["create_entity", "update_entity"]);
  const sessionRefs = refsOf(["create_session"]);
  const configRefs = refsOf([
    "create_skill",
    "create_automation",
    "create_playbook",
    "create_view",
    "create_cell",
  ]);
  // The kind of each new record of this plan, by ref (a body attached to one
  // is an update of a record of that kind).
  const kindOfRecordRef = new Map<string, string>();
  operations.forEach((op, i) => {
    if (op.op !== "create_entity" || op.existingEntityId) return;
    kindOfRecordRef.set(`$op${i}`, op.profileSlug);
    if (op.ref) kindOfRecordRef.set(op.ref, op.profileSlug);
  });
  // A kind this plan defines, by ref, with the space it is pinned to.
  const kindSpaceByRef = new Map<string, string>();

  for (let index = 0; index < operations.length; index++) {
    const op = operations[index]!;
    const step = {
      index,
      op: op.op,
      ref: "ref" in op && typeof op.ref === "string" ? op.ref : null,
    };
    const fail = (reason: string): never => {
      throw new FencedPlanStepError(step, reason, limited);
    };
    const outside = (what: string): never =>
      fail(
        limited
          ? `${what} is outside the spaces this key may write in, so a key limited to spaces cannot file it.`
          : `${what} is not inside one space, so a key without full access cannot file it in a plan.`
      );
    // The gate's rung 0 on every door the step performs, in `where` (null =
    // a pod-level row, which only a scope with no space limit permits).
    const check = async (
      where: string | null,
      data: Record<string, unknown> = {},
      extra: { projectId?: string | null } = {}
    ): Promise<void> => {
      for (const key of compositeOpEventKeys(op)) {
        const denial = await grantWriteDenial(
          {
            subjectType: key.subjectType,
            action: key.action,
            workspaceId: where,
            ...(extra.projectId !== undefined
              ? { projectId: extra.projectId }
              : {}),
            data,
          },
          grant
        );
        if (denial) fail(denial);
      }
    };
    // A record named by id: the key must be able to edit it where it lives.
    const recordReachable = async (id: string): Promise<void> => {
      if (!isUuid(id) || !(await grantMayLinkRecord(id, grant)))
        fail(
          recordedGrantDenial(
            "This key's grant does not allow linking that existing record."
          )
        );
    };
    const recordNamed = async (ref?: string, id?: string): Promise<void> => {
      if (ref !== undefined && !recordRefs.has(ref))
        fail(`"${ref}" names no record of this plan.`);
      if (id !== undefined) await recordReachable(id);
    };
    // A session named by id: the key must be able to update it where it lives.
    const sessionReachable = async (id: string): Promise<void> => {
      const where = await storedSessionSpace(id);
      const denial =
        where === undefined || where === null
          ? null
          : await grantWriteDenial(
              {
                subjectType: "focus_session",
                action: "update",
                workspaceId: where,
                data: { id },
              },
              grant
            );
      if (denial) fail(denial);
      if (where === undefined || where === null)
        fail(
          recordedGrantDenial(
            "This key's grant does not allow naming that existing session."
          )
        );
    };
    // A NEW project or a goal is pod-level, outside every space: a key limited
    // to spaces names none. For any other key the step that makes one is
    // checked on its own, and an existing goal by the preflight (its person
    // must see it), as on the direct doors. An existing project (the
    // call-level pin) is checked as where the row is created.
    const noNewProjectOrGoal = (o: {
      projectRef?: string;
      trackRef?: string;
      trackId?: string;
    }): void => {
      if (limited && (o.projectRef || o.trackRef || o.trackId))
        outside("A new project or a goal");
    };
    // Where a config step lands: its own space, else the graph's (pinned).
    const pinSpace = (o: { workspaceRef?: string; workspaceId?: string }) => {
      if (o.workspaceRef) outside("A new space");
      o.workspaceId ??= space;
      return o.workspaceId;
    };

    switch (op.op) {
      case "create_entity": {
        if (op.facets?.length)
          fail(
            `${aKey} cannot add roles through a capture. Add them with POST /entities/:id/facets.`
          );
        noNewProjectOrGoal(op);
        if (op.existingEntityId) {
          await recordReachable(op.existingEntityId);
          break;
        }
        op.targetWorkspaceId ??= space;
        await check(
          op.targetWorkspaceId,
          { profileSlug: op.profileSlug },
          { projectId: op.projectId ?? null }
        );
        break;
      }
      case "create_relation":
        // A link joins records of THIS graph only: a real record named as an
        // end would bypass the per-record check.
        if (!recordRefs.has(op.sourceRef) || !recordRefs.has(op.targetRef))
          fail(`${aKey} links records of its own capture only.`);
        await check(space);
        break;
      case "update_entity":
        await recordReachable(op.entityId);
        break;
      case "create_session":
        noNewProjectOrGoal(op);
        await recordNamed(op.subjectRef, op.subjectEntityId);
        if (op.parentRef && !sessionRefs.has(op.parentRef))
          fail(`"${op.parentRef}" names no session of this plan.`);
        for (const ref of op.blockedByRefs ?? [])
          if (!sessionRefs.has(ref))
            fail(`"${ref}" names no session of this plan.`);
        for (const id of [
          ...(op.parentSessionId ? [op.parentSessionId] : []),
          ...(op.blockedBySessionIds ?? []),
        ])
          await sessionReachable(id);
        await check(space, {}, { projectId: op.projectId ?? null });
        break;
      case "create_document":
        await recordNamed(op.entityRef, op.entityId);
        if (op.sessionRef && !sessionRefs.has(op.sessionRef))
          fail(`"${op.sessionRef}" names no session of this plan.`);
        if (op.sessionId) await sessionReachable(op.sessionId);
        await check(
          space,
          op.entityId
            ? { id: op.entityId }
            : op.entityRef && kindOfRecordRef.has(op.entityRef)
              ? { profileSlug: kindOfRecordRef.get(op.entityRef) }
              : {}
        );
        break;
      case "create_link":
      case "remove_link": {
        if (limited && (op.toTrackId || ("toTrackRef" in op && op.toTrackRef)))
          outside("A goal");
        for (const ref of [
          "fromRef" in op ? op.fromRef : undefined,
          "toRef" in op ? op.toRef : undefined,
        ])
          if (ref !== undefined && !sessionRefs.has(ref))
            fail(`"${ref}" names no session of this plan.`);
        for (const id of [op.fromSessionId, op.toSessionId])
          if (id) await sessionReachable(id);
        await recordNamed(
          "toEntityRef" in op ? op.toEntityRef : undefined,
          op.toEntityId
        );
        await check(space);
        break;
      }
      case "update_session":
        // Its door's own key (`focus_session.update`) where the session lives.
        await sessionReachable(op.sessionId);
        break;
      case "create_skill":
      case "update_skill":
      case "create_automation":
      case "update_automation":
      case "create_playbook":
        // The gate's own rung 0 refuses these for a key limited to spaces, on
        // every door (`FENCED_KEY_NEVER_FILES`): one rule, never a copy. A key
        // not limited to spaces (the AI preset's shape) passes it here as on
        // the direct door, and governance decides apply or propose (founder,
        // 22 Dec 2026, replacing the plan-only refusal of 14 Dec: a plan
        // refused what `synap_create_playbook` filed, in words naming a limit
        // the key did not have).
        await check(space);
        break;
      case "update_playbook": {
        // A change to a playbook where it lives, as its direct door
        // (`playbook.update` in its space): a pod app edits a step of a
        // playbook in its own space (site-crm, Content Studio).
        const id = updateOperationTargetId(op);
        const where = await storedRowSpace("playbook", id);
        if (!where) outside("A playbook with no space of its own");
        await check(where!, { id });
        break;
      }
      case "create_rule": {
        if (op.scope?.kind !== "workspace")
          outside("A rule for the whole pod or for one person");
        // Its halves are steps of this plan, each checked on its own.
        for (const ref of [
          ...(op.factRef ? [op.factRef] : []),
          ...(op.behaviourRefs ?? []),
        ])
          if (!configRefs.has(ref))
            fail(`"${ref}" names no skill or automation of this plan.`);
        op.scope.workspaceId ??= space;
        await check(op.scope.workspaceId);
        break;
      }
      case "create_view":
      case "create_cell": {
        const where = pinSpace(op);
        if (op.op === "create_view") {
          for (const ref of op.entityRefs ?? [])
            if (!recordRefs.has(ref)) await recordReachable(ref);
          if (op.containerRef && !recordRefs.has(op.containerRef))
            await recordReachable(op.containerRef);
        }
        await check(where);
        break;
      }
      case "bind_renderer":
        if (op.scope !== "workspace")
          outside("A page renderer for the whole pod");
        if (op.target?.id || !op.target?.ref || !configRefs.has(op.target.ref))
          fail(`${aKey} binds a renderer to a page of its own plan only.`);
        await check(pinSpace(op));
        break;
      case "define_kind": {
        if (op.entityScope === "pod") outside("A kind read in every space");
        const where = pinSpace(op);
        kindSpaceByRef.set(op.ref, where);
        await check(where);
        break;
      }
      case "declare_lifecycle": {
        const where = op.kindRef
          ? kindSpaceByRef.get(op.kindRef)
          : op.profileId
            ? await storedRowSpace("profile", op.profileId)
            : undefined;
        if (!where) outside("A lifecycle of a kind with no space of its own");
        await check(where!, op.profileId ? { id: op.profileId } : {});
        break;
      }
      case "update_view": {
        const table = "view";
        const where = await storedRowSpace(table, updateOperationTargetId(op));
        if (!where) outside(`A ${table} with no space of its own`);
        await check(where!, { id: updateOperationTargetId(op) });
        break;
      }
      case "create_workspace":
        outside("A new space");
        break;
      case "create_project":
        if (limited) outside("A project or a goal");
        await recordNamed(op.subjectRef, op.subjectEntityId);
        await check(null);
        break;
      case "create_track":
        if (limited) outside("A project or a goal");
        await check(null, {}, { projectId: op.projectId ?? null });
        break;
      default:
        // update_rule, and any arm added later: refused until someone decides
        // where it lands (fail closed, never a silent pass).
        fail(`${aKey} cannot file a "${op.op}" step in a plan yet.`);
    }
  }
}

/**
 * The refusal of an import whose items have no space, for a key limited to
 * spaces: every item named (the first 20, then a count), and the three ways
 * to give one a home.
 */
export function needsAHome(items: readonly string[]): string {
  const names = [...new Set(items)];
  const one = names.length === 1;
  const shown = names.slice(0, 20).join(", ");
  const more = names.length > 20 ? ` and ${names.length - 20} more` : "";
  return (
    `This key files each item in a space it may write in, decided now. ` +
    `${names.length} item${one ? " needs" : "s need"} a home: ${shown}${more}. ` +
    `Name a workspace, use --home-map, or give the item a workspaceId.`
  );
}

/** The most items a refusal lists by name (its `needsAHome` field). */
const NEEDS_A_HOME_LISTED = 500;

/**
 * The "needs a home" refusal as an error that also carries the items as a
 * LIST (`needsAHome`), so a door can hand them to its caller structured
 * (Hub REST adds them to the 403 body) instead of a joined sentence.
 */
export function needsAHomeError(items: readonly string[]): TRPCError {
  const names = [...new Set(items)];
  return Object.assign(
    new TRPCError({ code: "FORBIDDEN", message: needsAHome(names) }),
    {
      needsAHome: names.slice(0, NEEDS_A_HOME_LISTED),
      needsAHomeCount: names.length,
    }
  );
}

/** The items of a "needs a home" refusal, or null for any other error. */
export function needsAHomeOf(
  err: unknown
): { needsAHome: string[]; needsAHomeCount: number } | null {
  const e = err as { needsAHome?: unknown; needsAHomeCount?: unknown } | null;
  return e && Array.isArray(e.needsAHome)
    ? {
        needsAHome: e.needsAHome as string[],
        needsAHomeCount: Number(e.needsAHomeCount ?? e.needsAHome.length),
      }
    : null;
}

/**
 * What an IMPORT graph from a SPACE-LIMITED key may file (`POST
 * /import/analyze`, finding c54ff30e, 18 Nov 2026). The import is one
 * `capture.graph` proposal the person approves, and approval materializes it
 * AS the person, so the fence at filing is the only guard on the key: no
 * operation may be filed whose space is decided after the key is gone.
 *
 * Each record has ONE space, decided here (founder decision 1ca54306, "check
 * each item; unplaced items refused by path"): its own pin
 * (`targetWorkspaceId`), else its item's home (`homeByRef`: a pod-scope kind
 * is not pinned, so it is checked through the item it was read from), else
 * the import's space. A record with none is UNPLACED: the whole import is
 * refused before any check, naming every unplaced item (`labelByRef`, else
 * the record's title), so the caller can name a workspace or a home for each.
 * Then, with the gate's rung 0 (`grantWriteDenial`):
 *
 *  - `create_entity` (a new record): `entity.<kind>.create` in its space.
 *  - each role `facets` entry: `facet.create` (the attach door's key) there.
 *  - a link to a record the pod already holds (`existingEntityId`) and the
 *    identity step's fill (`update_entity`): `entity.<stored kind>.update` in
 *    the record's stored space, or, for a pod-wide record, in the space of
 *    the import's record that links it (else the import's space).
 *  - `create_relation`: `relation.create` in the space of each end and in the
 *    import's space, between records of this import, never a raw record id.
 *  - `create_view` (an import's list or saved filter): `view.create` where
 *    it lives, listing records of this import only when it lists ids.
 *  - `create_project` (a vault folder proposed as a project, `resilient`):
 *    `project.create`.
 *
 * Unlike a capture, roles and links are allowed: an import places people and
 * companies in a space, and its identity step links those the pod already
 * holds. Every other step is refused. The first refusal names the missing
 * permission. Unfenced keys never reach past the first line.
 */
export async function fenceImportGraphOperations(
  operations: readonly CompositeProposalOperation[],
  input: {
    workspaceId: string | null;
    projectId: string | null;
    /** op ref → the space of the item it was read from (unpinned ops). */
    homeByRef?: ReadonlyMap<string, string>;
    /** op ref → what the person calls it (its file path or folder). */
    labelByRef?: ReadonlyMap<string, string>;
  },
  grant: KeyGrant | undefined = getRequestGrant()
): Promise<void> {
  if (!isFencedGrant(grant)) return;
  const { workspaceId, projectId } = input;

  // Pass 1: every record's ONE space, decided now. Unplaced → refused whole.
  const spaceByRef = new Map<string, string | null>();
  const spaceByExisting = new Map<string, string>();
  const unplaced: string[] = [];
  operations.forEach((op, i) => {
    if (op.op !== "create_entity") return;
    const space =
      op.targetWorkspaceId ??
      (op.ref ? input.homeByRef?.get(op.ref) : undefined) ??
      workspaceId ??
      null;
    spaceByRef.set(`$op${i}`, space);
    if (op.ref) spaceByRef.set(op.ref, space);
    if (space && op.existingEntityId)
      spaceByExisting.set(op.existingEntityId, space);
    if (!space)
      unplaced.push(
        (op.ref ? input.labelByRef?.get(op.ref) : undefined) ??
          op.title ??
          `$op${i}`
      );
  });
  if (unplaced.length > 0) {
    recordedGrantDenial(needsAHome(unplaced));
    throw needsAHomeError(unplaced);
  }

  // One verdict per distinct write: a 2,000-row file asks a handful.
  const asked = new Set<string>();
  const deny = async (write: GrantWriteInput): Promise<void> => {
    const key = JSON.stringify(write);
    if (asked.has(key)) return;
    const denial = await grantWriteDenial(write, grant);
    if (denial) refuse(denial);
    asked.add(key);
  };
  const mayEditRecord = async (
    entityId: string,
    fallbackSpace: string | null
  ): Promise<void> => {
    const [row] = isUuid(entityId)
      ? await db
          .select({ workspaceId: entities.workspaceId })
          .from(entities)
          .where(eq(entities.id, entityId))
          .limit(1)
      : [];
    if (!row)
      refuse(
        recordedGrantDenial(
          "This key's grant does not allow linking that existing record."
        )
      );
    await deny({
      subjectType: "entity",
      action: "update",
      workspaceId: row!.workspaceId ?? fallbackSpace,
      projectId,
      data: { id: entityId },
    });
  };

  for (const op of operations) {
    if (op.op === "create_relation") {
      if (!spaceByRef.has(op.sourceRef) || !spaceByRef.has(op.targetRef))
        refuse("A key limited to spaces links records of its own import only.");
      const spaces = new Set(
        [
          spaceByRef.get(op.sourceRef),
          spaceByRef.get(op.targetRef),
          workspaceId,
        ].filter((s): s is string => Boolean(s))
      );
      for (const space of spaces)
        await deny({
          subjectType: "relation",
          action: "create",
          workspaceId: space,
        });
      continue;
    }
    if (op.op === "update_entity") {
      await mayEditRecord(
        op.entityId,
        spaceByExisting.get(op.entityId) ?? workspaceId
      );
      continue;
    }
    // An import's list (`planVaultStructure`): a saved filter, or records of
    // this import only; `view.create` where it lives.
    if (op.op === "create_view") {
      if (
        op.workspaceRef ||
        op.containerRef ||
        !(op.entityRefs ?? []).every((ref) => spaceByRef.has(ref))
      )
        refuse("A key limited to spaces lists records of its own import only.");
      await deny({
        subjectType: "view",
        action: "create",
        workspaceId: op.workspaceId ?? workspaceId,
      });
      continue;
    }
    // A vault folder proposed as a project (`resilient`, decision
    // 99b638b1): `project.create`, which the approving person runs.
    if (op.op === "create_project" && op.resilient === true) {
      await deny({
        subjectType: "project",
        action: "create",
        workspaceId: null,
      });
      continue;
    }
    if (op.op !== "create_entity")
      refuse(
        `A key limited to spaces imports records, their roles and links only, not a "${op.op}" step.`
      );
    const entityOp = op as CompositeCreateEntityOp;
    const space =
      entityOp.targetWorkspaceId ??
      (entityOp.ref ? input.homeByRef?.get(entityOp.ref) : undefined) ??
      workspaceId;
    const project = entityOp.projectId ?? projectId;
    if (entityOp.existingEntityId)
      await mayEditRecord(entityOp.existingEntityId, space);
    else
      await deny({
        subjectType: "entity",
        action: "create",
        workspaceId: space,
        projectId: project,
        data: { profileSlug: entityOp.profileSlug },
      });
    for (const facet of entityOp.facets ?? [])
      await deny({
        subjectType: "facet",
        action: "attach",
        workspaceId: space,
        projectId: project,
        data: { profileSlug: facet.profileSlug },
      });
  }
}
