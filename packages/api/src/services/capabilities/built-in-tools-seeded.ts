/**
 * Which built-in tools this pod was ever given, and which of them somebody
 * removed. Kept on the pod-wide "Synap Core" entry (`metadata.seededTools`).
 *
 * A tool is a `skills` row and removing it deletes the row, so without this a
 * removed tool looks like one the pod never had, and every start brought it
 * back. With it: a name in `ever` that has no row was removed and stays away;
 * a name that is not in `ever` is new in this version and is seeded.
 *
 * `removed` is kept beside it because an older version of the software, run
 * after a rollback, does not know this list and makes a removed row again. It
 * keeps the list (the applier merges the entry's metadata), so the next start
 * of a version that knows it finds a row for a removed name. It never deletes
 * one: untouched, the tool is switched off; changed since, it is left as it is,
 * for good (`own`), because somebody may want it. The admins are told.
 *
 * A pod admin puts a removed tool back (`capabilities.putBackBuiltIn`).
 *
 * No built-in tool was ever renamed. One that is must carry its former name
 * here, or it would come as a new tool.
 */
import { and, capabilities, db, drizzleSql, eq, isNull } from "@synap/database";

/** The entry's address: its name, pod-wide. */
export const SYNAP_CORE_NAME = "Synap Core";
const KEY = "seededTools";

export interface SeededTools {
  ever: string[];
  removed: string[];
  /** Made again by an older version, then changed here: never written over. */
  own: string[];
}

type Conn = Pick<typeof db, "select" | "update">;

const where = () =>
  and(eq(capabilities.name, SYNAP_CORE_NAME), isNull(capabilities.workspaceId));

const names = (v: unknown): string[] =>
  Array.isArray(v) ? v.filter((n): n is string => typeof n === "string") : [];

function parse(metadata: unknown): SeededTools | null {
  const kept = (metadata as Record<string, unknown> | null)?.[KEY] as
    { ever?: unknown; removed?: unknown; own?: unknown } | null | undefined;
  if (!kept || typeof kept !== "object") return null;
  return {
    ever: names(kept.ever),
    removed: names(kept.removed),
    own: names(kept.own),
  };
}

/** `null` = no entry, or one from before the list. */
export async function readSeededTools(): Promise<SeededTools | null> {
  const [row] = await db
    .select({ metadata: capabilities.metadata })
    .from(capabilities)
    .where(where())
    .limit(1);
  return parse(row?.metadata);
}

/** Change the list under the entry's row lock. No entry = nothing to keep. */
export async function changeSeededTools(
  conn: Conn,
  change: (kept: SeededTools | null) => SeededTools
): Promise<void> {
  const [row] = await conn
    .select({ id: capabilities.id, metadata: capabilities.metadata })
    .from(capabilities)
    .where(where())
    .for("update")
    .limit(1);
  if (!row) return;
  const next = change(parse(row.metadata));
  const value = {
    ever: [...new Set(next.ever)].sort(),
    removed: [...new Set(next.removed)].sort(),
    own: [...new Set(next.own)].sort(),
  };
  await conn
    .update(capabilities)
    .set({
      metadata: drizzleSql`coalesce(${capabilities.metadata}, '{}'::jsonb) || ${JSON.stringify({ [KEY]: value })}::jsonb`,
    })
    .where(eq(capabilities.id, row.id));
}

/** A person removed a built-in tool: said in the transaction that deletes it. */
export async function noteBuiltInRemoved(
  conn: Conn,
  name: string
): Promise<void> {
  await changeSeededTools(conn, (kept) => ({
    ever: [...(kept?.ever ?? []), name],
    removed: [...(kept?.removed ?? []), name],
    own: (kept?.own ?? []).filter((n) => n !== name),
  }));
}
