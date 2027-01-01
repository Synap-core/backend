/**
 * The GitHub account on Sources (slice BE5; design fa4dc38b, POC surface
 * 66c23d36): ONE person's verified GitHub installation, a `code_host` row of
 * `connectors.sources`. PURE: the row (and the Control Plane's read of the
 * installation) in, what the card and the page show out, tested at the seam.
 *
 * ONE derivation of the page's state, so the chip, the one filled button and
 * the sections cannot disagree (ui-composition §13):
 *
 *   needs_you     the row says the person must act on GitHub (a suspended
 *                 installation): the one move is "Open GitHub settings".
 *                 The server never says so yet: the Control Plane's read does
 *                 not expose suspension (it must add GitHub's `suspended_at`
 *                 per installation to its connections read, then
 *                 `readCodeHost` in list-sources.ts sets `needs_you`).
 *   choose_space  connected, no space chosen yet: the one move is "Choose a
 *                 space"; what came in is not drawn (nothing can land yet).
 *   live          landing in its space: no filled button.
 */

import { isSpaceWriteRole } from "@synap-core/types/workspaces";
import type { CardState } from "./source-list-model";
import type { SourceTone } from "./source-page-model";

/** Who may push where, per agent: Settings › How I review, the code-host card. */
export const AGENTS_ACCESS_HREF = "/settings/review#code-host";

/** How many spaces the space question shows before "Show all". */
export const SPACES_SHOWN = 6;

/** How many repository names the rail shows before "and N more". */
export const REPOSITORIES_SHOWN = 5;

export type GithubAccountPhase = "needs_you" | "choose_space" | "live";

/** The one filled button of the header, or none. */
export type GithubAccountMove = "open_github_settings" | "choose_space" | null;

export interface GithubAccountView {
  phase: GithubAccountPhase;
  tone: SourceTone;
  move: GithubAccountMove;
  /** "What came in": drawn once facts can land (a space is chosen). */
  showCameIn: boolean;
}

/** The fields of a `code_host` row of `connectors.sources` this reads. */
export interface GithubAccountRow {
  id: string;
  name: string;
  binding: string | null;
  workspaceId: string | null;
  state: CardState;
  intakes: readonly { type: string; lastArrivalAt: string | null }[];
}

export function githubAccountView(row: {
  state: CardState;
  workspaceId: string | null;
}): GithubAccountView {
  if (row.state === "needs_you" || row.state === "failing") {
    return {
      phase: "needs_you",
      tone: "stale",
      move: "open_github_settings",
      showCameIn: true,
    };
  }
  if (!row.workspaceId) {
    return {
      phase: "choose_space",
      tone: "unknown",
      move: "choose_space",
      showCameIn: false,
    };
  }
  return { phase: "live", tone: "healthy", move: null, showCameIn: true };
}

/** `code_host:<installationId>` → the installation id. */
export function installationIdOf(rowId: string): string {
  return rowId.startsWith("code_host:")
    ? rowId.slice("code_host:".length)
    : rowId;
}

/** The repositories one installation covers, as the Control Plane reads them. */
export type InstallationRepositories =
  | { selection: "all" | "selected"; names: string[]; truncated: boolean }
  | { error: string };

/**
 * How many repositories it covers: a count, `all` (every repository of the
 * account), or null when it is not known (not read, a failed read, or a
 * truncated list: never a guessed number).
 */
export function repositoryCount(
  repositories: InstallationRepositories | undefined
): number | "all" | null {
  if (!repositories || "error" in repositories) return null;
  if (repositories.selection === "all") return "all";
  return repositories.truncated ? null : repositories.names.length;
}

/** The list card's binding line for a GitHub account (a message of `source-list-copy`). */
export function codeHostBindingMessage(
  count: number | "all" | null
):
  | { key: "card.codeHost" }
  | { key: "card.codeHostAll" }
  | { key: "card.codeHostRepos"; n: number } {
  if (count === "all") return { key: "card.codeHostAll" };
  if (typeof count === "number") return { key: "card.codeHostRepos", n: count };
  return { key: "card.codeHost" };
}

/**
 * Where the person manages the installation on GitHub (unsuspend it, change
 * its repositories): an organization's settings, or their own.
 */
export function githubInstallationSettingsUrl(p: {
  installationId: string;
  account: { login: string; type: string };
}): string {
  const id = encodeURIComponent(p.installationId);
  return p.account.type === "Organization"
    ? `https://github.com/organizations/${encodeURIComponent(p.account.login)}/settings/installations/${id}`
    : `https://github.com/settings/installations/${id}`;
}

/** Its newest arrival (ISO), or null when nothing has arrived. */
export function lastArrivalOf(
  intakes: GithubAccountRow["intakes"]
): string | null {
  return (
    intakes
      .map((i) => i.lastArrivalAt)
      .filter((a): a is string => !!a)
      .sort()
      .at(-1) ?? null
  );
}

/**
 * The spaces the person may choose: only those they can write in (the door
 * refuses the others), and pre-chosen only when there is exactly one
 * (ui-composition §12: never the first of a list).
 */
export function spaceChoices(
  spaces: readonly { id: string; name: string; role?: string | null }[]
): { options: { id: string; name: string }[]; preselected: string | null } {
  const options = spaces
    .filter((s) => isSpaceWriteRole(s.role))
    .map((s) => ({ id: s.id, name: s.name }))
    .sort((a, b) => a.name.localeCompare(b.name));
  return {
    options,
    preselected: options.length === 1 ? options[0]!.id : null,
  };
}
