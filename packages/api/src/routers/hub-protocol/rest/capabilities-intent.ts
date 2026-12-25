/**
 * Hub Protocol REST — the INTENT form of the two capability doors, for a key
 * the grant fence bounds (a pod app's agent key or a person's app token;
 * intent actions, decision 3A, founder 2026-10-28).
 *
 * Such a key reaches `GET /capabilities/actions` and `POST /capabilities/execute`
 * only for an intent its grant names (`capability.<intent>.run`, admitted by
 * `access/grant-door-fence.ts`), and only in a space its grant covers. It sees
 * the intent's actions in the pod's words (`services/capabilities/
 * intent-actions.ts`) and asks one to run with the intent's ONE input; it never
 * names a verb, a skill or a verb's parameters. A key the fence does not bound
 * (a signed-in session, an unbounded `*` key, an agent's key) keeps both doors
 * as they were, and takes the intent form only when it asks for it: `subject`
 * or `form=intent` on the list, an `actionId` in the run body (decision
 * 790baeb5: an agent drafting for the person proposes the send through the
 * same actions an app sees). An outward intent action files a proposal
 * whoever asked (the capability gate's outward floor, `intentRun`).
 *
 * Refusals carry a `code` an app can branch on: INTENT_REQUIRED, UNKNOWN_INTENT,
 * GRANT_DENIED, INTENT_MISMATCH, INVALID_INPUT, ACTION_NOT_FOUND, RATE_LIMITED,
 * SUBJECT_NOT_READABLE (the `subject` listed for, or the `to` asked to send
 * to, names nothing the key may read: absent and hidden read alike) and
 * RECIPIENT_UNREACHABLE (the pod has no address for `to` on that action's
 * account; `why` says which).
 */
import { z } from "@hono/zod-openapi";
import { getRequestGrant } from "@synap/database";
import { humanizeToken } from "@synap-core/types/vocabulary";
import { INTENT_SLUG_RE } from "@synap/database/schema";
import {
  fencedRawVerbPermission,
  GRANT_PERMISSION_MISSING_CODE,
  isFencedGrant,
} from "../../../access/grant-door-fence.js";
import { grantWriteDenial } from "../../../utils/grant-write-check.js";
import {
  HEALTH_READ_PERMISSION,
  PERF_READ_PERMISSION,
} from "../../../services/access-requests/decider.js";
import { noteAccessRefusal } from "../../../services/access-requests/refusals.js";
import {
  filedRequestSentence,
  refusalRequestOf,
  type RefusalRequest,
} from "../../../services/access-requests/refusal-envelope.js";
import { holdsHealthRead } from "../../../services/diagnose/fenced-modes.js";
import { perfReadRefusal } from "../../../services/perf/perf-report.js";
import { assertUserRateLimit } from "../../../middleware/ai-rate-limit.js";
import {
  intentError,
  isKnownIntent,
} from "../../../services/capabilities/intent-registry.js";
import { errCode, resolveActingContext } from "./_shared.js";

/** Is this request's key bounded by the fence (so it takes the intent form)? */
export function takesIntentForm(): boolean {
  return isFencedGrant(getRequestGrant());
}

/**
 * The verb a fenced key asks for BY NAME (`FENCED_RAW_VERB_PERMISSIONS`:
 * `market.search`, `market.install`, `pod_health.read_section`,
 * `perf.report`), or null.
 * Only a plain `{ verbId, … }` body: one that also names a skill, a tool or
 * an intent action is not one. The route still checks the key holds that
 * verb's permission (`admitFencedRawVerb`).
 */
export function fencedRawVerb(raw: unknown): string | null {
  if (!takesIntentForm() || typeof raw !== "object" || raw === null)
    return null;
  const body = raw as Record<string, unknown>;
  if ("actionId" in body || "skillId" in body || "toolId" in body) return null;
  return typeof body.verbId === "string" &&
    fencedRawVerbPermission(body.verbId) !== null
    ? body.verbId
    : null;
}

/** A fenced key's raw verb refused: the 403 body the route answers. */
export interface FencedRawVerbRefusal {
  readonly error: string;
  /** Set for a refusal worded here; the grant rung's gains `GRANT_DENIED`. */
  readonly code?: typeof GRANT_PERMISSION_MISSING_CODE;
  readonly missing?: string[];
  readonly permission?: string;
  readonly request?: RefusalRequest;
}

/**
 * May this fenced key run the verb it named (`fencedRawVerb`) in this space?
 * The door is NARROWED to a run (`GRANT_REST_POST_READS`, `orHolds`), never
 * passed as a read, so the route checks the ONE permission the verb needs.
 * Null when it may; else the refusal, which names the permission and files
 * the key's access request, so the agent hands the person a link.
 *
 *  - A marketplace verb: the verb id IS the permission (`market.search`,
 *    `market.install`), checked by the grant rung exactly as `admitIntent`
 *    checks `capability.<intent>.run` (`grantWriteDenial`; the Hub's
 *    `grant-denial-code` middleware adds `code`, `permission`, `request`).
 *  - `pod_health.read_section`: `health.read`, read as the verb's own read
 *    reads it (`holdsHealthRead`: pod-wide numbers, so a space pin does not
 *    narrow it, and a bare `*` never counts). Refused with
 *    `GRANT_PERMISSION_MISSING` and `missing: ['health.read']`.
 *  - `perf.report`: the read's own rule (`perfReadRefusal`), so the route and
 *    the read never disagree. `missing: ['perf.read']` only when granting it
 *    would open the report.
 */
export async function admitFencedRawVerb(
  verbId: string,
  workspaceId: string | null | undefined,
  /** The person the key acts for. */
  userId: string
): Promise<FencedRawVerbRefusal | null> {
  const permission = fencedRawVerbPermission(verbId);
  if (permission === HEALTH_READ_PERMISSION)
    return admitHealthRead(verbId, permission);
  if (permission === PERF_READ_PERMISSION) {
    const refusal = await perfReadRefusal(userId);
    if (!refusal) return null;
    return {
      error: refusal.message,
      ...(refusal.permission
        ? {
            code: GRANT_PERMISSION_MISSING_CODE,
            missing: [refusal.permission],
            permission: refusal.permission,
          }
        : {}),
      ...(refusal.request ? { request: refusal.request } : {}),
    };
  }
  const dot = verbId.indexOf(".");
  const denial = await grantWriteDenial({
    subjectType: verbId.slice(0, dot),
    action: verbId.slice(dot + 1),
    workspaceId: workspaceId ?? null,
  });
  return denial ? { error: denial } : null;
}

/**
 * `health.read` for a fenced key's `pod_health.read_section`: null when the
 * key holds it; else the refusal naming it, with the key's access request
 * (`noteAccessRefusal`, awaited; a failed filing still names the permission).
 */
async function admitHealthRead(
  verbId: string,
  permission: typeof HEALTH_READ_PERMISSION
): Promise<FencedRawVerbRefusal | null> {
  const grant = getRequestGrant();
  if (!grant || holdsHealthRead(grant)) return null;
  const requestId = await noteAccessRefusal({
    // The calling key, read inside (`getRequestApiKeyId`).
    keyId: undefined,
    permissions: [permission],
    door: verbId,
    app: !!grant.clientId,
  }).catch(() => null);
  const request = requestId ? refusalRequestOf(requestId) : null;
  const ask = request
    ? filedRequestSentence(request)
    : `Ask the person for '${permission}': one approval widens this same key.`;
  return {
    error: `This key's grant does not let it run ${verbId}: it needs '${permission}' (pod-wide health numbers). Nothing was read: this is a refusal, not an empty answer. ${ask}`,
    code: GRANT_PERMISSION_MISSING_CODE,
    missing: [permission],
    permission,
    ...(request ? { request } : {}),
  };
}

/** One action as a pod app reads it (`IntentActionView`). */
export const IntentActionSchema = z.object({
  id: z.string(),
  label: z.string(),
  tool: z.string(),
  connection: z
    .object({ provider: z.string().nullable(), account: z.string().nullable() })
    .nullable(),
  governance: z.enum(["auto", "propose"]),
  intent: z.string(),
  input: z.record(z.string(), z.unknown()),
  /** Listed for a `subject` only: can this action reach them, and if not why. */
  reach: z.object({ ok: z.boolean(), why: z.string().optional() }).optional(),
});

/**
 * What unblocks a withheld action and where: the pod's ONE next-action shape
 * (`CapabilityNextAction`, `capability-enable-link.ts`), `update` included.
 */
export const CapabilityFixSchema = z.object({
  kind: z.enum(["add", "connect", "enable", "update", "run", "none"]),
  hint: z.string(),
  url: z.string().optional(),
  opensIn: z.enum(["web", "desktop"]).optional(),
});

/**
 * A verb declaring the intent that is not offered, and why
 * (`IntentUnavailable`). `why` is a stable key (never renamed; a new cause is
 * a new key), `label` the pod's sentence to show.
 */
export const IntentUnavailableSchema = z.object({
  why: z.enum([
    "no_input_schema",
    "not_enabled",
    "not_connected",
    "not_launchable",
    "update_waiting",
    "intent_not_declared",
    "no_input_map",
    "no_account",
    "connection_expired",
    "accounts_unreadable",
  ]),
  label: z.string(),
  tool: z.string().nullable(),
  connection: z
    .object({ provider: z.string().nullable(), account: z.string().nullable() })
    .nullable(),
  retryable: z.boolean(),
  fix: CapabilityFixSchema.nullable(),
});

/** The permission the intent doors need for `intent`, in the grant grammar. */
export const intentRunPermission = (intent: string) =>
  `capability.${intent}.run`;

/** The run body of the intent form: nothing else is accepted from such a key. */
export const IntentRunRequestSchema = z
  .object({
    workspaceId: z.string().uuid(),
    intent: z.string().regex(INTENT_SLUG_RE),
    actionId: z.string().min(1).max(200),
    input: z.record(z.string(), z.unknown()),
    idempotencyKey: z.string().min(1).max(200).optional(),
  })
  .strict();

/** An outward intent's runs per key per intent: every one files a review. */
export const INTENT_RUN_LIMIT = { max: 30, windowMs: 3_600_000 } as const;

type Refusal = { status: 400 | 403 | 404 | 429; body: Record<string, unknown> };

export const refusal = (
  status: Refusal["status"],
  code: string,
  error: string,
  extra: Record<string, unknown> = {}
): Refusal => ({ status, body: { error, code, ...extra } });

/**
 * The checks both doors make before anything is listed or run: an intent, a
 * known one, the grant's `capability.<intent>.run` in that space (named by the
 * door from the intent asked, never by the key), and the caller's own reach.
 */
export async function admitIntent(
  c: { get: (k: string) => unknown },
  workspaceId: string,
  intent: string | undefined
): Promise<
  | { ok: true; userId: string; workspaceId: string; intent: string }
  | ({ ok: false } & Refusal)
> {
  if (!intent)
    return {
      ok: false,
      ...refusal(
        400,
        "INTENT_REQUIRED",
        "This key may only ask for an intent's actions: pass `intent`."
      ),
    };
  if (!INTENT_SLUG_RE.test(intent) || !(await isKnownIntent(intent)))
    return {
      ok: false,
      ...refusal(400, "UNKNOWN_INTENT", intentError(intent)),
    };
  const denied = await grantWriteDenial({
    subjectType: "capability",
    action: "run",
    workspaceId,
    data: { intent },
  });
  // D-E (13 Nov 2026): the refusal names the permission that would open it,
  // so an app can ask the person again for exactly that, instead of reading
  // a bare 403 as "no tool". `code` and `error` are unchanged for old clients.
  if (denied) {
    const permission = intentRunPermission(intent);
    return {
      ok: false,
      ...refusal(403, "GRANT_DENIED", denied, {
        why: "permission_missing",
        permission,
        label: `This app may not ask for "${humanizeToken(intent)}" in this space: it needs the permission ${permission} here.`,
      }),
    };
  }
  const acting = await resolveActingContext(c, { workspaceId });
  if (!acting.ok)
    return {
      ok: false,
      ...refusal(acting.status, "GRANT_DENIED", acting.error),
    };
  return {
    ok: true,
    userId: acting.userId,
    workspaceId: acting.workspaceId ?? workspaceId,
    intent,
  };
}

/**
 * Count one run of an outward intent for this key; a refusal once the key
 * passed {@link INTENT_RUN_LIMIT} for that intent. The shared per-door limiter
 * (`assertUserRateLimit`), keyed by the calling key and the intent.
 */
export function intentRunRateLimit(
  keyId: string,
  intent: string
): Refusal | null {
  try {
    assertUserRateLimit(`key:${keyId}`, {
      name: `intent-run:${intent}`,
      ...INTENT_RUN_LIMIT,
    });
    return null;
  } catch (err) {
    if (errCode(err) !== "TOO_MANY_REQUESTS") throw err;
    const retryAfter =
      (err as { cause?: { resetIn?: number } }).cause?.resetIn ??
      Math.ceil(INTENT_RUN_LIMIT.windowMs / 1000);
    return refusal(
      429,
      "RATE_LIMITED",
      `This app asked for "${intent}" too often. Try again in ${retryAfter} seconds.`,
      { retryAfter }
    );
  }
}
