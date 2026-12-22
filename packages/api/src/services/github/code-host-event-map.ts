/**
 * THE CODE-HOST EVENT MAP (design fa4dc38b, slice BE4): which GitHub App
 * delivery (event + action) is which dev-loop fact, as ONE declared table.
 *
 * The table is plain data (paths into GitHub's payload, literal values, value
 * folds), so a catalog manifest can declare it later (slice T1) and this
 * module keeps only the reader. It says what the catalog automation
 * `github-pr-events` (synap-app workspace-templates
 * `automations/github-pr-events.automation.json`) says for the org webhook,
 * plus `workflow_run` as `scripts/pod-observation.mjs` reads it, field for
 * field where the fact key reads them (`observationFactKey`: repo, number and
 * time for a PR; repo, sha, run url or workflow, and status for CI), so the
 * same PR arriving by the old webhook and by this door is ONE fact.
 *
 *   pull_request opened              → dev.pr_opened  (at created_at)
 *   pull_request reopened            → dev.pr_opened  (at updated_at)
 *   pull_request closed, merged      → dev.pr_merged  (at merged_at)
 *   pull_request closed, not merged  → dev.pr_closed  (at closed_at)
 *   check_suite completed            → ci.finished    (workflow = the app name)
 *   workflow_run completed           → ci.finished    (url = the run, workflow = its name)
 *
 * A conclusion the dev loop does not know is not reported (the automation's
 * guard): startup_failure reads as failure, action_required as neutral, stale
 * as cancelled. Any other delivery maps to nothing: it is stored only.
 *
 * One difference from the automation, on purpose: a PR body (read for its
 * `Pod session:` line) is carried only when the head branch is in the repo
 * itself, as `pod-observation.mjs` does: a fork's author does not get to name
 * a session.
 */

/** Where the facts this door records say they came from (`data.source`). */
export const CODE_HOST_FACT_SOURCE = "github-app";

/** A value read off the delivery's payload. */
export type CodeHostFieldSpec =
  /** A dotted path into the payload (`pull_request.number`, `a.b[0].c`). */
  | string
  /** A path, cut to `max` characters, kept only when `ifSame` paths are equal. */
  | { path: string; max?: number; ifSame?: readonly [string, string] }
  /** A literal. */
  | { const: string | number | boolean }
  /** Whether two paths hold the same value. */
  | { same: readonly [string, string] }
  /** A path's value through a table; a value outside it drops the fact. */
  | { fold: string; map: Readonly<Record<string, string>> };

export interface CodeHostFactRule {
  /** GitHub's `X-GitHub-Event`. */
  event: string;
  /** The payload's `action`. */
  action: string;
  /** Paths that must hold these values (`pull_request.merged: true`). */
  when?: Readonly<Record<string, string | number | boolean>>;
  /** The fact family recorded. */
  fact: string;
  subjectType: string;
  /** The subject ref: `{{path}}` placeholders over the payload. */
  subject: string;
  /** The path of the time the fact happened. */
  occurredAt: string;
  data: Readonly<Record<string, CodeHostFieldSpec>>;
}

/** A check's conclusion as the dev-loop contract's `status`. */
const CI_STATUS_FOLD = {
  success: "success",
  failure: "failure",
  cancelled: "cancelled",
  skipped: "skipped",
  neutral: "neutral",
  timed_out: "timed_out",
  startup_failure: "failure",
  action_required: "neutral",
  stale: "cancelled",
} as const;

/** The dev-loop contract's caps on a PR's title and body. */
const MAX_TITLE = 512;
const MAX_BODY = 65_536;

const PR_SUBJECT = "{{repository.full_name}}#{{pull_request.number}}";

function prData(sha: string): Record<string, CodeHostFieldSpec> {
  return {
    repo: "repository.full_name",
    number: "pull_request.number",
    url: "pull_request.html_url",
    sha,
    branch: "pull_request.head.ref",
    base: "pull_request.base.ref",
    intoDefault: {
      same: ["pull_request.base.ref", "repository.default_branch"],
    },
    title: { path: "pull_request.title", max: MAX_TITLE },
    body: {
      path: "pull_request.body",
      max: MAX_BODY,
      ifSame: ["pull_request.head.repo.full_name", "repository.full_name"],
    },
    action: "action",
    merged: "pull_request.merged",
    headSha: "pull_request.head.sha",
    author: "pull_request.user.login",
    source: { const: CODE_HOST_FACT_SOURCE },
  };
}

/** THE table. Order matters only in that the first matching rule wins. */
export const CODE_HOST_FACT_RULES: readonly CodeHostFactRule[] = [
  {
    event: "pull_request",
    action: "opened",
    fact: "dev.pr_opened",
    subjectType: "pull_request",
    subject: PR_SUBJECT,
    occurredAt: "pull_request.created_at",
    data: prData("pull_request.head.sha"),
  },
  {
    event: "pull_request",
    action: "reopened",
    fact: "dev.pr_opened",
    subjectType: "pull_request",
    subject: PR_SUBJECT,
    occurredAt: "pull_request.updated_at",
    data: prData("pull_request.head.sha"),
  },
  {
    event: "pull_request",
    action: "closed",
    when: { "pull_request.merged": true },
    fact: "dev.pr_merged",
    subjectType: "pull_request",
    subject: PR_SUBJECT,
    occurredAt: "pull_request.merged_at",
    data: prData("pull_request.merge_commit_sha"),
  },
  {
    event: "pull_request",
    action: "closed",
    when: { "pull_request.merged": false },
    fact: "dev.pr_closed",
    subjectType: "pull_request",
    subject: PR_SUBJECT,
    occurredAt: "pull_request.closed_at",
    data: prData("pull_request.head.sha"),
  },
  {
    event: "check_suite",
    action: "completed",
    fact: "ci.finished",
    subjectType: "ci_run",
    subject: "{{repository.full_name}}@{{check_suite.head_sha}}",
    occurredAt: "check_suite.updated_at",
    data: {
      status: { fold: "check_suite.conclusion", map: CI_STATUS_FOLD },
      sha: "check_suite.head_sha",
      repo: "repository.full_name",
      pr: "check_suite.pull_requests[0].number",
      workflow: "check_suite.app.name",
      branch: "check_suite.head_branch",
      conclusion: "check_suite.conclusion",
      source: { const: CODE_HOST_FACT_SOURCE },
    },
  },
  {
    event: "workflow_run",
    action: "completed",
    fact: "ci.finished",
    subjectType: "ci_run",
    subject: "{{repository.full_name}}@{{workflow_run.head_sha}}",
    occurredAt: "workflow_run.updated_at",
    data: {
      status: { fold: "workflow_run.conclusion", map: CI_STATUS_FOLD },
      sha: "workflow_run.head_sha",
      repo: "repository.full_name",
      pr: "workflow_run.pull_requests[0].number",
      url: "workflow_run.html_url",
      workflow: "workflow_run.name",
      branch: "workflow_run.head_branch",
      conclusion: "workflow_run.conclusion",
      source: { const: CODE_HOST_FACT_SOURCE },
    },
  },
];

/** One fact a delivery maps to, before the observation door checks it. */
export interface CodeHostMappedFact {
  type: string;
  subjectRef: string;
  subjectType: string;
  occurredAt?: string;
  data: Record<string, unknown>;
}

/** `a.b[0].c` read off a JSON value; `undefined` when any step is missing. */
export function readPath(root: unknown, path: string): unknown {
  let cur: unknown = root;
  for (const step of path.split(".")) {
    const m = /^([^[\]]+)((?:\[\d+\])*)$/.exec(step);
    if (!m) return undefined;
    cur = (cur as Record<string, unknown> | null | undefined)?.[m[1]!];
    for (const idx of m[2]!.match(/\d+/g) ?? []) {
      cur = Array.isArray(cur) ? cur[Number(idx)] : undefined;
    }
    if (cur === undefined || cur === null) return undefined;
  }
  return cur;
}

const DROP = Symbol("drop");

function readField(payload: unknown, spec: CodeHostFieldSpec): unknown {
  if (typeof spec === "string") return readPath(payload, spec);
  if ("const" in spec) return spec.const;
  if ("same" in spec) {
    const [a, b] = spec.same.map((p) => readPath(payload, p));
    return a === undefined || b === undefined ? undefined : a === b;
  }
  if ("fold" in spec) {
    const v = readPath(payload, spec.fold);
    return typeof v === "string" && Object.hasOwn(spec.map, v)
      ? spec.map[v]
      : DROP;
  }
  if (spec.ifSame) {
    const [a, b] = spec.ifSame.map((p) => readPath(payload, p));
    if (a === undefined || a !== b) return undefined;
  }
  const v = readPath(payload, spec.path);
  return typeof v === "string" && spec.max !== undefined
    ? v.slice(0, spec.max)
    : v;
}

/**
 * The fact one delivery maps to through {@link CODE_HOST_FACT_RULES}, or null
 * (no rule, a conclusion the dev loop does not know, or a subject it cannot
 * name). Fields that read nothing are left out: absent, never null.
 */
export function mapCodeHostEvent(
  event: string,
  action: string | null,
  payload: unknown,
  rules: readonly CodeHostFactRule[] = CODE_HOST_FACT_RULES
): CodeHostMappedFact | null {
  const rule = rules.find(
    (r) =>
      r.event === event &&
      r.action === action &&
      Object.entries(r.when ?? {}).every(
        ([path, value]) => readPath(payload, path) === value
      )
  );
  if (!rule) return null;
  const data: Record<string, unknown> = {};
  for (const [field, spec] of Object.entries(rule.data)) {
    const v = readField(payload, spec);
    if (v === DROP) return null;
    if (v !== undefined) data[field] = v;
  }
  let unnamed = false;
  const subjectRef = rule.subject.replace(/\{\{([^}]+)\}\}/g, (_, path) => {
    const v = readPath(payload, String(path).trim());
    if (typeof v !== "string" && typeof v !== "number") unnamed = true;
    return String(v ?? "");
  });
  if (unnamed) return null;
  const occurredAt = readPath(payload, rule.occurredAt);
  return {
    type: rule.fact,
    subjectRef,
    subjectType: rule.subjectType,
    ...(typeof occurredAt === "string" ? { occurredAt } : {}),
    data,
  };
}
