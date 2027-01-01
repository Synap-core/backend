/**
 * A PERSONAL REQUEST IS SETTLED, never left undecidable
 * (`personal-proposal-targets.ts`, @synap/database).
 *
 * Two things the filing door could not finish are finished here, with the
 * SAME functions it uses:
 *
 *  - a request whose reading never happened (a capability run whose read
 *    failed, a request about private records the filing door could not
 *    read), in any status, is read now (`personWhoseAccountRequestUses`) and
 *    the answer is written on it. The page and the apply door read their one
 *    row first; this sweep reads the rest, undecided ones first. While it
 *    waits, the row is judged as its own person's, in the lists and on the
 *    page alike, so the two never disagree;
 *  - a request of an agent that HAS a person is written to that person (the
 *    lists read an agent as its person at once; the page and the apply door
 *    write it first).
 *
 * The sweep runs at boot and with the lapse sweep. Nothing is ended here. A
 * personal request nobody is left to decide (no person, gone from the pod,
 * an agent with no person, several people's own) is shown to a pod admin as
 * existing, to refuse it, and the unanswered sweep ends what nobody decides.
 */
import { createLogger } from "@synap-core/core";
import {
  and,
  db,
  drizzleSql,
  eq,
  inArray,
  isNotNull,
  isUnreadRequest,
  isPersonalRequest,
  not,
  notInArray,
  personalRequestOwner,
  personsOfOwners,
  SEVERAL_PEOPLE,
  or,
  personalRequestOwnerSql,
  personalRequestSql,
  proposals,
  UNDECIDED_PROPOSAL_STATUSES,
  users,
  ACTS_WITH_ACCOUNT_OF_KEY,
  unreadRequestSql,
  type PersonalRequestRow,
} from "@synap/database";
import { personWhoseAccountRequestUses } from "./request-account.js";
import { requestChangedPerson } from "./request-changed-person.js";

const logger = createLogger({ module: "settle-personal-requests" });

/** How many unread runs per page, and personal requests, one sweep reads. */
const PER_SWEEP = 500;
/** Pages of unread runs one sweep reads at most. */
const PAGES_PER_SWEEP = 10;

type RunRow = PersonalRequestRow & {
  id: string;
  targetId: string;
  workspaceId: string | null;
};

/** Write the reading on the row, only if it is still unread. */
async function writeAccountOf(id: string, owner: string | null): Promise<void> {
  await db
    .update(proposals)
    .set({
      data: drizzleSql`jsonb_set(coalesce(${proposals.data}, '{}'::jsonb), ${`{${ACTS_WITH_ACCOUNT_OF_KEY}}`}::text[], ${JSON.stringify(owner)}::jsonb, true)`,
    })
    .where(
      and(
        eq(proposals.id, id),
        drizzleSql`(${proposals.data} -> ${ACTS_WITH_ACCOUNT_OF_KEY}::text) IS NULL`
      )
    );
}

/** The person an owner id stands for: an agent's person, else itself. */
async function asPerson(owner: string): Promise<string> {
  if (owner === SEVERAL_PEOPLE) return owner;
  return (await personsOfOwners(db, [owner])).get(owner) ?? owner;
}

/**
 * Read whose account a waiting request uses, if nobody has, and write it; a
 * request an agent with a person is named for is written to that person.
 * Returns the row as it now stands (its `data` carries the reading). A
 * request with no person recorded stays unread: nobody can decide it, the
 * sweep ends it. A failed read throws.
 */
export async function settleRunRequest<R extends RunRow>(row: R): Promise<R> {
  const data = (row.data ?? {}) as Record<string, unknown>;
  const named = row.subjectUserId ?? row.createdBy;
  if (!named) return row;
  if (isUnreadRequest(row)) {
    // Read as the person the request is for, and written as theirs.
    const asUserId = await asPerson(named);
    const owner = await personWhoseAccountRequestUses({
      workspaceId: row.workspaceId,
      targetType: row.targetType,
      proposalType: row.proposalType,
      targetId: row.targetId,
      data,
      asUserId,
    });
    if (owner === undefined) return row;
    const person = owner === null ? null : await asPerson(owner);
    await writeAccountOf(row.id, person);
    await requestChangedPerson(row.id, named);
    return { ...row, data: { ...data, [ACTS_WITH_ACCOUNT_OF_KEY]: person } };
  }
  // A personal request named for an agent is its person's.
  const owner = isPersonalRequest(row) ? personalRequestOwner(row) : undefined;
  if (!owner) return row;
  const person = await asPerson(owner);
  if (person === owner) return row;
  await db
    .update(proposals)
    .set({
      data: drizzleSql`jsonb_set(coalesce(${proposals.data}, '{}'::jsonb), ${`{${ACTS_WITH_ACCOUNT_OF_KEY}}`}::text[], ${JSON.stringify(person)}::jsonb, true)`,
    })
    .where(eq(proposals.id, row.id));
  await requestChangedPerson(row.id, named);
  return { ...row, data: { ...data, [ACTS_WITH_ACCOUNT_OF_KEY]: person } };
}

export interface SettlePersonalResult {
  /** Unread runs read and written. */
  read: number;
  /** Requests of an agent written to its person. */
  handedToPerson: number;
  /**
   * This run stopped at its bound with rows still to go: run it again (the
   * boot runs it again as long as it is true and reads something).
   */
  more: boolean;
}

/**
 * The sweep (run with the lapse sweep, `expireLapsedProposals`). Bounded per
 * run; the rest wait for the next. A failed read of one run leaves it unread
 * and is logged; a failed read of the lists throws.
 */
export async function settlePersonalRequests(): Promise<SettlePersonalResult> {
  // Every run with no reading, whatever its status, oldest first, page after
  // page (keyset on filing time and id): a run that could not be read this
  // time stays behind, and never holds the next ones back.
  let read = 0;
  let pages = 0;
  let more = false;
  // Undecided requests first: they are what the lists show.
  for (const undecided of [true, false]) {
    let after: { at: Date; id: string } | null = null;
    for (; pages < PAGES_PER_SWEEP; pages++) {
      // The page names the runs; each is then read alone, whole, since the
      // reading of its account looks at whatever its data says.
      const unread: Array<{ id: string; createdAt: Date }> = await db
        .select({ id: proposals.id, createdAt: proposals.createdAt })
        .from(proposals)
        .where(
          and(
            unreadRequestSql(),
            or(
              isNotNull(proposals.subjectUserId),
              isNotNull(proposals.createdBy)
            ),
            undecided
              ? inArray(proposals.status, [...UNDECIDED_PROPOSAL_STATUSES])
              : notInArray(proposals.status, [...UNDECIDED_PROPOSAL_STATUSES]),
            after
              ? drizzleSql`(${proposals.createdAt}, ${proposals.id}) > (${after.at}, ${after.id}::uuid)`
              : undefined
          )
        )
        .orderBy(proposals.createdAt, proposals.id)
        .limit(PER_SWEEP);
      for (const { id } of unread) {
        try {
          const [row] = await db
            .select({
              id: proposals.id,
              targetId: proposals.targetId,
              workspaceId: proposals.workspaceId,
              targetType: proposals.targetType,
              proposalType: proposals.proposalType,
              subjectUserId: proposals.subjectUserId,
              createdBy: proposals.createdBy,
              data: proposals.data,
            })
            .from(proposals)
            .where(eq(proposals.id, id))
            .limit(1);
          if (!row) continue;
          await settleRunRequest(row);
          read++;
        } catch (err) {
          logger.warn(
            { err, proposalId: id },
            "whose a request is could not be read (read next sweep)"
          );
        }
      }
      if (unread.length < PER_SWEEP) break;
      const last: { id: string; createdAt: Date } = unread[unread.length - 1]!;
      after = { at: last.createdAt, id: last.id };
      if (pages + 1 >= PAGES_PER_SWEEP) more = true;
    }
  }

  // An agent's personal request is its person's: handed to them. Nothing is
  // ended here: one nobody is left to decide is shown to a pod admin as
  // existing, to refuse it (`personalRequestVisibleWhere`), and the
  // unanswered sweep ends what nobody decides.
  const agents = await db
    .select({
      id: proposals.id,
      agent: users.id,
      person: users.createdByUserId,
    })
    .from(proposals)
    .innerJoin(users, drizzleSql`${users.id} = ${personalRequestOwnerSql()}`)
    .where(
      and(
        inArray(proposals.status, [...UNDECIDED_PROPOSAL_STATUSES]),
        personalRequestSql(),
        // One still to read is read above, as its person.
        not(unreadRequestSql()),
        eq(users.userType, "agent"),
        isNotNull(users.createdByUserId)
      )
    )
    .orderBy(proposals.createdAt)
    .limit(PER_SWEEP);
  let handedToPerson = 0;
  for (const { id, agent, person } of agents) {
    if (!person) continue;
    await db
      .update(proposals)
      .set({
        data: drizzleSql`jsonb_set(coalesce(${proposals.data}, '{}'::jsonb), ${`{${ACTS_WITH_ACCOUNT_OF_KEY}}`}::text[], ${JSON.stringify(person)}::jsonb, true)`,
      })
      .where(eq(proposals.id, id));
    await requestChangedPerson(id, agent);
    handedToPerson++;
  }
  return {
    read,
    handedToPerson,
    more: more || agents.length === PER_SWEEP,
  };
}
