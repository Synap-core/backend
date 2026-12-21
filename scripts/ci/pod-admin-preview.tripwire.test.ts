/**
 * Pod admin preview (.github/workflows/pod-admin-preview.yml): the shape that
 * keeps it opt-in and safe. It builds a PR's code with the repo's secrets, so:
 * only this repository's own PRs, only on the `preview` label or by hand,
 * packages: write in the build job alone, every action pinned, event data
 * through env only, never pull_request_target.
 * NOT COVERED: that GHCR accepts the push, that the control plane door
 * answers (a run on a labelled PR proves both).
 * Named `*.tripwire.test.ts` so `pnpm tripwires` (CI) runs it.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const REPO = join(fileURLToPath(new URL(".", import.meta.url)), "..", "..");
const WF = readFileSync(
  join(REPO, ".github/workflows/pod-admin-preview.yml"),
  "utf8"
);
const jobBlock = (id: string) => {
  const jobs = WF.slice(WF.indexOf("\njobs:\n"));
  const m = new RegExp(`\\n  ${id}:\\n([\\s\\S]*?)(?=\\n  [a-z-]+:\\n|$)`).exec(
    jobs
  );
  return m?.[1] ?? "";
};

describe("pod-admin-preview.yml", () => {
  it("opt-in: a label or a manual run, only pod-admin paths, no privileged trigger", () => {
    const on = WF.slice(WF.indexOf("\non:\n"), WF.indexOf("\npermissions:"));
    expect(on).toContain("types: [labeled, synchronize]");
    expect(on).toContain('- "apps/pod-admin/**"');
    expect(on).toContain("workflow_dispatch:");
    expect(on).not.toMatch(
      /^ {2}(pull_request_target|push|schedule|merge_group|workflow_run|issue_comment):/m
    );
    expect(WF).not.toContain("pull_request_target");
    expect(jobBlock("build")).toContain(
      "contains(github.event.pull_request.labels.*.name, 'preview')"
    );
  });

  it("never builds a fork, on either door", () => {
    const build = jobBlock("build");
    expect(build).toContain(
      "github.event.pull_request.head.repo.full_name == github.repository"
    );
    // The manual door checks it in the first step.
    expect(build).toContain('[ "$HEAD_REPO" != "$REPO" ]');
  });

  it("least privilege: empty top level, packages: write only in build, comment writes PRs only", () => {
    expect(WF).toMatch(/^permissions: \{\}$/m);
    const grants = (b: string) =>
      [...b.matchAll(/^ {6}([a-z-]+): (read|write)$/gm)].map(
        (m) => `${m[1]}: ${m[2]}`
      );
    expect(grants(jobBlock("build")).sort()).toEqual([
      "contents: read",
      "packages: write",
    ]);
    expect(grants(jobBlock("comment"))).toEqual(["pull-requests: write"]);
    expect(WF.match(/^ {6}packages: write$/gm)).toHaveLength(1);
  });

  it("every action pinned to a commit; checkout keeps no credentials", () => {
    const uses = [...WF.matchAll(/uses: (\S+)/g)].map((m) => m[1]);
    expect(uses.length).toBeGreaterThanOrEqual(5);
    for (const u of uses) expect(u, u).toMatch(/@[0-9a-f]{40}$/);
    expect(WF).toContain("persist-credentials: false");
  });

  it("event and secret data go through env, never into a script", () => {
    const scripts = [...WF.matchAll(/run: \|\n((?: {10}.*\n|\n)+)/g)].map(
      (m) => m[1]
    );
    expect(scripts.length).toBeGreaterThanOrEqual(4);
    for (const s of scripts) expect(s).not.toContain("${{");
  });

  it("the swap skips with a notice when its secret or variables are absent, and runs the render smoke first", () => {
    const build = jobBlock("build");
    expect(build).toContain("secrets.LAB_PREVIEW_TOKEN");
    expect(build).toContain("vars.SYNAP_CP_URL");
    expect(build).toContain("vars.UI_LAB_POD_ID");
    expect(build).toContain("::notice::Lab swap skipped");
    expect(build).toContain("/admin/lab-pods/${UI_LAB_POD_ID}/preview");
    expect(build.indexOf("pod-admin-smoke.mjs")).toBeGreaterThan(0);
    expect(build.indexOf("pod-admin-smoke.mjs")).toBeLessThan(
      build.indexOf("push: true")
    );
    expect(build).toContain("pr-${PR}-${SHA7}");
  });

  it("does not cancel a build in flight, one comment updated in place", () => {
    expect(WF).toMatch(/^ {2}cancel-in-progress: false$/m);
    const c = jobBlock("comment");
    expect(c).toContain("<!-- pod-admin-preview -->");
    expect(c).toContain("-X PATCH");
  });
});
