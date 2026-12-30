/**
 * `command` / `skill` / `capability` step executors — the three node types that
 * dispatch work OUT of the flow, all through the canonical capability router.
 */
import {
  db,
  eq,
  and,
  isNull,
  drizzleSql,
  secrets,
  tools,
  links,
  automationStepRuns,
  normalizeCommandNodeData,
} from "@synap/database";
import type { CommandNodeDef, LegacyCommandNodeData } from "@synap/database";
import {
  resolveTemplate,
  deepResolveTemplates,
  resolveInputMapping,
} from "../template-resolve.js";
import {
  askedFirstOutput,
  dispatchViaCapabilityRouter,
  resolveNeedVerbViaPod,
} from "../capability-dispatch.js";
import {
  guardProducerEffect,
  PolicyBlockedError,
} from "../../utils/automation-governance.js";
import type { StepContext } from "../automation-executor-types.js";

/**
 * The verb a `command` node's prompt runs through: Synap Core's synchronous
 * single-shot LLM verb, the same one a `capability` node names for AI work.
 */
const COMMAND_RECEIVER_VERB = "ai.generate";

/**
 * Execute a command step: build its prompt (title or `promptOverride` + the
 * resolved inputs) and RUN it through `ai.generate` on the canonical router.
 *
 * It used to post to the IS background-task receiver (`requestTaskExecute` →
 * `POST /api/tasks/execute`), which resolves `taskId` as a `background_tasks`
 * row. A node's `commandId` is an authored slug (`intelligence_execute`) or
 * absent, never such a row, so every command node failed with `404 Task not
 * found` — "New Contact Enrichment" failed 541/541 runs on the founder's pod —
 * and even with a row the prompt was only logged. `commandId` stays a label.
 */
export async function executeCommandStep(
  rawData: CommandNodeDef["data"] & LegacyCommandNodeData,
  context: StepContext,
  workspaceId: string | null,
  ownerId: string,
  // CONFUSED-DEPUTY GUARD: the causal-chain producer. A `command` node spawns an
  // IS agent AS the owner (`userId: ownerId`), so an agent-produced trigger firing
  // a HUMAN-owned automation would launder an agentic IS task through owner-bypass.
  // Fail closed when an agent is in the chain and the producer's ladder would not
  // auto-execute. Absent → owner-only behavior, unchanged.
  producerAgentUserId?: string | null
): Promise<unknown> {
  const guard = await guardProducerEffect({
    producerAgentUserId,
    principalUserId: ownerId,
    workspaceId,
    subjectType: "capability",
    action: "execute",
  });
  if ("block" in guard) {
    throw new PolicyBlockedError(
      guard.kind,
      guard.kind === "deny"
        ? `command denied by producer-agent governance (confused-deputy guard): ${guard.reason ?? "capability denied"}`
        : `command cannot auto-execute: an agent produced this trigger, so a human-owned automation may not run it ungoverned (confused-deputy guard).`
    );
  }

  const data = normalizeCommandNodeData(rawData);

  // NO vault resolution here, ever: these inputs become the text of an LLM
  // prompt (a shared model provider, its logs, an output that may echo it),
  // and they are resolved from the run, so a sender who put `vault://<id>` in
  // a mapped field used to get the owner's plaintext secret pasted into the
  // prompt (pre-launch audit 2026-10-28, governance F4). A `vault://` value
  // stays the reference text. A command that needs a credential gets it
  // through a capability's server-side credential binding, not its prompt.
  const resolvedInputs = resolveInputMapping(data.inputMapping, context);

  // Build the prompt from command title + resolved inputs
  let prompt = data.commandTitle ?? "Execute automation command";
  if (data.promptOverride) {
    prompt = resolveTemplate(data.promptOverride, context);
  }

  // Add resolved inputs as context
  const inputSummary = Object.entries(resolvedInputs)
    .map(([k, v]) => `${k}: ${v}`)
    .join("\n");
  if (inputSummary) {
    prompt += `\n\nInputs:\n${inputSummary}`;
  }

  // Output = the generated text, stored flat like any capability node's.
  return runVerbOnRouter(
    COMMAND_RECEIVER_VERB,
    { prompt },
    {
      workspaceId,
      ownerId,
    }
  );
}

/**
 * Execute a `skill` node — resolve its inputMapping and dispatch through the
 * CANONICAL router (all 3 tiers + gate). Extracted from the main switch so the
 * SAME path runs both in the top-level pass AND per-item inside a loop body
 * (where `context.loop` is set, so `{{loop.item}}` resolves per iteration).
 *
 * `stepRun` is only present in the main pass — when given, the resolved inputs
 * are persisted to the step-run record for observability. Loop children have no
 * per-child step-run row, so it is omitted there.
 */
export async function executeSkillNode(
  data: {
    skillId?: string;
    inputMapping?: Record<string, string>;
  },
  context: StepContext,
  opts: {
    workspaceId: string | null;
    ownerId: string;
    stepRun?: { id: string };
    // CONFUSED-DEPUTY GUARD (see executeCommandStep) — the causal-chain producer.
    producerAgentUserId?: string | null;
    // The run (its session + the agent that authored the automation).
    automationRun?: {
      sessionId: string;
      agentUserId: string | null;
      authorAgentUserId?: string | null;
    } | null;
    /**
     * The automation asks first (`RunChainContext.asksFirstWrites`): a write is
     * filed for the owner's yes and the node reports it proposed. Its own
     * field so it holds whether or not the run has a session.
     */
    asksFirstWrites?: boolean;
  }
): Promise<unknown> {
  const skillId = data.skillId;
  if (!skillId) throw new Error("Skill node has no skillId");

  const skillGuard = await guardProducerEffect({
    producerAgentUserId: opts.producerAgentUserId,
    principalUserId: opts.ownerId,
    workspaceId: opts.workspaceId,
    subjectType: "capability",
    action: "execute",
  });
  if ("block" in skillGuard) {
    throw new PolicyBlockedError(
      skillGuard.kind,
      skillGuard.kind === "deny"
        ? `Skill ${skillId} denied by producer-agent governance (confused-deputy guard): ${skillGuard.reason ?? "capability denied"}`
        : `Skill ${skillId} cannot auto-execute: an agent produced this trigger, so a human-owned automation may not run it ungoverned (confused-deputy guard).`
    );
  }

  const inputMapping = data.inputMapping ?? {};
  // deepResolveTemplates (NOT resolveInputMapping) so an exact `{{step.x}}`
  // placeholder that resolves to an array/object reaches the skill as its NATIVE
  // shape. resolveInputMapping → resolveTemplate JSON-stringifies non-scalars,
  // which made a skill's zod `z.array(...)` param fail with "expected array,
  // received string". Output nodes already resolve this way; skill/capability
  // dispatch must match. (Embedded `"text {{x}}"` still renders to a string.)
  const resolvedInputs = deepResolveTemplates(inputMapping, context) as Record<
    string,
    unknown
  >;

  if (opts.stepRun) {
    await db
      .update(automationStepRuns)
      .set({ resolvedInputs })
      .where(eq(automationStepRuns.id, opts.stepRun.id));
  }

  // ── Canonical dispatch (all 3 tiers + gate) ────────────────────────
  // Route through `executeCapability` (via the in-process IoC slot) — it
  // resolves the skill, GATES internally, and runs builtin/declarative/
  // code tiers. An automation runs as the workspace OWNER (userId =
  // ownerId, no agent identity), so the gate resolves:
  //   • owner runs their OWN skill  → owner-bypass → run
  //   • non-owner-owned + approved  → auto         → run
  //   • non-owner-owned + UNapproved→ propose (FAILS CLOSED below)
  // A mid-flow automation has no interactive review surface, so a
  // propose/deny/not_found verdict FAILS CLOSED (throws); dry-run is
  // honored as a no-op preview.
  const skillDispatch = await dispatchViaCapabilityRouter({
    skillId,
    parameters: resolvedInputs,
    workspaceId: opts.workspaceId,
    userId: opts.ownerId,
    ...(opts.automationRun ? { automationRun: opts.automationRun } : {}),
    ...(opts.asksFirstWrites ? { asksFirstWrites: true } : {}),
  });
  if (skillDispatch.kind === "deny") {
    throw new Error(
      `Skill ${skillId} refused by capability gate: ${skillDispatch.reason}`
    );
  }
  // An automation that asks first: its write waits for the owner's yes, a
  // success like an output step's proposed write, never a failed node.
  if (skillDispatch.kind === "proposed" && opts.asksFirstWrites) {
    return askedFirstOutput(skillDispatch.proposalId, { skillId });
  }
  if (skillDispatch.kind === "proposed") {
    throw new Error(
      `Skill ${skillId} requires human approval and cannot run inside an automation; automation skill node refused.`
    );
  }
  if (skillDispatch.kind === "not_found") {
    throw new Error(
      `Skill ${skillId} could not be dispatched: ${skillDispatch.message}`
    );
  }
  if (skillDispatch.kind === "error") {
    // The skill ran in the IS sandbox and FAILED (success:false) — the node fails
    // rather than storing the error envelope as node output.
    throw new Error(`Skill ${skillId} failed: ${skillDispatch.message}`);
  }
  if (skillDispatch.kind === "dry-run") {
    // Grant resolved to dry-run preview — no external side effect.
    return { dryRun: true, skillId: skillDispatch.skillId };
  }
  // kind === "run": return the skill's execution result DIRECTLY as the node
  // output (the IS SkillExecutionResult for a code skill, the handler/provider
  // return for builtin/declarative). Stored flat → `steps.<id>.output.<field>`.
  return skillDispatch.result;
}

/**
 * Execute a `capability` node — the typed/governed Tool → Verb sibling of the
 * `skill` node. A verb is BACKED BY A SKILL; dispatch routes verb → the
 * canonical `executeCapability` router (same door as `executeSkillNode`).
 * Extracted so the SAME path runs both in the main pass AND per-item in a loop.
 *
 * `stepRun` is only present in the main pass (see `executeSkillNode`).
 */
/**
 * Node-level selection always wins (explicit selector, then bare connectionId).
 * The automation's `triggerConfig.connectionId` is a fallback ONLY for a node
 * whose verb that connection can actually serve (`trigger.servesThisVerb`):
 * the dispatcher THROWS on a selector that is not the node's own capability's
 * connection, so applying a Google connection to a Slack node in the same
 * automation would break a step that ran fine on its default authBinding. Pure.
 */
export function resolveCapabilityConnectionSelector(
  data: {
    connectionSelector?: { connectionId?: string; contextObjectId?: string };
    connectionId?: string;
  },
  trigger?: { connectionId: string; servesThisVerb: boolean } | null
): { connectionId?: string; contextObjectId?: string } | null {
  if (data.connectionSelector) return data.connectionSelector;
  if (data.connectionId) return { connectionId: data.connectionId };
  return trigger?.servesThisVerb
    ? { connectionId: trigger.connectionId }
    : null;
}

/**
 * Can the connection `connectionId` serve verb `verbId`? True when the
 * connection's capability (`secrets.capability_id`) owns a tool
 * (`links` tool --member_of--> capability, the SAME edge the dispatcher resolves)
 * whose verb catalog (`tools.capabilities[].id`) lists the verb. A connection
 * that is missing / deleted / not a capability connection answers false. A
 * failed READ throws (the step fails loudly rather than guessing).
 */
export async function connectionServesVerb(
  connectionId: string,
  verbId: string,
  database: Pick<typeof db, "select"> = db
): Promise<boolean> {
  const [conn] = await database
    .select({ capabilityId: secrets.capabilityId })
    .from(secrets)
    .where(and(eq(secrets.id, connectionId), isNull(secrets.deletedAt)))
    .limit(1);
  if (!conn?.capabilityId) return false;
  const [hit] = await database
    .select({ id: tools.id })
    .from(tools)
    .innerJoin(
      links,
      and(
        eq(links.fromType, "tool"),
        drizzleSql`${links.fromId} = ${tools.id}::text`,
        eq(links.linkType, "member_of"),
        eq(links.toType, "capability"),
        eq(links.toId, conn.capabilityId)
      )
    )
    .where(
      drizzleSql`${tools.capabilities} @> ${JSON.stringify([{ id: verbId }])}::jsonb`
    )
    .limit(1);
  return Boolean(hit);
}

export async function executeCapabilityNode(
  data: {
    capabilityId?: string;
    verbId?: string;
    /** A need ref instead of a verb (0426): the space's bound provider's verb. */
    need?: string;
    inputMapping?: Record<string, string>;
    connectionSelector?: {
      connectionId?: string;
      contextObjectId?: string;
    };
    connectionId?: string;
  },
  context: StepContext,
  opts: {
    workspaceId: string | null;
    ownerId: string;
    stepRun?: { id: string };
    // CONFUSED-DEPUTY GUARD (see executeCommandStep) — the causal-chain producer.
    producerAgentUserId?: string | null;
    // The automation's `triggerConfig.connectionId` — the connection its steps
    // run against when a node names none of its own.
    triggerConnectionId?: string | null;
    // The run this step belongs to (its session + the agent it writes as),
    // handed to builtin verbs only — see `CapabilityExecutorInput.automationRun`.
    automationRun?: {
      sessionId: string;
      agentUserId: string | null;
      authorAgentUserId?: string | null;
    } | null;
    /**
     * The automation asks first (`RunChainContext.asksFirstWrites`): a write is
     * filed for the owner's yes and the node reports it proposed. Its own
     * field so it holds whether or not the run has a session.
     */
    asksFirstWrites?: boolean;
  }
): Promise<unknown> {
  let verbId = data.verbId;
  if (!verbId && data.need) {
    // A NEED (0426): the verb the provider this space bound to it offers.
    // No provider, or no single verb for it, fails the step with the reason.
    const resolved = await resolveNeedVerbViaPod({
      need: data.need,
      workspaceId: opts.workspaceId,
      userId: opts.ownerId,
    });
    if ("reason" in resolved) {
      throw new Error(`Capability node cannot run: ${resolved.reason}`);
    }
    verbId = resolved.verbId;
  }
  if (!verbId) throw new Error("Capability node has no verbId");

  // The verb is `<subjectType>.<action>` shaped (e.g. `mail.send`) — split so the
  // producer ladder's deny-floors can key on the honest subjectType/action.
  const verbDot = verbId.indexOf(".");
  const capGuard = await guardProducerEffect({
    producerAgentUserId: opts.producerAgentUserId,
    principalUserId: opts.ownerId,
    workspaceId: opts.workspaceId,
    subjectType: verbDot > 0 ? verbId.slice(0, verbDot) : "capability",
    action: verbDot > 0 ? verbId.slice(verbDot + 1) : "execute",
  });
  if ("block" in capGuard) {
    throw new PolicyBlockedError(
      capGuard.kind,
      capGuard.kind === "deny"
        ? `Capability ${verbId} denied by producer-agent governance (confused-deputy guard): ${capGuard.reason ?? "capability denied"}`
        : `Capability ${verbId} cannot auto-execute: an agent produced this trigger, so a human-owned automation may not run it ungoverned (confused-deputy guard).`
    );
  }

  const capInputMapping = data.inputMapping ?? {};
  // deepResolveTemplates: preserve array/object params from an exact `{{...}}`
  // placeholder so a capability's zod schema (e.g. mail_triage `emails:
  // z.array(...)`) receives the native shape, not a JSON string. See the skill
  // node above — same bug class ("expected array, received string").
  const capResolvedInputs = deepResolveTemplates(
    capInputMapping,
    context
  ) as Record<string, unknown>;

  if (opts.stepRun) {
    await db
      .update(automationStepRuns)
      .set({ resolvedInputs: capResolvedInputs })
      .where(eq(automationStepRuns.id, opts.stepRun.id));
  }

  // Runtime 1-of-N connection selection (Wave 4): explicit selector, or
  // a bare connectionId shorthand, or the automation's trigger-level
  // connection WHEN it serves this verb. Absent → default/authBinding behavior.
  // The trigger lookup runs only when the node names no connection of its own.
  const triggerConnectionId =
    !data.connectionSelector && !data.connectionId
      ? (opts.triggerConnectionId ?? null)
      : null;
  const connectionSelector = resolveCapabilityConnectionSelector(
    data,
    triggerConnectionId
      ? {
          connectionId: triggerConnectionId,
          servesThisVerb: await connectionServesVerb(
            triggerConnectionId,
            verbId
          ),
        }
      : null
  );

  return runVerbOnRouter(verbId, capResolvedInputs, {
    workspaceId: opts.workspaceId,
    ownerId: opts.ownerId,
    connectionSelector,
    automationRun: opts.automationRun ?? null,
    ...(opts.asksFirstWrites ? { asksFirstWrites: true } : {}),
  });
}

/**
 * Dispatch ONE verb through the canonical capability router and map its verdict
 * onto a flow node: the result on `run`, a throw on every verdict that did not
 * run (shared by `capability` and `command` nodes).
 */
async function runVerbOnRouter(
  verbId: string,
  parameters: Record<string, unknown>,
  opts: {
    workspaceId: string | null;
    ownerId: string;
    connectionSelector?: ReturnType<typeof resolveCapabilityConnectionSelector>;
    automationRun?: {
      sessionId: string;
      agentUserId: string | null;
      authorAgentUserId?: string | null;
    } | null;
    /**
     * The automation asks first (`RunChainContext.asksFirstWrites`): a write is
     * filed for the owner's yes and the node reports it proposed. Its own
     * field so it holds whether or not the run has a session.
     */
    asksFirstWrites?: boolean;
  }
): Promise<unknown> {
  // ── Canonical dispatch (SAME door as `case "skill"`) ──────────────
  // Runs as the workspace OWNER (userId = ownerId, no agent identity):
  //   • owner runs their OWN skill  → owner-bypass → run
  //   • non-owner-owned + approved  → auto         → run
  //   • non-owner-owned + UNapproved→ propose (FAILS CLOSED below)
  // A mid-flow automation has no interactive review surface, so a
  // propose/deny/not_found verdict throws; dry-run is honored as a no-op.
  const capDispatch = await dispatchViaCapabilityRouter({
    verbId,
    parameters,
    workspaceId: opts.workspaceId,
    userId: opts.ownerId,
    connectionSelector: opts.connectionSelector,
    ...(opts.automationRun ? { automationRun: opts.automationRun } : {}),
    ...(opts.asksFirstWrites ? { asksFirstWrites: true } : {}),
  });
  if (capDispatch.kind === "deny") {
    throw new Error(
      `Capability ${verbId} refused by capability gate: ${capDispatch.reason}`
    );
  }
  // An automation that asks first: its write waits for the owner's yes, a
  // success like an output step's proposed write, never a failed node.
  if (capDispatch.kind === "proposed" && opts.asksFirstWrites) {
    return askedFirstOutput(capDispatch.proposalId, { verbId });
  }
  if (capDispatch.kind === "proposed") {
    throw new Error(
      `Capability ${verbId} requires human approval and cannot run inside an automation; capability node refused.`
    );
  }
  if (capDispatch.kind === "not_found") {
    throw new Error(
      `Capability ${verbId} could not be dispatched: ${capDispatch.message}`
    );
  }
  if (capDispatch.kind === "error") {
    // The verb ran and its handler FAILED — the node fails (never store the
    // failure envelope as node output).
    throw new Error(`Capability ${verbId} failed: ${capDispatch.message}`);
  }
  if (capDispatch.kind === "dry-run") {
    // Grant resolved to dry-run preview — no external side effect.
    return { dryRun: true, verbId, skillId: capDispatch.skillId };
  }
  // kind === "run": return the verb result DIRECTLY as the node output. Stored
  // flat → `steps.<id>.output.<field>` (ONE rule, same as every other node).
  return capDispatch.result;
}
