/**
 * TRIPWIRE — after a proposal's move, its bell rows are settled by ONE caller,
 * the effect on that move (`services/reactions/settle-proposal-effect.ts`), which
 * is owed with the move and retried.
 *
 * The other callers below are older inline, fire-and-forget calls. Each one is
 * redundant for a move through `transitionProposal`, and the list only
 * SHRINKS: remove a call, lower its count. A new caller fails here.
 *
 * Granularity: a count per FILE, not per call site. A second call in a listed
 * file raises its count and fails; a call moved within a file does not.
 */
import { describe, it, expect } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

const SRC = join(import.meta.dirname, "..");
const REACTOR = "services/reactions/settle-proposal-effect.ts";
const DOOR = "notifications/mark-proposal-notifications-actioned.ts";
const CALL = /\bmarkProposalNotificationsActioned\(/g;

const ALLOWED: Readonly<Record<string, number>> = {
  "routers/entities/create.ts": 1,
  "routers/entities/mutate.ts": 1,
  "routers/proposals.ts": 2,
  "routers/proposals/executors/entity.ts": 1,
  "routers/proposals/executors/pod-hygiene.ts": 1,
  "services/channels/held-sends.ts": 1,
  "services/focus-sessions/attach-session-agent.ts": 2,
  "services/observations/accept-unverified-fact.ts": 1,
  "services/pod-hygiene/cleanup-pack.ts": 1,
  "services/proposals/expire-lapsed-proposals.ts": 6,
  "services/proposals/redecide-graph-revision.ts": 1,
  "services/reactions/retire-moot-effect.ts": 1,
  "services/tracks/goal-end.ts": 1,
  "services/trusted-issuers/scope-request-proposal.ts": 1,
};

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === "__tests__" || name === "node_modules") continue;
    const full = join(dir, name);
    if (statSync(full).isDirectory()) walk(full, out);
    else if (name.endsWith(".ts") && !name.includes(".test.")) out.push(full);
  }
  return out;
}

function callers(): Record<string, number> {
  const found: Record<string, number> = {};
  for (const file of walk(SRC)) {
    const path = relative(SRC, file);
    if (path === DOOR) continue;
    const n = readFileSync(file, "utf8").match(CALL)?.length ?? 0;
    if (n > 0) found[path] = n;
  }
  return found;
}

describe("a proposal's bell rows are settled by the reactor", () => {
  it("only the reactor and the counted older callers call the door", () => {
    const { [REACTOR]: reactor, ...others } = callers();
    expect(reactor).toBe(1);
    expect(others).toEqual(ALLOWED);
  });
});
