/**
 * WHAT GITHUB ITSELF SAYS ABOUT A COMMIT, before a hands-off window answers a
 * deploy approval (founder, 25 Dec 2026; pod document 8152600d). Read with the
 * person's own verified connection (`code-host://github`, a read-only token
 * minted per call): the filing agent's report is not asked.
 *
 * `ok` means all of these, read now, for the exact commit:
 *   REQUIRED  the checks the repository's DEFAULT branch requires (rulesets and
 *             branch protection; never the branch the filing names). None
 *             required = nothing proves it = no.
 *   PASSED    the latest run of each is `completed` + `success`, by the app
 *             the rule pins. GitHub lets a skipped or neutral required check
 *             through; this does not (a draft skips its suites). A commit
 *             STATUS never counts as a pass: any push token can write one.
 *   NOTHING RED  no other check or status on the commit failed.
 *   THE SAME COMMIT  a merge names the commit and what it lands on:
 *             `git push <remote> <sha>:<default>`, or `gh pr merge <n>
 *             --match-head-commit <sha>` on an open, non-draft change whose
 *             head is that commit. It holds the default branch's tip, so what
 *             was tested is what lands (a merge queue tests that itself), and
 *             it does not edit `.github/`, which would let it write its own
 *             checks. A publish or a deploy ships a commit already on the
 *             default branch, and its command names no other.
 *   WHAT SHIPS  the changed files come back in full (a merge: against the
 *             default branch; a publish or deploy: since the commit last
 *             approved for that place), so the window judges them itself.
 *
 * Everything else, a read that fails or a list too long to read included, is
 * `ok: false` with the reason. It never throws.
 *
 * DOES NOT SEE: a commit that weakens its own tests outside `.github/`, an
 * agent that runs another command than the one it filed, or a check run forged
 * by a workflow on another branch (it reports as the same app).
 */
import { safePublicFetch } from "@synap/shared-utils";
import { codeHostToken, GITHUB_API_BASE_URL } from "./code-host-credential.js";

export interface ChangedFile {
  filename: string;
  previous_filename?: string;
  /** The change itself; GitHub leaves it out for a large or binary file. */
  patch?: string;
}

/** `files`: everything that would ship, for the caller to judge. */
export type CommitProof =
  | { ok: true; checks: string[]; files: ChangedFile[] }
  | { ok: false; reason: string };

export interface CommitProofAsk {
  /** The person whose GitHub connection reads. */
  userId: string;
  /** `owner/name`. */
  repo: string;
  /** A full commit id. */
  commitSha: string;
  action: "merge" | "publish" | "deploy";
  command: string;
  /**
   * Publish and deploy: the commit last approved for the same place. What ships
   * is everything since it. Null = unknown, so nothing says what ships.
   */
  since: string | null;
}

const TIMEOUT_MS = 15_000;
/** GitHub's largest page. A longer list is not read: it waits. */
const PAGE = 100;
/** GitHub lists at most this many files of a comparison. */
const COMPARE_MAX_FILES = 300;

class Unproven extends Error {}

interface RequiredCheck {
  name: string;
  /** The app that must report it; null = any app. */
  appId: number | null;
}
interface CheckRun {
  id: number;
  name: string;
  status: string;
  conclusion: string | null;
  app: { id: number } | null;
}

export async function proveCommitOnGithub(
  ask: CommitProofAsk
): Promise<CommitProof> {
  try {
    return { ok: true, ...(await prove(ask)) };
  } catch (err) {
    return {
      ok: false,
      reason:
        err instanceof Unproven
          ? err.message
          : "GitHub could not be read, so the commit's checks are not proven.",
    };
  }
}

async function prove(
  ask: CommitProofAsk
): Promise<{ checks: string[]; files: ChangedFile[] }> {
  const sha = ask.commitSha.toLowerCase();
  const signal = AbortSignal.timeout(TIMEOUT_MS);
  const read = <T>(path: string) => readGithub<T>(ask, path, signal);

  const { default_branch: base } = await read<{ default_branch: string }>("");
  if (!base) throw new Unproven("GitHub names no default branch.");
  const change = landing(ask, sha, base);

  const branch = encodeURIComponent(base);
  const [rules, protectedBranch, runs, statuses, compared, pull] =
    await Promise.all([
      read<BranchRule[]>(`/rules/branches/${branch}?per_page=${PAGE}`),
      read<ProtectedBranch>(`/branches/${branch}`),
      read<{ total_count: number; check_runs: CheckRun[] }>(
        `/commits/${sha}/check-runs?filter=latest&per_page=${PAGE}`
      ),
      read<{
        total_count: number;
        statuses: Array<{ context: string; state: string }>;
      }>(`/commits/${sha}/status?per_page=${PAGE}`),
      read<Comparison>(`/compare/${branch}...${sha}?per_page=1`),
      change === null
        ? null
        : read<{
            state: string;
            draft: boolean;
            head: { sha: string };
            base: { ref: string };
          }>(`/pulls/${change}`),
    ]);
  if (
    rules.length >= PAGE ||
    runs.total_count !== runs.check_runs.length ||
    statuses.total_count !== statuses.statuses.length
  ) {
    throw new Unproven("GitHub lists more rules or checks than the pod reads.");
  }

  if (
    pull &&
    !(
      pull.state === "open" &&
      pull.draft === false &&
      pull.head.sha.toLowerCase() === sha &&
      pull.base.ref === base
    )
  ) {
    throw new Unproven(
      `#${change} is not an open, non-draft change of this commit into ${base}.`
    );
  }
  const queued = pull !== null && rules.some((r) => r.type === "merge_queue");
  assertPlace(ask.action, compared, base, queued);
  const files = readableFiles(
    ask.action === "merge" ? compared : await sinceLastApproved(ask, sha, read)
  );

  const required = requiredChecks(rules, protectedBranch);
  if (required.length === 0) {
    throw new Unproven(
      `${base} requires no check on GitHub, so nothing proves the commit.`
    );
  }
  assertGreen(required, latestRuns(runs.check_runs), statuses.statuses);
  return { checks: [...new Set(required.map((r) => r.name))], files };
}

/**
 * What a publish or a deploy ships: everything between the commit last approved
 * for that place and this one. A deploy runs the migrations in that range,
 * whoever merged them.
 */
async function sinceLastApproved(
  ask: CommitProofAsk,
  sha: string,
  read: <T>(path: string) => Promise<T>
): Promise<Comparison> {
  if (!ask.since) {
    throw new Unproven(
      `No earlier approved ${ask.action} to this same target, so the pod cannot see what this one ships.`
    );
  }
  const range = await read<Comparison>(
    `/compare/${ask.since.toLowerCase()}...${sha}?per_page=1`
  );
  if (range.behind_by !== 0) {
    throw new Unproven(
      `The commit does not hold the one last approved for this target: going back always waits for the person.`
    );
  }
  return range;
}

/** The whole list of changed files, or a refusal when it may be cut. */
function readableFiles(compared: Comparison): ChangedFile[] {
  const files = compared.files;
  if (!files || files.length >= COMPARE_MAX_FILES) {
    throw new Unproven("The commit changes more files than the pod can read.");
  }
  return files;
}

/** One read of the repository, or the reason it cannot be read. */
async function readGithub<T>(
  ask: CommitProofAsk,
  rest: string,
  signal: AbortSignal
): Promise<T> {
  const path = `/repos/${ask.repo}${rest}`;
  const pass = await codeHostToken({
    userId: ask.userId,
    method: "GET",
    path,
  });
  if (!pass.ok) {
    throw new Unproven(
      `The pod cannot read ${ask.repo} on GitHub: ${pass.result.error}`
    );
  }
  // No redirect is followed: a renamed repository is not the one named.
  const res = await safePublicFetch(`${GITHUB_API_BASE_URL}${path}`, {
    headers: {
      Authorization: `Bearer ${pass.token}`,
      Accept: "application/vnd.github+json",
      "User-Agent": "synap-pod",
    },
    signal,
  });
  if (!res.ok) {
    throw new Unproven(
      `GitHub answered ${res.status} for ${ask.repo}${rest.split("?")[0]}.`
    );
  }
  return (await res.json()) as T;
}

/**
 * Does the command ship THIS commit? Returns the number of the change it
 * merges, or null when it names none (a push, a publish, a deploy).
 */
function landing(
  ask: CommitProofAsk,
  sha: string,
  base: string
): number | null {
  const command = ask.command.trim();
  if (ask.action !== "merge") {
    const other = (command.match(/\b[0-9a-f]{7,64}\b/gi) ?? []).find(
      (id) =>
        /\d/.test(id) && /[a-f]/i.test(id) && !sha.startsWith(id.toLowerCase())
    );
    if (other) {
      throw new Unproven(`\`deployCommand\` names another commit (${other}).`);
    }
    return null;
  }
  const push =
    /^git\s+(?:-C\s+\S+\s+)?push\s+[\w.-]+\s+([0-9a-f]+):(?:refs\/heads\/)?(\S+)$/i.exec(
      command
    );
  if (push && push[1]!.toLowerCase() === sha && push[2] === base) return null;
  const merge = /^gh\s+pr\s+merge\s+(\d+)(?=\s)/.exec(command);
  const head = /\s--match-head-commit[ =]([0-9a-f]+)(?=\s|$)/i.exec(command);
  const repo = /\s(?:-R|--repo)[ =]?(\S+)/.exec(command);
  // It would land by itself later, maybe after the window ended.
  if (merge && /\s--auto\b/.test(command)) {
    throw new Unproven("`--auto` merges later, when the window may be over.");
  }
  if (
    merge &&
    head?.[1]?.toLowerCase() === sha &&
    (!repo || repo[1]!.toLowerCase() === ask.repo.toLowerCase())
  ) {
    return Number(merge[1]);
  }
  throw new Unproven(
    `\`deployCommand\` must name the commit it lands on ${base}: \`git push origin <sha>:${base}\`, or \`gh pr merge <number> --match-head-commit <sha>\`.`
  );
}

interface Comparison {
  ahead_by: number;
  behind_by: number;
  files?: ChangedFile[];
}

/** Is the commit where its action needs it, against the default branch? */
function assertPlace(
  action: CommitProofAsk["action"],
  compared: Comparison,
  base: string,
  queued: boolean
): void {
  if (action !== "merge") {
    if (compared.ahead_by !== 0) {
      throw new Unproven(
        `The commit is not on ${base}: only a commit that landed there is published or deployed.`
      );
    }
    return;
  }
  if (compared.behind_by !== 0 && !queued) {
    throw new Unproven(
      `The commit does not hold the latest ${base}, so its checks did not test what would land.`
    );
  }
  if (
    readableFiles(compared).some((f) =>
      [f.filename, f.previous_filename].some((n) => n?.startsWith(".github/"))
    )
  ) {
    throw new Unproven(
      "The commit changes `.github/`, so it can change its own checks."
    );
  }
}

interface BranchRule {
  type: string;
  parameters?: {
    required_status_checks?: Array<{
      context: string;
      integration_id?: number | null;
    }>;
  };
}
interface ProtectedBranch {
  protection?: {
    required_status_checks?: {
      contexts?: string[];
      checks?: Array<{ context: string; app_id?: number | null }>;
    };
  };
}

function requiredChecks(
  rules: BranchRule[],
  branch: ProtectedBranch
): RequiredCheck[] {
  const classic = branch.protection?.required_status_checks;
  // -1 is GitHub's "any app".
  const app = (id?: number | null) => (id && id > 0 ? id : null);
  return [
    ...rules
      .filter((r) => r.type === "required_status_checks")
      .flatMap((r) => r.parameters?.required_status_checks ?? [])
      .map((c) => ({ name: c.context, appId: app(c.integration_id) })),
    ...(classic?.checks ?? []).map((c) => ({
      name: c.context,
      appId: app(c.app_id),
    })),
    ...(classic?.contexts ?? []).map((name) => ({ name, appId: null })),
  ];
}

/** The newest run of each check: a re-run replaces the one before it. */
function latestRuns(runs: CheckRun[]): CheckRun[] {
  const latest = new Map<string, CheckRun>();
  for (const run of runs) {
    const key = `${run.app?.id ?? ""}\n${run.name}`;
    const seen = latest.get(key);
    if (!seen || run.id > seen.id) latest.set(key, run);
  }
  return [...latest.values()];
}

function assertGreen(
  required: RequiredCheck[],
  runs: CheckRun[],
  statuses: Array<{ context: string; state: string }>
): void {
  const red =
    runs.find(
      (r) =>
        r.status === "completed" &&
        !["success", "neutral", "skipped"].includes(r.conclusion ?? "")
    )?.name ??
    statuses.find((s) => s.state === "failure" || s.state === "error")?.context;
  if (red) throw new Unproven(`"${red}" did not pass on GitHub.`);
  for (const check of required) {
    const mine = runs.filter(
      (r) =>
        r.name === check.name &&
        (check.appId === null || r.app?.id === check.appId)
    );
    if (mine.length === 0) {
      throw new Unproven(
        `The required check "${check.name}" has not run on this commit.`
      );
    }
    for (const run of mine) {
      if (run.status !== "completed") {
        throw new Unproven(
          `The required check "${check.name}" is still running.`
        );
      }
      if (run.conclusion !== "success") {
        throw new Unproven(
          `The required check "${check.name}" was ${run.conclusion}, not passed.`
        );
      }
    }
  }
}
