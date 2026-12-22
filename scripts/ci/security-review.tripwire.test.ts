/**
 * No stable release without a security review of its exact commit (founder,
 * 2026-12-22). This pins the verdict rules, which fast release `pnpm release
 * stable` may tag, and that docker-publish.yml refuses an unreviewed v* tag
 * before any build job. NOT COVERED: that GitHub stores the status (a real
 * post proves it), and what the review itself finds (the pod playbook).
 * Named `*.tripwire.test.ts` so `pnpm tripwires` (CI) runs it.
 */
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
// @ts-expect-error — plain ESM script, no declarations
import { pickReviewed } from "./release.mjs";
import {
  STATUS_CONTEXT,
  reviewVerdict,
  statusBody,
  // @ts-expect-error — plain ESM script, no declarations
} from "./security-review.mjs";

const ROOT = join(fileURLToPath(new URL(".", import.meta.url)), "..", "..");
const SCRIPT = join(ROOT, "scripts/ci/security-review.mjs");
const A = "a".repeat(40);
const B = "b".repeat(40);
const C = "c".repeat(40);

const status = (id: number, state: string, context = STATUS_CONTEXT) => ({
  id,
  state,
  context,
  description: `n${id}`,
  target_url: "https://pod.example/open/r",
});

describe("reviewVerdict: the newest status of our context decides", () => {
  it.each([
    ["never reviewed", [], "missing"],
    [
      "another check's success is not a review",
      [status(9, "success", "ci")],
      "missing",
    ],
    ["passed", [status(1, "success")], "passed"],
    ["failed", [status(1, "failure")], "failed"],
    ["pending is not a pass", [status(1, "pending")], "failed"],
    ["error is not a pass", [status(1, "error")], "failed"],
    [
      "a failed re-review takes back the pass",
      [status(1, "success"), status(2, "failure")],
      "failed",
    ],
    [
      "order in the answer does not matter",
      [status(2, "success"), status(1, "failure")],
      "passed",
    ],
  ])("%s", (_name, statuses, verdict) => {
    expect(reviewVerdict(statuses).verdict).toBe(verdict);
  });
});

describe("statusBody: a verdict carries its report and its reason", () => {
  const ok = {
    state: "passed",
    report: "https://pod.example/r",
    note: "0 open",
  };
  it("maps to GitHub's words", () => {
    expect(statusBody(ok)).toMatchObject({
      state: "success",
      context: STATUS_CONTEXT,
    });
    expect(statusBody({ ...ok, state: "failed" }).state).toBe("failure");
  });
  it.each([
    ["state", { ...ok, state: "success" }],
    ["report", { ...ok, report: undefined }],
    ["note", { ...ok, note: " " }],
  ])("refuses a missing or unknown %s", (name, input) => {
    expect(() => statusBody(input)).toThrow(name);
  });
});

describe("pickReviewed: which fast release a stable one may be", () => {
  const releases = [
    { id: "main-c", target: C },
    { id: "main-b", target: B },
    { id: "main-a", target: A },
  ];
  const by = (v: Record<string, string>) => (sha: string) => ({
    verdict: v[sha] ?? "missing",
  });

  it("the newest that passed, past newer unreviewed ones", () => {
    const r = pickReviewed(releases, by({ [B]: "passed", [A]: "passed" }));
    expect(r.release.id).toBe("main-b");
    expect(r.skipped).toBe(1);
  });
  it("none reviewed: none", () => {
    expect(pickReviewed(releases, by({})).release).toBeNull();
  });
  it("a newer failed review is never hidden by an older pass", () => {
    const r = pickReviewed(releases, by({ [B]: "failed", [A]: "passed" }));
    expect(r.release).toBeNull();
    expect(r.failed.id).toBe("main-b");
  });
});

describe("check, end to end through a fake gh", () => {
  let dir = "";
  afterEach(() => rmSync(dir, { recursive: true, force: true }));
  const check = (answer: string, sha = A) => {
    dir = mkdtempSync(join(tmpdir(), "security-review-"));
    writeFileSync(join(dir, "gh"), `#!/bin/sh\n${answer}\n`);
    chmodSync(join(dir, "gh"), 0o755);
    return spawnSync(process.execPath, [SCRIPT, "check", sha], {
      encoding: "utf8",
      env: { ...process.env, PATH: `${dir}:${process.env.PATH}` },
    });
  };
  it("passed is 0", () => {
    expect(
      check(`echo '${JSON.stringify([status(1, "success")])}'`).status
    ).toBe(0);
  });
  it("never reviewed is 1 and names the playbook to run", () => {
    const r = check("echo '[]'");
    expect(r.status).toBe(1);
    expect(r.stdout).toContain("Review security before a release");
  });
  it("an unreadable GitHub is 2, never a verdict", () => {
    expect(check("exit 1").status).toBe(2);
  });
  it("a short sha is refused", () => {
    expect(check("echo '[]'", "abc1234").status).toBe(2);
  });
});

describe("wiring: docker-publish.yml", () => {
  const yml = readFileSync(
    join(ROOT, ".github/workflows/docker-publish.yml"),
    "utf8"
  );
  const job =
    /\n {2}release-checks:\n([\s\S]*?)(?=\n {2}[a-z][\w-]*:\n)/.exec(
      yml
    )?.[1] ?? "";
  const step =
    job
      .split(/\n(?= {6}- )/)
      .find((s) => s.includes("security-review.mjs check")) ?? "";

  it("release-checks refuses an unreviewed tag, on the tag's commit", () => {
    expect(step).toContain('security-review.mjs check "$GITHUB_SHA"');
    expect(step).toContain("GH_TOKEN: ${{ github.token }}");
    // Exactly the stable door: `push` is only a v* tag in this workflow.
    expect(step).toMatch(/^\s+if: github\.event_name == 'push'$/m);
    expect(yml).toMatch(
      /\n {2}push:\n {4}tags:\n {6}- "v\*"\n {2}workflow_run:/
    );
    expect(step).not.toContain("continue-on-error");
  });
  it("it runs before the image build, and may read statuses", () => {
    expect(job.indexOf("security-review.mjs check")).toBeLessThan(
      job.indexOf("docker/build-push-action")
    );
    expect(job).toMatch(/permissions:[\s\S]*?statuses: read/);
  });
});
