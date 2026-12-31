/**
 * A sentence kept on a session names what it waited on by its ref
 * (`proposal:<id>`). A personal request is its person's alone
 * (`personal-proposal-targets.ts`, @synap/database), and a session may be read
 * by others: the sentence then says what happened, and not to which request.
 */
import {
  and,
  db as sharedDb,
  eq,
  inArray,
  personalRequestSql,
  proposals,
} from "@synap/database";
import { isUuid } from "@synap-core/types/property-render";

const NAMED_REQUEST = / \(proposal:([^)]+)\)/gi;

/** Does this `until` ref (`proposal:<id>`) name a personal request? */
export async function isPersonalRequestRef(ref: string): Promise<boolean> {
  const id = /^proposal:(.+)$/i.exec(ref)?.[1];
  if (!id || !isUuid(id)) return false;
  const [row] = await sharedDb
    .select({ id: proposals.id })
    .from(proposals)
    .where(and(eq(proposals.id, id), personalRequestSql()))
    .limit(1);
  return row !== undefined;
}

/** `rows` with no `reason` naming a personal request. */
export async function withoutPersonalRefs<T extends { reason: string }>(
  rows: readonly T[],
  db: Pick<typeof sharedDb, "select"> = sharedDb
): Promise<T[]> {
  const ids = rows
    .flatMap((r) => [...r.reason.matchAll(NAMED_REQUEST)].map((m) => m[1]!))
    .filter(isUuid);
  if (ids.length === 0) return [...rows];
  const found = await db
    .select({ id: proposals.id })
    .from(proposals)
    .where(and(inArray(proposals.id, ids), personalRequestSql()));
  const personal = new Set(found.map((r) => r.id));
  return rows.map((r) => ({
    ...r,
    reason: r.reason.replace(NAMED_REQUEST, (named, id: string) =>
      personal.has(id.toLowerCase()) ? "" : named
    ),
  }));
}
