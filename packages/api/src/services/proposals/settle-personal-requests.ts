/**
 * A PERSONAL REQUEST IS SETTLED, never left undecidable
 * (`personal-proposal-targets.ts`, @synap/database).
 *
 * Two things the filing door could not finish are finished here, with the
 * SAME functions it uses:
 *
 *  - a capability run still waiting whose account was never read (filed
 *    before the stamp existed, or its read failed) is read now
 *    (`personWhoseAccountRunUses`) and the answer is written on it. The page
 *    and the apply door read their one row first; the expiry sweep reads the
 *    rest. Until then the row is judged as its own person's, in the lists and
 *    on the page alike, so the two never disagree;
 *  - a personal request nobody can ever decide is ended: its person is gone
 *    (no person recorded, no such user, an agent with no person, or a person
 *    removed from the pod and not invited back). It expires through the one
 *    status door, `lapsed`, like any request whose moment passed. A request
 *    of an agent that HAS a person is written to that person instead.
 */
import { createLogger } from "@synap-core/core";
import {
  and,
  db,
  drizzleSql,
  endedByNoPersonSet,
  eq,
  exists,
  inArray,
  isNotNull,
  isUnreadRunRequest,
  NOT_PARTLY_APPLIED,
  personalRequestOwnerSql,
  personalRequestSql,
  podMembers,
  presentParticipantWhere,
  proposals,
  ProposalStatus,
  transitionProposal,
  UNDECIDED_PROPOSAL_STATUSES,
  users,
  ACTS_WITH_ACCOUNT_OF_KEY,
  RUN_REQUEST_TYPE,
  type PersonalRequestRow,
} from "@synap/database";
import { markProposalNotificationsActioned } from "../../notifications/mark-proposal-notifications-actioned.js";
import { personWhoseAccountRunUses } from "../capabilities/run-account.js";

const logger = createLogger({ module: "settle-personal-requests" });

/** How many unread runs, and personal requests, one sweep reads. */
const PER_SWEEP = 500;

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

/**
 * Read whose account a waiting run uses, if nobody has, and write it. Returns
 * the row as it now stands (its `data` carries the reading). A run with no
 * person recorded stays unread: nobody can decide it, the sweep ends it. A
 * failed read throws.
 */
export async function settleRunRequest<R extends RunRow>(row: R): Promise<R> {
  if (!isUnreadRunRequest(row) || !row.subjectUserId) return row;
  const data = (row.data ?? {}) as Record<string, unknown>;
  const owner = await personWhoseAccountRunUses({
    targetId: row.targetId,
    data,
    workspaceId: row.workspaceId,
    asUserId: row.subjectUserId,
  });
  await writeAccountOf(row.id, owner);
  return { ...row, data: { ...data, [ACTS_WITH_ACCOUNT_OF_KEY]: owner } };
}

/** Is `userId` someone who can still decide a request: a user, a person or an agent's person, still in the pod? */
async function personOf(
  owner: string | null
): Promise<{ kind: "person"; id: string } | { kind: "gone" }> {
  if (!owner) return { kind: "gone" };
  const [user] = await db
    .select({ userType: users.userType, person: users.createdByUserId })
    .from(users)
    .where(eq(users.id, owner))
    .limit(1);
  if (!user) return { kind: "gone" };
  const id = user.userType === "agent" ? user.person : owner;
  if (!id) return { kind: "gone" };
  // Removed from the pod, and not invited back since.
  const [left] = await db
    .select({
      removed: exists(
        db
          .select({ one: drizzleSql`1` })
          .from(podMembers)
          .where(
            and(eq(podMembers.userId, id), isNotNull(podMembers.removedAt))
          )
      ),
      present: presentParticipantWhere(id),
    })
    .from(users)
    .where(eq(users.id, id))
    .limit(1);
  if (!left || (left.removed && !left.present)) return { kind: "gone" };
  return { kind: "person", id };
}

export interface SettlePersonalResult {
  /** Unread runs read and written. */
  read: number;
  /** Requests of an agent written to its person. */
  handedToPerson: number;
  /** Requests nobody could decide, ended. */
  expired: string[];
}

/**
 * The sweep (run with the lapse sweep, `expireLapsedProposals`). Bounded per
 * run; the rest wait for the next. A failed read of one run leaves it unread
 * and is logged; a failed read of the lists throws.
 */
export async function settlePersonalRequests(
  now: Date = new Date()
): Promise<SettlePersonalResult> {
  const unread = await db
    .select({
      id: proposals.id,
      targetId: proposals.targetId,
      workspaceId: proposals.workspaceId,
      targetType: proposals.targetType,
      proposalType: proposals.proposalType,
      subjectUserId: proposals.subjectUserId,
      status: proposals.status,
      data: proposals.data,
    })
    .from(proposals)
    .where(
      and(
        eq(proposals.proposalType, RUN_REQUEST_TYPE),
        inArray(proposals.status, [...UNDECIDED_PROPOSAL_STATUSES]),
        drizzleSql`(${proposals.data} -> ${ACTS_WITH_ACCOUNT_OF_KEY}::text) IS NULL`
      )
    )
    .orderBy(proposals.createdAt)
    .limit(PER_SWEEP);
  let read = 0;
  for (const row of unread) {
    if (!row.subjectUserId) continue;
    try {
      await settleRunRequest(row);
      read++;
    } catch (err) {
      logger.warn(
        { err, proposalId: row.id },
        "whose account a waiting run uses could not be read (read next run)"
      );
    }
  }

  const personal = await db
    .select({ id: proposals.id, owner: personalRequestOwnerSql() })
    .from(proposals)
    .where(
      and(
        inArray(proposals.status, [...UNDECIDED_PROPOSAL_STATUSES]),
        personalRequestSql()
      )
    )
    .orderBy(proposals.createdAt)
    .limit(PER_SWEEP);
  const byOwner = new Map<string | null, string[]>();
  for (const r of personal) {
    byOwner.set(r.owner, [...(byOwner.get(r.owner) ?? []), r.id]);
  }
  const gone: string[] = [];
  let handedToPerson = 0;
  for (const [owner, ids] of byOwner) {
    const who = await personOf(owner);
    if (who.kind === "gone") {
      gone.push(...ids);
    } else if (who.id !== owner) {
      for (const id of ids) {
        await db
          .update(proposals)
          .set({
            data: drizzleSql`jsonb_set(coalesce(${proposals.data}, '{}'::jsonb), ${`{${ACTS_WITH_ACCOUNT_OF_KEY}}`}::text[], ${JSON.stringify(who.id)}::jsonb, true)`,
          })
          .where(eq(proposals.id, id));
      }
      handedToPerson += ids.length;
    }
  }

  const expired: string[] = [];
  if (gone.length > 0) {
    const rows = await transitionProposal(db, {
      to: ProposalStatus.EXPIRED,
      set: { ...endedByNoPersonSet(), updatedAt: now },
      ended: { reason: "lapsed" },
      from: [...UNDECIDED_PROPOSAL_STATUSES],
      where: and(inArray(proposals.id, gone), NOT_PARTLY_APPLIED),
    }).returning({ id: proposals.id });
    for (const r of rows) expired.push(r.id);
    markProposalNotificationsActioned(expired);
  }
  return { read, handedToPerson, expired };
}
