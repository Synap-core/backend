/**
 * THE CODE PASS, by its GitHub adapter (design 2763e190 G2b, founder decision
 * proposal 8439805b; host-neutral names: Plan 3, document 388d5136, D1):
 * agents push as synap-pod[bot] with a token narrowed to one run, never with
 * the person's login.
 *
 *   GRANT  The person says "agents may push from my computers" and to which
 *          repositories, each on its code host
 *          (`user_preferences.agent_code_push`, 0591). Only the person writes
 *          it ({@link setAgentCodePush}, behind
 *          `preferences.setAgentCodePush`, which refuses every key).
 *   PASS   A worker run asks for its pass (`POST /api/hub/focus-sessions/:id/
 *          code-pass {process, epoch, repos?}`; `github-pass` is the same
 *          door in the words of the workers installed before it). It is answered only
 *          for the LIVE CLAIMED run of the session (`checkLiveClaimedRun`): a
 *          stale epoch or a replaced run is RUN_SUPERSEDED. The repositories
 *          are the asked ones (default: all granted) intersected with the
 *          grant; the permissions are contents and pull requests, write.
 *   MINT   The pod asks its Control Plane (`POST /pods/:podId/github/
 *          installation-token`, pod-signed JWT of purpose `github`), which
 *          mints through the installation the person connected and checks
 *          the owner. A self-hosted pod is refused there (G2c later).
 *   TRAIL  One `code.pass_minted` event per pass: session, run, repositories,
 *          permissions, expiry. NEVER the token: the token is in the answer to
 *          the run and nowhere else (not stored, not logged, not cached: the
 *          Hub write wrapper skips both doors, `SECRET_HUB_WRITE_PATHS`).
 *   LIMIT  At most `GITHUB_PASSES_PER_RUN_WINDOW` passes per (session, epoch)
 *          per `GITHUB_PASS_WINDOW_MS` (counted from the trail), else 429.
 *   WHY    A refusal with a HELD code (`heldCannotRunCode`: the cpCode's
 *          entry when the Control Plane gave one) is stored on the run's
 *          runner rows as why it cannot run (0557, `recordRunPassReason`),
 *          only while it is the session's live claimed run; a pass handed
 *          out or a transient refusal clears it. Needs-you and the session's
 *          "Who runs it" read it.
 *
 * A pass is NOT revoked when its run is fenced afterwards: a run that a newer
 * claim replaced keeps the token it already holds until it expires (GitHub
 * installation tokens live at most one hour). The fence stops it from getting
 * a NEW pass; the bot-PR rules (merge bot, the devbox gate) bound what it can
 * still push in that hour.
 */

import { createLogger } from "@synap-core/core";
import { controlPlaneBaseUrl } from "@synap-core/core/control-plane-url";
import {
  GITHUB_GRANT_MAX_REPOSITORIES,
  GITHUB_HOST,
  type AgentCodePushGrant,
  type CodeRepo,
} from "@synap-core/types/preferences/model";
import {
  cannotRunCodesClearedBy,
  heldCannotRunCode,
  type PodCannotRunCode,
} from "@synap-core/types/vocabulary";
import {
  and,
  count,
  db,
  drizzleSql,
  eq,
  inArray,
  podCpAuthHeaders,
  readPodEnrollment,
} from "@synap/database";
import { readEvents } from "@synap/database/read-events";
import { sessionRunners, userPreferences } from "@synap/database/schema";
import { dispatchOwed, oweEvent } from "@synap/events";

import { GITHUB_PASS_PERMISSIONS } from "../../connectors/github-app-permissions.js";
import { isSecureControlPlane } from "../renderers/control-plane-transport.js";
import {
  checkLiveClaimedRun,
  type RunFence,
} from "../focus-sessions/run-fence.js";
import { liftSessionBlocks } from "../focus-sessions/session-blocks.js";
import { recordRunPassReason } from "../focus-sessions/session-runners.js";

const logger = createLogger({ module: "github-pass" });

type Database = typeof db;

/** The event every pass writes (catalogued: `CODE_PASS_MINTED`). */
export const CODE_PASS_MINTED_EVENT_TYPE = "code.pass_minted";

/** One home: `@synap-core/types/preferences/model` (pod admin reads it too). */
export { GITHUB_GRANT_MAX_REPOSITORIES };

/** At most this many passes per run (session, epoch) per window (a token lives ≤ 1 h). */
export const GITHUB_PASSES_PER_RUN_WINDOW = 3;
export const GITHUB_PASS_WINDOW_MS = 50 * 60 * 1000;

const GITHUB_NAME = /^[A-Za-z0-9](?:[A-Za-z0-9._-]{0,99})$/;

/** `owner/name`, both GitHub names (no path, no dot segment). */
export function isGithubRepository(value: string): boolean {
  const parts = value.split("/");
  return (
    parts.length === 2 &&
    GITHUB_NAME.test(parts[0]!) &&
    GITHUB_NAME.test(parts[1]!) &&
    parts[1] !== "." &&
    parts[1] !== ".."
  );
}

const CP_TIMEOUT_MS = 15_000;

/** The pod's refusal codes come from the one cannot-run vocabulary (`@synap-core/types/vocabulary`). */
export type GithubPassRefusalCode = PodCannotRunCode;

export class GithubPassError extends Error {
  constructor(
    readonly status: 400 | 403 | 409 | 412 | 424 | 429 | 502 | 503,
    readonly code: GithubPassRefusalCode,
    message: string,
    /** RUN_SUPERSEDED: the fence, when one replaced the run. */
    readonly fence: RunFence | null = null,
    /** GITHUB_MINT_REFUSED: the Control Plane's own code. */
    readonly cpCode: string | null = null
  ) {
    super(message);
    this.name = "GithubPassError";
  }
}

// ── The grant (person-only) ────────────────────────────────────────────────

/**
 * The person's grant, or null when agents may not push.
 *
 * The version before 0591 writes the old column only, and may serve after it
 * (an update being tried, or rolled back). So the old column decides: null
 * there is "not allowed", and one written at another time than the new column
 * is the person's later word.
 */
export async function readAgentCodePush(
  userId: string,
  database: Database = db
): Promise<AgentCodePushGrant | null> {
  const [row] = await database
    .select({
      grant: userPreferences.agentCodePush,
      old: userPreferences.agentGithubPush,
    })
    .from(userPreferences)
    .where(eq(userPreferences.userId, userId))
    .limit(1);
  const old = row?.old;
  if (!old || !Array.isArray(old.repositories) || !old.repositories.length) {
    return null;
  }
  if (row.grant && row.grant.grantedAt === old.grantedAt) return row.grant;
  return {
    repos: old.repositories.map((repo) => ({ host: GITHUB_HOST, repo })),
    grantedAt: old.grantedAt,
  };
}

/** The door the grant is (`CANNOT_RUN_DOORS`): the codes it clears come from the vocabulary. */
export const GITHUB_GRANT_DOOR = "pod-admin:settings/review#github-push";

/**
 * Set (or with `null`, withdraw) the person's grant. The CALLER must already
 * be the signed-in person: this writes, it does not ask. A grant written is
 * the person using its door: every stored cannot-run reason of their runs
 * that this door clears (`cannotRunCodesClearedBy`) stops holding, in one
 * bounded UPDATE (the person's rows that hold a reason, a partial index).
 */
export async function setAgentCodePush(
  p: { userId: string; repos: CodeRepo[] | null; now?: Date },
  database: Database = db
): Promise<AgentCodePushGrant | null> {
  let grant: AgentCodePushGrant | null = null;
  if (p.repos !== null) {
    const seen = new Set<string>();
    const repos: CodeRepo[] = [];
    for (const r of p.repos) {
      const value = r.repo.trim();
      if (r.host !== GITHUB_HOST || !isGithubRepository(value)) {
        throw new GithubPassError(
          400,
          "GITHUB_REPOS_NOT_GRANTED",
          `"${value}" on "${r.host}" is not a GitHub repository (owner/name on ${GITHUB_HOST}).`
        );
      }
      if (seen.has(value.toLowerCase())) continue;
      seen.add(value.toLowerCase());
      repos.push({ host: GITHUB_HOST, repo: value });
    }
    if (repos.length === 0 || repos.length > GITHUB_GRANT_MAX_REPOSITORIES) {
      throw new GithubPassError(
        400,
        "GITHUB_REPOS_NOT_GRANTED",
        `Name 1 to ${GITHUB_GRANT_MAX_REPOSITORIES} repositories.`
      );
    }
    grant = { repos, grantedAt: (p.now ?? new Date()).toISOString() };
  }
  // Both columns, always: a pod rolled back past 0591 reads the old one, and
  // readAgentCodePush reads it as the later word.
  const written = {
    agentCodePush: grant,
    agentGithubPush: grant && {
      repositories: grant.repos.map((r) => r.repo),
      grantedAt: grant.grantedAt,
    },
    updatedAt: new Date(),
  };
  await database
    .insert(userPreferences)
    .values({ userId: p.userId, ...written })
    .onConflictDoUpdate({ target: userPreferences.userId, set: written });
  if (grant) await clearGrantReasons(p.userId, database);
  return grant;
}

// ── The pod's Control Plane, for GitHub ────────────────────────────────────

/**
 * The pod's Control Plane and the pod-signed headers (purpose `github`) for a
 * GitHub call: ONE home, used by the pass and the code-host doors
 * (`code-host.ts`). Throws {@link GithubPassError} GITHUB_NO_CONTROL_PLANE
 * (no secure Control Plane) or GITHUB_POD_NOT_ENROLLED (no enrolled key: the
 * Control Plane answers a pod-signed token only, never a legacy credential).
 */
export async function githubControlPlane(): Promise<{
  /** The Control Plane's origin, no trailing slash. */
  base: string;
  podId: string;
  headers: Record<string, string>;
}> {
  const base = controlPlaneBaseUrl();
  if (!base || !isSecureControlPlane(base)) {
    throw new GithubPassError(
      503,
      "GITHUB_NO_CONTROL_PLANE",
      "This pod has no secure Control Plane to mint GitHub tokens."
    );
  }
  let podId: string | null = null;
  let auth: Awaited<ReturnType<typeof podCpAuthHeaders>> = null;
  try {
    podId = readPodEnrollment()?.podId ?? null;
    auth = podId
      ? await podCpAuthHeaders({ purpose: "github", controlPlaneUrl: base })
      : null;
  } catch {
    auth = null;
  }
  // The Control Plane mints for a pod-signed token only.
  if (!podId || !auth || auth.via !== "pod-jwt") {
    throw new GithubPassError(
      412,
      "GITHUB_POD_NOT_ENROLLED",
      "This pod has no enrolled key, so its Control Plane will not mint GitHub tokens for it."
    );
  }
  return { base: base.replace(/\/$/, ""), podId, headers: auth.headers };
}

/**
 * The pod's status for a Control Plane refusal. A refusal the Control Plane
 * DECIDED (it answered a JSON error code, even on a 503 such as
 * GITHUB_MINT_DISABLED) is a failed dependency the caller can act on: 424
 * keeps `cpCode` past the egress sanitizer, which rewrites every 5xx body. A
 * 5xx with no code (a crash, a proxy page) stays 502; a 429 stays 429; any
 * other refusal is 403.
 */
export function cpRefusalStatus(
  status: number,
  cpCode: string | null
): 403 | 424 | 429 | 502 {
  return status === 429 ? 429 : status >= 500 ? (cpCode ? 424 : 502) : 403;
}

/**
 * The person used the grant's door: their runs' reasons it clears no longer
 * hold (0557), and their sessions blocked on those codes are unblocked, in one
 * transaction. The next pass decides again. Never fails the grant.
 */
async function clearGrantReasons(
  userId: string,
  database: Database
): Promise<void> {
  try {
    const codes = cannotRunCodesClearedBy(GITHUB_GRANT_DOOR);
    const owed = await database.transaction(async (tx) => {
      await tx
        .update(sessionRunners)
        .set({ reasonCode: null })
        .where(
          and(
            eq(sessionRunners.userId, userId),
            inArray(sessionRunners.reasonCode, codes)
          )
        );
      return liftSessionBlocks(tx, {
        ownerId: userId,
        match: { codes },
        cause: "door_used",
      });
    });
    if (owed.length > 0) await dispatchOwed(owed);
  } catch (err) {
    logger.warn(
      { err: err instanceof Error ? err.message : "unknown" },
      "github grant: stored cannot-run reasons not cleared"
    );
  }
}

// ── The token request (the ONE Control Plane client for GitHub tokens) ─────

/**
 * What a token is for. `push`: the permissions named, at `read` or `write`
 * (the CP allows contents and pull requests). `read` (CP slice CP3): `read`
 * levels only, of contents, pull requests, checks, actions, statuses and
 * issues, counted on its own budget.
 */
export type GithubTokenPurpose = "push" | "read";

/**
 * Ask the pod's Control Plane for ONE installation token narrowed to these
 * repositories (1 to 20, one owner) and permissions, minted only from the
 * person's verified connection (`code_host_connections`). The one client of
 * `POST /pods/:id/github/installation-token`: the run's pass below and the
 * `code-host://` credential (`connectors/code-host-credential.ts`). A push
 * names no `purpose` (absent is push, the contract before CP3); a read names
 * `purpose: "read"`. Throws {@link GithubPassError}: GITHUB_MINT_REFUSED with
 * the Control Plane's own code (`cpCode`: CODE_HOST_NOT_CONNECTED,
 * GITHUB_MINT_DISABLED, GITHUB_MINT_RATE_LIMITED...), GITHUB_MINT_FAILED when
 * it did not answer or answered no token. The token is returned, never
 * written or logged here.
 */
export async function requestInstallationToken(ask: {
  podUserId: string;
  sessionId?: string;
  purpose: GithubTokenPurpose;
  repositories: string[];
  permissions: Readonly<Record<string, string>>;
}): Promise<GithubPass> {
  const cp = await githubControlPlane();
  let res: Response;
  try {
    res = await fetch(
      `${cp.base}/pods/${encodeURIComponent(cp.podId)}/github/installation-token`,
      {
        method: "POST",
        headers: { ...cp.headers, "content-type": "application/json" },
        body: JSON.stringify({
          podUserId: ask.podUserId,
          ...(ask.sessionId ? { sessionId: ask.sessionId } : {}),
          ...(ask.purpose === "read" ? { purpose: "read" } : {}),
          repositories: ask.repositories,
          permissions: ask.permissions,
        }),
        signal: AbortSignal.timeout(CP_TIMEOUT_MS),
      }
    );
  } catch {
    throw new GithubPassError(
      502,
      "GITHUB_MINT_FAILED",
      "The Control Plane did not answer. Retry later."
    );
  }
  const body = (await res.json().catch(() => null)) as {
    token?: unknown;
    expiresAt?: unknown;
    repositories?: unknown;
    permissions?: unknown;
    code?: unknown;
    error?: unknown;
  } | null;
  if (!res.ok) {
    const cpCode = typeof body?.code === "string" ? body.code : null;
    const status = cpRefusalStatus(res.status, cpCode);
    throw new GithubPassError(
      status,
      "GITHUB_MINT_REFUSED",
      `The Control Plane refused the GitHub token${cpCode ? ` (${cpCode})` : ""}${
        typeof body?.error === "string" ? `: ${body.error}` : "."
      }`,
      null,
      cpCode
    );
  }
  if (
    typeof body?.token !== "string" ||
    !body.token ||
    typeof body.expiresAt !== "string"
  ) {
    throw new GithubPassError(
      502,
      "GITHUB_MINT_FAILED",
      "The Control Plane's answer carries no token."
    );
  }
  return {
    token: body.token,
    expiresAt: body.expiresAt,
    repositories: Array.isArray(body.repositories)
      ? body.repositories.filter((r): r is string => typeof r === "string")
      : ask.repositories,
    permissions:
      body.permissions && typeof body.permissions === "object"
        ? (body.permissions as Record<string, string>)
        : { ...ask.permissions },
  };
}

// ── The pass ────────────────────────────────────────────────────────────────

/** The username git signs in with beside an installation token. */
export const GITHUB_TOKEN_USERNAME = "x-access-token";

export interface GithubPass {
  token: string;
  expiresAt: string;
  repositories: string[];
  permissions: Record<string, string>;
}

/** The asked GitHub repositories within the grant (case-insensitive), or every granted one. */
export function passRepositories(
  grant: AgentCodePushGrant,
  asked: string[] | undefined
): string[] {
  const names = grant.repos
    .filter((r) => r.host === GITHUB_HOST)
    .map((r) => r.repo);
  if (!asked) return names;
  const granted = new Map(names.map((r) => [r.toLowerCase(), r] as const));
  const out: string[] = [];
  for (const r of asked) {
    const hit = granted.get(r.toLowerCase());
    if (hit && !out.includes(hit)) out.push(hit);
  }
  return out;
}

interface PassAsk {
  sessionId: string;
  ownerId: string;
  agentUserId: string | null;
  apiKeyId: string;
  processKey: string;
  epoch: number;
  repositories?: string[];
  workspaceId?: string | null;
}

/**
 * Hand ONE live claimed run its GitHub pass. Throws {@link GithubPassError}
 * for every refusal; the token is returned and never written anywhere.
 * Records on the run why it cannot run (WHY, in the header): the held code
 * of a refusal, or none once a pass is handed out or a refusal is transient.
 */
export async function mintGithubPass(
  p: PassAsk,
  database: Database = db
): Promise<GithubPass> {
  const run = {
    sessionId: p.sessionId,
    ownerId: p.ownerId,
    apiKeyId: p.apiKeyId,
    processKey: p.processKey,
    epoch: p.epoch,
  };
  let pass: GithubPass;
  try {
    pass = await mintPass(p, database);
  } catch (err) {
    if (err instanceof GithubPassError) {
      await recordRunPassReason(
        {
          ...run,
          agentUserId: p.agentUserId,
          code: heldCannotRunCode(err.code, err.cpCode),
        },
        database
      );
    }
    throw err;
  }
  await recordRunPassReason({ ...run, code: null }, database);
  return pass;
}

async function mintPass(p: PassAsk, database: Database): Promise<GithubPass> {
  const grant = await readAgentCodePush(p.ownerId, database);
  if (!grant) {
    throw new GithubPassError(
      403,
      "GITHUB_PUSH_NOT_GRANTED",
      "The person has not allowed agents to push to GitHub. They can allow it in pod admin; until then, do not push."
    );
  }
  const run = await checkLiveClaimedRun({
    sessionId: p.sessionId,
    ownerId: p.ownerId,
    agentUserId: p.agentUserId,
    apiKeyId: p.apiKeyId,
    processKey: p.processKey,
    epoch: p.epoch,
    database,
  });
  switch (run.status) {
    case "live":
      break;
    case "superseded":
      throw new GithubPassError(
        409,
        "RUN_SUPERSEDED",
        "This run no longer holds the session. Stop now: do not retry, do not push.",
        run.fence
      );
    case "not_yours":
      throw new GithubPassError(
        403,
        "SESSION_NOT_YOURS",
        "This session is not this key's person's, has ended, or does not have this agent on it."
      );
    case "not_claimed":
      throw new GithubPassError(
        409,
        "RUN_NOT_CLAIMED",
        "This run never claimed the session (run-claim), so it gets no GitHub pass."
      );
    case "not_live":
      throw new GithubPassError(
        409,
        "RUN_NOT_LIVE",
        "This run has ended or stopped reporting, so it gets no GitHub pass."
      );
  }

  const repositories = passRepositories(grant, p.repositories);
  if (repositories.length === 0) {
    throw new GithubPassError(
      403,
      "GITHUB_REPOS_NOT_GRANTED",
      "None of these repositories is one the person allowed agents to push to."
    );
  }
  // One token is one installation, so one owner. A grant across owners is
  // fine; a pass names the owner's repositories it needs.
  const owners = new Set(
    repositories.map((r) => r.split("/")[0]!.toLowerCase())
  );
  if (owners.size > 1) {
    throw new GithubPassError(
      400,
      "GITHUB_REPOS_ONE_OWNER",
      `One pass covers repositories of one owner. Ask with repositories: [...] naming those of one owner (allowed: ${repositories.join(", ")}).`
    );
  }

  // The run's passes in the window, from the trail, through the event-log
  // read door (bounded by time: events is a hypertable).
  const since = new Date(Date.now() - GITHUB_PASS_WINDOW_MS);
  const [recent] = await readEvents(
    { since, types: [CODE_PASS_MINTED_EVENT_TYPE] },
    (ev) =>
      database
        .select({ n: count() })
        .from(ev.from)
        .where(
          and(
            ev.where,
            eq(ev.c.sessionId, p.sessionId),
            drizzleSql`(${ev.c.data} ->> 'epoch') = ${String(p.epoch)}`
          )
        )
  );
  if (Number(recent?.n ?? 0) >= GITHUB_PASSES_PER_RUN_WINDOW) {
    throw new GithubPassError(
      429,
      "GITHUB_PASS_RATE_LIMITED",
      `This run already got ${GITHUB_PASSES_PER_RUN_WINDOW} GitHub passes in the last ${GITHUB_PASS_WINDOW_MS / 60_000} minutes; a pass lasts up to an hour. Reuse the one you hold.`
    );
  }

  const pass = await requestInstallationToken({
    podUserId: p.ownerId,
    sessionId: p.sessionId,
    purpose: "push",
    repositories,
    permissions: GITHUB_PASS_PERMISSIONS,
  });

  // The trail, without the token: the pass writes nothing else to the pod, so
  // its fact is owed in a transaction of its own and delivered at once (the
  // next ask counts it). Best effort, like every audit append: the Control
  // Plane keeps its own line of the mint.
  try {
    const owed = await database.transaction((tx) =>
      oweEvent(tx, {
        type: CODE_PASS_MINTED_EVENT_TYPE,
        subjectType: "focus_session",
        subjectId: p.sessionId,
        action: "pass_minted",
        userId: p.ownerId,
        workspaceId: p.workspaceId ?? null,
        sessionId: p.sessionId,
        source: "system",
        data: {
          agentUserId: p.agentUserId,
          process: p.processKey,
          epoch: p.epoch,
          host: GITHUB_HOST,
          repos: pass.repositories,
          permissions: pass.permissions,
          expiresAt: pass.expiresAt,
        },
        delivery: "log",
      })
    );
    await dispatchOwed(owed);
  } catch (err) {
    logger.warn(
      {
        sessionId: p.sessionId,
        err: err instanceof Error ? err.message : "unknown",
      },
      "github pass: event not recorded"
    );
  }
  return pass;
}
