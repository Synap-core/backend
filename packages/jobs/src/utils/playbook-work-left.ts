/**
 * Has this playbook work left on a record at a given status? The loading half
 * of `workLeft` (`@synap/playbooks`, the rule): the playbook's row and its
 * kind's declared statuses, read once, for every status asked. Two callers ask
 * it of a `created` start: when it fires (`workers/steps/playbook-run.ts`) and
 * when its waiting request is approved or the record moves (`@synap/api`
 * `start-moved-on.ts`).
 *
 * `null` = not judged: no playbook of that id, no subject kind, or a kind with
 * no declared lifecycle.
 */
import { db, eq, playbooks } from "@synap/database";
import { workLeft } from "@synap/playbooks";
import { isUuid } from "@synap-core/types/property-render";
import { readSubjectLifecycleDeclaration } from "./subject-profile.js";

export async function readPlaybookWorkLeft(
  playbookId: string | undefined,
  workspaceId: string | null
): Promise<((status: string | null) => boolean) | null> {
  if (!playbookId || !isUuid(playbookId)) return null;
  const playbook = await db.query.playbooks.findFirst({
    columns: { subjectProfile: true, stages: true },
    where: eq(playbooks.id, playbookId),
  });
  const kind = (playbook?.subjectProfile as { profileSlug?: unknown } | null)
    ?.profileSlug;
  if (!playbook || typeof kind !== "string") return null;
  const { lifecycle } = await readSubjectLifecycleDeclaration(
    kind,
    workspaceId
  );
  if (!lifecycle) return null;
  const { options } = lifecycle;
  return (current) => workLeft(playbook, { current, options });
}
