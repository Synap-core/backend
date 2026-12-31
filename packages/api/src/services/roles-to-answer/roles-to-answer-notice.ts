/**
 * Each OWNER is told once that people who joined before roles existed wait for
 * their answer (`roles-to-answer.ts`): one message, in their language, that
 * opens People. An owner with nobody to answer for hears nothing.
 *
 * Run at each start and with every catalog sync, and after an answer: the open
 * message says how many are left, and closes once nobody is. WHO WAS TOLD is
 * kept on the pod's settings, not read off the message: a person can delete a
 * message, and must not be told again.
 */
import { createLogger } from "@synap-core/core";
import { UNCHOSEN_VIEWERS } from "@synap-core/types/grants";
import { createT, type Catalog } from "@synap-core/types/i18n";
import {
  and,
  db,
  drizzleSql,
  eq,
  inArray,
  notifications,
  NotificationStatus,
  podSettings,
  writeMemberWhereNobodyChose,
} from "@synap/database";
import { NotificationService } from "../../notifications/NotificationService.js";
import { podPublicOrigin } from "../../utils/deep-links.js";
import { viewerLocale } from "../access-reading.js";
import { ownersToAsk } from "./roles-to-answer.js";

const logger = createLogger({ module: "roles-to-answer-notice" });

/** Spelled as `type:` so the producer tripwire sees this file produce it. */
const waiting = { type: "roles.to_answer" } as const;
export const ROLES_TO_ANSWER_TYPE = waiting.type;
export const ROLES_TO_ANSWER_TOLD_SETTING = "rolesToAnswerTold";

const en = {
  title:
    "{n, plural, one {# person} other {# people}} joined before roles existed",
  body: "Should they take part, or only read?",
} as const;
const fr: Catalog<typeof en> = {
  title:
    "{n, plural, one {# personne est arrivée} many {# de personnes sont arrivées} other {# personnes sont arrivées}} avant les rôles",
  body: "Participer, ou seulement lire ?",
};
const CATALOGS = { en, fr };

/** People, by the pod's own link: it opens on whichever site serves the page. */
const peopleLink = () => `${podPublicOrigin() ?? ""}/open/people`;

/**
 * Tell, bring up to date, or close. When nobody is to be asked
 * (`UNCHOSEN_VIEWERS` says `members`), the role is written instead, and any
 * message still open closes. Never throws: it stops no start.
 */
export async function syncRolesToAnswerNotices(): Promise<void> {
  try {
    if (UNCHOSEN_VIEWERS.until === "members")
      await writeMemberWhereNobodyChose(db);
    const owners = await ownersToAsk();
    const open = await openNotices();
    const settled = open.filter((o) => !owners.has(o.userId)).map((o) => o.id);
    if (settled.length > 0)
      await db
        .update(notifications)
        .set({ status: NotificationStatus.ACTIONED })
        .where(inArray(notifications.id, settled));
    if (owners.size === 0) return;
    const told = await alreadyTold();
    for (const [userId, n] of owners) {
      const t = createT(await viewerLocale(userId), CATALOGS);
      const data = { title: t("title", { n }), body: t("body") };
      const held = open.find((o) => o.userId === userId);
      if (held) {
        if (held.title !== data.title)
          await db
            .update(notifications)
            .set(data)
            .where(eq(notifications.id, held.id));
        continue;
      }
      if (told.has(userId)) continue;
      const id = await NotificationService.create({
        type: ROLES_TO_ANSWER_TYPE,
        userId,
        workspaceId: null,
        sourceType: "system",
        workspaceUrl: peopleLink(),
        groupKey: "roles-to-answer",
        data,
      });
      if (id) await markTold(userId);
    }
  } catch (err) {
    logger.warn({ err }, "Roles to answer not said (tried again later)");
  }
}

const openNotices = () =>
  db
    .select({
      id: notifications.id,
      userId: notifications.userId,
      title: notifications.title,
    })
    .from(notifications)
    .where(
      and(
        eq(notifications.type, ROLES_TO_ANSWER_TYPE),
        // Read or cleared from the bell is not answered: it is still theirs.
        inArray(notifications.status, [
          NotificationStatus.UNREAD,
          NotificationStatus.SNOOZED,
          NotificationStatus.READ,
          NotificationStatus.DISMISSED,
        ])
      )
    );

const settingsRow = async () =>
  (
    await db
      .select({ id: podSettings.id, settings: podSettings.settings })
      .from(podSettings)
      .orderBy(podSettings.createdAt)
      .limit(1)
  )[0];

async function alreadyTold(): Promise<Set<string>> {
  const settings = (await settingsRow())?.settings as
    Record<string, unknown> | undefined;
  const ids = settings?.[ROLES_TO_ANSWER_TOLD_SETTING];
  return new Set(Array.isArray(ids) ? ids.map(String) : []);
}

async function markTold(userId: string): Promise<void> {
  const row = await settingsRow();
  if (!row) {
    await db.insert(podSettings).values({
      settings: { [ROLES_TO_ANSWER_TOLD_SETTING]: [userId] } as never,
    });
    return;
  }
  await db
    .update(podSettings)
    .set({
      settings: drizzleSql`jsonb_set(
        coalesce(${podSettings.settings}, '{}'::jsonb),
        '{rolesToAnswerTold}',
        coalesce(${podSettings.settings} -> 'rolesToAnswerTold', '[]'::jsonb)
          || to_jsonb(${userId}::text),
        true
      )`,
      updatedAt: new Date(),
    })
    .where(eq(podSettings.id, row.id));
}
