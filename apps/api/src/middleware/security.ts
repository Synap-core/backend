/**
 * Security Middleware
 *
 * Implements defense-in-depth security measures:
 * - Multi-class rate limiting (prevent DoS; fair per API key / IP)
 * - Request size limits (prevent memory exhaustion)
 * - Security headers (prevent XSS, clickjacking, etc.)
 */
import type { Context, MiddlewareHandler } from "hono";
import { HTTPException } from "hono/http-exception";
import { rateLimiter, type RateLimitInfo } from "hono-rate-limiter";
import { getDynamicCorsOrigins, mcpReadOnlyToolNames } from "@synap/api";
import { unmarkTrpcAnswer } from "@synap/api/trpc-refusal";
import {
  buildRateLimitKey,
  classifyRateLimitPath,
  getRateLimitClassConfig,
  type RateLimitClass,
  getCalendarFeedIpCeiling,
  getPublicDoorRateConfig,
  buildPublicDoorKey,
  clientIp,
  getDeviceAuthRateConfig,
  getKeyStateRateConfig,
  getOAuthPublicRateConfig,
  getOAuthTokenRateConfig,
  buildOAuthPublicKey,
  buildOAuthTokenKey,
  buildOAuthTokenIpCeilingKey,
  OAUTH_TOKEN_BODY_READ_MAX,
  readTextCapped,
  buildCrudIpCeilingKey,
  isDirectLoopbackCall,
  isCrudReadPath,
  isMcpPath,
  classifyMcpBody,
  type McpBodyKind,
  MCP_READ_BODY_MAX,
  parseRateLimitOverrides,
  rateLimitOverridesVersion,
  setRateLimitOverrides,
} from "./rate-limit-classes.js";

// Re-export pure helpers so existing import sites can stay on security.js
export {
  buildRateLimitKey,
  classifyRateLimitPath,
  getRateLimitClassConfig,
  hashBearerToken,
  type RateLimitClass,
} from "./rate-limit-classes.js";

/**
 * Callers no limiter counts: a direct loopback call (decided on the socket —
 * `isDirectLoopbackCall` — never on a forwarding header anyone can send), and
 * in development any caller without an address (local fetch / Inngest).
 */
function isLocalCaller(c: Context, ip: string): boolean {
  return (
    isDirectLoopbackCall(c) ||
    (process.env.NODE_ENV === "development" && ip === "unknown")
  );
}

/**
 * Shared key-generator: class + Bearer hash, Kratos session hash or IP
 * (`buildRateLimitKey`), with dev/localhost bypasses.
 * Bypass keys are unique so they never collide with a shared bucket.
 */
function classKeyGenerator(className: RateLimitClass) {
  return (c: Context): string => {
    // Bypass for test user (development only)
    if (
      process.env.NODE_ENV === "development" &&
      c.req.header("x-test-user-id")
    ) {
      return `test-bypass-${className}-` + Math.random();
    }

    const ip = clientIp(c);
    if (isLocalCaller(c, ip)) {
      return `localhost-bypass-${className}-` + Math.random();
    }

    return buildRateLimitKey(
      className,
      c.req.header("Authorization"),
      ip,
      c.req.path,
      c.req.header("Cookie")
    );
  };
}

/** Context key a 429 reads its `hint` from. */
const RATE_LIMIT_HINT = "rateLimitHint";

/** The 429 hint of a `synap_ask` that answers (it spends the AI budget). */
export const ASK_AI_BUDGET_HINT =
  "synap_ask with an answer runs a model and spends this key's AI budget. " +
  "When you know what you want, read it directly (synap_get_entity, " +
  "synap_get_entities, synap_get_session, synap_get_document, " +
  "synap_get_graph); for a lookup, call synap_ask with detail:'sources', " +
  "which is a read.";

function classHandler(
  className: Exclude<RateLimitClass, "free">,
  limit: number,
  retryAfter: string
) {
  return (c: Context) => {
    // What to do instead, when the edge knows (`RATE_LIMIT_HINT`).
    const hint = c.get(RATE_LIMIT_HINT as never) as string | undefined;
    return c.json(
      {
        error: "Too many requests",
        message: "Rate limit exceeded. Please try again later.",
        retryAfter,
        class: className,
        limit,
        ...(hint ? { hint } : {}),
      },
      429
    );
  };
}

/**
 * `classHandler` plus `Retry-After` in delta-seconds, for the limiters that
 * send no `RateLimit-*` (`standardHeaders: false`): the public doors and the
 * address-wide ceilings. In hono-rate-limiter 0.4.2 the only switch to its own
 * Retry-After is `standardHeaders`, which also stamps `RateLimit-*` on every
 * counted response; these want the one header only (a ceiling's numbers on
 * every answer would overwrite the caller's own bucket's). The limiter puts
 * this bucket's info on the context (`rateLimit`) just before calling the
 * handler, so the wait is the bucket's real reset, never under one second.
 * Without it a client cannot say how long to wait.
 */
function retryAfterHandler(
  className: Exclude<RateLimitClass, "free">,
  limit: number,
  retryAfter: string
) {
  const respond = classHandler(className, limit, retryAfter);
  return (c: Context, _next: unknown, options: { windowMs: number }) => {
    const info = c.get("rateLimit") as RateLimitInfo | undefined;
    const seconds = info?.resetTime
      ? Math.ceil((info.resetTime.getTime() - Date.now()) / 1000)
      : Math.ceil(options.windowMs / 1000);
    c.header("Retry-After", String(Math.max(1, seconds)));
    return respond(c);
  };
}

/**
 * Every class limiter, built from the budgets in force: the pod's own setting
 * (`setRateLimitOverrides`), else the env, else the code's default. Rebuilt
 * when a pod setting changes, which starts every bucket afresh.
 */
function buildRateLimiters() {
  const rateLimitClassConfig = getRateLimitClassConfig();

  const importRateLimiter = rateLimiter({
    windowMs: rateLimitClassConfig.import.windowMs,
    limit: rateLimitClassConfig.import.max,
    standardHeaders: "draft-7",
    keyGenerator: classKeyGenerator("import"),
    handler: classHandler(
      "import",
      rateLimitClassConfig.import.max,
      rateLimitClassConfig.import.retryAfter
    ),
  });

  const aiInteractiveRateLimiter = rateLimiter({
    windowMs: rateLimitClassConfig.ai_interactive.windowMs,
    limit: rateLimitClassConfig.ai_interactive.max,
    standardHeaders: "draft-7",
    keyGenerator: classKeyGenerator("ai_interactive"),
    handler: classHandler(
      "ai_interactive",
      rateLimitClassConfig.ai_interactive.max,
      rateLimitClassConfig.ai_interactive.retryAfter
    ),
  });

  const aiAgentTurnRateLimiter = rateLimiter({
    windowMs: rateLimitClassConfig.ai_agent_turn.windowMs,
    limit: rateLimitClassConfig.ai_agent_turn.max,
    standardHeaders: "draft-7",
    keyGenerator: classKeyGenerator("ai_agent_turn"),
    handler: classHandler(
      "ai_agent_turn",
      rateLimitClassConfig.ai_agent_turn.max,
      rateLimitClassConfig.ai_agent_turn.retryAfter
    ),
  });

  const crudKey = classKeyGenerator("crud");
  const crudSessionMax =
    rateLimitClassConfig.crud.sessionMax ?? rateLimitClassConfig.crud.max;

  const crudIpCeiling =
    rateLimitClassConfig.crud.ipCeiling ?? 5 * crudSessionMax;

  /** The address-wide `crud` bucket, or null when this caller has none. */
  function crudIpCeilingKey(c: Context): string | null {
    if (
      process.env.NODE_ENV === "development" &&
      c.req.header("x-test-user-id")
    ) {
      return null;
    }
    const ip = clientIp(c);
    return isLocalCaller(c, ip) ? null : buildCrudIpCeilingKey(ip);
  }

  /**
   * The address ceiling in FRONT of the per-key / per-session `crud` bucket.
   * Those buckets key on credentials the limiter cannot check, so a caller who
   * invents one per request would otherwise never be limited; this one counts
   * every `crud` request from the address, at five busy people's worth.
   */
  const crudIpCeilingLimiter = rateLimiter({
    windowMs: rateLimitClassConfig.crud.windowMs,
    limit: crudIpCeiling,
    standardHeaders: false,
    skip: (c) => crudIpCeilingKey(c) === null,
    keyGenerator: (c) => crudIpCeilingKey(c) ?? "crud:ipall:none",
    handler: retryAfterHandler(
      "crud",
      crudIpCeiling,
      rateLimitClassConfig.crud.retryAfter
    ),
  });

  const crudRateLimiter = rateLimiter({
    windowMs: rateLimitClassConfig.crud.windowMs,
    limit: (c) =>
      crudKey(c).startsWith("crud:session:")
        ? crudSessionMax
        : rateLimitClassConfig.crud.max,
    standardHeaders: "draft-7",
    keyGenerator: crudKey,
    handler: classHandler(
      "crud",
      rateLimitClassConfig.crud.max,
      rateLimitClassConfig.crud.retryAfter
    ),
  });

  const calendarFeedRateLimiter = rateLimiter({
    windowMs: rateLimitClassConfig.calendar_feed.windowMs,
    limit: rateLimitClassConfig.calendar_feed.max,
    standardHeaders: "draft-7",
    keyGenerator: classKeyGenerator("calendar_feed"),
    handler: classHandler(
      "calendar_feed",
      rateLimitClassConfig.calendar_feed.max,
      rateLimitClassConfig.calendar_feed.retryAfter
    ),
  });

  const calendarFeedIpCeiling = getCalendarFeedIpCeiling();

  /**
   * The IP ceiling in FRONT of the per-token calendar bucket.
   *
   * `/calendar/feed/{token}.ics` is the pod's only unauthenticated endpoint whose
   * bucket key comes from the caller's own path. Without this, varying the token
   * per request means never sharing a bucket with yourself: no throttle at all,
   * and one map entry per attempted token retained for two windows. This limiter
   * is keyed on IP ONLY (never on the path), so the key space is bounded by the
   * network, and it is generous enough that a household of polling devices never
   * reaches it.
   */
  const calendarFeedIpRateLimiter = rateLimiter({
    windowMs: calendarFeedIpCeiling.windowMs,
    limit: calendarFeedIpCeiling.max,
    standardHeaders: false,
    keyGenerator: (c: Context): string => {
      if (
        process.env.NODE_ENV === "development" &&
        c.req.header("x-test-user-id")
      ) {
        return "test-bypass-calendar_feed_ip-" + Math.random();
      }
      const ip = clientIp(c);
      if (isLocalCaller(c, ip)) {
        return "localhost-bypass-calendar_feed_ip-" + Math.random();
      }
      return `calendar_feed_ip:${ip}`;
    },
    handler: retryAfterHandler(
      "calendar_feed",
      calendarFeedIpCeiling.max,
      calendarFeedIpCeiling.retryAfter
    ),
  });

  const publicDoorRate = getPublicDoorRateConfig();

  /**
   * Public-door key generator (Sites W3). IP-ONLY: the Authorization header is
   * never read, so a random `Bearer` per request cannot mint a fresh bucket (the
   * calendar-feed defect, closed here by construction — `buildPublicDoorKey` has
   * no parameter for it). Loopback keeps the same local bypass as every class.
   */
  function publicDoorKeyGenerator(
    bucket: "read_ip" | "submit_ip" | "submit_share"
  ) {
    return (c: Context): string => {
      const ip = clientIp(c);
      if (isLocalCaller(c, ip)) {
        return `localhost-bypass-public_${bucket}-` + Math.random();
      }
      return buildPublicDoorKey(bucket, ip, c.req.path);
    };
  }

  const publicReadIpRateLimiter = rateLimiter({
    windowMs: publicDoorRate.readIp.windowMs,
    limit: publicDoorRate.readIp.max,
    standardHeaders: false,
    keyGenerator: publicDoorKeyGenerator("read_ip"),
    handler: retryAfterHandler(
      "public_read",
      publicDoorRate.readIp.max,
      publicDoorRate.readIp.retryAfter
    ),
  });

  const publicSubmitIpRateLimiter = rateLimiter({
    windowMs: publicDoorRate.submitIp.windowMs,
    limit: publicDoorRate.submitIp.max,
    standardHeaders: false,
    keyGenerator: publicDoorKeyGenerator("submit_ip"),
    handler: retryAfterHandler(
      "public_submit",
      publicDoorRate.submitIp.max,
      publicDoorRate.submitIp.retryAfter
    ),
  });

  const publicSubmitShareRateLimiter = rateLimiter({
    windowMs: publicDoorRate.submitShare.windowMs,
    limit: publicDoorRate.submitShare.max,
    standardHeaders: false,
    keyGenerator: publicDoorKeyGenerator("submit_share"),
    handler: retryAfterHandler(
      "public_submit",
      publicDoorRate.submitShare.max,
      publicDoorRate.submitShare.retryAfter
    ),
  });

  const deviceAuthRate = getDeviceAuthRateConfig();

  /**
   * Device-flow start (MACHINE-IDENTITY-PLAN W2): IP-ONLY, never the
   * Authorization header — the caller has no credential, and a random Bearer
   * must not buy a fresh budget. Loopback keeps the local bypass.
   */
  const deviceAuthRateLimiter = rateLimiter({
    windowMs: deviceAuthRate.windowMs,
    limit: deviceAuthRate.max,
    standardHeaders: "draft-7",
    keyGenerator: (c: Context): string => {
      const ip = clientIp(c);
      if (isLocalCaller(c, ip)) {
        return "localhost-bypass-device_auth-" + Math.random();
      }
      return `device_auth:ip:${ip}`;
    },
    handler: classHandler(
      "device_auth",
      deviceAuthRate.max,
      deviceAuthRate.retryAfter
    ),
  });

  const keyStateRate = getKeyStateRateConfig();

  /**
   * Holder key-state (`GET /auth/key-state`): auth-skipped, so IP-ONLY — never
   * the Authorization header, or a made-up Bearer per request would buy a fresh
   * bucket each time (the global `crud` class keys on the Bearer hash).
   * Loopback keeps the local bypass.
   */
  const keyStateRateLimiter = rateLimiter({
    windowMs: keyStateRate.windowMs,
    limit: keyStateRate.max,
    standardHeaders: "draft-7",
    keyGenerator: (c: Context): string => {
      const ip = clientIp(c);
      if (isLocalCaller(c, ip)) {
        return "localhost-bypass-key_state-" + Math.random();
      }
      return `key_state:ip:${ip}`;
    },
    handler: classHandler(
      "key_state",
      keyStateRate.max,
      keyStateRate.retryAfter
    ),
  });

  const oauthPublicRate = getOAuthPublicRateConfig();

  /**
   * The pod authorization server's public doors (`/register`, `/authorize`):
   * IP-keyed (`buildOAuthPublicKey`: `/authorize` per client_id on a shared
   * address), never the Authorization header — neither takes a Bearer, and a
   * made-up one must not buy a fresh bucket. Loopback keeps the local bypass.
   */
  const oauthPublicRateLimiter = rateLimiter({
    windowMs: oauthPublicRate.windowMs,
    limit: oauthPublicRate.max,
    standardHeaders: "draft-7",
    keyGenerator: (c: Context): string => {
      const ip = clientIp(c);
      if (isLocalCaller(c, ip)) {
        return "localhost-bypass-oauth_public-" + Math.random();
      }
      return buildOAuthPublicKey(c.req.path, ip, c.req.query("client_id"));
    },
    handler: classHandler(
      "oauth_public",
      oauthPublicRate.max,
      oauthPublicRate.retryAfter
    ),
  });

  const oauthTokenRate = getOAuthTokenRateConfig();

  /** The `/token` address ceiling's key, or null when this caller has none. */
  function oauthTokenIpCeilingKey(c: Context): string | null {
    const ip = clientIp(c);
    return isLocalCaller(c, ip) ? null : buildOAuthTokenIpCeilingKey(ip);
  }

  /**
   * `/token`'s address ceiling, in FRONT of the per-grant bucket: the grant
   * keys are values the limiter cannot check, so where addresses tell callers
   * apart one inventing a grant per request is still bounded. None on a
   * shared address (the whole internet's) or for a local caller.
   */
  const oauthTokenIpCeilingLimiter = rateLimiter({
    windowMs: oauthTokenRate.windowMs,
    limit: oauthTokenRate.ipCeiling,
    standardHeaders: false,
    skip: (c) => oauthTokenIpCeilingKey(c) === null,
    keyGenerator: (c) => oauthTokenIpCeilingKey(c) ?? "oauth_token:ipall:none",
    handler: retryAfterHandler(
      "oauth_token",
      oauthTokenRate.ipCeiling,
      oauthTokenRate.retryAfter
    ),
  });

  /** The `/token` body the limiter keys on, or null when it does not read it. */
  async function readOAuthTokenBody(c: Context): Promise<string | null> {
    const declared = c.req.header("content-length");
    if (declared === undefined) {
      return readTextCapped(c.req.raw.clone(), OAUTH_TOKEN_BODY_READ_MAX);
    }
    const length = Number(declared);
    if (!Number.isInteger(length) || length <= 0) return null;
    if (length > OAUTH_TOKEN_BODY_READ_MAX) return null;
    return c.req.text().catch(() => null);
  }

  /**
   * `/token` per grant (`buildOAuthTokenKey`). The grant is in the body: one of
   * a small declared length is read here (Hono caches the text, so /token reads
   * the same body after this). One with NO declared length (chunked, HTTP/2) is
   * read from a clone, at most `OAUTH_TOKEN_BODY_READ_MAX` bytes, so it is
   * keyed by its grant too, not in the one `unread` bucket (review O-3).
   */
  const oauthTokenRateLimiter = rateLimiter({
    windowMs: oauthTokenRate.windowMs,
    limit: oauthTokenRate.max,
    standardHeaders: "draft-7",
    keyGenerator: async (c: Context): Promise<string> => {
      const ip = clientIp(c);
      if (isLocalCaller(c, ip)) {
        return "localhost-bypass-oauth_token-" + Math.random();
      }
      const body = await readOAuthTokenBody(c);
      return buildOAuthTokenKey(body, c.req.header("content-type") ?? "", ip);
    },
    handler: classHandler(
      "oauth_token",
      oauthTokenRate.max,
      oauthTokenRate.retryAfter
    ),
  });

  const crudReadKey = classKeyGenerator("crud_read");
  const crudReadSessionMax =
    rateLimitClassConfig.crud_read.sessionMax ??
    rateLimitClassConfig.crud_read.max;

  /** The reads of `crud` (`isCrudRead`): their own bucket per key / session. */
  const crudReadRateLimiter = rateLimiter({
    windowMs: rateLimitClassConfig.crud_read.windowMs,
    limit: (c) =>
      crudReadKey(c).startsWith("crud_read:session:")
        ? crudReadSessionMax
        : rateLimitClassConfig.crud_read.max,
    standardHeaders: "draft-7",
    keyGenerator: crudReadKey,
    handler: classHandler(
      "crud_read",
      rateLimitClassConfig.crud_read.max,
      rateLimitClassConfig.crud_read.retryAfter
    ),
  });

  return {
    importRateLimiter,
    aiInteractiveRateLimiter,
    aiAgentTurnRateLimiter,
    crudIpCeilingLimiter,
    crudRateLimiter,
    crudReadRateLimiter,
    calendarFeedRateLimiter,
    calendarFeedIpRateLimiter,
    publicReadIpRateLimiter,
    publicSubmitIpRateLimiter,
    publicSubmitShareRateLimiter,
    deviceAuthRateLimiter,
    keyStateRateLimiter,
    oauthPublicRateLimiter,
    oauthTokenIpCeilingLimiter,
    oauthTokenRateLimiter,
  };
}

let limiters = buildRateLimiters();
let limitersVersion = rateLimitOverridesVersion();

/** The limiters for the budgets in force; rebuilt after a pod setting change. */
function currentLimiters(): ReturnType<typeof buildRateLimiters> {
  const version = rateLimitOverridesVersion();
  if (version !== limitersVersion) {
    limiters = buildRateLimiters();
    limitersVersion = version;
  }
  return limiters;
}

/**
 * Keep the edge on the pod owner's budgets (`pod_settings.settings.rateLimits`):
 * read them now and every `intervalMs`. A failed read keeps the values in
 * force. Started at boot (index.ts); `/api/pod-rate-limits` also applies a
 * change at once, so this only catches a change made some other way.
 */
export function watchPodRateLimits(
  read: () => Promise<unknown>,
  intervalMs = 30_000
): () => void {
  const refresh = () =>
    read()
      .then((raw) => {
        setRateLimitOverrides(parseRateLimitOverrides(raw));
      })
      .catch(() => {});
  void refresh();
  const timer = setInterval(refresh, intervalMs);
  timer.unref?.();
  return () => clearInterval(timer);
}

/** Read-only MCP tool names (built once); a failed listing counts writes. */
function mcpReadOnlyTools(): ReadonlySet<string> {
  try {
    return mcpReadOnlyToolNames();
  } catch {
    return new Set<string>();
  }
}

/**
 * What this `crud` request spends: a read by method and path
 * (`isCrudReadPath`), or, for a POST to the MCP door, what its JSON-RPC body
 * does (`classifyMcpBody`: a read, a model call, a write). The body is read
 * through Hono's cache, which the MCP handler reads again (`c.req.json()`). A
 * body over `MCP_READ_BODY_MAX`, of no declared length, or not JSON is
 * counted as a write, unread.
 */
async function crudRequestKind(c: Context): Promise<McpBodyKind> {
  if (isCrudReadPath(c.req.path, c.req.method)) return "read";
  if (c.req.method !== "POST" || !isMcpPath(c.req.path)) return "write";
  const length = Number(c.req.header("content-length"));
  if (!Number.isInteger(length) || length <= 0 || length > MCP_READ_BODY_MAX) {
    return "write";
  }
  const body = await c.req.json().catch(() => undefined);
  if (body === undefined) return "write";
  return classifyMcpBody(body, mcpReadOnlyTools());
}

/**
 * Multi-class pod-edge rate limiting.
 *
 * Classifies by path, keys by Bearer hash, Kratos session hash or IP, and applies
 * per-class windows/limits. Health/metrics are skipped (unlimited).
 */
export const rateLimitMiddleware: MiddlewareHandler = async (c, next) => {
  const cls = classifyRateLimitPath(c.req.path, c.req.method);
  const {
    importRateLimiter,
    aiInteractiveRateLimiter,
    aiAgentTurnRateLimiter,
    crudIpCeilingLimiter,
    crudRateLimiter,
    crudReadRateLimiter,
    calendarFeedRateLimiter,
    calendarFeedIpRateLimiter,
    publicReadIpRateLimiter,
    publicSubmitIpRateLimiter,
    publicSubmitShareRateLimiter,
    deviceAuthRateLimiter,
    keyStateRateLimiter,
    oauthPublicRateLimiter,
    oauthTokenIpCeilingLimiter,
    oauthTokenRateLimiter,
  } = currentLimiters();
  switch (cls) {
    case "free":
      return next();
    case "import":
      return importRateLimiter(c, next);
    case "ai_agent_turn":
      return aiAgentTurnRateLimiter(c, next);
    case "ai_interactive":
      return aiInteractiveRateLimiter(c, next);
    case "calendar_feed":
      // IP ceiling FIRST (bounded key space, bounds an anonymous caller), then
      // the per-token bucket (so one NAT's devices do not share a budget).
      return calendarFeedIpRateLimiter(c, async () => {
        // The inner limiter's 429 is a Response, and `next` must resolve to
        // void — so assign it onto the context rather than returning it, or a
        // per-token 429 is silently swallowed and the request proceeds.
        const limited = await calendarFeedRateLimiter(c, next);
        if (limited instanceof Response) c.res = limited;
      });
    case "public_read":
      // IP only. No per-share read cap, on purpose (a viral page must not 429).
      return publicReadIpRateLimiter(c, next);
    case "public_submit":
      // IP ceiling FIRST (a caller varying the token still spends one budget),
      // then the per-share bucket. Same nested-429 handling as the calendar feed.
      return publicSubmitIpRateLimiter(c, async () => {
        const limited = await publicSubmitShareRateLimiter(c, next);
        if (limited instanceof Response) c.res = limited;
      });
    case "device_auth":
      return deviceAuthRateLimiter(c, next);
    case "key_state":
      return keyStateRateLimiter(c, next);
    case "oauth_public":
      return oauthPublicRateLimiter(c, next);
    case "oauth_token":
      // Address ceiling FIRST (where it exists), then the grant's own bucket
      // — same nested-429 handling as the calendar feed.
      return oauthTokenIpCeilingLimiter(c, async () => {
        const limited = await oauthTokenRateLimiter(c, next);
        if (limited instanceof Response) c.res = limited;
      });
    case "crud":
    default:
      // Address ceiling FIRST, then the caller's own bucket — the read one,
      // the AI one (a `synap_ask` that answers) or the write one — same
      // nested-429 handling as the calendar feed.
      return crudIpCeilingLimiter(c, async () => {
        const kind = await crudRequestKind(c);
        if (kind === "ai") {
          c.set(RATE_LIMIT_HINT as never, ASK_AI_BUDGET_HINT as never);
        }
        const limiter =
          kind === "read"
            ? crudReadRateLimiter
            : kind === "ai"
              ? aiInteractiveRateLimiter
              : crudRateLimiter;
        const limited = await limiter(c, next);
        if (limited instanceof Response) c.res = limited;
      });
  }
};

/**
 * AI Endpoint Rate Limiting Middleware
 *
 * V1.0 Security Hardening: Stricter limits for AI endpoints
 *
 * Limits: 20 requests per 5 minutes per user (more restrictive)
 * Applied to endpoints that call AI services (chat, capture, etc.)
 *
 * Why stricter?
 * - AI API calls are expensive (cost per request)
 * - AI API calls are slow (can cause DoS if too many concurrent)
 * - Prevents abuse and cost explosion
 */
export const aiRateLimitMiddleware = rateLimiter({
  windowMs: 5 * 60 * 1000, // 5 minutes (shorter window)
  limit: 20, // Max 20 requests per window (stricter limit)
  standardHeaders: "draft-7",
  keyGenerator: (c) => {
    // Bypass for test user (development only)
    if (
      process.env.NODE_ENV === "development" &&
      c.req.header("x-test-user-id")
    ) {
      return "test-bypass-" + Math.random(); // Unique key every time
    }

    // Bypass for local callers (Inngest, internal calls)
    const ip = clientIp(c);
    if (isLocalCaller(c, ip)) {
      return "localhost-bypass-" + Math.random();
    }

    // Try to use user ID from context if available (better than IP)
    // Fall back to IP if no user context
    const userId = (c as { userId?: string }).userId;
    if (userId) {
      return `user:${userId}`;
    }
    return ip;
  },
  handler: (c) => {
    return c.json(
      {
        error: "Too many AI requests",
        message:
          "AI endpoint rate limit exceeded. Please wait before making more requests.",
        retryAfter: "5 minutes",
        limit: 20,
        window: "5 minutes",
        class: "ai_trpc",
      },
      429
    );
  },
});

/**
 * Federation Handshake Rate Limiting Middleware
 *
 * The unauthenticated federation doors (`/api/federation/bootstrap`, the
 * application-connection requests) — stricter than the global limit.
 * 20 attempts per 15 minutes per IP prevents brute-forcing them.
 */
export const handshakeRateLimitMiddleware = rateLimiter({
  windowMs: 15 * 60 * 1000,
  limit: 20,
  standardHeaders: "draft-7",
  keyGenerator: (c) => {
    const ip =
      c.req.header("x-forwarded-for")?.split(",")[0]?.trim() ||
      c.req.header("x-real-ip") ||
      "unknown";
    if (process.env.NODE_ENV === "development") return "handshake-dev-bypass";
    return `handshake:${ip}`;
  },
  handler: (c) => {
    return c.json(
      {
        error: "Too many authentication attempts",
        message: "Rate limit exceeded. Please try again in 15 minutes.",
        retryAfter: "15 minutes",
        class: "handshake",
      },
      429
    );
  },
});

/**
 * A pending application connection is polled by the browser holding its
 * opaque continuation. Status itself cannot mint a session or mutate trust,
 * so it needs a separate budget that covers the documented 30-poll recovery
 * window without weakening the strict handoff/complete protections.
 */
export const applicationConnectionStatusRateLimitMiddleware = rateLimiter({
  windowMs: 15 * 60 * 1000,
  limit: 60,
  standardHeaders: "draft-7",
  keyGenerator: (c) => {
    const ip =
      c.req.header("x-forwarded-for")?.split(",")[0]?.trim() ||
      c.req.header("x-real-ip") ||
      "unknown";
    if (process.env.NODE_ENV === "development") {
      return "application-connection-status-dev-bypass";
    }
    return `application-connection-status:${ip}`;
  },
  handler: (c) =>
    c.json(
      {
        error: "Too many connection status checks",
        message: "Please wait before checking this connection again.",
        retryAfter: "15 minutes",
        class: "application_connection_status",
      },
      429
    ),
});

const MB = 1024 * 1024;

/**
 * The doors whose body may be larger than `DEFAULT_BODY_LIMIT_MB`, and by how
 * much. Exact routes, at both Hub mounts (apps/api/src/index.ts): a substring
 * or suffix match would widen any path that merely contains one (the auth
 * proxies, `/.ory/kratos/public/*`, `/self-service/*`). A door listed here
 * may still enforce a tighter ceiling of its own.
 */
const LARGER_BODY_LIMITS_MB: ReadonlyArray<readonly [RegExp, number]> = [
  // The corpus import: its schema budgets 48MB of text
  // (`AnalyzeLargeImportSchema`, routers/import.ts).
  [/^\/api\/(?:hub|hub-protocol)\/import\/enqueue-corpus\/?$/, 48],
  // An entity and its source file in one body, and a source file alone
  // (`SOURCE_BLOB_MAX_BYTES`).
  [/^\/api\/(?:hub|hub-protocol)\/import\/store-unit\/?$/, 32],
  [/^\/api\/(?:hub|hub-protocol)\/entities\/[^/]+\/source-file\/?$/, 32],
  // Dictation, and its Hub twin for an app's key: 25MB of audio
  // (`SPEECH_CLIP_MAX_BYTES`), its own named refusal at 26MB; this 32MB is the
  // envelope's wider allowance, kept as it is.
  [/^\/api\/media\/transcribe$/, 32],
  [/^\/api\/(?:hub|hub-protocol)\/media\/transcribe\/?$/, 32],
  // An email with its files (`MAX_MAILGUN_INBOUND_BODY`).
  [/^\/api\/webhooks\/mailgun\/[^/]+\/?$/, 40],
  // A peer's batch of events (routers/sync.ts; this is its only bound).
  [/^\/api\/sync\//, 20],
  // A GitHub delivery forwarded by the CP: GitHub's 25MB, the door's own
  // refusal at 26MB, read only after its token is checked
  // (`MAX_BODY_BYTES`, routers/code-host-events.ts).
  [/^\/api\/code-host\/events\/?$/, 26],
  // A lab pod's bundle preview (`RENDERER_BUNDLE_MAX_PACK_BYTES`).
  [/^\/api\/(?:hub|hub-protocol)\/renderer-bundles\/lab-preview\/?$/, 256],
];

/**
 * The doors that only ever receive a small body, with a ceiling of their own
 * below `DEFAULT_BODY_LIMIT_MB`. Same exact-route rule and same two Hub mounts.
 */
const TIGHTER_BODY_LIMITS_MB: ReadonlyArray<readonly [RegExp, number]> = [
  // Messaging: a message is at most 50k characters of text, a 2k subject, 8
  // attachment links and a few header ids (`MessagingInboundRequestSchema`,
  // routers/hub-protocol/rest/messaging.ts), a few hundred KB of JSON at the
  // worst; attachment bytes never travel in the body (fetched later by a job).
  [/^\/api\/(?:hub|hub-protocol)\/messaging\//, 1],
];

const DEFAULT_BODY_LIMIT_MB = 10;

function bodyLimitMb(path: string): number {
  return (
    LARGER_BODY_LIMITS_MB.find(([route]) => route.test(path))?.[1] ??
    TIGHTER_BODY_LIMITS_MB.find(([route]) => route.test(path))?.[1] ??
    DEFAULT_BODY_LIMIT_MB
  );
}

/**
 * `source`, byte for byte, until more than `maxBytes` of it arrived: then the
 * read fails with `tooLarge()`. Nothing is kept, and nothing is read before
 * its consumer asks. The source is not cancelled there: that closes the
 * connection the refusal still has to travel on.
 */
function limitedBody(
  source: ReadableStream<Uint8Array>,
  maxBytes: number,
  tooLarge: () => Error
) {
  const reader = source.getReader();
  let received = 0;
  let state: "unread" | "read" | "exceeded" = "unread";
  const stream = new ReadableStream<Uint8Array>(
    {
      async pull(controller) {
        state = "read";
        const { done, value } = await reader.read();
        if (done) return controller.close();
        received += value.byteLength;
        if (received > maxBytes) {
          state = "exceeded";
          return controller.error(tooLarge());
        }
        controller.enqueue(value);
      },
      cancel: (reason) => reader.cancel(reason),
    },
    { highWaterMark: 0 }
  );
  return {
    stream,
    exceeded: () => state === "exceeded",
    /**
     * Once answered: read off and drop what no one will read. Left in place it
     * holds the connection paused, and the server then closes it under the
     * caller's next request. The server bounds this (`drainIncoming`,
     * @hono/node-server: 64MB or 500ms, then it closes the connection).
     */
    async discardRest() {
      if (state === "read") return;
      try {
        while (!(await reader.read()).done);
      } catch {
        // The caller hung up: nothing is left to read.
      }
    },
  };
}

/**
 * Request Size Limit Middleware: a body is limited by the bytes that arrive.
 *
 * A declared length is judged before anything is read; the HTTP parser then
 * delivers exactly that many bytes. A body that declares none (chunked) is
 * counted as its reader reads it (`limitedBody`): past the limit the read
 * fails, and the answer is the same 413, whatever the handler made of the
 * failed read (many catch it as malformed JSON and answer 400).
 */
export const requestSizeLimit: MiddlewareHandler = async (c, next) => {
  const maxMb = bodyLimitMb(c.req.path);
  const refusal = {
    error: "Payload too large",
    message: `Request body must be less than ${maxMb}MB`,
  };

  const declared = c.req.header("content-length");
  if (declared) {
    const size = parseInt(declared, 10);
    if (size > maxMb * MB) {
      return c.json(
        { ...refusal, received: `${(size / MB).toFixed(2)}MB` },
        413
      );
    }
    if (!c.req.header("transfer-encoding")) return next();
  }

  const { method } = c.req;
  if (method === "GET" || method === "HEAD" || !c.req.raw.body) return next();

  const body = limitedBody(
    c.req.raw.body,
    maxMb * MB,
    // Uncaught, it is already the right answer (`app.onError`), not a fault.
    () =>
      new HTTPException(413, { res: Response.json(refusal, { status: 413 }) })
  );
  c.req.raw = new Request(c.req.raw, {
    body: body.stream,
    duplex: "half",
  } as RequestInit);

  await next();
  void body.discardRest();
  if (!body.exceeded()) return;

  // On /trpc the adapter answered the failed read: `trpcEnvelope` must put
  // this refusal in tRPC's shape, as it does one sent before the adapter ran.
  unmarkTrpcAnswer(c);
  // The headers that described the answer this one replaces.
  for (const name of ["content-length", "content-encoding", "etag"]) {
    c.header(name, undefined);
  }
  c.res = c.json(refusal, 413);
};

/**
 * Security Headers Middleware
 *
 * Adds security headers to prevent common attacks
 */
export const securityHeadersMiddleware: MiddlewareHandler = async (c, next) => {
  await next();

  // Prevent clickjacking
  c.header("X-Frame-Options", "DENY");

  // Prevent MIME type sniffing
  c.header("X-Content-Type-Options", "nosniff");

  // Referrer policy
  c.header("Referrer-Policy", "strict-origin-when-cross-origin");

  // Content Security Policy (adjust for your needs)
  c.header(
    "Content-Security-Policy",
    "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: https:; font-src 'self' data:; connect-src 'self' https://api.anthropic.com https://api.openai.com;"
  );

  // HSTS (only in production)
  if (process.env.NODE_ENV === "production") {
    c.header(
      "Strict-Transport-Security",
      "max-age=31536000; includeSubDomains"
    );
  }

  // Permissions Policy (restrict features)
  c.header("Permissions-Policy", "geolocation=(), microphone=(), camera=()");
};

/**
 * CORS Configuration (already in server, but here for reference)
 */
/**
 * Get allowed CORS origins from environment variable
 *
 * Format: ALLOWED_ORIGINS=https://app1.example.com,https://app2.example.com,http://localhost:3000
 *
 * For production: Set ALLOWED_ORIGINS with all frontend domains that should access this backend
 * For development: Falls back to common localhost ports if not set
 *
 * @returns Array of allowed origin URLs
 */
export const getCorsOrigins = (): string[] => {
  const envOrigins = process.env.ALLOWED_ORIGINS
    ? process.env.ALLOWED_ORIGINS.split(",")
        .map((o) => o.trim())
        .filter(Boolean)
    : [];

  // Merge with dynamically configured origins (stored in DB, cached in memory)
  const dynamicOrigins = getDynamicCorsOrigins();
  const merged = [...new Set([...envOrigins, ...dynamicOrigins])];

  if (merged.length > 0) {
    return merged;
  }

  // Development fallback: common localhost ports
  if (process.env.NODE_ENV === "development") {
    return [
      "http://localhost:5173",
      "http://localhost:5174",
      "http://localhost:3000",
      "http://localhost:3030",
      "http://localhost:3001",
    ];
  }

  // Production with no origins configured — reject all
  console.warn(
    "⚠️  ALLOWED_ORIGINS not set in production. CORS will reject all origins."
  );
  return [];
};
