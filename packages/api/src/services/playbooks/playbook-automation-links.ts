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
 *     kept in step by every flow write (`syncPlaybookRunStarters`,
 *     `@synap/database`; backfill 0489, heal 0494).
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

/**
 * The process that OWNS an automation's start: the playbook whose activator
 * compiled it (join role `activator`, or `link` for a run-ended link), or null
 * for any other automation (a hand-written `starter`, a flow, an unlinked one).
 * The ONE read behind the write-door guard `assertNotCompiledStart`
 * (routers/automations.ts): the activator is where the WHEN is written, so an
 * edit of its compiled automation is made on the playbook.
 */
export async function readCompiledStartOwner(
  db: Pick<Db, "select">,
  automationId: string
): Promise<{ playbookId: string; playbookName: string; role: string } | null> {
  const [row] = await db
    .select({
      playbookId: playbookAutomations.playbookId,
      playbookName: playbooks.name,
      role: playbookAutomations.role,
    })
    .from(playbookAutomations)
    .innerJoin(playbooks, eq(playbooks.id, playbookAutomations.playbookId))
    .where(
      and(
        eq(playbookAutomations.automationId, automationId),
        inArray(playbookAutomations.role, ["activator", LINK_ROLE])
      )
    )
    .orderBy(asc(playbookAutomations.createdAt))
    .limit(1);
  return row ? { ...row, role: row.role ?? "activator" } : null;
}

/** The process an automation starts, as the Automations list shows it. */
export interface StartsProcess {
  playbookId: string;
  playbookName: string;
  /** `activator` and `link` are compiled starts; `starter` is a hand-written flow's. */
  role: string;
}

const STARTS_ROLES = ["activator", LINK_ROLE, "starter"] as const;
/** Compiled starts outrank a hand-written starter when one automation has both. */
const STARTS_RANK: Record<string, number> = {
  activator: 0,
  [LINK_ROLE]: 0,
  starter: 1,
};

/**
 * Which process each of a page's automations starts, in ONE grouped read
 * (playbook_automations join playbooks, roles activator, link, starter), never
 * one read per row. An automation that starts no process has no entry.
 */
export async function readStartsProcessFor(
  db: Pick<Db, "select">,
  automationIds: readonly string[]
): Promise<Map<string, StartsProcess>> {
  const out = new Map<string, StartsProcess>();
  if (automationIds.length === 0) return out;
  const rows = await db
    .select({
      automationId: playbookAutomations.automationId,
      playbookId: playbookAutomations.playbookId,
      playbookName: playbooks.name,
      role: playbookAutomations.role,
    })
    .from(playbookAutomations)
    .innerJoin(playbooks, eq(playbooks.id, playbookAutomations.playbookId))
    .where(
      and(
        inArray(playbookAutomations.automationId, [...automationIds]),
        inArray(playbookAutomations.role, [...STARTS_ROLES])
      )
    )
    .orderBy(asc(playbookAutomations.createdAt));
  for (const r of rows) {
    const role = r.role ?? "activator";
    const held = out.get(r.automationId);
    if (held && STARTS_RANK[held.role]! <= (STARTS_RANK[role] ?? 1)) continue;
    out.set(r.automationId, {
      playbookId: r.playbookId,
      playbookName: r.playbookName,
      role,
    });
  }
  return out;
}
