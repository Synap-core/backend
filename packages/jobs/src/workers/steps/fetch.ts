/**
 * `fetch` step executor — makes an HTTP request and returns status + body.
 */
import { randomUUID } from "crypto";
import { resolveTemplate } from "../template-resolve.js";
import { resolveAuthoredVaultRefs } from "../../utils/authored-vault-refs.js";
import {
  guardAgentOutwardEffect,
  guardProducerEffect,
  PolicyBlockedError,
  proposeAsksFirstSend,
} from "../../utils/automation-governance.js";
import { validateExternalUrl, safePublicFetch } from "@synap/shared-utils";
import type { StepContext } from "../automation-executor-types.js";

type FetchNodeData = {
  method: string;
  url: string;
  headers: Record<string, string>;
  body: string;
};

type FetchStepOpts = {
  workspaceId: string | null;
  /** The causal-chain producer (see the webhook node's guard in output.ts). */
  producerAgentUserId?: string | null;
  /** The run's governed agent (`RunChainContext.actorAgentUserId`). */
  governedAgentUserId?: string | null;
  /** The automation asks first (`RunChainContext.asksFirstWrites`). */
  asksFirstWrites?: boolean;
  /**
   * Where an asks-first request's proposal is filed: the run and the step's
   * place in it. A writing fetch under the stamp with none is refused (never
   * sent unasked).
   */
  asksFirstFiling?: {
    automationId: string;
    automationRunId: string;
    correlationId?: string;
    sessionId?: string;
    openSession?: () => Promise<string | undefined>;
    stepRunId?: string;
    nodeId?: string;
    /** The loop iteration, when the step runs in a loop body. */
    loopIndex?: number;
  };
};

/** Does this method write (anything but GET or HEAD)? */
export function fetchMethodWrites(method: unknown): boolean {
  const m = String(method ?? "GET").toUpperCase();
  return m !== "GET" && m !== "HEAD";
}

/** What a fetch step would send, before any secret is resolved. */
export interface PlannedFetch {
  resolvedUrl: string;
  resolvedHeaders: Record<string, string>;
  resolvedBody: string | undefined;
}

/**
 * The PLAN half of {@link executeFetchStep}: both governance guards, the
 * template resolution and the SSRF check (an asks-first request is filed
 * from this plan, by the live step). Throws exactly what the live step
 * throws before it sends; resolves NO vault secret and sends nothing. Shared
 * with the automation DRY RUN, which says "would call <url>" from it.
 */
export async function planFetchStep(
  data: FetchNodeData,
  context: StepContext,
  ownerId: string,
  opts: FetchStepOpts
): Promise<PlannedFetch> {
  // CONFUSED-DEPUTY GUARD, the same one the `webhook` node runs: a fetch sends
  // the owner's vault secrets and run data to a URL the run may have chosen.
  // When an agent produced the trigger of a human-owned automation, it fails
  // closed BEFORE any URL, template or vault work (pre-launch audit
  // 2026-10-28, governance F3: `fetch` with method POST was the same effect
  // through an unguarded door).
  const guard = await guardProducerEffect({
    producerAgentUserId: opts.producerAgentUserId,
    principalUserId: ownerId,
    workspaceId: opts.workspaceId,
    subjectType: "webhook",
    action: "send",
  });
  if ("block" in guard) {
    throw new PolicyBlockedError(
      guard.kind,
      guard.kind === "deny"
        ? `fetch denied by producer-agent governance (confused-deputy guard): ${guard.reason ?? "denied"}`
        : `fetch cannot auto-execute: an agent produced this trigger, so a human-owned automation may not send a request with the owner's credentials ungoverned (confused-deputy guard).`
    );
  }
  // OUTWARD STEP OF AN AGENT'S AUTOMATION (H2), the webhook node's guard:
  // a request leaves the pod with run data in it, so a run judged under its
  // agent's rules never sends on its own: `webhook.send` is a send outside,
  // floored at rung 2.52 (act types) whatever rule the agent has.
  const outward = await guardAgentOutwardEffect({
    governedAgentUserId: opts.governedAgentUserId,
    workspaceId: opts.workspaceId,
    subjectType: "webhook",
    action: "send",
  });
  if ("block" in outward) {
    throw new PolicyBlockedError(
      outward.kind,
      outward.kind === "deny"
        ? `fetch denied by the governance of the agent this automation runs for: ${outward.reason ?? "denied"}`
        : `fetch not sent: this automation runs under its agent's rules, and a request reaches outside the pod. A person approves this automation before it sends.`
    );
  }
  // Resolve template variables in url, headers, body
  const resolvedUrl = resolveTemplate(data.url, context);
  const resolvedHeaders: Record<string, string> = {};
  for (const [k, v] of Object.entries(data.headers ?? {})) {
    resolvedHeaders[k] = resolveTemplate(v, context);
  }
  const resolvedBody = data.body
    ? resolveTemplate(data.body, context)
    : undefined;

  if (!resolvedUrl) throw new Error("fetch node: url is required");

  // SSRF guard: the URL is content/template-derived, so an untrusted source
  // could otherwise steer it at an internal address. Checked BEFORE any secret
  // is resolved; `safePublicFetch` then resolves the name, refuses a private
  // answer and pins the address it vetted. Any port: the author names it (a
  // self-hosted n8n on :5678).
  const fetchUrlCheck = validateExternalUrl(resolvedUrl, {
    allowedPorts: "any",
  });
  if (!fetchUrlCheck.valid) {
    throw new Error(`fetch node blocked: ${fetchUrlCheck.reason}`);
  }
  return { resolvedUrl, resolvedHeaders, resolvedBody };
}

export async function executeFetchStep(
  data: FetchNodeData,
  context: StepContext,
  ownerId: string,
  opts: FetchStepOpts
): Promise<Record<string, unknown>> {
  const { resolvedUrl, resolvedHeaders, resolvedBody } = await planFetchStep(
    data,
    context,
    ownerId,
    opts
  );

  // ASKS FIRST: a request that writes (any method but GET or HEAD) is never
  // sent without the owner's yes: it is filed as a proposal holding the plan
  // (vault references unresolved), after both guards and the SSRF check
  // above. The approval re-checks the URL, resolves the references and sends
  // it once. A read runs.
  if (opts.asksFirstWrites === true && fetchMethodWrites(data.method)) {
    const filing = opts.asksFirstFiling;
    if (!filing) {
      throw new PolicyBlockedError(
        "review",
        "fetch not sent: this automation asks you before it writes, and this run has nowhere to file the request for your yes. Nothing was sent."
      );
    }
    const filed = await proposeAsksFirstSend({
      ownerId,
      runWorkspaceId: opts.workspaceId,
      automationId: filing.automationId,
      plan: {
        kind: "http",
        step: "fetch",
        method: String(data.method).toUpperCase(),
        url: resolvedUrl,
        authoredUrl: typeof data.url === "string" ? data.url : null,
        headers: resolvedHeaders,
        authoredHeaders: (data.headers ?? {}) as Record<string, unknown>,
        body: resolvedBody ?? null,
      },
      placeKey: `fetch:${filing.automationRunId}:${filing.nodeId ?? randomUUID()}:${filing.loopIndex ?? "-"}`,
      automationRunId: filing.automationRunId,
      correlationId: filing.correlationId,
      sessionId: filing.sessionId,
      openSession: filing.openSession,
      stepRunId: filing.stepRunId,
      nodeId: filing.nodeId,
    });
    return {
      status: "proposed",
      proposalId: filed.proposalId,
      url: resolvedUrl,
    };
  }

  // Vault references (`Authorization: vault://secret-id`) are resolved only
  // where the author wrote them, and only toward the origin the author wrote:
  // a reference that came out of a template, or a URL whose host came out of
  // one, is refused (finding f14cdea7).
  const finalHeaders = await resolveAuthoredVaultRefs(
    data.headers ?? {},
    resolvedHeaders,
    ownerId,
    "fetch node",
    { authoredUrl: data.url, resolvedUrl }
  );

  // Parse body as JSON if valid, else send as raw string
  let bodyPayload: string | undefined;
  if (resolvedBody) {
    bodyPayload = resolvedBody;
    if (!finalHeaders["Content-Type"] && !finalHeaders["content-type"]) {
      try {
        JSON.parse(resolvedBody);
        finalHeaders["Content-Type"] = "application/json";
      } catch {
        // Not JSON — leave Content-Type unset
      }
    }
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 30_000);

  try {
    const response = await safePublicFetch(
      resolvedUrl,
      {
        method: data.method ?? "GET",
        headers: finalHeaders,
        body: bodyPayload,
        signal: controller.signal,
      },
      0,
      { allowedPorts: "any" }
    );
    clearTimeout(timer);

    // Collect response headers as a plain record
    const responseHeaders: Record<string, string> = {};
    response.headers.forEach((value, key) => {
      responseHeaders[key] = value;
    });

    // Parse body as JSON if content-type indicates it, else raw string
    const contentType = response.headers.get("content-type") ?? "";
    let responseBody: unknown;
    if (contentType.includes("application/json")) {
      try {
        responseBody = await response.json();
      } catch {
        responseBody = await response.text();
      }
    } else {
      responseBody = await response.text();
    }

    if (!response.ok) {
      throw new Error(
        `fetch node: HTTP ${response.status} ${response.statusText} from ${resolvedUrl}`
      );
    }

    return {
      status: response.status,
      headers: responseHeaders,
      body: responseBody,
    };
  } catch (err) {
    clearTimeout(timer);
    throw err;
  }
}
