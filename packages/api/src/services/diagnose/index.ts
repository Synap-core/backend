/**
 * The `diagnose` door — ONE service, mode from PAYLOAD shape.
 *
 * Mirrors how `capture` routes: the agent never classifies which diagnostic
 * surface it wants; it hands over whatever pointer it has and the door figures
 * out the altitude. Fully backward-compatible with today's run-feed reader
 * (`flowType`/`flowId`/`runId` still behave exactly as before).
 *
 *   diagnose({})                  → GLOBAL   whole-pod health
 *   diagnose({ type })            → CLASS    a diagnosable class as a surface
 *   diagnose({ id })              → OBJECT   auto-detect kind, explain state + why
 *   diagnose({ agentId })         → AGENT    behavioural scorecard
 *   diagnose({ runId, flowType }) → run-detail  (today's per-run timeline)
 *   diagnose({ flowType|flowId }) → run-feed    (today's merged feed)
 *
 * Precedence (most specific wins): agentId > runId > id > type > flowType/flowId
 * > none. Exactly like capture's guard-first ordering.
 */

import {
  db,
  and,
  or,
  eq,
  desc,
  isNull,
  drizzleSql,
  proposals,
  focusSessions,
  capabilities,
  entities,
  views,
  documents,
  users,
  skills,
  tools,
  events,
  projects,
  projectTracks,
  channels,
  playbooks,
  automations,
  ProposalStatus,
  notAnAppAgent,
  getRequestGrant,
  type KeyGrant,
} from "@synap/database";
import {
  REFUSAL_AGENT_ID,
  REFUSAL_FEED_WITHOUT_FLOW_TYPE,
  REFUSAL_RUN_ID,
  diagnoseUnknownMode,
  fencedIdRefusal,
  refusalForClass,
  refusalForFlowType,
  FENCED_CLASS_MODES,
  FENCED_FLOW_TYPES,
} from "./fenced-modes.js";
import {
  grantHoldsAction,
  isFencedGrant,
} from "../../access/grant-door-fence.js";
import { grantReadPredicate } from "../../access/grant-read.js";
import { EXTERNAL_DISPATCH_SOURCE } from "../../connectors/external-dispatch-constants.js";
import { authoredByUser } from "../agent-identity-service.js";
import type { ProposalRevision } from "@synap/database";
import { accessScopeWhere } from "../../utils/project-scope.js";
import { sessionReadableWhere } from "../../access/session-visibility.js";
import { AccessContext } from "../../access/context.js";
import { scopedDb } from "../../access/scoped-db.js";
import { projectVisibleWhere } from "../../access/project-visibility.js";
import { channelVisibilityWhere } from "../../utils/channel-visibility.js";
import {
  userVisibleWhere,
  ownerPrivateVisibleWhere,
} from "../../utils/user-visible-where.js";
import { visibleSkillsWhere } from "../skills/visibility.js";
import { listRuns, listRunGroups, getRun } from "../runs/index.js";
import { readUsageForCaller } from "../usage/read-usage.js";
import { diagnoseHealthSection } from "./health-section.js";
import { TRPCError } from "@trpc/server";
import { CAPABILITY_RUN_PROPOSAL_TYPE } from "../proposals/proposal-class.js";
import { findProposalTwins } from "../proposals/twin-key.js";
import { AGENT_PENDING_PROPOSAL_CAP } from "../../utils/permission-check.js";
import {
  getObjectGraph,
  type GraphNeighbor,
} from "../object-graph/graph-service.js";
import { resolveLineageEdgeLabel } from "@synap-core/types/vocabulary";
import { agentScorecard } from "./agent-scorecard.js";
import {
  automationDispatchFootprints,
  type AutomationDispatchFootprint,
} from "./automation-dispatch.js";
import {
  capabilityVerbListing,
  capabilityVerbPosture,
  diagnoseGlobal,
  readCapabilityVerbGraph,
} from "./global.js";
import {
  findCapabilityShadows,
  type CapabilityShadow,
} from "../capabilities/capability-shadows.js";
import { buildCapabilityComposition } from "./capability-composition.js";
import { summarizeProposalClass } from "./review-queue.js";
import { RUNNING_RUNS_LIMIT, cappedCount } from "./stall.js";
import { readPlaybookSkillReadiness } from "../playbooks/playbook-skill-preflight.js";
import { openLink } from "../../utils/deep-links.js";
import { isFullUuid, resolveObjectKind } from "./resolve-object-kind.js";
import {
  diagnoseGrantedSpace,
  diagnoseWorkspaceClass,
  diagnoseWorkspaceObject,
} from "./workspace.js";
import type {
  DiagnoseClass,
  DiagnoseResult,
  ClassReport,
  ObjectReport,
  CapabilityComposition,
  ObjectKind,
  FlowType,
  GrantedRunRow,
} from "./types.js";
import type { UnifiedRun } from "../runs/types.js";
import { leaveUnreadableRequestsUnnamed } from "../proposals/record-gate.js";

const CLASS_VALUES: DiagnoseClass[] = [
  "proposal",
  "session",
  "capability",
  "agent",
  "entity",
  "run",
  "workspace",
  "usage",
  "work",
  "reactions",
];

/* `CAPABILITY_RUN_PROPOSAL_TYPE` — the agnostic-capability last-mile executor's
 * `proposals.proposalType`, the one whose `data.runResult` carries the run
 * output — is imported from the module that classifies on it. */

/**
 * An entity's "why", read from the ONE lineage door (`getObjectGraph`): the raw
 * captures it was made from, the receipt that wrote it, and the session that
 * write ran in. A failed read is reported as such, never as "no lineage".
 */
async function entityWhy(
  userId: string,
  id: string
): Promise<Record<string, unknown>> {
  let neighbors: GraphNeighbor[];
  try {
    neighbors = (await getObjectGraph(userId, "entity", id)).neighbors;
  } catch (err) {
    return {
      lineageError: err instanceof Error ? err.message : String(err),
    };
  }
  const receipt = neighbors.find((n) => n.via === "governed" && n.receipt);
  return {
    madeFrom: neighbors
      .filter(
        (n) =>
          n.kind === "capture" &&
          n.edgeType === "produced" &&
          n.direction === "incoming"
      )
      .map((n) => ({
        label: resolveLineageEdgeLabel("produced", "incoming"),
        documentId: n.id,
        title: n.name,
      })),
    receipt: receipt
      ? {
          proposalId: receipt.id,
          title: receipt.name,
          status: receipt.subtype,
          ...receipt.receipt,
        }
      : null,
    sessions: neighbors
      .filter((n) => n.kind === "session" && n.via === "produced-in")
      .map((n) => ({ sessionId: n.id, goal: n.name })),
  };
}

/** Bound a (possibly large) diagnose value for the response — pass small values
 * through verbatim, truncate a huge payload to a preview so diagnose stays lean. */
function boundDiagnoseValue(value: unknown): unknown {
  if (value === undefined || value === null) return null;
  const json = JSON.stringify(value);
  if (json.length <= 8000) return value;
  return { truncated: true, preview: json.slice(0, 8000) };
}

export interface DiagnoseInput {
  /** The caller's human user floor. */
  userId: string;
  /** The agent acting for the caller, when a key is an agent's (space health reads under it). */
  agentUserId?: string | null;
  // ── new grammar ──
  /** Explicit agent-quality scorecard. */
  agentId?: string;
  /** Bare object id — auto-detect its kind. */
  id?: string;
  /** A diagnosable class as a product surface. */
  type?: DiagnoseClass;
  /** Narrow GLOBAL/CLASS to one workspace lens (within the user floor). */
  workspaceId?: string | null;
  /** Override the "stuck run" age boundary (GLOBAL). */
  stuckThresholdHours?: number;
  // ── today's run-feed grammar (backward compatible) ──
  flowType?: FlowType;
  flowId?: string;
  runId?: string;
  limit?: number;
  // ── type "usage" (0364) ──
  /** Usage window start, ISO (default 24 h ago). */
  since?: string;
  /** Usage dimensions: hour, day, apiKeyId, limiterKey, client, conversationId, rlClass, outcome. */
  groupBy?: string | string[];
  /** Narrow usage to one key. */
  apiKeyId?: string;
  /** Narrow usage to one client (`synap-bridge/0.6.0`). */
  client?: string;
}

/** `since` as a date; a value that is not one is left out (the default window applies). */
function parseSince(v: string | undefined): Date | undefined {
  if (!v) return undefined;
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? undefined : d;
}

/** What a bare id answers when nothing diagnosable is behind it. */
function absentIdError(id: string): { error: string } {
  return {
    error: isFullUuid(id)
      ? `No diagnosable object found for id ${id}`
      : `"${id}" is not a full id — pass the complete UUID (the list tools return it verbatim)`,
  };
}

export async function diagnoseRouter(
  input: DiagnoseInput
): Promise<DiagnoseResult> {
  const { userId } = input;

  // A key the grant FENCES is answered per mode (`fenced-modes.ts`): the
  // health of a space its grant names, and the modes whose every query goes
  // through the grant. Everything below reads the whole pod on the person's
  // floor, which no grant bounds, so it is never reached (the door admits the
  // key, this is where the mode narrows: `DIAGNOSE` in grant-door-fence.ts).
  const grant = getRequestGrant();
  if (grant && isFencedGrant(grant)) return diagnoseFenced(input, grant);

  // 1. Explicit agent-quality intent.
  if (input.agentId) {
    return agentScorecard({ userId, agentId: input.agentId });
  }

  // 2. Today's per-run timeline — unchanged. `runId` still requires `flowType`
  //    (the id space differs per flow).
  if (input.runId) {
    if (!input.flowType) {
      return { error: "flowType is required when runId is given" };
    }
    const detail = await getRun({
      userId,
      flowType: input.flowType,
      id: input.runId,
    });
    return detail ? { mode: "run-detail", detail } : { error: "Run not found" };
  }

  // 3. Bare id → auto-detect kind, explain state + why.
  if (input.id) {
    const resolved = await resolveObjectKind(input.id, userId);
    if (!resolved) return absentIdError(input.id);
    // An agent-user id is really "OBJECT where kind=agent" → the quality view.
    // Use `resolved.id`, not `input.id`: the correlationId fallback in
    // resolveObjectKind resolves a stamped correlationId to the underlying
    // proposal ROW id, which is what the object lookups below key on. For every
    // row-id probe `resolved.id === input.id`, so this is behaviour-preserving.
    if (resolved.kind === "agent") {
      return agentScorecard({ userId, agentId: resolved.id });
    }
    return diagnoseObject(userId, resolved.kind, resolved.id, {
      agentUserId: input.agentUserId ?? null,
      since: input.since,
    });
  }

  // 4. A diagnosable class as a surface.
  if (input.type) {
    if (!CLASS_VALUES.includes(input.type)) {
      return {
        error: `Unknown type "${input.type}". Expected one of: ${CLASS_VALUES.join(", ")}`,
      };
    }
    if (input.type === "usage") return diagnoseUsage(input);
    return diagnoseClass(userId, input.type, input.workspaceId ?? undefined);
  }

  // 5. Today's run feed — a special case of CLASS/run. Only when a run-feed
  //    filter is explicitly present, so a truly no-arg call falls to GLOBAL.
  if (input.flowType || input.flowId) {
    const runs = await listRuns({
      userId,
      flowType: input.flowType,
      flowId: input.flowId,
      limit: input.limit,
    });
    return { mode: "run-feed", runs };
  }

  // 6. No args → whole-pod health.
  return diagnoseGlobal({
    userId,
    workspaceId: input.workspaceId ?? null,
    stuckThresholdHours: input.stuckThresholdHours,
  });
}

const refuse = (message: string): never => {
  throw new TRPCError({ code: "FORBIDDEN", message });
};

/** `<subject>.read` is not held by any scope: the answer is withheld, not 0. */
const withheldClass = (type: DiagnoseClass, subject: string): ClassReport => ({
  mode: "class",
  type,
  summary: `Withheld: this key's grant does not read ${subject}s, so they cannot be counted here (this is not "none").`,
  detail: { withheld: true, needs: `${subject}.read` },
});

/** What every fenced answer says it covers: never a bare "none". */
const OF_WHAT_THE_KEY_READS = "of what this key's grant reads";

/**
 * A fenced answer is a count over what the grant reads, not over the pod: an
 * empty one says so (`<subject>.read` is held by SOME scope, which may reach
 * nothing: a pinned scope with no matching row).
 */
function ofWhatTheKeyReads(report: ClassReport): ClassReport {
  if (report.detail.withheld === true) return report;
  return {
    ...report,
    summary: `Of what this key reads: ${report.summary}`,
    detail: { ...report.detail, scope: OF_WHAT_THE_KEY_READS },
  };
}

async function fencedClass(
  userId: string,
  grant: KeyGrant,
  type: DiagnoseClass,
  workspaceId: string | undefined
): Promise<ClassReport | { error: string }> {
  const mode = FENCED_CLASS_MODES[type];
  // A mode its named permission opened (`health.read`, `refusalForClass`)
  // reads pod-wide numbers the person allowed whole: not "of what this key
  // reads".
  if (!mode.allowed) return diagnoseClass(userId, type, workspaceId);
  if (
    mode.allowed &&
    mode.subject &&
    !grantHoldsAction(grant, mode.subject, "read")
  )
    return withheldClass(type, mode.subject);
  const report = await diagnoseClass(userId, type, workspaceId);
  return "mode" in report ? ofWhatTheKeyReads(report) : report;
}

/** The fields of a feed row the grant bounds (see `GrantedRunRow`). */
const toGrantedRunRow = (r: UnifiedRun): GrantedRunRow => ({
  id: r.id,
  flowType: r.flowType,
  flowId: r.flowId,
  flowName: r.flowName,
  status: r.status,
  startedAt: r.startedAt,
  completedAt: r.completedAt,
  lastActivityAt: r.lastActivityAt,
  workspaceId: r.workspaceId,
});

async function diagnoseFenced(
  input: DiagnoseInput,
  grant: KeyGrant
): Promise<DiagnoseResult> {
  const { userId } = input;
  // The MCP door only casts its arguments (the Hub door validates): every
  // value is checked for its type here, and a malformed one is refused.
  const workspaceId =
    typeof input.workspaceId === "string" ? input.workspaceId : undefined;
  if (input.agentId) return refuse(REFUSAL_AGENT_ID);
  if (input.runId) return refuse(REFUSAL_RUN_ID);
  if (input.id) {
    if (typeof input.id !== "string")
      return refuse(diagnoseUnknownMode("id", input.id));
    const report = await diagnoseGrantedSpace(userId, input.id, {
      reader: {
        userId,
        agentUserId: input.agentUserId ?? null,
        isHubProtocol: true,
      },
      since:
        typeof input.since === "string" ? parseSince(input.since) : undefined,
    });
    if (report) return report;
    // Not a space the grant names: said as the permission it is, never as
    // "not found" (a malformed id is still told to pass the full one). The
    // same answer for every such id, so it tells nothing of what exists.
    return isFullUuid(input.id)
      ? { error: fencedIdRefusal(input.id) }
      : absentIdError(input.id);
  }
  if (input.type) {
    const refused = refusalForClass(input.type, grant);
    if (refused) return refuse(refused);
    return fencedClass(userId, grant, input.type, workspaceId);
  }
  if (input.flowType || input.flowId) {
    if (!input.flowType) return refuse(REFUSAL_FEED_WITHOUT_FLOW_TYPE);
    const refused = refusalForFlowType(input.flowType);
    if (refused) return refuse(refused);
    const mode = FENCED_FLOW_TYPES[input.flowType];
    if (
      mode.allowed &&
      mode.subject &&
      !grantHoldsAction(grant, mode.subject, "read")
    )
      return {
        error: `Withheld: this key's grant does not read ${mode.subject}s, so this run feed cannot be listed (this is not "none").`,
      };
    const runs = await listRuns({
      userId,
      flowType: input.flowType,
      flowId: typeof input.flowId === "string" ? input.flowId : undefined,
      limit: typeof input.limit === "number" ? input.limit : undefined,
    });
    return {
      mode: "granted-run-feed",
      scope: OF_WHAT_THE_KEY_READS,
      runs: runs.map(toGrantedRunRow),
    };
  }
  // No arguments: a summary over what the grant reads. Not the whole-pod
  // health, whose reads (capabilities, agents, the review queue on the
  // person's floor) no grant bounds.
  const [proposals, sessions] = await Promise.all([
    fencedClass(userId, grant, "proposal", workspaceId),
    fencedClass(userId, grant, "session", workspaceId),
  ]);
  if (!("mode" in proposals) || !("mode" in sessions))
    return { error: "The summary could not be read." };
  return {
    mode: "granted-summary",
    summary: `${proposals.summary} ${sessions.summary}`,
    detail: { proposals, sessions },
  };
}

/** The session ids a run approval's receipt (`data.runResult.started[]`) names. */
function readStartedSessionIds(runResult: unknown): string[] {
  const started = (runResult as { started?: unknown } | null | undefined)
    ?.started;
  if (!Array.isArray(started)) return [];
  return started
    .map((r) => (r as { sessionId?: unknown } | null)?.sessionId)
    .filter((id): id is string => typeof id === "string");
}

// ── OBJECT dispatch ──────────────────────────────────────────────────────────

async function diagnoseObject(
  userId: string,
  kind: ObjectKind,
  id: string,
  reader?: { agentUserId?: string | null; since?: string }
): Promise<ObjectReport | CapabilityComposition | { error: string }> {
  switch (kind) {
    // Runs already have the richest "why" — reuse today's getRun verbatim.
    case "automation_run":
    case "playbook_run": {
      const flowType: FlowType =
        kind === "automation_run" ? "automation" : "playbook";
      const detail = await getRun({ userId, flowType, id });
      if (!detail) return { error: "Run not found" };
      return {
        mode: "object",
        kind,
        id,
        summary: `${flowType} run "${detail.run.flowName}" is ${detail.run.status}`,
        state: {
          status: detail.run.status,
          startedAt: detail.run.startedAt,
          completedAt: detail.run.completedAt,
          error: detail.run.error,
          stepsCompleted: detail.run.stepsCompleted,
          stepsFailed: detail.run.stepsFailed,
        },
        why: { activity: detail.activity, outputSummary: detail.outputSummary },
      };
    }

    case "proposal": {
      const [row] = await db
        .select({
          id: proposals.id,
          status: proposals.status,
          proposalType: proposals.proposalType,
          targetType: proposals.targetType,
          targetId: proposals.targetId,
          rejectionReason: proposals.rejectionReason,
          governanceReason: proposals.governanceReason,
          reasonCode: proposals.reasonCode,
          revisionHistory: proposals.revisionHistory,
          correlationId: proposals.correlationId,
          agentUserId: proposals.agentUserId,
          createdAt: proposals.createdAt,
          workspaceId: proposals.workspaceId,
          data: proposals.data,
        })
        .from(proposals)
        .where(
          and(
            eq(proposals.id, id),
            // LENS **or** OWNERSHIP — the same pairing `resolve-object-kind.ts`
            // uses to FIND the row. Without it the two halves disagreed: the
            // resolver identified an outside-lens proposal and this loader then
            // answered "Proposal not found", so the fix upstream just changed
            // which error the user got. Both halves of the id path must reach
            // the rows `mineOutsideLens` advertises.
            or(
              userVisibleWhere(proposals.workspaceId, userId),
              authoredByUser(userId)
            )
          )
        )
        .limit(1)
        .then((found) => leaveUnreadableRequestsUnnamed(found, { userId }));
      if (!row) return { error: "Proposal not found" };
      const revisionCount = Array.isArray(row.revisionHistory)
        ? (row.revisionHistory as ProposalRevision[]).length
        : 0;
      // A `capability.run` proposal stores its executed output in
      // `data.runResult` (approve-executors.ts). Surface a bounded view so
      // diagnose(proposalId) shows the RESULT, not just the proposal state.
      const isPlaybookRun =
        row.targetType === "playbook" && row.proposalType === "run";
      const runResult =
        row.proposalType === CAPABILITY_RUN_PROPOSAL_TYPE || isPlaybookRun
          ? (row.data as Record<string, unknown> | null)?.runResult
          : undefined;
      // An approved playbook run names the sessions it started — each a door.
      const startedSessions = isPlaybookRun
        ? readStartedSessionIds(runResult).map((sessionId) => ({
            sessionId,
            link: openLink(sessionId),
          }))
        : [];
      return {
        mode: "object",
        kind,
        id,
        summary: `${row.proposalType} proposal on ${row.targetType} is ${row.status}`,
        state: {
          status: row.status,
          proposalType: row.proposalType,
          targetType: row.targetType,
          targetId: row.targetId,
          createdAt: row.createdAt,
          workspaceId: row.workspaceId,
        },
        why: {
          rejectionReason: row.rejectionReason,
          governanceReason: row.governanceReason,
          reasonCode: row.reasonCode,
          revisionCount,
          correlationId: row.correlationId,
          agentUserId: row.agentUserId,
          ...(runResult !== undefined
            ? { runResult: boundDiagnoseValue(runResult) }
            : {}),
          ...(startedSessions.length > 0 ? { startedSessions } : {}),
        },
      };
    }

    case "session": {
      const [row] = await db
        .select({
          id: focusSessions.id,
          goal: focusSessions.goal,
          status: focusSessions.status,
          createdAt: focusSessions.createdAt,
          workspaceId: focusSessions.workspaceId,
          projectId: focusSessions.projectId,
          playbookId: focusSessions.playbookId,
          channelId: focusSessions.channelId,
        })
        .from(focusSessions)
        .where(
          and(
            eq(focusSessions.id, id),
            // The ONE session read rule (decision D1). Diagnose is an agent
            // door (MCP / Hub), so no roster branch: owner-only. A colleague's
            // session answers exactly like a nonexistent id — no oracle.
            sessionReadableWhere({ userId })
          )
        )
        .limit(1);
      if (!row) return { error: "Session not found" };
      const ageHours = row.createdAt
        ? (Date.now() - new Date(row.createdAt).getTime()) / (60 * 60 * 1000)
        : null;
      return {
        mode: "object",
        kind,
        id,
        summary:
          `Session "${row.goal}" is ${row.status}` +
          (ageHours !== null ? ` (${Math.round(ageHours)}h old)` : ""),
        state: {
          goal: row.goal,
          status: row.status,
          ageHours,
          workspaceId: row.workspaceId,
          projectId: row.projectId,
          playbookId: row.playbookId,
          channelId: row.channelId,
        },
        why: null,
      };
    }

    case "capability": {
      const [row] = await db
        .select({
          id: capabilities.id,
          name: capabilities.name,
          description: capabilities.description,
          approved: capabilities.approved,
          workspaceId: capabilities.workspaceId,
          metadata: capabilities.metadata,
        })
        .from(capabilities)
        .where(
          and(
            eq(capabilities.id, id),
            userVisibleWhere(capabilities.workspaceId, userId)
          )
        )
        .limit(1);
      if (row) {
        // A real `capabilities` row is a CONTAINER — return its composition
        // (members + health + gaps), the FROZEN shape a parallel frontend
        // consumes. The generic object report is insufficient for a container:
        // "what did this materialize, and is it healthy?" is the actual question.
        return await buildCapabilityComposition({
          userId,
          capability: {
            id: row.id,
            name: row.name,
            description: row.description,
            approved: row.approved,
            metadata: row.metadata as Record<string, unknown> | null,
            workspaceId: row.workspaceId,
          },
        });
      }

      // Not a registered `capabilities` verb — resolveObjectKind also matches a
      // bare `skills`/`tools` row under "capability" (a `capability.run`'s
      // skillId is rarely a `capabilities` row), so explain it from there.
      const [skillRow] = await db
        .select({
          id: skills.id,
          name: skills.name,
          kind: skills.kind,
          approved: skills.approved,
          workspaceId: skills.workspaceId,
        })
        .from(skills)
        .where(
          and(
            eq(skills.id, id),
            visibleSkillsWhere(userId, undefined, { allSpaces: true })
          )
        )
        .limit(1);
      if (skillRow) {
        return {
          mode: "object",
          kind,
          id,
          summary: `Skill "${skillRow.name}" (${skillRow.kind}) is ${skillRow.approved ? "approved" : "awaiting approval"}`,
          state: {
            name: skillRow.name,
            description: null,
            approved: skillRow.approved,
            workspaceId: skillRow.workspaceId,
          },
          why: null,
        };
      }

      const [toolRow] = await db
        .select({
          id: tools.id,
          name: tools.name,
          description: tools.description,
          workspaceId: tools.workspaceId,
        })
        .from(tools)
        .where(
          and(eq(tools.id, id), userVisibleWhere(tools.workspaceId, userId))
        )
        .limit(1);
      if (!toolRow) return { error: "Capability not found" };
      return {
        mode: "object",
        kind,
        id,
        summary: `Tool "${toolRow.name}"`,
        state: {
          name: toolRow.name,
          description: toolRow.description,
          approved: null,
          workspaceId: toolRow.workspaceId,
        },
        why: null,
      };
    }

    case "entity": {
      const [row] = await db
        .select({
          id: entities.id,
          title: entities.title,
          type: entities.type,
          workspaceId: entities.workspaceId,
        })
        .from(entities)
        .where(
          and(
            eq(entities.id, id),
            isNull(entities.deletedAt),
            ownerPrivateVisibleWhere(
              entities.workspaceId,
              entities.userId,
              userId
            )
          )
        )
        .limit(1);
      if (!row) return { error: "Entity not found" };
      return {
        mode: "object",
        kind,
        id,
        summary: `Entity "${row.title ?? row.type}" (${row.type})`,
        state: {
          title: row.title,
          type: row.type,
          workspaceId: row.workspaceId,
        },
        why: await entityWhy(userId, id),
      };
    }

    // `view` and `document` joined `ObjectKind` when `/resolve/:id` stopped
    // keeping its own probe list (they existed only there). They get their own
    // arms rather than falling to the `default` below: a kind the prober can
    // detect but the explainer answers with "No object handler for kind view"
    // is a worse answer than the one it replaced. Floors mirror the probes.
    case "view": {
      const [row] = await db
        .select({
          name: views.name,
          type: views.type,
          workspaceId: views.workspaceId,
        })
        .from(views)
        .where(
          and(
            eq(views.id, id),
            ownerPrivateVisibleWhere(views.workspaceId, views.userId, userId)
          )
        )
        .limit(1);
      if (!row) return { error: "View not found" };
      return {
        mode: "object",
        kind,
        id,
        summary: `View "${row.name}" (${row.type})`,
        state: {
          name: row.name,
          type: row.type,
          workspaceId: row.workspaceId,
        },
        why: null,
      };
    }

    case "document": {
      const [row] = await db
        .select({
          title: documents.title,
          workspaceId: documents.workspaceId,
        })
        .from(documents)
        .where(
          and(
            eq(documents.id, id),
            isNull(documents.deletedAt),
            accessScopeWhere({
              workspaceIdColumn: documents.workspaceId,
              entityIdColumn: documents.id,
              ownerColumn: documents.userId,
              userId,
              // A document follows its entity (pod-shared bodies), the same
              // predicate as the registered `documents` VisibilityRule.
              documentFollowsEntity: true,
            })
          )
        )
        .limit(1);
      if (!row) return { error: "Document not found" };
      return {
        mode: "object",
        kind,
        id,
        summary: `Document "${row.title}"`,
        state: { title: row.title, workspaceId: row.workspaceId },
        why: null,
      };
    }

    // A WORKSPACE — the pod's organising lens. Delegated whole to
    // `./workspace.ts` (entity count, the kinds that actually live here, the
    // pod-scoped share, last activity, empty/duplicate-name flags) rather than
    // inlined, so OBJECT and CLASS mode read the SAME landscape loader and can
    // never report two different pictures of the same workspace.
    case "workspace":
      return diagnoseWorkspaceObject(userId, id, {
        reader: {
          userId,
          agentUserId: reader?.agentUserId ?? null,
          isHubProtocol: true,
        },
        since: parseSince(reader?.since),
      });

    // A completed external-dispatch send — resolved by `resolveObjectKind`'s
    // correlationId fallback (no row of its own; `id` here IS the
    // correlationId). Re-read the SAME audit event to explain it.
    case "external_send": {
      const [row] = await db
        .select({
          type: events.type,
          data: events.data,
          timestamp: events.timestamp,
        })
        .from(events)
        .where(
          and(
            eq(events.correlationId, id),
            eq(events.source, EXTERNAL_DISPATCH_SOURCE),
            eq(events.userId, userId)
          )
        )
        .orderBy(desc(events.timestamp))
        .limit(1);
      if (!row) return { error: "External send not found" };
      const data = (row.data ?? {}) as Record<string, unknown>;
      return {
        mode: "object",
        kind,
        id,
        summary: `${row.type} → ${data.status ?? "unknown"} (${data.target ?? "?"})`,
        state: {
          eventType: row.type,
          status: data.status ?? null,
          target: data.target ?? null,
          timestamp: row.timestamp,
        },
        why: { data: boundDiagnoseValue(data) },
      };
    }

    // The four DEFINITION/container kinds `resolveObjectKind` learned when the
    // public `/open/:id` bounce stopped owning a probe list. Each gets a real
    // (if lean) arm — a kind the prober detects but the explainer answers with
    // "No object handler" is a worse answer than the probe miss it replaced.
    // Floors are the SAME shared predicates the probes use, never a copy.
    case "automation": {
      const [row] = await db
        .select({
          name: automations.name,
          status: automations.status,
          triggerType: automations.triggerType,
          errorMessage: automations.errorMessage,
          lastRunAt: automations.lastRunAt,
          workspaceId: automations.workspaceId,
        })
        .from(automations)
        .where(
          and(
            eq(automations.id, id),
            userVisibleWhere(automations.workspaceId, userId)
          )
        )
        .limit(1);
      if (!row) return { error: "Automation not found" };
      return {
        mode: "object",
        kind,
        id,
        summary: `Automation "${row.name}" (${row.triggerType}) is ${row.status}`,
        state: {
          name: row.name,
          status: row.status,
          triggerType: row.triggerType,
          lastRunAt: row.lastRunAt,
          errorMessage: row.errorMessage,
          workspaceId: row.workspaceId,
        },
        // Its runs carry the "why" — `diagnose({ flowType: "automation",
        // flowId })` reads them; this arm explains the definition only.
        why: null,
      };
    }

    case "playbook": {
      const [row] = await db
        .select({
          name: playbooks.name,
          workspaceId: playbooks.workspaceId,
          goalTemplate: playbooks.goalTemplate,
        })
        .from(playbooks)
        .where(
          and(
            eq(playbooks.id, id),
            scopedDb(AccessContext.from({ userId })).predicate(playbooks)
          )
        )
        .limit(1);
      if (!row) return { error: "Playbook not found" };
      // The SAME detection the run doors refuse on (D3), read-only: a run of
      // this playbook would be blocked while any of these skills is off. A
      // failed read says so — it is never folded into "ready".
      const readiness = await readPlaybookSkillReadiness({
        playbook: { id, goalTemplate: row.goalTemplate },
        userId,
        workspaceId: row.workspaceId,
      }).then(
        (r) => ({ status: "ok" as const, ...r }),
        (err: unknown) => ({
          status: "unavailable" as const,
          error: err instanceof Error ? err.message : String(err),
        })
      );
      const off =
        readiness.status === "ok"
          ? readiness.disabled.flatMap((g) => g.skills.map((s) => s.name))
          : [];
      return {
        mode: "object",
        kind,
        id,
        summary:
          `Playbook "${row.name}"` +
          (off.length > 0
            ? ` cannot run: it uses skills that are not enabled yet (${off.join(", ")})`
            : readiness.status === "unavailable"
              ? " (its skill readiness could not be read)"
              : ""),
        state: { name: row.name, workspaceId: row.workspaceId },
        why: { skillReadiness: readiness },
      };
    }

    case "project": {
      const [row] = await db
        .select({
          name: projects.name,
          status: projects.status,
          workspaceId: projects.workspaceId,
        })
        .from(projects)
        .where(
          and(
            eq(projects.id, id),
            projectVisibleWhere(AccessContext.operator({ userId }))
          )
        )
        .limit(1);
      if (!row) return { error: "Project not found" };
      return {
        mode: "object",
        kind,
        id,
        summary: `Project "${row.name}" is ${row.status}`,
        state: {
          name: row.name,
          status: row.status,
          workspaceId: row.workspaceId,
        },
        why: null,
      };
    }

    case "track": {
      const [row] = await db
        .select({
          name: projectTracks.name,
          status: projectTracks.status,
          verdict: projectTracks.verdict,
          projectId: projectTracks.projectId,
          workspaceId: projects.workspaceId,
        })
        .from(projectTracks)
        .innerJoin(projects, eq(projects.id, projectTracks.projectId))
        .where(
          and(
            eq(projectTracks.id, id),
            projectVisibleWhere(AccessContext.operator({ userId }))
          )
        )
        .limit(1);
      if (!row) return { error: "Goal not found" };
      return {
        mode: "object",
        kind,
        id,
        summary:
          `Goal "${row.name}" is ${row.status}` +
          (row.verdict ? ` (${row.verdict})` : ""),
        state: {
          name: row.name,
          status: row.status,
          verdict: row.verdict,
          projectId: row.projectId,
          workspaceId: row.workspaceId,
        },
        why: null,
      };
    }

    case "channel": {
      const [row] = await db
        .select({
          title: channels.title,
          channelType: channels.channelType,
          workspaceId: channels.workspaceId,
        })
        .from(channels)
        .where(and(eq(channels.id, id), channelVisibilityWhere(userId)))
        .limit(1);
      if (!row) return { error: "Channel not found" };
      return {
        mode: "object",
        kind,
        id,
        summary: `Channel "${row.title ?? "untitled"}" (${row.channelType})`,
        state: {
          title: row.title,
          channelType: row.channelType,
          workspaceId: row.workspaceId,
        },
        why: null,
      };
    }

    // An agent id never reaches this switch: `diagnose` routes a resolved
    // `agent` to `agentScorecard` BEFORE calling `diagnoseObject` (a different
    // report shape). Stated as an arm so the switch is exhaustive below.
    case "agent":
      return {
        error:
          "agent ids are diagnosed by the agent scorecard (diagnose({ agentId }))",
      };

    default: {
      // EXHAUSTIVE: a new `ObjectKind` fails the typecheck here until it gets
      // an explicit arm — never the silent "No object handler" it used to get.
      const unhandled: never = kind;
      return { error: `No object handler for kind ${String(unhandled)}` };
    }
  }
}

/** Rows the proposal class scans for duplicate clusters (not for the count). */
const PROPOSAL_CLASS_SCAN_LIMIT = 1000;

// ── CLASS usage (0364) ───────────────────────────────────────────────────────

/** Calls per key / client / conversation / class / outcome — pod admins only. */
async function diagnoseUsage(
  input: DiagnoseInput
): Promise<ClassReport | { error: string }> {
  try {
    const usage = await readUsageForCaller(input.userId, {
      since: input.since,
      groupBy: input.groupBy,
      apiKeyId: input.apiKeyId,
      client: input.client,
      limit: input.limit,
    });
    const calls = usage.groups.reduce((n, g) => n + g.calls, 0);
    const limited = usage.groups
      .filter((g) => g.outcome === "429")
      .reduce((n, g) => n + g.calls, 0);
    return {
      mode: "class",
      type: "usage",
      summary:
        `${calls} calls since ${usage.since}` +
        (usage.groupBy.includes("outcome")
          ? `, ${limited} refused (429)`
          : "") +
        `, in ${usage.groups.length} groups by ${usage.groupBy.join(", ")}.`,
      detail: usage as unknown as Record<string, unknown>,
    };
  } catch (err) {
    if (
      err instanceof TRPCError &&
      (err.code === "FORBIDDEN" || err.code === "BAD_REQUEST")
    ) {
      return { error: err.message };
    }
    throw err;
  }
}

// ── CLASS dispatch ───────────────────────────────────────────────────────────

async function diagnoseClass(
  userId: string,
  type: DiagnoseClass,
  workspaceId?: string
): Promise<ClassReport | { error: string }> {
  switch (type) {
    // The review queue as a product: backlog + duplicate clusters (real twins:
    // the same change proposed twice, `findProposalTwins`).
    case "proposal": {
      // The key's grant (`grantReadPredicate`, absent for an unfenced caller)
      // narrows every proposal read here: a fenced key counts only the
      // proposals its grant reads.
      const grantWhere = grantReadPredicate(proposals);
      const lensWhere = and(
        userVisibleWhere(proposals.workspaceId, userId),
        eq(proposals.status, ProposalStatus.PENDING),
        workspaceId ? eq(proposals.workspaceId, workspaceId) : undefined,
        grantWhere
      );
      // EXACT count + oldest: the scan below is capped and feeds only the
      // duplicate clusters, so its length is never the number reported.
      const [exactRow] = await db
        .select({
          pending: drizzleSql<number>`count(*)::int`,
          oldest: drizzleSql<Date | null>`min(${proposals.createdAt})`,
        })
        .from(proposals)
        .where(lensWhere);
      // A twin's label is a request's words: a request about a record the
      // reader may not open is named in neutral words (`record-gate.ts`).
      const { leaveUnreadableRequestsUnnamed } =
        await import("../proposals/record-gate.js");
      const rows = await leaveUnreadableRequestsUnnamed(
        await db
          .select({
            id: proposals.id,
            proposalType: proposals.proposalType,
            targetType: proposals.targetType,
            targetId: proposals.targetId,
            dedupHash: proposals.dedupHash,
            data: proposals.data,
            workspaceId: proposals.workspaceId,
          })
          .from(proposals)
          .where(lensWhere)
          .orderBy(desc(proposals.createdAt))
          .limit(PROPOSAL_CLASS_SCAN_LIMIT),
        { userId }
      );
      // Same lens gap the GLOBAL door now names (`services/diagnose/global.ts`,
      // `mineOutsideLens`). `userVisibleWhere` is a WORKSPACE-membership
      // predicate, so a pending row whose `workspaceId` does not resolve to a
      // workspace this user belongs to is dropped — and those are precisely the
      // malformed ones (orphaned workspace ids; one row carries a USER id in
      // the workspace column). Three external test passes reported this door
      // saying 11 while `orient`/`list_proposals` said 14, with no explanation.
      //
      // Adds NO disclosure: it is the AUTHOR floor `orient` already reports to
      // this same user. No membership term — this is not a workspace widening.
      const [mineRow] = await db
        .select({ mine: drizzleSql<number>`count(*)::int` })
        .from(proposals)
        .where(
          and(
            authoredByUser(userId),
            eq(proposals.status, ProposalStatus.PENDING),
            workspaceId ? eq(proposals.workspaceId, workspaceId) : undefined,
            grantWhere
          )
        );
      // Twins, not the review fingerprint's groups: seven runs of one delete
      // verb on seven different notes share a capability target but are seven
      // different proposals (finding 9ae52db7). The agent scorecard's
      // `duplicateRate` counts with the same function.
      const duplicates = findProposalTwins(rows);
      const { summary, detail } = summarizeProposalClass({
        pending: exactRow?.pending ?? 0,
        mine: mineRow?.mine ?? 0,
        oldestCreatedAt: exactRow?.oldest ?? null,
        scanned: rows.length,
        scanLimit: PROPOSAL_CLASS_SCAN_LIMIT,
        duplicateClusters: duplicates,
      });
      return { mode: "class", type, summary, detail };
    }

    // Stuck-session list — running sessions, oldest first.
    case "session": {
      const runs = await listRuns({
        userId,
        flowType: "session",
        status: "running",
        scope: workspaceId ? { workspaceId } : undefined,
        limit: RUNNING_RUNS_LIMIT,
      });
      const capped = runs.length >= RUNNING_RUNS_LIMIT;
      const sessions = runs
        .map((r) => ({
          id: r.id,
          goal: r.flowName,
          ageHours: (Date.now() - r.startedAt.getTime()) / (60 * 60 * 1000),
          workspaceId: r.workspaceId,
        }))
        .sort((a, b) => b.ageHours - a.ageHours);
      return {
        mode: "class",
        type,
        summary:
          sessions.length === 0
            ? "No running sessions."
            : `${cappedCount(sessions.length, capped)} running session(s); oldest ${Math.round(sessions[0]!.ageHours)}h.`,
        detail: { running: sessions, capped },
      };
    }

    // Per-flow run footprint — already computed in-DB.
    case "run": {
      const groups = await listRunGroups({
        userId,
        scope: workspaceId ? { workspaceId } : undefined,
        limit: 100,
      });
      const failing = groups.filter((g) => g.failedCount > 0 || g.hasRunning);
      // Per-automation AI dispatch + child-run failures (the children's own
      // outcomes, not the parent's). A failed read is reported as such —
      // never as an empty list, which would read as "nothing dispatched".
      let automationDispatch: AutomationDispatchFootprint[] | null = null;
      let automationDispatchError: string | undefined;
      try {
        automationDispatch = await automationDispatchFootprints({
          userId,
          workspaceId,
        });
      } catch (err) {
        automationDispatchError =
          err instanceof Error ? err.message : String(err);
      }
      const childFailing = (automationDispatch ?? []).filter(
        (a) => a.childFailed7d > 0
      );
      const dispatchLine =
        automationDispatch === null
          ? " AI dispatch counts could not be read."
          : childFailing.length > 0
            ? ` ${childFailing.length} automation(s) started playbook runs that failed in the last 7 days.`
            : "";
      return {
        mode: "class",
        type,
        summary:
          (groups.length === 0
            ? "No automation or playbook runs."
            : `${groups.length} flow(s); ${failing.length} with failures or in-flight runs.`) +
          dispatchLine,
        detail: {
          groups,
          ...(automationDispatch !== null
            ? { automationDispatch }
            : { automationDispatchError }),
        },
      };
    }

    // Agent roster with a one-line quality summary each.
    case "agent": {
      const roster = await db
        .select({
          id: users.id,
          name: users.name,
          email: users.email,
          agentType: users.agentType,
        })
        .from(users)
        .where(
          and(
            eq(users.userType, "agent"),
            eq(users.createdByUserId, userId),
            // An app's agent is shown as its app (Connected), never here.
            notAnAppAgent(users.id)
          )
        );
      const cards = await Promise.all(
        roster.map(async (a) => {
          const card = await agentScorecard({ userId, agentId: a.id });
          if ("error" in card) {
            return {
              agentId: a.id,
              name: a.name ?? a.email,
              error: card.error,
            };
          }
          return {
            agentId: a.id,
            name: card.agentName,
            agentType: card.agentType,
            total: card.counts.total,
            // The period every number on this row covers, and the sample the
            // duplicate rate was read from — without them a reader cannot tell
            // "0 rejected" over a week from "0 rejected" over the newest page.
            window: card.window,
            duplicateSample: card.duplicateSample,
            // The absolute buckets. They used to be dropped as "recoverable
            // from total x rate", which held only while a 500-row scan capped
            // `total` below the rate's 4-decimal resolution; a 7-day window of
            // a busy agent exceeds 10 000, so round(total x rate) can be off.
            approved: card.counts.approved,
            rejected: card.counts.rejected,
            revised: card.counts.revised,
            // Still OPEN, not yet resolved — the backlog half of the roster's
            // job. Unlike the other buckets this one is not recoverable from a
            // rate (there is no pendingRate), so dropping it made a queue
            // problem invisible on the only surface that ranks agents.
            pending: card.counts.pending,
            approveRate: card.rates.approveRate,
            // A partially-applied proposal is EXCLUDED from `approveRate` (a
            // gutted package is not an endorsement), so without these two the
            // roster shows a high approve rate with no way to see that the
            // reviewer threw work away — the same blindness the scorecard split
            // exists to end, reproduced one layer up at the door.
            partiallyApproved: card.counts.partiallyApproved,
            partialApproveRate: card.rates.partialApproveRate,
            rejectRate: card.rates.rejectRate,
            // A human had to REWRITE the proposal before it resolved — the same
            // class of trust signal as `partialApproveRate` (work the reviewer
            // had to redo), and excluded from `approveRate` for the same reason.
            reviseRate: card.rates.reviseRate,
            duplicateRate: card.rates.duplicateRate,
            // WHY the rejects happened, bucketed. `rejectRate` alone says an
            // agent is failing but never says at what, which is the whole point
            // of ranking a roster.
            rejectionReasons: card.rejectionReasons,
            dailyCap: card.dailyCap.cap,
            atOrOverCap: card.dailyCap.atOrOverCap,
          };
        })
      );
      return {
        mode: "class",
        type,
        summary:
          cards.length === 0
            ? "No agents registered for this owner."
            : // Per-agent cap: each agent gets its OWN budget of simultaneously-
              // PENDING proposals (default AGENT_PENDING_PROPOSAL_CAP,
              // scaled up for a proven agent, or overridden by a governance
              // ceiling) — not a pool shared across the owner's roster.
              `${cards.length} agent(s). Default cap: ${AGENT_PENDING_PROPOSAL_CAP} pending proposals per agent (trusted agents get more — see each agent's dailyCap).`,
        detail: { agents: cards },
      };
    }

    // Capability health table — which installed verbs are turned on. Counted
    // on the verb (`skills.approved`, what the execution gate reads), never
    // the container flag, so this agrees with the global `capabilities`
    // section and the Marketplace's Tools list.
    case "capability": {
      const graph = await readCapabilityVerbGraph(userId, workspaceId ?? null);
      const posture = capabilityVerbPosture({
        containerIds: graph.containers.map((c) => c.id),
        members: graph.members,
        skills: graph.skills,
      });
      const { enabled, awaitingEnable } = capabilityVerbListing(graph);
      // Stale same-named copies outside every pack. A failed read is reported
      // as such — never as "no shadows", which would read as all-clear.
      let shadows: CapabilityShadow[] | null = null;
      let shadowsError: string | undefined;
      try {
        shadows = await findCapabilityShadows(userId);
      } catch (err) {
        shadowsError = err instanceof Error ? err.message : String(err);
      }
      const shadowLine =
        shadows === null
          ? " Stale-copy check could not run."
          : shadows.length > 0
            ? ` ${shadows.length} stale cop${shadows.length === 1 ? "y" : "ies"} outside any pack shadow a pack's parts (${[...new Set(shadows.map((s) => s.name))].join(", ")}) — a verb can resolve to the stale one. A person removes them with capabilities.retireShadows.`
            : "";
      return {
        mode: "class",
        type,
        summary:
          (graph.containers.length === 0
            ? "No capabilities configured."
            : posture.verbsAwaitingEnable > 0
              ? `${posture.verbsAwaitingEnable} verb(s) in ${posture.capabilitiesAwaitingEnable} capability(ies) not turned on — they refuse to run until turned on; ${enabled.length} capability(ies) fully on.`
              : `${posture.installed} capability(ies), all ${posture.verbs} verb(s) turned on.`) +
          shadowLine,
        detail: {
          ...posture,
          enabled,
          awaitingEnable,
          ...(shadows !== null ? { shadows } : { shadowsError }),
        },
      };
    }

    // The workspace LANDSCAPE — the "do I have too many workspaces?" read.
    // `workspaceId` narrows it to one lens, exactly like every other class arm.
    case "workspace":
      return diagnoseWorkspaceClass(userId, workspaceId);

    // Pod health sections (plan 8e355eba W1): pod-wide, pod admins only;
    // `workspaceId` does not narrow them (no metric is per space yet).
    case "work":
    case "reactions":
      return diagnoseHealthSection(userId, type);

    // Entities are diagnosed per-id (OBJECT), not as a health surface.
    case "entity":
      return {
        mode: "class",
        type,
        summary:
          "Entity diagnosis is per-object — pass a specific entity id: diagnose({ id }).",
        detail: {},
      };

    default:
      return { error: `No class handler for type ${type}` };
  }
}

export { diagnoseGlobal, agentScorecard, resolveObjectKind };
