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
  getDb,
  withPack,
  workspaces,
  writeTemplateState,
  type WorkspaceSettings,
} from "@synap/database";

/** One update of a template at a time, whoever accepts it. */
export const UPDATE_LOCK = "space-update";
/** Two people accept at once: the second is told it is done, not refused. */
export const ALREADY_ACCEPTED =
  "Somebody else accepted this update just before you: it is done.";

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

/** One statement, on its own key: the other half, written meanwhile, is kept. */
export async function recordHalf(
  at: { workspaceId: string; slug: string; version: string },
  half: { owner: NonNullable<Halves["owner"]> } | { admin: AdminAnswer }
): Promise<void> {
  const key = drizzleSql`${workspaces.settings} #> array['updateParts', ${at.slug}::text]`;
  await db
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

/**
 * The admin's answer still covers what waits: something they were not shown
 * is not answered.
 */
export const answerFor = (
  answer: AdminAnswer | undefined,
  lines: readonly string[]
): "yes" | "no" | undefined =>
  answer && lines.every((l) => answer.lines.includes(l))
    ? answer.said
    : undefined;

/** Names one part to an admin without naming its space. */
export const partId = (
  at: { workspaceId: string; slug: string; version: string },
  lines: readonly string[]
): string =>
  createHash("sha256")
    .update(
      JSON.stringify([at.workspaceId, at.slug, at.version, [...lines].sort()])
    )
    .digest("hex")
    .slice(0, 32);

/** The version is recorded with nothing of it applied: its owner refused it. */
export async function landRefusedVersion(
  at: { workspaceId: string; slug: string; version: string },
  userId: string
): Promise<void> {
  await writeTemplateState(
    await getDb(),
    at.workspaceId,
    (current) => {
      const { slug, version } = at;
      if (current?.packs?.some((p) => p.slug === slug))
        return {
          packs: withPack(
            current.packs,
            { slug, version },
            new Date().toISOString()
          ),
        };
      return {
        state: "active",
        version,
        pendingVersion: null,
        proposals: null,
        failures: null,
        needsSetup: null,
      };
    },
    { userId }
  );
}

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
