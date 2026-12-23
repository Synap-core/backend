/**
 * The Hub REST fence's refusal of a limited KEY, turned into the key's access
 * request (permission wave, 19 Dec 2026: "Synap AI agents ask for permission
 * instead of saying I can't"). The pure fence says what the door needs
 * (`restDoorRefusal`: "it needs 'agent.read'"); when it names permissions,
 * this records the refusal and files (or merges) the key's ONE request to
 * widen this same key (`noteAccessRefusal`, the MCP fence's door too:
 * `routers/mcp/refusal-request.ts`), and the 403 carries it:
 *
 *   { error, code: "GRANT_PERMISSION_MISSING", missing: string[],
 *     request?: { kind: "access_request", id, url, status: "open" } }
 *
 * A door no permission opens (unclassified, refused, a pinned key on an
 * aggregate read) answers `code: "GRANT_DOOR_UNSUPPORTED"`, the typed
 * "nothing to ask for", and files nothing (`fenceRefusalCode`: the code
 * follows `missing`, so a reader of the code alone never reads a permission
 * to ask for as a dead end). An app's key is recorded but files no request
 * (its access is changed on its page). Best-effort: a filing that fails
 * leaves the refusal naming what is missing, never a 500.
 */
import type { KeyGrant } from "@synap/database";
import {
  fenceRefusalCode,
  restDoorRefusal,
} from "../../../access/grant-door-fence.js";
import { noteAccessRefusal } from "../../../services/access-requests/refusals.js";
import {
  filedRequestSentence,
  refusalRequestOf,
  type RefusalRequest,
} from "../../../services/access-requests/refusal-envelope.js";

export interface FenceRefusalBody {
  readonly error: string;
  readonly code: ReturnType<typeof fenceRefusalCode>;
  readonly missing?: string[];
  readonly request?: RefusalRequest;
}

export async function keyFenceRefusal(args: {
  method: string;
  /** The path relative to /api/hub. */
  path: string;
  grant: KeyGrant;
  /** The refused key (`api_keys.id`). */
  keyId: string;
}): Promise<FenceRefusalBody> {
  const refusal = restDoorRefusal(args.method, args.path, args.grant);
  const base: FenceRefusalBody = {
    error: refusal.error,
    code: fenceRefusalCode(refusal.missing),
    ...(refusal.missing ? { missing: refusal.missing } : {}),
  };
  if (!refusal.missing || refusal.missing.length === 0) return base;
  try {
    const requestId = await noteAccessRefusal({
      keyId: args.keyId,
      permissions: refusal.missing,
      door: `${args.method.toUpperCase()} ${args.path}`,
      app: !!args.grant.clientId,
    });
    if (!requestId) return base;
    const request = refusalRequestOf(requestId);
    return {
      ...base,
      error: `${refusal.error} ${filedRequestSentence(request)}`,
      request,
    };
  } catch {
    return base;
  }
}
