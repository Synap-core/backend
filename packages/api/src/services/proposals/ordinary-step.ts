/**
 * WHICH STEP OF A PROCESS the person may let go on with a tap inside a trusted
 * app (founder, 31 Dec 2026): a request `focus_session/playbook.stage_gate`.
 * Read only by `ordinaryApprovalVerdict` (`ordinary-approval.ts`), which asks
 * everything else (trust, grant, space, presence, authority). DEFAULT DENY, in
 * two halves, as `ordinary-run.ts`:
 *
 *   {@link isOrdinaryStepShape}  the request, pure: known keys only
 *   {@link isOrdinaryStep}       the run it holds and its playbook, as they are
 *                                NOW
 *
 * WHAT APPROVING A STEP DOES (`executors/playbook-stage-gate.ts`):
 *   1. the paused run becomes active again;
 *   2. the record it works on may move, as the PERSON: to the status the step
 *      left reaches (`onApproved`), then to the one the step opened is entered
 *      with (`subjectStatus`). That is the person's word on the record, and
 *      other processes may start from it, so a step with either keeps the
 *      pod's page;
 *   3. the step starts (`enterStage`): who works it, a hand-off, a child run,
 *      a tool to install all come from the run's own copy of the playbook.
 * No grant is written and no rule is renewed. After it, the run goes on to
 * every later step that holds no gate, and may come back to an earlier one.
 *
 * So a tap lets a step go on only when the run is Synap AI's alone and the
 * WHOLE playbook passes the "safe run" rule a tapped run asks
 * (`worksInsideThePod`, `ordinary-run.ts`), read twice: on the playbook as it
 * stands now (a run takes its tools from it) and on the copy the run started
 * with (its steps and who works them). A later gate is not counted on: an
 * outward step declared anywhere keeps the pod's page.
 *
 * UNDO IS NOT ASKED, as for a run: a step that went on is not a record. The
 * run can be paused or ended from its page, and what it can write goes through
 * the pod's own rules for agents.
 */

import {
  and,
  desc,
  eq,
  findStartedPlaybook,
  focusSessions,
  getDb,
  listHolds,
  liveRunStatusWhere,
  playbookRuns,
} from "@synap/database";
import type { Playbook } from "@synap/database/schema";
import {
  DEFAULT_STAGE_GATE_PROPOSAL_TYPE,
  resolveStageGate,
  stageGateProposalType,
  stageOnApproved,
} from "@synap/playbooks";
import { createLogger } from "@synap-core/core";
import { isUuid } from "@synap-core/types/property-render";
import { GOVERNANCE_DECISION_KEY } from "../../utils/proposal-governance-decision.js";
import { STAGE_OF_METADATA_KEY } from "../playbooks/stage-of.js";
import {
  RUNNER_PARAMS,
  runsACapability,
  worksInsideThePod,
} from "./ordinary-run.js";

const logger = createLogger({ module: "ordinary-step" });

/** The one step door of this lane. A goal's own gate (`track/...`) is not it. */
export const ORDINARY_STEP_DOOR = "focus_session/playbook.stage_gate" as const;

/** The proposal fields read here. */
export interface StepProposalRow {
  id: string;
  workspaceId: string | null;
  targetType: string;
  targetId: string | null;
  proposalType: string;
  data: unknown;
}

export function isStepDoor(p: {
  targetType: string;
  proposalType: string;
}): boolean {
  return `${p.targetType}/${p.proposalType}` === ORDINARY_STEP_DOOR;
}

/**
 * What a gate files (`openStageGate`). NOT here, so the page: `reopens` (a yes
 * takes a finished record out of its status), a goal (`trackId`), and any key
 * nobody classified.
 */
const STEP_KEYS: ReadonlySet<string> = new Set([
  "sessionId",
  "stageKey",
  "stageName",
  "stageGoal",
  "playbookId",
  "playbookRunId",
  "fromStage",
  "targetName",
  // What a NO reopens: a yes does nothing with it.
  "refusalReopens",
  "changeType",
  "source",
  "sourceId",
  "summary",
  "correlationId",
  "requestedEventId",
  "reasoning",
  GOVERNANCE_DECISION_KEY,
]);

type Bag = Record<string, unknown>;
const asBag = (v: unknown): Bag | null =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Bag) : null;

/** Is this request, by its keys and values alone, one step's gate? Pure. */
export function isOrdinaryStepShape(p: StepProposalRow): boolean {
  const data = asBag(p.data);
  return (
    isStepDoor(p) &&
    !!data &&
    Object.keys(data).every((k) => STEP_KEYS.has(k)) &&
    typeof p.targetId === "string" &&
    isUuid(p.targetId) &&
    data.sessionId === p.targetId &&
    data.changeType === "stage_gate" &&
    typeof data.stageKey === "string" &&
    data.stageKey !== "" &&
    (data.fromStage == null || typeof data.fromStage === "string")
  );
}

const movesTheRecord = (stage: Bag | undefined): boolean =>
  (typeof stage?.subjectStatus === "string" &&
    stage.subjectStatus.trim() !== "") ||
  stageOnApproved(stage) !== null;

/**
 * May a tap let this step go on, as the run and its playbook stand now?
 * Anything unread, missing or thrown answers no.
 */
export async function isOrdinaryStep(
  p: StepProposalRow,
  userId: string
): Promise<boolean> {
  try {
    return await stepMayGoOnATap(p, userId);
  } catch (err) {
    logger.warn(
      { err, proposalId: p.id },
      "ordinary step: could not check the run, the pod's page decides"
    );
    return false;
  }
}

async function stepMayGoOnATap(
  p: StepProposalRow,
  userId: string
): Promise<boolean> {
  const workspaceId = p.workspaceId;
  const data = asBag(p.data);
  if (!workspaceId || !data || !p.targetId) return false;
  const db = await getDb();

  // The run itself: the person's own, in this space, paused on this very step.
  const [session] = await db
    .select({
      id: focusSessions.id,
      userId: focusSessions.userId,
      workspaceId: focusSessions.workspaceId,
      trackId: focusSessions.trackId,
      status: focusSessions.status,
      playbookId: focusSessions.playbookId,
      currentStage: focusSessions.currentStage,
      agentIds: focusSessions.agentIds,
      criteria: focusSessions.criteria,
      metadata: focusSessions.metadata,
    })
    .from(focusSessions)
    .where(eq(focusSessions.id, p.targetId))
    .limit(1);
  if (
    !session ||
    session.userId !== userId ||
    session.workspaceId !== workspaceId ||
    !session.playbookId ||
    session.currentStage !== data.stageKey ||
    (session.status !== "paused" && session.status !== "stale")
  )
    return false;
  // Part of something larger, whose own steps nobody read here: a goal, or a
  // step of another run.
  if (session.trackId !== null) return false;
  if (asBag(session.metadata)?.[STAGE_OF_METADATA_KEY] !== undefined)
    return false;

  // WHY it waits, as the gate itself recorded it (`openStageGate`): the
  // decision on this very step. A run that waits for anything else, or that
  // someone paused, or whose pause says nothing, is not this request's to
  // resume.
  const [current] = await listHolds(db, {
    subjects: [{ subjectType: "focus_session", subjectId: session.id }],
  });
  if (
    current?.hold.on !== "decision" ||
    current.hold.ref !== `stage:${data.stageKey}`
  )
    return false;

  // The live run the executor continues (`enterStage` reads the same row).
  const [run] = await db
    .select({
      workspaceId: playbookRuns.workspaceId,
      playbookId: playbookRuns.playbookId,
      executor: playbookRuns.executor,
      input: playbookRuns.input,
      runOn: playbookRuns.runOn,
      externalAgent: playbookRuns.externalAgent,
      agentUserId: playbookRuns.agentUserId,
      definitionSnapshot: playbookRuns.definitionSnapshot,
    })
    .from(playbookRuns)
    .where(
      and(
        eq(playbookRuns.sessionId, session.id),
        liveRunStatusWhere(playbookRuns.status)
      )
    )
    .orderBy(desc(playbookRuns.startedAt))
    .limit(1);
  // Worked by Synap AI alone: no agent took it, none was named for a step, and
  // nobody was added to it (the agent that asked for the run may be there).
  if (
    !run ||
    run.playbookId !== session.playbookId ||
    run.workspaceId !== workspaceId ||
    run.executor !== "is-agent" ||
    run.externalAgent !== null ||
    run.runOn?.executor !== "is-agent" ||
    run.runOn.agentUserId !== null ||
    Object.keys(asBag(run.input) ?? {}).some((k) => RUNNER_PARAMS.has(k)) ||
    (session.agentIds ?? []).some((id) => id !== run.agentUserId)
  )
    return false;

  // The step opened really waits for a person, and passing its gate says
  // nothing about the record.
  const snapshot = asBag(run.definitionSnapshot);
  const stages = Array.isArray(snapshot?.stages)
    ? (snapshot.stages as unknown[]).map((s) => asBag(s) ?? {})
    : null;
  if (!snapshot || !stages) return false;
  const at = stages.findIndex((s) => s.key === data.stageKey);
  const gate = resolveStageGate(stages[at]);
  if (
    gate?.kind !== "human" ||
    stageGateProposalType(gate) !== DEFAULT_STAGE_GATE_PROPOSAL_TYPE
  )
    return false;
  const left = data.fromStage
    ? stages.find((s) => s.key === data.fromStage)
    : undefined;
  if (data.fromStage && !left) return false;
  if ([stages[at], left, stages[at - 1]].some(movesTheRecord)) return false;

  // The playbook as it stands now, still on and still usable here.
  const { playbook } = await findStartedPlaybook(db, {
    playbookId: session.playbookId,
    workspaceId,
  });
  if (!playbook || playbook.status !== "active") return false;
  const [
    { resolvePlaybookByIdVisible },
    { playbookRunRefusal },
    { getLinksFor, resolveGrantedCapabilities },
  ] = await Promise.all([
    import("../playbooks/resolve-playbook-name.js"),
    import("../playbooks/playbook-lifecycle.js"),
    import("../links/links-service.js"),
  ]);
  if (!(await resolvePlaybookByIdVisible({ userId, playbookId: playbook.id })))
    return false;
  if ((await playbookRunRefusal(playbook, workspaceId, db)) !== null)
    return false;

  // The run's own checks (the playbook's are read below, with the rest).
  if (runsACapability(session.criteria)) return false;
  // A capability given to this run by hand; a parent run that waits on it.
  const edges = await getLinksFor(userId, "session", session.id);
  const granted = await resolveGrantedCapabilities(edges, {
    linkType: "grants",
    fromType: "session",
  });
  if (granted.length > 0) return false;
  for (const edge of edges) {
    if (edge.linkType !== "spawned_from" || edge.fromId !== session.id)
      continue;
    if (asBag(edge.metadata)?.forOutput !== undefined) return false;
    const [parent] = await db
      .select({ metadata: focusSessions.metadata })
      .from(focusSessions)
      .where(eq(focusSessions.id, edge.toId))
      .limit(1);
    const waits = asBag(asBag(parent?.metadata)?.suspended);
    if (!parent || waits?.childSessionId === session.id) return false;
  }

  // The "safe run" rule, on what the run started with and on what it reads now.
  const started = {
    ...playbook,
    stages: snapshot.stages,
    tools: snapshot.tools ?? playbook.tools,
    runner: snapshot.runner ?? null,
    criteria: snapshot.criteria ?? playbook.criteria,
  } as Playbook;
  return (
    (await worksInsideThePod(started, { workspaceId, userId })) &&
    (await worksInsideThePod(playbook, { workspaceId, userId }))
  );
}
