/**
 * Provider-verb engine — Tier-1, in-process capability execution.
 *
 * Executes a DECLARATIVE `ProviderVerbSpec` (a `kind:'declarative'` skill) directly
 * on the pod via the existing `triggerProviderAction` dispatcher — NO Intelligence
 * Service, NO sandbox isolate. For deterministic provider verbs whose HTTP shape is
 * fully declarative (reads AND writes); AI/branching logic stays on the
 * `kind:'code'` → `executeSkillViaIS` path.
 *
 * The single chokepoint `executeCapability` branches on `skill.kind` and calls
 * this for provider verbs AFTER the skill-level approval gate has already run.
 * GOVERNANCE (method-conditional): a READ (GET/HEAD) passes `alreadyApproved:true`
 * so the tool-level gate does not double-propose (same contract `approve-executors`
 * uses on the governed Door-2 re-entry). A WRITE passes `alreadyApproved:false` so
 * the tool-gate re-runs — a declarative write is governed IDENTICALLY to a
 * `kind:'code'` write, never silently pre-approved by the skill gate alone.
 *
 * Pipeline (per call): paramMapping (defaults/clamps/required/encode) →
 * interpolate path/query/body → triggerProviderAction → shape the response. An
 * optional `expand` runs a bounded per-id detail fan-out and merges each detail
 * into its list item.
 */

import {
  CheckOnlyReadsError,
  documentMutates,
  refuseInCheck,
} from "./check-scope.js";
import type { ProviderVerbSpec } from "@synap/database/schema";
import {
  triggerProviderAction,
  type ConnectionSelector,
  type FailureErrorClass,
} from "../../connectors/external-dispatch.js";
import {
  interpolateString,
  interpolateTyped,
  paramPlaceholderTokens,
} from "../_shared/interpolate.js";
import { halvedConcurrency } from "../event-sync/sync-pacing.js";
import { encodeFormBody } from "../../connectors/form-encode.js";
import type { Asker } from "../../connectors/askers-account.js";
import type { ReviewedKeys } from "../../connectors/reviewed-keys.js";

type DetailSpec = Omit<ProviderVerbSpec, "tool" | "expand">;

interface CallCtx {
  userId: string;
  workspaceId?: string;
  /** The provider tool name (detail specs inherit the parent's tool). */
  tool: string;
  /** Runtime 1-of-N connection selection (Wave 4), threaded to the dispatcher. */
  connectionSelector?: ConnectionSelector | null;
  /** The run's focus session — a stage worker's send ceiling counts by it. */
  sessionId?: string | null;
  /** The verb (skill name): which ways to connect may serve it. */
  verb?: string | null;
  /** The keys an approved request was reviewed with (`reviewed-keys.ts`). */
  reviewedKeys?: ReviewedKeys | null;
  /** Who an approved request was made as (`askers-account.ts`). */
  askedAs?: Asker | null;
}

// ── dot-path getter ───────────────────────────────────────────────────────────

function getPath(obj: unknown, path: string): unknown {
  if (!path) return obj;
  return path.split(".").reduce<unknown>((acc, key) => {
    if (acc == null || typeof acc !== "object") return undefined;
    return (acc as Record<string, unknown>)[key];
  }, obj);
}

// ── `{{param}}` interpolation that reports whether every token resolved ────────
//
// A query key whose value references a param that is empty/undefined is DROPPED
// (mirrors the hand-written skills that only append `&q=…` when `q` is present).
function interpolateTracked(
  template: string,
  params: Record<string, unknown>
): { value: string; allPresent: boolean } {
  let allPresent = true;
  const value = template.replace(/\{\{(\w+)\}\}/g, (_m, key: string) => {
    const v = params[key];
    if (v === undefined || v === null || v === "") {
      allPresent = false;
      return "";
    }
    return String(v);
  });
  return { value, allPresent };
}

// ── paramMapping: defaults · @now · required · clamp (NO encode here) ──────────
//
// Encoding is applied per-call at PATH-interpolation time only, so a scalar echo
// of a param (e.g. `calendarId`) returns the RAW value, byte-identical to the
// hand-written skills.
function applyParamMapping(
  spec: { paramMapping?: ProviderVerbSpec["paramMapping"] },
  parameters: Record<string, unknown>
): Record<string, unknown> {
  const out: Record<string, unknown> = { ...parameters };
  for (const [name, m] of Object.entries(spec.paramMapping ?? {})) {
    let v = out[name];
    if (v === undefined || v === null || v === "") v = m.default;
    if (v === "@now") v = new Date().toISOString();
    if (m.required && (v === undefined || v === null || v === "")) {
      // Teach-in-response: echo the verb's full required-param list (not just
      // the one that's missing) so the caller can fix the whole call in one
      // retry instead of discovering the next missing param one error at a time.
      const requiredNames = Object.entries(spec.paramMapping ?? {})
        .filter(([, rm]) => rm.required)
        .map(([n]) => n);
      throw new Error(
        `provider verb: required parameter "${name}" is missing. Expected parameters: ${requiredNames.join(", ")}.`
      );
    }
    if (
      v !== undefined &&
      v !== null &&
      (m.clampMin !== undefined || m.clampMax !== undefined)
    ) {
      let n = Number(v);
      if (!Number.isFinite(n)) n = Number(m.default);
      if (m.clampMin !== undefined) n = Math.max(n, m.clampMin);
      if (m.clampMax !== undefined) n = Math.min(n, m.clampMax);
      v = n;
    }
    out[name] = v;
  }
  return out;
}

/** Path-only param map: encode `encode:"uri"` params for safe interpolation. */
function encodeForPath(
  spec: { paramMapping?: ProviderVerbSpec["paramMapping"] },
  mapped: Record<string, unknown>
): Record<string, unknown> {
  const out: Record<string, unknown> = { ...mapped };
  for (const [name, m] of Object.entries(spec.paramMapping ?? {})) {
    if (out[name] === undefined || out[name] === null) continue;
    if (m.encode === "uri") {
      out[name] = encodeURIComponent(String(out[name]));
    } else if (m.encode === "path") {
      out[name] = encodePathParam(name, String(out[name]));
    }
  }
  return out;
}

/**
 * `encode: "path"` — a parameter that IS a relative resource path (a generic
 * verb's `customers/cus_123/balance_transactions`), kept under the verb's
 * `pathTemplate` prefix: split on `/` (one leading or trailing slash dropped),
 * each segment percent-encoded on its own (so `?`, `#`, `%` and `\` can never
 * start a query, a fragment or a second encoding), and an empty, `.` or `..`
 * segment refused before the call (URL normalisation would otherwise climb out
 * of the prefix: `/v1/../x` reaches `/x`). The host is the tool's fixed
 * `baseUrl` whatever the value (`composeVaultUrl`).
 */
function encodePathParam(name: string, raw: string): string {
  const trimmed = raw.replace(/^\//, "").replace(/\/$/, "");
  const segments = trimmed.split("/");
  for (const seg of segments) {
    if (seg === "" || seg === "." || seg === "..") {
      throw new Error(
        `provider verb: parameter "${name}" must be a relative path of named segments (e.g. "customers/cus_123"); an empty, "." or ".." segment is refused.`
      );
    }
  }
  return segments.map((seg) => encodeURIComponent(seg)).join("/");
}

/** Build `key=value&…`; arrays → repeated keys; drop keys with empty tokens. */
function buildQueryString(
  query: ProviderVerbSpec["query"],
  mapped: Record<string, unknown>
): string {
  const parts: string[] = [];
  for (const [key, raw] of Object.entries(query ?? {})) {
    const values = Array.isArray(raw) ? raw : [raw];
    for (const tpl of values) {
      const { value, allPresent } = interpolateTracked(String(tpl), mapped);
      if (!allPresent) continue;
      parts.push(`${encodeURIComponent(key)}=${encodeURIComponent(value)}`);
    }
  }
  return parts.join("&");
}

// ── response shaping ──────────────────────────────────────────────────────────

function mapItem(
  el: unknown,
  itemMap: Record<string, string> | undefined
): unknown {
  if (!itemMap) return el;
  const o: Record<string, unknown> = {};
  for (const [outField, srcPath] of Object.entries(itemMap)) {
    const v = getPath(el, srcPath);
    o[outField] = v === undefined ? null : v;
  }
  return o;
}

function resolveScalar(
  src: string,
  body: unknown,
  mapped: Record<string, unknown>,
  collectionLen: number | undefined
): unknown {
  if (src === "@count") return collectionLen ?? 0;
  const tok = src.match(/^\{\{(\w+)\}\}$/);
  if (tok) {
    const v = mapped[tok[1]!];
    return v === undefined ? null : v;
  }
  const v = getPath(body, src);
  return v === undefined ? null : v;
}

function applyResponseShape(
  body: unknown,
  shape: ProviderVerbSpec["responseShape"],
  mapped: Record<string, unknown>
): unknown {
  if (!shape) return body;
  const out: Record<string, unknown> = {};

  // Collection first so `@count` scalars can reference its length.
  let collection: unknown[] | undefined;
  if (shape.collectionPath !== undefined) {
    const arr = getPath(body, shape.collectionPath);
    collection = (Array.isArray(arr) ? arr : []).map((el) =>
      mapItem(el, shape.item)
    );
  }

  for (const [outField, src] of Object.entries(shape.scalar ?? {})) {
    out[outField] = resolveScalar(src, body, mapped, collection?.length);
  }

  if (shape.headers) {
    const headersArr =
      getPath(body, "payload.headers") ??
      (body && typeof body === "object"
        ? (body as Record<string, unknown>).headers
        : undefined);
    for (const [outField, headerName] of Object.entries(shape.headers)) {
      const found = Array.isArray(headersArr)
        ? headersArr.find(
            (h) =>
              String((h as { name?: unknown })?.name ?? "").toLowerCase() ===
              headerName.toLowerCase()
          )
        : undefined;
      out[outField] = found
        ? ((found as { value?: unknown }).value ?? null)
        : null;
    }
  }

  if (collection !== undefined) {
    out[shape.collectionAs ?? "results"] = collection;
  }

  return out;
}

// ── request builder (interpolation SEAM shared by run + dry-run) ──────────────
//
// Turns a spec + params into the exact HTTP request `executeSingleCall` WOULD
// dispatch: paramMapping → interpolate path/query/body. Exported so the Hub
// dry-run door can PREVIEW the request without sending it — same interpolation,
// never a copy. `mapped` is returned because response shaping needs it too.
export interface ProviderRequestParts {
  method: ProviderVerbSpec["method"];
  /** Interpolated pathTemplate, WITHOUT the query string appended. */
  path: string;
  /** `key=value&…` query string (empty when no query). */
  query: string;
  body: Record<string, unknown> | undefined;
  /** Fully mapped params (defaults/clamps applied) — needed for responseShape. */
  mapped: Record<string, unknown>;
}

export function buildProviderRequest(
  spec: DetailSpec,
  parameters: Record<string, unknown>
): ProviderRequestParts {
  const mapped = applyParamMapping(spec, parameters);
  const mappedForPath = encodeForPath(spec, mapped);
  // A blank path segment calls another resource (`/users//posts` answered an
  // empty list as if there were no posts): refused before the call, by name.
  // Query and body keep dropping blank values on purpose.
  const pathTokens = paramPlaceholderTokens(spec.pathTemplate);
  for (const name of pathTokens) {
    const v = mappedForPath[name];
    if (v === undefined || v === null || String(v).trim() === "") {
      throw new Error(
        `provider verb: path parameter "${name}" is missing. Expected parameters: ${pathTokens.join(", ")}.`
      );
    }
  }
  const path = interpolateString(spec.pathTemplate, mappedForPath);

  // GraphQL: one POST of a `{ query, variables }` body to the endpoint path (no
  // URL query string). `query` is interpolated like `pathTemplate`; `variables`
  // are deep-interpolated like a REST `body`. Method is FORCED to POST.
  if (spec.transport === "graphql") {
    const body: Record<string, unknown> = {
      query: interpolateString(spec.graphql?.query ?? "", mapped),
      variables: interpolateTyped(
        spec.graphql?.variables ?? {},
        mapped
      ) as Record<string, unknown>,
    };
    return { method: "POST", path, query: "", body, mapped };
  }

  let query = buildQueryString(spec.query, mapped);
  let body = spec.body
    ? (interpolateTyped(spec.body, mapped) as Record<string, unknown>)
    : undefined;
  if (spec.bodyFrom) {
    const passed = passThroughObject(spec.bodyFrom, mapped[spec.bodyFrom]);
    if (passed) {
      if (/^(GET|HEAD|DELETE)$/i.test(spec.method ?? "")) {
        const extra = encodeFormBody(passed);
        if (extra) query = query ? `${query}&${extra}` : extra;
      } else {
        body = { ...(body ?? {}), ...passed };
      }
    }
  }
  return { method: spec.method, path, query, body, mapped };
}

/**
 * The `bodyFrom` parameter's value as a plain object: absent/empty → none; an
 * object → itself; a string holding a JSON object → parsed (callers that can
 * only send strings). Anything else is refused with the parameter's name, so a
 * wrong shape never reaches the provider as `[object Object]` or a dropped body.
 */
function passThroughObject(
  name: string,
  value: unknown
): Record<string, unknown> | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  let v = value;
  if (typeof v === "string") {
    try {
      v = JSON.parse(v);
    } catch {
      throw new Error(
        `provider verb: parameter "${name}" must be an object of the provider's fields (or a JSON object string).`
      );
    }
  }
  if (v === null || typeof v !== "object" || Array.isArray(v)) {
    throw new Error(
      `provider verb: parameter "${name}" must be an object of the provider's fields (or a JSON object string).`
    );
  }
  return v as Record<string, unknown>;
}

// ── single provider call (used by the top-level verb AND each expand detail) ──

type SingleOutcome =
  | { kind: "shaped"; value: unknown }
  | { kind: "proposed"; result: unknown }
  | {
      kind: "error";
      message: string;
      result: unknown;
      // P1: structured failure scalars carried ALONGSIDE the human message, read
      // off the dispatch envelope so the caller can derive a next action.
      errorClass?: FailureErrorClass;
      providerRef?: string;
    };

/** Does this call, by what it declares, only read? */
function callReads(spec: DetailSpec): boolean {
  return spec.transport === "graphql"
    ? (spec.graphql?.operation ?? "mutation") === "query"
    : /^(GET|HEAD)$/i.test(spec.method ?? "");
}

async function executeSingleCall(
  spec: DetailSpec,
  parameters: Record<string, unknown>,
  ctx: CallCtx
): Promise<SingleOutcome> {
  const {
    method,
    path: basePath,
    query,
    body,
    mapped,
  } = buildProviderRequest(spec, parameters);

  let path = basePath;
  if (query) path += (path.includes("?") ? "&" : "?") + query;

  // READS (GET/HEAD) are pre-authorized by the skill-level gate that already ran
  // in executeCapability → skip the redundant tool-gate (no double-propose; same
  // contract as a Door-2 replay). WRITES re-check the tool-gate so a declarative
  // write is governed IDENTICALLY to a code write (per-invocation propose/deny),
  // never silently pre-approved by the skill gate alone.
  // Fail-closed: an unknown/absent method is treated as a write (tool-gate runs).
  //
  // GraphQL: read/write is the OPERATION, never the HTTP method (all GraphQL is a
  // POST). `graphql.operation:"query"` is a READ; anything else (default
  // "mutation") is a WRITE — fail-closed, same as REST.
  const isGraphql = spec.transport === "graphql";
  const isReadMethod = callReads(spec);
  // The document as it is sent, its parameters filled in.
  if (
    isGraphql &&
    documentMutates((body as { query?: unknown } | undefined)?.query)
  )
    refuseInCheck("a mutation");
  if (!isReadMethod)
    refuseInCheck(
      `a call that may change something (${method ?? "no method"}, ${ctx.tool})`
    );

  const result = await triggerProviderAction({
    userId: ctx.userId,
    provider: ctx.tool,
    method,
    path,
    body,
    baseUrlOverride: spec.baseUrlOverride,
    headers: spec.headers,
    workspaceId: ctx.workspaceId,
    connectionSelector: ctx.connectionSelector,
    sessionId: ctx.sessionId ?? null,
    verb: ctx.verb ?? null,
    ...(ctx.reviewedKeys ? { reviewedKeys: ctx.reviewedKeys } : {}),
    ...(ctx.askedAs !== undefined ? { askedAs: ctx.askedAs } : {}),
    alreadyApproved: isReadMethod,
  });

  if (result.proposed === true) return { kind: "proposed", result };
  if (!result.success) {
    return {
      kind: "error",
      message: result.error ?? `provider call failed (status ${result.status})`,
      result,
      // Carry the scalars stamped at the dispatcher (external-dispatch.ts) up the
      // failure chain, alongside the message — never re-derived here.
      errorClass: result.errorClass,
      providerRef: result.providerRef,
    };
  }

  // GraphQL returns 200 even on an application-level failure, carrying an
  // `errors[]` array. NEVER treat a 200-with-errors[] as success — surface it as
  // a provider error. On success, unwrap `graphql.dataPath` (default "data")
  // BEFORE response shaping so the shape's dot-paths index the payload, not the
  // `{ data, errors }` envelope.
  if (isGraphql) {
    const gqlBody = result.body as Record<string, unknown> | undefined;
    const errors = gqlBody?.errors;
    if (Array.isArray(errors) && errors.length > 0) {
      const message = `GraphQL error: ${errors
        .map((e) => String((e as { message?: unknown })?.message ?? e))
        .join("; ")}`;
      return {
        kind: "error",
        message,
        // The transport SUCCEEDED (HTTP 200) but the query FAILED — synthesize a
        // FAILURE envelope (success:false) so `executeProviderVerb`'s flatten and
        // the caller's `capErrorMessage` treat a 200-with-errors[] IDENTICALLY to a
        // transport failure. Returning the raw success:true envelope would let the
        // caller re-read it as success — the exact swallow this guards against.
        result: { success: false, error: message, errorClass: "provider" },
        errorClass: "provider",
      };
    }
    const unwrapped = getPath(gqlBody, spec.graphql?.dataPath ?? "data");
    return {
      kind: "shaped",
      value: applyResponseShape(unwrapped, spec.responseShape, mapped),
    };
  }

  return {
    kind: "shaped",
    value: applyResponseShape(result.body, spec.responseShape, mapped),
  };
}

// ── expand: bounded per-id detail fan-out, merged into list items ─────────────

/** Waits made on a rate limit or a temporary failure of one detail call. */
const EXPAND_RETRY_WAITS_MS = [2_000, 8_000] as const;
/** The longest a detail call waits for a provider's Retry-After; longer, the call fails. */
const EXPAND_MAX_WAIT_MS = 20_000;

/** The clock an expand detail waits on (a seam: tests replace it). */
export const expandClock = {
  wait: (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)),
  now: () => Date.now(),
};

/** A detail failure no other id would escape: it fails the whole verb call. */
function isWaitable(
  outcome: Extract<SingleOutcome, { kind: "error" }>
): boolean {
  return (
    outcome.errorClass === "rate_limited" || outcome.errorClass === "transient"
  );
}

/**
 * ONE detail call. A rate limit or a temporary failure is waited out inside
 * the call (the provider's Retry-After when it names one and it is short, else
 * a short backoff), at most twice, the same policy as the sync's own
 * full-content reads (`declared-sync-kind.ts`). `onRateLimit` fires on every
 * rate limit met, so the caller can slow the expansion.
 */
async function detailWithRetry(
  detail: DetailSpec,
  id: unknown,
  ctx: CallCtx,
  onRateLimit: () => void
): Promise<SingleOutcome> {
  for (let attempt = 0; ; attempt += 1) {
    const outcome = await executeSingleCall(detail, { id }, ctx);
    if (outcome.kind === "error" && outcome.errorClass === "rate_limited") {
      onRateLimit();
    }
    if (
      outcome.kind !== "error" ||
      !isWaitable(outcome) ||
      attempt >= EXPAND_RETRY_WAITS_MS.length
    ) {
      return outcome;
    }
    const retryAt = (outcome.result as { retryAt?: string } | null)?.retryAt;
    const until = retryAt
      ? Date.parse(retryAt) - expandClock.now()
      : Number.NaN;
    const wait = Number.isNaN(until)
      ? EXPAND_RETRY_WAITS_MS[attempt]!
      : Math.max(0, until);
    if (wait > EXPAND_MAX_WAIT_MS) return outcome;
    await expandClock.wait(wait);
  }
}

/**
 * The per-id detail fan-out. A rate limit or a temporary failure that outlasts
 * its waits fails the WHOLE verb call (the failed envelope is returned, no
 * further chunk starts): a list handed on with `error` on the items the
 * provider never answered would be read as complete, and its callers (the
 * Gmail sync skips an item with an `error`) would drop those items for good.
 * Any other failure (gone, refused for that id) stays that item's `error`.
 */
async function runExpand(
  shaped: unknown,
  expand: NonNullable<ProviderVerbSpec["expand"]>,
  ctx: CallCtx
): Promise<{ failed: unknown } | { value: unknown }> {
  const arr = getPath(shaped, expand.forEachIdFrom);
  if (!Array.isArray(arr)) return { value: shaped };

  if (!callReads(expand.detail)) refuseInCheck("a call per item that sends");

  let width = Math.max(1, expand.concurrency ?? 5);
  for (let i = 0; i < arr.length;) {
    const chunk = arr.slice(i, i + width);
    i += chunk.length;
    const met = { rateLimit: false };
    let failed: unknown = null;
    await Promise.all(
      chunk.map(async (item) => {
        const isObj = item != null && typeof item === "object";
        try {
          const id = isObj
            ? ((item as Record<string, unknown>).id ?? item)
            : item;
          const outcome = await detailWithRetry(expand.detail, id, ctx, () => {
            met.rateLimit = true;
          });
          if (outcome.kind === "error" && isWaitable(outcome)) {
            failed ??= outcome.result;
          } else if (
            outcome.kind === "shaped" &&
            isObj &&
            outcome.value &&
            typeof outcome.value === "object"
          ) {
            Object.assign(item as Record<string, unknown>, outcome.value);
          } else if (outcome.kind === "error" && isObj) {
            (item as Record<string, unknown>).error = outcome.message;
          }
        } catch (e) {
          if (e instanceof CheckOnlyReadsError) throw e;
          if (isObj) (item as Record<string, unknown>).error = String(e);
        }
      })
    );
    if (failed !== null) return { failed };
    if (met.rateLimit) width = halvedConcurrency(width);
  }
  return { value: shaped };
}

// ── public entry ──────────────────────────────────────────────────────────────

export async function executeProviderVerb(
  spec: ProviderVerbSpec,
  parameters: Record<string, unknown> | undefined,
  opts: {
    userId: string;
    workspaceId?: string;
    connectionSelector?: ConnectionSelector | null;
    sessionId?: string | null;
    /**
     * The verb's name (its skill's): a tool with several ways to connect runs
     * it only with the ways it accepts (design 26e884d9).
     */
    verb?: string | null;
    /** The keys an approved request was reviewed with (`reviewed-keys.ts`). */
    reviewedKeys?: ReviewedKeys | null;
    /** Who an approved request was made as (`askers-account.ts`). */
    askedAs?: Asker | null;
  }
): Promise<unknown> {
  const ctx: CallCtx = {
    userId: opts.userId,
    workspaceId: opts.workspaceId,
    tool: spec.tool,
    connectionSelector: opts.connectionSelector ?? null,
    sessionId: opts.sessionId ?? null,
    verb: opts.verb ?? null,
    reviewedKeys: opts.reviewedKeys ?? null,
    askedAs: opts.askedAs,
  };

  const outcome = await executeSingleCall(spec, parameters ?? {}, ctx);
  // A proposal/error envelope is returned as-is so the caller sees it inline. A
  // read is alreadyApproved (no proposal expected); a WRITE re-checks the
  // tool-gate, so it CAN return `proposed` (unapproved) — surfaced here.
  if (outcome.kind === "proposed") return outcome.result;
  if (outcome.kind === "error") return outcome.result;

  if (!spec.expand) return outcome.value;
  const expanded = await runExpand(outcome.value, spec.expand, ctx);
  return "failed" in expanded ? expanded.failed : expanded.value;
}
