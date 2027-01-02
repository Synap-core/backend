/**
 * capture-graph-governance — the IMPURE half of agent-mode capture governance
 * (the pure half, the op → event-key mapping, is `capture-graph-policy.ts`).
 *
 * A capture graph is atomic, so it may auto-apply only if EVERY member would
 * execute at its OWN door. This asks the ONE resolver about each member with
 * the SAME signals that door gates on, and answers whether any member proposes.
 * Both capture doors call it (the MCP/hub graph door `submitCaptureGraph`, the
 * tRPC batch door `capture.ts`), so they cannot score a graph differently.
 *
 * WHY THE LIFECYCLE FLOOR IS HERE. `entities.create` gates a create on its
 * born status (`initialCreateStatusFloor`: born `accepted` = an agent closing
 * it ⇒ a person approves by default). This pre-check did not, so it judged
 * "execute" where the door it then ran judged "propose". Live 2026-10-18: five
 * agent captures of one `accepted` decision each auto-applied, each inner
 * create filed a pending proposal and answered `proposed` with no id, and the
 * materializer then failed on the missing id ("No values to set") — five
 * failed receipts, five pending duplicates, and an agent cap that filled up.
 */
import { db } from "@synap/database";
import type { CompositeProposalOperation } from "@synap-core/types/proposals";
import { resolveAgentGovernanceDecision } from "@synap/database/agent-governance";
import { captureGraphEventKeys } from "./capture-graph-policy.js";
import { observationValidatedOnThisPod } from "../pod-purpose/pod-purpose.js";
import {
  initialCreateStatusFloorOfSlug,
  type InitialStatusFloor,
} from "../lifecycle/initial-status-floor.js";
import { readCriteria } from "@synap/playbooks";
import { checksForThePerson } from "../focus-sessions/own-checks.js";
import { readStrictestSessionRule } from "../../utils/session-governance.js";
import { TRIAL_RUN_WRITE_REFUSED_REASON } from "@synap/capability-gate";
import { TRPCError } from "@trpc/server";
import { createLogger } from "@synap-core/core";

const logger = createLogger({ module: "capture-graph-governance" });

type LifecycleMove = InitialStatusFloor;

/**
 * The strictest born-status floor per created kind slug. Keyed by slug because
 * the resolver is asked once per distinct key; the floor of every op of that
 * kind is OR-ed in, so one closing op makes its kind propose.
 */
async function createFloorsBySlug(
  operations: CompositeProposalOperation[],
  userId: string,
  workspaceId: string | null
): Promise<Map<string, LifecycleMove>> {
  const floors = new Map<string, LifecycleMove>();
  for (const op of operations) {
    if (op.op !== "create_entity" || !op.profileSlug) continue;
    // The op's own pin when it has one, else the graph's workspace — the
    // lens the create door falls back to.
    // An agent's graph: the create is born as the door bears an agent's
    // (`agentBornProperties`, read inside the slug floor).
    const floor = await initialCreateStatusFloorOfSlug({
      profileSlug: op.profileSlug,
      userId,
      workspaceId: op.targetWorkspaceId ?? workspaceId,
      properties: op.properties as Record<string, unknown> | undefined,
      byAgent: true,
    });
    if (!floor) continue;
    const prior = floors.get(op.profileSlug);
    floors.set(op.profileSlug, {
      intoTerminal: floor.intoTerminal || (prior?.intoTerminal ?? false),
      humanOnly: floor.humanOnly || (prior?.humanOnly ?? false),
      born: true,
    });
  }
  return floors;
}

/**
 * The doors of this plan whose criteria the person decides, as each door says
 * it alone: a session with a check an agent may not declare on its own, a goal
 * with any criteria.
 */
async function criteriaSubjects(
  operations: CompositeProposalOperation[]
): Promise<Set<string>> {
  const subjects = new Set<string>();
  for (const op of operations) {
    if (op.op === "create_track" && op.criteria) subjects.add("track");
    if (
      op.op === "create_session" &&
      (await checksForThePerson(readCriteria(op.criteria))).length > 0
    )
      subjects.add("focus_session");
  }
  return subjects;
}

type CaptureGraphGovernanceInput = {
  agentUserId: string;
  userId: string;
  workspaceId: string | null;
  operations: CompositeProposalOperation[];
  /**
   * The session the graph is written in. A session whose writes are proposals
   * (`forceProposeWrites`, read by the ONE session reader the single-write
   * gate uses) makes every member propose, so the whole graph is ONE proposal.
   * Pass `sessionRule` instead when the caller already read it.
   */
  sessionId?: string | null;
  sessionRule?: CaptureSessionRule;
};

/** What a capture's session says about the capture (the ONE session read). */
export interface CaptureSessionRule {
  /** Every write of the session is a proposal. */
  forceProposeWrites: boolean;
  /** A TRIAL run's session (the rule lab): nothing it writes may land. */
  trial: boolean;
}

/**
 * Read the rule a capture is written under, through the same reader the
 * single-write gate uses: the STRICTEST of the session it names and every
 * session of the request (the one named at the door, the run it comes from;
 * `readStrictestSessionRule`). An unread session asks first: the graph is
 * filed for review, never applied on a guess (the floors below fail the same
 * way). A trial stamp that cannot be read is not assumed: the graph then
 * proposes, and a proposal of a trial run is still never applied unseen.
 */
export async function readCaptureSessionRule(
  sessionId: string | null | undefined
): Promise<CaptureSessionRule> {
  return readStrictestSessionRule([sessionId]);
}

/**
 * A TRIAL run's capture is refused whole, as each single write of the run is
 * (`checkPermissionOrPropose`): nothing filed, nothing applied.
 */
export function assertCaptureMayBeFiled(rule: CaptureSessionRule): void {
  if (rule.trial) {
    throw new TRPCError({
      code: "FORBIDDEN",
      message: TRIAL_RUN_WRITE_REFUSED_REASON,
    });
  }
}

/**
 * The engine's words for a force that is the session's own (rung 2.1 names
 * it), so the card says the session asks for approval, never "Changes its
 * kind". The single-write gate passes the same code.
 */
export const SESSION_FORCE_REASON = "SESSION_ASKS_FIRST" as const;

/**
 * Whether ANY member of the graph would propose at its own door, and WHY: the
 * first proposing member's `reasonCode` (a `PROPOSE_REASON` key), stored on
 * the pending row as `governanceReason` exactly as the single-entity gate
 * stores `gov.reasonCode`. `null` when no engine rung named a reason (the
 * plain default propose, or a graph that could not be scored).
 */
export async function captureGraphMemberVerdict(
  input: CaptureGraphGovernanceInput
): Promise<{ proposes: boolean; reasonCode: string | null }> {
  const keys = captureGraphEventKeys(input.operations);
  // An empty key set has nothing auto-approvable to vouch for it.
  if (keys.length === 0) return { proposes: true, reasonCode: null };
  let floors: Map<string, LifecycleMove>;
  let criteriaOf: Set<string>;
  try {
    criteriaOf = await criteriaSubjects(input.operations);
    floors = await createFloorsBySlug(
      input.operations,
      input.userId,
      input.workspaceId
    );
  } catch (err) {
    // Unmeasured is not "no floor": a graph whose gates could not be
    // read is filed for review, never applied on a guess.
    logger.warn(
      { err, agentUserId: input.agentUserId },
      "capture governance: a step's floors unreadable — the graph proposes"
    );
    return { proposes: true, reasonCode: null };
  }
  // The session's proposal rule, judged by the engine itself (rung 2.1, as
  // the single-write gate passes it), so its words are the engine's too.
  const forcePropose = (
    input.sessionRule ?? (await readCaptureSessionRule(input.sessionId))
  ).forceProposeWrites;
  for (const key of keys) {
    const lifecycleMove =
      key.subjectType === "entity" &&
      key.action === "create" &&
      key.subjectProfileSlug
        ? floors.get(key.subjectProfileSlug)
        : undefined;
    // A team pod files every observation about a member for review (R4).
    const subjectUoValidated = await observationValidatedOnThisPod(
      key.subjectUoValidated
    );
    const gov = await resolveAgentGovernanceDecision({
      db,
      agentUserId: input.agentUserId,
      workspaceId: input.workspaceId,
      subjectType: key.subjectType,
      action: key.action,
      // GOVERNANCE BY KIND: the op's profile slug + uo_validated, so an
      // unvalidated `user_observation` (an INFERENCE) forces `propose`.
      ...(key.subjectProfileSlug
        ? { subjectProfileSlug: key.subjectProfileSlug }
        : {}),
      ...(subjectUoValidated !== undefined ? { subjectUoValidated } : {}),
      ...(lifecycleMove ? { lifecycleMove } : {}),
      ...(key.action === "create" && criteriaOf.has(key.subjectType)
        ? { criteriaChange: true }
        : {}),
      ...(forcePropose
        ? { forcePropose: true, forcedForMemberReason: SESSION_FORCE_REASON }
        : {}),
      // MCP is an agent WRITE door — prefer the agent's own metadata
      // autoApproveFor, falling back to the workspace override (chat-door rule).
      preferAgentMetadataAutoApproveFor: true,
    });
    if (gov.decision !== "execute") {
      return {
        proposes: true,
        reasonCode:
          gov.decision === "propose" ? (gov.reasonCode ?? null) : null,
      };
    }
  }
  // A document that goes to a space of its own is judged there too, as the
  // document door judges it.
  const homes = new Set(
    input.operations.flatMap((op) =>
      op.op === "create_document" && op.home?.workspaceId
        ? [op.home.workspaceId]
        : []
    )
  );
  for (const workspaceId of homes) {
    const gov = await resolveAgentGovernanceDecision({
      db,
      agentUserId: input.agentUserId,
      workspaceId,
      subjectType: "document",
      action: "create",
      ...(forcePropose
        ? { forcePropose: true, forcedForMemberReason: SESSION_FORCE_REASON }
        : {}),
      preferAgentMetadataAutoApproveFor: true,
    });
    if (gov.decision !== "execute") {
      return {
        proposes: true,
        reasonCode:
          gov.decision === "propose" ? (gov.reasonCode ?? null) : null,
      };
    }
  }
  return { proposes: false, reasonCode: null };
}

/** True when ANY member of the graph would propose at its own door. */
export async function captureGraphMemberProposes(
  input: CaptureGraphGovernanceInput
): Promise<boolean> {
  return (await captureGraphMemberVerdict(input)).proposes;
}
