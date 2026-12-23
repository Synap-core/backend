/**
 * Whoever can accept a space's update is told it waits, once each:
 *
 *   the pod's admins  ONE open notice each for the whole pod ("3 spaces have
 *                     an update waiting"), over the spaces one of them can
 *                     write in. It says a number and no name: an admin is not
 *                     in every space;
 *   a space's owner   for a space no admin is in: one notice per space, by
 *                     its name, opening the update they accept themselves
 *                     (`owner-update.ts`);
 *   nobody            a space with neither is said to the admins, still
 *                     without its name: "1 private space has no owner who can
 *                     accept". Nobody gets a right from it.
 *
 * Every waiting space is in exactly one of the three, so none is announced
 * twice and none is lost.
 *
 * A notice is brought up to date while nobody has read it, and closes once
 * nothing waits. Reads the ONE standing (`listSpacePackages`), so it never
 * says an update waits where the Updates page says none does. Runs after a
 * start's passes, after each catalog sync (an update can arrive between two
 * starts) and after a person's apply.
 *
 * WHO WAS TOLD WHAT is kept on the space (`settings.updateNotices`: template
 * slug to its version and the people told), not read off the notice: a person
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
import { packageUpdateLink, packageUpdatesLink } from "../template-health.js";
import { presentOwners, spacesWritableBy } from "./space-writers.js";
import { listSpacePackages } from "./standing.js";

const logger = createLogger({ module: "space-update-notices" });

/** Spelled as `type:` so the producer tripwire sees this file produce it. */
const waiting = { type: "space.update_waiting" } as const;
export const SPACE_UPDATE_WAITING_TYPE = waiting.type;
/** One for the pod: a start and a sync at once cannot make two of it. */
const GROUP_KEY = "space-updates";
/** One for each space an owner accepts for. */
const ownerGroupKey = (workspaceId: string) => `space-update:${workspaceId}`;

/** One update waiting on one space. */
interface Wait {
  workspaceId: string;
  /** The space's own name: said to its owner only. */
  name: string;
  slug: string;
  version: string;
  /** The people told of this version on this space. */
  told: readonly string[];
}

interface Told {
  sent: number;
  refreshed: number;
  closed: number;
}

/** One notice as it should read now, for one person. */
interface Notice {
  userId: string;
  /** Null for the admins' one notice; an owner's is on their space. */
  workspaceId: string | null;
  groupKey: string;
  url: string;
  data: { title: string; body: string };
  waits: readonly Wait[];
}

const spacesHave = (n: number) =>
  n === 1 ? "1 space has" : `${n} spaces have`;
const OWNER_BODY =
  "See what the new version brings, and accept it when you are ready.";
const ADMIN_BODY =
  "See what each new version brings, and update when you are ready.";

/** Every waiting space, with the people it is said to. */
async function noticesFor(waits: readonly Wait[]): Promise<Notice[]> {
  const ids = [...new Set(waits.map((w) => w.workspaceId))];
  const admins = await resolvePodAdminUserIds();
  const byAdmins = await spacesWritableBy(admins, ids);
  const owners = await presentOwners(ids.filter((id) => !byAdmins.has(id)));
  const nobody = ids.filter((id) => !byAdmins.has(id) && !owners.has(id));
  const orphans =
    nobody.length === 0
      ? null
      : `${nobody.length} private ${nobody.length === 1 ? "space has" : "spaces have"} no owner who can accept`;

  const out: Notice[] = [];
  if (byAdmins.size > 0 || orphans) {
    const theirs = waits.filter((w) => !owners.has(w.workspaceId));
    const data =
      byAdmins.size > 0
        ? {
            title: `${spacesHave(byAdmins.size)} an update waiting`,
            body: orphans ? `${ADMIN_BODY} ${orphans}.` : ADMIN_BODY,
          }
        : {
            title: `${orphans} an update`,
            body: "Its update waits until it has an owner on this pod.",
          };
    for (const userId of admins)
      out.push({
        userId,
        workspaceId: null,
        groupKey: GROUP_KEY,
        url: packageUpdatesLink(),
        data,
        waits: theirs,
      });
  }
  for (const [workspaceId, people] of owners) {
    const theirs = waits.filter((w) => w.workspaceId === workspaceId);
    for (const userId of people)
      out.push({
        userId,
        workspaceId,
        groupKey: ownerGroupKey(workspaceId),
        url: packageUpdateLink(theirs[0]!.slug, workspaceId),
        data: {
          title:
            theirs.length === 1
              ? `"${theirs[0]!.name}" has an update waiting`
              : `"${theirs[0]!.name}" has ${theirs.length} updates waiting`,
          body: OWNER_BODY,
        },
        waits: theirs,
      });
  }
  return out;
}

/**
 * Tell each person what waits for them, and close what no longer does. Never
 * throws: a notice must not stop a start, a sync or an update that already
 * applied.
 */
export async function syncSpaceUpdateNotices(): Promise<Told> {
  const done: Told = { sent: 0, refreshed: 0, closed: 0 };
  try {
    const open = await openNotices();
    const notices = await noticesFor(await waitingUpdates());
    const isFor = (n: Notice, o: (typeof open)[number]) =>
      o.userId === n.userId && (o.workspaceId ?? null) === n.workspaceId;
    // Nothing waits for them any more, or somebody else can act on it now.
    done.closed = await close(
      open.filter((o) => !notices.some((n) => isFor(n, o))).map((o) => o.id)
    );
    for (const notice of notices) {
      const { userId } = notice;
      const news = notice.waits.filter((w) => !w.told.includes(userId));
      const { title, body } = renderNotificationText(
        getNotificationDef(SPACE_UPDATE_WAITING_TYPE)!,
        notice.data
      );
      const unread = open.find((o) => isFor(notice, o));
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
          workspaceId: notice.workspaceId,
          sourceType: "system",
          workspaceUrl: notice.url,
          groupKey: notice.groupKey,
          data: notice.data,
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

/** The owner just accepted: what is left waits for a pod admin, not for them. */
export async function settleOwnerNotice(
  userId: string,
  workspaceId: string
): Promise<void> {
  await db
    .update(notifications)
    .set({ status: NotificationStatus.READ })
    .where(
      and(
        eq(notifications.type, SPACE_UPDATE_WAITING_TYPE),
        eq(notifications.userId, userId),
        eq(notifications.workspaceId, workspaceId),
        eq(notifications.status, NotificationStatus.UNREAD)
      )
    );
}

async function waitingUpdates(): Promise<Wait[]> {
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
          name: workspaces.name,
          settings: workspaces.settings,
        })
        .from(workspaces)
        .where(inArray(workspaces.id, ids))
    ).map((w) => [
      w.id,
      {
        name: w.name,
        told: (w.settings as WorkspaceSettings | null)?.updateNotices ?? {},
      },
    ])
  );
  return waits.flatMap((p) =>
    p.workspaceIds
      .filter((id) => spaces.has(id))
      .map((workspaceId) => {
        const version = p.latestVersion!;
        const space = spaces.get(workspaceId)!;
        const before = space.told[p.slug];
        return {
          workspaceId,
          name: space.name,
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
      workspaceId: notifications.workspaceId,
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
