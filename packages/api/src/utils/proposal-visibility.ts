/**
 * proposal-visibility — the SSOT gate for "may this user SEE this proposal?".
 *
 * Extracted from the hand-inlined checks in `proposals.get` / `proposals.source`
 * so every reader (those two tRPC procedures, the channel-bind chokepoint in
 * `resolve-or-create-channel.ts`, and the hydration path in
 * `hub-protocol/context.ts`) enforces the EXACT same predicate:
 *
 *   - workspace proposal (workspaceId set) ⇒ caller must be a member with a role
 *     in {owner, admin, editor}.
 *   - pod-wide proposal (workspaceId NULL) ⇒ who made it, who it was made for,
 *     the person of the agent that made it, or a pod admin. Every list applies
 *     the same rule (`unplacedRequestVisibleWhere`, @synap/database), held to
 *     this one by `requests-in-no-space.pglite.test.ts`.
 *
 * Beyond a seat, two more are admitted to a request in a space, by the same
 * predicates the list floor reads (`proposalUserFloor`), so list and page
 * agree: the record's owner who may decide it, and whoever asked for it,
 * themselves or through their own agent ({@link admittedBeyondSeat}). What
 * they may not read in it is left out by the read that shows it.
 *
 * For a request in a space, deliberately STRICTER than `userVisibleWhere`
 * (which admits viewers):
 * a guessed proposal UUID must not become an AI-prompt injection or a cross-user
 * read, so this gate is the one used on the sensitive proposal-binding paths.
 */

import { TRPCError } from "@trpc/server";
import {
  db as defaultDb,
  eq,
  and,
  inArray,
  membershipHolderIds,
} from "@synap/database";
import {
  focusSessions,
  proposals,
  workspaceMembers,
  users,
} from "@synap/database/schema";
import {
  isAnothersPersonalRequest,
  isPersonalRequest,
  isUnreadRequest,
  personalRequestHasNoPersonSql,
  personalRequestOwner,
  personsOfOwners,
  SEVERAL_PEOPLE,
  type PersonalRequestRow,
} from "@synap/database";
import { isPodAdmin } from "./workspace-role.js";
import { SEVERAL_PEOPLES_OWN } from "../services/proposals/waits-for-account-owner.js";
import { sessionReadableWhere } from "../access/session-visibility.js";
import { recordOwnerDecides } from "../services/proposals/record-gate.js";
import { proposalSessionIds } from "../services/proposals/session-content-redaction.js";

type Database = typeof defaultDb;

/**
 * A PERSONAL request (`isPersonalRequest`, @synap/database
 * `personal-proposal-targets.ts`) belongs to its person alone: an agent's idea
 * for organising their Library, a message waiting to go out from their
 * account, the records a connection of theirs read, a run that would act with
 * their account. Anyone else, pod admins included, is told it does not exist
 * (NOT_FOUND): a conversation is private to whoever has it (founder decision
 * eff3f76e, 2026-12-26), and what comes from one person's account is theirs
 * (31 Dec 2026). The SAME rule `proposals.list` applies
 * (`scope-conditions.ts`, `userVisibleWhere`); every by-id read and decision
 * door checks it, and the apply door refuses to run it as anyone else.
 */
export function isPersonalRequestOfAnother(
  // Every key REQUIRED: a row loaded without one would read as "not
  // personal" and pass — a select that forgets one must not compile.
  proposal: PersonalRequestRow,
  userId: string
): boolean {
  return isAnothersPersonalRequest(proposal, userId);
}

/**
 * The row with its waiting run's account read, if nobody had read it
 * (`settle-personal-requests.ts`). Loaded only for such a row: the settle
 * module brings what this gate's many light importers do not need.
 */
export async function settledRunRequest<
  R extends PersonalRequestRow & {
    id: string;
    targetId: string;
    workspaceId: string | null;
  },
>(row: R): Promise<R> {
  if (!isUnreadRequest(row) && !isPersonalRequest(row)) {
    return row;
  }
  const { settleRunRequest } =
    await import("../services/proposals/settle-personal-requests.js");
  return settleRunRequest(row);
}

/** Throw NOT_FOUND for a personal proposal that is not `userId`'s (see above). */
export function assertNotPersonalRequestOfAnother(
  proposal: PersonalRequestRow,
  userId: string
): void {
  if (isPersonalRequestOfAnother(proposal, userId)) {
    throw new TRPCError({
      code: "NOT_FOUND",
      // Who asked is told that it waits, never for whom.
      message: !askedForIt(proposal, userId)
        ? "Proposal not found"
        : personalRequestOwner(proposal) === SEVERAL_PEOPLE
          ? SEVERAL_PEOPLES_OWN
          : "This is waiting for the person whose account it uses",
    });
  }
}

/**
 * Of these personal requests, those with NO PERSON to decide them (nobody
 * recorded, gone from the pod, an agent with no person, several people's own
 * records): the one rule's SQL (`personalRequestHasNoPersonSql`), read for the
 * stored rows, so the page and the lists agree.
 */
export async function personalRequestsWithNoPerson(
  proposalIds: readonly string[],
  opts?: { db?: Database }
): Promise<Set<string>> {
  if (proposalIds.length === 0) return new Set();
  const rows = await (opts?.db ?? defaultDb)
    .select({ id: proposals.id })
    .from(proposals)
    .where(
      and(
        inArray(proposals.id, [...new Set(proposalIds)]),
        personalRequestHasNoPersonSql()
      )
    );
  return new Set(rows.map((r) => r.id));
}

/**
 * Is this another person's request a pod admin may see EXISTS, to refuse it
 * (never its content, never to approve it)? Only one with no person to
 * decide it: so a request is never a dead end
 * (`personalRequestVisibleWhere`, @synap/database).
 */
export async function seenOnlyToRefuse(
  proposal: PersonalRequestRow & { id: string },
  userId: string,
  opts?: { db?: Database }
): Promise<boolean> {
  return (
    isPersonalRequestOfAnother(proposal, userId) &&
    (await isPodAdmin(userId)) &&
    (await personalRequestsWithNoPerson([proposal.id], opts)).has(proposal.id)
  );
}

/**
 * The decision doors' check of a personal request (approve, refuse): its
 * person decides it; a pod admin may only REFUSE one with no person to
 * decide it, and is told why when approving; anyone else is told it does
 * not exist.
 */
export async function assertMayDecidePersonalRequest(
  proposal: PersonalRequestRow & { id: string; targetId?: string | null },
  userId: string,
  act: "approve" | "refuse"
): Promise<void> {
  // A request never read is read now, and the caller's copy is brought up to
  // date, so this check and the ladder after it judge the answer, never the
  // wait. A read that fails leaves it unread: judged as its person's.
  try {
    const settled = await settledRunRequest({
      ...proposal,
      targetId: proposal.targetId ?? "",
    });
    proposal.data = settled.data;
  } catch {
    // Unread stays the stricter answer; the sweep reads it again.
  }
  if (!isPersonalRequestOfAnother(proposal, userId)) return;
  if (await seenOnlyToRefuse(proposal, userId)) {
    if (act === "refuse") return;
    throw new TRPCError({
      code: "FORBIDDEN",
      message:
        personalRequestOwner(proposal) === SEVERAL_PEOPLE
          ? SEVERAL_PEOPLES_OWN
          : "This request is a person's own, and there is nobody left to decide it, so nobody can approve it, only refuse it.",
    });
  }
  assertNotPersonalRequestOfAnother(proposal, userId);
}

/** Did `userId` ask for it (they filed it, or it was filed for them)? */
export function askedForIt(
  proposal: PersonalRequestRow & {
    createdBy?: string | null;
    proposedByUserId?: string | null;
  },
  userId: string
): boolean {
  return [
    proposal.subjectUserId,
    proposal.createdBy,
    proposal.proposedByUserId,
  ].includes(userId);
}

/**
 * Throw unless `userId` may see the proposal `proposalId`.
 * NOT_FOUND if the proposal does not exist; FORBIDDEN if it exists but the user
 * is not permitted. Returns void on success.
 */
export async function assertProposalVisibleTo(
  proposalId: string,
  userId: string,
  opts?: { db?: Database }
): Promise<void> {
  const database = opts?.db ?? defaultDb;

  const loaded = await database.query.proposals.findFirst({
    where: eq(proposals.id, proposalId),
    columns: {
      id: true,
      workspaceId: true,
      data: true,
      agentUserId: true,
      targetType: true,
      targetId: true,
      proposalType: true,
      subjectUserId: true,
      status: true,
      createdBy: true,
    },
  });

  if (!loaded) {
    throw new TRPCError({ code: "NOT_FOUND", message: "Proposal not found" });
  }
  // A waiting run whose account was never read is read now, with the filing
  // door's own function, so this page and the lists judge the same answer.
  const proposal = await settledRunRequest(loaded);
  const proposalData = proposal.data as Record<string, unknown> | null;
  try {
    await assertLoadedProposalVisibleTo(
      { ...proposal, sourceId: proposalData?.sourceId },
      userId,
      { db: database }
    );
  } catch (err) {
    if (!(err instanceof TRPCError) || err.code !== "FORBIDDEN") throw err;
    if (
      !(await admittedBeyondSeat([proposalId], userId, database)).has(
        proposalId
      )
    ) {
      throw err;
    }
  }
}

/**
 * Of `proposalIds`, those `userId` sees without a seat in their space, by the
 * list floor's own predicates (`proposalUserFloor`): the owner of the record a
 * request is about who may decide it (`services/proposals/record-gate.ts`),
 * and whoever asked for it, themselves or through their own agent
 * (`authoredByUser`). ONE function for the page and its batch.
 */
export async function admittedBeyondSeat(
  proposalIds: readonly string[],
  userId: string,
  database: Database = defaultDb
): Promise<Set<string>> {
  if (proposalIds.length === 0) return new Set();
  // Loaded here: the agent service brings much that the gate's many light
  // importers do not need.
  const { authoredByUser } =
    await import("../services/agent-identity-service.js");
  const [owner, asked] = await Promise.all([
    recordOwnerDecides(proposalIds, userId),
    database
      .select({ id: proposals.id })
      .from(proposals)
      .where(
        and(inArray(proposals.id, [...proposalIds]), authoredByUser(userId))
      ),
  ]);
  return new Set([...owner, ...asked.map((r) => r.id)]);
}

/**
 * The fields {@link assertProposalVisibleTo} judges, loaded by a caller that
 * already read the proposal row: `sourceId` is `data.sourceId`, so a caller
 * can project it in SQL instead of loading the whole payload (a cell
 * proposal's `data` holds its source, up to 2 MB).
 */
export type ProposalVisibilityFields = Parameters<
  typeof assertNotPersonalRequestOfAnother
>[0] & {
  workspaceId: string | null;
  /** `data.sourceId`, as stored (compared with the caller's id). */
  sourceId: unknown;
  agentUserId: string | null;
  createdBy: string | null;
};

/**
 * Is a request that lies in no space this person's own: they made it, or it
 * was made for them? With the pod admin and the person of its agent, the four
 * the list knows (`unplacedRequestVisibleWhere`, @synap/database).
 */
function isOwnRequest(
  proposal: Pick<
    ProposalVisibilityFields,
    "sourceId" | "createdBy" | "subjectUserId"
  >,
  userId: string
): boolean {
  return (
    proposal.sourceId === userId ||
    proposal.createdBy === userId ||
    proposal.subjectUserId === userId
  );
}

/**
 * THE rule of {@link assertProposalVisibleTo}, on a row the caller already
 * loaded (the frame read door loads it once, projected). FORBIDDEN when the
 * user may not see it; NOT_FOUND for another person's Library proposal.
 */
export async function assertLoadedProposalVisibleTo(
  proposal: ProposalVisibilityFields,
  userId: string,
  opts?: { db?: Database }
): Promise<void> {
  const database = opts?.db ?? defaultDb;
  // Before the pod admin is let through below: a personal request is one
  // person's. A pod admin sees that one with nobody to decide it exists, to
  // refuse it; its content is withheld where it is read.
  if (
    "id" in proposal &&
    typeof proposal.id === "string" &&
    (await seenOnlyToRefuse(
      proposal as typeof proposal & { id: string },
      userId,
      { db: database }
    ))
  ) {
    return;
  }
  assertNotPersonalRequestOfAnother(proposal, userId);

  // Pod admins may view ANY proposal on their pod. The pod-admin surface is
  // pod-scoped authority, and a pod-wide proposal (workspaceId NULL) has no
  // workspace membership to gate on — the strict `sourceId === userId` branch
  // below only ever admits the PROPOSER (an agent, for agent writes), which
  // locked the human owner out of reviewing agent-authored pod-wide proposals
  // (the /open-link 403). This bypass also aligns this gate with the browser's
  // lenient `userVisibleWhere` read path, which already shows these to admins.
  if (await isPodAdmin(userId)) return;

  if (proposal.workspaceId) {
    const membership = await database.query.workspaceMembers.findFirst({
      where: and(
        eq(workspaceMembers.workspaceId, proposal.workspaceId),
        inArray(workspaceMembers.userId, membershipHolderIds(userId))
      ),
    });
    if (
      !membership ||
      !["owner", "admin", "editor"].includes(membership.role)
    ) {
      throw new TRPCError({
        code: "FORBIDDEN",
        message: "Editor or higher role required to view this proposal",
      });
    }
    return;
  }

  // In no space: who made it, or who it was made for.
  if (isOwnRequest(proposal, userId)) return;

  // CORRECTED 2026-09-07 — previously asserted `sourceId` "is the AGENT's user
  // row, never the human's". FALSE: `utils/permission-check.ts:2750` (canonical
  // `createProposal`) writes the HUMAN, while `services/proposals/dev-approval.ts:222`
  // and `services/playbooks/stage-gate.ts:232` write the AGENT. See the
  // `data.sourceId` contract on `RequestShapedProposalData`.
  // The `agentUserId` resolution is still required: on the dev-approval paths
  // the owning human appears in NEITHER field, so resolve the agent's creator
  // (`users.createdByUserId`) and admit ONLY that one human. This is a
  // VISIBILITY gate, not an authority gate — an agent seeing its own pending
  // proposal is intended (it must be able to revise it), so unlike
  // `computeCanReviewApproval` this deliberately carries NO agent-class floor.
  if (proposal.agentUserId) {
    const agent = await database.query.users.findFirst({
      where: eq(users.id, proposal.agentUserId),
      columns: { createdByUserId: true },
    });
    if (agent?.createdByUserId === userId) return;
  }
  // Some doors name the agent only as who filed it.
  if (proposal.createdBy && proposal.createdBy !== proposal.agentUserId) {
    const maker = await database.query.users.findFirst({
      where: eq(users.id, proposal.createdBy),
      columns: { createdByUserId: true, userType: true },
    });
    if (maker?.userType === "agent" && maker.createdByUserId === userId) return;
  }

  throw new TRPCError({
    code: "FORBIDDEN",
    message: "Not authorized to view this proposal",
  });
}

/**
 * THE SAME RULE as {@link assertProposalVisibleTo}, for a BATCH: which of
 * `proposalIds` may `userId` see? In a fixed number of queries (proposals,
 * pod-admin, the caller's editor+ memberships, the agents' creators) instead
 * of one gate call per id. Missing and forbidden ids are both simply absent —
 * a batch reader must not tell them apart either.
 *
 * Kept byte-for-byte in step with the single gate by a PARITY test
 * (`proposal-visibility.batch-parity.pglite.test.ts`) that runs both over the
 * same fixtures; a change to one rule without the other fails it. (A parity
 * guard proves sameness, not correctness — the single gate's own suites own
 * that.)
 */
export async function visibleProposalIds(
  proposalIds: readonly string[],
  userId: string,
  opts?: {
    db?: Database;
    /**
     * Read a never-read request first (`settledRunRequest`): only for a
     * decision on ONE request, as opening or deciding one does. A read of
     * several never reads: a request nobody read is its person's alone there,
     * as in the list, as long as nobody opens, decides or sweeps it.
     */
    readFirst?: true;
  }
): Promise<Set<string>> {
  const database = opts?.db ?? defaultDb;
  const ids = [...new Set(proposalIds)];
  const visible = new Set<string>();
  if (ids.length === 0) return visible;
  let rows = await database
    .select({
      id: proposals.id,
      workspaceId: proposals.workspaceId,
      data: proposals.data,
      agentUserId: proposals.agentUserId,
      targetType: proposals.targetType,
      targetId: proposals.targetId,
      proposalType: proposals.proposalType,
      subjectUserId: proposals.subjectUserId,
      status: proposals.status,
      createdBy: proposals.createdBy,
    })
    .from(proposals)
    .where(inArray(proposals.id, ids))
    .then((all) =>
      opts?.readFirst ? Promise.all(all.map(settledRunRequest)) : all
    );
  // A request named for an agent is its person's, as the lists read it
  // (`personalRequestReadableWhere`: the person and their agents), before
  // anybody hands it over.
  const namedForAgents = rows.filter((r) =>
    isPersonalRequestOfAnother(r, userId)
  );
  const personOf = await personsOfOwners(
    database,
    namedForAgents.flatMap((r) => {
      const owner = personalRequestOwner(r);
      return owner ? [owner] : [];
    })
  );
  const isAnothers = (r: (typeof rows)[number]) => {
    if (!isPersonalRequestOfAnother(r, userId)) return false;
    const owner = personalRequestOwner(r);
    return !(owner && personOf.get(owner) === userId);
  };
  const others = rows.filter(isAnothers);
  // A pod admin sees that one with nobody to decide it exists (to refuse it).
  const toRefuse =
    others.length > 0 && (await isPodAdmin(userId))
      ? await personalRequestsWithNoPerson(
          others.map((r) => r.id),
          { db: database }
        )
      : new Set<string>();
  rows = rows.filter((r) => !isAnothers(r) || toRefuse.has(r.id));
  if (rows.length === 0) return visible;
  if (await isPodAdmin(userId)) {
    for (const r of rows) visible.add(r.id);
    return visible;
  }
  const workspaceIds = [
    ...new Set(rows.map((r) => r.workspaceId).filter((w): w is string => !!w)),
  ];
  const editorOf = new Set<string>();
  if (workspaceIds.length > 0) {
    const memberships = await database
      .select({
        workspaceId: workspaceMembers.workspaceId,
        role: workspaceMembers.role,
      })
      .from(workspaceMembers)
      .where(
        and(
          inArray(workspaceMembers.workspaceId, workspaceIds),
          inArray(workspaceMembers.userId, membershipHolderIds(userId))
        )
      );
    for (const m of memberships) {
      if (["owner", "admin", "editor"].includes(m.role)) {
        editorOf.add(m.workspaceId);
      }
    }
  }
  const agentIds = [
    ...new Set(
      rows
        .filter((r) => !r.workspaceId)
        .flatMap((r) => [r.agentUserId, r.createdBy])
        .filter((id): id is string => !!id)
    ),
  ];
  const ownedAgents = new Set<string>();
  if (agentIds.length > 0) {
    const agents = await database
      .select({ id: users.id, createdByUserId: users.createdByUserId })
      .from(users)
      .where(and(inArray(users.id, agentIds), eq(users.userType, "agent")));
    for (const a of agents) {
      if (a.createdByUserId === userId) ownedAgents.add(a.id);
    }
  }
  for (const r of rows) {
    if (r.workspaceId) {
      if (editorOf.has(r.workspaceId)) visible.add(r.id);
      continue;
    }
    const data = r.data as Record<string, unknown> | null;
    if (isOwnRequest({ ...r, sourceId: data?.sourceId }, userId))
      visible.add(r.id);
    else if (
      ownedAgents.has(r.agentUserId ?? "") ||
      ownedAgents.has(r.createdBy ?? "")
    )
      visible.add(r.id);
  }
  // As the single gate.
  const rest = rows.filter((r) => !visible.has(r.id)).map((r) => r.id);
  for (const id of await admittedBeyondSeat(rest, userId, database))
    visible.add(id);
  return visible;
}

/**
 * Throw unless `userId` may COMMENT on the proposal `proposalId` (founder
 * decision 2026-09-27): the visibility gate above (editor+), OR the caller can
 * read the session the proposal belongs to — its `session_id` (the run it was
 * filed in, e.g. an intake room) or its subject when it targets a session —
 * through THE session read rule, with the door's roster semantics
 * (`rosterReadFor(ctx)`; `false` on an agent door).
 *
 * COMMENT ONLY. Approve/reject stay on the review ladder, which this never
 * widens; `proposals.get` / `source` / the channel-bind and AI-hydration paths
 * keep `assertProposalVisibleTo` unchanged. Only a FORBIDDEN from the gate is
 * re-checked: NOT_FOUND stays NOT_FOUND.
 */
export async function assertProposalCommentableBy(
  proposalId: string,
  reader: { userId: string; roster: boolean },
  opts?: { db?: Database }
): Promise<void> {
  const database = opts?.db ?? defaultDb;
  try {
    await assertProposalVisibleTo(proposalId, reader.userId, opts);
    return;
  } catch (err) {
    if (!(err instanceof TRPCError) || err.code !== "FORBIDDEN") throw err;
    const proposal = await database.query.proposals.findFirst({
      where: eq(proposals.id, proposalId),
      columns: {
        sessionId: true,
        targetType: true,
        targetId: true,
        proposalType: true,
      },
    });
    const sessionIds = proposal ? proposalSessionIds(proposal) : [];
    if (sessionIds.length > 0) {
      const [readable] = await database
        .select({ id: focusSessions.id })
        .from(focusSessions)
        .where(
          and(
            inArray(focusSessions.id, sessionIds),
            sessionReadableWhere(reader)
          )
        )
        .limit(1);
      if (readable) return;
    }
    throw err;
  }
}
