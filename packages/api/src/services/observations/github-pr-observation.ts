/**
 * A GitHub `pull_request` webhook delivery, as the dev-loop observation the
 * GitHub Action (`scripts/pod-observation.mjs`) posts for the same event.
 *
 * Why the webhook says it too: a pod with a GitHub inbound source hears every
 * PR transition without any workflow in the repo. The two producers must name
 * ONE fact, so the fact key (`observationFactKey`, fact-key.ts) comes out
 * identical: the same type, repo, number and `occurredAt`, read off the
 * payload the same way. A tripwire (`scripts/pod-observation.webhook.tripwire
 * .test.ts`) pins this map to the Action's on fixture payloads.
 *
 * SCOPE: pull requests only. `ci.*` stays with the Action and the devbox,
 * which hold a token and the richer facts (the required-checks verdict, the
 * failing steps). A thin `ci.finished` from `workflow_run` would win the fact
 * key and shadow that rich one, so every other event maps to nothing.
 *
 * Pure: no I/O. `null` = nothing to record (another event, another action,
 * a payload that is not a PR).
 */
import { podSessionIdFromBody } from "@synap-core/types";

/** `data.source` of a fact heard through the webhook (the Action's is `github-actions`). */
export const GITHUB_WEBHOOK_SOURCE = "github-webhook";

const MAX_BODY = 65_536;
const MAX_TITLE = 512;

export interface GithubPrObservation {
  type: string;
  subjectRef: string;
  subjectType: "pull_request";
  occurredAt?: Date;
  data: Record<string, unknown>;
}

type Rec = Record<string, unknown>;

const rec = (v: unknown): Rec | undefined =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Rec) : undefined;
const str = (v: unknown): string | undefined =>
  typeof v === "string" && v ? v : undefined;

/** The contract's optional fields are absent, never null: drop the empties. */
function compact(data: Rec): Rec {
  return Object.fromEntries(Object.entries(data).filter(([, v]) => v != null));
}

/**
 * Is this delivery GitHub's? A source row records no host (the connect card's
 * host lives on the card, not the row; a hand-made source has none), so the
 * delivery says it: the event and delivery-id headers GitHub always sends and
 * its `GitHub-Hookshot/<id>` agent. The delivery already passed the source's
 * HMAC, so only the secret's holder (GitHub, or whoever the person gave it
 * to) can claim it.
 */
export function isGithubDelivery(
  header: (name: string) => string | undefined
): boolean {
  return Boolean(
    header("x-github-event")?.trim() &&
    header("x-github-delivery")?.trim() &&
    /^GitHub-Hookshot\//i.test(header("user-agent")?.trim() ?? "")
  );
}

/** The map, in the order the Action's `prObservation` applies it. */
export function githubPullRequestObservation(
  event: string | undefined,
  payload: unknown
): GithubPrObservation | null {
  if (event !== "pull_request") return null;
  const body = rec(payload);
  const pr = rec(body?.pull_request);
  const repository = rec(body?.repository);
  const repo = str(repository?.full_name);
  const action = str(body?.action);
  if (!body || !pr || !repo || !action) return null;
  const number = pr.number;
  if (typeof number !== "number") return null;

  const head = rec(pr.head);
  const base = rec(pr.base);
  const merged = pr.merged === true;
  // A fork's body is not carried: the pod reads a `Pod session:` line from a
  // fact's body when `sessionId` is absent, and a fork must not aim it.
  const headRepo = str(rec(head?.repo)?.full_name);
  const trusted = headRepo?.toLowerCase() === repo.toLowerCase();

  let type: string;
  let at: string | undefined;
  if (action === "opened" || action === "reopened") {
    type = "dev.pr_opened";
    at = str(action === "opened" ? pr.created_at : pr.updated_at);
  } else if (action === "closed") {
    type = merged ? "dev.pr_merged" : "dev.pr_closed";
    at = str(merged ? pr.merged_at : pr.closed_at);
  } else if (action === "enqueued") {
    // GitHub's payload has no enqueued_at: the PR's update is the entry.
    type = "dev.merge_queued";
    at = str(pr.updated_at);
  } else {
    return null;
  }

  // The Action's door coerces the string to a Date; a string it could not
  // read is refused there, so no fact (never a differently keyed one) here.
  let occurredAt: Date | undefined;
  if (at) {
    occurredAt = new Date(at);
    if (Number.isNaN(occurredAt.getTime())) return null;
  }

  const defaultBranch = str(repository?.default_branch);
  const baseRef = str(base?.ref);
  const prBody = str(pr.body);
  return {
    type,
    subjectRef: `${repo}#${number}`,
    subjectType: "pull_request",
    ...(occurredAt ? { occurredAt } : {}),
    data: compact({
      repo,
      number,
      url: `https://github.com/${repo}/pull/${number}`,
      sha: merged ? str(pr.merge_commit_sha) : str(head?.sha),
      branch: str(head?.ref),
      base: baseRef,
      intoDefault:
        defaultBranch && baseRef ? baseRef === defaultBranch : undefined,
      title: str(pr.title)?.slice(0, MAX_TITLE),
      body: trusted ? prBody?.slice(0, MAX_BODY) : undefined,
      sessionId: trusted ? podSessionIdFromBody(prBody) : undefined,
      action,
      merged,
      headSha: str(head?.sha),
      author: str(rec(pr.user)?.login),
      source: GITHUB_WEBHOOK_SOURCE,
    }),
  };
}
