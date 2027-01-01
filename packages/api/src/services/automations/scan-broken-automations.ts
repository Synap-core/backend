/**
 * THE telling of a broken automation: the pod turned it off (`status='error'`,
 * with an `errorMessage`), it stopped firing, and without this nobody knows.
 * A space rule tells the space's members (their work is not happening); a rule
 * for all spaces has no members, so it tells its owner's person. The error is
 * told to its owner's person; everybody else is told that it stopped.
 *
 * Called by the rule `builtin:turned-off-automation-told` on the fact owed with
 * the move (`turnAutomationOff`, jobs). ONCE PER BREAKAGE (founder D3, 21 Dec
 * 2026) AND PERSON: a notice written to them at or after the move already told
 * them, so a second delivery tells only those a failed one missed. A rule that
 * recovers and breaks again is told again. A notice that cannot be written
 * throws, once everybody else was told, so the job is retried.
 */

import {
  db,
  automations,
  notifications,
  eq,
  and,
  gte,
  personOfOwner,
} from "@synap/database";
import { createLogger } from "@synap-core/core";
import { DAY_MS } from "@synap-core/types/time";
import { AUTOMATION_STOPPED } from "../../notifications/notice-subject.js";
import { NotificationService } from "../../notifications/NotificationService.js";

const logger = createLogger({ module: "scan-broken-automations" });

/** Was anybody told now? False: it is on again, already told, or has nobody. */
export async function notifyAutomationBroken(
  automationId: string,
  /** When it was turned off. */
  brokeAt: Date
): Promise<boolean> {
  const [a] = await db
    .select({
      id: automations.id,
      workspaceId: automations.workspaceId,
      createdBy: automations.createdBy,
      name: automations.name,
      errorMessage: automations.errorMessage,
    })
    .from(automations)
    .where(
      and(eq(automations.id, automationId), eq(automations.status, "error"))
    )
    .limit(1);
  if (!a) return false;

  const rows = await db
    .select({ userId: notifications.userId })
    .from(notifications)
    .where(
      and(
        eq(notifications.type, "automation.broken"),
        eq(notifications.sourceId, a.id),
        gte(notifications.createdAt, brokeAt)
      )
    );
  const told = new Set(rows.map((r) => r.userId));

  // The owner's person: an agent owner (a legacy row) stands for the human who
  // created it.
  const owner = await personOfOwner(db, a.createdBy);
  const dataFor = (userId: string) => ({
    automationId: a.id,
    automationName: a.name,
    errorMessage:
      (userId === owner ? a.errorMessage : null) ?? AUTOMATION_STOPPED,
  });
  const alert = {
    type: "automation.broken",
    sourceType: "system",
    sourceId: a.id,
  } as const;
  if (a.workspaceId) {
    const ids = await NotificationService.createForWorkspace({
      ...alert,
      data: {},
      dataFor,
      workspaceId: a.workspaceId,
      skipUserIds: told,
      rethrowFailure: true,
    });
    return ids.length > 0;
  }
  // No person (a system owner, an orphaned agent): said in the log rather than
  // notifying an id no one reads.
  if (!owner) {
    logger.warn(
      { automationId: a.id, createdBy: a.createdBy },
      "automation.broken: a rule for all spaces has no person to tell"
    );
    return false;
  }
  if (told.has(owner)) return false;
  const id = await NotificationService.create({
    ...alert,
    data: dataFor(owner),
    workspaceId: null,
    userId: owner,
    rethrowFailure: true,
  });
  return Boolean(id);
}

/** How old a breakage may be and still be news at boot. */
const NEWS_FOR_DAYS = 7;

/**
 * Once at boot: the automations already turned off that nobody was told of. An
 * older version found them by a scan every six hours and owed no fact, so one
 * it turned off since its last scan has no rule to tell it. Each is told once
 * (`notifyAutomationBroken`), and an old one never: a boot is not the time to
 * bring up months of them.
 */
export async function announceUntoldBrokenAutomations(
  now: Date = new Date()
): Promise<number> {
  const broken = await db
    .select({ id: automations.id, brokeAt: automations.updatedAt })
    .from(automations)
    .where(
      and(
        eq(automations.status, "error"),
        gte(
          automations.updatedAt,
          new Date(now.getTime() - NEWS_FOR_DAYS * DAY_MS)
        )
      )
    );
  let told = 0;
  for (const a of broken) {
    try {
      if (await notifyAutomationBroken(a.id, a.brokeAt)) told++;
    } catch (err) {
      logger.warn(
        { err, automationId: a.id },
        "automation.broken: not told at boot; the next boot tries again"
      );
    }
  }
  return told;
}
