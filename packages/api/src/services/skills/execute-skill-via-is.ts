/**
 * executeSkillViaIS — the ONE wire contract for running a sandboxed skill.
 *
 * Skill code (`kind:"code"`) runs in the Intelligence Hub's isolated-vm executor
 * (it owns the sandbox + the Hub Protocol bridge), so the backend delegates over
 * HTTP. This helper is the single source of truth for that contract, imported by
 * BOTH the `/capabilities/execute` hub door AND the `capability.run` approve-
 * executor — so the path + body keys live in exactly one place.
 *
 * Contract (verified against intelligence-hub `routes/skills-route.ts`):
 *   POST {IS}/api/skills/execute
 *     body: { skillId, userId, parameters, workspaceId? }
 *     → SkillExecutionResult { success, result?, error?, executionTimeMs }
 *
 * NOTE: the IS execute route reads `parameters` (mapped to the skill's `args`),
 * NOT `context`, and takes the skill id in the BODY, not the path. The automation
 * worker's two skill calls were fixed to match this same contract.
 */

import type { FailureErrorClass } from "../../connectors/external-dispatch.js";
import type { HeldSend } from "../channels/held-sends.js";
import { getDefaultActiveService } from "../../utils/intelligence-routing.js";
import { isCallBudgetMs } from "@synap/intelligence-client";
import { isDelegationHeaders } from "@synap/database";

/**
 * A side effect a skill WOULD have performed live. A dry-run records it
 * host-side instead of performing it, so a caller can preview the skill's
 * writes and sends before approving it. Mirrors the Intelligence Hub type.
 */
export type RecordedEffect =
  | {
      kind: "propose.entity";
      profileSlug: string;
      title: string;
      properties?: Record<string, unknown>;
      content?: string;
    }
  | {
      kind: "callProvider";
      provider: string;
      method: string;
      path: string;
      body?: unknown;
      baseUrlOverride?: string;
    }
  | {
      kind: "fetch";
      url: string;
      method: string;
    };

/** Mirrors the Intelligence Hub `SkillExecutionResult`. */
export interface SkillExecutionResult {
  success: boolean;
  result?: unknown;
  error?: string;
  executionTimeMs?: number;
  /** The skill-runtime stdlib version the isolate booted with (`skill-stdlib.ts`). Set on success. */
  runtimeVersion?: number;
  /** Dry-run only: the side effects the skill intended, none of them performed. */
  dryRunEffects?: RecordedEffect[];
  /**
   * P1: when the skill failed BECAUSE an in-skill `callProvider` hit a classified
   * provider failure (e.g. a 401 → `auth`), these ride the envelope so the
   * `capability.run` executor can persist `data.failure` and the frontend can
   * render the recovery chip — the SAME contract the declarative-verb path uses.
   * Absent on success or a non-provider failure. The IS sets them from
   * `HubApiError.body`; the backend sandbox sets them from the dispatch result.
   */
  errorClass?: FailureErrorClass;
  providerRef?: string;
  /**
   * The in-skill provider call was a LinkedIn action its account may not make
   * today (`TriggerProviderActionResult.held`): not sent, it waits until
   * `held.until`. Set by the backend sandbox only.
   */
  held?: HeldSend;
  /**
   * The in-skill provider call was rate-limited and the provider named when to
   * try again (`Retry-After`, read at the dispatcher): ISO. Set by the backend
   * sandbox only; without it a caller cannot honour the provider's wait.
   */
  retryAt?: string;
}

export async function executeSkillViaIS(args: {
  skillId: string;
  userId: string;
  parameters?: Record<string, unknown>;
  /** The workspace this run is scoped to — threaded into the skill's `context`
   *  so code skills (e.g. propose.entity) default into the right workspace
   *  instead of landing pod-personal when the skill author doesn't pass one. */
  workspaceId?: string | null;
  timeoutMs?: number;
}): Promise<SkillExecutionResult> {
  // Resolve the IS endpoint + key the CANONICAL way: from the registered
  // `intelligence_services` row (credential decrypted via resolveServiceKey),
  // exactly like every other IS-outbound path (channels, capture, agents).
  // The raw env vars are a STALE fallback — re-provisioning (CP → pod) rotates
  // the key into the DB but never rewrites the container env, so reading
  // process.env.INTELLIGENCE_HUB_API_KEY here was sending a dead key and the IS
  // gateway rejected it with 401. getDefaultActiveService() returns the live DB
  // credential and only falls back to env when no service row exists.
  const { endpoint: isUrl, apiKey: isApiKey } = await getDefaultActiveService();

  const controller = new AbortController();
  // An explicit caller-supplied timeoutMs still wins; only the FALLBACK moves
  // off the 60s literal. `command` (a bounded IS action that may invoke a model)
  // rather than `generation` — /api/skills/execute runs one skill, it does not
  // loop like an agent turn. See is-call-budget.ts.
  const timer = setTimeout(
    () => controller.abort(),
    args.timeoutMs ?? isCallBudgetMs("command")
  );
  try {
    const res = await fetch(`${isUrl}/api/skills/execute`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-API-Key": isApiKey,
        // D4: the skill's hub calls run as `userId` on a per-run token.
        ...isDelegationHeaders({ isUrl, operatorUserId: args.userId }),
      },
      body: JSON.stringify({
        skillId: args.skillId,
        userId: args.userId,
        parameters: args.parameters ?? {},
        workspaceId: args.workspaceId ?? undefined,
      }),
      signal: controller.signal,
    });
    if (!res.ok) {
      const body = await res.text();
      throw new Error(`Skill execution failed: ${res.status} ${body}`);
    }
    return (await res.json()) as SkillExecutionResult;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * The IS dry-run wire (`POST {IS}/api/skills/:id/dry-run`), kept beside the
 * execute wire so the IS contract stays in this one file. Reached only through
 * `run-skill.ts` under the `SKILL_RUNTIME=is` rollback.
 *
 * The IS answers `{ result: <SkillExecutionResult>, dryRunEffects }`; this
 * returns that envelope with its effects, the same shape `runSkillInSandbox`
 * returns for a dry run.
 */
export async function dryRunSkillViaIS(args: {
  skillId: string;
  userId: string;
  parameters?: Record<string, unknown>;
  workspaceId?: string | null;
}): Promise<SkillExecutionResult> {
  const { endpoint: isUrl, apiKey: isApiKey } = await getDefaultActiveService();
  const res = await fetch(`${isUrl}/api/skills/${args.skillId}/dry-run`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-API-Key": isApiKey,
      // D4: the IS acts for userId on this dry-run — a per-run token.
      ...isDelegationHeaders({ isUrl, operatorUserId: args.userId }),
    },
    body: JSON.stringify({
      userId: args.userId,
      parameters: args.parameters ?? {},
      workspaceId: args.workspaceId ?? undefined,
    }),
  });
  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw new Error(`Skill dry-run failed: ${res.status} ${body}`.trim());
  }
  const data = (await res.json()) as {
    result?: SkillExecutionResult;
    dryRunEffects?: RecordedEffect[];
  };
  if (!data.result) {
    throw new Error("Skill dry-run failed: the IS answered without a result.");
  }
  return { ...data.result, dryRunEffects: data.dryRunEffects ?? [] };
}
