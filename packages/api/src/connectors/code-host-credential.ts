/**
 * THE CODE-HOST CREDENTIAL (`code-host://github`; design fa4dc38b, slice
 * BE3). GitHub is ONE source and never goes through Nango (finding 63c42dc7:
 * Nango's GitHub App callback trusts a caller-chosen installation; the CP
 * broker refuses `github`). A tool whose credentialRef is `code-host://github`
 * gets, per call, a GitHub App installation token the pod's Control Plane
 * mints from the person's VERIFIED connection (`code_host_connections`),
 * through the one CP client `requestInstallationToken` (github-pass.ts).
 *
 *   PURPOSE  A call is a READ when its HTTP method is GET or HEAD, or when the
 *            verb it runs in DECLARES itself read-only (`skills.metadata.
 *            readOnly`, `declaredReadOnly`): it asks `purpose: "read"` with
 *            read levels only. Any other call asks a push pass with only the
 *            permission its path needs (`githubWritePermissions`); a write
 *            whose permission is unknown is refused, never sent with more.
 *            The rule is per CALL, not per verb: a write verb's own reads
 *            (a merge first reads the PR, its checks and statuses) ask a read
 *            pass, which a push pass could not serve (no checks, no statuses).
 *   REPOS    The call's own `/repos/{owner}/{repo}`; a call with none (e.g.
 *            `/graphql`) asks the repositories the person's installation
 *            covers, when the CP's limits allow it (1 to 20, one owner), else
 *            it is refused and the call must name its repository.
 *   TOKEN    In memory only: cached per (person, purpose, permissions,
 *            repositories) until 5 minutes before GitHub's `expires_at`;
 *            never stored, never logged, never put in a result.
 *   REFUSAL  Every refusal is a typed failure the verb returns (`errorClass`
 *            + `reasonCode`, the CP's own code when it gave one:
 *            CODE_HOST_NOT_CONNECTED, GITHUB_MINT_DISABLED,
 *            GITHUB_MINT_RATE_LIMITED...), never an empty result.
 */

import {
  accountRefusalMessage,
  db,
  eq,
  refusesAccountOf,
} from "@synap/database";
import { skills } from "@synap/database/schema";
import type { FailureErrorClass } from "@synap-core/types/failures";
import { isUuid } from "@synap-core/types/property-render";

import { declaredReadOnly } from "../services/capabilities/capability-drift.js";
import {
  CodeHostError,
  isCodeHostNotConfigured,
  readCodeHostConnections,
} from "../services/github/code-host.js";
import {
  GithubPassError,
  isGithubRepository,
  requestInstallationToken,
  type GithubTokenPurpose,
} from "../services/github/github-pass.js";
import type { TriggerProviderActionResult } from "./external-dispatch.js";
import {
  GITHUB_READ_PASS_PERMISSIONS,
  githubWritePermissions,
} from "./github-app-permissions.js";

/** The one code host this scheme reaches, and its API (the host is fixed). */
export const CODE_HOST_GITHUB = "github";
export const GITHUB_API_BASE_URL = "https://api.github.com";

/** A cached token is reused until this long before it expires. */
export const CODE_HOST_TOKEN_REFRESH_MARGIN_MS = 5 * 60 * 1000;

/** The CP's limits on one token (`mintRequestSchema`): 1-20 repositories. */
const MAX_PASS_REPOSITORIES = 20;
const CACHE_MAX_ENTRIES = 500;

type CachedToken = { token: string; refreshAtMs: number };
const tokenCache = new Map<string, CachedToken>();
const inflight = new Map<string, Promise<TokenAnswer>>();

type TokenAnswer =
  | { ok: true; token: string }
  | { ok: false; result: TriggerProviderActionResult };

/** TEST-ONLY: forget every cached token. */
export function __resetCodeHostTokenCacheForTests(): void {
  tokenCache.clear();
  inflight.clear();
}

/** One call, as the scheme handler sees it. */
export interface CodeHostCall {
  /** The person whose verified connection mints the token. */
  userId: string;
  sessionId?: string | null;
  method: string;
  path: string;
  /** The declarative verb this call serves, by name. */
  verb?: string | null;
  /** The code verb this call runs inside. */
  verbAct?: { skillId: string } | null;
}

/** The pass one call asks for: its purpose and permissions. */
export async function codeHostPassFor(call: CodeHostCall): Promise<
  | {
      ok: true;
      purpose: GithubTokenPurpose;
      permissions: Readonly<Record<string, string>>;
    }
  | { ok: false; result: TriggerProviderActionResult }
> {
  if (/^(GET|HEAD)$/i.test(call.method) || (await verbDeclaresReadOnly(call))) {
    return {
      ok: true,
      purpose: "read",
      permissions: GITHUB_READ_PASS_PERMISSIONS,
    };
  }
  const permissions = githubWritePermissions(call.path);
  if (!permissions) {
    return {
      ok: false,
      result: refusal(
        400,
        "CODE_HOST_WRITE_UNKNOWN",
        "validation",
        `This pod does not know which GitHub permission ${call.method.toUpperCase()} ${call.path.split("?")[0]} needs, so it asks no token for it`
      ),
    };
  }
  return { ok: true, purpose: "push", permissions };
}

/**
 * Does the verb this call runs in declare itself read-only? By id for a code
 * verb, by name for a declarative one. A name several verbs share counts as
 * read-only when any of them declares it: the narrower token is the safe
 * side (a write sent with it fails at GitHub, it never widens).
 */
async function verbDeclaresReadOnly(call: CodeHostCall): Promise<boolean> {
  const where = call.verbAct?.skillId
    ? isUuid(call.verbAct.skillId)
      ? eq(skills.id, call.verbAct.skillId)
      : null
    : call.verb
      ? eq(skills.name, call.verb)
      : null;
  if (!where) return false;
  const rows = await db
    .select({ metadata: skills.metadata })
    .from(skills)
    .where(where)
    .limit(10);
  return rows.some(
    (r) => declaredReadOnly(r.metadata as Record<string, unknown>) === true
  );
}

/**
 * `owner/repo` from `/repos/{owner}/{repo}/...`: null when the path names
 * none, "invalid" when it names one badly.
 */
export function repositoryOfPath(path: string): string | null | "invalid" {
  const m = /^\/repos\/([^/?#]+)\/([^/?#]+)/.exec(path);
  if (!m) return null;
  try {
    const repo = `${decodeURIComponent(m[1]!)}/${decodeURIComponent(m[2]!)}`;
    return isGithubRepository(repo) ? repo : "invalid";
  } catch {
    return "invalid";
  }
}

/**
 * The token for one call: from the cache while it has more than 5 minutes to
 * live, else minted. Never logged; the caller puts it in one header only.
 */
export async function codeHostToken(call: CodeHostCall): Promise<TokenAnswer> {
  // Before the cache: a token in memory is the person's too.
  if (refusesAccountOf(call.userId)) {
    return {
      ok: false,
      result: {
        success: false,
        status: 403,
        errorCode: "bad_request",
        errorClass: "permission",
        error: accountRefusalMessage(),
      },
    };
  }
  const pass = await codeHostPassFor(call);
  if (!pass.ok) return pass;

  const own = repositoryOfPath(call.path);
  if (own === "invalid") {
    return {
      ok: false,
      result: refusal(
        400,
        "CODE_HOST_REPOSITORY_INVALID",
        "validation",
        `The path ${call.path.split("?")[0]} does not name a GitHub repository as owner/name`
      ),
    };
  }
  const repoKey = own ? own.toLowerCase() : "*";
  const permKey = Object.entries(pass.permissions)
    .map(([k, v]) => `${k}:${v}`)
    .sort()
    .join(",");
  const key = [call.userId, pass.purpose, permKey, repoKey].join("\n");

  const cached = tokenCache.get(key);
  if (cached && Date.now() < cached.refreshAtMs) {
    return { ok: true, token: cached.token };
  }
  const running = inflight.get(key);
  if (running) return running;

  const minting = (async (): Promise<TokenAnswer> => {
    try {
      let repositories: string[];
      if (own) {
        repositories = [own];
      } else {
        const covered = await installationRepositories(call.userId);
        if (!covered.ok) return covered;
        repositories = covered.repositories;
      }
      const minted = await requestInstallationToken({
        podUserId: call.userId,
        ...(call.sessionId ? { sessionId: call.sessionId } : {}),
        purpose: pass.purpose,
        repositories,
        permissions: pass.permissions,
      });
      const expiresAtMs = Date.parse(minted.expiresAt);
      if (Number.isFinite(expiresAtMs)) {
        remember(key, {
          token: minted.token,
          refreshAtMs: expiresAtMs - CODE_HOST_TOKEN_REFRESH_MARGIN_MS,
        });
      }
      return { ok: true, token: minted.token };
    } catch (err) {
      const typed = typedRefusal(err);
      if (typed) return { ok: false, result: typed };
      throw err;
    }
  })();
  inflight.set(key, minting);
  try {
    return await minting;
  } finally {
    inflight.delete(key);
  }
}

function remember(key: string, entry: CachedToken): void {
  const now = Date.now();
  for (const [k, v] of tokenCache) {
    if (v.refreshAtMs <= now) tokenCache.delete(k);
  }
  while (tokenCache.size >= CACHE_MAX_ENTRIES) {
    const oldest = tokenCache.keys().next().value;
    if (oldest === undefined) break;
    tokenCache.delete(oldest);
  }
  tokenCache.set(key, entry);
}

/**
 * The repositories a call that names none may ask: those the person's
 * installation covers, read through the CP's code-host door, when they fit
 * one token (1 to 20 of one owner, the list not truncated).
 */
async function installationRepositories(
  userId: string
): Promise<
  | { ok: true; repositories: string[] }
  | { ok: false; result: TriggerProviderActionResult }
> {
  const read = await readCodeHostConnections({ podUserId: userId });
  if (!read.connected || read.connections.length === 0) {
    return {
      ok: false,
      result: refusal(
        409,
        "CODE_HOST_NOT_CONNECTED",
        "no_connection",
        "This person has no verified GitHub connection: connect GitHub in pod admin"
      ),
    };
  }
  const names: string[] = [];
  let truncated = false;
  for (const c of read.connections) {
    const repos = c.repositories;
    if (repos && "error" in repos) {
      return {
        ok: false,
        result: refusal(
          424,
          repos.error,
          classOf(repos.error, 424),
          `The Control Plane could not list the repositories GitHub is installed on (${repos.error})`
        ),
      };
    }
    if (repos) {
      names.push(...repos.names);
      truncated ||= repos.truncated;
    }
  }
  const owners = new Set(names.map((n) => n.split("/")[0]!.toLowerCase()));
  if (
    truncated ||
    names.length === 0 ||
    names.length > MAX_PASS_REPOSITORIES ||
    owners.size !== 1
  ) {
    return {
      ok: false,
      result: refusal(
        400,
        "CODE_HOST_REPOSITORY_UNNAMED",
        "validation",
        `This GitHub call names no repository, and the repositories the person's installation covers (${truncated ? `more than ${names.length}` : names.length}, of ${owners.size} owner(s)) do not fit one token (1 to ${MAX_PASS_REPOSITORIES} of one owner). Call a path that names the repository (/repos/owner/name/...)`
      ),
    };
  }
  return { ok: true, repositories: names };
}

/**
 * Has the person a verified code-host connection? For the pick between several
 * ways to connect one tool. No code host on this pod is "no"; a read that
 * failed is a typed failure, never "no".
 */
export async function codeHostConnected(
  userId: string
): Promise<
  | { ok: true; connected: boolean }
  | { ok: false; result: TriggerProviderActionResult }
> {
  try {
    const read = await readCodeHostConnections({
      podUserId: userId,
      repositories: false,
      timeoutMs: 5_000,
    });
    return {
      ok: true,
      connected: read.connected && read.connections.length > 0,
    };
  } catch (err) {
    if (isCodeHostNotConfigured(err)) return { ok: true, connected: false };
    const typed = typedRefusal(err);
    if (typed) return { ok: false, result: typed };
    throw err;
  }
}

/** A refusal from the CP client or the code-host read, as a typed failure. */
function typedRefusal(err: unknown): TriggerProviderActionResult | null {
  if (err instanceof GithubPassError || err instanceof CodeHostError) {
    const code = err.cpCode ?? err.code;
    return refusal(err.status, code, classOf(code, err.status), err.message);
  }
  return null;
}

const CLASS_BY_CODE: Record<string, FailureErrorClass> = {
  CODE_HOST_NOT_CONNECTED: "no_connection",
  GITHUB_MINT_RATE_LIMITED: "rate_limited",
  GITHUB_OWNER_NOT_INSTALLED: "permission",
  GITHUB_REPOS_NOT_INSTALLED: "permission",
  GITHUB_READ_PASS_INVALID: "validation",
  GITHUB_MINT_INVALID: "validation",
  GITHUB_MINT_FAILED: "transient",
  CODE_HOST_FAILED: "transient",
};

function classOf(code: string, status: number): FailureErrorClass {
  return CLASS_BY_CODE[code] ?? (status === 429 ? "rate_limited" : "provider");
}

function refusal(
  status: number,
  reasonCode: string,
  errorClass: FailureErrorClass,
  message: string
): TriggerProviderActionResult {
  // Trailing dots and spaces dropped, read in one pass from the end.
  let end = message.length;
  while (end > 0 && /[.\s]/.test(message[end - 1]!)) end--;
  const text = message.slice(0, end);
  return {
    success: false,
    status,
    errorCode:
      status === 404
        ? "not_found"
        : status === 429 || status >= 500
          ? "unavailable"
          : "bad_request",
    errorClass,
    reasonCode,
    error: `${text}${text.includes(reasonCode) ? "" : ` (${reasonCode})`}. Nothing was sent to GitHub.`,
  };
}
