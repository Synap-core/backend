/**
 * What an agent's GitHub push needs, link by link (plan 388d5136 lane A4):
 *
 *   grant       the person allowed their AIs to push, and to which
 *               repositories (`preferences.agentGithubPush`);
 *   connection  the person connected GitHub through the Control Plane's
 *               verified flow (`preferences.codeHostConnections`);
 *   passes      the Control Plane hands out passes: a connection's
 *               repositories read `{ error: "GITHUB_MINT_DISABLED" }` while
 *               they are switched off.
 *
 * ONE derivation: the card's marks and its one filled button both read it. A
 * link this pod cannot see (a failed or pending read, or passes with nothing
 * connected) is `unknown`, never `ok` and never `missing`.
 */

/** The Control Plane's code for a repositories read while passes are off. */
export const MINT_DISABLED = "GITHUB_MINT_DISABLED";

export type CodeHostRepositories =
  | { selection: "all" | "selected"; names: string[]; truncated: boolean }
  | { error: string };

/** One verified installation (the CP's read contract, `pod-code-host.ts`). */
export interface CodeHostConnection {
  provider: string;
  host: string;
  installationId: string;
  account: { login: string; type: string };
  verifiedAs: string;
  connectedAs: string;
  verifiedAt: string;
  repositories?: CodeHostRepositories;
}

export type LinkState = "ok" | "missing" | "unknown";

/** The person's next move: the one filled button. Passes are not theirs to switch. */
export type NextStep = "connect" | "grant" | null;

export interface CodeHostLinks {
  grant: LinkState;
  connection: LinkState;
  passes: LinkState;
  next: NextStep;
}

export function codeHostLinks(p: {
  /** The granted repositories, null = not allowed, undefined = not known. */
  grant: string[] | null | undefined;
  /** The connections, undefined = not known (pending or failed). */
  connections: CodeHostConnection[] | undefined;
}): CodeHostLinks {
  const grant: LinkState =
    p.grant === undefined ? "unknown" : p.grant ? "ok" : "missing";
  const connection: LinkState =
    p.connections === undefined
      ? "unknown"
      : p.connections.length > 0
        ? "ok"
        : "missing";
  let passes: LinkState = "unknown";
  if (p.connections && p.connections.length > 0) {
    const reads = p.connections.map((c) => c.repositories);
    if (reads.some((r) => r && "error" in r && r.error === MINT_DISABLED)) {
      passes = "missing";
    } else if (reads.some((r) => r && "selection" in r)) {
      passes = "ok";
    }
  }
  const next: NextStep =
    connection === "missing" ? "connect" : grant === "missing" ? "grant" : null;
  return { grant, connection, passes, next };
}
