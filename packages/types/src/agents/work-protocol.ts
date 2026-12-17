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
 * WHICH protocol a session gets is DECLARED by its playbook (`playbooks.work`,
 * decision 6b4012f0), never inferred from what the session produces.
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
 * What a playbook that declares nothing is: the `playbooks.work` column
 * default (0501), and what the inference answered for a playbook run with no
 * code context.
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
 * The slice of a session this rule reads: the playbook it runs, when that
 * playbook is known (its row, or the version its run is pinned to), and the
 * work type that declaration holds. Both keys are required, so a session row
 * (which carries no `playbookWork`) cannot be passed by mistake: read it with
 * the pod's one read (`readSessionWorkShape`, `work-fit.ts`).
 */
export interface SessionWorkShape {
  playbookId: string | null;
  playbookWork: unknown;
}

/**
 * Which protocol a handed session gets: what its playbook DECLARES
 * (decision 6b4012f0; nothing is inferred from its outputs, params or goal).
 * A session that runs NO known playbook is an ad-hoc hand-off ("start this on
 * my devbox"): code. A playbook always declares one (the column defaults to
 * {@link DEFAULT_PLAYBOOK_WORK}); a value that is not a protocol reads as
 * that default.
 */
export function sessionWorkProtocol(session: SessionWorkShape): WorkProtocol {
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
