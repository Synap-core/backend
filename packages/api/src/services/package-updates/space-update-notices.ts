/**
 * "An update waits for this space", said to the space's owner: one notice per
 * template and version, which opens the update's review page and closes itself
 * once the update no longer waits (accepted, retired, the space archived).
 *
 * Reads the ONE standing (`listSpacePackages`), so it never says an update
 * waits where the Updates page says none does. Runs after a start's passes,
 * after each catalog sync (an update can arrive between two starts) and after
 * a person's apply.
 *
 * WHO HAS BEEN TOLD WHAT is kept on the space (`settings.updateNotices`,
 * `{ <template slug>: <version> }`), not read off the notice: a person can
 * delete a notice, and the next sync, ten minutes later, would tell them
 * again.
 */

import { createLogger } from "@synap-core/core";
import {
  and,
  db,
  drizzleSql,
  eq,
  inArray,
  notifications,
  NotificationStatus,
  workspaces,
} from "@synap/database";
import { NotificationService } from "../../notifications/NotificationService.js";
import { packageUpdateLink } from "../template-health.js";
import { listSpacePackages } from "./standing.js";

const logger = createLogger({ module: "space-update-notices" });

/** Spelled as `type:` so the producer tripwire sees this file produce it. */
const waiting = { type: "space.update_waiting" } as const;
export const SPACE_UPDATE_WAITING_TYPE = waiting.type;

const groupKeyOf = (slug: string, version: string) =>
  `space-update:${slug}:${version}`;

interface WaitingUpdate {
  userId: string;
  slug: string;
  version: string;
  name: string;
  /** The person's spaces nobody told them about yet, at this version. */
  untold: string[];
}

/**
 * Tell each owner what waits and close what no longer does. Never throws: a
 * notice must not stop a start, a sync or an update that already applied.
 */
export async function syncSpaceUpdateNotices(): Promise<{
  sent: number;
  closed: number;
}> {
  let sent = 0;
  let closed = 0;
  try {
    const waits = await waitingUpdates();
    closed = await closeSettled(waits);
    for (const w of waits) {
      if (w.untold.length === 0) continue;
      const id = await NotificationService.create({
        type: SPACE_UPDATE_WAITING_TYPE,
        userId: w.userId,
        workspaceId: null,
        sourceType: "system",
        sourceId: w.slug,
        workspaceUrl: packageUpdateLink(w.slug),
        groupKey: groupKeyOf(w.slug, w.version),
        data: { name: w.name },
      });
      // Not stored (the person muted it, or it failed): nobody was told.
      if (!id) continue;
      sent++;
      await markTold(w);
    }
  } catch (err) {
    logger.warn({ err }, "Space update notices not synced (tried again later)");
  }
  return { sent, closed };
}

async function waitingUpdates(): Promise<WaitingUpdate[]> {
  const waits = (await listSpacePackages()).filter(
    (p) => p.hasUpdate === true && p.latestVersion
  );
  const ids = [...new Set(waits.flatMap((p) => p.workspaceIds))];
  if (ids.length === 0) return [];
  const spaces = new Map(
    (
      await db
        .select({
          id: workspaces.id,
          ownerId: workspaces.ownerId,
          settings: workspaces.settings,
        })
        .from(workspaces)
        .where(inArray(workspaces.id, ids))
    ).map((s) => [s.id, s])
  );
  const out = new Map<string, WaitingUpdate>();
  for (const p of waits)
    for (const id of p.workspaceIds) {
      const space = spaces.get(id);
      if (!space) continue;
      const version = p.latestVersion!;
      const key = `${space.ownerId}:${p.slug}`;
      const entry = out.get(key) ?? {
        userId: space.ownerId,
        slug: p.slug,
        version,
        name: p.name,
        untold: [],
      };
      const told = (
        space.settings as { updateNotices?: Record<string, unknown> } | null
      )?.updateNotices;
      if (told?.[p.slug] !== version) entry.untold.push(id);
      out.set(key, entry);
    }
  return [...out.values()];
}

/** One statement per space, on its own key: a concurrent write is kept. */
async function markTold(w: WaitingUpdate): Promise<void> {
  await db
    .update(workspaces)
    .set({
      settings: drizzleSql`jsonb_set(
        coalesce(${workspaces.settings}, '{}'::jsonb),
        '{updateNotices}',
        coalesce(${workspaces.settings} -> 'updateNotices', '{}'::jsonb)
          || jsonb_build_object(${w.slug}::text, ${w.version}::text),
        true
      )`,
    })
    .where(inArray(workspaces.id, w.untold));
}

/** Dismiss the open notices of updates that no longer wait at that version. */
async function closeSettled(waits: readonly WaitingUpdate[]): Promise<number> {
  const live = new Set(
    waits.map((w) => `${w.userId}:${groupKeyOf(w.slug, w.version)}`)
  );
  const open = await db
    .select({
      id: notifications.id,
      userId: notifications.userId,
      groupKey: notifications.groupKey,
    })
    .from(notifications)
    .where(
      and(
        eq(notifications.type, SPACE_UPDATE_WAITING_TYPE),
        inArray(notifications.status, [
          NotificationStatus.UNREAD,
          NotificationStatus.SNOOZED,
        ])
      )
    );
  const settled = open
    .filter((n) => !live.has(`${n.userId}:${n.groupKey}`))
    .map((n) => n.id);
  if (settled.length > 0)
    await db
      .update(notifications)
      .set({ status: NotificationStatus.DISMISSED })
      .where(inArray(notifications.id, settled));
  return settled.length;
}
