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
