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
 *  - Where: each project the row is filed in, else its space, else the pod;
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
  teamRoleRefusalSentence,
  teamRoleWriteRefusal,
} from "@synap/database";
import { grantRequestKeys } from "@synap/governance-policy";
import type { CompositeProposalOperation } from "@synap-core/types/proposals";
import { compositeOpEventKeys } from "../services/capture-agent/capture-graph-policy.js";
import {
  grantRequestsForWrite,
  type GrantWriteInput,
} from "./grant-write-check.js";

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
    requests: () => grantRequestsForWrite(judged),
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
