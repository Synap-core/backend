/**
 * The `state` of a hosted sign-in link for a messaging account.
 *
 * An account belongs only to the person who connected it. The pod sets this
 * value on the link it asks the provider for, bound to that person and to a
 * time limit, and signs it with a key only the pod holds. A callback that
 * carries any other value (none, another person's, an altered or an expired
 * one) claims nothing.
 */

import { createHmac, timingSafeEqual } from "node:crypto";

/** How long a hosted sign-in link, and so its state, may be used. */
export const CLAIM_STATE_TTL_MS = 2 * 3600_000;

function signingKey(): string {
  const base = process.env.HUB_JWT_SECRET || process.env.JWT_SECRET;
  if (!base) {
    throw new Error(
      "No signing secret is configured, so a messaging sign-in link cannot be issued."
    );
  }
  return createHmac("sha256", base)
    .update("messaging-claim-state")
    .digest("hex");
}

function mac(payload: string): string {
  return createHmac("sha256", signingKey()).update(payload).digest("base64url");
}

/** The state to put on the hosted sign-in link of `userId`. */
export function signClaimState(userId: string, now = Date.now()): string {
  const payload = Buffer.from(
    JSON.stringify({ u: userId, e: now + CLAIM_STATE_TTL_MS })
  ).toString("base64url");
  return `${payload}.${mac(payload)}`;
}

/** The person a callback's state was issued to, or null for anything else. */
export function verifyClaimState(
  state: unknown,
  now = Date.now()
): string | null {
  if (typeof state !== "string") return null;
  const [payload, signature, extra] = state.split(".");
  if (!payload || !signature || extra !== undefined) return null;
  let expected: string;
  try {
    expected = mac(payload);
  } catch {
    return null;
  }
  const a = Buffer.from(signature);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  try {
    const parsed = JSON.parse(Buffer.from(payload, "base64url").toString());
    if (
      typeof parsed?.u !== "string" ||
      !parsed.u ||
      typeof parsed?.e !== "number" ||
      parsed.e < now
    ) {
      return null;
    }
    return parsed.u;
  } catch {
    return null;
  }
}

/**
 * The body of a hosted sign-in link request, with the caller's own signed
 * state on it: added when the body names none, refused when it names any
 * other (or the body is not a plain object).
 */
export function withClaimState(
  userId: string,
  body: unknown
): { ok: true; body: Record<string, unknown> } | { ok: false } {
  if (body === undefined || body === null) {
    return { ok: true, body: { state: signClaimState(userId) } };
  }
  if (typeof body !== "object" || Array.isArray(body)) return { ok: false };
  const given = (body as Record<string, unknown>).state;
  if (given === undefined) {
    return {
      ok: true,
      body: {
        ...(body as Record<string, unknown>),
        state: signClaimState(userId),
      },
    };
  }
  return verifyClaimState(given) === userId
    ? { ok: true, body: body as Record<string, unknown> }
    : { ok: false };
}
