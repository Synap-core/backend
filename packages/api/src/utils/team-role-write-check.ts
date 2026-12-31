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
 *  - No access request is filed: a role is changed by the pod's owners and
 *    admins, never widened by asking.
 *  - A failed read THROWS; the gate then refuses.
 */
import { TRPCError } from "@trpc/server";
import {
  db,
  entities,
  entityFacets,
  eq,
  profiles,
  hiddenFieldNames,
  hiddenFieldRefusal,
  hiddenFieldsAt,
  projectIdsOfRecord,
  teamRoleRefusalSentence,
  teamRoleWriteRefusal,
  viewerMaskOf,
  type MaskPlace,
} from "@synap/database";
import { grantRequestKeys } from "@synap/governance-policy";
import type { CompositeProposalOperation } from "@synap-core/types/proposals";
import { compositeOpEventKeys } from "../services/capture-agent/capture-graph-policy.js";
import {
  grantRequestsForWrite,
  type GrantWriteInput,
} from "./grant-write-check.js";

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
  write: GrantWriteInput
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
      const denied = await hiddenFieldWriteDenial(personId, {
        subjectType: "entity",
        action: "update",
        data: item,
      });
      if (denied) return denied;
    }
  }
  if (named.length === 0) return null;
  const mask = await viewerMaskOf(db, personId);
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

/**
 * null when the person's team role allows this write wherever it lands (or
 * no role of theirs decides it); the refusal's words otherwise. `write` is
 * the gate's rung-0 write, as a key's grant is asked it.
 */
export async function teamRoleWriteDenial(
  personId: string,
  write: GrantWriteInput
): Promise<string | null> {
  // Reads are the read rules' (step 3).
  if (write.action === "read") return null;
  // A field the person cannot see is a field they cannot write (step 5).
  const hidden = await hiddenFieldWriteDenial(personId, write);
  if (hidden) return hidden;
  // An update pack: each record it changes, where it lives.
  if (write.subjectType === "entity" && write.action === "update_pack") {
    const items = (write.data as { items?: unknown } | null | undefined)?.items;
    for (const item of Array.isArray(items) ? items : []) {
      const id = (item as { id?: unknown })?.id;
      if (typeof id !== "string") continue;
      const denied = await teamRoleWriteDenial(personId, {
        subjectType: "entity",
        action: "update",
        data: { id },
      });
      if (denied) return denied;
    }
    return null;
  }
  const judged: GrantWriteInput =
    write.subjectType === "entity" && write.action === "purge"
      ? { ...write, action: "delete" }
      : write;
  const refused = await teamRoleWriteRefusal(db, {
    personId,
    requests: () =>
      grantRequestsForWrite(judged, undefined, { homeAnswers: true }),
    actions: grantRequestKeys(judged.subjectType, judged.action).map(
      (k) => k.action
    ),
  });
  return refused ? roleRefusal(refused.role, refused.key) : null;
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
  write: GrantWriteInput
): Promise<void> {
  const denied = await teamRoleWriteDenial(personId, write);
  if (denied) throw new TRPCError({ code: "FORBIDDEN", message: denied });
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
