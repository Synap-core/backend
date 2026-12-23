/**
 * Pod-edge rate-limit classification + keying (pure helpers).
 *
 * Kept free of Hono middleware / @synap/api so unit tests and the edge
 * middleware can share the same logic without a heavy import graph.
 */
import { createHash } from "node:crypto";
// Zero-import subpath (never the heavy `@synap/api` root): the ONE public-door
// predicate, shared with hub auth, idempotency and the edge CORS.
import {
  isPublicDoorPath,
  publicDoorTokenSegment,
} from "@synap/api/public-doors";
// Zero-import subpath too: how a `synap_call_tool` call names the tool it runs.
import { effectiveToolCall } from "@synap/api/mcp-call-tool";

/**
 * Request classes for the pod-edge rate limiter.
 *
 * - free: health/metrics probes (skipped)
 * - import: bulk import surfaces
 * - ai_agent_turn: Discord/channel agent turns (higher AI budget)
 * - ai_interactive: external/OpenAI-compat chat, and the Hub stored-file
 *   transcription door (`POST /api/hub/files/:entityId/transcribe`, one paid
 *   speech-to-text call per request)
 * - calendar_feed: unauth ICS polls (not crud — calendar clients poll)
 * - public_read: credentialless public-door reads (`/api/hub/public/*` GET)
 * - public_submit: credentialless public-door writes (`/api/hub/public/*` POST)
 * - device_auth: the unauthenticated device-flow START (`POST /setup/device`),
 *   IP-keyed — a terminal has no credential yet (MACHINE-IDENTITY-PLAN W2)
 * - key_state: `GET /auth/key-state`, auth-SKIPPED (it answers a key that does
 *   not authenticate), so IP-keyed — a random Bearer per request must not buy
 *   a fresh `crud` budget
 * - oauth_public: the pod authorization server's unauthenticated doors
 *   `/register` and `/authorize`, IP-keyed — open DCR and the CIMD fetch
 *   `/authorize` may trigger are a write and an outbound request any stranger
 *   can cause (spec 17 T11). On a pod whose visitors share one address,
 *   `/authorize` is keyed per client_id instead (`buildOAuthPublicKey`)
 * - oauth_token: the AS's `/token`, keyed per (client_id, code or refresh
 *   token), under a per-IP ceiling only when addresses tell callers apart:
 *   every pod app's refresh must not share a budget a stranger can drain
 * - crud: everything else
 * - crud_read: a `crud` request that only reads (`isCrudReadPath` /
 *   `classifyMcpBody`), on its own bucket so a busy reader never spends the
 *   write budget. Never returned by `classifyRateLimitPath`: the edge decides
 *   it inside the `crud` branch (security.ts), since an MCP read is in the body.
 *   An MCP `synap_ask` that answers runs a model, so it spends `ai_interactive`
 */
export type RateLimitClass =
  | "free"
  | "import"
  | "ai_agent_turn"
  | "ai_interactive"
  | "calendar_feed"
  | "public_read"
  | "public_submit"
  | "device_auth"
  | "key_state"
  | "oauth_public"
  | "oauth_token"
  | "crud"
  | "crud_read";

function parsePositiveInt(value: string | undefined, fallback: number): number {
  if (value == null || value === "") return fallback;
  const n = Number.parseInt(value, 10);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

/**
 * Every budget variable the code reads, in one list: the env names, the keys
 * of the pod's own setting (`pod_settings.settings.rateLimits`, set through
 * `/api/pod-rate-limits`) and what the deploy config must pass
 * (rate-limit-deploy-wiring.test.ts).
 */
export const RATE_LIMIT_BUDGET_KEYS = [
  "RATE_LIMIT_CRUD_WINDOW_MS",
  "RATE_LIMIT_IMPORT_WINDOW_MS",
  "RATE_LIMIT_AI_WINDOW_MS",
  "RATE_LIMIT_AGENT_TURN_WINDOW_MS",
  "RATE_LIMIT_CALENDAR_FEED_WINDOW_MS",
  "RATE_LIMIT_CRUD_SESSION_MAX",
  "RATE_LIMIT_CRUD_READ_WINDOW_MS",
  "RATE_LIMIT_IMPORT_MAX",
  "RATE_LIMIT_AI_MAX",
  "RATE_LIMIT_AGENT_TURN_MAX",
  "RATE_LIMIT_CRUD_MAX",
  "RATE_LIMIT_CRUD_IP_CEILING",
  "RATE_LIMIT_CRUD_READ_MAX",
  "RATE_LIMIT_CRUD_READ_SESSION_MAX",
  "RATE_LIMIT_CALENDAR_FEED_MAX",
  "RATE_LIMIT_CALENDAR_FEED_IP_MAX",
  "RATE_LIMIT_PUBLIC_READ_WINDOW_MS",
  "RATE_LIMIT_PUBLIC_SUBMIT_IP_WINDOW_MS",
  "RATE_LIMIT_PUBLIC_SUBMIT_SHARE_WINDOW_MS",
  "RATE_LIMIT_PUBLIC_READ_IP_MAX",
  "RATE_LIMIT_PUBLIC_SUBMIT_IP_MAX",
  "RATE_LIMIT_PUBLIC_SUBMIT_SHARE_MAX",
  "RATE_LIMIT_DEVICE_AUTH_WINDOW_MS",
  "RATE_LIMIT_DEVICE_AUTH_MAX",
  "RATE_LIMIT_KEY_STATE_WINDOW_MS",
  "RATE_LIMIT_KEY_STATE_MAX",
  "RATE_LIMIT_OAUTH_PUBLIC_WINDOW_MS",
  "RATE_LIMIT_OAUTH_PUBLIC_MAX",
  "RATE_LIMIT_OAUTH_TOKEN_WINDOW_MS",
  "RATE_LIMIT_OAUTH_TOKEN_MAX",
  "RATE_LIMIT_OAUTH_TOKEN_IP_CEILING",
] as const;

export type RateLimitBudgetKey = (typeof RATE_LIMIT_BUDGET_KEYS)[number];

const BUDGET_KEY_SET: ReadonlySet<string> = new Set(RATE_LIMIT_BUDGET_KEYS);

/** Largest value a pod setting may hold (a 24 h window is 86 400 000 ms). */
export const RATE_LIMIT_SETTING_MAX = 1_000_000_000;

export type RateLimitOverrides = Partial<Record<RateLimitBudgetKey, number>>;

/**
 * The pod owner's values, from `pod_settings.settings.rateLimits.values`:
 * known keys with a positive integer up to `RATE_LIMIT_SETTING_MAX`; anything
 * else is dropped, so a bad stored value falls back to the env, never to 0.
 */
export function parseRateLimitOverrides(raw: unknown): RateLimitOverrides {
  const out: RateLimitOverrides = {};
  if (raw === null || typeof raw !== "object") return out;
  for (const [key, value] of Object.entries(raw)) {
    if (
      BUDGET_KEY_SET.has(key) &&
      Number.isInteger(value) &&
      (value as number) > 0 &&
      (value as number) <= RATE_LIMIT_SETTING_MAX
    ) {
      out[key as RateLimitBudgetKey] = value as number;
    }
  }
  return out;
}

let podOverrides: RateLimitOverrides = {};
let overridesVersion = 0;

/**
 * Apply the pod owner's values over the env. Bumps the version the edge
 * rebuilds its limiters on (security.ts) only when a value changed.
 */
export function setRateLimitOverrides(next: RateLimitOverrides): boolean {
  const clean = parseRateLimitOverrides(next);
  const same =
    Object.keys(clean).length === Object.keys(podOverrides).length &&
    RATE_LIMIT_BUDGET_KEYS.every((k) => clean[k] === podOverrides[k]);
  if (same) return false;
  podOverrides = clean;
  overridesVersion += 1;
  return true;
}

/** Changes each time `setRateLimitOverrides` changes a value. */
export function rateLimitOverridesVersion(): number {
  return overridesVersion;
}

/** Records each budget's default while `describeRateLimitBudgets` runs. */
let defaultsSeen: Map<RateLimitBudgetKey, number> | null = null;

/** A budget: the pod's setting, else the env, else `fallback`. */
function budget(key: RateLimitBudgetKey, fallback: number): number {
  defaultsSeen?.set(key, fallback);
  const pod = podOverrides[key];
  return pod ?? parsePositiveInt(process.env[key], fallback);
}

export interface RateLimitBudgetView {
  key: RateLimitBudgetKey;
  /** In force now. */
  value: number;
  /** Where `value` comes from. */
  source: "pod" | "env" | "default";
  /** What applies with neither a pod setting nor an env value. */
  defaultValue: number;
  /** The deployment's env value, when it sets a valid one. */
  envValue: number | null;
}

/**
 * Every budget with its value, source and default, as the getters below
 * compute them. A default that derives from another budget (the address
 * ceiling is five person budgets) is the one derived from the value in force.
 */
export function describeRateLimitBudgets(): RateLimitBudgetView[] {
  const seen = new Map<RateLimitBudgetKey, number>();
  defaultsSeen = seen;
  try {
    getRateLimitClassConfig();
    getCalendarFeedIpCeiling();
    getPublicDoorRateConfig();
    getDeviceAuthRateConfig();
    getKeyStateRateConfig();
    getOAuthPublicRateConfig();
    getOAuthTokenRateConfig();
  } finally {
    defaultsSeen = null;
  }
  return RATE_LIMIT_BUDGET_KEYS.map((key) => {
    const defaultValue = seen.get(key) ?? 0;
    const env = parsePositiveInt(process.env[key], 0);
    const envValue = env > 0 ? env : null;
    const pod = podOverrides[key];
    return {
      key,
      value: pod ?? envValue ?? defaultValue,
      source: pod !== undefined ? "pod" : envValue !== null ? "env" : "default",
      defaultValue,
      envValue,
    };
  });
}

function formatRetryAfter(windowMs: number): string {
  const seconds = Math.ceil(windowMs / 1000);
  if (seconds < 60) return `${seconds} seconds`;
  const minutes = Math.ceil(seconds / 60);
  return minutes === 1 ? "1 minute" : `${minutes} minutes`;
}

/** Tunable class budgets (env overrides; call at use-site for fresh reads). */
export function getRateLimitClassConfig(): Record<
  // Public-door classes carry their own nested budgets (getPublicDoorRateConfig).
  Exclude<
    RateLimitClass,
    | "free"
    | "public_read"
    | "public_submit"
    | "device_auth"
    | "key_state"
    | "oauth_public"
    | "oauth_token"
  >,
  {
    max: number;
    windowMs: number;
    retryAfter: string;
    sessionMax?: number;
    ipCeiling?: number;
  }
> {
  const crudWindow = budget("RATE_LIMIT_CRUD_WINDOW_MS", 15 * 60 * 1000);
  const importWindow = budget("RATE_LIMIT_IMPORT_WINDOW_MS", 15 * 60 * 1000);
  const aiWindow = budget("RATE_LIMIT_AI_WINDOW_MS", 5 * 60 * 1000);
  const agentWindow = budget("RATE_LIMIT_AGENT_TURN_WINDOW_MS", aiWindow);
  const calendarFeedWindow = budget(
    "RATE_LIMIT_CALENDAR_FEED_WINDOW_MS",
    5 * 60 * 1000
  );

  // One signed-in person's budget (`crud:session:*`). The console spends ~2
  // gate calls per page and prefetch plus its own queries and polling —
  // roughly 60–150 requests a minute for an active operator — so the anonymous
  // per-IP budget would lock a single person out.
  const crudSessionMax = budget("RATE_LIMIT_CRUD_SESSION_MAX", 3000);

  const crudReadWindow = budget("RATE_LIMIT_CRUD_READ_WINDOW_MS", crudWindow);

  return {
    import: {
      max: budget("RATE_LIMIT_IMPORT_MAX", 200),
      windowMs: importWindow,
      retryAfter: formatRetryAfter(importWindow),
    },
    ai_interactive: {
      max: budget("RATE_LIMIT_AI_MAX", 60),
      windowMs: aiWindow,
      retryAfter: formatRetryAfter(aiWindow),
    },
    ai_agent_turn: {
      max: budget("RATE_LIMIT_AGENT_TURN_MAX", 120),
      windowMs: agentWindow,
      retryAfter: formatRetryAfter(agentWindow),
    },
    crud: {
      max: budget("RATE_LIMIT_CRUD_MAX", 500),
      sessionMax: crudSessionMax,
      // Every `crud` request from one client address, whatever bucket it
      // spends from (`crud:ipall:*`, see `buildCrudIpCeilingKey`). Five busy
      // people behind one address fit; a caller inventing a session or Bearer
      // per request does not get past it.
      ipCeiling: budget("RATE_LIMIT_CRUD_IP_CEILING", 5 * crudSessionMax),
      windowMs: crudWindow,
      retryAfter: formatRetryAfter(crudWindow),
    },
    // Reads spend their own bucket: several agents sharing one key mostly
    // read (get_session, get_entities…), and 500 shared with writes 429'd
    // four of them at once (2026-10-27). Writes keep `crud.max`, so a runaway
    // writer still stops there. The address ceiling counts both.
    crud_read: {
      max: budget("RATE_LIMIT_CRUD_READ_MAX", 3000),
      sessionMax: budget("RATE_LIMIT_CRUD_READ_SESSION_MAX", crudSessionMax),
      windowMs: crudReadWindow,
      retryAfter: formatRetryAfter(crudReadWindow),
    },
    calendar_feed: {
      max: budget("RATE_LIMIT_CALENDAR_FEED_MAX", 120),
      windowMs: calendarFeedWindow,
      retryAfter: formatRetryAfter(calendarFeedWindow),
    },
  };
}

/** The pod's MCP door (`app.route("/mcp", …)`): its reads arrive as POST. */
export function isMcpPath(path: string): boolean {
  const p = path.split(/[?#]/, 1)[0] || "/";
  return p === "/mcp" || p === "/mcp/";
}

/** The Hub's retrieval doors: a POST that only reads (no model call). */
const HUB_RETRIEVAL_POST =
  /^\/api\/hub(?:-protocol)?\/knowledge\/(?:search|ask)\/?$/;

/**
 * A `crud` request that reads by its method and path alone: GET, HEAD or
 * OPTIONS on the Hub (`/api/hub/*`, `/api/hub-protocol/*`) or the MCP door,
 * and a POST to the Hub's retrieval doors (`/knowledge/search`, its alias
 * `/knowledge/ask`). Other GETs (the console's tRPC queries) stay in `crud`:
 * a signed-in person already has the larger session budget there.
 */
export function isCrudReadPath(path: string, method: string): boolean {
  const m = method.toUpperCase();
  const p = path.split(/[?#]/, 1)[0] || "/";
  if (m === "POST") return HUB_RETRIEVAL_POST.test(p);
  if (m !== "GET" && m !== "HEAD" && m !== "OPTIONS") return false;
  return (
    p.startsWith("/api/hub/") ||
    p.startsWith("/api/hub-protocol/") ||
    isMcpPath(p)
  );
}

/** JSON-RPC methods of the MCP door that change nothing. */
const MCP_READ_METHODS: ReadonlySet<string> = new Set([
  "initialize",
  "ping",
  "tools/list",
  "resources/list",
  "resources/templates/list",
  "resources/read",
  "prompts/list",
  "prompts/get",
  "completion/complete",
]);

/**
 * The MCP recall tool. Its answer is synthesized by a model, so a call spends
 * the AI budget; with `detail: "sources"` (or `compare`) no model runs and it
 * is a read. Its description tells agents so (tools/index.ts).
 */
export const MCP_ASK_TOOL = "synap_ask";

export type McpBodyKind = "read" | "ai" | "write";

function mcpMessageKind(
  m: unknown,
  readOnlyTools: ReadonlySet<string>
): McpBodyKind {
  if (m === null || typeof m !== "object") return "write";
  const method = (m as { method?: unknown }).method;
  if (typeof method !== "string") return "write";
  if (method.startsWith("notifications/")) return "read";
  if (MCP_READ_METHODS.has(method)) return "read";
  if (method !== "tools/call") return "write";
  const params = (m as { params?: { name?: unknown; arguments?: unknown } })
    .params;
  // A `synap_call_tool` call spends what the tool it runs spends: a dispatched
  // read is a read, a dispatched `synap_ask` with an answer is `ai`, never a
  // way around the AI budget.
  const { name, args } = effectiveToolCall(params?.name, params?.arguments);
  if (typeof name !== "string") return "write";
  if (name === MCP_ASK_TOOL) {
    return args.detail === "sources" || args.compare === true ? "read" : "ai";
  }
  return readOnlyTools.has(name) ? "read" : "write";
}

/**
 * What this MCP JSON-RPC body spends. A `tools/call` reads when its tool is in
 * `readOnlyTools` (the tools that declare `readOnlyHint`), except `synap_ask`
 * with an answer, which runs a model (`ai`); the listed protocol methods and
 * notifications read. A batch is a write if any message writes, else `ai` if
 * any runs a model, else a read. Anything else, or a body that is not
 * JSON-RPC, is a write.
 */
export function classifyMcpBody(
  body: unknown,
  readOnlyTools: ReadonlySet<string>
): McpBodyKind {
  const messages = Array.isArray(body) ? body : [body];
  if (messages.length === 0) return "write";
  const kinds = messages.map((m) => mcpMessageKind(m, readOnlyTools));
  if (kinds.includes("write")) return "write";
  return kinds.includes("ai") ? "ai" : "read";
}

/** Does this MCP JSON-RPC body only read (`classifyMcpBody`)? */
export function isMcpReadBody(
  body: unknown,
  readOnlyTools: ReadonlySet<string>
): boolean {
  return classifyMcpBody(body, readOnlyTools) === "read";
}

/**
 * Largest MCP body the edge reads to tell a read from a write. A tool call is
 * a few KB; a bigger or undeclared body is counted as a write, unread.
 */
export const MCP_READ_BODY_MAX = 256 * 1024;

/** The unauthenticated OAuth doors budgeted per IP (`oauth_public`). */
export const OAUTH_PUBLIC_PATHS: ReadonlySet<string> = new Set([
  "/register",
  "/authorize",
]);

/** The AS token endpoint, budgeted per grant (`oauth_token`). */
export const OAUTH_TOKEN_PATH = "/token";

/**
 * Classify a request path into a rate-limit class.
 * Pure function — unit-tested; no env/side effects.
 *
 * `method` only matters for the public-door namespace (a read and a submit are
 * budgeted apart); every other class is path-only, as before.
 */
export function classifyRateLimitPath(
  path: string,
  method: string = "GET"
): RateLimitClass {
  // Hono's c.req.path is pathname-only; still strip query/hash defensively.
  const p = path.split(/[?#]/, 1)[0] || "/";

  // Credentialless public doors — the ONE predicate (public-doors.ts). Checked
  // first so no later rule can pull a public path into a Bearer-keyed class.
  if (isPublicDoorPath(p)) {
    const m = method.toUpperCase();
    return m === "GET" || m === "HEAD" || m === "OPTIONS"
      ? "public_read"
      : "public_submit";
  }

  // Device door START — unauthenticated, so its budget is per IP (RFC 8628
  // §5.1). Only creation: polling `/setup/device/token` is paced by the
  // protocol (`interval`/`slow_down`) and gated by the device code.
  if (p === "/api/hub/setup/device" || p === "/api/hub-protocol/setup/device") {
    return "device_auth";
  }

  // The holder's key-state door skips auth (its key may not work — that is
  // the question), so its budget is per IP, never per presented Bearer.
  if (
    p === "/api/hub/auth/key-state" ||
    p === "/api/hub-protocol/auth/key-state"
  ) {
    return "key_state";
  }

  // The pod AS's public doors, mounted at the ROOT (RFC 8414 puts the issuer
  // there). `/revoke` stays in `crud`: it changes nothing a stranger can
  // reach (possession of the token is the authority) and starts no fetch.
  if (OAUTH_PUBLIC_PATHS.has(p)) {
    return "oauth_public";
  }
  if (p === OAUTH_TOKEN_PATH) {
    return "oauth_token";
  }

  // free — probes that must never burn budget
  if (
    p === "/health" ||
    p === "/metrics" ||
    p === "/api/hub/health" ||
    p === "/api/hub-protocol/health"
  ) {
    return "free";
  }

  // import — Hub REST bulk import, and the observations ingest door.
  //
  // `observations.append` takes a BATCH per call, so the default `crud` budget
  // (500 calls / 15 min) multiplies by the batch size into a very large number
  // of appended rows on an append-only hypertable. It is a bulk-ingest door in
  // everything but name, so it belongs in the bulk-ingest budget rather than
  // alongside single-row CRUD.
  if (
    p === "/api/hub/import" ||
    p.startsWith("/api/hub/import/") ||
    p === "/api/hub-protocol/import" ||
    p.startsWith("/api/hub-protocol/import/") ||
    p.startsWith("/api/hub/trpc/observations")
  ) {
    return "import";
  }

  // agent-turn — higher AI budget (120/5m default)
  if (
    p === "/api/hub/discord/agent-turn" ||
    p === "/api/hub-protocol/discord/agent-turn"
  ) {
    return "ai_agent_turn";
  }

  // ai interactive — external chat + OpenAI-compat
  if (
    p === "/api/external/chat" ||
    p.startsWith("/api/external/chat/") ||
    p === "/v1/chat" ||
    p.startsWith("/v1/chat/")
  ) {
    return "ai_interactive";
  }

  // The Hub's answer door runs a model on every call (retrieve + synthesize,
  // services/knowledge/synthesize.ts): the AI budget, like `synap_ask` with an
  // answer (`classifyMcpBody`). Its retrieval-only siblings are reads.
  if (/^\/api\/hub(?:-protocol)?\/knowledge\/answer\/?$/.test(p)) {
    return "ai_interactive";
  }

  // Hub stored-file transcription — a paid provider call per POST, keyed per
  // Bearer like every class here. Not crud: the crud budget (500/15m) would
  // let one key loop 20 MB transcriptions. Its Kratos sibling
  // (`/api/media/transcribe`) is under the AI limiter too.
  if (/^\/api\/hub(?:-protocol)?\/files\/[^/]+\/transcribe\/?$/.test(p)) {
    return "ai_interactive";
  }

  // Hub dictation: a paid provider call per POST. The GET is a status read and
  // stays crud, or an app's bar would spend the AI budget by opening.
  if (
    method.toUpperCase() === "POST" &&
    /^\/api\/hub(?:-protocol)?\/media\/transcribe\/?$/.test(p)
  ) {
    return "ai_interactive";
  }

  // calendar ICS polls — token in path, no Bearer. Not crud.
  if (/\/api\/hub(?:-protocol)?\/calendar\/feed\/[^/]+\.ics$/.test(p)) {
    return "calendar_feed";
  }

  return "crud";
}

/**
 * The IP ceiling that sits IN FRONT of the per-token calendar bucket.
 *
 * Why a second limiter rather than one key: the token bucket is keyed on a
 * path segment the CALLER chooses, and the pod cannot know whether that token
 * exists until it has hashed it and hit the database. Keyed on the token
 * alone, a fresh random token per request buys a fresh budget every request —
 * unlimited unauthenticated work, and unbounded key growth in the limiter's
 * in-process store. Keyed on IP alone, a household behind one NAT shares one
 * budget, which is the thing the per-token key exists to avoid.
 *
 * So: both. The IP ceiling is deliberately generous — several devices in one
 * home, each polling every 5 minutes, must never see a 429 — while still
 * bounding an anonymous caller to a fixed cost per window.
 */
export function getCalendarFeedIpCeiling(): {
  max: number;
  windowMs: number;
  retryAfter: string;
} {
  const windowMs = budget("RATE_LIMIT_CALENDAR_FEED_WINDOW_MS", 5 * 60 * 1000);
  return {
    max: budget("RATE_LIMIT_CALENDAR_FEED_IP_MAX", 600),
    windowMs,
    retryAfter: formatRetryAfter(windowMs),
  };
}

/**
 * Public-door budgets (Sites W3). Every public bucket is keyed WITHOUT the
 * Authorization header — a caller-chosen random Bearer must never buy a fresh
 * budget (the defect the calendar feed already paid for).
 *
 * - read, per IP: 300 / 5 min. There is deliberately NO per-share read cap: a
 *   page that goes viral must not 429 every reader.
 * - submit, per IP: 10 / 10 min, checked FIRST (bounds a caller who varies the
 *   token), then per share: 200 / hour (bounds what one form can absorb).
 *
 * KNOWN LIMITATION: behind a Cloudflare tunnel every request arrives from the
 * `cloudflared` peer, so "per IP" is one shared bucket for the whole pod.
 * `CF-Connecting-IP` is deliberately NOT trusted here (anyone reaching the
 * public :80 could forge it); fixing it needs Caddy `trusted_proxies` on the
 * pod, which a Caddyfile edit does not reach on existing pods.
 */
export function getPublicDoorRateConfig(): {
  readIp: { max: number; windowMs: number; retryAfter: string };
  submitIp: { max: number; windowMs: number; retryAfter: string };
  submitShare: { max: number; windowMs: number; retryAfter: string };
} {
  const readWindow = budget("RATE_LIMIT_PUBLIC_READ_WINDOW_MS", 5 * 60 * 1000);
  const submitIpWindow = budget(
    "RATE_LIMIT_PUBLIC_SUBMIT_IP_WINDOW_MS",
    10 * 60 * 1000
  );
  const submitShareWindow = budget(
    "RATE_LIMIT_PUBLIC_SUBMIT_SHARE_WINDOW_MS",
    60 * 60 * 1000
  );
  return {
    readIp: {
      max: budget("RATE_LIMIT_PUBLIC_READ_IP_MAX", 300),
      windowMs: readWindow,
      retryAfter: formatRetryAfter(readWindow),
    },
    submitIp: {
      max: budget("RATE_LIMIT_PUBLIC_SUBMIT_IP_MAX", 10),
      windowMs: submitIpWindow,
      retryAfter: formatRetryAfter(submitIpWindow),
    },
    submitShare: {
      max: budget("RATE_LIMIT_PUBLIC_SUBMIT_SHARE_MAX", 200),
      windowMs: submitShareWindow,
      retryAfter: formatRetryAfter(submitShareWindow),
    },
  };
}

/**
 * Device-flow START budget, per IP: 10 requests / 10 min. Keyed WITHOUT the
 * Authorization header (a random Bearer must not buy a fresh budget).
 */
export function getDeviceAuthRateConfig(): {
  max: number;
  windowMs: number;
  retryAfter: string;
} {
  const windowMs = budget("RATE_LIMIT_DEVICE_AUTH_WINDOW_MS", 10 * 60 * 1000);
  return {
    max: budget("RATE_LIMIT_DEVICE_AUTH_MAX", 10),
    windowMs,
    retryAfter: formatRetryAfter(windowMs),
  };
}

/**
 * `/auth/key-state` budget, per IP: 30 requests / 10 min. A CLI asks once
 * when its key fails; a burst beyond this is enumeration or load, not a
 * person. Keyed WITHOUT the Authorization header.
 */
export function getKeyStateRateConfig(): {
  max: number;
  windowMs: number;
  retryAfter: string;
} {
  const windowMs = budget("RATE_LIMIT_KEY_STATE_WINDOW_MS", 10 * 60 * 1000);
  return {
    max: budget("RATE_LIMIT_KEY_STATE_MAX", 30),
    windowMs,
    retryAfter: formatRetryAfter(windowMs),
  };
}

/**
 * `oauth_public` budget, per IP: 60 requests / 10 min. A connection costs two
 * calls here (register, authorize), so this leaves room for many people
 * behind one address while bounding what a stranger can make the pod
 * register or fetch. Keyed WITHOUT the Authorization header (a random Bearer
 * must not buy a fresh budget).
 */
export function getOAuthPublicRateConfig(): {
  max: number;
  windowMs: number;
  retryAfter: string;
} {
  const windowMs = budget("RATE_LIMIT_OAUTH_PUBLIC_WINDOW_MS", 10 * 60 * 1000);
  return {
    max: budget("RATE_LIMIT_OAUTH_PUBLIC_MAX", 60),
    windowMs,
    retryAfter: formatRetryAfter(windowMs),
  };
}

/**
 * The `oauth_public` bucket. Per IP, except `/authorize` on a pod whose
 * visitors all share one address (`sharedClientIp`): there one IP bucket is
 * the whole internet's, and a stranger's 60 cheap `/register` calls would
 * block every sign-in, so `/authorize` is budgeted per client_id (an app's
 * sign-ins are blocked only by flooding that app's own id). `/register`
 * stays per IP everywhere, so open DCR is always bounded; on a shared
 * address that bound is pod-wide, and a flood blocks new registrations only.
 */
export function buildOAuthPublicKey(
  path: string,
  ip: string,
  clientId: string | undefined,
  env: Record<string, string | undefined> = process.env
): string {
  if (path === "/authorize" && sharedClientIp(env)) {
    return `oauth_public:authorize:${hashBearerToken(clientId ?? "")}`;
  }
  return `oauth_public:ip:${ip}`;
}

/**
 * `oauth_token` budgets, per 10 min: 20 per grant (a code is redeemed once, a
 * refresh token once plus a few reuse-grace replays from parallel
 * instances), and 600 per IP. A pod app's server (a BFF) refreshes for ALL of
 * its users from one egress address, about once an hour each, so the IP
 * ceiling is ten times `oauth_public`'s.
 */
export function getOAuthTokenRateConfig(): {
  max: number;
  ipCeiling: number;
  windowMs: number;
  retryAfter: string;
} {
  const windowMs = budget("RATE_LIMIT_OAUTH_TOKEN_WINDOW_MS", 10 * 60 * 1000);
  return {
    max: budget("RATE_LIMIT_OAUTH_TOKEN_MAX", 20),
    ipCeiling: budget("RATE_LIMIT_OAUTH_TOKEN_IP_CEILING", 600),
    windowMs,
    retryAfter: formatRetryAfter(windowMs),
  };
}

/** The largest `/token` body the limiter reads to find the grant. */
export const OAUTH_TOKEN_BODY_READ_MAX = 16 * 1024;

/**
 * A request's body as text, or null past `maxBytes` (or unreadable): chunk by
 * chunk, stopping the moment the total passes the cap, never an unbounded
 * `text()`. Give it a clone when the handler still has to read the body.
 */
export async function readTextCapped(
  req: Request,
  maxBytes: number
): Promise<string | null> {
  if (!req.body) return "";
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const step = await reader.read();
      if (step.done) break;
      total += step.value.byteLength;
      if (total > maxBytes) return null;
      chunks.push(step.value);
    }
  } catch {
    return null;
  } finally {
    reader.cancel().catch(() => {});
  }
  return Buffer.concat(chunks).toString("utf8");
}

/**
 * The `oauth_token` bucket of one `/token` body (form or JSON, as /token
 * reads it): the client_id with the code or refresh token it redeems,
 * hashed. Nobody can drain a grant's budget without holding that grant, so a
 * flood from anywhere never blocks another app's refresh. A body that was
 * not read (`null`: longer than the cap, or unreadable) or does not parse
 * spends an `unread` bucket: the address's own where addresses tell callers
 * apart, as `buildOAuthTokenIpCeilingKey`, else one for the pod ("unknown",
 * or a shared tunnel address). Neither value is ever logged; only the hash is
 * a key.
 */
export function buildOAuthTokenKey(
  body: string | null,
  contentType: string,
  ip = "unknown",
  env: Record<string, string | undefined> = process.env
): string {
  const unread =
    ip === "unknown" || sharedClientIp(env)
      ? "oauth_token:unread"
      : `oauth_token:unread:${ip}`;
  if (body === null) return unread;
  let params: Record<string, unknown>;
  try {
    params = contentType.includes("application/json")
      ? (JSON.parse(body) as Record<string, unknown>)
      : Object.fromEntries(new URLSearchParams(body));
  } catch {
    return unread;
  }
  const text = (v: unknown) => (typeof v === "string" ? v : "");
  if (!params || typeof params !== "object") return unread;
  const grant =
    text(params.grant_type) === "refresh_token"
      ? text(params.refresh_token)
      : text(params.code);
  return `oauth_token:grant:${hashBearerToken(
    `${text(params.client_id)}\n${grant}`
  )}`;
}

/**
 * The address-wide `oauth_token` ceiling, or null where the address does not
 * tell callers apart ("unknown", or a shared tunnel address), as
 * `buildCrudIpCeilingKey`: invented grants then each buy a bucket, which
 * costs the pod one indexed lookup apiece and blocks nobody.
 */
export function buildOAuthTokenIpCeilingKey(
  ip: string,
  env: Record<string, string | undefined> = process.env
): string | null {
  if (ip === "unknown" || sharedClientIp(env)) return null;
  return `oauth_token:ipall:${ip}`;
}

/**
 * Public-door bucket keys. IP-only for the ceilings; the per-share key hashes
 * the path's token segment. NEVER reads Authorization — there is no parameter
 * for it on purpose.
 */
export function buildPublicDoorKey(
  bucket: "read_ip" | "submit_ip" | "submit_share",
  ip: string,
  path: string
): string {
  if (bucket === "submit_share") {
    const token = publicDoorTokenSegment(path);
    // No token segment ⇒ fall back to the IP bucket's scope, never a shared "".
    return token
      ? `public_submit:share:${hashBearerToken(token)}`
      : `public_submit:share-ip:${ip}`;
  }
  return `public_${bucket}:ip:${ip}`;
}

/**
 * The client IP every pod-edge limiter keys on. Caddy and Traefik (without
 * trusted upstreams) replace an incoming X-Forwarded-For with the peer they
 * saw, so its first entry is the connecting client — or the CDN edge when one
 * fronts the pod.
 *
 * TRUST: the header is believed as-is, which is only sound because the
 * backend publishes no port (deploy/docker-compose.yml) — every caller is
 * Caddy or a service on the compose network. Pod-admin is one such service:
 * it relays the X-Forwarded-For Caddy set on the browser's request
 * (apps/pod-admin/lib/pod-caller-headers.ts), so its server-side calls are
 * keyed by the real client rather than "unknown".
 */
export function clientIp(c: {
  req: { header(name: string): string | undefined };
}): string {
  return (
    c.req.header("x-forwarded-for")?.split(",")[0]?.trim() ||
    c.req.header("x-real-ip") ||
    "unknown"
  );
}

/**
 * A call this pod may leave unthrottled: it reached the API process straight
 * over loopback (the socket peer is 127.0.0.0/8 or ::1) and carries no
 * forwarding header, so no proxy relayed it — an in-container caller.
 *
 * Decided on the SOCKET, never on X-Forwarded-For / X-Real-IP: a header saying
 * "127.0.0.1" is something any caller on the compose network can send. And a
 * request that went through a proxy on the same host (a bare-metal install
 * with Caddy on loopback) still carries the proxy's X-Forwarded-For, so it is
 * keyed like any other client rather than waved through. `c.env.incoming` is
 * the Node request `@hono/node-server` binds; without one (tests via
 * `app.request`) nothing is local.
 */
export function isDirectLoopbackCall(c: {
  env?: unknown;
  req: { header(name: string): string | undefined };
}): boolean {
  if (c.req.header("x-forwarded-for") || c.req.header("x-real-ip")) {
    return false;
  }
  const env = c.env as
    { incoming?: { socket?: { remoteAddress?: string } } } | undefined;
  const peer = env?.incoming?.socket?.remoteAddress;
  if (!peer) return false;
  return (
    peer === "::1" || peer.startsWith("127.") || peer.startsWith("::ffff:127.")
  );
}

/**
 * True when the pod says every visitor arrives from one client address (a
 * Cloudflare tunnel's cloudflared peer). Same env and truthy spellings as
 * `sharedClientIpFromEnv` in `@synap/api` `services/sharing/public-doors-
 * switch.ts`, which this file cannot import (it pulls in the database).
 */
export function sharedClientIp(
  env: Record<string, string | undefined> = process.env
): boolean {
  const raw = env.SYNAP_SHARED_CLIENT_IP;
  return (
    typeof raw === "string" &&
    ["1", "true", "yes", "on"].includes(raw.trim().toLowerCase())
  );
}

/**
 * The address-wide `crud` bucket every request from one client spends,
 * whichever key (`:key:`, `:session:`, `:ip:`) it also spends from. The
 * per-key and per-session buckets are keyed on values the limiter cannot
 * validate (it runs before auth), so without a ceiling a caller inventing one
 * per request is never limited at all.
 *
 * null — no ceiling — when the address does not tell callers apart: "unknown"
 * (no forwarding header: a service on the compose network, which publishes no
 * port; every call through Caddy carries one), or a pod whose visitors all
 * share the tunnel's address, where one ceiling would be the whole internet's.
 */
export function buildCrudIpCeilingKey(
  ip: string,
  env: Record<string, string | undefined> = process.env
): string | null {
  if (ip === "unknown" || sharedClientIp(env)) return null;
  return `crud:ipall:${ip}`;
}

/**
 * Stable SHA-256 prefix of a bearer token. Never log the raw token.
 */
export function hashBearerToken(token: string): string {
  return createHash("sha256").update(token).digest("hex").slice(0, 32);
}

/**
 * The Kratos browser-session cookie. Kratos's default name: the pod's
 * kratos.yml (install.sh) sets only `session.cookie.domain`/`same_site`, and
 * every auth path in the pod reads this same literal.
 */
export const KRATOS_SESSION_COOKIE = "ory_kratos_session";

/**
 * The shortest cookie value that earns a per-session bucket. A real Kratos
 * session cookie is a signed, encrypted securecookie of a few hundred
 * characters; anything shorter is invented and stays in the IP bucket.
 */
export const KRATOS_SESSION_MIN_LENGTH = 64;

/**
 * The `ory_kratos_session` value from a raw Cookie header, or null. Lenient on
 * purpose — a malformed header (no `=`, stray `;`, empty value) just yields no
 * session and the request falls back to the IP key; it never throws on the
 * limiter's hot path. The value is only ever hashed, never logged.
 */
export function kratosSessionFromCookieHeader(
  cookieHeader: string | undefined
): string | null {
  if (!cookieHeader) return null;
  for (const part of cookieHeader.split(";")) {
    const eq = part.indexOf("=");
    if (eq < 0 || part.slice(0, eq).trim() !== KRATOS_SESSION_COOKIE) continue;
    const value = part.slice(eq + 1).trim();
    return value.length > 0 ? value : null;
  }
  return null;
}

/** Path token from `/calendar/feed/{token}.ics` — hashed, never logged raw. */
export function calendarFeedTokenFromPath(path: string): string | null {
  const p = path.split(/[?#]/, 1)[0] || "/";
  const m = /\/calendar\/feed\/([^/]+)\.ics$/.exec(p);
  return m?.[1] ?? null;
}

/**
 * The bucket a request spends from. Class-prefixed so budgets are independent.
 * First match wins:
 *
 *   1. calendar feed — the hashed path token;
 *   2. `Authorization: Bearer` with real key material — the hashed key;
 *   3. a Kratos session cookie — the hashed session, so each signed-in person
 *      has their own budget whatever address they arrive from. Pod-admin's
 *      gate checks and API routes reach `backend:4000` server-side; keyed by
 *      IP alone they all shared ONE `<class>:ip:unknown` budget, and one busy
 *      console drained everyone's;
 *   4. the client IP (anonymous callers).
 *
 * Like the Bearer key, the cookie is not validated here (the limiter runs
 * before auth), so a caller inventing values buys a bucket per value — the
 * exposure an invented Bearer already has. `KRATOS_SESSION_MIN_LENGTH` keeps
 * short values in the IP bucket, and the address-wide ceiling
 * (`buildCrudIpCeilingKey`) bounds what invented values can buy.
 */
export function buildRateLimitKey(
  className: RateLimitClass | string,
  authHeader: string | undefined,
  ip: string,
  path?: string,
  cookieHeader?: string
): string {
  if (className === "calendar_feed" && path) {
    const token = calendarFeedTokenFromPath(path);
    if (token) return `calendar_feed:token:${hashBearerToken(token)}`;
  }
  const auth = authHeader || "";
  // Product lock: only key on Bearer material when header is long enough to be
  // a real key (avoids "Bearer " / "Bearer x" burning a shared empty-hash bucket).
  if (auth.startsWith("Bearer ") && auth.length > 20) {
    const token = auth.slice("Bearer ".length).trim();
    if (token.length > 0) {
      return `${className}:key:${hashBearerToken(token)}`;
    }
  }
  const session = kratosSessionFromCookieHeader(cookieHeader);
  if (session && session.length >= KRATOS_SESSION_MIN_LENGTH) {
    return `${className}:session:${hashBearerToken(session)}`;
  }
  return `${className}:ip:${ip}`;
}
