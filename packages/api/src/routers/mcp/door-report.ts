/**
 * The AI tools' seam of the door report (`access/door-report.ts`): a tool that
 * declares a rule (`door` on its definition) is judged once its caller, the
 * key's grant and the session are known, before its handler runs, and refused
 * nothing. Its one caller is `executeToolCall` (`adapter.ts`).
 *
 * THE LEDGER. The adapter runs the handler in its own write ledger and answers
 * from it (`attribution`, `reviewSetUrl`). `reportDoor` opens another around
 * it, which the adapter's hides: that one stays empty here, and what was filed
 * is read from the adapter's own, handed back with the result.
 *
 * NOT COUNTED: a call refused before this point (its arguments, the key's
 * grant, a session it may not name), a retry answered from a write receipt
 * (the handler did not run), and a dry run (it does not act).
 */

import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import {
  outcomeOfCode,
  outcomeOfError,
  reportDoor,
  type DoorCallerFacts,
  type DoorOutcome,
} from "../../access/door-report.js";
import type { SupersedingRun } from "../../services/proposals/supersedes-door.js";
import { toolDefinition } from "./define-tool.js";
import { parseJsonObject } from "./ui-tools.js";

/** A handled call: its result, and the ledger its writes were filed in. */
interface ToolRun {
  ledger: { readonly proposals: readonly unknown[] };
  run: SupersedingRun<CallToolResult>;
}

/** The `status` words of a reply that did not do what was asked. */
const UNDONE: Readonly<Record<string, DoorOutcome>> = {
  denied: "refused",
  refused: "refused",
  not_found: "not found",
  conflict: "failed",
  invalid: "failed",
  stale: "failed",
};

/**
 * From the reply's own fields, never its sentence. Many tools answer a refusal
 * without `isError` (`{ status: "refused", code, error }`).
 */
function outcomeOfReply(result: CallToolResult): DoorOutcome {
  let body: Record<string, unknown> | null = null;
  for (const block of result.content ?? []) {
    body = block.type === "text" ? parseJsonObject(block.text) : null;
    if (body) break;
  }
  const undone =
    typeof body?.status === "string" && Object.hasOwn(UNDONE, body.status)
      ? UNDONE[body.status]
      : undefined;
  if (!result.isError && !undone && typeof body?.error !== "string")
    return "went through";
  return typeof body?.code === "string"
    ? outcomeOfCode(body.code)
    : (undone ?? "failed");
}

function outcomeOf({ ledger, run }: ToolRun): DoorOutcome {
  if (run.refused !== null) return "failed";
  const outcome = outcomeOfReply(run.result);
  return outcome === "went through" && ledger.proposals.length > 0
    ? "became a request"
    : outcome;
}

/** Run a tool call, and count what its rule would have answered. */
export async function reportToolDoor<T extends ToolRun>(
  toolName: string,
  args: Record<string, unknown>,
  caller: DoorCallerFacts,
  run: () => Promise<T>
): Promise<T> {
  const rule = toolDefinition(toolName)?.door;
  if (!rule || args.dryRun === true || args.validate === true) return run();
  // A handler refuses by throwing too: kept as a value to be counted, then
  // thrown again as it was.
  const settled = await reportDoor(
    { kind: "ai tool", name: toolName, rule },
    caller,
    async () => args,
    (): Promise<{ done: T } | { error: unknown }> =>
      run().then(
        (done) => ({ done }),
        (error: unknown) => ({ error })
      ),
    (s) => ("error" in s ? outcomeOfError(s.error) : outcomeOf(s.done))
  );
  if ("error" in settled) throw settled.error;
  return settled.done;
}
