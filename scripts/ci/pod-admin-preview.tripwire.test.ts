/**
 * Pod admin preview (.github/workflows/pod-admin-preview.yml): the shape that
 * keeps it opt-in and safe. It builds a PR's code with the repo's secrets, so:
 * only this repository's own PRs, only on the `preview` label or by hand,
 * packages: write in the build and prune jobs alone, the image in its own
 * package (never the released pod-admin one), one lab-swap group per slot,
 * every action pinned, event data through env only, never pull_request_target.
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
    expect(on).toContain("types: [labeled, synchronize, closed]");
    expect(on).toContain('- "apps/pod-admin/**"');
    expect(on).toContain("workflow_dispatch:");
    expect(on).not.toMatch(
      /^ {2}(pull_request_target|push|schedule|merge_group|workflow_run|issue_comment):/m
    );
    expect(WF).not.toContain("pull_request_target");
    expect(jobBlock("resolve")).toContain(
      "contains(github.event.pull_request.labels.*.name, 'preview')"
    );
  });

  it("a read of several pages is never cut short: that kills it under pipefail (a PR over 100 files)", () => {
    const wf = WF.replace(/\\\n\s*/g, " ");
    const paged = wf.split("\n").filter((l) => l.includes("--paginate"));
    expect(paged.length).toBeGreaterThan(1);
    const cut = /\|\s*(grep\s+(-\w*q|--quiet)|head\b)/;
    expect(cut.test("gh api --paginate x | grep -q y")).toBe(true);
    expect(paged.filter((l) => cut.test(l))).toEqual([]);
  });

  it("never builds a fork, on either door", () => {
    const resolve = jobBlock("resolve");
    expect(resolve).toContain(
      "github.event.pull_request.head.repo.full_name == github.repository"
    );
    // The manual door checks it in the first step.
    expect(resolve).toContain('[ "$HEAD_REPO" != "$REPO" ]');
  });

  it("least privilege: empty top level, packages: write only in build and prune, no secret near PR code", () => {
    expect(WF).toMatch(/^permissions: \{\}$/m);
    const grants = (b: string) =>
      [...b.matchAll(/^ {6}([a-z-]+): (read|write)$/gm)].map(
        (m) => `${m[1]}: ${m[2]}`
      );
    expect(grants(jobBlock("build")).sort()).toEqual([
      "contents: read",
      "packages: write",
    ]);
    expect(grants(jobBlock("prune"))).toEqual(["packages: write"]);
    expect(grants(jobBlock("resolve"))).toEqual(["pull-requests: read"]);
    expect(grants(jobBlock("announce"))).toEqual(["pull-requests: write"]);
    expect(grants(jobBlock("comment")).sort()).toEqual([
      "actions: read",
      "pull-requests: write",
    ]);
    expect(grants(jobBlock("slot"))).toEqual([]);
    expect(jobBlock("slot")).toMatch(/^ {4}permissions: \{\}$/m);
    expect(grants(jobBlock("swap"))).toEqual([]);
    expect(jobBlock("swap")).toMatch(/^ {4}permissions: \{\}$/m);
    expect(WF.match(/^ {6}packages: write$/gm)).toHaveLength(2);
    // The secret is read by the slot and swap jobs only; the job that runs PR code has none.
    expect(jobBlock("build")).not.toContain("secrets.");
    // No registry login (the only credential) before the render smoke, which
    // runs PR code from the checkout.
    const build = jobBlock("build");
    expect(build).toContain("docker/login-action");
    expect(build.indexOf("docker/login-action")).toBeGreaterThan(
      build.indexOf("scripts/ci/pod-admin-smoke.mjs")
    );
    expect(jobBlock("swap")).toContain("secrets.LAB_PREVIEW_TOKEN");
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

  it("the preview image says its tag, commit and work session, alike in the smoked and the pushed build; a release says nothing", () => {
    // Only a uuid of the PR's text ever leaves the resolve step.
    expect(jobBlock("resolve")).toMatch(
      /grep -oiE '\[0-9a-f\]\{8\}\(-\[0-9a-f\]\{4\}\)\{3\}-\[0-9a-f\]\{12\}'/
    );
    const args = jobBlock("build").match(
      /POD_ADMIN_PREVIEW=\$\{\{ needs\.resolve\.outputs\.preview \}\}/g
    );
    expect(args).toHaveLength(2);
    const read = (p: string) => readFileSync(join(REPO, p), "utf8");
    expect(read("apps/pod-admin/Dockerfile")).toContain(
      'ARG POD_ADMIN_PREVIEW=""'
    );
    expect(read(".github/workflows/docker-publish.yml")).not.toContain(
      "POD_ADMIN_PREVIEW"
    );
  });

  it("the image goes to its own package, never the released pod-admin one", () => {
    const build = jobBlock("build");
    expect(build).toContain('/pod-admin-preview"');
    expect(build).not.toMatch(/\/pod-admin"/);
    expect(build).toContain("pr-${PR}-${SHA7}");
  });

  it("the swap skips with a notice when its secret or variables are absent, runs after the render smoke, reads adminUrl only", () => {
    const build = jobBlock("build");
    const swap = jobBlock("swap");
    expect(swap).toContain("vars.SYNAP_CP_URL");
    expect(swap).toContain("vars.UI_LAB_POD_ID");
    expect(swap).toContain("::notice::Lab swap skipped");
    expect(swap).toContain("/admin/lab-pods/${UI_LAB_POD_ID}/preview");
    expect(swap).toContain(".previewUrl // empty");
    expect(swap).not.toContain("podAdminUrl");
    expect(swap).not.toContain("|| true");
    expect(build.indexOf("pod-admin-smoke.mjs")).toBeGreaterThan(0);
    expect(build.indexOf("pod-admin-smoke.mjs")).toBeLessThan(
      build.indexOf("push: true")
    );
    expect(swap).toMatch(/needs: \[resolve, build, slot\]/);
  });

  it("one concurrency group per preview slot; a build in flight is never cancelled", () => {
    expect(WF).toMatch(/^ {2}cancel-in-progress: false$/m);
    const swap = jobBlock("swap");
    expect(swap).toContain(
      "group: pod-admin-preview-ui-lab-slot-${{ needs.slot.outputs.slot }}"
    );
    expect(swap).toMatch(/cancel-in-progress: false/);
  });

  it("the swap targets the picked slot, pinned by the digest CI smoked", () => {
    expect(jobBlock("slot")).toContain(
      "/admin/lab-pods/${UI_LAB_POD_ID}/preview-slot"
    );
    const swap = jobBlock("swap");
    expect(swap).toContain("slot:$slot");
    expect(swap).toContain("trustedDigest:$digest");
    expect(swap).toContain("DIGEST: ${{ needs.build.outputs.digest }}");
  });

  it("one comment updated in place, a distinct state for building, live, failed, not connected", () => {
    for (const id of ["announce", "comment"]) {
      const c = jobBlock(id);
      expect(c).toContain("<!-- pod-admin-preview -->");
      expect(c).toContain("-X PATCH");
    }
    const c = jobBlock("comment");
    expect(c).toContain("if: always() && needs.resolve.result == 'success'");
    expect(c).toContain('echo "Preview: ${URL}"');
    expect(c).toContain("in preview slot ${SLOT}");
    expect(c).toContain(
      "failed: ${REASON}. The UI lab still shows ${PREVIOUS}"
    );
    expect(c).toContain(
      "No preview yet: this repo is not connected to the UI lab"
    );
    expect(c).toContain("Reset: ask the founder");
    expect(c).toContain("synap lab preview pod-admin --reset --slot");
    expect(jobBlock("announce")).toContain("the UI lab still shows");
  });

  it("closing a PR deletes only that PR's tags", () => {
    const p = jobBlock("prune");
    expect(p).toContain("github.event.action == 'closed'");
    expect(p).toContain('startswith(\\"pr-${PR}-\\")');
    expect(p).toContain("-X DELETE");
    expect(WF).toContain("Retention");
  });
});
