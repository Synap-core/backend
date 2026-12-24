/**
 * "3 spaces have an update waiting", said to the people who can act on it: the
 * pod's admins (only they read and apply updates, `routers/package-updates.ts`).
 * ONE open notice per admin for the whole pod. It opens the Updates page, is
 * brought up to date while nobody has read it, and closes once nothing waits.
 *
 * It says a number and no name: an admin is not in every space, and a space
 * they cannot read still counts. Synap's own defaults are one line on the
 * Updates page, for every space behind: they are said once, not per space.
 *
 * Reads the ONE standing (`listSpacePackages`), so it never says an update
 * waits where the Updates page says none does. Runs after a start's passes,
 * after each catalog sync (an update can arrive between two starts) and after
 * a person's apply.
 *
 * WHO WAS TOLD WHAT is kept on the space (`settings.updateNotices`: template
 * slug to its version and the admins told), not read off the notice: a person
 * can delete a notice, and the next sync, ten minutes later, would tell them
 * again. A new admin is on no list, and is told.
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
  type WorkspaceSettings,
} from "@synap/database";
import { getNotificationDef } from "../../notifications/registry.js";
import {
  NotificationService,
  renderNotificationText,
} from "../../notifications/NotificationService.js";
import { resolvePodAdminUserIds } from "../capabilities/pod-owner.js";
import { packageUpdatesLink } from "../template-health.js";
import { BASE_DEFAULTS_SLUG } from "../template-apply/base-defaults.js";
import { listSpacePackages } from "./standing.js";

const logger = createLogger({ module: "space-update-notices" });

/** Spelled as `type:` so the producer tripwire sees this file produce it. */
const waiting = { type: "space.update_waiting" } as const;
export const SPACE_UPDATE_WAITING_TYPE = waiting.type;
/** One for the pod: a start and a sync at once cannot make two of it. */
const GROUP_KEY = "space-updates";

/** One update waiting on one space. */
interface Wait {
  workspaceId: string;
  slug: string;
  version: string;
  /** The admins told of this version on this space. */
  told: readonly string[];
}

const ADMIN_BODY =
  "See what each new version brings, and update when you are ready.";

/** What an admin reads: the spaces that wait, and Synap's defaults as one. */
function adminLines(
  spaces: number,
  defaults: boolean
): { title: string; body: string } {
  const base = "Synap's defaults have an update waiting";
  if (spaces === 0) return { title: base, body: ADMIN_BODY };
  return {
    title: `${spaces === 1 ? "1 space has" : `${spaces} spaces have`} an update waiting`,
    body: defaults ? `${ADMIN_BODY} ${base} too.` : ADMIN_BODY,
  };
}

/**
 * Tell each admin what waits, and close what no longer does. Never throws: a
 * notice must not stop a start, a sync or an update that already applied.
 */
export async function syncSpaceUpdateNotices(): Promise<{
  sent: number;
  refreshed: number;
  closed: number;
}> {
  const done = { sent: 0, refreshed: 0, closed: 0 };
  try {
    const waits = await waitingUpdates();
    const open = await openNotices();
    if (waits.length === 0) {
      done.closed = await close(open.map((n) => n.id));
      return done;
    }
    const data = adminLines(
      new Set(
        waits
          .filter((w) => w.slug !== BASE_DEFAULTS_SLUG)
          .map((w) => w.workspaceId)
      ).size,
      waits.some((w) => w.slug === BASE_DEFAULTS_SLUG)
    );
    const { title, body } = renderNotificationText(
      getNotificationDef(SPACE_UPDATE_WAITING_TYPE)!,
      data
    );
    const admins = await resolvePodAdminUserIds();
    // Somebody who is no longer an admin cannot act on it any more.
    done.closed = await close(
      open.filter((n) => !admins.includes(n.userId)).map((n) => n.id)
    );
    for (const userId of admins) {
      const news = waits.filter((w) => !w.told.includes(userId));
      const unread = open.find((n) => n.userId === userId);
      if (unread) {
        if (news.length === 0 && unread.title === title && unread.body === body)
          continue;
        await db
          .update(notifications)
          .set({
            title,
            body,
            ...(news.length > 0 ? { createdAt: drizzleSql`now()` } : {}),
          })
          .where(eq(notifications.id, unread.id));
        done.refreshed++;
      } else {
        if (news.length === 0) continue; // read or deleted: they know
        const id = await NotificationService.create({
          type: SPACE_UPDATE_WAITING_TYPE,
          userId,
          workspaceId: null,
          sourceType: "system",
          workspaceUrl: packageUpdatesLink(),
          groupKey: GROUP_KEY,
          data,
        });
        // Not stored: they muted it, it failed, or a pass at the same moment
        // stored it and marks them told itself.
        if (!id) continue;
        done.sent++;
      }
      await markTold(news, userId);
    }
  } catch (err) {
    logger.warn({ err }, "Space update notices not synced (tried again later)");
  }
  return done;
}

async function waitingUpdates(): Promise<Wait[]> {
  const waits = (await listSpacePackages()).filter(
    (p) => p.hasUpdate === true && p.latestVersion
  );
  const ids = [...new Set(waits.flatMap((p) => p.workspaceIds))];
  if (ids.length === 0) return [];
  const told = new Map(
    (
      await db
        .select({ id: workspaces.id, settings: workspaces.settings })
        .from(workspaces)
        .where(inArray(workspaces.id, ids))
    ).map((w) => [
      w.id,
      (w.settings as WorkspaceSettings | null)?.updateNotices ?? {},
    ])
  );
  return waits.flatMap((p) =>
    p.workspaceIds
      .filter((id) => told.has(id))
      .map((workspaceId) => {
        const version = p.latestVersion!;
        const before = told.get(workspaceId)![p.slug];
        return {
          workspaceId,
          slug: p.slug,
          version,
          told: before?.version === version ? before.to : [],
        };
      })
  );
}

const openNotices = () =>
  db
    .select({
      id: notifications.id,
      userId: notifications.userId,
      title: notifications.title,
      body: notifications.body,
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

async function close(ids: string[]): Promise<number> {
  if (ids.length > 0)
    await db
      .update(notifications)
      .set({ status: NotificationStatus.DISMISSED })
      .where(inArray(notifications.id, ids));
  return ids.length;
}

/** One statement per update, on its own key: a concurrent write is kept. */
async function markTold(waits: readonly Wait[], userId: string): Promise<void> {
  for (const w of waits) {
    const key = drizzleSql`${workspaces.settings} #> array['updateNotices', ${w.slug}::text]`;
    await db
      .update(workspaces)
      .set({
        settings: drizzleSql`jsonb_set(
          coalesce(${workspaces.settings}, '{}'::jsonb),
          '{updateNotices}',
          coalesce(${workspaces.settings} -> 'updateNotices', '{}'::jsonb)
            || jsonb_build_object(${w.slug}::text, jsonb_build_object(
              'version', ${w.version}::text,
              'to', (case when ${key} ->> 'version' = ${w.version}::text
                       then ${key} -> 'to' else '[]'::jsonb end)
                    || to_jsonb(${userId}::text)
            )),
          true
        )`,
      })
      .where(eq(workspaces.id, w.workspaceId));
  }
}
