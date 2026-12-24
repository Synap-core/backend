/**
 * The RETIRED `playbooks.schedule` column's last readers and writers: a
 * playbook is scheduled ONE way, its `schedule` activator (backend #1273).
 * The boot fold (`playbook-activators.ts`) reads a stored schedule's cron
 * automation here; the write door clears a stored schedule it replaces or
 * stops (`clearRetiredSchedule`). This module goes with the column drop.
 *
 * Its own module so the update door loads it only when an update carries
 * `schedule`, never through the activator pass's module.
 */
import {
  and,
  automations,
  db,
  eq,
  playbookAutomations,
  playbooks,
  setAutomationStatus,
} from "@synap/database";
import {
  AUTOMATION_STATUSES,
  type AutomationStatusValue,
} from "@synap-core/types/units";
import {
  RETIRED_SCHEDULE_ROLE,
  unlinkRetiredScheduleAutomation,
} from "./playbook-automation-links.js";

/** The automation a retired `schedule` drove, as the fold needs it. */
export interface ScheduleDriver {
  id: string;
  status: AutomationStatusValue;
  metadata: Record<string, unknown> | null;
  triggerConfig: unknown;
}

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

export async function readScheduleDriver(
  reader: Pick<typeof db, "select">,
  playbookId: string
): Promise<ScheduleDriver | null> {
  const [row] = await reader
    .select({
      id: automations.id,
      status: automations.status,
      metadata: automations.metadata,
      triggerConfig: automations.triggerConfig,
    })
    .from(playbookAutomations)
    .innerJoin(
      automations,
      eq(automations.id, playbookAutomations.automationId)
    )
    .where(
      and(
        eq(playbookAutomations.playbookId, playbookId),
        eq(playbookAutomations.role, RETIRED_SCHEDULE_ROLE)
      )
    )
    .limit(1);
  return row
    ? {
        ...row,
        metadata: (row.metadata as Record<string, unknown> | null) ?? null,
      }
    : null;
}

/** Pause and unlink a retired schedule's automation: it drives nothing any more. */
export async function retireScheduleDriver(
  tx: Tx,
  driver: ScheduleDriver,
  playbookId: string
): Promise<void> {
  await setAutomationStatus(tx, {
    id: driver.id,
    from: AUTOMATION_STATUSES,
    to: "paused",
    set: { nextRunAt: null },
  });
  await unlinkRetiredScheduleAutomation(tx, playbookId);
}

/**
 * The write door's half of the retirement: a `schedule` input replaces a
 * schedule still stored in the retired column (folded into an activator),
 * and `schedule: null` stops it. One clock either way: its automation is
 * paused and unlinked and the column cleared, in the door's transaction.
 */
export async function clearRetiredSchedule(
  tx: Tx,
  playbookId: string
): Promise<void> {
  const [row] = await tx
    .select({ schedule: playbooks.schedule })
    .from(playbooks)
    .where(eq(playbooks.id, playbookId));
  if (row?.schedule === null || row?.schedule === undefined) return;
  const driver = await readScheduleDriver(tx, playbookId);
  if (driver) await retireScheduleDriver(tx, driver, playbookId);
  await tx
    .update(playbooks)
    .set({ schedule: null })
    .where(eq(playbooks.id, playbookId));
}
