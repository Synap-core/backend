/**
 * The ONE list / create / run door for playbooks, shared by every agent surface.
 *
 * MCP `synap_list_playbooks` / `synap_create_playbook` / `synap_update_playbook`
 * / `synap_start_session` `launch: true` and Hub REST `GET /playbooks`, `POST /playbooks`,
 * `POST /playbooks/:id/run` all call these (Hub `PATCH /playbooks/:id` reaches
 * the same `playbooks.update` through the hub router). The logic that used to live inline in the MCP handler — name
 * resolution on the user floor, the run write-home ladder, the create defaults —
 * exists here once, and each door only renders the outcome in its own shape.
 *
 * Everything still delegates to the regular `playbooksRouter` procedures
 * (`listAllPage`, `create`, `run`), which own visibility, the editor+ floor, the
 * D3 unenabled-skill preflight and `checkPermissionOrPropose`.
 */

import { getDb, entities, focusSessions, eq } from "@synap/database";

import { withReviewUrl } from "./proposal-response.js";
import type { PlaybookStageInput } from "../../schemas/playbook-stage.js";
import type { PlaybookDefinition } from "../../schemas/playbook-definition.js";
import { playbooksRouter } from "../playbooks.js";
import { createHubProtocolCallerContext } from "./utils.js";

/** Who is calling, as the door resolved it from its own verified auth context. */
export interface PlaybookDoorIdentity {
  /** The human owner (the acting identity). */
  userId: string;
  scopes: string[];
  /** The agent principal, when an agent key is calling. */
  agentUserId?: string;
  sessionId?: string;
  keyType?: string | null;
  keyWorkspaceId?: string | null;
}

export type PlaybookStatus = "draft" | "active" | "paused" | "archived";

export type PlaybookDoorOutcome<T> =
  | { kind: "result"; result: T }
  /** The caller's input is unusable (missing field, ambiguous name). */
  | { kind: "invalid"; error: string; candidates?: unknown[] }
  | { kind: "not_found"; error: string }
  /** No workspace resolved for a write — never pick an arbitrary membership. */
  | { kind: "missing_workspace" };

/** The caller context of a door: the verified identity, never the body. */
export function playbookDoorContext(
  identity: PlaybookDoorIdentity,
  workspaceId: string | null
) {
  return createHubProtocolCallerContext(
    identity.userId,
    identity.scopes,
    workspaceId,
    undefined,
    identity.sessionId ?? null,
    identity.agentUserId ?? null,
    identity.keyType ?? null,
    identity.keyWorkspaceId ?? null
  );
}

function callerFor(identity: PlaybookDoorIdentity, workspaceId: string | null) {
  return playbookDoorContext(identity, workspaceId).then((ctx) =>
    playbooksRouter.createCaller(ctx)
  );
}

/**
 * User-floor catalog via `listAllPage` — member workspaces + pod-wide rows.
 * `workspaceId` narrows only (still includes pod-wide NULL rows) and must be the
 * caller's explicit/confined lens, never an advisory focus.
 */
export async function listPlaybooksDoor(
  identity: PlaybookDoorIdentity,
  input: {
    workspaceId?: string | null;
    status?: PlaybookStatus;
    limit?: number;
    cursor?: string;
  }
) {
  const caller = await callerFor(identity, null);
  return caller.listAllPage({
    workspaceId: input.workspaceId ?? null,
    status: input.status,
    limit: input.limit,
    cursor: input.cursor,
  });
}

export async function createPlaybookDoor(
  identity: PlaybookDoorIdentity,
  input: {
    /** Explicit/confined write lens. Never a membership fallback. */
    workspaceId?: string;
    name: unknown;
    goalTemplate: unknown;
    description?: string;
    /** WHY this write, shown to the reviewer of a proposal (governance gate). */
    reasoning?: string;
    stages?: PlaybookStageInput[];
    status?: PlaybookStatus;
    /**
     * The kind this playbook runs ON — a record, `{ profileSlug }` being the
     * key the matcher reads. `playbooks.create` refuses a `profileSlug` that
     * resolves to no profile, so a dangling subject can no longer be stored;
     * the door has to carry the field for that guard to be reachable at all.
     */
    subjectProfile?: Record<string, unknown>;
    /**
     * What the playbook instantiates (`playbooks.create` `scope`, 0240):
     * `session` (default) or `project` — a METHOD a project runs as a TRACK
     * (0272). Without this, no agent door could create the thing a track runs.
     */
    scope?: "session" | "project";
    /**
     * The method's DECLARED params — what makes an agent-authored method
     * self-onboarding: a `required` param left unanswered when a track starts
     * becomes a question owed to the person (`resolveTrackParams` → the owed
     * param slot). Typed from the ONE definition schema and validated for real
     * by `playbooks.create`; before this, no agent door could carry them, so
     * every agent-authored method asked nobody anything.
     */
    params?: PlaybookDefinition["params"];
    /** Binary acceptance criteria (`sessionCriteriaSchema`, validated by `playbooks.create`). */
    criteria?: PlaybookDefinition["criteria"];
    /**
     * The PROCESS contract's playbook-level declarations
     * (`schemas/playbook-process.ts`): what starts a run on the subject kind,
     * and the statuses only a person sets. `playbooks.create` folds both into
     * `subjectProfile` (`foldProcessIntoSubjectProfile`) and compiles the
     * activators into governed rules; this door only carries them.
     */
    activators?: PlaybookDefinition["activators"];
    humanOnlyStatuses?: PlaybookDefinition["humanOnlyStatuses"];
    /** Playbook-level output slots (`playbookExpectedOutputSchema`). */
    expectedOutputs?: PlaybookDefinition["expectedOutputs"];
    /** The rules it follows, by ref (`playbookGuidanceSchema`, validated by `playbooks.create`). */
    guidance?: PlaybookDefinition["guidance"];
    /** Who runs it by default (`playbookRunnerSchema`, validated by `playbooks.create`). */
    runner?: PlaybookDefinition["runner"];
    /** The tools every step needs (`requiresSchema`, validated by `playbooks.create`). */
    requires?: PlaybookDefinition["requires"];
    /** Its declared work type, code or work-folder (validated by `playbooks.create`). */
    work?: PlaybookDefinition["work"];
    /** What a run may use, "only these" (`playbookToolsSchema`, validated by `playbooks.create`). */
    tools?: PlaybookDefinition["tools"];
    /**
     * The phrases that offer it (`metadata.triggers`), validated by
     * `playbooks.create` (`playbookTriggersSchema`).
     */
    triggers?: string[];
  }
): Promise<
  PlaybookDoorOutcome<
    Awaited<
      ReturnType<ReturnType<typeof playbooksRouter.createCaller>["create"]>
    >
  >
> {
  if (typeof input.name !== "string" || input.name.trim() === "") {
    return { kind: "invalid", error: "name is required" };
  }
  if (
    typeof input.goalTemplate !== "string" ||
    input.goalTemplate.trim() === ""
  ) {
    return { kind: "invalid", error: "goalTemplate is required" };
  }
  if (!input.workspaceId) return { kind: "missing_workspace" };

  const caller = await callerFor(identity, input.workspaceId);
  const result = await caller.create({
    name: input.name,
    goalTemplate: input.goalTemplate,
    description: input.description,
    ...(input.reasoning ? { reasoning: input.reasoning } : {}),
    // `playbooks.create` validates these with `playbookStagesSchema` (category
    // required, keys unique); this only types the untyped input.
    stages: input.stages,
    // Default to `active` so a created template is immediately runnable — a
    // draft would be invisible to run.
    status: input.status ?? "active",
    agentUserId: identity.agentUserId,
    ...(input.subjectProfile ? { subjectProfile: input.subjectProfile } : {}),
    ...(input.scope ? { scope: input.scope } : {}),
    ...(input.params !== undefined ? { params: input.params } : {}),
    ...(input.criteria !== undefined ? { criteria: input.criteria } : {}),
    ...(input.activators !== undefined ? { activators: input.activators } : {}),
    ...(input.humanOnlyStatuses !== undefined
      ? { humanOnlyStatuses: input.humanOnlyStatuses }
      : {}),
    ...(input.expectedOutputs !== undefined
      ? { expectedOutputs: input.expectedOutputs }
      : {}),
    ...(input.guidance !== undefined ? { guidance: input.guidance } : {}),
    ...(input.runner !== undefined ? { runner: input.runner } : {}),
    ...(input.requires !== undefined ? { requires: input.requires } : {}),
    ...(input.work !== undefined ? { work: input.work } : {}),
    ...(input.tools !== undefined ? { tools: input.tools } : {}),
    ...(input.triggers !== undefined
      ? { metadata: { triggers: input.triggers } }
      : {}),
  });
  return { kind: "result", result: withReviewUrl(result) };
}

/**
 * Edit an EXISTING playbook's definition — the governed `playbooks.update`,
 * the same procedure Hub REST `PATCH /playbooks/:id` and the browser editor
 * reach. It loads the row by id, gates on the LOADED row's workspace, runs the
 * shared definition check (`assertPlaybookDefinitionWritable`) and then
 * `checkPermissionOrPropose` — `playbook/update` is FLOORED for agents
 * (governance-policy), so an agent's edit is always a proposal a person
 * approves. The patch is validated by `updateInputSchema`; absent keys stay
 * untouched. To amend a still-PENDING playbook proposal instead, revise it
 * (`synap_revise_proposal`), which runs the same check.
 */
export async function updatePlaybookDoor(
  identity: PlaybookDoorIdentity,
  input: {
    playbookId: unknown;
    /** The PATCH: only the definition keys to change. */
    patch: Omit<
      Parameters<ReturnType<typeof playbooksRouter.createCaller>["update"]>[0],
      "id" | "agentUserId"
    >;
  }
): Promise<
  PlaybookDoorOutcome<
    Awaited<
      ReturnType<ReturnType<typeof playbooksRouter.createCaller>["update"]>
    >
  >
> {
  if (typeof input.playbookId !== "string" || !input.playbookId.trim()) {
    return {
      kind: "invalid",
      error: "playbookId is required — discover it via synap_list_playbooks",
    };
  }
  const changed = Object.entries(input.patch).filter(
    ([key, value]) => key !== "reasoning" && value !== undefined
  );
  if (changed.length === 0) {
    return {
      kind: "invalid",
      error:
        "Nothing to change — pass at least one field (name, goalTemplate, params, stages, criteria, …).",
    };
  }
  const caller = await callerFor(identity, null);
  const result = await caller.update({
    ...input.patch,
    id: input.playbookId.trim(),
    ...(identity.agentUserId ? { agentUserId: identity.agentUserId } : {}),
  });
  return { kind: "result", result: withReviewUrl(result) };
}

export async function runPlaybookDoor(
  identity: PlaybookDoorIdentity,
  input: {
    /** Explicit/confined write lens (or an agent's advisory focus on MCP). */
    workspaceId?: string;
    playbookId?: string;
    playbookName?: string;
    subjectId?: string;
    params?: Record<string, unknown>;
    agentIds?: string[];
    reasoning?: string;
    /** File the run into this project / track (validated by `playbooks.run`). */
    projectId?: string;
    trackId?: string;
    /** The stage of that track (0274); absent ⇒ its current stage. */
    trackStage?: string;
    /** Which of that goal's criteria the run works on (`playbooks.run`, checked there). */
    goalCriterionKeys?: string[];
    /**
     * Hand the run to this agent (`RunPlaybookInput.handToAgentId`). Refused
     * by name by `playbooks.run` when nobody could take it; never a fallback.
     */
    handToAgentId?: string;
    /** With `handToAgentId`: the role it wears (`playbooks.run` `role`, checked there). */
    role?: string;
    /**
     * Explicit parent session (overrides the caller's bound session) and, with
     * it, the detour line that makes the parent wait on the run.
     */
    parentSessionId?: string;
    suspendedIntent?: string;
    /** Synap AI for this run (`RunPlaybookInput.runOn`); never with handToAgentId. */
    runOn?: "synap_ai";
    /**
     * Who runs this run, in the playbook runner grammar (`playbooks.run`
     * `runner`, validated there): mapped onto a hand-off or Synap AI.
     */
    runner?: unknown;
    /** Who works each step (`playbooks.run` `stageRunners`, validated there). */
    stageRunners?: unknown;
    /**
     * Remember this run's choice as the person's for the playbook
     * (`playbooks.run` `remember`). Refused for an agent.
     */
    remember?: boolean;
    /**
     * A TRIAL of draft rules (`playbooks.run` `trial`, the rule lab): the
     * drafts render in place, nothing is written. A person's act.
     */
    trial?: { guidanceOverride: Record<string, string> };
    /**
     * Start a second run although one is live on the subject, or with no
     * subject on the same goal criteria (`playbooks.run` `startAnother`); otherwise the live run comes back as `already_running`.
     */
    startAnother?: boolean;
    /**
     * An agent's run stays the person's draft (`playbooks.run` `draft`), even
     * one that would start at once.
     */
    draft?: boolean;
    /** Provenance label of the door (`mcp`, `hub-rest`). */
    source: string;
  }
): Promise<
  PlaybookDoorOutcome<
    Awaited<ReturnType<ReturnType<typeof playbooksRouter.createCaller>["run"]>>
  >
> {
  if (!input.playbookId && !input.playbookName) {
    return {
      kind: "invalid",
      error:
        "templateId (playbookId on the old name synap_run_playbook) or playbookName is required — discover via synap_list_playbooks",
    };
  }

  const {
    resolvePlaybookByIdVisible,
    resolvePlaybookByPublicName,
    resolvePlaybookRunWriteWorkspace,
  } = await import("../../services/playbooks/resolve-playbook-name.js");

  // Resolve the playbook on the user floor (id or unambiguous public name).
  let resolvedPlaybookId: string;
  let playbookWorkspaceId: string | null;
  if (input.playbookId) {
    const byId = await resolvePlaybookByIdVisible({
      userId: identity.userId,
      playbookId: input.playbookId,
      agentUserId: identity.agentUserId,
    });
    if (!byId) {
      return {
        kind: "not_found",
        error: `Playbook ${input.playbookId} not found`,
      };
    }
    resolvedPlaybookId = byId.id;
    playbookWorkspaceId = byId.workspaceId;
  } else {
    // Full user floor (no workspace narrow) so names resolve pod-wide.
    // Multi-match returns candidates with workspaceId — never a silent pick.
    const byName = await resolvePlaybookByPublicName({
      userId: identity.userId,
      name: input.playbookName!,
      agentUserId: identity.agentUserId,
    });
    if (byName.status === "not_found") {
      return {
        kind: "not_found",
        error: `No playbook named "${input.playbookName}" among your visible playbooks`,
      };
    }
    if (byName.status === "ambiguous") {
      return {
        kind: "invalid",
        error: `"${input.playbookName}" matches ${byName.candidates.length} playbooks — pass playbookId or a unique name.`,
        candidates: byName.candidates,
      };
    }
    resolvedPlaybookId = byName.playbook.id;
    playbookWorkspaceId = byName.playbook.workspaceId;
  }

  // Write home ladder: explicit/focus lens → playbook home → subject → ambient
  // session. Never membership[0].
  let subjectWorkspaceId: string | null | undefined;
  let sessionWorkspaceId: string | null | undefined;
  const needsContextHome = !input.workspaceId && !playbookWorkspaceId;
  if (needsContextHome && input.subjectId) {
    const database = await getDb();
    const ent = await database.query.entities.findFirst({
      columns: { workspaceId: true },
      where: eq(entities.id, input.subjectId),
    });
    subjectWorkspaceId = ent?.workspaceId ?? null;
  }
  if (needsContextHome && !subjectWorkspaceId && identity.sessionId) {
    const database = await getDb();
    const sess = await database.query.focusSessions.findFirst({
      columns: { workspaceId: true },
      where: eq(focusSessions.id, identity.sessionId),
    });
    sessionWorkspaceId = sess?.workspaceId ?? null;
  }
  const runWsId = resolvePlaybookRunWriteWorkspace({
    explicitWorkspaceId: input.workspaceId,
    playbookWorkspaceId,
    subjectWorkspaceId,
    sessionWorkspaceId,
  });
  if (!runWsId) return { kind: "missing_workspace" };

  const caller = await callerFor(identity, runWsId);
  // GOVERNED (playbooksRouter.run → D3 preflight, then checkPermissionOrPropose
  // { playbook, run }). An agent launch returns status:"proposed" (no run
  // created), or status:"blocked" + enableProposals when the playbook depends
  // on skills that are not enabled. Never a direct-active bypass.
  const result = await caller.run({
    playbookId: resolvedPlaybookId,
    // EXPLICIT write lens — this door already ran the ladder above (it can see
    // the agent's session home, which the router cannot). Passing the outcome
    // as the router's top rung means the ladder resolves ONCE, here, and the
    // router cannot re-derive a different answer.
    workspaceId: runWsId,
    params: input.params,
    subjectId: input.subjectId,
    agentIds: input.agentIds,
    ...(input.projectId ? { projectId: input.projectId } : {}),
    ...(input.trackId ? { trackId: input.trackId } : {}),
    ...(input.trackId && input.trackStage
      ? { trackStage: input.trackStage }
      : {}),
    ...(input.goalCriterionKeys?.length
      ? { goalCriterionKeys: input.goalCriterionKeys }
      : {}),
    ...(input.handToAgentId ? { handToAgentId: input.handToAgentId } : {}),
    ...(input.role ? { role: input.role } : {}),
    ...(input.runOn ? { runOn: input.runOn } : {}),
    ...(input.runner !== undefined
      ? {
          runner: input.runner as Parameters<
            ReturnType<typeof playbooksRouter.createCaller>["run"]
          >[0]["runner"],
        }
      : {}),
    ...(input.stageRunners !== undefined
      ? {
          stageRunners: input.stageRunners as Parameters<
            ReturnType<typeof playbooksRouter.createCaller>["run"]
          >[0]["stageRunners"],
        }
      : {}),
    ...(input.remember ? { remember: true } : {}),
    ...(input.trial ? { trial: input.trial } : {}),
    ...(input.startAnother ? { startAnother: true } : {}),
    ...(input.draft ? { draft: true } : {}),
    source: input.source,
    reasoning: input.reasoning,
    agentUserId: identity.agentUserId,
    // LINEAGE: the session the caller is working in. The run is spawned FROM
    // it, so the work map and the resume packet can say why the run exists.
    // Absent (no bound session) ⇒ no edge, never a guess.
    ...(input.parentSessionId || identity.sessionId
      ? { parentSessionId: input.parentSessionId ?? identity.sessionId }
      : {}),
    ...(input.suspendedIntent
      ? { suspendedIntent: input.suspendedIntent }
      : {}),
    // HEADLESS DOOR — MCP, Raycast, the Hub REST run endpoint. There is no
    // form to put in front of anybody. An AGENT that launched the run gets the
    // missing param back as a refusal (founder decision E3, 2026-10-27): it was
    // given the job of supplying it, so it never becomes a slot in the
    // person's Needs you (`param-slots.ts`). A person's own headless call still
    // files an OWED SLOT on the run rather than refusing it (or, as before
    // this existed, rendering `""` into the instruction and calling it a
    // success). See `InstantiateInput.onMissingRequired`.
    onMissingRequired: identity.agentUserId ? "refuse" : "owe",
  });
  return { kind: "result", result: withReviewUrl(result) };
}

/**
 * Get a single playbook by ID with full details including stages and declared params.
 * Read-only, uses the same user-floor resolution as the other doors.
 */
export async function getPlaybookDoor(
  identity: PlaybookDoorIdentity,
  playbookId: string
): Promise<
  PlaybookDoorOutcome<
    Awaited<ReturnType<ReturnType<typeof playbooksRouter.createCaller>["get"]>>
  >
> {
  if (!playbookId || playbookId.trim() === "") {
    return {
      kind: "invalid",
      error: "playbookId is required — discover via listPlaybooksDoor",
    };
  }

  const caller = await callerFor(identity, null);
  const result = await caller.get({ id: playbookId.trim() });
  return { kind: "result", result };
}

/**
 * ONE process, whole (`playbooks.process`, the ONE process read): the Hub door
 * of the Process view (Process wave W2). Same floor as `get`: a playbook the
 * caller cannot see THROWS the procedure's NOT_FOUND (there is no other
 * outcome, so it returns the read itself).
 */
export async function getProcessDoor(
  identity: PlaybookDoorIdentity,
  playbookId: string
): Promise<
  Awaited<
    ReturnType<ReturnType<typeof playbooksRouter.createCaller>["process"]>
  >
> {
  const caller = await callerFor(identity, null);
  return caller.process({ playbookId: playbookId.trim() });
}

/**
 * A space's process index (`playbooks.processes`): the cards and the
 * automations outside any process, or every visible one (`workspaceId`
 * omitted; `null` = pod-wide only).
 */
export async function listProcessesDoor(
  identity: PlaybookDoorIdentity,
  input: { workspaceId?: string | null }
): Promise<
  Awaited<
    ReturnType<ReturnType<typeof playbooksRouter.createCaller>["processes"]>
  >
> {
  const caller = await callerFor(identity, null);
  return caller.processes(
    input.workspaceId !== undefined ? { workspaceId: input.workspaceId } : {}
  );
}

/**
 * "Who runs it" for the caller (`playbooks.runChoice`): the Hub door of the
 * read a launch asks before it runs (slice 5a). Same floor as `get`.
 */
export async function getPlaybookRunChoiceDoor(
  identity: PlaybookDoorIdentity,
  playbookId: string
): Promise<
  PlaybookDoorOutcome<
    Awaited<
      ReturnType<ReturnType<typeof playbooksRouter.createCaller>["runChoice"]>
    >
  >
> {
  const caller = await callerFor(identity, null);
  const result = await caller.runChoice({ playbookId: playbookId.trim() });
  return { kind: "result", result };
}
