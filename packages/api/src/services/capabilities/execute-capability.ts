/**
 * Capability execution — ONE shared core for "launch a registered capability".
 *
 * Resolves a capability VERB (verbId = backing skill name) or a skillId to its
 * skill, runs `gateCapabilityExecution`, and on `run` hands a code skill to the
 * one skill door (`runSkill`). Returns a discriminated result the callers map to their
 * own shape:
 *   - Hub REST `POST /capabilities/execute` → HTTP 200/202/403/404
 *   - MCP tool `run_capability` → a text result
 *
 * Identity: OPERATOR/owner run (no agentUserId) — the bearer who applied the
 * capability owns the skill → owner-bypass runs it; a non-owner/unapproved skill
 * routes to `propose`. (Agent-initiated runs flow through the IS agent loop, not
 * this door.) A DRAFT skill is denied for everyone (approval gate) — enable it
 * first via `POST /skills/:id/approve`.
 *
 * ACK INTEGRITY (C1): the result carries `ackState` (`applied` for a run, `proposed`
 * for a queued run, `duplicate-ignored` for an idempotent replay) so a caller can
 * tell a fresh run from a governed queue from a re-submit. BOTH irreversible paths
 * are now at-most-once:
 *   - the PROPOSAL path via `dispatchExternalOnce` (CAS on
 *     `proposals.external_dispatched_at`) at approval;
 *   - the DIRECT-run path (owner/granted, no proposal) via a `capability_run_receipts`
 *     CAS claim (migration 0219) — an EXTERNAL-send verb claims a receipt keyed on
 *     the idempotency key BEFORE the effect, so a client-perceived-failure retry
 *     replays the stored result instead of firing a second real send. The failure
 *     policy mirrors dispatchExternalOnce (release on definite-not-delivered,
 *     keep-claim on an ambiguous throw). READ-only verbs AND local builtin writes
 *     skip the receipt (a repeated read is harmless; a local write must not be
 *     content-hash-collapsed — see `capabilityVerbHasExternalEffect`). An explicit
 *     idempotency key claims STRICTLY (permanent); a derived content-hash key
 *     claims WINDOWED (so a later identical run is not blocked forever).
 */

import { withoutGuidesTold } from "./guides-left-off.js";
import {
  enhanceFor,
  type LimitEnhance,
} from "../access-requests/limit-enhance.js";
import {
  db,
  skills,
  links,
  eq,
  and,
  isNull,
  desc,
  drizzleSql,
  knowledgeRepository,
  capabilityRunReceipts,
  getWorkspaceMembership,
} from "@synap/database";
import { randomUUID } from "crypto";
import {
  humanizeToken,
  isKnownToolName,
  nounInSentence,
  resolveDoNotContactRefusal,
  resolveGovernanceRungLabel,
  resolveObjectNoun,
  resolveToolLabel,
} from "@synap-core/types/vocabulary";
import {
  capabilityRunReasoning,
  describeEntityVerbRun,
  describeVerbRun,
  entityVerbRunTarget,
  type EntityVerbRunSubject,
} from "@synap-core/types/proposals/capability-run";

/**
 * A one-line, human-readable description of a proposed capability run.
 *
 * Reads only what the payload already carries. `market.install` gets the
 * package named because that is the row a reviewer most needs to read at a
 * glance — the marketplace's whole promise is that an install proposes and the
 * human approves, which is meaningless if the queue row does not say WHICH
 * package. Every other verb degrades to the tool door's words for its id
 * (`resolveToolLabel`) rather than to nothing — never to the raw id.
 *
 * The kind noun comes from the vocabulary SSOT (`cell` renders as **Card**,
 * `workflow` as **Automation**) — never a hand-written label map.
 */
export function describeCapabilityRun(
  verbId: string | null,
  parameters: Record<string, unknown>,
  /**
   * A core ENTITY verb run (`entity.delete`, `entity.update`) is titled as the
   * action on its object — `Delete Question "GRP #3"` — not "Run entity.delete".
   * The subject is resolved by the caller, FLOORED to what the proposer may see
   * (`resolveEntityVerbRunSubject`); absent, the title still names the action.
   */
  entitySubject?: EntityVerbRunSubject | null
): string {
  if (!verbId) return "Run capability";

  const entityRun = entityVerbRunTarget(verbId, parameters);
  if (entityRun) return describeEntityVerbRun(entityRun.action, entitySubject);

  // A ship verb names its act from its arguments ("Merge app-bases#12 into
  // main at a524c103"), the heading every surface reads (decision 4d6d7922).
  const verbRun = describeVerbRun(verbId, parameters);
  if (verbRun) return verbRun.title;

  if (verbId === "market.install") {
    const slug = typeof parameters.slug === "string" ? parameters.slug : null;
    const kind = typeof parameters.kind === "string" ? parameters.kind : null;
    // `resolveObjectNoun` falls back to `humanizeToken`, so an unknown kind
    // still reads as words rather than leaking a raw token.
    const noun = kind ? resolveObjectNoun(kind) : null;
    if (slug && noun) return `Install ${noun} "${slug}"`;
    if (slug) return `Install package "${slug}"`;
  }

  // Never the raw tool id ("Run fal_generate_image"): the tool door's words.
  // A known tool is its own verb phrase ("Create entity"); any other reads as
  // "Run fal generate image". Dots are word breaks here — `humanizeToken`
  // keeps only the last dotted segment, which would turn `gmail.send` into
  // "Run send".
  const tool = verbId.replace(/\./g, "_");
  const label = resolveToolLabel(tool, "imperative");
  return isKnownToolName(tool) ? label : `Run ${nounInSentence(label)}`;
}

import { createLogger } from "@synap-core/core";

import { resolveWriteIdempotencyKey } from "../../utils/write-door-idempotency.js";

import { emitAiDecision } from "../../utils/ai-feedback-events.js";
import { gateCapabilityExecution } from "./gate-capability-execution.js";
// Straight from the package, not the shim: the shim is what unit tests mock.
import {
  approvalRefusesRun,
  TRIAL_RUN_WRITE_REFUSED,
} from "@synap/capability-gate";
import { DENIED_BY_RULE } from "@synap/governance-policy";
import { runSkill } from "../skills/run-skill.js";
import { executeProviderVerb } from "./execute-provider-verb.js";
import { isProposedEnvelope } from "./proposed-envelope.js";
import {
  applyVerbWriteBack,
  type VerbWriteBackReport,
} from "./verb-write-back.js";
import {
  BUILTIN_VERBS,
  DE_ESCALATION_BUILTIN_VERBS,
  FILES_FOR_REVIEW_BUILTIN_VERBS,
  READ_ONLY_BUILTIN_VERBS,
  readRecipeRunAtAsk,
  resolveBuiltinParamAliases,
} from "./builtin-verbs.js";
import { RUN_RECIPE_VERB } from "../host-jobs/hosted-verb-rules.js";
import { filingRefusalOf } from "../proposals/can-apply.js";
import { declaredReadOnly, readCallSendsBody } from "./capability-drift.js";
import { holdDeclaredRunMedia } from "./run-media.js";
import { declaredProposeOnly } from "@synap-core/types/proposals";
import { meterCapabilityRun } from "./capability-metering.js";
import { PERSON_CAN_JUDGE, isCheckRun, verbInCheck } from "./check-scope.js";
import { checkRefusal } from "./check-verbs.js";
import {
  checkVerbParameters,
  describeParameterRepair,
  type ParameterRepair,
} from "./validate-verb-parameters.js";
import {
  reviewedKeysFor,
  type ConnectionSelector,
  type FailureErrorClass,
} from "../../connectors/external-dispatch.js";
import type { Asker } from "../../connectors/askers-account.js";
import type { ReviewedKeys } from "../../connectors/reviewed-keys.js";
import {
  createPendingProposal,
  resolveActingChannelId,
} from "../../utils/permission-check.js";
import { openLink } from "../../utils/deep-links.js";
import {
  capabilityNextAction,
  type CapabilityNextAction,
} from "./capability-enable-link.js";
import { answeringSkillOrder, answeringSkillsWhere } from "./verb-skill.js";
import type { IntentRequestRecord } from "./intent-actions.js";
import type { HeldSend } from "../channels/held-sends.js";
import { isFailureErrorClass } from "@synap-core/types/failures";
import { describeIntentRun } from "./intent-input.js";
import { resolveEntityVerbRunSubject } from "./capability-run-subject.js";
import {
  proposeCapabilityEnable,
  type CapabilityEnableOffer,
} from "./propose-capability-enable.js";
import { CAPABILITY_RUN_PROPOSAL_TYPE } from "../proposals/proposal-class.js";
import { isQueuedBoxRunResult } from "../box-runs/box-runs.js";
import { isQueuedHostVerbResult } from "../host-jobs/hosted-verbs.js";
import { capErrorMessage } from "../connection-health/notify-connector-unhealthy.js";
import type { WriteAckState } from "../../utils/write-door-idempotency.js";
import {
  checkPodFilesAtAsk,
  describePodFileSend,
  requiredToolIdsOf,
  resolvePodFilesAtRun,
  verbToolLabel,
} from "./file-parameters.js";
import { refuseFlaggedCapabilityRecipient } from "./send-recipient-consent.js";
import { isVerbRefusal } from "./verb-refusal.js";
import {
  liveSourceVerbColumn,
  refuseLiveSourceVerb,
} from "../event-sync/live-verbs.js";
import {
  describeComputeStart,
  readComputeRun,
} from "../compute/compute-contract.js";
import {
  closeComputeLeaseOnRelease,
  openComputeLease,
  resolveReleaseVerb,
  settleComputeLease,
} from "../compute/compute-leases.js";

const logger = createLogger({ module: "execute-capability" });

export type ExecuteCapabilityResult =
  | {
      kind: "run";
      skillId: string;
      result: unknown;
      ackState: WriteAckState;
      /**
       * Observability handle for a DIRECT run (owner-bypass / read-only builtin /
       * governance-auto-granted agent). The run emits a `capability_run`
       * ai_decision event keyed by this correlationId — the SAME join key the
       * `capability.run` approve-executor stamps — so a direct run is listable via
       * `listCapabilityRuns`, has a getRun timeline, and is `diagnose(id)`-able.
       * Best-effort: absent only if the (swallowed) emit could not produce one.
       */
      correlationId?: string;
    }
  | { kind: "dry-run"; skillId: string }
  | {
      kind: "proposed";
      proposalId: string;
      reviewUrl: string;
      ackState: WriteAckState;
      /**
       * A SELF-GATED verb's own answer, beside the proposal it filed (what
       * `pod_hygiene.propose_pack` filed, refused and suppressed). Absent for a
       * generic capability.run proposal: nothing ran.
       */
      result?: unknown;
    }
  | {
      kind: "deny";
      reason: string;
      /**
       * A typed refusal the caller can branch on: `DENIED_BY_RULE` = a
       * person's stored "Never" on this capability for this agent (0381).
       * Such a refusal carries no `enable`: enabling would not fix it.
       * A recipe run refused when filed carries its run's own code
       * (`UNKNOWN_RECIPE`, `BAD_PARAMS`; `recipeRunRefusalAtFiling`), and the
       * sentence names the fix.
       */
      reasonCode?: string;
      /**
       * ATTEMPT moment: WHAT to enable and WHERE, as a clickable link the agent
       * can hand straight to the human. The refusal already knew the cause; it
       * just had no way to make it actionable — 0 of 11 containers on the live
       * pod are approved, so this is the wall every run hits today.
       *
       * A deny from this gate is an approval problem (a dead connection
       * surfaces as `kind:"error"` with `errorClass:"no_connection"`, which
       * carries its own `connect` block) — the two fixes stay distinct —
       * except a person's "Never" (`reasonCode`), which nothing but that
       * person can lift.
       */
      enable?: CapabilityNextAction;
      /**
       * AGENT callers only, on a not-enabled refusal: the enable request filed
       * for this capability's pack (or why it could not be). Its
       * `originalActionRan: false` is the explicit "this did not run" — the
       * request, once approved, enables the pack; it never runs the action.
       */
      enableProposal?: CapabilityEnableOffer;
    }
  // A run that REACHED its handler and FAILED (a code skill's sandbox returned
  // success:false, or a declarative provider verb returned an error envelope).
  // The ONE failure channel: callers must NOT dig a success:false envelope out of
  // a `kind:"run"` result — a failed run is `kind:"error"`, never `kind:"run"`.
  // P1: `errorClass`/`providerRef` ride ALONGSIDE the human message (set when the
  // failure came from a provider dispatch; absent for sandbox/config failures).
  | {
      kind: "error";
      message: string;
      errorClass?: FailureErrorClass;
      providerRef?: string;
      /** A `rate_limited` provider failure: when it said to try again (ISO). */
      retryAt?: string;
      /** A `provider_setup` provider failure: its own fix link (on its domain). */
      setupUrl?: string;
      /**
       * A builtin verb's own refusal code (`VerbRefusal.code`: `PDF_ENGINE_OFF`,
       * `UNKNOWN_RECIPE`, …) for a program to branch on, as a deny's
       * `reasonCode`; never written into `message`.
       */
      reasonCode?: string;
      /**
       * CONNECTION moment: a `no_connection` / `auth` failure means the
       * container is fine and the ACCOUNT is not — a different fix from the
       * approval `deny` above, so it says `connect`, never `enable`.
       */
      enable?: CapabilityNextAction;
      /**
       * ARGUMENT moment: the call did not match the verb's DECLARED schema, so
       * nothing was proposed and nothing ran. Structured on purpose — a generic
       * "invalid arguments" string is not repairable by the caller, and the
       * caller here is usually an LLM. Present ONLY on that refusal; see
       * `validate-verb-parameters.ts`.
       */
      repair?: ParameterRepair;
    }
  | {
      kind: "not_found";
      message: string;
      /**
       * LIMIT moment: no capability by that name here, so the pod can grow:
       * search the marketplace and offer the install (`limit-enhance.ts`).
       * Absent on a not_found that is no limit (no verb named, a broken
       * installation).
       */
      enhance?: LimitEnhance;
    };

/**
 * Resolve the "where do I fix this" block for a skill that was just refused.
 *
 * The container is derived per read from the `member_of` edges through
 * `loadContainerRefs` — the SAME batched resolver the registry uses, under the
 * SAME `userVisibleWhere` lens, so a refusal can never name a container the
 * caller cannot see. `containerName` is the label the human reads on the card;
 * the raw UUID only ever rides inside the href.
 *
 * Best-effort by construction: a brick in NO container yields a block with a
 * hint and no `url` (there is no card to open, and a link to a route that
 * resolves to nothing is worse than none), and a lookup failure degrades to
 * `undefined` rather than turning a refusal into a 500.
 */
async function resolveRefusalBlock(input: {
  skillId: string;
  skillName: string;
  userId: string;
  /** `enable` = unapproved capability. `connect` = approved, dead account. */
  reason: "enable" | "connect";
  provider?: string;
}): Promise<CapabilityNextAction | undefined> {
  try {
    const { loadContainerRefs, containerMemberKey } =
      await import("./capability-registry.js");
    const refs = await loadContainerRefs({
      toolIds: [],
      skillIds: [input.skillId],
      userId: input.userId,
    });
    const container = refs.get(containerMemberKey("skill", input.skillId));
    const name = container?.name ?? input.skillName;
    return input.reason === "connect"
      ? capabilityNextAction(
          "needs_connection",
          name,
          {
            required: true,
            kind: "provider",
            state: "missing",
            ...(input.provider ? { provider: input.provider } : {}),
          },
          container?.id ?? null
        )
      : capabilityNextAction("draft", name, undefined, container?.id ?? null);
  } catch (err) {
    logger.warn(
      { err, skillId: input.skillId },
      "enable-link resolution failed"
    );
    return undefined;
  }
}

/**
 * CONNECTION moment. A run that reached its handler and failed with
 * `errorClass: "no_connection"` / `"auth"` is NOT an approval problem — the
 * container is enabled and the ACCOUNT is dead or absent. Attach a `connect`
 * block so the refusal names the right fix; `enable` would send the human to
 * toggle something that is already on.
 *
 * Only these two classes. `transient` is a retry, `provider`/`target_missing` are
 * the verb's own business failure, and `permission` is a grant denial the gate
 * already owns — inventing a connect link for any of them would be a costume.
 */
async function attachConnectBlock(
  result: ExecuteCapabilityResult,
  skillRow: { id: string; name: string },
  userId: string,
  ctx: { workspaceId: string | null; verbId: string | null }
): Promise<ExecuteCapabilityResult> {
  if (
    result.kind !== "error" ||
    result.enable ||
    (result.errorClass !== "no_connection" && result.errorClass !== "auth")
  ) {
    return result;
  }
  const enable = await resolveRefusalBlock({
    skillId: skillRow.id,
    skillName: skillRow.name,
    userId,
    reason: "connect",
    ...(result.providerRef ? { provider: result.providerRef } : {}),
  });
  // The HUMAN-facing half of the refusal (see recordRefusedCapabilityRun). A
  // dead account is a DIFFERENT fix from an unapproved container, so it records
  // `not_connected` — never `not_approved`.
  await recordRefusedCapabilityRun({
    userId,
    workspaceId: ctx.workspaceId,
    skillId: skillRow.id,
    verbId: ctx.verbId,
    refusalReason: "not_connected",
    reason: result.message,
    enable,
  });
  return enable ? { ...result, enable } : result;
}

/** WHY a capability refusal happened — the three fixes are NOT interchangeable. */
export type CapabilityRefusalReason =
  /** The container/verb is installed but not approved → enable it. */
  | "not_approved"
  /** The container is enabled; the ACCOUNT is missing or dead → connect it. */
  | "not_connected"
  /** The acting agent exhausted its daily proposal budget → review the queue. */
  | "capped"
  /** A person said "Never" for this agent and this capability (0381) → only
   * they can take it back (revoke the rule). */
  | "denied_by_rule"
  /** The person the run reaches is marked do not contact → nothing sent. */
  | "do_not_contact";

/**
 * The do-not-contact refusal as the asker's record keeps it: the class only,
 * never the address, the person or their reason (a record the asker may not
 * read must leave no trace in their own history), so repeated tries count.
 */
const DO_NOT_CONTACT_RECORDED = resolveDoNotContactRefusal({
  name: null,
  reason: null,
});

/**
 * Make a capability REFUSAL observable to the HUMAN — the missing half of the
 * enable-link work.
 *
 * Until now a deny returned the `enable` block to the CALLING AGENT and emitted
 * nothing: a cron, a background flow, or an agent that simply gives up left the
 * user with no record that anything was blocked. A capped agent and a dead agent
 * were byte-identical from the UI.
 *
 * DELIBERATELY the SAME event shape a successful direct run emits
 * (`recordDirectCapabilityRun`): `action`/`data.kind` are the existing
 * `capability_run` literal, so the runs read-layer's ONE filter
 * (`services/runs/index.ts`'s CAPABILITY_RUN_EVENT_KIND query) catches refusals
 * with no second mechanism and no new event type. `data.outcome: "refused"` is
 * what the reader branches on to render `blocked_by_policy` instead of
 * `completed`, and `data.refusalReason` keeps the three fixes distinct.
 *
 * Best-effort by construction: `emitAiDecision` swallows + logs and never throws,
 * so telemetry can never turn a clean refusal into a 500.
 */
async function recordRefusedCapabilityRun(opts: {
  userId: string;
  workspaceId: string | null;
  skillId: string;
  verbId: string | null;
  refusalReason: CapabilityRefusalReason;
  /** The human-readable refusal text the caller also returns. */
  reason: string;
  /** The actionable block, when one resolved — its `hint` becomes `fixHint`. */
  enable?: CapabilityNextAction;
}): Promise<void> {
  await emitAiDecision({
    action: "capability_run",
    userId: opts.userId,
    workspaceId: opts.workspaceId,
    correlationId: randomUUID(),
    data: {
      kind: "capability_run",
      outcome: "refused",
      refusalReason: opts.refusalReason,
      skillId: opts.skillId,
      verbId: opts.verbId,
      reason: opts.reason,
      ...(opts.enable
        ? {
            enable: opts.enable,
            // getRun's capability branch reads `data.fixHint` for an activity
            // row's one-line hint — the field already exists, so use it rather
            // than teaching the reader a second name for the same thing.
            fixHint: opts.enable.hint,
          }
        : {}),
    },
  });
}

/**
 * WHERE-fragment: the skill's `requires` edge points at `toolId` — verb
 * resolution by PROVENANCE (see `executeCapability`'s `toolId`). Exported so a
 * real-Postgres test runs THIS fragment rather than a copy of it: `links.fromId`
 * is text and `skills.id` uuid, so the cast is load-bearing — without it
 * Postgres raises 42883 at runtime, and no typecheck can see that.
 */
export function skillRequiresTool(toolId: string) {
  return drizzleSql`${skills.id}::text IN (
    SELECT ${links.fromId} FROM ${links}
    WHERE ${links.fromType} = 'skill'
      AND ${links.toType} = 'tool'
      AND ${links.linkType} = 'requires'
      AND ${links.toId} = ${toolId}
  )`;
}

/** An automation run, as a step of it hands a verb (`executeCapability.automationRun`). */
export interface AutomationRunContext {
  /** The run's focus session (`openRunSession`). */
  sessionId: string;
  /** The agent the run's writes are judged as (`resolveAutomationPrincipal`), or null: the owner's rights. */
  agentUserId: string | null;
  /** The agent that wrote the automation: attribution only (0466). */
  authorAgentUserId?: string | null;
}

/**
 * The answer for a capability that does not exist here: a LIMIT, not a dead
 * end (founder, 17 Dec 2026, "when using the pod, ANY AI gets that logic").
 * It carries the marketplace offer (`enhance`, `limit-enhance.ts`) for every
 * door (MCP forwards the outcome, Hub REST its 404 body). A skill named by its
 * id gives no query (an id is not words), so it gets the search hint only.
 * The ONE producer of this answer (`limits-carry-enhance` tripwire).
 */
export function capabilityNotFound(args: {
  verbId?: string | null;
  skillId?: string | null;
  toolId?: string | null;
}): { kind: "not_found"; message: string; enhance?: LimitEnhance } {
  const { verbId, skillId, toolId } = args;
  const enhance = skillId ? null : enhanceFor("capability", verbId ?? "");
  return {
    kind: "not_found",
    message: `Capability ${
      skillId ? `skill "${skillId}"` : `verb "${verbId}"`
    } not found ${
      !skillId && toolId
        ? `on tool ${toolId} (a skill of that name may exist, but none requires this tool)`
        : "in this workspace"
    }. Search what's available with list_capabilities({query: "…"}). ${
      enhance
        ? enhance.suggestion
        : `If nothing matches, search the marketplace (run_capability verbId "market.search") and offer the install; only if nothing fits, tell the person exactly what is missing.`
    } Never fabricate a result.`,
    ...(enhance ? { enhance } : {}),
  };
}

export async function executeCapability(input: {
  /** Capability verb = backing skill NAME. One of verbId/skillId required. */
  verbId?: string;
  /** Direct skill id (alternative to verbId). */
  skillId?: string;
  /** Inputs passed to the skill sandbox (`args`). */
  parameters?: Record<string, unknown>;
  /** Acting workspace — OPTIONAL lens that narrows the skill lookup + the gate.
   * `null` = pod-wide run; a `propose` then routes to the user's pod-wide queue. */
  workspaceId: string | null;
  /** The acting operator (bearer's user). */
  userId: string;
  /**
   * The acting AGENT (agent-user id) when the call originates from an agent — the
   * MCP `run_capability` tool or a Hub agent key — else null for a genuine
   * operator run. Threaded to the gate: an agent WRITE verb without an active
   * grant routes to a PROPOSAL (never auto-runs under the operator's identity);
   * READ-only verbs auto-run regardless (the readOnly short-circuit precedes the
   * grant check). This is what makes "AI mutations → checkPermissionOrPropose"
   * hold at this door instead of laundering the agent into the operator.
   */
  agentUserId?: string | null;
  /** Runtime 1-of-N connection selector (Wave 4) — passed to a provider verb. */
  connectionSelector?: ConnectionSelector | null;
  /** WHY this run — the agent's own reason, shown on the proposal it files. */
  reasoning?: string;
  /**
   * Resolve `verbId` by PROVENANCE: only a skill whose `requires` edge points at
   * this tool row can answer. A verb NAME is not an identity — a pod that went
   * through a pack re-install can hold two skills called `calendar_list` (a
   * stale code skill tied to the old tool, and the current declarative one tied
   * to the live tool), and the name-only lookup below prefers the APPROVED one,
   * i.e. the stale shadow. A caller that already knows which tool it is acting
   * through (connection sync) pins it here so a shadow can never answer.
   * Ignored with `skillId`, which is already an identity.
   */
  toolId?: string;
  /**
   * An UNATTENDED caller running as the owner (connection sync) asks the
   * refusal door to file the pack's enable request ON THE OWNER'S BEHALF — the
   * same D3 path a scheduled playbook takes. Without it a sync that hits a
   * not-enabled pack fails every tick and leaves nothing to approve: the owner
   * is told to "turn it on" with no request in their review queue. The enable
   * door dedupes to one open request per pack, so a cron can pass it every
   * tick. Independent of `suppressProposal`, which is about the RUN proposal.
   * INTERNAL ONLY (see `SERVER_DERIVED_PARAMS`).
   */
  requestEnableForOwner?: boolean;
  /**
   * Callers with NO interactive review surface (e.g. the automation executor)
   * set this so a `propose` verdict returns a plain `deny` INSTEAD of persisting
   * a proposal row — otherwise a recurring automation with an unapproved verb
   * would spawn a duplicate proposal every tick. Approve the skill to run it
   * unattended.
   */
  suppressProposal?: boolean;
  /**
   * How much a DIRECT run leaves behind. `"full"` (default) = the
   * `capability_run` event AND a recall fact. `"mirror"` = the event only: a
   * connection-sync page read (`readVerbPage`) runs on a cron, one call per page,
   * and depositing each page as a "Ran capability …" knowledge fact (plus an
   * embedding call, no dedup) floods recall with third-party payloads. The sync
   * itself is what makes that data recallable, through its own reviewed import.
   * INTERNAL ONLY — a server-side caller's statement about itself, never a
   * client field (see `SERVER_DERIVED_PARAMS`).
   */
  observability?: "full" | "mirror";
  /**
   * The LIVE read of a source (`connectors.liveRecords`): the one caller that
   * may run a verb a `mode: "live"` mapping names (`event-sync/live-verbs.ts`);
   * every other caller is refused it.
   * INTERNAL ONLY (see `SERVER_DERIVED_PARAMS`).
   */
  liveRead?: boolean;
  /**
   * The caller only reads (connection sync: `readVerbPage`, whose verb is named
   * by a tool row's mapping, which is data; a criterion's check:
   * `evaluateSession`, whose verb is named by the criterion): a verb that may
   * change something is refused before the gate, whatever approval it holds.
   * INTERNAL ONLY (see `SERVER_DERIVED_PARAMS`).
   */
  requireReadOnly?: boolean;
  /**
   * Optional caller idempotency key (C1). Correlates a logical invocation across
   * retries on BOTH paths: it is stamped onto a `capability.run` proposal (approved
   * run + retry), AND it keys the DIRECT-run path's `capability_run_receipts` CAS
   * claim so an owner/granted WRITE verb that performs an external send is
   * at-most-once — a retry replays the stored result instead of double-sending.
   * When omitted, a stable content hash over (verb/skill + params + user +
   * workspace + connection) is derived, so an unkeyed retry still collides; a
   * genuinely different payload gets a different key. Pass an explicit key (or vary
   * the params) when a byte-identical run within ~10 minutes is a real second intent.
   */
  idempotencyKey?: string;
  /**
   * #4 instruction-provenance (rung 2.55) — the acting channel of THIS agent
   * turn, so an agent capability run triggered from an untrusted-origin channel
   * (EXTERNAL / bridge / `source`) force-proposes instead of auto-running. An
   * explicit `channelId` wins; otherwise it is derived from `sourceMessageId`
   * (the triggering inbound message → `messages.channelId`), mirroring the chat
   * door's `resolveActingChannelId`. Tighten-only + server-classified: absent /
   * a trusted (owner) channel never downgrades anything, so this activates the
   * dormant capability-path origin-trust signal without ever weakening a floor.
   * Only agent runs are classified (owner/operator runs owner-bypass upstream).
   */
  channelId?: string | null;
  /** Triggering inbound message id — resolved to the acting `channelId` when one
   * is not passed explicitly (see `channelId`). */
  sourceMessageId?: string | null;
  /**
   * Focus-session id of the agent turn that invoked this capability. Stamped
   * onto a `capability.run` proposal as the `proposals.session_id` COLUMN
   * (migration 0119) so the review surface can group a proposal with the
   * session that produced it, instead of re-deriving it from correlationId
   * text-matching. Absent (no active session / operator run) = NULL, which is
   * the correct value for non-session activity — never synthesise one.
   */
  sessionId?: string | null;
  /**
   * A pod app's INTENT ACTION this run serves (intent actions, decision 3A):
   * the intent, the action, the tool, the account and the app's own input, as
   * the run door resolved them (`resolveIntentRun`). Recorded on a proposal so
   * the person's approval screen shows what the app asked, in its words, next
   * to the mapped parameters. INTERNAL ONLY (see `SERVER_DERIVED_PARAMS`): a
   * client names an action, never this record.
   */
  intentRequest?: IntentRequestRecord | null;
  /**
   * The AUTOMATION RUN this call is a step of — its session, and the agent the
   * run records for its writes (null for a person's automation). Set only by
   * the automation executor (the jobs IoC slot). Handed to a builtin
   * handler's context (`BuiltinVerbContext.automationRun`), where
   * `document.update` writes as that agent in that session (decision D4).
   * NEVER read by the capability gate: the run keeps the governance it had.
   * INTERNAL ONLY (see `SERVER_DERIVED_PARAMS`): a client naming a run would
   * be claiming another writer's identity.
   */
  automationRun?: AutomationRunContext | null;
  /**
   * The run is a step of an automation stamped to ask first
   * (`metadata.governance.forceProposeWrites`, `automationAsksFirst`; founder,
   * 27 Dec 2026, session dacc0961): the gate proposes a WRITE verb even for its
   * owner, and the proposal is FILED even though the caller suppresses
   * proposals (`suppressProposal`): asking is the whole point of the stamp.
   * Its own field, not inside `automationRun`, so it holds for a run with no
   * session of its own. Set only by the automation executor from the
   * automation row. Tighten-only. INTERNAL ONLY (see `SERVER_DERIVED_PARAMS`).
   */
  asksFirstWrites?: boolean;
  /**
   * The FRAMED VIEW that asked for this run (frame contract 24: a command bar
   * drawn by a renderer cell), as the host stamped it: an IDENTITY, never a
   * trust claim. Its trust is resolved here, server-side (`resolveViewTrust`:
   * the cell's `trust_level`), and a view that cannot be proven trusted makes
   * the run a proposal (the gate's UNTRUSTED_VIEW floor). Absent: no view
   * asked, the run is governed as before.
   */
  viewContext?: { viewId?: string | null; typeKey?: string | null } | null;
}): Promise<ExecuteCapabilityResult> {
  const { verbId, skillId, workspaceId, userId } = input;
  const inCheck = verbInCheck();
  if (inCheck === "inside") {
    return {
      kind: "error",
      message: `A criterion's check runs one verb: "${verbId ?? skillId}" was not run.`,
      errorClass: "permission",
    };
  }
  if (!verbId && !skillId) {
    return {
      kind: "not_found",
      message: "Either verbId or skillId is required",
    };
  }

  // Resolve the backing skill through the SAME three-tier visibility contract as
  // the skills catalog. In particular, a direct `skillId` is not an authority:
  // it must still belong to the caller's pod/user/workspace lens and be active.
  // This protects every caller of this shared core (Hub REST, MCP, Raycast).
  const [skillRow] = await db
    .select({
      id: skills.id,
      name: skills.name,
      approved: skills.approved,
      userId: skills.userId,
      kind: skills.kind,
      providerSpec: skills.providerSpec,
      // Carries the AUTHORED `readOnly` declaration the gate honours below.
      // Without this column in the select the declaration reads `undefined`
      // and every declared read verb silently keeps proposing.
      metadata: skills.metadata,
      // The verb's DECLARED argument schema — the same value the tool catalog
      // advertises as `ToolVerbCatalogEntry.argsSchema` (`deriveToolVerbs`
      // copies it verbatim). Read by `checkVerbParameters` before a proposal is
      // filed. Absent = cannot validate, never "no arguments allowed".
      parameters: skills.parameters,
      // Sync or async: how long a pod file's URL lives (`file-parameters.ts`).
      executionMode: skills.executionMode,
      // The intent the verb serves: the gate's app outward floor reads it,
      // and a send intent's recipient is read through its input map (below).
      intent: skills.intent,
      inputMap: skills.inputMap,
      // Whether a live source is read through this verb (`live-verbs.ts`).
      liveSource: liveSourceVerbColumn,
    })
    .from(skills)
    .where(
      and(
        answeringSkillsWhere(userId, workspaceId),
        skillId ? eq(skills.id, skillId) : eq(skills.name, verbId!),
        !skillId && input.toolId ? skillRequiresTool(input.toolId) : undefined
      )
    )
    // Deterministic resolution when a verb NAME has duplicates (e.g. a stale
    // re-installed capability): prefer an approved skill, then the most recently
    // updated — so a fresh re-apply wins over a stale shadow instead of a random
    // `.limit(1)`. (The real fix for duplicates is de-dup; this hardens the door.)
    // One rule with the review's reach read (`verb-skill.ts`).
    .orderBy(...answeringSkillOrder())
    .limit(1);

  if (!skillRow) {
    return capabilityNotFound({ verbId, skillId, toolId: input.toolId });
  }

  // A verb a live source is read through runs for the live read only: refused
  // here, before the gate can file a proposal that could never run.
  const liveRefusal = refuseLiveSourceVerb(skillRow, input.liveRead);
  if (liveRefusal) return liveRefusal;
  const notACheck = inCheck ? checkRefusal(skillRow) : null;
  if (notACheck) {
    return { kind: "error", message: notACheck, errorClass: "permission" };
  }
  if (input.requireReadOnly && !verbOnlyReads(skillRow)) {
    return {
      kind: "error",
      message: `"${skillRow.name}" may change something, and this run may only read: nothing was run. Name a verb that reads (a GET, or one declared read-only).${inCheck ? ` ${PERSON_CAN_JUDGE}` : ""}`,
      errorClass: "permission",
    };
  }

  // A builtin's parameter aliases (`device` for `computer`) become the word it
  // declares here, before anything reads the call or files it.
  const aliased =
    skillRow.kind === "builtin"
      ? await resolveBuiltinParamAliases(skillRow.name, input.parameters, {
          userId,
          agentUserId: input.agentUserId ?? null,
        })
      : { ok: true as const, parameters: input.parameters };
  if (!aliased.ok) return { kind: "error", message: aliased.error };

  // A READ RECIPE (founder, 30 Nov 2026: "all read only search should runs
  // freely, don't hardcode only for sound"). `computer.run_recipe` is one
  // builtin for every recipe, so its effect is the RECIPE's: an agent's run
  // of a recipe whose APPROVED copy declares `effect: "read"` runs at once
  // when that copy is Synap's catalog recipe, or, if the pod's setting
  // `governance.read_recipe_trust` says `official_and_mine`, one the person
  // approved on that computer (`recipeReadVerdict` says when; a write, an
  // undeclared recipe, a copy the setting does not trust, a run carrying pod
  // files and one past the `read_recipe_open_runs` limit all ask as before).
  // The run is pinned to
  // the computer that was checked, and the queue refuses any other recipe
  // than the one checked (`readRecipe.fingerprint`). Agents only: a person's
  // own run is governed as before.
  const readRecipe =
    skillRow.kind === "builtin" &&
    skillRow.name === RUN_RECIPE_VERB &&
    input.agentUserId
      ? await readRecipeRunAtAsk(aliased.parameters ?? {}, {
          userId,
          workspaceId,
          agentUserId: input.agentUserId,
        })
      : null;
  const parameters = readRecipe
    ? { ...aliased.parameters, computer: readRecipe.computerId }
    : aliased.parameters;

  // A read-only BUILTIN verb is not a mutation — mark the gate `readOnly` so it
  // auto-runs (no grant, no propose) once it clears the approval gate; its scope
  // is enforced by the access layer inside the handler, NOT by the gate. Mirrors
  // execute-provider-verb's `isReadMethod → alreadyApproved:true`. WRITE builtins
  // (and every non-builtin) leave this false and flow through the full ladder.
  // ...and a NON-builtin verb gets the same short-circuit when — and ONLY when
  // — its definition AUTHORED `metadata.readOnly: true`. This is what unblocks
  // `exa_search`: a read with no side effects that is an HTTP POST, so the
  // provider path's HTTP-method test (`/^(GET|HEAD)$/` in execute-provider-verb)
  // called it a write and every lookup in an agent research loop stalled on a
  // human click — unattended runs could not proceed at all.
  //
  // DELIBERATELY NOT `deriveVerbKind()` / `ToolVerbCatalogEntry.kind`. That axis
  // exists and says "read" for this verb, but it is a GUESS over the verb's NAME
  // and DESCRIPTION. Honouring a naming convention here would make any future
  // verb called `*_search` auto-run ungoverned, and a mis-named mutating verb
  // would widen the auto path by accident. A name is not a permission; the
  // declaration is. See `SKILL_METADATA_READ_ONLY` for the trust argument and
  // for the re-approval demotion that guards widening it.
  //
  // ...but NOT when the declared read sends a body it wrote to a third party
  // (`readCallSendsBody`: a code verb, a POST, a GraphQL call). That read is
  // OUTWARD (H1, founder 15 Dec 2026), so it meets the full ladder: it runs
  // without asking only under an approval row that names it. `readOnly` here
  // is the GATE's short-circuit; the at-most-once router below still reads the
  // declaration alone (`capabilityVerbHasExternalEffect`: it mutates nothing).
  const readOnly =
    (skillRow.kind === "builtin" &&
      READ_ONLY_BUILTIN_VERBS.has(skillRow.name)) ||
    (verbDeclaresReadOnly(skillRow) && !readCallSendsBody(skillRow));
  // A DE-ESCALATION builtin (pausing an automation) takes the same auto-run
  // path at the gate: it only reduces activity, so it must not wait for review
  // (ticket 68aeb326). Origin trust still applies there.
  const autoRuns =
    readOnly ||
    readRecipe !== null ||
    (skillRow.kind === "builtin" &&
      DE_ESCALATION_BUILTIN_VERBS.has(skillRow.name));

  // #4 instruction-provenance ACTIVATION (rung 2.55): resolve the acting channel
  // for this turn. An explicit `channelId` wins; otherwise derive it from the
  // triggering message (`sourceMessageId` → `messages.channelId`) via the ONE
  // canonical resolver the chat door uses — so the two doors can never drift.
  // Tighten-only + best-effort: a null acting channel (non-turn / owner run)
  // no-ops rung 2.55. The gate only classifies agent runs (owner runs owner-bypass
  // before reaching origin trust), so this is inert for operator runs.
  const actingChannelId =
    input.channelId ?? (await resolveActingChannelId(input.sourceMessageId));

  // A framed view's run: its trust from the pod's own rows, never the call.
  const untrustedView = input.viewContext
    ? !(
        await (
          await import("../view-trust-service.js")
        ).resolveViewTrust(input.viewContext, userId, workspaceId)
      ).trusted
    : false;

  // POD FILES (plan e7c3c98e): every file id the call names must be a file the
  // CALLER can read (an app key's grant narrows it), with stored bytes, under
  // the cap — checked before the gate, so a refusal files nothing and the
  // gate knows the run carries files (an agent's always proposes).
  const podFiles = await checkPodFilesAtAsk(skillRow, parameters, userId);
  if (!podFiles.ok) {
    return {
      kind: "error",
      message: describeParameterRepair(
        verbId ?? skillRow.name,
        podFiles.repair
      ),
      repair: podFiles.repair,
    };
  }

  if (inCheck && podFiles.files.length > 0) {
    return {
      kind: "error",
      message: `"${skillRow.name}" would send a file, so it is not run as a check: nothing was run. ${PERSON_CAN_JUDGE}`,
      errorClass: "permission",
    };
  }

  // DO NOT CONTACT (founder, 2026-11-09): a verb whose intent reaches a
  // person is refused when that person is flagged, whoever asks, BEFORE the
  // gate, so nothing is filed for review. The post-gate runner checks again
  // (an approved run whose person was flagged after it was filed).
  const doNotContact = await refuseFlaggedCapabilityRecipient(
    skillRow,
    parameters,
    {
      userId,
      agentUserId: input.agentUserId ?? null,
      recipientId: input.intentRequest?.recipient?.id ?? null,
    }
  );
  if (doNotContact) {
    await recordRefusedCapabilityRun({
      userId,
      workspaceId,
      skillId: skillRow.id,
      verbId: verbId ?? null,
      refusalReason: "do_not_contact",
      reason: DO_NOT_CONTACT_RECORDED,
    });
    return doNotContact;
  }

  // THE COMPUTE CONTRACT (plan a640c5bb B3): a compute start without its time
  // to live and spend maximum, or whose release verb could not end it, is
  // refused BEFORE the gate, so nothing is filed for review.
  const compute = readComputeRun(skillRow, parameters);
  if (compute.kind === "refused") {
    return { kind: "error", message: compute.message };
  }
  if (compute.kind === "start") {
    const release = await resolveReleaseVerb(
      userId,
      workspaceId,
      compute.releaseVerb
    );
    if (!release.ok) {
      return {
        kind: "error",
        message: `${release.message} Nothing was started.`,
      };
    }
  }

  // An agent's run inside a session that asks first is held by the gate
  // door itself (`gate-capability-execution.ts`, from `sessionId` and
  // `readOnly`), as every other caller's is.
  const decision = await gateCapabilityExecution({
    capabilityKind: "skill",
    capabilityId: skillRow.id,
    skill: skillRow,
    actorUserId: userId,
    agentUserId: input.agentUserId ?? null,
    workspaceId,
    channelId: actingChannelId,
    issuer: "hub.capabilities-execute",
    // A run an untrusted framed view asked for always proposes.
    untrustedView,
    // A trial run's session refuses every write (the gate's trial rung).
    sessionId: input.sessionId ?? null,
    readOnly: autoRuns,
    // A run of an automation stamped to ask first proposes a write verb.
    asksFirstWrites: input.asksFirstWrites === true,
    // An intent action proposes when it reaches outside the pod, whoever
    // asked (an app or an agent drafting for the person).
    intentRun: !!input.intentRequest,
    carriesPodFiles: podFiles.files.length > 0,
    // A compute start's maximum, for the compute spend ceiling (0430).
    computeSpendCents: compute.kind === "start" ? compute.maxSpendCents : null,
  });

  // A person's "Never" (0381) is not an approval problem: enabling would not
  // lift it, so it carries no enable-link and files no enable request. It is
  // recorded for the person all the same, under its own reason and in the
  // person's words: the agent's sentence ("do not retry it…") is for the agent.
  // A trial run's write (the rule lab): refused, nothing to enable, nothing
  // recorded as a refused capability run.
  if (
    decision.decision === "deny" &&
    decision.reasonCode === TRIAL_RUN_WRITE_REFUSED
  ) {
    return {
      kind: "deny",
      reason: decision.reason,
      reasonCode: TRIAL_RUN_WRITE_REFUSED,
    };
  }
  if (decision.decision === "deny" && decision.reasonCode === DENIED_BY_RULE) {
    await recordRefusedCapabilityRun({
      userId,
      workspaceId,
      skillId: skillRow.id,
      verbId: verbId ?? null,
      refusalReason: "denied_by_rule",
      reason: resolveGovernanceRungLabel("denied-by-rule"),
    });
    return {
      kind: "deny",
      reason: decision.reason,
      reasonCode: DENIED_BY_RULE,
    };
  }
  if (decision.decision === "deny") {
    const enable = await resolveRefusalBlock({
      skillId: skillRow.id,
      skillName: skillRow.name,
      userId,
      reason: "enable",
    });
    await recordRefusedCapabilityRun({
      userId,
      workspaceId,
      skillId: skillRow.id,
      verbId: verbId ?? null,
      refusalReason: "not_approved",
      reason: decision.reason,
      enable,
    });
    // D3: an AGENT refused because the skill is installed-but-not-enabled
    // files ONE enable request for its pack (deduped) and is told the action
    // did NOT run. `approved === false` is exactly the gate's approval-deny
    // (its other deny is a policy verdict, which enabling would not fix).
    // Humans keep the Settings pointer in `enable`; an unattended run has no
    // review surface to file into.
    // An unattended owner run (`requestEnableForOwner`) files the same request,
    // attributed to the owner, one open per pack.
    const fileEnable =
      approvalRefusesRun(skillRow) &&
      (input.agentUserId
        ? !input.suppressProposal
        : input.requestEnableForOwner === true);
    const enableProposal = fileEnable
      ? (
          await proposeCapabilityEnable({
            refused: [{ id: skillRow.id, name: skillRow.name }],
            userId,
            workspaceId,
            agentUserId: input.agentUserId ?? null,
            sessionId: input.sessionId ?? null,
          })
        )[0]
      : undefined;
    return {
      kind: "deny",
      reason: decision.reason,
      ...(enable ? { enable } : {}),
      ...(enableProposal ? { enableProposal } : {}),
    };
  }
  if (decision.decision === "dry-run") {
    return { kind: "dry-run", skillId: skillRow.id };
  }
  // SELF-GATED builtin (channels wave, lane D): the review is the verb's OWN
  // proposal, filed by its inner gate, never a generic capability-run here.
  // An asked-first automation run (`asksFirstWrites`, always suppressed) does
  // not come here on purpose: it runs as the owner with no agent, and not
  // every inner gate files for a person (the design door refuses), so it gets
  // the generic proposal below, which runs nothing before the yes.
  if (
    decision.decision === "propose" &&
    !input.suppressProposal &&
    isSelfGatedBuiltin(skillRow)
  ) {
    const paramCheck = checkVerbParameters(skillRow, parameters);
    if (paramCheck.status === "invalid") {
      const message = describeParameterRepair(
        verbId ?? skillRow.name,
        paramCheck.repair
      );
      return { kind: "error", message, repair: paramCheck.repair };
    }
    return runSelfGatedBuiltin(skillRow, parameters, {
      userId,
      workspaceId,
      agentUserId: input.agentUserId ?? null,
      sessionId: input.sessionId ?? null,
      automationRun: input.automationRun ?? null,
      selfGate: {
        mustPropose: true,
        governanceReason: decision.reasonCode ?? null,
        intentRequest: (input.intentRequest ?? null) as Record<
          string,
          unknown
        > | null,
      },
    });
  }
  if (decision.decision === "propose") {
    // VALIDATE BEFORE ASKING A HUMAN. A proposal is a request to SPEND an
    // approval; filing one whose arguments cannot work spends it on a call that
    // will fail after the yes. Checked against the verb's own declared schema —
    // absent/unreadable schema proceeds unchanged (honest-unknown), and an
    // extra key alone never refuses. See `validate-verb-parameters.ts`.
    //
    // DELIBERATELY ONLY ON THIS BRANCH. A `run` reaches the handler, whose own
    // `parse()` produces a real error immediately, so there is no unknown-until-
    // approved window to close there — and a validator standing in front of
    // every run is a second place a false rejection could break a working call.
    const paramCheck = checkVerbParameters(skillRow, parameters);
    if (paramCheck.status === "invalid") {
      const message = describeParameterRepair(
        verbId ?? skillRow.name,
        paramCheck.repair
      );
      logger.warn(
        {
          skillId: skillRow.id,
          verbId: verbId ?? null,
          repair: paramCheck.repair,
        },
        "capability run refused: parameters do not match the declared schema"
      );
      return { kind: "error", message, repair: paramCheck.repair };
    }
    // ASKS FIRST (founder, 27 Dec 2026, session dacc0961): an automation
    // stamped to ask first files its proposal even though an unattended caller
    // suppresses proposals; its owner said yes to being asked for each write.
    // Every other unattended run keeps the refusal below (no proposal floods).
    const asksFirst = input.asksFirstWrites === true;
    if (input.suppressProposal && !asksFirst) {
      const enable = await resolveRefusalBlock({
        skillId: skillRow.id,
        skillName: skillRow.name,
        userId,
        reason: "enable",
      });
      const reason =
        "Capability requires approval and no review surface is available (unattended run); approve the skill to run it.";
      await recordRefusedCapabilityRun({
        userId,
        workspaceId,
        skillId: skillRow.id,
        verbId: verbId ?? null,
        refusalReason: "not_approved",
        reason,
        enable,
      });
      return {
        kind: "deny",
        reason,
        ...(enable ? { enable } : {}),
      };
    }
    // CAN IT APPLY? Asked by `createPendingProposal` itself (the ONE check,
    // `can-apply.ts`): a recipe run its approval would refuse (a recipe the
    // computer's APPROVED version does not have, a value that does not fill
    // it) throws there, with the run's own sentence and code, and nothing is
    // filed. It reaches the caller as this door's denial.
    let proposal: Awaited<ReturnType<typeof createPendingProposal>>;
    try {
      proposal = await createPendingProposal({
        userId,
        workspaceId,
        // Attribute the proposal to the acting agent so its OWNER can approve it
        // (computeCanReviewApproval resolves agentUserId -> users.createdByUserId).
        // Without this the row stored agentUserId:null and only admins could review.
        agentUserId: input.agentUserId ?? undefined,
        targetType: "capability",
        targetId: skillRow.id,
        proposalType: CAPABILITY_RUN_PROPOSAL_TYPE,
        // Provenance COLUMN (not `data`) — `proposals.session_id`, soft FK +
        // index. NULL when the caller had no session, by design. An
        // automation's asked-first write files in the run's session, like its
        // output steps' proposals.
        sessionId: input.sessionId ?? input.automationRun?.sessionId ?? null,
        data: {
          skillId: skillRow.id,
          verbId: verbId ?? null,
          parameters: parameters ?? {},
          workspaceId,
          // WHAT this run will do, in the reviewer's words.
          //
          // Every OTHER proposal type carries a `data.summary` and the review
          // queue renders it; a capability run carried none, so an agent's
          // marketplace install arrived as a bare row reading only
          // "capability.run proposal on capability is pending" — the reviewer
          // could see that SOMETHING was proposed but not WHAT, and had to open
          // the payload to find `parameters.slug`. That is the review-theatre
          // failure this repo has already logged for rules (approving what you
          // cannot read), and it lands squarely on the marketplace's central
          // promise: an installed package proposes, and you approve.
          //
          // Built from the payload that is already here — nothing new is stored
          // and `summary` is in VOLATILE_DEDUP_KEYS, so dedup is unaffected.
          // A pod app's intent run reads as what the app asked, by name: the
          // action, the recipient, the account ("Send message to Marie Dupont
          // from Antoine Servant on LinkedIn"), never the verb's raw ids.
          //
          // A run that sends pod files says so first, whoever asked: which
          // files, how big, to which tool (the app's own request still rides in
          // `intentRequest` for the approval screen). The ids stay in
          // `parameters`; `files` names them for the review card. No URL is
          // stored: it is minted after approval.
          summary:
            podFiles.files.length > 0
              ? describePodFileSend(
                  podFiles.files,
                  await verbToolLabel(skillRow.id)
                )
              : compute.kind === "start"
                ? describeComputeStart(
                    (await verbToolLabel(skillRow.id)) ??
                      humanizeToken(skillRow.name),
                    compute
                  )
                : input.intentRequest
                  ? describeIntentRun(input.intentRequest)
                  : describeCapabilityRun(
                      verbId ?? null,
                      parameters ?? {},
                      await resolveEntityVerbRunSubject(
                        entityVerbRunTarget(verbId ?? null, parameters ?? {}),
                        userId
                      )
                    ),
          ...(podFiles.files.length > 0 ? { files: podFiles.files } : {}),
          // A compute start's terms, for the review card: approving it
          // approves the destroy at its time to live (founder, 18 Nov 2026).
          ...(compute.kind === "start"
            ? {
                computeStart: {
                  ttlMinutes: compute.ttlMinutes,
                  maxSpendCents: compute.maxSpendCents,
                  releaseVerb: compute.releaseVerb,
                  // A new pod's server: kept once it registers (plan B1).
                  ...(compute.podRegistrationCodeHash
                    ? { podServer: true }
                    : {}),
                },
              }
            : {}),
          // WHY — the run door has no top-level `reasoning`, so an agent's reason
          // rides in `parameters`; hoisted to where the review card reads it
          // (`request.reasoning`). `reasoning` is a volatile dedup key, so this
          // never splits identical runs.
          ...((input.reasoning ?? capabilityRunReasoning(parameters))
            ? {
                reasoning:
                  input.reasoning ?? capabilityRunReasoning(parameters),
              }
            : {}),
          // Carry the 1-of-N connection selector so an APPROVED run resolves the
          // same connection the original call intended (see runResolvedSkill).
          connectionSelector: input.connectionSelector ?? null,
          // The key each of its tools is reviewed with: the approved run uses
          // that one or is refused (`reviewed-keys.ts`). A builtin verb calls
          // its services itself, so it has none.
          ...(skillRow.kind === "builtin"
            ? {}
            : {
                reviewedKeys: await reviewedKeysFor(
                  await requiredToolIdsOf(skillRow.id),
                  {
                    userId,
                    agentUserId: input.agentUserId ?? null,
                    connectionSelector: input.connectionSelector ?? null,
                    verb: skillRow.name,
                  }
                ),
              }),
          // C1: correlate an approved run + any retry to one logical invocation.
          ...(input.idempotencyKey
            ? { idempotencyKey: input.idempotencyKey }
            : {}),
          // What a pod app asked, for the approval screen (intent actions).
          ...(input.intentRequest
            ? { intentRequest: input.intentRequest }
            : {}),
        },
        // WHY this needs a human, persisted onto `proposals.governance_reason`.
        // Previously never passed here: `createPendingProposal` has forwarded
        // this field all along and the dominant producer simply never populated
        // it, so 620 of 680 pending rows carried no cause (measured 2026-09-01).
        // It matters most inside a cluster — the fingerprint keys on the
        // capability id, so without this an UNTRUSTED_ORIGIN run is
        // indistinguishable from a routine one among 400 siblings.
        governanceReason: decision.reasonCode ?? null,
        notificationDescription: `Run capability ${verbId ?? skillRow.id}`,
      });
    } catch (err) {
      const refused = filingRefusalOf(err);
      if (!refused) throw err;
      return {
        kind: "deny",
        reason: refused.message,
        reasonCode: refused.reasonCode,
      };
    }
    // Every other governed write hands the caller a clickable review link —
    // this door must too (IS/MCP tools surface it to the user).
    return {
      kind: "proposed",
      proposalId: proposal.id,
      reviewUrl: openLink(proposal.id),
      ackState: "proposed",
    };
  }

  // decision === "run" → execute through the SINGLE post-gate runner (shared with
  // the capability.run proposal replay), so the door and an approved proposal can
  // never diverge on kind-routing. Stamp `ackState: "applied"` on a successful run
  // (deny/not_found carry no ack — they didn't write).
  //
  // AT-MOST-ONCE (0219): a WRITE/external verb on the DIRECT path performs an
  // irreversible send with no proposal to carry a `dispatchExternalOnce` claim, so
  // a client-perceived-failure RETRY would double-send. Route it through the
  // receipt-guarded runner (CAS-claim → run → store/replay). Reads AND local
  // builtin writes carry no external-double-send risk — and content-hash
  // windowing must NOT collapse legit duplicate local writes — so they run
  // unguarded through the shared path below.
  // An EXPLICIT idempotency key is the CALLER declaring "this is one operation,
  // never run it twice" — true of a local builtin write as much as an external
  // send. The receipt runner's own note says local-write idempotency "belongs in
  // an explicit-key mechanism"; this IS that condition, and it is safe precisely
  // because only an explicit key claims strictly. A DERIVED content-hash key is
  // still never applied to a local write (two legitimately-identical local
  // writes must stay two writes), so the widening is opt-in by the caller.
  if (
    capabilityVerbHasExternalEffect(skillRow) ||
    input.idempotencyKey != null
  ) {
    const once = await runDirectWriteVerbOnce({
      skillRow,
      parameters,
      verbId: verbId ?? null,
      userId,
      workspaceId,
      connectionSelector: input.connectionSelector ?? null,
      agentUserId: input.agentUserId ?? null,
      idempotencyKey: input.idempotencyKey,
      sessionId: input.sessionId ?? null,
      observability: input.observability ?? "full",
      automationRun: input.automationRun ?? null,
      readRecipe: readRecipe ? { fingerprint: readRecipe.fingerprint } : null,
      ...(input.liveRead ? { liveRead: true } : {}),
    });
    return (
      notDoneAnswer(skillRow, once, input.agentUserId) ??
      attachConnectBlock(once, skillRow, userId, {
        workspaceId,
        verbId: verbId ?? null,
      })
    );
  }

  const startedAt = Date.now();
  const ran = await runResolvedSkill(skillRow, parameters, {
    userId,
    workspaceId,
    connectionSelector: input.connectionSelector ?? null,
    agentUserId: input.agentUserId ?? null,
    sessionId: input.sessionId ?? null,
    automationRun: input.automationRun ?? null,
    readRecipe: readRecipe ? { fingerprint: readRecipe.fingerprint } : null,
    ...(input.liveRead ? { liveRead: true } : {}),
  });
  const metered = {
    metadata: skillRow.metadata,
    latencyMs: Date.now() - startedAt,
  };
  if (ran.kind !== "run") {
    if (ran.kind === "error") {
      await recordDirectCapabilityRun({
        correlationId: randomUUID(),
        userId,
        workspaceId,
        skillId: skillRow.id,
        verbId: verbId ?? null,
        runResult: null,
        metered,
        sessionId: input.sessionId ?? null,
        idempotencyKey: input.idempotencyKey,
        observability: input.observability ?? "full",
        outcome: "error",
        error: ran.message,
      });
    }
    return attachConnectBlock(ran, skillRow, userId, {
      workspaceId,
      verbId: verbId ?? null,
    });
  }

  const notDone = notDoneAnswer(skillRow, ran, input.agentUserId);
  if (notDone) return notDone;

  // OBSERVABILITY (additive, best-effort). Until now a direct run returned
  // INLINE with no correlationId / event / recall — invisible to the runs feed
  // and to `diagnose` ("Run not found"). Mirror the `capability.run`
  // approve-executor VERBATIM: stamp a correlationId, emit its ONE
  // `capability_run` ai_decision timeline entry keyed by it, and deposit the
  // result into recall. A telemetry failure NEVER breaks the already-executed
  // run — it only drops the handle.
  const correlationId = randomUUID();
  await recordDirectCapabilityRun({
    correlationId,
    userId,
    workspaceId,
    skillId: skillRow.id,
    verbId: verbId ?? null,
    runResult: ran.result,
    metered,
    sessionId: input.sessionId ?? null,
    idempotencyKey: input.idempotencyKey,
    observability: input.observability ?? "full",
  });
  return { ...ran, ackState: "applied" as const, correlationId };
}

/**
 * The SELF-GATED builtin verbs (channels wave, lane D; SECURITY REVIEW): a
 * verb whose handler runs the SAME `gateCapabilityExecution` itself, one
 * level down, on the real thing it does — so when the outer gate would file
 * a generic `capability.run` proposal, the verb runs instead, told
 * `mustPropose`, and its own gate files the specific proposal.
 *
 *   messaging.send → `sendExternalMessage` → `gateMessagingSend`: with
 *   `mustPropose` it files a `messaging.external.send` proposal ON THE
 *   PERSON'S CHANNEL (the proposed message the channel shows) and sends
 *   nothing. A capability.run proposal would not show in the channel, and on
 *   approval would have replayed the verb as the approver — an owner send.
 *
 *   market.install → `runMarketInstall`: with `mustPropose` it files a
 *   `capability.install` proposal (the one whose setup form asks the person
 *   for the key, with the manifest's steps) and installs nothing. A
 *   capability.run proposal replayed as the approver installed directly and
 *   failed with "Needs setup", with no form to give the key (finding
 *   91a3bfd3, proposal 118d24bd).
 *
 *   inbound_source.connect → `proposeInboundSourceConnect`: files a
 *   `webhook/inbound_source.connect` proposal under EVERY verdict and acts on
 *   nothing; its approval mints the source and hands the secret to the host.
 *   A capability.run proposal would have stored the call's parameters and
 *   its approval written the run result to recall (decision abaaa696).
 *
 *   design.apply → `applyDesign` (services/designs): writes the design through
 *   the governed entity door, told `forcePropose`, so the review is ONE
 *   entity proposal carrying the design's diff (plan 0fc746f4 §2.6). A
 *   capability.run proposal would have been a second gate in front of it,
 *   showing the ops instead of the design, and replayed as the approver.
 *
 *   profile.propose_retire / property_def.propose_retire → the retire
 *   doors (`proposeProfileRetire`, `proposePropertyDefRetire`): they file a
 *   PENDING retire proposal under EVERY verdict and have no execute branch.
 *   A capability.run proposal in front of them was a second approval that
 *   retired nothing: the founder approved "Propose retire" and got a second
 *   proposal to approve (decision 0653dca7, 29 Nov 2026).
 *
 *   pod_hygiene.propose_pack → `proposeCleanupPack`: files ONE pending
 *   cleanup pack of what an agent's analysis found, every item measured
 *   again by the pod, under EVERY verdict, and applies nothing (pod health
 *   W2). Its approval IS the pack's: a capability.run in front of it would
 *   be a second one.
 *
 * Tighten-only: only a `propose` verdict is handed down (a deny stays a deny,
 * a dry-run a dry-run, an unattended run with no review surface is refused
 * as before), and the handler's grant check still runs before anything. A
 * verb listed here MUST pass `mustPropose` to a gate that files a proposal
 * and never acts on it: `self-gated-builtin-verbs.tripwire.test.ts` drives
 * each listed verb under `mustPropose` and fails if it does not.
 */
export const SELF_GATED_BUILTIN_VERBS: ReadonlySet<string> = new Set([
  "messaging.send",
  "market.install",
  "inbound_source.connect",
  "design.apply",
  "profile.propose_retire",
  "property_def.propose_retire",
  "pod_hygiene.propose_pack",
]);

function isSelfGatedBuiltin(skill: { kind: string; name: string }): boolean {
  return skill.kind === "builtin" && SELF_GATED_BUILTIN_VERBS.has(skill.name);
}

/**
 * A run this door let through that did not go out: its verb was still asked
 * for further down (a self-gated send, a provider call its own gate reviews),
 * or an assistant's send was refused by the send door. The answer is the
 * request with its link, or the refusal, never "applied". The same for a second
 * call with the same idempotency key, which replays the stored answer.
 */
function notDoneAnswer(
  skillRow: Parameters<typeof isSelfGatedBuiltin>[0] &
    Parameters<typeof capabilityVerbHasExternalEffect>[0],
  ran: { kind: string; result?: unknown },
  agentUserId: string | null | undefined
): ExecuteCapabilityResult | null {
  if (ran.kind !== "run") return null;
  const selfGated = isSelfGatedBuiltin(skillRow);
  const filed =
    selfGated || capabilityVerbHasExternalEffect(skillRow)
      ? filedRequest(ran.result)
      : null;
  if (filed) return filed;
  return selfGated && agentUserId ? refusedBySelfGate(ran.result) : null;
}

/**
 * A self-gated verb's own refusal, on the ONE failure channel with the class
 * the verb gave it. One it left unclassed is the key's grant (`permission`):
 * enabling the capability would not lift it, so it carries no enable-link.
 */
function refusedBySelfGate(
  result: unknown
): Extract<ExecuteCapabilityResult, { kind: "error" }> | null {
  const r = (result ?? {}) as {
    success?: unknown;
    error?: unknown;
    errorClass?: unknown;
  };
  if (r.success !== false) return null;
  return {
    kind: "error",
    errorClass:
      typeof r.errorClass === "string" && isFailureErrorClass(r.errorClass)
        ? r.errorClass
        : "permission",
    message:
      typeof r.error === "string"
        ? r.error
        : "Nothing was done, and the reason was not given.",
  };
}

/** The request a verb's own gate filed, as this door's answer. */
function filedRequest(result: unknown): ExecuteCapabilityResult | null {
  const proposalId = (result as { proposalId?: unknown } | null)?.proposalId;
  if (!isProposedEnvelope(result) || typeof proposalId !== "string") {
    return null;
  }
  return {
    kind: "proposed",
    proposalId,
    reviewUrl: openLink(proposalId),
    ackState: "proposed",
    // The verb's own answer rides along: an agent filing a cleanup pack
    // reads what was filed, refused and suppressed from it.
    result,
  };
}

/**
 * Run a self-gated builtin past an outer `propose`: its result must be the
 * proposal its own gate filed. A refusal (the key's grant) is a deny; a
 * handler that did not propose is reported as an error, never as a run.
 */
async function runSelfGatedBuiltin(
  skillRow: ResolvedSkillRow,
  parameters: Record<string, unknown> | undefined,
  ctx: Parameters<typeof runResolvedSkillInner>[2]
): Promise<ExecuteCapabilityResult> {
  const ran = await runResolvedSkillInner(skillRow, parameters, ctx);
  if (ran.kind !== "run") return ran;
  const result = (ran.result ?? {}) as {
    proposalId?: unknown;
    error?: unknown;
    errorClass?: unknown;
    success?: unknown;
    status?: unknown;
    reasons?: unknown;
    mergeProposalId?: unknown;
  };
  const proposed = filedRequest(ran.result);
  if (proposed) return proposed;
  // A retire door answers with the review that already waits for the same
  // thing: that review is the answer, not a second one.
  if (
    result.status === "already_pending" &&
    typeof result.proposalId === "string"
  ) {
    return {
      kind: "proposed",
      proposalId: result.proposalId,
      reviewUrl: openLink(result.proposalId),
      ackState: "proposed",
    };
  }
  // Nothing to review: the kind is already retired, or nothing an agent
  // named survived measuring (`pod_hygiene.propose_pack`: its `refused` and
  // `suppressed` say why). Said as the run it is: nothing was written.
  if (
    result.status === "already_retired" ||
    result.status === "nothing_to_file"
  ) {
    return { ...ran, ackState: "applied" as const };
  }
  // A retire door's own refusal (the kind or field is still in use), with its
  // reasons; a kind's refusal may have filed a merge to review instead.
  if (result.status === "refused") {
    const reasons = Array.isArray(result.reasons)
      ? result.reasons.filter((r): r is string => typeof r === "string")
      : [];
    const merge =
      typeof result.mergeProposalId === "string"
        ? ` A merge was proposed instead: ${openLink(result.mergeProposalId)}`
        : "";
    return {
      kind: "error",
      message: `Not retired: ${reasons.join("; ") || "it is still in use"}.${merge}`,
    };
  }
  const refused = refusedBySelfGate(ran.result);
  if (refused) return refused;
  logger.error(
    { skillId: skillRow.id, verb: skillRow.name },
    "self-gated builtin did not file its own proposal under mustPropose"
  );
  return {
    kind: "error",
    message: `"${skillRow.name}" did not file its review; nothing is reported as done.`,
  };
}

/** Anything carrying the live `skills.metadata` bag the declaration lives in. */
export interface DeclaredReadOnlyBearing {
  metadata: Record<string, unknown> | null;
}

/**
 * THE read of the AUTHORED read-only declaration — the single expression BOTH
 * consumers in this file go through:
 *
 *   1. the governance gate (`readOnly` → `gateCapabilityExecution`), and
 *   2. the at-most-once receipt router (`capabilityVerbHasExternalEffect`).
 *
 * They are ONE concept ("this verb does not change anything") and they were
 * TWO expressions: the gate honoured the declaration while the router still
 * classified by `skill.kind` + HTTP method, so `exa_search` auto-ran (correct)
 * and was then receipt-deduped as an external send (wrong — a repeated search
 * replayed a ≤10-minute-old result). This helper is why they cannot drift
 * again, and `execute-capability.readonly-parity.tripwire.test.ts` pins that
 * `declaredReadOnly(` has exactly ONE call site: this one.
 *
 * `metadata` is REQUIRED (not optional) on purpose: a caller that forgets to
 * select the column would silently read `undefined` and get the pre-fix
 * behaviour back at BOTH sites. Making the omission a compile error is the
 * cheapest floor available — `executeCapability`'s own `select` already carries
 * a comment saying so.
 */
export function verbDeclaresReadOnly(skill: DeclaredReadOnlyBearing): boolean {
  // A verb that ALSO declares `proposeOnly` is not run as a read: the
  // tighter declaration wins, so the gate's read-only short-circuit never
  // skips the propose-only floor (`capabilityVerbAllowsRuleWiden`).
  return (
    declaredReadOnly(skill.metadata) === true &&
    declaredProposeOnly(skill.metadata) !== true
  );
}

/**
 * Does a DIRECT-run of this verb fire an irreversible EXTERNAL effect (a send to
 * a third party / provider) that needs the at-most-once receipt? Only external
 * sends do.
 *
 * A LOCAL builtin write (entity.create, feed.post, graph.link, document.*, …) is
 * deliberately EXCLUDED: none of the builtins send to a third party, and its
 * retry produces at worst a recoverable duplicate — whereas the receipt's
 * WINDOWED content-hash key would silently COLLAPSE two legitimately-identical
 * local writes into one (e.g. two tasks both titled "Follow up with Acme" within
 * 10 min → only one created, the second reporting the first's id). That silent
 * data-loss is worse than the duplicate it was guarding against. Local-write
 * idempotency, if ever wanted, belongs in an explicit-key mechanism, not this
 * external-send guard. Fail-CLOSED — an unknown/absent provider method is treated
 * as external (a redundant receipt is far cheaper than a double-send).
 *   - DECLARED read-only → no effect at all, whatever its kind or method (see
 *                    `verbDeclaresReadOnly` — the SAME authored declaration the
 *                    governance gate honours; that is the whole point).
 *   - builtin      → local hub op, never an external send → false.
 *   - declarative  → external iff its provider method is NOT GET/HEAD (the SAME
 *                    `isReadMethod` notion execute-provider-verb gates on).
 *   - code / other → may send externally → true.
 */
export function capabilityVerbHasExternalEffect(
  skill: Pick<ResolvedSkillRow, "kind" | "name" | "providerSpec"> &
    DeclaredReadOnlyBearing
): boolean {
  // The AUTHORED declaration is authoritative here EXACTLY as it is at the gate
  // — same helper, same field, no second opinion. A verb whose definition says
  // `metadata.readOnly: true` performs no external send, so it must NOT be
  // routed through the at-most-once receipt runner: that runner's DERIVED
  // content-hash key is WINDOWED (~10 min), so two identical reads inside the
  // window would replay the first's stored result instead of reading again.
  // For `exa_search` (kind:"code", so the fail-closed `return true` below) that
  // was a silently STALE answer to a fresh web search.
  //
  // KNOWN TRADE-OFF, accepted deliberately — do not "re-fix" this by putting
  // billed reads back behind the receipt. That receipt was ALSO, incidentally,
  // a ~10-minute SPEND dedupe: `exa_search` / `exa_find_similar` return
  // `costDollars` and Exa bills per call. Combined with the same wave making
  // declared reads auto-run without a human click, an unattended loop that
  // retries now pays for each attempt where it previously replayed a cached
  // result for free. We took that on purpose: a correct-but-billed answer beats
  // a free-but-stale one, and silently serving a 10-minute-old web search is
  // the worse failure for a discovery verb.
  //
  // This axis is "does it MUTATE the outside world", not "is it free". Cost is
  // a THIRD property and neither this function nor `metadata.readOnly` models
  // it. If per-call spend needs bounding, it belongs in a budget/ceiling rung
  // (governance already has `governance_ceilings`), never in a correctness
  // guard whose staleness window is an accident of the dedup bucket.
  if (verbDeclaresReadOnly(skill)) {
    return false;
  }
  if (skill.kind === "declarative") {
    const spec = skill.providerSpec;
    // GraphQL keys read/write off its OPERATION (all GraphQL is a POST), not the
    // HTTP method — the SAME notion `execute-provider-verb`'s `isReadMethod`
    // uses; both sites MUST agree. `operation:"query"`=read; default "mutation"
    // (fail-closed) = external write.
    if (spec?.transport === "graphql") {
      return (spec.graphql?.operation ?? "mutation") !== "query";
    }
  }
  // Every other shape is the ONE wire classification of kind + method that the
  // gate's read short-circuit also reads (`readCallSendsBody`): builtin → no;
  // declarative GET/HEAD → no; any other method, or code → yes (fail closed).
  // A body sent IS the external effect here, so the two cannot drift.
  return readCallSendsBody(skill);
}

/**
 * Does this verb only READ? A builtin says so by its list (its own writes are
 * local, so "no external effect" is not enough for it), less the ones that
 * file a review item or a notice; every other verb by
 * its authored declaration or its wire method, as above.
 */
export function verbOnlyReads(
  skill: Parameters<typeof capabilityVerbHasExternalEffect>[0]
): boolean {
  return skill.kind === "builtin"
    ? READ_ONLY_BUILTIN_VERBS.has(skill.name) &&
        !FILES_FOR_REVIEW_BUILTIN_VERBS.has(skill.name)
    : !capabilityVerbHasExternalEffect(skill);
}

/**
 * Run a DIRECT WRITE/external verb AT MOST ONCE. The direct-path analog of the
 * proposal path's `dispatchExternalOnce`, using a `capability_run_receipts` CAS
 * claim instead of the `proposals.external_dispatched_at` column:
 *
 *   1. CLAIM — INSERT a receipt keyed on (idempotency_key, ~10-min dedup bucket)
 *      via ON CONFLICT DO NOTHING. Won the claim → run. Lost it → a prior receipt
 *      exists in this window: replay its stored result (COMPLETED → duplicate-
 *      ignored) or refuse (still CLAIMED → an in-flight/ambiguous send; never
 *      re-run — mirrors dispatchExternalOnce's CONFLICT).
 *   2. RUN — execute via the shared post-gate `runResolvedSkill`.
 *   3. RESOLVE — success: mark the receipt COMPLETED + store the result (a retry
 *      replays it). Definite-not-delivered (error/deny/not_found): RELEASE the
 *      claim so a retry re-runs. Ambiguous THROW (the effect may have reached the
 *      far side): KEEP the claim (no resend) + rethrow.
 *
 * BEST-EFFORT: an idempotency-store hiccup DEGRADES to a plain guarded-less run —
 * it must never block a real run. Observability (recordDirectCapabilityRun) is
 * emitted on delivery exactly as the read/unguarded path does.
 */
/**
 * STALE-TARGET PREFLIGHT (the ONE check, shared by the proposal-approval external
 * executors AND this inline auto-run door).
 *
 * A proposal/run can sit for days; by approve/run time the target workspace may be
 * one the acting user has LEFT or that was DELETED. Approval authority
 * (`computeCanReviewApproval`) admits the agent-OWNER regardless of membership, so
 * NOTHING else catches a phantom / lost-membership workspace — the run would
 * dispatch and fail confusingly (or land in the wrong scope). A pure membership
 * read (zero side effects) short-circuits it into the SAME P1 recovery classes the
 * dispatcher uses, WITHOUT a wasted provider call and BEFORE any at-most-once claim.
 *
 * Scope is deliberately NARROW: only the workspace-membership gap. Missing/deleted
 * CONNECTIONS are already surfaced by the dispatch layer (`external-dispatch.ts`
 * pre-send `no_connection`, and `resolveBoundCredentialRef` throws for a deleted
 * `connectionId`), so a connection-row copy here would be redundant. Pod-wide runs
 * (`workspaceId == null`) have no membership to check and pass through.
 *
 * Returns a failure descriptor (mapped by each caller) or null when the target
 * resolves.
 */
export async function assertApprovalTargetResolves(
  workspaceId: string | null,
  userId: string
): Promise<{ errorClass: FailureErrorClass; message: string } | null> {
  if (workspaceId == null) return null;
  const membership = await getWorkspaceMembership(db, workspaceId, userId);
  if (membership) return null;
  return {
    errorClass: "target_missing",
    message:
      "the target workspace is no longer accessible to you (removed or deleted) — nothing was run",
  };
}

async function runDirectWriteVerbOnce(opts: {
  skillRow: ResolvedSkillRow;
  parameters?: Record<string, unknown>;
  verbId: string | null;
  userId: string;
  workspaceId: string | null;
  connectionSelector: ConnectionSelector | null;
  agentUserId: string | null;
  idempotencyKey?: string;
  sessionId?: string | null;
  observability: "full" | "mirror";
  automationRun?: AutomationRunContext | null;
  /** A read recipe run let through without approval (`readRecipeRunAtAsk`). */
  readRecipe?: { fingerprint: string } | null;
  liveRead?: boolean;
}): Promise<ExecuteCapabilityResult> {
  const key = resolveWriteIdempotencyKey(
    opts.idempotencyKey,
    "capability.run.direct",
    {
      verbId: opts.verbId,
      skillId: opts.skillRow.id,
      parameters: opts.parameters,
      userId: opts.userId,
      workspaceId: opts.workspaceId,
      connectionSelector: opts.connectionSelector,
    }
  );
  // An EXPLICIT idempotency key is a caller's declaration that "this is one
  // operation, never run it twice" (Stripe-style) — so it gets a STRICT,
  // permanent claim (dedupBucket pinned to 0, making `(key, 0)` a forever-unique
  // row), immune to the bucket-boundary straddle that would otherwise let a
  // retry seconds after a window rollover double-send. A DERIVED content-hash key
  // (no explicit key) keeps the DB-default WINDOWED bucket, so a genuinely
  // repeated identical run in a later window is not blocked forever.
  const hasExplicitKey = opts.idempotencyKey != null;
  const correlationId = randomUUID();

  // ── 0. STALE-TARGET PREFLIGHT (before the CAS — no claim on a dead target) ────
  // Parity with the proposal-approval external executors: an auto/inline write
  // whose target workspace the operator has left is short-circuited into the P1
  // recovery class instead of executing → failing. Runs before the claim so a
  // later retry (after re-scope) re-runs cleanly.
  const targetFail = await assertApprovalTargetResolves(
    opts.workspaceId,
    opts.userId
  );
  if (targetFail) {
    return {
      kind: "error",
      message: `Couldn't run — ${targetFail.message}.`,
      errorClass: targetFail.errorClass,
    };
  }

  // ── 1. CLAIM (best-effort — a store hiccup degrades to an unguarded run) ──────
  let claimId: string | null = null;
  try {
    const [claim] = await db
      .insert(capabilityRunReceipts)
      .values({
        idempotencyKey: key,
        userId: opts.userId,
        workspaceId: opts.workspaceId,
        skillId: opts.skillRow.id,
        verbId: opts.verbId,
        correlationId,
        status: "claimed",
        ...(hasExplicitKey ? { dedupBucket: 0 } : {}),
      })
      .onConflictDoNothing()
      .returning({ id: capabilityRunReceipts.id });

    if (claim) {
      claimId = claim.id;
    } else {
      // Lost the claim → a receipt already exists in this window. The conflicting
      // row is the newest for this key, so read that.
      const [prior] = await db
        .select({
          status: capabilityRunReceipts.status,
          result: capabilityRunReceipts.result,
          correlationId: capabilityRunReceipts.correlationId,
          skillId: capabilityRunReceipts.skillId,
        })
        .from(capabilityRunReceipts)
        .where(eq(capabilityRunReceipts.idempotencyKey, key))
        .orderBy(desc(capabilityRunReceipts.createdAt))
        .limit(1);

      if (prior?.status === "completed") {
        // Idempotent replay — the effect already fired once; return its result
        // with NO second side effect. The receipt carries the same correlationId
        // so the caller lands on the same run handle (like a first run).
        return {
          kind: "run",
          skillId: prior.skillId,
          result: prior.result,
          ackState: "duplicate-ignored",
          ...(prior.correlationId
            ? { correlationId: prior.correlationId }
            : {}),
        };
      }
      if (prior) {
        // A claim exists but is not COMPLETED: a concurrent send is in flight, or
        // a prior attempt died mid-send (ambiguous). At-most-once: do NOT re-run —
        // refuse honestly rather than risk a double-send. Mirrors
        // dispatchExternalOnce's CONFLICT. A retry after the window (a new bucket)
        // re-runs cleanly.
        return {
          kind: "error",
          message:
            "This capability run is already in progress — nothing was re-sent. Retry in a moment if it did not complete.",
        };
      }
      // No prior row (a rare race with a just-released claim): degrade to an
      // unguarded run rather than dead-end a legitimate call.
    }
  } catch (err) {
    logger.warn(
      { err, skillId: opts.skillRow.id },
      "capability direct-run receipt claim failed (running unguarded)"
    );
  }

  // ── 2. RUN ────────────────────────────────────────────────────────────────────
  // An ambiguous throw (the side effect may have reached the far side)
  // propagates with the claim KEPT, so a retry within the window does NOT
  // re-send.
  const startedAt = Date.now();
  const ran = await runResolvedSkill(opts.skillRow, opts.parameters, {
    userId: opts.userId,
    workspaceId: opts.workspaceId,
    connectionSelector: opts.connectionSelector,
    agentUserId: opts.agentUserId,
    sessionId: opts.sessionId ?? null,
    automationRun: opts.automationRun ?? null,
    readRecipe: opts.readRecipe ?? null,
    ...(opts.liveRead ? { liveRead: true } : {}),
  });
  const metered = {
    metadata: opts.skillRow.metadata,
    latencyMs: Date.now() - startedAt,
  };

  // ── 3. RESOLVE ──────────────────────────────────────────────────────────────
  if (ran.kind !== "run") {
    // DEFINITE not-delivered (the handler refused / a provider error envelope):
    // RELEASE the claim so a retry re-runs cleanly. Mirrors dispatchExternalOnce's
    // { delivered: false } release. Best-effort.
    if (claimId) {
      try {
        await db
          .delete(capabilityRunReceipts)
          .where(eq(capabilityRunReceipts.id, claimId));
      } catch (err) {
        logger.warn(
          { err, skillId: opts.skillRow.id, claimId },
          "capability direct-run receipt release failed (retry may be blocked until the window rolls)"
        );
      }
    }
    if (ran.kind === "error") {
      await recordDirectCapabilityRun({
        correlationId: randomUUID(),
        userId: opts.userId,
        workspaceId: opts.workspaceId,
        skillId: opts.skillRow.id,
        verbId: opts.verbId,
        runResult: null,
        metered,
        sessionId: opts.sessionId ?? null,
        idempotencyKey: opts.idempotencyKey,
        observability: "full",
        outcome: "error",
        error: ran.message,
      });
    }
    return ran;
  }

  // Delivered → mark the receipt COMPLETED + store the result so a retry replays
  // it instead of re-sending. Best-effort: a stamp failure leaves the receipt
  // CLAIMED (a retry then refuses until the window rolls — safe, never a resend).
  if (claimId) {
    try {
      await db
        .update(capabilityRunReceipts)
        .set({
          status: "completed",
          result: withoutGuidesTold(ran.result) ?? null,
          completedAt: new Date(),
        })
        .where(eq(capabilityRunReceipts.id, claimId));
    } catch (err) {
      logger.warn(
        { err, skillId: opts.skillRow.id, claimId },
        "capability direct-run receipt completion stamp failed (run kept delivered)"
      );
    }
  }

  await recordDirectCapabilityRun({
    correlationId,
    userId: opts.userId,
    workspaceId: opts.workspaceId,
    skillId: opts.skillRow.id,
    verbId: opts.verbId,
    runResult: ran.result,
    metered,
    sessionId: opts.sessionId ?? null,
    idempotencyKey: opts.idempotencyKey,
    observability: opts.observability,
  });
  return { ...ran, ackState: "applied" as const, correlationId };
}

/**
 * Cap a direct run's result before it rides inside the `capability_run` event's
 * `data` (getRun reads it back for the run's `outputSummary`). A provider list /
 * full API envelope can be arbitrarily large; bound it so one event never bloats.
 */
function boundEventRunResult(runResult: unknown): unknown {
  if (runResult === undefined || runResult === null) return null;
  const json = JSON.stringify(runResult);
  if (json.length <= 8000) return runResult;
  return { truncated: true, preview: json.slice(0, 8000) };
}

/**
 * The SLIM record for a mirror read. Founder decision, 2026-09-14, option b: a
 * sync page still leaves a trace in the runs feed (which verb, when, how many
 * items, how big), but NOT the fetched third-party payload. Email subjects,
 * senders, snippets, event titles and attendees must never be copied into
 * `events.data` every 30 minutes.
 *
 * `itemCount` counts only the top-level list the provider returned: an array
 * result, or the first array-valued property of an object result. It is `null`
 * when there is no such list, never a guess. Nothing from inside an item is read.
 */
export function slimMirrorRunSummary(runResult: unknown): {
  itemCount: number | null;
  bytes: number;
} {
  if (runResult === undefined || runResult === null) {
    return { itemCount: null, bytes: 0 };
  }
  let bytes = 0;
  try {
    bytes = JSON.stringify(runResult).length;
  } catch {
    bytes = 0;
  }
  if (Array.isArray(runResult)) return { itemCount: runResult.length, bytes };
  if (typeof runResult === "object") {
    for (const value of Object.values(runResult as Record<string, unknown>)) {
      if (Array.isArray(value)) return { itemCount: value.length, bytes };
    }
  }
  return { itemCount: null, bytes };
}

/**
 * Make a DIRECT capability run observable — the SAME two side-effects the
 * `capability.run` approve-executor performs (emit + recall deposit), so the
 * direct-run and proposed→approved paths converge on ONE observability shape.
 * The event's `data.kind`/`action` are `"capability_run"` (verbatim the
 * approve-executor's) so the runs read-layer catches BOTH from one filter.
 * Best-effort throughout: never throws — the run already succeeded.
 */
async function recordDirectCapabilityRun(given: {
  correlationId: string;
  userId: string;
  workspaceId: string | null;
  skillId: string;
  verbId: string | null;
  runResult: unknown;
  /**
   * The run skill's `metadata` (its declared `metering`, if any) and how long
   * the run took. REQUIRED so no run path can forget it: a priced verb run
   * through a path that skipped it would be a run nobody pays for.
   */
  metered: { metadata: unknown; latencyMs: number };
  /**
   * PROVENANCE PARITY with the proposed branch (dogfooded 2026-09-12, run
   * `3ecbf109…`). Every door forwards `sessionId` + `idempotencyKey`
   * (`contracts/capability-execute.ts`) and the PROPOSED branch persists both —
   * `proposals.session_id` (column) and `data.idempotencyKey`. A DIRECT run has
   * no proposal row, so THIS event IS its run record; the same two facts land
   * here or they are lost. `sessionId` rides the `events.session_id` COLUMN
   * (0241 — what the index keys on), never a `data` field.
   */
  sessionId?: string | null;
  idempotencyKey?: string;
  /** `"mirror"` keeps the event and skips the recall deposit — see `executeCapability`. */
  observability: "full" | "mirror";
  /** Set on a provider failure. Success events omit it, as they always have. */
  outcome?: "error";
  error?: string;
}): Promise<void> {
  // Whatever named the run: one started by its skill's id carries no verb.
  const opts = { ...given, runResult: withoutGuidesTold(given.runResult) };
  const label = opts.verbId ?? opts.skillId;
  const meter = meterCapabilityRun(opts.metered.metadata, {
    result: opts.runResult,
    failed: opts.outcome === "error",
    latencyMs: opts.metered.latencyMs,
  });

  // emitAiDecision is itself best-effort (swallows + logs, never throws), so the
  // event is safe to await directly.
  await emitAiDecision({
    action: "capability_run",
    userId: opts.userId,
    workspaceId: opts.workspaceId,
    correlationId: opts.correlationId,
    sessionId: opts.sessionId ?? null,
    ...(meter ? { meter } : {}),
    data: {
      kind: "capability_run",
      skillId: opts.skillId,
      verbId: opts.verbId,
      // The receipt: the columns carry provider/cost/latency, this keeps the
      // rest (unit, quantity, where the price came from).
      ...(meter ? { meter } : {}),
      ...(opts.outcome ? { outcome: opts.outcome, error: opts.error } : {}),
      // The CALLER's declared key only — the derived content hash is an internal
      // dedup artifact, not a handle anyone passed in (the proposed branch
      // stores it under the same condition).
      ...(opts.idempotencyKey ? { idempotencyKey: opts.idempotencyKey } : {}),
      // A direct run has NO proposal to carry the output — stash a bounded copy
      // on the event so getRun's "capability" branch can surface it. A MIRROR
      // read (a sync page) keeps only the slim summary: the trace stays, and the
      // third-party payload is never copied into events (founder decision,
      // option b).
      ...(opts.observability === "mirror"
        ? {
            observability: "mirror" as const,
            runSummary: slimMirrorRunSummary(opts.runResult),
          }
        : { runResult: boundEventRunResult(opts.runResult) }),
    },
  });

  // Recall deposit — the SAME door `remember_fact` uses (knowledgeRepository
  // .saveFact), so a direct run's result is recallable like every other fact.
  // Best-effort: an embedding/index failure must not undo the delivered run.
  // A mirror read is a page of third-party data, not something the user did:
  // no fact, no embedding call.
  if (opts.observability === "mirror" || opts.outcome === "error") return;
  try {
    const fact = `Ran capability "${label}" → ${JSON.stringify(opts.runResult).slice(0, 1000)}`;
    let embedding: number[];
    try {
      const { generateEmbedding } = await import("@synap/ai-embeddings");
      embedding = await generateEmbedding(fact);
    } catch {
      embedding = new Array(1536).fill(0);
    }
    await knowledgeRepository.saveFact({
      userId: opts.userId,
      fact,
      confidence: 0.9,
      embedding,
    });
  } catch (err) {
    logger.warn(
      { err, skillId: opts.skillId, correlationId: opts.correlationId },
      "direct capability run: recall deposit failed (run kept delivered)"
    );
  }
}

/** The gate-approved skill row shape `runResolvedSkill` operates on. */
export interface ResolvedSkillRow {
  id: string;
  name: string;
  kind: string | null;
  providerSpec: Parameters<typeof executeProviderVerb>[0] | null;
  /**
   * REQUIRED so every loader must select it: it carries the verb's declared
   * `writeBack` (verb-write-back.ts). An optional field here is how a loader
   * that forgot the column would silently skip the write-back on its path.
   */
  metadata: unknown;
  /**
   * REQUIRED for the same reason: the verb's declared parameters say which are
   * pod files (`file-parameters.ts`); a loader that forgot the column would
   * hand the skill file ids where it expects URLs.
   */
  parameters: unknown;
  /** Sync or async: the lifetime of a pod file's signed URL. */
  executionMode: string | null;
  /**
   * REQUIRED, both, for the same reason: a verb whose intent reaches a person
   * is refused for a flagged recipient, read through its input map
   * (`send-recipient-consent.ts`); a loader that forgot either column would
   * let the send through unchecked.
   */
  intent: string | null;
  inputMap: unknown;
  /**
   * Whether a live source is read through this verb (`liveSourceVerbColumn`):
   * REQUIRED so every loader must select it; `runResolvedSkill` refuses the
   * run unless it is the live read.
   */
  liveSource: boolean;
}

/**
 * The SINGLE post-gate execution branch: given a gate-approved skill row, run it
 * by kind. Called by BOTH executeCapability (the door) AND the `capability.run`
 * proposal replay (proposals/approve-executors), so an approved proposal can
 * never diverge from the door's routing — the kind-branch has exactly one home.
 *   TIER 0 builtin      → governed in-process handler (BUILTIN_VERBS)
 *   TIER 1 declarative  → executeProviderVerb (connection-aware, in-process)
 *   TIER 2 code/instr.  → the IS isolate
 */
/**
 * PROOF-IT-RAN — the ONE writer of `skills.proven_at`.
 *
 * A capability generated to unblock a stuck agent is not a remedy until it has
 * actually done the work once (roughly one generated tool in five is wrong even
 * in closed-loop generation with tests), so a surface may show it as
 * `Created · not yet used` until this stamp lands.
 *
 * Floored on `proven_at IS NULL` in the UPDATE itself, so it records the FIRST
 * success and a concurrent second run cannot move it — no read-then-write race.
 *
 * BEST-EFFORT: the run has ALREADY happened by the time this is called. A
 * telemetry write must never turn a delivered run into a failure, so every
 * error is swallowed and logged, exactly as `recordDirectCapabilityRun` does.
 */
export async function markSkillProven(skillId: string): Promise<void> {
  try {
    await db
      .update(skills)
      .set({ provenAt: new Date() })
      .where(and(eq(skills.id, skillId), isNull(skills.provenAt)));
  } catch (err) {
    logger.warn(
      { err, skillId },
      "markSkillProven: failed to stamp proven_at (non-fatal)"
    );
  }
}

/**
 * Did this outcome actually DO the work?
 *
 * `kind:"run"` is the success channel, with ONE exception that must not count:
 * a write the governance gate routed to a human flows through as a run carrying
 * a PROPOSED envelope — the effect is QUEUED for review, not performed.
 * Stamping `proven_at` there would assert a capability had run when a human has
 * not yet approved it, which is the precise "silent failure dressed as a fix"
 * this column exists to prevent.
 *
 * THE EXCEPTION HAS TWO SPELLINGS AND THIS USED TO KNOW ONLY ONE. Declarative
 * verbs return `{proposed:true}`; BUILTIN verbs call a governed tRPC router
 * through `createCaller` and surface its `{status:"proposed"}` verbatim, under a
 * branch that returns `kind:"run"` unconditionally. So every agent
 * `entity.create` routed to review stamped `proven_at` — permanently, because
 * the UPDATE is floored on `IS NULL`. Recognition now goes through the ONE
 * predicate `isProposedEnvelope`, which is bound to the `ProposedEnvelope`
 * contract by a compile-time floor so a third spelling cannot re-open this.
 */
function outcomeDidTheWork(result: unknown): boolean {
  // A box run is QUEUED here, not performed: its finish stamps `proven_at`
  // (box-runs.ts) once the script really exited 0. A hosted verb run
  // (`computer.run_recipe`) is queued the same way: its host job is the run.
  return (
    !isProposedEnvelope(result) &&
    !isQueuedBoxRunResult(result) &&
    !isQueuedHostVerbResult(result)
  );
}

/**
 * The shared post-gate runner (see `runResolvedSkillInner` below for the
 * kind-branch), wrapped so that the FIRST genuine success stamps
 * `skills.proven_at`.
 *
 * The stamp lives HERE, in the wrapper, rather than beside each of the inner
 * function's three `kind:"run"` returns: one call site cannot be forgotten when
 * a fourth skill kind is added, and both doors that run a capability — the
 * direct-run door in this file and the `capability.run` approval executor
 * (`routers/proposals/executors/capability.ts`) — already go through this one
 * function, so there is exactly one writer for both.
 */
export async function runResolvedSkill(
  skill: ResolvedSkillRow,
  parameters: Record<string, unknown> | undefined,
  ctx: Parameters<typeof runResolvedSkillInner>[2]
): Promise<Awaited<ReturnType<typeof runResolvedSkillInner>>> {
  // THE COMPUTE CONTRACT (plan a640c5bb B3): every run reaches this runner (a
  // direct run, an approved proposal), so a compute start is checked here
  // again and its lease is written BEFORE the provider is called: no lease,
  // no start, and the TTL sweeper releases what it records.
  const compute = readComputeRun(skill, parameters);
  if (compute.kind === "refused") {
    return { kind: "error", message: compute.message };
  }
  // A LIVE source's verbs run for its live read only. Every run reaches this
  // runner (a direct run, an approved proposal, `skills.run`), so the lock is
  // here, not at one door.
  const liveRefusal = refuseLiveSourceVerb(skill, ctx.liveRead);
  if (liveRefusal) return liveRefusal;
  let lease: { id: string; expiresAt: Date } | null = null;
  if (compute.kind === "start") {
    const release = await resolveReleaseVerb(
      ctx.userId,
      ctx.workspaceId,
      compute.releaseVerb
    );
    if (!release.ok) {
      return {
        kind: "error",
        message: `${release.message} Nothing was started.`,
      };
    }
    try {
      lease = await openComputeLease({
        skill,
        start: compute,
        userId: ctx.userId,
        workspaceId: ctx.workspaceId,
        agentUserId: ctx.agentUserId ?? ctx.provenance?.agentUserId ?? null,
        proposalId: ctx.provenance?.proposalId ?? null,
        sessionId: ctx.sessionId ?? null,
        connectionSelector: ctx.connectionSelector ?? null,
      });
    } catch (err) {
      logger.error({ err, skillId: skill.id }, "compute lease not written");
      return {
        kind: "error",
        message:
          "The pod could not record this compute start's time to live, so nothing was started. Try again.",
      };
    }
  }

  let outcome: Awaited<ReturnType<typeof runResolvedSkillInner>>;
  try {
    outcome = await runResolvedSkillInner(skill, parameters, ctx);
  } catch (err) {
    // Ambiguous: the provider may have started the machine. The lease says
    // so (`unknown`) instead of claiming it never started.
    if (lease) {
      await settleComputeLease(lease, {
        ran: true,
        delivered: false,
        result: null,
      }).catch(() => undefined);
    }
    throw err;
  }

  const extras: Record<string, unknown> = {};
  if (lease) {
    extras.computeLease = await settleComputeLease(
      lease,
      outcome.kind === "run"
        ? {
            ran: true,
            delivered: outcomeDidTheWork(outcome.result),
            result: outcome.result,
          }
        : { ran: false }
    ).catch((err: unknown) => {
      logger.error(
        { err, leaseId: lease!.id },
        "compute lease not settled after the start"
      );
      return null;
    });
  }

  if (outcome.kind === "run" && outcomeDidTheWork(outcome.result)) {
    await markSkillProven(skill.id);
    // The outside media the verb DECLARES it hands back (`metadata.media`)
    // are held as pod files through the one door for outside media, here,
    // once, for both doors (run-media.ts). Before the write-back; a failure
    // is reported on the result (`heldMedia`, one failed item per media),
    // never an error of the run: `holdDeclaredRunMedia` never throws.
    // A live read keeps nothing: no pod file, no id written back.
    // Nor does a criterion's check.
    const keepsNothing = ctx.liveRead || isCheckRun();
    const heldMedia = keepsNothing
      ? null
      : await holdDeclaredRunMedia({
          skillName: skill.name,
          metadata: skill.metadata,
          parameters,
          result: outcome.result,
          userId: ctx.userId,
          workspaceId: ctx.workspaceId,
          agentUserId: ctx.agentUserId ?? null,
          sessionId: ctx.sessionId ?? null,
        });
    if (heldMedia) extras.heldMedia = heldMedia;
    // Same one place, same reason: both doors (direct run, approved proposal)
    // record the outside id on the object the run named (verb-write-back.ts).
    const writeBack = keepsNothing
      ? null
      : await applyVerbWriteBack({
          metadata: skill.metadata,
          parameters,
          result: outcome.result,
          userId: ctx.userId,
        }).catch((err: unknown): VerbWriteBackReport => {
          logger.error(
            { err, skillId: skill.id },
            "verb write-back failed after a delivered run"
          );
          return {
            status: "failed",
            entityId: null,
            reason: err instanceof Error ? err.message : String(err),
          };
        });
    if (writeBack) extras.writeBack = writeBack;
    // A destroy ends the lease of the machine it names, whoever ran it.
    if (compute.kind === "release" && compute.mode === "destroy") {
      await closeComputeLeaseOnRelease({
        userId: ctx.userId,
        releaseVerb: skill.name,
        resourceId: compute.resourceId,
        result: outcome.result,
      }).catch((err: unknown) => {
        logger.error(
          { err, skillId: skill.id },
          "compute lease not closed after a destroy"
        );
        return 0;
      });
    }
  }
  if (
    outcome.kind === "run" &&
    Object.keys(extras).length > 0 &&
    outcome.result &&
    typeof outcome.result === "object"
  ) {
    return { ...outcome, result: { ...outcome.result, ...extras } };
  }
  return outcome;
}

async function runResolvedSkillInner(
  skill: ResolvedSkillRow,
  parameters: Record<string, unknown> | undefined,
  ctx: {
    userId: string;
    workspaceId: string | null;
    connectionSelector?: ConnectionSelector | null;
    /**
     * The keys an approved request was reviewed with (`reviewed-keys.ts`),
     * set by the approval executors only.
     */
    reviewedKeys?: ReviewedKeys | null;
    /**
     * Who the approved request was made as (`askers-account.ts`), set by the
     * approval executors only.
     */
    askedAs?: Asker | null;
    /**
     * The acting agent, when the caller is an agent (null/absent = operator).
     * Threaded to builtin handlers so agent-aware verbs (market.install's
     * always-propose rule) can't be laundered into operator runs by an
     * explicit auto exec-mode grant on the verb itself.
     */
    agentUserId?: string | null;
    /**
     * The focus session the run is part of, handed to the send doors so a
     * stage worker's send ceiling sees the send (worker-send-ceiling.ts).
     */
    sessionId?: string | null;
    /**
     * WHO ASKED, for a queued box run's attribution (`RunSkillArgs`): an
     * approved `capability.run` replays as the approver with no `agentUserId`
     * (builtins must not see an agent there). Never read by any gate.
     */
    provenance?: { agentUserId?: string | null; proposalId?: string | null };
    /** The automation run this is a step of (builtin handlers only; never a gate). */
    automationRun?: AutomationRunContext | null;
    /**
     * `computer.run_recipe` let through as a read (`readRecipeRunAtAsk`): the
     * fingerprint of the recipe checked, which the queue requires. Builtin
     * handlers only; never a gate input.
     */
    readRecipe?: { fingerprint: string } | null;
    /**
     * A SELF-GATED builtin run past an outer `propose` verdict: the handler
     * must file its own review (`mustPropose`). Set ONLY by
     * `runSelfGatedBuiltin`; never a gate input.
     */
    selfGate?: {
      mustPropose: true;
      governanceReason: string | null;
      intentRequest: Record<string, unknown> | null;
    } | null;
    /** The live read of a source: the only run of a live source's verbs (`live-verbs.ts`). */
    liveRead?: boolean;
  }
): Promise<
  | { kind: "run"; skillId: string; result: unknown }
  | {
      kind: "error";
      message: string;
      errorClass?: FailureErrorClass;
      providerRef?: string;
      retryAt?: string;
      setupUrl?: string;
      /** A builtin verb's own refusal code (`VerbRefusal.code`). */
      reasonCode?: string;
      /** Not sent and waiting: a LinkedIn action its account may not make today. */
      held?: HeldSend;
    }
  | { kind: "not_found"; message: string }
  | {
      kind: "deny";
      reason: string;
      /**
       * ATTEMPT moment: WHAT to enable and WHERE, as a clickable link the agent
       * can hand straight to the human. The refusal already knew the cause; it
       * just had no way to make it actionable — 0 of 11 containers on the live
       * pod are approved, so this is the wall every run hits today.
       *
       * A deny from this gate is ALWAYS an approval problem (a dead connection
       * surfaces as `kind:"error"` with `errorClass:"no_connection"`, which
       * carries its own `connect` block) — the two fixes stay distinct.
       */
      enable?: CapabilityNextAction;
    }
> {
  // DO NOT CONTACT (founder, 2026-11-09): every run reaches this runner (a
  // direct run, an approved proposal, a self-gated builtin), so a verb whose
  // intent reaches a person sends nothing to a flagged one, first, before
  // any file is minted or any tier runs. A definite not-delivered.
  const doNotContact = await refuseFlaggedCapabilityRecipient(
    skill,
    parameters,
    {
      userId: ctx.userId,
      agentUserId: ctx.agentUserId ?? ctx.provenance?.agentUserId ?? null,
    }
  );
  if (doNotContact) {
    await recordRefusedCapabilityRun({
      userId: ctx.userId,
      workspaceId: ctx.workspaceId,
      skillId: skill.id,
      verbId: skill.name,
      refusalReason: "do_not_contact",
      reason: DO_NOT_CONTACT_RECORDED,
    });
    return doNotContact;
  }

  // POD FILES (plan e7c3c98e): every tier receives the declared file
  // parameters resolved — each file read again as the run's identity, a fresh
  // signed URL in place of its id, one `file.sent` event per file. A file that
  // cannot be sent stops the run here: a definite not-delivered.
  const filesResolved = await resolvePodFilesAtRun(skill, parameters, {
    userId: ctx.userId,
    workspaceId: ctx.workspaceId,
    sessionId: ctx.sessionId ?? null,
    agentUserId: ctx.agentUserId ?? ctx.provenance?.agentUserId ?? null,
    proposalId: ctx.provenance?.proposalId ?? null,
  });
  if (!filesResolved.ok) {
    return { kind: "error", message: filesResolved.message };
  }
  const runParameters = filesResolved.parameters;
  // Files as bytes are turned into a provider body by the sandbox's bridge
  // only (install refuses `:bytes` elsewhere): another tier never sees a handle.
  if (filesResolved.podFiles && skill.kind !== "code") {
    return {
      kind: "error",
      message: `Verb "${skill.name}" asks for files as bytes, which only a code verb can send. Nothing was sent.`,
    };
  }

  if (skill.kind === "builtin") {
    const handler = BUILTIN_VERBS[skill.name];
    if (!handler) {
      return {
        kind: "not_found",
        message: `No builtin handler registered for verb "${skill.name}".`,
      };
    }
    let result: unknown;
    try {
      result = await handler(runParameters ?? {}, {
        userId: ctx.userId,
        workspaceId: ctx.workspaceId,
        agentUserId: ctx.agentUserId ?? null,
        sessionId: ctx.sessionId ?? null,
        ...(ctx.automationRun ? { automationRun: ctx.automationRun } : {}),
        ...(ctx.readRecipe ? { readRecipe: ctx.readRecipe } : {}),
        ...(ctx.selfGate
          ? {
              mustPropose: true,
              governanceReason: ctx.selfGate.governanceReason,
              intentRequest: ctx.selfGate.intentRequest,
            }
          : {}),
        // The approval this run applies (a handler keeps which one made its
        // write); absent on a direct run.
        ...(ctx.provenance?.proposalId
          ? { proposalId: ctx.provenance.proposalId }
          : {}),
        // The verb identity is known HERE and was previously dropped at the
        // handler boundary. Handlers that create durable objects need it to stamp
        // provenance (channel origin), so it is threaded rather than re-derived.
        verbId: skill.id,
        verbName: skill.name,
      });
    } catch (err) {
      // A handler's REFUSAL (`verb-refusal.ts`) is a definite not-run with its
      // own sentence and class: the error outcome, as a provider verb's refusal
      // is. An approval then records the sentence and releases its claim.
      // Any other throw is a crash and stays one.
      if (isVerbRefusal(err)) {
        return {
          kind: "error",
          message: err.message,
          errorClass: err.errorClass,
          ...(err.code ? { reasonCode: err.code } : {}),
        };
      }
      throw err;
    }
    return { kind: "run", skillId: skill.id, result };
  }

  if (skill.kind === "declarative") {
    // A declarative verb with no providerSpec is malformed — fail explicitly
    // rather than falling through to the IS isolate (which has no code to run).
    if (!skill.providerSpec) {
      return {
        kind: "not_found",
        message: `Declarative verb "${skill.name}" is missing its providerSpec.`,
      };
    }
    const result = await executeProviderVerb(
      skill.providerSpec,
      runParameters,
      {
        userId: ctx.userId,
        workspaceId: ctx.workspaceId ?? undefined,
        connectionSelector: ctx.connectionSelector ?? null,
        sessionId: ctx.sessionId ?? null,
        verb: skill.name,
        ...(ctx.reviewedKeys ? { reviewedKeys: ctx.reviewedKeys } : {}),
        ...(ctx.askedAs !== undefined ? { askedAs: ctx.askedAs } : {}),
      }
    );
    // executeProviderVerb flattens a provider FAILURE back to its `{success:false,
    // error}` envelope (execute-provider-verb.ts). Surface it as `kind:"error"` so
    // callers have ONE failure channel — never a success:false riding inside a
    // `kind:"run"`. A PROPOSED (unapproved write) envelope carries `proposed:true`
    // and is NOT an error: let it flow through as a run so the caller surfaces the
    // review inline. `capErrorMessage` is the SHARED envelope-message extractor.
    // The SAME predicate the proven_at gate uses — one door for "was this
    // queued rather than performed", so the two can never disagree about an
    // envelope spelling.
    const isProposed = isProposedEnvelope(result);
    if (!isProposed) {
      const errMessage = capErrorMessage({ kind: "run", result });
      if (errMessage !== undefined) {
        // P1: carry the structured scalars stamped at the dispatcher (they ride on
        // the flattened envelope executeProviderVerb returned) alongside the message.
        const env = (result ?? {}) as {
          errorClass?: FailureErrorClass;
          providerRef?: string;
          held?: HeldSend;
          retryAt?: string;
          setupUrl?: string;
          reasonCode?: string;
        };
        return {
          kind: "error",
          message: errMessage,
          errorClass: env.errorClass,
          providerRef: env.providerRef,
          ...(env.held ? { held: env.held } : {}),
          ...(env.retryAt ? { retryAt: env.retryAt } : {}),
          ...(env.setupUrl ? { setupUrl: env.setupUrl } : {}),
          // A typed refusal's code (a `code-host://` call refused before it
          // reached GitHub: CODE_HOST_NOT_CONNECTED...), as a builtin's.
          ...(env.reasonCode ? { reasonCode: env.reasonCode } : {}),
        };
      }
    }
    return { kind: "run", skillId: skill.id, result };
  }

  // TIER 2 (code/instruction): execute the backing skill through the ONE skill
  // door (`runSkill`, R2): the pod's own sandbox by default — the bridges in
  // this process, the code in a supervised runner process — or the IS only
  // under the `SKILL_RUNTIME=is` rollback. It returns the `SkillExecutionResult` envelope
  // `{success, result?, error?}`. UNWRAP it here so a caller receives the skill's
  // DATA (not the envelope) on success and the ONE `kind:"error"` channel on
  // failure — a success:false must never ride through as a `kind:"run"` result.
  // A box skill goes through the same door, which queues it for the person's
  // computer and hands back the queued handle as the result.
  //
  // ONE GOVERNED ACT: every caller of this runner is POST-gate (a `run` verdict
  // or an approved proposal), so the verb's decision rides into the sandbox as
  // `verbAct`, scoped to the tools this verb `requires`. Its own provider calls
  // are then part of the same act and never file a second proposal; a call to
  // any OTHER tool is still gated. (The IS path forwards no agent identity, so
  // its in-skill calls are decided as the operator — no second agent gate.)
  const envelope = await runSkill({
    skillId: skill.id,
    userId: ctx.userId,
    parameters: runParameters,
    workspaceId: ctx.workspaceId,
    agentUserId: ctx.agentUserId ?? null,
    sessionId: ctx.sessionId ?? null,
    provenance: ctx.provenance,
    verbAct: {
      skillId: skill.id,
      toolIds: await requiredToolIdsOf(skill.id),
    },
    // A run-time connection pick (a connection sync pinned to its account):
    // the sandbox's `callProvider` hands it to the dispatcher, which resolves
    // it per call exactly as for a declarative verb — the selected account or
    // a refusal, never the capability's default. `runSkill` refuses it where
    // no sandbox bridge runs (a box script, the IS rollback).
    connectionSelector: ctx.connectionSelector ?? null,
    ...(ctx.reviewedKeys ? { reviewedKeys: ctx.reviewedKeys } : {}),
    ...(ctx.askedAs !== undefined ? { askedAs: ctx.askedAs } : {}),
    // This run's `:bytes` files: their handles resolve in its bridges only.
    ...(filesResolved.podFiles ? { podFiles: filesResolved.podFiles } : {}),
  });
  if (!envelope.success) {
    return {
      kind: "error",
      message: envelope.error ?? `Skill "${skill.name}" execution failed.`,
      // P1: a code-skill provider failure now carries its classification too, so
      // an in-skill callProvider 401 surfaces the recovery chip — not just the
      // declarative-verb path above. Set by the IS (HubApiError.body) or the
      // in-process sandbox (dispatch result); undefined for a non-provider failure.
      errorClass: envelope.errorClass,
      providerRef: envelope.providerRef,
      ...(envelope.held ? { held: envelope.held } : {}),
      // A rate limit's time to try again, read at the dispatcher from the
      // provider's Retry-After: without it the sync cannot wait as asked.
      ...(envelope.retryAt ? { retryAt: envelope.retryAt } : {}),
    };
  }
  return { kind: "run", skillId: skill.id, result: envelope.result };
}
