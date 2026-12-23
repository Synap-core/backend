/**
 * Hub Protocol REST — playbooks (list, create, run, session → playbook
 * promotion, definition update)
 *
 * Thin REST seam over the governed playbook procedures so IS / CLI / Raycast /
 * MCP share ONE governed path. List / create / run go through the shared doors
 * in `../playbook-doors.ts` — the same functions MCP `synap_list_playbooks` /
 * `synap_create_playbook` / `synap_start_session` (`launch: true`) call. Every write is gated by
 * `checkPermissionOrPropose` inside the regular procedure — agent callers get
 * `status: 'proposed'`, operators get the executed result.
 */

import { trialRunInputSchema } from "../../../services/playbooks/trial-run.js";
import { z } from "@hono/zod-openapi";
import {
  playbookRunnerSchema,
  stageRunnerSchema,
} from "../../../schemas/playbook-runner.js";
import type { Context } from "hono";

import type { PlaybookStageInput } from "../../../schemas/playbook-stage.js";
import {
  playbookDefinitionSchema,
  type playbookExpectedOutputSchema,
} from "../../../schemas/playbook-definition.js";
import {
  createPlaybookDoor,
  getPlaybookDoor,
  getPlaybookRunChoiceDoor,
  getProcessDoor,
  listPlaybooksDoor,
  listProcessesDoor,
  playbookDoorContext,
  runPlaybookDoor,
  type PlaybookDoorIdentity,
  type PlaybookDoorOutcome,
} from "../playbook-doors.js";
import { ErrorSchema } from "./_codecs/_openapi.js";
import { registerOpenApi } from "./_codecs/_register.js";
import {
  confineWorkspaceOrForbidden,
  errCode,
  getCaller,
  hasScope,
  httpStatusForTrpcError,
  isUuid,
  logger,
  resolveActorId,
  type HubHono,
  type HubVariables,
  readJsonBody,
  requireUuidParam,
} from "./_shared.js";
import { goalCriterionKeysSchema } from "../../../schemas/session-criteria.js";
import { jsonGoverned } from "../proposal-response.js";
import { setPlaybookRunChoiceGoverned } from "../../../services/playbooks/set-run-choice.js";

type HubContext = Context<{ Variables: HubVariables }>;

const PlaybookStatusSchema = z.enum(["draft", "active", "paused", "archived"]);

/**
 * The process read on the wire (`@synap-core/types/processes`, the contract
 * every door returns). The OpenAPI shape names the top-level blocks; each
 * block's full shape is the TS contract.
 */
const ProcessReadSchema = z
  .object({
    playbook: z.object({ id: z.string(), name: z.string() }).passthrough(),
    when: z.object({}).passthrough(),
    steps: z.array(z.object({}).passthrough()),
    checks: z.object({}).passthrough(),
    moves: z.object({}).passthrough().nullable(),
    needs: z.array(z.object({}).passthrough()),
    skills: z.array(z.object({}).passthrough()),
    runs: z.object({}).passthrough(),
    health: z.object({ state: z.string() }).passthrough(),
    unavailable: z.array(z.string()),
  })
  .passthrough();

const ProcessSummarySchema = z
  .object({
    id: z.string(),
    name: z.string(),
    health: z.object({ state: z.string() }).passthrough(),
    counts: z.object({}).passthrough(),
    needs: z.array(z.object({}).passthrough()),
    unavailable: z.array(z.string()),
  })
  .passthrough();

const ListProcessesQuerySchema = z.object({
  workspaceId: z.string().uuid().optional(),
});

const ListPlaybooksQuerySchema = z.object({
  workspaceId: z
    .string()
    .uuid()
    .optional()
    .describe("Narrows to this workspace (pod-wide playbooks still included)."),
  status: PlaybookStatusSchema.optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
  cursor: z.string().min(1).optional(),
  detail: z
    .enum(["full", "lean"])
    .optional()
    .describe(
      "full (default) = whole rows. lean = each row without `goalTemplate`, `metadata`, `criteria` and `expectedOutputs`, its stages as an outline (`key`, `name`, `subjectStatus`, `gate`): what a picker or a progress line draws. Read one playbook whole with GET /playbooks/{id}."
    ),
});

/**
 * Left off a lean `GET /playbooks` row: the bodies a run reads from the one
 * playbook (`GET /playbooks/{id}`), never from a list.
 */
export const PLAYBOOK_LEAN_LEFT_OFF = [
  "goalTemplate",
  "metadata",
  "criteria",
  "expectedOutputs",
] as const;

/** What a lean row keeps of each stage: its outline, never its goal or checks. */
export const PLAYBOOK_LEAN_STAGE_KEYS = [
  "key",
  "name",
  "subjectStatus",
  "gate",
] as const;

/** One `GET /playbooks` row as `detail=lean` sends it. Pure. */
export function toLeanPlaybookRow(
  row: Readonly<Record<string, unknown>>
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(row)) {
    if ((PLAYBOOK_LEAN_LEFT_OFF as readonly string[]).includes(key)) continue;
    out[key] = value;
  }
  if (Array.isArray(row.stages)) {
    out.stages = row.stages.map((stage) => {
      if (!stage || typeof stage !== "object") return stage;
      const kept: Record<string, unknown> = {};
      for (const key of PLAYBOOK_LEAN_STAGE_KEYS) {
        if (key in stage) kept[key] = (stage as Record<string, unknown>)[key];
      }
      return kept;
    });
  }
  return out;
}

/**
 * POST /playbooks body — DERIVED from the ONE playbook definition schema
 * (`schemas/playbook-definition.ts`), never re-declared: a hand-written copy
 * here carried `scope` + `stages` but silently stripped `params` and
 * `criteria`, so an agent-authored METHOD could declare no onboarding at all.
 * Only the door's own fields (write home, attribution) are
 * added; `.describe()` decorates the picked definition fields for OpenAPI.
 */
export const CreatePlaybookBodySchema = playbookDefinitionSchema
  .pick({
    name: true,
    goalTemplate: true,
    description: true,
    stages: true,
    status: true,
    subjectProfile: true,
    scope: true,
    params: true,
    criteria: true,
    runner: true,
    requires: true,
    work: true,
    tools: true,
  })
  .extend({
    workspaceId: z.string().uuid().describe("The playbook's home workspace."),
    goalTemplate: playbookDefinitionSchema.shape.goalTemplate.describe(
      "May reference a declared param as {name}; an undeclared name, or {{name}}, is refused."
    ),
    status: playbookDefinitionSchema.shape.status.describe(
      "Defaults to active."
    ),
    subjectProfile: playbookDefinitionSchema.shape.subjectProfile.describe(
      "The kind this playbook runs ON, e.g. { profileSlug: 'crm-lead' }. A profileSlug that resolves to no profile is refused."
    ),
    scope: playbookDefinitionSchema.shape.scope.describe(
      "session (default) = a template for one focus session; project = a METHOD a project runs as a track."
    ),
    params: playbookDefinitionSchema.shape.params.describe(
      "Declared params [{ name, label?, type: text|number|entity|choice|boolean, options?, default?, required? }]. Makes a method self-onboarding: a required param left unanswered when a track starts becomes a question owed to the person."
    ),
    criteria: playbookDefinitionSchema.shape.criteria.describe(
      "Binary acceptance criteria [{ key, statement, required?, check: { kind, ... }, stageKey? }] every instantiated session is graded against."
    ),
    agentUserId: z.string().optional(),
  });

const RunPlaybookBodySchema = z.object({
  workspaceId: z
    .string()
    .uuid()
    .optional()
    .describe(
      "Write home for the run. Omit to use the playbook's own workspace (then the subject's)."
    ),
  subjectId: z.string().uuid().optional(),
  params: z.record(z.string(), z.unknown()).optional(),
  agentIds: z.array(z.string()).optional(),
  reasoning: z.string().optional(),
  agentUserId: z.string().optional(),
  projectId: z
    .string()
    .uuid()
    .optional()
    .describe("File the run into this project (must be visible to you)."),
  trackId: z
    .string()
    .uuid()
    .optional()
    .describe(
      "File the run inside this track (a method running in a project). Implies its project."
    ),
  trackStage: z
    .string()
    .min(1)
    .max(120)
    .optional()
    .describe(
      "The stage of that track the run is filed at. Omit for its current stage. Needs trackId."
    ),
  goalCriterionKeys: goalCriterionKeysSchema
    .optional()
    .describe(
      "Keys of that goal's criteria the run works on: copied onto its session, never required there, so a pass counts for the goal (a claim its judge decides, unless someone else's measured check passed the goal's own). Needs trackId; an unknown key is refused with the valid ones."
    ),
  handToAgentId: z
    .string()
    .uuid()
    .optional()
    .describe(
      "Hand the run to this agent (an agent user id, as synap_list_agents returns it): it does the work and the playbook's own executor is not started. An unknown, paused or foreign agent is refused by name."
    ),
  role: z
    .string()
    .min(1)
    .max(200)
    .optional()
    .describe(
      "With handToAgentId: the role (a personality slug you can wear, GET /personalities) the agent wears for this run. Unknown: refused (UNKNOWN_ROLE)."
    ),
  runOn: z
    .enum(["synap_ai"])
    .optional()
    .describe(
      "Run it on Synap AI this time, whatever was remembered. Never with handToAgentId; refused on a playbook that runs only on agents."
    ),
  runner: playbookRunnerSchema
    .optional()
    .describe(
      "Who runs THIS run, in the playbook runner grammar: 'synap_ai', {synapAi:{persona}}, {agentId}, {role, computer?}, {engine, computer?}, or an ordered list of fallbacks. A role, engine or list is resolved now (only an agent that is yours, awake and allowed takes it); nobody it names can take it → refused. Never with handToAgentId or runOn. It comes before the playbook's own runner and your remembered choice."
    ),
  stageRunners: z
    .record(z.string().trim().min(1).max(120), stageRunnerSchema)
    .optional()
    .describe(
      "Who works each step of THIS run, by stage key: 'self', 'synap_ai', {synapAi:{persona}}, {agentId}, {role, computer?}, {engine, computer?}, or an ordered list. Kept on the run; when a step is entered it comes before the step's own runner."
    ),
  remember: z
    .boolean()
    .optional()
    .describe(
      "Remember this run's choice (runOn or handToAgentId) as yours for this playbook, so the next launch does not ask (GET /playbooks/{id}/run-choice). A person's act: refused for an agent."
    ),
  trial: trialRunInputSchema
    .optional()
    .describe(
      "Try draft rules without making them current: { guidanceOverride: { <current version id>: <draft id> } }. The drafts render in place of those versions, the run is on Synap AI, and every write, send and save in it is refused. The drafted text is the agent's last reply: GET /runs/{runId}?flowType=playbook, playbookDetail.trial.draftedText. A person's act: refused for an agent, with remember or with handToAgentId."
    ),
  startAnother: z
    .boolean()
    .optional()
    .describe(
      "Start a second run even though one of this playbook is live on the subject, or with no subject on the same goal criteria. Without it, a live run (or an agent's draft of it waiting for you) comes back as status already_running with its session, and nothing starts."
    ),
});

// PlaybookRunChoice (@synap-core/types/agents), spelled out so the generated
// client types it (run choice v3; lane C's run button draws it).
const RunChoiceSchema = z.discriminatedUnion("executor", [
  z.object({ executor: z.literal("is-agent") }),
  z.object({
    executor: z.literal("external-agent"),
    agentUserId: z.string().uuid(),
  }),
]);
const AgentWakeSchema = z.object({
  state: z.enum(["awake", "can_wake", "cant_wake"]),
  how: z.enum(["built_in", "binding", "runner"]).nullable(),
  why: z.string().nullable(),
});
const RunChoiceResultSchema = z
  .object({
    playbookId: z.string().uuid(),
    stored: RunChoiceSchema.nullable(),
    ask: z
      .boolean()
      .describe(
        "Ask before a launch the person starts: nothing is stored and something can run it (even one option). Headless runs never ask."
      ),
    synapAiAllowed: z.boolean(),
    options: z
      .array(
        z.object({
          choice: RunChoiceSchema,
          name: z.string().nullable(),
          label: z
            .string()
            .describe(
              'What to show: "Synap AI · using Anthropic (your key)", "Claude Code · MacBook".'
            ),
          wake: AgentWakeSchema.nullable(),
          wakeLabel: z.string().nullable(),
          recommended: z.boolean(),
          provider: z
            .object({
              providerId: z.string().nullable(),
              name: z.string(),
              key: z.enum(["person", "space", "pod", "synap"]),
            })
            .nullable()
            .describe(
              "Only on Synap AI: the pod's AI provider it runs on now (one global choice); providerId null = Synap credits."
            ),
        })
      )
      .describe(
        "Synap AI first when the playbook allows it, then only your agents that are awake or can wake."
      ),
    hidden: z
      .array(
        z.object({
          why: z.string(),
          label: z.string(),
          count: z.number().int(),
          names: z.array(z.string()),
          agentUserIds: z.array(z.string().uuid()),
        })
      )
      .describe("Your agents that cannot run it now, grouped by reason."),
    hiddenLabel: z.string().nullable(),
    next: z
      .record(z.string(), z.unknown())
      .describe("RunOn: what the next run would do, by the rule the run uses."),
  })
  .passthrough();

const SetRunChoiceBodySchema = z.object({
  choice: RunChoiceSchema,
  reasoning: z
    .string()
    .max(2000)
    .optional()
    .describe(
      "Why an agent or app asks for this choice (shown on its proposal)."
    ),
});

const SetRunChoiceResultSchema = z.object({
  status: z.enum(["applied", "proposed"]),
  proposalId: z.string().nullable(),
  message: z.string().nullable(),
  runChoice: RunChoiceResultSchema.nullable(),
});

const PlaybookResultSchema = z.record(z.string(), z.unknown());

function zodError(error: z.ZodError): string {
  return error.issues
    .map((i) => `${i.path.join(".") || "body"}: ${i.message}`)
    .join("; ");
}

/** The acting identity, from the verified auth context — never the body. */
function doorIdentity(
  c: HubContext,
  agentUserId: string | undefined
): PlaybookDoorIdentity {
  return {
    userId: c.get("userId"),
    scopes: c.get("scopes"),
    agentUserId,
    sessionId: c.get("sessionId"),
    keyType: c.get("keyType"),
    keyWorkspaceId: c.get("keyWorkspaceId"),
  };
}

/**
 * The agent principal for a write: the body may name one, but only an agent the
 * authenticated user can act as (`resolveActorId`). Falls back to the agent key
 * the auth middleware resolved.
 */
async function resolveWriteAgent(
  c: HubContext,
  bodyAgentUserId: string | undefined
): Promise<{ ok: true; agentUserId?: string } | { ok: false; error: string }> {
  const agentUserId = bodyAgentUserId ?? c.get("agentUserId");
  const resolved = await resolveActorId(agentUserId, c.get("userId"));
  if ("error" in resolved) return { ok: false, error: resolved.error };
  return { ok: true, agentUserId };
}

/** REST rendering of a shared playbook-door outcome. */
function renderOutcome<T>(c: HubContext, outcome: PlaybookDoorOutcome<T>) {
  switch (outcome.kind) {
    // The 202-on-proposed rule lives in `jsonGoverned`, not here — this door
    // had the only correct copy of it, and a second copy is how the doors
    // diverged in the first place.
    case "result":
      return jsonGoverned(c, outcome.result);
    case "invalid":
      return c.json(
        {
          error: outcome.error,
          ...(outcome.candidates ? { candidates: outcome.candidates } : {}),
        },
        400
      );
    case "not_found":
      return c.json({ error: outcome.error }, 404);
    case "missing_workspace":
      return c.json(
        {
          error:
            "No workspace resolved for this write — pass workspaceId. A pod-wide playbook has no home of its own.",
        },
        400
      );
  }
}

function errorResponse(c: HubContext, err: unknown, label: string) {
  // A human run of a playbook whose skills are not enabled — the message names
  // them and the Settings pointer; it is a precondition, not a server fault.
  if (errCode(err) === "PRECONDITION_FAILED") {
    return c.json(
      { error: err instanceof Error ? err.message : "Precondition failed" },
      412
    );
  }
  const status = httpStatusForTrpcError(err);
  if (status === 500) logger.error({ err }, label);
  return c.json(
    { error: err instanceof Error ? err.message : "Unknown error" },
    status
  );
}

export function registerPlaybooksRoutes(app: HubHono): void {
  // ── OpenAPI metadata ─────────────────────────────────────────────────────
  registerOpenApi(app, {
    method: "get",
    path: "/playbooks",
    tags: ["Playbooks"],
    summary: "List playbooks",
    description:
      "Playbooks visible to the caller across the pod — every member workspace plus pod-wide templates. Cursor-paginated. Same door as MCP synap_list_playbooks.",
    request: { query: ListPlaybooksQuerySchema },
    responses: {
      200: {
        description: "{ playbooks, nextCursor }",
        schema: z.object({
          playbooks: z.array(PlaybookResultSchema),
          nextCursor: z.string().nullable(),
        }),
      },
      400: { description: "Bad request", schema: ErrorSchema },
      403: { description: "Forbidden", schema: ErrorSchema },
      500: { description: "Internal error", schema: ErrorSchema },
    },
  });

  registerOpenApi(app, {
    method: "post",
    path: "/playbooks",
    tags: ["Playbooks"],
    summary: "Create a playbook",
    description:
      "Creates a reusable playbook (staged process template). Governed: an agent caller gets 202 `status: 'proposed'` with a `reviewUrl` — that is success, not an error. Same door as MCP synap_create_playbook.",
    request: { body: CreatePlaybookBodySchema },
    responses: {
      200: {
        description: "Created (or existing by name)",
        schema: PlaybookResultSchema,
      },
      202: { description: "Proposed for review", schema: PlaybookResultSchema },
      400: { description: "Bad request", schema: ErrorSchema },
      403: { description: "Forbidden", schema: ErrorSchema },
      500: { description: "Internal error", schema: ErrorSchema },
    },
  });

  registerOpenApi(app, {
    method: "get",
    path: "/playbooks/{id}/run-choice",
    tags: ["Playbooks"],
    summary: "Who runs a playbook for you",
    description:
      "Your remembered choice for this playbook (Synap AI or one of your agents), whether a launch should ask first (`ask`: whenever nothing is stored), the answers to offer (Synap AI first when the playbook allows it, labelled with the AI provider it uses now, then only your agents that are awake or can wake), the agents that cannot run it now grouped by reason (`hidden`), and what the next run would do (`next`), by the same rule the run uses. Answer an ask with POST /playbooks/{id}/run `runOn` or `handToAgentId` plus `remember: true`, or save it alone with PUT /playbooks/{id}/run-choice.",
    request: { params: z.object({ id: z.string().uuid() }) },
    responses: {
      200: { description: "Who runs it", schema: RunChoiceResultSchema },
      403: { description: "Forbidden", schema: ErrorSchema },
      404: { description: "Playbook not found", schema: ErrorSchema },
      500: { description: "Internal error", schema: ErrorSchema },
    },
  });

  registerOpenApi(app, {
    method: "put",
    path: "/playbooks/{id}/run-choice",
    tags: ["Playbooks"],
    summary: "Remember who runs a playbook for you",
    description:
      "Saves your choice for this playbook: Synap AI (`{executor: 'is-agent'}`) or one of your agents (`{executor: 'external-agent', agentUserId}`). A person's key applies it (200, `status: 'applied'`, with the new read). An agent or third-party app key files a proposal the person approves once (202, `status: 'proposed'`).",
    request: {
      params: z.object({ id: z.string().uuid() }),
      body: SetRunChoiceBodySchema,
    },
    responses: {
      200: { description: "Saved", schema: SetRunChoiceResultSchema },
      202: {
        description: "Proposed for the person's approval",
        schema: SetRunChoiceResultSchema,
      },
      400: { description: "Invalid choice", schema: ErrorSchema },
      403: { description: "Forbidden", schema: ErrorSchema },
      404: { description: "Playbook not found", schema: ErrorSchema },
      500: { description: "Internal error", schema: ErrorSchema },
    },
  });

  registerOpenApi(app, {
    method: "post",
    path: "/playbooks/{id}/run",
    tags: ["Playbooks"],
    summary: "Run a playbook",
    description:
      "Launches a playbook via its executor. Governed: an agent launch gets 202 `status: 'proposed'`. A playbook that depends on skills not enabled yet returns `status: 'blocked'` with `unenabledSkills` and `enableProposals` — nothing ran. While you already have a live run of the playbook on `subjectId`, or with no subject on the goal criteria `goalCriterionKeys` names (or an agent's draft of it waiting for you), it returns `status: 'already_running'` with that run's `session`, its `run` (null for a draft) and a `reason` (`live_run` | `draft_awaiting_acceptance`) — nothing started; pass `startAnother: true` to start a second run. Same door as MCP synap_start_session with launch: true.",
    request: {
      params: z.object({ id: z.string().uuid() }),
      body: RunPlaybookBodySchema,
    },
    responses: {
      200: { description: "Running, or blocked", schema: PlaybookResultSchema },
      202: { description: "Proposed for review", schema: PlaybookResultSchema },
      400: { description: "Bad request", schema: ErrorSchema },
      403: { description: "Forbidden", schema: ErrorSchema },
      404: { description: "Playbook not found", schema: ErrorSchema },
      412: {
        description: "Skills not enabled (human caller)",
        schema: ErrorSchema,
      },
      500: { description: "Internal error", schema: ErrorSchema },
    },
  });

  registerOpenApi(app, {
    method: "get",
    path: "/playbooks/{id}/process",
    tags: ["Playbooks"],
    summary: "One process, whole",
    description:
      "The playbook seen as a Process: its definition and version, what starts it (its automations, from the one playbook → automation link, and its enabled workers), its steps, checks (criteria and gates), what it moves (the subject kind's lifecycle and the step owning each state), its needs (its `tools` and `requires` entries, each `filled`, `empty` or `unknown` against the space's tools), its skills, its runs (counts and recent sessions) and its health. A part the pod could not read is named in `unavailable`; its fields read null or `unknown`, never empty. Same read as tRPC playbooks.process and MCP synap_list_playbooks({playbookId}) → `process`.",
    request: { params: z.object({ id: z.string().uuid() }) },
    responses: {
      200: { description: "The process", schema: ProcessReadSchema },
      403: { description: "Forbidden", schema: ErrorSchema },
      404: { description: "Playbook not found", schema: ErrorSchema },
      500: { description: "Internal error", schema: ErrorSchema },
    },
  });

  registerOpenApi(app, {
    method: "get",
    path: "/processes",
    tags: ["Playbooks"],
    summary: "List processes",
    description:
      "A space's processes as cards (health, run counts, step and automation counts, needs), or every visible one when no space is named, plus the automations outside any process the caller can see. Archived playbooks are left out. Same read as tRPC playbooks.processes.",
    request: { query: ListProcessesQuerySchema },
    responses: {
      200: {
        description:
          "{ processes, automationsOutsideProcess, unavailable }: `automationsOutsideProcess` is null when that read failed (then `unavailable` names `when`); an empty list means there are none.",
        schema: z.object({
          processes: z.array(ProcessSummarySchema),
          automationsOutsideProcess: z
            .array(
              z.object({
                id: z.string(),
                name: z.string(),
                triggerType: z.string(),
                status: z.string(),
                workspaceId: z.string().nullable(),
              })
            )
            .nullable(),
          unavailable: z.array(z.string()),
        }),
      },
      400: { description: "Bad request", schema: ErrorSchema },
      403: { description: "Forbidden", schema: ErrorSchema },
      500: { description: "Internal error", schema: ErrorSchema },
    },
  });

  /**
   * GET /playbooks/:id/process — one process, whole (`playbooks.process`, the
   * ONE process read). Before `/playbooks/:id`.
   */
  app.get("/playbooks/:id/process", async (c) => {
    if (!hasScope(c.get("scopes") as string[], "hub-protocol.read")) {
      return c.json(
        { error: "Missing scope: hub-protocol.read required" },
        403
      );
    }
    const id = requireUuidParam(c, "id");
    if (id instanceof Response) return id;
    try {
      return c.json(
        await getProcessDoor(doorIdentity(c, c.get("agentUserId")), id)
      );
    } catch (err) {
      return errorResponse(c, err, "playbooks.process failed");
    }
  });

  /**
   * GET /processes?workspaceId= — a space's process index
   * (`playbooks.processes`): `{ processes, automationsOutsideProcess,
   * unavailable }`.
   */
  app.get("/processes", async (c) => {
    if (!hasScope(c.get("scopes") as string[], "hub-protocol.read")) {
      return c.json(
        { error: "Missing scope: hub-protocol.read required" },
        403
      );
    }
    const parsed = ListProcessesQuerySchema.safeParse(c.req.query());
    if (!parsed.success) return c.json({ error: zodError(parsed.error) }, 400);
    const confined = confineWorkspaceOrForbidden(c, parsed.data.workspaceId);
    if (!confined.ok) return c.json({ error: confined.error }, 403);
    try {
      const index = await listProcessesDoor(
        doorIdentity(c, c.get("agentUserId")),
        confined.workspaceId ? { workspaceId: confined.workspaceId } : {}
      );
      return c.json(index);
    } catch (err) {
      return errorResponse(c, err, "playbooks.processes failed");
    }
  });

  /**
   * GET /playbooks/:id/run-choice — who runs it for the caller: their
   * remembered choice, whether to ask first, the answers to offer and what the
   * next run would do (`playbooks.runChoice`). Before `/playbooks/:id`.
   */
  app.get("/playbooks/:id/run-choice", async (c) => {
    if (!hasScope(c.get("scopes") as string[], "hub-protocol.read")) {
      return c.json(
        { error: "Missing scope: hub-protocol.read required" },
        403
      );
    }
    const id = requireUuidParam(c, "id");
    if (id instanceof Response) return id;
    try {
      const outcome = await getPlaybookRunChoiceDoor(
        doorIdentity(c, c.get("agentUserId")),
        id
      );
      if (outcome.kind !== "result") {
        return c.json(
          { error: "error" in outcome ? outcome.error : "Not found" },
          404
        );
      }
      return c.json(outcome.result);
    } catch (err) {
      return errorResponse(c, err, "playbooks.runChoice failed");
    }
  });

  /**
   * PUT /playbooks/:id/run-choice — remember who runs it for the caller
   * (`setPlaybookRunChoiceGoverned`, the one write tRPC `setRunChoice` uses):
   * a person's choice applies; an agent's or app's is a proposal (D7).
   */
  app.put("/playbooks/:id/run-choice", async (c) => {
    if (!hasScope(c.get("scopes") as string[], "hub-protocol.write")) {
      return c.json({ error: "Missing scope: hub-protocol.write" }, 403);
    }
    const id = requireUuidParam(c, "id");
    if (id instanceof Response) return id;
    const jsonRead = await readJsonBody(c);
    if (!jsonRead.ok) return jsonRead.res;
    const parsed = SetRunChoiceBodySchema.safeParse(jsonRead.body);
    if (!parsed.success) return c.json({ error: zodError(parsed.error) }, 400);
    try {
      const ctx = await playbookDoorContext(
        doorIdentity(c, c.get("agentUserId")),
        null
      );
      const result = await setPlaybookRunChoiceGoverned(ctx, {
        playbookId: id,
        choice: parsed.data.choice,
        reasoning: parsed.data.reasoning,
      });
      return jsonGoverned(c, result);
    } catch (err) {
      return errorResponse(c, err, "playbooks.setRunChoice failed");
    }
  });

  /**
   * GET /playbooks/:id
   */
  app.get("/playbooks/:id", async (c) => {
    if (!hasScope(c.get("scopes") as string[], "hub-protocol.read")) {
      return c.json(
        { error: "Missing scope: hub-protocol.read required" },
        403
      );
    }
    const id = requireUuidParam(c, "id");
    if (id instanceof Response) return id;
    try {
      const outcome = await getPlaybookDoor(
        doorIdentity(c, c.get("agentUserId")),
        id
      );
      if (outcome.kind === "not_found") {
        return c.json({ error: outcome.error }, 404);
      }
      if (outcome.kind === "invalid") {
        return c.json({ error: outcome.error }, 400);
      }
      if (outcome.kind === "missing_workspace") {
        return c.json({ error: "No workspace resolved for this read" }, 403);
      }
      return c.json(outcome.result);
    } catch (err) {
      return errorResponse(c, err, "playbooks.get failed");
    }
  });

  /**
   * GET /playbooks?workspaceId=&status=&limit=&cursor=
   */
  app.get("/playbooks", async (c) => {
    if (!hasScope(c.get("scopes") as string[], "hub-protocol.read")) {
      return c.json(
        { error: "Missing scope: hub-protocol.read required" },
        403
      );
    }
    const parsed = ListPlaybooksQuerySchema.safeParse(c.req.query());
    if (!parsed.success) return c.json({ error: zodError(parsed.error) }, 400);
    const confined = confineWorkspaceOrForbidden(c, parsed.data.workspaceId);
    if (!confined.ok) return c.json({ error: confined.error }, 403);
    try {
      const result = await listPlaybooksDoor(
        doorIdentity(c, c.get("agentUserId")),
        {
          workspaceId: confined.workspaceId ?? null,
          status: parsed.data.status,
          limit: parsed.data.limit,
          cursor: parsed.data.cursor,
        }
      );
      if (parsed.data.detail === "lean") {
        return c.json({
          ...result,
          playbooks: result.playbooks.map((p) =>
            toLeanPlaybookRow(p as unknown as Record<string, unknown>)
          ),
        });
      }
      return c.json(result);
    } catch (err) {
      return errorResponse(c, err, "playbooks.list failed");
    }
  });

  /**
   * POST /playbooks
   * Body: { workspaceId, name, goalTemplate, description?, stages?, status?,
   *         subjectProfile?, scope?, params?, criteria?,
   *         agentUserId? }
   */
  app.post("/playbooks", async (c) => {
    if (!hasScope(c.get("scopes") as string[], "hub-protocol.write")) {
      return c.json({ error: "Missing scope: hub-protocol.write" }, 403);
    }
    const parsed = CreatePlaybookBodySchema.safeParse(
      await c.req.json().catch(() => null)
    );
    if (!parsed.success) return c.json({ error: zodError(parsed.error) }, 400);
    const body = parsed.data;
    const confined = confineWorkspaceOrForbidden(c, body.workspaceId);
    if (!confined.ok) return c.json({ error: confined.error }, 403);
    const agent = await resolveWriteAgent(c, body.agentUserId);
    if (!agent.ok) return c.json({ error: agent.error }, 400);
    try {
      const outcome = await createPlaybookDoor(
        doorIdentity(c, agent.agentUserId),
        {
          workspaceId: confined.workspaceId ?? undefined,
          name: body.name,
          goalTemplate: body.goalTemplate,
          description: body.description,
          // Validated for real by `playbooks.create`'s `playbookStagesSchema`.
          stages: body.stages as PlaybookStageInput[] | undefined,
          status: body.status,
          ...(body.subjectProfile
            ? { subjectProfile: body.subjectProfile }
            : {}),
          ...(body.scope ? { scope: body.scope } : {}),
          ...(body.params ? { params: body.params } : {}),
          ...(body.criteria ? { criteria: body.criteria } : {}),
          ...(body.runner !== undefined ? { runner: body.runner } : {}),
          ...(body.requires ? { requires: body.requires } : {}),
          ...(body.work !== undefined ? { work: body.work } : {}),
          ...(body.tools !== undefined ? { tools: body.tools } : {}),
        }
      );
      return renderOutcome(c, outcome);
    } catch (err) {
      return errorResponse(c, err, "playbooks.create failed");
    }
  });

  /**
   * PATCH /playbooks/:id
   * Body: { agentUserId?, source?, reasoning?, name?, description?, goalTemplate?,
   *         params?, inputStrategy?, channelSpec?, expectedOutputs?, stages?,
   *         criteria?, subjectProfile?, schedule?, executor?, status?, scope?,
   *         runner?, requires?, work?, tools? }
   *
   * Governed mirror of `playbooks.update` — the door the
   * analyzer persona uses to submit an evidence-backed definition diff. Never
   * auto-applied for an agent caller: `checkPermissionOrPropose` decides
   * approve-vs-propose from the LOADED playbook's workspace, exactly as the
   * in-app editor's save path does.
   */
  app.patch("/playbooks/:id", async (c) => {
    if (!hasScope(c.get("scopes") as string[], "hub-protocol.write")) {
      return c.json({ error: "Missing scope: hub-protocol.write" }, 403);
    }
    const body = (await c.req.json().catch(() => null)) as Record<
      string,
      unknown
    > | null;
    if (!body) return c.json({ error: "Invalid JSON in request body" }, 400);
    try {
      const agentUserId =
        (body.agentUserId as string | undefined) ??
        (c.get("agentUserId") as string | undefined);
      const caller = await getCaller(c);
      const result = await caller.playbooks.update({
        // The resolved owner — the acting identity the auth middleware set.
        // Mirrors `promote`; the hub `update` needs it (ctx.userId is not typed
        // on scopedProcedure).
        userId: c.get("userId") as string,
        id: c.req.param("id"),
        agentUserId,
        source: body.source as string | undefined,
        reasoning: body.reasoning as string | undefined,
        name: body.name as string | undefined,
        description: body.description as string | undefined,
        goalTemplate: body.goalTemplate as string | undefined,
        params: body.params as Record<string, unknown>[] | undefined,
        inputStrategy: body.inputStrategy as
          Record<string, unknown> | undefined,
        channelSpec: body.channelSpec as Record<string, unknown> | undefined,
        expectedOutputs: body.expectedOutputs as
          z.infer<typeof playbookExpectedOutputSchema>[] | undefined,
        // Validated for real by `playbooks.update`'s `playbookStagesSchema`
        // (category required, keys unique) — this only types the untyped body.
        stages: body.stages as PlaybookStageInput[] | undefined,
        // Validated for real by `playbooks.update`'s `sessionCriteriaSchema`.
        // It was dropped here, so a Hub caller could revise a method's params
        // but never its acceptance criteria.
        criteria: body.criteria as Parameters<
          typeof caller.playbooks.update
        >[0]["criteria"],
        subjectProfile: body.subjectProfile as
          Record<string, unknown> | undefined,
        schedule: body.schedule as string | number | boolean | null | undefined,
        executor: body.executor as
          "is-agent" | "external-agent" | "hybrid" | "generate" | undefined,
        status: body.status as
          "draft" | "active" | "paused" | "archived" | undefined,
        // `session` | `project` (a METHOD a project runs as a track). Validated
        // for real by `playbooks.update`'s zod enum; this only types the body.
        // It was dropped here, so no Hub caller could make a playbook a method.
        scope: body.scope as "session" | "project" | undefined,
        // Who runs it and the tools it needs (0416). Validated for real by
        // `playbooks.update` (`playbookRunnerSchema`, `requiresSchema`).
        runner: body.runner as Parameters<
          typeof caller.playbooks.update
        >[0]["runner"],
        requires: body.requires as string[] | undefined,
        // Its declared work type (0501). Validated for real by
        // `playbooks.update` (`playbookWorkSchema`).
        work: body.work as Parameters<
          typeof caller.playbooks.update
        >[0]["work"],
        // What a run may use, "only these" (0419). Validated for real by
        // `playbooks.update` (`playbookToolsSchema`; a stage list a subset).
        tools: body.tools as string[] | undefined,
      });
      return jsonGoverned(c, result);
    } catch (err) {
      logger.error({ err }, "playbooks.update failed");
      return c.json(
        { error: err instanceof Error ? err.message : "Unknown error" },
        httpStatusForTrpcError(err)
      );
    }
  });

  /**
   * POST /playbooks/promote-from-session
   * Body: { sessionId }
   */
  app.post("/playbooks/promote-from-session", async (c) => {
    if (!hasScope(c.get("scopes") as string[], "hub-protocol.write")) {
      return c.json({ error: "Missing scope: hub-protocol.write" }, 403);
    }
    const body = (await c.req.json().catch(() => null)) as {
      sessionId?: string;
      name?: string;
      description?: string;
      reasoning?: string;
      sourceMessageId?: string;
    } | null;
    if (!body) return c.json({ error: "Invalid JSON in request body" }, 400);
    if (!body.sessionId) {
      return c.json({ error: "sessionId is required" }, 400);
    }
    try {
      const userId = c.get("userId") as string;
      const agentUserId = c.get("agentUserId") as string | undefined;
      const caller = await getCaller(c, {
        sourceMessageId: body.sourceMessageId,
      });
      const result = await caller.playbooks.promote({
        userId,
        sessionId: body.sessionId,
        name: body.name,
        description: body.description,
        agentUserId,
        reasoning: body.reasoning,
      });
      return jsonGoverned(c, result);
    } catch (err) {
      logger.error({ err }, "playbooks.promote failed");
      return c.json(
        { error: err instanceof Error ? err.message : "Unknown error" },
        httpStatusForTrpcError(err)
      );
    }
  });

  /**
   * POST /playbooks/:id/run
   * Body: { workspaceId?, subjectId?, params?, agentIds?, reasoning?, agentUserId?, projectId?, trackId?, trackStage?, handToAgentId?, startAnother? }
   */
  app.post("/playbooks/:id/run", async (c) => {
    if (!hasScope(c.get("scopes") as string[], "hub-protocol.write")) {
      return c.json({ error: "Missing scope: hub-protocol.write" }, 403);
    }
    const playbookId = c.req.param("id");
    if (!isUuid(playbookId)) {
      return c.json({ error: `Not a playbook id: ${playbookId}` }, 400);
    }
    const jsonRead = await readJsonBody(c);
    if (!jsonRead.ok) return jsonRead.res;
    const parsed = RunPlaybookBodySchema.safeParse(jsonRead.body);
    if (!parsed.success) return c.json({ error: zodError(parsed.error) }, 400);
    const body = parsed.data;
    const confined = confineWorkspaceOrForbidden(c, body.workspaceId);
    if (!confined.ok) return c.json({ error: confined.error }, 403);
    const agent = await resolveWriteAgent(c, body.agentUserId);
    if (!agent.ok) return c.json({ error: agent.error }, 400);
    try {
      const outcome = await runPlaybookDoor(
        doorIdentity(c, agent.agentUserId),
        {
          workspaceId: confined.workspaceId ?? undefined,
          playbookId,
          subjectId: body.subjectId,
          params: body.params,
          agentIds: body.agentIds,
          reasoning: body.reasoning,
          projectId: body.projectId,
          trackId: body.trackId,
          trackStage: body.trackStage,
          goalCriterionKeys: body.goalCriterionKeys,
          handToAgentId: body.handToAgentId,
          ...(body.role ? { role: body.role } : {}),
          runOn: body.runOn,
          ...(body.runner !== undefined ? { runner: body.runner } : {}),
          ...(body.stageRunners !== undefined
            ? { stageRunners: body.stageRunners }
            : {}),
          remember: body.remember,
          ...(body.trial ? { trial: body.trial } : {}),
          ...(body.startAnother ? { startAnother: true } : {}),
          source: "hub-rest",
        }
      );
      return renderOutcome(c, outcome);
    } catch (err) {
      return errorResponse(c, err, "playbooks.run failed");
    }
  });
}
