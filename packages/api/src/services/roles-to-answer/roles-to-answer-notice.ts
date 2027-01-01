/**
 * The pod's admins are told once that people who joined before roles existed
 * wait for their answer (`roles-to-answer.ts`): one message, in their
 * language, that opens People, through the shared admin door
 * (`notifyPodAdmins`). It is a plain notice: it says no count, and is not
 * brought up to date; it closes (status only) once nobody is left to answer
 * for.
 *
 * Run at each start and with every catalog sync, and after an answer. That the
 * pod was told is kept on the pod's settings, not read off the message: a
 * person can delete a message, and must not be told again.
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
import { podPublicOrigin } from "../../utils/deep-links.js";
import { viewerLocale } from "../access-reading.js";
import { ownersToAsk } from "./roles-to-answer.js";

const logger = createLogger({ module: "roles-to-answer-notice" });

/** Spelled as `type:` so the producer tripwire sees this file produce it. */
const waiting = { type: "roles.to_answer" } as const;
export const ROLES_TO_ANSWER_TYPE = waiting.type;
export const ROLES_TO_ANSWER_TOLD_SETTING = "rolesToAnswerTold";
/** The one entry kept: the pod was told (the admins are told together). */
const POD_TOLD = "pod";

const en = {
  title: "People joined before roles existed",
  body: "Should they take part, or only read?",
} as const;
const fr: Catalog<typeof en> = {
  title: "Des personnes sont arrivées avant les rôles",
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
    // Closed once nobody is left to answer for.
    const settled = owners.size === 0 ? open.map((o) => o.id) : [];
    if (settled.length > 0)
      await db
        .update(notifications)
        .set({ status: NotificationStatus.ACTIONED })
        .where(inArray(notifications.id, settled));
    if (owners.size === 0 || (await alreadyTold()).size > 0) return;
    // Mark first: a second start while this one tells must not tell twice.
    await markTold(POD_TOLD);
    const { notifyPodAdmins } = await import("../presence/mode-change.js");
    await notifyPodAdmins({
      type: ROLES_TO_ANSWER_TYPE,
      data: {},
      workspaceUrl: peopleLink(),
      dataFor: async (userId) => {
        const t = createT(await viewerLocale(userId), CATALOGS);
        return { title: t("title"), body: t("body") };
      },
    });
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
