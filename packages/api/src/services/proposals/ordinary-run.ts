/**
 * WHICH REQUEST TO RUN A PLAYBOOK the person may approve with a tap inside a
 * trusted app (founder, 29 Dec 2026). Read only by `ordinaryApprovalVerdict`
 * (`ordinary-approval.ts`), which asks everything else (trust, grant, space,
 * presence, authority). DEFAULT DENY, in two halves:
 *
 *   {@link isOrdinaryRunShape}  the request, pure: known keys only
 *   {@link isOrdinaryRun}       the playbook it names, as it is NOW
 *
 * WHAT APPROVING A RUN DOES. It starts the playbook once, as the person the
 * request is for, so only the approver's own request qualifies
 * (`executors/playbook.ts` replays `playbooks.run`). It writes no grant and no
 * capability. But, on the pod's sheet, it can also:
 *   - hand the work to an agent (`handToAgentId`, `stageRunners`, the
 *     playbook's `runner`, the person's remembered choice);
 *   - renew a rule's standing right to start the playbook on its own (a rule's
 *     request re-pins it, `pinAutomationPlaybooks`);
 *   - reach outside. A run's outward verb asks again only when the pod's AI is
 *     known as an agent there and no approval row names the verb
 *     (`gateCapabilityExecution`: owner bypass, `capabilityRuleAuthorizesRun`;
 *     a playbook's needs rows apply only INSIDE its runs), and
 *     `forceProposeWrites` covers record writes, not verbs. So "each send asks
 *     again" cannot be promised, and a playbook that declares one is refused.
 *
 * So a tap starts only a run that has none of these: Synap AI alone, one run,
 * on one record or none, with tools on the pod's own data or that READ records
 * of a connected tool. The rest is the founder's own "safe run" rule
 * (`preApprovalEligibility`, decision 6207d8da), asked, never copied. The one
 * thing it adds to that rule is the two read intents
 * ({@link RUN_READ_INTENTS}): here a person is saying yes.
 *
 * A tap starts THIS run only: the executor does not renew a rule's pin for it
 * (`ProposalExecutorArgs.thisRunOnly`).
 */

import { entities, eq, findStartedPlaybook, getDb } from "@synap/database";
import type { Playbook } from "@synap/database/schema";
import { GATE_DOOR_REACH } from "@synap/governance-policy";
import {
  isPodDataRunTool,
  readPlaybookParams,
  readToolsList,
  type PlaybookStage,
} from "@synap/playbooks";
import { createLogger } from "@synap-core/core";
import { isUuid } from "@synap-core/types/property-render";
import { GOVERNANCE_DECISION_KEY } from "../../utils/proposal-governance-decision.js";
import { MEASURE_CHECK_VERB } from "../capabilities/measure-check.js";

const logger = createLogger({ module: "ordinary-run" });

/** The one run door of this lane. */
export const ORDINARY_RUN_DOOR = "playbook/run" as const;

/** The proposal fields read here. */
export interface RunProposalRow {
  id: string;
  workspaceId: string | null;
  targetType: string;
  proposalType: string;
  data: unknown;
  /** The person it was asked for: the run starts as them. */
  subjectUserId?: string | null;
}

export function isRunDoor(p: {
  targetType: string;
  proposalType: string;
}): boolean {
  return `${p.targetType}/${p.proposalType}` === ORDINARY_RUN_DOOR;
}

/**
 * The run arguments that are plain: which playbook, its values, the record,
 * the session it was asked from (lineage only, owner-floored:
 * `recordSessionSpawn`) and Synap AI. NOT here, so the sheet: a hand-off
 * (`handToAgentId`, `handedRole`, `stageRunners`, `agentIds`, `agentType`),
 * another instruction (`goalOverride`), a batch (`subjectIds`), a second live
 * run (`startAnother`), a trial, filing into a project or a goal (`projectId`,
 * `trackId`...), a wait on the parent (`suspendedIntent`).
 */
const RUN_KEYS: ReadonlySet<string> = new Set([
  "playbookId",
  "playbookName",
  "name",
  "params",
  "subjectId",
  "parentSessionId",
  "runOn",
]);

/** The envelope the two filing doors write around it (attribution, words). */
const ENVELOPE_KEYS: ReadonlySet<string> = new Set([
  "requestId",
  "requestedEventId",
  "correlationId",
  "source",
  "sourceId",
  "workspaceId",
  "targetType",
  "targetId",
  "targetName",
  "changeType",
  "data",
  "reasoning",
  "summary",
  "authorshipMode",
  "agentUserId",
  // A rule's request (`fileRulePlaybookRunProposal`).
  "automationId",
  "automationRunId",
  // Why the pod asked.
  GOVERNANCE_DECISION_KEY,
]);

/** The names, on a run's input, that say who works it or one of its steps. */
export const RUNNER_PARAMS: ReadonlySet<string> = new Set([
  "agentUserId",
  "stageRunners",
]);

/**
 * Param names the run itself reads as a choice of who works
 * (`runWorkOfSession` → `params.agentUserId`, the stage runner → the run
 * input's `stageRunners`), never as a value: refused even when declared.
 */
const RESERVED_PARAMS: ReadonlySet<string> = new Set([
  ...RUNNER_PARAMS,
  "runId",
]);

const asBag = (v: unknown): Record<string, unknown> | null =>
  v && typeof v === "object" && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : null;

const isPlain = (v: unknown): boolean =>
  v === null ||
  typeof v === "string" ||
  typeof v === "number" ||
  typeof v === "boolean";

const absentOr = (v: unknown, ok: (v: unknown) => boolean): boolean =>
  v === undefined || ok(v);

const isName = (v: unknown): boolean => typeof v === "string" && v !== "";
const isId = (v: unknown): boolean => typeof v === "string" && isUuid(v);

/** Is this request, by its keys and values alone, one plain run? Pure. */
export function isOrdinaryRunShape(p: RunProposalRow): boolean {
  if (!isRunDoor(p)) return false;
  // A run reclassified (say, outward) falls out of the lane.
  if (
    (GATE_DOOR_REACH as Record<string, string>)[ORDINARY_RUN_DOOR] !== "effect"
  ) {
    return false;
  }
  const data = asBag(p.data);
  const run = asBag(data?.data);
  if (!data || !run) return false;
  if (!Object.keys(data).every((k) => ENVELOPE_KEYS.has(k))) return false;
  if (!Object.keys(run).every((k) => RUN_KEYS.has(k))) return false;
  // Filed for another space than the row says: never.
  if (data.workspaceId != null && data.workspaceId !== p.workspaceId) {
    return false;
  }
  if (!isId(run.playbookId) && !isName(run.playbookName)) return false;
  const params = run.params === undefined ? {} : asBag(run.params);
  return (
    absentOr(run.playbookId, isId) &&
    absentOr(run.playbookName, isName) &&
    absentOr(run.subjectId, isId) &&
    absentOr(run.parentSessionId, isId) &&
    absentOr(run.runOn, (v) => v === "synap_ai") &&
    !!params &&
    Object.entries(params).every(
      ([k, v]) =>
        !RESERVED_PARAMS.has(k) &&
        (isPlain(v) || (Array.isArray(v) && v.every(isPlain)))
    )
  );
}

/**
 * Intents that only READ one record or a list of them from a connected tool.
 * A closed list: a web read, a search or anything that acts is not in it.
 */
export const RUN_READ_INTENTS: ReadonlySet<string> = new Set([
  "fetch_record",
  "list_records",
]);

/**
 * The step fields a tap may start. A step with any other (`forEach`, which
 * fans out; `uses`, another playbook; `grants`; one added later) opens the
 * sheet. Who works a step (`runner`) is judged by `preApprovalEligibility`.
 */
const PLAIN_STAGE_KEYS: ReadonlySet<string> = new Set<keyof PlaybookStage>([
  "key",
  "name",
  "category",
  "description",
  "goal",
  "tools",
  "expectedOutputs",
  "suggestedTasks",
  "position",
  "indefinite",
  "gate",
  "criteria",
  "lessons",
  "domain",
  "subjectStatus",
  "onApproved",
  "onFail",
  "tier",
  "when",
  "runner",
  "requires",
  "endAsk",
]);

const withoutReads = (tools: unknown): string[] =>
  readToolsList(tools).filter((t) => !RUN_READ_INTENTS.has(t));

/**
 * Is the playbook this request names, as it stands now, one a tap may start?
 * Anything unread, missing or thrown answers no.
 */
export async function isOrdinaryRun(
  p: RunProposalRow,
  userId: string
): Promise<boolean> {
  try {
    return await playbookMayRunOnATap(p, userId);
  } catch (err) {
    logger.warn(
      { err, proposalId: p.id },
      "ordinary run: could not check the playbook, the sheet decides"
    );
    return false;
  }
}

async function playbookMayRunOnATap(
  p: RunProposalRow,
  userId: string
): Promise<boolean> {
  const workspaceId = p.workspaceId;
  const run = asBag(asBag(p.data)?.data);
  if (!workspaceId || !run) return false;
  // The run starts as the person it was asked for (`personStartingRequest`),
  // with their choice of who works it: everything below is read for the
  // approver, so it must be their own request.
  if (!p.subjectUserId || p.subjectUserId !== userId) return false;
  const db = await getDb();

  // The playbook the approval would start (`executors/playbook.ts`: by id, else
  // by name in the space), one only, that the person can see, usable in this
  // space, and turned on (a draft was never approved).
  const { playbook, ambiguous } = await findStartedPlaybook(db, {
    ...(typeof run.playbookId === "string"
      ? { playbookId: run.playbookId }
      : { playbookName: run.playbookName as string }),
    workspaceId,
  });
  if (!playbook || ambiguous || playbook.status !== "active") return false;
  const [{ resolvePlaybookByIdVisible }, { playbookRunRefusal }] =
    await Promise.all([
      import("../playbooks/resolve-playbook-name.js"),
      import("../playbooks/playbook-lifecycle.js"),
    ]);
  if (!(await resolvePlaybookByIdVisible({ userId, playbookId: playbook.id })))
    return false;
  if ((await playbookRunRefusal(playbook, workspaceId, db)) !== null)
    return false;

  // One run: no blueprint, no fan-out.
  if (playbook.scope === "project") return false;
  if ((asBag(playbook.inputStrategy)?.kind ?? "none") !== "none") return false;

  // Only values the playbook asks for (or the record a rule passes along).
  const declared = new Set(
    readPlaybookParams(playbook.params).map((d) => d.name)
  );
  if (
    [...declared].some((name) => RESERVED_PARAMS.has(name)) ||
    !Object.keys(asBag(run.params) ?? {}).every(
      (k) => declared.has(k) || k === "entityId"
    )
  )
    return false;

  // The record is in this space, or the pod's own (a person, a company).
  if (typeof run.subjectId === "string") {
    const [subject] = await db
      .select({ workspaceId: entities.workspaceId })
      .from(entities)
      .where(eq(entities.id, run.subjectId))
      .limit(1);
    if (!subject) return false;
    if (subject.workspaceId !== null && subject.workspaceId !== workspaceId)
      return false;
  }

  // Who works it, exactly as the replay asks (no agent named, no agent on it):
  // Synap AI. An agent the person remembered refuses even while it sleeps, so
  // the answer does not turn on whether it wakes before the run starts.
  const { resolveRunChoice } = await import("../playbooks/run-playbook.js");
  const choice = await resolveRunChoice({
    userId,
    workspaceId,
    playbook,
    ...(run.runOn === "synap_ai" ? { runOn: "synap_ai" as const } : {}),
  });
  if (
    choice.handOff !== null ||
    choice.runOn.executor !== "is-agent" ||
    choice.runOn.agentUserId !== null ||
    choice.runOn.passedOver !== null
  )
    return false;

  // The rest is what every tapped start of work asks.
  return worksInsideThePod(playbook, { workspaceId, userId });
}

/** Does a list of checks hold one run by a tool, other than the pod's measure? */
export function runsACapability(criteria: unknown): boolean {
  if (criteria == null) return false;
  if (!Array.isArray(criteria)) return true;
  return criteria.some((c) => {
    const check = asBag(asBag(c)?.check);
    return (
      check?.kind === "capability" && check.capability !== MEASURE_CHECK_VERB
    );
  });
}

/**
 * Can work on this playbook only stay inside the pod, done by Synap AI alone?
 * THE one reading of a definition for the in-app lane: a run about to start
 * (above) and a run about to go on (`ordinary-step.ts`). No engine of its own,
 * plain steps only, checks that run no tool, tools on the pod's own data or that
 * read a record, and the "safe run" rule itself for the rest.
 */
export async function worksInsideThePod(
  playbook: Playbook,
  { workspaceId, userId }: { workspaceId: string; userId: string }
): Promise<boolean> {
  if (playbook.executor !== "is-agent") return false;
  const stages = Array.isArray(playbook.stages)
    ? (playbook.stages as unknown[]).map(asBag)
    : [];
  if (
    stages.some(
      (s) =>
        !s ||
        !Object.entries(s).every(
          ([k, v]) =>
            PLAIN_STAGE_KEYS.has(k) ||
            v == null ||
            (Array.isArray(v) && v.length === 0)
        )
    )
  )
    return false;

  // Its checks: graded from the work itself, never by running a tool.
  if (
    [playbook.criteria, ...stages.map((s) => s!.criteria)].some(runsACapability)
  )
    return false;

  // Tools: the pod's own data, or a record read whose every verb is a read.
  const tools = [
    ...readToolsList(playbook.tools),
    ...stages.flatMap((s) => readToolsList(s!.tools)),
  ];
  if (!tools.every((t) => isPodDataRunTool(t) || RUN_READ_INTENTS.has(t)))
    return false;
  const reads = tools.filter((t) => RUN_READ_INTENTS.has(t));
  if (reads.length > 0) {
    const { defaultDeps } = await import("../playbooks/run-tool-profile.js");
    const { index } = await defaultDeps.readRegistry({ workspaceId, userId });
    if (
      !reads.every((i) =>
        (index.get(i) ?? []).every((verb) => verb.verbKind === "read")
      )
    )
      return false;
  }

  // The rest is the "safe run" rule itself: runners, steps that run another
  // playbook, tools, and no capability linked to the playbook.
  const { preApprovalEligibility } =
    await import("../playbooks/pre-approved-run.js");
  const safe = await preApprovalEligibility({
    playbook: {
      ...playbook,
      tools: withoutReads(playbook.tools),
      stages: stages.map((s) => ({
        ...s,
        ...(s!.tools !== undefined ? { tools: withoutReads(s!.tools) } : {}),
      })) as unknown as typeof playbook.stages,
    },
    userId,
    handedOff: false,
  });
  return safe.eligible;
}
