import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { ReleaseLine } from "./review-release-line";
import { releaseFactsOf } from "./review-release";

const SHA = "a524c103ef9b2d7c1d0e8f6a5b4c3d2e1f0a9b8c";
const html = (over: Record<string, unknown> = {}) => {
  const facts = releaseFactsOf({
    proposalType: "dev.deploy_approval",
    data: {
      repo: "Synap-core/app-bases",
      branch: "main",
      commitSha: SHA,
      step: "deploy",
      targetHost: "devplane.synap.live",
      deployCommand: "x",
      gateReport: { passed: true },
      ...over,
    },
  });
  return renderToStaticMarkup(<ReleaseLine release={facts!} />);
};

describe("a Releases row's line", () => {
  it("says deploy, repo, target, short commit linked on GitHub, the gate, and that nothing runs", () => {
    const out = html();
    expect(out).toContain(">Deploy<");
    expect(out).toContain("Synap-core/app-bases");
    expect(out).toContain("devplane.synap.live");
    expect(out).toContain(
      `href="https://github.com/Synap-core/app-bases/commit/${SHA}"`
    );
    expect(out).toContain('rel="noopener noreferrer"');
    expect(out).toContain(">a524c103<");
    expect(out).toContain("Gate passed");
    expect(out).toContain("Records your yes; nothing runs.");
  });

  it("draws a failed gate in words, not colour alone", () => {
    expect(html({ gateReport: { passed: false } })).toContain("Gate failed");
  });

  it("draws no link for a path repo or a hostile commit, and still shows the commit", () => {
    const path = html({ repo: "/Users/me/app" });
    expect(path).not.toContain("<a ");
    expect(path).toContain("a524c103");
    const bad = html({ commitSha: 'dead"><img src=x onerror=alert(1)>' });
    expect(bad).not.toContain("<a ");
    expect(bad).not.toContain("<img");
  });
});
