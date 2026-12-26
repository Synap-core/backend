import { describe, expect, it } from "vitest";
import { githubCommitUrl, releaseFactsOf } from "./review-release";

const SHA = "a524c103ef9b2d7c1d0e8f6a5b4c3d2e1f0a9b8c";

function deploy(over: Record<string, unknown> = {}) {
  return {
    proposalType: "dev.deploy_approval",
    data: {
      repo: "Synap-core/app-bases (synap-app, apps/devplane)",
      branch: "main",
      commitSha: SHA,
      step: "push",
      targetHost: "main",
      deployCommand: "git push origin main",
      gateReport: { passed: true, summary: "typecheck + tests green" },
      ...over,
    },
  };
}

describe("githubCommitUrl: built from a validated slug and a hex sha", () => {
  it("links a plain owner/name", () => {
    expect(githubCommitUrl("Synap-core/synap-backend", SHA)).toBe(
      `https://github.com/Synap-core/synap-backend/commit/${SHA}`
    );
    expect(githubCommitUrl("o/n.git", "ABCDEF1")).toBe(
      "https://github.com/o/n/commit/abcdef1"
    );
  });

  it.each([
    ["a local path", "/Users/me/code/app"],
    ["a home path", "~/code/app"],
    ["a URL", "https://evil.example/a/b"],
    ["a host-looking slug", "evil.com/x/y"],
    ["three parts", "a/b/c"],
    ["dot segments", "owner/.."],
    ["a space", "ow ner/name"],
    ["a query", "owner/name?x=1"],
    ["a fragment", "owner/name#frag"],
    ["a scheme", "javascript:alert(1)/x"],
    ["an empty name", "owner/"],
    ["a dash-leading owner", "-owner/name"],
    ["a name with a quote", 'owner/na"me'],
  ])("gives no link for %s", (_why, repo) => {
    expect(githubCommitUrl(repo, SHA)).toBeNull();
  });

  it.each([
    ["not hex", "zzzzzzzz"],
    ["markup", 'abc1234"><script>alert(1)</script>'],
    ["too short", "abc12"],
    ["a path", "../../x"],
    ["empty", ""],
  ])("gives no link for a sha that is %s", (_why, sha) => {
    expect(githubCommitUrl("owner/name", sha)).toBeNull();
  });
});

describe("releaseFactsOf", () => {
  it("reads a push: step, repo, branch, short commit, link and gate", () => {
    expect(releaseFactsOf(deploy())).toEqual({
      step: "push",
      repo: "Synap-core/app-bases",
      branch: "main",
      target: null,
      commit: "a524c103",
      commitUrl: `https://github.com/Synap-core/app-bases/commit/${SHA}`,
      gate: { passed: true, summary: "typecheck + tests green" },
    });
  });

  it("names a deploy's target, and a failed gate", () => {
    const r = releaseFactsOf(
      deploy({
        step: "deploy",
        targetHost: "devplane.synap.live (Vercel project x)",
        gateReport: { passed: false },
      })
    );
    expect(r).toMatchObject({
      step: "deploy",
      target: "devplane.synap.live",
      gate: { passed: false, summary: null },
    });
  });

  it("gives no link when the repo is a path, and says no gate when there is none", () => {
    const r = releaseFactsOf(
      deploy({ repo: "/Users/me/code/app", gateReport: undefined })
    );
    expect(r?.commitUrl).toBeNull();
    expect(r?.gate).toBeNull();
    expect(r?.repo).toBe("app");
  });

  it("gives no link for a hostile repo or sha in the payload", () => {
    expect(
      releaseFactsOf(deploy({ repo: "evil.com/x/y/z" }))?.commitUrl
    ).toBeNull();
    expect(
      releaseFactsOf(deploy({ commitSha: 'deadbeef"onmouseover="x' }))
        ?.commitUrl
    ).toBeNull();
  });

  it("is null for another proposal or an unreadable payload", () => {
    expect(releaseFactsOf({ proposalType: "update", data: {} })).toBeNull();
    expect(releaseFactsOf(deploy({ commitSha: "" }))).toBeNull();
  });
});
