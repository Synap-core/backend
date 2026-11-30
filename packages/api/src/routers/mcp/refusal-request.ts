/**
 * A grant-fence refusal of an MCP tool, turned into the key's access request
 * (Access P3, founder decision 3 of 29 Nov 2026): when the refusal names
 * permissions this key lacks, the pod records the refusal and files (or
 * merges) ONE request to widen this same key, and the refusal says the
 * request's id and its review page in pod admin ("Filed a request: <id>.
 * The person allows it with one approval at <url>") instead of only "ask
 * the person": the agent has a link to hand the person.
 *
 * Best-effort: recording never fails the call (the refusal is still the
 * answer), and the door waits at most `REFUSAL_WAIT_MS` for the id; past it,
 * the refusal points at `synap_request_access` and the record still lands.
 * `call-fence.ts` stays pure; this is its one impure companion.
 */

import type { Tool } from "@modelcontextprotocol/sdk/types.js";
import { getRequestApiKeyId } from "@synap/database";
import {
  mcpToolMissingPermissions,
  mcpToolRefusal,
} from "../../access/grant-door-fence.js";
import {
  REFUSAL_WAIT_MS,
  noteAccessRefusal,
  withinMs,
} from "../../services/access-requests/refusals.js";
import { accessRequestReviewUrl } from "../../utils/pod-admin-origin.js";
import type { McpCallPrincipal } from "./call-fence.js";

export async function refusalWithRequest(args: {
  refusal: string;
  toolName: string;
  toolDefs: ReadonlyArray<Pick<Tool, "name" | "annotations">>;
  principal: McpCallPrincipal;
  keyId: string | null | undefined;
}): Promise<string> {
  try {
    const grant = args.principal.grant;
    const keyId = args.keyId ?? getRequestApiKeyId();
    const tool = args.toolDefs.find((t) => t.name === args.toolName);
    if (!grant || !keyId || !tool) return args.refusal;
    const readOnly = tool.annotations?.readOnlyHint;
    const missing = mcpToolMissingPermissions(tool.name, readOnly, grant);
    if (!missing) return args.refusal;
    const requestId = await withinMs(
      noteAccessRefusal({
        keyId,
        permissions: missing,
        door: tool.name,
        app: !!grant.clientId,
      }),
      REFUSAL_WAIT_MS
    );
    return requestId
      ? mcpToolRefusal(
          tool.name,
          readOnly,
          grant,
          requestId,
          accessRequestReviewUrl(requestId)
        )
      : args.refusal;
  } catch {
    return args.refusal;
  }
}
