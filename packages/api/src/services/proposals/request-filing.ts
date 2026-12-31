/**
 * WHERE APPROVING A REQUEST FILES ITS RECORDS: one set of rules, two callers.
 * The approval files with {@link projectOfApproval}; the review answers with
 * the same function and the filing door's own floor (`projectToFileInto`), so
 * what the card says is what approving does.
 */
import { createLogger } from "@synap-core/core";
import {
  projectToFileInto,
  proposalProjectExplicitOnly,
  resolveProjectPlacement,
  storedSessionSource,
  type getDb,
} from "@synap/database";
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

interface FiledProposal {
  projectId: string | null;
  sessionId: string | null;
  /** Carries the persisted `sessionSource` and explicit-only markers. */
  data?: unknown;
}

/**
 * The project an approval files the records it creates in: the one the request
 * names, else its session's. Null when it files them in none.
 */
export async function projectOfApproval(
  db: Db,
  proposal: FiledProposal
): Promise<string | null> {
  const placement = await resolveProjectPlacement(db, {
    explicitProjectId: proposal.projectId,
    sessionId: proposal.sessionId,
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
  proposal: FiledProposal
): Promise<boolean> {
  if (!proposal.sessionId) return true;
  if (storedSessionSource(proposal.data) === "derived") return false;
  const ofSession = await resolveProjectPlacement(db, {
    sessionId: proposal.sessionId,
    sessionSource: storedSessionSource(proposal.data),
  });
  return (
    ofSession.projectId === null ||
    ofSession.projectId === (await projectOfApproval(db, proposal))
  );
}

/** Every project approving this request files a new record in. */
async function projectsFiledInto(
  db: Db,
  proposal: FiledProposal & { targetType: string; proposalType: string }
): Promise<string[]> {
  const data = proposal.data as StoredProposalData | null | undefined;
  const named: string[] = [];
  if (isCompositeProposalData(data)) {
    const left = (data as { dispositions?: GraphDispositionMap }).dispositions;
    const creates = (
      left ? applyGraphDispositions(data.operations, left) : data.operations
    ).flatMap((op) =>
      op.op === "create_entity" && !op.existingEntityId ? [op] : []
    );
    if (creates.length === 0) return [];
    for (const op of creates) if (op.projectId) named.push(op.projectId);
  } else if (
    proposal.targetType !== "entity" ||
    proposal.proposalType !== "create"
  ) {
    return [];
  }
  const own = await projectOfApproval(db, proposal);
  return [...new Set(own ? [own, ...named] : named)];
}

/**
 * The answer for the person deciding. A project they may not file into is said
 * without its name or its id. Null when approving files into no project.
 */
export async function requestFilingFor(
  db: Db,
  proposal: Parameters<typeof projectsFiledInto>[1] & { id: string },
  userId: string
): Promise<RequestFiling | null> {
  try {
    const projectIds = await projectsFiledInto(db, proposal);
    if (projectIds.length === 0) return null;
    const found = await Promise.all(
      projectIds.map((projectId) =>
        projectToFileInto(db, { projectId, userId })
      )
    );
    const into = found.filter((project) => project !== null);
    return { status: "read", into, notThere: into.length < found.length };
  } catch (err) {
    logger.warn({ err, proposalId: proposal.id }, "request filing not read");
    return { status: "unknown" };
  }
}
