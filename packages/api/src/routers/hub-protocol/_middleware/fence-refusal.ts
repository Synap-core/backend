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
import { INTENT_SLUG_RE } from "@synap/database/schema";
import { isKnownIntent } from "../../../services/capabilities/intent-registry.js";
import { isUuid } from "@synap-core/types/property-render";
import {
  fencedRawVerbPermission,
  fenceRefusalCode,
  GRANT_DOOR_UNSUPPORTED,
  intentRunPermission,
  restDoorRefusal,
} from "../../../access/grant-door-fence.js";
import { PERF_READ_PERMISSION } from "../../../services/access-requests/decider.js";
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

/** `POST /capabilities/execute`: the one refused door a delegated turn files for. */
export const isCapabilityRun = (method: string, path: string): boolean =>
  method.toUpperCase() === "POST" && /^\/capabilities\/execute\/?$/.test(path);

/** What a refused run asked for, read off its body. */
export interface RefusedRun {
  readonly body: unknown;
  /** `X-Session-Id` as sent; ownership is checked where the refusal is recorded. */
  readonly sessionHeader?: string;
  /** The person the key acts for. */
  readonly userId: string;
}

const str = (v: unknown): string | null => (typeof v === "string" ? v : null);

/**
 * What a refused run needs: the NAMED verb's permission, or the intent's run.
 * The door's own `capability.run` opens no raw verb for a limited key, so a
 * verb outside the short list has no permission to ask for, and neither has an
 * intent the registry does not know (the route's own rule).
 */
async function runNeed(
  body: unknown
): Promise<{ verbId: string; permission: string } | null> {
  if (typeof body !== "object" || body === null) return null;
  const b = body as Record<string, unknown>;
  const verbId = str(b.verbId);
  if (verbId && !("actionId" in b || "skillId" in b || "toolId" in b)) {
    const permission = fencedRawVerbPermission(verbId);
    if (permission) return { verbId, permission };
  }
  const intent = str(b.intent);
  return intent && INTENT_SLUG_RE.test(intent) && (await isKnownIntent(intent))
    ? { verbId: intent, permission: intentRunPermission(intent) }
    : null;
}

export async function keyFenceRefusal(args: {
  method: string;
  /** The path relative to /api/hub. */
  path: string;
  grant: KeyGrant;
  /** The refused key (`api_keys.id`); absent = the turn's bounding key. */
  keyId?: string;
  /** Set on a refused `POST /capabilities/execute`. */
  run?: RefusedRun;
}): Promise<FenceRefusalBody> {
  const { run } = args;
  const bodySession = str(
    (run?.body as { sessionId?: unknown } | null | undefined)?.sessionId
  );
  const named = run?.sessionHeader?.trim() || bodySession;
  const need = run ? await runNeed(run.body) : null;
  const file = (permissions: readonly string[]) =>
    noteAccessRefusal({
      keyId: args.keyId,
      permissions,
      door: `${args.method.toUpperCase()} ${args.path} ${need?.verbId ?? ""}`.trim(),
      app: !!args.grant.clientId,
      sessionId: named && isUuid(named) ? named : null,
    });
  if (run) return runRefusal(args.grant, run, need, file);

  const refusal = restDoorRefusal(args.method, args.path, args.grant);
  const base: FenceRefusalBody = {
    error: refusal.error,
    code: fenceRefusalCode(refusal.missing),
    ...(refusal.missing ? { missing: refusal.missing } : {}),
  };
  if (!refusal.missing || refusal.missing.length === 0) return base;
  return withRequest(base, () => file(refusal.missing!));
}

async function runRefusal(
  grant: KeyGrant,
  run: RefusedRun,
  need: Awaited<ReturnType<typeof runNeed>>,
  file: (permissions: readonly string[]) => Promise<string | null>
): Promise<FenceRefusalBody> {
  const unsupported: FenceRefusalBody = {
    error: GRANT_DOOR_UNSUPPORTED,
    code: fenceRefusalCode(null),
  };
  if (!need) return unsupported;
  if (need.permission === PERF_READ_PERMISSION) {
    // The read's own rule: asked only when granting it would open the report.
    const { perfReadRefusal } =
      await import("../../../services/perf/perf-report.js");
    const refusal = await perfReadRefusal(run.userId, {
      grant,
      fileRequest: (p) => file([p]),
    });
    if (!refusal?.permission)
      return refusal ? { ...unsupported, error: refusal.message } : unsupported;
    return {
      error: refusal.message,
      code: fenceRefusalCode([refusal.permission]),
      missing: [refusal.permission],
      ...(refusal.request ? { request: refusal.request } : {}),
    };
  }
  return withRequest(
    {
      error: `This access does not let it run ${need.verbId}: it needs '${need.permission}'. Nothing was run: this is a refusal, not an empty answer.`,
      code: fenceRefusalCode([need.permission]),
      missing: [need.permission],
    },
    () => file([need.permission])
  );
}

/** Best-effort: a filing that fails leaves the refusal naming what is missing. */
async function withRequest(
  base: FenceRefusalBody,
  file: () => Promise<string | null>
): Promise<FenceRefusalBody> {
  try {
    const requestId = await file();
    if (!requestId) return base;
    const request = refusalRequestOf(requestId);
    return {
      ...base,
      error: `${base.error} ${filedRequestSentence(request)}`,
      request,
    };
  } catch {
    return base;
  }
}
