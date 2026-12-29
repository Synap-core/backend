/**
 * What a person's TEAM ROLE lets them write (0595; founder, 29 Dec 2026;
 * design: pod document 0c7c93e2, step 4 "write rules per role"), at the gate.
 *
 * A role's permissions are the key grammar (`entity.<kind>.create`,
 * `document.update`, `automation.create`, ...). Every gated write is checked
 * against them as a key's grant is: the same server-derived requests
 * (`grantRequestsForWrite`: the STORED kind of a record, both kinds of a
 * convert, the space and the projects the row lives in), the same match.
 * What the role does not list, it may not write. The check itself is the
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
 *  - No access request is filed: a role is changed by the pod's owners and
 *    admins, never widened by asking.
 *  - A failed read THROWS; the gate then refuses.
 */
import {
  db,
  teamRoleRefusalSentence,
  teamRoleWriteRefusal,
} from "@synap/database";
import { grantRequestKeys } from "@synap/governance-policy";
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
