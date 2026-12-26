/**
 * AI Rate Limiting Middleware for tRPC
 *
 * V1.0 Security Hardening: Stricter rate limiting for AI endpoints
 *
 * This middleware applies rate limiting to tRPC procedures that call AI services.
 * It uses an in-memory store (can be replaced with Redis for distributed systems).
 */

import { TRPCError } from "@trpc/server";
import { APP_PERSON_KEY_TYPE } from "@synap/database/schema";
import { t } from "../init-trpc.js";
import { describeAiFailure } from "../utils/ai-failure.js";
import { AiLimitReachedError } from "../utils/ai-failure-error.js";

// Simple in-memory rate limit store
// In production, replace with Redis for distributed systems
interface RateLimitEntry {
  count: number;
  resetAt: number;
}

const rateLimitStore = new Map<string, RateLimitEntry>();

// Configuration
const WINDOW_MS = 5 * 60 * 1000; // 5 minutes
const MAX_REQUESTS = 20; // Max 20 requests per window

/**
 * A person's own chat turns (a message sent, a "who should answer" tap) have a
 * counter of their own, so dictation and captures never stop a conversation,
 * and a conversation of short questions is not stopped at 20. The founder
 * agreed to a higher or separate limit; the number is our default. Agents and
 * apps acting with an agent key keep {@link MAX_REQUESTS} (see
 * {@link isPersonsOwnTurn}).
 */
export const AI_CHAT_MAX_REQUESTS = 60;

/**
 * Clean up expired entries (simple garbage collection)
 */
function cleanupExpiredEntries() {
  const now = Date.now();
  for (const [key, entry] of rateLimitStore.entries()) {
    if (entry.resetAt < now) {
      rateLimitStore.delete(key);
    }
  }
}

// Run cleanup every minute
setInterval(cleanupExpiredEntries, 60 * 1000);

/**
 * Check if a request should be rate limited
 */
function checkRateLimit(
  key: string,
  limit: { max: number; windowMs: number } = {
    max: MAX_REQUESTS,
    windowMs: WINDOW_MS,
  }
): {
  allowed: boolean;
  remaining: number;
  resetAt: number;
} {
  const now = Date.now();
  const entry = rateLimitStore.get(key);

  if (!entry || entry.resetAt < now) {
    // Create new entry or reset expired entry
    const resetAt = now + limit.windowMs;
    rateLimitStore.set(key, { count: 1, resetAt });
    return { allowed: true, remaining: limit.max - 1, resetAt };
  }

  if (entry.count >= limit.max) {
    // Rate limit exceeded
    return { allowed: false, remaining: 0, resetAt: entry.resetAt };
  }

  // Increment count
  entry.count++;
  return {
    allowed: true,
    remaining: limit.max - entry.count,
    resetAt: entry.resetAt,
  };
}

/**
 * A per-person limit on ONE door that is not an AI call (its own counter, not
 * the AI one): `name` keys the counter, `max` requests per `windowMs`.
 */
export interface UserRateLimit {
  name: string;
  max: number;
  windowMs: number;
}

/**
 * Throw TOO_MANY_REQUESTS when `userId` passed `limit` on its door — the same
 * store and error as the AI limit, a counter of its own. Callable from a tRPC
 * procedure and a Hub REST route alike, so both doors share one budget.
 */
export function assertUserRateLimit(
  userId: string,
  limit: UserRateLimit
): void {
  const result = checkRateLimit(`door:${limit.name}:user:${userId}`, limit);
  if (!result.allowed) {
    const resetIn = Math.max(
      1,
      Math.ceil((result.resetAt - Date.now()) / 1000)
    );
    throw new TRPCError({
      code: "TOO_MANY_REQUESTS",
      message: `Too many requests to ${limit.name}. Please wait ${resetIn} seconds.`,
      cause: {
        limit: limit.max,
        windowMs: limit.windowMs,
        resetIn,
        resetAt: new Date(result.resetAt).toISOString(),
      },
    });
  }
}

/** {@link assertUserRateLimit} as tRPC middleware (keyed by `ctx.userId`). */
export function userRateLimitMiddleware(limit: UserRateLimit) {
  return t.middleware(async (opts) => {
    assertUserRateLimit(opts.ctx.userId ?? "unknown", limit);
    return opts.next({ ctx: opts.ctx });
  });
}

/**
 * The refusal of an AI limit: a TOO_MANY_REQUESTS that carries its own verdict
 * (class `rate_limit`, wire code `rate_limited`, retryable) and the seconds to
 * wait, so a turn's error frame says so instead of "unknown".
 */
function aiLimitReached(resetAt: number, limit: number): AiLimitReachedError {
  const resetIn = Math.max(1, Math.ceil((resetAt - Date.now()) / 1000));
  const message = `You have sent a lot of requests in a short time. Please wait ${resetIn} seconds, then try again.`;
  return new AiLimitReachedError({
    message,
    // The class's own sentence blames the provider; this limit is ours.
    failure: { ...describeAiFailure("rate_limit"), message },
    retryAfterSeconds: resetIn,
    cause: {
      limit,
      window: "5 minutes",
      resetIn,
      resetAt: new Date(resetAt).toISOString(),
    },
  });
}

/**
 * Is this the person's own turn? Only then the chat counter applies. An agent
 * (`agentUserId`), an outside AI's turn (`outsideAgentTurn`) and every key that
 * is not the person's own (`agent`, `hub_inbound`, `is_internal`, `service`,
 * `system`) stay on the shared limit. A session (no key type), a personal key
 * and an app acting as the person (`app_person`, or the Hub turn door's person
 * context) are the person.
 */
export function isPersonsOwnTurn(ctx: {
  agentUserId?: string | null;
  outsideAgentTurn?: unknown;
  keyType?: string | null;
}): boolean {
  if (ctx.agentUserId || ctx.outsideAgentTurn) return false;
  return (
    !ctx.keyType ||
    ctx.keyType === "user_pat" ||
    ctx.keyType === APP_PERSON_KEY_TYPE
  );
}

/**
 * AI Rate Limiting Middleware
 *
 * Applies stricter rate limiting to procedures that call AI services.
 *
 * Usage:
 * ```typescript
 * export const chatRouter = router({
 *   sendMessage: protectedProcedure
 *     .use(aiRateLimitMiddleware)
 *     .mutation(async ({ ctx, input }) => {
 *       // AI call here
 *     }),
 * });
 * ```
 */
/**
 * The same AI rate limit, for a door that spends AI only on SOME inputs
 * (e.g. `library.add` with Read now): throws TOO_MANY_REQUESTS like the
 * middleware. Shares the middleware's counter.
 */
export function assertAiRateLimit(userId: string): void {
  const result = checkRateLimit(`ai:user:${userId}`);
  if (!result.allowed) throw aiLimitReached(result.resetAt, MAX_REQUESTS);
}

/** Charge the shared AI counter (the person's, or the IP fallback); throws over the limit. */
function chargeSharedAiLimit(ctx: { userId?: string | null }): void {
  // Prefer the user ID over the IP; the IP key is a fallback that should not
  // happen in a protected procedure.
  const key = ctx.userId ? `ai:user:${ctx.userId}` : `ai:ip:unknown`;
  const result = checkRateLimit(key);
  if (!result.allowed) throw aiLimitReached(result.resetAt, MAX_REQUESTS);
}

export const aiRateLimitMiddleware = t.middleware(async (opts) => {
  chargeSharedAiLimit(opts.ctx);
  // tRPC doesn't expose response headers directly, so metadata is not sent.
  return opts.next({ ctx: opts.ctx });
});

/**
 * The limit of a CHAT TURN (a message sent, a tap that starts a turn). The
 * person's own turn counts on `ai:chat:user:<id>` at {@link AI_CHAT_MAX_REQUESTS},
 * apart from dictation and captures. An agent's turn counts on the shared
 * `ai:user:<id>` at {@link MAX_REQUESTS}, exactly as before.
 */
export const aiChatRateLimitMiddleware = t.middleware(async (opts) => {
  const { ctx } = opts;
  if (!isPersonsOwnTurn(ctx) || !ctx.userId) {
    chargeSharedAiLimit(ctx);
    return opts.next({ ctx });
  }
  const result = checkRateLimit(`ai:chat:user:${ctx.userId}`, {
    max: AI_CHAT_MAX_REQUESTS,
    windowMs: WINDOW_MS,
  });
  if (!result.allowed) {
    throw aiLimitReached(result.resetAt, AI_CHAT_MAX_REQUESTS);
  }
  return opts.next({ ctx });
});
