/**
 * IsAgentExecutor — the IS-native executor (Phase 3).
 *
 * Unifies the IS call path behind one entry: a Playbook whose `executor` is
 * `is-agent` dispatches the resolved goal into the run's session channel, which
 * is what the IS chat pipeline consumes. The session already carries a channel
 * (created by `runPlaybook` before dispatch), so this executor only needs to
 * POST the goal as the kickoff message.
 *
 * The IS works ASYNCHRONOUSLY in the channel after the kickoff; completion and
 * capture-back happen out-of-band via the Hub `POST /runs/:id/capture` route.
 * So this executor returns `{ status: "queued" }`: the turn is enqueued, and
 * the run becomes `running` when the turn starts (the A2AI worker claims
 * it). It does not block on the agent finishing.
 *
 * Design doc: team/platform/playbooks-capability-substrate.mdx (§4.4).
 */

import { insertChannelMessage } from "@synap/database";
import { createLogger } from "@synap-core/core";
import { MessageAuthorType, MessageRole } from "@synap/database/schema";
import { triggerAutoRespond } from "../../../utils/trigger-auto-respond.js";
import { resolveActiveAgentBySlug } from "../../agent-identity-service.js";
import type { Executor, RunContext, RunResult } from "@synap/playbooks";
import {
  loadRunMethodParts,
  loadStartStanding,
  renderPlaybookMethod,
  runIdOf,
} from "../playbook-method.js";
import { resolveRunToolProfile } from "../run-tool-profile.js";
import { TRIAL_KICKOFF_NOTE } from "../trial-run.js";

/**
 * The stage section moved to the ONE method renderer (`playbook-method.ts`),
 * which the MCP binding doors share. Re-exported for existing importers.
 */
export { buildStageSection } from "../playbook-method.js";

const logger = createLogger({ module: "is-agent-executor" });

export class IsAgentExecutor implements Executor {
  readonly ref = "is-agent" as const;

  async run(ctx: RunContext): Promise<RunResult> {
    if (!ctx.channelId) {
      return {
        status: "failed",
        error: "is-agent executor requires a channel (runner must create one)",
      };
    }

    // AGENT SELECTOR — resolve the requested agent BEFORE writing anything, so an
    // unknown slug costs no kickoff message in the channel. Absent ⇒ null ⇒
    // triggerAutoRespond's own default ("meta", the orchestrator): the exact
    // pre-existing behaviour. Present-but-unknown ⇒ FAIL the run. Falling back to
    // "meta" here is the one thing this must never do — the user would read a
    // completed run and believe the specialist they named had answered it.
    let agentType: string | null = null;
    const requestedAgent = ctx.agentType?.trim();
    if (requestedAgent) {
      const agent = await resolveActiveAgentBySlug(requestedAgent);
      if (!agent) {
        return {
          status: "failed",
          error: `is-agent executor: unknown agent "${requestedAgent}" — no active agents row with that slug (the IS syncs its roster via POST /api/hub/agents/sync)`,
        };
      }
      agentType = agent.slug;
    }

    // Surface the bound subject so the agent knows WHAT it is working on. The id
    // lets it fetch full details via its tools; the name/profile give immediate
    // context. Omitted entirely when the run has no subject.
    const base = ctx.subjectId
      ? `[Subject: ${ctx.subjectName ?? "entity"}${
          ctx.subjectProfile ? ` · ${ctx.subjectProfile}` : ""
        } · id ${ctx.subjectId}]\n\n${ctx.goal}`
      : ctx.goal;

    // Active-stage section — surfaces the run's current stage so the agent knows
    // WHICH phase it is in and what's expected of it. Additive: when the run is
    // stageless (currentStage null/absent) or no declared stage matches, the
    // section is omitted.
    // A stage's `tools` are ENFORCED by the run's tool profile (a stage list
    // narrows the playbook's, `activeToolsList`); here they are only named.
    const stage = ctx.currentStage
      ? ctx.stages?.find((s) => s.key === ctx.currentStage)
      : undefined;

    // Layer-2 CONTEXT SKILL — the human-approved "how to run THIS playbook"
    // instruction — and the RULES this playbook follows (its `guidance`, the
    // current person-approved version of each ref), read once for the run;
    // what the run used is stamped on its definition snapshot. Non-fatal: a
    // lookup failure never blocks the run (a guidance failure says so in the
    // section).
    // A TRIAL run (the rule lab) renders its drafts in place, read from its
    // own session's stamp, and its kickoff says to answer with the draft.
    const { contextSkill, guidance, learned, trial } = await loadRunMethodParts(
      {
        playbookId: ctx.playbookId,
        userId: ctx.userId,
        runId: runIdOf(ctx.input),
        sessionId: ctx.sessionId,
        warn: (obj, msg) => logger.warn(obj, `is-agent: ${msg}`),
      }
    );

    // THE method renderer, shared with the MCP binding doors.
    const kickoff = renderPlaybookMethod({
      contextSkill,
      guidance,
      learned,
      body: trial ? `${base}\n\n${TRIAL_KICKOFF_NOTE}` : base,
      stage,
      standing: await loadStartStanding(ctx.sessionId, (obj, msg) =>
        logger.warn(obj, `is-agent: ${msg}`)
      ),
    });

    // Post the resolved goal as a USER message — the persisted kickoff message
    // the IS responds to. Attributed to the run's acting principal, hence the
    // explicit role/authorType/userId: `insertChannelMessage` defaults to an
    // assistant/BOT/"system" author, which would misattribute the kickoff.
    //
    // No deterministic id: the runner mints a FRESH session, channel and
    // playbook_runs row on every `executeSingleRun` (run-playbook.ts §1/§2/§4),
    // so nothing in scope here is stable across a retry — a derived id would be
    // idempotency theatre. A redelivered run therefore posts a new kickoff into
    // its own new channel, which is the pre-existing behaviour.
    const { messageId } = await insertChannelMessage({
      channelId: ctx.channelId,
      content: kickoff,
      userId: ctx.userId,
      role: MessageRole.USER,
      authorType: MessageAuthorType.HUMAN,
    });
    // Only `undefined` when the insert hit a PK conflict (impossible with the
    // random id above). Fail loudly rather than handing `undefined` to
    // triggerAutoRespond, which would dispatch the IS at a message it can't load.
    if (!messageId) {
      return {
        status: "failed",
        error: "kickoff message insert conflicted — no message id to dispatch",
      };
    }

    // The run's tools (plan 08e4fba7 decision 3): the IS gives this turn the
    // floor of the playbook's class plus its ONE `tools` list, and nothing
    // else. Never throws: a failed read comes back `capabilitiesRead:
    // "failed"` with the floor only, and the IS tells the agent so.
    const run = ctx.playbookId
      ? await resolveRunToolProfile({
          playbookId: ctx.playbookId,
          workspaceId: ctx.workspaceId,
          userId: ctx.userId,
          sessionId: ctx.sessionId,
        })
      : undefined;

    // CANONICAL IS kickoff — the SAME pg-boss A2AI_TRIGGER path the threads REST
    // route uses (resolveIntelligenceService + getBoss().send), NOT a side-channel
    // websocket broadcast (which would never enqueue the IS → the run would
    // never be claimed). Only THREAD / AGENT_COLLAB channels are IS-eligible.
    const triggered = await triggerAutoRespond({
      channelId: ctx.channelId,
      userMessageId: messageId,
      content: kickoff,
      sourceUserId: ctx.userId,
      // A resolved slug ⇒ the IS runs the turn as that named persona; else the
      // orchestrator ("meta", the door's own default) — named EXPLICITLY, because
      // this step SUMMONS the agent: a GROUP run room (channelSpec.type GROUP)
      // only wakes for a named agent, and an unnamed kickoff failed the step.
      agentType: agentType ?? "meta",
      // The run's OWN focus session, named rather than left to the door's
      // channel lookup. The IS ends the turn by closing this session's
      // playbook_run (`POST /focus-sessions/:id/complete-run`); this id is the
      // only thing on the wire that names it.
      focusSessionId: ctx.sessionId,
      run,
    });
    if (!triggered) {
      return {
        status: "failed",
        error:
          "IS auto-respond could not be triggered (channel not IS-eligible or IS unresolved)",
      };
    }

    return { status: "queued", summary: "dispatched to IS in channel" };
  }
}
