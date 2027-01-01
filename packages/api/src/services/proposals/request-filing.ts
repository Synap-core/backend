/**
 * WHERE APPROVING A REQUEST FILES ITS RECORDS: one set of rules, two callers.
 * The approval files with {@link projectOfApproval}; the review answers with
 * the same function and the filing door's own floor (`projectsToFileInto`), so
 * what the card says is what approving does.
 */
import { createLogger } from "@synap-core/core";
import {
  drizzleSql,
  inArray,
  projectsToFileInto,
  proposalProjectExplicitOnly,
  resolveProjectPlacement,
  storedSessionSource,
  type getDb,
} from "@synap/database";
import { focusSessions, proposals } from "@synap/database/schema";
import type { StoredProposalData } from "@synap-core/types";
import {
  isCompositeProposalData,
  type RequestFiling,
} from "@synap-core/types/proposals";
import {
  applyGraphDispositions,
  type GraphDispositionMap,
} from "../../routers/proposals/graph-dispositions.js";

const logger = createLogger({ module: "request-filing" });

type Db = Awaited<ReturnType<typeof getDb>>;

type SessionRead = { projectId: string | null; userId: string | null };

interface FiledProposal {
  projectId: string | null;
  sessionId: string | null;
  /** Carries the persisted `sessionSource` and explicit-only markers. */
  data?: unknown;
}

/**
 * The project an approval by `userId` files the records it creates in: the one
 * the request names, else its session's (somebody else's session only where
 * they are on its project). Null when it files them in none.
 */
export async function projectOfApproval(
  db: Db,
  proposal: FiledProposal,
  userId: string,
  /** The session, when a page of requests already read it. */
  session?: SessionRead | null
): Promise<string | null> {
  const placement = await resolveProjectPlacement(db, {
    userId,
    explicitProjectId: proposal.projectId,
    sessionId: proposal.sessionId,
    ...(session !== undefined ? { session } : {}),
    sessionSource: storedSessionSource(proposal.data),
    explicitOnly: proposalProjectExplicitOnly(proposal.data),
  });
  return placement.projectId;
}

/**
 * Whether the record door may file from the session by itself while a graph is
 * applied: only when that is the project the approval files in.
 */
export async function sessionFilesAsApproved(
  db: Db,
  proposal: FiledProposal,
  userId: string
): Promise<boolean> {
  if (!proposal.sessionId) return true;
  if (storedSessionSource(proposal.data) === "derived") return false;
  const ofSession = await resolveProjectPlacement(db, {
    userId,
    sessionId: proposal.sessionId,
    sessionSource: storedSessionSource(proposal.data),
  });
  return (
    ofSession.projectId === null ||
    ofSession.projectId === (await projectOfApproval(db, proposal, userId))
  );
}

type AskedProposal = FiledProposal & {
  id: string;
  targetType: string;
  proposalType: string;
};

/**
 * The projects this request's new records name themselves, or null when
 * approving it creates no record.
 */
function projectsItsRecordsName(proposal: AskedProposal): string[] | null {
  const data = proposal.data as StoredProposalData | null | undefined;
  if (!isCompositeProposalData(data)) {
    return proposal.targetType === "entity" &&
      proposal.proposalType === "create"
      ? []
      : null;
  }
  const left = (data as { dispositions?: GraphDispositionMap | null })
    .dispositions;
  const creates = (
    left ? applyGraphDispositions(data.operations, left) : data.operations
  ).flatMap((op) =>
    op.op === "create_entity" && !op.existingEntityId ? [op] : []
  );
  return creates.length === 0
    ? null
    : creates.flatMap((op) => (op.projectId ? [op.projectId] : []));
}

/**
 * The answer for the person deciding, for a page of requests in two reads (and
 * one more for each request of somebody else's session). A
 * project they may not file into is said without its name or its id. A request
 * whose approval files into no project has no entry.
 */
export async function requestFilingsFor(
  db: Db,
  asked: readonly AskedProposal[],
  userId: string
): Promise<Map<string, RequestFiling>> {
  const answers = new Map<string, RequestFiling>();
  const creating: Array<{ proposal: AskedProposal; named: string[] }> = [];
  for (const proposal of asked) {
    try {
      const named = projectsItsRecordsName(proposal);
      if (named) creating.push({ proposal, named });
    } catch (err) {
      logger.warn({ err, proposalId: proposal.id }, "request filing not read");
      answers.set(proposal.id, { status: "unknown" });
    }
  }
  if (creating.length === 0) return answers;
  try {
    const sessionIds = [
      ...new Set(creating.flatMap(({ proposal: p }) => p.sessionId ?? [])),
    ];
    const sessions =
      sessionIds.length === 0
        ? []
        : await db
            .select({
              id: focusSessions.id,
              projectId: focusSessions.projectId,
              userId: focusSessions.userId,
            })
            .from(focusSessions)
            .where(inArray(focusSessions.id, sessionIds));
    const sessionById = new Map(sessions.map((x) => [x.id, x]));
    const filed = await Promise.all(
      creating.map(async ({ proposal, named }) => {
        const own = await projectOfApproval(
          db,
          proposal,
          userId,
          sessionById.get(proposal.sessionId ?? "") ?? null
        );
        return {
          id: proposal.id,
          projectIds: [...new Set(own ? [own, ...named] : named)],
        };
      })
    );
    const mayFileInto = await projectsToFileInto(db, {
      projectIds: [...new Set(filed.flatMap((f) => f.projectIds))],
      userId,
    });
    for (const { id, projectIds } of filed) {
      if (projectIds.length === 0) continue;
      const into = projectIds.flatMap((p) => mayFileInto.get(p) ?? []);
      answers.set(id, {
        status: "read",
        into,
        notThere: into.length < projectIds.length,
      });
    }
  } catch (err) {
    logger.warn({ err, requests: creating.length }, "request filing not read");
    for (const { proposal } of creating)
      answers.set(proposal.id, { status: "unknown" });
  }
  return answers;
}

/** {@link requestFilingsFor}, for one request. */
export async function requestFilingFor(
  db: Db,
  proposal: AskedProposal,
  userId: string
): Promise<RequestFiling | null> {
  const answers = await requestFilingsFor(db, [proposal], userId);
  return answers.get(proposal.id) ?? null;
}

/**
 * {@link requestFilingsFor}, for requests known by id: one read, of only what
 * the answer needs. A read that fails answers "unknown" for each.
 */
export async function requestFilingsOf(
  db: Db,
  ids: readonly string[],
  userId: string
): Promise<Map<string, RequestFiling>> {
  if (ids.length === 0) return new Map();
  try {
    const rows = await db
      .select({
        id: proposals.id,
        targetType: proposals.targetType,
        proposalType: proposals.proposalType,
        projectId: proposals.projectId,
        sessionId: proposals.sessionId,
        data: drizzleSql<unknown>`jsonb_build_object('operations', ${proposals.data} -> 'operations', 'dispositions', ${proposals.data} -> 'dispositions', 'sessionSource', ${proposals.data} -> 'sessionSource', 'projectPlacement', ${proposals.data} -> 'projectPlacement')`,
      })
      .from(proposals)
      .where(inArray(proposals.id, [...ids]));
    return await requestFilingsFor(db, rows, userId);
  } catch (err) {
    logger.warn({ err, requests: ids.length }, "request filing not read");
    return new Map(ids.map((id) => [id, { status: "unknown" as const }]));
  }
}
