/**
 * What the pod takes from GitHub as proof that a commit's checks passed, and
 * every case it does not. The first test is the CONTROL: each refusal below
 * changes ONE answer of that same GitHub.
 *
 * Real: the proof and the `code-host://` credential (its pass, its cache, its
 * typed refusals). Stubbed: the Control Plane's mint and the network door.
 * Cannot see: the real shape of GitHub's answers (written from its REST docs
 * and from reads of Synap-core/backend on 25 Dec 2026).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  /** Path after `/repos/o/r` (no query) → answer. */
  github: {} as Record<string, { status?: number; body: unknown }>,
  unreachable: false,
  mint: null as null | (() => void),
  sent: [] as Array<{ url: string; method?: string; auth?: string }>,
  asked: [] as Array<Record<string, unknown>>,
}));

vi.mock("@synap/shared-utils", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  safePublicFetch: async (
    url: string,
    init: { method?: string; headers?: Record<string, string> }
  ) => {
    h.sent.push({
      url,
      method: init.method,
      auth: init.headers?.Authorization,
    });
    if (h.unreachable) throw new Error("connect ETIMEDOUT");
    const path = new URL(url).pathname.replace(/^\/repos\/[^/]+\/[^/]+/, "");
    const answer = h.github[path] ?? { status: 404, body: {} };
    return new Response(JSON.stringify(answer.body), {
      status: answer.status ?? 200,
    });
  },
}));
vi.mock("../services/github/github-pass.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  requestInstallationToken: async (ask: Record<string, unknown>) => {
    h.asked.push(ask);
    h.mint?.();
    return {
      token: "ghs_test",
      expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
      repositories: ask.repositories,
      permissions: ask.permissions,
    };
  },
}));

import { GithubPassError } from "../services/github/github-pass.js";
import { __resetCodeHostTokenCacheForTests } from "./code-host-credential.js";
import {
  proveCommitOnGithub,
  type CommitProofAsk,
} from "./github-commit-proof.js";

const SHA = "a524c103d1e2f3a4b5c6d7e8f9a0b1c2d3e4f5a6";
const OTHER = "b".repeat(39) + "1";
const ACTIONS_APP = 15368;
const RUNS = `/commits/${SHA}/check-runs`;
const STATUS = `/commits/${SHA}/status`;
const COMPARE = `/compare/main...${SHA}`;
const LAST = "c".repeat(39) + "2";
const SINCE = `/compare/${LAST}...${SHA}`;
const RULES = "/rules/branches/main";

const run = (name: string, over: Record<string, unknown> = {}) => ({
  id: 10,
  name,
  status: "completed",
  conclusion: "success",
  app: { id: ACTIONS_APP },
  ...over,
});
const setRuns = (...runs: Array<ReturnType<typeof run>>) => {
  h.github[RUNS] = { body: { total_count: runs.length, check_runs: runs } };
};
const setCompare = (over: Record<string, unknown>) => {
  h.github[COMPARE] = {
    body: {
      ahead_by: 1,
      behind_by: 0,
      files: [{ filename: "src/a.ts" }],
      ...over,
    },
  };
};
const setPull = (over: Record<string, unknown> = {}) => {
  h.github["/pulls/12"] = {
    body: {
      state: "open",
      draft: false,
      head: { sha: SHA },
      base: { ref: "main" },
      ...over,
    },
  };
};
const REQUIRED_RULE = {
  type: "required_status_checks",
  parameters: {
    required_status_checks: [
      { context: "Release gate", integration_id: ACTIONS_APP },
      { context: "Full suite", integration_id: ACTIONS_APP },
    ],
  },
};
const OFF = {
  protection: { required_status_checks: { contexts: [], checks: [] } },
};

const prove = (over: Partial<CommitProofAsk> = {}) =>
  proveCommitOnGithub({
    userId: "alice",
    repo: "Synap-core/backend",
    commitSha: SHA,
    action: "merge",
    command: `git push origin ${SHA}:main`,
    since: null,
    ...over,
  });
const merge = (command = `gh pr merge 12 --match-head-commit ${SHA}`) =>
  prove({ command });
const refused = (reason: RegExp) => ({
  ok: false,
  reason: expect.stringMatching(reason),
});

beforeEach(() => {
  __resetCodeHostTokenCacheForTests();
  h.unreachable = false;
  h.mint = null;
  h.sent = [];
  h.asked = [];
  h.github = {
    "": { body: { default_branch: "main" } },
    [RULES]: { body: [{ type: "deletion" }, REQUIRED_RULE] },
    "/branches/main": { body: OFF },
    [STATUS]: { body: { state: "pending", total_count: 0, statuses: [] } },
  };
  setRuns(
    run("Release gate"),
    run("Full suite"),
    run("Shard re-run", { conclusion: "skipped" }),
    run("Hold", { status: "queued", conclusion: null })
  );
  setCompare({});
  setPull();
});

describe("CONTROL: what is proven", () => {
  it("a push of the exact commit, every required check passed", async () => {
    expect(await prove()).toEqual({
      ok: true,
      checks: ["Release gate", "Full suite"],
      files: [{ filename: "src/a.ts" }],
    });
    // Read only, one repository, the person's own connection.
    expect(h.asked).toEqual([
      expect.objectContaining({
        podUserId: "alice",
        purpose: "read",
        repositories: ["Synap-core/backend"],
      }),
    ]);
    for (const s of h.sent) {
      expect(s.url).toMatch(
        /^https:\/\/api\.github\.com\/repos\/Synap-core\/backend(\/|$)/
      );
      expect(s.method ?? "GET").toBe("GET");
      expect(s.auth).toBe("Bearer ghs_test");
    }
  });

  it("an open change merged at that commit; a commit already on main, to publish or deploy", async () => {
    expect(await merge()).toMatchObject({ ok: true });
    setCompare({ ahead_by: 0, behind_by: 3, files: [] });
    const files = [{ filename: "src/since-last.ts" }];
    h.github[SINCE] = { body: { ahead_by: 2, behind_by: 0, files } };
    expect(
      await prove({
        action: "publish",
        command: "npm publish --tag next",
        since: LAST,
      })
    ).toMatchObject({ ok: true, files });
    expect(
      await prove({
        action: "deploy",
        command: `deploy ${SHA.slice(0, 10)} 20261225`,
        since: LAST,
      })
    ).toMatchObject({ ok: true });
  });

  it("checks required by branch protection count too, and a re-run replaces its red", async () => {
    h.github[RULES] = { body: [] };
    h.github["/branches/main"] = {
      body: {
        protection: {
          required_status_checks: {
            contexts: ["Full suite"],
            checks: [{ context: "Full suite", app_id: -1 }],
          },
        },
      },
    };
    setRuns(
      run("Full suite", { id: 11 }),
      run("Full suite", { id: 9, conclusion: "failure" })
    );
    expect(await prove()).toMatchObject({ ok: true, checks: ["Full suite"] });
  });
});

describe("GitHub cannot be asked", () => {
  it("no connection", async () => {
    h.mint = () => {
      throw new GithubPassError(
        403,
        "GITHUB_MINT_REFUSED",
        "Not connected",
        null,
        "CODE_HOST_NOT_CONNECTED"
      );
    };
    expect(await prove()).toEqual(refused(/CODE_HOST_NOT_CONNECTED/));
    expect(h.sent).toEqual([]);
  });

  it("an unknown repository, or a name that is not one", async () => {
    h.github = {};
    expect(await prove()).toEqual(refused(/404/));
    expect(await prove({ repo: "Synap-core/.." })).toEqual(
      refused(/cannot read/)
    );
  });

  it("unreachable, and any single read refused", async () => {
    h.unreachable = true;
    expect(await prove()).toEqual(refused(/could not be read/));
    h.unreachable = false;
    for (const path of [
      RULES,
      "/branches/main",
      RUNS,
      STATUS,
      COMPARE,
      "/pulls/12",
    ]) {
      const kept = h.github[path]!;
      h.github[path] = { status: 503, body: {} };
      expect(await merge(), path).toEqual(refused(/503/));
      h.github[path] = kept;
    }
    expect(await merge()).toMatchObject({ ok: true });
  });

  it("an answer in another shape, or longer than one page", async () => {
    h.github[RUNS] = { body: {} };
    expect(await prove()).toMatchObject({ ok: false });
    h.github[RUNS] = {
      body: { total_count: 101, check_runs: [run("Release gate")] },
    };
    expect(await prove()).toEqual(refused(/more rules or checks/));
  });
});

describe("the required checks did not pass", () => {
  it("the repository requires none", async () => {
    h.github[RULES] = { body: [{ type: "deletion" }] };
    expect(await prove()).toEqual(refused(/requires no check/));
  });

  it("one never ran, is pending, or was not a success", async () => {
    setRuns(run("Release gate"));
    expect(await prove()).toEqual(refused(/"Full suite" has not run/));
    for (const status of ["queued", "in_progress"]) {
      setRuns(
        run("Release gate"),
        run("Full suite", { status, conclusion: null })
      );
      expect(await prove(), status).toEqual(refused(/still running/));
    }
    for (const conclusion of ["skipped", "neutral"]) {
      setRuns(run("Release gate"), run("Full suite", { conclusion }));
      expect(await prove(), conclusion).toEqual(
        refused(new RegExp(`was ${conclusion}`))
      );
    }
    for (const conclusion of [
      "failure",
      "cancelled",
      "timed_out",
      "action_required",
      "stale",
    ]) {
      setRuns(run("Release gate"), run("Full suite", { conclusion }));
      expect(await prove(), conclusion).toEqual(
        refused(/"Full suite" did not pass/)
      );
    }
  });

  it("a green one re-run and not finished", async () => {
    setRuns(
      run("Release gate"),
      run("Full suite"),
      run("Full suite", { id: 11, status: "queued", conclusion: null })
    );
    expect(await prove()).toEqual(refused(/still running/));
  });

  it("anything else on the commit is red: a check, or a status", async () => {
    setRuns(
      run("Release gate"),
      run("Full suite"),
      run("Scan", { conclusion: "failure" })
    );
    expect(await prove()).toEqual(refused(/"Scan" did not pass/));
    setRuns(run("Release gate"), run("Full suite"));
    h.github[STATUS] = {
      body: {
        total_count: 1,
        statuses: [{ context: "vercel", state: "failure" }],
      },
    };
    expect(await prove()).toEqual(refused(/"vercel" did not pass/));
  });

  it("a green one from another app, or a hand-written status, is not it", async () => {
    setRuns(run("Release gate"), run("Full suite", { app: { id: 1 } }));
    expect(await prove()).toEqual(refused(/has not run/));
    setRuns(run("Release gate"));
    h.github[STATUS] = {
      body: {
        total_count: 1,
        statuses: [{ context: "Full suite", state: "success" }],
      },
    };
    expect(await prove()).toEqual(refused(/has not run/));
  });
});

describe("green, but not what would ship", () => {
  it("the command names another commit, another branch, or none", async () => {
    for (const command of [
      `git push origin ${OTHER}:main`,
      `git push origin ${SHA}:next`,
      "git push origin main",
      "gh pr merge 12 --squash",
      `gh pr merge 12 --match-head-commit ${OTHER}`,
      `gh pr merge 12 -R other/repo --match-head-commit ${SHA}`,
    ]) {
      expect(await prove({ command }), command).toEqual(
        refused(/must name the commit/)
      );
    }
    setCompare({ ahead_by: 0, files: [] });
    expect(
      await prove({ action: "deploy", command: `deploy ${OTHER}` })
    ).toEqual(refused(/another commit/));
  });

  it("a draft, a closed change, another head, another target", async () => {
    for (const over of [
      { draft: true },
      { state: "closed" },
      { head: { sha: OTHER } },
      { base: { ref: "next" } },
    ]) {
      setPull(over);
      expect(await merge(), JSON.stringify(over)).toEqual(
        refused(/not an open, non-draft change/)
      );
    }
  });

  it("a merge behind main, unless a merge queue tests the result", async () => {
    setCompare({ behind_by: 1 });
    expect(await prove()).toEqual(refused(/latest main/));
    expect(await merge()).toEqual(refused(/latest main/));
    h.github[RULES] = { body: [REQUIRED_RULE, { type: "merge_queue" }] };
    expect(await merge()).toMatchObject({ ok: true });
    // A push does not go through the queue.
    expect(await prove()).toEqual(refused(/latest main/));
  });

  it("a branch's commit is not published or deployed, however green", async () => {
    for (const action of ["publish", "deploy"] as const) {
      expect(await prove({ action, command: action })).toEqual(
        refused(/not on main/)
      );
    }
  });

  it("a deploy with nothing approved before it, one that goes back, or a list cut short", async () => {
    setCompare({ ahead_by: 0, files: [] });
    const deploy = (since: string | null) =>
      prove({ action: "deploy", command: "deploy", since });
    expect(await deploy(null)).toEqual(refused(/No earlier approved deploy/));
    h.github[SINCE] = { body: { ahead_by: 0, behind_by: 2, files: [] } };
    expect(await deploy(LAST)).toEqual(refused(/going back/));
    h.github[SINCE] = { body: { ahead_by: 2, behind_by: 0 } };
    expect(await deploy(LAST)).toEqual(refused(/more files/));
  });

  it("a merge that would land later by itself", async () => {
    expect(
      await merge(`gh pr merge 12 --auto --match-head-commit ${SHA}`)
    ).toEqual(refused(/merges later/));
  });

  it("a commit that edits its own checks, or too many files to tell", async () => {
    for (const files of [
      [{ filename: ".github/workflows/ci.yml" }],
      [{ filename: "ci.yml", previous_filename: ".github/workflows/ci.yml" }],
    ]) {
      setCompare({ files });
      expect(await prove()).toEqual(refused(/its own checks/));
    }
    setCompare({
      files: Array.from({ length: 300 }, (_, i) => ({ filename: `f${i}` })),
    });
    expect(await prove()).toEqual(refused(/more files/));
    setCompare({ files: undefined });
    expect(await prove()).toEqual(refused(/more files/));
  });
});
