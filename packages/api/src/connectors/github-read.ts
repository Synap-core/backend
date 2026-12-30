/**
 * ONE READ of a GitHub repository as a person, with their own verified
 * connection (`code-host://github`, a read-only token minted per repository).
 * Shared by what the pod proves about a commit (`github-commit-proof.ts`) and
 * what it asks about a change (`github-change.ts`).
 *
 * The address is built from `owner/name` and the caller's path only, on
 * GitHub's own host, and no redirect is followed: a renamed repository is not
 * the one named. A repository the connection does not cover gets no token, so
 * nothing is sent to GitHub about it.
 */
import { safePublicFetch } from "@synap/shared-utils";
import { codeHostToken, GITHUB_API_BASE_URL } from "./code-host-credential.js";

const TRANSIENT_CLASSES: ReadonlySet<string> = new Set([
  "transient",
  "rate_limited",
  "provider",
]);

/** GitHub (or its token) said no; `transient`: asking again later may work. */
export class GithubUnreadable extends Error {
  constructor(
    message: string,
    readonly transient: boolean
  ) {
    super(message);
    this.name = "GithubUnreadable";
  }
}

/** Throws {@link GithubUnreadable}, or what the network threw. */
export async function readGithubRepository<T>(
  who: { userId: string; repo: string },
  rest: string,
  signal: AbortSignal
): Promise<T> {
  const path = `/repos/${who.repo}${rest}`;
  const pass = await codeHostToken({
    userId: who.userId,
    method: "GET",
    path,
  });
  if (!pass.ok) {
    throw new GithubUnreadable(
      `The pod cannot read ${who.repo} on GitHub: ${pass.result.error}`,
      TRANSIENT_CLASSES.has(pass.result.errorClass ?? "")
    );
  }
  const res = await safePublicFetch(`${GITHUB_API_BASE_URL}${path}`, {
    headers: {
      Authorization: `Bearer ${pass.token}`,
      Accept: "application/vnd.github+json",
      "User-Agent": "synap-pod",
    },
    signal,
  });
  if (!res.ok) {
    throw new GithubUnreadable(
      `GitHub answered ${res.status} for ${who.repo}${rest.split("?")[0]}.`,
      // GitHub says 403 for a spent budget as well as 429.
      res.status >= 500 || res.status === 429 || res.status === 403
    );
  }
  return (await res.json()) as T;
}
