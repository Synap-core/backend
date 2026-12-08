/**
 * ONE LINK PER RELATION: a playbook → its automations, in `playbook_automations`
 * only (Process wave plan 0adf8352, W2; migration 0425).
 *
 * Until 0425 the relation had three stored carriers and one implicit one:
 * `playbooks.flow_automation_id` (the cron schedule's backing automation, or the
 * canvas flow), the `playbook_automations` join table (activators, composition),
 * the legacy link `automation --member_of--> playbook` (dual-written), and a
 * `playbook_run` node naming a playbook by name. A process read built on that
 * counted different automations depending on the carrier it read. Now:
 *   - every WRITER goes through this module or the join table directly;
 *   - every backend READER reads the join table only;
 *   - the canvas flow (what `flow_automation_id` named) is the join row with
 *     role `flow`. A schedule is an activator, never a driver: the role
 *     `schedule` rows a retired column left are for the retirement fold only;
 *   - a by-name `playbook_run` node is resolved to an id at save
 *     (`routers/automations.ts`, `injectPlaybookIdsFromNames`), and each
 *     playbook a flow starts by id is the join row with role `starter`,
 *     kept in step by that door (`syncPlaybookRunStarters`; backfill 0489).
 *
 * `playbooks.flow_automation_id` is only CLEARED beside the join row (nothing
 * writes a driver any more; the browser still reads it). The legacy
 * `member_of` link rows stay where they are (no reader since 0425; a rollback's
 * trigger matcher still reads them), and nothing writes new ones.
 */
import {
  and,
  asc,
  eq,
  inArray,
  playbookAutomations,
  playbooks,
  type getDb,
} from "@synap/database";
import { STARTER_AUTOMATION_ROLE } from "@synap-core/types/processes";
import { isUuid } from "@synap-core/types/property-render";

type Db = Awaited<ReturnType<typeof getDb>>;
/** A transaction passes too: it is the same database surface. */
type Writer = Pick<Db, "update" | "delete">;

/** The role of the automation a playbook canvas saved (rows may still exist; no door writes it any more). */
export const FLOW_ROLE = "flow";
/**
 * The role of a LINK's automation: a `run_ended` activator compiled to a rule
 * ("when a run of X ends, start this playbook", `playbook-links.ts`). The
 * other activators' automations carry `activator`.
 */
export const LINK_ROLE = "link";
/** The automation a playbook canvas saved (role `flow`), or null. */
export async function readFlowAutomationId(
  db: Pick<Db, "select">,
  playbookId: string
): Promise<string | null> {
  const [row] = await db
    .select({ automationId: playbookAutomations.automationId })
    .from(playbookAutomations)
    .where(
      and(
        eq(playbookAutomations.playbookId, playbookId),
        eq(playbookAutomations.role, FLOW_ROLE)
      )
    )
    .orderBy(asc(playbookAutomations.createdAt))
    .limit(1);
  return row?.automationId ?? null;
}

/**
 * The role of the join row a retired `playbooks.schedule` left (its cron
 * automation). Read and unlinked only by the retirement fold
 * (`playbook-activators.ts`); goes with the column drop.
 */
export const RETIRED_SCHEDULE_ROLE = "schedule";

/**
 * The retired schedule's automation is no longer the playbook's. Here, not in
 * the fold, because this module is the one writer of `flow_automation_id`.
 */
export async function unlinkRetiredScheduleAutomation(
  db: Writer,
  playbookId: string
): Promise<void> {
  await db
    .delete(playbookAutomations)
    .where(
      and(
        eq(playbookAutomations.playbookId, playbookId),
        eq(playbookAutomations.role, RETIRED_SCHEDULE_ROLE)
      )
    );
  // KEPT ONE RELEASE: the old browser reads it. Drop owed to W5.
  await db
    .update(playbooks)
    .set({ flowAutomationId: null, updatedAt: new Date() })
    .where(eq(playbooks.id, playbookId));
}

/**
 * The role of an automation whose OWN flow starts the playbook (a
 * `playbook_run` node naming it by id). Written and removed only by
 * `syncPlaybookRunStarters`. It references the playbook; it is not one of its
 * parts: a playbook's move does not carry it and a merge still counts it as a
 * dependent (`move-to-space.ts`, `merge-playbooks.ts`), and the trigger
 * matcher does not widen it to the playbook's sessions.
 */
export const STARTER_ROLE = STARTER_AUTOMATION_ROLE;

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
 * Keep an automation's `starter` rows in step with its flow: one row per
 * playbook its `playbook_run` nodes start; the row of a playbook the previous
 * flow started and the new one no longer does is removed. A row of ANOTHER
 * role for the same pair is kept as it is (an activator's automation stays
 * `activator`). Idempotent.
 *
 * A starter row exists only for a playbook a stored flow starts (this door
 * and backfill 0489 write no other), so the previous flow says which rows can
 * exist: `previousFlow` null = a new automation (nothing to remove), `flow`
 * null = the automation is gone. A save whose flows start no playbook writes
 * nothing at all.
 */
export async function syncPlaybookRunStarters(
  db: Pick<Db, "insert" | "delete">,
  automationId: string,
  flow: unknown,
  previousFlow: unknown
): Promise<void> {
  const targets = playbookRunTargets(flow);
  const stale = playbookRunTargets(previousFlow).filter(
    (id) => !targets.includes(id)
  );
  if (targets.length > 0) {
    await db
      .insert(playbookAutomations)
      .values(
        targets.map((playbookId) => ({
          playbookId,
          automationId,
          role: STARTER_ROLE,
        }))
      )
      .onConflictDoNothing({
        target: [
          playbookAutomations.playbookId,
          playbookAutomations.automationId,
        ],
      });
  }
  if (stale.length > 0) {
    await db
      .delete(playbookAutomations)
      .where(
        and(
          eq(playbookAutomations.automationId, automationId),
          eq(playbookAutomations.role, STARTER_ROLE),
          inArray(playbookAutomations.playbookId, stale)
        )
      );
  }
}

/** Compose an automation into a playbook (the join row; the legacy link is no longer written). */
export async function addPlaybookAutomation(
  db: Pick<Db, "insert">,
  input: {
    playbookId: string;
    automationId: string;
    role?: string | null;
    sortOrder?: number | null;
  }
): Promise<void> {
  await db
    .insert(playbookAutomations)
    .values({
      playbookId: input.playbookId,
      automationId: input.automationId,
      role: input.role ?? null,
      sortOrder: input.sortOrder ?? null,
    })
    .onConflictDoNothing({
      target: [
        playbookAutomations.playbookId,
        playbookAutomations.automationId,
      ],
    });
}
