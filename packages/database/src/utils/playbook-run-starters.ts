/**
 * THE writer of `starter` rows in `playbook_automations`: an automation whose
 * OWN flow starts a playbook (a `playbook_run` node naming it by id) is in
 * that playbook's process (the Process read reads only the join table, 0425).
 *
 * Every door that stores an automation's flow calls it: the api's automation
 * write door (create, update, delete; `routers/automations.ts`) and the
 * template reconcile (`reconcile-workspace-from-definition.ts`, create and
 * overwrite-on-drift). Backfill 0489 wrote the rows of the flows stored before;
 * 0494 removed the ones those flows no longer name.
 *
 * Here, in `@synap/database`, because the reconcile lives in this package.
 */
import { and, eq, notInArray } from "drizzle-orm";
import { STARTER_AUTOMATION_ROLE } from "@synap-core/types/processes";
import { isUuid } from "@synap-core/types/property-render";
import { playbookAutomations } from "../schema/playbook-automations.js";

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- any drizzle handle (db / tx)
type DbHandle = any;

/**
 * PURE: the playbook ids a flow starts, from its `playbook_run` nodes that
 * carry an id (a by-name node is stamped with its id at save,
 * `stampPlaybookRunIds`; one left by name names no row). Lower-cased, unique.
 */
export function playbookRunTargets(flow: unknown): string[] {
  const nodes = (flow as { nodes?: unknown } | null)?.nodes;
  if (!Array.isArray(nodes)) return [];
  const out = new Set<string>();
  for (const node of nodes) {
    const n = node as { type?: unknown; data?: unknown } | null;
    if (n?.type !== "playbook_run") continue;
    const id = (n.data as { playbookId?: unknown } | null)?.playbookId;
    const trimmed = typeof id === "string" ? id.trim() : "";
    if (isUuid(trimmed)) out.add(trimmed.toLowerCase());
  }
  return [...out];
}

/**
 * Keep an automation's `starter` rows equal to what its stored flow starts.
 * One row per playbook `flow` starts; then, by the TABLE, every `starter` row
 * of this automation whose playbook `flow` does not start is removed, whatever
 * left it (a race, an overwrite that skipped this door). A row of ANOTHER
 * role for the same pair is kept as it is (an activator's stays `activator`).
 * Idempotent. Call it in the same transaction as the write of the flow: the
 * automation row's lock then orders two saves, so the last one wins here too.
 *
 *   - `previous` = `"new"`: a row created with this flow has no starter row
 *     yet, so only the insert runs.
 *   - `previous` = the flow stored before this write (`null` when it had
 *     none): when neither flow starts a playbook the write touches nothing,
 *     since a starter row only exists for a playbook a stored flow started
 *     and every flow write passes here (0494 removed the older strays).
 *   - `flow` = `null`: the automation is gone, its starter rows go.
 */
export async function syncPlaybookRunStarters(
  db: DbHandle,
  automationId: string,
  flow: unknown,
  previous: unknown
): Promise<void> {
  const targets = playbookRunTargets(flow);
  if (targets.length > 0) {
    await db
      .insert(playbookAutomations)
      .values(
        targets.map((playbookId) => ({
          playbookId,
          automationId,
          role: STARTER_AUTOMATION_ROLE,
        }))
      )
      .onConflictDoNothing({
        target: [
          playbookAutomations.playbookId,
          playbookAutomations.automationId,
        ],
      });
  }
  if (previous === "new") return;
  if (targets.length === 0 && playbookRunTargets(previous).length === 0) {
    return;
  }
  await db
    .delete(playbookAutomations)
    .where(
      and(
        eq(playbookAutomations.automationId, automationId),
        eq(playbookAutomations.role, STARTER_AUTOMATION_ROLE),
        targets.length > 0
          ? notInArray(playbookAutomations.playbookId, targets)
          : undefined
      )
    );
}
