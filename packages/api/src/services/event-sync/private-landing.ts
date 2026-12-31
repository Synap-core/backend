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
 *  - else a kind that has never landed anything (its first import, no cursor
 *    yet) lands in no space and filed for no space, whoever reads the space
 *    today: a space read by its owner alone may be opened tomorrow, and what
 *    it holds would go with it. Only their owner reads them
 *    (`ownerPrivateVisibleWhere`); their saved views and calendar still show
 *    them (founder, 31 Dec 2026: "keep today's");
 *  - a kind that once landed privately keeps doing so (`landedPrivate`), until
 *    its owner chooses a space;
 *  - else (a connection that landed records before this rule) the same, when
 *    anybody but the owner reads the space picked (another member, another
 *    person who owns it, or the space is open to the pod);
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
  notAnAppAgent,
  or,
  podVisibleSettingWhere,
  users,
} from "@synap/database";
import { workspaceMembers, workspaces } from "@synap/database/schema";
import { chosenSpaceOf } from "./declared-record-kinds.js";
import type { SyncKindContext } from "./sync-kind-registry.js";

/**
 * Does anybody but `owner` (or an agent `owner` created, an app's agent
 * excepted) read the space? A failed read throws: a sync never lands
 * somewhere on a guess.
 */
export async function othersReadSpace(
  spaceId: string,
  owner: string
): Promise<boolean> {
  // The owner's own agents act for them; an app's agent does not count as
  // the owner (an app can show what it reads to its own users), so its seat
  // makes the space read by somebody else.
  const ownAgents = db
    .select({ id: users.id })
    .from(users)
    .where(
      and(
        eq(users.createdByUserId, owner),
        eq(users.userType, "agent"),
        notAnAppAgent(users.id)
      )
    );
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
 * picked. Returns true when the records land privately on this run (the
 * caller records it as `landedPrivate`, so later runs keep it). A failed read
 * throws: the run fails and lands nowhere.
 */
export async function keepConnectionRecordsPrivate(
  ctx: Pick<
    SyncKindContext,
    "owner" | "workspaceId" | "landing" | "connectionSync"
  >,
  run: {
    /** The kind has never landed anything for this connection (no cursor). */
    firstLanding: boolean;
    /** An earlier run landed them privately (`landedPrivate`): it stays so. */
    landedPrivate: boolean;
  }
): Promise<boolean> {
  if (chosenSpaceOf(ctx.connectionSync?.intake) !== null) return false;
  const picked = ctx.workspaceId ?? ctx.landing?.homeWorkspaceId ?? null;
  const keep =
    run.firstLanding ||
    run.landedPrivate ||
    (picked !== null && (await othersReadSpace(picked, ctx.owner)));
  if (!keep) return false;
  ctx.workspaceId = null;
  if (ctx.landing) {
    ctx.landing = { ...ctx.landing, workspaceId: null, homeWorkspaceId: null };
  }
  return true;
}
