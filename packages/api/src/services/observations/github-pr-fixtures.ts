/**
 * One GitHub `pull_request` payload, as the webhook and the Action both
 * receive it (the fields either map reads). Shared by the mapper's test, the
 * pglite door test and the parity tripwire (`scripts/pod-observation.webhook
 * .tripwire.test.ts`). Not shipped: only tests import it.
 */
export function githubPrPayload(
  over: {
    action?: string;
    merged?: boolean;
    fork?: boolean;
    createdAt?: string;
    number?: number;
  } = {}
): Record<string, any> {
  const repo = "Synap-core/backend";
  return {
    action: over.action ?? "opened",
    repository: { full_name: repo, default_branch: "main" },
    pull_request: {
      number: over.number ?? 77,
      title: "feat: github pr facts",
      body: "What\n\nPod session: 205ca21f-6ff6-4b59-a16a-0659a8530ea0\n",
      merged: over.merged ?? false,
      created_at: over.createdAt ?? "2026-12-18T10:00:00Z",
      updated_at: "2026-12-18T11:00:00Z",
      closed_at: "2026-12-18T12:00:00Z",
      merged_at: over.merged ? "2026-12-18T12:30:00Z" : null,
      merge_commit_sha: over.merged ? "c".repeat(40) : null,
      user: { login: "octo" },
      head: {
        sha: "b".repeat(40),
        ref: "feat/github-pr-facts",
        repo: { full_name: over.fork ? "someone/backend" : repo },
      },
      base: { ref: "main" },
    },
  };
}
