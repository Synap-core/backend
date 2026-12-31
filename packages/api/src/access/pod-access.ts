/**
 * THE POD-ACCESS FLOOR — "is this principal inside this pod at all?"
 * (plan readiness-plan-access §B, founder 2026-10-26).
 *
 * Signing in proves WHO a person is, not that they belong here. A device token
 * is re-judged on every use (`personHoldsPodAccess`); every other credential
 * (a Kratos session, an API key, an IS delegation) stopped at "authenticated",
 * so a person removed from the pod kept their session and keys. The answer
 * every door needs is the one the device door already uses:
 * `hasActivePodAccess(readPodUserAccess(userId))` (@synap/database).
 *
 *   - `member` — holds access: a live space or project membership, a live
 *     `pod_members` row (a pod invite, 0357), or the pod owner/admin role.
 *   - `guest`  — a guest (`podGuestWhere`): contained by
 *     `access/guest-containment.ts`, never judged here.
 *   - `none`   — signed in, and nothing lets them in.
 *
 * REPORT MODE (wave B1, founder Q-B2): the doors that refuse a guest also
 * call {@link reportNoPodAccess}, which LOGS `pod_access_floor_would_refuse`
 * for a `none` principal and refuses nothing. After one release of reports
 * (wave B3) those same call sites refuse it. In report mode a failed probe is
 * logged too and changes nothing: the report never alters an outcome.
 *
 * Both probes are memoized per incoming request (the `Request` object), so a
 * door that asks twice, or a tRPC batch, costs one read each. Nothing is
 * cached across requests: removal takes effect on the next request.
 */

import { createLogger } from "@synap-core/core";
import { db, eq, hasActivePodAccess, readPodUserAccess } from "@synap/database";
import { users } from "@synap/database/schema";
import { AccessContext, type PodAudience } from "./context.js";

const logger = createLogger({ module: "pod-access-floor" });

export type PodAccess = "member" | "guest" | "none";

/** The log event a principal with no pod access raises in report mode. */
export const POD_ACCESS_FLOOR_WOULD_REFUSE = "pod_access_floor_would_refuse";

function memoized<T>(
  cache: WeakMap<object, Map<string, Promise<T>>>,
  requestKey: object | null | undefined,
  userId: string,
  probe: () => Promise<T>
): Promise<T> {
  if (!requestKey) return probe();
  let byUser = cache.get(requestKey);
  if (!byUser) {
    byUser = new Map();
    cache.set(requestKey, byUser);
  }
  let pending = byUser.get(userId);
  if (!pending) {
    pending = probe();
    byUser.set(userId, pending);
    // A failed probe is not memoized: it never reads as an answer.
    pending.catch(() => byUser.delete(userId));
  }
  return pending;
}

const audienceByRequest = new WeakMap<
  object,
  Map<string, Promise<PodAudience>>
>();
const accessByRequest = new WeakMap<object, Map<string, Promise<boolean>>>();

/**
 * `userId`'s audience (`AccessContext.audience()`, the floors' own SQL),
 * memoized per request. `isGuestPrincipal` reads it through here, so the guest
 * refusal and this floor share one probe. A failed probe throws.
 */
export function podAudienceOf(
  userId: string,
  requestKey?: object | null
): Promise<PodAudience> {
  return memoized(audienceByRequest, requestKey, userId, () =>
    AccessContext.operator({ userId }).audience()
  );
}

/**
 * An ACCOUNT WITH NO SEAT: signed in, and nobody of this pod. The pod's kinds,
 * fields, roles and agents are for its people, so a read of them that no other
 * floor bounds answers such an account with nothing.
 */
export async function holdsNoSeat(ctx: {
  userId: string;
  req?: object | null;
  apiKeyId?: unknown;
  keyType?: unknown;
  podService?: boolean;
}): Promise<boolean> {
  // The pod's own service principal (its AI service, a pod-admin system key)
  // belongs to the pod without a seat: known by the key it signed in with, as
  // the auth middleware read it from the stored key, never by a user id a
  // caller can send.
  // Only the sentinel principal that has no account row: a key that acts for a
  // real person is judged on that person's seat.
  if (isPodServiceCaller(ctx)) {
    const account = await db.query.users.findFirst({
      where: eq(users.id, ctx.userId),
      columns: { id: true },
    });
    if (!account) return false;
  }
  return (await podAudienceOf(ctx.userId, ctx.req)) === "unknown";
}

/**
 * Did the request come in on one of the pod's own service keys? Read off the
 * key's stored type, or carried by a context the server built for a forwarded
 * call (`podService`, set only by {@link carryPodService}).
 */
export function isPodServiceCaller(ctx: {
  apiKeyId?: unknown;
  keyType?: unknown;
  podService?: boolean;
}): boolean {
  return (
    ctx.podService === true ||
    (typeof ctx.apiKeyId === "string" &&
      typeof ctx.keyType === "string" &&
      POD_SERVICE_KEY_TYPES.has(ctx.keyType))
  );
}

/**
 * A context built for a call forwarded inside the server keeps the mark of the
 * key the request came in on: nothing else of the key moves with it.
 */
export function carryPodService<T extends object>(
  from: { apiKeyId?: unknown; keyType?: unknown; podService?: boolean },
  to: T
): T & { podService?: boolean } {
  return isPodServiceCaller(from) ? { ...to, podService: true } : to;
}

/** The key types the pod mints for its own services (`system`, `is_internal`). */
const POD_SERVICE_KEY_TYPES: ReadonlySet<string> = new Set([
  "is_internal",
  "system",
]);

/** Does `userId` hold access (`hasActivePodAccess`)? Memoized per request; a failed read throws. */
function holdsPodAccess(
  userId: string,
  requestKey?: object | null
): Promise<boolean> {
  return memoized(accessByRequest, requestKey, userId, async () =>
    hasActivePodAccess(await readPodUserAccess(userId, db))
  );
}

/**
 * Who `userId` is to this pod. The guest answer wins: a person the guest
 * containment refuses is a `guest` here too, whatever else they hold. A failed
 * probe throws; it never reads as an answer.
 */
export async function podAccessOf(
  userId: string,
  requestKey?: object | null
): Promise<PodAccess> {
  const [audience, member] = await Promise.all([
    podAudienceOf(userId, requestKey),
    holdsPodAccess(userId, requestKey),
  ]);
  if (audience === "guest") return "guest";
  return member ? "member" : "none";
}

/**
 * REPORT MODE: log `userId` when it holds no pod access and is not a guest
 * (guests are the guest containment's). `door` names the entry point, so the
 * reports say which doors an outsider actually reaches before B3 refuses them.
 * Never throws and never refuses.
 */
export async function reportNoPodAccess(
  userId: string,
  requestKey: object | null | undefined,
  door: string
): Promise<void> {
  try {
    if (await holdsPodAccess(userId, requestKey)) return;
    if ((await podAudienceOf(userId, requestKey)) === "guest") return;
    logger.warn(
      { event: POD_ACCESS_FLOOR_WOULD_REFUSE, door, userId },
      "Pod-access floor (report mode): this principal holds no access to the pod; it will be refused once the floor is enforced"
    );
  } catch (err) {
    logger.warn(
      { event: "pod_access_floor_probe_failed", door, userId, err },
      "Pod-access floor (report mode): the access probe failed; nothing was refused"
    );
  }
}
