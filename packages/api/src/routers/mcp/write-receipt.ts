/**
 * The MCP write receipt: a retried tool call returns the first call's reply.
 *
 * WHY (findings 6e63ad4a, 71358e8e, 3cbfd0fa, d2f8e2bf, 7c00a6d3, 26aa479c): a
 * tool call writes on the pod while the agent sees a failure (its client's
 * timeout is shorter than a slow door, or the pod answers 503 after the handler
 * wrote). The agent calls again and the write lands twice. Seven tools dedupe
 * in their own door (create_entity, create_document, post_message,
 * place_on_board, run_capability, start_session, create_workspace); every
 * other write tool had nothing.
 *
 * Every non-read-only call passes here (`executeMCPToolViaHubProtocol`, the
 * one dispatcher every tool call goes through) and claims a durable receipt
 * (`services/write-receipts/write-receipts.ts`) when it has a key:
 *   - an EXPLICIT `idempotencyKey` argument (any write tool that declares one):
 *     honoured for 24 hours;
 *   - otherwise a DERIVED content hash, ONLY for a tool that CREATES something
 *     (see `createsByName`), honoured for 10 minutes
 *     (`WRITE_IDEMPOTENCY_WINDOW_MS`). An update is naturally idempotent with
 *     compare-and-set and is never deduped without a key. A tool whose repeat is
 *     the point (`REPEATABLE_TOOLS`, a post that triggers the AI) is never
 *     deduped by content.
 * The seven per-door stores stay: this receipt simply answers first.
 *
 * A replay is NEVER silent: it is the first call's reply with
 * `writeAck: "duplicate-ignored"` (the first id stays in it). A twin sent while
 * the first still runs gets a non-error `{ outcome: "in_progress" }`. An error
 * reply or a throw drops the claim, so the agent can retry after a real failure.
 */

import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { stableStringify } from "../../utils/stable-stringify.js";
import {
  computeWriteContentHash,
  idempotencyWindowSeconds,
} from "../../utils/write-door-idempotency.js";
import {
  claimWriteReceipt,
  completeWriteReceipt,
  hashWriteRequest,
  releaseWriteReceipt,
  WRITE_RECEIPT_EXPLICIT_WINDOW_SECONDS,
} from "../../services/write-receipts/write-receipts.js";

/**
 * The verbs of tools that CREATE something (the word after `synap_`):
 * `synap_create_*`, `synap_capture`, `synap_post_message`, `synap_store_file`,
 * `synap_remember_fact`, `synap_start_*` (session, track, orchestrator, stage
 * session), `synap_link_entities`, `synap_ask_person`, `synap_request_*`
 * (access, installation, deploy approval, workspace access). Derived from the
 * name so a new `synap_create_x` is covered without editing a list; the
 * read-only `synap_ask` never reaches here (read-only tools are skipped first).
 */
const CREATE_VERBS: ReadonlySet<string> = new Set([
  "create",
  "capture",
  "post",
  "store",
  "remember",
  "start",
  "link",
  "ask",
  "request",
]);

/**
 * Create-type or rerun tools whose identical repeat is a NEW intent, never
 * deduped by content (an explicit `idempotencyKey` is still honoured):
 * a rerun, a worker run, an automation trigger, and an upload URL (two
 * uploads of a same-named file each need their own).
 */
export const REPEATABLE_TOOLS: ReadonlySet<string> = new Set([
  "synap_rerun_session",
  "synap_run_worker",
  "synap_trigger_automation",
  "synap_request_upload",
]);

/** True when the tool's name says it creates something (`CREATE_VERBS`). */
export function createsByName(toolName: string): boolean {
  const verb = /^synap_([a-z]+)/.exec(toolName)?.[1];
  return verb !== undefined && CREATE_VERBS.has(verb);
}

function repeatable(toolName: string, args: Record<string, unknown>): boolean {
  if (REPEATABLE_TOOLS.has(toolName)) return true;
  // A post that asks the AI to answer: asking again is asking again.
  return toolName === "synap_post_message" && args.triggerAI === true;
}

export interface McpWriteReceiptPlan {
  key: string;
  requestHash: string;
  windowSeconds: number;
  derived: boolean;
}

/**
 * Whether (and how) a call is guarded. `null`: it runs as before.
 *
 * The derived key folds EVERY argument (canonical, key-sorted), nothing
 * dropped: a retry repeats its arguments byte for byte, and any difference
 * (another `sessionId`, another workspace) is another write. A dry run
 * (`validate` / `dryRun`) writes nothing and is never guarded.
 */
export function mcpWriteReceiptPlan(
  toolName: string,
  args: Record<string, unknown>,
  readOnly: boolean
): McpWriteReceiptPlan | null {
  if (readOnly) return null;
  if (args.validate === true || args.dryRun === true) return null;
  const { idempotencyKey, ...rest } = args;
  const requestHash = hashWriteRequest(stableStringify(rest));
  const explicit =
    typeof idempotencyKey === "string" ? idempotencyKey.trim() : "";
  if (explicit) {
    return {
      key: explicit,
      requestHash,
      windowSeconds: WRITE_RECEIPT_EXPLICIT_WINDOW_SECONDS,
      derived: false,
    };
  }
  if (!createsByName(toolName) || repeatable(toolName, args)) return null;
  return {
    key: computeWriteContentHash(`mcp:${toolName}`, rest),
    requestHash,
    windowSeconds: idempotencyWindowSeconds(),
    derived: true,
  };
}

/** The person, and the agent acting for them: one agent never gets another's reply. */
export function mcpReceiptPrincipal(
  userId: string,
  agentUserId?: string
): string {
  return agentUserId ? `${userId}#agent:${agentUserId}` : userId;
}

function parseObject(text: string): Record<string, unknown> | null {
  try {
    const v: unknown = JSON.parse(text);
    return v !== null && typeof v === "object" && !Array.isArray(v)
      ? (v as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

/** Fields of the first reply that were news THEN and must not be said twice. */
const ONE_TIME_FIELDS = ["proposalUpdates", "proposalUpdatesUnavailable"];

/**
 * The first call's reply, marked `writeAck: "duplicate-ignored"`. A reply too
 * large to have been kept says the write is done instead.
 */
export function replayedToolResult(
  storedBody: string | null,
  key: string
): CallToolResult {
  const stored = storedBody ? parseObject(storedBody) : null;
  const content = Array.isArray(stored?.content)
    ? [...(stored!.content as CallToolResult["content"])]
    : null;
  if (!stored || !content) {
    return {
      content: [
        {
          type: "text",
          text: JSON.stringify({
            writeAck: "duplicate-ignored",
            idempotencyKey: key,
            message:
              "This call already ran; nothing was written again. Its reply was too large to keep: read what it made with a get tool.",
          }),
        },
      ],
    };
  }
  const index = content.findIndex(
    (block) => block.type === "text" && parseObject(block.text) !== null
  );
  if (index === -1) {
    content.push({
      type: "text",
      text: JSON.stringify({ writeAck: "duplicate-ignored" }),
    });
  } else {
    const block = content[index] as { type: "text"; text: string };
    const payload = parseObject(block.text)!;
    for (const f of ONE_TIME_FIELDS) delete payload[f];
    content[index] = {
      ...block,
      text: JSON.stringify({ ...payload, writeAck: "duplicate-ignored" }),
    };
  }
  const result: CallToolResult = {
    ...(stored as unknown as CallToolResult),
    content,
  };
  const structured = stored.structuredContent;
  if (structured && typeof structured === "object") {
    result.structuredContent = {
      ...(structured as Record<string, unknown>),
      writeAck: "duplicate-ignored",
    };
  }
  return result;
}

/** A twin of a call still running: not an error, ask again with the same key. */
export function inProgressToolResult(key: string): CallToolResult {
  return {
    content: [
      {
        type: "text",
        text: JSON.stringify({
          outcome: "in_progress",
          idempotencyKey: key,
          message:
            "The same call is still running; nothing was written twice. Ask again with this idempotencyKey in a few seconds to get its reply.",
        }),
      },
    ],
  };
}

/**
 * Run one tool call under its write receipt (when `mcpWriteReceiptPlan` gives
 * one). Fails open: a store failure runs the call unguarded.
 */
export async function runToolWithWriteReceipt(
  call: {
    toolName: string;
    args: Record<string, unknown>;
    userId: string;
    agentUserId?: string;
    readOnly: boolean;
  },
  run: () => Promise<CallToolResult>,
  opts: { inFlightWaitMs?: number } = {}
): Promise<CallToolResult> {
  const plan = mcpWriteReceiptPlan(call.toolName, call.args, call.readOnly);
  if (!plan) return run();
  const claim = await claimWriteReceipt(
    {
      principal: mcpReceiptPrincipal(call.userId, call.agentUserId),
      door: `mcp:${call.toolName}`,
      key: plan.key,
      requestHash: plan.requestHash,
      windowSeconds: plan.windowSeconds,
    },
    opts
  );
  if (claim.kind === "replay")
    return replayedToolResult(claim.answer.body, plan.key);
  if (claim.kind === "in_progress") return inProgressToolResult(plan.key);
  if (claim.kind === "unguarded") return run();

  let result: CallToolResult;
  try {
    result = await run();
  } catch (err) {
    await releaseWriteReceipt(claim.id);
    throw err;
  }
  if (result.isError) {
    await releaseWriteReceipt(claim.id);
  } else {
    await completeWriteReceipt(claim.id, {
      status: 200,
      body: JSON.stringify(result),
      contentType: "application/json",
    });
  }
  return result;
}
