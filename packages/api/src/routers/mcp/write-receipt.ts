/**
 * The MCP half of the guarded write doors: a tool call runs under the one
 * write wrapper (`services/write-receipts/write-requests.ts`, plan 7684aee5
 * A), with the MCP answers ({@link mcpWriteCodec}).
 *
 * WHY (findings 6e63ad4a, 71358e8e, 3cbfd0fa, d2f8e2bf, 7c00a6d3, 26aa479c;
 * reports 8bbb8f15, 4b96ded2, a6bce662): a tool call wrote on the pod while
 * the agent saw a failure (its client's timeout shorter than a slow door, or
 * the pod answering 503 after the handler wrote); the agent called again and
 * the write landed twice.
 *
 * EVERY write tool passes here (`executeMCPToolViaHubProtocol`, the one
 * dispatcher every tool call goes through; `toolGuardedWrite` says which):
 *  - "No answer delivered means not done yet": an identical call collapses
 *    only while the first runs (a non-error `{ outcome: "in_progress" }`) or
 *    while its reply was never delivered (the retry gets it, marked
 *    `writeAck: "duplicate-ignored"`). A delivered write is never collapsed:
 *    two deliberate identical calls stay two. A tool whose repeat is the
 *    point (its own `repeatable`, e.g. a post that triggers the AI) is never
 *    collapsed by its content.
 *  - A call still running at the end of its request's budget answers
 *    `{ outcome: "pending", operationId }` (read it with
 *    `synap_get_operation`); its retry replays the stored answer.
 *  - The `idempotencyKey` every write tool takes undeclared
 *    (`DOOR_WRITE_KEY_ARG`, define-tool.ts) pins a call for 24 hours; the
 *    same key with other arguments is refused, nothing written.
 * A dry run (`validate` / `dryRun`) writes nothing and is never guarded. The
 * per-door stores (create_entity, create_document, post_message, ...) stay
 * until PR 4 of the plan.
 */

import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { stableStringify } from "../../utils/stable-stringify.js";
import {
  DOOR_WRITE_KEY_ARG,
  toolGuardedWrite,
  toolRepeatable,
} from "./define-tool.js";
import {
  runWriteRequest,
  type WriteAnswerCodec,
} from "../../services/write-receipts/write-requests.js";
import { hashWriteRequest } from "../../services/write-receipts/write-receipts.js";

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

/** `{ ...payload }` as the one text block of a non-error tool reply. */
function textResult(payload: Record<string, unknown>): CallToolResult {
  return { content: [{ type: "text", text: JSON.stringify(payload) }] };
}

/**
 * The answers of a guarded write tool (`write-requests.ts`). `key` names the
 * caller's explicit key in a replay, else null (keyed by its content).
 */
export function mcpWriteCodec(
  toolName: string,
  key: string | null
): WriteAnswerCodec<CallToolResult> {
  return {
    async store(result) {
      return {
        ok: result.isError !== true,
        status: result.isError === true ? 500 : 200,
        body: JSON.stringify(result),
        contentType: "application/json",
      };
    },
    replay: (stored) => replayedToolResult(stored.body, key ?? "content"),
    pending: (operationId) =>
      textResult({
        outcome: "pending",
        writeAck: "pending",
        operationId,
        message: `${toolName} is still running; it will not run twice. Read its answer with synap_get_operation {operationId}, or send the same call again.`,
      }),
    inProgress: (operationId) =>
      textResult({
        outcome: "in_progress",
        ...(operationId ? { operationId } : {}),
        ...(key ? { idempotencyKey: key } : {}),
        message:
          "The same call is still running; nothing was written twice. Send it again in a few seconds" +
          (operationId
            ? ", or read it with synap_get_operation {operationId}."
            : "."),
      }),
    refused: (reason) => ({
      isError: true,
      content: [
        {
          type: "text",
          text:
            reason === "key_reused"
              ? `${toolName}: this ${DOOR_WRITE_KEY_ARG} was already used for a different call — NOTHING WAS CHANGED. Use a new key for a new write.`
              : `${toolName}: the pod could not check whether this call already ran — NOTHING WAS SENT. Retry in a moment.`,
        },
      ],
    }),
  };
}

/**
 * Run one tool call under the write wrapper when it is a write
 * (`toolGuardedWrite`), else as it is (a read, a dry run, the dispatcher).
 */
export async function runToolWithWriteReceipt(
  call: {
    toolName: string;
    args: Record<string, unknown>;
    userId: string;
    agentUserId?: string;
    readOnly: boolean;
  },
  run: () => Promise<CallToolResult>
): Promise<CallToolResult> {
  const guarded = toolGuardedWrite(call.toolName);
  if (
    true ||
    guarded === null ||
    call.readOnly ||
    call.args.validate === true ||
    call.args.dryRun === true
  ) {
    return run();
  }
  const { [DOOR_WRITE_KEY_ARG]: idempotencyKey, ...rest } = call.args;
  const key =
    typeof idempotencyKey === "string" && idempotencyKey.trim()
      ? idempotencyKey.trim()
      : null;
  return runWriteRequest(
    {
      principal: mcpReceiptPrincipal(call.userId, call.agentUserId),
      door: `mcp:${call.toolName}`,
      requestHash: hashWriteRequest(stableStringify(rest)),
      explicitKey: key,
      external: guarded === "external",
      repeatable: toolRepeatable(call.toolName, call.args),
    },
    run,
    mcpWriteCodec(call.toolName, key)
  );
}
