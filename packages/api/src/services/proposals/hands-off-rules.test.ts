/**
 * What a hands-off window answers, and every case it leaves to the person.
 * Pure. The first test is the CONTROL: the same filing, unchanged, is answered,
 * so each refusal below comes from the one thing it changes.
 */
import { describe, expect, it } from "vitest";
import type { DevDeployApprovalPayload } from "./dev-approval.js";
import {
  changedFilesWaitReason,
  handsOffWaitReason,
} from "./hands-off-rules.js";

const NOW = new Date("2026-12-26T10:00:00Z");
const SHA = "a524c103d1e2f3a4b5c6d7e8f9a0b1c2d3e4f5a6";

const WINDOW = {
  openedAt: new Date("2026-12-26T08:00:00Z"),
  expiresAt: new Date("2026-12-27T08:00:00Z"),
  endedAt: null as Date | null,
  actions: ["merge", "publish", "deploy"] as Array<
    "merge" | "publish" | "deploy"
  >,
  repos: ["synap-core/backend"],
};

type Report = DevDeployApprovalPayload["gateReport"];
const REPORT: Report = {
  passed: true,
  summary: "412 tests passed",
  command: "pnpm test",
  reportedAt: "2026-12-26T09:55:00Z",
  commitSha: SHA,
  excludes: {
    irreversibleData: false,
    stableRelease: false,
    secretsOrAccess: false,
    spending: false,
  },
};
const PAYLOAD: DevDeployApprovalPayload = {
  sessionId: "63bc4338-0000-4000-8000-000000000000",
  repo: "Synap-core/backend",
  branch: "main",
  commitSha: SHA,
  gateReport: REPORT,
  targetHost: "backend main",
  deployCommand: `git push origin ${SHA}:main`,
  step: "push",
};

const reason = (
  over: Partial<DevDeployApprovalPayload> = {},
  report: Partial<Report> = {},
  window: Partial<typeof WINDOW> = {}
) =>
  handsOffWaitReason(
    { ...PAYLOAD, ...over, gateReport: { ...REPORT, ...report } },
    { ...WINDOW, ...window },
    NOW
  );

describe("handsOffWaitReason", () => {
  it("CONTROL: answers an in-scope, proven push, merge, prerelease publish and deploy", () => {
    expect(reason()).toBeNull();
    expect(reason({ deployCommand: "gh pr merge 2710 --squash" })).toBeNull();
    expect(
      reason({ step: "publish", deployCommand: "npm publish --tag next" })
    ).toBeNull();
    expect(
      reason({
        step: "deploy",
        deployCommand: "vercel deploy --prod",
        targetHost: "devplane.synap.live",
      })
    ).toBeNull();
  });

  it("waits once the window is over, at its last instant included", () => {
    expect(reason({}, {}, { expiresAt: NOW })).toMatch(/over/);
    expect(reason({}, {}, { endedAt: NOW })).toMatch(/over/);
    expect(
      reason({}, {}, { openedAt: new Date("2026-12-26T10:00:01Z") })
    ).toMatch(/over/);
  });

  it("waits outside its actions and repositories", () => {
    expect(reason({}, {}, { actions: ["deploy"] })).toMatch(/cover "merge"/);
    expect(reason({ step: undefined })).toMatch(/names no `step`/);
    for (const repo of [
      "Synap-core/other",
      "backend",
      "/Users/me/synap-core/backend",
      "Synap-core/backend (and others)",
    ]) {
      expect(reason({ repo }), repo).toMatch(/does not cover the repository/);
    }
  });

  it("waits without proof: a full commit and a passing report for that commit", () => {
    expect(reason({ commitSha: SHA.slice(0, 12) })).toMatch(/full commit/);
    expect(reason({}, { passed: false })).toMatch(/did not pass/);
    expect(reason({}, { commitSha: undefined })).toMatch(/does not name/);
    expect(reason({}, { commitSha: "b".repeat(40) })).toMatch(/does not name/);
    expect(reason({}, { summary: " " })).toMatch(/summary/);
    expect(reason({}, { command: undefined })).toMatch(/command/);
    expect(reason({}, { reportedAt: undefined })).toMatch(/reportedAt/);
    expect(reason({}, { reportedAt: "yesterday" })).toMatch(/reportedAt/);
    expect(reason({}, { reportedAt: "2026-12-26T11:00:00Z" })).toMatch(
      /reportedAt/
    );
  });

  it("waits when an excluded case is declared, or simply not declared absent", () => {
    expect(reason({}, { excludes: undefined })).toMatch(/irreversibleData/);
    for (const key of [
      "irreversibleData",
      "stableRelease",
      "secretsOrAccess",
      "spending",
    ] as const) {
      for (const value of [true, undefined]) {
        expect(
          reason({}, { excludes: { ...REPORT.excludes, [key]: value } }),
          `${key}=${value}`
        ).toMatch(new RegExp(key));
      }
    }
  });

  it("waits when its own words name an excluded case, whatever it declared", () => {
    const deploy = (deployCommand: string) =>
      reason({ step: "deploy", deployCommand, targetHost: "eve" });
    expect(deploy("deploy run_migrations")).toMatch(/cannot be undone/);
    expect(deploy("deploy --drop-old-tables")).toMatch(/cannot be undone/);
    expect(reason({ deployCommand: "git push --force origin main" })).toMatch(
      /cannot be undone/
    );
    expect(reason({ deployCommand: "git push origin +main" })).toMatch(
      /cannot be undone/
    );
    expect(reason({ deployCommand: "git push origin v1.4.0" })).toMatch(
      /stable release/
    );
    expect(reason({ branch: "release/12" })).toMatch(/stable release/);
    expect(reason({ step: "publish", deployCommand: "npm publish" })).toMatch(
      /stable release/
    );
    expect(
      reason({
        step: "publish",
        deployCommand: "npm publish --tag next --tag latest",
      })
    ).toMatch(/stable release/);
    expect(deploy("deploy --rotate-secrets")).toMatch(/secrets/);
    expect(reason({ deployCommand: "gh pr merge 12 --admin" })).toMatch(
      /access/
    );
    expect(deploy("deploy --buy-domain")).toMatch(/spending/);
  });

  it("waits when the command does more than its step", () => {
    expect(
      reason({ deployCommand: "git push origin main && npm publish" })
    ).toMatch(/more than one command/);
    expect(reason({ deployCommand: "git push origin $(x)" })).toMatch(
      /more than one command/
    );
    expect(reason({ deployCommand: "./ship.sh" })).toMatch(/plainly name/);
    expect(
      reason({ step: "deploy", deployCommand: "git push origin main" })
    ).toMatch(/plainly name/);
  });
});

describe("changedFilesWaitReason", () => {
  const merge = (filename: string, patch?: string) =>
    changedFilesWaitReason(
      [{ filename: "src/a.ts" }, { filename, patch }],
      "merge"
    );

  it("CONTROL: ordinary files, and a package.json that keeps its version", () => {
    for (const path of [
      "packages/api/src/routers/views.ts",
      "packages/api/src/routers/tasks.ts",
      "src/author-card.tsx",
      "src/design-tokens.css",
    ]) {
      expect(merge(path), path).toBeNull();
    }
    expect(
      merge("packages/api/package.json", '+    "zod": "^4.1.0"')
    ).toBeNull();
    expect(changedFilesWaitReason([], "deploy")).toBeNull();
  });

  it.each([
    ["packages/database/migrations/0600_add.sql", /cannot be undone/],
    ["drizzle/0133_x.ts", /cannot be undone/],
    ["scripts/backfill-names.ts", /cannot be undone/],
    [".changeset/brave-cats.md", /stable release/],
    ["VERSION", /stable release/],
    ["apps/api/.env.example", /secrets/],
    ["packages/api/src/access/registry.ts", /access/],
    ["packages/api/src/middleware/auth.ts", /access/],
    ["packages/api/src/services/proposals/hands-off-rules.ts", /access/],
    ["src/routers/billing.ts", /spending/],
  ])("%s waits", (path, why) => {
    expect(merge(path)).toMatch(why);
  });

  it("a renamed file counts by its old name too", () => {
    expect(
      changedFilesWaitReason(
        [{ filename: "old/a.txt", previous_filename: "migrations/1.sql" }],
        "deploy"
      )
    ).toMatch(/cannot be undone/);
  });

  it("a merged version change waits, and one GitHub does not show", () => {
    expect(merge("package.json", '-  "version": "1.2.0",')).toMatch(/version/);
    expect(merge("package.json")).toMatch(/version/);
    // A prerelease publish carries its own version line.
    expect(
      changedFilesWaitReason(
        [{ filename: "package.json", patch: '+  "version": "1.3.0-next.1",' }],
        "publish"
      )
    ).toBeNull();
  });
});
