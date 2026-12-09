/**
 * WORK PROTOCOLS: how a handed session is worked, the ONE derivation the pod
 * and a computer's worker share (decision a47cab7b). It moved here from the
 * CLI's worker (`sessionProtocol`, synap-cli `src/commands/worker.ts`), so the
 * pod can refuse a hand-off an agent will not take BEFORE the person approves
 * it, instead of the worker refusing it after.
 *
 *   code         a git worktree, a branch, a draft pull request.
 *   work-folder  a playbook run over pod data: a folder per session, no git,
 *                outputs filed to the pod, asks through human-owned slots.
 *
 * The same two words are what an agent TEMPLATE accepts (`accepts`,
 * `@synap-core/types/agent-template`) and what a COMPUTER takes
 * (`agentMetadata.takes`): absent = every protocol. A hand-off fits when the
 * session's protocol is in both (`allowedWorkProtocols`).
 *
 * Pure: no database, no Node API.
 */

export const WORK_PROTOCOLS = ["code", "work-folder"] as const;
export type WorkProtocol = (typeof WORK_PROTOCOLS)[number];

/** The run params that name a repository (`repoParams`). */
export const REPO_PARAM_KEYS = ["repo", "repos", "branch"] as const;

/**
 * Deliverable kinds only code work yields: the dispatch path's code outputs
 * (`ExternalAgentOutputKey`) and `code`.
 */
export const CODE_OUTPUT_KINDS = ["pull_request", "branch", "code"] as const;

/**
 * A DESIGN run (the session declares an outcome of kind `design`) is launched
 * as a code run (`claude --bg`), whatever else it carries.
 */
export const DESIGN_OUTPUT_KIND = "design";

const nonBlank = (v: unknown): string[] =>
  typeof v === "string"
    ? v.trim()
      ? [v.trim()]
      : []
    : Array.isArray(v)
      ? v
          .filter((x): x is string => typeof x === "string" && x.trim() !== "")
          .map((x) => x.trim())
      : [];

/**
 * The repositories and branch a run's params name (`REPO_PARAM_KEYS`):
 * `repos` (a list, or one name) wins over `repo`; blank names are no names.
 * The pod's dispatch path mounts exactly these (`repoInputs`).
 */
export function repoParams(params: unknown): {
  repos: string[];
  branch: string | null;
} {
  if (!params || typeof params !== "object") return { repos: [], branch: null };
  const p = params as Record<string, unknown>;
  const [repoKey, reposKey, branchKey] = REPO_PARAM_KEYS;
  const many = nonBlank(p[reposKey]);
  return {
    repos: many.length > 0 ? many : nonBlank(p[repoKey]),
    branch: nonBlank(p[branchKey])[0] ?? null,
  };
}

/** The slice of a session (a `focus_sessions` row, or `synap_get_session`'s `session`) this rule reads. */
export interface SessionWorkShape {
  playbookId?: unknown;
  metadata?: unknown;
  expectedOutputs?: unknown;
  stages?: unknown;
}

const kindsOf = (list: unknown): unknown[] =>
  Array.isArray(list)
    ? list.map((o) =>
        o && typeof o === "object" ? (o as { kind?: unknown }).kind : undefined
      )
    : [];

/**
 * Which protocol a handed session gets.
 *
 * A DESIGN run is code. A session that runs NO playbook is an ad-hoc hand-off
 * ("start this on my devbox"): code. A PLAYBOOK RUN (`playbookId`) is a
 * process over pod data and gets `work-folder`, unless it carries code
 * context: a repo or branch in its run params (`metadata.params`,
 * `repoParams`) or a code deliverable declared on the session or on any of
 * its stages (`expectedOutputs`, `stages[].expectedOutputs`), so a code
 * playbook stays code from its first stage on. The goal text is never read.
 */
export function sessionWorkProtocol(session: SessionWorkShape): WorkProtocol {
  const own = kindsOf(session.expectedOutputs);
  if (own.includes(DESIGN_OUTPUT_KIND)) return "code";
  if (typeof session.playbookId !== "string" || !session.playbookId)
    return "code";
  const params =
    session.metadata && typeof session.metadata === "object"
      ? (session.metadata as { params?: unknown }).params
      : undefined;
  const named = repoParams(params);
  if (named.repos.length > 0 || named.branch) return "code";
  const declared = [
    ...own,
    ...(Array.isArray(session.stages)
      ? session.stages.flatMap((st) =>
          kindsOf(
            st && typeof st === "object"
              ? (st as { expectedOutputs?: unknown }).expectedOutputs
              : undefined
          )
        )
      : []),
  ];
  return declared.some((k) =>
    (CODE_OUTPUT_KINDS as readonly unknown[]).includes(k)
  )
    ? "code"
    : "work-folder";
}

/**
 * The protocols an agent may be handed: what its template accepts AND what
 * its computer takes. `null` (or absent) on either side = every protocol.
 * Ordered as `WORK_PROTOCOLS`.
 */
export function allowedWorkProtocols(
  accepts: readonly string[] | null | undefined,
  takes: readonly string[] | null | undefined
): WorkProtocol[] {
  return WORK_PROTOCOLS.filter(
    (p) => (!accepts || accepts.includes(p)) && (!takes || takes.includes(p))
  );
}

/**
 * What a computer takes, read off its `agentMetadata.takes`: `null` = absent
 * (every protocol). Unknown words are dropped; a list that names none is `[]`
 * (it takes nothing), never widened.
 */
export function computerTakesOf(meta: unknown): WorkProtocol[] | null {
  const raw =
    meta && typeof meta === "object"
      ? (meta as { takes?: unknown }).takes
      : undefined;
  if (!Array.isArray(raw)) return null;
  return WORK_PROTOCOLS.filter((p) => raw.includes(p));
}
