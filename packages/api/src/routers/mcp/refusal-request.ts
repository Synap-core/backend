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
 * answer). The door AWAITS the filing, so the refusal always carries the
 * request when filing succeeds (Approvals v2 wave 1: one shape, no timer);
 * a failed filing (logged in `noteAccessRefusal`) leaves the refusal
 * pointing at `synap_request_access`.
 * `call-fence.ts` stays pure; this is its one impure companion.
 */

import { getRequestApiKeyId } from "@synap/database";
import {
  mcpToolMissingPermissions,
  mcpToolRefusal,
} from "../../access/grant-door-fence.js";
import { noteAccessRefusal } from "../../services/access-requests/refusals.js";
import { accessRequestReviewUrl } from "../../utils/pod-admin-origin.js";
import type { McpCallPrincipal } from "./call-fence.js";
import { toolDefinition } from "./define-tool.js";

export async function refusalWithRequest(args: {
  refusal: string;
  toolName: string;
  principal: McpCallPrincipal;
  keyId: string | null | undefined;
}): Promise<string> {
  try {
    const grant = args.principal.grant;
    const keyId = args.keyId ?? getRequestApiKeyId();
    const door = toolDefinition(args.toolName)?.access;
    if (!grant || !keyId || !door) return args.refusal;
    const missing = mcpToolMissingPermissions(door, grant);
    if (!missing) return args.refusal;
    const requestId = await noteAccessRefusal({
      keyId,
      permissions: missing,
      door: args.toolName,
      app: !!grant.clientId,
    });
    return requestId
      ? mcpToolRefusal(
          args.toolName,
          door,
          grant,
          requestId,
          accessRequestReviewUrl(requestId)
        )
      : args.refusal;
  } catch {
    return args.refusal;
  }
}
