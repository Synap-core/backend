/**
 * One update of a private space, answered in TWO HALVES when it also brings
 * something every space reads: the space's owner answers for the space, a pod
 * admin for the rest, in either order. What each said is kept on the space
 * (`settings.updateParts`, by template slug, for one version); the version
 * lands once both are answered.
 */
import { createHash } from "node:crypto";
import {
  db,
  drizzleSql,
  eq,
  workspaces,
  writeTemplateState,
  type WorkspaceSettings,
} from "@synap/database";
import { givenWhole } from "../template-apply/chosen-version.js";
import { isFor, type AdminAsk } from "./admin-asks.js";

/** One update of a template at a time, whoever accepts it. */
export const UPDATE_LOCK = "space-update";
/** Two people accept at once: the second is told it is done, not refused. */
export const ALREADY_ACCEPTED =
  "Somebody else accepted this update just before you: it is done.";
/** Their half was accepted; the update is not done yet. */
export const HALF_ACCEPTED =
  "Your part is already accepted; the other part still waits.";

type Halves = NonNullable<WorkspaceSettings["updateParts"]>[string];
export type AdminAnswer = NonNullable<Halves["admin"]>;

/** What was said of this version, on this space. */
export async function readHalves(
  workspaceId: string,
  slug: string,
  version: string
): Promise<Pick<Halves, "owner" | "admin">> {
  const [row] = await db
    .select({ settings: workspaces.settings })
    .from(workspaces)
    .where(eq(workspaces.id, workspaceId))
    .limit(1);
  const said = (row?.settings as WorkspaceSettings | null)?.updateParts?.[slug];
  return said?.version === version ? said : {};
}

/**
 * One statement, on its own key: the other half, written meanwhile, is kept.
 * `settles`: the space follows the catalog again (`givenWhole`), in the same
 * transaction.
 */
export async function recordHalf(
  at: { workspaceId: string; slug: string; version: string },
  half: { owner: NonNullable<Halves["owner"]> } | { admin: AdminAnswer },
  { settles = false }: { settles?: boolean } = {}
): Promise<void> {
  if (settles)
    return db.transaction(async (tx) => {
      await writeHalf(tx, at, half);
      await writeTemplateState(tx, at.workspaceId, (current) => {
        const given = givenWhole(current?.given, at.slug, at.version);
        return given === current?.given ? null : { given };
      });
    });
  await writeHalf(db, at, half);
}

async function writeHalf(
  conn: Pick<typeof db, "update">,
  at: { workspaceId: string; slug: string; version: string },
  half: { owner: NonNullable<Halves["owner"]> } | { admin: AdminAnswer }
): Promise<void> {
  const key = drizzleSql`${workspaces.settings} #> array['updateParts', ${at.slug}::text]`;
  await conn
    .update(workspaces)
    .set({
      settings: drizzleSql`jsonb_set(
        coalesce(${workspaces.settings}, '{}'::jsonb),
        '{updateParts}',
        coalesce(${workspaces.settings} -> 'updateParts', '{}'::jsonb)
          || jsonb_build_object(${at.slug}::text,
            (case when ${key} ->> 'version' = ${at.version}::text then ${key} else '{}'::jsonb end)
            || ${JSON.stringify({ version: at.version, ...half })}::jsonb),
        true
      )`,
    })
    .where(eq(workspaces.id, at.workspaceId));
}

/** What waits for a pod admin: what a yes takes, and what is asked one by one. */
export interface AdminHalf {
  lines: string[];
  asks: AdminAsk[];
  /** Refused before: shown folded, still theirs to tick, and never waited for. */
  folded: AdminAsk[];
}

/** What of it they have not answered yet: a box they did not see, or all. */
export function notAnswered(
  answer: AdminAnswer | undefined,
  half: AdminHalf
): AdminHalf {
  if (!answer || !half.lines.every((l) => answer.lines.includes(l)))
    return half;
  const open = (list: AdminAsk[]) =>
    list.filter((a) => !answer.choices?.includes(a.id));
  return { lines: [], asks: open(half.asks), folded: open(half.folded) };
}

/**
 * The admin's answer still covers what waits: something they were not shown
 * is not answered.
 */
export const answerFor = (
  answer: AdminAnswer | undefined,
  { lines, asks }: AdminHalf
): "yes" | "no" | undefined =>
  answer &&
  lines.every((l) => answer.lines.includes(l)) &&
  // A no leaves the whole part out: a box they did not see is asked with the
  // next version. A yes waits until each was seen.
  // One that was not for them holds nothing: it comes with the next version.
  (answer.said === "no" ||
    asks.every((a) => !isFor(a, answer.by) || answer.choices?.includes(a.id)))
    ? answer.said
    : undefined;

/** Names one part to an admin without naming its space. */
export const partId = (
  at: { workspaceId: string; slug: string; version: string },
  { lines, asks }: AdminHalf
): string =>
  createHash("sha256")
    .update(
      JSON.stringify([
        at.workspaceId,
        at.slug,
        at.version,
        [...lines].sort(),
        ...asks.map((a) => a.id).sort(),
      ])
    )
    .digest("hex")
    .slice(0, 32);

/** Was this part answered by a pod admin, whatever became of it since? */
export async function answeredPart(id: string): Promise<boolean> {
  const rows = await db
    .select({ id: workspaces.id })
    .from(workspaces)
    .where(
      drizzleSql`exists (select 1 from jsonb_each(coalesce(${workspaces.settings} -> 'updateParts', '{}'::jsonb)) p where p.value #>> '{admin,id}' = ${id})`
    )
    .limit(1);
  return rows.length > 0;
}

/** Whoever was told of it before is told again. */
export async function tellAnew(at: {
  workspaceId: string;
  slug: string;
}): Promise<void> {
  await db
    .update(workspaces)
    .set({
      settings: drizzleSql`${workspaces.settings} #- array['updateNotices', ${at.slug}::text]`,
    })
    .where(eq(workspaces.id, at.workspaceId));
}

/** Their yes did not finish it: it is theirs again, and they are told anew. */
export async function askOwnerAgain(at: {
  workspaceId: string;
  slug: string;
}): Promise<void> {
  await db
    .update(workspaces)
    .set({
      settings: drizzleSql`(${workspaces.settings} #- array['updateParts', ${at.slug}::text, 'owner']) #- array['updateNotices', ${at.slug}::text]`,
    })
    .where(eq(workspaces.id, at.workspaceId));
}
