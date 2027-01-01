import { TRPCError } from "@trpc/server";
import type { GuidesOff } from "@synap-core/types/package-updates";
import {
  db,
  proposals,
  eq,
  and,
  skills,
  knowledgeRepository,
  ownerOfProposal,
  transitionProposal,
} from "@synap/database";
import { capabilities, ProposalStatus } from "@synap/database/schema";
import { randomUUID } from "crypto";
import { createLogger } from "@synap-core/core";
import { emitAiDecision } from "../../../utils/ai-feedback-events.js";
import {
  runResolvedSkill,
  assertApprovalTargetResolves,
} from "../../../services/capabilities/execute-capability.js";
import {
  applyMarketInstall,
  assertApproverMayInstall,
  type MarketInstallKind,
} from "../../../services/capabilities/marketplace-install.js";
import { assertMayWriteCapabilityDefault } from "../../../services/capabilities/bind-capability-renderer.js";
import { setCapabilityRenderer } from "../../../services/capabilities/set-capability-renderer.js";
import type { CapabilityRendererPage } from "@synap/database";
import { resolveOrCreateContainer } from "../../../services/capabilities/container-address.js";
import {
  triggerProviderAction,
  type ConnectionSelector,
} from "../../../connectors/external-dispatch.js";
import { askerOf } from "../../../connectors/askers-account.js";
import { readReviewedKeys } from "../../../connectors/reviewed-keys.js";
import type { Context } from "../../../context.js";
import {
  registerProposalExecutor,
  attachFailureMeta,
} from "../execution-registry.js";
import {
  assertApplied,
  reportApproved,
  dispatchExternalOnce,
} from "./shared.js";
import type { ProposalExecutorArgs } from "../execution-registry.js";
import { recordApprovedAgentStart } from "../../../services/agent-dispatch/approved-start.js";
import { answeringSkillsWhere } from "../../../services/capabilities/verb-skill.js";
import { approvalRefusesRun } from "@synap/capability-gate";
import { liveSourceVerbColumn } from "../../../services/event-sync/live-verbs.js";
import { keepRowAsRecorded } from "../failure-classification.js";
import {
  holdPendingSend,
  type HeldSend,
} from "../../../services/channels/held-sends.js";

const logger = createLogger({
  module: "proposal-approve-executors-capability",
});

/**
 * The skill an approved run may call: one the APPROVER can run through the
 * direct door — visible to them in the run's lens and active
 * (`answeringSkillsWhere`, the door's rule) and enabled (`approvalRefusesRun`,
 * the gate's step 0, which binds the owner too). Approval is not a second
 * gate, but it must not run what the door would refuse: the proposal's
 * `skillId` is caller data (issue 314a6554).
 */
async function loadApprovedRunnableSkill(
  skillId: string,
  userId: string,
  workspaceId: string | null,
  label: string
) {
  const [skillRow] = await db
    .select({
      id: skills.id,
      name: skills.name,
      kind: skills.kind,
      providerSpec: skills.providerSpec,
      metadata: skills.metadata,
      // Which parameters are pod files, and how long their URLs live: the
      // runner mints them after this approval (`file-parameters.ts`).
      parameters: skills.parameters,
      executionMode: skills.executionMode,
      // A send intent's recipient is checked for do not contact at the run
      // (`send-recipient-consent.ts`), read through the verb's input map.
      intent: skills.intent,
      inputMap: skills.inputMap,
      // Whether a live source is read through this verb: an approved run of it
      // is refused (`runResolvedSkill`, `live-verbs.ts`).
      liveSource: liveSourceVerbColumn,
      approved: skills.approved,
    })
    .from(skills)
    .where(
      and(answeringSkillsWhere(userId, workspaceId), eq(skills.id, skillId))
    )
    .limit(1);
  if (!skillRow) {
    throw new TRPCError({
      code: "NOT_FOUND",
      message: `${label} "${skillId}" not found`,
    });
  }
  if (approvalRefusesRun(skillRow)) {
    throw new TRPCError({
      code: "PRECONDITION_FAILED",
      message: `${label} "${skillRow.name}" is installed but not enabled. Enable it, then approve again.`,
    });
  }
  return skillRow;
}

/**
 * The at-most-once dispatch of an approved verb run (`dispatchExternalOnce`),
 * plus one case: a run that did NOT go out because the LinkedIn account it
 * acts as may not act today (its day's limit, or LinkedIn paused it) stays
 * PENDING and HELD until then, never APPROVAL_FAILED
 * (`linkedin-account-limits.ts`, `held-sends.ts`). It holds only on the
 * hold its own provider call answered (`held`, from `triggerProviderAction`
 * through the run): any other refusal, e.g. LinkedIn's 422 cannot_resend_yet
 * on the day's 20th request, fails with LinkedIn's own sentence. An
 * ambiguous throw keeps its claim as before.
 */
async function dispatchHoldingLinkedin(
  proposalId: string,
  send: () => Promise<
    Awaited<ReturnType<Parameters<typeof dispatchExternalOnce>[1]>> & {
      held?: HeldSend;
    }
  >
): Promise<void> {
  const state: { held: HeldSend | null } = { held: null };
  try {
    await dispatchExternalOnce(proposalId, async () => {
      const result = await send();
      if (!result.delivered && result.held) state.held = result.held;
      return result;
    });
  } catch (err) {
    if (!state.held) throw err;
    await holdPendingSend(proposalId, state.held);
    throw keepRowAsRecorded(
      err instanceof Error ? err : new Error(String(err))
    );
  }
}

/** Register the capability.run / capability.install / capability.enable / capability/run approve executors. */
export function registerCapabilityExecutors(): void {
  // The ONE replay for a capability-run proposal, shared by BOTH keys it can
  // arrive under. See the capability.run executor below for why.
  const runCapabilityRunProposal = async ({
    proposal,
    userId,
    input,
    deps,
  }: ProposalExecutorArgs) => {
    const data = (proposal.data ?? {}) as Record<string, unknown>;
    // Stale-target preflight — before any at-most-once dispatch. Blocks
    // approving into a workspace the approver has left (phantom/lost-membership)
    // → the P1 recovery chip, no wasted provider call. See
    // assertApprovalTargetResolves.
    const targetFail = await assertApprovalTargetResolves(
      proposal.workspaceId ?? null,
      userId
    );
    if (targetFail) {
      throw attachFailureMeta(
        new TRPCError({
          code: "PRECONDITION_FAILED",
          message: `Couldn't apply — ${targetFail.message}.`,
        }),
        { errorClass: targetFail.errorClass }
      );
    }
    const capabilityKind = data.capabilityKind as
      "tool" | "skill" | "command" | undefined;
    const capabilityId = data.capabilityId as string | undefined;

    if (!capabilityKind || !capabilityId) {
      throw new TRPCError({
        code: "BAD_REQUEST",
        message:
          "capability/run proposal requires capabilityKind and capabilityId in proposal data",
      });
    }

    // Guard: only execute once (the run may be an irreversible external write).
    const [alreadyDone] = await db
      .select({ status: proposals.status })
      .from(proposals)
      .where(eq(proposals.id, input.proposalId));
    if (alreadyDone?.status === ProposalStatus.APPROVED) {
      return { success: true, alreadyApproved: true };
    }

    // Captures the skill/command result so it can be materialized below —
    // only set on the "skill"/"command" branch; the "tool" branch's own
    // result handling is untouched (this executor does not persist a `data`
    // field for it, unchanged from before this wave).
    let skillRunResult: unknown;

    // Re-enter the SAME execute path the auto path uses. The `alreadyApproved`
    // bypass (documented above) is set so the chokepoint does NOT re-propose.
    if (capabilityKind === "tool") {
      const provider = (data.provider as string | undefined) ?? capabilityId;
      const method = (data.method as string | undefined) ?? "POST";
      const path = (data.path as string | undefined) ?? "/";

      // At-most-once external dispatch (hybrid policy — see dispatchExternalOnce).
      await dispatchExternalOnce(input.proposalId, async () => {
        const {
          success: executed,
          error: providerError,
          errorClass,
          providerRef,
        } = await triggerProviderAction({
          userId,
          provider,
          method,
          path,
          body: data.body as Record<string, unknown> | undefined,
          accountHint: data.accountHint as string | undefined,
          baseUrlOverride:
            (data.baseUrlOverride as string | undefined) ?? undefined,
          workspaceId: (data.workspaceId as string | undefined) ?? undefined,
          // Replay the caller's run-time connection pick so the approved run
          // uses the SAME credential that was selected at propose time (not the
          // capability's default). Persisted into proposal.data at propose time.
          connectionSelector:
            (data.connectionSelector as
              | { connectionId?: string; contextObjectId?: string }
              | null
              | undefined) ?? undefined,
          // Replay the way to connect the pick chose at propose time (several
          // ways, design 26e884d9): the approved run acts with the identity
          // that was reviewed, or is refused — never another way.
          authMethod: (data.authMethod as string | null | undefined) ?? null,
          // And the key it was reviewed with, or a refusal.
          reviewedKeys: readReviewedKeys(data),
          askedAs: await askerOf(proposal, userId),
          // BYPASS the capability-execution gate: a human already approved THIS
          // proposal, so this is the governed Door-2 re-entry — dispatch directly,
          // exactly once, without re-proposing (Wave 3a `alreadyApproved` contract).
          alreadyApproved: true,
          sourceProposalId: input.proposalId,
          // The session it was asked in: a worker's send ceiling counts by it.
          sessionId: proposal.sessionId ?? null,
        });
        if (!executed) {
          logger.warn(
            {
              proposalId: input.proposalId,
              provider,
              method,
              path,
              providerError,
            },
            "capability/run executor failed"
          );
          return {
            delivered: false,
            reason: providerError,
            errorClass,
            providerRef,
          };
        }
        return { delivered: true };
      });
    } else if (capabilityKind === "skill" || capabilityKind === "command") {
      // Was: flip to APPROVED with NO execution ("wired by Wave 3b" never
      // landed) — an approved skill/command run silently did nothing. Wire
      // it to the SAME post-gate runner the door + `capability.run` executor
      // use, so this shape can no longer diverge from either. A distinct
      // branch from "tool" above — no shared code path, no double-execute.
      const skillRow = await loadApprovedRunnableSkill(
        capabilityId,
        userId,
        (data.workspaceId as string | undefined) ??
          proposal.workspaceId ??
          null,
        `capability/run ${capabilityKind}`
      );

      // At-most-once external dispatch (hybrid policy — see dispatchExternalOnce).
      await dispatchHoldingLinkedin(input.proposalId, async () => {
        const runOutcome = await runResolvedSkill(
          skillRow,
          (data.input as Record<string, unknown> | undefined) ?? {},
          {
            userId,
            workspaceId: (data.workspaceId as string | undefined) ?? null,
            reviewedKeys: readReviewedKeys(data),
            askedAs: await askerOf(proposal, userId),
            sessionId: proposal.sessionId ?? null,
            provenance: {
              agentUserId: proposal.agentUserId ?? null,
              proposalId: input.proposalId,
            },
          }
        );
        if (runOutcome.kind !== "run") {
          const reason =
            runOutcome.kind === "deny"
              ? runOutcome.reason
              : runOutcome.kind === "error" || runOutcome.kind === "not_found"
                ? runOutcome.message
                : "unknown";
          logger.warn(
            {
              proposalId: input.proposalId,
              capabilityKind,
              capabilityId,
              reason,
            },
            "capability/run executor: skill/command run not delivered"
          );
          return {
            delivered: false,
            reason,
            // P1: an `error` outcome from a provider verb carries the scalars.
            errorClass:
              runOutcome.kind === "error" ? runOutcome.errorClass : undefined,
            providerRef:
              runOutcome.kind === "error" ? runOutcome.providerRef : undefined,
            held: runOutcome.kind === "error" ? runOutcome.held : undefined,
          };
        }
        skillRunResult = runOutcome.result;
        return { delivered: true };
      });
    }
    // Only the "skill"/"command" branch materializes a result (the "tool"
    // branch's own result handling is unchanged, pre-existing behavior).
    const materializedPayload =
      capabilityKind === "skill" || capabilityKind === "command"
        ? ({ ...data, runResult: skillRunResult } as unknown as Record<
            string,
            unknown
          >)
        : null;

    await transitionProposal(db, {
      to: ProposalStatus.APPROVED,
      set: {
        ...(materializedPayload ? { data: materializedPayload } : {}),
        reviewedBy: userId,
        reviewedAt: new Date(),
        updatedAt: new Date(),
      },
      where: eq(proposals.id, input.proposalId),
    });

    // Report to IS telemetry (fire-and-forget — never blocks)
    reportApproved(deps, proposal, input.proposalId);

    deps.emitProposalReviewed(
      input.proposalId,
      proposal.workspaceId,
      "approved",
      userId
    );
    return { success: true };
  };

  // ── capability.run (proposalType-only) — AGNOSTIC CAPABILITY LAST-MILE ───────
  // Re-entry for a `propose` verdict from POST /capabilities/execute (and any
  // other capability launcher): approve → run the backing skill through the SAME
  // post-gate runResolvedSkill the door uses (ONE kind-branch, two doors) so an
  // approved declarative/builtin verb routes to its correct tier. The gate
  // already ran when the proposal was created, so this does NOT re-gate; it
  // does re-check the skill is one the approver could run
  // (`loadApprovedRunnableSkill`). Idempotent: skip if already APPROVED.
  registerProposalExecutor({
    key: "capability.run",
    async execute(args) {
      const { proposal, payload, userId, input, deps } = args;
      const data = (proposal.data ?? {}) as Record<string, unknown>;
      // TWO PAYLOAD SHAPES ARRIVE UNDER THIS ONE KEY. The literal was unified to
      // CAPABILITY_RUN_PROPOSAL_TYPE ("capability.run"), so the tool-execute door
      // (external-dispatch.ts) now files `{capabilityKind, capabilityId, provider,
      // method, path, body}` here too — and resolve() tries the unregistered
      // "capability/capability.run" first, then lands on THIS proposalType-only
      // key. This executor only understood the `{skillId, parameters}` shape and
      // threw "requires skillId", so an approved tool run could never execute.
      // Hand the tool shape to the replay that already handles it, rather than
      // copying its at-most-once dispatch here.
      if (!data.skillId && typeof data.capabilityKind === "string") {
        return runCapabilityRunProposal(args);
      }
      // Stale-target preflight — before any at-most-once dispatch. Blocks
      // approving into a workspace the approver has left (phantom/lost-membership)
      // → the P1 recovery chip, no wasted provider call. See
      // assertApprovalTargetResolves.
      const targetFail = await assertApprovalTargetResolves(
        proposal.workspaceId ?? null,
        userId
      );
      if (targetFail) {
        throw attachFailureMeta(
          new TRPCError({
            code: "PRECONDITION_FAILED",
            message: `Couldn't apply — ${targetFail.message}.`,
          }),
          { errorClass: targetFail.errorClass }
        );
      }
      const skillId = data.skillId as string | undefined;
      const parameters = (data.parameters ?? {}) as Record<string, unknown>;

      if (!skillId) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "capability.run requires skillId in proposal data",
        });
      }

      const [alreadyDone] = await db
        .select({ status: proposals.status })
        .from(proposals)
        .where(eq(proposals.id, input.proposalId));
      if (alreadyDone?.status === ProposalStatus.APPROVED) {
        return { success: true, alreadyApproved: true };
      }

      // Route through the SAME post-gate runner the door uses, so an approved
      // `declarative`/`builtin` verb is executed by its correct tier instead of
      // being blindly shipped to the IS isolate. Load the row the runner needs.
      const skillRow = await loadApprovedRunnableSkill(
        skillId,
        userId,
        proposal.workspaceId ?? null,
        "capability.run skill"
      );

      // At-most-once external dispatch (hybrid policy — see dispatchExternalOnce).
      // not_found / deny are DEFINITE not-run → { delivered: false } releases the
      // claim so Retry re-runs; a throw from runResolvedSkill is ambiguous → the
      // claim is kept (no resend).
      let runResult: unknown;
      await dispatchHoldingLinkedin(input.proposalId, async () => {
        const runOutcome = await runResolvedSkill(skillRow, parameters, {
          userId,
          workspaceId: proposal.workspaceId ?? null,
          connectionSelector:
            (data.connectionSelector as ConnectionSelector | null) ?? null,
          reviewedKeys: readReviewedKeys(data),
          askedAs: await askerOf(proposal, userId),
          sessionId: proposal.sessionId ?? null,
          provenance: {
            agentUserId: proposal.agentUserId ?? null,
            proposalId: input.proposalId,
          },
        });
        if (runOutcome.kind === "not_found") {
          logger.warn(
            {
              proposalId: input.proposalId,
              skillId,
              reason: runOutcome.message,
            },
            "capability.run executor: skill not found"
          );
          return { delivered: false, reason: runOutcome.message };
        }
        if (runOutcome.kind === "deny") {
          logger.warn(
            {
              proposalId: input.proposalId,
              skillId,
              reason: runOutcome.reason,
            },
            "capability.run executor: run denied"
          );
          return { delivered: false, reason: runOutcome.reason };
        }
        if (runOutcome.kind === "error") {
          // The run REACHED its handler and FAILED (code sandbox success:false, or
          // a provider verb error envelope). This is a DEFINITE not-delivered →
          // release the at-most-once claim so Retry re-runs. Previously this rode
          // through as a `kind:"run"` carrying success:false, which BURNED the claim
          // (delivered:true) and left the failed send stuck as "delivered".
          logger.warn(
            {
              proposalId: input.proposalId,
              skillId,
              reason: runOutcome.message,
            },
            "capability.run executor: run failed"
          );
          return {
            delivered: false,
            reason: runOutcome.message,
            errorClass: runOutcome.errorClass,
            providerRef: runOutcome.providerRef,
            held: runOutcome.held,
          };
        }
        runResult = runOutcome.result;
        return { delivered: true };
      });

      // Workstream 1 (capability-run observability contract): a delivered run
      // reaching this point was, until now, unobservable — no correlationId,
      // no run-ledger row, no recall deposit. Stamp a correlationId (the join
      // key `listCapabilityRuns`/getRun's "capability" branch read) so the run
      // becomes listable + diagnosable, mirroring the capture pattern exactly.
      const correlationId = randomUUID();

      const materializedPayload = {
        ...payload,
        runResult,
      } as unknown as typeof payload;

      await transitionProposal(db, {
        to: ProposalStatus.APPROVED,
        set: {
          data: materializedPayload,
          correlationId,
          reviewedBy: userId,
          reviewedAt: new Date(),
          updatedAt: new Date(),
        },
        where: eq(proposals.id, input.proposalId),
      });

      // An approved PROPOSED start of an external agent's binding: record the
      // hand-off on its run from THIS execution's result, so the run is
      // tracked like a direct start (no-op for any other verb).
      if (runResult !== undefined) {
        await recordApprovedAgentStart({
          proposal,
          verbId: (data.verbId as string | null) ?? skillRow.name,
          parameters,
          result: runResult,
        });
      }

      // Emit the run's ONE timeline entry — correlationId-keyed, exactly like a
      // capture's ai_decision — so `diagnose(runId)`/getRun renders a timeline
      // instead of an empty activity list. Best-effort (emitAiDecision never
      // throws): a telemetry hiccup must not undo the already-delivered run.
      void emitAiDecision({
        action: "capability_run",
        userId,
        workspaceId: proposal.workspaceId,
        correlationId,
        data: {
          kind: "capability_run",
          skillId,
          verbId: (data.verbId as string | null) ?? null,
        },
      });

      // Recall deposit — the SAME door `remember_fact` uses to index a fact for
      // `ask`'s episodic substrate (`knowledgeRepository.saveFact`), not a
      // bespoke insert, so a capability run's result is recallable and shaped
      // like every other recall-indexed fact. Best-effort: embedding/index
      // failure must not undo the already-delivered run.
      try {
        let embedding: number[];
        try {
          const { generateEmbedding } = await import("@synap/ai-embeddings");
          embedding = await generateEmbedding(
            `Ran capability "${(data.verbId as string | null) ?? skillId}" → ${JSON.stringify(runResult).slice(0, 1000)}`
          );
        } catch {
          embedding = new Array(1536).fill(0);
        }
        await knowledgeRepository.saveFact({
          userId,
          fact: `Ran capability "${(data.verbId as string | null) ?? skillId}" → ${JSON.stringify(runResult).slice(0, 1000)}`,
          confidence: 0.9,
          embedding,
        });
      } catch (err) {
        logger.warn(
          { err, proposalId: input.proposalId, skillId },
          "capability.run executor: recall deposit failed (run kept delivered)"
        );
      }

      // Report to IS telemetry (fire-and-forget — never blocks)
      reportApproved(deps, proposal, input.proposalId);

      deps.emitProposalReviewed(
        input.proposalId,
        proposal.workspaceId,
        "approved",
        userId
      );
      return { success: true };
    },
  });

  // ── capability.install (Wave 3b) — MARKETPLACE INSTALL LAST-MILE ────────────
  // Materializes an agent-initiated `market.install` (always proposed — see
  // runMarketInstall's doc). Approval runs `applyMarketInstall` — the SAME
  // kind-routed applier the operator-direct path in the builtin verb handler
  // calls — so an approved agent install can never diverge from an operator's
  // own install. Idempotent per kind (each door's own natural key: capability
  // name+workspace, template packageSlug/proposalId, cell typeKey+workspaceId,
  // automation name+workspace) — re-approving a stale proposal converges.
  registerProposalExecutor({
    key: "capability.install",
    // Approving may write a secret grant: never from a stale device session.
    widensCredential: true,
    async execute({ proposal, payload, userId, input, deps }) {
      const data = (proposal.data ?? {}) as Record<string, unknown>;
      const slug = data.slug as string | undefined;
      const kind = data.kind as MarketInstallKind | undefined;
      if (!slug || !kind) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "capability.install requires slug and kind in proposal data",
        });
      }

      const [alreadyDone] = await db
        .select({ status: proposals.status })
        .from(proposals)
        .where(eq(proposals.id, input.proposalId));
      if (alreadyDone?.status === ProposalStatus.APPROVED) {
        return { success: true, alreadyApproved: true };
      }

      // The approver may install it where it lands (finding 15f4851e),
      // re-derived from the package as it is now: the install rung decided
      // on the reach stamped when it was filed, this is the backstop.
      await assertApproverMayInstall({
        userId,
        kind,
        slug,
        source: typeof data.source === "string" ? data.source : undefined,
        version: data.version as string | null | undefined,
        workspaceId: proposal.workspaceId ?? null,
      });

      const { guidesOff, ...installResult } = (await applyMarketInstall({
        kind,
        slug,
        // The source the proposal was filed against — the approval installs
        // that row, not whichever source happens to share the slug.
        source: typeof data.source === "string" ? data.source : undefined,
        // …and only the listing it disclosed: a source that changed the
        // package since is refused ("propose it again").
        proposedListingSha256:
          typeof data.listingSha256 === "string" ? data.listingSha256 : null,
        version: data.version as string | null | undefined,
        params: (data.params ?? {}) as Record<string, unknown>,
        userId,
        workspaceId: proposal.workspaceId ?? null,
        // The person approved an agent's install: their approval is the
        // presence for its READS only (founder 13 Dec 2026, card
        // tools-on-by-default on session 97983dfa); writes stay off.
        enableOnInstall: "reads",
        // A template's personalities: only the words its card showed are
        // written (founder, 26 Dec 2026, option A). A request filed before
        // the card showed them writes none.
        ...(kind === "template"
          ? {
              shownPersonalities: Array.isArray(data.personalities)
                ? (data.personalities as unknown[])
                : [],
            }
          : {}),
        // Approver is human authority — projectName mint is allowed here.
        projectId:
          typeof data.projectId === "string" ? data.projectId : undefined,
        projectName:
          typeof data.projectName === "string" ? data.projectName : undefined,
      })) as Record<string, unknown> & { guidesOff?: GuidesOff };

      const materializedPayload = {
        ...payload,
        installResult,
      } as unknown as typeof payload;

      await transitionProposal(db, {
        to: ProposalStatus.APPROVED,
        set: {
          data: materializedPayload,
          reviewedBy: userId,
          reviewedAt: new Date(),
          updatedAt: new Date(),
        },
        where: eq(proposals.id, input.proposalId),
      });

      // Report to IS telemetry (fire-and-forget — never blocks)
      reportApproved(deps, proposal, input.proposalId);

      deps.emitProposalReviewed(
        input.proposalId,
        proposal.workspaceId,
        "approved",
        userId
      );
      return { success: true, ...(guidesOff ? { guidesOff } : {}) };
    },
  });

  // ── capability.enable (Wave 3b) — DRAFT → APPROVED, via the EXISTING gate ───
  // (P2.2-b): approver scope mirrors `skills.setApproved` exactly (workspace
  // owner, or pod-admin for a pod-wide skill) — this executor is a thin call
  // through that already-gated path, no new authority model. Filed by
  // `proposeCapabilityEnable` (services/capabilities/propose-capability-enable.ts)
  // — one request per PACK, so `data.skillIds` lists every draft verb of it;
  // the single `data.skillId` is still accepted.
  registerProposalExecutor({
    key: "capability.enable",
    async execute({ proposal, payload, userId, input, deps }) {
      const data = (proposal.data ?? {}) as Record<string, unknown>;
      const idsOf = (v: unknown) =>
        Array.isArray(v)
          ? v.filter((id): id is string => typeof id === "string")
          : [];
      const skillIds = Array.isArray(data.skillIds)
        ? idsOf(data.skillIds)
        : typeof data.skillId === "string"
          ? [data.skillId]
          : [];
      const toolIds = idsOf(data.toolIds);
      if (skillIds.length === 0 && toolIds.length === 0) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message:
            "capability.enable requires skillIds or toolIds in proposal data",
        });
      }

      const [alreadyDone] = await db
        .select({ status: proposals.status })
        .from(proposals)
        .where(eq(proposals.id, input.proposalId));
      if (alreadyDone?.status === ProposalStatus.APPROVED) {
        return { success: true, alreadyApproved: true };
      }

      // Tools in the pack go through `tools.setApproved` — same owner/pod-admin
      // gate, re-derived from each tool's own workspace. First, so that a tool
      // whose address changed since the request was filed stops it here.
      const digests = (data.digests ?? {}) as Record<string, string>;
      if (toolIds.length > 0) {
        const { toolsRouter } = await import("../../tools.js");
        const toolsCaller = toolsRouter.createCaller({
          db,
          authenticated: true as const,
          userId,
          // capability.enable is a sensitive approval: its proof was checked
          // by applyProposalApproval, so setApproved does not ask again.
          presenceChecked: "applyProposalApproval",
          workspaceId: proposal.workspaceId ?? null,
        });
        for (const id of toolIds) {
          await toolsCaller.setApproved({
            id,
            approved: true,
            digest: digests[id],
          });
        }
      }
      // Reuse setApproved AS-IS: it re-derives the approver's role from the
      // skill's OWN workspace, so the proposal review IS the gate — the
      // approving user must already be able to call setApproved directly.
      const { skillsRouter } = await import("../../skills.js");
      const caller = skillsRouter.createCaller({
        db,
        authenticated: true as const,
        userId,
        // capability.enable is a sensitive approval: its proof was checked
        // by applyProposalApproval, so setApproved does not ask again.
        presenceChecked: "applyProposalApproval",
        workspaceId: proposal.workspaceId ?? null,
      });
      for (const id of skillIds) {
        await caller.setApproved({ id, approved: true });
      }

      const materializedPayload = {
        ...payload,
        enabled: true,
        enabledSkillIds: skillIds,
        enabledToolIds: toolIds,
      } as unknown as typeof payload;

      await transitionProposal(db, {
        to: ProposalStatus.APPROVED,
        set: {
          data: materializedPayload,
          reviewedBy: userId,
          reviewedAt: new Date(),
          updatedAt: new Date(),
        },
        where: eq(proposals.id, input.proposalId),
      });

      // Report to IS telemetry (fire-and-forget — never blocks)
      reportApproved(deps, proposal, input.proposalId);

      deps.emitProposalReviewed(
        input.proposalId,
        proposal.workspaceId,
        "approved",
        userId
      );
      return { success: true };
    },
  });

  // NOTE (W3b): the `connector.action.trigger` executor (Nango named-action 3rd
  // path) was RETIRED. The agnostic `provider.action` executor below + the shared
  // `triggerProviderAction()` dispatcher (Nango `proxyRequest`) is the ONE governed
  // external-action door — there is no separate named-action path to keep in sync.

  // ── capability/run — CAPABILITY-EXECUTION LAST-MILE (Wave 3a) ────────────────
  // Materializes a `propose`/`propose-each` verdict from rung 2.6: on approval,
  // RE-ENTER the same execute path the auto-path uses, so approve-path and
  // auto-path share ONE execution impl. Mirrors provider.action: idempotent
  // (skip if already APPROVED), flips APPROVED + emitProposalReviewed.
  //
  // ── The `alreadyApproved` bypass contract (for Wave 3b) ──────────────────────
  // The chokepoint Wave 3b wires (triggerProviderAction / skill-execute /
  // automation nodes) calls `gateCapabilityExecution()` FIRST. On the auto path
  // the gate returns `{ decision: "run" }` and the chokepoint dispatches inline.
  // On the propose path the gate returns `{ decision: "propose", … }`, a
  // `capability/run` proposal is created, and THIS executor runs on approval —
  // re-entering the SAME dispatch. To stop the re-entry from proposing a SECOND
  // time, the chokepoint's execute input MUST carry an `alreadyApproved: true`
  // (a.k.a. `bypassGovernance`) flag that SHORT-CIRCUITS the gate to `run`. The
  // contract Wave 3b must honor:
  //   • input field name: `alreadyApproved?: boolean` on the capability-execute
  //     call (and `sourceProposalId?: string` for audit).
  //   • when `alreadyApproved === true`, the chokepoint SKIPS
  //     `gateCapabilityExecution()` entirely and dispatches directly — exactly
  //     once — so an approved proposal never loops back into a new proposal.
  //   • only THIS executor (and the auto `run` decision) may set it true; no
  //     external caller may supply it.
  registerProposalExecutor({
    key: "capability/run",
    execute: runCapabilityRunProposal,
  });

  // ── capability / renderer.set ───────────────────────────────────────────────
  // Materializes an approved "bind a capability renderer page-set" proposal via
  // the SAME shared write path the governed tRPC route uses on operator
  // auto-apply. Without this the proposal would fall to the `*/*` catch-all,
  // which emits a `.validated` event but never writes the renderer. The gate
  // (capabilities.setRenderer) stores `{ capabilityId, scope, pages }` under
  // `proposal.data.data`, so approval has EVERYTHING it needs to apply the
  // binding — not a `{id}`-only gate that no-ops. Clone of profile/renderer.set.
  registerProposalExecutor({
    key: "capability/renderer.set",
    async execute({ proposal, userId, input, deps }) {
      const innerData = ((proposal.data as Record<string, unknown>)?.data ??
        {}) as Record<string, unknown>;
      const capabilityId = innerData.capabilityId as string | undefined;
      const pages = innerData.pages as CapabilityRendererPage[] | undefined;
      const scope =
        (innerData.scope as "workspace" | "capability" | undefined) ??
        "workspace";
      if (!capabilityId || !Array.isArray(pages)) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "Renderer proposal is missing capabilityId/pages",
        });
      }

      // Idempotency: skip if already materialized.
      const [alreadyDone] = await db
        .select({ status: proposals.status })
        .from(proposals)
        .where(eq(proposals.id, input.proposalId));
      if (alreadyDone?.status === ProposalStatus.APPROVED) {
        return { success: true, alreadyApproved: true };
      }

      if (scope === "capability") {
        const [cap] = await db
          .select({
            workspaceId: capabilities.workspaceId,
            createdBy: capabilities.createdBy,
          })
          .from(capabilities)
          .where(eq(capabilities.id, capabilityId))
          .limit(1);
        if (!cap) {
          throw new TRPCError({
            code: "NOT_FOUND",
            message: "Capability not found",
          });
        }
        await assertMayWriteCapabilityDefault(userId, cap);
      }

      await setCapabilityRenderer({
        userId,
        workspaceId: proposal.workspaceId,
        capabilityId,
        pages,
        scope,
      });

      await transitionProposal(db, {
        to: ProposalStatus.APPROVED,
        set: {
          reviewedBy: userId,
          reviewedAt: new Date(),
          updatedAt: new Date(),
        },
        where: eq(proposals.id, input.proposalId),
      });

      // Report to IS telemetry (fire-and-forget — never blocks)
      reportApproved(deps, proposal, input.proposalId);

      deps.emitProposalReviewed(
        input.proposalId,
        proposal.workspaceId,
        "approved",
        userId
      );
      return { success: true };
    },
  });

  // ── capability / attach ──────────────────────────────────────────────────
  // `capabilityContainers.addPart` (routers/capability-containers.ts:377) —
  // attaching a tool/skill/playbook/automation into a Capability container.
  //
  // WHY IT PROPOSES: `capability.attach` is not in DEFAULT_AUTO_APPROVE, so an
  // agent asking to join a part to a bundle falls to rung 9. The router's own
  // comment names that path explicitly ("the 'agent asks to join' proposal
  // path"), so this door is reached BY DESIGN, not by accident.
  //
  // WHAT APPROVAL USED TO DO: nothing. `capability` is not a materializer
  // subject, so the `*/*` catch-all's honesty gate threw NOT_IMPLEMENTED and
  // the reviewer could never apply the attach at all.
  //
  // PAYLOAD (checked at the gate, not assumed): it stores the COMPLETE
  // argument set — `{ capabilityId, partType, partId }` — which is exactly the
  // required half of `addPart`'s input. Nothing needed is missing.
  //
  // ⚠️ targetId IS NOT THE SUBJECT. The gate stamps no `data.id`, so
  // `permission-check.ts` falls back to `randomUUID()` for `targetId`. Reading
  // it would attach nothing, or the wrong thing. Deliberately not read.
  //
  // WHY REPLAY THE ROUTER rather than insert the `links` row here: `addPart`
  // is not one insert. Before it writes it re-runs (a) the POD-SCOPE FLOOR —
  // a pod-wide container (`workspaceId === null`) not created by the caller
  // requires `requirePodAdmin` — and (b) the PART VISIBILITY check
  // (`userVisibleWhere(partTable.workspaceId, …)`). Both are authorization,
  // and both must be evaluated for the APPROVER at APPROVAL TIME: the approver
  // is a different principal than the requester, and the part may have been
  // deleted or re-scoped since the proposal was filed. A hand-written insert
  // here would step past both floors — the exact widening this codebase's
  // `governance-gate-is-not-an-authz-floor` lesson records.
  //
  // IDENTITY: acts as the APPROVER, deliberately. `agentUserId` is NOT
  // forwarded: passing it would re-enter the agent branch of
  // `checkPermissionOrPropose` and file a SECOND proposal, which
  // `assertApplied` would then convert into a FORBIDDEN. The approver is the
  // authority here; the proposal row still records the real author.
  registerProposalExecutor({
    key: "capability/attach",
    async execute({ proposal, userId, input, deps }) {
      const raw = (proposal.data ?? {}) as Record<string, unknown>;
      const inner = (raw.data ?? {}) as Record<string, unknown>;
      const capabilityId =
        (inner.capabilityId as string | undefined) ??
        (raw.capabilityId as string | undefined);
      const partId =
        (inner.partId as string | undefined) ??
        (raw.partId as string | undefined);
      const partType =
        (inner.partType as string | undefined) ??
        (raw.partType as string | undefined);
      if (!capabilityId || !partId || !partType) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message:
            "Capability attach proposal is missing the capability, part type " +
            "or part id — it cannot be applied.",
        });
      }

      // Idempotency: approve is not status-guarded before dispatch. (The insert
      // is itself `onConflictDoNothing` on the link's unique tuple, so a re-run
      // is harmless — the guard keeps the shape identical to every sibling.)
      const [alreadyDone] = await db
        .select({ status: proposals.status })
        .from(proposals)
        .where(eq(proposals.id, input.proposalId));
      if (alreadyDone?.status === ProposalStatus.APPROVED) {
        return { success: true, alreadyApproved: true };
      }

      const { capabilityContainersRouter } =
        await import("../../capability-containers.js");
      const capCaller = capabilityContainersRouter.createCaller({
        db,
        authenticated: true as const,
        userId,
        ...(proposal.workspaceId ? { workspaceId: proposal.workspaceId } : {}),
      } as unknown as Context);

      // The replay must APPLY, never re-propose — see `assertApplied`.
      assertApplied(
        await capCaller.addPart({
          capabilityId,
          partId,
          partType: partType as Parameters<
            typeof capCaller.addPart
          >[0]["partType"],
        })
      );

      await transitionProposal(db, {
        to: ProposalStatus.APPROVED,
        set: {
          reviewedBy: userId,
          reviewedAt: new Date(),
          updatedAt: new Date(),
        },
        where: eq(proposals.id, input.proposalId),
      });

      reportApproved(deps, proposal, input.proposalId);

      deps.emitProposalReviewed(
        input.proposalId,
        proposal.workspaceId,
        "approved",
        userId
      );
      return { success: true };
    },
  });

  // ── capability / delete ───────────────────────────────────────────────────
  // An AI's uninstall of a capability (`DELETE /capabilities/containers/:id`,
  // tRPC `capabilities.uninstall` and `containers.delete`). Approval replays
  // `containers.delete` as the APPROVER: its owner / pod-admin floor runs
  // again for them, then the uninstall itself (links, orphaned tools and
  // skills, the container, its connections). A re-approve finds the row gone.
  // PAYLOAD: flat `data: { id, name, toolsRemoved, skillsRemoved }`, nested at
  // `data.data`; `proposal.targetId` holds the same id.
  registerProposalExecutor({
    key: "capability/delete",
    async execute({ proposal, userId, input, deps }) {
      const raw = (proposal.data ?? {}) as Record<string, unknown>;
      const inner = (raw.data ?? {}) as Record<string, unknown>;
      const capabilityId =
        (inner.id as string | undefined) ??
        (raw.id as string | undefined) ??
        proposal.targetId;
      if (!capabilityId) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "Capability uninstall proposal is missing the capability id",
        });
      }

      const [alreadyDone] = await db
        .select({ status: proposals.status })
        .from(proposals)
        .where(eq(proposals.id, input.proposalId));
      if (alreadyDone?.status === ProposalStatus.APPROVED) {
        return { success: true, alreadyApproved: true };
      }

      const { capabilityContainersRouter } =
        await import("../../capability-containers.js");
      const capCaller = capabilityContainersRouter.createCaller({
        db,
        authenticated: true as const,
        userId,
        ...(proposal.workspaceId ? { workspaceId: proposal.workspaceId } : {}),
      } as unknown as Context);

      // The replay must APPLY, never re-propose — see `assertApplied`.
      assertApplied(await capCaller.delete({ id: capabilityId }));

      await transitionProposal(db, {
        to: ProposalStatus.APPROVED,
        set: {
          reviewedBy: userId,
          reviewedAt: new Date(),
          updatedAt: new Date(),
        },
        where: eq(proposals.id, input.proposalId),
      });

      reportApproved(deps, proposal, input.proposalId);

      deps.emitProposalReviewed(
        input.proposalId,
        proposal.workspaceId,
        "approved",
        userId
      );
      return { success: true };
    },
  });

  // ── capability / create ───────────────────────────────────────────────────
  // Before the payload widening this gate stored `{ name }` alone, losing
  // `description` AND the workspace SCOPE — so an approved proposal would have
  // materialized the documented "empty shell": an unscoped, undescribed
  // capability. It now carries the full insert shape.
  //
  // NO PROCEDURE TO REPLAY: the direct path is a single `resolveOrCreateContainer`
  // with NO side effects — no owed fact, no log row, no
  // grant seeding (unlike `tool/create`, which seeds one). Mirroring the insert
  // is therefore complete, not a shortcut. Deliberately NOT adding an emit here
  // that the direct path does not fire: an approval must reproduce the direct
  // write, not improve on it, or the two paths diverge.
  //
  // ⚠️ targetId trap: this gate stores NO `id`, so `permission-check.ts` fell
  // back to `randomUUID()` for `proposal.targetId`. That id names NOTHING. The
  // reflexive `inner.id ?? raw.id ?? proposal.targetId` would hand a random uuid
  // to the insert. It is a CREATE, so no id is read at all — the row mints its
  // own, exactly as the direct path does.
  //
  registerProposalExecutor({
    key: "capability/create",
    async execute({ proposal, userId, input, deps }) {
      const raw = (proposal.data ?? {}) as Record<string, unknown>;
      const inner = (raw.data ?? raw ?? {}) as Record<string, unknown>;
      const name = inner.name as string | undefined;
      if (!name || typeof name !== "string" || name.trim() === "") {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "Capability proposal is missing name",
        });
      }

      // Idempotency: the insert mints a fresh id each run, so a re-approve
      // without this guard would double-create.
      const [alreadyDone] = await db
        .select({ status: proposals.status })
        .from(proposals)
        .where(eq(proposals.id, input.proposalId));
      if (alreadyDone?.status === ProposalStatus.APPROVED) {
        return { success: true, alreadyApproved: true };
      }

      // Workspace lens from the STORED payload (`null` = pod-wide, which is a
      // legitimate reviewed value here — not a missing one).
      const wsLens =
        (inner.workspaceId as string | null | undefined) ??
        proposal.workspaceId ??
        null;

      // Container ADDRESS (0242). Stored by the gate alongside name/description/
      // scope; dropping it here would materialize an UNADDRESSED container and
      // the next apply would mint a clone — the same class of defect as the
      // "empty shell" the payload widening fixed.
      const templateKey =
        typeof inner.templateKey === "string" && inner.templateKey.trim() !== ""
          ? inner.templateKey
          : null;

      // ONE door (`resolveOrCreateContainer`): the 0242 address index makes a
      // bare insert throw 23505 BEFORE the status update below — an opaque 500
      // on a proposal that could then never be approved. Resolving the address
      // first turns an approved duplicate into a reuse.
      // The declared container config the person approved (computer blocks
      // included): dropping it materialized a container no installation
      // request could use (NOT_INSTALLABLE, dogfood 2026-11-08).
      const metadata =
        inner.metadata &&
        typeof inner.metadata === "object" &&
        !Array.isArray(inner.metadata)
          ? (inner.metadata as Record<string, unknown>)
          : undefined;

      const owner = await ownerOfProposal(db, proposal, userId);
      await resolveOrCreateContainer(db, {
        workspaceId: wsLens,
        createdBy: owner.ownerId,
        agentUserId: owner.agentUserId,
        name,
        description: (inner.description as string | null) ?? undefined,
        templateKey,
        // The column is the address; its metadata twin never disagrees.
        ...(metadata
          ? {
              metadata: {
                ...metadata,
                ...(templateKey ? { templateKey } : {}),
              },
            }
          : {}),
      });

      await transitionProposal(db, {
        to: ProposalStatus.APPROVED,
        set: {
          reviewedBy: userId,
          reviewedAt: new Date(),
          updatedAt: new Date(),
        },
        where: eq(proposals.id, input.proposalId),
      });

      reportApproved(deps, proposal, input.proposalId);

      deps.emitProposalReviewed(
        input.proposalId,
        proposal.workspaceId,
        "approved",
        userId
      );
      return { success: true };
    },
  });
}
