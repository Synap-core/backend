/**
 * Whoever can accept a space's update is told it waits, once each:
 *
 *   the pod's admins  ONE open notice each for the whole pod ("3 spaces have
 *                     an update waiting"), over the spaces one of them can
 *                     write in. It says a number and no name: an admin is not
 *                     in every space. When a skill, an automation, a view, an
 *                     agent or a capability waits too, it is still one line:
 *                     "7 updates are waiting", the rows of the Updates page;
 *   a space's owner   for a space no admin is in: one notice per space, by
 *                     its name, opening the update they accept themselves
 *                     (`owner-update.ts`). Also when it has it all but a key
 *                     or an account of theirs: no update, so no admin's, but
 *                     nobody else would tell them how to finish it;
 *   nobody            a space with neither is said to the admins, still
 *                     without its name: "1 private space has no owner who can
 *                     accept". Nobody gets a right from it. One that only
 *                     waits for a key is left out: it has no update.
 *
 * Every waiting space is in exactly one of the three, so none is announced
 * twice and none is lost.
 *
 * A notice is brought up to date until it is answered: reading it, or clearing
 * the bell, answers nothing. It closes once nothing waits for that person. Reads the ONE standing (`listSpacePackages`), so it never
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
  podAdmins,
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
import { BASE_DEFAULTS_SLUG } from "../template-apply/base-defaults.js";
import { presentOwners, spacesWritableBy } from "./space-writers.js";
import {
  isAcceptable,
  listSpacePackages,
  type InstalledPackage,
} from "./standing.js";

const logger = createLogger({ module: "space-update-notices" });

/** Spelled as `type:` so the producer tripwire sees this file produce it. */
const waiting = { type: "space.update_waiting" } as const;
export const SPACE_UPDATE_WAITING_TYPE = waiting.type;
const RETIRED_CAPABILITY_TYPE = "system.capability_update_available";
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
  /** Who said "Not now" to this version: it is no longer theirs to answer. */
  notNow: readonly string[];
  /** Its owner accepted: only the pod's part is left. */
  ownerDone: boolean;
  /** No update: all that is missing is this, the owner's to set up. */
  setup?: readonly string[];
  /** Beside spaces: who may answer it. */
  answerers?: readonly string[];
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
async function noticesFor(
  waits: readonly Wait[],
  /** What waits beside spaces, the admins' to answer. */
  others: readonly Wait[]
): Promise<Notice[]> {
  const admins = await resolvePodAdminUserIds();
  // Synap's own defaults are the admins' on every space, private ones too.
  const defaults = waits.filter((w) => w.slug === BASE_DEFAULTS_SLUG);
  const own = waits.filter((w) => w.slug !== BASE_DEFAULTS_SLUG);
  const updates = own.filter((w) => !w.setup);
  const ids = [...new Set(own.map((w) => w.workspaceId))];
  const byAdmins = await spacesWritableBy(admins, ids);
  const owners = await presentOwners(ids.filter((id) => !byAdmins.has(id)));

  // What a private space's update brings to every space is the admins' half.
  const { partsWaitingFor, waitingParts } = await import("./admin-part.js");
  const parts = owners.size > 0 ? await waitingParts() : [];

  const out: Notice[] = [];
  for (const userId of admins) {
    const forPod = partsWaitingFor(parts, userId).flatMap((p) =>
      own.filter(
        (w) => w.workspaceId === p.workspaceId && w.slug === p.pkg.slug
      )
    );
    const open = (list: readonly Wait[]) =>
      list.filter((w) => !w.notNow.includes(userId));
    const theirs = open(updates.filter((w) => byAdmins.has(w.workspaceId)));
    const nobody = open(
      updates.filter(
        (w) => !byAdmins.has(w.workspaceId) && !owners.has(w.workspaceId)
      )
    );
    const base = open(defaults);
    const beside = open(others.filter((w) => w.answerers?.includes(userId)));
    const lines = adminLines(
      countSpaces(theirs),
      countSpaces(nobody),
      base.length > 0,
      forPod.length,
      // Each is one row of the page, however many spaces have it.
      beside.length > 0
        ? new Set([...theirs, ...base, ...beside].map((w) => w.slug)).size
        : null
    );
    if (!lines) continue;
    out.push({
      userId,
      workspaceId: null,
      groupKey: GROUP_KEY,
      url: packageUpdatesLink(),
      data: lines,
      waits: [...theirs, ...nobody, ...base, ...beside, ...forPod],
    });
  }
  // An item no admin may write: its own person has the same one line.
  const itsPeople = new Set(others.flatMap((w) => w.answerers ?? []));
  for (const userId of itsPeople) {
    if (admins.includes(userId)) continue;
    const theirs = others.filter(
      (w) => w.answerers?.includes(userId) && !w.notNow.includes(userId)
    );
    const lines = adminLines(
      0,
      0,
      false,
      0,
      new Set(theirs.map((w) => w.slug)).size
    );
    if (theirs.length === 0 || !lines) continue;
    out.push({
      userId,
      workspaceId: null,
      groupKey: GROUP_KEY,
      url: packageUpdatesLink(),
      data: lines,
      waits: theirs,
    });
  }
  for (const [workspaceId, people] of owners)
    for (const userId of people) {
      const theirs = own.filter(
        (w) =>
          w.workspaceId === workspaceId &&
          !w.ownerDone &&
          !w.notNow.includes(userId)
      );
      const news = theirs.filter((w) => !w.setup);
      const needs = [...new Set(theirs.flatMap((w) => w.setup ?? []))];
      const first = news[0] ?? theirs[0];
      if (!first) continue;
      out.push({
        userId,
        workspaceId,
        groupKey: ownerGroupKey(workspaceId),
        url: packageUpdateLink(first.slug, workspaceId),
        data: {
          title:
            news.length === 0
              ? `"${first.name}" waits for your setup`
              : news.length === 1
                ? `"${first.name}" has an update waiting`
                : `"${first.name}" has ${news.length} updates waiting`,
          body: [
            ...(news.length > 0 ? [OWNER_BODY] : []),
            ...(needs.length > 0
              ? [
                  `It waits for: ${needs.join(", ")}. Once that is set up, finish it on its update page.`,
                ]
              : []),
          ].join(" "),
        },
        waits: theirs,
      });
    }
  return out;
}

const countSpaces = (waits: readonly Wait[]) =>
  new Set(waits.map((w) => w.workspaceId)).size;

const PARTS = "Parts for the whole pod wait, from a private space";

/** What an admin reads: the first line is what they can act on. */
function adminLines(
  spaces: number,
  nobody: number,
  defaults: boolean,
  parts: number,
  /** The page's rows, when not only spaces wait. */
  rows: number | null
): Notice["data"] | null {
  const orphans = `${nobody} private ${nobody === 1 ? "space has" : "spaces have"} no owner who can accept`;
  const base = "Synap's defaults have an update waiting";
  if (rows !== null)
    return {
      title: rows === 1 ? "1 update is waiting" : `${rows} updates are waiting`,
      body: [
        ADMIN_BODY,
        ...(parts > 0 ? [`${PARTS}.`] : []),
        ...(nobody > 0 ? [`${orphans}.`] : []),
      ].join(" "),
    };
  if (spaces > 0 || defaults)
    return {
      title: spaces > 0 ? `${spacesHave(spaces)} an update waiting` : base,
      body: [
        ADMIN_BODY,
        ...(spaces > 0 && defaults ? [`${base} too.`] : []),
        ...(parts > 0 ? [`${PARTS}.`] : []),
        ...(nobody > 0 ? [`${orphans}.`] : []),
      ].join(" "),
    };
  if (parts > 0)
    return {
      title: PARTS,
      body: [
        "See what they add for every space, and answer when you are ready.",
        ...(nobody > 0 ? [`${orphans}.`] : []),
      ].join(" "),
    };
  return nobody > 0
    ? {
        title: `${orphans} an update`,
        body: "Its update waits until it has an owner on this pod.",
      }
    : null;
}

/**
 * Tell each person what waits for them, and close what no longer does. Never
 * throws: a notice must not stop a start, a sync or an update that already
 * applied.
 */
export async function syncSpaceUpdateNotices(): Promise<Told> {
  const done: Told = { sent: 0, refreshed: 0, closed: 0 };
  try {
    const { finishSettled } = await import("./admin-part.js");
    await finishSettled();
    const open = await openNotices();
    const notices = await noticesFor(
      await waitingUpdates(),
      await waitingBeside()
    );
    const isFor = (n: Notice, o: (typeof open)[number]) =>
      o.type === SPACE_UPDATE_WAITING_TYPE &&
      o.userId === n.userId &&
      (o.workspaceId ?? null) === n.workspaceId;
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
      const held = open.find((o) => isFor(notice, o));
      if (held) {
        if (news.length === 0 && held.title === title && held.body === body)
          continue;
        await db
          .update(notifications)
          .set({
            title,
            body,
            ...(news.length > 0
              ? {
                  createdAt: drizzleSql`now()`,
                  status: NotificationStatus.UNREAD,
                }
              : {}),
          })
          .where(eq(notifications.id, held.id));
        done.refreshed++;
      } else {
        if (news.length === 0) continue; // deleted: they know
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

/**
 * This person's answer to these updates for now: "Not now", or a yes to their
 * own part. They stop being told of this version; a newer one asks again.
 */
export async function answerForNow(
  userId: string,
  slug: string,
  workspaceIds: readonly string[],
  version: string
): Promise<void> {
  for (const workspaceId of workspaceIds)
    await writeNotice({ workspaceId, slug, version }, "notNow", userId);
  await syncSpaceUpdateNotices();
}

/** How a waiting update beside spaces is kept on the record of who was told. */
const besideKey = (p: Pick<InstalledPackage, "kind" | "slug">) =>
  `${p.kind}:${p.slug}`;

/**
 * What waits beside spaces. It is in no space, so who was told is kept on the
 * pod's own one.
 */
async function waitingBeside(): Promise<Wait[]> {
  const { packagesWaiting } = await import("./plan.js");
  const waits = await packagesWaiting(await resolvePodAdminUserIds());
  if (waits.length === 0) return [];
  const { spaceId } = await podAdmins(db);
  if (!spaceId) return [];
  return withTold(
    waits.map((p) => ({ ...p, slug: besideKey(p), workspaceIds: [spaceId] }))
  );
}

/** "Not now" to an update beside spaces. False when none of it is theirs. */
export async function answerBesideForNow(
  userId: string,
  slug: string
): Promise<boolean> {
  const theirs = (await waitingBeside()).filter(
    (w) => w.slug.endsWith(`:${slug}`) && w.answerers?.includes(userId)
  );
  for (const w of theirs)
    await answerForNow(userId, w.slug, [w.workspaceId], w.version);
  return theirs.length > 0;
}

async function waitingUpdates(): Promise<Wait[]> {
  return withTold(
    (await listSpacePackages()).filter(
      (p) => p.hasUpdate === true && isAcceptable(p) && p.latestVersion
    )
  );
}

async function withTold(
  waits: ReadonlyArray<InstalledPackage & { answerers?: readonly string[] }>
): Promise<Wait[]> {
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
        parts: (w.settings as WorkspaceSettings | null)?.updateParts ?? {},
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
          notNow: before?.version === version ? (before.notNow ?? []) : [],
          ownerDone:
            space.parts[p.slug]?.version === version &&
            !!space.parts[p.slug]?.owner,
          ...(p.hasUpdate !== true && p.setupIn
            ? { setup: p.setupIn.flatMap((s) => s.needs) }
            : {}),
          ...(p.answerers ? { answerers: p.answerers } : {}),
        };
      })
  );
}

const openNotices = () =>
  db
    .select({
      id: notifications.id,
      type: notifications.type,
      userId: notifications.userId,
      workspaceId: notifications.workspaceId,
      title: notifications.title,
      body: notifications.body,
    })
    .from(notifications)
    .where(
      and(
        // The capabilities had a notice of their own before they were in this one.
        inArray(notifications.type, [
          SPACE_UPDATE_WAITING_TYPE,
          RETIRED_CAPABILITY_TYPE,
        ]),
        inArray(notifications.status, [
          // Read or cleared from the bell is not answered: it is still theirs.
          NotificationStatus.UNREAD,
          NotificationStatus.SNOOZED,
          NotificationStatus.READ,
          NotificationStatus.DISMISSED,
        ])
      )
    );

async function close(ids: string[]): Promise<number> {
  if (ids.length > 0)
    await db
      .update(notifications)
      .set({ status: NotificationStatus.ACTIONED })
      .where(inArray(notifications.id, ids));
  return ids.length;
}

async function markTold(waits: readonly Wait[], userId: string): Promise<void> {
  for (const w of waits) await writeNotice(w, "to", userId);
}

/** One statement per update, on its own key: a concurrent write is kept. */
async function writeNotice(
  {
    workspaceId,
    slug,
    version,
  }: Pick<Wait, "workspaceId" | "slug" | "version">,
  list: "to" | "notNow",
  userId: string
): Promise<void> {
  const key = drizzleSql`${workspaces.settings} #> array['updateNotices', ${slug}::text]`;
  const same = drizzleSql`${key} ->> 'version' = ${version}::text`;
  const kept = (name: "to" | "notNow") =>
    drizzleSql`(case when ${same} then coalesce(${key} -> ${name}::text, '[]'::jsonb) else '[]'::jsonb end)`;
  const add = drizzleSql`(case when ${kept(list)} ? ${userId}::text then '[]'::jsonb else to_jsonb(${userId}::text) end)`;
  await db
    .update(workspaces)
    .set({
      settings: drizzleSql`jsonb_set(
        coalesce(${workspaces.settings}, '{}'::jsonb),
        '{updateNotices}',
        coalesce(${workspaces.settings} -> 'updateNotices', '{}'::jsonb)
          || jsonb_build_object(${slug}::text, jsonb_build_object(
            'version', ${version}::text,
            'to', ${kept("to")} || ${list === "to" ? add : drizzleSql`'[]'::jsonb`},
            'notNow', ${kept("notNow")} || ${list === "notNow" ? add : drizzleSql`'[]'::jsonb`}
          )),
        true
      )`,
    })
    .where(eq(workspaces.id, workspaceId));
}
