/**
 * A PERSONAL REQUEST IS SETTLED, never left undecidable
 * (`personal-proposal-targets.ts`, @synap/database).
 *
 * Two things the filing door could not finish are finished here, with the
 * SAME functions it uses:
 *
 *  - a capability run whose account was never read (its read failed when it
 *    was filed), in any status, is read now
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
  isUnreadRequest,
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
  workspaceMembers,
  ACTS_WITH_ACCOUNT_OF_KEY,
  unreadRequestSql,
  SEVERAL_PEOPLE,
  type PersonalRequestRow,
} from "@synap/database";
import { discardProposalSourceBlob } from "../../utils/store-entity-source-blob.js";
import { personWhoseAccountRequestUses } from "./request-account.js";

const logger = createLogger({ module: "settle-personal-requests" });

/** How many unread runs per page, and personal requests, one sweep reads. */
const PER_SWEEP = 500;
/** Pages of unread runs one sweep reads at most. */
const PAGES_PER_SWEEP = 10;

/**
 * SQL: a personal request whose person may be gone, the rows
 * {@link personOf} has something to decide on (it decides; this only keeps
 * the rest out of the read).
 */
function needsAPersonSql() {
  const owner = personalRequestOwnerSql();
  return drizzleSql`(
    ${owner} IS NULL
    OR NOT EXISTS (SELECT 1 FROM ${users} u WHERE u.id = ${owner})
    OR EXISTS (SELECT 1 FROM ${users} u WHERE u.id = ${owner} AND u.user_type = 'agent')
    OR EXISTS (
      SELECT 1 FROM ${podMembers} pm
      WHERE pm.user_id = ${owner} AND pm.removed_at IS NOT NULL
        AND NOT EXISTS (
          SELECT 1 FROM ${workspaceMembers} wm
          WHERE wm.user_id = ${owner} AND wm.joined_at > pm.removed_at
        )
    )
  )`;
}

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
  if (!isUnreadRequest(row) || !row.subjectUserId) return row;
  const data = (row.data ?? {}) as Record<string, unknown>;
  const owner = await personWhoseAccountRequestUses({
    workspaceId: row.workspaceId,
    targetType: row.targetType,
    proposalType: row.proposalType,
    targetId: row.targetId,
    data,
    asUserId: row.subjectUserId,
  });
  if (owner === undefined) return row;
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
  // Every run with no reading, whatever its status, oldest first, page after
  // page (keyset on filing time and id): a run that could not be read this
  // time stays behind, and never holds the next ones back.
  let read = 0;
  let after: { at: Date; id: string } | null = null;
  for (let page = 0; page < PAGES_PER_SWEEP; page++) {
    // The page names the runs; each is then read alone, whole, since the
    // reading of its account looks at whatever its data says.
    const unread = await db
      .select({ id: proposals.id, createdAt: proposals.createdAt })
      .from(proposals)
      .where(
        and(
          unreadRequestSql(),
          isNotNull(proposals.subjectUserId),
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
    const last = unread[unread.length - 1]!;
    after = { at: last.createdAt, id: last.id };
  }

  const personal = await db
    .select({ id: proposals.id, owner: personalRequestOwnerSql() })
    .from(proposals)
    .where(
      and(
        inArray(proposals.status, [...UNDECIDED_PROPOSAL_STATUSES]),
        personalRequestSql(),
        // Only those with something to do: no person, no such user, an
        // agent, or a person removed from the pod and not invited back. The
        // rest are never read again, so each sweep reaches the next ones.
        needsAPersonSql(),
        // Several people's own records: nobody approves it, a pod admin
        // refuses it (and the unanswered sweep ends it); never ended here as
        // if its person were gone.
        drizzleSql`coalesce(${personalRequestOwnerSql()}, '') <> ${SEVERAL_PEOPLE}`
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
    }).returning({
      id: proposals.id,
      // Only the staged-file key the blob discard reads, never the payload.
      sourceFile: drizzleSql<unknown>`${proposals.data} -> 'sourceFile'`,
    });
    // Its bell rows are settled by the move's own effect; its staged file is
    // discarded here, as every door that ends a request does.
    for (const r of rows) {
      expired.push(r.id);
      try {
        await discardProposalSourceBlob({
          database: db,
          userId: null,
          proposalData: { sourceFile: r.sourceFile },
        });
      } catch (err) {
        logger.warn(
          { err, proposalId: r.id },
          "discarding an ended request's staged file failed (status already written)"
        );
      }
    }
  }
  return { read, handedToPerson, expired };
}
