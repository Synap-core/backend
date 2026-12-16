/**
 * THE GITHUB PASS (design 2763e190 G2b, founder decision proposal 8439805b):
 * agents push as synap-pod[bot] with a token narrowed to one run, never with
 * the person's login.
 *
 *   GRANT  The person says "agents may push from my computers" and to which
 *          repositories (`user_preferences.agent_github_push`, 0539). Only the
 *          person writes it ({@link setAgentGithubPush}, behind
 *          `preferences.setAgentGithubPush`, which refuses every key).
 *   PASS   A worker run asks for its pass (`POST /api/hub/focus-sessions/:id/
 *          github-pass {process, epoch, repositories?}`). It is answered only
 *          for the LIVE CLAIMED run of the session (`checkLiveClaimedRun`): a
 *          stale epoch or a replaced run is RUN_SUPERSEDED. The repositories
 *          are the asked ones (default: all granted) intersected with the
 *          grant; the permissions are contents and pull requests, write.
 *   MINT   The pod asks its Control Plane (`POST /pods/:podId/github/
 *          installation-token`, pod-signed JWT of purpose `github`), which
 *          mints through the installation the person connected and checks
 *          the owner. A self-hosted pod is refused there (G2c later).
 *   TRAIL  One `github.pass_minted` event per pass: session, run, repositories,
 *          permissions, expiry. NEVER the token: the token is in the answer to
 *          the run and nowhere else (not stored, not logged).
 */

import { randomUUID } from "node:crypto";

import { createLogger } from "@synap-core/core";
import { controlPlaneBaseUrl } from "@synap-core/core/control-plane-url";
import type { AgentGithubPushGrant } from "@synap-core/types/preferences/model";
import {
  db,
  eq,
  events,
  podCpAuthHeaders,
  readPodEnrollment,
} from "@synap/database";
import { userPreferences } from "@synap/database/schema";

import { isSecureControlPlane } from "../renderers/control-plane-transport.js";
import {
  checkLiveClaimedRun,
  type RunFence,
} from "../focus-sessions/run-fence.js";

const logger = createLogger({ module: "github-pass" });

type Database = typeof db;

/** The event every pass writes (catalogued: `GITHUB_PASS_MINTED`). */
export const GITHUB_PASS_MINTED_EVENT_TYPE = "github.pass_minted";

/** The permissions a run's pass carries: push a branch and open its PR. */
export const GITHUB_PASS_PERMISSIONS = {
  contents: "write",
  pull_requests: "write",
} as const;

export const GITHUB_GRANT_MAX_REPOSITORIES = 20;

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

export type GithubPassRefusalCode =
  | "GITHUB_PUSH_NOT_GRANTED"
  | "GITHUB_REPOS_NOT_GRANTED"
  | "RUN_SUPERSEDED"
  | "RUN_NOT_CLAIMED"
  | "RUN_NOT_LIVE"
  | "SESSION_NOT_YOURS"
  | "GITHUB_POD_NOT_ENROLLED"
  | "GITHUB_NO_CONTROL_PLANE"
  | "GITHUB_MINT_REFUSED"
  | "GITHUB_MINT_FAILED";

export class GithubPassError extends Error {
  constructor(
    readonly status: 400 | 403 | 409 | 412 | 429 | 502 | 503,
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

/** The person's grant, or null when agents may not push. */
export async function readAgentGithubPush(
  userId: string,
  database: Database = db
): Promise<AgentGithubPushGrant | null> {
  const [row] = await database
    .select({ grant: userPreferences.agentGithubPush })
    .from(userPreferences)
    .where(eq(userPreferences.userId, userId))
    .limit(1);
  const grant = row?.grant ?? null;
  return grant &&
    Array.isArray(grant.repositories) &&
    grant.repositories.length > 0
    ? grant
    : null;
}

/**
 * Set (or with `null`, withdraw) the person's grant. The CALLER must already
 * be the signed-in person: this writes, it does not ask.
 */
export async function setAgentGithubPush(
  p: { userId: string; repositories: string[] | null; now?: Date },
  database: Database = db
): Promise<AgentGithubPushGrant | null> {
  let grant: AgentGithubPushGrant | null = null;
  if (p.repositories !== null) {
    const seen = new Set<string>();
    const repositories: string[] = [];
    for (const r of p.repositories) {
      const value = r.trim();
      if (!isGithubRepository(value)) {
        throw new GithubPassError(
          400,
          "GITHUB_REPOS_NOT_GRANTED",
          `"${value}" is not a GitHub repository (owner/name).`
        );
      }
      if (seen.has(value.toLowerCase())) continue;
      seen.add(value.toLowerCase());
      repositories.push(value);
    }
    if (
      repositories.length === 0 ||
      repositories.length > GITHUB_GRANT_MAX_REPOSITORIES
    ) {
      throw new GithubPassError(
        400,
        "GITHUB_REPOS_NOT_GRANTED",
        `Name 1 to ${GITHUB_GRANT_MAX_REPOSITORIES} repositories.`
      );
    }
    grant = {
      repositories,
      grantedAt: (p.now ?? new Date()).toISOString(),
    };
  }
  await database
    .insert(userPreferences)
    .values({ userId: p.userId, agentGithubPush: grant, updatedAt: new Date() })
    .onConflictDoUpdate({
      target: userPreferences.userId,
      set: { agentGithubPush: grant, updatedAt: new Date() },
    });
  return grant;
}

// ── The pass ────────────────────────────────────────────────────────────────

export interface GithubPass {
  token: string;
  expiresAt: string;
  repositories: string[];
  permissions: Record<string, string>;
}

/** The asked repositories within the grant (case-insensitive), or every granted one. */
export function passRepositories(
  grant: AgentGithubPushGrant,
  asked: string[] | undefined
): string[] {
  if (!asked) return grant.repositories;
  const granted = new Map(
    grant.repositories.map((r) => [r.toLowerCase(), r] as const)
  );
  const out: string[] = [];
  for (const r of asked) {
    const hit = granted.get(r.toLowerCase());
    if (hit && !out.includes(hit)) out.push(hit);
  }
  return out;
}

/**
 * Hand ONE live claimed run its GitHub pass. Throws {@link GithubPassError}
 * for every refusal; the token is returned and never written anywhere.
 */
export async function mintGithubPass(
  p: {
    sessionId: string;
    ownerId: string;
    agentUserId: string | null;
    apiKeyId: string;
    processKey: string;
    epoch: number;
    repositories?: string[];
    workspaceId?: string | null;
  },
  database: Database = db
): Promise<GithubPass> {
  const grant = await readAgentGithubPush(p.ownerId, database);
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
      ? await podCpAuthHeaders({
          purpose: "github",
          legacy: "internal-key",
          controlPlaneUrl: base,
        })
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

  let res: Response;
  try {
    res = await fetch(
      `${base.replace(/\/$/, "")}/pods/${encodeURIComponent(podId)}/github/installation-token`,
      {
        method: "POST",
        headers: { ...auth.headers, "content-type": "application/json" },
        body: JSON.stringify({
          podUserId: p.ownerId,
          repositories,
          permissions: GITHUB_PASS_PERMISSIONS,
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
    throw new GithubPassError(
      res.status === 429 ? 429 : res.status >= 500 ? 502 : 403,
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
  const pass: GithubPass = {
    token: body.token,
    expiresAt: body.expiresAt,
    repositories: Array.isArray(body.repositories)
      ? body.repositories.filter((r): r is string => typeof r === "string")
      : repositories,
    permissions:
      body.permissions && typeof body.permissions === "object"
        ? (body.permissions as Record<string, string>)
        : { ...GITHUB_PASS_PERMISSIONS },
  };

  // The trail, without the token. Best effort, like every audit append: the
  // Control Plane keeps its own line of the mint.
  await database
    .insert(events)
    .values({
      id: randomUUID(),
      timestamp: new Date(),
      type: GITHUB_PASS_MINTED_EVENT_TYPE,
      subjectId: p.sessionId,
      subjectType: "focus_session",
      userId: p.ownerId,
      source: "system",
      workspaceId: p.workspaceId ?? null,
      sessionId: p.sessionId,
      data: {
        agentUserId: p.agentUserId,
        process: p.processKey,
        epoch: p.epoch,
        repositories: pass.repositories,
        permissions: pass.permissions,
        expiresAt: pass.expiresAt,
      },
      metadata: {},
    })
    .catch((err: unknown) =>
      logger.warn(
        {
          sessionId: p.sessionId,
          err: err instanceof Error ? err.message : "unknown",
        },
        "github pass: event not recorded"
      )
    );
  return pass;
}
