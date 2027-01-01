/**
 * AUTOMATION DRY RUN — what ONE run of an automation WOULD do on one trigger,
 * step by step, writing nothing and calling nothing outside the pod.
 *
 * ── One executor, not two (decision 1a016724 R2: "dry run for every rule") ──
 * There is no second walker here. The dry run is the REAL executor
 * (`executeAutomationFlow`, `automation-executor.ts`) in its dry mode: the same
 * topological walk, the same condition / switch pruning, the same loop bodies,
 * the same template resolution, the same principal resolver, the same
 * fail-fast and `continueOnError` handling. Read and pure steps (query,
 * entity_read, related_entities, the ledger and message reads, transform,
 * guard, compute, select, condition, switch, loop) RUN for real: they write
 * nothing. Only the steps that would change something or reach outside
 * ({@link PREVIEWED_NODE_TYPES}) are handed to {@link previewEffectStep}
 * instead of their executor, and the executor skips its own run ledger
 * (run row, step rows, session, narration) in dry mode.
 *
 * ── A preview reads through the live step's OWN plan half ──────────────────
 * Each preview calls the same read-only half the live step calls before it
 * writes: the governance verdict `decideAutomationWrite` (the live gate is
 * that verdict plus its proposal / receipt), the status-move plan
 * `planStatusMoveFromAutomation`, the fetch plan `planFetchStep` (guards,
 * templates, SSRF check: no secret is resolved), the create-dedupe read
 * `entityCreateDedupeSkip`, the confused-deputy guards. A verdict that makes
 * the live step throw makes the preview throw the same error class, so the
 * walk stops (or goes on) exactly where the real run would.
 *
 * ── What a preview says ─────────────────────────────────────────────────────
 * Per step: the write it would make (with before/after for an edit), the call
 * it would make outside the pod ("would call X", never made), whether it would
 * need approval, and its act type. The act type is `"unknown"` until the
 * act-type lane (governance engine, `@synap-core/types`) lands: nothing in
 * this package classifies acts yet, and guessing one here would be a second
 * classification.
 *
 * ── Placeholders ────────────────────────────────────────────────────────────
 * A step that would create a record hands later steps a placeholder id
 * (deterministic per run, node and loop item), recorded in
 * {@link DryRunReport.placeholders}, so `{{steps.create.output.entityId}}`
 * resolves the way it would live, and a later edit of that record is said as
 * an edit of "the record step X would create" instead of a lookup that fails.
 */
import {
  inRunSpace,
  noSpaceLinkRefusal,
  noSpaceRecordReach,
  runWriteSpace,
} from "../utils/run-space.js";
import { runReadWhere } from "./entity-query-scope.js";
import type { AutomationReadScope } from "@synap-core/types/automations";
import {
  db,
  and,
  eq,
  isNull,
  entities,
  automations,
  automationClaims,
  normalizeCommandNodeData,
} from "@synap/database";
import { validateExternalUrl } from "@synap/shared-utils";
import { isAiDispatchNode } from "@synap-core/types/automations";
import { deterministicUuidV5 } from "../utils/deterministic-uuid.js";
import {
  AUTOMATION_WRITE_NEEDS_SPACE,
  decideAutomationWrite,
  ASKS_FIRST_WAKE_REFUSAL,
  guardAgentOutwardEffect,
  guardProducerEffect,
  PolicyBlockedError,
  type AutomationWriteDecision,
} from "../utils/automation-governance.js";
import {
  lifecycleSlugOf,
  planStatusMoveFromAutomation,
} from "../utils/lifecycle-move.js";
import { nestedRunChain } from "../utils/automation-start.js";
import {
  deepResolveTemplates,
  resolveInputMapping,
  resolveTemplate,
} from "./template-resolve.js";
import { resolveSingleReferenceParam } from "./steps/reference-param.js";
import { fetchMethodWrites, planFetchStep } from "./steps/fetch.js";
import {
  assertProducerReviewedOutputType,
  entityCreateDedupeSkip,
} from "./steps/output.js";
import { resolveNeedVerbViaPod } from "./capability-dispatch.js";
import type {
  RunChainContext,
  StepContext,
} from "./automation-executor-types.js";
import type { UnresolvedReference } from "./unresolved-references.js";

import { PREVIEWED_NODE_TYPES, READ_ONLY_NODE_TYPES } from "./node-effects.js";

export { PREVIEWED_NODE_TYPES, READ_ONLY_NODE_TYPES };

export function isPreviewedNodeType(type: string | undefined): boolean {
  return typeof type === "string" && PREVIEWED_NODE_TYPES.has(type);
}

/**
 * Would the step need a person?
 *   - `none`: no gate applies (a read, a notification to the owner, a cursor);
 *   - `auto`: the gate it goes through would let it through;
 *   - `needs_approval`: it would become a proposal a person reviews;
 *   - `blocked`: governance would refuse it (the run stops there unless the
 *     step continues on error);
 *   - `unknown`: decided only when it runs (a capability's own gate, an AI
 *     task's own writes).
 */
export type DryRunApproval =
  "none" | "auto" | "needs_approval" | "blocked" | "unknown";

export interface DryRunWrite {
  kind:
    | "create"
    | "update"
    | "status_move"
    | "state"
    | "notification"
    | "message"
    | "claim"
    | "other";
  /** What it writes: a record (`entity`), the automation's state, a channel… */
  target: {
    type: string;
    id?: string | null;
    profileSlug?: string | null;
    title?: string | null;
    /** The node that would create this record in the same run (a placeholder). */
    createdByNodeId?: string;
  };
  /** The fields it changes, as they are now (an edit only; null = not readable). */
  before?: Record<string, unknown> | null;
  /** The same fields after the write. */
  after?: Record<string, unknown> | null;
}

export interface DryRunStepPreview {
  nodeId: string;
  nodeType: string;
  label: string | null;
  /** `output` steps: which write (`entity_create`, `webhook`…). */
  outputType?: string;
  /**
   * - `ran`: a read or pure step, run for real (it writes nothing);
   * - `would_do`: a step that would write or call, previewed;
   * - `skipped`: on a branch the run would not take, or filtered out;
   * - `failed`: the real run would fail (or be blocked) here.
   */
  status: "ran" | "would_do" | "skipped" | "failed";
  /** One plain sentence: what this step would do. */
  summary: string;
  write?: DryRunWrite;
  /** A call outside the pod it would make — never made in a dry run. */
  outsideCall?: { service: string; detail: string };
  approval: DryRunApproval;
  approvalReason?: string;
  /**
   * The act type (send outside, pay, delete, publish…). `"unknown"` until the
   * governance engine classifies acts (act-type lane); never guessed here.
   */
  actType: "unknown";
  /** It would start an AI task, counted against the run's AI budget. */
  aiDispatch?: boolean;
  /** A read or pure step's real output, capped ({@link capPreviewValue}). */
  output?: unknown;
  error?: string;
  /** Inside a loop body: the item index. */
  iteration?: number;
  /** `{{…}}` references the step resolved to nothing. */
  unresolvedRefs?: UnresolvedReference[];
}

/** What one dry run of one trigger came to. */
export interface DryRunReport {
  /**
   * How the real run would end: `completed`, `failed`, `blocked_by_policy`,
   * or `skipped` (its precondition is false, or its last act found nothing
   * to do).
   */
  outcome: "completed" | "failed" | "blocked_by_policy" | "skipped";
  /** Why it would be skipped or fail (the first failure), when it would. */
  reason?: string;
  steps: DryRunStepPreview[];
  /** Placeholder id → the node that would create that record. */
  placeholders: Record<string, string>;
}

export function emptyDryRunReport(): DryRunReport {
  return { outcome: "completed", steps: [], placeholders: {} };
}

/** What a preview needs to know about the run it previews. */
export interface PreviewEnv {
  runId: string;
  workspaceId: string | null;
  ownerId: string;
  runContext: RunChainContext;
  producerAgentUserId: string | null | undefined;
  report: DryRunReport;
  /** What the run reads (`runReadWhere`): a preview never shows more. */
  readScope?: AutomationReadScope;
}

const PREVIEW_VALUE_MAX = 4000;

/** A step output small enough to hand back, or a marked cut of it. */
export function capPreviewValue(value: unknown): unknown {
  let json: string;
  try {
    json = JSON.stringify(value) ?? "null";
  } catch {
    return { truncated: true, preview: String(value) };
  }
  if (json.length <= PREVIEW_VALUE_MAX) return value;
  return { truncated: true, preview: json.slice(0, PREVIEW_VALUE_MAX) };
}

/**
 * A preview attached to the error the step throws, so the executor's catch
 * records what the step WOULD have done next to why the run stops there.
 */
const previewsOfErrors = new WeakMap<object, DryRunStepPreview>();

function withPreview<E extends Error>(err: E, preview: DryRunStepPreview): E {
  previewsOfErrors.set(err, preview);
  return err;
}

export function previewOfError(err: unknown): DryRunStepPreview | undefined {
  return err && typeof err === "object" ? previewsOfErrors.get(err) : undefined;
}

function labelOf(node: { data?: unknown }): string | null {
  const label = (node.data as { label?: unknown } | undefined)?.label;
  return typeof label === "string" && label.trim() ? label : null;
}

function approvalOfDecision(d: AutomationWriteDecision): {
  approval: DryRunApproval;
  approvalReason?: string;
} {
  if (d.verdict === "denied") {
    return { approval: "blocked", approvalReason: d.reason };
  }
  if (d.verdict === "propose") {
    return {
      approval: "needs_approval",
      ...(d.propose.policyReason
        ? { approvalReason: d.propose.policyReason }
        : {}),
    };
  }
  return { approval: "auto" };
}

/** The worse of two verdicts, for a step that writes twice (a field + a status). */
function worseApproval(a: DryRunApproval, b: DryRunApproval): DryRunApproval {
  const rank: Record<DryRunApproval, number> = {
    none: 0,
    auto: 1,
    unknown: 2,
    needs_approval: 3,
    blocked: 4,
  };
  return rank[a] >= rank[b] ? a : b;
}

function hostOf(url: string): string {
  try {
    return new URL(url).host || url;
  } catch {
    return url;
  }
}

function pick(
  source: Record<string, unknown> | null | undefined,
  keys: readonly string[]
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const k of keys) out[k] = source?.[k] ?? null;
  return out;
}

interface StepNode {
  id: string;
  type: string;
  data?: unknown;
}

/**
 * Preview ONE step the executor would run for real outside a dry run. Answers
 * the output later steps read (shaped like the live step's output) and the
 * preview to record. Throws where the live step would throw before writing
 * (the error carries the preview, {@link previewOfError}).
 */
export async function previewEffectStep(
  node: StepNode,
  context: StepContext,
  env: PreviewEnv
): Promise<{ output: unknown; preview: DryRunStepPreview }> {
  const base = {
    nodeId: node.id,
    nodeType: node.type,
    label: labelOf(node),
    actType: "unknown" as const,
    ...(context.loop ? { iteration: context.loop.index } : {}),
  };
  const data = (node.data ?? {}) as Record<string, unknown>;

  switch (node.type) {
    case "output":
      return previewOutputStep(
        node,
        data as { outputType: string; config: Record<string, unknown> },
        context,
        env,
        base
      );

    case "command": {
      const guard = await guardProducerEffect({
        producerAgentUserId: env.producerAgentUserId,
        principalUserId: env.ownerId,
        workspaceId: env.workspaceId,
        subjectType: "capability",
        action: "execute",
      });
      const cmd = normalizeCommandNodeData(
        data as unknown as Parameters<typeof normalizeCommandNodeData>[0]
      );
      const inputs = resolveInputMapping(cmd.inputMapping, context);
      const name =
        cmd.commandTitle ?? (data.commandId as string | undefined) ?? "a task";
      const preview: DryRunStepPreview = {
        ...base,
        status: "would_do",
        summary: `Would ask the AI to run "${name}".`,
        outsideCall: {
          service: "AI (intelligence service)",
          detail: `would run "${name}" with ${Object.keys(inputs).length} input(s)`,
        },
        aiDispatch: true,
        output: capPreviewValue(inputs),
        ...("block" in guard
          ? { approval: "blocked", approvalReason: guard.reason }
          : {
              approval: "unknown",
              approvalReason:
                "The AI task's own changes are governed when it runs.",
            }),
      };
      if ("block" in guard) {
        throw withPreview(
          new PolicyBlockedError(
            guard.kind,
            `command cannot auto-execute: an agent produced this trigger (confused-deputy guard)${guard.reason ? `: ${guard.reason}` : ""}`
          ),
          preview
        );
      }
      return {
        output: "(the AI's answer: not generated in a dry run)",
        preview,
      };
    }

    case "skill":
    case "capability": {
      let verbId =
        node.type === "skill"
          ? (data.skillId as string | undefined)
          : (data.verbId as string | undefined);
      if (!verbId && node.type === "capability" && data.need) {
        try {
          const resolved = await resolveNeedVerbViaPod({
            need: String(data.need),
            workspaceId: env.workspaceId,
            userId: env.ownerId,
          });
          if ("reason" in resolved) {
            throw new Error(`Capability node cannot run: ${resolved.reason}`);
          }
          verbId = resolved.verbId;
        } catch (err) {
          throw withPreview(
            err instanceof Error ? err : new Error(String(err)),
            {
              ...base,
              status: "failed",
              summary: `Would run what "${String(data.need)}" names in this space.`,
              approval: "unknown",
            }
          );
        }
      }
      if (!verbId) {
        throw new Error(
          node.type === "skill"
            ? "Skill node has no skillId"
            : "Capability node has no verbId"
        );
      }
      const dot = verbId.indexOf(".");
      const guard = await guardProducerEffect({
        producerAgentUserId: env.producerAgentUserId,
        principalUserId: env.ownerId,
        workspaceId: env.workspaceId,
        subjectType:
          node.type === "capability" && dot > 0
            ? verbId.slice(0, dot)
            : "capability",
        action:
          node.type === "capability" && dot > 0
            ? verbId.slice(dot + 1)
            : "execute",
      });
      const inputs = deepResolveTemplates(
        (data.inputMapping as Record<string, unknown> | undefined) ?? {},
        context
      ) as Record<string, unknown>;
      const preview: DryRunStepPreview = {
        ...base,
        status: "would_do",
        summary: `Would run ${node.type === "skill" ? "skill" : "capability"} "${verbId}".`,
        outsideCall: {
          service: verbId,
          detail: `would call "${verbId}" with ${Object.keys(inputs).length} input(s); it may reach a connected service`,
        },
        output: capPreviewValue(inputs),
        ...("block" in guard
          ? { approval: "blocked", approvalReason: guard.reason }
          : {
              approval: "unknown",
              approvalReason: "The capability's own gate decides when it runs.",
            }),
      };
      if ("block" in guard) {
        throw withPreview(
          new PolicyBlockedError(
            guard.kind,
            `${verbId} cannot auto-execute: an agent produced this trigger (confused-deputy guard)${guard.reason ? `: ${guard.reason}` : ""}`
          ),
          preview
        );
      }
      return {
        output:
          node.type === "skill"
            ? { dryRun: true, skillId: verbId }
            : { dryRun: true, verbId },
        preview,
      };
    }

    case "fetch": {
      const method = String(data.method ?? "GET").toUpperCase();
      let planned: Awaited<ReturnType<typeof planFetchStep>>;
      try {
        planned = await planFetchStep(
          data as Parameters<typeof planFetchStep>[0],
          context,
          env.ownerId,
          {
            workspaceId: env.workspaceId,
            producerAgentUserId: env.producerAgentUserId,
            governedAgentUserId: env.runContext.actorAgentUserId,
            asksFirstWrites: env.runContext.asksFirstWrites,
          }
        );
      } catch (err) {
        const e = err instanceof Error ? err : new Error(String(err));
        throw withPreview(e, {
          ...base,
          status: "failed",
          summary: `Would not call ${method} ${String(data.url ?? "")}.`,
          approval: e instanceof PolicyBlockedError ? "blocked" : "none",
          ...(e instanceof PolicyBlockedError
            ? { approvalReason: e.message }
            : {}),
        });
      }
      // ASKS FIRST: a request that writes is filed for the owner's yes, the
      // live step's rule (`steps/fetch.ts`); a read runs.
      const asksFirst =
        env.runContext.asksFirstWrites === true && fetchMethodWrites(method);
      return {
        output: asksFirst
          ? { status: "proposed", proposalId: null, url: planned.resolvedUrl }
          : { dryRun: true, url: planned.resolvedUrl },
        preview: {
          ...base,
          status: "would_do",
          summary: asksFirst
            ? `Would ask you before calling ${method} ${planned.resolvedUrl}.`
            : `Would call ${method} ${planned.resolvedUrl}.`,
          outsideCall: {
            service: hostOf(planned.resolvedUrl),
            detail: `would call ${method} ${planned.resolvedUrl}${planned.resolvedBody ? " with a body" : ""} (headers: ${Object.keys(planned.resolvedHeaders).join(", ") || "none"})`,
          },
          ...(asksFirst
            ? {
                approval: "needs_approval" as const,
                approvalReason:
                  "This automation asks you before it sends a request outside the pod: you approve it, then it is sent once.",
              }
            : { approval: "auto" as const }),
        },
      };
    }

    case "delay": {
      const duration = String(data.duration ?? "");
      return {
        output: {
          status: "delayed",
          duration,
          resumeAfter: null,
        },
        preview: {
          ...base,
          status: "would_do",
          summary: `Would wait ${duration}, then go on with the next steps.`,
          approval: "none",
        },
      };
    }

    case "sub_automation": {
      const targetId = data.automationId as string | undefined;
      if (!targetId) throw new Error("sub_automation node has no automationId");
      const nested = nestedRunChain(env.runContext, {
        runId: deterministicUuidV5(`dry-run:${env.runId}:${node.id}`),
        automationId: targetId,
      });
      if (!nested.ok) throw new Error(nested.reason);
      const payload = resolveInputMapping(
        (data.payloadMapping as Record<string, string> | undefined) ?? {},
        context
      );
      const [target] = await db
        .select({ name: automations.name })
        .from(automations)
        .where(eq(automations.id, targetId))
        .limit(1);
      if (!target) {
        throw new Error(
          `sub_automation: target automation ${targetId} not found`
        );
      }
      return {
        output: { dryRun: true, automationId: targetId },
        preview: {
          ...base,
          status: "would_do",
          summary: `Would start the automation "${target.name}" (its own steps are not previewed here).`,
          output: capPreviewValue(payload),
          approval: "unknown",
          approvalReason: "Its steps are governed when it runs.",
        },
      };
    }

    case "playbook_run": {
      if (!data.playbookId && !data.playbookName) {
        throw new Error("playbook_run node has no playbookId or playbookName");
      }
      const mode = (data.mode as string | undefined) ?? "run";
      const name = String(data.playbookName ?? data.playbookId);
      // The live step's confused-deputy guard (`steps/playbook-run.ts`): a
      // propose-mode node launches nothing, so it is skipped for that mode.
      if (mode !== "propose") {
        const guard = await guardProducerEffect({
          producerAgentUserId: env.producerAgentUserId,
          principalUserId: env.ownerId,
          workspaceId: env.workspaceId,
          subjectType: "playbook",
          action: "run",
        });
        if ("block" in guard) {
          throw withPreview(
            new PolicyBlockedError(
              guard.kind,
              `playbook_run cannot auto-execute: an agent produced this trigger (confused-deputy guard)${guard.reason ? `: ${guard.reason}` : ""}`
            ),
            {
              ...base,
              status: "failed",
              summary: `Would not start the playbook "${name}".`,
              approval: "blocked",
              ...(guard.reason ? { approvalReason: guard.reason } : {}),
            }
          );
        }
      }
      const params = resolveInputMapping(
        (data.paramsMapping as Record<string, string> | undefined) ?? {},
        context
      );
      const ai = isAiDispatchNode(node);
      return {
        output: { status: "would_start", playbook: name, mode },
        preview: {
          ...base,
          status: "would_do",
          summary:
            mode === "propose"
              ? `Would propose running the playbook "${name}".`
              : mode === "appointment"
                ? `Would schedule a session of the playbook "${name}".`
                : `Would start the playbook "${name}".`,
          ...(ai ? { aiDispatch: true } : {}),
          output: capPreviewValue(params),
          ...(mode === "propose"
            ? { approval: "needs_approval" as const }
            : {
                approval: "unknown" as const,
                approvalReason:
                  "The playbook's own steps are governed when it runs.",
              }),
        },
      };
    }

    case "claim": {
      const namespace = String(
        resolveTemplate(String(data.namespace ?? ""), context) ?? ""
      ).trim();
      const key = String(
        resolveTemplate(String(data.key ?? ""), context) ?? ""
      ).trim();
      if (!namespace || !key) {
        throw new Error("claim node requires a non-empty namespace and key");
      }
      const [existing] = await db
        .select({ ownerRunId: automationClaims.ownerRunId })
        .from(automationClaims)
        .where(
          and(
            eq(automationClaims.namespace, namespace),
            eq(automationClaims.claimKey, key),
            inRunSpace(automationClaims.workspaceId, env.workspaceId)
          )
        )
        .limit(1);
      return {
        output: existing
          ? { claimed: false, ownerRunId: existing.ownerRunId }
          : { claimed: true, claimId: null, ownerRunId: env.runId },
        preview: {
          ...base,
          status: "would_do",
          summary: existing
            ? `"${key}" is already claimed by an earlier run: this run would not claim it.`
            : `Would claim "${key}" so no other run handles it.`,
          write: {
            kind: "claim",
            target: { type: "claim", id: null, title: `${namespace}/${key}` },
          },
          approval: "none",
        },
      };
    }
  }
  throw new Error(`No dry-run preview for step type "${node.type}"`);
}

async function previewOutputStep(
  node: StepNode,
  data: { outputType: string; config: Record<string, unknown> },
  context: StepContext,
  env: PreviewEnv,
  base: Pick<
    DryRunStepPreview,
    "nodeId" | "nodeType" | "label" | "actType" | "iteration"
  >
): Promise<{ output: unknown; preview: DryRunStepPreview }> {
  const outputType = data.outputType;
  const withType = { ...base, outputType };
  assertProducerReviewedOutputType(
    outputType,
    env.producerAgentUserId,
    env.ownerId
  );
  const config = deepResolveTemplates(data.config ?? {}, context) as Record<
    string,
    unknown
  >;
  const writeSpace = runWriteSpace(env.workspaceId, env.runContext);
  const gateOpts = {
    ownerId: env.ownerId,
    actorAgentUserId: env.runContext.actorAgentUserId,
    asksFirstWrites: env.runContext.asksFirstWrites,
    workspaceId: writeSpace,
    producerAgentUserId: env.producerAgentUserId,
  };

  switch (outputType) {
    case "entity_create": {
      const profileSlug = (config.profileSlug as string) ?? "note";
      const title = config.title as string;
      const properties = (config.properties ?? {}) as Record<string, unknown>;
      const body =
        typeof config.body === "string" && config.body.trim()
          ? config.body
          : undefined;
      const duplicate = await entityCreateDedupeSkip({
        dedupeBy: config.dedupeBy as string | undefined,
        properties,
        profileSlug,
        workspaceId: env.workspaceId,
        ownerId: env.ownerId,
        saveWorkspaceId: env.runContext.saveWorkspaceId,
        readScope: env.readScope,
        automationId: env.runContext.automationId,
      });
      if (duplicate) {
        return {
          output: duplicate,
          preview: {
            ...withType,
            status: "skipped",
            summary:
              duplicate.reason === "duplicate"
                ? `Would not create: a ${profileSlug} with the same ${String(config.dedupeBy)} already exists.`
                : `Would not create: its ${String(config.dedupeBy)} is empty.`,
            approval: "none",
          },
        };
      }
      const decision = await decideAutomationWrite({
        ...gateOpts,
        subjectType: "entity",
        action: "create",
        data: { profileSlug, title, properties },
        subjectProfileSlug: profileSlug,
      });
      const write: DryRunWrite = {
        kind: "create",
        target: { type: "entity", id: null, profileSlug, title: title ?? null },
        before: null,
        after: {
          title: title ?? null,
          ...properties,
          ...(body ? { body: `${body.length} characters of text` } : {}),
        },
      };
      const preview: DryRunStepPreview = {
        ...withType,
        status: decision.verdict === "denied" ? "failed" : "would_do",
        summary:
          decision.verdict === "propose"
            ? `Would propose creating the ${profileSlug} "${title ?? ""}".`
            : `Would create the ${profileSlug} "${title ?? ""}".`,
        write,
        ...approvalOfDecision(decision),
      };
      if (decision.verdict === "denied") {
        throw withPreview(
          new PolicyBlockedError(
            "deny",
            `entity_create denied by governance: ${decision.reason}`
          ),
          preview
        );
      }
      if (decision.verdict === "propose") {
        return {
          output: {
            status: "proposed",
            proposalId: null,
            ...(body ? { bodyDeferred: true } : {}),
          },
          preview,
        };
      }
      const placeholder = deterministicUuidV5(
        `dry-run:${env.runId}:${node.id}:${context.loop?.index ?? "-"}`
      );
      env.report.placeholders[placeholder] = node.id;
      write.target.id = placeholder;
      return {
        output: { status: "created", entityId: placeholder, title },
        preview,
      };
    }

    case "entity_update": {
      const entityId = resolveSingleReferenceParam(
        config.entityId,
        "entity_update.entityId"
      );
      const properties = {
        ...((config.properties ?? {}) as Record<string, unknown>),
      };
      const title =
        typeof config.title === "string" && config.title.trim()
          ? config.title.trim()
          : undefined;
      const description =
        typeof config.description === "string" ? config.description : undefined;
      if (!entityId)
        throw new Error("entity_update requires entityId in config");

      const createdByNodeId = env.report.placeholders[entityId];
      // Read only what the run's space can see (the space's rows and
      // pod-wide ones): the preview never shows a record outside it.
      const [row] = createdByNodeId
        ? []
        : await db
            .select({
              type: entities.type,
              title: entities.title,
              properties: entities.properties,
            })
            .from(entities)
            .where(
              and(
                eq(entities.id, entityId),
                await runReadWhere({
                  workspaceId: env.workspaceId,
                  ownerId: env.ownerId,
                  readScope: env.readScope,
                }),
                isNull(entities.deletedAt)
              )
            )
            .limit(1);

      // As the live step: a run in no space is refused a record out of its
      // reach. A record of the save space stays unread here (`row` above).
      const reach =
        env.workspaceId === null && writeSpace && !createdByNodeId
          ? await noSpaceRecordReach({
              entityId,
              saveWorkspaceId: writeSpace,
              ownerId: env.ownerId,
            })
          : null;
      if (reach && !reach.ok) {
        throw withPreview(
          new PolicyBlockedError(
            "deny",
            `entity_update refused: ${reach.reason}`
          ),
          {
            ...withType,
            status: "failed",
            summary: "Would not change that record.",
            approval: "blocked",
            approvalReason: reach.reason,
          }
        );
      }

      // The lifecycle split, as the live step: the status key is MOVED.
      let statusWrite: DryRunWrite | undefined;
      let statusApproval: DryRunApproval = "none";
      let statusReason: string | undefined;
      let statusProposed = false;
      const lifecycleSlug =
        createdByNodeId || (!row && !reach)
          ? null
          : await lifecycleSlugOf(entityId, writeSpace);
      const hadStatus =
        lifecycleSlug !== null &&
        Object.prototype.hasOwnProperty.call(properties, lifecycleSlug);
      if (hadStatus && lifecycleSlug) {
        const to = properties[lifecycleSlug];
        delete properties[lifecycleSlug];
        if (typeof to === "string" && to !== "") {
          const planned = await planStatusMoveFromAutomation({
            workspaceId: writeSpace,
            entityId,
            to,
          });
          if (planned.status === "conflict" || planned.status === "refused") {
            throw new Error(
              `entity_update: status move not applied (${planned.status === "conflict" ? `moved meanwhile, now "${planned.actual ?? "none"}"` : planned.reason})`
            );
          }
          if (planned.status === "move") {
            const decision = await decideAutomationWrite({
              ...gateOpts,
              subjectType: "entity",
              action: "transition",
              privateRecord: reach?.privateRecord,
              lifecycleMove: planned.lifecycleMove,
              data: { entityId, to: planned.to },
              subjectProfileSlug: planned.target.entityType ?? undefined,
            });
            const verdict = approvalOfDecision(decision);
            statusApproval = verdict.approval;
            statusReason = verdict.approvalReason;
            statusProposed = decision.verdict === "propose";
            statusWrite = {
              kind: "status_move",
              target: {
                type: "entity",
                id: entityId,
                title: row?.title ?? null,
              },
              before: { [lifecycleSlug]: planned.target.current },
              after: { [lifecycleSlug]: planned.to },
            };
            if (decision.verdict === "denied") {
              throw withPreview(
                new PolicyBlockedError(
                  "deny",
                  `status move denied by governance: ${decision.reason}`
                ),
                {
                  ...withType,
                  status: "failed",
                  summary: `Would not move "${row?.title ?? entityId}" to ${planned.to}.`,
                  write: statusWrite,
                  approval: "blocked",
                  approvalReason: decision.reason,
                }
              );
            }
          }
        }
      }

      const changedKeys = Object.keys(properties);
      const onlyStatus =
        hadStatus &&
        changedKeys.length === 0 &&
        title === undefined &&
        description === undefined;
      const who = row?.title ?? (createdByNodeId ? "the new record" : entityId);
      if (onlyStatus) {
        return {
          output: statusProposed
            ? { status: "proposed", proposalId: null }
            : { status: "updated", entityId },
          preview: {
            ...withType,
            status: statusWrite ? "would_do" : "skipped",
            summary: statusWrite
              ? `Would ${statusProposed ? "propose moving" : "move"} "${who}" from ${String(statusWrite.before?.[lifecycleSlug as string] ?? "none")} to ${String(statusWrite.after?.[lifecycleSlug as string])}.`
              : `"${who}" is already at that status: nothing would change.`,
            ...(statusWrite ? { write: statusWrite } : {}),
            approval: statusApproval,
            ...(statusReason ? { approvalReason: statusReason } : {}),
          },
        };
      }

      const decision = await decideAutomationWrite({
        ...gateOpts,
        subjectType: "entity",
        action: "update",
        privateRecord: reach?.privateRecord,
        data: { entityId, properties },
        subjectProfileSlug: row?.type ?? reach?.type,
      });
      const beforeProps = (row?.properties ?? null) as Record<
        string,
        unknown
      > | null;
      const write: DryRunWrite = {
        kind: "update",
        target: {
          type: "entity",
          id: entityId,
          profileSlug: row?.type ?? null,
          title: row?.title ?? null,
          ...(createdByNodeId ? { createdByNodeId } : {}),
        },
        before: createdByNodeId
          ? null
          : {
              ...pick(beforeProps, changedKeys),
              ...(title !== undefined ? { title: row?.title ?? null } : {}),
            },
        after: {
          ...properties,
          ...(title !== undefined ? { title } : {}),
        },
      };
      const verdict = approvalOfDecision(decision);
      const approval = worseApproval(verdict.approval, statusApproval);
      const preview: DryRunStepPreview = {
        ...withType,
        status: decision.verdict === "denied" ? "failed" : "would_do",
        summary: `Would ${decision.verdict === "propose" ? "propose changing" : "change"} ${changedKeys.length + (title !== undefined ? 1 : 0)} field(s) of "${who}"${statusWrite ? `, and move its status to ${String(statusWrite.after?.[lifecycleSlug as string])}` : ""}.`,
        write,
        approval,
        ...((verdict.approvalReason ?? statusReason)
          ? { approvalReason: verdict.approvalReason ?? statusReason }
          : {}),
      };
      if (!row && !createdByNodeId && !reach) {
        preview.summary += " The record could not be read now.";
      }
      if (decision.verdict === "denied") {
        throw withPreview(
          new PolicyBlockedError(
            "deny",
            `entity_update denied by governance: ${decision.reason}`
          ),
          preview
        );
      }
      if (decision.verdict === "propose") {
        return {
          output: { status: "proposed", proposalId: null },
          preview,
        };
      }
      return {
        output: statusProposed
          ? {
              status: "proposed",
              proposalId: null,
              entityId,
              updatedProperties: changedKeys,
            }
          : { status: "updated", entityId },
        preview,
      };
    }

    case "webhook":
    case "channel_message": {
      const subjectType = outputType;
      const producer = await guardProducerEffect({
        producerAgentUserId: env.producerAgentUserId,
        principalUserId: env.ownerId,
        workspaceId: env.workspaceId,
        subjectType,
        action: "send",
      });
      // The outward guard: always for a webhook (it leaves the pod); for a
      // channel post only when its destination is external, which the live
      // step decides from the channel it resolves (`steps/output.ts`). The
      // preview does not resolve the channel, so a channel post that WOULD
      // be blocked if its channel is external says so, without failing.
      const outward =
        "block" in producer
          ? producer
          : await guardAgentOutwardEffect({
              governedAgentUserId: env.runContext.actorAgentUserId,
              workspaceId: env.workspaceId,
              subjectType,
              action: "send",
            });
      // ASKS FIRST: under the stamp the live step files the send for the
      // owner's yes instead of sending it (`steps/output.ts`), except a post
      // that wakes an agent, which stays refused.
      const asksFirst = env.runContext.asksFirstWrites === true;
      const wakeRefused =
        asksFirst &&
        outputType === "channel_message" &&
        config.wakeAgent === true
          ? ({
              block: true,
              kind: "review",
              reason: ASKS_FIRST_WAKE_REFUSAL,
            } as const)
          : null;
      const blocked =
        "block" in producer
          ? producer
          : "block" in outward && outputType === "webhook"
            ? outward
            : wakeRefused;
      const blockedIfExternal =
        outputType === "channel_message" && !blocked && "block" in outward;
      const askedFirst = asksFirst && !blocked;
      const askReason =
        outputType === "webhook"
          ? "This automation asks you before it sends a request outside the pod: you approve it, then it is sent once."
          : "This automation asks you before it posts a message: you approve it, then it is posted once.";

      if (outputType === "webhook") {
        const url = config.url as string;
        const preview: DryRunStepPreview = {
          ...withType,
          status: blocked ? "failed" : "would_do",
          summary: askedFirst
            ? `Would ask you before sending a webhook to ${url ? hostOf(url) : "(no address)"}.`
            : `Would send a webhook to ${url ? hostOf(url) : "(no address)"}.`,
          outsideCall: {
            service: url ? hostOf(url) : "webhook",
            detail: `would POST to ${url ?? "(no address)"}`,
          },
          ...(blocked
            ? { approval: "blocked" as const, approvalReason: blocked.reason }
            : askedFirst
              ? {
                  approval: "needs_approval" as const,
                  approvalReason: askReason,
                }
              : { approval: "auto" as const }),
        };
        if (blocked) {
          throw withPreview(
            new PolicyBlockedError(
              blocked.kind,
              `webhook not sent: ${blocked.reason ?? "governance refuses it"}`
            ),
            preview
          );
        }
        if (!url) throw new Error("webhook output requires url in config");
        const check = validateExternalUrl(url, { allowedPorts: "any" });
        if (!check.valid) {
          throw withPreview(
            new Error(`webhook output blocked: ${check.reason}`),
            { ...preview, status: "failed", approval: "none" }
          );
        }
        return {
          output: askedFirst
            ? { status: "proposed", proposalId: null, url }
            : { status: "sent", statusCode: null, url, dryRun: true },
          preview,
        };
      }

      const content = config.content as string | undefined;
      const where = config.channelId
        ? "the channel it names"
        : config.channelEntityRef
          ? "the record's own room"
          : config.channelType === "subjectEntity"
            ? "the room of the record this run is about"
            : config.channelType === "personal_thread"
              ? "your personal thread"
              : config.channelType === "proactive"
                ? "your feed"
                : "this automation's run channel";
      const preview: DryRunStepPreview = {
        ...withType,
        status: blocked ? "failed" : "would_do",
        summary: askedFirst
          ? `Would ask you before posting a message in ${where}.`
          : `Would post a message in ${where}${config.wakeAgent === true ? " and wake an agent there" : ""}.`,
        write: {
          kind: "message",
          target: {
            type: "channel",
            id: (config.channelId as string | undefined) ?? null,
          },
          after: { content: content ?? null },
        },
        ...(blocked
          ? { approval: "blocked" as const, approvalReason: blocked.reason }
          : blockedIfExternal
            ? {
                approval: "unknown" as const,
                approvalReason: askedFirst
                  ? `${askReason} Held instead if its channel reaches outside, because this automation runs under its agent's rules.`
                  : "Posted if its channel is inside the pod; held if the channel reaches outside, because this automation runs under its agent's rules.",
              }
            : askedFirst
              ? {
                  approval: "needs_approval" as const,
                  approvalReason: askReason,
                }
              : { approval: "auto" as const }),
      };
      if (blocked) {
        throw withPreview(
          new PolicyBlockedError(
            blocked.kind,
            `channel_message not posted: ${blocked.reason ?? "governance refuses it"}`
          ),
          preview
        );
      }
      if (!content) {
        throw withPreview(new Error("channel_message requires content"), {
          ...preview,
          status: "failed",
        });
      }
      return {
        output: askedFirst
          ? { status: "proposed", proposalId: null }
          : { status: "sent", messageId: null, channelId: null },
        preview,
      };
    }

    case "notification": {
      const body = (config.body ?? config.message) as string | undefined;
      const title = (config.title ?? "Automation notification") as string;
      if (!body) {
        return {
          output: { status: "skipped" },
          preview: {
            ...withType,
            status: "skipped",
            summary: "Would not notify: the message is empty.",
            approval: "none",
          },
        };
      }
      return {
        output: { status: "sent", title, body },
        preview: {
          ...withType,
          status: "would_do",
          summary: `Would notify you: "${title}".`,
          write: {
            kind: "notification",
            target: { type: "notification" },
            after: { title, body },
          },
          approval: "none",
        },
      };
    }

    case "set_state": {
      const patch = (config ?? {}) as Record<string, unknown>;
      const before = { ...(context.automation.state ?? {}) };
      const after = { ...before, ...patch };
      // As the live step does: later steps of THIS run read the merged state.
      context.automation.state = after;
      return {
        output: { status: "state_set", keys: Object.keys(patch) },
        preview: {
          ...withType,
          status: "would_do",
          summary: `Would remember ${Object.keys(patch).join(", ") || "nothing"} for the next run.`,
          write: {
            kind: "state",
            target: { type: "automation_state", id: context.automation.id },
            before: pick(before, Object.keys(patch)),
            after: pick(after, Object.keys(patch)),
          },
          approval: "none",
        },
      };
    }

    default: {
      // session_update, the outcome verbs, record_observation, the facet and
      // relation verbs: their own doors decide governance when they run.
      const known = new Set([
        "session_update",
        "complete_outcome",
        "post_evidence",
        "reevaluate_criterion",
        "record_observation",
        "facet_attach",
        "facet_update",
        "facet_detach",
        "relation_create",
      ]);
      if (!known.has(outputType)) {
        return {
          output: { status: "unknown_output_type", outputType },
          preview: {
            ...withType,
            status: "would_do",
            summary: `Does nothing: "${outputType}" is not a step this pod knows.`,
            approval: "none",
          },
        };
      }
      // The one refusal the live step raises before its own door: a run in
      // no space, on a role or link it may not write.
      if (env.workspaceId === null && /^(facet_|relation_)/.test(outputType)) {
        const reason = writeSpace
          ? await noSpaceLinkRefusal(config, {
              saveWorkspaceId: writeSpace,
              ownerId: env.ownerId,
            })
          : outputType === "relation_create"
            ? AUTOMATION_WRITE_NEEDS_SPACE
            : null;
        if (reason) {
          throw withPreview(
            new PolicyBlockedError("deny", `${outputType} refused: ${reason}`),
            {
              ...withType,
              status: "failed",
              summary: `Would not run "${outputType}".`,
              approval: "blocked",
              approvalReason: reason,
            }
          );
        }
      }
      return {
        output: { status: "would_run", outputType },
        preview: {
          ...withType,
          status: "would_do",
          summary: `Would run "${outputType}".`,
          write: {
            kind: "other",
            target: { type: outputType },
            after: capPreviewValue(config) as Record<string, unknown>,
          },
          approval: "unknown",
          approvalReason: "Its own door decides when it runs.",
        },
      };
    }
  }
}

/** One sentence for a step that RAN in a dry run (a read or a pure step). */
export function describeReadStep(node: StepNode, output: unknown): string {
  const o = (output ?? {}) as Record<string, unknown>;
  const count = Array.isArray(output)
    ? output.length
    : Array.isArray(o.items)
      ? o.items.length
      : Array.isArray(o.entities)
        ? o.entities.length
        : typeof o.count === "number"
          ? o.count
          : null;
  switch (node.type) {
    case "condition":
      return `Checked a condition: ${o.result ? "yes" : "no"}.`;
    case "switch":
      return o.matched == null
        ? "Matched no branch: the steps after it would not run."
        : `Took the "${String(o.matched)}" branch.`;
    case "loop":
      return `Repeated its steps for ${String(o.itemCount ?? 0)} item(s).`;
    case "guard":
      return "Checked its guard: it passes.";
    default:
      return count === null
        ? `Read (${node.type}).`
        : `Read ${count} item(s) (${node.type}).`;
  }
}
