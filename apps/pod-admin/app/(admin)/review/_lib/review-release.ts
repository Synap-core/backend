/**
 * What a Releases row says about its commit (`dev.deploy_approval`): the step
 * (push, publish or deploy), the repo, the branch or target, the short
 * commit, a link to the commit when the repo is a GitHub slug, and the gate
 * result the agent filed. Pure: the row only draws this.
 *
 * Read through the shared heading reader (`describeDevDeployProposal`, the
 * words every surface uses); only the link and the gate are read here.
 *
 * The link is built, never copied: `https://github.com/<owner>/<name>/commit/
 * <sha>` from an owner and a name that match GitHub's own character sets and
 * a hex sha. A repo that is a local path, has other characters, or a commit
 * that is not hex gets NO link, so a payload an agent wrote cannot point the
 * row anywhere else (the payload is the agent's text, not ours).
 *
 * An approval only records the yes: it never runs the deploy (the pod does
 * not run `deployCommand`). The row says so.
 */

import {
  DEV_DEPLOY_APPROVAL_TYPE,
  describeDevDeployProposal,
  type DevDeployStep,
  withoutRepoNote,
} from "@synap-core/types/proposals/dev-deploy";

export interface ReleaseFacts {
  /** What approving lets happen; null when the payload names none. */
  step: DevDeployStep | null;
  repo: string;
  branch: string;
  /** Where it goes, when that says more than the branch. */
  target: string | null;
  /** The commit, abbreviated to 8. */
  commit: string;
  /** The commit on GitHub, or null when the repo is not a slug. */
  commitUrl: string | null;
  /** The agent's gate result; null when the payload carries none. */
  gate: { passed: boolean; summary: string | null } | null;
}

const OWNER = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;
const NAME = /^[A-Za-z0-9._-]{1,100}$/;
const SHA = /^[0-9a-fA-F]{7,64}$/;

/**
 * The commit's GitHub URL for a repo slug and a sha, or null. `owner/name`
 * only: a path, a URL, a slug with a third part or with dot segments is not
 * linked.
 */
export function githubCommitUrl(repo: string, sha: string): string | null {
  const parts = repo.trim().split("/");
  if (parts.length !== 2) return null;
  const [owner, rawName] = parts as [string, string];
  const name = rawName.replace(/\.git$/, "");
  if (!OWNER.test(owner) || !NAME.test(name)) return null;
  if (name === "." || name === "..") return null;
  if (!SHA.test(sha)) return null;
  return `https://github.com/${owner}/${name}/commit/${sha.toLowerCase()}`;
}

function rec(v: unknown): Record<string, unknown> | null {
  return v && typeof v === "object" && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : null;
}

/** The release facts of a proposal, or null when it is not a readable deploy approval. */
export function releaseFactsOf(p: {
  proposalType?: string | null;
  data?: unknown;
}): ReleaseFacts | null {
  if (p.proposalType !== DEV_DEPLOY_APPROVAL_TYPE) return null;
  const heading = describeDevDeployProposal(p);
  if (!heading) return null;
  const data = rec(p.data);
  const sha = typeof data?.commitSha === "string" ? data.commitSha.trim() : "";
  const repoRaw = typeof data?.repo === "string" ? data.repo.trim() : "";
  // `Synap-core/app-bases (synap-app, apps/devplane)`: the slug is the part
  // before the note.
  const slug = withoutRepoNote(repoRaw).trim();
  const report = rec(data?.gateReport);
  const summary =
    typeof report?.summary === "string" && report.summary.trim()
      ? report.summary.trim()
      : null;
  return {
    step: heading.step,
    repo: heading.repo,
    branch: heading.branch,
    target: heading.target,
    commit: heading.commit,
    commitUrl: githubCommitUrl(slug, sha),
    gate:
      typeof report?.passed === "boolean"
        ? { passed: report.passed, summary }
        : null,
  };
}
