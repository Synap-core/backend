/**
 * What one person's connection brings in is theirs until they share it
 * (founder, 31 Dec 2026, extending decision eff3f76e "only what is shared"
 * from mail to every source).
 *
 * A sync picks where its records land without asking whose account it is: the
 * space the tool row is used in, the one space that homes the kind, the space
 * of whoever started the run. This is the one rule applied after that pick,
 * on every run, for every kind:
 *  - the owner CHOSE a space for this connection's kind (`intake.space`): the
 *    records land there, as chosen;
 *  - else, when anybody but the owner reads the space picked (another member,
 *    another person who owns it, or the space is open to the pod), the records
 *    land in no space and filed for no space: only their owner reads them
 *    (`ownerPrivateVisibleWhere`), and their saved views and calendar still
 *    show them (founder, 31 Dec 2026: "keep today's");
 *  - else (a space only the owner reads, or no space at all) nothing changes.
 *
 * Computed each run, never stored: opening the space or adding a member
 * later makes the next run land privately. Records already imported stay
 * where they are, and a record the run matches keeps its own space.
 */
import {
  and,
  db,
  drizzleSql,
  eq,
  exists,
  ne,
  or,
  podVisibleSettingWhere,
  users,
} from "@synap/database";
import { workspaceMembers, workspaces } from "@synap/database/schema";
import { chosenSpaceOf } from "./declared-record-kinds.js";
import type { SyncKindContext } from "./sync-kind-registry.js";

/**
 * Does anybody but `owner` (or an agent `owner` created) read the space? A
 * failed read throws: a sync never lands somewhere on a guess.
 */
export async function othersReadSpace(
  spaceId: string,
  owner: string
): Promise<boolean> {
  const ownAgents = db
    .select({ id: users.id })
    .from(users)
    .where(and(eq(users.createdByUserId, owner), eq(users.userType, "agent")));
  const [row] = await db
    .select({ id: workspaces.id })
    .from(workspaces)
    .where(
      and(
        eq(workspaces.id, spaceId),
        or(
          podVisibleSettingWhere(),
          and(
            drizzleSql`${workspaces.ownerId} IS NOT NULL`,
            ne(workspaces.ownerId, owner)
          ),
          exists(
            db
              .select({ one: drizzleSql`1` })
              .from(workspaceMembers)
              .where(
                and(
                  eq(workspaceMembers.workspaceId, spaceId),
                  ne(workspaceMembers.userId, owner),
                  drizzleSql`${workspaceMembers.userId} NOT IN (${ownAgents})`
                )
              )
          )
        )
      )
    )
    .limit(1);
  return !!row;
}

/**
 * Apply the rule to a kind's run context, in place, after its space was
 * picked. Returns true when the records now land privately.
 */
export async function keepConnectionRecordsPrivate(
  ctx: Pick<
    SyncKindContext,
    "owner" | "workspaceId" | "landing" | "connectionSync"
  >
): Promise<boolean> {
  if (chosenSpaceOf(ctx.connectionSync?.intake) !== null) return false;
  const picked = ctx.workspaceId ?? ctx.landing?.homeWorkspaceId ?? null;
  if (picked === null) return false;
  if (!(await othersReadSpace(picked, ctx.owner))) return false;
  ctx.workspaceId = null;
  if (ctx.landing) {
    ctx.landing = { ...ctx.landing, workspaceId: null, homeWorkspaceId: null };
  }
  return true;
}
