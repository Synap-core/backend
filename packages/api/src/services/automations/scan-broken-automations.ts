/**
 * scanBrokenAutomations — a broken automation is otherwise INVISIBLE: the system
 * flips it to `status='error'` (with an `errorMessage`), it silently stops firing,
 * and nothing tells the user. This cron finds those and pushes ONE
 * `automation.broken` notification per broken automation to the workspace members
 * (fan-out — a dead automation means the whole workspace's work isn't happening),
 * or, for a rule that applies to all spaces, to its owner.
 *
 * Config-over-code producer (all presentation lives in the registry entry). The
 * "broken" signal is deliberately the explicit `status='error'` state ONLY — NOT
 * the `nextRunAt IS NULL` heuristic, which false-positives on healthy crons (a
 * known bug class). Deduped by a 24h cooldown so a persistently-broken automation
 * is not re-notified every tick.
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
import { NotificationService } from "../../notifications/NotificationService.js";

const logger = createLogger({ module: "scan-broken-automations" });

/** Don't re-notify the same broken automation more than once per this window. */
const RENOTIFY_COOLDOWN_MS = 24 * 60 * 60 * 1000; // 24h

export async function scanBrokenAutomations(): Promise<{
  scanned: number;
  notified: number;
}> {
  // Every explicitly-errored automation. A space rule tells the space's
  // members; a rule that applies to all spaces (workspaceId null) has no
  // members to fan out to, so it tells its owner (`createdBy`, the person it
  // runs for). It used to be skipped: a pod-wide rule the breaker turned off
  // was never announced to anyone.
  const broken = await db
    .select({
      id: automations.id,
      workspaceId: automations.workspaceId,
      createdBy: automations.createdBy,
      name: automations.name,
      errorMessage: automations.errorMessage,
    })
    .from(automations)
    .where(eq(automations.status, "error"));

  let notified = 0;
  const cooldownFloor = new Date(Date.now() - RENOTIFY_COOLDOWN_MS);

  for (const a of broken) {
    // One rule's failed read (its cooldown or its owner's person) is logged
    // and skips only that rule: it is not told this tick (the next tick
    // retries), and the scan goes on to the others.
    try {
      // Cooldown: skip if we already alerted for this automation within the window
      // (keyed on the automation alone, so it holds for both audiences).
      const [recent] = await db
        .select({ id: notifications.id })
        .from(notifications)
        .where(
          and(
            eq(notifications.type, "automation.broken"),
            eq(notifications.sourceId, a.id),
            gte(notifications.createdAt, cooldownFloor)
          )
        )
        .limit(1);
      if (recent) continue;

      const alert = {
        type: "automation.broken",
        sourceType: "system",
        sourceId: a.id,
        data: {
          automationId: a.id,
          automationName: a.name,
          errorMessage:
            a.errorMessage ?? "The automation stopped with an error.",
        },
      } as const;
      let sent: Promise<unknown>;
      if (a.workspaceId) {
        sent = NotificationService.createForWorkspace({
          ...alert,
          workspaceId: a.workspaceId,
        });
      } else {
        // The owner's person: an agent owner (a legacy row) stands for the
        // human who created it. No person (a system owner, an orphaned agent):
        // nobody to tell, said in the log rather than notifying an id no one
        // reads.
        const owner = await personOfOwner(db, a.createdBy);
        if (!owner) {
          logger.warn(
            { automationId: a.id, createdBy: a.createdBy },
            "automation.broken: a rule for all spaces has no person to tell"
          );
          continue;
        }
        sent = NotificationService.create({
          ...alert,
          workspaceId: null,
          userId: owner,
        });
      }
      await sent.catch((err) =>
        logger.warn(
          { err, automationId: a.id },
          "automation.broken notify failed"
        )
      );
      notified++;
    } catch (err) {
      logger.error(
        { err, automationId: a.id },
        "automation.broken: a read for this rule failed, not told this tick"
      );
    }
  }

  if (notified > 0) {
    logger.info(
      { scanned: broken.length, notified },
      "broken-automation scan complete"
    );
  }
  return { scanned: broken.length, notified };
}
