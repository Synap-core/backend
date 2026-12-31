/**
 * What a person's TEAM ROLE lets them write (0597; founder, 29 Dec 2026;
 * design: pod document 0c7c93e2, step 4 "write rules per role"), at the gate.
 *
 * A role's permissions are the key grammar (`entity.<kind>.create`,
 * `document.update`, `automation.create`, ...). Every gated write is checked
 * against them as a key's grant is: the same server-derived requests
 * (`grantRequestsForWrite`: the STORED kind of a record, both kinds of a
 * convert, the space and the projects the row lives in), the same match.
 * A role narrows only along what it names: on a resource it names (records,
 * documents, ...) what it does not list is refused; a resource it does not
 * name follows its base (`teamRoleWriteRefusal`). The check itself is the
 * database's (`teamRoleWriteRefusal`), shared with the automation door.
 *
 *  - Where: each project the row is filed in, else its space (its home space
 *    when it sits in none), else the pod;
 *    the nearest seat the person holds there answers.
 *  - Only a role a person made or a template shipped is asked: a person whose
 *    seats all hold system rows is asked nothing more (one read) and writes
 *    exactly as before.
 *  - Asked of the PERSON: an AI acting for them is refused too, never
 *    proposed (approving would let the role do what it may not).
 *  - A status move is judged as the update it is (and by its own name); a
 *    purge of a record as the delete it is. "May it delete?" is answered by
 *    both the permission (what kinds) and the role's `record.delete` answer,
 *    which the gate reads first (`record-delete-answer.ts`).
 *  - An update pack is asked item by item: each record it changes, where
 *    it lives (a pack of engagements and one invoice is refused).
 *  - A capture or an import graph (`teamRoleCaptureDenial`) and a merge
 *    (`applyEntityMerge`) are asked op by op, on the door each performs.
 *  - Nobody changes what they cannot read (`readsWhatItChanges`): the stored row
 *    passes the person's own read clause first.
 *  - No access request is filed: a role is changed by the pod's owners and
 *    admins, never widened by asking.
 *  - A failed read THROWS; the gate then refuses.
 */
import { TRPCError } from "@trpc/server";
import {
  and,
  db,
  entities,
  entityFacets,
  eq,
  heldPersonGrants,
  isChange,
  inArray,
  membershipHolderIds,
  personGrantOf,
  profiles,
  hiddenFieldNames,
  hiddenFieldRefusal,
  hiddenFieldsAt,
  projectIdsOfRecord,
  roleAnswerOf,
  teamRoleRefusalSentence,
  teamRoleWriteRefusal,
  personRoleProbe,
  type PersonRoleProbe,
  viewerMaskOf,
  type MaskPlace,
  type SQL,
} from "@synap/database";
import {
  automations,
  documents,
  focusSessions,
  playbooks,
  projectMembers,
  projects,
  views,
} from "@synap/database/schema";
import { isUuid } from "@synap-core/types/property-render";
import { ACT_OF_PERMISSION } from "@synap-core/types/grants";
import {
  grantRequestKey,
  grantRequestKeys,
  requiredPermissionFor,
} from "@synap/governance-policy";
import type { GrantRequest } from "@synap/governance-policy/grants";
import type { CompositeProposalOperation } from "@synap-core/types/proposals";
import { compositeOpEventKeys } from "../services/capture-agent/capture-graph-policy.js";
import {
  grantRequestsForWrite,
  type GrantWriteInput,
} from "./grant-write-check.js";
import { ROLE_NEVER_DOES } from "./record-delete-answer.js";
import { projectsOfObject } from "./role-interaction.js";

const isBag = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === "object" && !Array.isArray(v);

/**
 * HIDDEN FIELDS (team roles, step 5): a person never writes a field their
 * role hides from them where the record lives (or would live), nor does an AI
 * acting for them. Asked of the fields the write NAMES (`properties`, a
 * patch, and `deleteProperties`): a write that leaves a hidden field alone
 * passes, whatever the record holds there. The kind is the stored record's,
 * else the one the write names (a create, a facet's role: both are asked).
 * Null when allowed; the refusal's words otherwise.
 */
export async function hiddenFieldWriteDenial(
  personId: string,
  write: GrantWriteInput,
  probe?: PersonRoleProbe
): Promise<string | null> {
  if (write.subjectType !== "entity" && write.subjectType !== "facet")
    return null;
  const data = write.data ?? {};
  const named = [
    ...(isBag(data.properties) ? Object.keys(data.properties) : []),
    ...(Array.isArray(data.deleteProperties)
      ? data.deleteProperties.filter((k): k is string => typeof k === "string")
      : []),
  ];
  // An update pack: each item's own fields, on its own record.
  if (Array.isArray(data.items)) {
    for (const item of data.items) {
      if (!isBag(item)) continue;
      const denied = await hiddenFieldWriteDenial(
        personId,
        {
          subjectType: "entity",
          action: "update",
          data: item,
        },
        probe
      );
      if (denied) return denied;
    }
  }
  if (named.length === 0) return null;
  const mask = await viewerMaskOf(db, personId, probe);
  if (!mask) return null;
  const kinds = new Set<string>();
  let place: MaskPlace = {
    workspaceId: write.workspaceId ?? null,
    projectIds: write.projectId ? [write.projectId] : [],
  };
  // The record: an entity's own id, or a role's parent (`entityId`).
  const recordId =
    write.subjectType === "facet" ? data.entityId : (data.id ?? data.entityId);
  if (typeof recordId === "string") {
    const [row] = await db
      .select({ kind: entities.type, workspaceId: entities.workspaceId })
      .from(entities)
      .where(eq(entities.id, recordId))
      .limit(1);
    if (row) {
      kinds.add(row.kind);
      place = {
        workspaceId: row.workspaceId,
        projectIds: await projectIdsOfRecord(db, recordId),
      };
    }
  }
  // A role's update names its facet: the role's own slug is its kind.
  if (typeof data.facetId === "string") {
    const [facet] = await db
      .select({ kind: profiles.slug })
      .from(entityFacets)
      .innerJoin(profiles, eq(profiles.id, entityFacets.profileId))
      .where(eq(entityFacets.id, data.facetId))
      .limit(1);
    if (facet) kinds.add(facet.kind);
  }
  for (const k of ["profileSlug", "facetSlug", "roleSlug", "kind"] as const)
    if (typeof data[k] === "string") kinds.add(data[k] as string);
  const hidden = hiddenFieldsAt(mask, place);
  // No kind known: a field hidden for ANY kind is refused (fails closed).
  const asked = kinds.size > 0 ? [...kinds] : [null];
  for (const field of named)
    if (asked.some((kind) => hiddenFieldNames(hidden, kind).has(field)))
      return hiddenFieldRefusal(field, "change");
  return null;
}

/** What somebody whose role does not allow a write is told. */
export function roleRefusal(roleName: string, key: string): string {
  return teamRoleRefusalSentence({ role: roleName, key });
}

/** What the check found besides a refusal, for a door that can ask. */
export interface RoleWriteTold {
  /** A role they hold on a project of the record asks first for this change. */
  asksFirst?: boolean;
}

/**
 * null when the person's team role allows this write wherever it lands (or
 * no role of theirs decides it); the refusal's words otherwise. `write` is
 * the gate's rung-0 write, as a key's grant is asked it.
 */
export async function teamRoleWriteDenial(
  personId: string,
  write: GrantWriteInput,
  asked?: PersonRoleProbe,
  told?: RoleWriteTold
): Promise<string | null> {
  // Reads are the read rules' (step 3).
  if (write.action === "read") return null;
  // Asked afresh for this write, once: never an answer the request shares.
  const probe = asked ?? (await personRoleProbe(db, personId));
  // A field the person cannot see is a field they cannot write (step 5).
  const hidden = await hiddenFieldWriteDenial(personId, write, probe);
  if (hidden) return hidden;
  // An update pack: each record it changes, where it lives.
  if (write.subjectType === "entity" && write.action === "update_pack") {
    const items = (write.data as { items?: unknown } | null | undefined)?.items;
    for (const item of Array.isArray(items) ? items : []) {
      const id = (item as { id?: unknown })?.id;
      if (typeof id !== "string") continue;
      const denied = await teamRoleWriteDenial(
        personId,
        {
          subjectType: "entity",
          action: "update",
          data: { id },
        },
        probe,
        told
      );
      if (denied) return denied;
    }
    return null;
  }
  const judged: GrantWriteInput =
    write.subjectType === "entity" && write.action === "purge"
      ? { ...write, action: "delete" }
      : write;
  let requestsAsked: readonly GrantRequest[] | null = null;
  const refused = await teamRoleWriteRefusal(db, {
    personId,
    probe,
    // Read only once a role of theirs can limit them.
    requests: async () =>
      (requestsAsked = await grantRequestsForWrite(judged, undefined, {
        forPerson: true,
      })),
    actions: grantRequestKeys(judged.subjectType, judged.action).map(
      (k) => k.action
    ),
  });
  if (refused) return roleRefusal(refused.role, refused.key);
  const onProject = await projectChangeAnswer(
    personId,
    judged,
    requestsAsked,
    probe
  );
  if (onProject === "never") return ROLE_NEVER_DOES;
  if (onProject === "asks_first" && told) told.asksFirst = true;
  return (await readsWhatItChanges(personId, judged, probe))
    ? null
    : UNREAD_ROW;
}

/**
 * What the roles a person holds on the PROJECTS a write touches answer for
 * changing things there (`record.change`): the strictest, or null when none of
 * them limits it. The gate asks the act at the space; a role on a project only
 * limits further, so the stricter of the two answers holds. Deleting has its
 * own answer (`recordDeleteAnswer`). Every seat on a project is asked, a plain
 * Viewer's too.
 */
async function projectChangeAnswer(
  personId: string,
  write: GrantWriteInput,
  asked: readonly GrantRequest[] | null,
  probe: PersonRoleProbe
): Promise<"never" | "asks_first" | null> {
  if (
    ACT_OF_PERMISSION[requiredPermissionFor(write.action)] !== "record.change"
  )
    return null;
  // No seat on any project: no role there to ask, and nothing more is read.
  if (!probe.onProject) return null;
  const seated = new Set(
    (
      await db
        .select({ projectId: projectMembers.projectId })
        .from(projectMembers)
        .where(inArray(projectMembers.userId, membershipHolderIds(personId)))
    ).map((r) => r.projectId)
  );
  if (seated.size === 0) return null;
  const data = write.data ?? {};
  const requests =
    asked ??
    (await grantRequestsForWrite(write, undefined, { forPerson: true }));
  // A role follows the record wearing it, a document the record it belongs to.
  const about =
    write.subjectType === "facet" && typeof data.entityId === "string"
      ? { type: "entity", id: data.entityId }
      : (write.subjectType === "document" || write.subjectType === "view") &&
          write.action !== "create" &&
          typeof data.id === "string"
        ? { type: write.subjectType, id: data.id }
        : null;
  const projectIds = new Set([
    ...requests.flatMap((r) => r.projectIds ?? []),
    ...(about ? await projectsOfObject(about) : []),
  ]);
  let strictest: "asks_first" | null = null;
  for (const projectId of projectIds) {
    if (!seated.has(projectId)) continue;
    const said = await roleAnswerOf(db, "record.change", personId, {
      workspaceId: requests[0]?.workspaceId ?? null,
      projectId,
    });
    if (said?.seat !== "project") continue;
    if (said.answer === "never") return "never";
    if (said.answer === "asks_first") strictest = "asks_first";
  }
  return strictest;
}

/** What somebody who does not read the row they would change is told. */
const UNREAD_ROW =
  "Your role does not let you read this, so you cannot change it. The pod's owners and admins can change what your role may do in Permissions.";

/**
 * NOBODY CHANGES WHAT THEY CANNOT READ: the stored row passes the person's own
 * read clause (`personGrantReadClause`), the one every list asks, so the two
 * never disagree: a record's body follows the record, a role follows the record
 * wearing it. True when no role of theirs limits what they read, when the write
 * changes no stored row, and when there is no such row (the door says so).
 */
async function readsWhatItChanges(
  personId: string,
  write: GrantWriteInput,
  probe: PersonRoleProbe
): Promise<boolean> {
  const { subject, action } = grantRequestKey(write.subjectType, write.action);
  const id = (v: unknown) => (typeof v === "string" && isUuid(v) ? v : null);
  const data = write.data ?? {};
  const tables = {
    entity: entities,
    facet: entityFacets,
    document: documents,
    view: views,
    session: focusSessions,
    automation: automations,
    playbook: playbooks,
    project: projects,
  } as const;
  const rows: Array<[keyof typeof tables, string | null]> = [];
  if (subject === "facet") {
    // Adding a role to a record changes the record too.
    const facetId = isChange(action) ? id(data.facetId) : null;
    rows.push(["facet", facetId], ["entity", id(data.entityId)]);
    if (facetId && !id(data.entityId)) {
      const [facet] = await db
        .select({ entityId: entityFacets.entityId })
        .from(entityFacets)
        .where(eq(entityFacets.id, facetId))
        .limit(1);
      rows.push(["entity", facet?.entityId ?? null]);
    }
  } else if (isChange(action) && Object.hasOwn(tables, subject))
    rows.push([
      subject as keyof typeof tables,
      id(data.id) ?? (subject === "entity" ? id(data.entityId) : null),
    ]);
  const asked = rows.flatMap(([name, rowId]) =>
    rowId ? [[tables[name], rowId] as const] : []
  );
  if (asked.length === 0) return true;
  const held = heldPersonGrants().find((h) => h.personId === personId);
  const grant = held ? held.grant : await personGrantOf(db, personId, probe);
  if (!grant) return true;
  const { personGrantReadClause } = await import("../access/grant-read.js");
  for (const [table, rowId] of asked) {
    const clause = personGrantReadClause(table, grant, personId);
    if (!clause) continue;
    const find = (reads?: SQL) =>
      db
        .select({ id: table.id })
        .from(table as typeof entities)
        .where(and(eq(table.id, rowId), reads))
        .limit(1);
    if ((await find(clause)).length > 0) continue;
    if ((await find()).length > 0) return false;
  }
  return true;
}

/**
 * The same ask for a human door that throws: FORBIDDEN in the refusal's
 * words when the person's team role does not allow `write` where it lands.
 * The ONE shape of "this door asks the team role" for documents and views
 * (`assertWorkspaceWrite`'s `asks`, `loadEditableDocument`,
 * `assertViewAccess`); `personId` is the acting person, or an agent (its
 * person's seats answer).
 */
export async function assertTeamRoleMayWrite(
  personId: string,
  write: GrantWriteInput,
  door: {
    /**
     * The door cannot file a request: where a role on the project asks first,
     * it refuses with these words.
     */
    cannotAsk?: string;
    /**
     * The door has not asked this space's role whether it changes things at
     * all: "never" refuses.
     */
    changesIn?: string | null;
  } = {}
): Promise<void> {
  const refuse = (message: string) => {
    throw new TRPCError({ code: "FORBIDDEN", message });
  };
  const told: RoleWriteTold = {};
  const denied = await teamRoleWriteDenial(personId, write, undefined, told);
  if (denied) refuse(denied);
  if (told.asksFirst && door.cannotAsk) refuse(door.cannotAsk);
  if (door.changesIn) {
    const said = await roleAnswerOf(db, "record.change", personId, {
      workspaceId: door.changesIn,
    });
    if (said?.answer === "never") refuse(ROLE_NEVER_DOES);
  }
}

/**
 * A capture or an import graph, op by op: each on the door its op performs
 * (`compositeOpEventKeys`, the one per-op derivation governance and the key
 * fence read), where it lands (its own pin, else the graph's space), a
 * record named by id where it lives. Approval later writes every op AS the
 * person, so a graph is refused at filing what the person's role may not
 * write; null when every op is allowed.
 */
export async function teamRoleCaptureDenial(
  personId: string,
  operations: readonly CompositeProposalOperation[],
  workspaceId: string | null
): Promise<string | null> {
  const str = (v: unknown) =>
    typeof v === "string" && v.length > 0 ? v : undefined;
  for (const op of operations) {
    const o = op as unknown as Record<string, unknown>;
    const where =
      str(o.targetWorkspaceId) ?? str(o.workspaceId) ?? workspaceId ?? null;
    for (const key of compositeOpEventKeys(op)) {
      // Linking an existing record is changing it, where it lives.
      const existing =
        key.subjectType === "entity" ? str(o.existingEntityId) : undefined;
      const write: GrantWriteInput = existing
        ? { subjectType: "entity", action: "update", data: { id: existing } }
        : {
            subjectType: key.subjectType,
            action: key.action,
            workspaceId: where,
            ...(str(o.projectId) ? { projectId: str(o.projectId) } : {}),
            data: {
              ...(key.subjectProfileSlug
                ? { profileSlug: key.subjectProfileSlug }
                : {}),
              ...(str(o.entityId) ? { id: str(o.entityId) } : {}),
            },
          };
      const denied = await teamRoleWriteDenial(personId, write);
      if (denied) return denied;
    }
  }
  return null;
}
