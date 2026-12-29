/**
 * WHAT A HANDS-OFF WINDOW MAY ANSWER (founder, 25 Dec 2026; pod document
 * 8152600d). Pure: the approval as filed and the window in, a reason to wait
 * out. `null` is the only yes, and every unknown is a wait.
 *
 * Three things are asked about the excluded cases, and all must hold:
 *   1. the filing DECLARES each excluded case absent (`gateReport.excludes`,
 *      every key `false`). Not declared = the person decides;
 *   2. nothing in its own words (command, target, branch, repo) names one.
 *   3. no file that would ship, as GITHUB lists them, touches one
 *      (`changedFilesWaitReason`).
 * The first two read what the agent wrote: they stop an honest mistake, not an
 * agent that lies. The third does not depend on it, but reads paths, not
 * meaning: code that deletes data from an ordinary file is not seen. Whether the commit's checks passed is NOT taken from
 * here: the pod asks GitHub (`connectors/github-commit-proof.ts`).
 */
import type { HandsOffAction, HandsOffWindow } from "@synap/database/schema";
import type { ChangedFile } from "../../connectors/github-commit-proof.js";
import type { DevDeployApprovalPayload } from "./dev-approval.js";

/** What a window never answers, as the filing must declare it absent. */
export const HANDS_OFF_EXCLUSIONS = [
  "irreversibleData",
  "stableRelease",
  "secretsOrAccess",
  "spending",
] as const;
export type HandsOffExclusion = (typeof HANDS_OFF_EXCLUSIONS)[number];

const EXCLUSION_WORDS: Record<HandsOffExclusion, string> = {
  irreversibleData: "a data change that cannot be undone",
  stableRelease: "a stable release",
  secretsOrAccess: "secrets, permissions or access",
  spending: "spending money",
};

/** Words that name an excluded case. Broad on purpose: a false hit only waits. */
const EXCLUSION_SIGNS: Record<HandsOffExclusion, RegExp> = {
  irreversibleData:
    /\b(?:drop|truncate|deletes?|destroy|purge|wipe|migrat\w*|migrations?|restore|rollback|reset|prune|rm|force|mirror)\b|--force|\s-[a-z]*f\b|\bpush\b.*\s\+\S|\bpush\b.*\s:\S/i,
  stableRelease:
    /\b(?:stable|latest|releases?|promote|rollout|ga|tags?|fleet|all pods)\b|\bv?\d+\.\d+(?:\.\d+)?\b/i,
  secretsOrAccess:
    /\b(?:secrets?|tokens?|credentials?|passwords?|vault|env|keys?|grants?|permissions?|roles?|access|iam|login|admin|no verify)\b/i,
  spending:
    /\b(?:buy|purchase|billing|payments?|pay|subscri\w+|upgrade|top ?up|charge|invoice|stripe|spend)\b/i,
};

/**
 * Paths that carry an excluded case. Every migration waits, an additive one
 * too: the pod does not read SQL. The access words hold the window's own code,
 * so a window cannot widen itself.
 */
const EXCLUSION_PATHS: Record<HandsOffExclusion, RegExp> = {
  irreversibleData:
    /(?:^|\/)(?:migrations?|drizzle|prisma)\/|\.sql$|migrat|backfill|purge|retention/i,
  stableRelease: /(?:^|\/)(?:\.changeset\/|version(?:\.\w+)?$|lerna\.json$)/i,
  secretsOrAccess:
    /(?:^|\/)\.env|(?:^|\/)\.(?:npmrc|netrc)$|\.(?:pem|key)$|secret|credential|password|vault|api-?key|oauth|kratos|(?:^|[/._-])(?:auth(?:n|z|entication|orization)?|access|grants?|permissions?|roles?|governance|presence|rls|iam|codeowners)(?=[/._-]|$)|hands-off|dev-approval|github-commit-proof/i,
  spending: /billing|payment|stripe|invoice|purchase|pricing|top-?up/i,
};

/** A package's own version line, changed: a merge that cuts a release. */
const VERSION_LINE = /^[+-]\s*"version"\s*:/m;

/**
 * Why what would ship waits for the person, or `null`. `files` is GitHub's
 * list, never the filing's. A publish or deploy of a prerelease carries version
 * lines by nature, so release files count only where a merge lands them.
 */
export function changedFilesWaitReason(
  files: ChangedFile[],
  action: HandsOffAction
): string | null {
  for (const file of files) {
    for (const key of HANDS_OFF_EXCLUSIONS) {
      if (key === "stableRelease" && action !== "merge") continue;
      const hit = [file.filename, file.previous_filename].find(
        (path) => path !== undefined && EXCLUSION_PATHS[key].test(path)
      );
      if (hit) {
        return `It changes \`${hit}\`, which may involve ${EXCLUSION_WORDS[key]}: that always waits for the person.`;
      }
    }
    if (
      action === "merge" &&
      /(?:^|\/)package\.json$/.test(file.filename) &&
      (file.patch === undefined || VERSION_LINE.test(file.patch))
    ) {
      return `It changes the version in \`${file.filename}\`, which may involve ${EXCLUSION_WORDS.stableRelease}: that always waits for the person.`;
    }
  }
  return null;
}

/** A publish is answered only under one of these npm tags. */
const PRERELEASE_TAG =
  /--tag[ =](?:next|canary|alpha|beta|rc|dev|preview|nightly)\b/i;

/** More than one command, or one hidden in another. */
const COMPOUND = /[;&|`<>\n\r]|\$\(|\$\{/;

export const ACTION_OF_STEP = {
  push: "merge",
  publish: "publish",
  deploy: "deploy",
} as const satisfies Record<
  NonNullable<DevDeployApprovalPayload["step"]>,
  HandsOffAction
>;

/** Every action the command names. An approval's step must be the only one. */
function actionsNamed(command: string): HandsOffAction[] {
  const out: HandsOffAction[] = [];
  if (/\bgit\s+(?:-C\s+\S+\s+)?push\b|\bgh\s+pr\s+merge\b/.test(command)) {
    out.push("merge");
  }
  if (/\bpublish\b/.test(command)) out.push("publish");
  if (/\bdeploy\b|--prod\b/.test(command)) out.push("deploy");
  return out;
}

/** Is the window running at `now`? */
export function isHandsOffWindowActive(
  w: Pick<HandsOffWindow, "openedAt" | "expiresAt" | "endedAt">,
  now: Date
): boolean {
  return w.endedAt === null && w.openedAt <= now && now < w.expiresAt;
}

/** Why the window leaves this approval to the person, or `null` = it answers. */
export function handsOffWaitReason(
  payload: DevDeployApprovalPayload,
  window: Pick<
    HandsOffWindow,
    "openedAt" | "expiresAt" | "endedAt" | "actions" | "repos"
  >,
  now: Date
): string | null {
  if (!isHandsOffWindowActive(window, now)) return "The window is over.";

  // Scope.
  if (!payload.step) return "The approval names no `step`.";
  const action = ACTION_OF_STEP[payload.step];
  if (!window.actions.includes(action)) {
    return `The window does not cover "${action}".`;
  }
  if (!window.repos.includes(payload.repo.trim().toLowerCase())) {
    return `The window does not cover the repository "${payload.repo}" (send it as owner/name).`;
  }

  // Proof: an exact commit, and a passing gate report for that commit.
  const report = payload.gateReport;
  if (!/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i.test(payload.commitSha)) {
    return "`commitSha` is not a full commit id.";
  }
  if (report.passed !== true) return "The gate report did not pass.";
  if (report.commitSha?.toLowerCase() !== payload.commitSha.toLowerCase()) {
    return "`gateReport.commitSha` does not name the commit to ship.";
  }
  if (!report.command?.trim() || !report.summary?.trim()) {
    return "The gate report must name its `command` and its `summary`.";
  }
  const reportedAt = Date.parse(report.reportedAt ?? "");
  if (!(reportedAt <= now.getTime())) {
    return "`gateReport.reportedAt` is missing or in the future.";
  }

  // Never answered by the window.
  for (const key of HANDS_OFF_EXCLUSIONS) {
    if (report.excludes?.[key] !== false) {
      return `\`gateReport.excludes.${key}\` is not declared false: ${EXCLUSION_WORDS[key]} always waits for the person.`;
    }
  }
  const command = payload.deployCommand;
  if (COMPOUND.test(command)) {
    return "`deployCommand` holds more than one command.";
  }
  const named = actionsNamed(command);
  if (named.length !== 1 || named[0] !== action) {
    return `\`deployCommand\` does not plainly name only a ${action}.`;
  }
  if (action === "publish" && !PRERELEASE_TAG.test(command)) {
    return "A publish with no prerelease `--tag` is a stable release.";
  }
  // `_`, `-` and `/` split words (`run-migrations`, `release/v2`), but the
  // flags are read as written too.
  const raw = [
    action === "publish" ? command.replace(PRERELEASE_TAG, " ") : command,
    payload.targetHost,
    payload.branch,
    payload.repo,
  ].join(" \u00b7 ");
  const split = raw.replace(/[_\-/]+/g, " ");
  for (const key of HANDS_OFF_EXCLUSIONS) {
    const sign = EXCLUSION_SIGNS[key];
    if (sign.test(raw) || sign.test(split)) {
      return `It may involve ${EXCLUSION_WORDS[key]}: that always waits for the person.`;
    }
  }
  return null;
}
