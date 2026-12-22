/**
 * The GitHub App permissions a run's pass asks the Control Plane for (design
 * 2763e190 G2b, `services/github/github-pass.ts`): push a branch and open its
 * change for review. These are GitHub's own permission names, so they live
 * with the provider adapters, outside the generic layers the agnostic-backend
 * tripwire scans. The CP allows only these two (`ALLOWED_GITHUB_PERMISSIONS`
 * in control-plane-api).
 */
export const GITHUB_PASS_PERMISSIONS = {
  contents: "write",
  pull_requests: "write",
} as const;

/**
 * A read pass (`purpose: "read"`, CP slice CP3): every permission the CP lets
 * a read name (`ALLOWED_GITHUB_READ_PERMISSIONS`), at `read`, the only level
 * it accepts there. Read by the `code-host://` credential
 * (`code-host-credential.ts`).
 */
export const GITHUB_READ_PASS_PERMISSIONS = {
  contents: "read",
  pull_requests: "read",
  checks: "read",
  actions: "read",
  statuses: "read",
  issues: "read",
} as const;

/**
 * The permission ONE GitHub write needs, read from its path (GitHub's
 * fine-grained permission per endpoint), or null when this pod does not know
 * it: the call is then refused, never sent with a wider token.
 *
 *   PUT  /repos/o/r/pulls/n/merge        contents: write
 *   ...  /repos/o/r/pulls[/...]          pull_requests: write
 *   POST /repos/o/r/issues/n/comments    pull_requests: write (GitHub takes
 *        issues OR pull requests write; a push pass may name only the latter,
 *        so a comment on an issue that is not a pull request is refused by
 *        GitHub until the CP lets a push name `issues`)
 *   ...  /repos/o/r/issues[/...]         issues: write (the CP refuses it on a
 *        push today: GITHUB_MINT_INVALID, surfaced as such)
 *   ...  /repos/o/r/contents|git/...     contents: write
 *   POST /graphql                        pull_requests: write (the one GraphQL
 *        write the catalog makes: mark a pull request ready for review)
 */
export function githubWritePermissions(
  path: string
): Record<string, "write"> | null {
  const bare = path.split(/[?#]/, 1)[0]!;
  if (bare === "/graphql") return { pull_requests: "write" };
  const rest = /^\/repos\/[^/]+\/[^/]+(\/.*)?$/.exec(bare)?.[1] ?? null;
  if (rest === null) return null;
  if (/^\/pulls\/[^/]+\/merge$/.test(rest)) return { contents: "write" };
  if (/^\/pulls(\/|$)/.test(rest)) return { pull_requests: "write" };
  if (/^\/issues\/[^/]+\/comments$/.test(rest)) {
    return { pull_requests: "write" };
  }
  if (/^\/issues(\/|$)/.test(rest)) return { issues: "write" };
  if (/^\/(contents|git)(\/|$)/.test(rest)) return { contents: "write" };
  return null;
}
