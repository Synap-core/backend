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
 * WHICH protocol a session gets is DECLARED: by its playbook (`playbooks.work`,
 * decision 6b4012f0), or, for a session that runs no playbook, by the code
 * deliverable the session itself names (a pull request, a branch, code, a
 * design; decision 8c4193a7). Work
 * that declares neither is general work, never code (founder, 17 Dec 2026: an
 * agent is not blocked from work it should not be blocked by).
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

/**
 * What work is when nothing declares code: the `playbooks.work` column
 * default (0501), and a session with no playbook that names no code
 * deliverable.
 */
export const DEFAULT_PLAYBOOK_WORK: WorkProtocol = "work-folder";

/**
 * The work type a playbook DECLARES (`playbooks.work`, decision 6b4012f0),
 * read as data: one of `WORK_PROTOCOLS`, else `null` (not a declaration).
 */
function declaredWorkOf(value: unknown): WorkProtocol | null {
  return (WORK_PROTOCOLS as readonly unknown[]).includes(value)
    ? (value as WorkProtocol)
    : null;
}

/**
 * The deliverable kinds that make a session with no playbook code work, the
 * kinds the 0501 backfill read as code on a playbook:
 *  - a repository change: a pull request, a branch, code (the computer's
 *    worker reads the same three, synap-cli `CODE_OUTPUT_KINDS`);
 *  - a design: the worker runs a design in the code protocol (`claude --bg`,
 *    the one mode with the Artifact tool), with no GitHub at all
 *    (`needsAgentGithub` exempts it), so only a computer that takes code work
 *    is handed one.
 */
export const CODE_DELIVERABLE_KINDS = [
  "pull_request",
  "branch",
  "code",
  "design",
] as const;

/**
 * The slice of a session this rule reads: the playbook it runs, when that
 * playbook is known (its row, or the version its run is pinned to), the work
 * type that declaration holds, and whether the session ITSELF declares a code
 * deliverable (an outcome of one of {@link CODE_DELIVERABLE_KINDS}). Every key
 * is required, so a session row (which carries none of them) cannot be passed
 * by mistake: read it with the pod's one read (`readSessionWorkShape`,
 * `work-fit.ts`).
 */
export interface SessionWorkShape {
  playbookId: string | null;
  playbookWork: unknown;
  declaresCode: boolean;
}

/**
 * Which protocol a handed session gets, from what is DECLARED (never from its
 * goal text or params):
 *  - a playbook run: what its playbook declares (decision 6b4012f0); a value
 *    that is not a protocol reads as {@link DEFAULT_PLAYBOOK_WORK};
 *  - no known playbook: code only when the session itself declares a code
 *    deliverable (the pull request or the design the person or agent named:
 *    {@link CODE_DELIVERABLE_KINDS}, decision 8c4193a7 amending 6b4012f0);
 *    otherwise general work, `work-folder` (founder, 17 Dec 2026: the default is not
 *    code, so an agent with no GitHub access is not refused work that needs
 *    none).
 */
export function sessionWorkProtocol(session: SessionWorkShape): WorkProtocol {
  // NEGATIVE CONTROL: the old default (no playbook is code) restored.
  if (!session.playbookId) return "code";
  return declaredWorkOf(session.playbookWork) ?? DEFAULT_PLAYBOOK_WORK;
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

// ─── Trusted folders (plan d8d386c6 §3) ─────────────────────────────────────

/** The most folders a computer trusts. */
export const TRUSTED_FOLDERS_MAX = 20;
/** The longest path a trusted folder may have. */
const TRUSTED_FOLDER_MAX_LENGTH = 500;

/**
 * Folders too wide to trust: the whole disk, the folder of every home, and a
 * home folder itself (`/`, `/Users`, `/home`, `~`, `/Users/<name>`,
 * `/home/<name>`, `/root`). Trusting one would load the settings of every
 * project under it. A trailing `/` is ignored.
 */
const TOO_WIDE_FOLDER = /^(?:\/|~|\/root|\/(?:Users|home)(?:\/[^/]+)?)$/;

/**
 * A folder a computer may trust: an absolute path (`/…`) or one under its
 * home (`~/…`), and never the whole disk or a home folder itself
 * ({@link TOO_WIDE_FOLDER}). Every part after the first names a folder: no
 * `.` or `..` and no empty part (`//`). The CLI resolves the path, so
 * `/.`, `~/.`, `/Users/me/.` or `/Users//me` would trust the whole disk or a
 * home folder past the check. Pure string work, no Node `path` (this package
 * runs in browsers too). macOS and Linux first (decision 99fec634).
 */
export function isTrustedFolderPath(path: unknown): path is string {
  if (typeof path !== "string") return false;
  if (path.length === 0 || path.length > TRUSTED_FOLDER_MAX_LENGTH)
    return false;
  if (path !== path.trim() || /[\0\r\n]/.test(path)) return false;
  if (!(path.startsWith("/") || path === "~" || path.startsWith("~/")))
    return false;
  const folder = path.replace(/(.)\/+$/, "$1");
  if (TOO_WIDE_FOLDER.test(folder)) return false;
  return folder
    .split("/")
    .slice(1)
    .every((part) => part !== "" && part !== "." && part !== "..");
}

/**
 * The folders a computer's person ADDED to what it trusts, read off its
 * `agentMetadata.trustedFolders` (set with `machines.setTrustedFolders`). A
 * run started inside a trusted folder loads that folder's project settings
 * (hooks, its MCP servers); anywhere else it runs isolated from them. The
 * worker always trusts the folder it was started in (`--cwd`) and its work
 * root; these are trusted beside them (wire contract of plan d8d386c6). `[]`
 * = none added. A path that is not a folder path is dropped; duplicates are
 * kept once, in order.
 */
export function computerTrustedFoldersOf(meta: unknown): string[] {
  const raw =
    meta && typeof meta === "object"
      ? (meta as { trustedFolders?: unknown }).trustedFolders
      : undefined;
  if (!Array.isArray(raw)) return [];
  return [...new Set(raw.filter(isTrustedFolderPath))].slice(
    0,
    TRUSTED_FOLDERS_MAX
  );
}
