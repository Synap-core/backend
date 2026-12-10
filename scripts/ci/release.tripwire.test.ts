/**
 * release.mjs: where releases stand, the stable cut, and the "release
 * blocked" card (finding f1868734: every release door failed its security
 * audit for three days and nobody saw it). This pins the run verdicts, the
 * streak that opens the card, the card itself, the version and changelog
 * rules, and, end to end through a fake `gh` and a fake pod, that the
 * workflow's `blocked` call really opens ONE card and later says releases
 * flow again. The call lives in its own workflow (release-blocked.yml,
 * `workflow_run` on docker-publish.yml's completion), never in a job of
 * docker-publish.yml, where it would need `always()` and every job after
 * ci-gate is a release door (security-audit.tripwire.test.ts).
 * NOT COVERED: that GitHub fires the `workflow_run` event (the file is read as
 * text here; only a real run proves it) and that the pod accepts the card.
 * Named `*.tripwire.test.ts` so `pnpm tripwires` (CI) runs it.
 */
import { spawn } from "node:child_process";
import {
  chmodSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import {
  BLOCKED_GOAL,
  BLOCKED_THRESHOLD,
  BLOCKED_TITLE,
  NOT_A_RELEASE_STEP,
  blockedAction,
  blockedCard,
  blockedStreak,
  classifyRun,
  firstError,
  nextVersion,
  pullRequestsFromLog,
  // @ts-expect-error — plain ESM script, no declarations
} from "./release.mjs";

const HERE = fileURLToPath(new URL(".", import.meta.url));
const ROOT = join(HERE, "..", "..");
const SCRIPT = join(HERE, "release.mjs");

const job = (name: string, conclusion: string | null, extra = {}) => ({
  name,
  conclusion,
  ...extra,
});
const RELEASE_CHECKS = "Release checks: deploy tests + Docker image";

describe("classifyRun: released, blocked or neutral", () => {
  it("publish-release success is a release", () => {
    expect(
      classifyRun([
        job("ci-gate", "success"),
        job("publish-release", "success"),
      ])
    ).toBe("released");
  });
  it("a failed release check (or build, or publish) is a blocked release", () => {
    expect(
      classifyRun([job("ci-gate", "success"), job(RELEASE_CHECKS, "failure")])
    ).toBe("blocked");
    expect(
      classifyRun([
        job("ci-gate", "success"),
        job("publish-release", "failure"),
      ])
    ).toBe("blocked");
  });
  it("ci-gate alone failing (the commit may not be built) is not a blocked release", () => {
    expect(
      classifyRun([job("ci-gate", "failure"), job(RELEASE_CHECKS, "skipped")])
    ).toBe("neutral");
  });
  it("skipped, cancelled, running or unreadable jobs are neutral", () => {
    expect(
      classifyRun([job("ci-gate", "success"), job(RELEASE_CHECKS, "cancelled")])
    ).toBe("neutral");
    expect(classifyRun([job("ci-gate", null)])).toBe("neutral");
    expect(classifyRun(undefined)).toBe("neutral");
  });
});

describe("blockedStreak: blocked automatic runs since the last release", () => {
  it("the 2026-12-04..07 shape: per-commit and nightly runs blocked, neutral runs skipped", () => {
    const runs = [
      { event: "workflow_run", verdict: "blocked" },
      { event: "workflow_run", verdict: "neutral" },
      { event: "schedule", verdict: "blocked" },
      { event: "workflow_run", verdict: "blocked" },
      { event: "workflow_run", verdict: "released" },
      { event: "schedule", verdict: "blocked" },
    ];
    expect(blockedStreak(runs)).toBe(3);
  });
  it("a tag or a dispatch never counts, and any release ends the streak", () => {
    expect(
      blockedStreak([
        { event: "push", verdict: "blocked" },
        { event: "workflow_dispatch", verdict: "blocked" },
      ])
    ).toBe(0);
    expect(
      blockedStreak([
        { event: "push", verdict: "released" },
        { event: "schedule", verdict: "blocked" },
      ])
    ).toBe(0);
    expect(blockedStreak([])).toBe(0);
  });
});

describe("blockedAction: one card, opened once, closed with a word", () => {
  it(`opens at ${BLOCKED_THRESHOLD} in a row, not before`, () => {
    expect(
      blockedAction({
        currentVerdict: "blocked",
        streak: BLOCKED_THRESHOLD - 1,
        openSession: null,
      }).do
    ).toBe("quiet");
    expect(
      blockedAction({
        currentVerdict: "blocked",
        streak: BLOCKED_THRESHOLD,
        openSession: null,
      }).do
    ).toBe("open");
  });
  it("never a second card while one is open", () => {
    expect(
      blockedAction({
        currentVerdict: "blocked",
        streak: 9,
        openSession: { id: "s" },
      }).do
    ).toBe("quiet");
  });
  it("a release resolves the open card; with none open it says nothing", () => {
    expect(
      blockedAction({
        currentVerdict: "released",
        streak: 0,
        openSession: { id: "s" },
      }).do
    ).toBe("resolved");
    expect(
      blockedAction({
        currentVerdict: "released",
        streak: 0,
        openSession: null,
      }).do
    ).toBe("quiet");
  });
});

describe("blockedCard: what the founder sees", () => {
  const card = blockedCard({
    workspaceId: "ws",
    userId: "u",
    streak: 3,
    blocker: {
      job: RELEASE_CHECKS,
      step: "No open high advisory (security audit)",
      error: "high GHSA-x dompurify",
      url: "https://job",
    },
    lastRelease: { id: "main-37e2888", createdAt: "2026-12-03T23:24:33Z" },
    firstBlockedRunId: 42,
  });
  it("one constant title and goal (the door dedupes on the goal)", () => {
    expect(card.title).toBe(BLOCKED_TITLE);
    expect(card.goal).toBe(BLOCKED_GOAL);
    expect(card.correlationId).toBe("release-blocked-42");
  });
  it("a card owed by the person, naming the step, the error, the last release and the link", () => {
    const owed = card.outcomes.find((o: any) => o.owner === "human");
    expect(owed.ask.mode).toBe("act");
    expect(owed.ask.url).toBe("https://job");
    expect(owed.why).toContain("3 automatic releases in a row");
    expect(owed.why).toContain("No open high advisory (security audit)");
    expect(owed.why).toContain("high GHSA-x dompurify");
    expect(owed.why).toContain("main-37e2888 (2026-12-03)");
    expect(owed.why.length).toBeLessThanOrEqual(500);
    expect(owed.unblocks).toBeTruthy();
  });
});

describe("firstError", () => {
  it("the first real ##[error] line, without timestamp or the exit-code line", () => {
    const log = [
      "2026-12-07T00:26:49.0202745Z security-audit full: 1 high",
      "Release checks\tstep\t2026-12-07T00:26:49.0218104Z ##[error]high GHSA-hrxw dompurify 3.4.17",
      "2026-12-07T00:26:49.0248263Z ##[error]Process completed with exit code 1.",
    ].join("\n");
    expect(firstError(log)).toBe("high GHSA-hrxw dompurify 3.4.17");
    expect(
      firstError("2026Z ##[error]Process completed with exit code 1.")
    ).toBeNull();
  });
});

describe("versions and changelog", () => {
  it("nextVersion bumps patch by default, minor and major on request", () => {
    expect(nextVersion("v1.2.9")).toBe("v1.2.10");
    expect(nextVersion("v1.2.9", "minor")).toBe("v1.3.0");
    expect(nextVersion("v1.2.9", "major")).toBe("v2.0.0");
    expect(() => nextVersion("main-37e2888")).toThrow(/not a stable tag/);
    expect(() => nextVersion("v1.2.9", "huge")).toThrow(/unknown bump/);
  });
  it("pullRequestsFromLog reads merge and squash commits, skips the rest", () => {
    const raw = [
      "Merge pull request #1645 from Synap-core/feat/x\x1ffeat: html change in its frame\n\nmore\n",
      "\nfix: a thing (#1600)\x1f\n",
      "\nchore(release): bump types\x1f\n",
    ].join("\x1e");
    expect(pullRequestsFromLog(raw)).toEqual([
      { number: 1645, title: "feat: html change in its frame" },
      { number: 1600, title: "fix: a thing" },
    ]);
  });
});

describe("wiring: release-blocked.yml calls it and `pnpm release` reaches it", () => {
  const WF = join(ROOT, ".github/workflows");
  const publish = readFileSync(join(WF, "docker-publish.yml"), "utf8");
  const wf = readFileSync(join(WF, "release-blocked.yml"), "utf8");
  // docker-publish.yml's jobs: id and display name (the API's job `name`).
  const publishJobs = publish
    .slice(publish.indexOf("\njobs:\n"))
    .split(/\n(?= {2}[A-Za-z0-9_-]+:\s*\n)/)
    .slice(1)
    .map((block) => ({
      id: /^ {2}([A-Za-z0-9_-]+):/.exec(block)?.[1] ?? "",
      name: /^ {4}name:\s*"?([^"\n]+)"?$/m.exec(block)?.[1] ?? null,
    }));

  it("the job names classifyRun keys on are docker-publish.yml jobs, named by their id", () => {
    expect(publishJobs.length).toBeGreaterThanOrEqual(6);
    for (const id of ["publish-release", ...NOT_A_RELEASE_STEP]) {
      const j = publishJobs.find((x) => x.id === id);
      expect(j, id).toBeTruthy();
      // A display `name:` would be what the jobs API returns instead.
      expect(j?.name, id).toBeNull();
    }
    // The scan sees display names (release-checks has one).
    expect(publishJobs.find((x) => x.id === "release-checks")?.name).toBe(
      RELEASE_CHECKS
    );
  });

  it("docker-publish.yml calls it from no job (a job there would need always())", () => {
    expect(publish).not.toContain("release.mjs blocked");
    expect(publishJobs.map((j) => j.id)).not.toContain("release-blocked");
  });

  it("release-blocked.yml runs on docker-publish.yml's completion, automatic runs only, with that run's id", () => {
    // The trigger names docker-publish.yml by its `name:` (GitHub matches
    // workflow_run on the name, not the file): a rename silences the card.
    const publishName = /^name:\s*(.+)$/m.exec(publish)?.[1].trim();
    expect(publishName).toBe("Publish Docker Images");
    // The `on:` block, up to the next top-level key.
    const on = /^on:\n((?: .*\n|\n)+)/m.exec(wf)?.[1] ?? "";
    // Its only trigger: a push, a PR or a schedule would run it with no
    // finished release run to read.
    expect(on.match(/^ {2}[a-z_]+:/gm)).toEqual(["  workflow_run:"]);
    expect(on).toMatch(/^ {4}workflows: \[(.+)\]$/m);
    expect(/^ {4}workflows: \[(.+)\]$/m.exec(on)?.[1]).toBe(publishName);
    expect(on).toMatch(/^ {4}types: \[completed\]$/m);
    expect(wf).toMatch(
      /github\.event\.workflow_run\.event == 'schedule' \|\|\s+github\.event\.workflow_run\.event == 'workflow_run'/
    );
    expect(wf).not.toMatch(/\b(always|cancelled|failure)\(\)/);
    expect(wf).toContain("node scripts/ci/release.mjs blocked");
    expect(wf).toContain("RUN_ID: ${{ github.event.workflow_run.id }}");
    for (const env of [
      "SYNAP_POD_URL",
      "SYNAP_OBS_KEY",
      "SYNAP_POD_WORKSPACE_ID",
    ])
      expect(wf).toContain(env);
  });

  it("release-blocked.yml holds the least it needs: read-only token, no persisted credentials", () => {
    expect(wf).toMatch(/^permissions: \{\}$/m);
    const granted = [...wf.matchAll(/^ {6}([a-z-]+): (read|write)$/gm)].map(
      (m) => `${m[1]}: ${m[2]}`
    );
    expect(granted.sort()).toEqual(["actions: read", "contents: read"]);
    expect(wf).toContain("persist-credentials: false");
    // Every action pinned to a commit.
    const uses = [...wf.matchAll(/uses: (\S+)/g)].map((m) => m[1]);
    expect(uses.length).toBeGreaterThanOrEqual(2);
    for (const u of uses) expect(u, u).toMatch(/@[0-9a-f]{40}$/);
  });

  it("its sparse checkout holds release.mjs and every module it imports", () => {
    const seen = new Set<string>();
    const walk = (file: string) => {
      if (seen.has(file)) return;
      seen.add(file);
      for (const m of readFileSync(file, "utf8").matchAll(
        /^(?:import|export)\b[^;]*?\bfrom\s+["'](\.[^"']+)["']/gm
      ))
        walk(resolve(dirname(file), m[1]));
    };
    walk(SCRIPT);
    const files = [...seen].map((f) => relative(ROOT, f));
    // The closure is not vacuous: it reaches past scripts/ci.
    expect(files).toEqual(
      expect.arrayContaining([
        "scripts/ci/release.mjs",
        "scripts/ci/culprit-finder.mjs",
        "scripts/pod-observation.mjs",
      ])
    );
    const cone = /sparse-checkout: \|\n((?: {12}\S.*\n)+)/.exec(wf)?.[1];
    expect(cone, "a sparse-checkout block").toBeTruthy();
    expect(wf).not.toMatch(/sparse-checkout-cone-mode: false/);
    const dirs = cone!
      .split("\n")
      .map((l) => l.trim())
      .filter(Boolean);
    // Cone mode checks out the root's files and each listed directory.
    for (const f of files)
      expect(
        !f.includes("/") || dirs.some((d) => f.startsWith(`${d}/`)),
        f
      ).toBe(true);
    expect(wf).toContain('node-version-file: ".node-version"');
  });

  it("package.json: `pnpm release` runs this script", () => {
    const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));
    expect(pkg.scripts.release).toBe("node scripts/ci/release.mjs");
  });
});

// ── end to end: `blocked` through a fake gh and a fake pod ──────────────────

let dirs: string[] = [];
afterEach(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
  dirs = [];
});

/** A `gh` on PATH that answers `gh api <path>` from a table of [regex, body]. */
function fakeGh(table: Array<[string, unknown]>) {
  const dir = mkdtempSync(join(tmpdir(), "release-gh-"));
  dirs.push(dir);
  writeFileSync(join(dir, "table.json"), JSON.stringify(table));
  const gh = join(dir, "gh");
  writeFileSync(
    gh,
    `#!/usr/bin/env node
const table = require(${JSON.stringify(join(dir, "table.json"))});
const path = process.argv[3] || "";
for (const [re, body] of table) {
  if (new RegExp(re).test(path)) { process.stdout.write(typeof body === "string" ? body : JSON.stringify(body)); process.exit(0); }
}
process.stderr.write("fake gh: no answer for " + path); process.exit(1);
`
  );
  chmodSync(gh, 0o755);
  return dir;
}

/** A pod: GET /focus-sessions (list or one), POST /focus-sessions, POST /threads/:id/messages. */
async function fakePod(sessions: any[]) {
  const posts: Array<{ path: string; body: any }> = [];
  const server = createServer((req, res) => {
    let raw = "";
    req.on("data", (d) => (raw += d));
    req.on("end", () => {
      const url = req.url ?? "";
      res.setHeader("content-type", "application/json");
      if (req.method === "GET" && /^\/api\/hub\/focus-sessions\?/.test(url))
        return res.end(JSON.stringify(sessions));
      const one = /^\/api\/hub\/focus-sessions\/([^/?]+)$/.exec(url);
      if (req.method === "GET" && one)
        return res.end(
          JSON.stringify(sessions.find((s) => s.id === one[1]) ?? null)
        );
      if (req.method === "POST") {
        posts.push({ path: url, body: JSON.parse(raw || "null") });
        return res.end(
          JSON.stringify({ status: "created", session: { id: "new-session" } })
        );
      }
      res.statusCode = 404;
      res.end("{}");
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as AddressInfo).port;
  return {
    url: `http://127.0.0.1:${port}`,
    posts,
    close: () => server.close(),
  };
}

function runBlocked(ghDir: string, podUrl: string, runId: number) {
  return new Promise<{ code: number; out: string }>((resolve) => {
    const child = spawn(process.execPath, [SCRIPT, "blocked"], {
      env: {
        PATH: `${ghDir}:${process.env.PATH}`,
        GITHUB_REPOSITORY: "o/r",
        RUN_ID: String(runId),
        SYNAP_POD_URL: podUrl,
        SYNAP_OBS_KEY: "k",
        SYNAP_POD_WORKSPACE_ID: "ws",
      },
    });
    let out = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (out += d));
    child.on("close", (code) => resolve({ code: code ?? 1, out }));
  });
}

const run = (id: number, event: string, extra = {}) => ({
  id,
  event,
  status: "completed",
  conclusion: "failure",
  created_at: `2026-12-0${id}T00:00:00Z`,
  head_branch: "main",
  html_url: `https://run/${id}`,
  ...extra,
});
const RELEASES = [
  {
    tag_name: "main-37e2888",
    draft: false,
    created_at: "2026-12-03T23:24:33Z",
    target_commitish: "a".repeat(40),
    html_url: "u",
  },
];
const blockedJobs = (id: number) => ({
  jobs: [
    job("ci-gate", "success"),
    job(RELEASE_CHECKS, "failure", {
      id: id * 10,
      html_url: `https://job/${id * 10}`,
      steps: [
        {
          name: "No open high advisory (security audit)",
          conclusion: "failure",
        },
      ],
    }),
  ],
});

describe("blocked, end to end", () => {
  it("the second blocked automatic run in a row opens ONE card in the pod", async () => {
    const gh = fakeGh([
      [
        "workflows/docker-publish\\.yml/runs",
        {
          workflow_runs: [
            run(3, "workflow_run"),
            run(2, "schedule"),
            run(1, "workflow_run", { conclusion: "success" }),
          ],
        },
      ],
      ["runs/3/jobs", blockedJobs(3)],
      ["runs/2/jobs", blockedJobs(2)],
      [
        "runs/1/jobs",
        {
          jobs: [job("ci-gate", "success"), job("publish-release", "success")],
        },
      ],
      [
        "jobs/\\d+/logs",
        "2026Z ##[error]high GHSA-hrxw dompurify 3.4.17\n2026Z ##[error]Process completed with exit code 1.",
      ],
      ["releases\\?", RELEASES],
    ]);
    const pod = await fakePod([
      {
        id: "other",
        userId: "founder",
        title: "something else",
        status: "active",
      },
    ]);
    try {
      const r = await runBlocked(gh, pod.url, 3);
      expect(r.out).toContain("streak 2; open");
      expect(r.code).toBe(0);
      const created = pod.posts.filter(
        (p) => p.path === "/api/hub/focus-sessions"
      );
      expect(created).toHaveLength(1);
      expect(created[0].body.title).toBe(BLOCKED_TITLE);
      expect(created[0].body.userId).toBe("founder");
      expect(created[0].body.workspaceId).toBe("ws");
      const owed = created[0].body.outcomes.find(
        (o: any) => o.owner === "human"
      );
      expect(owed.why).toContain("high GHSA-hrxw dompurify 3.4.17");
      expect(owed.ask.url).toBe("https://job/30");
    } finally {
      pod.close();
    }
  });

  it("a release with the card open says releases flow again in its room, and opens nothing", async () => {
    const gh = fakeGh([
      [
        "workflows/docker-publish\\.yml/runs",
        {
          workflow_runs: [
            run(4, "workflow_run", { conclusion: "success" }),
            run(3, "workflow_run"),
            run(2, "schedule"),
          ],
        },
      ],
      [
        "runs/4/jobs",
        {
          jobs: [job("ci-gate", "success"), job("publish-release", "success")],
        },
      ],
      ["runs/3/jobs", blockedJobs(3)],
      ["runs/2/jobs", blockedJobs(2)],
      ["jobs/\\d+/logs", "x"],
      ["releases\\?", RELEASES],
    ]);
    const pod = await fakePod([
      {
        id: "s9",
        userId: "founder",
        title: BLOCKED_TITLE,
        status: "active",
        channelId: "c9",
      },
    ]);
    try {
      const r = await runBlocked(gh, pod.url, 4);
      expect(r.out).toContain("resolved");
      expect(
        pod.posts.filter((p) => p.path === "/api/hub/focus-sessions")
      ).toHaveLength(0);
      const msg = pod.posts.find(
        (p) => p.path === "/api/hub/threads/c9/messages"
      );
      expect(msg?.body.content).toMatch(/^Releases flow again: main-37e2888/);
    } finally {
      pod.close();
    }
  });

  it("an unreadable GitHub answer fails the call, never reads as 'nothing blocked'", async () => {
    const gh = fakeGh([]);
    const pod = await fakePod([]);
    try {
      const r = await runBlocked(gh, pod.url, 3);
      expect(r.code).toBe(1);
      expect(pod.posts).toHaveLength(0);
    } finally {
      pod.close();
    }
  });
});
